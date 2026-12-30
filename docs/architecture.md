# Architecture

```
            ┌──────────── src/cli ────────────┐
            │  hublocal render / serve / ...  │
            └───────────────┬─────────────────┘
                            │
            ┌──────── src/hubl ───────────────┐
            │ createHublEnvironment()         │   HubL functions, tags, variables
            │ hubdb_table_rows, ...           │──────────────┐
            └───────────────┬─────────────────┘              │
                            │                                ▼
 ┌────────────────────── src/core ──────────────────┐   ┌──── src/providers ─────┐
 │ lexer → parser → AST → Renderer                  │   │ HubDbProvider (types)  │
 │ Environment (filters, tests, globals, tags,      │   │  └ SqliteHubDb         │
 │   loader, cache)                                 │   │     hubdb-query (SQL)  │
 │ runtime (values), filters, tests, dates, loader  │   │     hubdb-import       │
 │                                                  │   │ CrmProvider (types)    │
 │                                                  │   │  └ SqliteCrm           │
 │                                                  │   │     crm-query, -import │
 │                                                  │   │ ContentProvider        │
 │                                                  │   │  └ SqliteContent       │
 │                                                  │   │ BlogProvider           │
 │                                                  │   │  └ SqliteBlog          │
 └──────────────────────────────────────────────────┘   └────────────────────────┘
```

## Rendering pipeline

1. **Lexing** (`lexer.ts`). The source is split into text, output (`{{ }}`), tag
   (`{% %}`) and comment segments, and whitespace control (`-`, `trimBlocks`,
   `lstripBlocks`) is applied. `{% raw %}` is handled here. The body of each tag
   or output is then tokenized into names, numbers, strings and operators.
2. **Parsing** (`parser.ts`).
   - `ExprParser` is a recursive-descent expression parser that follows Jinjava's
     precedence (see [templates.md](templates.md#expressions)).
   - `Parser` turns tags into an AST (`ast.ts`), matching opening and closing
     tags. Tags it doesn't know become `Extension` nodes; registered extension
     tags get their arguments parsed.
   - An expression syntax error becomes an `Error` node rather than an exception,
     which is how one bad expression on HubSpot doesn't blank the page.
3. **Rendering** (`environment.ts`).
   - `Renderer` walks the AST with a `RenderContext`, which holds the current
     scope, warnings, block chains for inheritance, and an `extras` map for
     extensions.
   - Scopes are a parent-linked chain. `for` and macros create child scopes;
     `if` doesn't, and an include shares the caller's scope (so its `set`s
     stay visible, as on HubSpot).
   - Inheritance works by collecting block chains from the most-derived template
     up, then rendering the root template. `super()` renders the next block in
     the chain.
4. **Values** (`runtime.ts`).
   - Template values are plain JS values plus a few wrappers: `Undefined`
     (renders as nothing), `SafeString`, `JDouble` (integral floats, and
     fixed-scale decimals from `round`), `MapEntry` (dict items) and `Kwargs`.
   - An object can control how it prints with a `[TO_STRING]` method. The HubL
     layer uses this for values that are Java objects on HubSpot, such as HubDB
     options (`{id=1, name='alpha', order=0, label='Alpha'}`).
   - The same file holds truthiness, comparison, rendering (Java-style) and the
     built-in methods.

Parsed templates are cached on the `Environment` by canonical name and re-parsed
when a file's mtime changes.

## Error model

| Situation | Behavior |
|---|---|
| Structural problem (unclosed block, bad tag head) | `TemplateSyntaxError` is thrown; the render stops. |
| Bad expression, unknown filter or tag, missing include, provider error | A warning is recorded; the node renders as Jinjava would (usually nothing). |
| Fatal-to-expression errors (e.g. `strtotime` without a zone) | The filter throws `ExpressionAbort`; the whole node renders nothing, plus a warning. |
| Unexpected exceptions in a filter or test (a `RangeError`, a stack overflow on cyclic data) | `RenderContext.callFilter`/`callTest` turn them into an `ExpressionAbort`, so they behave like the row above. |
| A character the lexer can't read | It becomes an error token. The parser reports it when it reaches it, so only that expression fails. |
| Page-fatal errors (`{% set a, b = [1] %}`, `{% ifchanged %}`) | The parser records them in `TemplateAST.fatal`. Rendering any template that has them gives an empty page plus a warning, as HubSpot serves an empty page. A few are found only when a tag runs, such as `{% break %}` outside a loop. |
| `strict: true` | The first warning becomes a thrown `TemplateError`. |

## The HubL layer

`src/hubl/` registers HubSpot's functions and variables on an `Environment`.
Providers return plain data; the HubL layer presents it the way HubSpot does
(`src/hubl/hubdb.ts`: BOOLEAN as `1`/`0`, option objects, `none` for empty
cells, an empty row for a missing id). So a provider never needs to know about
HubL's quirks.

## Data providers

The engine has no I/O except reading templates. HubL functions that need
HubSpot data call a **provider** defined in `src/providers/types.ts`:

```ts
interface Providers {
  hubdb?: HubDbProvider;
  crm?: CrmProvider;
  content?: ContentProvider; // pages and files from "content pull"
  blog?: BlogProvider;       // blogs, posts, authors, tags (src/hubl/blog.ts)
}
```

This keeps templates deterministic and testable, and makes backends easy to
swap:

| Backend | Use |
|---|---|
| `SqliteHubDb` | Local development. Persistent, fast and inspectable. |
| An in-memory `SqliteHubDb(':memory:')` or a custom object | Unit tests. |
| `SqliteCrm` | CRM records, associations and property definitions, in the same file. |
| `SqliteContent`, `SqliteBlog` | Pulled pages and files, and blogs with their posts, authors and tags, in the same file. |
| `pullTable`, `fetchCrm`, `fetchContent`, `fetchBlog` / import helpers | Copy real data from HubSpot into SQLite. |

Menus aren't a provider: they come from the site config.

Providers are **synchronous** (node:sqlite is synchronous), so rendering stays
synchronous and simple. Network access (`pullTable`) happens only in the CLI or
in setup code, never during a render.

### The HubDB query compiler

`hubdb-query.ts` has two steps:

1. `parseHubDbQuery(string)` → `{ filters, orderBy, limit, offset }`. This is pure
   and easy to test.
2. `buildSql(table, parsed, foreignRow?)` → `{ sql, params }`. Column names are
   checked against the table schema before they are quoted, and every value is a
   bound parameter. `foreignRow(tableId, rowId)` says whether a foreign row
   exists: `SqliteHubDb` passes it, because HubSpot returns no rows for a filter
   that names one that doesn't.

A filter HubSpot answers with no rows (an unknown option, `in` on a text
column) throws `HubDbQueryError`, which the HubL function turns into a warning
and an empty list.

Structured column types (SELECT, MULTISELECT, IMAGE, LOCATION, FOREIGN_ID) are
stored as JSON and queried with SQLite's `json_extract` and `json_each`.
`geo_distance` is compiled to `hubdb_geo_distance`, a SQLite function that
`SqliteHubDb` registers when it opens the file.

### CRM queries

CRM records are stored as JSON, one row per record. `crm-query.ts` parses a
query and applies it in memory, since local CRM data is small and HubSpot's CRM
search rules (word matching, ignored filters) are easier to follow in code than
in SQL. SQL is used only to store and load records, with bound parameters.

## Server and planned pieces

- `src/server` (`hublocal serve`, see [CLI](cli.md#hublocal-serve)) maps URLs
  to templates, serves theme assets, reloads on changes and shows warnings in
  the page. Routes with `hubdbTable` serve HubDB dynamic pages (`src/hubl/dynamic-pages.ts`),
  routes with `blog` serve blog listings and posts (`src/hubl/blog.ts`), and
  `--pages` serves pulled pages (`src/hubl/page.ts`).
- Planned: local stand-ins for forms and CTAs, which show a placeholder today
  ([#38](https://github.com/BigOrangeLab/HubLocal/issues/38)).

See [PLAN.md](../PLAN.md).
