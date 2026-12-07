// SPDX-License-Identifier: GPL-3.0-or-later
//
// A published HubSpot page is the rendered template parsed as HTML and
// written out again, the way jsoup does it (#107). Template previews aren't:
// they print the template's markup as it is. This writes a finished page out
// the same way, token by token, without building a tree:
//
// - tag and attribute names in lower case, SVG included (viewBox → viewbox,
//   linearGradient → lineargradient);
// - attributes double-quoted, a repeated one dropped (the first wins);
//   an attribute written without a value stays bare, and one written as ""
//   (or as its own name) is bare only if it's an HTML boolean attribute;
// - no "/" on void elements (<br>, <img ...>), " />" on an unknown element
//   written self-closing (an SVG <path ... />), no whitespace before ">";
// - text with &, < and > escaped and a no-break space as &nbsp;, attribute
//   values with & and " escaped (and &nbsp;); other characters as
//   themselves (&#39; becomes ', &rsquo; becomes ’);
// - script, style and other raw-text elements, and comments, as written;
// - <!DOCTYPE html> as <!doctype html>; whitespace before <html> and <head>
//   dropped, and whitespace after </body> moved inside the body.
//
// Measured on 61 published pages against HubLocal's renders of them. Not
// done: repairing mis-nested elements (a <p> inside a <p>, a heading inside
// a heading), which needs a tree builder; entities this file doesn't know
// are left as written rather than escaped.

import type { Environment } from '../core/environment.ts';
import { decodeEntities } from './sanitize.ts';

/** Elements with no content or end tag. */
const VOID = new Set(['area', 'base', 'basefont', 'bgsound', 'br', 'col', 'embed', 'frame', 'hr', 'img', 'input', 'keygen', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
/** Elements whose content is raw text, written as it is. */
const RAW_TEXT = new Set(['script', 'style', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);
/** HTML elements: a self-closing "/" on one of these is ignored. Anything else (SVG, custom) keeps " />". */
const HTML_ELEMENTS = new Set([
  'a', 'abbr', 'address', 'area', 'article', 'aside', 'audio', 'b', 'base', 'bdi', 'bdo', 'blockquote', 'body', 'br', 'button', 'canvas',
  'caption', 'cite', 'code', 'col', 'colgroup', 'data', 'datalist', 'dd', 'del', 'details', 'dfn', 'dialog', 'div', 'dl', 'dt', 'em',
  'embed', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'head', 'header', 'hgroup', 'hr',
  'html', 'i', 'iframe', 'img', 'input', 'ins', 'kbd', 'label', 'legend', 'li', 'link', 'main', 'map', 'mark', 'menu', 'meta', 'meter',
  'nav', 'noscript', 'object', 'ol', 'optgroup', 'option', 'output', 'p', 'param', 'picture', 'pre', 'progress', 'q', 'rp', 'rt',
  'ruby', 's', 'samp', 'script', 'search', 'section', 'select', 'slot', 'small', 'source', 'span', 'strong', 'style', 'sub', 'summary',
  'sup', 'table', 'tbody', 'td', 'template', 'textarea', 'tfoot', 'th', 'thead', 'time', 'title', 'tr', 'track', 'u', 'ul', 'var',
  'video', 'wbr', 'center', 'font', 'big', 'strike', 'tt', 'frame', 'frameset', 'noframes', 'marquee', 'xmp', 'noembed', 'plaintext',
]);
/** jsoup's boolean attributes: written bare when their value is empty or their own name. */
const BOOLEAN = new Set([
  'allowfullscreen', 'async', 'autofocus', 'checked', 'compact', 'declare', 'default', 'defer', 'disabled', 'formnovalidate', 'hidden',
  'inert', 'ismap', 'itemscope', 'multiple', 'muted', 'nohref', 'noresize', 'noshade', 'novalidate', 'nowrap', 'open', 'readonly',
  'required', 'reversed', 'seamless', 'selected', 'sortable', 'truespeed', 'typemustmatch',
]);

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';

/** Text or an attribute value with its entities decoded, except ones this file doesn't know, which stay as written. */
function escapeKeeping(s: string, attr: boolean): string {
  let out = '';
  let last = 0;
  const re = /&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi;
  const esc = (t: string) => {
    let r = t.replace(/&/g, '&amp;').replace(/ /g, '&nbsp;');
    r = attr ? r.replace(/"/g, '&quot;') : r.replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return r;
  };
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const decoded = decodeEntities(m[0]);
    out += esc(s.slice(last, m.index)) + (decoded === m[0] ? m[0] : esc(decoded));
    last = m.index + m[0].length;
  }
  return out + esc(s.slice(last));
}

interface Tag { name: string; attrs: Array<{ name: string; value: string | null }>; selfClosing: boolean; end: number }

/** A start tag from `from` (just after "<"), read as an HTML tokenizer does; null if it never ends. */
function readStartTag(s: string, from: number): Tag | null {
  let i = from;
  while (i < s.length && !isSpace(s[i]) && s[i] !== '/' && s[i] !== '>') i++;
  const name = s.slice(from, i).toLowerCase();
  const attrs: Tag['attrs'] = [];
  let selfClosing = false;
  for (;;) {
    while (i < s.length && isSpace(s[i])) i++;
    if (i >= s.length) return null;
    if (s[i] === '>') return { name, attrs, selfClosing, end: i + 1 };
    if (s[i] === '/') { i++; selfClosing = s[i] === '>'; continue; }
    selfClosing = false;
    const start = i;
    i++; // the first character is part of the name, even "="
    while (i < s.length && !isSpace(s[i]) && s[i] !== '/' && s[i] !== '>' && s[i] !== '=') i++;
    const attrName = s.slice(start, i).toLowerCase();
    let j = i;
    while (j < s.length && isSpace(s[j])) j++;
    let value: string | null = null;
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
    if (!attrs.some((a) => a.name === attrName)) attrs.push({ name: attrName, value });
  }
}

function writeTag(t: Tag): string {
  let out = `<${t.name}`;
  for (const a of t.attrs) {
    if (a.value === null) out += ` ${a.name}`;
    else if (BOOLEAN.has(a.name) && (a.value === '' || a.value.toLowerCase() === a.name)) out += ` ${a.name}`;
    else out += ` ${a.name}="${escapeKeeping(a.value, true)}"`;
  }
  if (VOID.has(t.name)) return `${out}>`;
  return t.selfClosing && !HTML_ELEMENTS.has(t.name) ? `${out} />` : `${out}>`;
}

/** The page written out as a published HubSpot page has it. */
export function normalizeHtml(html: string): string {
  let out = '';
  let text = '';
  let i = 0;
  // Where we are in the document's skeleton, for the whitespace HTML parsing drops or moves.
  let phase: 'start' | 'in-html' | 'body' | 'after-body' = 'start';
  let moved = ''; // whitespace after </body>, which goes back inside the body
  const flushText = () => {
    if (!text) return;
    if ((phase === 'start' || phase === 'in-html') && !text.trim()) { text = ''; return; }
    if (phase === 'after-body' && !text.trim()) { moved += text; text = ''; return; }
    out += escapeKeeping(text, false);
    text = '';
  };
  while (i < html.length) {
    const c = html[i];
    if (c !== '<') { const n = html.indexOf('<', i); const end = n < 0 ? html.length : n; text += html.slice(i, end); i = end; continue; }
    if (html.startsWith('<!--', i)) {
      flushText();
      // "<!-->" and "<!--->" end where they start.
      const end = html.startsWith('>', i + 4) ? i + 5 : html.startsWith('->', i + 4) ? i + 6 : (() => { const e = html.indexOf('-->', i + 4); return e < 0 ? html.length : e + 3; })();
      out += html.slice(i, end);
      i = end;
      continue;
    }
    const doctype = /^<!doctype\s+html\s*>/i.exec(html.slice(i, i + 40));
    if (doctype) { text = ''; out += '<!doctype html>'; i += doctype[0].length; continue; }
    if (html[i + 1] === '/' && /[A-Za-z]/.test(html[i + 2] ?? '')) {
      const close = html.indexOf('>', i);
      if (close < 0) { text += html.slice(i); break; }
      const name = /^<\/([^\s/>]+)/.exec(html.slice(i, close + 1))![1].toLowerCase();
      flushText();
      if (name === 'body') { phase = 'after-body'; i = close + 1; continue; }
      if (name === 'html') { phase = 'after-body'; i = close + 1; continue; }
      out += `</${name}>`;
      i = close + 1;
      continue;
    }
    if (/[A-Za-z]/.test(html[i + 1] ?? '')) {
      const t = readStartTag(html, i + 1);
      if (!t) { text += html.slice(i); break; }
      if (phase === 'start') phase = t.name === 'html' ? 'in-html' : 'body'; // a fragment has no skeleton
      else if (phase === 'in-html' && t.name !== 'head') phase = 'body';
      else if (t.name === 'body' && phase !== 'after-body') phase = 'body';
      flushText();
      out += writeTag(t);
      i = t.end;
      if (phase === 'in-html' && t.name === 'head') phase = 'body';
      if (RAW_TEXT.has(t.name) && !VOID.has(t.name)) {
        const end = new RegExp(`</${t.name}(?=[\\s/>])`, 'i').exec(html.slice(i));
        const stop = end ? i + end.index : html.length;
        out += html.slice(i, stop);
        i = stop;
      }
      continue;
    }
    text += '<';
    i++;
  }
  flushText();
  if (phase === 'after-body') out += `${moved}</body></html>`;
  return out;
}

export function registerHtmlNormalize(env: Environment): void {
  env.addFinisher((output, ctx) => {
    // Only HTML pages, as for File Manager images: not stylesheets, scripts or JSON rendered through HubL.
    const ext = /\.([A-Za-z0-9]+)$/.exec(ctx.page)?.[1].toLowerCase();
    if (ext && ext !== 'html' && ext !== 'htm') return output;
    return normalizeHtml(output);
  });
}
