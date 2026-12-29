// SPDX-License-Identifier: GPL-3.0-or-later
//
// Small HubL functions that need no data: color_variant, type,
// resize_image_url and unixtimestamp. What each returns was checked on a
// HubSpot portal (the hf_* cases in oracle/hubspot-cases.json).

import type { Environment, RenderContext } from '../core/environment.ts';
import { isDict, isFloat, isNum, isString, isUndefined, NullLoopValue, JDouble, Kwargs, str, toStr, ZonedDate } from '../core/runtime.ts';
import { dateParts } from '../core/dates.ts';

/**
 * A whole number from a number or numeric text, truncated toward zero; null
 * otherwise. HubSpot reads text strictly: "10", "+10" and "-10" work, but
 * "1.5", " 5 ", "1e2" and "0x10" don't.
 */
function wholeNumber(v: unknown): number | null {
  if (typeof v === 'boolean') return null;
  if (isNum(v)) return Math.trunc(Number(v instanceof JDouble ? v.value : v));
  if (isString(v)) {
    const s = str(v);
    if (/^[+-]?\d+$/.test(s)) return Number(s);
  }
  return null;
}

/**
 * color_variant(color, amount): adds amount to each of red, green and blue,
 * kept within 0..255. "#f00" and "ff0000" work. A value that isn't 6 hex
 * digits long once one leading "#" is removed (and 3 digits doubled) comes back as it
 * was ("#12345678", "rgb(1,2,3)"); 6 characters that aren't hex ("#GGGGGG",
 * or "red" doubled to "rreedd") give "", as does an amount that isn't a number.
 */
export function colorVariant(ctx: RenderContext, color: unknown, amount: unknown): string {
  if (color === null || isUndefined(color) || color === undefined) {
    ctx.warn('color_variant needs a color, such as color_variant("#336699", -20)');
    return '';
  }
  const input = toStr(color);
  const n = wholeNumber(amount);
  if (n === null) {
    const shown = amount === undefined || isUndefined(amount) ? 'no amount' : amount === null ? 'none' : `"${toStr(amount)}"`;
    ctx.warn(`color_variant("${input}", ...) got ${shown}: the amount must be a whole number, such as 20 or -20; HubSpot renders nothing`);
    return '';
  }
  let hex = input.startsWith('#') ? input.slice(1) : input;
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  if (hex.length !== 6) {
    if (input) ctx.warn(`color_variant("${input}"): not a hex color such as "#336699", so HubSpot returns it unchanged`);
    return input;
  }
  if (!/^[0-9a-f]{6}$/i.test(hex)) {
    ctx.warn(`color_variant("${input}"): not a hex color such as "#336699" (color names don't work); HubSpot renders nothing`);
    return '';
  }
  const ch = (i: number) => Math.max(0, Math.min(255, parseInt(hex.slice(i, i + 2), 16) + n)).toString(16).padStart(2, '0');
  return `#${ch(0)}${ch(2)}${ch(4)}`;
}

/** Marks an object standing for one of HubSpot's Java objects (content, request): type() gives "unknown". */
export const HUBL_OBJECT: unique symbol = Symbol('hublocal.hublObject');

/** type(value): the Java-ish type name HubSpot prints. */
export function typeName(v: unknown): string {
  if (v === null || v === undefined || isUndefined(v)) return 'null';
  if (v instanceof NullLoopValue) return 'unknown';
  if (typeof v === 'object' && (v as { [HUBL_OBJECT]?: boolean })[HUBL_OBJECT]) return 'unknown';
  if (typeof v === 'boolean') return 'bool';
  if (isString(v)) return 'str';
  if (isNum(v)) return isFloat(v) ? 'float' : 'long';
  if (v instanceof Date) return 'datetime';
  if (Array.isArray(v)) return 'list';
  if (typeof v === 'function') return 'null'; // macros and functions are "null" too
  if (isDict(v) || v instanceof Map) return 'dict';
  return 'null';
}

/**
 * File-manager hosts HubSpot rewrites, checked one by one on a portal. Others,
 * even similar ones (f.hubspotusercontent-na1.net, cdn1.hubspot.net), come
 * back unchanged. Letter case doesn't matter.
 */
const FILE_HOST = /^(f\.hubspotusercontent(-na2|-eu1|[0-4]0)\.net|cdn2\.hubspot\.net)$/i;
/** scheme://host/path?query, the scheme optional; no "#fragment". */
const URL_PARTS = /^((?:[a-z][a-z0-9+.-]*:)?\/\/)([^/?#]*)(\/[^?#]*)(?:\?([^#]*))?$/i;
const RESIZE_PARAMS = ['width', 'height', 'length', 'upscale', 'upsize', 'name'];
const INT_MAX = 2147483647;

/**
 * resize_image_url(url, width, height, length, upscale, upsize): HubSpot's
 * image resizing URL for a file-manager image. Other URLs come back unchanged,
 * as do URLs with a port, a user name or a "#fragment". The path stays as
 * written (not decoded). Sizes of 0 are left out, and a size given again in
 * the URL's query is replaced; with no size at all, HubSpot gives "".
 */
export function resizeImageUrl(ctx: RenderContext, args: unknown[]): string {
  const url = args[0] === null || args[0] === undefined || isUndefined(args[0]) ? '' : toStr(args[0]);
  if (!url) return '';
  const parts = URL_PARTS.exec(url);
  if (!parts || !FILE_HOST.test(parts[2])) return url;
  const m = /^\/(?:hub\/(\d+)\/hubfs|hubfs\/(\d+))\/(.+)$/.exec(parts[3]);
  if (!m) return url;
  const sizes = (['width', 'height', 'length'] as const).map((name, i) => [name, wholeNumber(args[i + 1]) ?? 0] as const);
  if (sizes.some(([, n]) => n < 0)) {
    ctx.warn(`resize_image_url("${url}"): sizes can't be negative, so HubSpot returns the URL unchanged`);
    return url;
  }
  const given = sizes.filter(([, n]) => n > 0);
  if (!given.length) {
    ctx.warn(`resize_image_url("${url}") needs a width, height or length; HubSpot renders nothing`);
    return '';
  }
  const flags = (['upscale', 'upsize'] as const).filter((_, i) => args[i + 4] === true || (isString(args[i + 4]) && str(args[i + 4]) === 'true'));
  const rest = m[3];
  const name = rest.slice(rest.lastIndexOf('/') + 1);
  const kept = (parts[4] ?? '').split('&').filter((p) => p && !RESIZE_PARAMS.includes(p.split('=')[0]));
  const query = [...kept, ...given.map(([k, n]) => `${k}=${Math.min(n, INT_MAX)}`), ...flags.map((f) => `${f}=true`), `name=${name}`].join('&');
  return `${parts[1]}${parts[2]}/hub/${m[1] ?? m[2]}/hubfs/${rest}?${query}`;
}

/**
 * registerFunctions options. timeZone is the portal's time zone, which
 * local_dt and year use (default UTC).
 */
export interface FunctionOptions { timeZone?: string }

export function registerFunctions(env: Environment, opts: FunctionOptions = {}): void {
  const tz = opts.timeZone ?? 'UTC';
  // local_dt: now, as a date in the portal's time zone (checked on a portal:
  // it prints and reads its parts in that zone). year: its year, a number.
  // Both are worked out once per render.
  // One "now" per render, shared by both (a template's own local_dt doesn't change year).
  const now = (ctx: RenderContext): number => {
    if (!ctx.extras.has('hubl:now')) ctx.extras.set('hubl:now', Date.now());
    return ctx.extras.get('hubl:now') as number;
  };
  env.addLazyGlobal('local_dt', (ctx) => new ZonedDate(now(ctx), tz));
  env.addLazyGlobal('year', (ctx) => dateParts(new Date(now(ctx)), tz).year);
  env.addGlobal('color_variant', function (this: RenderContext, ...args: unknown[]) {
    if (args.some((x) => x instanceof Kwargs)) {
      this.warn('color_variant takes no keyword arguments on HubSpot; pass them in order: color_variant("#336699", -20)');
      return '';
    }
    return colorVariant(this, args[0], args[1]);
  });
  env.addGlobal('type', function (this: RenderContext, ...args: unknown[]) {
    const a = args.filter((x) => !(x instanceof Kwargs));
    if (a.length !== 1 || a.length !== args.length) {
      this.warn(`type() takes exactly one value, without a keyword, such as type(x); HubSpot renders nothing`);
      return null;
    }
    return typeName(a[0]);
  });
  env.addGlobal('resize_image_url', function (this: RenderContext, ...args: unknown[]) {
    if (args.some((x) => x instanceof Kwargs)) {
      this.warn('resize_image_url ignores keyword arguments on HubSpot (width=100 gives ""); pass them in order: resize_image_url(url, width, height, length, upscale, upsize)');
      return '';
    }
    return resizeImageUrl(this, args);
  });
  // unixtimestamp(): now; unixtimestamp(date): that date, in milliseconds;
  // unixtimestamp(number): the number, truncated. Text, even a date or a
  // number as text, gives "".
  env.addGlobal('unixtimestamp', function (this: RenderContext, ...args: unknown[]) {
    const a = args.filter((x) => !(x instanceof Kwargs));
    const v = a[0];
    if (v === undefined || v === null || isUndefined(v)) return Date.now();
    if (v instanceof Date && !Number.isNaN(v.getTime())) return v.getTime();
    if (isNum(v)) return Math.trunc(Number(v instanceof JDouble ? v.value : v));
    this.warn(`unixtimestamp(${isString(v) ? `"${str(v)}"` : toStr(v)}): needs a date (such as today() or a strtotime result) or milliseconds; HubSpot renders nothing`);
    return null;
  });
}
