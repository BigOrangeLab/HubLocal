// SPDX-License-Identifier: GPL-3.0-or-later
//
// Responsive File Manager images. On a published HubSpot page, an <img> whose
// src is a File Manager file (https://<domain>/hubfs/<path>) and that has a
// width attribute is served resized: its src becomes the /hs-fs/ resizing
// URL at that width, and it gets a srcset at half, one, one and a half, two,
// two and a half and three times the width, and a matching sizes. This holds
// for every such <img> on the page, from a template, a module or rich text.
// The rules below follow some 450 such images on published pages; what they
// didn't show is listed in docs/fidelity.md.

import type { Environment } from '../core/environment.ts';
import type { SiteConfig } from './site.ts';

/** The multiples of the width in the srcset, smallest first. */
const STEPS = [0.5, 1, 1.5, 2, 2.5, 3];

/**
 * Text HubSpot doesn't treat as markup (comments, scripts, styles, textareas),
 * or an <img> tag. Attribute values may hold ">" but not "<", so a stray
 * quote can't make one tag run on into the next; such a tag is left alone.
 */
const TOKEN = /<!--[\s\S]*?-->|<(script|style|textarea)\b[\s\S]*?<\/\1\s*>|<img\b(?:[^<>"']|"[^"<]*"|'[^'<]*')*>/gi;
const ATTR = /\s([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
/** A File Manager URL on one of the portal's domains, with no query or fragment. */
const HUBFS = /^(https?):\/\/([^/?#"]+)\/hubfs\/([^?#"]+)$/i;
/** HubSpot's own file hosts: a published page left an <img> on one of these as it was. */
const FILE_HOST = /(^|\.)(hubspotusercontent[\w-]*\.net|hubspot\.net|hubspot\.com)$/i;

/** HubSpot rounds half up: 681 × 0.5 gives 341. */
const scale = (n: number, k: number) => Math.floor(n * k + 0.5);

function attributes(tag: string): Map<string, { value: string; quoted: boolean; at: number; end: number }> {
  const out = new Map<string, { value: string; quoted: boolean; at: number; end: number }>();
  const body = tag.slice(4); // after "<img"
  for (const m of body.matchAll(ATTR)) {
    const name = m[1].toLowerCase();
    if (out.has(name)) continue; // the first one counts, as in a browser
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    out.set(name, { value, quoted: m[2] !== undefined || m[3] !== undefined, at: 4 + m.index, end: 4 + m.index + m[0].length });
  }
  return out;
}

/** The tag with srcset and sizes, or the tag as it was when HubSpot leaves it alone. */
export function responsiveImg(tag: string, site: SiteConfig = {}): string {
  const a = attributes(tag);
  if (a.has('srcset') || a.has('sizes')) return tag;
  const src = a.get('src');
  const width = a.get('width')?.value.trim();
  const height = a.get('height')?.value.trim();
  if (!src || !width || !/^\d+$/.test(width) || (height !== undefined && !/^\d+$/.test(height))) return tag;
  const w = Number(width);
  const h = height === undefined ? null : Number(height);
  if (w <= 0 || h === 0) return tag;
  const m = HUBFS.exec(src.value.trim());
  if (!m || FILE_HOST.test(m[2]) || /:\d+$/.test(m[2]) || /\.svg$/i.test(m[3])) return tag;
  // On HubSpot the URL is on the page's own domain, whichever of the portal's
  // domains the file was on. Without a domain for the site, keep the file's.
  const base = site.domain ? `${site.scheme ?? 'https'}://${site.domain}` : `${m[1]}://${m[2]}`;
  const path = m[3];
  const name = path.slice(path.lastIndexOf('/') + 1);
  const url = (k: number) => `${base}/hs-fs/hubfs/${path}?width=${scale(w, k)}${h === null ? '' : `&amp;height=${scale(h, k)}`}&amp;name=${name}`;
  const srcset = STEPS.map((k) => `${url(k)} ${scale(w, k)}w`).join(', ');
  const close = /\s*\/>$/.test(tag) ? tag.match(/\s*\/>$/)![0] : '>';
  const head = tag.slice(0, src.at) + ` src="${url(1)}"` + tag.slice(src.end, tag.length - close.length);
  return `${head} srcset="${srcset}" sizes="(max-width: ${w}px) 100vw, ${w}px"${close}`;
}

export function registerImages(env: Environment, site: SiteConfig = {}): void {
  // Emails aren't pages; nothing showed what HubSpot does there.
  if (site.pageType === 'email') return;
  env.addFinisher((output) => {
    if (!/\/hubfs\//i.test(output)) return output;
    return output.replace(TOKEN, (t) => (/^<img/i.test(t) ? responsiveImg(t, site) : t));
  });
}
