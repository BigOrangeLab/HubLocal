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
 * A File Manager URL, with no query or fragment. A path with a space, "&" or
 * a quote, which HubSpot's own URLs have percent-encoded, is left alone.
 */
const HUBFS = /^([Hh][Tt][Tt][Pp][Ss]?):\/\/([^/?#"'\s]+)\/hubfs\/([^?#"'\s&<>]*[^/?#"'\s&<>])$/;
/**
 * The portal's own file CDN, https://<portal>.fs1.hubspotusercontent-<hublet>.net/hubfs/<portal>/<path>.
 * Published pages rewrote these as /hubfs/<path> on the page's domain (239
 * images reproduced exactly; 101 more that weren't rewritten, such as SVGs,
 * aren't by the same rule either).
 */
const PORTAL_CDN = /^[Hh][Tt][Tt][Pp][Ss]?:\/\/(\d+)\.fs1\.hubspotusercontent-[\w-]+\.net\/hubfs\/(\d+)\/([^?#"'\s&<>]*[^/?#"'\s&<>])$/;
/** HubSpot's own file hosts: a published page left an <img> on one of these as it was. */
const FILE_HOST = /(^|\.)(hubspotusercontent[\w-]*\.net|hubspot\.net|hubspot\.com)$/i;
/** A domain HubSpot can't be serving (this machine, an IP address, a port): the URLs stay on the file's domain. */
const LOCAL_HOST = /^(localhost|\d+(\.\d+){3}|\[[\d:a-f]*\])(:\d+)?$|:\d+$/i;

/** A comment, or a start tag (its name). */
const NEXT = /<!--|<([A-Za-z][^\s/>]*)/g;
/** Elements whose content is raw text, not markup. */
const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);

/** HubSpot rounds half up: 681 × 0.5 gives 341. */
const scale = (n: number, k: number) => Math.floor(n * k + 0.5);

interface Attr { name: string; value: string; start: number; end: number }

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

/**
 * Read the start tag from `from` (just after "<img") as an HTML parser does:
 * a quote starts a value only right after "=", and the tag ends at the first
 * ">" outside a quoted value. Returns null for a tag that never ends.
 */
function readTag(s: string, from: number): { end: number; attrs: Attr[] } | null {
  const attrs: Attr[] = [];
  let i = from;
  for (;;) {
    while (i < s.length && (isSpace(s[i]) || s[i] === '/')) i++;
    if (i >= s.length) return null;
    if (s[i] === '>') return { end: i + 1, attrs };
    const start = i;
    i++; // the first character is part of the name, even "="
    while (i < s.length && !isSpace(s[i]) && s[i] !== '/' && s[i] !== '>' && s[i] !== '=') i++;
    const name = s.slice(start, i).toLowerCase();
    let j = i;
    while (j < s.length && isSpace(s[j])) j++;
    let value = '';
    if (s[j] === '=') {
      j++;
      while (j < s.length && isSpace(s[j])) j++;
      const q = s[j];
      if (q === '"' || q === "'") {
        const close = s.indexOf(q, j + 1);
        if (close < 0) return null;
        value = s.slice(j + 1, close);
        i = close + 1;
      } else {
        let k = j;
        while (k < s.length && !isSpace(s[k]) && s[k] !== '>') k++;
        value = s.slice(j, k);
        i = k;
      }
    }
    attrs.push({ name, value, start, end: i });
  }
}

/** The tag with srcset and sizes, or the tag as it was when HubSpot leaves it alone. */
export function responsiveImg(tag: string, site: SiteConfig = {}): string {
  const t = /^<img(?=[\s/>])/i.test(tag) ? readTag(tag, 4) : null;
  if (!t || t.end !== tag.length) return tag;
  const get = (n: string) => t.attrs.find((a) => a.name === n); // the first one counts, as in a browser
  if (get('srcset') || get('sizes')) return tag;
  const src = get('src');
  const width = get('width')?.value.trim();
  const heightAttr = get('height');
  let height = heightAttr?.value.trim();
  if (!src || !width || !/^\d+$/.test(width)) return tag;
  // A published page dropped a fractional height (1333.3333333333333) and
  // resized by the width alone (seen once).
  const dropHeight = height !== undefined && /^\d*\.\d+$/.test(height);
  if (dropHeight) height = undefined;
  if (height !== undefined && !/^\d+$/.test(height)) return tag;
  const w = Number(width);
  const h = height === undefined ? null : Number(height);
  if (w <= 0 || h === 0) return tag;
  const pageBase = site.domain && !LOCAL_HOST.test(site.domain) ? `${site.scheme ?? 'https'}://${site.domain}` : null;
  let base: string;
  let path: string;
  const cdn = PORTAL_CDN.exec(src.value.trim());
  if (cdn) {
    // Only the portal's own files, and only when the page has a domain to serve them from.
    if (cdn[1] !== cdn[2] || (site.portalId !== undefined && String(site.portalId) !== cdn[1]) || !pageBase) return tag;
    base = pageBase;
    path = cdn[3];
  } else {
    const m = HUBFS.exec(src.value.trim());
    if (!m || FILE_HOST.test(m[2]) || /:\d+$/.test(m[2])) return tag;
    // On HubSpot the URL is on the page's own domain, whichever of the portal's
    // domains the file was on. Without a domain for the site, or with one only
    // this machine serves, keep the file's.
    base = pageBase ?? `${m[1]}://${m[2]}`;
    path = m[3];
  }
  if (/\.svg$/i.test(path)) return tag;
  const name = path.slice(path.lastIndexOf('/') + 1);
  const url = (k: number) => `${base}/hs-fs/hubfs/${path}?width=${scale(w, k)}${h === null ? '' : `&amp;height=${scale(h, k)}`}&amp;name=${name}`;
  const srcset = STEPS.map((k) => `${url(k)} ${scale(w, k)}w`).join(', ');
  // Edit from the end, so earlier positions stay valid: drop the height, replace the src.
  const last = t.attrs[t.attrs.length - 1];
  const close = tag.slice(last.end); // whitespace, an optional "/", and ">"
  let body = tag.slice(0, last.end);
  const edits = [{ start: src.start, end: src.end, text: `src="${url(1)}"` }];
  if (dropHeight && heightAttr) {
    let start = heightAttr.start;
    while (start > 0 && isSpace(body[start - 1])) start--;
    edits.push({ start, end: heightAttr.end, text: '' });
  }
  for (const e of edits.sort((x, y) => y.start - x.start)) body = body.slice(0, e.start) + e.text + body.slice(e.end);
  return `${body} srcset="${srcset}" sizes="(max-width: ${w}px) 100vw, ${w}px"${/\/\s*>$/.test(close) ? close.trimStart() === '/>' ? close : ' />' : '>'}`;
}

/** Every <img> in a page, outside comments, scripts, styles and textareas, through responsiveImg. */
export function responsiveImages(html: string, site: SiteConfig = {}): string {
  let out = '';
  let last = 0;
  const next = new RegExp(NEXT.source, 'g');
  for (let m = next.exec(html); m; m = next.exec(html)) {
    if (m[0] === '<!--') {
      // "<!-->" and "<!--->" end where they start, as in a browser.
      const rest = html.slice(m.index + 4, m.index + 6);
      if (rest.startsWith('>')) { next.lastIndex = m.index + 5; continue; }
      if (rest === '->') { next.lastIndex = m.index + 6; continue; }
      const e = html.indexOf('-->', m.index + 4);
      next.lastIndex = e < 0 ? html.length : e + 3;
      continue;
    }
    const name = m[1].toLowerCase();
    // Read the whole start tag, so an "<img" inside another tag's attribute value isn't taken for a tag.
    const t = readTag(html, m.index + m[0].length);
    // A quote that never closes runs to the end of the page, as in a browser: nothing after it is a tag.
    if (!t) break;
    if (name === 'img') {
      out += html.slice(last, m.index) + responsiveImg(html.slice(m.index, t.end), site);
      last = t.end;
    }
    next.lastIndex = t.end;
    if (RAW_TEXT.has(name)) {
      // Raw text runs to the element's end tag, or to the end of the page.
      const end = new RegExp(`</${name}(?=[\\s/>])`, 'gi');
      end.lastIndex = t.end;
      const e = end.exec(html);
      next.lastIndex = e ? e.index + e[0].length : html.length;
    }
  }
  return out + html.slice(last);
}

export function registerImages(env: Environment, site: SiteConfig = {}): void {
  // Emails aren't pages; nothing showed what HubSpot does there.
  if (site.pageType === 'email') return;
  env.addFinisher((output, ctx) => {
    // Only HTML pages: a stylesheet, script, JSON or XML template rendered through HubL isn't one.
    const ext = /\.([A-Za-z0-9]+)$/.exec(ctx.page)?.[1].toLowerCase();
    if ((ext && ext !== 'html' && ext !== 'htm') || !/\/hubfs\//.test(output)) return output;
    return responsiveImages(output, site);
  });
}
