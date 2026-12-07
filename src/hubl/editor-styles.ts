// SPDX-License-Identifier: GPL-3.0-or-later
//
// The CSS a published page gets from styles saved in the page editor: the
// <style id="hs_editor_style"> block HubSpot puts in the head, after the
// page's stylesheets. It holds the rules behind the style classes saved
// drag-and-drop elements get (src/hubl/dnd.ts), and a module's old-style
// `css` setting.
//
// Worked out from published pages and the page records they were built from:
// - Rules that don't depend on a breakpoint come first: a module's `css`,
//   a section's max width or full width, and a module's flexbox positioning.
// - Then "/* HubSpot Styles (default) */" with each element's default
//   breakpoint (padding, hidden) and its background, then one group per other
//   breakpoint ("mobile" is an @media (max-width: 768px) block).
// - Within each group, sections come first, in order, then columns and
//   modules in Java HashSet order of their names (cell_123, widget_456).
//   Unverified: where rows nested inside a column go (kept with the sections
//   here), and whether HubSpot's set holds only styled elements (on a page
//   with more than 12 columns and modules the order could differ).
// - A group with no rules is left out, and so is the whole block when
//   nothing is saved.
// Seen only partly: flexbox positioning (only TOP_CENTER), breakpoints
// (only default and mobile), hidden (only false), backgrounds (colors and a
// two-color gradient; no images). The rest follows the same patterns and is
// marked where it's assumed.

import { hashSetOrder } from '../core/runtime.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One element with saved styles: a section or row (by its class prefix), a column or a module. */
interface Element { key: string; kind: 'row' | 'cell' | 'module'; styles: Obj; css?: Obj }

/** Every element with styles in a saved layout, keyed as its style classes start. */
function collect(area: string, root: Obj): Element[] {
  const out: Element[] = [];
  const walk = (node: Obj, prefix: string) => {
    const rows = Array.isArray(node.rows) ? node.rows : [];
    const meta = Array.isArray(node.rowMetaData) ? node.rowMetaData : [];
    rows.forEach((row, i) => {
      const m = meta[i];
      if (isObj(m) && isObj(m.styles)) out.push({ key: `${prefix}-row-${i}`, kind: 'row', styles: m.styles });
      if (!isObj(row)) return;
      for (const k of Object.keys(row).sort((a, b) => Number(a) - Number(b))) {
        const child = row[k];
        if (!isObj(child) || typeof child.name !== 'string') continue;
        const params = isObj(child.params) ? child.params : {};
        // As in dnd.ts (savedCells): a "cell" is a column, anything else a module.
        if (child.type !== 'cell') {
          const css = isObj(params.css) && Object.keys(params.css).length ? params.css : undefined;
          if (isObj(child.styles) || css) out.push({ key: child.name, kind: 'module', styles: isObj(child.styles) ? child.styles : {}, css });
        } else {
          if (isObj(child.styles)) out.push({ key: child.name, kind: 'cell', styles: child.styles });
          walk(child, child.name);
        }
      }
    });
  };
  walk(root, area);
  return out;
}

const SIDES = ['top', 'bottom', 'left', 'right'];

/** `padding-top: 10px !important;` lines, in HubSpot's side order. */
function sides(prop: string, v: unknown): string[] {
  if (!isObj(v)) return [];
  return SIDES.filter((s) => isObj(v[s]) && (v[s] as Obj).value !== undefined && (v[s] as Obj).value !== null)
    .map((s) => { const x = v[s] as Obj; return `${prop}-${s}: ${String(x.value)}${typeof x.units === 'string' ? x.units : 'px'} !important;`; });
}

const rgba = (c: unknown) => {
  const o = isObj(c) ? c : {};
  const n = (k: string, d: number) => (typeof o[k] === 'number' ? o[k] as number : d);
  return `rgba(${n('r', 0)}, ${n('g', 0)}, ${n('b', 0)}, ${n('a', 1)})`;
};

/** linear-gradient() for a saved background color or gradient, or null. */
function backgroundLayers(styles: Obj): string | null {
  const g = styles.backgroundGradient;
  if (isObj(g) && Array.isArray(g.colors) && g.colors.length) {
    const colors = g.colors.map((c) => rgba(isObj(c) && isObj(c.color) ? c.color : c));
    const side = isObj(g.sideOrCorner) ? [g.sideOrCorner.verticalSide, g.sideOrCorner.horizontalSide].filter((s) => typeof s === 'string').map((s) => String(s).toLowerCase()) : [];
    return `linear-gradient(${side.length ? `to ${side.join(' ')}, ` : ''}${colors.join(', ')})`;
  }
  if (isObj(styles.backgroundColor)) { const c = rgba(styles.backgroundColor); return `linear-gradient(${c}, ${c})`; }
  return null;
}

/** "TOP_CENTER" as flexbox values: [-ms-flex-align, -ms-flex-pack, align-items, justify-content]. Only TOP_CENTER was seen. */
function flexbox(v: string): [string, string, string, string] | null {
  const [vertical, horizontal] = v.toUpperCase().split('_');
  const ms: Record<string, string> = { TOP: 'start', MIDDLE: 'center', BOTTOM: 'end', LEFT: 'start', CENTER: 'center', RIGHT: 'end' };
  const css: Record<string, string> = { TOP: 'flex-start', MIDDLE: 'center', BOTTOM: 'flex-end', LEFT: 'flex-start', CENTER: 'center', RIGHT: 'flex-end' };
  if (!ms[vertical] || !ms[horizontal]) return null;
  return [ms[horizontal], ms[vertical], css[horizontal], css[vertical]];
}

const rule = (selector: string, lines: string[], indent = '') =>
  `${indent}${selector} {\n${lines.map((l) => `${indent}  ${l}`).join('\n')}\n${indent}}`;

/** The rules that don't depend on a breakpoint. */
function plainRules(e: Element): string[] {
  const out: string[] = [];
  if (e.css) {
    const decls = Object.entries(e.css).filter(([k]) => k !== '__proto__').map(([k, v]) => `${k}: ${String(v)} !important`);
    out.push(`#hs_cos_wrapper_${e.key}  { display: block !important; ${decls.join('; ')} }`);
  }
  const s = e.styles;
  if (e.kind === 'row' && s.forceFullWidthSection === true && !s.maxWidthSectionCentering) {
    out.push(rule(`.${e.key}-force-full-width-section > .row-fluid`, ['max-width: none !important;']));
  }
  if (e.kind === 'row' && typeof s.maxWidthSectionCentering === 'number' && s.forceFullWidthSection !== true) {
    out.push(rule(`.${e.key}-max-width-section-centering > .row-fluid`, [`max-width: ${s.maxWidthSectionCentering}px !important;`, 'margin-left: auto !important;', 'margin-right: auto !important;']));
  }
  if (e.kind === 'module' && typeof s.flexboxPositioning === 'string') {
    const f = flexbox(s.flexboxPositioning);
    if (f) {
      out.push(rule(`.${e.key}-flexbox-positioning`, [
        'display: -ms-flexbox !important;', '-ms-flex-direction: column !important;', `-ms-flex-align: ${f[0]} !important;`, `-ms-flex-pack: ${f[1]};`,
        'display: flex !important;', 'flex-direction: column !important;', `align-items: ${f[2]} !important;`, `justify-content: ${f[3]};`,
      ]));
      out.push(rule(`.${e.key}-flexbox-positioning > div`, ['max-width: 100%;', 'flex-shrink: 0 !important;']));
    }
  }
  return out;
}

/** One element's rules for one breakpoint (and, for the default one, its background). */
function breakpointRules(e: Element, bp: string, indent: string): string[] {
  const out: string[] = [];
  const bps = isObj(e.styles.breakpointStyles) ? e.styles.breakpointStyles : {};
  const b = isObj(bps[bp]) ? bps[bp] : {};
  // A module's padding goes on its wrapper inside the padded column div.
  const target = (cls: string) => (e.kind === 'module' ? `.${e.key}-${cls} > #hs_cos_wrapper_${e.key}` : `.${e.key}-${cls}`);
  const padding = sides('padding', b.padding);
  if (padding.length) out.push(rule(target('padding'), padding, indent));
  const margin = sides('margin', b.margin); // assumed to follow padding; not seen
  if (margin.length) out.push(rule(target('margin'), margin, indent));
  // Only false, and only on sections, was seen; a module gets no "-hidden" class (dnd.ts), so none here.
  if (typeof b.hidden === 'boolean' && e.kind !== 'module') out.push(rule(`.${e.key}-hidden`, [`display: ${b.hidden ? 'none' : 'block'} !important;`], indent));
  if (bp === 'default' && e.kind !== 'module') {
    const layers = backgroundLayers(e.styles);
    if (layers) {
      out.push(rule(`.${e.key}-background-layers`, [`background-image: ${layers} !important;`, 'background-position: left top !important;', 'background-size: auto !important;', 'background-repeat: no-repeat !important;'], indent));
    }
  }
  return out;
}

/** Breakpoints other than "default", as media queries. Only "mobile" was seen. */
const MEDIA: Record<string, string> = { mobile: '@media (max-width: 768px)' };

/**
 * The body of the hs_editor_style block for a page's saved layouts, or ""
 * when it has no saved styles.
 */
export function editorStyles(layoutSections: unknown, warn: (message: string) => void = () => {}): string {
  if (!isObj(layoutSections)) return '';
  const elements: Element[] = [];
  for (const [area, root] of Object.entries(layoutSections)) if (isObj(root)) elements.push(...collect(area, root));
  if (!elements.length) return '';
  const seen = new Set<string>();
  const unknown = new Set<string>();
  for (const e of elements) {
    if (seen.has(e.key)) warn(`Two elements saved in the page editor are both named "${e.key}"; only the last one's styles are printed`);
    seen.add(e.key);
    const bg = e.styles.backgroundImage;
    if (isObj(bg) && bg.imageUrl) warn(`${e.key} has a background image saved in the page editor; HubLocal doesn't print the CSS for saved background images yet, so it's missing locally`);
    if (isObj(e.styles.breakpointStyles)) for (const bp of Object.keys(e.styles.breakpointStyles)) if (bp !== 'default' && !MEDIA[bp]) unknown.add(bp);
  }
  for (const bp of unknown) warn(`Styles saved for the "${bp}" breakpoint aren't printed: HubLocal only knows the default and mobile breakpoints`);
  // Sections and rows come first, in order; columns and modules follow in
  // Java HashSet order of their names.
  const rows = elements.filter((e) => e.kind === 'row');
  const others = new Map(elements.filter((e) => e.kind !== 'row').map((e) => [e.key, e]));
  const ordered = [...rows, ...hashSetOrder([...others.keys()]).map((k) => others.get(k)!)];
  const lines: string[] = ordered.flatMap(plainRules);
  const defaults = ordered.flatMap((e) => breakpointRules(e, 'default', ''));
  if (defaults.length) lines.push('/* HubSpot Styles (default) */', ...defaults);
  for (const [bp, media] of Object.entries(MEDIA)) {
    const rules = ordered.flatMap((e) => breakpointRules(e, bp, '  '));
    if (rules.length) lines.push(`/* HubSpot Styles (${bp}) */`, `${media} {`, ...rules, '}');
  }
  if (!lines.length) return '';
  // The rules themselves never hold "<": one in a saved value could close the
  // <style> element, so it's written as a CSS escape.
  const css = lines.join('\n');
  if (css.includes('<')) warn('A style saved in the page editor contains "<"; HubLocal writes it as \\3c so it can\'t end the <style> block');
  return `\n${css.replace(/</g, '\\3c ')}\n`;
}
