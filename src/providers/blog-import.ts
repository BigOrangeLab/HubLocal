// SPDX-License-Identifier: GPL-3.0-or-later
//
// Loading blog data into the SQLite store: from a snapshot file, or straight
// from a portal's CMS v3 blog APIs (read-only; needs the "content" scope).
//
// Snapshot format (what `hublocal blog pull --out` writes and `blog import` reads):
//
//   {
//     "blogs":   [ { "id": "1", "name": "News", "slug": "news", "absoluteUrl": "https://www.example.com/news" } ],
//     "posts":   [ { "id": "11", "contentGroupId": "1", "name": "Hello", "slug": "news/hello",
//                    "blogAuthorId": "21", "tagIds": [31], "postBody": "<p>...</p>",
//                    "publishDate": "2026-11-02T15:00:00Z", "state": "PUBLISHED" } ],
//     "authors": [ { "id": "21", "displayName": "Ada Lovelace", "slug": "ada-lovelace" } ],
//     "tags":    [ { "id": "31", "name": "Releases", "slug": "releases" } ]
//   }
//
// Each list may also be an API response ({"results": [...]}), so responses can
// be pasted in. Field names are the API's; see docs/blog.md.

import { allPages, type ApiGet } from './hubdb-import.ts';
import type { SqliteBlog } from './blog-sqlite.ts';
import type { BlogKind } from './types.ts';

type Obj = Record<string, unknown>;
export interface BlogSnapshot { blogs?: Obj[]; posts?: Obj[]; authors?: Obj[]; tags?: Obj[] }

const KEYS: Array<[keyof BlogSnapshot, BlogKind]> = [['blogs', 'blog'], ['posts', 'post'], ['authors', 'author'], ['tags', 'tag']];

const ENDPOINTS: Record<BlogKind, string> = {
  blog: '/cms/v3/blog-settings/settings?limit=100',
  post: '/cms/v3/blogs/posts?limit=100',
  author: '/cms/v3/blogs/authors?limit=100',
  tag: '/cms/v3/blogs/tags?limit=100',
};

export type BlogImportResult = Record<keyof BlogSnapshot, number>;

/** Load a snapshot. With `replace`, each kind the snapshot has is cleared first. */
export function importBlogJson(store: SqliteBlog, data: unknown, opts: { replace?: boolean } = {}): BlogImportResult {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !KEYS.some(([k]) => k in data)) {
    throw new Error('a blog snapshot needs "blogs", "posts", "authors" or "tags", such as {"blogs": [...], "posts": [...]}');
  }
  const snap = data as Record<string, unknown>;
  const out: BlogImportResult = { blogs: 0, posts: 0, authors: 0, tags: 0 };
  for (const [key, kind] of KEYS) {
    const raw = snap[key];
    if (raw === undefined) continue;
    const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' && Array.isArray((raw as Obj).results) ? (raw as Obj).results as unknown[] : null;
    if (!list) throw new Error(`"${key}" should be a list, or an API response with "results"`);
    if (opts.replace) store.clear(kind);
    store.put(kind, list as Obj[]);
    out[key] = list.length;
  }
  return out;
}

/** Read every blog, post, author and tag from a portal. */
export async function fetchBlog(get: ApiGet, log: (msg: string) => void = () => {}): Promise<BlogSnapshot> {
  const snap: BlogSnapshot = {};
  for (const [key, kind] of KEYS) {
    snap[key] = await allPages(get, ENDPOINTS[kind]);
    log(`${key}: ${snap[key]!.length}`);
  }
  return snap;
}
