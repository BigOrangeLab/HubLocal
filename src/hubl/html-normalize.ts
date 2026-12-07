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

const isBlank = (s: string) => /^[ \t\n\r\f]*$/.test(s); // ASCII whitespace only, as an HTML parser counts it

/** Regexes for a raw-text element's end tag, one per name. */
const endTags = new Map<string, RegExp>();
const endTag = (name: string) => {
  let re = endTags.get(name);
  if (!re) endTags.set(name, re = new RegExp(`</${name}(?=[\\s/>])`, 'gi'));
  return re;
};
/** Where `name`'s end tag starts, from `from`, or the end of the page. */
function findEnd(html: string, name: string, from: number): number {
  const re = endTag(name);
  re.lastIndex = from;
  const m = re.exec(html);
  return m ? m.index : html.length;
}

/** Elements whose content is text (entities decoded and escaped again), not markup. */
const RCDATA = new Set(['textarea', 'title']);

/**
 * The page written out as a published HubSpot page has it. `warn` hears
 * about markup it leaves as written (a tag that never ends).
 */
export function normalizeHtml(html: string, warn: (message: string) => void = () => {}): string {
  let out = '';
  let text = '';
  let i = 0;
  // Where we are in the document's skeleton, for the whitespace HTML parsing
  // drops or moves: 'start' until the first token tells a document (a
  // doctype or <html>) from a fragment.
  let phase: 'start' | 'in-html' | 'body' | 'after-body' = 'start';
  let document = false; // a doctype, <html> or <body> was seen: close it at the end
  let element = false; // an element was written (a later doctype is ignored)
  let moved = ''; // whitespace after </body>, which goes back inside the body
  /** Write buffered text. `next` is what comes after it: 'skeleton' for a doctype or <html>, before which whitespace goes. */
  const flushText = (next: 'skeleton' | 'other' = 'other') => {
    if (!text) return;
    if (isBlank(text)) {
      if (phase === 'in-html' || (phase === 'start' && next === 'skeleton')) { text = ''; return; }
      if (phase === 'after-body') { moved += text; text = ''; return; }
    }
    if (phase === 'after-body') { out += moved; moved = ''; } // content after </body> goes into the body, in order
    out += escapeKeeping(text, false);
    text = '';
  };
  const beforeToken = () => { if (phase === 'after-body') { out += moved; moved = ''; } };
  while (i < html.length) {
    if (html[i] !== '<') { const n = html.indexOf('<', i); const end = n < 0 ? html.length : n; text += html.slice(i, end); i = end; continue; }
    if (html.startsWith('<!--', i)) {
      flushText();
      // "<!-->" and "<!--->" end where they start.
      const close = html.startsWith('>', i + 4) ? i + 5 : html.startsWith('->', i + 4) ? i + 6 : (() => { const e = html.indexOf('-->', i + 4); return e < 0 ? html.length : e + 3; })();
      beforeToken();
      out += html.slice(i, close);
      i = close;
      continue;
    }
    if (html[i + 1] === '!' || html[i + 1] === '?') {
      const close = html.indexOf('>', i);
      const end = close < 0 ? html.length : close + 1;
      const body = html.slice(i + 2, close < 0 ? html.length : close);
      const doctype = /^doctype(?:\s+([^\s>]*)(.*))?$/is.exec(html[i + 1] === '!' ? body : '');
      if (doctype) {
        flushText('skeleton');
        // Written in lower case when it's only a name; one with a public or
        // system id is kept as written. One after an element is dropped.
        if (!element) {
          document = true;
          out += doctype[2] && doctype[2].trim() ? html.slice(i, end) : `<!doctype ${(doctype[1] ?? 'html').toLowerCase()}>`;
        }
      } else {
        // <?xml ...?> and other <!...> markup is a comment, as an HTML parser reads it.
        flushText();
        beforeToken();
        out += `<!--${html[i + 1] === '?' ? '?' : ''}${body}-->`;
      }
      i = end;
      continue;
    }
    if (html[i + 1] === '/' && /[A-Za-z]/.test(html[i + 2] ?? '')) {
      const close = html.indexOf('>', i);
      if (close < 0) { flushText(); warn('The page ends inside an end tag; it is left as written'); out += html.slice(i); i = html.length; break; }
      const name = /^<\/([^\s/>]+)/.exec(html.slice(i, close + 1))![1].toLowerCase();
      flushText();
      i = close + 1;
      if (name === 'body' || name === 'html') { phase = 'after-body'; continue; }
      beforeToken();
      out += `</${name}>`;
      continue;
    }
    if (/[A-Za-z]/.test(html[i + 1] ?? '')) {
      const t = readStartTag(html, i + 1);
      if (!t) {
        // An HTML parser drops a tag that never ends (an unclosed quote), and
        // everything after it. That would empty the rest of the page, so it's
        // left as written instead.
        flushText();
        warn('A tag never ends (an unclosed quote, or no ">"), so the rest of the page is left as written; HubSpot drops it');
        out += html.slice(i);
        i = html.length;
        break;
      }
      flushText(t.name === 'html' ? 'skeleton' : 'other');
      if (phase === 'start') phase = t.name === 'html' ? 'in-html' : 'body'; // a fragment has no skeleton
      else if (phase === 'in-html' && t.name !== 'head') phase = 'body';
      if (t.name === 'html' || t.name === 'body') document = true;
      beforeToken();
      out += writeTag(t);
      element = true;
      i = t.end;
      if (phase === 'in-html' && t.name === 'head') phase = 'body';
      if (RAW_TEXT.has(t.name)) {
        const stop = findEnd(html, t.name, i);
        out += html.slice(i, stop);
        i = stop;
      } else if (RCDATA.has(t.name)) {
        const stop = findEnd(html, t.name, i);
        out += escapeKeeping(html.slice(i, stop), false);
        i = stop;
      }
      continue;
    }
    text += '<';
    i++;
  }
  flushText();
  if (phase === 'after-body' || document) out += `${moved}</body></html>`;
  return out;
}

export function registerHtmlNormalize(env: Environment): void {
  env.addFinisher((output, ctx) => {
    // Only HTML pages, as for File Manager images: not stylesheets, scripts or JSON rendered through HubL.
    const ext = /\.([A-Za-z0-9]+)$/.exec(ctx.page)?.[1].toLowerCase();
    if (ext && ext !== 'html' && ext !== 'htm') return output;
    return normalizeHtml(output, (m) => ctx.warn(m));
  });
}
