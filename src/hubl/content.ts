// SPDX-License-Identifier: GPL-3.0-or-later
//
// Lookups of portal content by id, as a portal's template preview gives them
// (the hs_content_* cases in oracle/hubspot-cases.json):
// - content_by_id(id) is the page as a Java bean (type "unknown", fields in
//   camelCase, so content.html_title reads htmlTitle), printing as
//   "Page <id> <htmlTitle>"; null when there's no such page.
//   template_path gains a leading "/". content_by_ids(ids) is a dict from
//   each found id (a number, as HubSpot's Longs) to its page, in Java
//   HashMap order of the ids, not the order asked; {} when none are found.
//   Both find blog posts (drafts too) and blogs' listing pages as well, when
//   a blog store is loaded (checked on a portal).
// - file_by_id(id) is the file as a Java bean (FileMetadata: type "unknown",
//   fields in camelCase), printing as FileMetadata{id=..., name='...', ...};
//   null without a file. files_by_ids(ids) is a dict from each found id (a
//   Long) to its file, in Java HashMap order; {} when none are found
//   (hs_file_by_id_shape, hs_file_by_id_print).
// - follow_me_links() is [] on a portal without social accounts; the site
//   config's followMeLinks fills it in locally.
// - postal_location geocodes on HubSpot's servers, get_public_template_url_by_id
//   and topic_cluster_by_content_id read portal data HubLocal doesn't hold,
//   and oembed fetches the URL: locally they give HubSpot's empty results
//   (null, "", null, null) with a warning.
// - linkedPageUrl gives modules the URL of the page a link field points to
//   (url.type CONTENT), from the same store.

import type { Environment, RenderContext } from '../core/environment.ts';
import { toStr, splitKwargs } from '../core/runtime.ts';
import type { ContentProvider } from '../providers/types.ts';
import { javaBean, type SiteConfig } from './site.ts';

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const date = (v: unknown): Date | null => {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
};
/** A HubSpot id as a number when it fits, as Java's long prints. */
const idValue = (v: unknown): unknown => (typeof v === 'string' && /^\d{1,15}$/.test(v) ? Number(v) : v);

/** An id argument as the store's key: numbers, numeric strings and Doubles such as 5.0. */
function idKey(v: unknown): string | null {
  const s = toStr(v).trim();
  const digits = /^\d+$/.test(s) ? s : /^\d+\.0+$/.test(s) ? s.replace(/\.0+$/, '') : null;
  return digits === null ? null : digits.replace(/^0+(?=\d)/, '');
}

/**
 * The dict content_by_ids returns: looked up by string like any dict, but its
 * keys() are numbers, as HubSpot's Long keys are, so k + 1 adds.
 */
class IdMap extends Map<string, unknown> {
  clone(): IdMap { return new IdMap(this.entries()); }
  override keys(): MapIterator<string> {
    return [...super.keys()].map(idValue)[Symbol.iterator]() as unknown as MapIterator<string>;
  }
}

/** A page's full URL: the API's url, or the site's domain and the slug. */
function pageUrl(page: Obj, site: SiteConfig): string {
  const slug = typeof page.slug === 'string' ? page.slug : '';
  return typeof page.url === 'string' && page.url ? page.url : `${site.scheme ?? 'https'}://${site.domain ?? 'localhost'}/${slug}`;
}

/** A page from the CMS v3 pages API as HubL's Content bean. */
export function pageContent(page: Obj, site: SiteConfig = {}): Obj {
  const tpl = typeof page.templatePath === 'string' ? page.templatePath : '';
  const created = date(page.createdAt ?? page.created);
  const updated = date(page.updatedAt ?? page.updated);
  const o: Obj = {
    ...page,
    id: idValue(page.id),
    label: page.name ?? null,
    absoluteUrl: pageUrl(page, site),
    templatePath: tpl && !tpl.startsWith('/') ? `/${tpl}` : tpl,
    publishDate: date(page.publishDate),
    created: created ? created.getTime() : null,
    updated: updated ? updated.getTime() : null,
    language: page.language ?? null,
    metaDescription: page.metaDescription ?? null,
  };
  return javaBean(o, 'Page', () => `Page ${toStr(o.id)} ${toStr(page.htmlTitle ?? '')}`);
}

const num = (v: unknown): number | null => (typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);

/**
 * A file from the Files v3 API as HubL's FileMetadata bean, with the fields a
 * portal gives (hs_file_by_id_shape). The portal id comes from the file's
 * URL (/hubfs/<portal>/...), else from the site config.
 */
function fileValue(file: Obj, site: SiteConfig): Obj {
  const url = typeof file.url === 'string' ? file.url : null;
  const portalId = num(/\/hubfs\/(\d+)\//.exec(url ?? '')?.[1]) ?? site.portalId ?? 0;
  const path = typeof file.path === 'string' ? file.path : '';
  const created = date(file.createdAt ?? file.created);
  const updated = date(file.updatedAt ?? file.updated);
  // The Files API says "unknown" where the bean has no encoding (a PDF).
  const encoding = typeof file.encoding === 'string' && file.encoding !== 'unknown' ? file.encoding : null;
  const o: Obj = {
    id: idValue(file.id), portalId, name: file.name ?? null, type: file.type ?? null, fileAccess: null, encoding,
    size: num(file.size), cloudKey: `hubfs/${portalId}${path.startsWith('/') ? '' : '/'}${path}`,
    url, friendlyUrl: url, defaultHostingUrl: file.defaultHostingUrl ?? url, cdnUrl: null, fullUrl: null,
    extension: file.extension ?? null, width: num(file.width), height: num(file.height), path: null,
    altKey: null, title: file.name ?? null, folderId: num(file.parentFolderId), createdAt: null,
    created: created ? created.getTime() : null, updated: updated ? updated.getTime() : null,
    deletedAt: 0, archived: file.archived === true, hidden: false, isHidden: null, md5: null,
    access: FILE_ACCESS[toStr(file.access)] ?? file.access ?? null,
  };
  const q = (v: unknown) => `'${v === null || v === undefined ? 'null' : toStr(v)}'`;
  return javaBean(o, 'FileMetadata', () => `FileMetadata{id=${toStr(o.id)}, portalId=${portalId}, name=${q(o.name)}, type=${q(o.type)}, fileAccess=null, encoding=${q(encoding)}, size=${o.size ?? 'null'}, cloudKey=${q(o.cloudKey)}}`);
}

/** The Files API's access values, as the bean names them (PUBLIC_INDEXABLE was VISIBLE_IN_APP_PUBLIC_TO_ALL_INDEXABLE). */
const FILE_ACCESS: Record<string, string> = {
  PUBLIC_INDEXABLE: 'VISIBLE_IN_APP_PUBLIC_TO_ALL_INDEXABLE',
  PUBLIC_NOT_INDEXABLE: 'VISIBLE_IN_APP_PUBLIC_TO_ALL_NOT_INDEXABLE',
  PRIVATE: 'HIDDEN_PRIVATE',
};

/** Ids in Java HashMap order for Long keys (Long.hashCode is the two halves XORed). */
function longHashOrder(keys: string[]): string[] {
  let cap = 16;
  while (keys.length > cap * 0.75) cap *= 2;
  const buckets: string[][] = Array.from({ length: cap }, () => []);
  for (const k of keys) {
    const v = BigInt.asUintN(64, BigInt(k));
    const h = Number(BigInt.asIntN(32, v ^ (v >> 32n)));
    buckets[(h ^ (h >>> 16)) & (cap - 1)].push(k);
  }
  return buckets.flat();
}

/** Ids from a list, or from one id. */
const idList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

/**
 * Other places content_by_id looks when the page store has no such id: the
 * blog store adds its posts and listing pages (src/hubl/blog.ts).
 */
const extraSources = new WeakMap<Environment, Array<(ctx: RenderContext, id: string) => Obj | null>>();
export function addContentSource(env: Environment, find: (ctx: RenderContext, id: string) => Obj | null): void {
  extraSources.set(env, [...(extraSources.get(env) ?? []), find]);
}
const fromExtra = (ctx: RenderContext, id: string): Obj | null => {
  for (const find of extraSources.get(ctx.env) ?? []) {
    const found = find(ctx, id);
    if (found) return found;
  }
  return null;
};

/** Each environment's page store and site, for linkedPageUrl. */
const stores = new WeakMap<Environment, { provider: ContentProvider | undefined; site: SiteConfig }>();
const WARNED_LINKS = 'content-link-warned';

/**
 * The URL of the page with this id, for a link or url field whose url.type is
 * CONTENT: on a published page HubSpot fills in its href from the linked
 * page. Null, with one warning per module, id and render, when the page isn't loaded.
 * `where` names the module, for the warning.
 */
export function linkedPageUrl(ctx: RenderContext, id: unknown, where: string, line?: number): string | null {
  const store = stores.get(ctx.env);
  const key = idKey(id);
  const found = key === null ? null : store?.provider?.get('page', key) ?? null;
  if (found) return pageUrl(found, store!.site);
  let warned = ctx.extras.get(WARNED_LINKS) as Set<string> | undefined;
  if (!warned) ctx.extras.set(WARNED_LINKS, warned = new Set());
  const shown = key ?? toStr(id);
  if (!warned.has(`${where}\n${shown}`)) {
    warned.add(`${where}\n${shown}`);
    ctx.warn(key === null
      ? `${where}: a link to content "${shown}" isn't an id, so its href is empty`
      : store?.provider
        ? `${where}: a link to page ${key} (url.type CONTENT) gets its href from that page, and there's no page with that id in the database, so href is none (and href_with_scheme keeps what it had); pull it with "hublocal content pull"`
        : `${where}: a link to page ${key} (url.type CONTENT) gets its href from that page, and no pages are loaded, so href is none (and href_with_scheme keeps what it had); import some with "hublocal content import" or "hublocal content pull"`, line);
  }
  return null;
}

export function registerContent(env: Environment, provider: ContentProvider | undefined, site: SiteConfig = {}): void {
  stores.set(env, { provider, site });
  const lookup = (ctx: RenderContext, fn: string, kind: 'page' | 'file', raw: unknown): Obj | null => {
    const key = idKey(raw);
    if (key === null) {
      ctx.warn(`${fn}: "${toStr(raw)}" isn't an id; HubSpot ids are numbers, such as ${fn}(1234567)`);
      return null;
    }
    const found = provider?.get(kind, key) ?? null;
    if (!found && kind === 'page') {
      const extra = fromExtra(ctx, key);
      if (extra) return extra;
    }
    if (!found) {
      ctx.warn(provider
        ? `${fn}(${key}): no ${kind} with that id in the database; HubSpot gives null for a missing ${kind}`
        : `${fn}(${key}): no ${kind}s are loaded${kind === 'page' ? ', and no blog post or listing page has that id' : ''}; import some with "hublocal content import" or "hublocal content pull"`);
      return null;
    }
    return kind === 'page' ? pageContent(found, site) : fileValue(found, site);
  };
  const many = (ctx: RenderContext, fn: string, kind: 'page' | 'file', raw: unknown): Map<string, unknown> => {
    const out = new IdMap();
    if (raw !== null && raw !== undefined && typeof raw === 'object' && !Array.isArray(raw)) {
      ctx.warn(`${fn}: expects a list of ids, such as ${fn}([1234567, 2345678]), so HubSpot gives {}`);
      return out;
    }
    for (const v of idList(raw)) {
      const key = idKey(v);
      if (key === null) { ctx.warn(`${fn}: "${toStr(v)}" isn't an id, so it's skipped; HubSpot ids are numbers`); continue; }
      const found = provider?.get(kind, key);
      const extra = !found && kind === 'page' ? fromExtra(ctx, key) : null;
      if (extra) out.set(key, extra);
      else if (found) out.set(key, kind === 'page' ? pageContent(found, site) : fileValue(found, site));
      else ctx.warn(provider
        ? `${fn}: no ${kind} with id ${key} in the database, so HubSpot leaves it out`
        : `${fn}: no ${kind}s are loaded${kind === 'page' ? `, and no blog post or listing page has id ${key}` : ''}; import some with "hublocal content import" or "hublocal content pull"`);
    }
    // Both are a Java HashMap of Long ids on HubSpot (hs_file_by_id_print; content_by_ids with 16 blog posts on a portal).
    if (out.size > 1) {
      const sorted = new IdMap();
      for (const k of longHashOrder([...Map.prototype.keys.call(out)] as string[])) sorted.set(k, out.get(k));
      return sorted;
    }
    return out;
  };

  env.addGlobal('content_by_id', function (this: RenderContext, id?: unknown) { return lookup(this, 'content_by_id', 'page', id); });
  env.addGlobal('content_by_ids', function (this: RenderContext, ids?: unknown) { return many(this, 'content_by_ids', 'page', ids); });
  env.addGlobal('file_by_id', function (this: RenderContext, id?: unknown) { return lookup(this, 'file_by_id', 'file', id); });
  env.addGlobal('files_by_ids', function (this: RenderContext, ids?: unknown) { return many(this, 'files_by_ids', 'file', ids); });

  env.addGlobal('follow_me_links', function (this: RenderContext) {
    const links = (site as { followMeLinks?: unknown }).followMeLinks;
    return Array.isArray(links) ? links.filter(isObj).map((l) => ({ ...l })) : [];
  });
  env.addGlobal('postal_location', function (this: RenderContext, ...all: unknown[]) {
    const { args } = splitKwargs(all);
    this.warn(`postal_location("${toStr(args[0] ?? '')}"): HubSpot looks the place up on its servers, which HubLocal can't do, so it gives null; pass the coordinates you need through --context`);
    return null;
  });
  env.addGlobal('get_public_template_url_by_id', function (this: RenderContext, id?: unknown) {
    this.warn(`get_public_template_url_by_id(${toStr(id ?? '')}): HubLocal has no portal templates by id, so it gives ""`);
    return '';
  });
  env.addGlobal('topic_cluster_by_content_id', function (this: RenderContext, id?: unknown) {
    this.warn(`topic_cluster_by_content_id(${toStr(id ?? '')}): HubLocal has no topic clusters, so it gives null`);
    return null;
  });
  env.addGlobal('oembed', function (this: RenderContext) {
    this.warn('oembed: HubSpot fetches the URL\'s embed code, and HubLocal never makes network calls, so it gives null');
    return null;
  });
}
