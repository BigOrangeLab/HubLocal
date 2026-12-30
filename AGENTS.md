# AGENTS.md

Instructions for coding agents (and people) working on **HubL**ocal: a GPL-3.0-or-later
HubL renderer written in TypeScript, with SQLite-backed HubDB.

## Commands

```console
npm test             # unit tests (node:test), all files in test/
npm run typecheck    # tsc --noEmit; must be clean
oracle/run.sh        # render oracle/cases.json with real Jinjava (needs Docker)
npm run oracle       # diff hublocal against oracle/jinjava-results.json
npm run oracle:hubspot                       # diff against oracle/hubspot-results.json (a real portal)
npm run oracle:hubspot:run -- -a <account>   # re-render on a HubSpot test portal (needs hs; see oracle/hubspot/README.md)
node oracle/hubspot/dynamic-check.ts --offline   # HubDB dynamic pages against recorded published pages
node src/cli/index.ts render <file> --root <dir>   # run the CLI without npm link
```

Node 24 runs `.ts` files directly. There is no build step. Don't add one, or a
bundler or transpiler, without discussing it first (see PLAN.md, milestone 6).

## Layout

```
src/core/       Engine. No HubSpot-specific code here.
  lexer.ts        segments ({{ }}, {% %}, {# #}) + expression tokens, whitespace control
  parser.ts       ExprParser (expressions) and Parser (tags) → AST (ast.ts)
  environment.ts  Environment, Template, RenderContext, Renderer (tree-walking evaluator)
  runtime.ts      value model: Undefined, SafeString, JDouble, MapEntry, truthiness, rendering, methods
  filters.ts      filters; tests.ts tests; globals.ts range/dict/...; dates.ts date formatting
  decimal.ts      exact decimal arithmetic (add, multiply, divide, sum, abs); ipaddr.ts the ipaddr filters
  loader.ts       FileSystemLoader, MemoryLoader, path resolution
src/hubl/       HubSpot layer: createHublEnvironment(), HubL functions and tags. hubdb.ts, crm.ts, blog.ts,
                content.ts; site.ts and page.ts (page variables, pulled pages), dynamic-pages.ts,
                modules.ts, dnd.ts, widgets.ts, assets.ts, html-normalize.ts, ...
src/providers/  Data sources. types.ts holds the interfaces; hubdb-*, crm-*, blog-* and content-*
                files hold the SQLite stores, queries and importers
src/cli/        `hublocal` command
src/server/     `hublocal serve`: dev server (node:http, no dependencies)
test/           unit tests (*.test.ts)
oracle/         Jinjava comparison harness (Maven project + compare.ts)
oracle/hubspot/ HubSpot-portal comparison: run.ts, dynamic-check.ts, fixtures, HubDB snapshots
docs/           user documentation
skills/hublocal/ Agent Skill for people *using* HubLocal (keep it in step with the CLI and docs)
examples/       sample themes and data
website/        GitHub Pages docs site: build.ts turns docs/*.md into HTML (own package.json; not part of the library)
```

## Rules that matter

1. **Match HubSpot, then Jinjava, never Jinja2.** HubSpot renders HubL with
   Jinjava, which differs from Jinja2 in many ways (see `docs/fidelity.md`).
   When you're unsure, add a case to `oracle/cases.json` and run `oracle/run.sh`.
   For HubSpot-only behavior, add it to `oracle/hubspot-cases.json` instead. If
   real HubSpot output (`oracle/hubspot-results.json`) disagrees with open-source
   Jinjava, follow HubSpot. Never "fix" behavior that matches them just
   because Jinja2 does it differently.
2. **Where HubSpot errors, output the same thing and warn.** If Jinjava errors or
   silently drops output, **HubL**ocal produces the same output and calls
   `ctx.warn(...)` with a message that explains the problem and how to fix it.
   Rendering never stops for an expression-level problem: bad expressions become
   `Error` AST nodes, and errors Jinjava treats as fatal to an expression throw
   `ExpressionAbort`. Throw `TemplateSyntaxError` only for structural problems
   (an unclosed block, a bad tag head).
3. **The engine never makes network calls.** Anything that reads HubSpot data goes
   through a provider interface in `src/providers/types.ts`, and the HubL function
   is registered in `src/hubl/`. Providers are synchronous (node:sqlite is
   synchronous); keep it that way.
4. **Keep `src/core` free of HubSpot-specific code.** HubL-specific functions,
   tags and variables belong in `src/hubl/`.
5. **Build SQL with parameters only.** Quote identifiers with `quoteIdent()`, and
   only after checking them against the table's columns. User values always go
   in as bound parameters.
6. **Use only erasable TypeScript** (`erasableSyntaxOnly`): no enums, namespaces or
   parameter properties. Import with `.ts` extensions, and use `import type` for types.
7. **License.** Every source file starts with `// SPDX-License-Identifier: GPL-3.0-or-later`.
   Don't paste HubSpot documentation into the repo. Reading Jinjava's
   Apache-2.0 source to learn its behavior is fine; if you port code from it,
   say so in a comment and keep Apache's attribution.

## Adding things

- **A filter:** add it to `defaultFilters` in `src/core/filters.ts` (core Jinjava
  filters) or register it in `src/hubl/` (HubSpot-only filters). The signature is
  `(value, args, kwargs, ctx)`. Read arguments with `arg(args, kw, i, name, default)`.
  Return a `SafeString` if the output is HTML. Return `dbl(n)` when Jinjava would
  give a Double. Then add a unit test, an oracle case, and an entry in
  `docs/filters-and-tests.md`.
- **A tag:** HubL-style tags (`{% name args key=val %}`, optionally with a body
  closed by `end_name`) go through `env.addTag(name, { hasBody, render(call) })`;
  the parser needs no changes. Add a case to `Parser.parseTag` only for tags that
  need new syntax.
- **A HubL function:** `env.addGlobal(name, function (this: RenderContext, ...args) {...})`.
  `this` is the render context, so you can call `this.warn()`. Keyword arguments
  arrive as a trailing `Kwargs`; use `splitKwargs(args)`.
- **A data provider:** define the interface in `src/providers/types.ts`, add it to
  `Providers`, write a SQLite backend, and register its HubL functions from
  `createHublEnvironment`.

## Tests

- Each behavior change needs a unit test, and an oracle case if Jinjava can
  confirm it.
- `oracle/known-differences.json` lists accepted differences, each with its
  reason. Add an entry only for a deliberate difference, never to hide a bug.
- Commit `oracle/jinjava-results.json` whenever you change `oracle/cases.json`, so
  people without Docker can still run `npm run oracle`. Likewise commit
  `oracle/hubspot-results.json` after re-rendering on a portal.
- `oracle/hubspot/known-differences.json` is the same kind of list for the
  HubSpot comparison.

## Before you finish

`npm run typecheck && npm test && npm run oracle && npm run oracle:hubspot` must
all pass. Update the docs in `docs/` whenever user-visible behavior changes,
and `skills/hublocal/SKILL.md` when it changes how the tool is used. If you
changed the docs, `node website/build.ts` (after `npm ci` in `website/`) must
build: it fails on broken links and anchors. A new page in `docs/` also needs
an entry in `NAV` in `website/build.ts`.

Write in US English (behavior, color, normalize) in docs, comments, messages
and names.
