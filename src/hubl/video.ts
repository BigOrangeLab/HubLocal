// SPDX-License-Identifier: GPL-3.0-or-later
// {% video_player %}: HubSpot's video embed, as a portal renders it
// (oracle/hubspot-cases.json, video_player_*; rendered on a portal with
// real videos). The player itself loads from HubSpot, so a local page plays
// the video when it has the portal's id.

import type { Environment, RenderContext, TagCall } from '../core/environment.ts';
import { escapeHtml, isTruthy, toStr, isUndefined } from '../core/runtime.ts';
import { argValue, literalOrText, moduleParams, splitModuleArgs, type ArgValue } from './modules.ts';
import { storedArg, storedWidget } from './page.ts';
import { addAsset, moduleNumber } from './assets.ts';
import type { SiteConfig } from './site.ts';

/** A hublet's name, such as na1, na2 or eu1. */
export const HUBLET = /^[a-z]{2,4}\d{1,2}$/;

/** Flags, in the order HubSpot writes them into the player URL and the data attributes. */
const FLAGS = ['autoplay', 'loop', 'muted', 'hidden_controls'] as const;

const attr = (s: string) => escapeHtml(s);

/** A stand-in for HubSpot's per-embed UUID, stable from render to render. */
function embedId(playerId: string, n: number): string {
  const h = (s: string) => moduleNumber(s).toString(16).padStart(8, '0');
  const a = h(`${playerId}:${n}`), b = h(`${n}:${playerId}`), c = h(`v${playerId}${n}`), d = h(`${n}v`);
  return `${a}-${b.slice(0, 4)}-4${b.slice(5, 8)}-8${c.slice(1, 4)}-${c.slice(4)}${d}`;
}

/** The portal's settings for each environment: the player host and the portal id. */
const SETTINGS = new WeakMap<Environment, { host: string; portal: string }>();

function renderVideoPlayer(call: TagCall): string {
  const { ctx } = call;
  const { name, params } = splitModuleArgs(call.raw ?? '');
  const tag = `video_player${name ? ` "${name}"` : ''}`;
  const args = moduleParams(ctx, tag, params, call.line);
  // Values saved in the page editor win over the tag's (see page.ts).
  const saved = name ? storedWidget(ctx, name) : null;
  const cache = new Map<string, ArgValue>();
  const get = (k: string): ArgValue | undefined => {
    // A field the editor left empty (null) doesn't count.
    if (saved && Object.hasOwn(saved, k) && saved[k] != null) return storedArg(saved[k]);
    if (!args.has(k)) return undefined;
    if (!cache.has(k)) cache.set(k, argValue(args.get(k)!, ctx));
    return cache.get(k);
  };
  return videoPlayer(ctx, tag, get, call.line);
}

/**
 * The embed for a video_player tag, or a widget_block of that type, whose
 * arguments `get` returns (undefined for one not given).
 */
export function videoPlayer(ctx: RenderContext, tag: string, get: (k: string) => ArgValue | undefined, line?: number): string {
  const { host, portal } = SETTINGS.get(ctx.env) ?? { host: 'play.hubspotvideo.com', portal: '0' };
  const has = (k: string) => get(k) !== undefined;
  const flag = (k: string) => isTruthy(literalOrText(get(k)!));

  // Without a numeric player_id HubSpot renders nothing (video_player_text_id, _empty_id, _none).
  const playerId = get('player_id')?.text.trim() ?? '';
  if (!/^\d+$/.test(playerId)) {
    ctx.warn(`${tag}: ${has('player_id') ? `player_id "${playerId}" isn't a video's numeric id` : 'no player_id'}, so HubSpot renders nothing. Give the id from the video's embed code, quoted (player_id="123456789")`, line);
    return '';
  }

  if (!/^[1-9]\d*$/.test(portal)) ctx.warn(`${tag}: the player URL needs the portal's id; set portalId in the site config, or the video won't load`, line);

  const query: string[] = [];
  for (const k of FLAGS) if (has(k) && flag(k)) query.push(`${k}=true`);
  // conversion_asset {"type": "CTA", "id": "x", "position": "PRE"} becomes ca=CTA_x_PRE__ (video_player_ca_*).
  const ca = get('conversion_asset')?.value;
  if (ca !== null && typeof ca === 'object' && !Array.isArray(ca)) {
    const part = (k: string) => { const v = (ca as Record<string, unknown>)[k]; return v === null || v === undefined ? '' : toStr(v); };
    const value = `${part('type')}_${part('id')}_${part('position')}__`;
    // Other characters go in as written (&, #, ?, /, é: video_player_ca_*), but whitespace empties it (video_player_ca_space).
    if (/\s/.test(value)) ctx.warn(`${tag}: HubSpot empties the conversion asset (ca=) when its type, id or position has whitespace in it, so it won't show; with &, #, ? or / as well, HubSpot drops the whole player`, line);
    query.push(`ca=${/\s/.test(value) ? '' : value}`);
  }
  const src = `https://${host}/v/${portal}/id/${playerId}${query.length ? `?${query.join('&')}` : ''}`;

  const data = [`data-hsv-id="${attr(playerId)}"`];
  for (const k of ['width', 'height']) if (has(k)) data.push(`data-hsv-${k}="${attr(get(k)!.text)}"`);
  for (const k of [...FLAGS, 'full_width']) if (has(k)) data.push(`data-hsv-${k.replace('_', '-')}="${flag(k)}"`);

  // full_width drops the max-width; a width sets it, in px when it's a bare number (video_player_size).
  const width = has('width') ? get('width')!.text.trim() : '';
  const maxWidth = has('full_width') && flag('full_width') ? '' : `max-width: ${width === '' ? '100%' : /^\d+(\.\d+)?$/.test(width) ? `${width}px` : width}; `;

  // The page's footer gets HubSpot's loader once, which starts the players.
  const content = ctx.resolve('content') as Record<string, unknown> | undefined;
  const pageId = content && !isUndefined(content) && content.id != null ? toStr(content.id) : '';
  addAsset(ctx, 'footer', `<!-- HubSpot Video embed loader -->\n<script async data-hs-portal-id="${attr(portal)}" data-hs-ignore="true" data-cookieconsent="ignore" data-hs-page-id="${attr(pageId)}" src="https://static.hsappstatic.net/video-embed/ex/loader.js"></script>`, 'hsv-loader');

  const n = ((ctx.extras.get('video-player-count') as number | undefined) ?? 0) + 1;
  ctx.extras.set('video-player-count', n);
  // The aspect ratio comes from the video, which is portal data; 16:9 is what HubSpot's own videos had.
  return `<div class="hs-video-widget" data-hsv-embed-id="${embedId(playerId, n)}">
  <div class="hs-video-container" style="${attr(maxWidth)}margin: 0 auto;">
    <div class="hs-video-wrapper" style="position: relative; height: 0; padding-bottom: 56.25%">
      <iframe data-hsv-src="${attr(src)}" referrerpolicy="origin" sandbox="allow-forms allow-scripts allow-same-origin allow-popups" allow="autoplay; fullscreen;" style="position: absolute !important; width: 100% !important; height: 100% !important; left: 0; top: 0; border: 0 none; pointer-events: initial" title="HubSpot Video" loading="lazy" ${data.join(' ')}></iframe>
    </div>
  </div>
</div>`;
}

export function registerVideoPlayer(env: Environment, site: SiteConfig = {}): void {
  // na1 portals use play.hubspotvideo.com, others play-<hublet> (video_player_basic, on an na2 portal).
  const given = typeof site.hublet === 'string' ? site.hublet.trim().toLowerCase() : '';
  const hublet = HUBLET.test(given) ? given : 'na1';
  const host = hublet === 'na1' ? 'play.hubspotvideo.com' : `play-${hublet}.hubspotvideo.com`;
  SETTINGS.set(env, { host, portal: String(site.portalId ?? 0) });
  env.addTag('video_player', { hasBody: false, rawArgs: true, render: renderVideoPlayer });
}
