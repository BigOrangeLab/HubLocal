# Modules

**HubL**ocal renders custom modules placed with the `{% module %}` tag:

```hubl
{% module "hero" path="../modules/hero" heading="Welcome" %}
```

It finds the `hero.module/` folder, reads the field defaults from its
`fields.json`, lays the tag's arguments over them, and renders `module.html`
with the result in `module`. Unless it says otherwise, everything on this
page was checked on a real HubSpot portal (the `md_*`, `mp_*`, `mq_*` and
`mr_*` cases in `oracle/hubspot-cases.json`).

A module's `module.css` and `module.js` go into `standard_header_includes`
and `standard_footer_includes`: see [Page assets](templates.md#page-assets).

Modules in drag-and-drop areas use `{% dnd_module %}`: see
[Drag-and-drop areas](drag-and-drop.md).

A page pulled from HubSpot renders with the values its editor saved, which
win over the tag's arguments: see [Rendering a pulled page](content.md#rendering-a-pulled-page).

### HubSpot's default modules

`{% module "x" path="@hubspot/<name>" ... %}` renders as a portal does: a module
`div` (with `widget-type-<type>`) around the built-in widget's `span`, whose id
ends in `_` (`hs_cos_wrapper_x_`). `no_wrapper=True` drops only the `div`.

| Path | Arguments | Without them |
|---|---|---|
| `@hubspot/rich_text` | `html` | HubSpot's sample text ("Something Powerful", ...) |
| `@hubspot/text` | `value` (escaped as the `text` widget does) | "Some additional information in one line" |
| `@hubspot/header` | `value`, `header_tag` | `<h1>A clear and bold heading</h1>` |
| `@hubspot/section_header` | `header`, `subheader`, `heading_level` | "A clear and bold heading" / "A more subdued subheading" |
| `@hubspot/image`, `@hubspot/linked_image` | `img` (a dict: `src`, `alt`, `width`), `link` | HubSpot's 200x200 placeholder image |

The image modules ignore `src`, `alt` and `width` given directly (use `img`), with a warning.
`img` is laid over the placeholder image, so `img={"src": "a.png"}` keeps the
placeholder's alt text and width 200; a width that isn't a number is left
out, and an `img` that isn't a dict renders no image. Links open with
`target="_parent"` whatever `target` says.

`@hubspot/divider`, `horizontal_spacer`, `cta`, `simple_menu` and `video`
render their markup without arguments as a portal does; HubLocal ignores arguments to them, with a warning. `@hubspot/raw_html`
renders empty from a template, with a warning. The other default modules a
portal has (`form`, `menu`, `button`, `icon`, `logo`, `social_sharing`,
`google_search`, `post_listing`, ...) show a marked placeholder inside the
same wrappers, with a warning. Any other `@hubspot/` path (such as
`image_gallery`) renders as a missing module, as on HubSpot.

`export_to_template_context=True` works as for custom modules: nothing is
rendered, and `widget_data.<name>` holds the defaults with the tag's
arguments over them (`widget_data.x.html`, `widget_data.x.img.src`).
`{% module_block %}` and `{% dnd_module %}` take `@hubspot/` paths too.

The checked cases are the `hubspot_module_*` ones; the placeholders are
HubLocal's own.

HubL in rich text saved in the page editor (`--page`) is rendered, as Jinjava
renders text that `{{ }}` prints (see [fidelity.md](fidelity.md#printed-text-is-rendered-again)):
a published page's saved rich text lost the `{{ include_custom_fonts(...) }}`
call HubSpot's editor had written into it. That goes for a `@hubspot/rich_text`
module, and for the `{% rich_text %}` and `{% widget_block rich_text %}` tags.
`html` written in the template isn't rendered a second time (its quoted HubL
already was), nor is a send-time token such as `{{deal.amount}}`. Saved rich
text that includes its own module is printed as it is there, with a warning.

## Paths

| `path=` | Resolves to |
|---|---|
| `"/theme/modules/hero"` | `theme/modules/hero.module/` under `--root` |
| `"../modules/hero"`, `"./hero"` | relative to the template that has the tag |
| `"modules/hero"` | also relative to the template. This differs from `include`, where a bare path starts at the root |

The `.module` suffix is optional. A module that isn't found renders as a
`<span>` wrapper holding `<!-- custom widget definition not found ... -->`,
as on HubSpot, with a warning.

## Inside module.html

| Variable | Value |
|---|---|
| `module` | The field values, plus `type: "module"`. A field with no default is missing, so `module.x is none` is true. |
| `name` | The module's name (`"hero"`). |
| everything else | The template's variables at the tag. |

HubSpot trims the whitespace around a module's output, and so does **HubL**ocal.

Field values are the `default` from `fields.json`, with these extras:

| Field type | Value |
|---|---|
| `group` | A dict built from the children's defaults, with the group's own `default` merged in. |
| a repeater (`occurrence`) | The `default` list, or `[]` if `occurrence` has no `default` count. |
| `color` | Also `css`, `hex`, `rgb` and `rgba`. `css` is the hex color at opacity 100, otherwise `rgba(r, g, b, N%)`. With no opacity, `opacity` is `none` and the color counts as opaque. |
| `link` | Also `rel` (`nofollow`, `noopener`, `sponsored` and `ugc`, from the flags), and `sponsored` and `user_generated_content` default to `false`. Its `url` is filled in as for a `url` field. |
| `url` | Also `href_with_scheme`, the same as `href`, and `content_id: none`. |
| `hubdbrow` | Also `table_id`: the field's `table_name_or_id`, unless the value has one. With an `id`, also `columns`: the row from HubDB. |

Two of these come from a published page rather than a template preview, and
apply wherever a value comes from (defaults, tag arguments, a group's or
repeater's items):

- **hubdbrow.** The page editor saves only `{"id": ...}`, but on the page the
  value also has the table, so `hubdb_table_row(row.table_id, row.id)` finds the
  row, and `columns`: the row's values by column name, with `hs_name` and
  `hs_path` (`row.columns.hs_name`). HubLocal reads the row from the local
  HubDB database, in the shape `hubdb_table_row` gives (images, select
  options, foreign rows). If the table or row isn't loaded, `columns` is `{}`
  (as a portal printed it for a row that isn't there) and HubLocal warns once
  per module and row. A value with no `id` is `none`, as a portal printed a
  field whose default is `{"id": null}`, unless it carries `columns` of its own. These lookups don't count
  against any HubDB call limit (HubLocal enforces none). **Not checked:**
  whether HubSpot gives `table_id` as a number or as text (HubLocal keeps
  `table_name_or_id` as written), and whether it adds other keys at the top
  level. A template preview gives `table_id` and `table_name` as `none` (the
  case `module_hubdbrow_and_content_link_args`), unlike the published page.
- **Links to pages.** A `link` or `url` value whose `type` is `CONTENT` is
  saved with a `content_id` and no `href`. On the page, `href` and
  `href_with_scheme` are the linked page's full URL (its `url`, as
  `content_by_id(id).absolute_url` gives it). HubLocal reads the page from the
  content store (see [Content lookups](content.md)); if it isn't loaded,
  `href` is `none`, `href_with_scheme` keeps what it had, as a portal printed
  it, and HubLocal warns once per module and page. A tag
  argument that points a link at a page (`type` `CONTENT` with a `content_id`, no
  `href`) drops the default's `href`. **Not checked:** an `href` saved with
  the link is kept, and other types (`BLOG`, `FILE`, ...) are left as they
  are. HubSpot's default modules (`@hubspot/...`) don't get this.

A dict merged into a group (from its `default` or a tag argument) gets these
extra keys for its children too.

A field named `name` (or `body`), at any depth (a child of a repeater group included),
renders locally, but HubSpot won't upload the module: the upload fails with
"field name cannot be 'name'". **HubL**ocal warns once per module and render,
naming the `fields.json` and the field's path (`people.name`); under
`--strict` it's an error. See [Module field names](fidelity.md#module-field-names).

## Tag arguments

The first argument is the module's name, in quotes. Then come `key=value`
pairs. Each key is a field's `name`, or one of these:

| Argument | Effect |
|---|---|
| `path` | Where the module is (see [Paths](#paths)). |
| `no_wrapper=True` | Leave out the `<div id="hs_cos_wrapper_NAME" ...>` wrapper. |
| `export_to_template_context=True` | Render nothing, and put the values in `widget_data.NAME` for the template to use. |
| `label` | Accepted and ignored. |

HubSpot doesn't read these arguments as HubL expressions, and **HubL**ocal
follows it:

- **Values are text.** `heading=title` sets the text `title`, not the
  variable. Use `heading="{{ title }}"`: HubL inside a value is rendered.
- **Except inside a dict or list.** A `{...}` or `[...]` value that holds
  variables or expressions is evaluated in the template's scope, as on a
  published page: `settings={"select_by": "category", "category": {"id": cat_id}}`
  gives the module `module.settings.category.id`, and
  `hero={"src": row.hero_image.url|escape_url}` or
  `buttons=[{"style": "custom", "link": {"url": row.link}}]` work too
  (filters, attribute access, `~`, lists of dicts). HubL inside a quoted
  string in the dict is still rendered (`g={"x": "{{ title }}"}`), and bare
  keys are key names (`g={y: 9}`). Not yet checked on a portal: an undefined
  variable inside a dict becomes `none` (null); text that comes from a
  variable isn't rendered again; and a dict or list that doesn't parse as an
  expression stays text (one whose expression fails, such as an unknown test,
  stays text with a warning).
- **The text is then converted by field type.** A number field reads
  `count="7"` as 7, and a boolean field reads `show="false"` or `show=0` as
  false. Text and choice fields keep the text as is (`title="7"` is the text
  `7`). Dicts and lists work (`meta={"kicker": "New"}`, `items=["a", "b"]`).
  A dict is merged into a group, link or color value rather than replacing
  it, and a text field given a dict keeps it as JSON text.
- **Quote every value.** An unquoted value runs on until the next comma or
  closing quote or bracket. In `count=7 show=False heading="Hi"`, none of the
  three is set, because HubSpot reads one argument named
  `count=7 show=False heading`. A line break doesn't end the value either.
  **HubL**ocal warns when it sees this. Writing `count="7" show="false"
  heading="Hi"` avoids it, and so do commas: `count=7, show=False,
  heading="Hi"` sets all three. A comma also cuts an unquoted value short:
  `heading=Hello, World` sets `Hello`, and `World` is ignored (**HubL**ocal
  warns).
- Quotes inside a value are dropped: `heading=heading ~ "!"` is the text
  `heading ~ !`. HubL in the value keeps them: `heading={{ "a" ~ 'b' }}` is
  `ab`.
- Commas between arguments are allowed: `{% module "hero", path="...", heading="Hi" %}`.

## module_block and module_attribute

`{% module_block %}` places a module like `{% module %}`, but can set fields
from blocks of HubL, which is handy for long or multi-line values:

```hubl
{% module_block module "hero" path="../modules/hero" label="Hero" %}
  {% module_attribute "heading" %}Welcome, {{ contact.firstname }}{% end_module_attribute %}
  {% module_attribute "items" is_json=true %}["One", "Two"]{% end_module_attribute %}
{% end_module_block %}
```

- The word `module` after `module_block` is required, in lowercase and
  followed by a space. Without it (or with `MODULE`, `modules`, `module"x"`),
  HubSpot renders nothing.
- A `module_attribute` sets a field to its rendered body. That text is then
  converted by field type, as a tag argument is, so JSON works with or without
  `is_json`.
- With `is_json=true`, HubSpot reads the body as JSON *before* the HubL in it
  runs. HubL inside a quoted string is filled in afterwards
  (`{"kicker": "{{ k }}"}` works), but HubL anywhere else makes the JSON
  invalid, and the field gets the body as text: `{"level": {{ n }}}` leaves a
  group field unset. Drop `is_json` when a value comes from HubL; without it
  the body runs first and is then read as JSON. **HubL**ocal warns when an
  `is_json` body isn't valid JSON. An empty `is_json` body sets the field to
  none, a JSON string (`"abc"`) is its text without the quotes, and
  `is_json="false"` is the same as leaving `is_json` out.
- A `module_attribute` can also set the tag's options, such as
  `path`. One for a name the module doesn't have sets nothing (**HubL**ocal
  warns).
- An argument in the tag beats a `module_attribute` for the same field
  (**HubL**ocal warns). If the same field has two `module_attribute`s, the
  last one wins.
- The block's body runs as ordinary HubL: a `{% set %}` in it stays set, and an
  `{% if %}` around a `module_attribute` counts, as does one that comes from an
  `{% include %}` or a macro. Other output in the body is dropped. (A `dnd_module`'s body is different: see
  [Drag-and-drop areas](drag-and-drop.md).)
- `module_attribute` outside a `module_block` or `dnd_module` renders nothing.
  HubSpot won't upload a module whose `module.html` contains one.

## The wrapper

```html
<div id="hs_cos_wrapper_hero" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module" style="" data-hs-cos-general-type="widget" data-hs-cos-type="module">...</div>
```

A missing module, or a tag with no name, gets a `<span>` with the same
attributes and an HTML comment instead.

## Tags with no name

Inside `module.html`, a built-in tag with no name (`{% menu %}`, `{% form %}`,
`{% text %}` and the other widget tags) takes the module's name and `_` as
its id. In a module named `footer`:

```html
<span id="hs_cos_wrapper_footer_" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_menu" ...>
```

Every nameless tag in the module gets the same id. A published page showed
this for two `{% menu %}` tags and a `{% form %}`; the other widget tags are
assumed to follow it. A tag **with** a name gets the module's name first too:
`{% text "t2" %}` in a module named `nt` is `hs_cos_wrapper_nt_t2`, as a portal
showed for `text`, `rich_text`, `inline_rich_text` and `menu`
(`named_tags_in_module`, `menu_nameless_in_module`). Outside a module, a
named tag's id is its name, a nameless widget tag's is `hs_cos_wrapper_`, and
a nameless menu's is `menu_<id>`.
