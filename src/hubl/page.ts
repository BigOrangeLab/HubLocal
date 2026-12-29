// SPDX-License-Identifier: GPL-3.0-or-later
//
// Rendering a page pulled from HubSpot (`hublocal content pull`), with the
// values saved in the page editor. A CMS v3 pages API record holds:
//   templatePath    the page's template, from the design manager's top level
//   widgets         values of the template's {% module "name" %} (and widget)
//                   tags, by name: {"name": {"body": {<field values>}, ...}}
//   layoutSections  the saved content of each {% dnd_area "name" %}: nested
//                   rows and cells, with each module's field values in params
// and the page's own fields (name, htmlTitle, slug, url, ...).
//
// On a published page, the editor's values win over the tag's arguments,
// which win over fields.json defaults; a field missing from the saved values
// keeps its default. The markup of a saved drag-and-drop area is printed as
// src/hubl/dnd.ts prints a template's.

import type { Environment, RenderContext } from '../core/environment.ts';
import type { ContentProvider } from '../providers/types.ts';
import type { SiteConfig } from './site.ts';
import { namelessTagId, parseLiteral, type ArgValue } from './modules.ts';
import { MetaField, PAGE_META_NAME } from './meta-field.ts';

export type PageRecord = Record<string, unknown>;
type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

const pages = new WeakMap<Environment, PageRecord>();

/** Render with this page's saved values (createHublEnvironment's `page` option). */
export function registerPage(env: Environment, page: PageRecord | undefined): void {
  if (page) pages.set(env, page);
}

/** The page being rendered, if any. */
export function currentPage(ctx: RenderContext): PageRecord | undefined {
  return pages.get(ctx.env);
}

const OUTSIDE_PAGE = 'hubl:outside-page';

/**
 * Run `fn` where the page's saved values don't apply: a global partial, whose
 * modules hold the portal's global content rather than the page's.
 */
export function outsidePage<T>(ctx: RenderContext, fn: () => T): T {
  const had = ctx.extras.has(OUTSIDE_PAGE);
  ctx.extras.set(OUTSIDE_PAGE, true);
  try { return fn(); } finally { if (!had) ctx.extras.delete(OUTSIDE_PAGE); }
}

/**
 * The saved field values of the page template's module or widget tag called
 * `name`, or null. Tags inside a module's module.html or a global partial
 * aren't the page's, so they get none.
 */
export function storedWidget(ctx: RenderContext, name: string): Obj | null {
  if (ctx.extras.has(OUTSIDE_PAGE) || namelessTagId(ctx) !== null) return null;
  const widgets = currentPage(ctx)?.widgets;
  if (!isObj(widgets) || !Object.hasOwn(widgets, name)) return null;
  const w = widgets[name];
  return isObj(w) && isObj(w.body) ? w.body : null;
}

/** The saved layout of the dnd_area called `name`, or null. */
export function storedArea(ctx: RenderContext, name: string): Obj | null {
  const sections = currentPage(ctx)?.layoutSections;
  if (!isObj(sections) || !Object.hasOwn(sections, name)) return null;
  const a = sections[name];
  return isObj(a) && Array.isArray(a.rows) ? a : null;
}

/**
 * A saved value as a tag argument would give it, so the same field-type
 * conversion applies. Text that spells a literal is read as one only for a
 * scalar (so a boolean field's "false" is false), never as a dict or list.
 */
export function storedArg(v: unknown): ArgValue {
  if (typeof v === 'string') {
    const lit = parseLiteral(v);
    return { text: v, value: typeof lit === 'object' && lit !== null ? undefined : lit, saved: true };
  }
  return { text: JSON.stringify(v) ?? '', value: v, saved: true };
}

/**
 * Built-in modules saved by module_id alone. The first two are paired with
 * their paths in page records; the others were identified from the markup
 * published pages gave them (widget-type-space and the spacer span, the
 * divider's <hr>, widget-type-form, widget-type-header).
 */
const HUBSPOT_MODULE_IDS: Record<string, string> = {
  1155639: '@hubspot/rich_text',
  1155231: '@hubspot/linked_image',
  1847337: '@hubspot/horizontal_spacer',
  8247500: '@hubspot/divider',
  1155238: '@hubspot/form',
  1155826: '@hubspot/header',
};

const moduleIndexes = new WeakMap<Environment, Map<string, string>>();

/**
 * The module a saved dnd module names: its path, or else its module_id, found
 * in a module's meta.json under the root (`hs fetch` writes module_id there).
 * Returns a path from the root ("/theme/modules/hero"), or null.
 */
export function modulePathById(ctx: RenderContext, id: unknown): string | null {
  if (typeof id !== 'number' && typeof id !== 'string') return null;
  const key = String(id);
  let index = moduleIndexes.get(ctx.env);
  if (!index) {
    index = new Map();
    const loader = ctx.env.loader;
    for (const f of loader?.list?.() ?? []) {
      const m = /^(.*\.module)\/meta\.json$/.exec(f);
      if (!m) continue;
      try {
        const meta = JSON.parse(loader!.resolve(f)?.load() ?? '');
        if (isObj(meta) && (typeof meta.module_id === 'number' || typeof meta.module_id === 'string')) {
          const k = String(meta.module_id);
          if (!index.has(k)) index.set(k, `/${m[1]}`);
        }
      } catch { /* not JSON: not a match */ }
    }
    moduleIndexes.set(ctx.env, index);
  }
  // A module under the root wins, so an id HubLocal maps to a default module
  // by its published markup can't hide the theme's own module with that id.
  return index.get(key) ?? (Object.hasOwn(HUBSPOT_MODULE_IDS, key) ? HUBSPOT_MODULE_IDS[key] : null);
}

// ---------------------------------------------------------------------------
// Finding a page, and its page variables

const trimSlashes = (s: string) => s.replace(/^\/+|\/+$/g, '');
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
/** A path's parts, each decoded once (so an encoded "/" stays inside its part). */
const parts = (path: string) => path.split('/').filter(Boolean).map(decode);

/** A page's URL path, decoded, without slashes at the ends ("" for the home page). */
export function pagePath(p: PageRecord): string {
  if (typeof p.url === 'string' && p.url) {
    try { return parts(new URL(p.url).pathname).join('/'); } catch { /* not a URL */ }
  }
  return trimSlashes(typeof p.slug === 'string' ? p.slug : '');
}

/** A decoded path as a URL path ("/caf%C3%A9/a%2Fb"). */
const urlPath = (segments: string[]) => '/' + segments.filter(Boolean).map(encodeURIComponent).join('/');

/** The HubDB table of a dynamic page, or null. */
export function pageHubDbTable(p: PageRecord): string | null {
  const t = p.dynamicPageHubDbTableId;
  const s = typeof t === 'number' || typeof t === 'string' ? String(t).trim() : '';
  return s && s !== '0' ? s : null;
}

/** Published pages first, then drafts; A/B variants last. */
function rank(p: PageRecord): number {
  const state = String(p.currentState ?? p.state ?? '');
  if (state.includes('VARIANT')) return 3;
  if (state.startsWith('PUBLISHED')) return 0;
  return state === 'DRAFT' ? 2 : 1;
}

export interface FoundPage {
  page: PageRecord;
  /** For a dynamic page's row: the URL parts after the page's own path. */
  rowPath: string[];
  /** Other pages with the same path, which weren't picked. */
  others: PageRecord[];
}

/**
 * Find a pulled page by id (unless `ids` is false), by URL path ("/about",
 * "about", "/caf%C3%A9" or a full URL) or slug. A path below a dynamic page
 * (one with a HubDB table) finds that page and the row's path, decoded. When
 * several pages have the path, a published one wins. Returns null when
 * nothing matches.
 */
export function findPage(provider: ContentProvider, ref: string, opts: { ids?: boolean } = {}): FoundPage | null {
  const r = ref.trim();
  if (opts.ids !== false && /^\d+$/.test(r)) {
    const page = provider.get('page', r.replace(/^0+(?=\d)/, ''));
    if (page) return { page, rowPath: [], others: [] };
  }
  let path = r;
  try { if (/^https?:\/\//i.test(r)) path = new URL(r).pathname; } catch { /* keep it */ }
  const want = parts(path.split(/[?#]/)[0]);
  const key = want.join('/');
  const all = provider.list('page');
  const matches = all.filter((p) => pagePath(p) === key || (typeof p.slug === 'string' && trimSlashes(p.slug) === key));
  if (matches.length) {
    const [page, ...others] = [...matches].sort((a, b) => rank(a) - rank(b));
    return { page, rowPath: [], others };
  }
  // A dynamic page's row: the longest dynamic page path the URL starts with.
  // A dynamic page at the home path has no rows here, or every URL would be one.
  let best: { page: PageRecord; len: number; others: PageRecord[] } | null = null;
  for (const p of [...all].sort((a, b) => rank(a) - rank(b))) {
    if (!pageHubDbTable(p)) continue;
    const own = pagePath(p).split('/').filter(Boolean);
    if (!own.length || own.length >= want.length || !own.every((s, i) => s === want[i])) continue;
    if (!best || own.length > best.len) best = { page: p, len: own.length, others: [] };
    else if (own.length === best.len) best.others.push(p);
  }
  return best ? { page: best.page, rowPath: want.slice(best.len), others: best.others } : null;
}

/** The template a page uses, as a path from the root. */
export function pageTemplate(p: PageRecord): string | null {
  return typeof p.templatePath === 'string' && p.templatePath ? p.templatePath.replace(/^\/+/, '') : null;
}

/**
 * Why a page's template can't be found under the root when it belongs to a
 * theme from outside the portal's design manager files (HubSpot's own,
 * "@hubspot/growth/...", or a marketplace theme, "@marketplace/..."), or null
 * for any other template.
 */
export function outsideThemeProblem(template: string): string | null {
  const m = /^(@[^/]+)\/(.+)$/.exec(template);
  if (!m) return null;
  const parts = m[2].split('/');
  const at = parts.indexOf('templates');
  const rest = at > 0 ? parts.slice(0, at) : parts.length > 1 ? parts.slice(0, 1) : [];
  const theme = rest.length ? `${m[1]}/${rest.join('/')}` : null;
  const whose = m[1] === '@hubspot' ? "HubSpot's own theme" : m[1] === '@marketplace' ? 'a marketplace theme' : `a theme from ${m[1]}`;
  return `the page uses ${whose}${theme ? ` ${theme}` : ''}, which isn't part of your design manager files, so ${template} isn't under the root. Put a copy of it at that path under the root, or name one of your own templates to render the page's saved content with`;
}

const date = (v: unknown): Date | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};

/**
 * The site config for rendering a page: its fields laid over `site.content`;
 * request.path from its URL (a `site.request.path` wins, as serve sets it to
 * the URL being viewed); the domain from its URL and pageType from its kind,
 * unless the site sets them; and for a dynamic page, its HubDB table, unless
 * the site names a dynamic page itself.
 */
export function pageSiteConfig(p: PageRecord, site: SiteConfig = {}): SiteConfig {
  const table = pageHubDbTable(p);
  const dynamicPage = site.dynamicPage ?? (table ? { table, path: '' } : undefined);
  const rowPath = Array.isArray(dynamicPage?.path) ? dynamicPage.path : (dynamicPage?.path ?? '').split('/').filter(Boolean);
  const id = typeof p.id === 'string' && /^\d{1,15}$/.test(p.id) ? Number(p.id) : p.id;
  const slug = typeof p.slug === 'string' ? p.slug : '';
  const published = date(p.publishDate);
  const created = date(p.createdAt ?? p.created);
  const updated = date(p.updatedAt ?? p.updated);
  const tpl = pageTemplate(p);
  // A published page wraps its name (and label, the same field) in a meta-field
  // wrapper, dynamic or not; page_meta.name stays plain (checked on published pages, #36).
  const name = typeof p.name === 'string' ? new MetaField('name', 'text', p.name) : null;
  const content: Obj = {
    id,
    name,
    label: name,
    ...(name ? { [PAGE_META_NAME]: p.name } : {}),
    html_title: p.htmlTitle ?? '',
    title: p.htmlTitle ?? '',
    meta_description: p.metaDescription ?? null,
    slug,
    state: p.state ?? 'DRAFT',
    language: p.language ?? null,
    widgets: isObj(p.widgets) ? p.widgets : {},
    widget_containers: isObj(p.widgetContainers) ? p.widgetContainers : {},
    ...(typeof p.url === 'string' && p.url ? { absolute_url: p.url } : {}),
    ...(tpl ? { template_path: `/${tpl}` } : {}),
    ...(published ? { publish_date: published } : {}),
    ...(created ? { created: created.getTime() } : {}),
    ...(updated ? { updated: updated.getTime() } : {}),
    ...(typeof p.authorName === 'string' ? { author_name: p.authorName } : {}),
    ...(typeof p.featuredImage === 'string' ? { featured_image: p.featuredImage } : {}),
    ...(typeof p.featuredImageAltText === 'string' ? { featured_image_alt_text: p.featuredImageAltText } : {}),
  };
  const path = urlPath([...pagePath(p).split('/'), ...rowPath]);
  const request = isObj(site.request) ? site.request : {};
  const kind = p.subcategory === 'site_page' ? 'site' : p.subcategory === 'landing_page' ? 'landing' : undefined;
  let host: string | undefined;
  try { host = typeof p.url === 'string' && p.url ? new URL(p.url).host : undefined; } catch { /* not a URL */ }
  return {
    ...site,
    ...(site.domain === undefined && host ? { domain: host } : {}),
    ...(dynamicPage ? { dynamicPage } : {}),
    ...(site.pageType === undefined && kind ? { pageType: kind } : {}),
    content: { ...(isObj(site.content) ? site.content : {}), ...content },
    request: { ...request, path: typeof request.path === 'string' ? request.path : path },
  };
}
