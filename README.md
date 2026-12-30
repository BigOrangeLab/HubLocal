<div align="center"><table width="60%"><tr>
<td width="70"><a href="https://www.bigorangelab.com/"><img src="https://avatars.githubusercontent.com/u/18298036?s=200&v=4" width="50" alt="Big Orange Lab"></a></td>
<td valign="middle"><strong><a href="https://www.bigorangelab.com/">Big Orange Lab</a></strong> is a full-service digital agency specializing in WordPress and HubSpot website design, development, branding, and UX for B2B organizations.</td>
</tr></table></div>

---

# **HubL**ocal

Render HubSpot **HubL** templates on your own machine, with **HubDB, CRM and blog data backed by SQLite**.
Free software under the [GPL-3.0-or-later](LICENSE).

**HubL**ocal is an independent project. It is not made or endorsed by HubSpot.

```console
$ cd examples/team-directory
$ hublocal hubdb import data/team.csv --name team --type Department=SELECT
Imported team (4 rows) into hublocal.sqlite
$ hublocal render templates/team.html
<!doctype html><html><head><title>Engineering team – Team</title></head>
...
<p>2 engineers, 32 years combined.</p>
<ul>

  <li><a href="/team/grace">Grace Hopper</a> — Engineering Manager (20 yrs, Engineering)</li>

  <li><a href="/team/ada">Ada Lovelace</a> — Principal Engineer (12 yrs, Engineering)</li>

</ul>
...
```

## Why

HubSpot only renders HubL on its own servers, so every template change means an
upload and a page refresh, and every HubDB-driven page needs live data. **HubL**ocal
renders the same templates locally:

- **Close to HubSpot's output.** HubL runs on HubSpot's Jinjava engine, which
  differs from Python's Jinja2 in many small ways. **HubL**ocal follows it. CI
  compares every change against real Jinjava and against output recorded from
  a real HubSpot portal, covering HubDB, locales and includes too.
- **Warnings about problems HubSpot would hide.** Where HubSpot would error or
  silently drop output, **HubL**ocal produces the same output and prints a warning
  that explains why.
- **No network access.** HubDB, CRM, page and blog data live in a local SQLite
  file. You can fill it from HubSpot's API, a JSON file, or a CSV for HubDB.
- **No native dependencies.** You only need Node 24, which has SQLite built in.

## Install

**HubL**ocal needs **Node.js 24 or later**. Node won't run TypeScript from inside
`node_modules`, so there is no npm release; install from a clone:

```console
git clone https://github.com/BigOrangeLab/HubLocal.git
cd HubLocal
npm install
npm link            # puts `hublocal` on your PATH
```

## Quick start

```console
# 1. Load HubDB data, with HubSpot's ids (uses your `hs` login; CSV and JSON files work too)
hublocal hubdb pull --all --account my-portal

# 2. Render a template from your theme
hublocal render my-theme/templates/team.html --root my-theme --context vars.json

# 3. Or browse the theme, with live reload
hublocal serve --root my-theme
```

Or use it as a library:

```ts
import { createHublEnvironment, SqliteHubDb } from 'hublocal';

const env = createHublEnvironment({
  root: './my-theme',
  providers: { hubdb: new SqliteHubDb('hublocal.sqlite') },
});
const { output, warnings } = env.getTemplate('templates/home.html').renderWithDetails({ site_name: 'Acme' });
```

## Documentation

Read it online at **[bigorangelab.github.io/HubLocal](https://bigorangelab.github.io/HubLocal/)**, or in [`docs/`](docs/):

| Guide | Contents |
|---|---|
| [Getting started](docs/getting-started.md) | Install, render a first template, load HubDB data |
| [CLI reference](docs/cli.md) | Every command and option |
| [Library API](docs/library-api.md) | Environments, loaders, render results, custom filters, tags and functions |
| [HubL language support](docs/templates.md) | Supported tags, expressions, scoping, inheritance and includes |
| [Filters and tests](docs/filters-and-tests.md) | Every filter and test, with arguments |
| [HubL coverage](docs/hubl-coverage.md) | HubSpot's filters, functions and tests, and which HubLocal has |
| [Modules](docs/modules.md) | `{% module %}`, `{% module_block %}`, field defaults and how the tag's arguments are read |
| [Drag-and-drop areas](docs/drag-and-drop.md) | `{% dnd_area %}` and the `dnd_*` tags |
| [HubDB](docs/hubdb.md) | The SQLite store, query language, column types, import and pull |
| [Site and page variables](docs/site.md) | `content`, `request`, `page_meta`, `hub_id` and `--site` |
| [Email templates](docs/email.md) | `pageType: "email"`, unsubscribe links, `contact` tokens, email wrappers |
| [Content lookups](docs/content.md) | `content_by_id`, `file_by_id`, `follow_me_links` and `hublocal content` |
| [CRM objects](docs/crm.md) | `crm_object(s)`, `crm_associations`, property definitions, and `crm pull` |
| [Blogs](docs/blog.md) | `blog_*` functions, listing and post pages, and `blog pull` |
| [Fidelity: HubL vs Jinja2](docs/fidelity.md) | How HubSpot's engine differs from Jinja2, and how we test for it |
| [Architecture](docs/architecture.md) | How the engine and the data providers fit together |
| [Troubleshooting](docs/troubleshooting.md) | What each warning means, and FAQs |
| [Agent skill](skills/hublocal/SKILL.md) | Teaches coding agents (Claude Code and others) to use **HubL**ocal |

The roadmap is in [PLAN.md](PLAN.md). Contributors and coding agents should read
[CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md).

## For coding agents

[`skills/hublocal/SKILL.md`](skills/hublocal/SKILL.md) is an
[Agent Skill](https://docs.claude.com/en/docs/claude-code/skills) that teaches an
agent to render and lint HubL with **HubL**ocal, load HubDB data, and avoid the
Jinja2 habits that break on HubSpot. To use it in Claude Code, copy or symlink
the folder into your project's `.claude/skills/` (or `~/.claude/skills/` for all
projects):

```console
ln -s /path/to/HubLocal/skills/hublocal ~/.claude/skills/hublocal
```

## Status

Early, but usable for templates that rely on core HubL and HubDB.

| Area | Status |
|---|---|
| Core HubL (tags, expressions, inheritance, macros, ~100 filters) | ✅ checked against Jinjava (549/573 cases) and a real HubSpot portal (1225/1247); the rest are documented |
| HubDB (`hubdb_table_rows` and the other HubDB functions, full query language) | ✅ values and filters checked against a real portal |
| HubDB dynamic pages (listing, row and child-table row pages) | ✅ checked against published pages |
| Portal locale and currency (`--locale`, `--currency`) | ✅ |
| HubDB import (API JSON, `hs hubdb fetch` JSON, CSV) and `hubdb pull` (token or `hs` login) | ✅ |
| CRM objects (`crm_object(s)`, `crm_associations`, property definitions) from SQLite, with `crm pull` and `crm import` | ✅ checked against a real portal |
| `require_css`/`require_js`, module CSS/JS, `standard_header_includes`/`standard_footer_includes` | ✅ markup and order from a real portal's preview |
| `get_asset_url` (local paths) | ✅ |
| HubL globals and functions (`today`, `local_dt`, `format_currency`, `color_variant`, `load_translations`, ...) | ✅ most checked against a real portal, `blog_*` and content lookups (`content_by_id`, ...) included (see [HubL coverage](docs/hubl-coverage.md)) |
| Site and page variables (`content`, `request`, `page_meta`, `site_settings`, ...) from `--site` | ✅ shapes checked against a real portal |
| Built-in widget tags, `{% widget_block %}` and `@hubspot/...` default modules | ✅ markup checked against a real portal; server-rendered ones (`form`, `icon`, ...) are placeholders |
| Email templates (`pageType: "email"`) | ✅ checked against a portal's email preview |
| Custom modules (`{% module %}`, `{% module_block %}`, `fields.json` defaults, tag arguments) | ✅ checked against a real portal |
| Drag-and-drop areas (`dnd_area` and the `dnd_*` tags) | ✅ markup checked against a real portal |
| Dev server with live reload (`hublocal serve`) | ✅ |
| Pages pulled from HubSpot, with the values saved in the page editor (`content pull`, `render --page`, `serve --pages`) | ✅ compared with published pages |
| Menus (`menu()`, `{% menu %}`, from `--site`) | ✅ |
| Blogs (`blog_*` functions, listing and post pages) from SQLite, with `blog pull` and `blog import` | ✅ functions, listing pages and post pages checked against a real blog |
| Forms | 🗓 placeholder only |

## License

Copyright © Big Orange Lab and contributors. Licensed under the GNU General Public
License, version 3 or (at your option) any later version. See [LICENSE](LICENSE).

"HubSpot" and "HubL" are trademarks of HubSpot, Inc. They are used here only to
describe what **HubL**ocal is compatible with.
