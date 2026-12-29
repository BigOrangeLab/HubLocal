// SPDX-License-Identifier: GPL-3.0-or-later
//
// Value model. Template values are plain JS values:
//   strings, numbers, booleans, null (None), arrays (lists/tuples),
//   plain objects or Maps (dicts), functions (callables), plus the
//   classes below. Behavior follows Jinjava where it differs from Jinja2:
//   undefined values render as "", booleans render as "true"/"false".

import { ExpressionAbort } from './errors.ts';
import { javaDouble } from './java.ts';
import { dateParts, intlZone } from './dates.ts';

/** How deep printing and comparison go before giving up (cyclic or absurdly nested data). */
const MAX_NESTING = 200;

export class Undefined {
  readonly name: string;
  constructor(name: string) { this.name = name; }
  toString(): string { return ''; }
}

export const UNDEFINED = new Undefined('');

export function undef(name: string): Undefined {
  return new Undefined(name);
}

export function isUndefined(v: unknown): v is Undefined {
  return v === undefined || v instanceof Undefined;
}

export function isNone(v: unknown): boolean {
  return v === null || isUndefined(v);
}

/** A string already marked safe for HTML output. */
export class SafeString {
  readonly value: string;
  constructor(value: string) { this.value = value; }
  toString(): string { return this.value; }
  get length(): number { return this.value.length; }
}

export function markSafe(v: unknown): SafeString {
  return v instanceof SafeString ? v : new SafeString(toStr(v));
}

/** Keyword arguments handed to a callable as its final argument. */
export class Kwargs {
  readonly values: Record<string, unknown>;
  constructor(values: Record<string, unknown>) { this.values = values; }
}

export function splitKwargs(args: unknown[]): { args: unknown[]; kwargs: Record<string, unknown> } {
  const last = args[args.length - 1];
  if (last instanceof Kwargs) return { args: args.slice(0, -1), kwargs: last.values };
  return { args, kwargs: {} };
}

/**
 * A float whose value happens to be integral (2.0). Jinjava keeps Long and
 * Double apart, so `4 / 2` renders "2.0" while `2 * 2` renders "4". Non-integral
 * floats are plain JS numbers; only integral ones need this wrapper.
 */
export class JDouble {
  readonly value: number;
  /** Fixed number of decimals, for Jinjava BigDecimal results such as `round(2)` ("9.50"). */
  readonly scale: number | undefined;
  /** Exact printed form, for a BigDecimal a double can't hold (1.2E+3, 1500...0.0). */
  readonly text: string | undefined;
  constructor(value: number, scale?: number, text?: string) { this.value = value; this.scale = scale; this.text = text; }
  valueOf(): number { return this.value; }
  toString(): string {
    if (this.text !== undefined) return this.text;
    if (this.scale !== undefined) {
      // Jinjava builds a BigDecimal from Double.toString, so past ~15 digits the extra
      // places are zeros, not the double's binary expansion (0.1|round(20) is 0.1000...0).
      const short = String(this.value);
      if (this.scale > 15 && !/e/i.test(short)) {
        const [int, frac = ''] = short.split('.');
        if (frac.length <= this.scale) return `${int}.${frac.padEnd(this.scale, '0')}`;
      }
      // toFixed stops at 100 digits; a BigDecimal doesn't.
      return this.scale <= 100 ? this.value.toFixed(this.scale) : this.value.toFixed(100) + '0'.repeat(this.scale - 100);
    }
    return javaDouble(this.value);
  }
  toJSON(): number { return this.value; }
}

/** Wrap a result as a float (so 3 renders as "3.0"). */
export function dbl(n: number): number | JDouble {
  return Number.isInteger(n) && Number.isFinite(n) ? new JDouble(n) : n;
}

export function isNum(v: unknown): v is number | JDouble {
  return typeof v === 'number' || v instanceof JDouble;
}

export function isFloat(v: unknown): boolean {
  return v instanceof JDouble || (typeof v === 'number' && !Number.isInteger(v));
}

/** A dict entry as returned by dict.items(); renders as "key=value" like Java's Map.Entry. */
export class MapEntry {
  readonly key: unknown;
  readonly value: unknown;
  constructor(key: unknown, value: unknown) { this.key = key; this.value = value; }
  getKey(): unknown { return this.key; }
  getValue(): unknown { return this.value; }
}

/** Marker for template-defined macros so the renderer can pass `caller`. */
export const MACRO = Symbol('hublocal.macro');

export type Callable = ((...args: unknown[]) => unknown) & { [MACRO]?: boolean };

export function isDict(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  if (Array.isArray(v) || v instanceof SafeString || v instanceof Undefined || v instanceof Kwargs || v instanceof Date || v instanceof JDouble || v instanceof MapEntry || v instanceof NullLoopValue) return false;
  return true;
}

export function isString(v: unknown): v is string | SafeString {
  return typeof v === 'string' || v instanceof SafeString;
}

export function str(v: unknown): string {
  return v instanceof SafeString ? v.value : toStr(v);
}

export function dictKeys(v: unknown): string[] {
  if (v instanceof Map) return [...v.keys()].map(String);
  if (isDict(v)) return Object.keys(v);
  return [];
}

/**
 * Set an own property, even for keys like "__proto__" that plain assignment
 * would treat specially. Template data must never reach Object.prototype.
 */
export function setOwn(d: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(d, key, { value, writable: true, enumerable: true, configurable: true });
}

export const hasOwn = (o: object, key: string): boolean => Object.prototype.hasOwnProperty.call(o, key);

export function dictGet(v: unknown, key: string): unknown {
  if (v instanceof Map && v.has(key)) return v.get(key);
  if (isDict(v) && Object.prototype.hasOwnProperty.call(v, key)) return (v as Record<string, unknown>)[key];
  // Objects whose every property exists (ATTR_FALLBACK) answer for missing keys too.
  const fallback = (v instanceof Map || isDict(v)) ? (v as { [ATTR_FALLBACK]?: unknown })[ATTR_FALLBACK] : undefined;
  return typeof fallback === 'function' ? fallback(key) : undefined;
}

export function isTruthy(v: unknown): boolean {
  if (isUndefined(v) || v === null || v === false) return false;
  if (typeof v === 'number') return v !== 0 && !Number.isNaN(v);
  if (v instanceof JDouble) return v.value !== 0;
  // Jinjava: the string "false", in any case, is false too.
  if (typeof v === 'string') return v.length > 0 && v.toLowerCase() !== 'false';
  if (v instanceof SafeString) return v.value.length > 0 && v.value.toLowerCase() !== 'false';
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof Map || v instanceof Set) return v.size > 0;
  if (isDict(v)) return Object.keys(v).length > 0;
  return true;
}

/** Whole numbers are Java Longs; anything else is a Double, printed as Java prints it (1.5E7). */
function formatNumber(n: number): string {
  // A whole number is a Java long, printed in full (JS would switch to 1e+21 notation).
  // A long can't reach 2^63, which is what a saturated 2 ** 70 holds here: print
  // Long.MAX_VALUE (or MIN_VALUE). Java's long + - * wrap instead; hublocal doesn't.
  if (Number.isInteger(n)) return Number.isSafeInteger(n) ? String(n) : n >= 2 ** 63 ? '9223372036854775807' : n < -(2 ** 63) ? '-9223372036854775808' : BigInt(n).toString();
  return javaDouble(n);
}

/**
 * Named values on a list, readable as list.name (as a Java list subclass with
 * getters would be). Set it with withListAttrs.
 */
export const LIST_ATTRS: unique symbol = Symbol('hublocal.listAttrs');
export function withListAttrs<T extends unknown[]>(list: T, attrs: Record<string, unknown>): T {
  Object.defineProperty(list, LIST_ATTRS, { value: attrs, enumerable: false });
  return list;
}

/**
 * Objects can define how they print by implementing this method, for values
 * that are Java objects on HubSpot (whose toString isn't the map format).
 */
export const TO_STRING: unique symbol = Symbol('hublocal.toString');
/** The Java class name such an object has, for pprint ("(Name: toString)"). */
export const JAVA_TYPE: unique symbol = Symbol('hublocal.javaType');

/**
 * Marks an object standing for a Java bean. As in Jinjava's bean resolver, a
 * property name with an underscore is read in camelCase (`company_name` is
 * `companyName`), using Guava's LOWER_UNDERSCORE to LOWER_CAMEL conversion.
 */
export const JAVA_BEAN: unique symbol = Symbol('hublocal.javaBean');

export function isJavaBean(v: unknown): boolean {
  return !!v && typeof v === 'object' && (v as { [JAVA_BEAN]?: unknown })[JAVA_BEAN] === true;
}

/** Guava's CaseFormat.LOWER_UNDERSCORE.to(LOWER_CAMEL, name), as Jinjava applies it to bean properties. */
export function beanPropertyName(name: string): string {
  if (!name.includes('_')) return name;
  // Guava changes the case of ASCII letters only.
  const lower = (w: string) => w.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const upper = (c: string) => (/[a-z]/.test(c) ? c.toUpperCase() : c);
  const [first, ...rest] = name.split('_');
  return lower(first) + rest.map((w) => (w ? upper(w[0]) + lower(w.slice(1)) : '')).join('');
}

/**
 * A function giving the value of a missing attribute or key, for objects
 * whose every property exists (such as an email preview's contact).
 */
export const ATTR_FALLBACK: unique symbol = Symbol('hublocal.attrFallback');

/** An object can give the value |tojson writes for it (a Java object's JSON form can differ from its fields). */
export const TO_JSON: unique symbol = Symbol('hublocal.toJson');

/**
 * What HubSpot puts in a loop variable for a none item, when the variable
 * already has a value: Jinjava's NullValue. It prints "null", counts as true
 * and isn't none. (Open-source Jinjava has this behind a legacy override, off
 * by default; HubSpot turns it on, as the for_none_item cases show.)
 */
export class NullLoopValue {
  [TO_STRING](): string { return 'null'; }
  toString(): string { return 'null'; }
}
export const NULL_LOOP_VALUE = new NullLoopValue();

/** The JAVA_TYPE an object declares, if any. */
export function javaTypeOf(v: unknown): string | undefined {
  const t = v && typeof v === 'object' ? (v as { [JAVA_TYPE]?: unknown })[JAVA_TYPE] : undefined;
  return typeof t === 'string' ? t : undefined;
}

function custom(v: unknown): string | undefined {
  if (v && typeof v === 'object' && typeof (v as { [TO_STRING]?: unknown })[TO_STRING] === 'function') {
    return (v as { [TO_STRING]: () => string })[TO_STRING]();
  }
  return undefined;
}

export function toStr(v: unknown): string {
  if (isUndefined(v) || v === null) return '';
  if (typeof v === 'string') return v;
  if (v instanceof SafeString) return v.value;
  if (typeof v === 'number') return formatNumber(v);
  if (v instanceof JDouble) return v.toString();
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'function') return '';
  if (v instanceof Date) return formatPyishDate(v);
  const c = custom(v);
  if (c !== undefined) return c;
  if (Array.isArray(v) || isDict(v) || v instanceof Map || v instanceof MapEntry) return repr(v);
  return String(v);
}

/**
 * A date with its own time zone. Plain Dates are PyishDates in UTC. A
 * ZonedDate is a PyishDate in `zone` (local_dt, strtotime with an offset),
 * or, with `java`, a Java ZonedDateTime (today()), which prints and reads
 * differently. `zone` is the id as HubSpot shows it: "Asia/Tokyo",
 * "+05:00", or "Z" for ZoneOffset.UTC.
 */
export class ZonedDate extends Date {
  readonly zone: string;
  readonly java: boolean;
  constructor(ms: number, zone: string, java = false) {
    super(ms);
    this.zone = zone;
    this.java = java;
  }
}

/**
 * `src`'s zone on another instant, for date arithmetic. The result is a
 * PyishDate even for a ZonedDateTime, as Jinjava's plus_time/minus_time give
 * (checked on a portal).
 */
export function withZoneOf(src: Date, d: Date): Date {
  return src instanceof ZonedDate && !Number.isNaN(d.getTime()) ? new ZonedDate(d.getTime(), src.zone) : d;
}

/** The zone a date compares with: plain dates are ZoneOffset.UTC. A ZonedDateTime (today()) never equals a PyishDate. */
const zoneKey = (d: Date) => `${d instanceof ZonedDate ? d.zone : 'Z'}${d instanceof ZonedDate && d.java ? ' java' : ''}`;

/** Java's equals: the same class, instant and zone (checked on a portal: +05:00 and Z differ, and so do today() and today()|plus_time(0, 'days')). */
export function sameDate(a: Date, b: Date): boolean {
  return a.getTime() === b.getTime() && zoneKey(a) === zoneKey(b);
}

const pad2 = (n: number) => String(n).padStart(2, '0');

function formatPyishDate(d: Date): string {
  const p = dateParts(d, intlZone(d) ?? 'UTC');
  if (!(d instanceof ZonedDate) || !d.java) {
    // A PyishDate prints the year of the era: 10 BC is 0010 (checked on a portal).
    const y = p.year > 0 ? p.year : 1 - p.year;
    return `${y > 9999 ? '+' : ''}${String(y).padStart(4, '0')}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hour)}:${pad2(p.minute)}:${pad2(p.second)}`;
  }
  // ISO years: -0009 for 10 BC, +10000 past 9999.
  const date = `${p.year > 9999 ? '+' : p.year < 0 ? '-' : ''}${String(Math.abs(p.year)).padStart(4, '0')}-${pad2(p.month)}-${pad2(p.day)}`;
  // Java's ZonedDateTime.toString(): seconds and milliseconds only when not 0,
  // the offset ("Z" for 0), then the region in brackets unless the zone is an offset.
  let time = `${pad2(p.hour)}:${pad2(p.minute)}`;
  if (p.second || p.ms) time += `:${pad2(p.second)}`;
  if (p.ms) time += `.${String(p.ms).padStart(3, '0')}`;
  const secs = Math.round(Math.abs(p.offsetMinutes) * 60);
  const off = secs === 0 ? 'Z' : `${p.offsetMinutes < 0 ? '-' : '+'}${pad2(Math.floor(secs / 3600))}:${pad2(Math.floor(secs / 60) % 60)}${secs % 60 ? `:${pad2(secs % 60)}` : ''}`;
  const region = /^(Z|[+-]\d{2}:\d{2})$/.test(d.zone) ? '' : `[${d.zone}]`;
  return `${date}T${time}${off}${region}`;
}

/**
 * How a value looks when printed inside a list or dict. Jinjava uses Java's
 * toString: [1, a, true, null] and {a=1, b=x}.
 */
export function repr(v: unknown, stack: object[] = []): string {
  if (isUndefined(v) || v === null) return 'null';
  if (typeof v === 'string') return v;
  if (v instanceof SafeString) return v.value;
  if (typeof v === 'number') return formatNumber(v);
  if (v instanceof JDouble) return v.toString();
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'object' && !(v instanceof Date)) {
    // Java prints a collection that contains itself as "(this Collection)";
    // deeper cycles overflow the stack there, so they abort the expression here.
    if (stack.length && stack[stack.length - 1] === v) return isDict(v) ? '(this Map)' : '(this Collection)';
    if (stack.includes(v)) throw new ExpressionAbort('Cannot print a value that contains itself');
    if (stack.length >= MAX_NESTING) throw new ExpressionAbort(`Cannot print a value nested more than ${MAX_NESTING} levels deep`);
  }
  const inner = (x: unknown) => repr(x, [...stack, v as object]);
  if (Array.isArray(v)) return '[' + v.map(inner).join(', ') + ']';
  if (v instanceof MapEntry) return `${v.key}=${inner(v.value)}`;
  const c = custom(v);
  if (c !== undefined) return c;
  if (v instanceof Map) return '{' + [...v.entries()].map(([k, x]) => `${String(k)}=${inner(x)}`).join(', ') + '}';
  if (v instanceof Set) return '[' + [...v].map(inner).join(', ') + ']';
  if (isDict(v)) return '{' + Object.entries(v).map(([k, x]) => `${k}=${inner(x)}`).join(', ') + '}';
  if (v instanceof Date) return formatPyishDate(v);
  return String(v);
}

export function toNumber(v: unknown): number {
  if (typeof v === 'number') return v;
  if (v instanceof JDouble) return v.value;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (isString(v)) {
    const s = str(v).trim();
    if (s === '') return NaN;
    return Number(s.replace(/,/g, ''));
  }
  if (v instanceof Date) return v.getTime();
  return NaN;
}

export function isNumeric(v: unknown): boolean {
  return isNum(v) || (isString(v) && str(v).trim() !== '' && !Number.isNaN(Number(str(v).trim())));
}

export function looseEquals(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (depth > MAX_NESTING) throw new ExpressionAbort(`Cannot compare values nested more than ${MAX_NESTING} levels deep (or containing themselves)`);
  if (isNone(a) && isNone(b)) return true;
  if (isNone(a) || isNone(b)) return false;
  if (a instanceof SafeString) a = a.value;
  if (b instanceof SafeString) b = b.value;
  if (a instanceof JDouble) a = a.value;
  if (b instanceof JDouble) b = b.value;
  if (typeof a === 'number' || typeof b === 'number') {
    if (typeof a === 'boolean' || typeof b === 'boolean') return a === b;
    if (isNumeric(a) && isNumeric(b)) return toNumber(a) === toNumber(b);
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => looseEquals(x, b[i], depth + 1));
  if (a instanceof Set || b instanceof Set) {
    return a instanceof Set && b instanceof Set && a.size === b.size && [...a].every((x) => [...b].some((y) => looseEquals(x, y, depth + 1)));
  }
  if (isDict(a) && isDict(b)) {
    const ka = dictKeys(a);
    const kb = dictKeys(b);
    return ka.length === kb.length && ka.every((k) => looseEquals(dictGet(a, k), dictGet(b, k), depth + 1));
  }
  if (a instanceof Date && b instanceof Date) return sameDate(a, b);
  return a === b;
}

/** The Java class Jinjava gives a value, as far as JUEL's coercion rules care. */
function jClass(v: unknown): 'long' | 'double' | 'boolean' | 'string' | 'other' {
  if (v instanceof JDouble) return 'double';
  if (typeof v === 'number') return Number.isInteger(v) ? 'long' : 'double';
  if (typeof v === 'boolean') return 'boolean';
  // Text marked |safe is a SafeString, its own class: it can't be read as a
  // number, and only equals itself or a plain string with the same text.
  if (typeof v === 'string') return 'string';
  return 'other';
}

function describe(v: unknown): string {
  return isString(v) ? `"${str(v)}"` : typeof v === 'boolean' ? 'a boolean' : toStr(v) || 'this value';
}

/** JUEL's coercion to Long: "" and none are 0, a string must be a whole number as written. */
function coerceLong(v: unknown): number {
  if (isNone(v) || v === '') return 0;
  if (v instanceof JDouble) return Math.trunc(v.value);
  if (typeof v === 'number') return Math.trunc(v);
  if (typeof v === 'string' && /^[-+]?\d+$/.test(v) && BigInt(v) >= -(2n ** 63n) && BigInt(v) < 2n ** 63n) return Number(v);
  throw new ExpressionAbort(`Cannot compare ${describe(v)} with a whole number: HubSpot can't read it as one. Compare it with a string instead, or convert it with |int`);
}

/** JUEL's coercion to Double: "" and none are 0, a string must be a number (Java's Double.valueOf). */
function coerceDouble(v: unknown): number {
  if (isNone(v) || v === '') return 0;
  if (v instanceof JDouble) return v.value;
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const s = v.replace(/^[\x00-\x20]+|[\x00-\x20]+$/g, '');
    if (/^[-+]?(NaN|Infinity|(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?[fFdD]?)$/.test(s)) return Number(s.replace(/[fFdD]$/, ''));
    // Java's hexadecimal form: 0x1.8p3 is 12.0.
    const hex = /^([-+]?)0[xX]([0-9a-fA-F]*)\.?([0-9a-fA-F]*)[pP]([-+]?\d+)[fFdD]?$/.exec(s);
    if (hex && (hex[2] || hex[3])) {
      const mant = parseInt(hex[2] + hex[3] || '0', 16) / 16 ** hex[3].length;
      // Split the power so 2 ** exp alone can't overflow or underflow when the product wouldn't.
      const e = Number(hex[4]);
      const half = Math.trunc(e / 2);
      return (hex[1] === '-' ? -1 : 1) * mant * 2 ** half * 2 ** (e - half);
    }
  }
  throw new ExpressionAbort(`Cannot compare ${describe(v)} with a number: HubSpot can't read it as one. Compare it with a string instead, or convert it with |float`);
}

/**
 * Java's equals(), for values inside lists and dicts: no coercion, so 1, 1.0
 * and "1" all differ.
 */
export function javaEquals(a: unknown, b: unknown, depth = 0): boolean {
  if (a === b) return true;
  if (depth > MAX_NESTING) throw new ExpressionAbort(`Cannot compare values nested more than ${MAX_NESTING} levels deep (or containing themselves)`);
  if (isNone(a) || isNone(b)) return isNone(a) && isNone(b);
  const ca = jClass(a);
  if (ca !== jClass(b)) return false;
  if (ca === 'long' || ca === 'double') return Object.is(coerceDouble(a), coerceDouble(b));
  if (ca === 'string') return str(a) === str(b);
  if (ca === 'boolean') return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => javaEquals(x, b[i], depth + 1));
  if (a instanceof Set || b instanceof Set) {
    return a instanceof Set && b instanceof Set && a.size === b.size && [...a].every((x) => [...b].some((y) => javaEquals(x, y, depth + 1)));
  }
  if (isDict(a) && isDict(b)) {
    const ka = dictKeys(a);
    const kb = dictKeys(b);
    return ka.length === kb.length && ka.every((k) => kb.includes(k) && javaEquals(dictGet(a, k), dictGet(b, k), depth + 1));
  }
  if (a instanceof Date && b instanceof Date) return sameDate(a, b);
  return false;
}

/**
 * The == operator and the equalto test (JUEL's eq): if either side is a
 * decimal both are read as decimals, else if either is a whole number both
 * are whole numbers, else booleans (by truthiness), else strings. So "" == 0
 * and "1" == 1 are true, "false" == false is true, and "abc" == 0 aborts the
 * expression because "abc" isn't a number.
 */
export function elEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (isNone(a) || isNone(b)) return isNone(a) && isNone(b);
  // Two values marked |safe are Java objects with no equals(): only the same one is equal.
  if (a instanceof SafeString && b instanceof SafeString) return false;
  const ca = jClass(a);
  const cb = jClass(b);
  if (ca === 'double' || cb === 'double') return Object.is(coerceDouble(a), coerceDouble(b));
  if (ca === 'long' || cb === 'long') return coerceLong(a) === coerceLong(b);
  if (ca === 'boolean' || cb === 'boolean') return isTruthy(a) === isTruthy(b);
  if (ca === 'string' || cb === 'string') return toStr(a) === toStr(b);
  return javaEquals(a, b);
}

/** Convert a value to another value's Java class, as Jinjava's type converter does. */
function convertLike(v: unknown, like: unknown): unknown {
  switch (jClass(like)) {
    case 'long': return coerceLong(v);
    case 'double': return new JDouble(coerceDouble(v));
    case 'boolean': return isTruthy(v);
    case 'string': return toStr(v);
    default: return v;
  }
}

/**
 * The `in` operator and the in/containing tests. For a list, HubSpot converts
 * the value to each item's type in turn and compares without further
 * coercion: "1" in [1] and 1 in ["1"] are true, "1.0" in [1] is false, and a
 * value that can't be converted (like "x" for a number) just doesn't match.
 * A none item only matches none when no other value comes before it, and
 * nothing is in text marked |safe, which isn't a string to Java.
 */
export function elContains(container: unknown, item: unknown): boolean {
  if (Array.isArray(container) || container instanceof Set) {
    let onlyNone = true;
    for (const x of container) {
      if (isNone(x)) {
        if (onlyNone && isNone(item)) return true;
        continue;
      }
      onlyNone = false;
      try {
        if (javaEquals(convertLike(item, x), x)) return true;
      } catch (e) {
        if (!(e instanceof ExpressionAbort)) throw e;
      }
    }
    return false;
  }
  if (container instanceof SafeString) return false;
  return contains(container, item);
}

/**
 * JUEL's coercion of a string to a number: Double.valueOf if it contains
 * "." or an exponent, otherwise Long.valueOf (no spaces, no grouping commas).
 */
export function coerceNumber(v: unknown): number | JDouble {
  const s = str(v);
  if (s === '') return 0; // JUEL reads an empty string as 0
  if (/[.eE]/.test(s)) {
    if (/^\s*[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?[fFdD]?\s*$/.test(s)) {
      const n = Number(s.trim().replace(/[fFdD]$/, ''));
      return Number.isInteger(n) ? new JDouble(n) : n;
    }
  } else if (/^[-+]?\d+$/.test(s)) return Number(s);
  throw new ExpressionAbort(`Cannot use "${s}" as a number`);
}

/**
 * <, <=, > and >= as JUEL's BooleanOperations does them, for the operators and
 * the tests (lt, le, gt, ge): none is neither above nor below anything, a
 * number makes the other side a number, a string makes it a string, and two
 * lists, dicts or other values that Java can't order fail the expression.
 */
export function elOrder(op: '<' | '<=' | '>' | '>=', a: unknown, b: unknown): boolean {
  const orSame = op === '<=' || op === '>=';
  if (isNone(a) || isNone(b)) return orSame && isNone(a) && isNone(b);
  if (typeof a === 'object' && a === b) return orSame;
  let c: number;
  if (isNum(a) || isNum(b)) {
    const float = isFloat(a) || isFloat(b);
    const n = (v: unknown) => {
      if (isNum(v)) return Number(v);
      if (typeof v === 'string') {
        const x = coerceNumber(v);
        // Next to a whole number, the text is read as a Long, which '12.7' isn't.
        if (!float && isFloat(x)) throw new ExpressionAbort(`Cannot compare "${v}" with a whole number: HubSpot can't read it as one. Convert it first with |float`);
        return Number(x);
      }
      throw new ExpressionAbort(`Cannot compare ${describe(v)} with a number; HubSpot renders nothing for it`);
    };
    c = compare(n(a), n(b));
  } else if (typeof a === 'string' || typeof b === 'string') c = compare(toStr(a), toStr(b));
  else if ((typeof a === 'boolean' && typeof b === 'boolean') || (a instanceof Date && b instanceof Date)) c = compare(a, b);
  else throw new ExpressionAbort(`Cannot order ${describe(a)} and ${describe(b)}: HubL can only compare numbers, text, dates and booleans with "${op}"`);
  return op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
}
export function compare(a: unknown, b: unknown): number {
  if (a instanceof SafeString) a = a.value;
  if (b instanceof SafeString) b = b.value;
  if (isNone(a) && isNone(b)) return 0;
  if (isNone(a)) return -1;
  if (isNone(b)) return 1;
  if (a instanceof Date) a = a.getTime();
  if (b instanceof Date) b = b.getTime();
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0;
  const na = toNumber(a);
  const nb = toNumber(b);
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na < nb ? -1 : na > nb ? 1 : 0;
  const sa = toStr(a);
  const sb = toStr(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/**
 * Turn any value into an array for iteration, the way Jinjava does: a string
 * is a single item (not its characters) and a dict iterates its values.
 */
export function toList(v: unknown): unknown[] {
  if (isUndefined(v) || v === null) return [];
  if (Array.isArray(v)) return v;
  if (isString(v)) return [v];
  if (v instanceof Map) return [...v.values()];
  if (v instanceof Set) return [...v];
  if (isDict(v)) {
    const it = (v as Record<PropertyKey, unknown>)[Symbol.iterator];
    if (typeof it === 'function') return [...(v as unknown as Iterable<unknown>)];
    return Object.values(v);
  }
  return [v];
}

export function length(v: unknown): number {
  if (isUndefined(v) || v === null) return 0;
  if (typeof v === 'string' || Array.isArray(v)) return v.length;
  if (v instanceof SafeString) return v.value.length;
  if (v instanceof Map || v instanceof Set) return v.size;
  if (isDict(v)) return Object.keys(v).length;
  return 0;
}

export function contains(container: unknown, item: unknown): boolean {
  if (isString(container)) return str(container).includes(toStr(item));
  if (Array.isArray(container)) return container.some((x) => looseEquals(x, item));
  if (container instanceof Map) return container.has(toStr(item));
  if (container instanceof Set) return container.has(item);
  if (isDict(container)) return Object.prototype.hasOwnProperty.call(container, toStr(item));
  return false;
}

/** Python-style methods available on built-in values (list.append, dict.items, ...). */
export function builtinMethod(obj: unknown, name: string): Callable | undefined {
  // A Java bean has its own methods, not a dict's (keys(), items(), ...).
  if (isJavaBean(obj)) return undefined;
  if (Array.isArray(obj)) {
    const list = obj;
    switch (name) {
      case 'append': return (x: unknown) => { list.push(x); return true; };
      case 'extend': return (xs: unknown) => { list.push(...toList(xs)); return true; };
      case 'insert': return (i: unknown, x: unknown) => { list.splice(toNumber(i), 0, x); return true; };
      case 'pop': return (i?: unknown) => {
        if (!list.length) return null;
        if (i === undefined) return list.pop();
        let idx = toNumber(i);
        if (idx < 0) idx += list.length;
        return list.splice(idx, 1)[0];
      };
      case 'remove': return (x: unknown) => {
        const idx = list.findIndex((y) => javaEquals(y, x));
        if (idx >= 0) list.splice(idx, 1);
        return idx >= 0;
      };
      case 'clear': return () => { list.length = 0; return true; };
      case 'index': return (x: unknown) => list.findIndex((y) => javaEquals(y, x));
      case 'count': return (x: unknown) => list.filter((y) => javaEquals(y, x)).length;
      case 'reverse': return () => { list.reverse(); return null; };
      case 'sort': return () => { list.sort(compare); return null; };
      case 'copy': return () => [...list];
      case 'contains': return (x: unknown) => list.some((y) => javaEquals(y, x));
      case 'size': return () => list.length;
      case 'isEmpty': return () => list.length === 0;
    }
    return undefined;
  }
  if (isDict(obj) && !(obj instanceof Map)) {
    const d = obj as Record<string, unknown>;
    switch (name) {
      case 'items': return () => Object.entries(d).map(([k, v]) => new MapEntry(k, v));
      case 'keys': return () => Object.keys(d);
      case 'values': return () => Object.values(d);
      case 'get': return (k: unknown, def: unknown = null) => (Object.prototype.hasOwnProperty.call(d, toStr(k)) ? d[toStr(k)] : def);
      case 'update': return (other: unknown) => {
        const { args, kwargs } = splitKwargs([other]);
        const src = args[0];
        for (const k of dictKeys(src)) setOwn(d, k, dictGet(src, k));
        for (const [k, v] of Object.entries(kwargs)) setOwn(d, k, v);
        return null;
      };
      case 'pop': return (k: unknown, def: unknown = null) => {
        const key = toStr(k);
        if (!Object.prototype.hasOwnProperty.call(d, key)) return def;
        const v = d[key];
        delete d[key];
        return v;
      };
      case 'put': return (k: unknown, v: unknown) => { setOwn(d, toStr(k), v); return null; };
      case 'setdefault': return (k: unknown, v: unknown = null) => {
        const key = toStr(k);
        if (!Object.prototype.hasOwnProperty.call(d, key)) setOwn(d, key, v);
        return d[key];
      };
      case 'clear': return () => { for (const k of Object.keys(d)) delete d[k]; return null; };
      case 'copy': return () => { const c: Record<string, unknown> = {}; for (const k of Object.keys(d)) setOwn(c, k, d[k]); return c; };
      case 'containsKey': return (k: unknown) => Object.prototype.hasOwnProperty.call(d, toStr(k));
      case 'size': return () => Object.keys(d).length;
    }
    return undefined;
  }
  if (obj instanceof Map) {
    const m = obj;
    switch (name) {
      // keys() may give keys of another type than the Map's own (content_by_ids
      // gives numbers), so items() pairs them with values() in the same order.
      case 'items': return () => { const vs = [...m.values()]; return [...m.keys()].map((k, i) => new MapEntry(k, vs[i])); };
      case 'keys': return () => [...m.keys()];
      case 'values': return () => [...m.values()];
      case 'get': return (k: unknown, def: unknown = null) => {
        if (m.has(toStr(k))) return m.get(toStr(k));
        const fallback = (m as { [ATTR_FALLBACK]?: unknown })[ATTR_FALLBACK];
        return typeof fallback === 'function' ? fallback(toStr(k)) : def;
      };
      case 'update': return (other: unknown) => { for (const k of dictKeys(other)) m.set(k, dictGet(other, k)); return null; };
      case 'containsKey': return (k: unknown) => m.has(toStr(k));
      case 'size': return () => m.size;
      // A Map subclass that holds more than its entries can say how to copy itself.
      case 'copy': return () => (typeof (m as { clone?: unknown }).clone === 'function' ? (m as unknown as { clone(): unknown }).clone() : new Map(m.entries()));
    }
    return undefined;
  }
  if (isString(obj)) {
    // Jinjava strings are Java strings: Java's String methods work, Python's
    // (upper, startswith, ...) do not. Use filters for those.
    const s = str(obj);
    switch (name) {
      case 'split': return (sep?: unknown) => (sep === undefined ? [s] : s.split(new RegExp(toStr(sep))));
      case 'startsWith': return (p: unknown) => s.startsWith(toStr(p));
      case 'endsWith': return (p: unknown) => s.endsWith(toStr(p));
      case 'toLowerCase': return () => s.toLowerCase();
      case 'toUpperCase': return () => s.toUpperCase();
      case 'strip': case 'trim': return () => s.trim();
      case 'stripLeading': return () => s.trimStart();
      case 'stripTrailing': return () => s.trimEnd();
      case 'replace': return (x: unknown, y: unknown) => s.split(toStr(x)).join(toStr(y));
      case 'replaceAll': return (x: unknown, y: unknown) => s.replace(new RegExp(toStr(x), 'g'), toStr(y));
      case 'contains': return (x: unknown) => s.includes(toStr(x));
      case 'length': return () => s.length;
      case 'indexOf': return (x: unknown) => s.indexOf(toStr(x));
      case 'lastIndexOf': return (x: unknown) => s.lastIndexOf(toStr(x));
      case 'substring': return (x: unknown, y?: unknown) => s.substring(toNumber(x), y === undefined ? undefined : toNumber(y));
      case 'charAt': return (i: unknown) => s.charAt(toNumber(i));
      case 'isEmpty': return () => s.length === 0;
      case 'isBlank': return () => s.trim().length === 0;
      case 'equals': return (x: unknown) => s === toStr(x);
      case 'equalsIgnoreCase': return (x: unknown) => s.toLowerCase() === toStr(x).toLowerCase();
      case 'concat': return (x: unknown) => s + toStr(x);
      case 'repeat': return (n: unknown) => s.repeat(Math.max(0, toNumber(n)));
      case 'matches': return (re: unknown) => new RegExp(`^(?:${toStr(re)})$`).test(s);
    }
  }
  return undefined;
}

/** Minimal %-style formatting used by the `format` filter. */
export function pyFormat(fmt: string, args: unknown[]): string {
  let i = 0;
  return fmt.replace(/%(\(([^)]+)\))?([-+ 0#]*)(\d+)?(?:\.(\d+))?([sdifrxXeEgG%])/g, (_m, _g, key, flags: string, width, prec, conv) => {
    if (conv === '%') return '%';
    let v: unknown = key !== undefined ? dictGet(args[0], key) : args[i++];
    let out: string;
    switch (conv) {
      case 'd': case 'i': out = String(Math.trunc(toNumber(v))); break;
      case 'f': case 'F': out = toNumber(v).toFixed(prec !== undefined ? Number(prec) : 6); break;
      case 'e': case 'E': out = toNumber(v).toExponential(prec !== undefined ? Number(prec) : 6); break;
      case 'g': case 'G': out = String(toNumber(v)); break;
      case 'x': out = Math.trunc(toNumber(v)).toString(16); break;
      case 'X': out = Math.trunc(toNumber(v)).toString(16).toUpperCase(); break;
      case 'r': out = repr(v); break;
      default: out = toStr(v); if (prec !== undefined) out = out.slice(0, Number(prec));
    }
    if (flags.includes('+') && /^[0-9]/.test(out) && 'difeEgG'.includes(conv)) out = '+' + out;
    if (width !== undefined) {
      const w = Number(width);
      if (flags.includes('-')) out = out.padEnd(w);
      else out = out.padStart(w, flags.includes('0') && 'dif'.includes(conv) ? '0' : ' ');
    }
    return out;
  });
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * Java's HashSet<String> order (default capacity 16), which Java code that
 * keeps strings in a HashSet or HashMap lists them in. Items that land in the same bucket keep insertion order.
 * `size` is how many entries the set held, when `items` is only part of it
 * (the capacity, and so the order, depends on it).
 */
export function hashSetOrder(items: string[], size = 0, cap = 16): string[] {
  const unique = [...new Set(items)];
  while (Math.max(unique.length, size) > cap * 0.75) cap *= 2;
  const buckets: string[][] = Array.from({ length: cap }, () => []);
  for (const s of unique) {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
    buckets[(h ^ (h >>> 16)) & (cap - 1)].push(s);
  }
  return buckets.flat();
}

/** dict + dict: the right side wins, and the keys come in the order of Java's new HashMap(left) with putAll(right). */
export function mergeDicts(l: unknown, r: unknown): Record<string, unknown> {
  const all = new Map<string, unknown>();
  for (const d of [l, r]) for (const k of dictKeys(d)) all.set(k, dictGet(d, k));
  // new HashMap(map) makes just enough buckets for that map, not the usual 16.
  const first = dictKeys(l).length || dictKeys(r).length;
  let cap = 1;
  while (cap < first / 0.75 + 1) cap *= 2;
  const out: Record<string, unknown> = {};
  for (const k of hashSetOrder([...all.keys()], 0, cap)) setOwn(out, k, all.get(k));
  return out;
}
