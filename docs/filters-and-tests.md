# Filters and tests

Filters transform a value (`{{ value|filter(arg, key=value) }}`); tests check a
value (`{% if value is test(arg) %}`). In the tables, arguments are listed with
their defaults.

**Pass arguments by position.** Most of Jinjava's filters ignore keyword names:
keyword arguments are added after the positional ones, in the order written. So
`truncate(length=12)` works (it's the first argument anyway), but
`sort(attribute="name")` passes `"name"` as `reverse` and doesn't sort by name;
write `sort(false, false, "name")`. HubSpot behaves the same. The filters that
do read names are `default` and `d` (`default_value`, `truthy`), `map`
(`attribute`), `selectattr` and `rejectattr` (`attr`, `exp_test`), `sum`,
`divide`, `multiply`, `indent`, `truncatehtml`, the set filters (`union`, ...),
`format_date`, `format_time`, `format_datetime`, `plus_time`, `minus_time`,
`between_times`, and HubSpot's own filters such as `format_currency_value`.
`datetimeformat`, `strtotime` and `strtodate` take their arguments by
position, and `select`, `reject` and `format` ignore keyword arguments.

A filter name that isn't listed here renders **nothing** and produces a warning,
as on HubSpot.

A filter that needs an argument and doesn't get it (`x|replace("a")`, `n|add`)
makes the whole expression render nothing, as on HubSpot, and **HubL**ocal warns.

## Strings

| Filter | Arguments | Description |
|---|---|---|
| `upper`, `lower` | | Change case. |
| `capitalize` | | First character upper case, the rest lower case. |
| `title` | | Capitalize each word. |
| `trim` | | Strip spaces and control characters from both ends. It takes no argument (one is ignored, with a warning). On none or an undefined variable it gives the text `null`, which prints and is true in an `{% if %}` (**HubL**ocal warns). |
| `center` | `width=80` | Pad both sides with spaces to `width`. |
| `replace` | `old, new, count=all` | Replace occurrences. An empty `old`, or a none in place of either, changes nothing. |
| `regex_replace` | `regex, new` | Replace regex matches, with RE2 syntax (as on HubSpot): inline flags such as `(?i)` work, `\Q...\E` quotes, `(?P<name>...)` and `(?<name>...)` name groups, `\pL` / `\p{Greek}` are Unicode classes, and POSIX classes such as `[[:alpha:]]` and negated ones such as `[[:^digit:]]` work inside brackets. There are no backreferences, lookahead, lookbehind, atomic groups, possessive quantifiers or `\Z`. In `new`, `$0` is the whole match, `$1` a group, `${name}` a named group and `\$` a literal `$`. An invalid pattern renders nothing, with a warning. |
| `cut` | `to_remove` | Remove every occurrence of a substring. |
| `split` | `separator, limit=0` | Split into a list, on any whitespace if there's no separator. **Trims each piece and drops empty ones** (Jinjava): `"a, b,,c"\|split(",")` is `[a, b, c]`. With `limit`, the last piece holds the rest as written. |
| `truncate` | `length=255, killwords=false, end="..."` | Shorten to `length`. Without `killwords`, cuts back to the previous space and keeps it: `"The quick brown fox"\|truncate(12)` is `"The quick ..."`. `killwords` is read as Java reads a boolean: `true`, `yes`, `on`, `y`, `t` or `1`; anything else, such as `"…"`, is false. To change `end`, pass all three: `truncate(5, false, "…")`. |
| `truncatehtml` | `length=255, end="...", breakword=false` | Truncate the visible text of HTML and close any tags left open. Entities count as one character. As on HubSpot, the HTML is re-serialized: text is re-escaped (`<` that starts no tag becomes `&lt;`), and top-level block elements go on their own lines. |
| `closehtml` | | **Not a filter on HubSpot**: Jinjava has the code but never registers it, so it prints nothing. **HubL**ocal prints nothing too, and warns. |
| `striptags` | | Remove tags and collapse whitespace. As in Jinjava, `<br>` and block tags (`<p>`, `<div>`, `<li>`, ...) leave a space: `a<br>b` gives `a b`, but `<b>e</b>f` gives `ef`. Every HTML5 entity is decoded (`&quot;` gives `"`, `&rarr;` gives `→`, `&nbsp;` a space; `&copy` works without its `;`), and the text is then read as HTML again, as Jinjava's `Jsoup.clean` does: an escaped tag (`&lt;i&gt;`) is removed, and `&`, `<` and `>` in the result come out as `&amp;`, `&lt;` and `&gt;`. Script, style and iframe contents, comments, `<!DOCTYPE ...>` and the like are dropped, and so is everything after a `<!--` or tag that isn't closed. A `<` that doesn't start a tag (`a < b`) is text. |
| `wordcount` | | Number of runs of letters, digits and `_`, so `it's` and `well-known` count as two each. |
| `wordwrap` | `width=79, break_long_words=true` | Wrap text with newlines. Line breaks already in the text are ordinary characters to it. A third argument is ignored, with a warning. |
| `indent` | `width=4, indentfirst=false` | Indent each line except the first, blank lines included. `width` can be a number in a string; anything else, or another keyword (`first=`), renders nothing. |
| `format` | `*args` | `%`-style formatting: `"%s has %d"\|format(name, n)`. |
| `urlize` | `trim_url_limit, nofollow=false, target` | Turn URLs and email addresses into links. Returns a plain string, as Jinjava does, so with autoescape on the result is escaped. |
| `string` | | Convert to a string. `none`, and a name that isn't defined, give `null`, as in Jinjava. |
| `reverse` | | Reverse a string or a list. Any other value, a dict too, comes back unchanged. |
| `md5` | | Hex digest of a string. Any other value comes back unchanged. There's no `sha256` in HubL: it prints nothing, with a warning. |
| `b64encode`, `b64decode` | `encoding="UTF-8"` | Base64. The encoding can also be `US-ASCII`, `ISO-8859-1`, `UTF-16`, `UTF-16BE` or `UTF-16LE`. `b64decode` only takes a string. (`base64encode` and `base64decode` aren't filters on HubSpot, and print nothing.) |

## Escaping and encoding

| Filter | Description |
|---|---|
| `escape`, `e`, `escape_html`, `escape_attr`, `forceescape` | HTML-escape `& < > " '` (`escape_attr`, as on HubSpot, leaves `>` alone and writes quotes as `&#34;` and `&#39;`). The result is marked safe only when the value was, as in Jinjava and on HubSpot, so inside `{% autoescape %}`, `{{ '<b>'\|escape }}` is escaped twice (`&amp;lt;b&amp;gt;`). Unlike Jinja2, `escape` and `e` escape a value that's already marked safe (`"<b>"\|safe\|escape` gives `&lt;b&gt;`), and escaping twice escapes twice. |
| `safe` | Mark text as safe, so `autoescape` won't escape it. Filters that return text keep the mark but never add it, `xmlattr`, `render` and `sanitize_html` included. Safe text isn't a string to HubSpot: `(x\|safe) + 1` renders nothing, `"a" in (x\|safe)` is false, and two safe values are never equal. Put `\|safe` last. |
| `unescape_html` | Decode HTML entities. |
| `escapejs` | Escape for a JS string. `"` and `\` get backslashes, and `\n \r \t \b \f` are named. Other control characters, non-ASCII and `< > & '` become `\uXXXX`, as on HubSpot. |
| `escape_js` | A different escaper, as on HubSpot: `' " &` and control characters become `\xNN`; `\`, `/` and `-` get backslashes; non-ASCII and `< >` are left alone. |
| `escapejson` | Escape for a JSON string, plus `/` as `\/` and non-ASCII as `\uXXXX`. (`escape_json`, with an underscore, isn't a filter on HubSpot, and prints nothing.) |
| `escape_jinjava` | Replace `{` and `}` with entities. |
| `urlencode` | URL-encode a string or a dict with Java's `URLEncoder` rules (space becomes `+`, `/` becomes `%2F`). |
| `escape_url` | As on a portal (the `escape_url_*` cases): an `http` or `https` URL is normalized as a URL parser does it (`http://example.com` gives `http://example.com/`, the host in lower case and in punycode, a space as `%20`, `"` and `<>` percent-encoded); a `mailto:` URL is kept as written, but gives `""` if it has a space; a `tel:` URL loses its spaces; a path starting with `/`, `#` or `?` is kept as written (a space too). Anything else gives `""`: another scheme (`javascript:`, `data:`, `ftp:`), a relative path such as `page.html` or `./x`, a number, `none`. In what it returns, `&` is `&amp;`, so `{{ url\|escape_url }}` goes straight into an attribute. |
| `urldecode` | Decode a URL-encoded string, or the keys and values of a dict. A `%` without two hex digits after it renders nothing. |
| `xmlattr` | `autospace=true`. Turn a dict into HTML attributes, joined by **newlines**, with `none` written as `""` (Jinjava). `autospace` is read as a Java boolean, so `xmlattr("no")` adds no space. Keys that aren't valid attribute names are dropped with a warning. Inside a complete element (`<div ...></div>`), a HubSpot page shows spaces between the attributes, because HubSpot rewrites the page's HTML. |
| `tojson` | Compact JSON, with dict keys in alphabetical order at every level, as on HubSpot (open-source Jinjava keeps insertion order). |
| `fromjson` | Parse JSON from a string. Invalid JSON, or a value that isn't a string, renders nothing, with a warning. |
| `sanitize_html` | HubSpot's HTML sanitizer, rebuilt from its output on a portal. **Kept:** `div p span h1`–`h6 b i u em strong small big tt sub sup s strike del ins code blockquote br ul ol li a img` and the table tags. Any other tag is removed and its text kept; `script`, `style`, `iframe`, `noscript`, `noembed`, `noframes`, `title`, `object`, `svg` and `video` go with their content, as do comments; the content of `textarea` and `xmp` is kept as text. **Attributes:** `class`, `id` and `style` everywhere; `href`, `target` and `rel` on `a`; `src`, `alt`, `width`, `height` and `border` on `img`; `align`, `colspan`, `rowspan` and `valign` on table tags. `style` keeps only allowed properties (colors, fonts, text, margins, padding, borders, sizes, but not `position`, `display`, `float`, `background` and the like), lower-cased and re-spaced as HubSpot prints them (`rgb( 1 , 2 , 3 )`), and drops any declaration with `url()` or `expression()`. **Links:** only `http`, `https`, `mailto`, `tel` and relative URLs are kept (a `:` before any `/`, `?` or `#` marks a protocol, after removing tabs and newlines, so `jav&#x09;ascript:` is dropped); spaces become `%20`. A link with a target gets `rel="noopener noreferrer"` added. An `a` or `span` with no attributes left is unwrapped, and such an `img` is removed. **Structure:** unclosed tags are closed, a table gets its `<tbody>`, and whitespace between list items and table rows is dropped. Text is escaped (`&amp; &lt; &gt; &nbsp;`). `none` gives `""`. Badly nested markup, such as an `<li>` with no list, is repaired more simply than HubSpot does. The argument (`'basic'`, ...) is ignored, as on HubSpot. A page on HubSpot also rewrites relative links and adds `target="_self"` to `#` links, after the filter runs. |

## Numbers

| Filter | Arguments | Description |
|---|---|---|
| `int` | `default=0` | Convert to an integer, truncating. Strings are parsed with the [locale](fidelity.md#locale), so `"1.5"` is `15` in de-DE. A string that doesn't parse completely gives `default`. HubL has no `base` argument; a second argument is ignored, with a warning. |
| `float` | `default=0.0` | Convert to a **32-bit** float, as on HubSpot: `"3.14159265358"\|float` is `3.1415927`, `0.1\|float == 0.1` is false, and `"3.14"\|float * 2` is `6.28000020980835`. Add `\|round(2)` before you print. Strings are parsed with the locale, as for `int`. |
| `abs` | | Absolute value. A string keeps its decimals: `"-3.50"\|abs` is `3.50`. |
| `round` | `precision=0, rounding_method="common"` | `common` rounds half away from zero; `ceil` and `floor` also work. `none` gives nothing, and a value that isn't a number (`true`, `'abc'`, `' 3 '`, infinity) fails the expression, as in Jinjava. Only ASCII digits count, unlike Java, which also reads other scripts' digits. Keeps the precision as decimals: `9.5\|round(2)` is `9.50`. A negative precision rounds to tens, hundreds and so on, printed as Java's BigDecimal prints it: `1234\|round(-2)` is `1.2E+3`. Very small results print the same way (`1e-10\|round(12)` is `1.00E-10`). |
| `add` | `addend` | Exact decimal addition: `0.1\|add(0.2)` is `0.3`, where `0.1 + 0.2` is `0.30000000000000004`. A value that isn't a number renders nothing. |
| `multiply` | `multiplier` | Exact decimal multiplication. A float on the **left** is taken at its full binary value, so `0.1\|multiply(3)` prints 55 decimals; write `3\|multiply(0.1)` (`0.3`), or round the result. |
| `divide` | `divisor` | Divides and **rounds half-up to the dividend's decimal places** (Jinjava): `5\|divide(2)` is `3`. Use `/` for exact division. Dividing by 0 renders nothing. |
| `divisible` | `divisor` | Boolean. A string is never divisible; the divisor must be a whole number other than 0. |
| `log` | `base=e` | Logarithm (float). |
| `root` | `root=2` | Nth root (float). The value must be above 0. |
| `filesizeformat` | `binary=false` | `1500` → `1.5 KB`; with `binary`, `2048` → `2.0 KiB`. |
| `format_number` | `locale, max_decimal_precision` | Locale-aware number formatting. `locale` defaults to the environment's; an ill-formed tag such as `de_DE` (use `de-DE`) means the root locale. Arguments are read by position, even when named. Keeps as many decimals as the input has, up to `max_decimal_precision`, rounding half to even. A `max_decimal_precision` that isn't an integer (`1.0`, `"x"`, `none`, an undefined variable, or out of int range) makes the filter fail, so nothing renders, with a warning. Only a leading number is read (`"12abc"` is 12; the exponent must be an upper-case `E`). A value with no leading number, such as `true`, warns and is returned unchanged. |
| `format_currency_value` | keywords only: `locale=, currency=, maxDecimalDigits=, minDecimalDigits=` | Locale-aware currency formatting. HubSpot ignores positional arguments, so `format_currency_value('de-DE', 'EUR')` uses the portal's locale and currency; **HubL**ocal does the same, and warns. Defaults come from the `locale` and `currency` options. Separators are kept as the locale writes them, such as the no-break space in `1.234,50 €`, which HubSpot uses too. |
| `format_currency` | `locale, currency` (by position or keyword) | HubSpot's older currency filter, now deprecated there. A whole number has no decimals (`3` is `$3`), and any other number has exactly two (`3.0` is `$3.00`). Numbers round half to even (`0.125` is `$0.12`), unlike `format_currency_value`, which rounds half up. Numeric text such as `"12"` counts as a number; other text comes back unchanged. A locale Java doesn't know uses the root format (`$ 1,234.50`, with a no-break space, and `￥`, `AU$`, `HK$`, `NZ$`, `NT$`, `SEK`, `DKK` and `NOK` for JPY, AUD, HKD, NZD, TWD, SEK, DKK and NOK). That includes underscore forms such as `de_DE`, which Java doesn't read as a locale. A currency it doesn't know gives `""`, and so does a lower-case code such as `eur`. All of these warn. |
| `geo_distance` | `lat, lon, unit` | The distance from a HubDB LOCATION value (`row.place\|geo_distance(42.36, -71.06, 'MI')`), as a float on the WGS84 ellipsoid (Vincenty's formula, as on HubSpot). Units are `M` (the default), `KM`, `MI` and `FT`, in any case; any other unit, or `NM`, gives nothing and warns. Coordinates must be numbers or plain decimal text (`'40.71'`); missing values, `none`, `''`, `' 40 '` and `'0x10'` give nothing. A latitude past a pole folds over it (`91, 0` is `89, 180`), and a huge one gives `NaN`, as on HubSpot. Near the opposite side of the Earth the formula doesn't converge, and HubSpot gives the same, slightly short, distance. Results matched HubSpot exactly or to a few micrometers in the cases checked, so the last digits can differ. Any value that isn't a HubDB location, a dict included, comes back unchanged (with a warning), and `none` gives nothing. `geo_distance(...)` as a *function* doesn't measure on HubSpot: with a HubDB location and at least four arguments it gives `0.0`, whatever the other values are, except that a latitude of the number `0` renders nothing; anything else renders nothing too. **HubL**ocal does the same and warns. In HubDB queries, `geo_distance` is a query filter instead; see [HubDB](hubdb.md). |
| `convert_rgb` | | A hex color as `r, g, b`: `"#ff8800"\|convert_rgb` is `255, 136, 0` (`#f80` works too). It follows `color_variant`'s rules: six characters that aren't hex give `""`, and anything that isn't 3 or 6 characters long once one `#` is removed comes back with a `#` in front (`""` gives `#`, none gives `#null`), with a warning. |
| `bool` | | True for `true`, `1`, and the words `true`, `yes`, `on`, `y` and `t` in any case. Everything else is false, `7` and `1.0` too. |

## Lists and dicts

| Filter | Arguments | Description |
|---|---|---|
| `length`, `count` | | Number of items or characters. Undefined gives 0. |
| `first`, `last` | | First or last item. A string counts as a single item, so it is returned whole. |
| `list` | | Convert to a list. A string becomes a list of its characters. A dict or a number becomes a one-item list: `{'a': 1}\|list` is `[{a=1}]`. |
| `join` | `separator="", attribute` | Join items, optionally taking an attribute of each. |
| `sort` | `reverse=false, case_sensitive=false, attribute` | Sort; `attribute` can be a dotted path. The sort is stable, `reverse=true` included: tied items keep their input order, so two sorts in a row give a secondary order. Dicts, lists and `.items()` pairs count as equal, as in Jinjava, so they stay in input order unless you give an `attribute`. A `none` item, or an item without the `attribute`, renders nothing and warns (drop them first with `\|reject("none")` or `\|selectattr("n")`). |
| `dictsort` | `case_sensitive=false, by="key"` | Sorted pairs, ascending; each has a `key` and a `value`, or use `for k, v in`. There's no `reverse` argument (a third argument is ignored, with a warning); add `\|reverse`. |
| `unique` | `attr` | Remove duplicates. `2` and `2.0` are different. |
| `sum` | `start=0, attribute=` | Add items up, exactly. **The attribute only works by name**, `sum(attribute="price")`: a first positional argument is the number to start from, so `sum("price")` is 0 (**HubL**ocal warns). Items that aren't numbers count as 0. |
| `batch` | `linecount, fill_with=none` | Chunks of `linecount` items. **The last chunk is padded with `fill_with`** (none by default, which prints as `null`). A `linecount` that isn't a whole number, such as `2.5`, gives `[]`; a negative one gives one unpadded chunk. |
| `slice` | `slices=3, fill_with` | In Jinjava this makes **chunks of `slices` items** (not `slices` chunks, as in Jinja2). The size must be positive and is capped at 1000; a size that isn't a whole number means 3. |
| `groupby` | `attribute` | A list of `{grouper, list}` objects, in first-seen order. `grouper` is always text: `1` and `"1"` are one group, and none is `"null"`. |
| `map` | `attribute=` or `filter_name, *args` | `items\|map(attribute="name")` or `items\|map("upper")`. A name that isn't a filter reads that attribute: `items\|map("name")`. |
| `select`, `reject` | `test, *args` | Keep or drop items that pass a test: `nums\|select("odd")`. |
| `selectattr`, `rejectattr` | `attr, test, *args` | Same, on an attribute: `people\|selectattr("dept", "equalto", "Sales")`. With no test, uses truthiness. |
| `attr` | `name` | Look up an attribute by name. |
| `random`, `shuffle` | | Random item, or a shuffled copy. |
| `union`, `intersect`, `difference`, `symmetric_difference` | `other` | Set operations that keep order. |
| `default`, `d` | `default_value, truthy=false` | Use the default if the value is undefined or none, or, with `truthy`, if it is falsy. **A number or boolean default becomes text**: `(missing\|default(5)) + 1` is `51`; add `\|int`. Lists and dicts stay as they are. Any other keyword name makes the expression render nothing. |
| `pprint` | | Debug output with the Java type: `(String: x)`, `(Long: 3)`, `(SizeLimitingPyList: [1])`. |
| `render` | | Render a string as a template in the current scope. |
| `ipaddr`, `ipv4`, `ipv6` | `function` | With no argument: is the value an IP address (of that version)? With `"address"`, `"prefix"`, `"netmask"`, `"network"`, `"broadcast"`, `"gateway"`, `"public"` or `"private"`, that part of a `1.2.3.4/24` address. On a list or a dict, keeps the items that pass (or their results). |

There are no `min` and `max` filters in HubL. To get the smallest item, sort and
take the first: `{{ (items|sort)|first }}`.

## Dates

A date value (from `strtotime`, `strtodate`, `plus_time`, `local_dt`, ...) has
the parts `year`, `month` (also `monthValue`), `day`, `hour`, `minute`,
`second` and `microsecond`, all numbers, and a `strftime(format)` method:
`{{ d.year }}`, `{{ d.strftime("%Y/%m/%d") }}`. As on HubSpot, `microsecond` is
really the milliseconds (0 to 999), and there's no `weekday()`, `isoweekday()`
or `date()`; use `|datetimeformat("%a")` or `"%A"` for the name of the day. A
number of milliseconds isn't a date and has no parts; turn it into one with
`|strtotime` or use the date filters on it.

Dates keep their time zone, as on HubSpot. The parts, the printed form,
`strftime()` and `datetimeformat` (when you don't give it a zone) all use it:

- `strtotime` keeps the zone it parsed. `"2026-03-05T10:20:30+05:00"` gives
  `hour` 10, prints `2026-03-05 10:20:30`, and its `zone` is `+05:00`. A `Z` in
  the input gives ZoneOffset.UTC, whose `%Z` is `Z`.
- `local_dt` is now in the portal's time zone (`--timezone`, default UTC), and
  `year` is its year.
- Other dates (numbers, `strtodate`, ISO strings) are in UTC, and `%Z` prints `UTC`.
- `plus_time` and `minus_time` keep the zone. Days and longer move the local
  date (12:00 the day before a DST change plus 1 day is 12:00), while hours and
  shorter move the instant.
- Two dates are equal (`==`) only for the same instant in the same zone.

`today()` is different: it's a Java ZonedDateTime, as on HubSpot.
- It prints as `2026-12-05T00:00+09:00[Asia/Tokyo]`, or `2026-12-04T00:00Z`
  with no zone.
- It has Java's getters instead of the parts above. HubLocal supports `year`,
  `monthValue`, `dayOfMonth`, `dayOfYear`, `hour`, `minute`, `second`, `nano`,
  `zone` and `offset`. `month` and `dayOfWeek` are Java enums, which print
  nothing.
- `plus_time` and `minus_time` on it give a PyishDate in the same zone.
- Zone ids are case-sensitive, as in Java: `today("utc")` and `today("us/eastern")` render nothing.
- It never equals a PyishDate, even for the same instant and zone: `today() == (today()|plus_time(0, 'days'))` is false.
  `today("UTC+2")` keeps its prefix (`UTC+02:00`).
- It has no `strftime()`. HubSpot refuses to save a template that calls it,
  so use `|datetimeformat`.

Like Java, a local time that doesn't exist because the clocks go forward
moves later by the gap (`02:30` on the change day is `03:30`), and one that
happens twice takes the earlier one. Old local mean times keep their seconds
(`+00:17:30` for Brussels in 1890; `%z` prints `+0017`). Dates before 1 AD
print the year of the era: ten years before `0001-01-01` is `0010-01-01`.

Java names some zones differently from Node: `%Z` for Asia/Tokyo is `JST` on
HubSpot but `GMT+9` locally. Offsets (`%z`) are the same.

Date values can be epoch milliseconds (HubSpot's usual format), JS `Date`
objects or ISO 8601 strings (`2026-01-02`, `2026-01-02T10:30:00Z`, `2026-01-02 10:30:00+01:00`). Other strings, such as `Dec 3 2026`, warn and render nothing; parse them with `strtodate` or `strtotime`. An ISO string with no zone (`2026-01-02T10:30`) is read
as UTC, so output doesn't depend on the machine's time zone. A missing value means "now". The default timezone is
UTC, even on HubSpot portals set to another zone; with no zone given, the Java
pattern letter `z` prints `Z`. Month and day names, and the preset styles, use
the `locale` argument or else the environment's [locale](fidelity.md#locale).

| Filter | Arguments | Description |
|---|---|---|
| `datetimeformat` | `format="%H:%M / %d-%m-%Y", timezone, locale` | strftime formatting. The codes are `%a %A %b %B %c %d %e %f %h %H %I %j %k %l %m %M %p %S %U %w %W %x %X %y %Y %z %Z %%`, plus `%OB` (the standalone month name, which differs in some languages). Any other code makes the expression render nothing. As in Jinjava, each code stands for a Java pattern, and `%-` drops the pattern's first letter. That removes the padding from `%-d` and `%-H`, but `%-e`, `%-k`, `%-p` and `%-z` print nothing, `%-y` is the four-digit year, `%-b` is the month number, and `%-a`/`%-A` are the short day name. `%w`, `%U` and `%W` follow the locale's week, so `%w` is 1 on the first day of the locale's week (Sunday in en-US, Monday in most of Europe). `%c`, `%x` and `%X` are the locale's medium date and time, short date, and medium time. The locale must be a hyphenated tag (`de-DE`): as in Jinjava, one Java can't read, such as `de_DE`, gives the root locale (`Dec`, `Thu`, `2026-12-03`). A bare language such as `fr` has Sunday-first weeks. A format without `%` is a Java pattern (an invalid one, such as `hello`, makes the expression render nothing), and `short`, `medium`, `long` and `full` are localized styles. `long` and `full` join the date and time the way Java does, which isn't always what other tools print: `December 3, 2026, 5:05:09 PM UTC` (not "at"), `3 dicembre 2026 17:05:09 UTC` in Italian. `%Y` prints a year past 9999 with a `+` (`+275760`), as Java does. |
| `format_date` | `format="medium", timezone, locale` | `short`, `medium`, `long`, `full`, or a Java pattern (`"yyyy/MM/dd EEEE"`). Pattern letters include `Y` and `w` (week-based year and week, using the locale's first day of the week), `e` (day of week counted from that first day), `Q` (quarter; names in English only), five letters for narrow names (`MMMMM`), `zzzz` (long zone name), `ZZZZ`/`O` (`GMT+05:30`), and `''` for a quote. |
| `format_time` | `format="medium", timezone, locale` | Same for times. Preset styles put a narrow no-break space before AM/PM, as Java 21 does. |
| `format_datetime` | `format="medium", timezone, locale` | Date and time together. |
| `unixtimestamp` | | Epoch milliseconds. |
| `strtodate` | `format` | Parse a date with a Java pattern, or a strftime format if it contains `%` (as in Jinjava, `%-` drops one letter from the Java pattern, so `%-B` reads a short month name), and return midnight UTC on that date: `"2025-12-01"\|strtodate("yyyy-MM-dd")`. Also a function: `strtodate(string, format)`. Time fields in the pattern must match but are dropped. Input that doesn't match renders nothing. |
| `strtotime` | `format` | Parse a date and time with a Java pattern, or a strftime format if it contains `%`. Also a function: `strtotime(string, format)`. There's no timezone argument. **The pattern must include a time of day and a zone** (`Z`, `X`, `O`, `z` for a name such as `UTC`, `VV` for an id such as `Europe/Paris`); without them, or with a field out of range (month 13), the expression renders nothing, as on HubSpot. A day past the end of the month (Feb 30) becomes the last day. |
| `plus_time`, `minus_time` | `diff, timeunit="days"` | Add or subtract a whole number of `millennia`, `centuries`, `decades`, `years`, `months`, `weeks`, `days`, `halfdays`, `hours`, `minutes`, `seconds`, `millis`, `micros` or `nanos` (Java's names; `day` isn't valid). Adding months or years keeps the day if it can, or uses the month's last day (Jan 31 + 1 month is Feb 28). Another unit or a fractional amount renders nothing, with a warning. |
| `between_times` | `end, timeunit="days"` | Whole units between two dates. |

## Tests

| Test | Description |
|---|---|
| `defined`, `undefined` | Whether the variable exists and isn't `none`. In HubL a `none` value counts as undefined. |
| `none` | The value is none. A missing variable or key is none too, as in Jinjava. `is null` is a syntax error. |
| `true`, `false` | The value is that boolean. `1 is true` and `'true' is true` are false. |
| `number`, `integer`, `float`, `boolean`, `string`, `mapping`, `sequence`, `iterable` | Type checks. `4 / 2` is a float (`2.0`), not an integer. `sequence` and `iterable` are true only for lists, not for strings or dicts. |
| `odd`, `even`, `divisibleby(n)` | Number checks. A string is never odd, even or divisible. |
| `lower`, `upper` | Every character is a lower-case (or upper-case) **letter**: `"ab cd" is lower` and `"a1" is lower` are false. |
| `equalto(x)` / `eq` / `==`, `ne` / `!=`, `lt` / `lessthan` / `<`, `le` / `<=`, `gt` / `greaterthan` / `>`, `ge` / `>=` | Comparisons, which convert types as the operators do. The symbols work after `is` too: `x is >= 3`. `lte` and `gte` aren't tests. |
| `sameas(x)` | The same object. |
| `in(list)` / `within(list)` | The value is in the list. Text or a dict on the right renders nothing; use the operator, `"a" in "abc"`. |
| `containing(x)`, `containingall(list)` | The sequence contains x, or all of the list. |
| `string_containing(x)`, `string_startingwith(x)` | String checks. False for a value that isn't a string; text marked `\|safe` renders nothing. |
| `truthy` | Truthiness. |

`list`, `callable`, `macro`, `safe` and `escaped` aren't tests on HubSpot: an
expression with one renders nothing. For a list, use `is iterable`.

A single argument can be written without parentheses: `{% if n is divisibleby 3 %}`.
