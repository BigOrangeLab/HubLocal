# Getting started

## Requirements

- **Node.js 24 or later.** **HubL**ocal is written in TypeScript and runs directly
  on Node's built-in type stripping, with SQLite from the built-in `node:sqlite`.
  It has no native modules and needs no build step.
- Optional: the HubSpot CLI (`hs`), to pull HubDB tables, CRM records, pages
  and blog posts from a portal with its login (`--account`).
- Optional: Docker, only to run the Jinjava comparison suite.

Check your Node version:

```console
$ node --version
v24.x.x
```

## Install

```console
git clone https://github.com/BigOrangeLab/HubLocal.git
cd HubLocal
npm install
npm link
```

`npm link` puts the `hublocal` command on your PATH and lets other projects run
`npm link hublocal` to use it as a library.

> **Why not `npm install hublocal`?** Node refuses to run TypeScript from inside
> `node_modules`. A linked clone works because Node follows the symlink back to
> your checkout. There is no npm release.

To check that it works:

```console
$ hublocal --help
hublocal — render HubL templates locally
...
```

## Render your first template

Create `hello.html`:

```jinja
{% set items = ["HubL", "HubDB", "SQLite"] %}
<h1>Hello, {{ name|default("world") }}!</h1>
<ul>
{% for item in items %}
  <li>{{ loop.index }}. {{ item|upper }}</li>
{% endfor %}
</ul>
```

Render it:

```console
$ hublocal render hello.html

<h1>Hello, world!</h1>
<ul>

  <li>1. HUBL</li>

  <li>2. HUBDB</li>

  <li>3. SQLITE</li>

</ul>
```

The blank lines are the newlines around the `{% %}` tags. HubSpot keeps them
too; use `{%- -%}` to trim them.

Pass variables with a JSON file:

```console
$ echo '{"name": "George"}' > vars.json
$ hublocal render hello.html --context vars.json

<h1>Hello, George!</h1>
...
```

## Render a theme

Point `--root` at the theme folder, so that `include`, `import` and `extends`
can find partials:

```console
hublocal render my-theme/templates/home.html --root my-theme
```

Paths inside templates follow HubSpot's rules:
- `./partials/header.html` and `../macros.html` are relative to the current file.
- `/templates/base.html` is relative to the root.
- A bare `partials/header.html` is also relative to the root, **not** to the
  current file. Use `./` when you mean "next to this template".

If your portal isn't in US English, pass its language and currency so numbers
and dates format the way HubSpot will format them:

```console
hublocal render my-theme/templates/home.html --root my-theme --locale de-DE --currency EUR
```

## Add HubDB data

**HubL**ocal keeps HubDB tables in a SQLite file, `./hublocal.sqlite` by default.
There are three ways to fill it.

**From your portal, with the HubSpot CLI's login.** Use the account name you
gave `hs`; the CLI's personal access key needs the `hubdb` scope:

```console
hublocal hubdb pull --all --account my-portal     # every table
hublocal hubdb pull team --account my-portal      # one table
```

This keeps HubSpot's table and row ids, which templates and FOREIGN_ID columns
often rely on. (`hs hubdb fetch` files can be imported too, but they have no ids.)

**From a CSV file.** Column types are inferred:

```console
hublocal hubdb import team.csv --name team --type Department=SELECT
```

**Straight from the HubSpot API**, with a service key or private app token that
has the `hubdb` scope:

```console
HUBSPOT_ACCESS_TOKEN=pat-na1-... hublocal hubdb pull team
```

Then use it in a template:

```jinja
{% for person in hubdb_table_rows("team", "department=Engineering&orderBy=-years") %}
  <p>{{ person.full_name }} — {{ person.department.name }}</p>
{% endfor %}
```

`hublocal render` picks up `./hublocal.sqlite` automatically. Use `--db` to
point it at a different file.

## Try the example

The repository includes a small theme driven by HubDB:

```console
cd examples/team-directory
hublocal hubdb import data/team.csv --name team --type Department=SELECT
hublocal render templates/team.html
```

It uses template inheritance with `super()`, includes, an imported macro, and
`hubdb_table_rows` with filtering and sorting.

## Next steps

- [CLI reference](cli.md)
- [HubDB guide](hubdb.md)
- [Fidelity: how HubL differs from Jinja2](fidelity.md), worth reading if you know Jinja2
