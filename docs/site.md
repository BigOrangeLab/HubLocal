# Site and page variables

HubSpot defines variables about the page and the site on every page:
`content`, `request`, `page_meta`, `hub_id`, `html_lang`,
`builtin_body_classes` and others. **HubL**ocal defines them too, from a site
config file and local defaults. Variables you pass with `--context` (or to
`render()`) still win.

```console
hublocal render templates/about.html --root . --site site.json
```

```json
{
  "portalId": 1234567,
  "domain": "www.example.com",
  "language": "en",
  "locale": "en-US",
  "currency": "USD",
  "timeZone": "America/New_York",
  "pageType": "site",
  "content": { "id": 42, "name": "About us", "html_title": "About | Example", "meta_description": "Who we are" },
  "request": { "query": "utm_source=newsletter" },
  "siteSettings": { "companyName": "Example Inc.", "primaryAccentColor": "#0055aa" },
  "brandSettings": { "primaryColor": { "color": "#0055aa", "opacity": 100 } },
  "variables": { "my_flag": true },
  "menus": {
    "main": [
      { "label": "Home", "url": "/" },
      { "label": "Products", "url": "/products", "children": [
        { "label": "Widgets", "url": "/products/widgets" },
        { "label": "Docs", "url": "https://docs.example.com", "linkTarget": "_blank" }
      ] }
    ]
  }
}
```

To render a page pulled from HubSpot, `--page` fills in `content`, `request`
and `page_meta` from the page itself: see
[Rendering a pulled page](content.md#rendering-a-pulled-page).

Every field is optional. An unknown field is an error, which catches
misspellings such as `portalID`. `locale`, `currency`, `timeZone` and `themeSettings`
are defaults for the matching CLI flags, which win. In the library, pass
the rest as `site` to `createHublEnvironment()`.

| Field | Used for |
|---|---|
| `portalId` | `hub_id` and `portal_id` (default `0`), and the player URL of `{% video_player %}`. |
| `hublet` | The data center the portal is on (`na1`, the default, `na2`, `eu1`, ...). It picks the `{% video_player %}` host: `play.hubspotvideo.com` on `na1`, `play-na2.hubspotvideo.com` on `na2` (both checked on portals); other hublets are assumed to follow the `play-<hublet>` pattern. |
| `domain`, `scheme` | `content.absolute_url`, `request.domain`, `request.full_url` (default `https://localhost`), and the host of the resized URLs File Manager images get (see [File Manager images](templates.md#file-manager-images)). |
| `language` | `html_lang`, lowercased (`fr-CA` gives `fr-ca`). HubSpot uses the domain's language; without this setting, HubLocal guesses from the locale. |
| `languageDirection` | `html_lang_dir` (`rtl`). None by default, as on HubSpot. |
| `followMeLinks` | The list `follow_me_links()` returns: the portal's social accounts, as dicts (`[{"service": "LinkedIn", "url": "https://..."}]`). Without it, the list is empty, as on a portal with no accounts. The dicts' fields haven't been checked on a portal. |
| `pageType` | `builtin_body_classes` becomes `hs-<pageType>-page`. `"email"` renders as an email template (see [Email templates](email.md)). Only `landing` (the default, as a template preview shows) has been checked; HubSpot's classes for site pages and blog posts may differ. |
| `content` | Fields laid over `content`. |
| `request` | Fields laid over `request`. `path` and `query` drive `full_url`, `path_and_query` and `query_dict`. |
| `pageMeta` | Fields laid over `page_meta`. |
| `siteSettings` | Fields laid over `site_settings` (see [site_settings and brand_settings](#site_settings-and-brand_settings)). |
| `brandSettings` | Fields laid over `brand_settings`. |
| `variables` | Any other global variables. They replace built-in globals of the same name, functions included, so `variables.site_settings` replaces the whole `site_settings` object. |
| `menus` | Navigation menus by name, for `menu()` and `{% menu %}` (see [Menus](#menus)). |
| `dynamicPage` | `{"table": "events", "path": "boston"}`: render as a HubDB dynamic page (see [HubDB](hubdb.md#dynamic-pages)). |
| `blogPage` | `{"blog": "default", "path": "tag/news"}`: render as a blog page; `content` becomes the post on a post page, and `pageType` defaults to `blog` (see [Blogs](blog.md#blog-pages)). |

## What the variables hold

These match a template preview on HubSpot (case `site_shapes`). The values
there are portal data, so only the shapes are checked.

- **`content`**:
  - `id` defaults to 1, as in a template preview.
  - `name`, `language`, `meta_description` and `meta_keywords` default to none; `html_title`, `title`, `featured_image` and `featured_image_alt_text` default to `""`.
  - `slug` is the page template's file name without the extension.
  - `absolute_url` is `scheme://domain/slug`, and `template_path` is the page template.
  - `publish_date` is a date (now); `created` and `updated` are milliseconds (now).
  - `state` is `DRAFT`, and `widgets`, `widget_containers` and `translated_content` are `{}`.
  - `type(content)` is `unknown`, as on HubSpot.
- **`request`**:
  - `domain`, `scheme`, `path` (`/` plus the slug), `query`, `full_url` and `path_and_query`.
  - `query_dict` is the query as a dict.
  - `headers`, `cookies` and `postDict` are `{}`.
  - `referrer` is `""`, `remote_ip` is `127.0.0.1`, and `contact` is none.
- **`page_meta`**:
  - The page's SEO fields under both their camelCase and snake_case names: `canonicalUrl`/`canonical_url` (the absolute URL), `htmlTitle`, `metaDescription`, `metaKeywords`, `name`, `featuredImageUrl`, `featuredImageAltText` and `featuredImageWidth`/`Height` (0, except for a [dynamic page's](hubdb.md#dynamic-pages) row image).
  - `htmlTitle`, `metaDescription` and `name` are HTML-escaped (`&`, `<`, `>` and `"`, but not `'`), as on a published page. The same fields in `content` aren't, so escape those yourself.
  - They follow `content`, including a `content` you pass to the render (`--context`), laid over the defaults. A loop or `set` variable named `content` doesn't change them.
- **`builtin_body_classes`** is `  hs-content-id-<id> hs-<pageType>-page hs-page `. The leading and trailing spaces are intentional; HubSpot includes them too.
- **Editor flags**: `is_in_editor`, `is_in_previewer`, `is_in_template_previewer`, `is_listing_view` and the other `is_in_*` flags are `false`, because a local render is never in HubSpot's editor. (A probe of a HubSpot template preview showed `is_in_previewer` true.) `is_in_page_editor` and `group` are none.

Not modeled: `content.keys()` lists the fields locally, but on HubSpot it
prints nothing, because `content` is a Java object there. `type(hub_id)` is
`long` locally and `int` on HubSpot.

## site_settings and brand_settings

These match a template preview on a new HubSpot portal (cases
`site_settings_defaults` and `brand_settings_empty`). On HubSpot they are Java
objects, so:

- `type()` gives `unknown`.
- A name with an underscore is read in camelCase, as Jinjava does for every
  Java object: `site_settings.company_name` is `site_settings.companyName`.
- They have no dict methods: `.keys()` gives nothing, with a warning.

**`site_settings`** (a DomainSettings object):

- It has the 177 fields a new portal's `site_settings|tojson` shows, with that
  portal's values. For example, `backgroundColor` is `#f2f2f2`, `primaryFont`
  is `sans-serif`, `custom404` is HubSpot's system 404 template, and
  `companyName` is `""`.
- `domain`, `portalId` and `contentLanguage` come from the site's `domain`,
  `portalId` and `language`.
- `siteSettings` holds the same fields without `domain`.
- `siteSettings` in the site config is laid over all of this. Use either
  spelling for a name; HubSpot also lists some fields under both, such as
  `custom404` and `custom_404`, and both get the value.
- It prints as `SiteSettings[id=null, portalId=null]`, as on HubSpot.
- `jqueryVersion` is `1.7.x` in HubSpot's `|tojson`, but reading
  `site_settings.jqueryVersion` gives none there. Locally it is none in both.
- `|tojson` writes `siteSettings` as null, as on HubSpot.
- `portalId` from the site config hasn't been compared with a portal's value.

**`brand_settings`** (the portal's brand kit):

- With no brand kit, as on a new portal, every field is none or an empty list:
  `primaryColor`, `secondaryColor`, `accentColor1` to `3`, `primaryFont`,
  `bodyFont`, `fallbackFont`, `primaryLogo`, `logo`, `primaryFavicon`,
  `favicon`, and the lists `colors`, `fonts`, `logos` and `favicons`.
- It prints as `BrandSettings{logos=[], ..., primaryColor=Optional.empty, ...}`.
- `brandSettings` in the site config is laid over it.

Both are built for each render, so a change a template makes (such as
`{% do site_settings.body.update(...) %}`) stays in that render.

Not modeled. Jinjava treats a Java object differently from a dict in ways
HubLocal doesn't copy yet. These come from Jinjava's source and haven't been
checked on a portal:

- A `for` loop over one runs once, over the object itself. Locally it goes
  through the values.
- `|length` gives 0. Locally it counts the fields.
- `is mapping` is false. Locally it is true.
- The values inside it (such as `membershipRegistrationFollowUpSettingsV2`, or
  a dict you give in `brandSettings`) are probably Java objects on HubSpot
  too, read in camelCase. Locally they are plain dicts.

What a set brand kit value looks like on HubSpot (a color, font or logo) and
how it prints hasn't been checked, because the test portal has no brand kit.
Give the shape your templates expect, such as
`{"color": "#0055aa", "opacity": 100}`.

## Menus

On HubSpot, navigation menus live in the portal's settings. Locally, they come
from `menus` in the site config. Each menu is a list of items, or
`{"id": 123, "items": [...]}` to set the id HubSpot would show in
`data-menu-id`. Menus without an id get 1, 2, ... in the order of the config,
skipping ids that other menus were given. (JavaScript lists names that are
whole numbers, such as `"2"`, first.) An item has a
`label` and a `url`, and can also have `linkTarget` (`"_blank"`), `pageId`,
`pageTitle`, `slug` and `children`.

A new HubSpot portal has a menu named `default`. Name yours `default` too if
your templates use `{% menu %}` without a `site_map_name`. With the example
above, set `"domain"` too, so an absolute link to your own site can be the
active item. The `Docs` link never is.

**`menu(name_or_id)`** finds a menu by name (letter case doesn't matter) or by
id, and returns its root node. A name wins over an id that looks the same. These match a portal (case `menus`):

- The root has `level` 0, with `label` and `url` none. Its `children` are the
  top-level items, at `level` 1, and so on down.
- Each node has `label`, `url` (`""` when the item has none), `level`,
  `children`, `activeNode`, `activeBranch`, `linkTarget`, `pageId`,
  `pageTitle` and `slug`. It also has the other fields HubSpot's `|tojson`
  shows, such as `isPublished` and `nodeType`.
- A node prints as `PageTreeNode{label=Home, url=/, children=, ...}`, and
  `type()` gives `unknown`.
- An unknown name gives an empty root, whose `level` is none too. HubLocal
  warns about it.

`activeNode` is true for the item whose URL path matches `request.path`.
Trailing slashes and the query are ignored. An absolute URL counts only when
its host is `request.domain` (the site's `domain`). Links to other hosts,
links that are only a query (`?a=1`) or an anchor (`#top`), and relative
paths (`about`) are never active. `activeBranch` is true
for that item and the items above it. A template preview on HubSpot has no
active item, so this follows HubSpot's documentation rather than a check.

**`{% menu "name" site_map_name="default", max_levels=2, flyouts=true, flow="horizontal" %}`**
prints the menu:

- Flat menus match HubSpot exactly, checked on a portal: the wrapper, one
  `<li>` per item, and `href="javascript:;"` for an item with no URL.
- The tag's name becomes the wrapper's id; without a name it's `menu_<id>`.
  Inside a custom module's `module.html`, a menu's id starts with the module's
  name and `_` (`hs_cos_wrapper_footer_own` for a menu named `own`); a menu
  with no name takes just that (`hs_cos_wrapper_footer_` in a module named
  `footer`), so two nameless menus in one module share an id. This was seen
  on a published page; see [Tags with no name](modules.md#tags-with-no-name).
- HubL inside a quoted argument is rendered, as for other built-in tags:
  `{% menu id="{{ module.menu_field }}" %}` uses the module's menu field.
- `flyouts=false` (or `'false'`) gives `no-flyouts`. Locally, `0`, `''` and
  none do too; other text, such as `'no'`, leaves flyouts on. Only `false` and
  `'false'` were checked. `flow` is printed as given.
- `max_levels` defaults to 2, as HubSpot documents. A value that isn't a whole
  number from 1 up uses 2, with a warning.
- Without `site_map_name`, it shows the `default` menu.
- For a menu it can't find, HubSpot prints a fixed placeholder menu
  ("Menu Item 1", ...). HubLocal prints the same placeholder and warns.
- `id=123` picks the menu by id only, instead of `site_map_name`.
  `data-sitemap-name` is still `site_map_name`, or `default` without it,
  whichever menu the id picks: a published page showed `default` for two
  different menus chosen by id.

Not checked on a portal yet, because the test portal's menu is flat and has
no links: the default of 2 for `max_levels`, the markup for nested items (`hs-item-has-children`, a nested
`<ul class="hs-menu-children-wrapper">`), the `active` and `active-branch`
classes on items, `target` attributes and `max_levels`. HubLocal follows the
markup HubSpot's menus are known to produce, but it may differ in details.
`type(node.level)` is `long` locally and `int` on HubSpot.
