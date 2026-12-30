# CLI reference

```
hublocal <command> [arguments] [options]
```

Run `hublocal --help` for a summary. If you haven't run `npm link`, use
`node /path/to/HubLocal/src/cli/index.ts` instead of `hublocal`.

## `hublocal render`

Renders a template to standard output. Warnings go to standard error.

```
hublocal render <template> [--root DIR] [--db FILE] [--context FILE] [--locale TAG] [--currency CODE] [--timezone ZONE] [--theme-settings FILE] [--site FILE] [--strict] [--raw-html] [--hubdb-table TABLE [--hubdb-path PATH]] [--blog BLOG [--blog-path PATH]]
hublocal render --page ID|PATH [<template>] [same options]
```

| Option | Default | Description |
|---|---|---|
| `<template>` | (required) | Path to the template file. If it doesn't exist from the current folder, it's looked up under `--root`, so `--root theme templates/page.html` works from anywhere. |
| `--root DIR` | the template's folder | Theme or design-manager root. `include`, `import` and `extends` resolve against it, and templates can't load files outside it (symlinks are resolved first, so a link can't point outside either). The template itself must be inside the root. |
| `--db FILE` | `hublocal.sqlite` | SQLite file with HubDB, CRM, blog and content data, opened read-only. Without `--db`, a missing `hublocal.sqlite` means the functions that read it return nothing and print a warning. A `--db` file that doesn't exist is an error. |
| `--context FILE` | none | JSON object whose keys become template variables. |
| `--locale TAG` | `en-US` | The portal's language (`de-DE`, `fr`, `sr-Cyrl-ME`), for number and date formatting. HubSpot uses the portal's or page's language. |
| `--currency CODE` | `USD` | The portal's currency, the default for `format_currency_value` and CRM amounts. |
| `--timezone ZONE` | `UTC` | The portal's time zone (`America/New_York`). CRM dates are shown in it, and `local_dt` and `year` use it. |
| `--site FILE` | none | JSON site config: `portalId`, `domain`, `language`, `content`, `request`, `variables`, ... for `content`, `request`, `page_meta`, `hub_id` and the other page variables, plus defaults for `locale`, `currency`, `timeZone` and `themeSettings` (the flags win). See [Site and page variables](site.md). |
| `--theme-settings FILE` | none | JSON object of theme settings (such as `{"colors": {"primary": {"color": "#ff0000"}}}`), laid over the defaults in the theme's `fields.json` for `theme`. The theme is the nearest folder above the template with a `theme.json`, so make `--root` that folder or one above it. See [Theme settings](templates.md#theme-settings-theme). |
| `--strict` | off | Stop with an error at the first warning, instead of finishing the render. Useful in CI. |
| `--raw-html` | off | Print the template's markup as it renders. Without it, the page is written out as a published HubSpot page has it: tag and attribute names in lower case, attributes double-quoted, no `/` on `<br>` and `<img>`, `&` and `<` escaped in text (see [fidelity.md](fidelity.md#published-pages-are-written-out-again)). `serve` takes it too. |
| `--hubdb-table TABLE` | none | Render as a HubDB [dynamic page](hubdb.md#dynamic-pages) of this table (name or id). Without `--hubdb-path`, the listing page. |
| `--hubdb-path PATH` | none | The row's `hs_path` (`boston`), or `parent/child` for a child table's row. A path with no row is an error, where HubSpot would show its 404 page. |
| `--page ID\|PATH` | none | Render a page pulled with `content pull` (by id, or URL path such as `/about`), with the values saved in its editor and its name, title and URL as the page variables. The template is the page's `templatePath` under `--root` unless you name one. A path below a HubDB dynamic page (`/events/boston`) renders that row. See [Rendering a pulled page](content.md#rendering-a-pulled-page). |
| `--blog BLOG` | none | Render as a page of this blog (an id, or `default`). Without `--blog-path`, the listing. See [Blogs](blog.md#blog-pages). |
| `--blog-path PATH` | none | The path under the blog: a post's slug, `tag/<slug>`, `author/<slug>`, `page/2`, `archive/2026/09` or `all`. A path that names nothing is an error. |

Examples:

```console
hublocal render templates/home.html --root .
hublocal render templates/team.html --root . --db fixtures/hubdb.sqlite --context fixtures/team-page.json
hublocal render templates/home.html --root . --strict > /dev/null   # lint: exit 1 on any warning
hublocal render --page /about --root . --db hublocal.sqlite          # a page pulled with "content pull"
```

Each warning looks like this:

```
warning: templates/home.html:12 Unknown filter "titlecase"
```

**Exit codes:** `0` means the template rendered, even if there were warnings,
unless you pass `--strict`. `1` means a syntax error, a missing template, a
warning under `--strict`, or a bad argument.

## `hublocal serve`

A local development server for a theme. It renders a template for each URL,
serves the theme's other files, reloads the browser when you save, and shows
warnings in the page.

```console
$ hublocal serve --root my-theme --site site.json --db hublocal.sqlite
hublocal serving /path/to/my-theme at http://127.0.0.1:3000/ (templates: http://127.0.0.1:3000/__hublocal)
```

It takes the same options as `render` (`--db`, `--context`, `--locale`,
`--currency`, `--timezone`, `--site`, `--theme-settings`, `--strict`,
`--raw-html`), except `--page`, `--hubdb-table`, `--hubdb-path`, `--blog` and
`--blog-path`, which are set per route instead. Plus:

| Option | Meaning |
|---|---|
| `--port N` | Port to listen on (default 3000; 0 picks a free one). |
| `--host HOST` | Address to listen on. The default, `127.0.0.1`, serves this computer only. `0.0.0.0` serves your network too. |
| `--routes FILE` | JSON of URL paths to templates (see below). |
| `--pages` | Render each page pulled with `content pull` at its own URL path, with the values saved in its editor. |
| `--no-reload` | Don't reload the browser when files change. |
| `--no-overlay` | Don't show render warnings in the page. |

**Which template a URL renders:**

1. A route from `--routes`: `{"/": "templates/home.html", "/team": {"template": "templates/team.html", "context": {"department": "Engineering"}}}`. A route's `context` is laid over `--context`. A route with `page` renders a pulled page: `{"/about": {"page": "/about"}}` (by id or URL path; the template is the page's unless the route gives one).
2. With `--pages`, a pulled page whose URL path is the request's, or a row of a pulled HubDB dynamic page below it.
3. A template's own path, such as `/templates/about.html`.
4. `/about` is `templates/about.html`, `about.html`, `about/index.html` or `templates/about/index.html`, whichever exists first. `/` is `templates/home.html`, `templates/index.html`, `home.html` or `index.html`.
5. Otherwise, a file under `--root` is served, so the paths `get_asset_url` gives load. A `.css` or `.js` file renders through HubL first, as HubSpot renders HubL in design manager stylesheets and scripts: `{% include %}` lines are expanded and `{{ theme.… }}` values filled in, with the same theme, `--site`, `--context` and `--theme-settings` a page gets (`request` is the file's URL). Its warnings go to the terminal; a template error gives a 500 with the message in a `/* */` comment. Like HubSpot, this also changes `{{ }}` that a JavaScript library meant for itself: a published copy of a slider library had its `{{index}}` placeholders rendered away. A module's own `module.css` and `module.js` (inside a `.module` folder), files under `node_modules`, images and fonts are served as they are.

A route matches with or without a trailing slash. HubL source files (`.html`)
are never served raw. `/__hublocal` lists the templates, with a link that
renders each one.

**What it won't serve.** Paths can't reach outside `--root`, through `..` or
through a symlink. Dotfiles and dot-folders (`.env`, `.git/`), SQLite files,
and the `--db`, `--site`, `--context`, `--routes` and `--theme-settings` files
are never served. The server only answers requests addressed to `localhost`
or an IP address (or the name given to `--host`), so a web page can't reach it
through DNS rebinding.

**Each request** renders with a fresh environment, and reads `--site`,
`--context` and `--routes` again, so edits show up on the next load. (A
`--routes` file that doesn't parse keeps the last good routes, with a warning.) `request.path` and
`request.query` follow the URL. `--locale`, `--currency`, `--timezone`,
`--theme-settings` and the locale and theme settings in `--site` are read once
at start.

**Live reload.** The server watches `--root` and the `--site`, `--context`,
`--routes` and `--db` files. When one changes, open pages reload, through a
small script added before `</body>`.

**Warnings and errors.** Render warnings are printed to the terminal and
listed in a box at the bottom of the page, which you can close. A syntax error
shows an error page, which reloads once you fix the template. With
`--strict`, the first warning is an error page too. Stack traces for internal
errors show only in browsers on this computer.

**HubDB dynamic pages.** A route with `hubdbTable` lists the table at its own
path and renders the same template for each row below it:
`{"/events": {"template": "templates/event.html", "hubdbTable": "events"}}`
serves `/events`, `/events/{hs_path}` and, for child tables,
`/events/{hs_path}/{child hs_path}`. A path with no row is a 404. See
[HubDB](hubdb.md#dynamic-pages). A route whose `page` is a pulled dynamic page
works the same way, with the page's own table.

**Blogs.** A route with `blog` (an id or `"default"`) serves the blog's listing
at its own path, and its pages, tag and author listings and posts below it:
`{"/notes": {"template": "templates/blog-listing.html", "postTemplate": "templates/blog-post.html", "blog": "default"}}`.
See [Blogs](blog.md#in-hublocal-serve).

## `hublocal hubdb list`

Lists the tables in the database, one per line: id, name, row count and columns.

```
hublocal hubdb list [--db FILE]
```

```console
$ hublocal hubdb list
1	team	4 rows	full_name:TEXT, title:TEXT, years:NUMBER, active:BOOLEAN, department:SELECT
```

## `hublocal hubdb import`

Loads a table, or several, into the database.

```
hublocal hubdb import <file> [--db FILE] [--name NAME] [--id ID] [--replace] [--type COLUMN=TYPE]...
```

| Option | Description |
|---|---|
| `<file>` | A `.json` file (a HubDB API response, the output of `hs hubdb fetch`, or an array or `{ "tables": [...] }` of either) or a `.csv` file. |
| `--id ID` | Table id to use when the file has none. `hs hubdb fetch` files have no table or row ids, and the import warns about that: see [HubDB → ids](hubdb.md#from-hs-hubdb-fetch). |
| `--name NAME` | Table name. Required for CSV unless the file name works as one, which it does after lowercasing and replacing other characters with `_`. For JSON, this renames a single table. |
| `--replace` | Replace the table if it exists. Without this flag, importing an existing table is an error. An import is all or nothing: if any table or row is invalid, the database is left as it was. |
| `--type COLUMN=TYPE` | CSV only. Sets a column's type instead of inferring it. Repeatable. Use the CSV header text (or the column name made from it) as `COLUMN`; naming a column the CSV doesn't have is an error. Types: `TEXT RICHTEXT URL NUMBER CURRENCY BOOLEAN DATE DATETIME SELECT MULTISELECT IMAGE VIDEO FILE LOCATION FOREIGN_ID`. |

See [HubDB → Importing data](hubdb.md#importing-data) for the file formats and
the type inference rules.

## `hublocal hubdb query`

Runs a HubL HubDB query and prints the matching rows as JSON. The query is the
same string you would pass to `hubdb_table_rows`, so this is handy for testing
queries. FOREIGN_ID rows are followed two levels deep; below that, only their
`hs_id` and `hs_name` are shown. The database is opened read-only, and must exist.

```
hublocal hubdb query <table> [query] [--db FILE]
```

```console
$ hublocal hubdb query team "department=Engineering&orderBy=-years&limit=1"
[
  {
    "hs_id": 2,
    "hs_path": "grace",
    "hs_name": "Grace",
    ...
    "department": { "id": "1", "name": "Engineering", "label": "Engineering", "type": "option", "order": 0 }
  }
]
```

## `hublocal hubdb pull`

Copies a table's schema and all of its rows, with HubSpot's table and row ids,
from the HubDB v3 API into the local database, replacing any local copy.

```
hublocal hubdb pull <table-id-or-name> --account <hs-account> [--db FILE] [--draft] [--name NAME] [--id ID]
hublocal hubdb pull --all --account <hs-account> [--db FILE] [--draft]
HUBSPOT_ACCESS_TOKEN=<token> hublocal hubdb pull <table-id-or-name> [--db FILE] [--draft] [--name NAME] [--id ID]
```

| Option | Description |
|---|---|
| `--account NAME` | Call the API through the HubSpot CLI (`hs api ... --account NAME`), using its login. **HubL**ocal never reads the CLI's config or sees its keys. The personal access key needs the `hubdb` scope. |
| `HUBSPOT_ACCESS_TOKEN` | Without `--account`: a service key or private app token with the `hubdb` scope. It is only sent to `api.hubapi.com`. |
| `--all` | Pull every table in the account. |
| `--draft` | Pull the draft version instead of the published one. |
| `--name NAME` | Store a single table under a different local name. |
| `--id ID` | Store a single table under a different local id. `--name` and `--id` can't be used with `--all`. |

Everything is downloaded before the database is changed, so a failed pull
leaves the local copy as it was.

`hs hubdb fetch` followed by `hublocal hubdb import` also works, but its files
have no table or row ids, so templates that use ids, and FOREIGN_ID columns,
won't find the rows. Prefer `pull` for themes that use ids.

## `hublocal crm ...`

CRM records for `crm_object`, `crm_objects` and `crm_associations` live in the
same database as HubDB. See [CRM objects](crm.md).

```
hublocal crm pull [type ...] --account <hs-account> [--db FILE] [--out FILE]
HUBSPOT_ACCESS_TOKEN=<token> hublocal crm pull [type ...] [--db FILE] [--out FILE]
hublocal crm import <snapshot.json> [--db FILE] [--replace]
hublocal crm list [--db FILE]
hublocal crm query <type> [query] [--db FILE]
```

| Command | Description |
|---|---|
| `pull` | Reads every record of each type (default: `contact company deal ticket product`) with all its properties, the property definitions, and the associations between those types. It only reads from HubSpot. The token or personal access key needs the `crm.objects.*.read` and `crm.schemas.*.read` scopes. The pulled types replace what the database had for them, with the associations between them; associations with types you didn't pull are kept. It makes one request per record and type pair for associations, so a large portal takes a while. |
| `pull --out FILE` | Writes a snapshot file instead of changing the database. |
| `import` | Loads a snapshot file (the format is in [CRM objects](crm.md#loading-records)). `--replace` clears each type in the file first. |
| `list` | Each type, with how many records and property definitions it has. |
| `query` | Runs a CRM query (`"lifecyclestage=lead&order=-createdate"`) and prints the raw records as JSON, with warnings for filters HubSpot would ignore. |

## `hublocal content ...`

Pages and files for `content_by_id`, `content_by_ids`, `file_by_id` and
`files_by_ids` live in the same database. See
[Content lookups](content.md).

```
hublocal content pull --account <hs-account> [--db FILE] [--out FILE]
HUBSPOT_ACCESS_TOKEN=<token> hublocal content pull [--db FILE] [--out FILE]
hublocal content import <snapshot.json> [--db FILE] [--replace]
hublocal content list [--db FILE]
```

| Command | Description |
|---|---|
| `pull` | Reads every site page, landing page and file-manager file (read-only), and replaces the pages and files in the database. Needs the `content` and `files` scopes. |
| `pull --out FILE` | Writes a snapshot file instead of changing the database. |
| `import` | Loads a snapshot file: `{"pages": [...], "files": [...]}`, in the API's shapes. `--replace` removes the pages and files that aren't in it. |
| `list` | Each page and file, with its id and name. |

## `hublocal blog ...`

Blogs, posts, authors and tags for the `blog_*` functions and blog pages live in
the same database. See [Blogs](blog.md).

```
hublocal blog pull --account <hs-account> [--db FILE] [--out FILE]
HUBSPOT_ACCESS_TOKEN=<token> hublocal blog pull [--db FILE] [--out FILE]
hublocal blog import <snapshot.json> [--db FILE] [--replace]
hublocal blog list [--db FILE]
```

| Command | Description |
|---|---|
| `pull` | Reads every blog, post (drafts too, which never render), author and tag. It only reads from HubSpot, and needs the `content` scope. What it pulls replaces those kinds in the database. |
| `pull --out FILE` | Writes a snapshot file instead of changing the database. |
| `import` | Loads a snapshot file (the format is in [Blogs](blog.md#loading-posts)). `--replace` clears each kind in the file first. |
| `list` | Each blog with its id, slug, name and number of posts, then the number of authors and tags. |
