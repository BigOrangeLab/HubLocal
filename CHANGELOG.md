# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- The filters `b64encode`, `b64decode`, `ipv4` and `ipv6`, and the comparison
  tests by symbol (`x is >= 3`).
- Blogs (#123, for #34): blogs, posts, authors and tags in the SQLite file,
  filled by `hublocal blog pull` or `blog import`; the `blog_*` functions; and
  `render --blog`/`--blog-path` and `serve` routes for listing pages (paging,
  tag, author, archive, `all`) and post pages. Checked against a real blog. See
  [docs/blog.md](docs/blog.md).
- A documentation site on GitHub Pages, built from `docs/` by
  `website/build.ts` (#135): https://bigorangelab.github.io/HubLocal/
- `hublocal render` and `serve` write the page out as a published HubSpot page
  has it, parsed as HTML and written again as jsoup does (#107): names in lower
  case (SVG too), double-quoted attributes, no `/` on void elements, `&` and
  `<` escaped in text, `<!doctype html>`. `--raw-html` turns it off; in the
  library it's the `normalizeHtml` option, off by default as in a template
  preview.
- `{% inline_rich_text field="..." value="..." %}`, the in-place editable rich
  text tag, prints its value inside HubSpot's `<div ... data-hs-cos-field="...">`
  wrapper, as on a published page. It used to warn `Unknown tag` and print
  nothing. Proposed portal case `inline_rich_text_in_module`.
- `include_custom_fonts(...)`, which HubSpot's rich text editor writes into
  content, prints nothing (with a warning), as on a published page. It used to
  be left in the page as raw `{{ include_custom_fonts(...) }}` text.
- HubL in rich text saved in the page editor (in a `@hubspot/rich_text`
  module, or a `{% rich_text %}` or `widget_block rich_text` tag) is rendered,
  as Jinjava renders text that `{{ }}` prints, so it behaves as on a published
  page. Proposed portal case `include_custom_fonts_prints_nothing`.
- A saved drag-and-drop module given only by `module_id` is found for four more
  of HubSpot's default modules: the horizontal spacer, divider, form and header.
  They used to render as missing modules.
- A saved drag-and-drop section with a `hidden` setting gets HubSpot's
  `<area>-row-<i>-hidden` class, as on a published page.
- A page rendered with `--page` gets HubSpot's `<style id="hs_editor_style">`
  block in `standard_header_includes`: the CSS behind its saved drag-and-drop
  styles (padding, backgrounds, max and full width, flexbox positioning,
  hidden) and its modules' old-style `css`, matching 61 published pages
  exactly. A saved module with padding gets the `-padding` class that CSS
  targets. See docs/content.md.
- Render a page pulled with `hublocal content pull` with the values saved in
  its page editor: `hublocal render --page /about` (or an id, or a dynamic
  page's row such as `/events/boston`), `hublocal serve --pages`, a route's
  `page`, and the `page` option of `createHublEnvironment()`. Saved module
  values win over the tag's arguments, a saved drag-and-drop layout replaces
  the template's (with the same markup), and the page's name, title and URL
  fill in `content`, `page_meta` and `request`. See docs/content.md.
  An item of a saved repeater keeps only the fields it was saved with: a
  field missing from it doesn't take its default, as on a published page.
- On a HubDB dynamic page's row, `page_meta.html_title` (and
  `content.html_title`) is the row's `hs_name`, as on a published row page;
  the listing page keeps the page's title (#36).

- A comparison harness against a real HubSpot portal (`oracle/hubspot/`):
  - `run.ts` renders cases on a test portal through HubSpot's template preview.
  - `npm run oracle:hubspot` compares **HubL**ocal with the recorded output; CI runs it.
  - 186 of 195 cases match; the differences are documented.
- `locale` and `currency` options (`--locale`, `--currency`). Number and date
  formatting, `|int`/`|float` parsing and the HubL `locale` variable follow the
  portal's language, as on HubSpot.
- An Agent Skill for coding agents, `skills/hublocal/SKILL.md`.
- `{% require_head %}...{% end_require_head %}` puts its body in
  `standard_header_includes`, before the page's CSS, as on HubSpot. It used to
  warn `Unknown tag` and leave the body where the tag was.
- `{% global_partial path="..." %}` renders the partial inside the
  `<div data-global-resource-path="...">` wrapper a HubSpot page has, so
  headers and footers placed with it no longer disappear locally.

- Core HubL engine in TypeScript:
  - Lexer and parser with whitespace control.
  - `extends`/`block`/`super()`, `include`, `import`/`from`, `macro`/`call`.
  - `if`/`elif`/`unless`, `for`, `set`, `do`, `cycle`, `autoescape`, `ifchanged`, `raw`.
- About 100 filters, 40 tests, and date formatting (strftime and Java patterns).
- Behavior that matches Jinjava, checked by a comparison harness (`oracle/`) that
  renders test cases with real Jinjava 2.8.3: 147 of 152 cases match, and the
  differences are documented.
- Non-fatal error handling: bad expressions, unknown tags and unknown filters
  produce warnings without stopping the render, as on HubSpot.
- A SQLite-backed HubDB store (`SqliteHubDb`) with the full query language:
  - Operators, `orderBy`, `limit` and `offset`.
  - SELECT/MULTISELECT matching.
  - `geo_distance`.
  - FOREIGN_ID resolution.
- HubL functions `hubdb_table_rows`, `hubdb_table_row`, `hubdb_table` and `hubdb_table_column`.
- HubDB import from `hs hubdb fetch` JSON, HubDB v3 API JSON and CSV; `hubdb pull` from the live API.
- The `hublocal` CLI: `render` and `hubdb list|import|query|pull`.

### Changed (to match HubSpot, as checked on a live portal)

- HubDB filters: `ne`, `nin` and `not_like` no longer return rows whose cell is
  empty; `like` and `not_like` are a plain case-sensitive "contains", with no
  wildcards; `ne` and `nin` on MULTISELECT and `ne` on FOREIGN_ID compare the
  cell's whole value; `hs_child_table_id` filters as 0 when there's no child
  table. Filters HubSpot answers with no rows now do the same, with a warning:
  `in`/`nin` on text, currency, boolean and date columns, `nin` on FOREIGN_ID,
  an option or foreign row that doesn't exist, and a badly encoded `%`.
- HubDB dynamic pages (#36, #141), checked on published pages: a table's
  `dynamicMetaTags` mapping sets `page_meta`'s description and featured image
  on row pages (`content` keeps the page's own); on a child row page,
  `dynamic_page_hubdb_table_id` is the child table's id, and `content.name`
  and `page_meta.name` are the child row's name.
- `page_meta`'s title, description and name are HTML-escaped, and
  `content.title` is the page's HTML title on a pulled page.
- Filters, tests and operators were compared with Jinjava over some 26,000
  combinations of values and arguments, and the differences checked on a
  portal. Templates that relied on the old, more forgiving behavior print
  something else now, as they do on HubSpot:
  - A filter without an argument it needs renders nothing (`x|replace("a")`).
  - `add`, `multiply`, `divide`, `sum` and `abs` are exact decimal arithmetic,
    and `float` gives a 32-bit float.
  - `default` turns a number or boolean default into text, and `sum` reads its
    first argument as the number to start from, not the attribute.
  - `sha256`, `base64encode`, `base64decode`, `escape_json` and the tests `null`, `list`,
    `callable`, `macro`, `safe` and `escaped` aren't in HubL, and render nothing.
  - `is iterable`, `is lower`, `is in` and other tests are as strict as
    HubSpot's.
  - Filters keep the `|safe` mark but never add it (`xmlattr`, `render` and
    `sanitize_html` used to), and safe text isn't a string: `(x|safe) + 1`
    renders nothing.
  - `[1] + 2` appends, `7 / 0` prints `Infinity`, and a dict with two or more
    keys in parentheses is a list.
- **Macros** read variables from the scope they're called in, as Jinjava's
  do, not the one they were defined in. A helper macro imported into a
  module's `module.html` now sees `module`, and a loop variable at the call
  wins. A macro from another file also sees that file's top-level variables,
  and an imported file's top-level code can read the importer's variables.
  A parameter left out with no default no longer hides a variable of the
  same name.
- **Printed text is rendered again:** when `{{ ... }}` prints text that holds
  `{{` or `{%`, that text is rendered as HubL, as Jinjava and HubSpot do
  (`{% set a = 'width="{{ w }}"' %}<img {{ a }}>` prints the width). See
  [Printed text is rendered again](docs/fidelity.md#printed-text-is-rendered-again).
- **Includes:**
  - A bare include path (`partials/x.html`) resolves from the root only.
  - A missing include leaves `<!-- Missing Template at Path: '...' -->`.
  - `{% set %}` inside an include stays visible to the caller.
  - A template's leading `templateType:` annotation comment, and the
    whitespace after it, is left out of the page for an included template,
    an extended layout and the page template, as on a page served by HubSpot.
    Other comments at the top stay.
- **Page-blanking errors:** `{% set a, b = [1, 2] %}` and `{% ifchanged %}`
  without a variable render an empty page, as HubSpot does.
- **HubDB values:**
  - BOOLEAN is `1`/`0`.
  - Options print as `{id=1, name='alpha', order=0, label='Alpha'}`.
  - LOCATION is `{lat, lon, type}`.
  - IMAGE keeps the `fileId` the HubDB API returns, and prints as HubSpot's
    `Image{width=710,height=442,url='...',altText='...',fileId=123}` instead
    of a dict (seen on a live page).
  - Empty cells (including an empty MULTISELECT) are `none`.
  - `hs_child_table_id` is `0` when there's no child table.
  - An unknown table returns nothing; a missing row id returns an empty, truthy row.
- **Filters:**
  - `format_currency_value` ignores positional arguments and reads
    `locale=`, `currency=`, `maxDecimalDigits=`, `minDecimalDigits=`.
  - `escapejs` escapes `< > & '` as `\uXXXX`; `escapejson` escapes non-ASCII.
  - `round(n)` keeps `n` decimals (`9.50`).
  - `truncatehtml` puts top-level blocks on their own lines.
- **Tests and dates:**
  - `none is defined` is false (Jinjava treats null as undefined).
  - With no time zone given, the Java pattern letter `z` prints `Z`.

### Fixed

- `{% set %}` in a `{% for %}` body lasts until the loop ends, so the next pass
  sees it (#140). A none value in a loop or macro no longer hides the outer
  variable, and `loop` is one object that's updated on each pass.
- `split` keeps the rest as written when it reaches its `limit`, and splits on
  any whitespace without a separator (#140). `upper`, `lower` and `capitalize`
  leave values that aren't strings alone, and `title` splits words at
  whitespace only.
- `sort` keeps dicts, lists and `.items()` pairs in their input order, and a
  list with a `none` item (or an item without the sort attribute) renders
  nothing with a warning, as in Jinjava (#136). It used to sort them.
- A link to a page that isn't loaded keeps `href_with_scheme` when `href` was
  never saved; syntax errors name their place once, not twice (#136).
- A theme field named `body` (or `name`) warns too, as a module's does: a
  portal refused a theme with one ("field name cannot be 'body'"), and the
  module warning now quotes that error.
- A module's `hubdbrow` value with no `id` is `none`, a row that isn't loaded
  has empty `columns`, and a link to a page that isn't loaded keeps its
  `href_with_scheme` with `href` none, as a portal printed them.
- Inside a module, a built-in tag with a name gets the module's name first in
  its wrapper id (`hs_cos_wrapper_<module>_<name>`), as a portal showed for
  `text`, `rich_text`, `inline_rich_text` and `menu`.
- A template loses the whitespace at the end of its file, as a portal showed
  for included files (`x\n\n` printed as `x`).
- `escape_url` follows what a portal renders (#85): an `http(s)` URL is
  normalized (`http://example.com` gives `http://example.com/`), `&` is `&amp;`,
  a `/`, `#` or `?` path is kept as written, and anything that isn't a valid
  `http(s)`, `mailto` or `tel` URL or such a path (`page.html`, `javascript:...`,
  a number) gives `""`. Checked with nine portal cases.
- File Manager images on the portal's own CDN
  (`<portal>.fs1.hubspotusercontent-<hublet>.net/hubfs/<portal>/...`) get the
  resized `src`, `srcset` and `sizes` too, on the site's domain, as on a
  published page; a fractional `height` is dropped. An `<img>` inside another
  tag's attribute is no longer rewritten (it broke the markup), nor are
  non-HTML templates, folder paths or `/HUBFS/`.
- An `<img>` of a File Manager file (`https://<domain>/hubfs/…`) with a
  `width` now gets the resized `src`, `srcset` and `sizes` a published HubSpot
  page gives it, wherever it is on the page: rich text, a template or a
  module (#110). The URLs go on the site's `domain`. SVGs, images without a
  `width`, and other URLs are left alone. See docs/templates.md.
- A module's CSS (`module.css`, and anything its `module.html` requires
  with `require_css`) now comes after the stylesheets the template requires,
  wherever the template requires them (#109). A layout that called
  `require_css` at the end of the body, after the modules, put the module CSS
  first, so a module rule lost a tie with a theme rule of the same
  specificity that it wins on HubSpot.
- `render --page` and `serve` for a page built on one of HubSpot's own themes
  (`@hubspot/growth/...`) or a marketplace theme say so and how to render it
  anyway, instead of only that the template isn't under `--root`.
- A module field named `name` or `body`, at any depth, now warns (an error under
  `--strict`), naming the module's `fields.json` and the field's path (#98).
  It still renders locally, but HubSpot refuses to upload the module ("field
  name cannot be 'name'"). Other names HubSpot may reserve are listed in
  docs/fidelity.md as unverified.
- Theme font fields (#94): `.style` is no longer empty for a font that
  inherits its family from another field through `inherited_value`
  (`property_value_paths` or `default_value_path`, followed for every theme
  field type). A family name with a space is quoted (`'Example Sans'`), and the
  variants `regular` and `italic` give `font-weight: normal`, as on a
  published page. A font size given as `{"value": 16, "units": "px"}` goes
  into `.css` as `16px`. Proposed portal case `theme_font_style_inherited`,
  with the `hl_theme_font` fixture theme (skipped until rendered on a portal).
- A bare `{% import './file' %}`, with no `as`, no longer stops the render
  with `Expected "as"` (#93). As in Jinjava, the file's macros and top-level
  variables go into the current scope and its output is dropped. Proposed
  portal case `hs_bare_import` (skipped until rendered on a portal).
- `hublocal serve` renders `.css` files under `--root` through HubL, with the
  page's theme, site and variables, as HubSpot renders design manager
  stylesheets (#92). A stylesheet made of `{% include %}` lines or using
  `{{ theme.… }}` values used to reach the browser unrendered. A module's own
  `module.css` and JavaScript files are still served as they are.
- `hublocal serve` renders `.css` and `.js` files under `--root` through HubL,
  with the page's theme, site and variables, as HubSpot renders design
  manager stylesheets and scripts (#92). A stylesheet made of `{% include %}`
  lines or using `{{ theme.… }}` values used to reach the browser unrendered.
  A module's own `module.css` and `module.js`, and `node_modules`, are still
  served as they are.
- A `{% module %}` argument that is a dict or list holding variables or
  expressions (`settings={"category": {"id": cat_id}}`,
  `hero={"src": row.image.url|escape_url}`) is evaluated in the template's
  scope, as on a published page. It used to stay text, so every
  `module.settings.*` read warned `Cannot resolve property ... on string`.
- `escape_url` keeps the shape of an `http`, `https`, `mailto`, `tel` or
  relative URL, as a published HubSpot page does, encoding only characters a
  URL can't hold. It percent-encoded the whole string, so image `src` and link
  `href` values passed through it broke locally (#85).
- Module field values, as on a published page: a `hubdbrow` value gets
  `table_id` from the field's `table_name_or_id`, so
  `hubdb_table_row(row.table_id, row.id)` finds the row, and `columns` (the
  row from the local HubDB database, as `hubdb_table_row` gives it, with a
  warning when it isn't loaded); and a `link` or `url`
  value of type `CONTENT` (a `content_id` with no `href`) gets `href` and
  `href_with_scheme` from the linked page in the content store, with a warning
  when the page isn't loaded. Values merged into a group get the extra keys
  of their field types too. Proposed portal cases `module_hubdbrow_table_id`
  and `module_hubdbrow_and_content_link_args`, with the `hl_refs` fixture module
  (skipped until rendered on a portal).
- Built-in tags with no name inside a module's `module.html` (`{% menu %}`,
  `{% form %}`, `{% text %}`, ...) take the module's name and `_` as their
  wrapper id, as on a published page, instead of `hs_cos_wrapper_` or `menu_<id>`.
- `{% menu %}` renders HubL inside its quoted arguments
  (`id="{{ module.menu_field }}"`), and with `id=` its `data-sitemap-name` is
  `default` (or `site_map_name`), not the chosen menu's name.
- Importing HubDB v3 API rows failed on row metadata such as `isSoftEditable`
  (this affected `hubdb pull` too).
- `escapejs` split characters outside the Basic Multilingual Plane incorrectly.
