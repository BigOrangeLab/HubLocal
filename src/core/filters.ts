// SPDX-License-Identifier: GPL-3.0-or-later
//
// Filters. This covers the Jinja2 built-ins plus the extra filters that
// Jinjava and HubL provide. Argument names and defaults follow HubL's
// documentation; behavior follows Jinjava where it differs from Jinja2.

import { createHash } from 'node:crypto';
import { addDecimal, decimalValue, divideDecimal, exactDecimal, multiplyDecimal, numberDecimal, parseDecimal, toFloat32, type Decimal } from './decimal.ts';
import type { Filter, RenderContext } from './environment.ts';
import {
  SafeString, markSafe, isUndefined, isNone, isDict, isString, str, toStr, toNumber, toList, length, repr,
  compare, looseEquals, contains, dictKeys, dictGet, escapeHtml, pyFormat, isTruthy, Undefined, undef,
  dbl, isFloat, isNum, JDouble, MapEntry, ZonedDate, withZoneOf, javaTypeOf, TO_JSON, NullLoopValue, isJavaBean, beanPropertyName,
} from './runtime.ts';
import { ExpressionAbort } from './errors.ts';
import { decodeEntities } from './entities.ts';
import { re2Regex, javaReplacement } from './java.ts';
import { ipaddr, type IpFilter } from './ipaddr.ts';
import { toDate, strftime, formatStyled, ROOT_LOCALE, parseWithPattern, strftimeToJava, addTime, diffTime, TIME_UNITS, zoneId, datePart, ownZone, addTimeIn, intlZone } from './dates.ts';

type Args = unknown[];
type Kw = Record<string, unknown>;

/**
 * Jinjava's older filters take plain string arguments: keyword arguments are
 * appended after the positional ones and their names are ignored, so
 * `sort(attribute='n')` passes 'n' as `reverse`. HubSpot behaves the same.
 * RenderContext.callFilter applies this to these filters (and only while the
 * built-in implementation is registered).
 */
export const POSITIONAL_KWARG_FILTERS: ReadonlySet<string> = new Set((
  'abs add attr batch bool capitalize center count cut date datetimeformat dictsort divisible e escape ' +
  'escape_jinjava escapejs escapejson filesizeformat first float forceescape format_number fromjson fromyaml groupby int ipaddr ' +
  'ipv4 ipv6 join last length list log lower md5 pprint random regex_replace render replace reverse root ' +
  'round safe shuffle slice sort split string striptags strtodate strtotime title tojson toyaml trim truncate ' +
  'unescape_html unique unixtimestamp upper urldecode urlencode urlize wordcount wordwrap xmlattr'
).split(' '));

/** Apache Commons' BooleanUtils.toBoolean, which Jinjava uses for string arguments. */
function javaBool(v: unknown): boolean {
  if (typeof v === 'boolean') return v;
  if (isUndefined(v) || v === null) return false;
  return ['true', 'on', 'yes', 'y', 't', '1'].includes(toStr(v).toLowerCase());
}

/** Read an argument by position or keyword, with a default. */
function arg<T>(args: Args, kw: Kw, i: number, name: string, def: T): T | unknown {
  if (Object.prototype.hasOwnProperty.call(kw, name)) return kw[name];
  if (i < args.length && !isUndefined(args[i])) return args[i];
  return def;
}

/** An argument as Jinjava hands it over: none and an undefined variable are both null, and a missing one is undefined. */
function given(args: Args, kw: Kw, i: number, name: string): unknown {
  if (Object.prototype.hasOwnProperty.call(kw, name)) return isNone(kw[name]) ? null : kw[name];
  return i < args.length ? (isNone(args[i]) ? null : args[i]) : undefined;
}

/** Jinjava fails the expression when a filter gets fewer arguments than it needs (sweep_missing_args). */
function needs(filter: string, args: Args, n: number, what: string): void {
  if (args.length < n) throw new ExpressionAbort(`${filter} needs ${what}; HubSpot renders nothing without ${n === 1 ? 'it' : 'them'}`);
}

/** The value as text for a filter that only takes strings: Jinjava fails the expression for anything else. */
function stringOnly(filter: string, v: unknown): string {
  if (!isString(v)) throw new ExpressionAbort(`${filter} only takes text on HubSpot, and this is ${describeValue(v)}, so it renders nothing. Turn it into text first: value|string|${filter}`);
  return str(v);
}

const describeValue = (v: unknown): string => (isNum(v) ? `the number ${toStr(v)}` : typeof v === 'boolean' ? `the boolean ${v}` : Array.isArray(v) ? 'a list' : isDict(v) ? 'a dict' : `"${toStr(v)}"`);

/** new BigDecimal(value.toString()), or a failed expression. */
function decimalOf(filter: string, v: unknown): Decimal {
  const d = parseDecimal(toStr(v));
  if (!d) throw new ExpressionAbort(`${filter}: ${describeValue(v)} isn't a number, so HubSpot renders nothing. Convert it first (value|int, value|float)`);
  return d;
}

/** The left side of multiply and divide, read as the EL reads an operand: none and '' are 0, a double is exact. */
function operandDecimal(filter: string, v: unknown): Decimal {
  if (isNone(v) || (isString(v) && str(v) === '')) return { n: 0n, scale: 0 };
  return (isNum(v) ? numberDecimal(v) : undefined) ?? decimalOf(filter, v);
}

const has = (args: Args, kw: Kw, i: number, name: string) => Object.prototype.hasOwnProperty.call(kw, name) || (i < args.length && !isUndefined(args[i]));

/** Resolve "a.b.c" against an object, as attribute= arguments allow. */
export function getPath(obj: unknown, path: unknown): unknown {
  let cur = obj;
  for (const part of toStr(path).split('.')) {
    if (isUndefined(cur) || cur === null) return undef(part);
    if (Array.isArray(cur) && /^-?\d+$/.test(part)) {
      const i = Number(part);
      cur = cur[i < 0 ? cur.length + i : i];
      continue;
    }
    const v = dictGet(cur, isJavaBean(cur) ? beanPropertyName(part) : part);
    if (v !== undefined) { cur = v; continue; }
    if (cur instanceof MapEntry && (part === 'key' || part === 'value')) { cur = cur[part]; continue; }
    if (cur instanceof Date) {
      const p = datePart(cur, part);
      if (p !== undefined) { cur = p; continue; }
    }
    return undef(part);
  }
  return cur === undefined ? undef(toStr(path)) : cur;
}

/**
 * The largest width, count or padding a filter will build. Java would run out
 * of memory or overflow an int well before JS does; this keeps one template
 * from exhausting the process.
 */
const MAX_SIZE = 100_000;

/** Apache NumberUtils.toInt: a whole number in int range, or the default (none, 2.5, 'x', 9999999999). */
function javaInt(v: unknown, dflt: number): number {
  // Java turns the argument into text first, so "2"|safe counts (fn_precision_safe).
  const s = typeof v === 'string' ? v : v instanceof SafeString ? v.value : isNum(v) ? toStr(v) : '';
  if (!/^[-+]?\d+$/.test(s)) return dflt;
  const n = Number(s);
  return n >= -(2 ** 31) && n < 2 ** 31 ? n : dflt;
}

/** Guava's CharMatcher.whitespace(), which isn't JS's \s (it has U+0085 and not U+FEFF). */
const JAVA_SPACE = '\\t-\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000';
const LEADING_SPACE = new RegExp(`^[${JAVA_SPACE}]+`);
const TRAILING_SPACE = new RegExp(`(?<![${JAVA_SPACE}])[${JAVA_SPACE}]+$`);
const ONE_SPACE = new RegExp(`[${JAVA_SPACE}]`);

/**
 * Guava's Splitter with omitEmptyStrings() and trimResults(), as Jinjava's
 * split uses it. Empty pieces don't count toward the limit, and the last piece
 * is the rest of the text as written, trimmed only at its ends (split_limit_*).
 */
function guavaSplit(s: string, sep: string | null, limit: number): string[] {
  const pieces = s.split(sep ?? ONE_SPACE);
  const width = sep?.length ?? 1;
  const out: string[] = [];
  let at = 0;
  for (const piece of pieces) {
    const trimmed = piece.replace(LEADING_SPACE, '').replace(TRAILING_SPACE, '');
    if (trimmed) {
      if (limit > 0 && out.length === limit - 1) {
        out.push(s.slice(at).replace(LEADING_SPACE, '').replace(TRAILING_SPACE, ''));
        return out;
      }
      out.push(trimmed);
    }
    at += piece.length + width;
  }
  return out;
}

function bounded(n: number, what: string): number {
  if (!Number.isFinite(n) || n > MAX_SIZE) throw new ExpressionAbort(`${what} ${toStr(n)} is too large (the limit is ${MAX_SIZE})`);
  return n;
}

/** Java's String.replace on lone surrogates: URLEncoder writes them as "?". */
const fixSurrogates = (s: string) => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '?');

function keepSafe(input: unknown, output: string): string | SafeString {
  return input instanceof SafeString ? new SafeString(output) : output;
}

/** Jinjava's title: upper-case the first letter of each whitespace-separated word, and lower-case what follows it. */
function titleCase(s: string): string {
  let cased = false;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    // Java's Character.isWhitespace: no no-break spaces, but the FS-US controls count.
    if (/[\t-\r\x1c-\x20\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]/.test(c)) { cased = false; out += c; continue; }
    // toTitleCase works on one char at a time, so letters like ß that would become two stay as they are.
    const one = (x: string) => (x.length === 1 ? x : c);
    if (cased) { out += one(c.toLowerCase()); continue; }
    if (/\p{L}/u.test(c)) { cased = true; out += one(c.toUpperCase()); } else out += c;
  }
  return out;
}

function num(v: unknown, def = 0): number {
  const n = toNumber(v);
  return Number.isNaN(n) ? def : n;
}

function roundTo(n: number, precision: number, method = 'common'): number {
  const f = 10 ** precision;
  if (method === 'ceil') return Math.ceil(n * f) / f;
  if (method === 'floor') return Math.floor(n * f) / f;
  // round half away from zero, avoiding binary float surprises
  // (The nudge only helps at small scales; at 1e15 it would move the result.)
  const r = Math.round((Math.abs(n) * f) + (f <= 1e6 ? Number.EPSILON * f : 0)) / f;
  return n < 0 ? -r : r;
}

/**
 * Java's BigDecimal.setScale, for the round filter: parse `text` as
 * new BigDecimal(text) would, round it to `p` decimals (negative p rounds to
 * tens, hundreds, ...) and print it as BigDecimal.toString does: 1.2E+3 for
 * a negative scale, 1.00E-10 for tiny values, huge values in full.
 * Returns undefined if `text` isn't a decimal number.
 */
function bigDecimalRound(text: string, p: number, method: string): { value: number; text: string } | undefined {
  const m = /^([-+]?)(\d*)(?:\.(\d*))?(?:[eE]([-+]?\d+))?$/.exec(text);
  if (!m || !(m[2] || m[3])) return undefined;
  const frac = m[3] ?? '';
  let u = BigInt((m[1] === '-' ? '-' : '') + ((m[2] + frac) || '0'));
  const scale = frac.length - Number(m[4] ?? 0);
  // A huge exponent ("1e99999999"|round) would build a number with that many digits.
  if (p > scale) bounded(p - scale, 'round: the result\'s number of digits');
  const digits = (u < 0n ? -u : u).toString().length;
  if (p >= scale) u *= 10n ** BigInt(p - scale);
  else if (scale - p > digits + 1) {
    // Every digit is dropped: the result is 0, or one unit away for ceil and floor.
    const neg = u < 0n;
    u = u === 0n ? 0n : method === 'ceil' ? (neg ? 0n : 1n) : method === 'floor' ? (neg ? -1n : 0n) : 0n;
  } else {
    const d = 10n ** BigInt(scale - p);
    const q = u / d;
    const r = u % d;
    const neg = u < 0n;
    if (r === 0n) u = q;
    else if (method === 'ceil') u = neg ? q : q + 1n;
    else if (method === 'floor') u = neg ? q - 1n : q;
    else u = (r < 0n ? -r : r) * 2n >= d ? (neg ? q - 1n : q + 1n) : q;
  }
  const sign = u < 0n ? '-' : '';
  const coeff = (u < 0n ? -u : u).toString();
  const adjusted = -p + coeff.length - 1;
  let out: string;
  if (p === 0) out = coeff;
  else if (p > 0 && adjusted >= -6) {
    out = coeff.length > p ? `${coeff.slice(0, coeff.length - p)}.${coeff.slice(coeff.length - p)}` : `0.${'0'.repeat(p - coeff.length)}${coeff}`;
  } else {
    out = coeff[0] + (coeff.length > 1 ? `.${coeff.slice(1)}` : '') + (adjusted !== 0 ? `E${adjusted > 0 ? '+' : ''}${adjusted}` : '');
  }
  const plain = p <= 0 ? `${coeff}${'0'.repeat(-p)}` : out;
  return { value: Number(sign + (p > 0 && adjusted < -6 ? `${coeff}e${-p}` : plain)), text: sign + out };
}

/** Round a plain decimal string ("-0.000123...") to `p` places: HALF_UP, or CEILING/FLOOR for ceil/floor. */
function roundDecimal(s: string, p: number, method: string): string {
  const neg = s.startsWith('-');
  const [int, frac = ''] = (neg ? s.slice(1) : s).split('.');
  if (frac.length <= p) return s;
  const rest = frac.slice(p);
  const up = method === 'ceil' ? !neg && /[1-9]/.test(rest)
    : method === 'floor' ? neg && /[1-9]/.test(rest)
    : rest[0] >= '5';
  let digits = int + frac.slice(0, p);
  if (up) {
    const arr = digits.split('');
    let i = arr.length - 1;
    while (i >= 0 && arr[i] === '9') arr[i--] = '0';
    if (i >= 0) arr[i] = String(Number(arr[i]) + 1); else arr.unshift('1');
    digits = arr.join('');
  }
  const head = digits.slice(0, digits.length - p) || '0';
  return `${neg ? '-' : ''}${head}.${digits.slice(digits.length - p)}`;
}

/** Jsoup's block-level tags, whose text Jinjava's striptags (Jsoup's text()) sets apart with spaces. */
const JSOUP_BLOCK_TAGS = new Set(('html head body frameset script noscript style meta link title frame noframes section nav aside hgroup header footer ' +
  'p h1 h2 h3 h4 h5 h6 ul ol pre div blockquote hr address figure figcaption form fieldset ins del dl dt dd li table caption thead tfoot ' +
  'tbody colgroup col tr th td video audio canvas details menu plaintext template article main svg math center dir applet marquee listing').split(' '));

/**
 * Where the tag that starts at `i` (just after its name) ends: the index
 * after its ">", or the end of `t` when it has none. This is jsoup's
 * attribute state machine: "=" starts a value only after an attribute name,
 * a quoted value may hold ">", and an unquoted one runs to whitespace or
 * ">" (f_striptags_rawtext: <a href=x="y>z"> ends at the first ">").
 */
function tagEnd(t: string, i: number): number {
  const n = t.length;
  const ws = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\f' || c === '\r';
  for (;;) {
    while (i < n && (ws(t[i]) || t[i] === '/')) i++; // before an attribute name
    if (i >= n) return n;
    if (t[i] === '>') return i + 1;
    i++; // the name's first character, which may be "=" or a quote
    while (i < n && !ws(t[i]) && t[i] !== '/' && t[i] !== '>' && t[i] !== '=') i++;
    while (i < n && ws(t[i])) i++; // after the name
    if (t[i] !== '=') continue;
    i++;
    while (i < n && ws(t[i])) i++; // before the value
    const q = t[i];
    if (q === '"' || q === "'") {
      const close = t.indexOf(q, i + 1);
      if (close === -1) return n;
      i = close + 1;
    } else {
      while (i < n && !ws(t[i]) && t[i] !== '>') i++;
    }
  }
}

/**
 * Jsoup.parse(html).text(): tags out, entities decoded, whitespace collapsed.
 * A space goes before a block tag or <br>, and after a closing block tag
 * when text follows it (f_striptags_blocks): "a<br>b<p>c</p>d" gives
 * "a b c d", but "<b>e</b>f" gives "ef". A closing tag that wasn't opened
 * is ignored, as Jsoup ignores it (f_striptags_stray_close).
 *
 * As in jsoup's tokenizer (f_striptags_markup): "<" starts a tag only before
 * a letter, "</" before a letter; "<!" and "<?" start a comment that runs to
 * ">" ("<!DOCTYPE html>", and on HubSpot "<![CDATA[y]]>" too, though
 * open-source Jinjava keeps the y), and "</" before anything else is
 * dropped up to ">". A tag, comment or "<!--" that isn't
 * closed runs to the end. Any other "<" is text. Script and style contents
 * aren't text. Every step moves forward, so this is linear.
 */
/** Elements whose contents jsoup reads as raw text, which HubSpot's striptags drops (f_striptags_rawtext). */
const RAW_TEXT = new Set(['script', 'style', 'iframe', 'xmp', 'noembed', 'noframes']);

function jsoupText(t: string, blocks = true): string {
  let lower: string | null = null;
  const open = new Map<string, number>();
  let out = '';
  let text = '';
  const flush = () => { out += decodeEntities(text, true); text = ''; };
  const n = t.length;
  let i = 0;
  for (;;) {
    const start = t.indexOf('<', i);
    if (start === -1) break;
    text += t.slice(i, start);
    const c = t[start + 1] ?? '';
    const close = c === '/';
    const nameAt = close ? start + 2 : start + 1;
    if (/[a-zA-Z]/.test(t[nameAt] ?? '')) {
      flush();
      let j = nameAt;
      while (j < n && !/[\s/>]/.test(t[j])) j++;
      const name = t.slice(nameAt, j).toLowerCase();
      i = tagEnd(t, j);
      if (!close && RAW_TEXT.has(name)) {
        lower ??= t.toLowerCase();
        const end = lower.indexOf(`</${name}`, i);
        i = end === -1 ? n : t.indexOf('>', end) + 1 || n;
        // Its closing tag went with the contents, so it isn't counted as open.
        if (blocks && JSOUP_BLOCK_TAGS.has(name)) out += ' ';
        continue;
      }
      if (!blocks) continue;
      if (name === 'br') out += ' ';
      else if (JSOUP_BLOCK_TAGS.has(name)) {
        const k = open.get(name) ?? 0;
        if (!close) { out += ' '; open.set(name, k + 1); }
        else if (k > 0) {
          open.set(name, k - 1);
          if (i < n && t[i] !== '<') out += ' ';
        }
      }
      continue;
    }
    if (t.startsWith('<!--', start)) {
      // <!--> and <!---> are empty comments.
      const from = t.startsWith('<!-->', start) ? start + 5 : t.startsWith('<!--->', start) ? start + 6 : -1;
      if (from !== -1) { i = from; continue; }
      // A comment ends at "-->" or "--!>", whichever comes first.
      const a = t.indexOf('-->', start + 4), b = t.indexOf('--!>', start + 4);
      i = a === -1 && b === -1 ? n : b === -1 || (a !== -1 && a < b) ? a + 3 : b + 4;
      continue;
    }
    if (c === '!' || c === '?' || (close && nameAt < n)) {
      // A bogus comment: up to ">" ("</>" is just dropped).
      const end = t.indexOf('>', start + 1);
      i = end === -1 ? n : end + 1;
      continue;
    }
    text += '<';
    i = start + 1;
  }
  text += t.slice(i);
  flush();
  // jsoup's whitespace, not JavaScript's \s (which includes &ensp; and the like).
  return out.replace(/[ \t\n\f\r]+/g, ' ').replace(/^ | $/g, '');
}

/**
 * Jinjava's striptags: Jsoup.parse(html).text(), then Jsoup.clean() on that
 * text, which reads it as HTML again. So an escaped tag (&lt;b&gt;) is
 * decoded and then dropped, entities are decoded twice, and the result is
 * escaped again: & < > as entities, a no-break space as a space
 * (f_striptags_entities, f_striptags_text; HubSpot gives the same).
 */
function striptags(s: string): string {
  // Only a no-break space from the first reading becomes a space; one that
  // the second reading decodes (&amp;nbsp;) stays (f_striptags_nbsp_controls).
  const again = jsoupText(jsoupText(s).replace(/\u00a0/g, ' '), false);
  // Control characters come out as references, and NUL goes; Java's \s and
  // trim(), not JavaScript's.
  return again.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\0/g, '')
    .replace(/[\x01-\x08\x0b\x0e-\x1f]/g, (c) => `&#x${c.charCodeAt(0).toString(16)};`)
    .replace(/[ \t\n\x0b\f\r]{2,}/g, ' ').replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '');
}

function unescapeHtml(s: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', '#39': "'" };
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+|#39);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const cp = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      // Not a Unicode code point: Jinjava fails, and the expression renders nothing.
      // Too large for a Java int: Jinjava's unescaper leaves it as written.
      if (cp > 0x7fffffff) return m;
      if (!(cp >= 0 && cp <= 0x10ffff)) throw new ExpressionAbort(`unescape_html: "${m}" is not a valid character reference (the highest code point is &#x10FFFF;)`);
      return String.fromCodePoint(cp);
    }
    return named[e.toLowerCase()] ?? m;
  });
}

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

/** Truncate visible text in HTML to `len` characters, closing any tags left open. */
const BLOCK_TAGS = new Set(['address', 'article', 'aside', 'blockquote', 'dd', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);

type HtmlToken =
  | { kind: 'tag'; raw: string; name: string; closing: boolean; selfClosing: boolean }
  | { kind: 'other'; raw: string }
  | { kind: 'text'; text: string };

/**
 * Split HTML the way jsoup's tokenizer does, in linear time: "<" starts a tag
 * only before a letter ("</" before a letter for an end tag, "<!" or "<?" for
 * a comment or declaration); any other "<" is text. Text is entity-decoded.
 */
function htmlTokens(html: string): HtmlToken[] {
  const tokens: HtmlToken[] = [];
  let text = '';
  const flush = () => { if (text) { tokens.push({ kind: 'text', text: unescapeHtml(text) }); text = ''; } };
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { text += html.slice(i); break; }
    text += html.slice(i, lt);
    const next = html[lt + 1] ?? '';
    const isTag = /[A-Za-z]/.test(next) || (next === '/' && /[A-Za-z]/.test(html[lt + 2] ?? ''));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      flush();
      tokens.push({ kind: 'other', raw: html.slice(lt, end === -1 ? html.length : end + 3) });
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (isTag || next === '!' || next === '?') {
      const close = html.indexOf('>', lt);
      if (close === -1) { text += html.slice(lt); break; } // an unfinished tag: keep it as text
      flush();
      const raw = html.slice(lt, close + 1);
      if (isTag) {
        const closing = next === '/';
        const name = /^<\/?([A-Za-z][^\s/>]*)/.exec(raw)![1].toLowerCase();
        tokens.push({ kind: 'tag', raw, name, closing, selfClosing: raw.endsWith('/>') });
      } else tokens.push({ kind: 'other', raw });
      i = close + 1;
      continue;
    }
    text += '<';
    i = lt + 1;
  }
  flush();
  return tokens;
}

/** How jsoup writes text back out. */
const escapeText = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');

export function truncateHtml(html: string, len: number, end = '...', breakword = false): string {
  const open: string[] = [];
  let out = '';
  let count = 0;
  // jsoup writes each run of whitespace as one space, except in <pre>, and none at either end.
  const space = (s: string) => (open.includes('pre') || open.includes('textarea') ? s : s.replace(/[ \t\n\f\r]+/g, ' '));
  for (const t of htmlTokens(html)) {
    if (t.kind === 'other') { out += t.raw; continue; }
    if (t.kind === 'tag') {
      // HubSpot re-serializes the HTML with jsoup, which puts top-level block
      // elements on their own lines. (Nested indentation isn't emulated.)
      if (!t.closing && open.length === 0 && out !== '' && BLOCK_TAGS.has(t.name)) out += '\n';
      if (t.closing) { const idx = open.lastIndexOf(t.name); if (idx >= 0) open.splice(idx, 1); }
      else if (!VOID_TAGS.has(t.name) && !t.selfClosing) open.push(t.name);
      out += t.raw;
      continue;
    }
    if (count + t.text.length <= len) { out += space(escapeText(t.text)); count += t.text.length; continue; }
    let ptr = len - count;
    if (!breakword) ptr = movePointerToJustBeforeLastWord(ptr, t.text) - 1;
    out += space(escapeText(t.text.slice(0, Math.max(0, ptr)))) + end;
    break;
  }
  for (let i = open.length - 1; i >= 0; i--) out += `</${open[i]}>`;
  return out.replace(/^[ \t\n\f\r]+|[ \t\n\f\r]+$/g, '');
}

/** Jinjava's helper: walk back from `pointer` to just after the previous whitespace. */
function movePointerToJustBeforeLastWord(pointer: number, s: string): number {
  while (pointer > 0 && pointer < s.length) {
    if (/\s/.test(s.charAt(--pointer))) break;
  }
  return pointer + 1;
}

function truncate(s: string, length: number, killwords: boolean, end: string): string {
  if (s.length <= length) return s;
  if (!killwords) length = movePointerToJustBeforeLastWord(length, s);
  return s.slice(0, Math.max(length, 0)) + end;
}

/** java.net.URLEncoder: spaces become "+", and only A-Z a-z 0-9 . - * _ stay as they are. */
function javaUrlEncode(s: string): string {
  return encodeURIComponent(fixSurrogates(s)).replace(/[!'()~]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()).replace(/%20/g, '+');
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

const uEscape = (c: number) => '\\u' + c.toString(16).toUpperCase().padStart(4, '0');

/**
 * escapejs as HubSpot runs it: quotes and backslashes, control characters,
 * non-ASCII, and the HTML-significant < > & ' as \uXXXX. (Open-source Jinjava
 * 2.8.3 leaves < > & ' alone; HubSpot doesn't.) Works on UTF-16 code units, as
 * Java does, so characters outside the BMP become surrogate pairs.
 */
function escapeJs(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const c = s.charCodeAt(i);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\b') out += '\\b';
    else if (ch === '\f') out += '\\f';
    else if (c < 32 || c > 0x7f || ch === '<' || ch === '>' || ch === '&' || ch === "'") out += uEscape(c);
    else out += ch;
  }
  return out;
}

/**
 * escape_js (with the underscore) as HubSpot runs it, which differs from
 * escapejs: quotes, "&" and other control characters become \xNN, "/" and "-"
 * are backslash-escaped (so "</script>" and "<!--" can't end a script), and
 * other characters, non-ASCII included, are left alone except U+2028/U+2029.
 */
function escapeJsHex(s: string): string {
  const named: Record<string, string> = { '\\': '\\\\', '/': '\\/', '-': '\\-', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' };
  let out = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (named[ch]) out += named[ch];
    else if (c < 0x20 || ch === "'" || ch === '"' || ch === '&') out += '\\x' + c.toString(16).padStart(2, '0');
    else if (c === 0x2028 || c === 0x2029) out += uEscape(c);
    else out += ch;
  }
  return out;
}

function javaPattern(fn: string, format: unknown): string {
  if (isUndefined(format) || format === null) throw new ExpressionAbort(`${fn}: a format is required, such as "yyyy-MM-dd"`);
  const pattern = strftimeToJava(toStr(format));
  if (pattern === null) throw new ExpressionAbort(`${fn}: "${toStr(format)}" has an unknown strftime code`);
  return pattern;
}

/**
 * strtotime, as a filter or a function: parse into a zoned datetime, so the
 * pattern needs a time of day and a zone. (Jinjava has no timezone argument.)
 */
export function strToTime(v: unknown, format: unknown): unknown {
  if (v === null || isUndefined(v)) return v;
  const pattern = javaPattern('strtotime', format);
  if (!/[XxZzVO]/.test(pattern.replace(/'[^']*'/g, ''))) {
    throw new ExpressionAbort(`strtotime: the format "${pattern}" has no timezone (add Z, X or z); HubSpot cannot parse it. For a date alone, use strtodate`);
  }
  const d = parseWithPattern(toStr(v), pattern);
  if (!d) throw new ExpressionAbort(`strtotime: could not match "${toStr(v)}" with format "${pattern}"`);
  return d;
}

/** strtodate, as a filter or a function: parse a date and return midnight UTC on it. */
export function strToDate(v: unknown, format: unknown): unknown {
  if (v === null || isUndefined(v)) return v;
  const pattern = javaPattern('strtodate', format);
  const d = parseWithPattern(toStr(v), pattern, 'UTC', true);
  if (!d) throw new ExpressionAbort(`strtodate: could not match "${toStr(v)}" with format "${pattern}"`);
  return d;
}

/** escapejson as HubSpot runs it: JSON string escaping, plus "/" and non-ASCII. */
function escapeJson(s: string): string {
  return JSON.stringify(s).slice(1, -1).replace(/\//g, '\\/').replace(/[^\x00-\x7f]/g, (ch) => uEscape(ch.charCodeAt(0)));
}

function urlize(s: string, trimLen?: number, nofollow = false, target?: string): string {
  // The lookbehind makes an address start only at the start of a run of address
  // characters; without it the regex rescans the run from every position.
  return s.replace(/((?:https?:\/\/|www\.)[^\s<]+[^\s<.,;:!?)\]'"])|((?<![\w.+-])[\w.+-]+@[\w-]+\.[\w.-]+)/g, (m, url: string, email: string) => {
    if (email) return `<a href="mailto:${email}">${email}</a>`;
    const href = url.startsWith('www.') ? 'http://' + url : url;
    const text = trimLen && url.length > trimLen ? url.slice(0, trimLen) + '...' : url;
    const rel = nofollow ? ' rel="nofollow"' : '';
    const tgt = target ? ` target="${escapeHtml(target)}"` : '';
    void m;
    return `<a href="${escapeHtml(href)}"${rel}${tgt}>${escapeHtml(text)}</a>`;
  });
}

/** Apache Commons Text's WordUtils.wrap, which knows only spaces (a newline is an ordinary character). */
function wordwrap(s: string, width: number, breakLong = true): string {
  if (width < 1) width = 1;
  const out: string[] = [];
  let at = 0;
  while (at < s.length) {
    const end = Math.min(at + width, s.length - 1);
    if (s[at] === ' ' ) { at++; continue; }
    if (s.length - at <= width) break;
    const space = s.lastIndexOf(' ', end);
    if (space > at) { out.push(s.slice(at, space)); at = space + 1; }
    else if (breakLong) { out.push(s.slice(at, at + width)); at += width; }
    else {
      const next = s.indexOf(' ', at + width);
      if (next < 0) break;
      out.push(s.slice(at, next));
      at = next + 1;
    }
  }
  out.push(s.slice(at));
  return out.join('\n');
}

function filesizeformat(v: unknown, binary: boolean): string {
  // NumberUtils.toFloat: anything that isn't a plain number is 0.
  const text = isNone(v) ? '' : toStr(v);
  const bytes = text.trim() && !Number.isNaN(Number(text)) ? Math.fround(Number(text)) : 0;
  const base = binary ? 1024 : 1000;
  const units = binary ? ['KiB', 'MiB', 'GiB', 'TiB', 'PiB', 'EiB', 'ZiB', 'YiB'] : ['KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
  if (bytes === 1) return '1 Byte';
  if (bytes < base) return `${Math.trunc(bytes)} Bytes`;
  let unit = -1;
  let n = bytes;
  do { n /= base; unit++; } while (n >= base && unit < units.length - 1);
  return `${n.toFixed(1)} ${units[unit]}`;
}

function sortKey(caseSensitive: boolean) {
  return (v: unknown) => (!caseSensitive && typeof v === 'string' ? str(v).toLowerCase() : v);
}

/** A value as Jinjava's getAsUnquotedPyishString writes it: [3, 'b', null] and {'k': 1}, with text inside in quotes. */
function pyish(v: unknown, depth = 0): string {
  if (depth > 200) throw new ExpressionAbort('b64encode: the value is nested too deeply');
  const inner = (x: unknown): string => (isString(x) ? `'${str(x).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` 
    // A dict inside another value is followed by a space.
    : pyish(x, depth + 1) + (isDict(x) && !javaTypeOf(x) ? ' ' : ''));
  if (isNone(v)) return '';
  if (Array.isArray(v)) return `[${v.map((x) => (isNone(x) ? 'null' : inner(x))).join(', ')}]`;
  if (isDict(v) && !javaTypeOf(v)) return `{${dictKeys(v).map((k) => { const x = dictGet(v, k); return `${inner(k)}: ${isNone(x) ? 'null' : inner(x)}`; }).join(', ')}}`;
  return toStr(v);
}

type Charset = 'utf8' | 'latin1' | 'ascii' | 'utf16le' | 'utf16be' | 'utf16';
const CHARSETS: Record<string, Charset> = { 'UTF-8': 'utf8', UTF8: 'utf8', 'ISO-8859-1': 'latin1', LATIN1: 'latin1', 'US-ASCII': 'ascii', ASCII: 'ascii', 'UTF-16LE': 'utf16le', 'UTF-16BE': 'utf16be', 'UTF-16': 'utf16' };

function charset(filter: string, a: Args, kw: Kw): Charset {
  const name = given(a, kw, 0, 'encoding');
  if (isNone(name)) return 'utf8';
  const cs = CHARSETS[toStr(name).toUpperCase()];
  if (!cs) throw new ExpressionAbort(`${filter}: "${toStr(name)}" isn't an encoding it knows; use US-ASCII, ISO-8859-1, UTF-8, UTF-16BE, UTF-16LE or UTF-16`);
  return cs;
}

function encodeText(s: string, cs: Charset): Buffer {
  if (cs === 'ascii') return Buffer.from(s.replace(/[^\0-\x7f]/gu, '?'), 'latin1');
  if (cs === 'latin1') return Buffer.from(s.replace(/[^\0-\xff]/gu, '?'), 'latin1');
  if (cs === 'utf16be' || cs === 'utf16') return Buffer.from((cs === 'utf16' ? '\ufeff' : '') + s, 'utf16le').swap16();
  return Buffer.from(s, cs);
}

function decodeText(b: Buffer, cs: Charset): string {
  if (cs === 'ascii') return b.toString('latin1').replace(/[\x80-\xff]/g, '\ufffd');
  if (cs === 'latin1') return b.toString('latin1');
  if (cs === 'utf8') return b.toString('utf8');
  // UTF-16 is big-endian unless a byte order mark says otherwise.
  const little = cs === 'utf16le' || (cs === 'utf16' && b[0] === 0xff && b[1] === 0xfe);
  const s = new TextDecoder(little ? 'utf-16le' : 'utf-16be', { ignoreBOM: cs !== 'utf16' }).decode(b);
  return s;
}

/** A name that isn't a filter on HubSpot, which prints nothing for it. */
const notAFilter = (name: string, hint: string): Filter => (_v, _a, _kw, ctx) => {
  ctx.warn(`"${name}" isn't a filter on HubSpot, so it prints nothing; ${hint}`);
  return undef(name);
};

function ipFilter(filter: IpFilter, v: unknown, a: Args, kw: Kw): unknown {
  const fn = given(a, kw, 0, 'function');
  if (isNone(v)) return false;
  if (fn === null) throw new ExpressionAbort(`${filter}: the function's name is none (or an undefined variable); HubSpot renders nothing`);
  return ipaddr(isString(v) ? str(v) : v, fn === undefined ? null : toStr(fn), filter);
}

/** What kind of value sort is comparing; HubL can't sort two kinds together. */
const kindOf = (v: unknown): string => (isNum(v) ? 'number' : isString(v) ? 'string' : v instanceof Date ? 'date' : typeof v);

/** The length truncate and truncatehtml read with Integer.parseInt: 255 when it isn't a whole number (even 8.0). */
function truncateLength(v: unknown, filter: string, ctx: RenderContext): number {
  if (v === undefined) return 255;
  const n = javaInt(v, NaN);
  if (!Number.isNaN(n)) return n;
  ctx.warn(`${filter}: the length must be a whole number, got ${v === null ? 'none' : `"${toStr(v)}"`}, so HubSpot uses 255`);
  return 255;
}

/** The end text of truncate and truncatehtml: a none one is the text "null". */
const endText = (v: unknown): string => (v === undefined ? '...' : v === null ? 'null' : toStr(v));

/** x^(1/n), corrected when a whole number is the exact root (1000^(1/3) is 9.999999999999998 in floating point). */
function nthRoot(x: number, n: number): number {
  const r = x ** (1 / n);
  const whole = Math.round(r);
  return whole ** n === x ? whole : r;
}

/** java.net.URLDecoder: "+" is a space, bad UTF-8 becomes U+FFFD, and a "%" without two hex digits is an error. */
function javaUrlDecode(s: string): string {
  const bad = /%(?![0-9a-fA-F]{2})/.exec(s);
  if (bad) throw new ExpressionAbort(`urldecode: "${s.slice(bad.index, bad.index + 3)}" isn't a valid escape (a % needs two hex digits after it), so HubSpot renders nothing`);
  return s.replace(/\+/g, ' ').replace(/(?:%[0-9a-fA-F]{2})+/g, (run) => Buffer.from(run.replaceAll('%', ''), 'hex').toString('utf8'));
}

/** The test select and reject apply; Jinjava checks its name even when the list is empty. */
function testArg(filter: string, a: Args, i: number, ctx: RenderContext): string {
  if (isNone(a[i])) throw new ExpressionAbort(`${filter} needs the name of a test, in quotes; HubSpot renders nothing without it`);
  const name = toStr(a[i]);
  if (!ctx.env.tests.has(name)) throw new ExpressionAbort(`${filter}: "${name}" isn't a test`);
  return name;
}

function attrTest(filter: string, a: Args, ctx: RenderContext): string {
  if (isNone(a[0])) throw new ExpressionAbort(`${filter} needs the attribute to look at, by position and in quotes; HubSpot renders nothing without it`);
  return a.length > 1 ? testArg(filter, a, 1, ctx) : 'truthy';
}

/** Java-ish type names for pprint, which Jinjava formats as "(Type: value)". */
function javaType(v: unknown): string {
  const declared = javaTypeOf(v);
  if (declared) return declared;
  if (isString(v)) return 'String';
  if (typeof v === 'number') return Number.isInteger(v) ? 'Long' : 'Double';
  if (v instanceof JDouble) return 'Double';
  if (typeof v === 'boolean') return 'Boolean';
  if (Array.isArray(v)) return 'SizeLimitingPyList';
  if (isDict(v)) return 'SizeLimitingPyMap';
  if (v instanceof ZonedDate && v.java) return 'ZonedDateTime';
  if (v instanceof Date) return 'PyishDate';
  return 'Object';
}

/** The time zone argument, or undefined when none is given (callers then use UTC). */
function tz(args: Args, kw: Kw, i: number): string | undefined {
  const s = toStr(arg(args, kw, i, 'timezone', null) ?? arg(args, kw, i, 'tz', null));
  if (!s) return undefined;
  const z = zoneId(s);
  // HubSpot can't format in a zone Java doesn't know, so the expression renders nothing.
  if (!z) throw new ExpressionAbort(`Invalid time zone "${s}"; use a region id such as "America/New_York", or "UTC"`);
  return z;
}

/** The environment's locale (HubSpot uses the portal's or page's language), as a BCP 47 tag. */
function defaultLocale(ctx: RenderContext): string {
  return (ctx.env.options.locale ?? 'en-US').replace(/_/g, '-');
}

function locale(args: Args, kw: Kw, i: number, ctx: RenderContext): string {
  return (toStr(arg(args, kw, i, 'locale', null)) || defaultLocale(ctx)).replace(/_/g, '-');
}

/**
 * Parse a number the way Java's NumberFormat does for a locale, as Jinjava's
 * int and float filters do: grouping separators are skipped, the locale's
 * decimal separator is the decimal point, and the whole string must parse
 * (otherwise NaN). So "1.5" is 15 in de-DE and "1,5" is 1.5.
 */
export function parseLocaleNumber(s: string, loc: string): number {
  let group = ',';
  let decimal = '.';
  try {
    for (const part of new Intl.NumberFormat(loc).formatToParts(1234567.5)) {
      if (part.type === 'group') group = part.value;
      else if (part.type === 'decimal') decimal = part.value;
    }
  } catch { /* unknown locale: keep the defaults */ }
  const isGroup = (c: string) => c === group || (/\s/.test(group) && /[\s\u00a0\u202f]/.test(c));
  let out = '';
  let i = 0;
  if (s[0] === '-') { out = '-'; i = 1; }
  let seenDigit = false;
  let seenDecimal = false;
  for (; i < s.length; i++) {
    const c = s[i];
    if (c >= '0' && c <= '9') { out += c; seenDigit = true; }
    else if (c === decimal && !seenDecimal) { out += '.'; seenDecimal = true; }
    else if (isGroup(c) && !seenDecimal && seenDigit) continue;
    else return NaN;
  }
  return seenDigit ? Number(out) : NaN;
}

/** plus_time / minus_time, with Jinjava's argument checks. */
function shiftTime(v: unknown, a: unknown[], kw: Record<string, unknown>, ctx: RenderContext, filter: string, sign: 1 | -1): unknown {
  needs(filter, a, 2, 'an amount and a unit, as in plus_time(1, "days")');
  const rawDiff = arg(a, kw, 0, 'diff', 0);
  const diffText = rawDiff === null || isUndefined(rawDiff) ? '0' : toStr(rawDiff).trim();
  if (!/^[-+]?\d+$/.test(diffText)) throw new ExpressionAbort(`${filter}: the amount must be a whole number, got "${diffText}"`);
  const unit = toStr(arg(a, kw, 1, 'timeunit', 'days'));
  if (!(TIME_UNITS as readonly string[]).includes(unit.toLowerCase())) {
    throw new ExpressionAbort(`${filter}: "${unit}" isn't a time unit; use one of ${TIME_UNITS.join(', ')}`);
  }
  const d = dateOrWarn(v, ctx, filter);
  if (!d) return undef(filter);
  return withZoneOf(d, checkedDate(addTimeIn(d, sign * Number(diffText), unit, intlZone(d))!, filter));
}

/** A date computed by a filter, which may have overflowed the supported range. */
function checkedDate(d: Date, filter: string): Date {
  if (Number.isNaN(d.getTime())) throw new ExpressionAbort(`${filter}: the result is outside the supported date range`);
  return d;
}

function dateOrWarn(v: unknown, ctx: RenderContext, filter: string): Date | null {
  if (isNone(v)) return new Date(); // HubL treats a missing date as "now" in date filters
  const d = toDate(v);
  if (!d) ctx.warn(`${filter}: could not read "${toStr(v)}" as a date`);
  return d;
}

/** Java's equals, as a Set uses it: 2 and 2.0 are different elements, and text marked |safe only equals itself. */
const sameElement = (x: unknown, y: unknown): boolean => x === y || (!(x instanceof SafeString) && !(y instanceof SafeString)) && looseEquals(x, y) && (!isNum(x) || !isNum(y) || isFloat(x) === isFloat(y));

function setOp(a: unknown, b: unknown, op: 'union' | 'intersect' | 'difference' | 'symdiff'): unknown[] {
  const la = toList(a);
  const lb = toList(b);
  const inB = (x: unknown) => lb.some((y) => sameElement(x, y));
  const inA = (x: unknown) => la.some((y) => sameElement(x, y));
  const uniq = (xs: unknown[]) => xs.filter((x, i) => xs.findIndex((y) => sameElement(x, y)) === i);
  switch (op) {
    case 'union': return uniq([...la, ...lb]);
    case 'intersect': return uniq(la.filter(inB));
    case 'difference': return uniq(la.filter((x) => !inB(x)));
    case 'symdiff': return uniq([...la.filter((x) => !inB(x)), ...lb.filter((x) => !inA(x))]);
  }
}

/**
 * Compact JSON. HubSpot writes dict keys in alphabetical order at every level
 * (open-source Jinjava keeps insertion order). It's written out by hand
 * because a JavaScript object always lists integer-like keys first.
 */
function toJson(v: unknown): string {
  const enc = (x: unknown): string | undefined => {
    if (x instanceof Undefined || x === undefined) return x === undefined ? undefined : 'null';
    if (x instanceof SafeString) return JSON.stringify(x.value);
    if (typeof x === 'function') return undefined;
    if (x instanceof NullLoopValue) return 'null';
    if (x instanceof Map) x = Object.fromEntries(x);
    if (Array.isArray(x)) return `[${x.map((i) => enc(i) ?? 'null').join(',')}]`;
    if (typeof x === 'object' && x !== null) {
      const proto = Object.getPrototypeOf(x);
      if (proto === Object.prototype || proto === null) {
        const custom = (x as { [TO_JSON]?: unknown })[TO_JSON];
        if (typeof custom === 'function') return enc(custom.call(x));
        const o = x as Record<string, unknown>;
        const parts: string[] = [];
        for (const k of Object.keys(o).sort()) {
          const e = enc(o[k]);
          if (e !== undefined) parts.push(`${JSON.stringify(k)}:${e}`);
        }
        return `{${parts.join(',')}}`;
      }
      const toJSON = (x as { toJSON?: () => unknown }).toJSON;
      if (typeof toJSON === 'function') return enc(toJSON.call(x));
    }
    return JSON.stringify(x);
  };
  return enc(v) ?? 'null';
}

/** URL schemes `escape_url` leaves readable. */
/**
 * escape_url as a portal renders it (the escape_url_* cases): an http(s) URL
 * is normalized as a URL parser does it (lower-case host, punycode, "%20" for
 * a space, a "/" path when there's none); a mailto: URL is kept, but nothing
 * if it has a space; a tel: URL loses its spaces; a "/", "#" or "?" path is
 * kept as written. Anything else (another scheme, a relative "x/y" or "./x",
 * a number, none) gives "". In what it returns, "&" is "&amp;".
 */
function escapeUrl(v: unknown): string {
  if (typeof v !== 'string' && !(v instanceof SafeString)) return '';
  const raw = toStr(v).trim();
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(raw)?.[1].toLowerCase();
  let out: string;
  if (scheme === 'http' || scheme === 'https') {
    try { out = new URL(raw).href; } catch { return ''; }
  } else if (scheme === 'mailto') {
    if (/\s/.test(raw)) return '';
    out = raw;
  } else if (scheme === 'tel') {
    out = raw.replace(/\s+/g, '');
  } else if (scheme === undefined && /^[/#?]/.test(raw)) {
    out = raw; // kept as written on a portal, a space too
  } else return '';
  // A quote or angle bracket, which no case showed outside an http(s) URL
  // (where they're percent-encoded), is encoded the same way here, so the
  // result can't end the attribute it's printed in.
  return out.replace(/["<>]/g, (c) => encodeURIComponent(c)).replace(/&/g, '&amp;');
}

export const defaultFilters: Record<string, Filter> = {
  // ---- strings ----------------------------------------------------------
  // These three leave anything but a string as it is: `true|upper` is still true (f_case_non_strings).
  upper: (v) => (isString(v) ? keepSafe(v, str(v).toUpperCase()) : v),
  lower: (v) => (isString(v) ? keepSafe(v, str(v).toLowerCase()) : v),
  capitalize: (v) => { if (!isString(v)) return v; const s = str(v); return keepSafe(v, s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()); },
  // Words end only at whitespace, and a word's first letter may come after
  // digits or punctuation: "o'neil-smith (3rd)" is "O'neil-smith (3Rd)" (f_title_words).
  title: (v) => (isNone(v) ? v : keepSafe(v, titleCase(toStr(v)))),
  trim: (v, a, kw, ctx) => {
    // Jinjava reads the value with Objects.toString, so none (or an undefined
    // variable) trims to the text "null", which prints and is truthy (trim_none).
    if (v === null || isUndefined(v)) {
      ctx.warn('trim: the value is empty (none or undefined), and on HubSpot none|trim gives the text "null", which prints and counts as true in an if. Test the value itself before trimming it ({% if value and value|trim %})');
      v = 'null';
    }
    if (a.length || Object.keys(kw).length) ctx.warn('trim: HubL ignores the characters to trim; it always trims spaces. Use regex_replace to remove other characters');
    // Java's String.trim: every character up to a space, and no other whitespace.
    return keepSafe(v, toStr(v).replace(/^[\0- ]+/, '').replace(/(?<![\0- ])[\0- ]+$/, ''));
  },
  center: (v, a, kw) => {
    if (v === null || isUndefined(v)) return ''; // Jinjava returns null before reading the width
    const s = toStr(v);
    const w = bounded(javaInt(arg(a, kw, 0, 'width', 80), 80), 'center: width');
    if (s.length >= w) return keepSafe(v, s);
    const left = Math.floor((w - s.length) / 2);
    return keepSafe(v, ' '.repeat(left) + s + ' '.repeat(w - s.length - left));
  },
  replace: (v, a, kw) => {
    if (isNone(v)) return null;
    needs('replace', a, 2, 'the text to replace and what to put there');
    const s = toStr(v);
    const from0 = given(a, kw, 0, 'old');
    const to0 = given(a, kw, 1, 'new');
    // StringUtils.replace leaves the text alone when either one is null.
    if (from0 === null || to0 === null) return keepSafe(v, s);
    const old = toStr(from0);
    const nw = toStr(to0);
    const limit = given(a, kw, 2, 'count');
    const count = isNone(limit) ? -1 : javaInt(limit, NaN);
    if (Number.isNaN(count)) throw new ExpressionAbort(`replace: the count must be a whole number, got "${toStr(limit)}"`);
    // Commons Lang's StringUtils.replace leaves the string alone when the search string is empty.
    if (old === '') return keepSafe(v, s);
    if (count < 0) return keepSafe(v, s.split(old).join(nw));
    let out = s;
    let from = 0;
    for (let i = 0; i < count; i++) {
      const idx = out.indexOf(old, from);
      if (idx < 0) break;
      out = out.slice(0, idx) + nw + out.slice(idx + old.length);
      from = idx + nw.length;
    }
    return keepSafe(v, out);
  },
  regex_replace: (v, a, kw) => {
    needs('regex_replace', a, 2, 'a pattern and a replacement');
    const pattern0 = given(a, kw, 0, 'regex');
    const repl0 = given(a, kw, 1, 'new');
    if (pattern0 === null || repl0 === null) throw new ExpressionAbort('regex_replace: the pattern and the replacement can\'t be none (or an undefined variable); HubSpot renders nothing');
    if (isNone(v)) return null;
    const text = stringOnly('regex_replace', v);
    const pattern = toStr(pattern0);
    const repl = toStr(repl0);
    // RE2 regex syntax ((?i), \Q...\E, no backreferences or lookaround) and
    // Java replacements ($0, \$), as on HubSpot.
    let re: RegExp;
    try { re = re2Regex(pattern); } catch (e) {
      throw new ExpressionAbort(`regex_replace: "${pattern}" isn't a valid regular expression (${(e as Error).message.replace(/^Invalid regular expression: /, '')})`);
    }
    let replacer: (...args: unknown[]) => string;
    try { replacer = javaReplacement(repl, re); } catch (e) {
      throw new ExpressionAbort(`regex_replace: bad replacement "${repl}": ${(e as Error).message}. Write \\$ for a literal $`);
    }
    return keepSafe(v, text.replace(re, replacer));
  },
  cut: (v, a, kw) => {
    needs('cut', a, 1, 'the text to remove');
    const gone = toStr(given(a, kw, 0, 'to_remove'));
    return keepSafe(v, gone ? toStr(v).split(gone).join('') : toStr(v));
  },
  split: (v, a, kw) => {
    // Without a separator (or with none) Jinjava splits on any whitespace.
    const given = arg(a, kw, 0, 'separator', null);
    const sep = isNone(given) ? null : toStr(given);
    if (sep === '') throw new ExpressionAbort('split: the separator can\'t be empty; use |list to get the characters');
    return guavaSplit(toStr(v), sep, javaInt(arg(a, kw, 1, 'limit', 0), 0));
  },
  truncate: (v, a, kw, ctx) => {
    if (!isString(v)) return v;
    return keepSafe(v, truncate(str(v), truncateLength(given(a, kw, 0, 'length'), 'truncate', ctx), javaBool(arg(a, kw, 1, 'killwords', false)), endText(given(a, kw, 2, 'end'))));
  },
  // Safe only when the value was (ae_html_filters, on Jinjava and HubSpot).
  truncatehtml: (v, a, kw, ctx) => {
    if (!isString(v)) return v;
    return keepSafe(v, truncateHtml(str(v), truncateLength(given(a, kw, 0, 'length'), 'truncatehtml', ctx), endText(given(a, kw, 1, 'end')), javaBool(arg(a, kw, 2, 'breakword', false))));
  },
  // Jinjava has a CloseHtmlFilter but never registers it, so on HubSpot
  // Filters other template languages have, which HubL doesn't: they print
  // nothing on HubSpot, so they do here, with a pointer to what works.
  sha256: notAFilter('sha256', 'md5 is the only hash HubL has'),
  base64encode: notAFilter('base64encode', 'use b64encode'),
  base64decode: notAFilter('base64decode', 'use b64decode'),
  // closehtml is an unknown filter and prints nothing (f_closehtml).
  closehtml: (_v, _a, _kw, ctx) => {
    ctx.warn('"closehtml" isn\'t a filter on HubSpot (Jinjava never registers it), so it prints nothing. Close the tags in the template, or use truncatehtml, which closes the tags it cuts');
    return undef('closehtml');
  },
  striptags: (v) => keepSafe(v, striptags(toStr(v))),
  // Java's \w+ with UNICODE_CHARACTER_CLASS: "well-known" is two words and "it's" is two (f_wordcount_words).
  wordcount: (v) => (toStr(v).match(/[\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\u200c\u200d]+/gu) ?? []).length,
  // Jinjava has no wrapstring: it always breaks with a newline.
  wordwrap: (v, a, kw, ctx) => {
    if (a.length > 2) ctx.warn('wordwrap: HubL ignores the third argument and always wraps with a newline; use |replace("\\n", "<br>") after it');
    return keepSafe(v, wordwrap(toStr(v), javaInt(arg(a, kw, 0, 'width', 79), 79), javaBool(arg(a, kw, 1, 'break_long_words', true))));
  },
  indent: (v, a, kw) => {
    for (const k of Object.keys(kw)) if (k !== 'width' && k !== 'indentfirst') throw new ExpressionAbort(`indent: there's no argument named "${k}"; use width and indentfirst`);
    if (a.length > 2) throw new ExpressionAbort('indent takes at most two arguments; HubSpot renders nothing with more');
    const w = given(a, kw, 0, 'width');
    const width = w === undefined ? 4 : isNum(w) ? num(w) : isString(w) && /^[-+]?\d+(\.\d+)?$/.test(str(w)) ? Number(str(w)) : NaN;
    if (Number.isNaN(width)) throw new ExpressionAbort(`indent: the width must be a number of spaces, got ${w === null ? 'none' : `"${toStr(w)}"`}; HubSpot renders nothing`);
    const first = isTruthy(arg(a, kw, 1, 'indentfirst', false));
    const lines = toStr(v).split('\n');
    // Only bound the width when some line will actually be indented.
    if (!first && lines.length < 2) return toStr(v);
    // A negative width indents by nothing, as StringUtils.repeat does.
    const pad = ' '.repeat(Math.max(0, Math.trunc(bounded(width, 'indent: width'))));
    // Blank lines are indented too (Guava's splitter keeps them).
    return lines.map((l, i) => (i === 0 && !first ? l : pad + l)).join('\n');
  },
  format: (v, a) => pyFormat(toStr(v), a),
  // Jinjava's urlize returns a plain string, so with autoescape on the whole
  // result is escaped. Only already-safe input stays safe (the links themselves
  // are built with escaped parts).
  urlize: (v, a, kw) => keepSafe(v, urlize(toStr(v), has(a, kw, 0, 'trim_url_limit') ? num(arg(a, kw, 0, 'trim_url_limit', 0)) : undefined, isTruthy(arg(a, kw, 1, 'nofollow', false)), kw.target !== undefined ? toStr(kw.target) : has(a, kw, 2, 'target') ? toStr(a[2]) : undefined)),
  // Java's Objects.toString: none (and an undefined name) is "null" (f_string_none).
  string: (v) => (v instanceof SafeString ? v : isNone(v) ? 'null' : toStr(v)),
  // Strings work in UTF-16 code units, as in Java.
  // Anything but a list or a string, a dict too, comes back as it is.
  reverse: (v) => (isString(v) ? keepSafe(v, str(v).split('').reverse().join('')) : Array.isArray(v) ? [...v].reverse() : v instanceof Set ? [...v].reverse() : v),

  // ---- escaping ---------------------------------------------------------
  safe: (v) => markSafe(v),
  // escape escapes a value even when it's marked safe, and escapes it again
  // when it's already escaped (Jinjava and HubSpot both do). The result is
  // marked safe only when the value was, so inside {% autoescape %} plain
  // text is escaped twice (ae_escape_filters).
  escape: (v) => keepSafe(v, escapeHtml(toStr(v))),
  e: (v) => keepSafe(v, escapeHtml(toStr(v))),
  // HubSpot's escape_html and escape_attr also keep "safe" only when the value
  // had it; escape_attr leaves ">" alone and writes quotes as &#34; and &#39;
  // (ae_escape_html_attr, f_escape_attr_chars, both HubSpot-only).
  escape_html: (v) => keepSafe(v, escapeHtml(toStr(v))),
  forceescape: (v) => keepSafe(v, escapeHtml(toStr(v))),
  escape_attr: (v) => keepSafe(v, toStr(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&#34;').replace(/'/g, '&#39;')),
  escapejs: (v) => keepSafe(v, escapeJs(toStr(v))),
  escape_js: (v) => keepSafe(v, escapeJsHex(toStr(v))),
  escapejson: (v) => keepSafe(v, escapeJson(toStr(v))),
  escape_json: notAFilter('escape_json', 'use escapejson, without the underscore'),
  escape_jinjava: (v) => keepSafe(v, toStr(v).replace(/\{/g, '&lbrace;').replace(/\}/g, '&rbrace;')),
  unescape_html: (v) => keepSafe(v, unescapeHtml(toStr(v))),
  urlencode: (v, a) => {
    if (isNone(v) && a.length) return javaUrlEncode(toStr(a[0]));
    if (isDict(v)) return dictKeys(v).map((k) => `${javaUrlEncode(k)}=${javaUrlEncode(toStr(dictGet(v, k)))}`).join('&');
    return keepSafe(v, javaUrlEncode(toStr(v)));
  },
  escape_url: (v) => keepSafe(v, toStr(escapeUrl(v))),
  urldecode: (v, a) => {
    if (isNone(v) && a.length) return javaUrlDecode(toStr(a[0]));
    if (isDict(v)) return dictKeys(v).map((k) => `${javaUrlDecode(k)}=${javaUrlDecode(toStr(dictGet(v, k)))}`).join('&');
    return javaUrlDecode(toStr(v));
  },
  xmlattr: (v, a, kw, ctx) => {
    const autospace = javaBool(arg(a, kw, 0, 'autospace', true));
    if (!isDict(v)) return v;
    // Jinjava keeps null values (as "") and joins attributes with newlines.
    // (A HubSpot page then shows spaces inside a complete element such as
    // <div ...></div>, because HubSpot rewrites the page's HTML.)
    // A key that isn't a valid attribute name would let data inject markup into
    // the (safe) result, so it is dropped with a warning.
    const parts: string[] = [];
    for (const k of dictKeys(v)) {
      if (k === '' || /[\s"'<>\/=`]/.test(k)) { ctx.warn(`xmlattr: skipped "${k}", which isn't a valid attribute name`); continue; }
      parts.push(`${k}="${escapeXml(toStr(dictGet(v, k)))}"`);
    }
    // Plain text, as in Jinjava: inside autoescape, its quotes are escaped.
    return (autospace ? ' ' : '') + parts.join('\n');
  },

  // ---- numbers ----------------------------------------------------------
  int: (v, a, kw, ctx) => {
    const def = num(arg(a, kw, 0, 'default', 0));
    if (isNum(v)) return Math.trunc(num(v));
    const s = toStr(v).trim();
    // Jinjava's int filter has no base argument: a second argument is ignored.
    if (has(a, kw, 1, 'base')) ctx.warn('int: HubL ignores the base argument; the value is read as a decimal number');
    const n = parseLocaleNumber(s, defaultLocale(ctx));
    return Number.isNaN(n) ? def : Math.trunc(n);
  },
  // A 32-bit float, as Jinjava's FloatFilter gives: see toFloat32.
  float: (v, a, kw, ctx) => {
    const def = num(arg(a, kw, 0, 'default', 0));
    if (isNum(v)) return toFloat32(num(v));
    if (v === null || isUndefined(v)) return toFloat32(def);
    const n = parseLocaleNumber(toStr(v), defaultLocale(ctx));
    return toFloat32(Number.isNaN(n) ? def : n);
  },
  abs: (v) => {
    if (isNone(v)) return null;
    if (isNum(v) && !(v instanceof JDouble && v.text !== undefined)) return isFloat(v) ? dbl(Math.abs(num(v))) : Math.abs(num(v));
    const d = decimalOf('abs', v);
    return decimalValue(d.n < 0n ? { n: -d.n, scale: d.scale } : d);
  },
  round: (v, a, kw) => {
    // Jinjava returns a BigDecimal with the requested scale: 9.5|round(2) is "9.50", 2.5|round is "3".
    // Jinjava gives null for none, and fails the expression for anything that isn't a number.
    if (v === null || v === undefined || isUndefined(v)) return null;
    if ((!isNum(v) && !isString(v)) || (isNum(v) && !Number.isFinite(num(v)))) {
      throw new ExpressionAbort(`round: "${toStr(v)}" isn't a number, so Jinjava renders nothing`);
    }
    const precision = javaInt(arg(a, kw, 0, 'precision', 0), 0);
    const method = toStr(arg(a, kw, 1, 'method', 'common'));
    // Jinjava rounds new BigDecimal(value.toString()) exactly. A double can't
    // always hold or print the result, so it's carried as text.
    if (isNum(v) || isString(v)) {
      bounded(Math.abs(precision), 'round: precision');
      const bd = bigDecimalRound(toStr(v), precision, method);
      if (!bd && isString(v)) throw new ExpressionAbort(`round: "${toStr(v)}" isn't a number, so Jinjava renders nothing`);
      if (bd) {
        if (precision <= 0 && Number.isSafeInteger(bd.value) && /^-?\d+$/.test(bd.text)) return bd.value;
        return new JDouble(bd.value, Math.max(precision, 0), bd.text);
      }
    }
    if (precision < 0) return roundTo(num(v), 0, method);
    // Jinjava rounds BigDecimal(Double.toString(v)): when that already has no more
    // decimals than asked for, nothing changes (1.0000000000000002|round(16)).
    const short = String(num(v));
    if (precision > 0 && !/e/i.test(short) && (short.split('.')[1] ?? '').length <= precision) {
      return new JDouble(num(v), bounded(precision, 'round: precision'));
    }
    // Past 15 decimals a double can't hold the result, so round the decimal string itself.
    if (precision > 15 && !/e/i.test(short)) return new JDouble(Number(roundDecimal(short, precision, method)), bounded(precision, 'round: precision'));
    // Doubles carry ~15 significant digits, so round with at most 15 decimals;
    // the printed scale is still the requested one, as for a BigDecimal.
    const r = roundTo(num(v), Math.min(precision, 15), method);
    return precision === 0 ? r : new JDouble(r, bounded(precision, 'round: precision'));
  },
  // add, multiply, divide and sum are BigDecimal arithmetic on HubSpot, so
  // 0.1|add(0.2) is 0.3, though 0.1 + 0.2 isn't.
  add: (v, a, kw) => {
    if (isNone(v)) return null;
    needs('add', a, 1, 'the number to add');
    const base = decimalOf('add', v);
    const addend = given(a, kw, 0, 'addend');
    return decimalValue(addend === null ? base : addDecimal(base, decimalOf('add', addend)));
  },
  multiply: (v, a) => {
    needs('multiply', a, 1, 'the number to multiply by');
    if (isNone(a[0])) return v;
    const by = decimalOf('multiply', a[0]);
    return decimalValue(multiplyDecimal(operandDecimal('multiply', v), by));
  },
  divide: (v, a) => {
    // The result has the dividend's decimals, rounded half up: 7|divide(2) is 4.
    needs('divide', a, 1, 'the number to divide by');
    if (isNone(a[0])) return v;
    const by = decimalOf('divide', a[0]);
    const n = operandDecimal('divide', v);
    if (by.n === 0n) throw new ExpressionAbort('divide: division by zero; HubSpot renders nothing');
    return decimalValue(divideDecimal(n, by));
  },
  divisible: (v, a, kw) => {
    if (!isNum(v)) return false; // text too: '8'|divisible(4) is false
    needs('divisible', a, 1, 'the number to divide by');
    const by = given(a, kw, 0, 'divisor');
    const text = toStr(by);
    if (!/^[-+]?\d+$/.test(text) || Number(text) === 0) throw new ExpressionAbort(`divisible: the divisor must be a whole number other than 0, got ${by === null ? 'none' : `"${text}"`}; HubSpot renders nothing`);
    return Math.trunc(num(v)) % Number(text) === 0;
  },
  log: (v, a, kw) => {
    const base = has(a, kw, 0, 'base') ? num(arg(a, kw, 0, 'base', Math.E)) : Math.E;
    return dbl(Math.log(num(v)) / Math.log(base));
  },
  root: (v, a, kw) => {
    const r = given(a, kw, 0, 'root');
    const n = isNone(r) ? 2 : isNum(r) ? num(r) : /^\s*$/.test(toStr(r)) ? NaN : Number(toStr(r));
    if (Number.isNaN(n)) throw new ExpressionAbort(`root: "${toStr(r)}" isn't a number; HubSpot renders nothing`);
    if (!isNum(v) && !isString(v)) return v;
    // Text gives a 50-digit BigDecimal on HubSpot; here it's a double (known difference).
    const x = isNum(v) ? num(v) : Number(decimalValue(decimalOf('root', v)));
    if (!(x > 0) || !(n > 0)) throw new ExpressionAbort(`root: HubSpot only takes the root of a number above 0 (and by a number above 0), got ${toStr(v)}`);
    return dbl(n === 2 ? Math.sqrt(x) : n === 3 ? Math.cbrt(x) : nthRoot(x, n));
  },
  filesizeformat: (v, a, kw) => filesizeformat(v, javaBool(arg(a, kw, 0, 'binary', false))),
  format_number: (v, a, kw, ctx) => {
    // Jinjava (FormatNumberFilter) uses Locale.forLanguageTag, which turns an
    // ill-formed tag ("de_DE", or "1" from format_number(decimal_precision=1),
    // whose keyword is read as the locale) into the root locale.
    const tag = toStr(arg(a, kw, 0, 'locale', null));
    let loc = tag || defaultLocale(ctx).replace(/_/g, '-');
    try { Intl.getCanonicalLocales(loc); } catch { loc = 'und'; }
    // It parses the value's text with an en-US DecimalFormat into a BigDecimal:
    // a leading number, with grouping commas and an upper-case E exponent, and
    // anything after it ignored ("12abc" is 12, "1e3" is 1). With no number it
    // warns and returns the value unchanged.
    const text = isNone(v) ? 'null' : toStr(v);
    const m = /^(-?)([\d,]*)(?:\.(\d*))?/.exec(text)!;
    const int = m[2].replace(/,/g, '');
    const frac = m[3] ?? '';
    if (!int && !frac) {
      ctx.warn(`format_number: could not read ${isNone(v) ? 'none' : `"${text}"`} as a number; pass a number or a string that starts with one, such as "1234.5"`);
      return isNone(v) ? '' : v;
    }
    const e = /^E(-?\d+)/.exec(text.slice(m[0].length));
    const exp = e ? Number(e[1]) : 0;
    // The output keeps as many decimals as the input has (BigDecimal scale),
    // capped by max_decimal_precision, rounding half to even as NumberFormat does.
    const scale = Math.min(100, Math.max(0, frac.length - exp));
    // Jinjava reads the precision with Integer.parseInt, so anything but an
    // int ("x", 1.0, none, an undefined variable, out of int range) makes the
    // filter fail (fn_bad_precision_*).
    let cap = scale;
    if (a.length > 1 || Object.prototype.hasOwnProperty.call(kw, 'max_decimal_precision')) {
      const p = arg(a, kw, 1, 'max_decimal_precision', null);
      cap = javaInt(p, NaN);
      if (Number.isNaN(cap)) {
        const got = isNone(p) || isUndefined(p) ? 'none (or an undefined variable)' : typeof p === 'string' || p instanceof SafeString ? `the text "${toStr(p)}"` : toStr(p);
        throw new ExpressionAbort(`format_number: max_decimal_precision must be an integer such as 2 (not 1.0, text or none, and within ±2147483647), got ${got}; HubSpot renders nothing for this`);
      }
    }
    const zero = !/[1-9]/.test(int + frac);
    const decimal = `${zero ? '' : m[1]}${int || '0'}.${frac || '0'}e${exp}`;
    return new Intl.NumberFormat(loc, { maximumFractionDigits: Math.max(0, Math.min(scale, cap)), roundingMode: 'halfEven' })
      .format(decimal as unknown as number);
  },
  format_currency_value: (v, a, kw, ctx) => {
    // HubSpot reads only keyword arguments here; positional ones are ignored.
    if (a.length) ctx.warn('format_currency_value ignores positional arguments on HubSpot; use locale=..., currency=..., maxDecimalDigits=..., minDecimalDigits=...');
    const loc = (toStr(kw.locale) || defaultLocale(ctx)).replace(/_/g, '-');
    const currency = toStr(kw.currency) || ctx.env.options.currency || 'USD';
    const opts: Intl.NumberFormatOptions = { style: 'currency', currency };
    if (kw.maxDecimalDigits !== undefined) opts.maximumFractionDigits = num(kw.maxDecimalDigits);
    if (kw.minDecimalDigits !== undefined) opts.minimumFractionDigits = num(kw.minDecimalDigits);
    if (opts.maximumFractionDigits !== undefined && opts.minimumFractionDigits === undefined) opts.minimumFractionDigits = Math.min(2, opts.maximumFractionDigits);
    try { return new Intl.NumberFormat(loc, opts).format(num(v)); } catch { return toStr(v); }
  },
  // Only true, 1 and the words true, on, yes, y and t: 2|bool and 1.0|bool are false.
  bool: (v) => typeof v === 'boolean' ? v : javaBool(isNone(v) ? '' : toStr(v)),

  // ---- sequences --------------------------------------------------------
  length: (v) => length(v),
  count: (v) => length(v),
  first: (v) => { const l = toList(v); return l.length ? l[0] : undef('first'); },
  last: (v) => { const l = toList(v); return l.length ? l[l.length - 1] : undef('last'); },
  // A dict, number or other single value becomes a one-item list, as in Jinjava.
  list: (v) => (isString(v) ? str(v).split('') : v === null || isUndefined(v) ? v : isDict(v) || typeof v === 'number' || typeof v === 'boolean' || v instanceof JDouble ? [v] : [...toList(v)]),
  join: (v, a, kw) => {
    const sepArg = a.length ? a[0] : kw.d ?? kw.separator ?? '';
    const sep = isNone(sepArg) ? 'null' : toStr(sepArg); // a none separator prints as text
    const attr = arg(a, kw, 1, 'attribute', null);
    const items = toList(v).map((x) => (attr !== null ? getPath(x, attr) : x));
    const anyUnsafe = items.some((x) => !(x instanceof SafeString));
    const out = items.map(toStr).join(sep);
    return anyUnsafe ? out : new SafeString(out);
  },
  sort: (v, a, kw) => {
    if (isNone(v)) return null;
    const reverse = javaBool(arg(a, kw, 0, 'reverse', false));
    const cs = javaBool(arg(a, kw, 1, 'case_sensitive', false));
    const attr = arg(a, kw, 2, 'attribute', null);
    const key = sortKey(cs);
    const items = [...toList(v)];
    // Negate the comparison rather than reversing the result: Jinjava's sort
    // stays stable with reverse=true, so tied items keep their input order.
    const dir = reverse ? -1 : 1;
    // As in Jinjava's SortFilter: a none item, or an item whose attribute is none or missing, is an
    // error for the whole expression, but only once a comparison reaches it (a one-item list is fine).
    const sortKeyOf = (x: unknown) => {
      if (isNone(x) || isUndefined(x)) throw new ExpressionAbort('sort: the list contains a none item, which HubL can\'t sort; drop it first, e.g. |reject("none")');
      if (attr === null) return key(x);
      const k = getPath(x, attr);
      if (isNone(k) || isUndefined(k)) throw new ExpressionAbort(`sort: an item has no value for "${toStr(attr)}", which HubL can't sort; drop those items first, e.g. |selectattr("${toStr(attr)}")`);
      return key(k);
    };
    // Its comparator (ObjectComparator) only compares two Comparable values and calls anything else
    // equal, so dicts, lists and dict items (Map.Entry) keep their input order, reverse or not.
    const uncomparable = (k: unknown) => isDict(k) || Array.isArray(k) || k instanceof MapEntry || k instanceof SafeString;
    items.sort((x, y) => {
      const kx = sortKeyOf(x);
      const ky = sortKeyOf(y);
      if (uncomparable(kx) || uncomparable(ky)) return 0;
      // Java's compareTo fails across types. It fails for 1 and 2.5 too (a Long and a Double), but here
      // whole numbers in local data may stand for doubles on HubSpot, so numbers always compare.
      if (kindOf(kx) !== kindOf(ky)) throw new ExpressionAbort(`sort: HubL can't sort ${kindOf(kx)}s and ${kindOf(ky)}s together; convert them to one type first, e.g. |map('string')`);
      return dir * compare(kx, ky);
    });
    return items;
  },
  dictsort: (v, a, kw, ctx) => {
    if (!isDict(v) && !(v instanceof Map)) return v;
    const cs = javaBool(arg(a, kw, 0, 'case_sensitive', false));
    const byValue = toStr(arg(a, kw, 1, 'by', 'key')).toLowerCase() === 'value';
    // Jinjava's dictsort has no reverse argument: a third argument is ignored.
    if (isTruthy(arg(a, kw, 2, 'reverse', false))) {
      ctx.warn('dictsort: HubL\'s dictsort has no reverse argument, so the pairs stay in ascending order. Add |reverse after it to reverse them');
    }
    const key = sortKey(cs);
    const items = dictKeys(v).map((k) => [k, dictGet(v, k)] as [string, unknown]);
    items.sort((x, y) => compare(key(byValue ? x[1] : x[0]), key(byValue ? y[1] : y[0])));
    // Each pair is a Map.Entry (pair.key, pair.value), which prints as key=value.
    return items.map(([k, x]) => new MapEntry(k, x));
  },
  unique: (v, a, kw) => {
    const attr = arg(a, kw, 0, 'attr', arg(a, kw, 0, 'attribute', null));
    const seen: unknown[] = [];
    return toList(v).filter((x) => {
      const k = attr !== null ? getPath(x, attr) : x;
      if (seen.some((s) => sameElement(s, k))) return false;
      seen.push(k);
      return true;
    });
  },
  sum: (v, a, kw, ctx) => {
    // The first argument is the number to start from; the attribute is only read by name.
    const attr = isNone(kw.attribute) ? null : kw.attribute;
    if (kw.start !== undefined) ctx.warn('sum: HubL ignores start=; pass the starting number first, as in sum(10, attribute="price")');
    let total: Decimal = { n: 0n, scale: 0 };
    if (a.length) {
      if (isNone(a[0])) throw new ExpressionAbort('sum: the starting number is none (or an undefined variable); HubSpot renders nothing');
      const start = parseDecimal(toStr(a[0]));
      if (start) total = addDecimal(total, start);
      else ctx.warn(`sum: the first argument is the number to start from, and "${toStr(a[0])}" isn't one, so HubSpot ignores it. To add up an attribute, write sum(attribute="${toStr(a[0])}")`);
    }
    for (const item of toList(v)) {
      const x = attr === null ? item : getPath(item, attr);
      // Anything that isn't a number counts as 0.
      const d = isNone(x) ? undefined : isNum(x) ? exactDecimal(num(x)) : parseDecimal(toStr(x));
      if (d) total = addDecimal(total, d);
    }
    return decimalValue(total);
  },
  batch: (v, a, kw) => {
    // Read like NumberUtils.toInt (2.5 or a value past int range is 0); a negative size is one unpadded row.
    const size = javaInt(arg(a, kw, 0, 'linecount', 0), 0);
    const items = toList(v);
    if (size === 0) return [];
    if (size < 0) return items.length ? [items] : [];
    bounded(size, 'batch: linecount');
    const fill = arg(a, kw, 1, 'fill_with', null);
    const out: unknown[][] = [];
    for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
    if (out.length) { const last = out[out.length - 1]; while (last.length < size) last.push(fill); }
    return out;
  },
  // Jinjava's slice splits into chunks of N items (not N chunks, as Jinja2 does).
  slice: (v, a, kw, ctx) => {
    needs('slice', a, 1, 'the number of items in each slice');
    const items = toList(v);
    const fills = has(a, kw, 1, 'fill_with');
    // Read like NumberUtils.toInt (2.5 is the default, 3); must be positive; capped at 1000, as in Jinjava.
    let n = javaInt(arg(a, kw, 0, 'slices', 3), 3);
    if (n <= 0) throw new ExpressionAbort(`slice: 1st argument with value ${n} must be a positive number`);
    if (n > 1000) {
      ctx.warn(`The value of the 'slices' parameter is greater than 1000. It's been reduced to 1000`);
      n = 1000;
    }
    const out: unknown[][] = [];
    for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n));
    if (fills && out.length) {
      const fill = arg(a, kw, 1, 'fill_with', null);
      const last = out[out.length - 1];
      while (last.length < n) last.push(fill);
    }
    return out;
  },
  groupby: (v, a, kw) => {
    needs('groupby', a, 1, 'the attribute to group by');
    const attr = toStr(given(a, kw, 0, 'attribute'));
    // Jinjava groups by the attribute's text, so 1 and '1' are one group, and none is "null".
    const groups = new Map<string, unknown[]>();
    for (const x of toList(v)) {
      const k = getPath(x, attr);
      const grouper = isNone(k) ? 'null' : toStr(k);
      const list = groups.get(grouper);
      if (list) list.push(x); else groups.set(grouper, [x]);
    }
    return [...groups].map(([grouper, list]) => ({ grouper, list, items: list }));
  },
  map: (v, a, kw, ctx) => {
    const items = toList(v);
    if (!a.length && !Object.keys(kw).length) throw new ExpressionAbort('map needs the name of a filter or an attribute; HubSpot renders nothing without it');
    if (Object.prototype.hasOwnProperty.call(kw, 'attribute')) {
      if (isNone(kw.attribute)) throw new ExpressionAbort('map: the attribute is none (or an undefined variable); HubSpot renders nothing');
      if (kw.default !== undefined) ctx.warn('map: HubL ignores default=; an item without the attribute gives none');
      return items.map((x) => getPath(x, kw.attribute));
    }
    if (isNone(a[0])) throw new ExpressionAbort('map: the name of the filter or attribute is none (or an undefined variable; it needs quotes, as in map("name")); HubSpot renders nothing');
    const name = toStr(a[0]);
    // map('upper') applies a filter; a name that isn't a filter reads that attribute.
    if (!ctx.env.filters.has(name)) return items.map((x) => getPath(x, name));
    return items.map((x) => ctx.callFilter(name, x, a.slice(1), {}));
  },
  select: (v, a, _kw, ctx) => { const t = testArg('select', a, 0, ctx); return toList(v).filter((x) => ctx.callTest(t, x, a.slice(1))); },
  reject: (v, a, _kw, ctx) => { const t = testArg('reject', a, 0, ctx); return toList(v).filter((x) => !ctx.callTest(t, x, a.slice(1))); },
  selectattr: (v, a, _kw, ctx) => { const t = attrTest('selectattr', a, ctx); return toList(v).filter((x) => ctx.callTest(t, getPath(x, a[0]), a.slice(2))); },
  rejectattr: (v, a, _kw, ctx) => { const t = attrTest('rejectattr', a, ctx); return toList(v).filter((x) => !ctx.callTest(t, getPath(x, a[0]), a.slice(2))); },
  attr: (v, a, kw) => getPath(v, arg(a, kw, 0, 'name', '')),
  random: (v) => { const l = toList(v); return l.length ? l[Math.floor(Math.random() * l.length)] : undef('random'); },
  shuffle: (v) => {
    const l = [...toList(v)];
    for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
    return l;
  },
  union: (v, a) => { needs('union', a, 1, 'the other list'); return setOp(v, a[0], 'union'); },
  intersect: (v, a) => { needs('intersect', a, 1, 'the other list'); return setOp(v, a[0], 'intersect'); },
  difference: (v, a) => { needs('difference', a, 1, 'the other list'); return setOp(v, a[0], 'difference'); },
  symmetric_difference: (v, a) => { needs('symmetric_difference', a, 1, 'the other list'); return setOp(v, a[0], 'symdiff'); },

  // ---- data -------------------------------------------------------------
  default: (v, a, kw) => {
    // Jinjava names these arguments default_value and truthy, and fails on any other name.
    for (const k of Object.keys(kw)) {
      if (k !== 'default_value' && k !== 'truthy') throw new ExpressionAbort(`default: there's no argument named "${k}"; write default(value, true) or default(value, truthy=true)`);
    }
    const def = given(a, kw, 0, 'default_value');
    if (a.length > 2) throw new ExpressionAbort('default takes at most two arguments; HubSpot renders nothing with more');
    if (def === undefined) throw new ExpressionAbort('default needs the value to use; HubSpot renders nothing without it');
    if (javaBool(arg(a, kw, 1, 'truthy', false)) ? isTruthy(v) : !isNone(v)) return v;
    // Anything but a list or dict comes back as text: (x|default(5)) + 1 is "51" (f_default_text).
    return def === null || Array.isArray(def) || typeof def === 'object' && !isString(def) && !isNum(def) && !(def instanceof Date) || typeof def === 'function' ? def : toStr(def);
  },
  d: (v, a, kw, ctx) => defaultFilters.default(v, a, kw, ctx),
  tojson: (v) => keepSafe(v, toJson(v)),
  fromjson: (v) => {
    if (isNone(v)) return null;
    const text = stringOnly('fromjson', v);
    // A number written with a point or an exponent is a Double: {"a": 1.0} prints as {a=1.0}.
    const revive = (_k: string, x: unknown, c?: { source?: string }) => (typeof x === 'number' && /[.eE]/.test(c?.source ?? '') ? dbl(x) : x);
    try { return JSON.parse(text, revive); } catch (e) { throw new ExpressionAbort(`fromjson: the text isn't valid JSON (${(e as Error).message}); HubSpot renders nothing`); }
  },
  // A ZonedDateTime shows as its milliseconds (checked on a portal).
  pprint: (v) => (isNone(v) ? 'null' : `(${javaType(v)}: ${(Array.isArray(v) || isDict(v)) && !javaTypeOf(v) ? repr(v) : v instanceof ZonedDate && v.java ? v.getTime() : toStr(v)})`),
  md5: (v) => (isString(v) ? createHash('md5').update(str(v)).digest('hex') : v),
  b64encode: (v, a, kw) => {
    const cs = charset('b64encode', a, kw);
    return encodeText(isString(v) ? str(v) : pyish(v), cs).toString('base64');
  },
  b64decode: (v, a, kw) => {
    const cs = charset('b64decode', a, kw);
    const text = stringOnly('b64decode', v);
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.replace(/=+$/, '').length % 4 === 1 || (text.includes('=') && text.length % 4)) {
      throw new ExpressionAbort('b64decode: the text isn\'t valid Base64; HubSpot renders nothing');
    }
    return decodeText(Buffer.from(text, 'base64'), cs);
  },
  ipaddr: (v, a, kw) => ipFilter('ipaddr', v, a, kw),
  ipv4: (v, a, kw) => ipFilter('ipv4', v, a, kw),
  ipv6: (v, a, kw) => ipFilter('ipv6', v, a, kw),
  render: (v, _a, _kw, ctx) => keepSafe(v, ctx.renderString(toStr(v), `${ctx.template}#render`)),

  // ---- dates ------------------------------------------------------------
  datetimeformat: (v, a, kw, ctx) => {
    const d = dateOrWarn(v, ctx, 'datetimeformat');
    if (!d) return '';
    // Jinjava reads the locale with Locale.forLanguageTag, so "de_DE" (an underscore) is the root locale.
    const tag = toStr(arg(a, kw, 2, 'locale', null));
    let loc = locale(a, kw, 2, ctx);
    if (tag) { try { Intl.getCanonicalLocales(tag); } catch { loc = ROOT_LOCALE; } }
    // With no zone given, Jinjava formats in the date's own zone.
    return strftime(d, toStr(arg(a, kw, 0, 'format', '%H:%M / %d-%m-%Y')), tz(a, kw, 1) ?? ownZone(d), loc);
  },
  format_date: (v, a, kw, ctx) => {
    const d = dateOrWarn(v, ctx, 'format_date');
    return d ? formatStyled(d, 'date', toStr(arg(a, kw, 0, 'format', 'medium')), tz(a, kw, 1), locale(a, kw, 2, ctx)) : '';
  },
  format_time: (v, a, kw, ctx) => {
    const d = dateOrWarn(v, ctx, 'format_time');
    return d ? formatStyled(d, 'time', toStr(arg(a, kw, 0, 'format', 'medium')), tz(a, kw, 1), locale(a, kw, 2, ctx)) : '';
  },
  format_datetime: (v, a, kw, ctx) => {
    const d = dateOrWarn(v, ctx, 'format_datetime');
    return d ? formatStyled(d, 'datetime', toStr(arg(a, kw, 0, 'format', 'medium')), tz(a, kw, 1), locale(a, kw, 2, ctx)) : '';
  },
  unixtimestamp: (v, _a, _kw, ctx) => { const d = dateOrWarn(v, ctx, 'unixtimestamp'); return d ? d.getTime() : ''; },
  strtotime: (v, a, kw) => strToTime(v, arg(a, kw, 0, 'format', undefined)),
  strtodate: (v, a, kw) => strToDate(v, arg(a, kw, 0, 'format', undefined)),
  plus_time: (v, a, kw, ctx) => shiftTime(v, a, kw, ctx, 'plus_time', 1),
  minus_time: (v, a, kw, ctx) => shiftTime(v, a, kw, ctx, 'minus_time', -1),
  between_times: (v, a, kw, ctx) => {
    needs('between_times', a, 2, 'the end date and a unit, as in between_times(end, "days")');
    const d1 = dateOrWarn(v, ctx, 'between_times');
    const d2 = dateOrWarn(arg(a, kw, 0, 'end', null), ctx, 'between_times');
    return d1 && d2 ? diffTime(d1, d2, toStr(arg(a, kw, 1, 'timeunit', 'days'))) : undef('between_times');
  },
};

export { contains };
