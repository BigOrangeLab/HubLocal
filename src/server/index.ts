// SPDX-License-Identifier: GPL-3.0-or-later
//
// A local development server: `hublocal serve`. It maps URLs to templates,
// serves theme files (so get_asset_url paths load), reloads the browser when
// a file changes, and shows render warnings and errors in the page.
//
// Plain node:http, no dependencies. Each request renders with a fresh
// environment, so edits show up on the next load without caching rules.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, readdirSync, realpathSync, statSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream';
import { createHublEnvironment, type HublEnvironmentOptions } from '../hubl/index.ts';
import type { SiteConfig } from '../hubl/site.ts';
import { resolveDynamicPage, type DynamicPageConfig } from '../hubl/dynamic-pages.ts';
import { findPage, outsideThemeProblem, pageHubDbTable, pagePath, pageTemplate, type PageRecord } from '../hubl/page.ts';
import { BlogIndex, resolveBlogPage, type BlogPageConfig } from '../hubl/blog.ts';
import { TemplateError } from '../core/errors.ts';
import type { RenderWarning } from '../core/errors.ts';
import { escapeHtml } from '../core/runtime.ts';

/**
 * A route: a template path (from the root), or one with its own template
 * variables. With `hubdbTable` it's a HubDB dynamic page: the route's path
 * lists the table, and "/route/{hs_path}" (and "/route/{hs_path}/{child
 * hs_path}" with child tables) renders the same template for one row.
 * With `page` (a pulled page's id or URL path) it renders that page with the
 * values saved in its editor; the template defaults to the page's, and a
 * dynamic page's table to its own.

 * With `blog` (a blog id or "default") it's a blog: the route's path is the
 * listing, and paths under it are posts (with `postTemplate`, if given),
 * tag/author/archive listings and pages, as on HubSpot.
 */
export type Route = string | { template?: string; context?: Record<string, unknown>; hubdbTable?: string | number; page?: string | number; blog?: string | number; postTemplate?: string };

export interface DevServerOptions {
  /** The theme / design-manager root: templates, modules and assets. */
  root: string;
  /** URL paths to templates, such as {"/": "templates/home.html"}. Without a match, see resolveRoute. Read again on every request when it's a function. */
  routes?: Record<string, Route> | (() => Record<string, Route>);
  /** Options for createHublEnvironment (locale, providers, site, ...); `root` and `loader` are set by the server. */
  env?: Omit<HublEnvironmentOptions, 'root' | 'loader'>;
  /** Template variables for every page (route context is laid over them). Read again on every request when it's a function. */
  context?: Record<string, unknown> | (() => Record<string, unknown>);
  /** Read again on every request, so a changed --site file takes effect without a restart. */
  site?: () => SiteConfig;
  /** Reload the browser when files change (default true). */
  reload?: boolean;
  /** Show render warnings in the page (default true). */
  overlay?: boolean;
  /** Render each page pulled with `content pull` at its own URL path (needs env.providers.content). */
  pages?: boolean;
  /** Other files to watch, such as the --site, --context and --db files. */
  watchFiles?: string[];
  /** Files under root never to serve, such as the database. Dotfiles and *.sqlite files are never served either. */
  privateFiles?: string[];
  /**
   * Host names the server answers to, besides localhost, loopback and IP
   * addresses (so a web page can't reach it through DNS rebinding). Add a
   * name here to reach the server by it, such as "mymac.local".
   */
  allowedHosts?: string[];
}

/** Check a routes file: an object of URL paths ("/about") to template paths or {template, context}. Problems are thrown as messages. */
export function checkRoutes(v: unknown): Record<string, Route> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('should hold a JSON object of URL paths to templates, such as {"/": "templates/home.html"}');
  const out: Record<string, Route> = {};
  for (const [path, r] of Object.entries(v)) {
    if (path === '__proto__') continue;
    if (!path.startsWith('/')) throw new Error(`"${path}" should be a URL path starting with "/"`);
    const key = path.replace(/\/+$/, '') || '/';
    if (typeof r === 'string') { out[key] = r; continue; }
    const pageRef = typeof r === 'object' && r !== null ? (r as { page?: unknown }).page : undefined;
    if (pageRef !== undefined && typeof pageRef !== 'string' && !Number.isInteger(pageRef)) throw new Error(`"${path}": "page" should be a pulled page's id or URL path`);
    const tpl = typeof r === 'object' && r !== null ? (r as { template?: unknown }).template : undefined;
    if (typeof r !== 'object' || r === null || Array.isArray(r) || (typeof tpl !== 'string' && (pageRef === undefined || tpl !== undefined))) throw new Error(`"${path}" should name a template, as "templates/page.html" or {"template": "templates/page.html", "context": {...}}, or a pulled page, as {"page": "/about"}`);
    const ctx = (r as { context?: unknown }).context;
    if (ctx !== undefined && (typeof ctx !== 'object' || ctx === null || Array.isArray(ctx))) throw new Error(`"${path}": "context" should be an object`);
    const t = (r as { hubdbTable?: unknown }).hubdbTable;
    if (t !== undefined && typeof t !== 'string' && !Number.isInteger(t)) throw new Error(`"${path}": "hubdbTable" should be a HubDB table name or id`);
    const b = (r as { blog?: unknown }).blog;
    if (b !== undefined && typeof b !== 'string' && !Number.isInteger(b)) throw new Error(`"${path}": "blog" should be a blog id or "default"`);
    const pt = (r as { postTemplate?: unknown }).postTemplate;
    if (pt !== undefined && typeof pt !== 'string') throw new Error(`"${path}": "postTemplate" should be a template path`);
    if (pt !== undefined && b === undefined) throw new Error(`"${path}": "postTemplate" needs "blog"`);
    if (b !== undefined && t !== undefined) throw new Error(`"${path}": a route is a HubDB dynamic page or a blog, not both`);
    if (b !== undefined && pageRef !== undefined) throw new Error(`"${path}": a route is a pulled page or a blog, not both`);
    if (b !== undefined && typeof tpl !== 'string') throw new Error(`"${path}": a blog route needs a "template" for its listing pages`);
    out[key] = r as Route;
  }
  return out;
}

const MIME: Record<string, string> = {
  '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf', '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.xml': 'application/xml; charset=utf-8', '.mp4': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf',
};

/** The URL prefix for the server's own pages and events. */
export const INTERNAL = '/__hublocal';

const within = (root: string, file: string): boolean => file === root || file.startsWith(root + sep);

/**
 * A path inside root, or null for one that would leave it ("/../x",
 * absolute paths, a symlink to a folder outside root, ...). A path that
 * doesn't exist yet is checked as written.
 */
function inside(root: string, rel: string): string | null {
  const file = resolve(root, '.' + sep + rel);
  if (!within(root, file)) return null;
  try {
    return within(realpathSync(root), realpathSync(file)) ? file : null;
  } catch { return file; }
}

/** A dotfile or dot-folder anywhere in the path (".env", ".git/config"). */
const hidden = (rel: string): boolean => rel.split(/[\\/]/).some((p) => p.startsWith('.') && p !== '.');

const isFile = (f: string | null): f is string => { try { return !!f && statSync(f).isFile(); } catch { return false; } };

/**
 * The template for a URL path when no route names it:
 * - "/" is templates/home.html, templates/index.html, home.html or index.html;
 * - "/about" is templates/about.html, about.html, about/index.html or templates/about/index.html.
 * A template's own path ("/templates/about.html") renders that template.
 * Returns a path from the root, or null.
 */
export function resolveRoute(root: string, path: string): string | null {
  const clean = path.replace(/\/+$/, '') || '/';
  const candidates = clean === '/'
    ? ['templates/home.html', 'templates/index.html', 'home.html', 'index.html']
    : [`templates${clean}.html`, `${clean.slice(1)}.html`, `${clean.slice(1)}/index.html`, `templates${clean}/index.html`];
  for (const c of candidates) if (isFile(inside(root, c))) return c;
  return null;
}

/** Templates under root that look like pages: .html files outside modules, partials and system folders. */
export function listTemplates(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: import('node:fs').Dirent[];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const full = join(dir, e.name);
      if (e.isDirectory()) { if (!e.name.endsWith('.module')) walk(full); continue; }
      if (e.name.endsWith('.html')) out.push(relative(root, full).split(sep).join('/'));
    }
  };
  walk(root);
  return out.sort();
}

const RELOAD_SCRIPT = `<script>(()=>{const s=new EventSource(${JSON.stringify(`${INTERNAL}/events`)});s.onmessage=()=>location.reload();})();</script>`;

function overlayHtml(warnings: RenderWarning[]): string {
  if (!warnings.length) return '';
  const items = warnings.map((w) => `<li><code>${escapeHtml(`${w.template ?? ''}${w.line ? `:${w.line}` : ''}`)}</code> ${escapeHtml(w.message)}</li>`).join('');
  return `<div id="hublocal-overlay" style="position:fixed;z-index:2147483647;left:8px;right:8px;bottom:8px;max-height:40vh;overflow:auto;background:#fff8e1;color:#3e2723;border:2px solid #f9a825;border-radius:6px;padding:8px 12px;font:13px/1.4 system-ui,sans-serif;box-shadow:0 2px 12px rgba(0,0,0,.3)">`
    + `<button onclick="this.parentNode.remove()" style="float:right;border:0;background:none;font-size:18px;cursor:pointer" aria-label="Close">&times;</button>`
    + `<strong>HubLocal: ${warnings.length} warning${warnings.length === 1 ? '' : 's'}</strong><ul style="margin:4px 0 0;padding-left:18px">${items}</ul></div>`;
}

/** Put extra markup before </body>, or at the end when there is none. */
function inject(html: string, extra: string): string {
  if (!extra) return html;
  const i = html.toLowerCase().lastIndexOf('</body>');
  return i < 0 ? html + extra : html.slice(0, i) + extra + html.slice(i);
}

function page(title: string, body: string): string {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font:15px/1.5 system-ui,sans-serif;max-width:60em;margin:2em auto;padding:0 1em">${body}</body></html>`;
}

export interface DevServer {
  server: Server;
  /** Tell open pages to reload. */
  notify(): void;
  /** Stop watching and close the server. */
  close(): Promise<void>;
}

export function createDevServer(opts: DevServerOptions): DevServer {
  const root = resolve(opts.root);
  const privateFiles = new Set((opts.privateFiles ?? []).map((f) => resolve(f)));
  const allowedHosts = new Set(['localhost', ...(opts.allowedHosts ?? []).map((h) => h.toLowerCase())]);
  const hostAllowed = (host: string | undefined): boolean => {
    if (!host) return true;
    let name: string;
    try { name = new URL(`http://${host}`).hostname.toLowerCase(); } catch { return false; }
    // IP addresses can't be rebound; names can.
    return allowedHosts.has(name) || name.endsWith('.localhost') || /^[\d.]+$/.test(name) || name.startsWith('[');
  };
  // Compared by device and inode, so another spelling (SITE.JSON on a
  // case-insensitive disk) or a symlink to the file is private too.
  const fileId = (f: string): string | null => { try { const st = statSync(f); return `${st.dev}:${st.ino}`; } catch { return null; } };
  const isPrivate = (file: string): boolean => {
    let real = file;
    try { real = realpathSync.native(file); } catch { /* not there */ }
    if (/\.sqlite(3)?(-\w+)?$|\.db$/i.test(file) || /\.sqlite(3)?(-\w+)?$|\.db$/i.test(real)) return true;
    const id = fileId(file);
    if (!id) return false;
    for (const p of privateFiles) if (fileId(p) === id) return true;
    return false;
  };
  const reload = opts.reload !== false;
  const overlay = opts.overlay !== false;
  const clients = new Set<ServerResponse>();

  const notify = (): void => { for (const c of clients) c.write('data: reload\n\n'); };

  const send = (res: ServerResponse, status: number, type: string, body: string | Buffer): void => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const sendPage = (res: ServerResponse, status: number, html: string, warnings: RenderWarning[] = []): void => {
    send(res, status, 'text/html; charset=utf-8', inject(html, (overlay ? overlayHtml(warnings) : '') + (reload ? RELOAD_SCRIPT : '')));
  };

  const local = (res: ServerResponse): boolean => /^(127\.|::1$|::ffff:127\.)/.test(res.req?.socket.remoteAddress ?? '');
  const sendFile = (req: IncomingMessage, res: ServerResponse, file: string, size: number): void => {
    const type = MIME[extname(file).toLowerCase()] ?? 'application/octet-stream';
    if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Cache-Control': 'no-store' }); res.end(); return; }
    const stream = createReadStream(file);
    stream.once('open', () => {
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Cache-Control': 'no-store' });
      // pipeline closes the file when the browser gives up on the download.
      pipeline(stream, res, () => {});
    });
    stream.once('error', (e) => {
      if (res.headersSent) { res.destroy(); return; }
      process.stderr.write(`error: can't read ${file}: ${e.message}\n`);
      send(res, 500, 'text/plain; charset=utf-8', `Can't read this file: ${(e as NodeJS.ErrnoException).code ?? e.message}`);
    });
    res.once('close', () => stream.destroy());
  };

  const templateList = (): string =>
    `<ul>${listTemplates(root).map((t) => `<li><a href="${INTERNAL}/render/${escapeHtml(t.split('/').map(encodeURIComponent).join('/'))}">${escapeHtml(t)}</a></li>`).join('')}</ul>`;

  const content = opts.env?.providers?.content;
  /** A route's template, context, table and page; or why it can't render. */
  const routeInfo = (route: Route): { template: string; context?: Record<string, unknown>; hubdbTable?: string | number; page?: PageRecord; blog?: string | number } | { problem: string } => {
    const r = typeof route === 'string' ? { template: route } : route;
    let found: PageRecord | undefined;
    if (r.page !== undefined) {
      const f = content ? findPage(content, String(r.page)) : null;
      if (!f) return { problem: content ? `the route's page ${String(r.page)} isn't in the database; "hublocal content list" shows the pulled pages` : `the route names page ${String(r.page)}, but there is no database (--db)` };
      if (f.rowPath.length) return { problem: `the route's page ${String(r.page)} is a row of the dynamic page ${String(f.page.id)}; point the route at that page's own path, and its rows are served below it` };
      found = f.page;
    }
    const template = r.template ?? (found ? pageTemplate(found) : null);
    if (!template) return { problem: `page ${String(found?.id)} has no templatePath; give the route a "template"` };
    if (!r.template && found && !isFile(inside(root, template))) {
      const outside = outsideThemeProblem(template);
      if (outside) return { problem: `page ${String(found.id)}: ${outside}; give the route a "template"` };
    }
    const table = r.hubdbTable ?? (found ? pageHubDbTable(found) ?? undefined : undefined);
    return { template, context: r.context, ...(table !== undefined ? { hubdbTable: table } : {}), ...(found ? { page: found } : {}), ...(r.blog !== undefined ? { blog: r.blog } : {}) };
  };

  /** Render a file under root with the same environment, site and variables as a page; warnings go to stderr. */
  const renderFile = (template: string, url: URL, routeContext: Record<string, unknown> = {}, dynamicPage?: DynamicPageConfig, pageRecord?: PageRecord, blogPage?: BlogPageConfig) => {
    const base = opts.site ? opts.site() : opts.env?.site ?? {};
    // request follows the URL being viewed.
    // Routes decide which pages are dynamic or blogs: a dynamicPage or blogPage in --site doesn't apply here.
    const { dynamicPage: _ignored, blogPage: _ignoredBlog, ...rest } = base;
    const site: SiteConfig = { ...rest, request: { ...(base.request ?? {}), path: url.pathname, query: url.search.replace(/^\?/, '') }, ...(dynamicPage ? { dynamicPage } : {}), ...(blogPage ? { blogPage } : {}) };
    const env = createHublEnvironment({ ...opts.env, root, site, page: pageRecord });
    const given = typeof opts.context === 'function' ? opts.context() : opts.context ?? {};
    const out = env.getTemplate(template).renderWithDetails({ ...given, ...routeContext });
    for (const w of out.warnings) process.stderr.write(`warning: ${url.pathname} ${w.template ?? ''}${w.line ? `:${w.line}` : ''} ${w.message}\n`);
    return out;
  };

  /**
   * A stylesheet or script renders through HubL first, as HubSpot renders
   * HubL in design manager CSS and JavaScript (includes, theme values). A
   * template error gives a 500 with the message in a comment.
   */
  const sendRendered = (req: IncomingMessage, res: ServerResponse, rel: string, url: URL): void => {
    let body: string;
    let status = 200;
    try {
      body = renderFile(rel, url).output;
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      process.stderr.write(`error: ${url.pathname} ${message}\n`);
      status = 500;
      const safe = (s: string) => s.replace(/\*\//g, '* /');
      body = `/* HubLocal: template error in ${safe(rel)}: ${safe(message)} */\n`;
    }
    const type = MIME[extname(rel).toLowerCase()];
    if (req.method === 'HEAD') { res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store' }); res.end(); return; }
    send(res, status, type, body);
  };

  const render = (res: ServerResponse, template: string, url: URL, routeContext: Record<string, unknown> = {}, dynamicPage?: DynamicPageConfig, pageRecord?: PageRecord, blogPage?: BlogPageConfig): void => {
    const tf = inside(root, template);
    // Only .html templates render, and never a private file (the database, --site, ...).
    if (hidden(template) || extname(template).toLowerCase() !== '.html' || !isFile(tf) || isPrivate(tf)) {
      sendPage(res, 404, page('Not found', `<h1>No template ${escapeHtml(template)}</h1><p>Templates under ${escapeHtml(root)}:</p>${templateList()}`));
      return;
    }
    try {
      const out = renderFile(template, url, routeContext, dynamicPage, pageRecord, blogPage);
      sendPage(res, 200, out.output, out.warnings);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      process.stderr.write(`error: ${url.pathname} ${message}\n`);
      // Stack traces only on this computer, not to others when listening with --host 0.0.0.0.
      const detail = e instanceof TemplateError || !local(res) ? '' : `<pre>${escapeHtml((e as Error)?.stack ?? '')}</pre>`;
      sendPage(res, 500, page('Template error', `<h1 style="color:#b71c1c">Template error</h1><pre style="white-space:pre-wrap;background:#fdecea;padding:1em;border-radius:6px">${escapeHtml(message)}</pre>${detail}<p>Fix the template and save; this page reloads.</p>`));
    }
  };

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    let url: URL;
    try { url = new URL(req.url ?? '/', 'http://localhost'); } catch { send(res, 400, 'text/plain', 'Bad request'); return; }
    let path: string;
    try { path = decodeURIComponent(url.pathname); } catch { send(res, 400, 'text/plain', 'Bad request'); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { send(res, 405, 'text/plain', 'Only GET and HEAD'); return; }
    if (!hostAllowed(req.headers.host)) {
      send(res, 403, 'text/plain; charset=utf-8', `HubLocal doesn't answer to the host "${req.headers.host}". Use localhost or an IP address, or allow the name (allowedHosts).`);
      return;
    }

    if (path === `${INTERNAL}/events`) {
      if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); res.end(); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': connected\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (path === INTERNAL || path === `${INTERNAL}/`) {
      const pulled = opts.pages && content ? `<p>Pulled pages:</p><ul>${content.list('page').map((p) => `<li><a href="/${escapeHtml(pagePath(p).split('/').map(encodeURIComponent).join('/'))}">${escapeHtml(`/${pagePath(p)}`)}</a> ${escapeHtml(String(p.name ?? ''))}</li>`).join('')}</ul>` : '';
      sendPage(res, 200, page('HubLocal', `<h1>HubLocal</h1>${pulled}<p>Templates under ${escapeHtml(root)}:</p>${templateList()}`));
      return;
    }
    if (path.startsWith(`${INTERNAL}/render/`)) {
      render(res, path.slice(`${INTERNAL}/render/`.length), url);
      return;
    }

    let routes: Record<string, Route> | undefined;
    try { routes = typeof opts.routes === 'function' ? opts.routes() : opts.routes; } catch (e) { process.stderr.write(`warning: routes: ${(e as Error).message}\n`); }
    const key = path.replace(/\/+$/, '') || '/';
    // "/about", "/about/" and a route written either way all match.
    const found = routes ? [path, key, `${key}/`].find((k) => Object.hasOwn(routes, k)) : undefined;
    const route = found === undefined ? undefined : routes![found];
    if (route !== undefined) {
      const r = routeInfo(route);
      if ('problem' in r) { sendPage(res, 404, page('Not found', `<h1>Nothing at ${escapeHtml(path)}</h1><p>${escapeHtml(r.problem)}.</p>`)); return; }
      // A blog route's own path is its listing: a blog that doesn't exist is a 404, as under it.
      const blogs = opts.env?.providers?.blog;
      if (r.blog !== undefined && blogs) {
        try { resolveBlogPage(new BlogIndex(blogs, { scheme: 'https', domain: 'localhost' }), { blog: r.blog, path: '' }); } catch (e) {
          sendPage(res, 404, page('Not found', `<h1>Nothing at ${escapeHtml(path)}</h1><p>This is the blog route ${escapeHtml(found!)}, but ${escapeHtml((e as Error).message)}. HubSpot shows its 404 page here.</p>`));
          return;
        }
      }
      render(res, r.template, url, r.context, r.hubdbTable === undefined ? undefined : { table: r.hubdbTable, path: '' }, r.page, r.blog === undefined ? undefined : { blog: r.blog, path: '' });
      return;
    }
    // A dynamic page's rows: the longest route with hubdbTable that the path
    // starts with. When no row matches, the other ways to find a page still
    // apply (a theme file at /events/main.css), and the 404 says why.
    let dynProblem = '';
    if (routes) {
      const segs = (p: string) => p.split('/').filter(Boolean);
      const dyn = Object.keys(routes)
        .map((k) => ({ k: k.replace(/\/+$/, ''), route: routes[k] }))
        .filter((x) => typeof x.route === 'object' && (x.route.hubdbTable !== undefined || x.route.page !== undefined) && key.startsWith(`${x.k}/`))
        .map((x) => ({ k: x.k, r: routeInfo(x.route) }))
        .filter((x) => !('problem' in x.r) && x.r.hubdbTable !== undefined)
        .sort((a, b) => b.k.length - a.k.length)[0];
      if (dyn && !('problem' in dyn.r)) {
        // The row path from the raw URL, split before decoding, so "%2F" stays inside one part.
        const raw = segs(url.pathname).slice(segs(dyn.k).length);
        let parts: string[];
        try { parts = raw.map((p) => decodeURIComponent(p)); } catch { parts = raw; }
        const cfg: DynamicPageConfig = { table: dyn.r.hubdbTable!, path: parts };
        const provider = opts.env?.providers?.hubdb;
        dynProblem = provider ? '' : 'there is no HubDB data source (--db)';
        if (provider) { try { resolveDynamicPage(provider, cfg); } catch (e) { dynProblem = (e as Error).message; } }
        if (!dynProblem) { render(res, dyn.r.template, url, dyn.r.context, cfg, dyn.r.page); return; }
        dynProblem = `This is a dynamic page of ${String(dyn.r.hubdbTable)}, but ${dynProblem}. HubSpot shows its 404 page here.`;
      }
    }
    // A blog's pages: the longest route with blog that the path starts with.
    // When the path isn't one of the blog's pages, a pulled page there still
    // renders (a blog at "/" with --pages); the 404 says why otherwise.
    let blogProblem = '';
    if (routes && !dynProblem) {
      const segs = (p: string) => p.split('/').filter(Boolean);
      const hit = Object.keys(routes)
        .map((k) => ({ k: k.replace(/\/+$/, ''), r: routes[k] }))
        .filter((x) => typeof x.r === 'object' && x.r.blog !== undefined && (x.k === '' || key.startsWith(`${x.k}/`)))
        .sort((a, b) => b.k.length - a.k.length)[0];
      if (hit && typeof hit.r === 'object') {
        const raw = segs(url.pathname).slice(segs(hit.k).length);
        let parts: string[];
        try { parts = raw.map((p) => decodeURIComponent(p)); } catch { parts = raw; }
        const cfg: BlogPageConfig = { blog: hit.r.blog, path: parts };
        const provider = opts.env?.providers?.blog;
        if (!provider) blogProblem = `This is under the blog at ${hit.k || '/'}, but there is no blog data source (--db).`;
        else {
          try {
            const base = opts.site ? opts.site() : opts.env?.site ?? {};
            const page = resolveBlogPage(new BlogIndex(provider, { scheme: base.scheme ?? 'https', domain: base.domain ?? 'localhost', timeZone: opts.env?.timeZone }), cfg);
            render(res, page.post ? hit.r.postTemplate ?? hit.r.template! : hit.r.template!, url, hit.r.context, undefined, undefined, cfg);
            return;
          } catch (e) { blogProblem = `This is under the blog at ${hit.k || '/'}, but ${(e as Error).message}. HubSpot shows its 404 page here.`; }
        }
      }
    }
    // A pulled page at its own path (--pages), or a row of a pulled dynamic page.
    if (opts.pages && content && !dynProblem) {
      // The raw path, so findPage decodes each part once (as the dynamic routes above do).
      const f = findPage(content, url.pathname, { ids: false });
      if (f) {
        const template = pageTemplate(f.page);
        const table = pageHubDbTable(f.page);
        const cfg: DynamicPageConfig | undefined = table ? { table, path: f.rowPath } : undefined;
        const provider = opts.env?.providers?.hubdb;
        const outside = template && !isFile(inside(root, template)) ? outsideThemeProblem(template) : null;
        if (!template) dynProblem = `Page ${String(f.page.id)} is here, but it has no templatePath.`;
        else if (outside) dynProblem = `Page ${String(f.page.id)} is here, but ${outside}; add a route that names a "template" for it.`;
        else if (cfg && f.rowPath.length) {
          try {
            if (!provider) throw new Error('there is no HubDB data source (--db)');
            resolveDynamicPage(provider, cfg);
          } catch (e) { dynProblem = `This is a row of the dynamic page ${String(f.page.id)}, but ${(e as Error).message}. HubSpot shows its 404 page here.`; }
        }
        if (template && !dynProblem) { render(res, template, url, {}, cfg, f.page); return; }
      }
    }
    dynProblem ||= blogProblem;
    const notFound = (): void => sendPage(res, 404, page('Not found', `<h1>Nothing at ${escapeHtml(path)}</h1><p>${dynProblem ? escapeHtml(dynProblem) : 'No route or template matches.'} Templates under ${escapeHtml(root)}:</p>${templateList()}`));
    if (hidden(path)) { notFound(); return; }
    const file = inside(root, path.slice(1));
    // A template's own path ("/templates/about.html") renders it.
    if (file && extname(file) === '.html' && isFile(file)) { render(res, path.slice(1), url); return; }
    const template = resolveRoute(root, path);
    if (template) { render(res, template, url); return; }
    // A file under root that isn't a template: a .css or .js file renders
    // through HubL, except a module's own files (inside a .module folder) and
    // node_modules, which `hs upload` leaves out; anything else is served as it is.
    if (file && !isPrivate(file)) {
      let size = -1;
      try { const st = statSync(file); if (st.isFile()) size = st.size; } catch { /* not there */ }
      const rel = relative(root, file).split(sep).join('/');
      const parts = rel.split('/');
      const hubl = ['.css', '.js'].includes(extname(file).toLowerCase()) && !parts.some((p) => p.endsWith('.module') || p === 'node_modules');
      if (size >= 0 && hubl) { sendRendered(req, res, rel, url); return; }
      if (size >= 0) { sendFile(req, res, file, size); return; }
    }
    notFound();
  };

  const server = createServer(handle);

  // Watch the root and the other files; reload once per burst of changes.
  const watchers: FSWatcher[] = [];
  let timer: NodeJS.Timeout | undefined;
  const changed = (): void => { clearTimeout(timer); timer = setTimeout(notify, 50); };
  const add = (w: FSWatcher): void => { w.on('error', (e) => process.stderr.write(`warning: stopped watching for changes: ${e.message}\n`)); watchers.push(w); };
  if (reload) {
    try { add(watch(root, { recursive: true }, changed)); } catch { /* recursive watching isn't supported here */ }
    // Watch each other file's folder, not the file: editors that save by
    // renaming a new file over the old one would leave a file watcher behind.
    const byDir = new Map<string, Set<string>>();
    for (const f of opts.watchFiles ?? []) {
      const full = resolve(f);
      if (within(root, full)) continue;
      const names = byDir.get(dirname(full)) ?? new Set<string>();
      names.add(basename(full));
      byDir.set(dirname(full), names);
    }
    for (const [dir, names] of byDir) {
      if (!existsSync(dir)) continue;
      try { add(watch(dir, (_e, name) => { if (!name || names.has(String(name))) changed(); })); } catch { /* ignore */ }
    }
  }

  return {
    server,
    notify,
    close: () => new Promise((done) => {
      clearTimeout(timer);
      for (const w of watchers) w.close();
      for (const c of clients) c.end();
      clients.clear();
      server.close(() => done());
      server.closeAllConnections?.();
    }),
  };
}
