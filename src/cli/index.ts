#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
//
// hublocal command-line interface.
//
//   hublocal render <template> [--root DIR] [--db FILE] [--context FILE] [--locale TAG] [--currency CODE] [--timezone ZONE] [--theme-settings FILE] [--site FILE] [--strict] [--raw-html]
//                    [--hubdb-table TABLE [--hubdb-path PATH]] [--blog BLOG [--blog-path PATH]]
//   hublocal render --page ID|PATH [<template>] [render options]
//   hublocal serve [--root DIR] [--port N] [--host HOST] [--routes FILE] [--pages] [--no-reload] [--no-overlay] [render options]
//   hublocal hubdb list [--db FILE]
//   hublocal hubdb import <file.json|file.csv> [--db FILE] [--name NAME] [--id ID] [--replace] [--type col=TYPE ...]
//   hublocal hubdb query <table> [query] [--db FILE]
//   hublocal hubdb pull <table>|--all [--db FILE] [--draft] [--account NAME] [--name NAME] [--id ID]
//   hublocal crm list [--db FILE]
//   hublocal crm import <file.json> [--db FILE] [--replace]
//   hublocal crm query <type> [query] [--db FILE]
//   hublocal crm pull [type ...] [--db FILE] [--account NAME] [--out FILE]
//   hublocal content list [--db FILE]
//   hublocal content import <file.json> [--db FILE] [--replace]
//   hublocal content pull [--db FILE] [--account NAME] [--out FILE]
//   hublocal blog list [--db FILE]
//   hublocal blog import <file.json> [--db FILE] [--replace]
//   hublocal blog pull [--db FILE] [--account NAME] [--out FILE]

import { parseArgs } from 'node:util';
import { readFileSync, existsSync, writeFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, relative, dirname, basename, join, isAbsolute } from 'node:path';
import { createHublEnvironment } from '../hubl/index.ts';
import { SqliteHubDb } from '../providers/hubdb-sqlite.ts';
import { importJson, importCsv, pullTable, pullAllTables, hsCliApi, tokenApi, type ApiGet } from '../providers/hubdb-import.ts';
import type { HubDbColumnType } from '../providers/types.ts';
import { SqliteCrm, crmType } from '../providers/crm-sqlite.ts';
import { importCrmJson, fetchCrm, DEFAULT_CRM_TYPES } from '../providers/crm-import.ts';
import { applyCrmQuery, parseCrmQuery } from '../providers/crm-query.ts';
import { SqliteContent } from '../providers/content-sqlite.ts';
import { importContentJson, fetchContent } from '../providers/content-import.ts';
import { SqliteBlog } from '../providers/blog-sqlite.ts';
import { importBlogJson, fetchBlog } from '../providers/blog-import.ts';
import { BlogIndex, resolveBlogPage } from '../hubl/blog.ts';
import { TemplateError } from '../core/errors.ts';
import { checkSiteConfig, type SiteConfig } from '../hubl/site.ts';
import { createDevServer, checkRoutes, type Route } from '../server/index.ts';
import { resolveDynamicPage } from '../hubl/dynamic-pages.ts';
import { findPage, outsideThemeProblem, pageHubDbTable, pageTemplate, type FoundPage } from '../hubl/page.ts';

const HELP = `hublocal — render HubL templates locally

Usage:
  hublocal render <template> [--root DIR] [--db FILE] [--context FILE] [--locale TAG] [--currency CODE] [--timezone ZONE] [--theme-settings FILE] [--site FILE] [--strict] [--raw-html]
                  [--hubdb-table TABLE [--hubdb-path PATH]] [--blog BLOG [--blog-path PATH]]
  hublocal render --page ID|PATH [<template>] [render options]
  hublocal serve [--root DIR] [--port N] [--host HOST] [--routes FILE] [--pages] [--no-reload] [--no-overlay] [render options]
  hublocal hubdb list [--db FILE]
  hublocal hubdb import <file.json|file.csv> [--db FILE] [--name NAME] [--id ID] [--replace] [--type col=TYPE]...
  hublocal hubdb query <table> [query] [--db FILE]
  hublocal hubdb pull <table>|--all [--db FILE] [--draft] [--account NAME] [--name NAME] [--id ID]
  hublocal crm list [--db FILE]
  hublocal crm import <file.json> [--db FILE] [--replace]
  hublocal crm query <type> [query] [--db FILE]
  hublocal crm pull [type ...] [--db FILE] [--account NAME] [--out FILE]
  hublocal content list [--db FILE]
  hublocal content import <file.json> [--db FILE] [--replace]
  hublocal content pull [--db FILE] [--account NAME] [--out FILE]
  hublocal blog list [--db FILE]
  hublocal blog import <file.json> [--db FILE] [--replace]
  hublocal blog pull [--db FILE] [--account NAME] [--out FILE]

Options:
  --root DIR      Theme / design-manager root for includes (default: the template's folder).
                  A template path that doesn't exist from here is looked up under --root.
  --db FILE       SQLite file holding local HubDB, CRM, blog and content data
                  (default: ./hublocal.sqlite)
  --context FILE  JSON file with template variables
  --locale TAG    Your portal's language, for number and date formatting (default: en-US)
  --currency CODE Your portal's currency, for format_currency_value (default: USD)
  --timezone ZONE Your portal's time zone, for CRM dates, local_dt and year (default: UTC)
  --site FILE     JSON site config: portalId, domain, language, content, request, ... and
                  defaults for locale, currency, timeZone and themeSettings (flags win)
  --theme-settings FILE  JSON file of theme settings, laid over the defaults in fields.json
                  for the theme variable (a theme is a folder with theme.json, inside --root)
  --strict        Fail on the first warning
  --raw-html      Print the template's markup as it renders, not written out again as a
                  published HubSpot page has it (lower-case names, quoted attributes, ...)
  --hubdb-table TABLE  render: render as a HubDB dynamic page of TABLE (name or id)
  --hubdb-path PATH    render: the row's path ("ada", or "parent/child" for a child table's row);
                  without it, the listing page
  --page ID|PATH  render: a page pulled with "content pull", by id or URL path ("/about",
                  "/events/boston" for a dynamic page's row), with the values saved in its
                  editor. Its template is its templatePath under --root, unless you name one
  --pages         serve: render pulled pages at their own URL paths
  --blog BLOG     render: render as a page of this blog (an id, or "default")
  --blog-path PATH  render: the path under the blog: a post's slug, "tag/news",
                  "author/ada", "page/2", "archive/2026/11" or "all"; without it, the listing
  --port N        serve: port to listen on (default: 3000)
  --host HOST     serve: address to listen on (default: 127.0.0.1, this computer only)
  --routes FILE   serve: JSON of URL paths to templates, such as {"/": "templates/home.html"}
  --no-reload     serve: don't reload the browser when files change
  --no-overlay    serve: don't show render warnings in the page
  --replace       Replace tables that already exist when importing
  --type col=T    Column type for CSV import, e.g. --type category=SELECT
  --name NAME     hubdb import, hubdb pull: store a single table under this name
  --id ID         Table id to use when the file has none (hs hubdb fetch files don't)
  --all           hubdb pull: every table in the account
  --draft         hubdb pull: copy the draft version of the tables, not the published one
  --account NAME  hubdb pull, crm pull, content pull, blog pull: use this HubSpot CLI account ("hs api"), not a token
  --out FILE      crm pull, content pull, blog pull: write a snapshot file (for crm/content/blog import) instead of the database

serve renders a template for each URL: a route from --routes, else
templates/<path>.html, <path>.html or <path>/index.html ("/" is home.html or
index.html). Other files under --root are served too, so get_asset_url paths
load; .css and .js files render through HubL first, as on HubSpot. /__hublocal lists the templates.

hubdb import reads HubSpot API responses, the JSON written by "hs hubdb fetch"
(which has no table or row ids), or CSV.
hubdb pull keeps HubSpot's ids. It uses HUBSPOT_ACCESS_TOKEN (a service key or
private app token with the hubdb scope) or, with --account, the HubSpot CLI's login.
crm pull copies records, property definitions and associations (read-only) for
the types named (default: ${DEFAULT_CRM_TYPES.join(', ')}). The token needs the
matching crm.objects.*.read and crm.schemas.*.read scopes.
blog pull copies blogs, published and draft posts, authors and tags (read-only);
the token needs the content scope.
`;

const DEFAULT_DB = 'hublocal.sqlite';

/** A row as JSON. Foreign rows are followed two levels deep, so tables that refer to each other still print. */
function plainRow(v: unknown, depth = 0): unknown {
  if (Array.isArray(v)) return v.map((x) => plainRow(x, depth));
  if (!v || typeof v !== 'object') return v;
  const o = v as Record<string, unknown>;
  if ('hs_id' in o && depth >= 2) return { hs_id: o.hs_id, hs_name: o.hs_name ?? null };
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(o)) out[k] = plainRow(o[k], 'hs_id' in o ? depth + 1 : depth);
  return out;
}

/** --id: a positive whole number, as HubSpot table ids are. */
function idOption(v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v) || Number(v) < 1 || !Number.isSafeInteger(Number(v))) fail(`--id must be a positive whole number, got "${v}"`);
  return Number(v);
}

function isDir(p: string): boolean {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

function fail(msg: string): never {
  process.stderr.write(`hublocal: ${msg}\n`);
  process.exit(1);
}

async function main(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      root: { type: 'string' },
      db: { type: 'string' },
      id: { type: 'string' },
      all: { type: 'boolean', default: false },
      account: { type: 'string' },
      context: { type: 'string' },
      locale: { type: 'string' },
      currency: { type: 'string' },
      timezone: { type: 'string' },
      'theme-settings': { type: 'string' },
      site: { type: 'string' },
      strict: { type: 'boolean', default: false },
      name: { type: 'string' },
      replace: { type: 'boolean', default: false },
      type: { type: 'string', multiple: true },
      draft: { type: 'boolean', default: false },
      out: { type: 'string' },
      port: { type: 'string' },
      host: { type: 'string' },
      routes: { type: 'string' },
      'hubdb-table': { type: 'string' },
      'hubdb-path': { type: 'string' },
      page: { type: 'string' },
      pages: { type: 'boolean', default: false },
      blog: { type: 'string' },
      'blog-path': { type: 'string' },
      'no-reload': { type: 'boolean', default: false },
      'no-overlay': { type: 'boolean', default: false },
      'raw-html': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [cmd, sub, ...rest] = positionals;
  if (values.help || !cmd) { process.stdout.write(HELP); return; }
  const dbPath = values.db ?? DEFAULT_DB;
  // Rendering and querying only read the database: never create one, or write a schema into some other file.
  const openExisting = (): SqliteHubDb => {
    if (!existsSync(dbPath)) fail(`no database at ${dbPath}; create one with "hublocal hubdb import", "hublocal hubdb pull", "hublocal crm import", "hublocal crm pull", "hublocal content import", "hublocal content pull", "hublocal blog import" or "hublocal blog pull", or pass --db`);
    return new SqliteHubDb(dbPath, { readOnly: true });
  };

  type Site = SiteConfig & { locale?: string; currency?: string; timeZone?: string; themeSettings?: Record<string, unknown> };
  const readSite = (): Site => {
    if (!values.site) return {};
    try { return checkSiteConfig(JSON.parse(readFileSync(values.site, 'utf8'))); } catch (e) { fail(`--site ${values.site}: ${(e as Error).message}`); }
  };
  /** The page --page names, from the database. */
  let found: FoundPage | null = null;
  /** Environment options from the flags and the site config (flags win). */
  const envOptions = () => {
    const hubdb = values.db !== undefined || existsSync(dbPath) ? openExisting() : undefined;
    const crm = hubdb ? new SqliteCrm(dbPath, { readOnly: true }) : undefined;
    const content = hubdb ? new SqliteContent(dbPath, { readOnly: true }) : undefined;
    const blog = hubdb ? new SqliteBlog(dbPath, { readOnly: true }) : undefined;
    const site = readSite();
    if (values.page !== undefined) {
      if (!content) fail('--page needs a database with pulled pages: pass --db, or run "hublocal content pull"');
      found = findPage(content, values.page);
      if (!found) fail(`--page ${values.page}: no page with that id or URL path in ${dbPath}; "hublocal content list" shows the pages there`);
      for (const o of found.others) process.stderr.write(`warning: --page ${values.page}: page ${String(o.id)} has the same path; using page ${String(found.page.id)} (${String(found.page.currentState ?? found.page.state ?? '')}). Give an id to pick another\n`);
    }
    // A dynamic page's own table, unless --hubdb-table names one.
    const pageTable = found ? pageHubDbTable(found.page) : null;
    if (values['hubdb-path'] !== undefined && values['hubdb-table'] === undefined && !pageTable) fail(found ? `--hubdb-path needs --hubdb-table: page ${String(found.page.id)} isn't a HubDB dynamic page` : '--hubdb-path needs --hubdb-table');
    if (found && found.rowPath.length && values['hubdb-path'] !== undefined) fail(`--page ${values.page} already names a row of a dynamic page; leave out --hubdb-path`);
    const table = values['hubdb-table'] ?? pageTable ?? undefined;
    if (table !== undefined) {
      // As in routes: a table id, or the name (an id wins when both match).
      site.dynamicPage = { table, path: values['hubdb-path'] ?? found?.rowPath ?? '' };
      const what = values['hubdb-table'] !== undefined ? `--hubdb-table ${table}${values['hubdb-path'] ? ` --hubdb-path ${values['hubdb-path']}` : ''}` : `--page ${values.page}`;
      if (!hubdb) fail(`${what} needs a database: pass --db, or create hublocal.sqlite`);
      try { resolveDynamicPage(hubdb, site.dynamicPage); } catch (e) { fail(`${what}: ${(e as Error).message} (HubSpot would show its 404 page)`); }
    }
    const timeZone = values.timezone ?? site.timeZone;
    if (timeZone) { try { new Intl.DateTimeFormat('en-US', { timeZone }); } catch { fail(`${values.timezone ? '--timezone' : `timeZone in ${values.site}`} ${timeZone} isn't a time zone; use an IANA id such as America/New_York`); } }
    if (values['blog-path'] !== undefined && values.blog === undefined) fail('--blog-path needs --blog (a blog id, or "default")');
    if (values.blog !== undefined && (found || table !== undefined)) fail(`--blog renders a blog page, so it can't go with ${found ? '--page' : '--hubdb-table'}`);
    if (values.blog !== undefined) {
      site.blogPage = { blog: values.blog, path: values['blog-path'] ?? '' };
      if (!blog) fail('--blog needs a database: pass --db, or create hublocal.sqlite');
      try { resolveBlogPage(new BlogIndex(blog, { scheme: 'https', domain: 'localhost', timeZone }), site.blogPage); } catch (e) { fail(`--blog ${values.blog}${values['blog-path'] ? ` --blog-path ${values['blog-path']}` : ''}: ${(e as Error).message} (HubSpot would show its 404 page)`); }
    }
    let themeSettings: Record<string, unknown> | undefined = site.themeSettings;
    if (values['theme-settings']) {
      try { themeSettings = JSON.parse(readFileSync(values['theme-settings'], 'utf8')); } catch (e) { fail(`--theme-settings ${values['theme-settings']}: ${(e as Error).message}`); }
      if (typeof themeSettings !== 'object' || themeSettings === null || Array.isArray(themeSettings)) fail(`--theme-settings ${values['theme-settings']} should hold a JSON object, such as {"colors": {"primary": {"color": "#336699"}}}`);
    }
    return { strict: values.strict, locale: values.locale ?? site.locale, currency: values.currency ?? site.currency, timeZone, themeSettings, site, page: found?.page, providers: { hubdb, crm, content, blog }, normalizeHtml: !values['raw-html'] };
  };

  if (cmd === 'serve') {
    if (sub) fail(`serve takes no folder; use --root ${sub}`);
    if (values['hubdb-table'] !== undefined || values['hubdb-path'] !== undefined) fail('--hubdb-table and --hubdb-path are for render; in serve, add "hubdbTable" to a route in --routes');
    if (values.page !== undefined) fail('--page is for render; in serve, add "page" to a route in --routes, or pass --pages to serve every pulled page at its own path');
    if (values.blog !== undefined || values['blog-path'] !== undefined) fail('--blog and --blog-path are for render; in serve, add "blog" to a route in --routes');
    const root = resolve(values.root ?? '.');
    if (!existsSync(root)) fail(`no such folder: ${root}`);
    const port = values.port === undefined ? 3000 : Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) fail(`--port must be a whole number from 0 to 65535, got "${values.port}"`);
    const host = values.host ?? '127.0.0.1';
    // Routes are read again on every request too; a broken file keeps the last good routes.
    const readRoutes = (): Record<string, Route> => checkRoutes(JSON.parse(readFileSync(values.routes!, 'utf8')));
    let lastRoutes: Record<string, Route> = {};
    if (values.routes) {
      try { lastRoutes = readRoutes(); } catch (e) { fail(`--routes ${values.routes}: ${(e as Error).message}`); }
    }
    const routes = values.routes ? (): Record<string, Route> => {
      try { lastRoutes = readRoutes(); } catch (e) { process.stderr.write(`warning: --routes ${values.routes}: ${(e as Error).message}\n`); }
      return lastRoutes;
    } : undefined;
    const { site: _site, ...env } = envOptions();
    // The site and context files are read again on every request, so edits apply without a restart.
    const readJson = (f: string, what: string): Record<string, unknown> => {
      try { return JSON.parse(readFileSync(f, 'utf8')); } catch (e) { process.stderr.write(`warning: ${what} ${f}: ${(e as Error).message}\n`); return {}; }
    };
    const siteNow = (): SiteConfig => {
      if (!values.site) return {};
      try { return checkSiteConfig(JSON.parse(readFileSync(values.site, 'utf8'))); } catch (e) { process.stderr.write(`warning: --site ${values.site}: ${(e as Error).message}\n`); return {}; }
    };
    if (values.pages && !env.providers.content) fail('--pages needs a database with pulled pages: pass --db, or run "hublocal content pull"');
    const dev = createDevServer({
      root, routes, env, site: siteNow, pages: values.pages,
      context: values.context ? () => readJson(values.context!, '--context') : undefined,
      reload: !values['no-reload'], overlay: !values['no-overlay'],
      watchFiles: [values.site, values.context, values.routes, values.db ?? (existsSync(dbPath) ? dbPath : undefined)].filter((f): f is string => !!f).map((f) => resolve(f)),
      privateFiles: [dbPath, values.site, values.context, values.routes, values['theme-settings']].filter((f): f is string => !!f).map((f) => resolve(f)),
      allowedHosts: values.host && !/^[\d.:]+$|^\[/.test(values.host) ? [values.host] : [],
    });
    dev.server.on('error', (e) => fail(`can't listen on ${host}:${port}: ${(e as Error).message}`));
    dev.server.listen(port, host, () => {
      const a = dev.server.address();
      const shown = typeof a === 'object' && a ? `http://${host.includes(':') ? `[${host}]` : host}:${a.port}/` : String(a);
      process.stdout.write(`hublocal serving ${root} at ${shown} (templates: ${shown}__hublocal)\n`);
    });
    return;
  }

  if (cmd === 'render') {
    const opts = envOptions();
    let tpl: string | undefined = sub;
    if (!tpl && opts.page) {
      tpl = pageTemplate(opts.page) ?? undefined;
      if (!tpl) fail(`--page ${values.page}: the page has no templatePath; name the template to render it with`);
      if (!values.root) fail(`--page ${values.page}: give --root, the design manager's top level, where the page's template ${tpl} is`);
      if (!existsSync(resolve(values.root, tpl))) {
        // A page built on a theme from outside the portal's files (@hubspot/growth, a marketplace theme).
        const outside = outsideThemeProblem(tpl);
        if (outside) fail(`--page ${values.page}: ${outside} (--root ${values.root})`);
        fail(`--page ${values.page}: the page's template ${tpl} isn't under --root ${values.root}; --root should be the design manager's top level (the folder "hs fetch" wrote), or name the template to use`);
      }
    }
    if (!tpl) fail('render needs a template path, or --page');
    let file = resolve(tpl);
    if (!existsSync(file) && values.root && existsSync(resolve(values.root, tpl))) file = resolve(values.root, tpl);
    if (!existsSync(file)) fail(`no such file: ${tpl}${values.root ? ` (also looked under ${values.root})` : ''}`);
    // Compare real paths: on macOS /var is a link to /private/var, and the
    // working directory comes back resolved while --root may not be. Only the
    // folder is resolved: a template that is itself a link keeps its name, and
    // the loader checks where it points, as it does for includes.
    file = join(realpathSync(dirname(file)), basename(file));
    if (values.root && !isDir(values.root)) fail(`no such directory: --root ${values.root}`);
    const root = realpathSync(resolve(values.root ?? dirname(file)));
    const env = createHublEnvironment({ root, ...opts });
    const vars = values.context ? JSON.parse(readFileSync(values.context, 'utf8')) : {};
    const name = relative(root, file).split('\\').join('/');
    if (name.startsWith('..') || isAbsolute(name)) fail(`template must be inside --root (${root})`);
    try {
      const res = env.getTemplate(name).renderWithDetails(vars);
      process.stdout.write(res.output);
      for (const w of res.warnings) process.stderr.write(`warning: ${w.template ?? ''}${w.line ? `:${w.line}` : ''} ${w.message}\n`);
    } catch (e) {
      if (e instanceof TemplateError) fail(e.message);
      throw e;
    }
    return;
  }

  if (cmd === 'hubdb') {
    const warn = (m: string) => process.stderr.write(`warning: ${m}\n`);
    switch (sub) {
      case 'list': {
        const db = openExisting();
        for (const t of db.listTables()) {
          process.stdout.write(`${t.id}\t${t.name}\t${t.rowCount} rows\t${t.columns.map((c) => `${c.name}:${c.type}`).join(', ')}\n`);
        }
        return;
      }
      case 'import': {
        const file = rest[0];
        if (!file) fail('hubdb import needs a file');
        const id = idOption(values.id);
        const text = readFileSync(file, 'utf8');
        const db = new SqliteHubDb(dbPath);
        if (/\.csv$/i.test(file)) {
          const types: Record<string, HubDbColumnType> = {};
          for (const t of values.type ?? []) {
            const [col, type] = t.split('=');
            if (!col || !type) fail(`--type must look like column=TYPE, got "${t}"`);
            types[col] = type.toUpperCase() as HubDbColumnType;
          }
          const name = values.name ?? basename(file).replace(/\.csv$/i, '').toLowerCase().replace(/[^a-z0-9_]+/g, '_');
          const t = importCsv(db, text, { name, types, id, replace: values.replace });
          process.stdout.write(`Imported ${t.name} (${t.rowCount} rows) into ${dbPath}\n`);
        } else {
          for (const t of importJson(db, JSON.parse(text), { name: values.name, id, replace: values.replace, onWarning: warn })) {
            process.stdout.write(`Imported ${t.name} (${t.rowCount} rows) into ${dbPath}\n`);
          }
        }
        return;
      }
      case 'query': {
        const [table, query] = rest;
        if (!table) fail('hubdb query needs a table name or id');
        const db = openExisting();
        process.stdout.write(JSON.stringify(plainRow(db.getRows(table, query ?? '')), null, 2) + '\n');
        return;
      }
      case 'pull': {
        const table = rest[0];
        if (!table && !values.all) fail('hubdb pull needs a table name or id, or --all');
        if (table && values.all) fail('give a table or --all, not both');
        let get: ApiGet;
        if (values.account) get = hsCliApi(values.account);
        else {
          const token = process.env.HUBSPOT_ACCESS_TOKEN;
          if (!token) fail('set HUBSPOT_ACCESS_TOKEN to a service key or private app token with the hubdb scope, or pass --account <name> to use the HubSpot CLI\'s login');
          get = tokenApi(token);
        }
        if (values.all && (values.name !== undefined || values.id !== undefined)) fail('--name and --id only work when pulling a single table');
        const opts = { get, draft: values.draft, replace: true, name: values.name, id: idOption(values.id), onWarning: warn };
        const db = new SqliteHubDb(dbPath);
        const pulled = values.all ? await pullAllTables(db, opts) : [await pullTable(db, table!, opts)];
        for (const t of pulled) process.stdout.write(`Pulled ${t.name} (${t.rowCount} rows) into ${dbPath}\n`);
        return;
      }
    }
    fail(`unknown hubdb command "${sub ?? ''}"; try list, import, query or pull`);
  }

  if (cmd === 'crm') {
    switch (sub) {
      case 'list': {
        if (!existsSync(dbPath)) fail(`no database at ${dbPath}; create one with "hublocal crm import" or "hublocal crm pull", or pass --db`);
        const db = new SqliteCrm(dbPath, { readOnly: true });
        const types = db.types();
        if (!types.length) process.stderr.write(`no CRM data in ${dbPath}; load some with "hublocal crm import" or "hublocal crm pull"\n`);
        for (const t of types) process.stdout.write(`${t}\t${db.listRecords(t).length} records\t${db.properties(t).length} properties\n`);
        return;
      }
      case 'import': {
        const file = rest[0];
        if (!file) fail('crm import needs a snapshot file');
        const res = importCrmJson(new SqliteCrm(dbPath), JSON.parse(readFileSync(file, 'utf8')), { replace: values.replace });
        for (const t of res.types) process.stdout.write(`Imported ${t.records} ${t.type} records (${t.properties} properties) into ${dbPath}\n`);
        process.stdout.write(`Imported ${res.associations} associations\n`);
        return;
      }
      case 'query': {
        const [type, query] = rest;
        if (!type) fail('crm query needs an object type, such as contact');
        if (!existsSync(dbPath)) fail(`no database at ${dbPath}; create one with "hublocal crm import" or "hublocal crm pull", or pass --db`);
        const db = new SqliteCrm(dbPath, { readOnly: true });
        if (!db.types().includes(crmType(type))) fail(`no ${type} records or properties in ${dbPath}; types are singular (contact, company), and "hublocal crm list" shows what's there`);
        const records = db.listRecords(type);
        const defs = new Map(db.properties(type).map((d) => [d.name, d]));
        const q = parseCrmQuery(query ?? '', (p) => p === 'id' || p === 'hs_object_id' || defs.has(p) || records.some((r) => p in r.properties),
          (p) => ['date', 'datetime'].includes(defs.get(p)?.type ?? ''));
        for (const w of q.warnings) process.stderr.write(`warning: ${w}\n`);
        process.stdout.write(JSON.stringify(applyCrmQuery(records, q, defs), null, 2) + '\n');
        return;
      }
      case 'pull': {
        let get: ApiGet;
        if (values.account) get = hsCliApi(values.account);
        else {
          const token = process.env.HUBSPOT_ACCESS_TOKEN;
          if (!token) fail('set HUBSPOT_ACCESS_TOKEN to a service key or private app token with CRM read scopes, or pass --account <name> to use the HubSpot CLI\'s login');
          get = tokenApi(token, undefined, undefined, { forbidden: 'the token needs read scopes for these CRM objects', notFound: 'no such object type; check the name, or use a custom object\'s full name' });
        }
        const snap = await fetchCrm(get, rest.length ? rest : DEFAULT_CRM_TYPES, (m) => process.stderr.write(`${m}\n`));
        if (values.out) {
          writeFileSync(values.out, JSON.stringify(snap, null, 1) + '\n');
          process.stdout.write(`Wrote ${values.out}\n`);
          return;
        }
        const res = importCrmJson(new SqliteCrm(dbPath), snap, { replace: true });
        for (const t of res.types) process.stdout.write(`Pulled ${t.records} ${t.type} records into ${dbPath}\n`);
        return;
      }
    }
    fail(`unknown crm command "${sub ?? ''}"; try list, import, query or pull`);
  }

  if (cmd === 'content') {
    switch (sub) {
      case 'list': {
        if (!existsSync(dbPath)) fail(`no database at ${dbPath}; create one with "hublocal content import" or "hublocal content pull", or pass --db`);
        const db = new SqliteContent(dbPath, { readOnly: true });
        const pages = db.list('page');
        const files = db.list('file');
        if (!pages.length && !files.length) process.stderr.write(`no pages or files in ${dbPath}; load some with "hublocal content import" or "hublocal content pull"\n`);
        for (const p of pages) process.stdout.write(`page\t${String(p.id)}\t${String(p.name ?? '')}\n`);
        for (const f of files) process.stdout.write(`file\t${String(f.id)}\t${String(f.name ?? '')}\n`);
        return;
      }
      case 'import': {
        const file = rest[0];
        if (!file) fail('content import needs a snapshot file: {"pages": [...], "files": [...]}');
        let data: unknown;
        try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { fail(`content import ${file}: ${(e as Error).message}`); }
        try {
          const res = importContentJson(new SqliteContent(dbPath), data, { replace: values.replace });
          process.stdout.write(`Imported ${res.pages} pages and ${res.files} files into ${dbPath}\n`);
        } catch (e) { fail(`content import ${file}: ${(e as Error).message}`); }
        return;
      }
      case 'pull': {
        let get: ApiGet;
        if (values.account) get = hsCliApi(values.account);
        else {
          const token = process.env.HUBSPOT_ACCESS_TOKEN;
          if (!token) fail('set HUBSPOT_ACCESS_TOKEN to a service key or private app token with the content and files scopes, or pass --account <name> to use the HubSpot CLI\'s login');
          get = tokenApi(token, undefined, undefined, { forbidden: 'the token needs the content and files scopes', notFound: 'that API isn\'t available on this portal' });
        }
        const snap = await fetchContent(get, (m) => process.stderr.write(`${m}\n`));
        if (values.out) {
          writeFileSync(values.out, JSON.stringify(snap, null, 1) + '\n');
          process.stdout.write(`Wrote ${values.out}\n`);
          return;
        }
        const res = importContentJson(new SqliteContent(dbPath), snap, { replace: true });
        process.stdout.write(`Pulled ${res.pages} pages and ${res.files} files into ${dbPath}\n`);
        return;
      }
    }
    fail(`unknown content command "${sub ?? ''}"; try list, import or pull`);
  }

  if (cmd === 'blog') {
    switch (sub) {
      case 'list': {
        if (!existsSync(dbPath)) fail(`no database at ${dbPath}; create one with "hublocal blog import" or "hublocal blog pull", or pass --db`);
        const db = new SqliteBlog(dbPath, { readOnly: true });
        const blogs = db.list('blog');
        if (!blogs.length) process.stderr.write(`no blogs in ${dbPath}; load some with "hublocal blog import" or "hublocal blog pull"\n`);
        const posts = db.list('post');
        for (const b of blogs) process.stdout.write(`${b.id}\t${String(b.data.slug ?? '')}\t${String(b.data.name ?? '')}\t${posts.filter((p) => String(p.data.contentGroupId) === b.id).length} posts\n`);
        process.stdout.write(`${db.list('author').length} authors, ${db.list('tag').length} tags\n`);
        return;
      }
      case 'import': {
        const file = rest[0];
        if (!file) fail('blog import needs a snapshot file');
        let data: unknown;
        try { data = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { fail(`blog import ${file}: ${(e as Error).message}`); }
        let res;
        try { res = importBlogJson(new SqliteBlog(dbPath), data, { replace: values.replace }); } catch (e) { fail(`blog import ${file}: ${(e as Error).message}`); }
        process.stdout.write(`Imported ${res.blogs} blogs, ${res.posts} posts, ${res.authors} authors and ${res.tags} tags into ${dbPath}\n`);
        return;
      }
      case 'pull': {
        let get: ApiGet;
        if (values.account) get = hsCliApi(values.account);
        else {
          const token = process.env.HUBSPOT_ACCESS_TOKEN;
          if (!token) fail('set HUBSPOT_ACCESS_TOKEN to a service key or private app token with the content scope, or pass --account <name> to use the HubSpot CLI\'s login');
          get = tokenApi(token, undefined, undefined, { forbidden: 'the token needs the content scope', notFound: 'that API isn\'t available on this portal' });
        }
        const snap = await fetchBlog(get, (m) => process.stderr.write(`${m}\n`));
        if (values.out) {
          writeFileSync(values.out, JSON.stringify(snap, null, 1) + '\n');
          process.stdout.write(`Wrote ${values.out}\n`);
          return;
        }
        const res = importBlogJson(new SqliteBlog(dbPath), snap, { replace: true });
        process.stdout.write(`Pulled ${res.blogs} blogs, ${res.posts} posts, ${res.authors} authors and ${res.tags} tags into ${dbPath}\n`);
        return;
      }
    }
    fail(`unknown blog command "${sub ?? ''}"; try list, import or pull`);
  }

  fail(`unknown command "${cmd}"; run hublocal --help`);
}

main(process.argv.slice(2)).catch((e) => fail((e as Error).message));
