// SPDX-License-Identifier: GPL-3.0-or-later
//
// Custom modules: {% module "name" path="../modules/hero" heading="Hi" %}.
// The module's folder (hero.module/) holds module.html, rendered with `module`
// set to the field values: the defaults from fields.json, with the tag's
// arguments laid over them. The behaviour here was worked out against a real
// portal (the md_*, mp_*, mq_* and mr_* cases in oracle/hubspot-cases.json).

import type { Environment, RenderContext, TagCall } from '../core/environment.ts';
import type { Expr } from '../core/ast.ts';
import { isTruthy, toStr, isUndefined, SafeString, JDouble } from '../core/runtime.ts';
import { joinTemplatePath } from '../core/loader.ts';
import { renderHubSpotModule, hubSpotModuleValues } from './widgets.ts';
import { wrapperStyle, isEmail } from './email.ts';
import { TemplateNotFoundError, TemplateSyntaxError, ExpressionAbort } from '../core/errors.ts';
import { addAsset, moduleCss, moduleJs, CURRENT_MODULE } from './assets.ts';
import { storedArg, storedWidget } from './page.ts';
import { linkedPageUrl } from './content.ts';
import { hubDbRowColumns } from './hubdb.ts';

type Field = {
  name: string;
  type: string;
  default?: unknown;
  children?: Field[];
  table_name_or_id?: unknown;
  occurrence?: { default?: number | null } | null;
};
type Values = Record<string, unknown>;

const wrapperAttrs = (ctx: RenderContext) => `class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module" style="${wrapperStyle(ctx)}" data-hs-cos-general-type="widget" data-hs-cos-type="module"`;
const NOT_FOUND = '<!-- custom widget definition not found (portalId: null, path: null, moduleId: null) -->';

const isPlainObject = (v: unknown): v is Values => typeof v === 'object' && v !== null && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;

/** The tag's arguments: the module's name, then key/value pairs. */
export interface ModuleArgs {
  name: string | null;
  params: Array<[string, string]>;
}

/**
 * Split a module tag's arguments the way HubSpot does. They aren't HubL
 * expressions. The text is cut into pieces that each end with a closing quote
 * or bracket, at a comma after the "=", or at the end of the tag; in each
 * piece, the key is everything before the last "=" and the value everything
 * after it. So an unquoted value runs on into the next argument unless a comma
 * ends it: in `count=7 show=False title="x"` the key is "count=7 show=False
 * title" and none of the three is set, while `count=7, title="x"` sets both
 * (mq_comma_*). A line break alone doesn't end a value (mq_nl).
 */
export function splitModuleArgs(raw: string): ModuleArgs {
  let i = 0;
  while (i < raw.length && /\s/.test(raw[i])) i++;
  let name: string | null = null;
  if (raw[i] === '"' || raw[i] === "'") {
    const end = closeQuote(raw, i);
    name = unescape(raw.slice(i + 1, end));
    i = end + 1;
  }
  const params: Array<[string, string]> = [];
  while (i < raw.length) {
    let depth = 0;
    let lastEq = -1;
    let j = i;
    for (; j < raw.length; j++) {
      const c = raw[j];
      if (c === '"' || c === "'") {
        j = closeQuote(raw, j);
        if (depth === 0) { j++; break; }
      } else if (c === '[' || c === '{') depth++;
      else if ((c === ']' || c === '}') && depth > 0) {
        if (--depth === 0) { j++; break; }
      } else if (c === '=' && depth === 0) lastEq = j;
      else if (c === ',' && depth === 0 && lastEq !== -1) break;
    }
    // Commas between arguments are allowed (md_comma).
    if (lastEq !== -1) params.push([raw.slice(i, lastEq).replace(/^[\s,]+/, '').trim(), raw.slice(lastEq + 1, j).trim()]);
    else {
      // Text with no "=", such as " World" after t=Hello, World: HubSpot ignores it (mq_comma_text_end).
      const piece = raw.slice(i, j);
      const rest = piece.replace(/^[\s,]+|[\s,]+$/g, '');
      // The key marks it: "," if a comma cut the value before it short.
      if (rest) params.push([/^\s*,/.test(piece) ? ',' : '', rest]);
    }
    i = j;
  }
  return { name, params };
}

/** The index of the quote that closes the string opening at `start` (or the end of the text). */
function closeQuote(s: string, start: number): number {
  const q = s[start];
  for (let k = start + 1; k < s.length; k++) {
    if (s[k] === '\\') k++;
    else if (s[k] === q) return k;
  }
  return s.length;
}

const unescape = (s: string) => s.replace(/\\(.)/g, '$1');

/**
 * Parse a literal leniently, as HubSpot reads argument values: JSON with
 * single-quoted strings and bare keys allowed, and True/False. Returns
 * undefined if `s` isn't a literal.
 */
export function parseLiteral(s: string): unknown {
  let i = 0;
  const ws = () => { while (i < s.length && /\s/.test(s[i])) i++; };
  const fail = (): never => { throw new SyntaxError('not a literal'); };
  const value = (): unknown => {
    ws();
    const c = s[i];
    if (c === '{') {
      i++;
      const o: Values = {};
      ws();
      if (s[i] === '}') { i++; return o; }
      for (;;) {
        ws();
        let key: string;
        if (s[i] === '"' || s[i] === "'") key = String(value());
        else {
          const m = /^[A-Za-z_$][\w$]*/.exec(s.slice(i)) ?? fail();
          key = m[0];
          i += key.length;
        }
        ws();
        if (s[i++] !== ':') fail();
        o[key] = value();
        ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i++] === '}') return o;
        fail();
      }
    }
    if (c === '[') {
      i++;
      const a: unknown[] = [];
      ws();
      if (s[i] === ']') { i++; return a; }
      for (;;) {
        a.push(value());
        ws();
        if (s[i] === ',') { i++; continue; }
        if (s[i++] === ']') return a;
        fail();
      }
    }
    if (c === '"' || c === "'") {
      const end = closeQuote(s, i);
      if (end >= s.length) fail();
      const str = unescape(s.slice(i + 1, end));
      i = end + 1;
      return str;
    }
    const m = /^(?:-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|true|false|True|False|null|none|None)(?![\w$])/.exec(s.slice(i)) ?? fail();
    i += m[0].length;
    const w = m[0].toLowerCase();
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null' || w === 'none') return null;
    return Number(m[0]);
  };
  try {
    const v = value();
    ws();
    return i === s.length ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * An argument's value: its text, with any HubL in it rendered ("{{ var }}"),
 * and the literal that text spells, if it is one. A dict or list that isn't a
 * literal is evaluated as an expression instead (see evalArg). Which of the
 * two a field gets depends on the field's type (see override).
 */
export interface ArgValue {
  text: string; value: unknown;
  /** Saved in the page editor (page.ts storedArg), not written in the template. */
  saved?: boolean;
  /** From a module_attribute with is_json=true: `value` is the JSON as read. */
  json?: boolean;
}

export function argValue(raw: string, ctx: RenderContext): ArgValue {
  const render = (s: string) => (/\{[{%]/.test(s) ? ctx.renderString(s, ctx.template) : s);
  const deep = (v: unknown): unknown => {
    if (typeof v === 'string') return render(v);
    if (Array.isArray(v)) return v.map(deep);
    if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)]));
    return v;
  };
  if (raw.startsWith('{') || raw.startsWith('[')) {
    const lit = parseLiteral(raw);
    if (lit !== undefined) {
      const value = deep(lit);
      return { text: JSON.stringify(value), value };
    }
    // Not a literal: a dict or list that holds variables or expressions
    // ({"id": row_id}, [{"src": img.url|escape_url}]). HubSpot evaluates it in
    // the template's scope (seen on a published page), so the module gets the
    // values rather than the text.
    const value = evalArg(raw, ctx, render);
    if (value !== undefined) return { text: JSON.stringify(value), value };
  }
  // Quotes are dropped wherever they appear: heading ~ "!" is the text `heading ~ !`.
  // HubL in the value keeps its quotes: t={{ s == 'on' }} compares with the
  // string, and x{{ 'y' }} is "xy" (mq_braces_quotes, video_player_braces).
  let text = '';
  for (let k = 0; k < raw.length; k++) {
    const open = raw.startsWith('{{', k) ? '}}' : raw.startsWith('{%', k) ? '%}' : null;
    if (open) {
      let e = k + 2;
      while (e < raw.length && !raw.startsWith(open, e)) e = raw[e] === '"' || raw[e] === "'" ? closeQuote(raw, e) + 1 : e + 1;
      text += raw.slice(k, e + 2);
      k = e + 1;
    } else if (raw[k] === '"' || raw[k] === "'") {
      const end = closeQuote(raw, k);
      text += unescape(raw.slice(k + 1, end));
      k = end;
    } else text += raw[k];
  }
  text = render(text);
  return { text, value: parseLiteral(text) };
}

/**
 * Evaluate a dict or list argument as a HubL expression and return it as plain
 * data. HubL in a quoted string written in the dict is rendered first (`render`),
 * as for a literal dict (mq_16); values that come from variables are not
 * rendered again. An undefined variable becomes null (as in Jinjava, where it
 * resolves to null), a safe string a string, a float a number, and a function
 * or macro null. Returns undefined if `raw` isn't an expression that gives a
 * dict or list, so the caller keeps the text.
 */
function evalArg(raw: string, ctx: RenderContext, render: (s: string) => string): unknown {
  let e: Expr;
  try {
    e = ctx.parseExpression(raw);
  } catch (err) {
    if (err instanceof TemplateSyntaxError) return undefined;
    throw err;
  }
  // Only the data's own string leaves: a string passed to a filter or a test stays as written.
  const leaves = (x: Expr): Expr => {
    if (x.type === 'Literal' && typeof x.value === 'string') return { type: 'Literal', value: render(x.value) };
    if (x.type === 'List') return { type: 'List', items: x.items.map(leaves) };
    if (x.type === 'Dict') return { type: 'Dict', entries: x.entries.map(([k, v]) => [k, leaves(v)]) };
    return x;
  };
  let v: unknown;
  try {
    v = ctx.evalExpression(leaves(e));
  } catch (err) {
    if (!(err instanceof ExpressionAbort)) throw err;
    ctx.warn(`${err.message}, in the module argument ${raw}; it is used as text`);
    return undefined;
  }
  if (!Array.isArray(v) && !isPlainObject(v)) return undefined;
  const plain = (x: unknown): unknown => {
    if (isUndefined(x) || typeof x === 'function') return null;
    if (x instanceof SafeString) return x.value;
    if (x instanceof JDouble) return x.valueOf();
    if (Array.isArray(x)) return x.map(plain);
    if (isPlainObject(x)) return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, plain(y)]));
    return x;
  };
  return plain(v);
}

export const literalOrText = (a: ArgValue) => (a.value === undefined ? a.text : a.value);

// ---------------------------------------------------------------------------
// Field values

/** "#f00" or "#ff0000" as [r, g, b], or null. */
function rgb(hex: string): [number, number, number] | null {
  let h = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())?.[1];
  if (!h) return null;
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  return [0, 2, 4].map((k) => parseInt(h!.slice(k, k + 2), 16)) as [number, number, number];
}

/** HubSpot adds css, hex, rgb and rgba to a color value. */
function colorValue(v: Values): Values {
  const color = typeof v.color === 'string' ? v.color : '';
  // With no opacity, HubSpot shows null and treats the color as opaque.
  const opacity = typeof v.opacity === 'number' ? v.opacity : 100;
  const c = rgb(color);
  if (!c) return v;
  const [r, g, b] = c;
  return {
    opacity: null,
    ...v,
    css: opacity === 100 ? color : `rgba(${r}, ${g}, ${b}, ${opacity}%)`,
    hex: color,
    rgb: `rgb(${r}, ${g}, ${b})`,
    rgba: `rgba(${r}, ${g}, ${b}, ${opacity / 100})`,
  };
}

function urlValue(v: Values): Values {
  // A link pointed at a page HubLocal can't find keeps the href_with_scheme it
  // had, with href null, as a portal printed it (module_hubdbrow_and_content_link_args).
  // A CONTENT link is saved with no href at all, which counts the same as null.
  const noHref = v.href === null || (v.href === undefined && v.type === 'CONTENT');
  return { content_id: null, type: 'EXTERNAL', ...v, href_with_scheme: v.href ?? (noHref && typeof v.href_with_scheme === 'string' ? v.href_with_scheme : '') };
}

/** HubSpot adds rel, sponsored and user_generated_content to a link value. */
function linkValue(v: Values): Values {
  const out: Values = { no_follow: false, open_in_new_tab: false, sponsored: false, user_generated_content: false, ...v };
  out.url = urlValue(isPlainObject(v.url) ? v.url : {});
  const rel = [out.no_follow && 'nofollow', out.open_in_new_tab && 'noopener', out.sponsored && 'sponsored', out.user_generated_content && 'ugc'].filter(Boolean);
  out.rel = rel.join(' ');
  return out;
}

/**
 * A hubdbrow value gets the field's table as table_id, so
 * hubdb_table_row(row.table_id, row.id) finds the row: a published page
 * showed this for a value saved as only {"id": ...}. Whether HubSpot gives
 * the table id as a number or as text, and whether it adds other keys (the
 * row's name or columns), isn't checked.
 */
function hubDbRowValue(f: Field, v: Values): Values | null {
  // No row picked: none, as a portal printed for a field whose default is
  // {"id": null}. A value that carries columns of its own is kept.
  if ((v.id == null || v.id === '') && !isPlainObject(v.columns)) return null;
  const table = f.table_name_or_id;
  if ((v.table_id != null && v.table_id !== '') || (typeof table !== 'string' && typeof table !== 'number') || table === '') return v;
  return { ...v, table_id: table };
}

/** A group's children are normalized too, so values merged into a group get their extra keys. */
function groupValue(f: Field, v: Values): Values {
  const out: Values = { ...v };
  for (const c of Array.isArray(f.children) ? f.children : []) {
    if (!c || typeof c.name !== 'string' || c.name === '__proto__' || !Object.hasOwn(out, c.name)) continue;
    const x = out[c.name];
    if (!c.occurrence) out[c.name] = normalize(c, x);
    else if (Array.isArray(x)) out[c.name] = x.map((item) => normalize(c, item));
  }
  return out;
}

function normalize(f: Field, v: unknown): unknown {
  if (!isPlainObject(v)) return v;
  switch (f.type) {
    case 'color': return colorValue(v);
    case 'link': return linkValue(v);
    case 'url': return urlValue(v);
    case 'hubdbrow': return hubDbRowValue(f, v);
    case 'group': return groupValue(f, v);
    default: return v;
  }
}

/** A copy of plain data. Other objects (a date from an evaluated argument) are kept as they are, not stripped of their class. */
function clone(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(clone);
  if (isPlainObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]));
  return v;
}

function merge(base: unknown, over: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(over)) return clone(over);
  const out: Values = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = merge(base[k], v);
  return out;
}

/** A url value without its href, when `over` points it at a page (type CONTENT with a content_id, and no href of its own). */
function dropHref(base: unknown, over: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(over) || 'href' in over || !('type' in over || 'content_id' in over)) return base;
  const type = 'type' in over ? over.type : base.type;
  const id = 'content_id' in over ? over.content_id : base.content_id;
  if (type !== 'CONTENT' || id == null || id === '') return base;
  const { href: _h, ...rest } = base;
  return { ...rest, href: null };
}

/**
 * Lay a value over a field's current one, as merge does, except that a link
 * or url pointed somewhere new doesn't keep the old href (so a link to a page
 * gets the page's).
 */
function mergeField(f: Field, base: unknown, over: unknown): unknown {
  if (!isPlainObject(base) || !isPlainObject(over)) return merge(base, over);
  if (f.type === 'url') return merge(dropHref(base, over), over);
  if (f.type === 'link') return merge({ ...base, url: dropHref(base.url, over.url) }, over);
  if (f.type !== 'group') return merge(base, over);
  const children = Array.isArray(f.children) ? f.children : [];
  const out: Values = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (k === '__proto__') continue;
    const c = children.find((x) => x && x.name === k);
    out[k] = c && !c.occurrence ? mergeField(c, base[k], v) : merge(base[k], v);
  }
  return out;
}

/** One value of a field (one item, for a repeater). */
function itemDefault(f: Field, dflt: unknown): unknown {
  if (f.type === 'group') {
    // A group whose children aren't a list (a broken fields.json) has no children.
    const base = defaults(Array.isArray(f.children) ? f.children : []);
    return isPlainObject(dflt) ? normalize(f, mergeField(f, base, dflt)) : base;
  }
  return normalize(f, dflt === undefined ? undefined : clone(dflt));
}

function fieldDefault(f: Field): unknown {
  if (f.occurrence) {
    // A repeater with no default count starts empty, whatever its default says.
    if (f.occurrence.default == null || !Array.isArray(f.default)) return [];
    return f.default.map((d) => itemDefault(f, d));
  }
  return itemDefault(f, f.default);
}

/** The default values of a list of fields. A field with no default is left out. */
export function defaults(fields: Field[]): Values {
  const out: Values = {};
  for (const f of fields) {
    if (!f || typeof f.name !== 'string' || f.name === '__proto__') continue;
    const v = fieldDefault(f);
    if (v !== undefined) out[f.name] = v;
  }
  return out;
}

/** Lay a tag argument over a field's value. */
function override(f: Field, current: unknown, a: ArgValue): unknown {
  const v = a.value;
  if (f.occurrence) return Array.isArray(v) ? v.map((x) => (f.type === 'group' ? itemDefault(f, x) : normalize(f, x))) : a.text;
  if (f.type === 'boolean') return isTruthy(literalOrText(a));
  if (f.type === 'number') return typeof v === 'number' ? v : a.text;
  if (typeof v === 'object' && v !== null) {
    // A text field keeps a dict or list as compact JSON text.
    if (f.type === 'text' || f.type === 'richtext') return JSON.stringify(v);
    return normalize(f, isPlainObject(current) && isPlainObject(v) ? mergeField(f, current, v) : v);
  }
  // Anything else stays text: t="7" is the string "7" (mq_19 to mq_22).
  return a.text;
}

/**
 * A value saved in the page editor (a copy: the page record is never
 * changed), converted as a tag argument is, except that the items of a saved
 * repeater keep only the fields they hold: a field missing from a saved item
 * stays missing rather than taking its default (a published page showed this
 * for a boolean field whose default is true). A group inside an item is
 * treated the same way. An item that isn't a dict is kept as saved.
 */
function storedValue(f: Field, current: unknown, v: unknown, inItem = false): unknown {
  if (v === null) return null;
  if (f.occurrence && f.type === 'group' && Array.isArray(v)) return v.map((x) => storedItem(f, x));
  if (inItem && !f.occurrence && f.type === 'group' && isPlainObject(v)) return storedItem(f, v);
  return override(f, current, storedArg(v));
}

/** A saved group's fields, each converted by type; fields it doesn't hold stay missing. */
function storedItem(f: Field, item: unknown): unknown {
  if (!isPlainObject(item)) return item;
  const children = Array.isArray(f.children) ? f.children : [];
  const out: Values = {};
  for (const [k, v] of Object.entries(item)) {
    if (k === '__proto__') continue;
    const c = children.find((x) => x && x.name === k);
    out[k] = c ? storedValue(c, undefined, v, true) : v;
  }
  return out;
}

/**
 * Fill in what a published page adds from portal data:
 * - the href of each link or url value that points to a page (url.type
 *   CONTENT, with a content_id and no href), from the page store. An href
 *   that's already there is kept (not checked on HubSpot). Other types (BLOG,
 *   FILE, ...) are left as they are.
 * - the columns of each hubdbrow value with an id and a table_id, from HubDB,
 *   as hubdb_table_row gives the row. Columns already there are kept.
 */
function fromPortalData(ctx: RenderContext, fields: Field[], values: Values, where: string, line?: number): void {
  const fill = (u: unknown) => {
    if (!isPlainObject(u) || u.type !== 'CONTENT' || u.content_id == null || u.content_id === '' || (typeof u.href === 'string' && u.href !== '')) return;
    const url = linkedPageUrl(ctx, u.content_id, where, line);
    if (url !== null) { u.href = url; u.href_with_scheme = url; }
  };
  for (const f of fields) {
    if (!f || typeof f.name !== 'string' || f.name === '__proto__' || !Object.hasOwn(values, f.name)) continue;
    const v = values[f.name];
    for (const item of f.occurrence && Array.isArray(v) ? v : [v]) {
      if (!isPlainObject(item)) continue;
      if (f.type === 'group') fromPortalData(ctx, Array.isArray(f.children) ? f.children : [], item, where, line);
      else if (f.type === 'link') fill(item.url);
      else if (f.type === 'url') fill(item);
      else if (f.type === 'hubdbrow' && item.id != null && item.id !== '' && item.table_id != null && item.table_id !== '' && item.columns === undefined) {
        // A row that isn't there gives empty columns, as a portal printed it.
        item.columns = hubDbRowColumns(ctx, item.table_id, item.id, where, line) ?? {};
      }
    }
  }
}

// ---------------------------------------------------------------------------
// The tag

/** The folder of a module path, as a path the loader understands. */
function moduleDir(path: string): string {
  let p = path.replace(/\/+$/, '');
  if (!p.endsWith('.module')) p += '.module';
  // A bare path is relative to the template, unlike an include's.
  return p.startsWith('/') || p.startsWith('./') || p.startsWith('../') ? p : './' + p;
}

/** A JSON file next to a template, with the name the loader found it under. */
function readJson(ctx: RenderContext, name: string): { name: string; value: unknown } | undefined {
  const r = ctx.env.loader?.resolve(name, ctx.template);
  if (!r) return undefined;
  try {
    return { name: r.name, value: JSON.parse(r.load()) };
  } catch (e) {
    ctx.warn(`${r.name} isn't valid JSON: ${(e as Error).message}`);
    return undefined;
  }
}

/**
 * Field names HubSpot refuses when a module is uploaded, at any depth, with
 * the error the upload fails with. Only names confirmed on a portal belong
 * here; see docs/fidelity.md#module-field-names for the ones that are only
 * suspected.
 */
const RESERVED_FIELD_NAMES: ReadonlyMap<string, string> = new Map([
  // #98. In module.html, `name` is the module's own name.
  ['name', "field name cannot be 'name'"],
  // Seen in a theme's fields.json too.
  ['body', "field name cannot be 'body'"],
]);

/** Each field, at any depth, whose name HubSpot refuses on upload, with its dotted path and the upload error. */
export function reservedFields(fields: unknown[]): Array<{ name: string; path: string; error: string }> {
  const out: Array<{ name: string; path: string; error: string }> = [];
  const walk = (list: unknown[], prefix: string): void => {
    for (const f of list) {
      if (!isPlainObject(f) || typeof f.name !== 'string') continue;
      const path = prefix + f.name;
      const error = RESERVED_FIELD_NAMES.get(f.name);
      if (error !== undefined) out.push({ name: f.name, path, error });
      if (Array.isArray(f.children)) walk(f.children, `${path}.`);
    }
  };
  walk(fields, '');
  return out;
}
/**
 * The fields.json files already checked, per render. Keyed by the render's
 * extras map (one per render, shared by its modules) so the bookkeeping
 * stays out of renderWithDetails().extras.
 */
const checkedFields = new WeakMap<Map<string, unknown>, Set<string>>();

/**
 * Warn about each field HubSpot won't upload, once per fields.json and
 * render. Locally the module still renders with the field.
 */
function checkFieldNames(ctx: RenderContext, fields: unknown[], file: string, line?: number): void {
  let checked = checkedFields.get(ctx.extras);
  if (!checked) checkedFields.set(ctx.extras, checked = new Set());
  if (checked.has(file)) return;
  checked.add(file);
  for (const r of reservedFields(fields)) {
    ctx.warn(`${file}: HubSpot won't upload a field named "${r.name}" (${r.path}): the upload fails with "${r.error}", and the module's fields aren't saved although its HTML and CSS are. Rename the field, and its uses in module.html`, line);
  }
}

/**
 * The arguments of a module-style tag by key. Keys that swallowed the next
 * argument (an unquoted value) are dropped with a warning.
 */
export function moduleParams(ctx: RenderContext, tag: string, params: Array<[string, string]>, line?: number): Map<string, string> {
  const args = new Map<string, string>();
  for (const [k, v] of params) {
    if (k === '' || k === ',') {
      ctx.warn(`${tag}: ${/^["']/.test(v) ? v : `"${v}"`} isn't an argument (it has no "="), so HubSpot ignores it${k === ',' ? '. If it\'s the rest of a value with a comma in it, quote the value: a comma ends an unquoted one' : ''}`, line);
      continue;
    }
    if (/[\s=]/.test(k)) {
      ctx.warn(`${tag}: "${k}" isn't one argument. On HubSpot an unquoted value runs on into the next argument, so none of these are set; quote each value (count="7" show="false"), or end it with a comma`, line);
      continue;
    }
    args.set(k, v);
  }
  return args;
}

function renderModuleTag(call: TagCall): string {
  const { name, params } = splitModuleArgs(call.raw ?? '');
  return renderModule(call.ctx, name, moduleParams(call.ctx, `module${name ? ` "${name}"` : ''}`, params, call.line), { line: call.line });
}

/** The tag's own options. A module_attribute can set path (mb_attr_path); the others are assumed to work the same way. */
const OPTIONS = new Set(['path', 'no_wrapper', 'export_to_template_context', 'label']);

export interface ModuleOptions {
  /** Values that are already text, from module_attribute tags. */
  attrs?: AttrMap;
  /** The tag, for warnings: "module", "module_block" or "dnd_module". */
  tag?: string;
  /** The tag's line, for warnings. */
  line?: number;
  /** Values saved in the page editor, which win over the tag's (by default, the page's widgets[name].body). */
  stored?: StoredModule;
}

/** A module saved in a page: its field values, and for a dnd module its path (or why there's none). */
export interface StoredModule {
  values: Values;
  path?: string;
  missing?: string;
}

/** Editor bookkeeping a page saves beside a module's field values. Only a field of the same name reads them. */
const STORED_META = new Set(['module_id', 'path', 'css_class', 'schema_version', 'smart_type', 'extra_classes', 'child_css', 'css', 'field_types']);

/** Not rendered: a module's values go to widget_data.<name> for the template to use. */
function exportValues(ctx: RenderContext, name: string, values: Values): void {
  let root = ctx.scope;
  while (root.parent) root = root.parent;
  const found = root.lookup('widget_data');
  const widgetData = isPlainObject(found.value) ? found.value : {};
  widgetData[name] = values;
  root.set('widget_data', widgetData);
}

/**
 * Render a module: `args` are the tag's raw arguments by key. An argument in
 * the tag beats a module_attribute for the same key (mb_head_and_attr,
 * dnd_module_head_vs_attr).
 */
export function renderModule(ctx: RenderContext, name: string | null, args: Map<string, string>, opts: ModuleOptions = {}): string {
  const { attrs, tag = 'module', line } = opts;
  const warn = (msg: string) => ctx.warn(msg, line);
  const shadowed = new Set<string>();
  const saved = opts.stored?.values ?? (name ? storedWidget(ctx, name) : null);
  const cache = new Map<string, ArgValue>();
  const get = (k: string): ArgValue | undefined => {
    if (saved && Object.hasOwn(saved, k) && !OPTIONS.has(k)) return storedArg(saved[k]);
    if (args.has(k)) {
      if (attrs?.has(k) && !shadowed.has(k) && shadowed.add(k)) warn(`${tag} "${name ?? ''}": the tag sets ${k}, so HubSpot ignores {% module_attribute "${k}" %}`);
      // Once per tag: a dict argument can hold expressions, which shouldn't run (or warn) twice.
      let a = cache.get(k);
      if (!a) cache.set(k, (a = argValue(args.get(k)!, ctx)));
      return a;
    }
    const text = attrs?.get(k);
    if (text === undefined) return undefined;
    if (!attrs!.parsed.has(k)) return { text, value: parseLiteral(text) };
    // A JSON string is its text, without the quotes (mb_json_scalar_text).
    const value = attrs!.parsed.get(k);
    return { text: typeof value === 'string' ? value : text, value, json: true };
  };
  const flag = (k: string) => { const a = get(k); return a !== undefined && isTruthy(literalOrText(a)); };
  const noWrapper = flag('no_wrapper');
  const wrap = (tag: 'div' | 'span', body: string) => { const el = isEmail(ctx) ? 'div' : tag; return noWrapper ? body : `<${el} id="hs_cos_wrapper_${name ?? ''}" ${wrapperAttrs(ctx)}>${body}</${el}>`; };

  if (!name) {
    warn(`${tag}: the tag needs a name first, as in {% ${tag === 'module_block' ? 'module_block module' : 'module'} "hero" path="../modules/hero" %}; HubSpot renders an error comment instead`);
    return wrap('span', '<!-- error rendering module tag: no name provided -->');
  }
  const path = opts.stored ? opts.stored.path ?? '' : get('path')?.text ?? '';
  if (path.startsWith('@hubspot/')) {
    const keys = new Set([...args.keys(), ...(attrs?.keys() ?? []), ...Object.keys(saved ?? {}).filter((k) => !STORED_META.has(k))]);
    if (flag('export_to_template_context')) {
      const values = hubSpotModuleValues(path, get, keys);
      if (values) { exportValues(ctx, name, values); return ''; }
    }
    const html = renderHubSpotModule(ctx, path, name, get, noWrapper, line, tag, keys);
    if (html !== null) return html;
    warn(`${tag} "${name}": HubSpot has no default module ${path}, so it renders as a missing module`);
    return wrap('span', NOT_FOUND);
  }
  const dir = moduleDir(path);
  let ast;
  try {
    ast = path ? ctx.env.loadAST(`${dir}/module.html`, ctx.template) : null;
  } catch (e) {
    // A syntax error in module.html is reported as one, as for an include.
    if (!(e instanceof TemplateNotFoundError)) throw e;
    ast = null;
  }
  if (!ast && !path) {
    warn(opts.stored?.missing ?? `${tag} "${name}": no path; give one, as in path="../modules/hero"`);
    return wrap('span', NOT_FOUND);
  }
  if (!ast) {
    const where = joinTemplatePath(`${dir}/module.html`, ctx.template)[0];
    warn(`${tag} "${name}": no module at "${path}" (looked for ${where}). Absolute paths start with "/"; others are relative to this template`);
    return wrap('span', NOT_FOUND);
  }

  const fieldsJson = readJson(ctx, `${dir}/fields.json`);
  const fields: Field[] = Array.isArray(fieldsJson?.value) ? fieldsJson.value : [];
  if (fieldsJson) checkFieldNames(ctx, fields, fieldsJson.name, line);
  const values = defaults(fields);
  for (const f of fields) {
    if (!f || typeof f.name !== 'string' || f.name === '__proto__') continue;
    if (saved && Object.hasOwn(saved, f.name) && (saved[f.name] === null || !OPTIONS.has(f.name))) {
      values[f.name] = storedValue(f, values[f.name], structuredClone(saved[f.name]));
      continue;
    }
    const a = get(f.name);
    if (a) values[f.name] = a.json && a.value === null ? null : override(f, values[f.name], a);
  }
  for (const k of attrs?.keys() ?? []) {
    if (!OPTIONS.has(k) && !fields.some((f) => f && f.name === k)) warn(`${tag} "${name}": {% module_attribute "${k}" %} sets nothing; the module has no field named "${k}"`);
  }
  fromPortalData(ctx, fields, values, `${tag} "${name}"`, line);
  values.type = 'module';

  if (flag('export_to_template_context')) {
    exportValues(ctx, name, values);
    return '';
  }
  // The module's own CSS and JS go on the page once per module, before
  // anything module.html requires. Its CSS comes after the template's.
  const moduleDirName = ast.name.replace(/\/module\.html$/, '');
  for (const [file, slot] of [['module.css', 'module-css'], ['module.js', 'footer']] as const) {
    const r = ctx.env.loader?.resolve(`${moduleDirName}/${file}`);
    const text = r?.load();
    if (text?.trim()) addAsset(ctx, slot, slot === 'module-css' ? moduleCss(text) : moduleJs(text, moduleDirName), `${file}:${moduleDirName}`);
  }
  // HubSpot trims the whitespace around a module's output. module.html can't
  // set the fields of a module_block it's rendered in: HubSpot won't even
  // upload a module.html with module_attribute in it.
  const outer = ctx.extras.get(ATTRS);
  ctx.extras.delete(ATTRS);
  const outerModule = ctx.extras.get(CURRENT_MODULE);
  ctx.extras.set(CURRENT_MODULE, name);
  try {
    return wrap('div', ctx.renderAST(ast, ast.name, { module: values, name }).trim());
  } finally {
    if (outer !== undefined) ctx.extras.set(ATTRS, outer);
    if (outerModule === undefined) ctx.extras.delete(CURRENT_MODULE);
    else ctx.extras.set(CURRENT_MODULE, outerModule);
  }
}

/**
 * The id a built-in tag with no name gets: inside a custom module's
 * module.html, the module's name and "_" (both {% menu %} tags in a module
 * named "footer" get hs_cos_wrapper_footer_, as a published page showed, and
 * so does a nameless {% form %}). Elsewhere null, and the tag keeps its own
 * default.
 */
export function namelessTagId(ctx: RenderContext): string | null {
  const m = ctx.extras.get(CURRENT_MODULE);
  return typeof m === 'string' ? `${m}_` : null;
}

/**
 * A built-in tag's wrapper id inside a module's module.html: the module's
 * name and "_", then the tag's own name, if it has one (a portal gave
 * hs_cos_wrapper_nt_t2 for {% text "t2" %} in a module named "nt", and the
 * same for rich_text, inline_rich_text and menu: named_tags_in_module,
 * menu_nameless_in_module). Outside a module, the tag's name as it is; null
 * for a nameless tag there, which keeps its own default.
 */
export function tagId(ctx: RenderContext, name: string): string | null {
  const prefix = namelessTagId(ctx);
  return prefix === null ? (name || null) : prefix + name;
}

/** The values of module_attribute and widget_attribute tags as text, and the is_json ones as read. */
export class AttrMap extends Map<string, string> {
  readonly parsed = new Map<string, unknown>();
}

/** Store a module_attribute or widget_attribute value; false outside a block. */
export function setAttribute(ctx: RenderContext, field: string, text: string, parsed?: { value: unknown }): boolean {
  const sink = ctx.extras.get(ATTRS) as AttrMap | undefined;
  if (!sink) return false;
  sink.set(field, text);
  if (parsed) sink.parsed.set(field, parsed.value);
  else sink.parsed.delete(field);
  return true;
}

/**
 * The body of {% module_attribute "f" is_json=true %}, as HubSpot reads it:
 * as JSON before the HubL in it runs. HubL inside a JSON string is filled in
 * (mb_json_hubl_string); anywhere else it makes the JSON invalid, and the field
 * gets the rendered body as text (mb_json_hubl_number, mb_json_nested_row_hubl),
 * as it does for any body that isn't JSON (mb_json_invalid).
 */
function jsonAttribute(call: TagCall, field: string): { text: string; value: unknown } {
  const outs = (call.nodes ?? []).map((n) => ({ text: n.type === 'Text', out: call.renderNodes([n]) }));
  const text = outs.map((o) => o.out).join('');
  const holes: string[] = [];
  // Private-use characters, which JSON allows inside a string and nowhere else.
  const src = outs.map((o) => (o.text ? o.out : `\uE000${holes.push(o.out) - 1}\uE001`)).join('');
  // An empty body sets the field to null (mb_json_empty).
  if (src.trim() === '') return { text, value: null };
  const parse = (s: string) => { try { return { value: JSON.parse(s) as unknown }; } catch { return null; } };
  const parsed = parse(src);
  if (!parsed) {
    // Blame the HubL only if the body would be valid JSON with a value in its place.
    const hublToBlame = holes.length > 0 && parse(src.replace(/(?:\uE000\d+\uE001)+/g, '0')) !== null;
    call.ctx.warn(hublToBlame
      ? `module_attribute "${field}" is_json=true: HubSpot reads the body as JSON before it runs the HubL in it, so HubL outside a quoted string makes the JSON invalid and the field gets the text instead. Put the HubL in quotes ("{{ x }}"), or drop is_json=true, which runs the HubL first`
      : `module_attribute "${field}" is_json=true: the body isn't valid JSON, so the field gets it as text`, call.line);
    return { text, value: text };
  }
  const value = parsed.value;
  const fill = (s: string) => s.replace(/\uE000(\d+)\uE001/g, (_, i: string) => holes[Number(i)]);
  const walk = (v: unknown): unknown => typeof v === 'string' ? fill(v)
    : Array.isArray(v) ? v.map(walk)
    : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [fill(k), walk(x)]))
    : v;
  return { text, value: walk(value) };
}

/**
 * Run `fn` with a sink for module_attribute and widget_attribute tags (each works in the other's block: widget_block_module_attribute, module_block_widget_attribute), and return what they set.
 * The last module_attribute for a field wins (mb_attr_twice).
 */
export function collectAttributes(ctx: RenderContext, fn: () => void): AttrMap {
  const attrs = new AttrMap();
  const prev = ctx.extras.get(ATTRS);
  ctx.extras.set(ATTRS, attrs);
  try { fn(); } finally {
    if (prev === undefined) ctx.extras.delete(ATTRS);
    else ctx.extras.set(ATTRS, prev);
  }
  return attrs;
}
const ATTRS = 'module-attributes';

/**
 * {% module_block module "name" path="..." %}{% module_attribute "f" %}...{% end_module_attribute %}{% end_module_block %}.
 * Unlike a dnd_module, the body runs as ordinary template code: a set there
 * stays set and an if around a module_attribute counts (mb_body_code). Its
 * other output is dropped.
 */
function renderModuleBlock(call: TagCall): string {
  const { ctx } = call;
  // Lowercase "module" and then a space (mb_kw_modules, mb_kw_upper, mb_kw_nospace).
  const m = /^\s*module(\s+|$)/.exec(call.raw ?? '');
  if (!m) {
    ctx.warn('module_block: the tag starts with the word "module" (lowercase, then a space), as in {% module_block module "hero" path="../modules/hero" %}; without it HubSpot renders nothing', call.line);
    return '';
  }
  const { name, params } = splitModuleArgs(call.raw!.slice(m[0].length));
  const args = moduleParams(ctx, `module_block${name ? ` "${name}"` : ''}`, params, call.line);
  const attrs = collectAttributes(ctx, () => { call.body(); });
  return renderModule(ctx, name, args, { attrs, tag: 'module_block', line: call.line });
}

export function registerModules(env: Environment): void {
  env.addTag('module', { hasBody: false, rawArgs: true, render: renderModuleTag });
  env.addTag('module_block', { hasBody: true, rawArgs: true, render: renderModuleBlock });
  env.addTag('module_attribute', {
    hasBody: true,
    render(call) {
      const field = toStr(call.args[0] ?? '');
      if (!field) { call.ctx.warn('module_attribute needs a field name, as in {% module_attribute "heading" %}'); return ''; }
      if (!call.ctx.extras.get(ATTRS)) {
        call.body(); // a set in it still counts
        call.ctx.warn('module_attribute only works inside a module_block, dnd_module or widget_block; HubSpot renders nothing for it here', call.line);
        return '';
      }
      // is_json="false" is false (mb_json_false_str); other values are as truthy as ever.
      const json = call.kwargs.is_json;
      if (typeof json === 'string' ? !['false', ''].includes(json.trim().toLowerCase()) : isTruthy(json)) {
        const { text, value } = jsonAttribute(call, field);
        setAttribute(call.ctx, field, text, { value });
      } else setAttribute(call.ctx, field, call.body());
      return '';
    },
  });
}
