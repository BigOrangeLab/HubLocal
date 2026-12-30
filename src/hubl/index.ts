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
import { registerTemplateAnnotations } from './annotations.ts';
import { registerAssets } from './assets.ts';
import { registerImages } from './images.ts';
import { registerHtmlNormalize } from './html-normalize.ts';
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
import { registerVideoPlayer } from './video.ts';
import { registerTranslations } from './translations.ts';
import { registerEmail } from './email.ts';
import { registerPage, pageSiteConfig, type PageRecord } from './page.ts';
import { createBlog } from './blog.ts';

export interface HublEnvironmentOptions extends EnvironmentOptions {
  /** Theme / design-manager root. Used to build a FileSystemLoader when no loader is given. */
  root?: string;
  providers?: Providers;
  /** The portal's time zone (an IANA id such as "America/New_York"), for CRM dates, local_dt and year. Default "UTC". */
  timeZone?: string;
  /** Theme settings (as set in HubSpot's theme editor), laid over the defaults in the theme's fields.json for `theme`. */
  themeSettings?: Record<string, unknown>;
  /** Site and page values (portal id, domain, content, request, ...); see docs/site.md. */
  site?: SiteConfig;
  /**
   * A page pulled from HubSpot (a CMS v3 pages API record): render with the
   * values saved in its editor, and its name, title, URL, ... as the page
   * variables. See docs/content.md.
   */
  page?: PageRecord;
  /**
   * Write the finished page out as a published HubSpot page has it: parsed
   * as HTML and written again, as jsoup does (see html-normalize.ts). Off by
   * default, as in a template preview; `hublocal render` and `serve` turn it
   * on (unless --raw-html).
   */
  normalizeHtml?: boolean;
}

export function createHublEnvironment(options: HublEnvironmentOptions = {}): Environment {
  const opts = options.page ? { ...options, site: pageSiteConfig(options.page, options.site) } : options;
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
  registerTemplateAnnotations(env);
  registerGlobalPartial(env);
  registerFunctions(env, { timeZone: opts.timeZone });
  registerFormatting(env, { timeZone: opts.timeZone });
  registerPageHelpers(env);
  registerSanitize(env);
  registerGeo(env);
  registerWidgets(env);
  registerVideoPlayer(env, opts.site);
  registerTranslations(env);
  registerTheme(env, { themeSettings: opts.themeSettings });
  const site = opts.site?.blogPage && !opts.site.pageType ? { ...opts.site, pageType: 'blog' } : opts.site;
  const blog = createBlog({ provider: opts.providers?.blog, page: site?.blogPage, urls: { scheme: site?.scheme ?? 'https', domain: site?.domain ?? 'localhost', timeZone: opts.timeZone, locale: opts.locale, portalId: site?.portalId } });
  registerSite(env, site, { locale: opts.locale, pageContent: blog.content });
  registerEmail(env, site);
  // After registerSite, whose is_listing_view and group it replaces on a blog page.
  blog.register(env);
  registerMenus(env, opts.site?.menus, { domain: opts.site?.domain });
  registerAssets(env);
  registerImages(env, opts.site);
  // Last, after the other finishers have filled in the page. Emails aren't published pages.
  if (opts.normalizeHtml && opts.site?.pageType !== 'email') registerHtmlNormalize(env);
  registerDnd(env);
  registerPage(env, opts.page);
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
export { findPage, pageTemplate, pageHubDbTable, pageSiteConfig } from './page.ts';
export type { PageRecord, FoundPage } from './page.ts';
export type { BlogPageConfig } from './blog.ts';
export type { MenuConfig, MenuItemConfig } from './menus.ts';
