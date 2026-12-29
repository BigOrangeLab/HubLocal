// SPDX-License-Identifier: GPL-3.0-or-later
//
// |sanitize_html: HubSpot's HTML sanitizer, rebuilt from its output on a portal
// (the sanitize_* cases in oracle/hubspot-cases.json). Its behavior matches the
// OWASP Java HTML Sanitizer with a fixed policy: an allowlist of tags and
// attributes, a URL protocol check, rel="noopener noreferrer" on links with a
// target, and a CSS allowlist for style. No code is ported from it.
//
// Well-formed HTML gives the portal's output. Badly nested markup (an <li> with
// no list, a <td> with no table) is repaired more simply than HubSpot does.

import type { Environment } from '../core/environment.ts';
import { isUndefined, SafeString, toStr } from '../core/runtime.ts';

/** Tags that are kept; any other tag is removed and its content kept. */
const KEEP = new Set([
  'a', 'b', 'big', 'blockquote', 'br', 'caption', 'code', 'col', 'colgroup', 'del', 'div', 'em',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'i', 'img', 'ins', 'li', 'ol', 'p', 's', 'small', 'span',
  'strike', 'strong', 'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'tt', 'u', 'ul',
]);

/** Tags removed together with their content. */
const DROP = new Set(['object', 'svg', 'video']);

/** Raw-text tags: their content is never markup. Dropped unless it's kept as text. */
const RAW_DROP = new Set(['script', 'style', 'iframe', 'noscript', 'noembed', 'noframes', 'title']);
const RAW_TEXT = new Set(['textarea', 'xmp']);

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/** Start tags that close an open <p>. */
const CLOSES_P = new Set([
  'address', 'article', 'aside', 'blockquote', 'dd', 'details', 'dir', 'div', 'dl', 'dt', 'fieldset',
  'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr',
  'li', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'ul', 'xmp', 'listing', 'plaintext',
]);

const SCOPES = [
  { names: ['p'], bounds: ['table', 'td', 'th', 'caption'] },
  { names: ['a'], bounds: ['table', 'td', 'th'] },
  { names: ['li'], bounds: ['ul', 'ol', 'table'] },
  { names: ['td', 'th'], bounds: ['tr', 'table'] },
  { names: ['tr'], bounds: ['table'] },
];
const [P_SCOPE, A_SCOPE, LI_SCOPE, CELL_SCOPE, TR_SCOPE] = [0, 1, 2, 3, 4];

const TABLE_PART = new Set(['caption', 'colgroup', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th', 'col']);
const TABLE_ATTRS = ['align', 'colspan', 'rowspan', 'valign'];
const ATTRS: Record<string, string[]> = {
  a: ['href', 'target', 'rel'],
  img: ['src', 'alt', 'width', 'height', 'border'],
  table: TABLE_ATTRS, caption: TABLE_ATTRS, colgroup: TABLE_ATTRS, col: TABLE_ATTRS, thead: TABLE_ATTRS,
  tbody: TABLE_ATTRS, tfoot: TABLE_ATTRS, tr: TABLE_ATTRS, th: TABLE_ATTRS, td: TABLE_ATTRS,
};
const GLOBAL_ATTRS = ['class', 'id', 'style'];
/** Elements dropped (img) or unwrapped (the rest) when no attribute is left. */
const NEEDS_ATTRS = new Set(['a', 'img', 'span']);
/** Elements in which whitespace-only text is dropped. */
const NO_TEXT = new Set(['ul', 'ol', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup']);

import { decodeEntities } from '../core/entities.ts';

export { decodeEntities };

const escText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
const escAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/ /g, '&nbsp;');

// ---- CSS -------------------------------------------------------------------

const SIDES = ['', '-top', '-right', '-bottom', '-left'];
const CSS_PROPS = new Set([
  'background-color', 'border-collapse', 'border-spacing', 'border-radius', 'caption-side', 'clear',
  'color', 'direction', 'empty-cells', 'font', 'font-family', 'font-size', 'font-stretch', 'font-style',
  'font-variant', 'font-weight', 'height', 'letter-spacing', 'line-height', 'list-style',
  'list-style-position', 'list-style-type', 'max-height', 'max-width', 'min-height', 'min-width',
  'outline', 'outline-color', 'outline-style', 'outline-width', 'overflow', 'overflow-x', 'overflow-y',
  'table-layout', 'text-align', 'text-decoration', 'text-indent', 'text-overflow', 'text-shadow',
  'text-transform', 'unicode-bidi', 'vertical-align', 'white-space', 'width', 'word-spacing', 'word-wrap',
  ...SIDES.flatMap((s) => [`margin${s}`, `padding${s}`, `border${s}`, `border${s}-color`, `border${s}-style`, `border${s}-width`]),
]);
const CSS_FUNCTIONS = new Set(['rgb(', 'rgba(', 'hsl(', 'hsla(']);
const GENERIC_FONTS = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'inherit', 'initial']);

/** One declaration's value, normalized the way HubSpot prints it, or "" to drop it. */
function cssValue(prop: string, value: string): string {
  const re = /\s*(?:('[^']*'|"[^"]*")|(-?[a-z][a-z0-9-]*\()|(#[0-9a-z]+)|(-?(?:\d+\.?\d*|\.\d+)(?:%|[a-z]+)?)|(-?[a-z_][a-z0-9_-]*)|(!\s*important)|([,/)]))/iy;
  const out: string[] = [];
  let words: string[] = [];
  const font = prop === 'font-family' || prop === 'font';
  const flushWords = () => {
    if (!words.length) return;
    if (font && !(words.length === 1 && GENERIC_FONTS.has(words[0]))) out.push(`'${words.join(' ')}'`);
    else out.push(...words);
    words = [];
  };
  let depth = 0;
  let i = 0;
  value = value.trim();
  while (i < value.length) {
    re.lastIndex = i;
    const m = re.exec(value);
    if (!m) return '';
    i = re.lastIndex;
    const [, str, fn, hash, num, ident, imp, punct] = m;
    if (ident !== undefined && font && depth === 0) { words.push(ident.toLowerCase()); continue; }
    flushWords();
    if (str !== undefined) out.push(`'${str.slice(1, -1).replace(/['\\]/g, '')}'`);
    else if (fn !== undefined) {
      if (!CSS_FUNCTIONS.has(fn.toLowerCase())) return '';
      depth++;
      out.push(fn.toLowerCase());
    } else if (hash !== undefined) out.push(hash.toLowerCase());
    else if (num !== undefined) out.push(num.toLowerCase());
    else if (ident !== undefined) out.push(ident.toLowerCase());
    else if (imp !== undefined) out.push('!important');
    else {
      if (punct === ')') { if (!depth) return ''; depth--; }
      out.push(punct);
    }
  }
  flushWords();
  return depth ? '' : out.join(' ');
}

function sanitizeStyle(style: string): string {
  const kept: string[] = [];
  for (const decl of style.split(';')) {
    const c = decl.indexOf(':');
    if (c < 0) continue;
    const prop = decl.slice(0, c).trim().toLowerCase();
    if (!CSS_PROPS.has(prop)) continue;
    const v = cssValue(prop, decl.slice(c + 1));
    if (v) kept.push(`${prop}:${v}`);
  }
  return kept.join(';');
}

// ---- URLs and attributes -----------------------------------------------------

/**
 * A URL with an allowed protocol, or undefined. As in the OWASP sanitizer, a
 * ":" before any "/", "?" or "#" marks a protocol. Tabs and newlines are
 * removed first, as browsers do, so "jav\tascript:" can't pass as relative.
 */
function safeUrl(url: string): string | undefined {
  const u = url.replace(/[\t\n\r]/g, '').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '');
  if (/[\x00-\x1f\x7f]/.test(u)) return undefined;
  const colon = u.indexOf(':');
  const stop = u.search(/[/?#]/);
  if (colon >= 0 && (stop < 0 || colon < stop) && !['http', 'https', 'mailto', 'tel'].includes(u.slice(0, colon).toLowerCase())) return undefined;
  return u.replace(/ /g, '%20');
}

function cleanAttrs(tag: string, attrs: [string, string][]): [string, string][] {
  const allowed = ATTRS[tag] ?? [];
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const [name, raw] of attrs) {
    if (seen.has(name)) continue;
    seen.add(name);
    if (!GLOBAL_ATTRS.includes(name) && !allowed.includes(name)) continue;
    let v: string | undefined = raw;
    if (name === 'style') { v = sanitizeStyle(raw); if (!v) continue; }
    if (name === 'href' || name === 'src') v = safeUrl(raw);
    if (v !== undefined) out.push([name, v]);
  }
  if (tag === 'a' && out.some(([n]) => n === 'target')) {
    const add = ['noopener', 'noreferrer'];
    const rel = out.find(([n]) => n === 'rel');
    if (rel) {
      const words = rel[1].split(/\s+/).filter(Boolean);
      rel[1] = [...words, ...add.filter((w) => !words.includes(w))].join(' ');
    } else out.push(['rel', add.join(' ')]);
  }
  return out;
}

// ---- Tokens and tree building --------------------------------------------------

type Token =
  | { kind: 'start'; name: string; attrs: [string, string][] }
  | { kind: 'end'; name: string }
  | { kind: 'text'; text: string };

function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  let text = '';
  const flush = () => { if (text) { tokens.push({ kind: 'text', text: decodeEntities(text) }); text = ''; } };
  const lower = html.toLowerCase();
  const attrRe = /[\s/]*(=?[^\s"'>/=]+|=)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt < 0) { text += html.slice(i); break; }
    text += html.slice(i, lt);
    const next = html[lt + 1] ?? '';
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end < 0 ? html.length : end + 3;
      continue;
    }
    if (next === '!' || next === '?') {
      const end = html.indexOf('>', lt);
      i = end < 0 ? html.length : end + 1;
      continue;
    }
    const tagRe = /<(\/?)([a-z][^\s/>]*)/iy;
    tagRe.lastIndex = lt;
    const m = tagRe.exec(html);
    if (!m) { text += '<'; i = lt + 1; continue; }
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    let j = tagRe.lastIndex;
    const attrs: [string, string][] = [];
    for (;;) {
      attrRe.lastIndex = j;
      const a = attrRe.exec(html);
      if (!a || a.index !== j || html[j] === '>') break;
      j = attrRe.lastIndex;
      const value = a[2] ?? a[3] ?? a[4];
      attrs.push([a[1].toLowerCase(), value === undefined ? a[1].toLowerCase() : decodeEntities(value)]);
    }
    const gt = html.indexOf('>', j);
    if (gt < 0) break; // a tag cut off by the end of the input is dropped, as browsers do
    i = gt + 1;
    flush();
    if (closing) { tokens.push({ kind: 'end', name }); continue; }
    tokens.push({ kind: 'start', name, attrs });
    if (name === 'plaintext') { tokens.push({ kind: 'text', text: html.slice(i) }); i = html.length; break; }
    if (RAW_DROP.has(name) || RAW_TEXT.has(name)) {
      const close = lower.indexOf(`</${name}`, i);
      const body = html.slice(i, close < 0 ? html.length : close);
      if (RAW_TEXT.has(name) && body) tokens.push({ kind: 'text', text: name === 'textarea' ? decodeEntities(body) : body });
      tokens.push({ kind: 'end', name });
      const gt2 = close < 0 ? -1 : html.indexOf('>', close);
      i = gt2 < 0 ? html.length : gt2 + 1;
    }
  }
  flush();
  return tokens;
}

function sanitize(html: string): string {
  let out = '';
  // Open elements; `shown` is false for one dropped for having no attributes.
  // `scope[i]` counts the open elements matching SCOPES[i] since the nearest
  // boundary, so find() never walks the stack only to hit a boundary.
  // `table` is the index of the nearest open <table> at or below each entry, or -1.
  const stack: { name: string; shown: boolean; scope: number[]; table: number }[] = [];
  const openCount = new Map<string, number>();
  const push = (name: string, shown: boolean) => {
    const below = stack[stack.length - 1]?.scope;
    const scope = SCOPES.map((q, i) => (q.bounds.includes(name) ? 0 : (below?.[i] ?? 0)) + (q.names.includes(name) ? 1 : 0));
    const table = name === 'table' ? stack.length : (stack[stack.length - 1]?.table ?? -1);
    stack.push({ name, shown, scope, table });
    openCount.set(name, (openCount.get(name) ?? 0) + 1);
  };
  let dropDepth = 0;
  let dropName = '';

  const top = () => stack[stack.length - 1]?.name;
  const open = (name: string, attrs: [string, string][] = []) => {
    out += `<${name}${attrs.map(([n, v]) => ` ${n}="${escAttr(v)}"`).join('')}>`;
    if (!VOID.has(name)) push(name, true);
  };
  const closeTo = (index: number) => {
    while (stack.length > index) {
      const e = stack.pop()!;
      openCount.set(e.name, openCount.get(e.name)! - 1);
      if (e.shown) out += `</${e.name}>`;
    }
  };
  /** Index of the nearest open element of SCOPES[q], not looking past its boundaries. */
  const find = (q: number) => {
    if (!stack.length || !stack[stack.length - 1].scope[q]) return -1;
    let k = stack.length - 1;
    while (!SCOPES[q].names.includes(stack[k].name)) k--;
    return k;
  };
  const tableOpen = () => !!openCount.get('table');
  const ensureListItem = () => { if (top() === 'ul' || top() === 'ol') open('li'); };

  for (const t of tokenize(html)) {
    if (dropDepth) {
      if (t.kind === 'start' && t.name === dropName) dropDepth++;
      else if (t.kind === 'end' && t.name === dropName) dropDepth--;
      continue;
    }
    if (t.kind === 'text') {
      if (NO_TEXT.has(top()) && !t.text.trim()) continue;
      if (NO_TEXT.has(top()) && (top() === 'ul' || top() === 'ol')) ensureListItem();
      out += escText(t.text);
      continue;
    }
    const name = t.name;
    if (t.kind === 'end') {
      if (RAW_DROP.has(name)) continue;
      if (!openCount.get(name)) continue;
      let k = stack.length - 1;
      while (stack[k].name !== name) k--;
      closeTo(k);
      continue;
    }
    if (RAW_DROP.has(name)) continue;
    if (DROP.has(name)) { dropDepth = 1; dropName = name; continue; }

    if (CLOSES_P.has(name)) {
      const k = find(P_SCOPE);
      if (k >= 0) closeTo(k);
    }
    if (!KEEP.has(name)) continue;

    if (name === 'a') { const k = find(A_SCOPE); if (k >= 0) closeTo(k); }
    if (name === 'li') {
      const k = find(LI_SCOPE);
      if (k >= 0) closeTo(k);
      if (top() !== 'ul' && top() !== 'ol') open('ul');
    } else if (TABLE_PART.has(name)) {
      if (name === 'td' || name === 'th') {
        const k = find(CELL_SCOPE);
        if (k >= 0) closeTo(k);
        if (top() !== 'tr') {
          if (!tableOpen()) open('table');
          if (!['tbody', 'thead', 'tfoot'].includes(top())) open('tbody');
          open('tr');
        }
      } else if (name === 'tr') {
        const k = find(TR_SCOPE);
        if (k >= 0) closeTo(k);
        if (!tableOpen()) open('table');
        if (top() === 'table') open('tbody');
      } else if (name === 'col') {
        if (top() !== 'colgroup' && !tableOpen()) open('table');
      } else {
        if (!tableOpen()) open('table');
        else closeTo(stack[stack.length - 1].table + 1);
      }
    } else ensureListItem();

    const attrs = cleanAttrs(name, t.attrs);
    if (NEEDS_ATTRS.has(name) && !attrs.length) {
      if (!VOID.has(name)) push(name, false);
      continue;
    }
    open(name, attrs);
  }
  closeTo(0);
  return out;
}

export function registerSanitize(env: Environment): void {
  env.addFilter('sanitize_html', (v) => {
    if (v === null || v === undefined || isUndefined(v)) return '';
    // Safe only if the value was (f_safe_hubl).
    const clean = sanitize(toStr(v));
    return v instanceof SafeString ? new SafeString(clean) : clean;
  });
}
