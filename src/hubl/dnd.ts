// SPDX-License-Identifier: GPL-3.0-or-later
//
// Drag-and-drop areas: {% dnd_area %} with dnd_section, dnd_column, dnd_row and
// dnd_module inside. HubSpot reads the tags inside a dnd_area as a layout, not
// as a template to run, and prints a fixed grid of nested divs. The markup,
// numbering and class names here follow a real portal (the dnd_* cases in
// oracle/hubspot-cases.json).
//
// On a page, the editor's saved layout replaces what the template says. When
// HubLocal renders a page pulled from HubSpot (see page.ts), an area the page
// has saved content for is printed from that layout instead, with the same
// markup; otherwise the template's layout is used.

import type { Environment, RenderContext, TagCall } from '../core/environment.ts';
import type { Node } from '../core/ast.ts';
import { hashSetOrder, isTruthy, toStr } from '../core/runtime.ts';
import { argValue, collectAttributes, literalOrText, moduleParams, renderModule, splitModuleArgs } from './modules.ts';
import { modulePathById, storedArea } from './page.ts';

type Ext = Extract<Node, { type: 'Extension' }>;
type Kind = 'dnd_section' | 'dnd_column' | 'dnd_row' | 'dnd_module';

/** What each element may hold. Anything else is dropped, as on HubSpot (dnd_row_in_section_dropped, dnd_misplaced_more). */
const CHILDREN: Record<string, readonly Kind[]> = {
  dnd_area: ['dnd_section'],
  dnd_section: ['dnd_column', 'dnd_module'],
  dnd_column: ['dnd_row'],
  dnd_row: ['dnd_column', 'dnd_module'],
  dnd_module: [],
};
const PLACES: Record<Kind, string> = {
  dnd_section: 'directly in a dnd_area',
  dnd_column: 'in a dnd_section or a dnd_row',
  dnd_row: 'in a dnd_column',
  dnd_module: 'in a dnd_section or a dnd_row',
};
const KINDS = Object.keys(PLACES) as Kind[];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

interface Item {
  kind: Kind;
  /** The tag, for an element from the template. */
  node?: Ext;
  line?: number;
  args: Map<string, string>;
  /** For an element saved in the page: its styles, and a module's name and field values. */
  saved?: { name: string; styles: Obj; params: Obj };
  /** row-number for sections and rows; the number in the name for columns and modules. */
  number: number;
  /** The start of this element's class names, such as "main-row-0" or "main-column-3". */
  prefix: string;
  width: number;
  offset: number;
  children: Item[];
  /** Set when the parent's vertical_alignment also applies to this element. */
  aligned: boolean;
}

interface State {
  ctx: RenderContext;
  area: string;
  rows: number;
  widgets: number;
  sections: number;
  /** Whether non-dnd content has been warned about. */
  ignored: boolean;
  /** Renders nodes in the area's scope (for module_attribute bodies). */
  renderNodes(nodes: Node[]): string;
}

function number(ctx: RenderContext, kind: string, key: string, raw: string | undefined, dflt: number, line: number): number {
  if (raw === undefined) return dflt;
  const v = literalOrText(argValue(raw, ctx));
  const text = toStr(v).trim();
  const n = typeof v === 'number' ? v : text === '' ? NaN : Number(text);
  if (Number.isInteger(n)) return n;
  ctx.warn(`${kind}: ${key}="${toStr(v)}" isn't a whole number, so ${dflt} is used`, line);
  return dflt;
}

/** Build the layout from the tags inside `nodes`, numbering elements as HubSpot does. */
function collect(st: State, nodes: Node[] | null, parent: string, parentItem: Item | null): Item[] {
  const items: Item[] = [];
  let rowIndex = 0;
  for (const n of nodes ?? []) {
    if (n.type !== 'Extension' || !KINDS.includes(n.tag as Kind)) {
      if (!st.ignored && (n.type !== 'Text' || n.value.trim())) {
        st.ignored = true;
        const what = n.type === 'Extension' ? `{% ${n.tag} %}` : n.type === 'Text' ? 'text' : n.type === 'Output' ? '{{ }}' : `{% ${({ SetBlock: 'set', CallBlock: 'call' } as Record<string, string>)[n.type] ?? n.type.toLowerCase()} %}`;
        st.ctx.warn(`dnd_area "${st.area}": HubSpot ignores ${what} inside a drag-and-drop area, and anything inside it; only dnd_section, dnd_column, dnd_row and dnd_module count`, 'line' in n ? (n.line as number) : undefined);
      }
      continue;
    }
    const kind = n.tag as Kind;
    if (!CHILDREN[parent].includes(kind)) {
      st.ctx.warn(`${kind} isn't allowed ${parent === 'dnd_area' ? 'directly in a dnd_area' : `in a ${parent}`}; HubSpot drops it and everything in it. Put it ${PLACES[kind]}`, n.line);
      continue;
    }
    const split = splitModuleArgs(n.raw ?? '');
    if (split.name !== null) st.ctx.warn(`${kind} "${split.name}": HubSpot ignores the name${kind === 'dnd_module' ? ` and names the module by its place, as ${st.area}-module-N` : ''}`, n.line);
    const args = moduleParams(st.ctx, kind, split.params, n.line);
    const item: Item = {
      kind, node: n, line: n.line, args, number: 0, prefix: '', children: [], aligned: false,
      width: 12,
      offset: 0,
    };
    // Only columns and modules sit side by side; sections and rows stack in source order (dnd_section_offset, dnd_row_offset).
    if (kind === 'dnd_column' || kind === 'dnd_module') {
      item.width = number(st.ctx, kind, 'width', args.get('width'), 12, n.line);
      item.offset = number(st.ctx, kind, 'offset', args.get('offset'), 0, n.line);
    }
    if (kind === 'dnd_section') {
      item.number = ++st.rows;
      item.prefix = `${st.area}-row-${st.sections++}`;
    } else if (kind === 'dnd_row') {
      item.number = ++st.rows;
      item.prefix = `${parentItem!.prefix}-row-${rowIndex++}`;
    } else {
      item.number = ++st.widgets;
      item.prefix = `${st.area}-${kind === 'dnd_column' ? 'column' : 'module'}-${item.number}`;
    }
    if (kind !== 'dnd_module') item.children = collect(st, n.body, kind, item);
    items.push(item);
  }
  return items;
}

/** Columns and modules side by side must fit in 12 columns without overlapping. */
function checkGrid(st: State, items: Item[], where: string): boolean {
  const cells = items.filter((i) => i.kind === 'dnd_column' || i.kind === 'dnd_module').sort((a, b) => a.offset - b.offset);
  let end = 0;
  for (const c of cells) {
    if (c.width < 1 || c.offset < end || c.offset + c.width > 12) {
      st.ctx.warn(`dnd_area "${st.area}": the ${c.kind}s in ${where} overlap or go past 12 columns (a ${c.kind} has width="${c.width}" offset="${c.offset}"), so HubSpot renders nothing for the whole area. Give each one an offset where the one before it ends`, c.line);
      return false;
    }
    end = c.offset + c.width;
  }
  return items.every((i) => checkGrid(st, i.children, `a ${i.kind}`));
}

/** Which style classes an element gets. */
interface Styles {
  padding: boolean; margin: boolean; backgroundColor: boolean; backgroundImage: boolean; backgroundLayers: boolean;
  maxWidth: boolean; fullWidth: boolean; verticalAlignment: boolean; flexbox: boolean;
  /** A saved breakpoint has a hidden setting (true or false). */
  hidden: boolean;
}

/** From a template tag's style arguments. */
function argStyles(st: State, item: Item): Styles {
  const has = (k: string) => item.args.has(k) && isTruthy(literalOrText(argValue(item.args.get(k)!, st.ctx)));
  const backgroundColor = has('background_color');
  const backgroundImage = has('background_image');
  return {
    padding: has('padding'), margin: has('margin'), backgroundColor, backgroundImage, backgroundLayers: backgroundColor || backgroundImage,
    maxWidth: has('max_width'), fullWidth: has('full_width'), verticalAlignment: has('vertical_alignment'), flexbox: false, hidden: false,
  };
}

/**
 * From the styles a page saved (camelCase, as the pages API gives them).
 * Padding in breakpointStyles giving "-padding" (and an empty breakpoint
 * giving nothing), and a hidden setting giving "-hidden", were seen on a
 * published page. The rest follow the template
 * arguments they correspond to, and are unverified.
 */
function savedStyles(styles: Obj): Styles {
  const bps = isObj(styles.breakpointStyles) ? Object.values(styles.breakpointStyles).filter(isObj) : [];
  const set = (k: string) => bps.some((b) => isObj(b[k]) && Object.keys(b[k]).length > 0);
  const backgroundColor = isObj(styles.backgroundColor);
  const backgroundImage = isObj(styles.backgroundImage) && !!styles.backgroundImage.imageUrl;
  return {
    padding: set('padding'), margin: set('margin'), backgroundColor, backgroundImage,
    backgroundLayers: backgroundColor || backgroundImage || isObj(styles.backgroundGradient),
    maxWidth: !!styles.maxWidthSectionCentering, fullWidth: styles.forceFullWidthSection === true,
    verticalAlignment: !!styles.verticalAlignment, flexbox: !!styles.flexboxPositioning,
    // A published page gave "-hidden" to sections whose breakpoint had
    // "hidden": false, with a rule showing them (display: block) in its head.
    hidden: bps.some((b) => typeof b.hidden === 'boolean'),
  };
}

function styleClasses(st: State, item: Item, s: Styles): string[] {
  const out: string[] = [];
  const style = (cls: string) => out.push(`${item.prefix}-${cls}`);
  // A module's own style arguments add no classes; only its parent's vertical alignment does (dnd_module_own_styles, dnd_module_own_align).
  // A saved module's flexbox positioning is assumed to add one.
  if (item.kind === 'dnd_module') {
    if (item.aligned) style('vertical-alignment');
    if (s.flexbox) style('flexbox-positioning');
    // A module saved with padding gets "-padding", which its saved CSS targets
    // (seen on a published page); a template's padding argument doesn't.
    if (item.saved && s.padding) style('padding');
    // Assumed to follow padding (the saved CSS targets "-margin" the same way); not seen.
    if (item.saved && s.margin) style('margin');
    return out;
  }
  if (s.fullWidth && s.maxWidth) {
    if (!item.saved) st.ctx.warn(`${item.kind}: full_width and max_width can't be used together; HubSpot drops all of its styles except vertical_alignment`, item.line);
  } else {
    if (s.padding) style('padding');
    if (s.margin) style('margin');
    if (s.backgroundColor) style('background-color');
    if (s.backgroundImage) style('background-image');
    if (s.backgroundLayers) style('background-layers');
    if (s.maxWidth) style('max-width-section-centering');
    if (s.fullWidth) style('force-full-width-section');
  }
  if (s.verticalAlignment || item.aligned) style('vertical-alignment');
  // Seen on sections only; columns and rows are assumed to follow, and it's
  // kept when full width and max width clash (unverified).
  if (s.hidden) style('hidden');
  return out;
}

function renderItems(st: State, items: Item[]): string {
  return [...items].sort((a, b) => a.offset - b.offset).map((i) => renderItem(st, i)).join(''); // stable; offsets are 0 for sections and rows
}

function renderItem(st: State, item: Item): string {
  const { ctx } = st;
  const s = item.saved ? savedStyles(item.saved.styles) : argStyles(st, item);
  const styles = styleClasses(st, item, s);
  if (s.verticalAlignment) {
    for (const c of item.children) if (c.kind !== 'dnd_row') c.aligned = true;
  }
  const classes = (dnd: string) => hashSetOrder([dnd, ...styles]).join(' ');
  const { width: w, offset: x } = item;
  switch (item.kind) {
    case 'dnd_section':
    case 'dnd_row':
      return `<div class="row-fluid-wrapper row-depth-1 row-number-${item.number} ${classes(item.kind === 'dnd_section' ? 'dnd-section' : 'dnd-row')}">\n<div class="row-fluid ">\n`
        + renderItems(st, item.children)
        + '</div><!--end row-->\n</div><!--end row-wrapper -->\n\n';
    case 'dnd_column':
      return `<div class="span${w} widget-span widget-type-cell ${classes('dnd-column')}" style="" data-widget-type="cell" data-x="${x}" data-w="${w}">\n\n`
        + renderItems(st, item.children)
        + '</div><!--end widget-span -->\n';
    case 'dnd_module': {
      if (item.saved) {
        return `<div class="span${w} widget-span widget-type-custom_widget ${classes('dnd-module')}" style="" data-widget-type="custom_widget" data-x="${x}" data-w="${w}">\n`
          + renderSavedModule(st, item.saved)
          + '\n\n</div><!--end widget-span -->\n';
      }
      // Field values can also come from {% module_attribute "name" %}...{% end_module_attribute %} in the body.
      // Nothing else in the body runs, not even an if around one (dnd_module_body_code, dnd_module_body_if_true).
      // An argument in the tag beats a module_attribute (dnd_module_head_vs_attr).
      let ignored = false;
      const body = item.node?.body ?? [];
      const attrs = collectAttributes(ctx, () => {
        for (const n of body) if (n.type === 'Extension' && n.tag === 'module_attribute') st.renderNodes([n]);
      });
      for (const n of body) {
        if (n.type === 'Extension' && n.tag === 'module_attribute') continue;
        if (!ignored && (n.type !== 'Text' || n.value.trim())) {
          ignored = true;
          ctx.warn(`dnd_module ${item.prefix}: only module_attribute tags count in its body; HubSpot ignores everything else there, including if, set and text`, item.line);
        }
      }
      const args = new Map([...item.args].filter(([k]) => k !== 'width' && k !== 'offset'));
      return `<div class="span${w} widget-span widget-type-custom_widget ${classes('dnd-module')}" style="" data-widget-type="custom_widget" data-x="${x}" data-w="${w}">\n`
        + renderModule(ctx, `${st.area}-module-${item.number}`, args, { attrs, tag: 'dnd_module', line: item.line })
        + '\n\n</div><!--end widget-span -->\n';
    }
  }
}

/**
 * A module saved in the page, named as saved (its wrapper's id, as a
 * published page showed), from its path or else its module_id. Its saved
 * params are its field values.
 */
function renderSavedModule(st: State, saved: NonNullable<Item['saved']>): string {
  const { params, name } = saved;
  const id = params.module_id;
  const path = typeof params.path === 'string' && params.path ? params.path : modulePathById(st.ctx, id);
  const missing = `dnd_area "${st.area}": the page's module ${name} has ${id === undefined ? 'no path or module_id' : `no path, and no module under the root has module_id ${String(id)} in its meta.json`}, so HubLocal renders it as a missing module. "hs fetch" writes each module's module_id into its meta.json`;
  return renderModule(st.ctx, name, new Map(), { tag: 'dnd_module', stored: { values: params, path: path ?? '', missing } });
}

/** A saved area's rows (sections), or a saved column's rows. Each row holds cells by x. */
function savedItems(st: State, rows: unknown, meta: unknown, parent: Item | null): Item[] {
  if (!Array.isArray(rows)) return [];
  const metas = Array.isArray(meta) ? meta : [];
  return rows.map((row, i) => {
    const m = metas[i];
    const item: Item = {
      kind: parent ? 'dnd_row' : 'dnd_section', args: new Map(), number: ++st.rows, children: [], aligned: false, width: 12, offset: 0,
      prefix: parent ? `${parent.prefix}-row-${i}` : `${st.area}-row-${st.sections++}`,
      saved: { name: '', styles: isObj(m) && isObj(m.styles) ? m.styles : {}, params: {} },
    };
    item.children = savedCells(st, row);
    return item;
  });
}

/** The cells side by side in a saved row: columns (type "cell") and modules. Each is named as saved. */
function savedCells(st: State, row: unknown): Item[] {
  if (!isObj(row)) return [];
  const out: Item[] = [];
  const int = (v: unknown, d: number) => (typeof v === 'number' && Number.isInteger(v) ? v : d);
  for (const node of Object.values(row)) {
    if (!isObj(node)) continue;
    const name = typeof node.name === 'string' ? node.name : '';
    const item: Item = {
      kind: node.type === 'cell' ? 'dnd_column' : 'dnd_module', args: new Map(), number: ++st.widgets, prefix: name, children: [], aligned: false,
      width: int(node.w, 12), offset: int(node.x, 0),
      saved: { name, styles: isObj(node.styles) ? node.styles : {}, params: isObj(node.params) ? node.params : {} },
    };
    if (item.kind === 'dnd_column') item.children = savedItems(st, node.rows, node.rowMetaData, item);
    out.push(item);
  }
  return out;
}

function renderArea(call: TagCall): string {
  const { ctx } = call;
  const { name, params } = splitModuleArgs(call.raw ?? '');
  if (!name) ctx.warn('dnd_area needs a name first, as in {% dnd_area "main" %}');
  const args = moduleParams(ctx, `dnd_area${name ? ` "${name}"` : ''}`, params);
  const st: State = { ctx, area: name ?? '', rows: 0, widgets: 0, sections: 0, ignored: false, renderNodes: call.renderNodes };
  // A page's saved layout replaces the template's, which isn't read at all then.
  const saved = name ? storedArea(ctx, name) : null;
  const items = saved ? savedItems(st, saved.rows, saved.rowMetaData, null) : collect(st, call.nodes, 'dnd_area', null);
  if (!checkGrid(st, items, 'the area')) return '';
  const cls = args.has('class') ? argValue(args.get('class')!, ctx).text : '';
  return `<div class="container-fluid${cls ? ' ' + cls : ''}">\n<div class="row-fluid-wrapper">\n<div class="row-fluid">\n<div class="span12 widget-span widget-type-cell " style="" data-widget-type="cell" data-x="0" data-w="12">\n\n`
    + renderItems(st, items)
    + '</div><!--end widget-span -->\n</div>\n</div>\n</div>';
}

export function registerDnd(env: Environment): void {
  env.addTag('dnd_area', { hasBody: true, rawArgs: true, render: renderArea });
  for (const kind of KINDS) {
    env.addTag(kind, {
      hasBody: true,
      rawArgs: true,
      render(call) {
        call.ctx.warn(`${kind} only works ${PLACES[kind]}, inside a {% dnd_area %}; HubSpot renders nothing for it here`);
        return '';
      },
    });
  }
}

export { hashSetOrder };
