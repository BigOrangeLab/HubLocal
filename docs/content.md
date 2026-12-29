# Content lookups

`content_by_id`, `content_by_ids`, `file_by_id` and `files_by_ids` read pages
and files from the local database. Load them from HubSpot or from a file:

```console
hublocal content pull --account my-portal      # site pages, landing pages and files
hublocal content import content.json           # {"pages": [...], "files": [...]}
hublocal content list
```

A snapshot holds the API's own records: CMS v3 pages
(`/cms/v3/pages/site-pages`, `/cms/v3/pages/landing-pages`) and Files v3
files. Each list can also be a whole API response with `results`. Every
record needs an `id` that is a whole number (`"007"` is stored as 7).

## Pages

`content_by_id(id)` gives a page as HubSpot does: a Java object
(`type()` is `unknown`) that prints as `Page <id> <html title>`. Its fields
are the API's, in camelCase, and snake_case names read them
(`page.html_title` reads `htmlTitle`). A few are filled in as on a portal:

| Field | Value |
|---|---|
| `id` | a number |
| `absolute_url` | the API's `url`, or the site's domain and the slug |
| `template_path` | the API's `templatePath` with a leading `/` |
| `publish_date` | a datetime |
| `label` | the page name |
| `state` | as the API gives it (`PUBLISHED_OR_SCHEDULED`, `DRAFT`, ...) |

`content_by_ids([id, ...])` gives a dict from each found id to its page, in
Java `HashMap` order of the ids (not the order asked), as on HubSpot. Its keys are numbers (`type()` is `long`), but `d[1001]` and
`d["1001"]` both work.

Ids can be numbers or numeric strings. A missing page gives null
(`content_by_id`), or is left out of `content_by_ids` (so none found gives
`{}`), as on HubSpot. Each missing or invalid id gets a warning. A single id
given to `content_by_ids` is read as a list of one; a dict gives `{}`, with a
warning.

Both also find blog posts, drafts included, when a blog is loaded (see
[blog.md](blog.md)): a post is the same object `blog_post_by_id` gives, and
prints as `BlogPost <id> <name>`. A blog's listing page id (`listingPageId`)
gives the listing page, printing as `BlogListingPage <id> <name>`, with an
empty `html_title`, the blog's `slug` and URL, and the blog's id as
`content_group_id`.

These shapes were checked against a portal's pages and blog in a template preview.
The committed cases (`hs_content_*` in `oracle/hubspot-cases.json`) cover only
the missing-page results, since real page ids are portal-specific.

Module link and url fields that point to a page (`type` `CONTENT`, with a
`content_id`) get their `href` from the same store: see
[Modules](modules.md#inside-modulehtml).

## Rendering a pulled page

A page's record holds what its editor saved: values for the template's
modules, and the content of its drag-and-drop areas. `--page` renders the page
with them, instead of with the defaults in `fields.json`:

```console
hublocal content pull --account my-portal
hublocal render --page /about --root my-portal-files     # by URL path
hublocal render --page 123456789 --root my-portal-files  # by id
hublocal render --page /events/boston --root my-portal-files   # a dynamic page's row
```

The page's fields fill in `content` and `page_meta` as on the published page:
`content.name` and `content.label` are the page name in a meta-field wrapper
(`<span id="hs_cos_wrapper_name" ...>`), as a published page prints them, and
`page_meta.name` is the name without the wrapper, HTML-escaped.

`--root` is the design manager's top level (the folder `hs fetch` writes), and
the template is the page's `templatePath` under it. Name a template to render
the page's values with another one: `hublocal render templates/new.html
--page /about --root .`. The page can be given by id, by URL path (`/about`,
`about`, or the full URL) or by slug. When several pages have the path, a
published one wins over a draft or an A/B variant, with a warning.

A page built on one of HubSpot's own themes has a `templatePath` such as
`@hubspot/growth/templates/home.html` (a marketplace theme's starts with
`@marketplace/`). Those templates aren't part of the portal's design manager
files, so `--page` stops and says so, and `serve` explains it on the page's
404. Put a copy at that path under `--root`, or name one of your own templates
to render the page's saved content with (in `serve`, a route with a
`template`).

With `serve`, `--pages` renders each pulled page at its own path, and
`/__hublocal` lists them. A route can also name a page:
`{"/about": {"page": "/about"}}`, or `{"/new": {"page": 123456789, "template":
"templates/new.html"}}`. See [serve](cli.md#hublocal-serve).

In the library, pass the record as `page` to `createHublEnvironment()`;
`findPage(contentProvider, "/about")?.page` looks one up. See
[Library API](library-api.md#rendering-a-pulled-page).

### Module values

The record's `widgets` holds the values of the template's
`{% module "name" %}`, `{% module_block module "name" %}` and built-in widget
tags (`{% text "name" %}`, ...), by name, in `widgets[name].body`. When a tag
renders, its saved values are used:

- A saved value wins over the tag's argument (and `module_attribute`), which
  wins over `fields.json`.
- A field the page didn't save keeps the tag's value or its default, and a
  saved group is merged field by field into the defaults, as a dict argument
  is.
- An item of a saved repeater is different: it holds only the fields it was
  saved with. A field missing from the item is missing (none), not its
  default, so a boolean whose default is true reads as false. This is what a
  published page showed, probably for a field added to the module after the
  content was saved. The fields the item does hold are still converted by
  type, and a group inside the item is treated the same way (its own fields,
  converted, without defaults). An item saved as something other than a dict
  is kept as it is.
- Values go through the same conversion as tag arguments, by field type:
  booleans, numbers, colors, links, images and rich text.
- A value saved as null makes the field none.
- Only the page template's own tags read them, including those in its
  `include`s; a tag inside a module's `module.html`, or in a global partial
  (which holds the portal's global content), doesn't.
- `@hubspot/` default modules (`html` for `@hubspot/rich_text`) and
  `export_to_template_context` (`widget_data`) use the saved values too.
- Editor bookkeeping saved beside the values (`module_id`, `css`,
  `child_css`, `schema_version`, ...) only sets a field of the same name, and
  the tag's `path`, `no_wrapper`, `export_to_template_context` and `label`
  always come from the tag.

### Drag-and-drop areas

The record's `layoutSections` holds each drag-and-drop area's saved content.
A `{% dnd_area "name" %}` the page saved is printed from that layout instead
of the template's, with the markup a template's layout gets (see
[Drag-and-drop areas](drag-and-drop.md)). The area keeps the tag's `class`.
An area the page has no content for renders the template's layout.

- Sections, columns, rows and modules come in the saved order, side by side
  by their saved `x` and `w`.
- Each column and module is named as saved (`cell_...`, `widget_...`), so a
  module's wrapper is `hs_cos_wrapper_widget_...`, and column and row style
  classes start with the column's name (`cell_123-row-0-padding`). Sections
  are `<area>-row-<i>`, as in a template's layout.
- A saved module is found by its `path`, or else by its `module_id`: in the
  `meta.json` of a module under `--root` (`hs fetch` writes `module_id`
  there), or among HubSpot's default modules (`1155639` is
  `@hubspot/rich_text` and `1155231` is `@hubspot/linked_image`, as page
  records pair them with those paths; `1847337` is
  `@hubspot/horizontal_spacer`, `8247500` `@hubspot/divider`, `1155238`
  `@hubspot/form` and `1155826` `@hubspot/header`, identified from the markup
  published pages gave them; a module under `--root` with the same
  `module_id` wins over these, and they render with their default markup, so
  settings saved on them are ignored, with a warning). A module that can't be found renders
  as a missing module, with a warning. Its saved `params` are its values.
- Saved styles give the classes the matching template arguments give:
  padding and margin (from any breakpoint), background color and image,
  max width, full width and vertical alignment. A background gradient gives
  `-background-layers`, and a module's flexbox positioning gives
  `-flexbox-positioning`. A `hidden` setting in any breakpoint gives
  `-hidden`: a published page gave it to sections saved with `"hidden": false`.
  Columns and rows get it the same way, and it's kept when full width and max
  width clash; neither was seen. A module saved as hidden gets no class.
  The CSS behind these classes (`display: block !important` for a section
  saved with `"hidden": false`) is printed in the head: see
  [Styles saved in the editor](#styles-saved-in-the-editor). A custom class or
  id saved on a section or column isn't added.

### Styles saved in the editor

A published page gets a `<style id="hs_editor_style">` block in its head, after
its stylesheets, holding the CSS behind the style classes of its saved
drag-and-drop layout. **HubL**ocal prints the same block, after a `<!-- Editor
Styles -->` comment, in `standard_header_includes` between the CSS and the
head scripts. Checked against 61 published pages, it matches each one's block
exactly:

- Rules that don't depend on a breakpoint come first: a module's old-style
  `css` setting (`#hs_cos_wrapper_widget_1  { display: block !important; ... }`
  on one line), a section's max width or full width (`> .row-fluid`), and a
  module's flexbox positioning.
- Then `/* HubSpot Styles (default) */` with padding, `hidden` and the
  background (a color or gradient, as `background-image: linear-gradient(...)`
  on `-background-layers`), and a `/* HubSpot Styles (mobile) */` group inside
  `@media (max-width: 768px)`.
- Padding prints top, bottom, left, right. A module's padding targets its
  wrapper (`.widget_1-padding > #hs_cos_wrapper_widget_1`), and a saved module
  with padding gets the `-padding` class for it.
- Sections come first, in order; columns and modules follow in Java
  `HashSet` order of their names.

Seen only in part, and assumed to follow the same patterns: flexbox positions
other than `TOP_CENTER`, `hidden: true` (`display: none`; printed for
sections and columns, not modules), and margins (a saved module with one gets
`-margin`, as for padding). Not printed, with a warning: breakpoints other
than `default` and `mobile`, and background images. A `<` in a saved value is
written as the CSS escape `\3c `, with a warning, so it can't end the
`<style>` block. Two published pages printed a module's `css` rule twice for
no reason visible in their records; **HubL**ocal prints it once.

### Page variables

The page's fields fill in the page variables (see
[Site and page variables](site.md)), over the site config's `content`:

| Variable | From |
|---|---|
| `content.id`, `content.name`, `content.label` | `id`, `name` |
| `content.html_title`, `page_meta.html_title` | `htmlTitle`; on a dynamic page's row, the row's `hs_name` (see [HubDB](hubdb.md#dynamic-pages)) |
| `content.meta_description` | `metaDescription`; on a dynamic page's row, `page_meta.meta_description` can come from the row instead (see [HubDB](hubdb.md#dynamic-pages)) |
| `content.slug`, `content.absolute_url` | `slug`, `url` |
| `content.template_path` | `templatePath`, with a leading `/` |
| `content.publish_date`, `created`, `updated`, `state`, `language` | the matching fields |
| `content.widgets`, `content.widget_containers` | `widgets`, `widgetContainers` as saved |
| `request.path` | the path of `url` (and the row's path on a dynamic page's row) |
| `request.domain` | the host of `url`, unless the site config sets `domain` |
| `builtin_body_classes` | `hs-site-page` for a site page, `hs-landing-page` for a landing page, unless the site config sets `pageType` |

A `request.path` in the site config wins (`serve` sets it to the URL being
viewed), and a `content` variable passed to the render (`--context`) still
replaces `content`, as it always does.

A HubDB dynamic page's record names its table (`dynamicPageHubDbTableId`), so
`--page /events` renders the listing page and `--page /events/boston` the row
`boston`, without `--hubdb-table`. `--hubdb-table` and `--hubdb-path` still
work with `--page`, and win.

### What's checked

Checked against published pages: the record shapes above (from real CMS v3
records); that a published page shows the editor's saved values; that a saved
area prints the same grid as a template's, with the saved module names as
wrapper ids, the tag's `class` on the area, section numbering and
`<area>-row-<i>-padding` for saved padding (and nothing for an empty
breakpoint); and that a field missing from a saved repeater item doesn't take
its default. Rendering 25 real pages this way, the drag-and-drop markup
matched the published pages except for HubSpot's forms.

Not checked: that a saved value wins over a module tag's argument (it is how
the editor behaves, but no case compares the two); whether a field missing
from a saved non-repeater group, or from the saved values themselves, keeps
its default (it does here; pulled records often lack fields that have
defaults, and those pages still match their published versions closely,
which suggests it but doesn't prove it); whether a field missing from a saved
repeater item is none or undefined on HubSpot (here it's undefined, which
reads as none); the saved-style classes other than
padding; the column and row class prefixes from saved names; `hs-site-page`
in `builtin_body_classes`; and the two default module ids. Saved content
for flexible columns (`widgetContainers`) isn't used yet.

## Files

`file_by_id(id)` and `files_by_ids([...])` work the same way, and give what a
portal gives (checked with an image and a PDF):

- A file is a Java bean (`type()` is `unknown`, and it has no `keys()`). It
  prints as `FileMetadata{id=…, portalId=…, name='…', type='IMG',
  fileAccess=null, encoding='png', size=100, cloudKey='hubfs/<portal>/<path>'}`.
- Its fields: `id`, `name`, `title` (the name), `type` (`IMG`, `DOCUMENT`, …),
  `extension`, `encoding` (null for a PDF), `size`, `width` and `height`
  (images only), `url`, `friendly_url` and `default_hosting_url` (all the
  same URL), `cloud_key`, `folder_id`, `created` and `updated` (milliseconds),
  `archived`, `hidden`, `access` (`VISIBLE_IN_APP_PUBLIC_TO_ALL_INDEXABLE` for
  a public file), `portal_id`, and some that are always null or 0 (`path`,
  `alt_key`, `cdn_url`, `deleted_at`, …). Names work in snake_case or
  camelCase.
- `files_by_ids` lists the files in Java `HashMap` order of their ids, not in
  the order asked, and a `for` loop over it gives the files.
- A missing file gives null or `{}`, as on HubSpot.

## Other lookups

| Function | Locally |
|---|---|
| `follow_me_links()` | The site config's `followMeLinks` list; `[]` without it, as on a portal with no social accounts. The fields of each link aren't checked. |
| `postal_location(...)` | null, with a warning. HubSpot geocodes on its servers (`postal_location("02139")` gives a `LatLon`). |
| `get_public_template_url_by_id(id)` | `""`, with a warning |
| `topic_cluster_by_content_id(id)` | null, with a warning |
| `oembed(...)` | null, with a warning. HubSpot fetches the embed code, and HubLocal never makes network calls. A template preview gives null too. |
