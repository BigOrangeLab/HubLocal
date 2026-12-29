// SPDX-License-Identifier: GPL-3.0-or-later
//
// Page and site variables HubSpot defines for every page: content, request,
// page_meta, hub_id/portal_id, html_lang, builtin_body_classes and the
// is_in_* flags. Values come from a site config (--site site.json, or the
// `site` option) with local defaults; template variables (--context) still
// win, since scope is looked up before globals.
//
// The shapes follow a template preview on a HubSpot portal (case
// site_shapes): content.id is a number, publish_date a date, created and
// updated milliseconds, state "DRAFT" in a preview; page_meta has each name
// in camelCase and snake_case; request.query_dict, headers and cookies are
// dicts. The values there are portal data, so only shapes are checked.

import { posix } from 'node:path';
import type { Environment, RenderContext } from '../core/environment.ts';
import { HUBL_OBJECT } from './functions.ts';
import { checkMenus, type MenuConfig } from './menus.ts';
import { currentDynamicPage, rowMeta, type DynamicPageConfig, type RowMeta } from './dynamic-pages.ts';
import type { BlogPageConfig } from './blog.ts';
import { MetaField, unwrapMetaField, PAGE_META_NAME, PAGE_META_ROW, BODY_CLASSES } from './meta-field.ts';
import { SITE_SETTINGS_DEFAULTS } from './site-settings-defaults.ts';
import { copyTree } from './theme.ts';
import { beanPropertyName, JAVA_BEAN, JAVA_TYPE, repr, TO_JSON, TO_STRING } from '../core/runtime.ts';

type Values = Record<string, unknown>;

/** The site config: everything optional. */
export interface SiteConfig {
  /** The portal (hub) id: hub_id and portal_id (default 0). */
  portalId?: number;
  /** The data center the portal is hosted on: "na1" (default), "na2", "eu1", ... It picks HubSpot's video player host. */
  hublet?: string;
  /** The page's domain, such as "www.example.com". */
  domain?: string;
  /** "https" (default) or "http". */
  scheme?: string;
  /** The domain's content language, such as "en" or "fr-ca", for html_lang. (content.language is none in a template preview; set it in content.) */
  language?: string;
  /** Text direction for html_lang_dir ("rtl"); none by default, as on HubSpot. */
  languageDirection?: string;
  /** Page type for builtin_body_classes: "landing" (default, as a template preview shows), "site" or "blog". */
  pageType?: string;
  /** Fields laid over content (id, name, html_title, slug, meta_description, ...). */
  content?: Values;
  /** Fields laid over request (path, query, headers, cookies, ...). */
  request?: Values;
  /** Fields laid over page_meta. */
  pageMeta?: Values;
  /** Other global variables, such as site_settings or brand_settings. */
  variables?: Values;
  /** Fields laid over site_settings (a DomainSettings object), such as companyName or primaryAccentColor. */
  siteSettings?: Values;
  /** Fields laid over brand_settings (the portal's brand kit), such as primaryColor or logos. */
  brandSettings?: Values;
  /** Navigation menus by name, for menu() and {% menu %}: a list of items ({label, url, children, ...}), or {id, items}. */
  menus?: Record<string, MenuConfig>;
  /** A HubDB dynamic page: the page's table, and the row path from the URL ("ada", or "parent/child" with child tables). */
  dynamicPage?: DynamicPageConfig;
  /** follow_me_links(): the portal's social accounts, as a list of dicts. */
  followMeLinks?: Values[];
  /** Render as a blog page: a blog id (or "default") and the path under it ("", "my-post", "tag/news", ...). See docs/blog.md. */
  blogPage?: BlogPageConfig;
}

const isObj = (v: unknown): v is Values => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Mark an object as one of HubSpot's Java objects: type() gives "unknown" for it. */
export function hublObject<T extends Values>(o: T): T {
  Object.defineProperty(o, HUBL_OBJECT, { value: true, enumerable: false });
  return o;
}

/** Mark an object as a Java bean as well: snake_case names read the camelCase fields, and it has no dict methods. */
export function javaBean<T extends Values>(o: T, type: string, toString: () => string): T {
  hublObject(o);
  Object.defineProperty(o, JAVA_BEAN, { value: true, enumerable: false });
  Object.defineProperty(o, JAVA_TYPE, { value: type, enumerable: false });
  Object.defineProperty(o, TO_STRING, { value: toString, enumerable: false });
  return o;
}

/**
 * Lay `given` over `base`. Names are read in camelCase (company_name is
 * companyName), so a given snake_case name sets the camelCase field, and any
 * snake_case twin HubSpot also lists (custom_404 beside custom404).
 */
function layBean(base: Values, given: unknown): Values {
  // Copies, so a render that changes a list or dict ({% do site_settings.body.update(...) %}) changes only its own.
  const out: Values = copyTree(base);
  if (!isObj(given)) return out;
  for (const [k, v] of Object.entries(given)) {
    if (k === '__proto__') continue;
    const camel = beanPropertyName(k);
    out[camel] = copyTree(v);
    for (const twin of Object.keys(base)) if (twin !== camel && beanPropertyName(twin) === camel) out[twin] = out[camel];
  }
  return out;
}

/** site_settings: HubSpot's defaults for a new portal, the site's domain, portal id and language, then the given fields. */
export function siteSettingsFor(site: SiteConfig, language: string): Values {
  const domain = site.domain ?? 'localhost';
  const base: Values = { ...SITE_SETTINGS_DEFAULTS, domain, portalId: site.portalId ?? 0, contentLanguage: language, bodyOverrideByDomain: {} };
  const out = layBean(base, site.siteSettings);
  // siteSettings is the portal-wide part: the same fields without the domain.
  const { domain: _d, siteSettings: _s, ...portalWide } = out;
  out.siteSettings = javaBean(portalWide, 'SiteSettings', () => 'SiteSettings[id=null, portalId=null]');
  // HubSpot's |tojson writes siteSettings as null.
  Object.defineProperty(out, TO_JSON, { value: () => ({ ...out, siteSettings: null }), enumerable: false });
  // It prints like this on HubSpot, whatever its fields hold.
  return javaBean(out, 'DomainSettings', () => 'SiteSettings[id=null, portalId=null]');
}

const BRAND_DEFAULTS: Values = {
  accentColor1: null, accentColor2: null, accentColor3: null, bodyFont: null, colors: [], fallbackFont: null,
  favicon: null, favicons: [], fonts: [], logo: null, logos: [], primaryColor: null, primaryFavicon: null,
  primaryFont: null, primaryLogo: null, secondaryColor: null,
};

/** brand_settings: an empty brand kit (as on a new portal), with the given fields laid over it. */
export function brandSettingsFor(site: SiteConfig): Values {
  const out = layBean(BRAND_DEFAULTS, site.brandSettings);
  // Checked only for an empty brand kit; a set value is shown as Optional[value] here, which is a guess.
  const opt = (v: unknown) => (v === null || v === undefined ? 'Optional.empty' : `Optional[${repr(v)}]`);
  const list = (v: unknown) => (Array.isArray(v) ? repr(v) : '[]');
  return javaBean(out, 'BrandSettings', () =>
    `BrandSettings{logos=${list(out.logos)}, favicons=${list(out.favicons)}, colors=${list(out.colors)}, fonts=${list(out.fonts)}, primaryColor=${opt(out.primaryColor)}, secondaryColor=${opt(out.secondaryColor)}, accentColor1=${opt(out.accentColor1)}, accentColor2=${opt(out.accentColor2)}, primaryLogo=${opt(out.primaryLogo)}, primaryFavicon=${opt(out.primaryFavicon)}}`);
}

/** The slug for a page template: its file name without the extension ("templates/about.html" is "about"). */
function slugFor(page: string): string {
  return posix.basename(page).replace(/\.[^.]*$/, '');
}

function parseQuery(q: string): Values {
  const out: Values = {};
  for (const part of q.replace(/^\?/, '').split('&')) {
    if (!part) continue;
    const i = part.indexOf('=');
    const dec = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch { return s; } };
    const k = dec(i < 0 ? part : part.slice(0, i));
    if (k === '__proto__') continue;
    out[k] = dec(i < 0 ? '' : part.slice(i + 1));
  }
  return out;
}

export function contentFor(ctx: RenderContext, site: SiteConfig, page: Values | null = null): Values {
  const now = Date.now();
  // A blog page's own fields (the post), then the site's content over them.
  const given = { ...(page ?? {}), ...(isObj(site.content) ? site.content : {}) };
  const slug = typeof given.slug === 'string' ? given.slug : slugFor(ctx.page);
  const domain = site.domain ?? 'localhost';
  const scheme = site.scheme ?? 'https';
  return hublObject({
    id: 1,
    name: null,
    html_title: '',
    title: '',
    absolute_url: `${scheme}://${domain}/${slug}`,
    template_path: ctx.page,
    language: null,
    publish_date: new Date(now),
    created: now,
    updated: now,
    slug,
    state: 'DRAFT',
    meta_description: null,
    meta_keywords: null,
    featured_image: '',
    featured_image_alt_text: '',
    author_name: null,
    label: null,
    campaign: null,
    translated_content: {},
    widgets: {},
    widget_containers: {},
    ...(site.pageType === 'email' ? { subject: '', email_type: 'BATCH_EMAIL' } : {}),
    ...given,
    ...rowFields(ctx, site, given),
  });
}

/**
 * What a dynamic page's row changes in content, as published row pages showed
 * (oracle/hubspot/dynamic-check.ts); the listing page keeps the page's own.
 * The title is the row's hs_name, and on a child table's row so is the page's
 * name. The description and image its table maps to meta tags reach page_meta
 * only, so they go along under PAGE_META_ROW.
 */
function rowFields(ctx: RenderContext, site: SiteConfig, given: Values): Values {
  const page = site.dynamicPage ? currentDynamicPage(ctx) : null;
  if (!page?.row) return {};
  const out: Values = { [PAGE_META_ROW]: rowMeta(page) };
  const name = page.row.hs_name;
  if (typeof name !== 'string' || !name.trim()) return out;
  out.html_title = out.title = name;
  if (page.level === 2) {
    // Wrapped only where the page's own name is: on a pulled page.
    out.name = out.label = given.name instanceof MetaField ? new MetaField('name', 'text', name) : name;
    (out as Record<symbol, unknown>)[PAGE_META_NAME] = name;
  }
  return out;
}

function requestFor(content: Values, site: SiteConfig): Values {
  const given = isObj(site.request) ? site.request : {};
  const scheme = site.scheme ?? 'https';
  const domain = typeof given.domain === 'string' ? given.domain : site.domain ?? 'localhost';
  const rawPath = typeof given.path === 'string' ? given.path : String(content.slug ?? '');
  const path = rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
  const query = typeof given.query === 'string' ? given.query.replace(/^\?/, '') : '';
  const pathAndQuery = query ? `${path}?${query}` : path;
  // The given fields first, so the worked-out URL parts stay consistent.
  return hublObject({
    headers: {},
    cookies: {},
    postDict: {},
    referrer: '',
    remote_ip: '127.0.0.1',
    contact: null,
    path_param_dict: {},
    ...given,
    domain, path, query, scheme,
    full_url: `${scheme}://${domain}${pathAndQuery}`,
    path_and_query: pathAndQuery,
    query_dict: parseQuery(query),
  });
}

/** page_meta: the page's SEO fields, each under its camelCase and snake_case name. */
function pageMetaFor(content: Values, site: SiteConfig): Values {
  // page_meta has a field's own value, not the wrapper a template sees in content.
  const s = (v: unknown) => (v === null || v === undefined ? '' : unwrapMetaField(v));
  // HubSpot HTML-escapes the title, description and name here (but not "'"), and leaves the image's fields as they are.
  const e = (v: unknown) => {
    const t = s(v);
    return typeof t === 'string' ? t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;') : t;
  };
  const row: RowMeta = ((content as Record<symbol, unknown>)[PAGE_META_ROW] as RowMeta | undefined) ?? {};
  const fields: Array<[string, string, unknown]> = [
    ['canonicalUrl', 'canonical_url', content.absolute_url],
    ['htmlTitle', 'html_title', e(content.html_title)],
    ['metaDescription', 'meta_description', e(row.description ?? content.meta_description)],
    ['metaKeywords', 'meta_keywords', s(content.meta_keywords)],
    ['name', 'name', e(PAGE_META_NAME in content ? (content as Record<symbol, unknown>)[PAGE_META_NAME] : content.name)],
    ['featuredImageUrl', 'featured_image_url', s(row.image ? row.image.url : content.featured_image)],
    ['featuredImageAltText', 'featured_image_alt_text', s(row.image ? '' : content.featured_image_alt_text)],
    ['featuredImageWidth', 'featured_image_width', row.image?.width ?? 0],
    ['featuredImageHeight', 'featured_image_height', row.image?.height ?? 0],
  ];
  const out: Values = {};
  for (const [camel, snake, v] of fields) { out[camel] = v; out[snake] = v; }
  out.langHeaders = null;
  const given = isObj(site.pageMeta) ? site.pageMeta : {};
  return hublObject({ ...out, ...given });
}

export function registerSite(env: Environment, site: SiteConfig = {}, opts: { locale?: string; pageContent?: (ctx: RenderContext) => Values | null } = {}): void {
  const pageContent = (ctx: RenderContext) => opts.pageContent?.(ctx) ?? null;
  // The content request, page_meta and builtin_body_classes follow: a
  // `content` passed to the render (only the render's own variables, never a
  // loop or set variable of the same name) laid over the defaults.
  const content = (ctx: RenderContext): Values => {
    if (ctx.extras.has('hubl:content')) return ctx.extras.get('hubl:content') as Values;
    const given = ctx.root.vars.get('content');
    const base = contentFor(ctx, site, pageContent(ctx));
    const out = merged(base, given);
    ctx.extras.set('hubl:content', out);
    return out;
  };
  const merged = (base: Values, given: unknown): Values => {
    if (!isObj(given)) return base;
    const slug = typeof given.slug === 'string' ? given.slug : base.slug;
    const scheme = site.scheme ?? 'https';
    const out: Values = { ...base, absolute_url: `${scheme}://${site.domain ?? 'localhost'}/${String(slug)}`, ...given };
    // A given name replaces the page's, so page_meta.name follows it too.
    if ('name' in given) delete (out as Record<symbol, unknown>)[PAGE_META_NAME];
    // Likewise a given description or image, over the ones a dynamic page's row sets.
    const row = (out as Record<symbol, unknown>)[PAGE_META_ROW] as RowMeta | undefined;
    if (row) {
      const { description, image } = row;
      (out as Record<symbol, unknown>)[PAGE_META_ROW] = {
        ...('meta_description' in given ? {} : { description }),
        ...('featured_image' in given ? {} : { image }),
      };
    }
    return out;
  };
  env.addLazyGlobal('content', (ctx) => contentFor(ctx, site, pageContent(ctx)));
  env.addLazyGlobal('request', (ctx) => requestFor(content(ctx), site));
  env.addLazyGlobal('page_meta', (ctx) => pageMetaFor(content(ctx), site));
  // An email has no "-page" classes (hs_email_content).
  env.addLazyGlobal('builtin_body_classes', (ctx) => {
    const own = (content(ctx) as Record<symbol, unknown>)[BODY_CLASSES];
    return typeof own === 'string' ? own : site.pageType === 'email' ? `  hs-content-id-${String(content(ctx).id)} hs-email ` : `  hs-content-id-${String(content(ctx).id)} hs-${site.pageType ?? 'landing'}-page hs-page `;
  });
  const portal = site.portalId ?? 0;
  // site.variables can replace any global of the same name, functions included.
  env.addGlobal('hub_id', portal);
  env.addGlobal('portal_id', portal);
  // The domain's content language, lowercased ("sr-me"), else the locale's.
  const lang = (site.language ?? opts.locale ?? 'en-US').replace(/_/g, '-').toLowerCase();
  env.addGlobal('html_lang', lang);
  // Built for each render, so one render's changes don't reach the next.
  env.addLazyGlobal('site_settings', () => siteSettingsFor(site, lang));
  env.addLazyGlobal('brand_settings', () => brandSettingsFor(site));
  env.addGlobal('html_lang_dir', site.languageDirection ?? null);
  // Locally, a page is never being edited or previewed in HubSpot.
  for (const name of ['is_listing_view', 'is_in_editor', 'is_in_previewer', 'is_in_template_previewer', 'is_in_module_previewer', 'is_in_global_content_editor', 'is_in_theme_editor']) {
    env.addGlobal(name, false);
  }
  env.addGlobal('is_in_page_editor', null);
  env.addGlobal('group', null);
  if (isObj(site.variables)) for (const [k, v] of Object.entries(site.variables)) if (k !== '__proto__') env.addGlobal(k, v);
}

/** Read a site config: an object, with the documented field types. Problems are thrown as messages. */
export function checkSiteConfig(v: unknown): SiteConfig {
  if (!isObj(v)) throw new Error('should hold a JSON object, such as {"portalId": 123, "domain": "www.example.com"}');
  const known = ['portalId', 'hublet', 'domain', 'scheme', 'language', 'languageDirection', 'pageType', 'timeZone', 'locale', 'currency', 'content', 'request', 'pageMeta', 'variables', 'themeSettings', 'menus', 'siteSettings', 'brandSettings', 'dynamicPage', 'followMeLinks', 'blogPage'];
  for (const k of Object.keys(v)) if (!known.includes(k)) throw new Error(`"${k}" isn't a site setting; the settings are ${known.join(', ')}`);
  if (v.portalId !== undefined && !Number.isInteger(v.portalId)) throw new Error('"portalId" should be a whole number');
  if (typeof v.hublet === 'string' && !/^[a-z]{2,4}\d{1,2}$/i.test(v.hublet.trim())) throw new Error(`"hublet" should be a data center's name, such as "na1", "na2" or "eu1", not "${v.hublet}"`);
  for (const k of ['hublet', 'domain', 'scheme', 'language', 'languageDirection', 'pageType', 'timeZone', 'locale', 'currency']) {
    if (v[k] !== undefined && typeof v[k] !== 'string') throw new Error(`"${k}" should be text`);
  }
  for (const k of ['content', 'request', 'pageMeta', 'variables', 'themeSettings', 'siteSettings', 'brandSettings']) {
    if (v[k] !== undefined && !isObj(v[k])) throw new Error(`"${k}" should be an object`);
  }
  if (v.menus !== undefined) checkMenus(v.menus);
  if (v.followMeLinks !== undefined && (!Array.isArray(v.followMeLinks) || !v.followMeLinks.every(isObj))) throw new Error('"followMeLinks" should be a list of objects, such as [{"service": "LinkedIn", "url": "https://www.linkedin.com/company/acme"}]');
  if (v.dynamicPage !== undefined) {
    const d = v.dynamicPage;
    if (!isObj(d) || (typeof d.table !== 'string' && !Number.isInteger(d.table))) throw new Error('"dynamicPage" should be {"table": "team", "path": "ada"}: a HubDB table name or id, and the row\'s path');
    if (d.path !== undefined && typeof d.path !== 'string') throw new Error('"dynamicPage.path" should be text, such as "ada" or "parent/child"');
  }
  if (v.blogPage !== undefined) {
    const b = v.blogPage;
    if (!isObj(b) || (b.blog !== undefined && typeof b.blog !== 'string' && !Number.isInteger(b.blog))) throw new Error('"blogPage" should be {"blog": "default", "path": "my-post"}: a blog id or "default", and the path under the blog');
    if (b.path !== undefined && typeof b.path !== 'string') throw new Error('"blogPage.path" should be text, such as "my-post", "tag/news" or "page/2"');
  }
  return v as SiteConfig;
}
