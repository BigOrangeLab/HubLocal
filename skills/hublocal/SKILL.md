---
name: hublocal
description: Render and check HubSpot HubL templates locally with HubLocal, with HubDB, CRM and blog data in SQLite. Use when previewing or testing HubSpot CMS templates without uploading them, linting HubL in CI, loading HubDB data from CSV, hs hubdb fetch or the API, using crm_object/crm_objects/crm_associations or blog_* functions with local records, rendering blog listing and post pages, or working out why a template renders differently on HubSpot than in Jinja2.
---

# **HubL**ocal

**HubL**ocal renders HubSpot HubL templates on your machine, the way HubSpot's
Jinjava engine does, with HubDB tables stored in a local SQLite file. Rendering
never touches the network. Source and docs:
https://github.com/BigOrangeLab/HubLocal (docs in `docs/`).

## Install

Node 24 or later. There's no npm release, and Node won't run TypeScript from
inside `node_modules`, so use a linked clone:

```console
git clone https://github.com/BigOrangeLab/HubLocal.git && cd HubLocal && npm install && npm link
hublocal --help
```

Without linking: `node /path/to/HubLocal/src/cli/index.ts <command>`.

## Serve

```console
hublocal serve --root . --site site.json         # http://127.0.0.1:3000/, live reload
hublocal serve --root . --routes routes.json     # {"/": "templates/home.html", ...}
```

`/about` renders `templates/about.html` (or `about.html`, `about/index.html`);
`.css` and `.js` files render through HubL first (includes, `theme` values), as on HubSpot, except a module's own files and `node_modules`;
other files under `--root` are served as they are (not dotfiles, SQLite files or the `--db`/`--site`/`--context` files). Warnings show in a box in
the page and on the terminal. `/__hublocal` lists the templates. See
docs/cli.md.

## Render

```console
hublocal render templates/page.html --root .                 # root = design-manager top level
hublocal render templates/page.html --root . --context vars.json --db hubdb.sqlite
hublocal render templates/page.html --root . --locale de-DE --currency EUR
hublocal render templates/page.html --root . --strict > /dev/null   # lint: exit 1 on any warning
hublocal render templates/page.html --root . --raw-html               # the template's own markup, not re-serialized as a published page
```

- `--root` must be the folder that HubSpot paths start from. The template path
  can be given relative to `--root`. Includes follow
  HubSpot's rules: `./x` and `../x` are relative to the current template;
  **`x` and `/x` both start at the root** (never next to the template).
- `--context` is a JSON object of template variables (`{"content": {...}}`).
- `--locale` and `--currency`: set them to the portal's settings, and
  `--timezone` (such as `America/New_York`) for CRM dates and `local_dt`. HubSpot formats
  numbers and dates, and parses `|int`/`|float`, in the portal's language.
- `content`, `request`, `page_meta`, `hub_id` and `builtin_body_classes` exist
  with local defaults. Set the portal id, domain, page fields and other globals
  with `--site site.json` (see docs/site.md); `--context` still wins. Menus for
  `menu()` and `{% menu %}` go in its `menus`, and `site_settings`/`brand_settings`
  values in `siteSettings`/`brandSettings`.
- For an email template, add `"pageType": "email"` to the site file. That gives
  `unsubscribe_link`, `unsubscribe_section`, `view_as_page_url` and the email
  wrappers (docs/email.md). `contact.firstname` prints `CONTACT.FIRSTNAME` unless
  `request.contact` in the site file sets it; use `personalization_token("contact.firstname", "Friend")` for a fallback.
- `theme` holds the theme's `fields.json` defaults when `--root` contains the
  folder with `theme.json`. Try other settings with `--theme-settings file.json`.
- Warnings go to stderr with `template:line`. The output is what HubSpot would
  show. A warning means "HubSpot would do this too, but you probably didn't mean
  it". Read them; don't just look at the HTML.

## CRM data

`crm_object`, `crm_objects`, `crm_associations` and `crm_property_definition(s)`
read records from the same database:

```console
hublocal crm pull --account <hs-account>               # contacts, companies, deals, tickets, products (read-only)
hublocal crm pull contact company --account <hs-account>
hublocal crm list
hublocal crm query contact "lifecyclestage=lead&order=-createdate"
```

Types are singular (`"company"`, not `"companies"`). CRM queries aren't HubDB
queries: there's no `__icontains` or `__startswith` (HubSpot silently ignores
the filter); `__contains` matches whole words; sorting is `order=-prop`. Records
print dates as `8/20/26` and enumerations as labels unless the last argument is
`false`. A missing record is `{}`. See `docs/crm.md`.

## Pages and files

`content_by_id`, `content_by_ids`, `file_by_id` and `files_by_ids` read the
same database too: `hublocal content pull --account <hs-account>` (site and
landing pages, files), or `hublocal content import content.json`. With a blog
loaded, `content_by_id` also finds its posts and listing page. A missing
page gives null. `follow_me_links()` reads `followMeLinks` from `--site`.
`postal_location`, `oembed`, `get_public_template_url_by_id` and
`topic_cluster_by_content_id` only give empty values, with a warning. See
`docs/content.md`.

To see a real page as it is published, render it with the values its page
editor saved (module values and drag-and-drop content), not the `fields.json`
defaults:

```console
hublocal content pull --account <hs-account>
hublocal render --page /about --root <design-manager-top-level>      # or --page <id>
hublocal render --page /events/boston --root .                       # a HubDB dynamic page's row
hublocal serve --root . --pages                                      # every pulled page at its own path
```

The template is the page's `templatePath` under `--root`; name another to try
it with the page's values. Saved modules in drag-and-drop areas are found by
path or by the `module_id` in their `meta.json` (from `hs fetch`).

## Blogs

`blog_recent_posts`, `blog_tags` and the other `blog_*` functions read posts from
the same database. Render listing and post pages with `--blog`:

```console
hublocal blog pull --account <hs-account>              # blogs, posts, authors, tags (read-only)
hublocal blog import blog.json                         # or a snapshot file
hublocal render templates/blog-listing.html --blog default --blog-path tag/news
hublocal render templates/blog-post.html --blog default --blog-path my-post
```

In `serve`, a route `{"/blog": {"template": "...listing.html", "postTemplate": "...post.html", "blog": "default"}}`
serves the listing, `page/N`, `tag/<slug>`, `author/<slug>` and posts. Only
published posts render. Functions, listing pages and post pages are checked against HubSpot. Archives and `all` are unpaged (page numbers 0), and `tag` is the tag's slug. On a post page `content.name` and `content.post_body` print inside HubSpot's `hs_cos_wrapper` span. See `docs/blog.md`.

## HubDB data

Templates call `hubdb_table_rows("table", "query")` and friends against
`./hublocal.sqlite` (or `--db FILE`).

```console
hublocal hubdb pull --all --account <hs-account>       # every table, real ids, via the hs CLI login
hublocal hubdb pull team --account <hs-account>        # one table
HUBSPOT_ACCESS_TOKEN=... hublocal hubdb pull team      # with a service key instead
hublocal hubdb import team.csv --name team --type Department=SELECT --type Skills=MULTISELECT
hublocal hubdb list
hublocal hubdb query team "department=Engineering&orderBy=-years&limit=5"
```

Prefer `pull`. Files from `hs hubdb fetch` import, but have **no table or row
ids**, so `hubdb_table_rows(<numeric id>)`, `hubdb_table_row(t, <id>)` and
FOREIGN_ID columns won't find anything (the import warns). `--id` fixes only
the table id.

The query language matches HubSpot's: `col__gt=`, `__in=`, `__contains=`,
`orderBy=-col`, `limit=`, `offset=`, `geo_distance(...)`. See `docs/hubdb.md`.
`ne`, `nin` and `not_like` never return rows whose cell is empty, `like` has no
wildcards, `in`/`nin` don't work on text columns (`hs_path` included), and image
and location columns only take `__is_null=` and `__not_null=`.

Values look the way they do on HubSpot:

- BOOLEAN is the number `1`/`0`. `{% if row.active %}` works; `row.active == true` doesn't.
- SELECT is an option: print `row.col.name`, not `row.col`.
- MULTISELECT is a list of options: `row.col|map(attribute="name")|join(", ")`.
- Empty cells are `none`, including an empty MULTISELECT (an empty FOREIGN_ID is an empty list), and `none is defined` is false.
- DATE and DATETIME are epoch milliseconds: `row.date|format_date("long")`. Date filters in queries take epoch milliseconds too (`when__gt=1796000000000`); an ISO date returns no rows, on HubSpot as here.
- `hubdb_table_row` with an unknown id returns an empty but truthy row. Test `row.hs_id`.

## As a library

```ts
import { createHublEnvironment, SqliteHubDb, MemoryLoader } from 'hublocal';

const env = createHublEnvironment({
  root: './theme',                       // or loader: new MemoryLoader({ 'page.html': '...' })
  providers: { hubdb: new SqliteHubDb('hublocal.sqlite') },   // ':memory:' in tests
  locale: 'en-US', currency: 'USD',
});
const { output, warnings } = env.getTemplate('templates/page.html').renderWithDetails({ content: {} });
```

`strict: true` turns the first warning into a thrown `TemplateError`. In tests,
assert on `warnings` as well as on `output`. See `docs/library-api.md` for
custom filters (`env.addFilter`), functions (`env.addGlobal`) and tags (`env.addTag`).

## HubL is not Jinja2

When a template looks right but renders wrong, it's usually one of these
(details in `docs/fidelity.md`):

| You wrote (Jinja2 habit) | HubL does | Write instead |
|---|---|---|
| `{% for k in dict %}` | iterates **values** | `{% for k, v in dict.items() %}` |
| `{% for x in [] %}...{% else %}` | no `for…else`; the else body is part of the loop | `{% if list %}...{% else %}...{% endif %}` |
| `{% for x in xs if x.ok %}` | not supported | `{% for x in xs\|selectattr("ok") %}` |
| `{{ 'a' and 'b' }}` | `true` (`and` returns a boolean) | `{{ 'b' if 'a' }}` |
| `{{ -x }}` | drops the `-` | `{{ 0 - x }}` |
| `{{ not a == b }}` | `(not a) == b` | `{{ a != b }}` |
| `{{ 1 < x < 5 }}` | renders nothing | `{{ 1 < x and x < 5 }}` |
| `"s".upper()`, `.startswith()` | no Python string methods | `\|upper`, or Java's `.startsWith()` |
| `list.0`, `list[::-1]` | not supported | `list[0]`, `list\|reverse` |
| `s[0]` on a string | renders nothing | `s[0:1]`, or `s\|first` for a list |
| `x\|plus_time(1, 'day')` | renders nothing | plural Java units: `'days'`, `'months'` |
| `'1,000' * 2` | renders nothing | `('1,000'\|int) * 2` |
| `{% set a, b = pair %}` | **blanks the whole page** | `{% set a, b = x, y %}` |
| `{% filter %}`, `{% with %}` | not HubL; tags ignored | a macro, or `set` |
| a macro that relies on its definition's variables | macros read the **caller's** scope (a loop variable at the call wins; an imported macro sees `module`) | pass values as arguments |
| `\|min`, `\|max` | not filters; renders nothing | `\|sort\|first`, `\|sort\|last` |
| `4 / 2` | `2.0` | `(4 / 2)\|int` |
| `x\|format_currency_value('de-DE', 'EUR')` | positional args ignored | `x\|format_currency_value(locale='de-DE', currency='EUR')` |
| `items\|sort(attribute='n')` | **unsorted**: most filters ignore keyword names and take values in order | positional: `sort(false, false, 'n')` |
| `s\|truncate(20, '…')` | 2nd argument is `killwords`; `'…'` counts as false | `s\|truncate(20, false, '…')` |
| `(n\|default(5)) + 1` | `51`: a number default becomes text | `n\|default(5)\|int + 1` |
| `items\|sum('price')` | `0` | `items\|sum(attribute='price')` |
| `({'a':1,'b':2}).a` | nothing: the parentheses make a list | `{% set d = {...} %}`, then `d.a` |
| `x\|float` | 32 bits, so long decimals change | `x\|float\|round(2)` |
| `0.1\|multiply(3)` | prints 55 decimals | `3\|multiply(0.1)`, or `\|round(2)` |
| `\|sha256`, `\|base64encode` | not filters; renders nothing | `\|md5`, `\|b64encode` |
| `d\|default('x', boolean=true)` | renders nothing | `d\|default('x', true)` |
| `x is lte 5`, `x is gte 5` | not tests; renders nothing | `x is le 5`, `x is ge 5` |
| `regex_replace('(a)\\1', ...)`, lookahead | RE2 syntax: renders nothing | patterns without backreferences or lookaround |
| `my_dict\|list` | `[{...}]`: one item, the dict | `my_dict.keys()\|list`, `my_dict.items()` |
| `x\|plus_time(1, 'half_days')` | renders nothing (HubSpot's docs are wrong) | `'halfdays'` |
| HubDB `col__not_in=a`, `col__range=1,5` | not operators; the call returns nothing | `col__nin=a`; `col__gte=1&col__lte=5` |
| HubDB `hs_path__in=a,b`, `text_col__in=a` | returns no rows: `in` needs a number, option or foreign-id column | `hs_id__in=1,2`, or check rows in the template |
| HubDB `status__ne=closed` for "closed or empty" | leaves out rows with an empty cell | check `row.status.name` in the template |
| `{% cycle 'odd', 'even' %}` | **blanks the whole page** (the space after the comma) | `{% cycle 'odd','even' %}` |
| `{% cycle "x"\|lower,'b' %}`, `{% cycle 1+1,'b' %}` | cycle values aren't expressions, only text or variable names: a filter after a quote **blanks the page**, and `1+1` prints as written | `{% set y = x\|lower %}{% cycle y,'b' %}` |
| `today()` on a portal in another zone | midnight **UTC** | `today('America/New_York')` |
| `today().strftime(...)` | HubSpot won't save the template (today() is a ZonedDateTime) | `today()\|datetimeformat(...)` |
| `{% module "m" path="x" count=7 show=false %}` | unquoted values swallow the next argument; none set | quote every value (`count="7" show="false"`), or separate them with commas |
| two `{% dnd_column width="6" %}` side by side | overlap at offset 0: **the whole `dnd_area` renders nothing** | `offset="0"`, then `offset="6"` |
| `{% for %}` or `{% if %}` around `dnd_section` | ignored inside a `dnd_area`, contents and all | write the sections out |
| `{{ s }}` where `s` is `'w="{{ x }}"'` | prints the text as written | rendered again: `w="3"` (text printed by `{{ }}` that holds `{{`/`{%` is HubL) |
| `{% set seen = x %}` in a `for` body | kept for the loop's later passes, gone after the loop | append to a list to use it after the loop |
| `{% for x in [1, none] %}` | the none item prints `null` and counts as true | `[1, none]\|reject('none')` |
| `{% for a, b in rows %}` with a one-value row | **blanks the whole page** | give every row as many values as names |
| `{% set obj.x = 1 %}` in a loop | changes nothing unless `obj` is a `namespace()` | `{% set ns = namespace(x=0) %}...{% set ns.x = 1 %}` |

`{% break %}`, `{% continue %}`, `strtodate('2025-12-01', 'yyyy-MM-dd')` (a
date alone, at midnight UTC) and `is true` / `is false` all work. When HubSpot's
documentation and HubSpot disagree, trust HubSpot: `docs/fidelity.md` lists the
known cases.

Includes share the caller's scope (a `{% set %}` inside an include stays set),
and a missing include leaves `<!-- Missing Template at Path: '...' -->` in the
page.
`{% global_partial path="../partials/header.html" %}` renders the partial in
`<div data-global-resource-path="...">`, as on HubSpot; the path in the `div`
starts at `--root`, so point `--root` at the folder that holds the theme.
The partial must start with a `<!-- templateType: global_partial -->`
annotation: without it, HubSpot renders nothing for the tag (HubLocal warns).

## Not supported yet

Page-editor values except for pulled pages (`render --page`). Functions that need HubSpot's servers (`cta`, `oembed`, `postal_location`, ...) give empty values with a warning. HubDB dynamic pages work with `render --hubdb-table T --hubdb-path P` or a `hubdbTable` route in `serve`; on a row page the title (and `page_meta`'s description and image, when the table maps columns to meta tags) comes from the row.
docs/hubl-coverage.md lists every HubL filter, function and test and which exist.
Built-in widget tags (`text`, `rich_text`, `image`, ...) render as on HubSpot, and so does their `{% widget_block %}` form with `{% widget_attribute %}`; `video_player` renders HubSpot's embed (set `portalId`, and `hublet` if it isn't `na1`, in the site config so the video loads); `form`, `cta`, `icon` and other server-rendered tags render a `hublocal-placeholder` with a warning. `@hubspot/...` default modules render as on a portal where their markup doesn't depend on portal data (rich_text, text, header, section_header, image, divider, ...); the rest, such as `@hubspot/form` and `@hubspot/menu`, show a placeholder with a warning. Other unsupported tags render nothing and produce an `Unknown tag` warning. Pass stand-in values
through `--context` where you can, and check those parts on HubSpot itself.

## When output differs from HubSpot

1. Rerun with `--strict` or read the warnings. Most differences are flagged.
2. Check `--locale`/`--currency` against the portal settings.
3. Check the include path rules above, and `--root`.
4. If it's still different, it's a bug: open a "Rendering difference" issue
   with the template, the data and both outputs.
