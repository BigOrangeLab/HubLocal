# HubL language support

HubL is HubSpot's dialect of Jinja, rendered by HubSpot's Java engine, Jinjava.
This page lists what **HubL**ocal supports. Where Jinjava behaves differently from
Python's Jinja2, **HubL**ocal follows Jinjava. The differences are summarized in
[Fidelity](fidelity.md).

## Syntax

| Syntax | Meaning |
|---|---|
| `{{ expression }}` | Output a value. |
| `{% tag ... %}` | A statement: `if`, `for`, `set`, and so on. |
| `{# comment #}` | Removed from the output. |
| `{%- ... -%}`, `{{- ... -}}`, `{#- ... -#}` | Strip whitespace before (`-` on the left) or after (`-` on the right). |
| `{% raw %}...{% endraw %}` | Output the contents literally. |

> ⚠️ **`{{ -x }}` drops the minus.** Jinjava reads a leading `-` inside `{{` as
> whitespace control, even with a space in between, so `{{ -7 }}` renders `7`.
> **HubL**ocal copies this and warns. Write `{{ 0 - x }}` or `{{ (-x) }}` instead.

End tags can be written `{% endfor %}` or `{% end_for %}`.

## Expressions

**Literals**

| Kind | Examples |
|---|---|
| Strings | `"double"` or `'single'`, with `\n`, `\t`, `\uXXXX` escapes. Adjacent string literals are joined. |
| Numbers | `42` (integer) and `4.2` (float). Integers and floats are separate types (see [Fidelity → Numbers](fidelity.md#numbers)). |
| Booleans | `true` / `True`, `false` / `False` |
| None | `none` / `None` / `null` |
| Lists | `[1, 2, 3]` |
| Tuples | `(1, 2)` |
| Dicts | `{"key": value}`. Bare identifiers are string keys, so `{name: "Ada"}` is the same as `{"name": "Ada"}`. Only a dict's own keys are visible: `d.constructor` or `d.__proto__` is undefined unless the dict has that key. |

**Operators**, from loosest to tightest binding:

| Operator | Notes |
|---|---|
| `a if cond else b`, `cond ? a : b` | Inline if. Without `else`, the result is undefined. |
| `or`, `\|\|` | Returns the first truthy operand: `x or "default"`. |
| `and`, `&&` | Returns a **boolean**, not an operand. |
| `==` `!=` `<` `>` `<=` `>=`, `in`, `not in`, `eq ne lt gt le ge` | **One comparison per expression**: `a < b < c` is an error. `1 == "1"` and `"" == 0` are true; comparing a number with a string that isn't one (`"abc" == 0`) makes the expression render nothing. `in` converts the value to each list item's type, so `"1" in [1]` is true. |
| `~` | String concatenation. |
| `+` `-` | `+` concatenates if either side is a string, so `'1' + 1` is `"11"`. A list on the left takes what's added to it: `[1] + [2]` and `[1] + 2` are both `[1, 2]`. Two dicts are merged, with the right one winning. |
| `*` `/` `//` `%` `div` `mod` | `/` always gives a float. `//` floors. `%` keeps the dividend's sign (`-7 % 3` is `-1`). A string operand is read as a number (`'5' * 2` is `10`); one that isn't a plain number, such as `'1,000'`, makes the expression render nothing. |
| `**` | Power. |
| `not`, `!`, unary `-` / `+` | `not` binds tighter than comparisons: `not a == b` means `(not a) == b`. Filters bind tighter than unary minus: `-2\|abs` is `-(2\|abs)`, which is `-2`. |
| `\|filter`, `is test` | Filters bind tighter than `not`: `not x\|length` means `not (x\|length)`. |
| `.attr`, `[key]`, `[a:b]`, `(args)` | Attribute access, subscripts, slices, calls. |

**Access and calls**
- `obj.name` and `obj["name"]` both look up dict keys. On lists, use `list[0]`;
  `list.0` is a syntax error in HubL.
- Slices `seq[a:b]` work, and negative indexes count from the end. A step
  (`seq[::2]`) is a syntax error.
- Calls accept positional and keyword arguments: `macro(1, b=2)`.

**Methods on values**
- Lists: `append`, `extend`, `insert`, `pop`, `remove`, `index`, `count`,
  `reverse`, `sort`, `copy`, `clear`, `contains`. `remove`, `index`, `count`
  and `contains` don't convert types, unlike `in`: `[1].contains("1")` and
  `[1.0].contains(1)` are false.
- Dicts: `items`, `keys`, `values`, `get`, `update`, `pop`, `setdefault`,
  `copy`, `clear`. `items()` returns entries with `.key` and `.value` that
  unpack in `for k, v in d.items()`.
- Strings: Java `String` methods only, such as `toUpperCase()`,
  `startsWith(x)`, `contains(x)`, `replace(a, b)`, `substring(a, b)`,
  `length()`, `split(regex)`, `strip()`. Python string methods (`upper()`,
  `startswith()`) don't exist; use filters such as `|upper` instead.

## Tags

### `if` / `elif` / `else` / `unless`

```jinja
{% if user.is_admin %}Admin{% elif user %}Member{% else %}Guest{% endif %}
{% unless items %}No items{% endunless %}
```

`elseif` and `else if` work as aliases of `elif`.

False values are `false`, `none`, undefined variables, `0`, an empty string,
list or dict, and the string `"false"` in any case (`"False"`, `"FALSE"`).
The last one catches out data from forms and CSV files.

A test that fails (comparing `"abc"` with a number, say) counts as false and
warns, so the next `elif` or the `else` runs. For `unless`, a failing test
also counts as false, so the `unless` body runs.

### `for`

```jinja
{% for item in items %}
  {{ loop.index }}/{{ loop.length }}: {{ item }}{% if not loop.last %},{% endif %}
{% endfor %}

{% for key, value in data.items() %}{{ key }}={{ value }}{% endfor %}
{% for a, b in [[1, 2], [3, 4]] %}{{ a }}{{ b }}{% endfor %}
```

**How iteration works:**
- Looping over a dict gives its **values**. Use `.items()` for key/value pairs.
- A string is a single item: the loop runs once, with the whole string.
- `none` or undefined loops zero times.

**Loop variables:** `loop.index`, `index0`, `revindex`, `revindex0`, `first`,
`last`, `length`, `previtem`, `nextitem`, `cycle(...)` and `changed(...)`.
`loop.depth` is always 1, and there is no `loop.parent`.

`{% break %}` leaves the loop and `{% continue %}` goes on to the next item.
Either one skips the rest of the loop body's own tags, but the tag around it
still finishes: in `{% if x %}{% continue %}after{% endif %}`, `after` prints.
If one runs outside a loop, the whole page is blank, as on HubSpot. In a
macro, `caller()` or `|render` called from inside a loop, it acts on that loop;
with no loop around them, only that call renders nothing.

**Not supported by HubL:**
- `{% else %}` inside `for` is ignored: its content becomes part of the loop body.
- `for x in y if cond` is read as an inline-if (`y if cond`), not as a filter.

A variable set inside a loop is still there on the loop's next pass, and gone
once the loop ends (so `{% set n = n + 1 %}` counts up inside the loop, but the
outer `n` doesn't change). To collect values for after the loop, append to a
list or update a dict:

```jinja
{% set names = [] %}
{% for p in people %}{% do names.append(p.name) %}{% endfor %}
```

### `set`

```jinja
{% set title = "Hello" %}
{% set a, b = 1, 2 %}                 {# the number of values must match #}
{% set html %}<b>{{ title }}</b>{% endset %}
{% set loud | upper %}hello{% endset %}
```

`{% set a, b = some_list %}` is an error in HubL: the number of names and values
must match.

To change a value from inside a loop, use a `namespace()`:

```jinja
{% set ns = namespace(total=0) %}
{% for p in products %}{% set ns.total = ns.total + p.price %}{% endfor %}
{{ ns.total }}
```

`{% set d.x = 1 %}` on anything but a namespace changes nothing (**HubL**ocal warns).

### `do`

Evaluates an expression and throws the result away, for its side effects:
`{% do list.append(x) %}`, `{% do dict.update({"k": 1}) %}`.

### `macro` and `call`

```jinja
{% macro button(label, style="primary") %}
  <button class="btn btn-{{ style }}" {{ kwargs|xmlattr }}>{{ label }}{{ caller() if caller }}</button>
{% endmacro %}

{{ button("Save") }}
{{ button("Delete", style="danger") }}
{% call button("More") %} <span class="caret"></span>{% endcall %}
```

- Inside a macro, `varargs` holds extra positional arguments and `kwargs` holds
  extra keyword arguments.
- Macros can call themselves.
- `{% call(x) ... %}` (passing arguments to `caller`) isn't supported in HubL.
- A macro reads variables from where it's **called**, not where it's defined,
  as in Jinjava. A loop variable at the call wins over a page variable of the
  same name, and a helper macro imported into a module's `module.html` can
  print `{{ module.heading }}`. A macro from another file (`import` or `from`)
  also sees that file's top-level variables, which win over the caller's. A
  parameter the call leaves out, with no default, isn't set, so a variable of
  the same name at the call shows through. A `{% set %}` inside a macro stays
  inside it.

### `include`, `import`, `from`

```jinja
{% include "./partials/header.html" %}
{% include "./partials/optional.html" ignore missing %}
{% import "./macros.html" as ui %}{{ ui.button("Go") }}
{% from "./macros.html" import button, card as c %}
{% import "./variables.css" %}{{ brand_color }}
```

- Paths starting with `./` or `../` are relative to the current template.
  Every other path, with or without a leading `/`, starts at the root of the
  design manager (`--root`).
- An included template shares the current variables. Variables it sets **stay
  set** in the including template afterwards, as on HubSpot.
  `include ... without context` gives it a fresh scope instead.
- A missing include leaves `<!-- Missing Template at Path: '...' -->` in the
  output, as HubSpot does, plus a warning. `ignore missing` leaves nothing.
- An imported template's top-level code can read the importing template's
  variables, but what it sets stays its own: its top-level macros and `set`
  variables become attributes of the import, and don't change the importer's.
- A bare `{% import "./file" %}`, with no `as`, puts the file's macros and
  top-level `set` variables straight into the current scope, as `{% set %}`
  would (inside a `for` loop or macro, until it ends), and drops the file's
  output. Themes use it to share
  variables between stylesheets. This follows Jinjava's source, and a
  portal case confirms it; see
  [fidelity.md](fidelity.md#macros).
- A template loses the whitespace at the very end of its file, as on a
  portal, which printed an included `x\n\n` as `x` (most likely the design
  manager saves files that way). Whitespace inside a tag's body, such as before
  an `{% endif %}`, stays, and so does a string rendered as HubL (`|render`, a
  module argument).
- A template's annotation, the comment at the very top that holds
  `templateType:` (`<!--\n  templateType: page\n  label: Card\n-->`), is left
  out of the page together with the whitespace right after it, as on HubSpot.
  That goes for the page template, a template it `extends`, an `include` and a
  `global_partial` alike. A comment at the top without `templateType:`
  (`<!-- note -->`) renders as written, and so does an annotation with HubL in
  it (`{{ ... }}`). A page served by HubSpot showed this for an extended layout
  and an included partial; the page template's own annotation never appears
  on a HubSpot page either.

### `global_partial`

```jinja
{% global_partial path="../partials/header.html" %}
```

A global partial is a template that starts with a `templateType: global_partial`
annotation, usually a header or footer. **HubL**ocal renders it as a HubSpot
page does, inside a `div` that names the partial's path from `--root`:

```html
<div data-global-resource-path="theme/templates/partials/header.html"><header>...</header></div>
```

- `path` resolves like an `include` path: `./` and `../` are relative to the
  current template, and any other path starts at `--root`. Set `--root` to the
  folder that holds the theme folder so the path in the `div` matches the one
  on HubSpot.
- The annotation comment and the whitespace right after it are left out, and
  so is the whitespace at the end of the partial, as on HubSpot.
- A partial without the `templateType: global_partial` annotation at the top
  renders nothing, not even the `div`, as on HubSpot, and **HubL**ocal warns.
  The annotation must be plain text: one with HubL in it (`{{ ... }}`) isn't
  recognized.
- The partial sees the template's variables. A `{% set %}` inside it doesn't
  carry over to the template, unlike an `include`.
- Unlike an `include`, the partial shares the page's blocks. When a block
  name is defined more than once, the first definition reached wins
  everywhere: a child template's override first, then whichever of the
  page's block and the partial's block comes first in the page. So
  `{% global_partial ... %}{% block x %}page{% endblock %}` shows the
  partial's `x` in both places.
- A missing partial, or a tag with no `path`, renders nothing, with a warning.
  HubSpot leaves no marker for a missing partial.

The wrapper and whitespace were copied from a page rendered by HubSpot. The
`hs_global_partial_*` cases in `oracle/hubspot-cases.json` check the scope
rule, root paths, blocks, and unannotated and missing partials on a portal. A
child template's override was checked by hand, because the comparison harness
can't record a page that uses `extends`. Editing the partial's content in HubSpot's global
content editor is not supported: the template is rendered as written.

### `extends`, `block`, `super()`

```jinja
{# base.html #}
<title>{% block title %}Site{% endblock %}</title>
{% block content %}{% endblock %}

{# page.html #}
{% extends "./base.html" %}
{% block title %}About – {{ super() }}{% endblock %}
{% block content %}...{% endblock %}
```

Templates can extend templates that extend others, to any depth. In a child
template, code outside blocks runs (so `set` and `import` work) but its output is
discarded.

### `cycle`, `autoescape`, `ifchanged`

```jinja
{% for row in rows %}<tr class="{% cycle 'odd','even' %}">...{% endfor %}
{% autoescape %}{{ user_input }}{% endautoescape %}
{% for p in posts %}{% ifchanged p.year %}<h2>{{ p.year }}</h2>{% endifchanged %}...{% endfor %}
```

Write `cycle` values with **no spaces** between them: `{% cycle 'odd', 'even' %}`
is a syntax error that blanks the whole page on HubSpot (and in **HubL**ocal).
`{% cycle 'odd','even' as c %}` prints nothing and sets `c` to the whole list
(`[odd, even]`), not the current value.

`cycle` values are **not expressions**. Each is quoted text, or else a
variable name (with dots, like `row.color`), or else printed as written:
`{% cycle x,'b' %}` prints `x`'s value, `{% cycle 1+1,'b' %}` prints `1+1`, and
a variable that's missing or `none` prints its own name. Filters don't work
there: `{% cycle "x"|lower,"b" %}` opens a quote it doesn't close, which blanks
the whole page when the tag runs. A single value that names a list cycles
through that list (`{% cycle colors %}`), which must hold strings: naming
anything else, or a list of numbers, blanks the page. Dots reach into dicts
and lists (`row.color`, `colors.0`). `autoescape` doesn't escape cycle's output.
Inside a macro, these errors (but not the space after a comma) make only
that call render nothing.

Inside `autoescape`, as on HubSpot, everything printed with `{{ }}` is escaped
unless it's marked `|safe`, and that includes a macro's output (`{{ m() }}`),
`{{ caller() }}` and `{% set %}` blocks. The HTML a macro writes is escaped
too, so call macros outside `autoescape`, or mark them `{{ m()|safe }}`.
`|escape` on plain text is escaped twice there.

`ifchanged` needs a variable to watch. Without one it's an error, as on HubSpot.

### Not HubL (warned and ignored)

`{% filter %}` and `{% with %}` exist in Jinja2 but not in HubL. **HubL**ocal does
what HubSpot does: it ignores these tags (with a warning) and renders their
contents as ordinary content.

### HubSpot-specific tags

`{% flip %}...{% endflip %}` renders nothing, as on HubSpot, with a warning.

`{% module %}` renders custom modules from `module.html` and the defaults in
`fields.json`: see [Modules](modules.md). Its arguments aren't HubL
expressions, so quote every value.

`{% dnd_area %}` and the `dnd_*` tags inside it render HubSpot's grid markup
from the template's layout: see [Drag-and-drop areas](drag-and-drop.md).

`{% menu "name" site_map_name="default" %}` prints a navigation menu from
`menus` in the site config: see [Menus](site.md#menus).

HubSpot's built-in widget tags render as they do on a portal, inside HubSpot's
`<span id="hs_cos_wrapper_NAME" class="hs_cos_wrapper ...">` wrapper:

| Tag | Renders |
|---|---|
| `{% text "n" value="..." %}` | The value, parsed and written out again: tags are kept, and in the text entities are decoded and `& < >` escaped again (`&lt;b&gt;` stays escaped, `&eacute;` becomes `é`, an unknown `&foo;` becomes `&amp;foo;`). |
| `{% rich_text "n" html="..." %}`, `{% raw_html "n" value="..." %}` | The HTML as given. |
| `{% header "n" value="..." header_tag="h2" %}` | `<h2>...</h2>`; `h1` by default. HubSpot writes `header_tag` as given (`div`, even `h1 x`) and closes it with its first word. |
| `{% section_header "n" header=... subheader=... heading_level="h2" %}` | HubSpot's `page-header` markup; the level must be `h1` to `h6`, in any case (else `h1`). |
| `{% image "n" src=... alt=... width=... %}` | An `<img class="hs-image-widget ">`, with `alt` as the title too. Only a numeric `width` is used (`50%` is dropped), and `height` is ignored. Nothing without `src`. |
| `{% linked_image "n" src=... link=... target=... %}` | The same image in an `<a id="hs-link-n">`, with `rel="noopener"` for `target="_blank"`; just the image without `link`. |
| `{% boolean %}`, `{% choice %}`, `{% color "n" color=... %}` | The value as text. A boolean is `true` only for `true` (any case); anything else, or no value, is `false`. |
| `{% inline_rich_text field="f" value="..." %}` | The value as given, in a `<div>` wrapper (not a `<span>`) with `data-hs-cos-field="f"`. It takes no name (given one, it uses it as other widget tags do): inside a module its id is the module's name and `_` (see [Tags with no name](modules.md#tags-with-no-name)). A published page showed this inside a module; the id outside one (`hs_cos_wrapper_`) is assumed. A missing `value` prints an empty wrapper, with a warning; `no_wrapper` and `export_to_template_context` aren't supported. |

Arguments are separated by commas or spaces; an unquoted value ends at the
next comma (`value=a,b` is `a`), and a repeated key replaces the earlier one.
Anything that isn't `key=value` ends the arguments there, with a warning. A
quoted value can hold HubL (`value="{{ name }}"`), but an unquoted word is
literal text: `value=name` is the text `name`. In the wrapper's id, runs of
characters other than letters, digits and `_` in the name become `_`.
`no_wrapper=True` drops the wrapper. With `export_to_template_context=True`
nothing renders; the arguments go to `widget_data.n`, with HubSpot's
`content_editable_values` (`[value]` for a text widget) and
`parent_widget_container` (`none`).

Tags HubSpot renders from portal data or its own assets (`form`, `cta`, `icon`,
`logo`, `google_search`, `social`, `follow_me`,
`email_simple_subscription`, `gallery`, `page_footer`, `post_filter`,
`post_listing`, `blog_subscribe`, `blog_comments`, `blog_social_sharing`,
`language_switcher`, `password_prompt`) render the same wrapper around a
`<div class="hublocal-placeholder" data-tag="form">` placeholder, with a
warning. The `cta(guid)` function renders nothing, as in a template preview
with no such CTA, with a warning.

`{% video_player "name" player_id="123456789" %}` renders HubSpot's video
embed, as a portal does (the `video_player_*` cases), so the video plays on
a local page when the site config has the portal's `portalId` (and its
`hublet`, if it isn't `na1`):

- `player_id` is the video's id from its embed code. If it's missing or not
  a number, HubSpot renders nothing (**HubL**ocal warns). Arguments follow the
  module rules: an unquoted value runs on into the next argument unless a
  comma ends it, so `autoplay=true player_id=123` renders nothing. Quote
  each value.
- `autoplay`, `loop`, `muted` and `hidden_controls` go into the player URL
  when true, and each one given becomes a `data-hsv-*` attribute
  (`"true"` or `"false"`), as do `width`, `height` and `full_width`.
- `width` sets the player's `max-width` (`640` is `640px`; `50%` is kept);
  `full_width="true"` drops it.
- `conversion_asset={"type": "CTA", "id": "x", "position": "PRE"}` adds
  `ca=CTA_x_PRE__` to the URL (as written; with whitespace in it, `ca=`).
- In a `{% widget_block video_player %}`, `{% widget_attribute %}` blocks can
  give the values; on a pulled page, the editor's saved values win.
- `type`, the name, `no_wrapper` and `export_to_template_context` change
  nothing, and there's no `hs_cos_wrapper`.
- HubSpot's `data-hsv-embed-id` is a new UUID each time; HubLocal's is a
  stable stand-in. The aspect ratio comes from the video, which is portal
  data, so it's always 16:9 (`56.25%`) locally.
- The page's footer includes get HubSpot's video loader script once, which
  starts the player.

`{% widget_block %}` gives a widget tag its values from `{% widget_attribute %}`
blocks (the `widget_block_*` cases):

```hubl
{% widget_block rich_text "intro" overrideable=True, label="Intro" %}
  {% widget_attribute "html" %}<p>Hello</p>{% end_widget_attribute %}
{% end_widget_block %}
```

It renders as `{% rich_text "intro" html="<p>Hello</p>" %}` does, and
`no_wrapper` and `export_to_template_context` work as on the tag. Anything
outside the `widget_attribute` blocks is dropped. When the tag and a
`widget_attribute` set the same field, the tag wins, with a warning. On
HubSpot, `widget_attribute` and `module_attribute` work in each other's
blocks, and so they do here. A server-rendered type (`{% widget_block form "f" %}`)
shows the same placeholder as its tag.

### Page assets

`require_css`, `require_js` and modules collect CSS and JavaScript for the
page, and `{{ standard_header_includes }}` and `{{ standard_footer_includes }}`
print them. The includes are filled in after the whole page has rendered, so
modules further down the page still reach the head.

| Call | Where it goes |
|---|---|
| `require_css(url)` | The head: `<link rel="stylesheet" href="url">`. |
| `require_css(url, {"async": true})` | The head, as HubSpot's preload link with a `<noscript>` fallback. |
| `require_js(url)` | The footer: `<script src="url"></script>`. |
| `require_js(url, "head")`, `require_js(url, {"position": "head", "defer": true, "async": true})` | The head, or the footer, with `defer`/`async` attributes. |
| `{% require_css %}<style>...</style>{% end_require_css %}` | The head, as written. |
| `{% require_js position="head" %}<script>...</script>{% end_require_js %}` | The footer (or the head), as written. |
| `{% require_head %}<meta ...>{% end_require_head %}` | The head, as written, before all the CSS. |
| a module's `module.css` | The head, in a `<style>` block, once per module. |
| a module's `module.js` | The footer, wrapped in its own function (`var module_N = (function() { ... })();`), once per module. |

The functions print nothing where they're called. Each URL is added once; a
second call with the same URL is ignored, options included, except that a
stylesheet a module required first and the template requires too moves into
the template's CSS (keeping the first call's options). The head lists
`require_head` blocks first, then the template's CSS, then the modules' CSS,
then the styles saved in the page editor (with `--page`), then the head
scripts. The template's CSS is what the template, its layouts
and partials require, wherever they require it: a `require_css` at the end of
the body still comes before every module's CSS, as on HubSpot. The modules'
CSS is each module's `module.css` and what its `module.html` requires, in the
order the modules required them (so module by module, in page order, unless a
later copy of a module requires something new). A module's own CSS and JS come before anything its
`module.html` requires. See [fidelity.md](fidelity.md#page-assets) for what
was checked on HubSpot.

Filters that leave the include's text whole, such as
`standard_footer_includes|replace("jquery", "")`, are fine (HubLocal doesn't
print HubSpot's own scripts, so there is nothing for them to change). As on
HubSpot, the assets are added after the page renders, so they come out
unescaped even after `|escapejs`, `|escapejson` or `|urlencode`. Cutting an
include up (`|truncate`, a slice) leaves its assets out, with a warning. An
`in` test doesn't see the assets, on HubSpot as here (`"x.js" in
standard_footer_includes` is false even after `require_js`), and neither does
`|length`. Text in the page that merely looks like an escaped placeholder,
such as the regex `/[\uFDD0-\uFDEF]/`, is left alone (only escaped
U+FDE0 to U+FDE3, which the placeholders use inside, counts as one). Cutting
an include *after* escaping it can leave a short piece of a placeholder that
can't be told from real text; those pieces are left in the page. The
functions also take keyword arguments: `require_js(url, position="head")`.
`position` is read in any case (`"HEAD"` works), and a `{% require_css %}` or
`{% require_js %}` block with the same body as an earlier one is added once.

On a published HubSpot page, a `{% require_head %}` block in the page's body
showed up in the head, after HubSpot's own meta tags and before its styles
and every stylesheet, and left nothing where the tag was. That a repeated
`require_head` body is added once is assumed from `{% require_css %}`; it
hasn't been checked on a portal.

On HubSpot the includes also hold meta tags, HubSpot's own CSS and tracking
scripts, which belong to the portal. **HubL**ocal prints only the page's
assets. HubSpot also serves `module.css` and `module.js` from its CDN on a live
page; this is how a template preview shows them. Use
`require_css(get_asset_url("../css/main.css"))` for a theme's own files.

### File Manager images

On a published page, HubSpot serves a File Manager image at the size its
`<img>` asks for, and **HubL**ocal does the same to the rendered page. Every
`<img>` on the page counts (in a template, a module or a rich-text value)
when its `src` is a File Manager URL, `https://<domain>/hubfs/<path>`, and it
has a `width` in whole pixels:

```html
<img src="https://www.example.com/hubfs/badge.png" alt="Badge" width="136" height="45">
```

becomes

```html
<img src="https://www.example.com/hs-fs/hubfs/badge.png?width=136&amp;height=45&amp;name=badge.png" alt="Badge" width="136" height="45" srcset="https://www.example.com/hs-fs/hubfs/badge.png?width=68&amp;height=23&amp;name=badge.png 68w, …?width=136&amp;height=45… 136w, …204w, …272w, …340w, …?width=408&amp;height=135… 408w" sizes="(max-width: 136px) 100vw, 136px">
```

The `srcset` has the image at half, one, one and a half, two, two and a half
and three times the width (and the height, when there is one), rounded half
up. The URLs are on the site's `domain` (see [site.md](site.md)), as HubSpot
puts them on the page's own domain. Without a domain, or with one HubSpot
can't be serving (`localhost`, an IP address, a domain with a port), they
stay on the file's domain, so the images still load. A file on the
portal's own CDN (`https://<portal>.fs1.hubspotusercontent-<hublet>.net/hubfs/<portal>/<path>`,
as saved module values often hold) counts as `/hubfs/<path>` on the site's
domain, as on HubSpot; that needs a `domain`, and the id must match the
site's `portalId` when one is set. A fractional `height` is dropped and the
image resized by its width, as a published page did. Left as they are:
images without a `width` (a CSS width doesn't count), a `width` that isn't a
whole number of pixels or a `height` that isn't a number (`100%`, `""`), SVG
files, an `<img>` that already has a `srcset` or `sizes`, a `src` with a
query, a relative `/hubfs/` path, a folder, other files on HubSpot's file
hosts, other URLs, images inside comments, scripts, styles, textareas and
other tags' attributes, emails, and templates that aren't HTML (the `.css`
and `.js` files `hublocal serve` renders, `.json`, ...). See [fidelity.md](fidelity.md#file-manager-images) for what was
checked.

### Theme settings (`theme`)

In a template inside a theme (the nearest folder above the page template
with a `theme.json`, within `--root`), `theme` holds the values of the
theme's `fields.json`: the defaults, with any theme settings you pass laid
over them (`--theme-settings settings.json`, or `themeSettings` in the library).
On HubSpot they come from the theme editor. Templates the page includes see the
same values. Outside a theme, `theme` is `{}`.

```hubl
<body style="max-width: {{ theme.max_width }}px; color: {{ theme.colors.primary.css }}">
```

What it holds, as on HubSpot:

- Groups are dicts of their fields. Printing `theme` or a group
  (`{{ theme.colors }}`) shows only the keys with empty values
  (`{accent=, primary=}`), so read a field to get its value.
- A field with no default is none. Color and font fields are the exception:
  they always have a value, whose parts are none and whose `css` is empty.
- A color has `color`, `opacity`, `rgba`, `rgb`, `hex` and `css`. `css` is
  the color, or `rgba(r, g, b, N%)` below full opacity.
- A font has `styles` (adding `font-family` with the fallback, `font-style`,
  `text-decoration` and the weight from the variant), `style` (those styles as
  CSS) and `css` (color, size, then family and weight). `line_height`,
  `letter_spacing` and `casing` are passed through but not checked. A family
  name with a space is quoted. The variant `300` gives `font-weight: 300`,
  `regular` and `italic` give `normal`, and `700italic` gives 700 and
  `font-style: italic`. A font with no family has an empty `style` and `css`:

  ```hubl
  h2 { {{ theme.typography.heading.style }}; }
  {# h2 { font-family: 'Example Sans'; font-style: normal; font-weight: 300; text-decoration: none; } #}
  ```
- A field with `inherited_value` takes values from other theme fields:
  `property_value_paths` (`{"font": "theme.typography.body.font"}`) copies
  single properties, and `default_value_path` (`"theme.typography.body"`) the
  whole value. They're laid over the field's default, and its own theme
  setting is laid over them. Paths that aren't `theme.…`, that name no field,
  or that loop back are warned about and ignored. See
  [fidelity.md](fidelity.md#theme-fields) for what was checked.
- A spacing field adds `css`: padding, then margin, each top, right, bottom,
  left, one declaration per line.
- HubSpot's upload validation rejects `text` fields, and a field named `body`,
  in a theme's `fields.json`.

`|tojson` on `theme` shows every value locally. On HubSpot it shows only the
values the template has already read, and `""` for the rest (case `theme_tojson`).

A child theme with no `fields.json` of its own uses its parent's, when
`theme.json`'s `extends` names a theme folder under the root. A parent from
`@hubspot/` isn't available locally, so you get a warning; copy its
`fields.json` into the child to use its defaults. Settings for fields that
don't exist, settings of the wrong shape (a color must be an object such as
`{"color": "#336699"}`), and settings with no theme around the page are
warned about and ignored.

## Global functions

As in Jinjava, these are found only when called: a bare `type` or `range` is an ordinary variable, undefined unless you set it.

| Function | Description |
|---|---|
| `range(stop)`, `range(start, stop[, step])` | List of integers, capped at 1000 items as in Jinjava. |
| `dict(a=1, ...)` / `namespace(...)` | Build a dict. A namespace's attributes can be changed with `{% set ns.x = ... %}`. |
| `today(timezone="UTC")` | Midnight at the start of today, as a Java ZonedDateTime (see [Dates](filters-and-tests.md#dates)). The default is UTC, even on a portal set to another zone. |
| `local_dt`, `year` | Variables: now, as a date in the portal's time zone (`--timezone`, default UTC), and its year as a number. Both are worked out once per render. |
| `strtodate(string, format)`, `strtotime(string, format)` | Parse a date, as the [filters](filters-and-tests.md#dates) of the same name do. |
| `unixtimestamp()`, `unixtimestamp(date)` | Now (also for `none`), or a date, in milliseconds since 1970. A number is taken as milliseconds (truncated). Anything else, including text such as `"2026-03-05"`, gives nothing, with a warning. |
| `color_variant(color, amount)` | Adds `amount` (a number, truncated, or whole-number text such as `"20"`) to each of red, green and blue, kept within 0 to 255: `color_variant("#336699", -40)` is `#0b3e71`. Takes `#rrggbb`, `#rgb` or no `#` (only one leading `#` is removed); prints lowercase. As on HubSpot, a value that isn't 6 hex digits long comes back unchanged (`rgb(1,2,3)`), and 6 characters that aren't hex (`red`, doubled to `rreedd`), or an amount that isn't a number, give `""`. |
| `color_contrast(a, b, rating="AA")` | Whether two hex colors' WCAG contrast ratio reaches 4.5, or 7.5 for `"AAA"`. Both thresholds were measured on a portal; WCAG's own AAA level is 7. Every other rating counts as `"AA"`. `rating="AAA"` works as a keyword too. A color that isn't hex gives `false`, with a warning. |
| `locale_name(code, in_locale=code)` | A language code's name, as `Language - Region`: `locale_name("fr-ca")` is `Français - Canada`, and `locale_name("fr-ca", "en")` is `French - Canada`. Numeric regions stay as they are (`Spanish - 419`). `zh-tw` and `zh-cn` name the script (`Chinese - Traditional`, `Chinese - Simplified`), and `zh-hk` the short region (`Chinese - Hong Kong`). `in_locale` also works as a keyword; one that isn't a language (`1`, `"xx"`) gives `""`. HubSpot names things only in the languages Java's older locale data covers: for others (`haw`) it uses English, and Serbian (`sr-ME`) is Cyrillic. That list is inferred from a few portal cases. An unknown code, or one with a script such as `sr-Cyrl-ME`, gives `""`, as on HubSpot. Names come from Node's locale data, so a rare one may be spelled differently from HubSpot's. |
| `format_date(date, ...)`, `format_time(date, ...)`, `format_datetime(date, ...)` | The [filters](filters-and-tests.md#dates) of the same names, with the date first. |
| `format_name(first, last, locale)` | `Ada Lovelace`, whatever the locale. When both names are in Chinese, Japanese or Korean script, the family name comes first (`山田 太郎`). When both are full-width katakana, the first name comes first with a middle dot (`タロー・ヤマダ`). Half-width katakana counts as Latin. Parts are trimmed and empty ones left out. It needs exactly three values (keyword arguments count in order); otherwise `""` and a warning. |
| `format_company_name(name, locale)` | The name, trimmed. It needs exactly two values (keyword arguments count in order); otherwise `""` and a warning. |
| `format_address(locale, address)` | A list of lines from a dict with `address`, `city`, `state`, `zip` and `country` (all required, but they can be empty) and an optional `address2`. en-US, en-GB, en and en-IN give `1 Main St` / `Boston, MA 02110` / `United States`. en-CA and en-AU give street / `city state country` / zip, and en-IE gives street / city / `state country zip`. Every other locale tried gives street / `zip city` / `state country`. Empty parts and lines are left out; values aren't trimmed. Layouts were measured on a portal; locales not listed here weren't tried. A dict missing a key gives an empty list, and HubSpot's template check sometimes refuses to save it. It refused a locale that isn't a language code (`xx`). |
| `personalization_token(token, default)` | With no contact, as in a template preview: a `contact.`, `company.` or `owner.` token gives the default, or the token in capitals when there's none (`CONTACT.EMAIL`). `deal.` and `ticket.` tokens print as `{{deal.amount}}`. The object type is case-sensitive: `DEAL.amount` or `Contact.firstname` gives only the default, or `""`. Unknown types (`product.name`) give `""` even with a default. The result is always a string. Locally, a `contact.` token reads the `contact` variable, then `request.contact`, when `--site` sets one (`{"request": {"contact": {"firstname": "Ada"}}}`); that part isn't checked against HubSpot. |
| `require_personalization_properties(...)` | Renders nothing, and a `{% set %}` from it stays undefined. |
| `flag_content_for_access_check(id)` | `hs-member-content-access="123"` for a number; `""` otherwise. |
| `include_default_custom_css(...)` | `""`, as in a template preview. |
| `include_custom_fonts({"Font": ["Bold", ...]})` | `""`, with a warning. HubSpot's rich text editor writes this call into content that uses a custom font; a published page printed nothing where it stood, and added an `@font-face` rule per weight to a `<style>` in its head, pointing at the font files uploaded to the portal. Those files are portal data, so **HubL**ocal adds no rules: load the fonts from your theme's CSS. |
| `load_translations(path, language, default_language)` | Reads `<path>/<language>/messages.json` (`{"key": {"message": "...", "description": "..."}}`) from a folder that must be named `_locales`; the path resolves like an include (`"../_locales"`). Folder names match without regard to case or to `-` versus `_` (`pt_BR` reads `pt-BR/`), then by the first part (`fr-ca` reads `fr/` when there's no `fr_CA/`), and the default language's messages fill in missing keys. Each value prints as `Message{message='Hello', description='null', placeholders=null}`, so use `t.greeting.message`. Without a default language, for another folder name, when the default language has no file, or when the language is empty, it returns nothing, with a warning. The map prints with a Java identity hash, which HubLocal can't reproduce. |
| `module_asset_url(name)` | `(missing asset 'name')`, which is what HubSpot shows for an asset it can't find. HubLocal doesn't read modules' linked assets. |
| `to_local_time(date)` | A date stays as it is, in its own zone. A whole number of milliseconds becomes a date in the portal's time zone (`--timezone`). Numbers beyond the range of a date (about 275,000 years from 1970) warn too. Anything else gives `""`, with a warning. |
| `type(value)` | `str`, `long` (whole numbers), `float`, `bool`, `list`, `dict`, `datetime` or `null` (none, undefined, macros). |
| `resize_image_url(url, width, height, length, upscale, upsize)` | HubSpot's resizing URL for a file-manager image (`https://f.hubspotusercontent-na2.net/hubfs/1/a.png` with width 100 becomes `.../hub/1/hubfs/a.png?width=100&name=a.png`). Sizes of 0 are left out, sizes already in the URL's query are replaced, and `upscale`/`upsize` are added when `true`. The path is kept as written. Only the file hosts checked on HubSpot are rewritten (`f.hubspotusercontent-na2.net`, `-eu1`, `00` to `40`, and `cdn2.hubspot.net`); other URLs, and URLs with a port or a `#fragment`, come back unchanged, as does a URL given a negative size. With no size, or with keyword arguments (`width=100`), HubSpot gives `""`. Locally the resized URL is just a link; nothing is resized. |
| `cycler(a, b, ...)` | `.next()`, `.current`, `.reset()`. |
| `joiner(sep=", ")` | Returns a callable that outputs `""` the first time and `sep` after that. |
| `hubdb_table_rows`, `hubdb_table_row`, `hubdb_table`, `hubdb_table_column` | See [HubDB](hubdb.md#hubl-functions). |
| `require_css`, `require_js` | See [Page assets](#page-assets). |
| `menu(name_or_id)` | A navigation menu from the site config, as a tree of nodes: see [Menus](site.md#menus). |
| `get_asset_url(path)` | A theme file's path from `--root`, such as `/theme/css/main.css`, for a local server. HubSpot gives a CDN URL instead (with `.min` for CSS and JS), which can't be made locally. Paths resolve as for `include`: bare paths start at the root, `./` and `../` are relative to the template (or module). A missing file, a URL or an empty path gives `""` with a warning, as on HubSpot. |

## Undefined values and errors

- Undefined variables, and attributes of undefined values, render as nothing.
  Jinjava doesn't report undefined variables, so **HubL**ocal doesn't warn about them.
- A missing property on a non-dict value (for example `"abc".length`) renders
  nothing and produces a warning.
- An expression with a syntax error renders nothing and produces a warning. The
  rest of the template still renders.
- An unknown filter renders nothing and produces a warning.
- Structural errors (an unclosed `{% if %}`) stop the render with a
  `TemplateSyntaxError`.

See [Troubleshooting](troubleshooting.md) for the full list of warnings.
