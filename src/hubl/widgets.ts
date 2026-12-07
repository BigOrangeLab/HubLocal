// SPDX-License-Identifier: GPL-3.0-or-later
//
// HubSpot's built-in widget tags, as a portal renders them (the widget_* cases
// in oracle/hubspot-cases.json):
//   {% text "name" value="..." %}            {% rich_text "name" html="..." %}
//   {% raw_html "name" value="..." %}        {% header "name" value="..." header_tag="h2" %}
//   {% section_header "name" header=... subheader=... heading_level="h2" %}
//   {% image "name" src=... alt=... width=... %}
//   {% linked_image "name" src=... link=... target=... %}
//   {% boolean "name" value=... %}  {% choice "name" value=... %}  {% color "name" color=... %}
// Each renders inside HubSpot's wrapper span. no_wrapper=True drops the span;
// export_to_template_context=True renders nothing and puts the arguments in
// widget_data.<name>.
//
// Tags whose output comes from HubSpot's servers ({% form %}, {% cta %},
// {% icon %}, ...) render a marked placeholder inside the same wrapper, and warn.

import { Renderer, type Environment, type RenderContext, type TagCall } from '../core/environment.ts';
import { escapeHtml, isTruthy, toStr, splitKwargs } from '../core/runtime.ts';
import { argValue, parseLiteral, literalOrText, splitModuleArgs, collectAttributes, setAttribute, namelessTagId, tagId, type ArgValue } from './modules.ts';
import { decodeEntities } from './sanitize.ts';
import { videoPlayer } from './video.ts';
import { storedArg, storedWidget } from './page.ts';
import { isEmail, wrapperStyle, EMAIL_STYLE } from './email.ts';

/** A widget name as HubSpot puts it in ids: runs of other characters become "_" (widget_name_id). */
const idName = (name: string) => name.replace(/\W+/g, '_');

/** A widget's wrapper: a span on a page, a div with inherited text styles in an email (hs_email_widgets). */
export const wrapper = (name: string, type: string, body: string, ctx: RenderContext) => {
  const el = isEmail(ctx) ? 'div' : 'span';
  return `<${el} id="hs_cos_wrapper_${idName(name)}" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_${type}" style="${wrapperStyle(ctx)}" data-hs-cos-general-type="widget" data-hs-cos-type="${type}">${body}</${el}>`;
};

/** An attribute value: HubSpot escapes only `&` and `"` (widget_image_escaping). */
const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
/**
 * A text widget's value, parsed and written out again: tags are kept, and
 * text has its entities decoded and & < > re-escaped, with a no-break space
 * as &nbsp; (widget_text_entities, widget_text_escaped_markup).
 */
const textValue = (s: string) => s.split(/(<[A-Za-z/!][^>]*>)/).map((part, i) => (i % 2
  ? part
  : decodeEntities(part).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\u00a0/g, '&nbsp;'))).join('');

type Get = (k: string) => ArgValue | undefined;
const text = (get: Get, k: string, fallback = '') => get(k)?.text ?? fallback;
const HEADINGS = /^h[1-6]$/i;
/** HubSpot keeps only a numeric width; "50%" is dropped (widget_image_width). */
const NUMBER = /^\d+(?:\.\d+)?$/;

function img(get: Get): string {
  const src = text(get, 'src');
  const alt = text(get, 'alt');
  const w = text(get, 'width').trim();
  const width = NUMBER.test(w) ? w : '';
  const style = `${width ? `width:${width}px;` : ''}border-width:0px;border:0px;`;
  return `<img src="${attr(src)}" class="hs-image-widget " style="${style}"${width ? ` width="${attr(width)}"` : ''} alt="${attr(alt)}" title="${attr(alt)}">`;
}

/** Each widget's body; "" for one that has nothing to show. */
const WIDGETS: Record<string, (get: Get, name: string) => string> = {
  text: (get) => textValue(text(get, 'value')),
  rich_text: (get) => text(get, 'html'),
  raw_html: (get) => text(get, 'value'),
  // Only "true" (any case) is true; "no", 0, "" and a missing value are false (widget_boolean_values).
  boolean: (get) => String(text(get, 'value').trim().toLowerCase() === 'true'),
  choice: (get) => text(get, 'value'),
  color: (get) => text(get, 'color'),
  header: (get) => {
    // HubSpot writes header_tag as given ("div", "script", even "h1 x"), and
    // closes it with its first word; section_header's level must be h1-h6
    // (widget_header_tags).
    const tag = text(get, 'header_tag').trim() || 'h1';
    return `<${tag}>${text(get, 'value')}</${tag.split(/\s/)[0]}>`;
  },
  section_header: (get) => {
    const level = text(get, 'heading_level', 'h1');
    const h = HEADINGS.test(level) ? level.toLowerCase() : 'h1';
    const sub = text(get, 'subheader');
    return `<div class="page-header section-header"><${h}>${text(get, 'header')}</${h}>${sub ? `<p class="secondary-header"><span id="hs_cos_wrapper_subheader" class="section-subheader">${sub}</span></p>` : ''}</div>`;
  },
  image: (get) => (text(get, 'src') ? img(get) : ''),
  linked_image: (get, name) => {
    if (!text(get, 'src')) return '';
    const link = text(get, 'link');
    if (!link) return img(get);
    const target = text(get, 'target');
    return `<a href="${attr(link)}"${target ? ` target="${attr(target)}"` : ''} id="hs-link-${idName(name)}"${target === '_blank' ? ' rel="noopener"' : ''} style="border-width:0px;border:0px;">${img(get)}</a>`;
  },
};

// ---- HubSpot's default modules ({% module "x" path="@hubspot/rich_text" %}) ----
// A portal renders these as a module wrapper (div, widget-type-<type>)
// around the built-in widget's own wrapper, whose id has a trailing "_"
// (the hubspot_module_* cases). Their fields have defaults; the image
// modules read an img dict and always open links with target="_parent".

const PLACEHOLDER_IMG = 'https://static.hubspot.com/final/img/content/email-template-images/placeholder_200x200.png';
const RICH_TEXT_DEFAULT = `<h2>Something Powerful</h2>
<h3>Tell The Reader More</h3>
<p>The headline and subheader tells us what you're <a href="#" target="_self">offering</a>, and the form header closes the deal. Over here you can explain why your offer is so great it's worth filling out a form for.</p>
<p>Remember:</p>
<ul>
<li>Bullets are great</li>
<li>For spelling out <a href="#" target="_self">benefits</a> and</li>
<li>Turning visitors into leads.</li>
</ul>`;
/** Whitespace a module's template leaves before the widget (as rendered on a portal). */
const IMAGE_LEAD = '\n    \n\n\n\n\n\n\n  \n\n\n\n';

/** A getter with defaults for missing arguments. */
const withDefaults = (get: Get, defaults: Record<string, string>): Get => (k) => get(k) ?? (k in defaults ? { text: defaults[k], value: defaults[k] } as ArgValue : undefined);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A module's inner widget span: unlike a widget tag's, its id keeps the name as written (hubspot_module_hyphen_name). */
const moduleSpan = (inner: string, type: string, body: string, email = false) => {
  const el = email ? 'div' : 'span';
  return `<${el} id="hs_cos_wrapper_${inner}" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_${type}" style="${email ? EMAIL_STYLE : ''}" data-hs-cos-general-type="widget" data-hs-cos-type="${type}">${body}</${el}>`;
};

interface HubSpotModule { type: string; lead?: string; body: (get: Get, inner: string) => string }
const HUBSPOT_MODULES = new Map<string, HubSpotModule>([
  ['rich_text', { type: 'rich_text', body: (get) => text(get, 'html', RICH_TEXT_DEFAULT) }],
  ['text', { type: 'text', body: (get) => WIDGETS.text(withDefaults(get, { value: 'Some additional information in one line' }), '') }],
  ['header', { type: 'header', lead: '\n\n\n\n', body: (get) => WIDGETS.header(withDefaults(get, { value: 'A clear and bold heading' }), '') }],
  ['section_header', { type: 'section_header', body: (get) => WIDGETS.section_header(withDefaults(get, { header: 'A clear and bold heading', subheader: 'A more subdued subheading' }), '') }],
  ['image', { type: 'linked_image', lead: IMAGE_LEAD, body: (get, inner) => imageModule(get, inner) }],
  ['linked_image', { type: 'linked_image', lead: IMAGE_LEAD, body: (get, inner) => imageModule(get, inner) }],
]);

/** Field defaults, for export_to_template_context. */
const HUBSPOT_DEFAULTS: Record<string, Record<string, unknown>> = {
  rich_text: { html: RICH_TEXT_DEFAULT },
  text: { value: 'Some additional information in one line' },
  header: { value: 'A clear and bold heading', header_tag: 'h1' },
  section_header: { header: 'A clear and bold heading', subheader: 'A more subdued subheading', heading_level: 'h1' },
  image: { img: { src: PLACEHOLDER_IMG, alt: 'placeholder_200x200', loading: 'disabled', width: 200, height: 200 } },
  linked_image: { img: { src: PLACEHOLDER_IMG, alt: 'placeholder_200x200', loading: 'disabled', width: 200, height: 200 } },
};

/**
 * img is laid over the default image (hubspot_module_image_src_only,
 * _image_empty). A width that isn't a number is dropped (_image_width_percent),
 * and an img that isn't a dict renders no image (_image_string).
 */
function imageModule(get: Get, inner: string): string {
  const a = get('img');
  const v = a === undefined ? {} : literalOrText(a);
  if (!isObj(v)) return '';
  const d: Record<string, unknown> = { ...(HUBSPOT_DEFAULTS.image.img as Record<string, unknown>), ...v };
  const str = (x: unknown) => (x === undefined || x === null ? '' : String(x));
  const vals: Record<string, string> = { src: str(d.src), alt: str(d.alt) };
  if (NUMBER.test(str(d.width).trim())) vals.width = str(d.width).trim();
  const imgArgs: Get = (k) => (k in vals ? { text: vals[k], value: vals[k] } as ArgValue : undefined);
  const tag = img(imgArgs);
  const link = text(get, 'link');
  return link ? `<a href="${attr(link)}" target="_parent" id="hs-link-${idName(inner)}" style="border-width:0px;border:0px;">${tag}</a>` : tag;
}

/** Modules whose output, without arguments, doesn't depend on the portal (the hubspot_module_* cases). */
const STATIC_MODULES = new Map<string, { type: string | null; html: (inner: string, email: boolean) => string }>([
  ['divider', { type: null, html: () => '\n'.repeat(8) + '<hr>' }],
  ['horizontal_spacer', { type: 'space', html: () => '<span class="hs-horizontal-spacer"></span>' }],
  ['cta', { type: 'cta', html: (inner, email) => moduleSpan(inner, 'cta', '', email) }],
  ['simple_menu', { type: 'simple_menu', html: (inner, email) => moduleSpan(inner, 'simple_menu', '<ul></ul>', email) }],
  ['video', { type: null, html: () => '\n  <div class="hs-video-placeholder">\n    <div class="hs-video-placeholder__inner">\n      <p class="hs-video-placeholder__title">No video selected</p>\n      <p class="hs-video-placeholder__description">Select a video type in the sidebar.</p>\n    </div>\n  </div>\n\n\n' }],
]);

/**
 * Other default modules a portal has (each rendered there): HubLocal shows a
 * placeholder in the module wrapper. The value says whether the wrapper has a
 * widget-type class.
 */
const HUBSPOT_OTHER_MODULES = new Map<string, boolean>([
  ['form', true], ['menu', true], ['social_sharing', true], ['google_search', true], ['blog_content', true], ['logo', true],
  ['follow_me', true], ['language_switcher', true], ['rss_listing', true], ['gallery', true], ['page_footer', true],
  ['button', false], ['icon', false], ['video_player', false], ['post_listing', false], ['search_input', false],
  ['payments', false], ['meetings', false], ['image_slider_gallery', false],
]);

/** The values export_to_template_context stores for a default module: its defaults with the tag's arguments over them. */
export function hubSpotModuleValues(path: string, get: Get, keys: Iterable<string>): Record<string, unknown> | null {
  const id = path.replace(/^@hubspot\//, '').replace(/\/+$/, '');
  if (!HUBSPOT_MODULES.has(id) && !STATIC_MODULES.has(id) && !HUBSPOT_OTHER_MODULES.has(id) && id !== 'raw_html') return null;
  const out: Record<string, unknown> = { ...(HUBSPOT_DEFAULTS[id] ?? {}) };
  for (const k of keys) {
    if (k === '__proto__' || k === 'path' || k === 'no_wrapper' || k === 'label' || k === 'export_to_template_context') continue;
    const a = get(k);
    if (a === undefined) continue;
    const v = literalOrText(a);
    out[k] = isObj(v) && isObj(out[k]) ? { ...(out[k] as object), ...v } : v;
  }
  out.path = path;
  out.type = 'module';
  return out;
}

const moduleDiv = (name: string, type: string | null, body: string, email = false) =>
  `<div id="hs_cos_wrapper_${name}" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module${type ? ` widget-type-${type}` : ''}" style="${email ? EMAIL_STYLE : ''}" data-hs-cos-general-type="widget" data-hs-cos-type="module">${body}</div>`;

/** Saved rich text being rendered, per render, so html that includes its own module isn't rendered inside itself. */
const renderingHtml = new WeakMap<Map<string, unknown>, Set<string>>();

/**
 * Rich text saved in the page editor, with any HubL in it rendered, as
 * Jinjava renders text that {{ }} prints (Renderer.renderNested: text that
 * fails is printed as it is, with a warning). A published page rendered the
 * {{ include_custom_fonts(...) }} calls HubSpot's editor writes there. Values
 * written in the template aren't touched (their quoted HubL was rendered
 * already), nor is text HubSpot leaves for send time (ctx.deferredText).
 */
export function savedHtml(ctx: RenderContext, a: ArgValue): ArgValue {
  if (!a.saved || !/\{[{%]/.test(a.text) || ctx.deferredText.has(a.text)) return a;
  let active = renderingHtml.get(ctx.extras);
  if (!active) renderingHtml.set(ctx.extras, active = new Set());
  if (active.has(a.text)) {
    ctx.warn('Saved rich text includes the module it belongs to, so HubLocal prints it there as it is instead of rendering it inside itself');
    return a;
  }
  active.add(a.text);
  try {
    const html = new Renderer(ctx).renderNested(a.text);
    return { text: html, value: html };
  } finally {
    active.delete(a.text);
  }
}

/** A getter whose saved html is rendered (savedHtml), once. */
function hublInHtml(ctx: RenderContext, get: Get): Get {
  let done: ArgValue | undefined;
  return (k) => {
    const a = get(k);
    if (k !== 'html' || !a) return a;
    return (done ??= savedHtml(ctx, a));
  };
}

/**
 * One of HubSpot's default modules, or null for a path it doesn't have.
 * noWrapper drops the module's div but keeps the widget's span, as on a portal.
 */
export function renderHubSpotModule(ctx: RenderContext, path: string, name: string, get: Get, noWrapper: boolean, line?: number, tag = 'module', keys: Iterable<string> = []): string | null {
  const id = path.replace(/^@hubspot\//, '').replace(/\/+$/, '');
  const inner = `${name}_`;
  const m = HUBSPOT_MODULES.get(id);
  const st = STATIC_MODULES.get(id);
  let type: string | null;
  let html: string;
  const email = isEmail(ctx);
  const given = [...new Set(keys)].filter((k) => !['path', 'no_wrapper', 'label', 'export_to_template_context'].includes(k));
  if (m) {
    // HubL in a rich text module's html is rendered, as Jinjava renders text
    // that {{ }} prints: a published page's saved rich text lost its
    // {{ include_custom_fonts(...) }} call this way.
    if (m.type === 'rich_text') get = hublInHtml(ctx, get);
    if (m.type === 'linked_image') {
      const direct = given.filter((k) => ['src', 'alt', 'width', 'height', 'target'].includes(k));
      if (direct.length) ctx.warn(`${tag} "${name}": @hubspot/${id} ignores ${direct.join(', ')}; HubSpot reads the image from img={"src": ..., "alt": ..., "width": ...}${direct.includes('target') ? ' and always opens links with target="_parent"' : ''}`, line);
    }
    type = m.type;
    html = (m.lead ?? '') + moduleSpan(inner, m.type, m.body(get, inner), email);
  } else if (st) {
    if (given.length) ctx.warn(`${tag} "${name}": HubLocal renders @hubspot/${id} with its default markup only, so ${given.join(', ')} ${given.length === 1 ? 'is' : 'are'} ignored; check this module on HubSpot`, line);
    type = st.type;
    html = st.html(inner, email);
  } else if (id === 'raw_html') {
    // A portal rendered it empty, even with a value (hubspot_module_raw_html).
    ctx.warn(`${tag} "${name}": HubSpot renders @hubspot/raw_html empty from a template; use {% raw_html %} or a custom module`, line);
    type = null;
    html = '';
  } else if (HUBSPOT_OTHER_MODULES.has(id)) {
    ctx.warn(`${tag} "${name}": HubLocal doesn't render @hubspot/${id} (HubSpot builds it from its own assets or portal data), so it shows a placeholder`, line);
    type = HUBSPOT_OTHER_MODULES.get(id) ? id : null;
    const ph = `<div class="hublocal-placeholder" data-module="@hubspot/${escapeHtml(id)}">${escapeHtml(`@hubspot/${id} "${name}"`)}</div>`;
    html = type ? moduleSpan(inner, id, ph, email) : ph;
  } else return null;
  return noWrapper ? html : moduleDiv(name, type, html, email);
}

/** Tags HubSpot renders from portal data or its own assets. */
const SERVER_TAGS = [
  'form', 'cta', 'icon', 'logo', 'google_search', 'social', 'follow_me',
  'email_simple_subscription', 'gallery', 'page_footer', 'post_filter', 'post_listing',
  'blog_subscribe', 'blog_comments', 'blog_social_sharing', 'language_switcher', 'password_prompt',
];

/**
 * A widget tag's arguments: a quoted name, then key=value pairs separated by
 * commas or spaces. An unquoted value ends at the next comma or space
 * (widget_image, widget_args_repeat_and_junk), and a later key replaces an
 * earlier one. Parsing stops at anything that isn't key=value, as on HubSpot,
 * with a warning. Values keep their quotes for argValue.
 */
export function splitWidgetArgs(raw: string): { name: string | null; map: Map<string, string>; rest: string } {
  const { name } = splitModuleArgs(raw);
  let i = 0;
  while (i < raw.length && /\s/.test(raw[i])) i++;
  if (name !== null) {
    const q = raw[i];
    for (i++; i < raw.length && raw[i] !== q; i++) if (raw[i] === '\\') i++;
    i++;
  }
  const map = new Map<string, string>();
  const re = /[\s,]*([A-Za-z_][\w-]*)\s*=\s*/y;
  while (i < raw.length) {
    re.lastIndex = i;
    const m = re.exec(raw);
    if (!m) return { name, map, rest: raw.slice(i).replace(/^[\s,]+/, '') };
    let j = re.lastIndex;
    const start = j;
    let depth = 0;
    for (; j < raw.length; j++) {
      const c = raw[j];
      if (c === '"' || c === "'") {
        for (j++; j < raw.length && raw[j] !== c; j++) if (raw[j] === '\\') j++;
        if (depth === 0) { j++; break; }
      } else if (c === '[' || c === '{') depth++;
      else if ((c === ']' || c === '}') && depth > 0) { if (--depth === 0) { j++; break; } }
      else if (depth === 0 && (c === ',' || /\s/.test(c))) break;
    }
    map.set(m[1], raw.slice(start, j));
    i = j;
  }
  return { name, map, rest: '' };
}

function args(call: TagCall) {
  const { name, map, rest } = splitWidgetArgs(call.raw ?? '');
  if (rest) call.ctx.warn(`${call.name}${name ? ` "${name}"` : ''}: "${rest.length > 40 ? rest.slice(0, 40) + '...' : rest}" isn't key=value, so HubSpot ignores it and every argument after it`, call.line);
  const cache = new Map<string, ArgValue>();
  // Values saved in the page editor win over the tag's (see page.ts).
  const saved = name ? storedWidget(call.ctx, name) : null;
  const get: Get = (k) => {
    if (saved && Object.hasOwn(saved, k) && !['no_wrapper', 'export_to_template_context', 'label'].includes(k)) {
      // Saved rich text has its HubL rendered, as for the @hubspot/rich_text module (savedHtml).
      if (k !== 'html') return storedArg(saved[k]);
      if (!cache.has(k)) cache.set(k, savedHtml(call.ctx, storedArg(saved[k])));
      return cache.get(k);
    }
    const raw = map.get(k);
    if (raw === undefined) return undefined;
    if (!cache.has(k)) cache.set(k, argValue(raw, call.ctx));
    return cache.get(k);
  };
  return { name: name ?? '', map, get };
}

const CONTENT_KEY: Record<string, string> = { rich_text: 'html', color: 'color', section_header: 'header', image: 'src', linked_image: 'src' };

function exportValues(ctx: RenderContext, type: string, name: string, map: Map<string, string>, get: Get): void {
  // content_editable_values names the widget's content argument: [value] for
  // a text widget, even with label or other arguments (widget_export_values,
  // widget_export_other_args). For other widgets it's assumed to be their own.
  const values: Record<string, unknown> = { content_editable_values: [CONTENT_KEY[type] ?? 'value'], parent_widget_container: null };
  for (const k of map.keys()) {
    if (k !== 'no_wrapper') values[k] = literalOrText(get(k)!);
  }
  let root = ctx.scope;
  while (root.parent) root = root.parent;
  const found = root.lookup('widget_data').value;
  const widgetData = typeof found === 'object' && found !== null && !Array.isArray(found) ? found as Record<string, unknown> : {};
  widgetData[name] = values;
  root.set('widget_data', widgetData);
}

export function registerWidgets(env: Environment): void {
  for (const [type, body] of Object.entries(WIDGETS)) {
    env.addTag(type, {
      hasBody: false,
      rawArgs: true,
      render(call) {
        const { name, map, get } = args(call);
        const flag = (k: string) => { const a = get(k); return a !== undefined && isTruthy(literalOrText(a)); };
        const inModule = namelessTagId(call.ctx);
        if (!name && inModule === null) call.ctx.warn(`${type}: the tag needs a name first, as in {% ${type} "my_${type}" ... %}`, call.line);
        if (flag('export_to_template_context')) { exportValues(call.ctx, type, name, map, get); return ''; }
        const id = tagId(call.ctx, name) ?? '';
        const html = body(get, id);
        return flag('no_wrapper') ? html : wrapper(id, type, html, call.ctx);
      },
    });
  }
  // {% widget_block rich_text "name" ... %}{% widget_attribute "html" %}...{% end_widget_attribute %}{% end_widget_block %}:
  // the widget tag, with values from widget_attribute blocks (widget_block_*).
  env.addTag('widget_block', {
    hasBody: true,
    rawArgs: true,
    render(call) {
      const m = /^\s*([A-Za-z_]\w*)([\s\S]*)$/.exec(call.raw ?? '');
      const type = m?.[1] ?? '';
      const body = Object.hasOwn(WIDGETS, type) ? WIDGETS[type] : undefined;
      if (type === 'video_player') {
        // Its values can come from widget_attribute blocks too; the tag's own win.
        const { name, map, get } = args({ ...call, name: 'widget_block video_player', raw: m![2] });
        const attrs = collectAttributes(call.ctx, () => { call.body(); });
        for (const k of attrs.keys()) {
          if (map.has(k)) call.ctx.warn(`widget_block video_player "${name}": the tag sets ${k}, so HubSpot ignores {% widget_attribute "${k}" %}`, call.line);
        }
        const all: Get = (k) => get(k) ?? (attrs.has(k) ? { text: attrs.get(k)!, value: parseLiteral(attrs.get(k)!) } : undefined);
        return videoPlayer(call.ctx, `widget_block video_player${name ? ` "${name}"` : ''}`, all, call.line);
      }
      // A server-rendered type (form, cta, ...) gets the same placeholder as its tag (widget_block_form).
      const server = !body && SERVER_TAGS.includes(type);
      if (!body && !server) {
        call.ctx.warn(`widget_block: "${type}" isn't a widget type HubLocal knows; write it as {% widget_block rich_text "name" %}`, call.line);
        return '';
      }
      const { name, map, get } = args({ ...call, name: `widget_block ${type}`, raw: m![2] });
      const attrs = collectAttributes(call.ctx, () => { call.body(); });
      // The tag's own arguments win over widget_attribute (widget_block_tag_wins).
      for (const k of attrs.keys()) {
        if (map.has(k)) call.ctx.warn(`widget_block ${type} "${name}": the tag sets ${k}, so HubSpot ignores {% widget_attribute "${k}" %}`, call.line);
      }
      const all: Get = (k) => get(k) ?? (attrs.has(k) ? { text: attrs.get(k)!, value: attrs.get(k)! } : undefined);
      const keys = new Map([...[...attrs.keys()].map((k) => [k, attrs.get(k)!] as [string, string]), ...map]);
      const flag = (k: string) => { const v = all(k); return v !== undefined && isTruthy(literalOrText(v)); };
      const inModule = namelessTagId(call.ctx);
      if (!name && inModule === null) call.ctx.warn(`widget_block ${type}: the tag needs a name, as in {% widget_block ${type} "my_${type}" %}`, call.line);
      const id = tagId(call.ctx, name) ?? '';
      // export_to_template_context and no_wrapper work as on the tag (widget_block_export, _no_wrapper).
      if (flag('export_to_template_context')) { exportValues(call.ctx, type, name, keys, all); return ''; }
      if (server) {
        call.ctx.warn(`widget_block ${type}${name ? ` "${name}"` : ''}: HubSpot renders this from portal data, so HubLocal shows a placeholder`, call.line);
        return wrapper(id, type, `<div class="hublocal-placeholder" data-tag="${type}">${escapeHtml(`${type}${name ? ` "${name}"` : ''}`)}</div>`, call.ctx);
      }
      const html = body!(all, id);
      return flag('no_wrapper') ? html : wrapper(id, type, html, call.ctx);
    },
  });
  env.addTag('widget_attribute', {
    hasBody: true,
    render(call) {
      const field = toStr(call.args[0] ?? '');
      if (!field) call.ctx.warn('widget_attribute needs a field name, as in {% widget_attribute "html" %}', call.line);
      else if (!setAttribute(call.ctx, field, call.body())) call.ctx.warn('widget_attribute only works inside a widget_block or module_block; HubSpot renders nothing for it here', call.line);
      return '';
    },
  });
  // {% inline_rich_text field="text_after_form" value="{{ module.text_after_form }}" %}:
  // a module's rich text field, editable in place in the page editor. A
  // published page printed the value as given inside a <div> wrapper that
  // names the field; inside a module the id is the module's name and "_",
  // as for any tag with no name (namelessTagId).
  env.addTag('inline_rich_text', {
    hasBody: false,
    rawArgs: true,
    render(call) {
      const { name, get } = args(call);
      const field = text(get, 'field');
      if (!field) call.ctx.warn('inline_rich_text needs the field it edits, as in {% inline_rich_text field="text" value="{{ module.text }}" %}', call.line);
      if (get('value') === undefined) call.ctx.warn(`inline_rich_text${field ? ` "${field}"` : ''} has no value, so it prints an empty wrapper; give it value="{{ module.${field || 'text'} }}"`, call.line);
      const id = idName(tagId(call.ctx, name) ?? '');
      return `<div id="hs_cos_wrapper_${id}" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_inline_rich_text" style="${wrapperStyle(call.ctx)}" data-hs-cos-general-type="widget" data-hs-cos-type="inline_rich_text" data-hs-cos-field="${attr(field)}">${text(get, 'value')}</div>`;
    },
  });
  // cta(guid) renders a CTA from portal data; a template preview gives "" for
  // an unknown guid or none (hs_cta_missing, hs_cta_no_args).
  env.addGlobal('cta', function (this: RenderContext, ...all: unknown[]) {
    const { args, kwargs } = splitKwargs(all);
    // Keyword arguments count by position in HubL.
    const guid = args[0] ?? Object.values(kwargs)[0];
    this.warn(`cta(${guid === undefined || guid === null ? '' : `"${toStr(guid)}"`}): HubSpot fills CTAs from portal data, which HubLocal doesn't have, so it renders nothing`);
    return '';
  });
  for (const type of SERVER_TAGS) {
    env.addTag(type, {
      hasBody: false,
      rawArgs: true,
      render(call) {
        const { name } = args(call);
        call.ctx.warn(`${type}${name ? ` "${name}"` : ''}: HubSpot renders this tag from portal data, so HubLocal shows a placeholder`, call.line);
        // Without a name, inside a module the wrapper takes the module's name (namelessTagId).
        const id = tagId(call.ctx, name) ?? '';
        return wrapper(id, type, `<div class="hublocal-placeholder" data-tag="${type}">${escapeHtml(`${type}${name ? ` "${name}"` : ''}`)}</div>`, call.ctx);
      },
    });
  }
}
