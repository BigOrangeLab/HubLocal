# HubDB

**HubL**ocal replaces HubSpot's HubDB with a local SQLite file, so HubDB-driven
templates render offline, quickly and with predictable data. Templates use the
same HubL functions and query strings as on HubSpot.

## Overview

```
 HubDB API ───────┐
 hs hubdb fetch ──┼──▶  hublocal hubdb pull / import  ──▶  hublocal.sqlite  ──▶  hubdb_table_rows(...) in templates
 CSV ─────────────┘
```

`hublocal render` uses `./hublocal.sqlite` unless you pass `--db`. In code,
pass `providers: { hubdb: new SqliteHubDb(path) }` to `createHublEnvironment`.

## HubL functions

### `hubdb_table_rows(table, query?)`

Returns a list of rows. `table` is a table name or numeric id. `query` is a
HubDB query string (see below).

```jinja
{% for row in hubdb_table_rows("team", "department=Engineering&active=true&orderBy=-years&limit=10") %}
  <h3>{{ row.full_name }}</h3>
  <img src="{{ row.photo.url }}" alt="{{ row.photo.altText }}">
  <p>{{ row.department.name }} · {{ row.skills|map(attribute="name")|join(", ") }}</p>
{% endfor %}
```

### `hubdb_table_row(table, row_id)`

Returns one row by `hs_id`. If there's no such row, HubSpot returns an
**empty row that is still truthy** (`hs_id` is `0`, every column is `none`, and
it prints as `{id=0}`). **HubL**ocal does the same and warns, so test
`{% if row.hs_id %}`, not `{% if row %}`.

### `hubdb_table(table)`

Table metadata: `id`, `name`, `label`, `columns`, `row_count`, `created_at`,
`updated_at`, `published_at`, `use_for_pages`, `allow_child_tables` and
`enable_child_table_pages`.

### `hubdb_table_column(table, column)`

Column metadata: `id`, `name`, `label`, `type`, `options`, `foreign_table_id`,
and `getOptionByName(name)`.

```jinja
{% set dept = hubdb_table_column("team", "department") %}
<select>{% for o in dept.options %}<option value="{{ o.id }}">{{ o.label }}</option>{% endfor %}</select>
```

### Errors

These match what HubSpot returns, plus a warning so a typo doesn't go unnoticed:

| Problem | Returns |
|---|---|
| The query names a column that doesn't exist | an empty list (prints `[]`) |
| The table doesn't exist | nothing (`none`; prints as an empty string) |
| `hubdb_table_row` with an id that doesn't exist | an empty, truthy row (see above) |

If no HubDB database is configured, every call warns `no HubDB data source configured`.

HubSpot documents a limit of 10 calls per page for each of `hubdb_table_rows`,
`hubdb_table_row` and `hubdb_table`. **HubL**ocal counts each function's calls
across the whole page (layouts, includes and modules) and warns at the 11th, with
its `template:line`, so `--strict` fails on it. It still returns every result,
because it isn't confirmed that published pages drop the extra calls (see
[fidelity](fidelity.md)). The usual cause is a `hubdb_table_row()` inside a loop;
one `hubdb_table_rows(table, "hs_id__in=1,2,3")` call replaces it.

## Rows

Every row has these system fields:

| Field | Description |
|---|---|
| `hs_id` | Row id (number). |
| `hs_path` | Page path, used for dynamic pages. |
| `hs_name` | Page title. |
| `hs_child_table_id` | Child table id, or `0`. |
| `hs_created_at`, `hs_updated_at` | Epoch milliseconds. |

Each column is also available as `row.column_name` or `row["column_name"]`.
The values look like this, as checked against a live portal:

| Column type | Value in HubL | Prints as |
|---|---|---|
| `TEXT`, `RICHTEXT`, `URL`, `CODE` | string | the text |
| `NUMBER`, `CURRENCY` | number: whole numbers are integers, others floats | `12`, `12.5` |
| `BOOLEAN` | the **number** `1` or `0`, not `true`/`false` | `1` |
| `DATE`, `DATETIME` | epoch milliseconds, so use the date filters: `row.starts\|format_datetime` | `1796256000000` |
| `SELECT` | an option with `id` (a number), `name`, `label`, `order` and `type` (`"option"`) | `{id=1, name='alpha', order=0, label='Alpha'}`; usually you print `row.col.name` |
| `MULTISELECT` | a list of options; `row.col\|map(attribute="name")\|join(", ")` | `[{id=1, ...}, ...]` |
| `IMAGE` | `{url, width, height, altText, fileId, type: "image"}`; print `row.col.url` | `Image{width=710,height=442,url='https://...',altText='...',fileId=123}` (no spaces, text unescaped) |
| `LOCATION` | `{lat, lon, type: "location"}` (there is no `long`) | `{lat=42.36, lon=-71.06}` |
| `FOREIGN_ID` | a list of the **referenced rows** from the foreign table, each a full row | |
| `VIDEO`, `FILE`, `HUBSPOT_USER` | object, stored as given | |
| empty cell, including an empty `MULTISELECT` | `none`, which also means `is defined` is false | nothing |
| empty `FOREIGN_ID` | an empty list: its length is 0 and a loop over it prints nothing, as on a portal | `[]` (not checked) |

The IMAGE print form was copied from a live HubSpot page. How an image with no
alt text or file id prints wasn't checked; **HubL**ocal prints `null` for a
missing width, height or file id and `'null'` for missing text, as Java's
string concatenation would. An image imported as a bare URL has no size or file
id, so it prints `width=null,height=null` and `fileId=null`.

Because BOOLEAN values are numbers, `{% if row.active %}` works, but
`row.active == true` doesn't (comparing a number with a boolean is an error in
HubL). Write `row.active == 1`, or just `row.active`.

Printing a whole row (`{{ row }}`) shows HubSpot's internal object, which
**HubL**ocal doesn't imitate. Print fields instead.

## Query language

A query is a URL-style string of `key=value` pairs joined with `&`. A leading
`&` or `?` is ignored, and values are URL-decoded.

### Filters

`column=value` or `column__operator=value`. Several filters are combined with AND.

| Operator | Column types | Meaning |
|---|---|---|
| `eq` (default) | all but IMAGE, LOCATION, VIDEO, FILE and HUBSPOT_USER | Equals. For SELECT, matches an option's name or id. For MULTISELECT, `a,b` matches exactly that set. |
| `ne`, `neq` | as for `eq` | Not equal. An empty cell never matches. For MULTISELECT and FOREIGN_ID, `a,b` leaves out only cells holding exactly that set. |
| `contains` | text types | Substring, case-sensitive. For MULTISELECT/FOREIGN_ID: has **all** of the comma-separated values. |
| `icontains` | text types | Substring, case-insensitive (including non-ASCII letters). |
| `startswith` | text types | Prefix. |
| `like`, `not_like` | text types | Contains, or doesn't contain, the text; case-sensitive. There are no wildcards: `%`, `_` and `*` are ordinary characters. An empty cell matches neither. |
| `lt`, `lte`, `gt`, `gte` | number, currency, date, datetime, text | Comparisons. Dates must be epoch milliseconds, as on HubSpot, where `started__gt=2026-01-01` returns no rows. Build the value with `unixtimestamp`: `"started__gt=" ~ ("2026-01-01"\|strtodate("yyyy-MM-dd")\|unixtimestamp)` (HubSpot's `unixtimestamp` won't take a string directly). |
| `in` | NUMBER, SELECT, MULTISELECT, FOREIGN_ID, `hs_id` | Is one of a comma-separated list. For MULTISELECT and FOREIGN_ID: has **any** of them. |
| `nin` | NUMBER, SELECT, MULTISELECT, `hs_id` | Isn't one of the list; an empty cell never matches. For MULTISELECT it compares the cell's whole value, so `tags__nin=a` still returns a row tagged `a` **and** `b`. |
| `is_null`, `not_null` | all | Whether the cell is empty; the value is ignored (`photo__not_null=`). For IMAGE, LOCATION, VIDEO, FILE and HUBSPOT_USER columns these are the only filters (plus [`geo_distance`](#geo-distance) for LOCATION). |

HubSpot has no `range` or `not_in` operator, whatever other summaries say:
`price__range=1,5` is read as a column named `price__range`, which doesn't
exist, so the call returns nothing (**HubL**ocal warns). Write
`price__gte=1&price__lte=5`, or `nin`.

HubSpot returns **no rows at all**, without an error, for these filters.
**HubL**ocal does the same and warns:

- `in` or `nin` on a text, currency, boolean or date column (`hs_path` and `hs_name` are text), and `nin` on FOREIGN_ID.
- `ne` on an IMAGE or LOCATION column (**HubL**ocal treats every other comparison on them the same way).
- `ne`, `in` or `nin` naming an option or foreign row that doesn't exist, even beside ones that do. Option names are case-sensitive.
- `ne`, `in` or `nin` with no value on a NUMBER, SELECT or MULTISELECT column.
- A `%` that isn't a URL escape anywhere in the query (`title=100%`). Write `%25`, or put values through `|urlencode`.

To include rows with empty cells in a "not equal" list, check the value in the
template instead of the query: `{% if row.status.name != "closed" %}`.

BOOLEAN values accept `true`, `1` and `yes` (anything else counts as false).
System columns (`hs_id`, `hs_path`, `hs_name`, `hs_child_table_id`,
`hs_created_at`, `hs_updated_at`) can be filtered too. `hs_child_table_id` is
`0`, not empty, for a row with no child table.

### Sorting and paging

| Key | Description |
|---|---|
| `orderBy=column` / `orderBy=-column` | Ascending or descending. Repeat it, or comma-separate, for more than one sort key. Text sorts ignore case; SELECT sorts by option name. Rows with equal keys keep their insert order. |
| `limit=N` | At most N rows. Default 1000, maximum 10000. |
| `offset=N` | Skip N rows. |

`sort` and `order_by` are accepted as aliases for `orderBy`.

### Geo distance

For LOCATION columns:

```jinja
{# offices within 25 miles of a point, nearest first #}
{% set near = hubdb_table_rows("offices",
     "geo_distance(location,42.36,-71.06,MI)__lt=25&orderBy=geo_distance(location,42.36,-71.06,MI)") %}
```

`geo_distance(column, lat, long, unit)` uses the haversine formula. Units are
`MI` (default), `KM`, `M`, `FT` and `NM`. It works with `eq`, `ne`, `lt`, `lte`, `gt`
and `gte` (there is no `range`, as above), and in `orderBy` (`-geo_distance(...)` for
farthest first).

In a template, `row.location|geo_distance(lat, long, unit)` gives one row's distance; see
[Filters and tests](filters-and-tests.md).

### Testing queries

```console
hublocal hubdb query team "department=Engineering&orderBy=-years"
```

This prints the matching rows as JSON, as they're stored: BOOLEAN cells show
`true`/`false` and option ids are strings. Templates see the values in
[Rows](#rows).

## Importing data

### From `hs hubdb fetch`

```console
hs hubdb fetch <table-id> team.json
hublocal hubdb import team.json
```

This file format (`name`, `label`, `columns`, `rows[]` with `path`, `name` and
`values`) can be imported unchanged, but **it has no table id and no row ids**.
**HubL**ocal makes new ones up, and warns. That breaks templates that look tables
or rows up by HubSpot id (`hubdb_table_rows(1234567)`, `hubdb_table_row(t, 42)`),
FOREIGN_ID columns (they hold the target rows' HubSpot ids) and
`hs_child_table_id`. `--id 1234567` sets the table id, but row ids are still
missing. For themes that use ids, use [`hubdb pull`](#pulling-from-hubspot)
or API JSON instead.

### From HubDB API JSON

A table object from `GET /cms/v3/hubdb/tables/{table}`, with a `rows` or
`results` array from `/rows`, imports the same way. Numeric `id`s are kept, so
FOREIGN_ID references between imported tables keep working. You can also import
an array of tables, or `{ "tables": [...] }`, in one go.

### From CSV

```console
hublocal hubdb import products.csv --name products --type Category=SELECT --type Tags=MULTISELECT
```

- The first row is the header. Header text becomes the column label, and its
  lowercased, `snake_case` form becomes the column name (`On Sale` → `on_sale`).
- Columns named `hs_path`, `hs_name` or `hs_id` (in any case), or `path`, `name`
  or `id` (lower case only, since `Name` is often a data column), fill the
  system fields. Two headers that make the same column name are an error. If there's a `hs_path` or `path` column, the table is marked
  `useForPages`.
- If you don't set a type with `--type`, it is inferred from the values in that
  column:

| Values | Inferred type |
|---|---|
| all `true`/`false` | `BOOLEAN` |
| all numbers, none with a leading zero | `NUMBER` (`02134` stays `TEXT`) |
| all `YYYY-MM-DD` | `DATE` |
| all `YYYY-MM-DD HH:MM...` | `DATETIME` |
| all image URLs (`.png`, `.jpg`, ...) | `IMAGE` |
| all `http(s)://` URLs | `URL` |
| any value containing HTML tags | `RICHTEXT` |
| anything else | `TEXT` |

- SELECT and MULTISELECT options are created as they're first seen. In a
  MULTISELECT cell, separate the values with commas (wrap the cell in quotes).

### Value formats when inserting

When importing JSON or calling `insertRows`, these value forms are accepted:

| Type | Accepted values |
|---|---|
| `SELECT` | option name, label or id, or `{id}` / `{name}` |
| `MULTISELECT` | array of those, or a comma-separated string |
| `IMAGE` | URL string, or `{url, width, height, altText, fileId}` |
| `LOCATION` | `"lat,long"`, or `{lat, long}` (also `lon` or `lng`). Both numbers are required. |
| `FOREIGN_ID` | array of row ids or `{id, name}`, or a comma-separated string |
| `DATE`, `DATETIME` | epoch milliseconds, `YYYY-MM-DD`, an ISO 8601 date-time or a `Date`. A string with no zone is UTC. A space can replace the `T`, and the zone can be `Z`, `UTC` or an offset (`2026-01-02 10:30:00+00:00`, as SQL exports write it). Any other format (`12/3/26`, `Dec 3`) stops the import with an error naming the row. |
| `BOOLEAN` | `true`/`false`, `1`/`0`, `"yes"`/`"no"` |

Put column values under `values` when a column is called `name`, `path` or `id`,
because at the top level of a row those words mean the system fields.

## Pulling from HubSpot

```console
hublocal hubdb pull --all --account my-portal          # every table, with the HubSpot CLI's login
hublocal hubdb pull team --account my-portal
HUBSPOT_ACCESS_TOKEN=pat-na1-... hublocal hubdb pull 1234567 --draft
```

This fetches the table schema and every row page by page, then replaces the
local copy, keeping HubSpot's ids. With `--account`, requests go through
`hs api`, so **HubL**ocal never handles a key; otherwise the token needs the `hubdb`
scope. In code: `await pullTable(db, 'team', { token })`,
`await pullAllTables(db, { get: hsCliApi('my-portal') })`, or pass your own
`get(path)` function (handy for tests).

## Storage layout

You can open `hublocal.sqlite` with any SQLite tool:

| Table | Contents |
|---|---|
| `hubdb_tables` | One row per table: id, name, label, flags, timestamps. |
| `hubdb_columns` | One row per column: type, options (JSON), foreign table id, position. |
| `hubdb_rows_<id>` | The rows: `hs_*` system columns, `hs_order`, then one column per HubDB column. Structured types are JSON text. |

Editing values directly in SQLite works; keep JSON columns valid JSON. Prefer
re-importing for structural changes.

## Dynamic pages

On HubSpot, a page whose data source is a HubDB table lists the table at its
own path (`/events`) and shows one row at `/events/{hs_path}`. If the table
allows child tables, a row whose `hs_child_table_id` names one also gets
`/events/{hs_path}/{child hs_path}`. The template sees:

| Variable | Listing page | Row page | Child row page |
|---|---|---|---|
| `dynamic_page_route_level` | `0` | `1` | `2` |
| `dynamic_page_hubdb_table_id` | the page's table id | the same | the child table's id |
| `dynamic_page_hubdb_row` | none | the row | the child table's row |

Rows are found by `hs_path`, and they look the same as `hubdb_table_row`
rows. A path with no row is HubSpot's 404 page.

Render one page with `hublocal render page.html --hubdb-table events
--hubdb-path boston` (leave out `--hubdb-path` for the listing page). With
`hublocal serve`, add `hubdbTable` to a route, as in `{"/events":
{"template": "templates/event.html", "hubdbTable": "events"}}`; in a site file,
set `"dynamicPage": {"table": "events", "path": "boston"}` (for `render`; the
flags replace it, and `serve` takes dynamic pages only from routes). A name in
`variables` replaces these values, as it replaces any global. In `serve`, a
URL below a dynamic route that has no row is still checked against templates
and theme files before the 404, so `/events/main.css` can be a file.

A dynamic page pulled with `content pull` knows its table: `hublocal render
--page /events/boston --root .` renders the row `boston` with the values saved
in the page's editor (see [Rendering a pulled page](content.md#rendering-a-pulled-page)).

In a template preview, where there's no dynamic page, all three variables
are undefined, as on HubSpot (checked on a portal). On a published dynamic
page, the listing page and its row pages give the values above, checked with
`oracle/hubspot/dynamic-check.ts` (#36): the table id (a number), the route
level, the row and its columns, `hs_child_table_id`, the listing's rows, child
row pages, and `request.path_param_dict` `{}`. `hs_path` matches ignoring case.

On a row page (and a child row page), the page title is the row's `hs_name`:
`page_meta.html_title` and `content.html_title` both give it. The listing
page keeps the page's own title, and so does a row whose `hs_name` is empty.
`content.title` follows it too. `content.name` (and `content.label`, and
`page_meta.name`) stay the page's name on a row page, and are the child row's
`hs_name` on a child row page. As on any published page, `content.name` is in a
meta-field wrapper (`<span id="hs_cos_wrapper_name" ...>`) when a pulled page is
rendered, with the name inside it not escaped; `page_meta.name` has no wrapper.

A table can map columns to meta tags (`dynamicMetaTags`, set in HubDB's table
settings and kept by `hubdb pull` and `hubdb import`). On a row page the mapped
values reach `page_meta` only; `content` keeps the page's own:

| Mapping | `page_meta` | `content` |
|---|---|---|
| `DESCRIPTION` | `meta_description` is the row's value | `meta_description` is the page's |
| `FEATURED_IMAGE_URL` | `featured_image_url`, `featured_image_width` and `featured_image_height` are the row image's; `featured_image_alt_text` is empty, even if the image has alt text | `featured_image` and its alt text are the page's |

A row whose mapped cell is empty uses the page's own values. A child row page
uses the child table's mapping, not the parent's. On HubSpot the `og:` and
`twitter:` tags in `standard_header_includes` follow `page_meta`; **HubL**ocal
doesn't write those tags.

## Not yet supported

- Draft and published versions of the same table locally. A local table is
  whichever version you imported.
