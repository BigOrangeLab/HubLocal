# Fidelity: HubL vs Jinja2

HubL looks like Jinja2, but HubSpot renders it with **Jinjava**, a Java engine
with its own rules. A template that works in Python's Jinja2 can render
differently on HubSpot, or not at all. **HubL**ocal follows Jinjava, and this page
lists the differences that matter.

## How we check

There are two main references, and CI checks both on every push:

1. **Open-source Jinjava.** `oracle/cases.json` holds small templates with
   their variables. `oracle/run.sh` renders each one with real [Jinjava 2.8.3](https://github.com/HubSpot/jinjava/releases/tag/jinjava-2.8.3) (in
   Docker) into `oracle/jinjava-results.json`, and `npm run oracle` renders the
   same cases with **HubL**ocal and reports every difference. Today 549 of 573
   cases match. The other 24 are listed in `oracle/known-differences.json`;
   most are places where HubSpot itself differs from open-source Jinjava.
2. **A real HubSpot portal.** `oracle/hubspot/run.ts` renders the same cases,
   plus HubSpot-only ones (`oracle/hubspot-cases.json`: HubDB, locales,
   includes, `format_currency_value`), on a test portal and records the output
   in `oracle/hubspot-results.json`. `npm run oracle:hubspot` compares against
   it. Today 1225 of 1247 match. The 22 differences are listed in
   `oracle/hubspot/known-differences.json`: Java-object internals, locale data
   that Java and Node disagree on (a currency symbol, quarter names, zone
   names), portal data such as forms that **HubL**ocal doesn't have, and HTML
   that HubSpot rewrites after rendering. See
   [oracle/hubspot/README.md](../oracle/hubspot/README.md).

A template preview can't show everything a published page does, so some
behavior was compared with published pages instead, and this page says where.
HubDB dynamic pages have a script for it, `oracle/hubspot/dynamic-check.ts`,
which isn't part of CI.

When HubSpot's own documentation disagrees with what HubSpot renders, **HubL**ocal
follows HubSpot. Those cases are listed in
[Where HubSpot's documentation is wrong](#where-hubspots-documentation-is-wrong).

When the two references disagree, **HubL**ocal follows HubSpot. HubSpot runs a
newer Jinjava than the published 2.8.3; `reverse` and `escapejs`, for example,
behave differently there.

## The differences

### Loops

| Template | Jinja2 | HubL |
|---|---|---|
| `{% for x in {"a": 1, "b": 2} %}{{ x }}{% endfor %}` | `ab` (keys) | `12` (**values**) |
| `{% for c in "ab" %}[{{ c }}]{% endfor %}` | `[a][b]` | `[ab]` (one item) |
| `{% for x in [] %}{% else %}empty{% endfor %}` | `empty` | nothing. The `else` is ignored, and its content is part of the loop body. |
| `{% for x in range(6) if x is even %}` | filters the loop | nothing (it's read as an inline-if) |
| `loop.depth` in a nested loop, `loop.parent` | 2, the parent loop | always 1; no `loop.parent` |
| `{% if x %}{% continue %}after{% endif %}` | (loopcontrols) `after` is skipped | `after` prints: `break` and `continue` skip the rest of the loop body's own tags, but the tag around them finishes |
| `{% for x in [1, 2] %}[{{ seen }}]{% set seen = x %}{% endfor %}` | `[][]` | `[][1]`: a `set` in the loop body lasts until the loop ends, then it's gone |
| `{% set n = 1 %}{% for x in [1] %}{% set n = none %}{{ n }}{% endfor %}` | `None` | `1`: a none value in a loop or macro doesn't hide the outer variable |
| `{% for x in [1, none] %}[{{ x }}]{% endfor %}` | `[1][None]` | `[1][null]`: once `x` has had a value, a none item prints `null`, counts as **true** and `is none` is false (`{% for x in [none] %}` alone gives an ordinary none) |
| `{% for a, b in [[1, 2], [3]] %}` | an error | the whole page is blank |
| `{% for a, b in [[1, 2], 7] %}{{ a }}{{ b }},{% endfor %}` | an error | `12,12,`: an item that isn't a list or a pair leaves the last values in place |
| `{{ my_dict\|list }}` | the keys | `[{a=1, b=2}]`: a one-item list holding the dict |

### Operators

| Template | Jinja2 | HubL |
|---|---|---|
| `{{ 'x' and 'y' }}` | `y` | `true`: `and` returns a boolean |
| `{{ none or 'fb' }}` | `fb` | `fb`: `or` returns an operand |
| `{% set x = none %}{{ x is defined }}` | `True` | `false`: a null value counts as undefined |
| `{{ missing is none }}` | `False` | `true`: a missing variable or key is null |
| `{{ '1' + 1 }}` | error | `11` |
| `{{ 'ab' * 3 }}` | `ababab` | error (renders nothing) |
| `{{ 1 < 2 < 3 }}` | `True` | syntax error (renders nothing) |
| `{{ not 'a' == 'b' }}` | `True` | `false`: `not` binds tighter, giving `(not 'a') == 'b'` |
| `{{ not 1 in [2] }}` | `True` | `false` |
| `{{ x % 3 }}` with x = -7 | `2` | `-1` (Java remainder) |
| `{{ true == 1 }}` | `True` | error (renders nothing) |
| `{{ '' == 0 }}`, `{{ '1' == 1 }}` | `False`, `False` | `true`, `true`: the string is read as a number, and an empty string is 0 |
| `{{ 'abc' == 0 }}` | `False` | error (renders nothing): `abc` isn't a number |
| `{{ 'abc' == true }}`, `{{ 'false' == false }}` | `False`, `False` | `true`, `true`: the string is read as a boolean, by truthiness |
| `{% if 'false' %}` | true | false: the string `false`, in any case, is falsy |
| `{{ '1' in [1] }}`, `{{ 1 in ['1'] }}` | `False`, `False` | `true`, `true`: the value is converted to each item's type. One that can't be (`'x' in [0]`) just doesn't match |
| `{{ -7 }}` | `-7` | `7`: the leading `-` inside `{{` is dropped |
| `{{ (-2\|abs) }}` | `2` | `-2`: filters bind tighter than unary minus |
| `{{ '5' * 2 }}`, `{{ '2.5' * 2 }}` | error | `10`, `5.0`: the string is read as a number |
| `{{ '1,000' * 2 }}`, `{{ ' 5' * 2 }}`, `{{ 'abc' > 5 }}` | error | error (renders nothing): no commas or spaces |
| `{{ 2 ** 70 }}` | `1180591620717411303424` | `9223372036854775807` (a Java long saturates) |
| `{{ 1 is le 2 }}`, `{{ 1 is lte 2 }}` | `True`, error | `true`, nothing: the tests are `le` and `ge`. An unknown test makes the expression render nothing |
| `{{ true is true }}`, `{{ 1 is true }}` | `True`, `False` | `true`, `false`: `true` and `false` are tests, and only booleans pass |
| `{% if u\|lower is string_startingwith 'https' %}` | tests the lowered value | syntax error, so the `if` takes its `else` branch: a test can't follow a filter. Write `(u\|lower) is ...` |
| `{{ ({"a": 1, "b": 2}).a }}` | `1` | nothing: the comma in a dict with two or more keys makes HubL read the parentheses as a tuple, `[{a=1, b=2}]`. Set the dict to a variable first |
| `{{ [1] + 2 }}`, `{{ [1] + "a" }}` | an error | `[1, 2]`, `[1, a]`: `+` appends to a list |
| `{{ "a" + none }}` | an error | `anull`. With `~` it's `a` |
| `{{ none in [3, none] }}` | `True` | `false`: none is only found before any other item |
| `{{ ("a"\|safe) == ("a"\|safe) }}`, `{{ "a" in ("ab"\|safe) }}` | `True` | `false`: text marked safe isn't a string to Java |
| `{{ "a" is in "abc" }}` | `True` | nothing: the `in` **test** only looks in lists. The `in` operator works |
| `{{ "ab cd" is lower }}`, `{{ "ab" is iterable }}` | `True` | `false`: every character must be a letter, and only lists are iterable |

### Numbers

Jinjava keeps integers (Long) and floats (Double) apart, and a float always
prints with a decimal point:

| Template | Jinja2 | HubL |
|---|---|---|
| `{{ 4 / 2 }}` | `2.0` | `2.0` |
| `{{ 1.0 }}` | `1.0` | `1.0` |
| `{{ 2 * 1.5 }}` | `3.0` | `3.0` |
| `{{ 5\|divide(2) }}` | — | `3` (rounded half-up to the dividend's scale) |
| `{{ [1.5, 2.5]\|sum }}` | `4.0` | `4.0` |
| `{{ 9.5\|round(2) }}` | `9.5` | `9.50` (a BigDecimal keeps its scale) |
| `{{ 0.1\|add(0.2) }}` | — | `0.3`: `add`, `multiply`, `divide` and `sum` are exact decimal arithmetic |
| `{{ 0.1\|multiply(3) }}`, `{{ [0.1, 0.2]\|sum }}` | — | `0.3000000000000000166533453693773481063544750213623046875`: a float they start from is taken at its full binary value. Round before you print |
| `{{ "3.14159265358"\|float }}` | `3.14159265358` | `3.1415927`: `float` gives 32 bits, so `0.1\|float == 0.1` is false |
| `{{ 7 / 0 }}`, `{{ 0 / 0 }}` | an error | `Infinity`, `NaN` (`7 // 0` and `7 % 0` render nothing) |
| `{{ 1234\|round(-2) }}` | `1200.0` | `1.2E+3` (BigDecimal's notation for a negative scale) |
| `{{ 2.0\|int }}` | `2` | `2` |
| `{{ 100000000000000000000.0 }}`, `{{ 0.0001 }}` | `1e+20`, `0.0001` | `1.0E20`, `1.0E-4` (Java's `Double.toString`: scientific below 0.001 and from 10 million up) |
| `{{ (4 / 2) is float }}`, `is integer` | `True`, `False` | `true`, `false` |
| `{{ '3' is odd }}` | error | `false`: only numbers are odd or even |

In JavaScript, `2.0` and `2` are the same number, so **HubL**ocal wraps integral
floats in a `JDouble`. Numbers from JSON variables lose the distinction.

### Printing values

| Template | Jinja2 | HubL |
|---|---|---|
| `{{ [1, 'a', true, none] }}` | `[1, 'a', True, None]` | `[1, a, true, null]` |
| `{{ {'a': 1} }}` | `{'a': 1}` | `{a=1}` |
| `{{ true }}` | `True` | `true` |
| `{{ d.items() }}` | `dict_items([...])` | `[a=1]` |

### Printed text is rendered again

When the text a `{{ ... }}` prints contains `{{` or `{%`, Jinjava renders that
text again as HubL, in the current scope, and prints the result (its "nested
interpretation"). HubSpot does it too: a theme that builds attributes in a
string prints them with their values filled in.

| Template | Jinja2 | HubL |
|---|---|---|
| `{% set a = 'width="{{ img.width }}"' %}<img {{ a }}>` (width 640) | `<img width="{{ img.width }}">` | `<img width="640">` |
| `{% set s = 'a{% if x %}y{% endif %}b' %}{{ s }}` (x true) | `a{% if x %}y{% endif %}b` | `ayb` |
| `{{ s\|upper }}` with s = `'{{ x }}'` | `{{ X }}` | nothing: `{{ X }}` is rendered, and `X` is undefined |
| `{% print s %}` with s = `'{{ x }}'` | `{{ x }}` | `{{ x }}`: only `{{ }}` does it |

- It happens after the filters, and again for whatever the second render prints.
- Text that is exactly the expression being printed (`{% set s = '{{ s }}' %}{{ s }}`) is printed as it is.
- Autoescaping applies afterwards, to the rendered text.
- A `{% set %}` in the printed text stays set.
- Text that can't be parsed, such as `{{ '{{ 1' }}`, is printed as it is, with a warning.
- Values from HubDB, the CRM or `--context` count too: a rich-text cell holding `{{ x }}` is rendered.
- Send-time tokens from `personalization_token('deal.amount')` print as `{{deal.amount}}`, as on HubSpot.

To print `{{` literally, use `{% raw %}{{{% endraw %}` in the template, or
keep it out of text that `{{ }}` prints.

### Strings

Strings are Java strings: indexes and lengths count UTF-16 code units, so an
emoji counts as 2. Half of a pair, cut off by a slice or `truncate`, is
written to the page as `?`.

| Template | Jinja2 | HubL |
|---|---|---|
| `{{ 'abc'[1] }}` | `b` | nothing, with a warning: strings can't be indexed. Slice instead: `'abc'[1:2]` |
| `{{ '😀abc'\|length }}` | `4` | `5` |
| `{{ '😀abc'[0:1] }}` | `😀` | `?` |
| `{% set café = 1 %}` | works | works (identifiers can use any letters) |

### Macros

A macro reads variables from the scope it's **called** in (Jinja2 uses the
scope it was defined in):

| Template | Jinja2 | HubL |
|---|---|---|
| `{% set x = 5 %}{% macro m() %}{{ x }}{% endmacro %}{% for x in [7] %}{{ m() }}{% endfor %}` | `5` | `7` |
| `{% macro a() %}{{ y }}{% endmacro %}{% macro b(y) %}{{ a() }}{% endmacro %}{{ b(3) }}` | nothing | `3` |
| `{% set a = 'out' %}{% macro m(a) %}{{ a }}{% endmacro %}{{ m() }}` | nothing | `out`: a parameter left out isn't set |
| `{% from "lib.html" import m %}{{ m() }}`, where `m` prints `{{ module.heading }}`, inside a module | nothing | the module's heading |

A macro from another file (`import`, `from`) sees the caller's variables
plus that file's own top-level variables, which win. The file's top-level
code can read the importer's variables too.

`{% import './file' %}` with no `as` isn't in [HubSpot's documentation](https://developers.hubspot.com/docs/cms/reference/hubl/variables-macros-syntax#import), but
HubSpot accepts it and themes use it. **HubL**ocal does what Jinjava's
[`ImportTag` source](https://github.com/HubSpot/jinjava/blob/jinjava-2.8.3/src/main/java/com/hubspot/jinjava/lib/tag/ImportTag.java) does: the file's macros and top-level variables are set in
the current scope, as `{% set %}` would set them, and the file's output is
dropped. Inside a `for` loop or a macro they last until it ends. The portal
case `hs_bare_import` confirms that HubSpot does the same.

### Syntax that doesn't exist in HubL

| Syntax | What happens on HubSpot (and in **HubL**ocal) |
|---|---|
| `{% filter upper %}...{% endfilter %}` | The tags are ignored; the content renders unfiltered. |
| `{% with x = 1 %}...{% endwith %}` | The tags are ignored; `x` is undefined. |
| `{% call(x) macro() %}` | Error; the block renders nothing. `{% call macro() %}` with no arguments works. |
| `{% set d.x = 1 %}` | Changes nothing unless `d` is a `namespace()`, as in Jinja2. **HubL**ocal warns. |
| `{% set a, b = [1, 2] %}` | Error. Write `{% set a, b = 1, 2 %}` instead. |
| `{% ifchanged %}` with no variable | Error. Write `{% ifchanged var %}`. |
| `list.0` | Syntax error. Write `list[0]`. |
| `list[::-1]` | Syntax error. Write `list\|reverse`. |
| `"abc".upper()`, `.startswith()` | Error. Use filters, or Java methods (`.toUpperCase()`, `.startsWith()`). |

### Filters

| Filter | Jinja2 | HubL |
|---|---|---|
| `"a, b,,c"\|split(",")` | — | `[a, b, c]` (trims pieces, drops empty ones) |
| `[true\|upper, ["a"]\|upper]` | `['TRUE', "['A']"]` | `[true, [a]]`: `upper`, `lower` and `capitalize` change only strings |
| `"smith-jones (3rd)"\|title` | `Smith-Jones (3rd)` | `Smith-jones (3Rd)`: words end only at whitespace, and a word's first letter may follow digits |
| `"The quick brown fox"\|truncate(12)` | `The quick...` | `The quick ...` |
| `range(5)\|batch(2)` | `[[0,1],[2,3],[4]]` | `[[0, 1], [2, 3], [4, null]]` |
| `range(5)\|slice(2)` | 2 slices | chunks of 2 |
| `"a b/c"\|urlencode` | `a%20b/c` | `a+b%2Fc` |
| `"abc"\|first` | `a` | `abc` |
| `[3,1]\|max`, `\|min` | `3`, `1` | not filters (render nothing) |
| `"hello world"\|truncate(5, "~")` | `he~` | `h...`: the second argument is `killwords`, read as a Java boolean (`true`, `yes`, `1`, ...), so `"~"` means false |
| `{'b': 1, 'a': 1}\|dictsort(false, 'value', true)` | descending | ascending (`b`, `a`): there's no `reverse` argument. Add `\|reverse` |
| `[{'n': 2}, {'n': 1}]\|sort` | an error: dicts can't be compared | unchanged: Jinjava only compares numbers, strings and the like, and calls dicts, lists and `.items()` pairs equal |
| `[3, none, 1]\|sort` | an error: `None` can't be compared with a number | nothing at all, and an error: a list with `none` in it can't be sorted |
| `items\|sort(attribute="n")` | sorted by `n` | **not sorted by `n`**: older filters ignore keyword names and take the values in order, so `"n"` becomes `reverse`. Write `sort(false, false, "n")` |
| `""\|default("x", boolean=true)` | `x` | nothing: the only names are `default_value` and `truthy` |
| `(missing\|default(5)) + 1` | `6` | `51`: a number or boolean default becomes text. Write `missing\|default(5)\|int + 1` |
| `items\|sum("price")` | the total | `0`: the first argument is the number to start from. Write `sum(attribute="price")` |
| `"abc"\|replace("b")`, `[1]\|map`, `5\|add` | an error | nothing: a missing argument fails the expression |
| `[3, "b"]\|sort` | an error | nothing |
| `7\|bool` | — | `false`: only `true`, `1` and words such as `yes` are true |
| `"a"\|sha256`, `"a"\|base64encode` | — | nothing: the filters are `md5`, `b64encode` and `b64decode` |
| `items\|map("name")` | error (no filter `name`) | each item's `name`: a name that isn't a filter reads that attribute |
| `strtodate("2025-12-01", "yyyy-MM-dd")` | — | `2025-12-01 00:00:00`: `strtodate` (function or filter) parses a date alone, at midnight UTC |
| unknown filter | error | renders nothing |
| `"2026-12-03"\|strtotime("yyyy-MM-dd")` | — | error: the pattern needs a zone |
| `"2026-12-03 +0000"\|strtotime("yyyy-MM-dd Z")` | — | error: the pattern needs a time of day too |
| `"abc"\|replace("", "-")` | `-a-b-c-` | `abc` |
| `"ff"\|int(0, 16)` | `255` | `0`: there's no base argument |
| `"Hi"\|regex_replace("(?i)h", "$0!")` | — | `H!i`: RE2 regex syntax, Java replacement syntax |
| `"aa"\|regex_replace("(a)\\1", "x")` | — | nothing: RE2 has no backreferences, lookahead, lookbehind, atomic groups, possessive quantifiers or `\Z` |
| `x\|plus_time(1, "day")` | — | error: units are Java names (`days`, `months`, `halfdays`, ...) |
| `"a < b"\|truncatehtml(10)` | — | `a &lt; b`: the HTML is re-serialized |
| a macro that calls itself | works | works on HubSpot (open-source Jinjava 2.8.3 stops it) |

### Locale

HubSpot formats numbers and dates in the portal's (or page's) language, and
even parses numbers with it. **HubL**ocal uses the `locale` option (`--locale` on
the CLI), which defaults to `en-US`. With a German or Serbian portal, for
example:

| Template | en-US | de-DE |
|---|---|---|
| `{{ 1234.5\|format_number }}` | `1,234.5` | `1.234,5` |
| `{{ '1.5'\|float }}` | `1.5` | `15.0` (`.` is the grouping separator) |
| `{{ '1,5'\|float }}` | `15.0` (`,` is the grouping separator) | `1.5` |
| `{{ t\|format_date('long') }}` | `December 3, 2026` | `3. Dezember 2026` |
| `{{ t\|datetimeformat('%B') }}` | `December` | `Dezember` |
| `{{ t\|datetimeformat('%c') }}` | `Dec 3, 2026, 5:05:09 PM` (with a narrow no-break space before `PM`, as in Java) | `03.12.2026, 17:05:09` |
| `{{ t\|datetimeformat('%w') }}` (a Thursday) | `5` (weeks start on Sunday) | `4` (weeks start on Monday) |
| `{{ locale }}` | `en_US` | `de_DE` |

`datetimeformat` isn't Python's strftime. Each code stands for a Java
pattern, so `%c`, `%x` and `%X` are the locale's own formats, not Python's
`Thu Dec  3 17:05:09 2026`. `%-` drops the pattern's first letter, which
makes `%-e` empty and `%-y` the four-digit year. An unknown code such as `%q`
or `%D` makes the expression render nothing. See
[`datetimeformat`](filters-and-tests.md) for the full list.

`format_date`, `format_time` and `format_datetime` format in UTC unless you
pass a time zone, whatever the portal's time zone is, and print `Z` for the
zone (the Java pattern letter `z`, and the `long` and `full` styles).
`datetimeformat` formats in the date's own zone (see
[Dates](filters-and-tests.md#dates)), which is UTC for most dates, printed as
`UTC`.

`format_currency_value` reads **keyword arguments only**: `locale`, `currency`,
`maxDecimalDigits` and `minDecimalDigits`. Positional arguments are ignored, so
`format_currency_value('de-DE', 'EUR')` renders in the portal's locale and
currency. **HubL**ocal does the same, and warns.

### Includes

| Template | HubSpot (and **HubL**ocal) |
|---|---|
| `{% include "./x.html" %}` | relative to the current template |
| `{% include "x.html" %}`, `{% include "/x.html" %}` | relative to the **root** of the design manager, never to the current template |
| a missing include | `<!-- Missing Template at Path: 'path/x.html' -->` in the output |
| `{% set %}` inside an included file | visible to the including template afterwards |

### Errors that blank the whole page

Most errors make HubSpot drop one expression or tag. A few make it serve an
**empty page** (HTTP 200, no content), and **HubL**ocal renders an empty string
too, with a warning:

- `{% set a, b = [1, 2] %}`: more names than values.
- `{% ifchanged %}` without a variable.
- `{% for a, b in rows %}` when an item is a list with fewer values than names.
  Inside a macro call or `|render`, only that call renders nothing.
- `{% break %}` or `{% continue %}` that runs outside a `for` loop. The check
  happens when the tag runs: inside a macro called from a loop it's fine, and
  one under `{% if false %}` never runs. Inside a macro call or `|render` with
  no loop around it, only that call renders nothing.
- `{% cycle 'a', 'b' %}` with a space after the comma. Write `{% cycle 'a','b' %}`.
- A `cycle` value that opens a quote it doesn't close (`{% cycle "x"|lower,"b" %}`),
  or `{% cycle s %}` where `s` isn't a list. Like `break`, the check happens
  when the tag runs (cycle values are text or variable names, not expressions).

This applies to any template involved, including one pulled in with
`include` or `extends`.

### Escaping

| Filter | HubSpot |
|---|---|
| `escape`, `e` | Escapes a value even when it's marked safe, and escapes an escaped value again. Jinja2 leaves a safe value alone. |
| `escapejs` | `"` and `\` get backslashes, and `\n \r \t \b \f` are named. Other control characters, non-ASCII, and `< > & '` become `\uXXXX`. |
| `escape_js` | Not the same as `escapejs`. `' " &` and control characters become `\xNN`; `\` `/` `-` get backslashes (so `</script>` and `<!--` can't close a script); `\n \r \t \b \f` are named; U+2028 and U+2029 become `\uXXXX`. Everything else, `< >` and non-ASCII included, is left alone. |
| `escapejson` | JSON escaping, plus `\/` and `\uXXXX` for non-ASCII. `< > & '` are left alone. |
| `tojson` | Dict keys come out in alphabetical order, at every level. That's HubSpot; open-source Jinjava keeps insertion order. |
| `xmlattr` | Attributes are joined with newlines. Inside a complete element such as `<div{{ attrs\|xmlattr }}></div>`, HubSpot rewrites the page's HTML and shows spaces instead. **HubL**ocal doesn't rewrite the page. |

### Modules

`{% module %}` arguments aren't expressions: `heading=title` is the text
`title`, `heading="{{ title }}"` is the variable, and an unquoted value runs on
into the next argument unless a comma ends it. A dict or list value is the exception: variables and
expressions inside it are evaluated (`settings={"id": row_id}`). See
[modules.md](modules.md#tag-arguments).

### Module field names

Some field names render fine locally but stop the module (or theme) uploading
to HubSpot. **HubL**ocal warns about each one it reads in a module's or a
theme's `fields.json`, at any depth (an error under `--strict`), and still
renders the field. That `name` is refused in a theme too is assumed.

| Field name | Status | What HubSpot does |
|---|---|---|
| `name` | **Confirmed** on a portal (#98) | The upload fails with `field name cannot be 'name'`. The module's HTML and CSS upload but its fields aren't saved, so the module on HubSpot doesn't match your files. In `module.html`, `name` is the module's own name. |
| `body` | **Confirmed** on a portal | The upload fails with `field name cannot be 'body'`, in a module's `fields.json` and in a theme's: a theme with a field named `body` wasn't uploaded. **HubL**ocal warns about it in both. |

**Suspected, unverified:** `label`, `type`, `id`, `module_id` and
`css_class` are other names a module or field already uses, so HubSpot may
refuse them too. HubSpot's public field reference
([Module and theme fields](https://developers.hubspot.com/docs/cms/reference/fields/module-theme-fields))
lists no reserved names; it only says a field's `name` can't contain spaces
or special characters. **HubL**ocal doesn't warn about these. If an upload
rejects one, please open an issue with the error.

### Theme fields

A published stylesheet showed what a theme font field's `.style` prints:
`font-family: 'Example Sans'; font-style: normal; font-weight: 300; text-decoration: none`,
for a heading font whose family came from another field through
`inherited_value.property_value_paths`, and `font-weight: normal` for the
variant `regular`. The portal cases (`theme_values`, `theme_values_more`)
show one-word names (`Lato`, `Merriweather, serif`) unquoted. The portal
case `theme_font_style_inherited` (fixture theme
`oracle/hubspot/fixtures/hl_theme_font/`) confirmed these:

- A name is quoted because it has a space, and the fallback follows the quoted
  name (`'Open Sans', sans-serif`). `.css` quotes it the same way.
- `italic` gives `font-style: italic; font-weight: normal`, and `700italic`
  gives `font-style: italic; font-weight: 700`.
- Inherited values replace the field's own default. `default_value_path`
  replaces the whole value.
- A size given as `{"value": 16, "units": "px"}` prints as `16px` in `.css`.

Assumed, not checked on a portal:

- A theme setting on the field replaces both its default and inherited
  values, and `default_value_path` works for every field type, not just fonts.
- A name that is a list (`Example Sans, Arial`) or holds a quote is printed
  as written, and a variant other than a weight, `regular` or `italic` adds no
  `font-weight`.

### File Manager images

A published page rewrites each `<img>` whose `src` is a File Manager file
(`https://<domain>/hubfs/<path>`) and which has a `width` attribute: the
`src` becomes `/hs-fs/hubfs/<path>?width=W&height=H&name=<file name>` on the
page's domain, and a `srcset` (0.5, 1, 1.5, 2, 2.5 and 3 times the size,
rounded half up) and `sizes="(max-width: Wpx) 100vw, Wpx"` are added after
the other attributes (#110). **HubL**ocal does the same; see
[templates.md](templates.md#file-manager-images).

| What | Status |
|---|---|
| The markup above, for images with a width and height, or a width alone (no `height` in the URLs). | **Confirmed**: every one of about 450 such images on 60 published pages of one portal, and on a HubSpot-hosted blog, matched it exactly. |
| It applies to every `<img>` on the page, not just rich text: images printed by templates and modules got it too. | **Confirmed** on the same pages. |
| Images without a `width` attribute (with or without a CSS width), and SVG files with one, are left alone. | **Confirmed** on the same pages (about 3,500 images). |
| The URLs move to the page's domain from another of the portal's domains. | **Confirmed**; locally that's the site's `domain`, or the file's own domain without one. |
| A file on the portal's own CDN (`https://<portal>.fs1.hubspotusercontent-<hublet>.net/hubfs/<portal>/<path>`) is rewritten as `/hubfs/<path>` on the page's domain. | **Confirmed**: 239 such images on another portal's 61 published pages matched exactly, and the 101 that weren't rewritten there (SVGs, no width) aren't by the same rule. **HubL**ocal does it only when both ids match (and match the site's `portalId`, if set), and only with a site `domain`. |
| Other files on HubSpot's hosts (`*.hubspotusercontent*.net` without that shape) are left alone. | Seen once, in a theme module from HubSpot; assumed for every such URL. |
| A fractional `height` (`1333.3333333333333`) is dropped from the tag, and the image is resized by its width alone. | Seen once. |
| An `<img>` inside another tag's attribute value, a folder path, and `/HUBFS/` in capitals are left alone; only HTML templates are rewritten (not `.css`, `.js`, `.json`, ...). | Assumed (as a browser reads the markup). |
| A file on a domain that isn't the portal's is rewritten too. | Assumed: **HubL**ocal can't tell the portal's domains from others. |
| A relative `/hubfs/` `src`, a `src` with a query or a raw space or `&` in its path, a `width` that isn't a whole number or a `height` that isn't a number (`height=""` too), and an `<img>` that already has a `srcset` are left alone. | Assumed. (An image imported with a `srcset` of its own had each of its URLs rewritten to `/hs-fs/`; **HubL**ocal leaves such an image as written.) |
| A template preview doesn't do it. | **Confirmed** by the portal case `img_hubfs_srcset`. **HubL**ocal does what a published page does, so that case is a known difference. |
| Emails don't get it. | Assumed; **HubL**ocal skips emails. |

HubSpot rewrites the page's HTML as a whole (see `xmlattr` under
[Escaping](#escaping)); **HubL**ocal only changes `src` and adds the two
attributes, and leaves the rest of the tag as written.

### Published pages are written out again

A published page isn't the rendered template as it is: HubSpot parses it as
HTML and writes it out again, the way jsoup does (#107). A template preview
doesn't, which is why the portal cases show the template's own markup.
`hublocal render` and `serve` do the same as a published page (`--raw-html`
turns it off; in the library it's the `normalizeHtml` option):

| The template writes | A published page has |
|---|---|
| `<br/>`, `<img src="a.png" />`, `<html lang="en" >` | `<br>`, `<img src="a.png">`, `<html lang="en">` |
| `<path d="M0"/>` in an SVG (not an HTML element) | `<path d="M0" />` |
| `<svg viewBox="0 0 1 1"><linearGradient>` | `<svg viewbox="0 0 1 1"><lineargradient>`: every name in lower case |
| `<a href='/x' title=y>` | `<a href="/x" title="y">` |
| `AI & Autopilot`, `<30 min` in text | `AI &amp; Autopilot`, `&lt;30 min` |
| `&#39;`, `&rsquo;`, a no-break space | `'`, `’`, `&nbsp;` |
| `async=""`, `download=""`, `data-x` (no value) | `async` (a boolean attribute), `download=""`, `data-x` |
| `<!DOCTYPE html>\n<html>\n<head>` | `<!doctype html><html><head>` |
| `</body>\n</html>\n` | the whitespace moved before `</body>`: `\n\n</body></html>` |

Scripts, styles and comments are written as they are; the text in a
`<textarea>` or `<title>` is text, not markup (`<b>` in it becomes `&lt;b&gt;`).
`<?xml ...?>` and other `<!...>` markup become comments (`<!--?xml ...?-->`), as an
HTML parser reads them; a doctype after the first element is dropped. A tag
that never ends (an unclosed quote) makes HubSpot drop the rest of the page;
**HubL**ocal leaves the rest as written instead, with a warning. Measured on 61
published pages against **HubL**ocal's renders of them: after this, the
self-closing tags, spacing, entities and doctype match in every page.

**Not done:** repairing mis-nested elements (a heading inside a heading, a
`<p>` inside a `<p>`), which needs an HTML tree builder; and entities
**HubL**ocal doesn't know (`&zwj;`) are left as written rather than escaped.

### Page assets

`standard_header_includes` lists the template's stylesheets before the
modules' CSS (#109). Within each group, CSS keeps the order it was required
in.

| What | Status |
|---|---|
| A stylesheet the layout requires at the end of the body, after every module, is linked in the head before every module's CSS. | **Confirmed** on a published page. |
| A module's `{% require_css %}` block comes right after that module's CSS, module by module in page order. | **Confirmed** on a published page. |
| A stylesheet required in the head, before or after `{{ standard_header_includes }}`, also comes first. | Assumed: the published page showed the order doesn't follow where `require_css` is called, and in the head it is called before any module anyway. |
| `require_css` in a partial (`{% include %}`, `{% global_partial %}`) counts as the template's. | Assumed. |
| A `require_css` (function) call in `module.html` goes with that module's CSS. | Assumed, from the `{% require_css %}` block. |
| A URL (or `{% require_css %}` body) required by a module first and by the template later goes with the template's CSS, where the template required it, keeping the module's options. | Assumed. |
| CSS is grouped by what was rendering when `require_css` ran: a macro the template defines and `module.html` calls counts as the module's. | Assumed; HubSpot may group it by the file the call is written in. |

On a published page HubSpot links the template's CSS (`template_main.min.css`
for `css/main.css`) and each module's CSS (`module_<name>.min.css`) from its
CDN; a template preview, and **HubL**ocal, inline `module.css` in a `<style>`.
There's no portal case for this: `npm run oracle:hubspot` compares only a
case's own output, and the includes also hold the portal's own tags.

### HubDB values

See [hubdb.md](hubdb.md#rows). In short: BOOLEAN columns are `1`/`0`, options
print as `{id=1, name='alpha', order=0, label='Alpha'}`, and empty cells
(including an empty MULTISELECT) are `none`.

Query filters have surprises too: `ne`, `nin` and `not_like` leave out rows
whose cell is empty, `like` has no wildcards, and some filters, such as `in` on
a text column, return no rows without an error. See
[Filters](hubdb.md#filters). What a dynamic page's row changes in `page_meta`
and `content` is in [Dynamic pages](hubdb.md#dynamic-pages).

## Where HubSpot's documentation is wrong

HubSpot's HubL reference was checked claim by claim against a real portal (the
`dv_*` cases in `oracle/cases.json` and `oracle/hubspot-cases.json`). Where the
documentation and the portal disagree, **HubL**ocal does what the portal does.

| The documentation says | HubSpot actually does | Where the docs say it |
|---|---|---|
| `plus_time` and `minus_time` take the unit `half_days` | `half_days` renders nothing. The unit is `halfdays` (Java's `ChronoUnit` names) | [`plus_time`](https://developers.hubspot.com/docs/cms/reference/hubl/filters#plus_time), [`minus_time`](https://developers.hubspot.com/docs/cms/reference/hubl/filters#minus_time) |
| `{{ 0 or 1 }}` evaluates to `0` | `1`: `or` returns its first truthy operand, as the page's other `or` examples show | [Operators: Logical](https://developers.hubspot.com/docs/cms/reference/hubl/operators-and-expression-tests#logical) |
| `//` returns the truncated integer result | It floors: `7 // -2` is `-4` | [Operators: Math](https://developers.hubspot.com/docs/cms/reference/hubl/operators-and-expression-tests#math) |
| The comparison shorthands, `lte` and `gte` included, can be used in filters that test an expression, such as `selectattr` | `lte` and `gte` aren't tests, in `selectattr` or after `is` (the expression renders nothing). The tests are `le` and `ge`; `lt`, `gt`, `eq` and `ne` work | [Operators: Comparison](https://developers.hubspot.com/docs/cms/reference/hubl/operators-and-expression-tests#comparison) |
| `{% set b = True %}{{ b }}` prints `True` | `true` | [Variables](https://developers.hubspot.com/docs/cms/reference/hubl/variables-macros-syntax#variables) |
| `loop.depth` counts the depth of a recursive loop | HubL has no recursive loops, and `loop.depth` is always 1, even in a nested loop | [Loop properties](https://developers.hubspot.com/docs/cms/reference/hubl/loops#loop-properties) |
| `hubdb_table_rows`, `hubdb_table_row` and `hubdb_table` are limited to 10 calls per page | A template preview rendered 12 calls of each without complaint. The limit may still apply to published pages, so **HubL**ocal counts each function's calls across the page (layouts, includes and modules included) and warns at the 11th. It still renders every call | [`hubdb_table`](https://developers.hubspot.com/docs/cms/reference/hubl/functions#hubdb_table), [`hubdb_table_row`](https://developers.hubspot.com/docs/cms/reference/hubl/functions#hubdb_table_row), [`hubdb_table_rows`](https://developers.hubspot.com/docs/cms/reference/hubl/functions#hubdb_table_rows) |
| Filter arguments have names such as `number_of_characters`, `breakword` and `rounding_method` | For most filters the names do nothing: keyword arguments are taken by position. `truncate(number_of_characters=12)` works only because it's the first argument, and `sort(attribute="n")` doesn't sort by `n` | [`truncate`](https://developers.hubspot.com/docs/cms/reference/hubl/filters#truncate), [`truncatehtml`](https://developers.hubspot.com/docs/cms/reference/hubl/filters#truncatehtml), [`round`](https://developers.hubspot.com/docs/cms/reference/hubl/filters#round) |

Some things work although the reference doesn't mention them:
`{% break %}` and `{% continue %}` (not in [For Loops](https://developers.hubspot.com/docs/cms/reference/hubl/loops)),
setting a [`namespace()`](https://developers.hubspot.com/docs/cms/reference/hubl/functions#namespace) attribute with
`{% set ns.x = ... %}` (the reference only shows reading one), the `is true` and
`is false` tests (not in [Expression tests](https://developers.hubspot.com/docs/cms/reference/hubl/operators-and-expression-tests#expression-tests)),
the HubDB operators `neq` (the same as `ne`) and `nin` (not one of the values;
see [Filters](hubdb.md#filters) for which columns take it), which the
[HubDB filter list](https://developers.hubspot.com/docs/api-reference/legacy/cms/hubdb/guide#filter-returned-rows)
leaves out.
HubDB has no `not_in` or `range` operator: the suffix is read
as part of the column name, and the call returns nothing. Use `nin`, or `gte`
with `lte`.

[`regex_replace`](https://developers.hubspot.com/docs/cms/reference/hubl/filters#regex_replace) takes RE2 syntax, as the reference
says, and [RE2's syntax page](https://github.com/google/re2/wiki/Syntax) holds:
named groups work in both the `(?P<name>...)` and `(?<name>...)` forms, while
backreferences and lookahead, which RE2 marks as not supported, render nothing.

## When **HubL**ocal is lenient, and why it warns

The aim is that **what you see locally is what HubSpot will show**. So when
HubSpot would error or drop output, **HubL**ocal produces the same output and adds a
warning explaining why, for example:

```
warning: templates/page.html:14 Chained comparisons (a < b < c) are not supported by HubL; use "and"
warning: templates/page.html:22 HubL ignores the leading "-" in "{{ -offset }}"; wrap it in parentheses or use 0 - x
```

Run `hublocal render --strict` in CI to fail on any of these.

A few differences are left as they are:

- `[1, 2.5]|sort` fails on HubSpot, which can't compare an integer with a float.
  **HubL**ocal sorts it, because numbers from JSON don't say which they are.
- `"7"|root` on text has 50 digits on HubSpot and about 16 here.
- Integers beyond 2<sup>53</sup> lose their last digits here, and the last digit
  of a fractional power (`2.5 ** 2.5`) can differ.

## Reporting a difference

If HubSpot renders something differently from **HubL**ocal, please open a
"Rendering difference" issue with the template, its data, and both outputs. If
open-source Jinjava can reproduce it, add it to `oracle/cases.json`; otherwise
add it to `oracle/hubspot-cases.json`. See [CONTRIBUTING.md](../CONTRIBUTING.md).
