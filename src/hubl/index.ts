// SPDX-License-Identifier: GPL-3.0-or-later
//
// The HubL layer: HubSpot-specific functions, variables and tags on top of
// the core engine. Build an environment with createHublEnvironment().

import { Environment, type EnvironmentOptions } from '../core/environment.ts';
import { FileSystemLoader } from '../core/loader.ts';
import type { Providers } from '../providers/types.ts';
import { registerHubDb } from './hubdb.ts';
import { registerModules } from './modules.ts';
import { registerGlobalPartial } from './global-partial.ts';
import { registerAssets } from './assets.ts';
import { registerDnd } from './dnd.ts';
import { registerCrm } from './crm.ts';
import { registerContent } from './content.ts';
import { registerFunctions } from './functions.ts';
import { registerTheme } from './theme.ts';
import { registerSite, type SiteConfig } from './site.ts';
import { registerMenus } from './menus.ts';
import { registerFormatting } from './formatting.ts';
import { registerDynamicPage } from './dynamic-pages.ts';
import { registerPageHelpers } from './page-helpers.ts';
import { registerSanitize } from './sanitize.ts';
import { registerGeo } from './geo.ts';
import { registerWidgets } from './widgets.ts';
import { registerTranslations } from './translations.ts';
import { registerEmail } from './email.ts';
import { createBlog } from './blog.ts';

export interface HublEnvironmentOptions extends EnvironmentOptions {
  /** Theme / design-manager root. Used to build a FileSystemLoader when no loader is given. */
  root?: string;
  providers?: Providers;
  /** The portal's time zone (an IANA id such as "America/New_York"), for CRM dates. Default "UTC". */
  timeZone?: string;
  /** Theme settings (as set in HubSpot's theme editor), laid over the defaults in the theme's fields.json for `theme`. */
  themeSettings?: Record<string, unknown>;
  /** Site and page values (portal id, domain, content, request, ...); see docs/site.md. */
  site?: SiteConfig;
}

export function createHublEnvironment(opts: HublEnvironmentOptions = {}): Environment {
  const loader = opts.loader ?? (opts.root ? new FileSystemLoader(opts.root) : undefined);
  const env = new Environment({ ...opts, loader });
  env.addGlobal('locale', javaLocale(opts.locale ?? 'en-US'));
  // HubSpot knows {% flip %}...{% endflip %} but renders nothing for it in a
  // template preview (checked on a portal); open-source Jinjava doesn't know it.
  env.addTag('flip', {
    hasBody: true,
    render(call) {
      call.ctx.warn('{% flip %} renders nothing on HubSpot, so its content is dropped');
      return '';
    },
  });
  registerHubDb(env, opts.providers?.hubdb);
  registerDynamicPage(env, opts.providers?.hubdb, opts.site?.dynamicPage);
  registerCrm(env, opts.providers?.crm, { timeZone: opts.timeZone });
  registerContent(env, opts.providers?.content, opts.site);
  registerModules(env);
  registerGlobalPartial(env);
  registerFunctions(env, { timeZone: opts.timeZone });
  registerFormatting(env, { timeZone: opts.timeZone });
  registerPageHelpers(env);
  registerSanitize(env);
  registerGeo(env);
  registerWidgets(env);
  registerTranslations(env);
  registerTheme(env, { themeSettings: opts.themeSettings });
  const site = opts.site?.blogPage && !opts.site.pageType ? { ...opts.site, pageType: 'blog' } : opts.site;
  const blog = createBlog({ provider: opts.providers?.blog, page: site?.blogPage, urls: { scheme: site?.scheme ?? 'https', domain: site?.domain ?? 'localhost', timeZone: opts.timeZone } });
  registerSite(env, site, { locale: opts.locale, pageContent: blog.content });
  registerEmail(env, site);
  // After registerSite, whose is_listing_view and group it replaces on a blog page.
  blog.register(env);
  registerMenus(env, opts.site?.menus, { domain: opts.site?.domain });
  registerAssets(env);
  registerDnd(env);
  return env;
}

/** HubL's `locale` variable prints like a Java Locale: "en_US", "sr_ME". */
function javaLocale(tag: string): string {
  try {
    const l = new Intl.Locale(tag.replace(/_/g, '-'));
    return l.region ? `${l.language}_${l.region}` : l.language;
  } catch {
    return tag;
  }
}

export { registerHubDb, registerModules, registerAssets, registerDnd, registerTheme, registerSite, registerMenus };
export type { SiteConfig };
export type { BlogPageConfig } from './blog.ts';
export type { MenuConfig, MenuItemConfig } from './menus.ts';
