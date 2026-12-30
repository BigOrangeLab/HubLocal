# hublocal plan

A GPL-3.0-or-later engine that renders HubSpot HubL templates locally, with
SQLite stand-ins for HubDB and other HubSpot data.

## Decisions

- **TypeScript on Node 24.** Node runs `.ts` files directly (type stripping), so
  there's no build step during development. `node:sqlite` is built in, so there
  are no native modules. Theme developers already have Node because of the `hs` CLI.
- **Our own parser and evaluator, made to behave like Jinjava rather than Jinja2.**
  HubSpot renders HubL with Jinjava (Apache-2.0) plus extensions it hasn't open
  sourced. The two engines disagree often, so we match Jinjava and test against
  it (see "Fidelity").
- **The engine never makes network calls.** Every HubL function that reads
  outside data asks a provider (`src/providers/types.ts`). Each provider has
  three possible backends: SQLite (local work), fixtures (tests), and a recorder
  that copies data from HubSpot's API into SQLite.
- **Single package, split by folder** (`src/core`, `src/hubl`, `src/providers`,
  `src/cli`, `src/server`). This replaces the separate packages first
  proposed, and can be split later if needed.
- **License:** GPL-3.0-or-later. That keeps us compatible with Apache-2.0
  Jinjava if we ever port code from it. Don't copy HubSpot's documentation into
  the repo, and keep "HubSpot" out of the package name.

## Fidelity

`oracle/` runs every case in `oracle/cases.json` through real Jinjava (Docker
or CI) and compares the output with hublocal's (`npm run oracle`). Where
HubSpot would error or silently drop output, hublocal produces the same output
**and** records a warning, so problems show up locally before you deploy.

Jinjava behaviors this has already pinned down, many of them different from Jinja2:

| Behavior | HubL / Jinjava |
|---|---|
| `{% for x in dict %}` | iterates **values** |
| `{% for c in "abc" %}` | runs once, with the whole string |
| `for … else`, `for … if`, `{% filter %}`, `{% with %}`, `call(args)` | not supported |
| `l[::-1]`, `l.0`, `a < b < c` | syntax errors |
| `'1' + 1` | `"11"` (any string means concatenate) |
| `x and y` / `x or y` | boolean / first truthy operand |
| `not a == b` | `(not a) == b` |
| `-7 % 3` | `-1` (Java remainder); `//` floors |
| `4 / 2`, `1.0` | `2.0`, `1.0`: integers and floats are separate types |
| `{{ -x }}` | the leading `-` is dropped |
| printing a list / dict | `[1, a, null]` / `{a=1}` |
| unknown filter | renders nothing |
| `strtotime` | the format must include a timezone |
| `slice(n)` | chunks of n items; `batch` pads with null |

The known differences we accept are listed in `oracle/known-differences.json`.

## Milestones

1. **Core engine.** Done.
   - Lexer, parser and evaluator; inheritance, include, import, macros, call.
   - About 100 filters and 40 tests; date formatting (strftime and Java patterns).
   - Jinjava comparison suite: 549/573 match, and the rest are documented.
   - HubSpot-portal comparison: 1225/1247 match, and the rest are documented.
2. **HubL globals and functions.** Done, except stand-ins for what needs HubSpot's servers (#38).
   - Functions: `today` (a ZonedDateTime), `unixtimestamp`, `local_dt` and `year` in the portal's zone, `type`, `resize_image_url`, `get_asset_url` and `require_css`/`require_js` collection (done), `color_variant` (done), `menu` and `{% menu %}` from the site config (done, flat menus checked on a portal), `cta` (a stand-in, done), `load_translations` (done, checked on a portal), `content_by_id`/`file_by_id`/`follow_me_links` (done; pages and files checked on a portal, social links still to check, #50) and `blog_*` (done, see milestone 5).
   - Page and site variables: `content`, `request`, `page_meta`, `hub_id`, `html_lang`, `builtin_body_classes`, the editor flags, `site_settings` and `brand_settings`, from `--site` (done, shapes checked on a portal).
   - The HubSpot-only filters and functions that need no data: `convert_rgb`, `format_currency`, `color_contrast`, `locale_name`, `to_local_time` (done; see docs/hubl-coverage.md for the rest).
3. **Themes.**
   - Modules: `module.html` with defaults from `fields.json` and the tag's arguments (done, checked on a portal); module CSS/JS and `module_block` (done).
   - `dnd_area`/`dnd_section`/`dnd_row`/`dnd_column`/`dnd_module`, rendered from the template's layout (done, checked on a portal).
   - Partials; `theme` settings from `fields.json` (done, checked on a portal).
   - Dev server with file watching, live reload and an error overlay (done: `hublocal serve`, with HubDB dynamic pages and blog routes).
4. **HubDB.** Done.
   - SQLite store and the query language, including SELECT/MULTISELECT, foreign IDs and geo_distance (filters checked on a portal).
   - `hubdb_table_rows`, `hubdb_table_row`, `hubdb_table`, `hubdb_table_column`.
   - Import from `hs hubdb fetch` JSON, API JSON and CSV; `hubdb pull` from the live API.
   - Dynamic pages and child-table pages: done (`dynamic_page_hubdb_row`, `dynamic_page_hubdb_table_id`, `dynamic_page_route_level`; `render --hubdb-table`, `hubdbTable` routes). Checked on published pages, with titles, meta tags and child rows (`oracle/hubspot/dynamic-check.ts`, #36).
5. **Other providers.**
   - CRM: `crm_object(s)`, `crm_associations`, `crm_property_definition(s)`, stored as a generic SQLite object store, with `crm pull`/`crm import` (done, checked on a portal).
   - Blogs: `blog_*` functions and listing/post pages from a SQLite store, with `blog pull`/`blog import` (done in #123, for #34; functions, fields, listing pages and post pages checked on HubSpot: template previews of a real blog and a live test blog).
   - Forms and CTAs: a placeholder today; local stand-ins are open (#38). Per-route `request` and `contact` come from `--site` (done).
   - A recorder for each: `hubdb pull`, `crm pull`, `content pull`, `blog pull` (done).
   - Pages pulled from HubSpot, rendered with the values saved in the page editor (done, compared with published pages).
6. **Email templates and polish.**
   - Email templates: `pageType: "email"` gives the email variables, recipient tokens and wrappers (#41, checked on a portal).
   - Documentation site on GitHub Pages, built from `docs/` by `website/build.ts`.
   - Not doing: a build step for publishing to npm (#40 and #65, closed December 2026). Install from a clone with `npm link`.

**Not planned:** the drag-and-drop editor, HubSpot's tracking scripts, form submissions, serverless functions.

## Settled against a real portal

These were open questions until `oracle/hubspot/` rendered them on a test
portal (December 2026). The answers are now in the code, the tests and
`oracle/hubspot-results.json`:

- `format_currency_value` ignores positional arguments. It reads only
  `locale=`, `currency=`, `maxDecimalDigits=` and `minDecimalDigits=`, and
  otherwise uses the portal's locale and currency.
- The portal's locale drives `format_number`, the date filters and even
  `|int`/`|float` parsing. Hence the `locale` and `currency` options.
- HubDB NUMBER prints `12` or `12.5`, and BOOLEAN is the number `1`/`0`.
  Options print as Java objects. An empty MULTISELECT is `none`.
- FOREIGN_ID returns a list of the foreign rows.
- An unknown column returns `[]`; an unknown table returns nothing. A missing
  row id returns an empty, truthy row.
- `{% set %}` inside an include leaks into the parent.
- A bare include path resolves from the root only. A missing include leaves an
  HTML comment.
- A few errors (`{% set a, b = [1, 2] %}`, `{% ifchanged %}`) blank the whole
  page.
- HubSpot runs a newer Jinjava than 2.8.3: `reverse` returns a list, and
  `escapejs` escapes `< > & '`.

## Still open

- What `follow_me_links()` returns on a portal with a connected social account
  (#50).
- How HubDB VIDEO, FILE and HUBSPOT_USER values print, how an IMAGE without alt
  text or a file id does, and how an empty FOREIGN_ID prints (its length is 0,
  and `is_null` matches it).
- The points docs/ marks as "not checked" or "assumed".
- Whether a page's own language (rather than the portal's) changes the locale.
