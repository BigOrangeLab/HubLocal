// SPDX-License-Identifier: GPL-3.0-or-later
//
// The `theme` variable: the values of the theme's fields.json (theme
// settings), for templates inside a theme. The theme is the nearest folder
// above the page template that has a theme.json. HubSpot fills in its theme
// editor's values; locally they are the fields' defaults, with any
// `themeSettings` laid over them. Outside a theme, `theme` is {}.
//
// What HubSpot prints was checked on a portal (the theme_* cases in
// oracle/hubspot-cases.json, which render inside oracle/hubspot/fixtures/hl_theme):
// - `theme` and its groups print their keys with empty values ({colors=,
//   max_width=}), in Java HashMap order; read a field to get its value.
// - Fields with no default are none, except color and font fields, which get
//   a value whose parts are none.
// - Color, font and spacing values gain css (and more), below.

import { posix } from 'node:path';
import { reservedFields } from './modules.ts';
import type { Environment, RenderContext } from '../core/environment.ts';
import { hashSetOrder, TO_STRING } from '../core/runtime.ts';

type Values = Record<string, unknown>;
interface ThemeField { name?: unknown; type?: unknown; default?: unknown; children?: unknown }

const isObj = (v: unknown): v is Values => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A deep copy of plain objects and lists. Anything else (dates, safe strings,
 * functions, objects marked with symbols such as TO_STRING) is kept as it is;
 * a value that contains itself is copied once.
 */
export function copyTree<T>(v: T, seen = new WeakMap<object, unknown>()): T {
  if (typeof v !== 'object' || v === null) return v;
  if (seen.has(v)) return seen.get(v) as T;
  if (Array.isArray(v)) {
    const out: unknown[] = [];
    seen.set(v, out);
    for (const x of v) out.push(copyTree(x, seen));
    return out as T;
  }
  const proto = Object.getPrototypeOf(v);
  if ((proto === Object.prototype || proto === null) && Object.getOwnPropertySymbols(v).length === 0) {
    const out: Values = {};
    seen.set(v, out);
    for (const [k, x] of Object.entries(v)) if (k !== '__proto__') out[k] = copyTree(x, seen);
    return out as T;
  }
  return v;
}
const has = (o: Values, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** A dict that prints as its keys with empty values, in HashMap order, like HubSpot's theme objects. */
function themeDict(entries: Array<[string, unknown]>): Values {
  const byName = new Map(entries);
  const out: Values = {};
  for (const k of hashSetOrder([...byName.keys()])) out[k] = byName.get(k);
  Object.defineProperty(out, TO_STRING, { value: () => `{${Object.keys(out).map((k) => `${k}=`).join(', ')}}`, enumerable: false });
  // A for loop over it gives the values; HubSpot prints an unset one as "null" there.
  Object.defineProperty(out, Symbol.iterator, { value: function* () { for (const v of Object.values(out)) yield v ?? 'null'; }, enumerable: false });
  return out;
}

function hexRgb(hex: string): [number, number, number] | null {
  let h = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim())?.[1];
  if (!h) return null;
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  return [0, 2, 4].map((i) => parseInt(h!.slice(i, i + 2), 16)) as [number, number, number];
}

/** {color, opacity, rgba, rgb, hex, css}; css is the color, or rgba(r, g, b, N%) below full opacity. */
export function themeColor(v: unknown): Values {
  const o = isObj(v) ? v : {};
  const color = typeof o.color === 'string' && o.color ? o.color : null;
  const opacity = typeof o.opacity === 'number' ? o.opacity : null;
  const c = color ? hexRgb(color) : null;
  if (!color || !c) return { color, opacity, rgba: null, rgb: null, hex: null, css: color ?? '' };
  const [r, g, b] = c;
  const op = opacity ?? 100;
  return {
    color, opacity,
    rgba: `rgba(${r}, ${g}, ${b}, ${op / 100})`,
    rgb: `rgb(${r}, ${g}, ${b})`,
    hex: color,
    css: op === 100 ? color : `rgba(${r}, ${g}, ${b}, ${op}%)`,
  };
}

/**
 * A font value. styles gains font-family (with the fallback), font-style
 * and text-decoration, and font-weight from the variant ("700", or
 * "normal" for "regular" and "italic"); style is styles as CSS, and css is
 * color, size, then the given styles and the font family and weight.
 */
export function themeFont(v: unknown): Values {
  const o = isObj(v) ? v : {};
  const get = (k: string) => (has(o, k) && o[k] !== undefined ? o[k] : null);
  const font = typeof o.font === 'string' && o.font ? o.font : null;
  const out: Values = {
    font, font_set: get('font_set') ?? 'DEFAULT', styles: null, size: get('size'), size_unit: get('size_unit'),
    color: get('color'), variant: get('variant'), fallback: get('fallback'), line_height: get('line_height'),
    letter_spacing: get('letter_spacing'), casing: get('casing'), style: null, css: '',
  };
  if (!font) return out;
  // A published page quoted a name with a space ('Example Sans'); names
  // without one (Lato) print bare, as in the theme_values case. A list of
  // names, or one that holds a quote, is left as written.
  const name = /\s/.test(font) && !/[,'"]/.test(font) ? `'${font}'` : font;
  const family = out.fallback ? `${name}, ${String(out.fallback)}` : name;
  const given = isObj(o.styles) ? o.styles : {};
  const variant = typeof out.variant === 'string' ? out.variant : '';
  // "700", "700italic"; "regular" and "italic" are the normal weight.
  const weight = /^\d+/.exec(variant)?.[0];
  const styleWeight = weight ?? (/^(regular|italic)$/i.test(variant) ? 'normal' : undefined);
  const styles: Values = { ...given };
  if (!has(styles, 'font-family')) styles['font-family'] = family;
  if (styleWeight && !has(styles, 'font-weight')) styles['font-weight'] = weight ? Number(weight) : styleWeight;
  if (!has(styles, 'font-style')) styles['font-style'] = /italic/i.test(variant) ? 'italic' : 'normal';
  if (!has(styles, 'text-decoration')) styles['text-decoration'] = 'none';
  // HubSpot's order: HashMap order when styles were given, sorted otherwise.
  const keys = Object.keys(given).length ? hashSetOrder(Object.keys(styles)) : Object.keys(styles).sort();
  out.styles = Object.fromEntries(keys.map((k) => [k, styles[k]]));
  out.style = keys.map((k) => `${k}: ${String(styles[k])}`).join('; ');
  const decls = [
    ...Object.entries(given).filter(([k]) => k !== 'font-family').map(([k, x]) => `${k}: ${String(x)}`),
    `font-family: ${family}`,
    ...(weight && !has(given, 'font-weight') ? [`font-weight: ${weight}`] : []),
    ...(/italic/i.test(variant) && !has(given, 'font-style') ? ['font-style: italic'] : []),
  ];
  // Newer font fields give size as {value, units}.
  const set = (x: unknown) => x !== undefined && x !== null && x !== '';
  const size = isObj(out.size) ? (set(out.size.value) ? `${String(out.size.value)}${String(out.size.units ?? '')}` : null)
    : set(out.size) ? `${String(out.size)}${String(out.size_unit ?? '')}` : null;
  out.css = (out.color ? `color: ${String(out.color)};` : '') + (size ? `font-size: ${size};` : '') + decls.join('; ') + ';';
  return out;
}

const SIDES = ['top', 'right', 'bottom', 'left'];

/** A spacing value gains css: padding then margin, each top, right, bottom, left, one per line. */
export function themeSpacing(v: unknown): Values {
  const o = isObj(v) ? { ...v } : {};
  let css = '';
  for (const prop of ['padding', 'margin']) {
    const p = o[prop];
    if (!isObj(p)) continue;
    for (const side of SIDES) {
      const s = p[side];
      if (isObj(s) && s.value !== undefined && s.value !== null && s.value !== '') css += `${prop}-${side}: ${String(s.value)}${String(s.units ?? '')};\n`;
    }
  }
  return { ...o, css };
}

function merge(base: unknown, over: unknown): unknown {
  if (!isObj(base) || !isObj(over)) return over;
  const out: Values = { ...base };
  for (const [k, v] of Object.entries(over)) if (k !== '__proto__') out[k] = merge(base[k], v);
  return out;
}

type Warn = (message: string) => void;
const OBJECT_FIELDS: Record<string, string> = {
  color: '{"color": "#336699", "opacity": 100}',
  font: '{"font": "Lato", "size": 16, "size_unit": "px"}',
  spacing: '{"padding": {"top": {"value": 10, "units": "px"}}}',
};

/**
 * The whole theme, for following `inherited_value` paths: busy holds the
 * fields being worked out, and raw the values already worked out for them.
 */
interface Inheritance { fields: unknown[]; settings: unknown; busy: Set<string>; warned: Set<string>; raw: Map<string, unknown> }

function fieldAt(fields: unknown[], settings: unknown, names: string[]): { f: ThemeField; setting: unknown } | null {
  let list = fields;
  let s = settings;
  for (let i = 0; i < names.length; i++) {
    const f = list.find((x) => isObj(x) && x.name === names[i]) as ThemeField | undefined;
    if (!f) return null;
    const setting = isObj(s) && has(s, names[i]) ? s[names[i]] : undefined;
    if (i === names.length - 1) return { f, setting };
    if (f.type !== 'group' || !Array.isArray(f.children)) return null;
    list = f.children;
    s = setting;
  }
  return null;
}

/**
 * The value at an `inherited_value` path ("theme.group.field.prop"): the
 * field's value (its default, its own inherited values and its setting),
 * then the properties after it.
 */
function inheritedAt(inh: Inheritance, path: string, from: string, warn: Warn): unknown {
  const parts = path.replace(/^theme\./, '').split('.');
  if (!path.startsWith('theme.') || parts.some((p) => !p)) {
    warn(`theme field ${from} inherits from "${path}"; only theme.… paths are followed locally, so it isn't inherited`);
    return undefined;
  }
  for (let i = parts.length; i > 0; i--) {
    const hit = fieldAt(inh.fields, inh.settings, parts.slice(0, i));
    if (!hit) continue;
    if (hit.f.type === 'group') {
      // Nothing longer matched, so the path names no field.
      if (i < parts.length) break;
      warn(`theme field ${from} inherits from ${path}, which is a group, not a field, so it isn't inherited`);
      return undefined;
    }
    const key = parts.slice(0, i).join('.');
    if (inh.busy.has(key)) {
      warn(`theme field ${from} inherits from ${path}, which inherits back from it, so it isn't inherited`);
      return undefined;
    }
    let v: unknown;
    if (inh.raw.has(key)) v = inh.raw.get(key);
    else {
      const ok = !OBJECT_FIELDS[String(hit.f.type)] || hit.setting === undefined || isObj(hit.setting);
      v = rawValue(hit.f, ok ? hit.setting : undefined, key, inh, warn);
      inh.raw.set(key, v);
    }
    for (const p of parts.slice(i)) {
      // A field with no value has nothing to give; a value without the property is likely a typo in the path.
      if (v === undefined || v === null) return undefined;
      if (!isObj(v) || !has(v, p)) {
        warn(`theme field ${from} inherits from ${path}, but ${key} has no ${parts.slice(i).join('.')}, so it isn't inherited`);
        return undefined;
      }
      v = v[p];
    }
    return v;
  }
  warn(`theme field ${from} inherits from ${path}, which isn't a field in fields.json, so it isn't inherited`);
  return undefined;
}

/**
 * A field's value before color, font and spacing values gain their extra
 * parts: the default, then values from `inherited_value`, then the setting.
 */
function rawValue(f: ThemeField, setting: unknown, path: string, inh: Inheritance, warn: Warn): unknown {
  let raw = copyTree(f.default);
  const iv = (f as Values).inherited_value;
  if (isObj(iv)) {
    inh.busy.add(path);
    try {
      if (typeof iv.default_value_path === 'string') {
        const v = inheritedAt(inh, iv.default_value_path, path, warn);
        if (isObj(v) || (v !== undefined && v !== null && !isObj(raw))) raw = merge(raw, copyTree(v));
        else if (v !== undefined && v !== null) warn(`theme field ${path} inherits its whole value from ${iv.default_value_path}, which isn't an object like its own, so it isn't inherited`);
      }
      if (isObj(iv.property_value_paths)) {
        for (const [prop, p] of Object.entries(iv.property_value_paths)) {
          if (typeof p !== 'string' || prop === '__proto__') continue;
          const v = inheritedAt(inh, p, path, warn);
          // An unset value (none) doesn't replace the field's own.
          if (v !== undefined && v !== null) raw = { ...(isObj(raw) ? raw : {}), [prop]: copyTree(v) };
        }
      }
    } finally {
      inh.busy.delete(path);
    }
  }
  return setting === undefined ? raw : merge(raw, setting);
}

/** The value of one field, with an optional setting laid over its default. */
function fieldValue(f: ThemeField, setting: unknown, path: string, warn: Warn, inh: Inheritance): unknown {
  if (f.type === 'group') return groupValue(Array.isArray(f.children) ? f.children : [], setting, `${path}.`, warn, inh);
  const example = OBJECT_FIELDS[String(f.type)];
  if (example && setting !== undefined && !isObj(setting)) {
    warn(`theme setting ${path}: a ${String(f.type)} field's value is an object, such as ${example}, so this setting is ignored`);
    setting = undefined;
  }
  // A field can be worked out more than once (for itself and for fields that inherit from it), so each warning is given once.
  const raw = rawValue(f, setting, path, inh, (m) => { if (!inh.warned.has(m)) { inh.warned.add(m); warn(m); } });
  switch (f.type) {
    case 'color': return themeColor(raw);
    case 'font': return themeFont(raw);
    case 'spacing': return raw === undefined ? null : themeSpacing(raw);
    default: return raw === undefined ? null : raw;
  }
}

function groupValue(fields: unknown[], settings: unknown, prefix: string, warn: Warn, inh: Inheritance): Values {
  const s = isObj(settings) ? settings : {};
  const entries: Array<[string, unknown]> = [];
  for (const f of fields) {
    if (!isObj(f) || typeof f.name !== 'string' || !f.name || f.name === '__proto__') continue;
    entries.push([f.name, fieldValue(f as ThemeField, has(s, f.name) ? s[f.name] : undefined, prefix + f.name, warn, inh)]);
  }
  const names = new Set(entries.map(([k]) => k));
  for (const k of Object.keys(s)) {
    if (!names.has(k)) warn(`theme setting ${prefix}${k}: fields.json has no such field, so it's ignored`);
  }
  if (settings !== undefined && !isObj(settings)) warn(`theme setting ${prefix.replace(/\.$/, '')}: a group's value is an object of its fields, so this setting is ignored`);
  return themeDict(entries);
}

/**
 * The theme values for a fields.json list, with settings laid over the
 * defaults. The settings aren't changed or shared with the result.
 */
export function themeValues(fields: unknown, settings?: Record<string, unknown>, warn: Warn = () => {}): Values {
  const list = Array.isArray(fields) ? fields : [];
  const copied = settings === undefined ? undefined : copyTree(settings);
  return groupValue(list, copied, '', warn, { fields: list, settings: copied, busy: new Set(), warned: new Set(), raw: new Map() });
}

/** The nearest folder above `page` (from the loader's root) with a theme.json, or null. */
export function themeRoot(ctx: RenderContext, page = ctx.page): string | null {
  const loader = ctx.env.loader;
  if (!loader) return null;
  let dir = posix.dirname(page.replace(/^\/+/, ''));
  for (;;) {
    const name = dir === '.' || dir === '' ? 'theme.json' : `${dir}/theme.json`;
    if (loader.resolve(name)) return dir === '.' ? '' : dir;
    if (dir === '.' || dir === '' || dir === '/') return null;
    dir = posix.dirname(dir);
  }
}

export interface ThemeOptions {
  /** Theme settings, as set in HubSpot's theme editor: laid over the fields' defaults. */
  themeSettings?: Record<string, unknown>;
}

/**
 * The theme's fields: its fields.json, or for a child theme without one, its
 * parent's (theme.json "extends", a path from the root). Null with a warning
 * when they can't be read.
 */
/** The theme's fields; `found.file` is set to the fields.json read (a parent theme's, for a child theme). */
function themeFields(ctx: RenderContext, root: string, seen = new Set<string>(), found: { file?: string } = {}): unknown[] | null {
  const loader = ctx.env.loader!;
  const file = (name: string) => (root ? `${root}/${name}` : name);
  const r = loader.resolve(file('fields.json'));
  if (!r) {
    let parent: unknown;
    try { parent = (JSON.parse(loader.resolve(file('theme.json'))?.load() ?? '{}') as Values).extends; } catch { parent = undefined; }
    if (typeof parent !== 'string' || !parent) return [];
    if (parent.startsWith('@hubspot/')) {
      ctx.warn(`theme extends ${parent}, a HubSpot theme that isn't available locally, so theme only has your settings; copy its fields.json into ${root || 'the theme'} to use its defaults`);
      return [];
    }
    const p = parent.replace(/^\/+|\/+$/g, '');
    if (seen.has(p) || !loader.resolve(`${p}/theme.json`)) {
      ctx.warn(`theme extends "${parent}", which isn't a theme folder under the root (or extends itself), so theme has no defaults`);
      return [];
    }
    seen.add(p);
    return themeFields(ctx, p, seen, found);
  }
  found.file = r.name;
  let text: string;
  try { text = r.load(); } catch (e) {
    ctx.warn(`Couldn't read ${r.name}, so theme is empty: ${(e as Error).message}`);
    return null;
  }
  let fields: unknown;
  try { fields = JSON.parse(text); } catch (e) {
    ctx.warn(`${r.name} isn't valid JSON, so theme is empty: ${(e as Error).message}`);
    return null;
  }
  if (!Array.isArray(fields)) {
    ctx.warn(`${r.name} should be a list of fields, so theme is empty`);
    return null;
  }
  return fields;
}

export function registerTheme(env: Environment, opts: ThemeOptions = {}): void {
  // Copied now, so later changes to the caller's object don't show up.
  const themeSettings = opts.themeSettings === undefined ? undefined : copyTree(opts.themeSettings);
  env.addLazyGlobal('theme', (ctx) => {
    const root = themeRoot(ctx);
    if (root === null) {
      if (themeSettings) ctx.warn(`Theme settings were given, but there's no theme.json in a folder above ${ctx.page} (within the root), so theme is {}; make the root the theme's folder or one above it`);
      return {};
    }
    const found: { file?: string } = {};
    const fields = themeFields(ctx, root, new Set(), found);
    if (!fields) return {};
    // A portal refused a theme whose fields.json had a field named "body" (the upload fails).
    for (const r of reservedFields(fields)) ctx.warn(`${found.file ?? 'fields.json'}: HubSpot won't upload a theme field named "${r.name}" (${r.path}): the upload fails with "${r.error}". Rename the field, and its uses (theme.${r.path})`);
    return themeValues(fields, themeSettings, (m) => ctx.warn(m));
  });
}
