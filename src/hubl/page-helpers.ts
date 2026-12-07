// SPDX-License-Identifier: GPL-3.0-or-later
//
// Small HubL functions for things HubSpot fills in on a live page, with the
// values a template preview gives (checked on a portal: helper_* cases):
//   personalization_token(token, default)   a contact value, the default, or the token in capitals
//   require_personalization_properties(...) renders nothing
//   flag_content_for_access_check(id)       hs-member-content-access="id"
//   include_default_custom_css(...)         "" (the portal's default stylesheet)
//   include_custom_fonts({...})             "" (HubSpot adds @font-face rules to the head)
//   module_asset_url(name)                  (missing asset 'name')

import type { Environment, RenderContext } from '../core/environment.ts';
import { ExpressionAbort } from '../core/errors.ts';
import { dictKeys, isDict, isUndefined, splitKwargs, toStr } from '../core/runtime.ts';
import { TokenDict } from './email.ts';

/** Fonts include_custom_fonts has warned about, per render (keyed by the render's extras, so they stay clean). */
const fontWarnings = new WeakMap<Map<string, unknown>, Set<string>>();

/** Keyword arguments count as the next values, in order. */
function inOrder(all: unknown[]): unknown[] {
  const { args, kwargs } = splitKwargs(all);
  return [...args, ...Object.values(kwargs)];
}

const given = (v: unknown) => v !== null && !isUndefined(v);

const TOKEN_TYPES = ['contact', 'company', 'owner', 'deal', 'ticket'];

function ownValue(obj: unknown, key: string): unknown {
  return obj !== null && typeof obj === 'object' && Object.hasOwn(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

/** A contact property from the `contact` variable, then request.contact. */
function contactValue(ctx: RenderContext, prop: string): string | undefined {
  for (const contact of [ctx.resolve('contact'), ownValue(ctx.resolve('request'), 'contact')]) {
    // An email's contact dict prints tokens for missing values; only its real values count.
    const v = contact instanceof TokenDict ? contact.real(prop) : ownValue(contact, prop);
    if (given(v) && toStr(v) !== '') return toStr(v);
  }
  return undefined;
}

export function registerPageHelpers(env: Environment): void {
  // On HubSpot (with no contact, as in a preview), the object type is
  // case-sensitive. Lower-case contact, company and owner tokens give the
  // default, or the token in capitals with none; lower-case deal and ticket
  // tokens print as {{deal.amount}}. A known type in other case (DEAL.amount,
  // Contact.firstname) gives the default, or "" with none. Unknown types and
  // malformed tokens give "", even with a default. The result is a string.
  // Locally, a contact token reads the `contact` variable, then
  // request.contact, when the site sets one.
  env.addGlobal('personalization_token', function (this: RenderContext, ...all: unknown[]) {
    const [token, fallback] = inOrder(all);
    const t = given(token) ? toStr(token) : '';
    const m = /^([A-Za-z]+)\.([A-Za-z0-9_]+)$/.exec(t);
    if (!m) {
      this.warn(`personalization_token("${t}"): a token is an object and a property, such as "contact.firstname"; HubSpot renders nothing`);
      return '';
    }
    const [, type, prop] = m;
    const lower = type.toLowerCase();
    if (!TOKEN_TYPES.includes(lower)) {
      this.warn(`personalization_token("${t}"): "${type}" isn't a token type (contact, company, owner, deal or ticket); HubSpot renders nothing`);
      return '';
    }
    if (type !== lower) {
      this.warn(`personalization_token("${t}"): the object type is case-sensitive; write "${lower}.${prop}". HubSpot gives only the default here`);
      return given(fallback) ? toStr(fallback) : '';
    }
    if (type === 'deal' || type === 'ticket') {
      // HubSpot leaves these for send time: the token is printed as it is,
      // not rendered again as HubL (helper_personalization_token_*).
      const token = `{{${t}}}`;
      this.deferredText.add(token);
      return token;
    }
    if (type === 'contact') {
      const v = contactValue(this, prop);
      if (v !== undefined) return v;
    }
    return given(fallback) ? toStr(fallback) : t.toUpperCase();
  });

  // Tells HubSpot which contact properties to load; renders nothing, and a
  // {% set %} from it stays undefined.
  env.addGlobal('require_personalization_properties', function (this: RenderContext) {
    throw new ExpressionAbort('require_personalization_properties renders nothing: it only tells HubSpot which contact properties to load');
  });

  // Marks content for a membership access check: the attribute for a numeric id, else "".
  env.addGlobal('flag_content_for_access_check', function (this: RenderContext, ...all: unknown[]) {
    const args = inOrder(all);
    if (args.length === 1 && typeof args[0] === 'number' && Number.isInteger(args[0])) return `hs-member-content-access="${args[0]}"`;
    this.warn('flag_content_for_access_check takes one number, the content id; HubSpot renders nothing otherwise');
    return '';
  });

  // The portal's default stylesheet; a template preview gives "".
  env.addGlobal('include_default_custom_css', () => '');

  // HubSpot's rich text editor writes {{ include_custom_fonts({"Font": ["Bold", ...]}) }}
  // into content that uses a custom font. A published page printed nothing
  // where it stood, and gained an @font-face rule per weight in a <style> in
  // the head, pointing at the font files in the File Manager. Which file
  // belongs to which weight is portal data, so HubLocal leaves the head
  // alone and warns once per render.
  env.addGlobal('include_custom_fonts', function (this: RenderContext, ...all: unknown[]) {
    let warned = fontWarnings.get(this.extras);
    if (!warned) fontWarnings.set(this.extras, warned = new Set());
    const [fonts] = inOrder(all);
    const names = isDict(fonts) ? dictKeys(fonts).join(', ') : '';
    const key = names || `?${toStr(fonts)}`;
    if (!warned.has(key)) {
      warned.add(key);
      this.warn(names
        ? `include_custom_fonts("${names}"): HubSpot adds @font-face rules for these fonts to the page's head, from the custom fonts uploaded to the portal, so HubLocal prints nothing and adds no rules. Load the fonts from your theme's CSS to see them locally`
        : `include_custom_fonts(${fonts === undefined ? '' : JSON.stringify(toStr(fonts))}): it takes a dict of font names and their weights, as HubSpot's editor writes it ({"Font": ["Bold", "Regular"]}); it prints nothing either way`);
    }
    return '';
  });

  // A module's linked asset. HubLocal doesn't model linked assets, so this is
  // what HubSpot prints for an asset it can't find.
  env.addGlobal('module_asset_url', function (this: RenderContext, ...all: unknown[]) {
    const [name] = inOrder(all);
    if (typeof name !== 'string') {
      this.warn('module_asset_url takes the name of one of the module\'s linked assets; HubSpot renders nothing otherwise');
      return '';
    }
    this.warn(`module_asset_url("${name}"): HubLocal doesn't read modules' linked assets, so this is what HubSpot shows for a missing one`);
    return `(missing asset '${name}')`;
  });
}
