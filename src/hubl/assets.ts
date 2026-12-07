// SPDX-License-Identifier: GPL-3.0-or-later
//
// Page assets: require_css / require_js (functions and block tags), require_head, module.css
// and module.js, and the standard_header_includes / standard_footer_includes
// variables that print them. The markup follows what a HubSpot template
// preview produced. HubSpot's own meta tags, tracking and helper scripts in
// those variables are left out: they're specific to the portal.

import type { Environment, RenderContext } from '../core/environment.ts';
import { isDict, isTruthy, splitKwargs, toStr, SafeString } from '../core/runtime.ts';
import { editorStyles } from './editor-styles.ts';
import { currentPage } from './page.ts';

/**
 * Where an asset goes: require_head blocks, the template's CSS, the modules'
 * CSS, the header's scripts, or the footer.
 */
type Slot = 'meta' | 'css' | 'module-css' | 'head' | 'footer';

/**
 * The extras key set while a module's module.html renders (modules.ts sets
 * it). Here it tells a module's require_css from the template's.
 */
export const CURRENT_MODULE = 'current-module';

/**
 * CSS required while a module renders goes with the modules' CSS, after the
 * template's. A published page linked the stylesheet its layout required at
 * the end of the body first, ahead of every module's CSS, and a module's own
 * {% require_css %} block right after that module's CSS.
 */
const cssSlot = (ctx: RenderContext): Slot => (ctx.extras.has(CURRENT_MODULE) ? 'module-css' : 'css');
interface Asset { slot: Slot; html: string }
interface Assets { list: Asset[]; seen: Map<string, Asset> }

// Placeholders for the include variables. They're replaced once the page is
// rendered, because the head comes before the modules that add assets. They
// are made of Unicode noncharacters (U+FDD0 to U+FDEF, reserved for internal
// use, so never real content), which filters such as |replace and |upper
// (used on HubSpot to strip its own scripts) leave whole.
const HEADER = '﷐﷠﷡﷓';
const FOOTER = '﷐﷢﷣﷓';

/** One noncharacter, as it is, after |escapejs or |escapejson, after |urlencode, or both or twice. */
const NC = (hex: string) => String.raw`(?:[\u${hex}]|\\u${hex}|%5cu${hex}|%ef%b7%${utf8Tail(hex)}|%25ef%25b7%25${utf8Tail(hex)})`;
/** The last UTF-8 byte of U+FDxx, as hex (U+FDD0 is EF B7 90). */
function utf8Tail(hex: string): string {
  return (0x80 | (parseInt(hex, 16) & 0x3f)).toString(16);
}
/**
 * A whole marker, raw or escaped. HubSpot fills in the assets after the page
 * renders too, so they come out unescaped even when the variable went through
 * a filter. (In a portal preview with |escapejs on the footer include,
 * HubSpot's analytics code was escaped and the required script wasn't. Not
 * kept as an oracle case: the includes hold portal-specific data.)
 */
const MARKER = new RegExp(`${NC('FDD0')}(?:(${NC('FDE0')}${NC('FDE1')})|${NC('FDE2')}${NC('FDE3')})${NC('FDD3')}`, 'gi');
/** Any of a marker's noncharacters, escaped (not raw). */
const ESC = (hexes: string) => String.raw`(?:\\u${hexes}|%5cu${hexes}|%ef%b7%XX|%25ef%25b7%25XX)`;
const DELIM = ESC('fdd[03]').replaceAll('XX', '9[03]');
const MID = ESC('fde[0-3]').replaceAll('XX', 'a[0-3]');
/**
 * What a filter that cut a marker up leaves of it: any raw noncharacter, or an
 * escaped run with one of the middle characters (U+FDE0 to U+FDE3, which real
 * text never has), together with the partial escapes a cut left at either end
 * of it. Escaped text without a middle character, such as the regex
 * /[﷐-﷯]/, is real text and left alone; so is a cut that left only
 * part of the opening character.
 */
const HEAD_CUT = String.raw`(?:\\?u?f?d?e?[0-3]|%?b?7?%?a?[0-3])`;
// Before a closing character alone, a front cut must still show "fde0".."fde3" (or "b7%a0".."b7%a3").
const HEAD_CUT_E = String.raw`(?:\\?u?fde[0-3]|%?b7%a[0-3])`;
const CLOSE = String.raw`(?:\\ufdd3|%5cufdd3|%ef%b7%93|%25ef%25b7%2593)`;
const TAIL_CUT = String.raw`(?:\\(?:u(?:f(?:d(?:[de])?)?)?)?|%(?:5(?:c(?:u(?:f(?:d(?:[de])?)?)?)?)?|e(?:f(?:%(?:b(?:7(?:%[9a]?)?)?)?)?)?)?)?`;
// What's left of an opening character cut from the front, kept only when a middle character follows.
const OPEN_CUT = String.raw`(?:\\?u?f?d?d?0?|%?e?f?%?b?7?%?9?0?|%?5?c?u?f?d?d?0?)`;
const LEFTOVER = new RegExp(String.raw`[﷐-﷯]|(?:${DELIM}|${OPEN_CUT})?(?:${MID}|${HEAD_CUT}(?=${MID})|${HEAD_CUT_E}(?=${CLOSE}))${MID}*${DELIM}?${TAIL_CUT}|${DELIM}(?:\\ufde|%5cufde|%ef%b7%a)(?![0-9a-f])`, 'gi');

function assets(ctx: RenderContext): Assets {
  let a = ctx.extras.get('assets') as Assets | undefined;
  if (!a) {
    a = { list: [], seen: new Map() };
    ctx.extras.set('assets', a);
  }
  return a;
}

/**
 * Add an asset to the page. With a key, a second asset with the same key is
 * dropped, and the first one's options win (HubSpot loads a URL once). CSS a
 * module required first and the template requires too moves to the
 * template's CSS, where the template required it (not checked on a portal).
 */
export function addAsset(ctx: RenderContext, slot: Slot, html: string, key?: string): void {
  const a = assets(ctx);
  const asset = { slot, html };
  if (key !== undefined) {
    const first = a.seen.get(key);
    if (first) {
      if (slot === 'css' && first.slot === 'module-css') {
        first.slot = 'css';
        a.list.splice(a.list.indexOf(first), 1);
        a.list.push(first);
      }
      return;
    }
    a.seen.set(key, asset);
  }
  a.list.push(asset);
}

const attr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** A short stable number for a module's script variable (HubSpot uses the module's id). */
export function moduleNumber(path: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < path.length; i++) h = Math.imul(h ^ path.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/** module.css, inlined as HubSpot's preview does. */
export function moduleCss(css: string): string {
  return `<style>\n${css.endsWith('\n') ? css : css + '\n'}</style>`;
}

/** module.js, in its own function scope, as HubSpot wraps it. */
export function moduleJs(js: string, path: string): string {
  const body = js.split('\n').map((l) => (l ? '    ' + l : l)).join('\n');
  return `<script>\n  var module_${moduleNumber(path)} = (function() {\n${body}\n  })();\n</script>`;
}

/** position="head", in any case ("HEAD" too, as on HubSpot). */
const isHead = (v: unknown) => toStr(v ?? '').toLowerCase() === 'head';

function options(v: unknown): Record<string, unknown> {
  return isDict(v) ? (v as Record<string, unknown>) : {};
}

export function registerAssets(env: Environment): void {
  // HubSpot gives a CDN URL (with .min for CSS and JS). Locally, a file's path
  // from --root, ready for a local server. What isn't a file in the theme gives
  // "", as on HubSpot (au_bare).
  env.addGlobal('get_asset_url', function (this: RenderContext, ...raw: unknown[]) {
    const { args } = splitKwargs(raw);
    const path = toStr(args[0] ?? '');
    if (!path) {
      this.warn('get_asset_url needs a path, such as get_asset_url("../css/main.css")');
      return '';
    }
    if (/^([a-z][a-z0-9+.-]*:)?\/\//i.test(path)) {
      this.warn(`get_asset_url("${path}"): HubSpot returns "" for a URL; it only takes paths to files in the design manager. Use the URL directly`);
      return '';
    }
    const r = this.env.loader?.resolve(path, this.template);
    if (!r) {
      this.warn(`get_asset_url("${path}"): no such file, so HubSpot returns "". Bare paths start at the root; use "./" for a path relative to this template`);
      return '';
    }
    return '/' + r.name;
  });

  env.addGlobal('require_css', function (this: RenderContext, ...raw: unknown[]) {
    const { args, kwargs } = splitKwargs(raw);
    const url = toStr(args[0] ?? '');
    if (!url) {
      this.warn('require_css needs a URL, as in require_css(get_asset_url("../css/main.css"))');
      return '';
    }
    const o = { ...options(args[1]), ...kwargs };
    const u = attr(url);
    const html = isTruthy(o.async)
      ? `<link class="hs-async-css" rel="preload" href="${u}" as="style" onload="this.onload=null;this.rel='stylesheet'">\n<noscript><link rel="stylesheet" href="${u}"></noscript>`
      : `<link rel="stylesheet" href="${u}">`;
    addAsset(this, cssSlot(this), html, `css:${url}`);
    return '';
  });

  env.addGlobal('require_js', function (this: RenderContext, ...raw: unknown[]) {
    const { args, kwargs } = splitKwargs(raw);
    const url = toStr(args[0] ?? '');
    if (!url) {
      this.warn('require_js needs a URL, as in require_js(get_asset_url("../js/main.js"))');
      return '';
    }
    // The second argument is a position ("head" or "footer") or a dict of options.
    const o = { ...(typeof args[1] === 'string' || args[1] instanceof SafeString ? { position: toStr(args[1]) } : options(args[1])), ...kwargs };
    const flags = `${isTruthy(o.async) ? 'async ' : ''}${isTruthy(o.defer) ? 'defer ' : ''}`;
    addAsset(this, isHead(o.position) ? 'head' : 'footer', `<script ${flags}src="${attr(url)}"></script>`, `js:${url}`);
    return '';
  });

  // {% require_css %}<style>...</style>{% end_require_css %}: the body goes in the head as is.
  env.addTag('require_css', {
    hasBody: true,
    render(call) {
      // The same body twice is added once (checked on a portal preview).
      const body = call.body();
      addAsset(call.ctx, cssSlot(call.ctx), body, `css-block:${body}`);
      return '';
    },
  });
  // {% require_head %}<meta ...>{% end_require_head %}: the body goes in the head
  // as is, before the CSS. A published page showed it ahead of HubSpot's own
  // styles and every stylesheet; nothing was left where the tag was.
  env.addTag('require_head', {
    hasBody: true,
    render(call) {
      // Treated like a {% require_css %} block: the same body twice is added once (not checked on a portal).
      const body = call.body();
      addAsset(call.ctx, 'meta', body, `head-block:${body}`);
      return '';
    },
  });
  // {% require_js position="head" %}<script>...</script>{% end_require_js %}: the footer by default.
  env.addTag('require_js', {
    hasBody: true,
    render(call) {
      const body = call.body();
      const slot = isHead(call.kwargs.position) ? 'head' : 'footer';
      addAsset(call.ctx, slot, body, `js-block:${slot}:${body}`);
      return '';
    },
  });

  env.addGlobal('standard_header_includes', new SafeString(HEADER));
  env.addGlobal('standard_footer_includes', new SafeString(FOOTER));
  env.addFinisher((output, ctx) => {
    if (!new RegExp(LEFTOVER.source, 'i').test(output)) return output;
    const list = (ctx.extras.get('assets') as Assets | undefined)?.list ?? [];
    const pick = (...slots: Slot[]) => slots.flatMap((s) => list.filter((x) => x.slot === s).map((x) => x.html)).join('\n');
    // Styles saved in the page editor go after all the stylesheets (the template's, then the modules') and before the
    // head scripts, as on a published page (see editor-styles.ts).
    const saved = editorStyles(currentPage(ctx)?.layoutSections, (m) => ctx.warn(m));
    const editor = saved ? `<!-- Editor Styles -->\n<style id="hs_editor_style" type="text/css">${saved}</style>` : '';
    const head = [pick('meta', 'css', 'module-css'), editor, pick('head')].filter(Boolean).join('\n');
    const foot = pick('footer');
    const done = output.replace(MARKER, (_m, header: string | undefined) => (header ? head : foot));
    if (!new RegExp(LEFTOVER.source, 'i').test(done)) return done;
    ctx.warn('standard_header_includes or standard_footer_includes was cut up by a filter (|truncate, a slice, ...) before it was printed. HubLocal fills them in after the page renders, so it can only do that when they are printed whole; their assets are left out');
    return done.replace(LEFTOVER, '');
  });
}
