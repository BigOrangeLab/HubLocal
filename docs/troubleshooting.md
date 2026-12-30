# Troubleshooting

## Warnings

Warnings mean "this is what HubSpot would do too, but it's probably not what you
meant." Each one includes the template and line number. Use `--strict` (CLI) or
`strict: true` (API) to turn them into errors.

| Warning | Cause | Fix |
|---|---|---|
| `Unknown filter "x"` | The filter doesn't exist in HubL; the expression renders nothing. | Check the spelling, or see [filters-and-tests.md](filters-and-tests.md). There are no `min` or `max` filters, for example. |
| `Unknown tag "x"` | The tag isn't HubL, or **HubL**ocal doesn't support it yet (see the [roadmap](../PLAN.md)). | `filter` and `with` aren't HubL. |
| `Unknown test "x"` | The test doesn't exist. | See [the list of tests](filters-and-tests.md#tests). |
| `Chained comparisons (a < b < c) are not supported by HubL` | HubL allows one comparison per expression. | Write `a < b and b < c`. |
| `HubL ignores the leading "-" in "{{ -x }}"` | Jinjava reads the `-` as whitespace control. | Write `{{ 0 - x }}` or `{{ (-x) }}`. |
| `"..." is not a valid attribute; use [0]` | `list.0` isn't HubL. | Write `list[0]`. |
| `Slice steps ... are not supported by HubL` | `[::2]` and `[::-1]` aren't HubL. | Use the `reverse` filter, or a loop. |
| `"set" declares 2 variables but assigns 1 value(s)` | `{% set a, b = some_list %}`. | Write `{% set a, b = x, y %}`, or index the list. |
| `Cannot resolve property "x" on string` | Python-style methods (`.upper()`) and properties (`.length`) don't exist on Java strings. | Use filters (`\|upper`, `\|length`) or Java methods (`.toUpperCase()`). |
| `"x" is not callable` | Something that isn't a function or macro was called. Often follows the warning above. | Check the name. |
| `Cannot compare a boolean with a number` | e.g. `flag == 1`, or `row.active == true` for a HubDB BOOLEAN, which is the number `1` or `0`. | Use `flag` or `row.active` directly. |
| `Cannot apply "-" to list and number` | Arithmetic on a list, dict or other value that isn't a number. (A string that isn't a number gives `Cannot use "..." as a number`, below.) | Check the variable, or convert it with `\|int` or `\|float`. |
| `Division by zero`, `Modulo by zero` | `/`, `//` or `%` by zero. As on HubSpot, `/` prints `Infinity` or `NaN`, and `//` and `%` print nothing for whole numbers. | Guard with an `if`. |
| `Template not found: "..." (resolved to "...")` | `include`, `import` or `from` couldn't find the file. A missing include leaves `<!-- Missing Template at Path: '...' -->` in the page, as on HubSpot. | Check the path and `--root`. A bare path starts at the root, not next to the template; use `./` for that. See [path rules](getting-started.md#render-a-theme). Use `ignore missing` for optional includes. |
| `... HubSpot renders nothing at all for a page with this error` | `{% set a, b = [1, 2] %}` or `{% ifchanged %}` without a variable. HubSpot serves an empty page for these, so the output is empty. | Write `{% set a, b = 1, 2 %}`, or `{% ifchanged var %}`. |
| `format_currency_value ignores positional arguments on HubSpot` | e.g. `x\|format_currency_value('de-DE', 'EUR')`. HubSpot formats with the portal's locale and currency instead. | Use keywords: `x\|format_currency_value(locale='de-DE', currency='EUR')`. |
| `hubdb_table_row: no row ... HubSpot returns an empty row` | The id doesn't exist. The result is still truthy. | Test `{% if row.hs_id %}`. |
| `strtotime: the format "..." has no timezone` | HubSpot requires a zone in the pattern. | Add `Z`, `X` or `z` to the pattern and the input. |
| `hubdb_table_rows: no HubDB data source configured` | No database was found. | Import data, or pass `--db`. |
| `hubdb_table_rows: Column "x" does not exist in table "y"` | The query names a column that doesn't exist. | Check `hublocal hubdb list`. |
| `hubdb_table_rows: HubDB table "x" does not exist` | The table isn't in the local database. The function returns nothing, as on HubSpot. | `hublocal hubdb import` or `pull` it. |
| `hubdb_table_rows: HubDB table "1234567" does not exist`, but the table was imported | It was imported from `hs hubdb fetch`, whose files have no ids, so it got a new id. | `hublocal hubdb pull <table> --account <hs-account>`, or import with `--id`. |
| `Table "x" has no ... (files from "hs hubdb fetch" don't), so new ones were made up` | Import warning: the table id, row ids or both were made up. | As above. |
| `sort: the list contains a none item, which HubL can't sort; ...` | Jinjava can't sort a list with `none` in it, so the expression renders nothing. The same happens for an item without the `attribute` you sort by (`sort: an item has no value for "n"`). | Drop them first: `\|reject("none")\|sort`, or `\|selectattr("n")\|sort(false, false, "n")`. |
| `Table "x" already exists; import with --replace ...` | `hubdb import` or `hubdb pull` (or `importJson` in code) found a table with that name in the database. | Add `--replace` (`replace: true` in code), or `--name` to import it under another name. |
| `hublocal: no database at hublocal.sqlite; ...` | `hubdb query`, `hubdb list`, `crm list`, `content list`, `blog list` or `render --db` was pointed at a file that doesn't exist. They never create one. This one is an error, not a warning. | Import or pull first, or fix `--db`. |
| `Cannot use "1,000" as a number` | Arithmetic or `<`/`>` on a string that isn't a plain number. HubSpot fails the same way. | Convert first: `x\|int` or `x\|float` read the locale's separators. |
| `Cannot resolve property "1" on a string` | `s[1]`: HubL can't index strings. | Slice: `s[1:2]`. |
| `plus_time: "day" isn't a time unit` | Units are Java's plural names. | Use `days`, `months`, ... |
| `Invalid time zone "..."` | Java doesn't know the zone, so the expression renders nothing. | Use a region id such as `Europe/Paris`, or `UTC`. |
| `Unknown test "lte"` | The test doesn't exist, so the expression renders nothing (as on HubSpot). In an `{% if %}` the test counts as false, so the `else` renders. | Comparison tests are `lt`, `le`, `gt`, `ge`, `eq`, `ne`. |
| `replace needs the text to replace and what to put there`, `add needs the number to add`, ... | A filter is missing an argument it needs, so the whole expression renders nothing, as on HubSpot. | Pass the argument, by position. |
| `Adding a none (or undefined) value to text with "+" prints "null"` | `"Hi " + name` with no `name`. | `"Hi " ~ name` leaves it out. |
| `The "equalto" test needs a value to compare with` | A comparison test got no value, for example `reject('equalto', value=2)`: `select` and `reject` ignore keyword arguments. | Pass it by position: `reject('equalto', 2)`. |
| `regex_replace: "..." isn't a valid regular expression` | The pattern is invalid in RE2 syntax, which HubSpot uses. RE2 has no backreferences or lookaround (the warning says so when that's the cause). | Escape `(` `[` `.` with `\\`. Rewrite a pattern without backreferences and lookaround, or use several `replace`/`regex_replace` steps. |
| `default: there's no argument named "..."` | `default` only knows `default_value` and `truthy`. | `default(value, true)`. |
| `Column "x__range" does not exist: HubDB has no "range" operator` | HubSpot has no `range` or `not_in` operator. | `x__gte=1&x__lte=5`; `x__nin=a,b`. |
| `HubDB's "in" only works on NUMBER, SELECT and MULTISELECT columns` | On HubSpot the call returns no rows for a text, currency, boolean or date column. `in` also works on FOREIGN_ID; `nin` doesn't (`HubDB's "nin" doesn't work on FOREIGN_ID columns`). | `hs_id__in=1,2`, or check the rows in the template. |
| `Filtering on IMAGE columns only supports is_null / not_null` | IMAGE, LOCATION, VIDEO, FILE and HUBSPOT_USER cells can't be compared with a value. | `photo__not_null=`; for a LOCATION, [`geo_distance`](hubdb.md#geo-distance). |
| `"x" isn't an option of column "..."` | A `ne`, `in` or `nin` filter names an option that doesn't exist, so HubSpot returns no rows. `No row of the table column "..." points to has the id ...` is the same for a FOREIGN_ID column. | Use the option's name exactly, or its id. |
| `The filter on "..." has no value`, `"in" needs a list of numbers` | An `in`, `nin` or `ne` filter with an empty value, often from a variable that isn't set. HubSpot returns no rows. | Add the filter only when there is a value. |
| `"%..." isn't a valid URL escape` | A bare `%` in a HubDB query makes HubSpot return no rows. | `%25`, or `value\|urlencode`. |
| `"2026-01-01" is not a date HubDB can filter by` | HubSpot's date filters only take epoch milliseconds, and return no rows for anything else. | `"when__gt=" ~ ("2026-01-01"\|strtodate("yyyy-MM-dd")\|unixtimestamp)` |
| `"set d.x" only works when "d" is a namespace()` | `{% set d.x = ... %}` changes nothing on a plain dict. | `{% set d = namespace(x=0) %}`, or `{% do d.update({'x': 1}) %}`. |
| `Unexpected character "x"` | A character HubL can't read in an expression, such as curly quotes pasted from a document, or `@`. Only that expression renders nothing. | Retype the quotes as `"` or `'`. |
| `Filter "x" failed: ...` | The filter couldn't handle its input, for example `format_number` with a locale that doesn't exist. The expression renders nothing. | Check the filter's arguments in [filters-and-tests.md](filters-and-tests.md). |
| `...: width 1000000 is too large (the limit is 100000)` | A width, count or precision so large that building the result would exhaust memory (Java would fail too). | Use a sensible value. |
| `Cannot print a value that contains itself` / `nested more than 200 levels deep` | A list or dict that contains itself (other than directly, which prints `(this Collection)`), or absurdly nested data. | Print the parts you need. |
| `Maximum render depth (50) exceeded; is a string rendering itself?` | `\|render` on a string that renders itself. | Remove the recursion. |
| `Tag 'ifchanged' expects a variable parameter` | `{% ifchanged %}` without an argument. | Write `{% ifchanged item.group %}`. |

## Errors that stop rendering

| Error | Cause |
|---|---|
| `Unclosed "for" tag; expected "endfor"` | A block tag is missing its end tag. The line number points at the opening tag. |
| `Unclosed "{{"` or `Unclosed "{%"` | A `{{` or `{%` has no matching `}}` or `%}`. A missing quote inside it causes this too, because the closing `}}` or `%}` is read as part of the string. |
| `Expected a tag name` | Something like `{% %}` or `{% 123 %}`. |
| `Maximum render depth (50) exceeded` | A template includes or extends itself, directly or indirectly, or a macro recurses without stopping. |
| `template must be inside --root` | The CLI was given a template outside its root. Pass a wider `--root`. |

## FAQ

**My output has blank lines everywhere.**
Jinjava doesn't trim whitespace around block tags by default, and neither does
**HubL**ocal. Use `{%- ... -%}` where it matters. Setting `trimBlocks` or
`lstripBlocks` in the API changes the output so it no longer matches HubSpot.

**Numbers or dates format differently on HubSpot.**
HubSpot uses the portal's language. Pass it with `--locale` (and `--currency`),
e.g. `--locale de-DE`. See [Locale](fidelity.md#locale).

**`{% if row.active == true %}` never matches for a HubDB row.**
HubDB BOOLEAN values are `1` and `0` in HubL. Use `{% if row.active %}`.

**Numbers print as `2.0`.**
That's what HubSpot prints for floats (see [Numbers](fidelity.md#numbers)). Use
`|int` or `|round|int` for whole numbers.

**`{% for k in my_dict %}` gives values, not keys.**
That's correct for HubL. Use `{% for k, v in my_dict.items() %}`.

**Does `npm install github:BigOrangeLab/HubLocal` work?**
No. Node won't run TypeScript from inside `node_modules`. Use a clone with
`npm link`, as described in [Getting started](getting-started.md#install).

**Can it render my HubSpot modules and drag-and-drop areas?**
Custom modules, yes: `{% module %}` renders `module.html` with the defaults
from `fields.json` and the tag's arguments ([Modules](modules.md)).
Drag-and-drop areas render from the template's layout
([Drag-and-drop areas](drag-and-drop.md)). To use the values and layout saved
in HubSpot's page editor, pull the page with `hublocal content pull` and render
it with `--page` (see [Rendering a pulled page](content.md#rendering-a-pulled-page)).

**Is my HubSpot data sent anywhere?**
No. Rendering never touches the network. Only the `pull` commands
(`hubdb pull`, `crm pull`, `content pull` and `blog pull`) contact HubSpot,
and they only read. With a token, they only call `api.hubapi.com`; with
`--account`, they go through the HubSpot CLI's own login.
