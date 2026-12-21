# Library API

Everything is exported from the package root:

```ts
import {
  createHublEnvironment, Environment, Template,
  FileSystemLoader, MemoryLoader,
  SqliteHubDb, importJson, importCsv, pullTable, pullAllTables, hsCliApi,
  SqliteCrm, importCrmJson, fetchCrm,
  SqliteContent, importContentJson, fetchContent,
  SqliteBlog, importBlogJson, fetchBlog,
  TemplateError, TemplateSyntaxError, TemplateNotFoundError,
} from 'hublocal';
```

See [Getting started](getting-started.md#install) for installing from a linked
clone.

## Creating an environment

An **environment** holds the configuration: filters, tests, globals, tags, the
template loader and the data providers. Create one per theme and reuse it, since
parsed templates are cached on it.

```ts
const env = createHublEnvironment({
  root: './my-theme',                         // builds a FileSystemLoader
  providers: { hubdb: new SqliteHubDb('hublocal.sqlite') },
});
```

`createHublEnvironment(options)` returns a core `Environment` with the HubL
functions registered. Options:

| Option | Type | Default | Description |
|---|---|---|---|
| `root` | `string` | none | Theme root; shorthand for `loader: new FileSystemLoader(root)`. |
| `loader` | `Loader` | none | Custom template loader. Takes precedence over `root`. |
| `providers` | `{ hubdb?: HubDbProvider, crm?: CrmProvider, content?: ContentProvider, blog?: BlogProvider }` | `{}` | Data sources for HubL functions. `new SqliteCrm('hublocal.sqlite')` gives CRM records (see [CRM objects](crm.md)); `new SqliteContent('hublocal.sqlite')` gives pages and files (see [Content lookups](content.md)); `new SqliteBlog('hublocal.sqlite')` gives blog posts (see [Blogs](blog.md)). |
| `timeZone` | `string` | `'UTC'` | The portal's time zone. CRM dates are shown in it, and `local_dt` and `year` use it. |
| `site` | `SiteConfig` | `{}` | Site and page values for `content`, `request`, `page_meta`, `hub_id` and the rest; see [Site and page variables](site.md). |
| `page` | `object` | none | A page pulled from HubSpot (a CMS v3 pages API record): render with the values its editor saved, and its fields as the page variables. See [Rendering a pulled page](#rendering-a-pulled-page). |
| `themeSettings` | `object` | none | Theme settings laid over the defaults in the theme's `fields.json` for `theme`; see [Theme settings](templates.md#theme-settings-theme). |
| `normalizeHtml` | `boolean` | `false` | Write the finished page out as a published HubSpot page has it (parsed as HTML and written again, as jsoup does); see [fidelity.md](fidelity.md#published-pages-are-written-out-again). Off, as in a template preview; `hublocal render` and `serve` turn it on. |
| `strict` | `boolean` | `false` | Throw a `TemplateError` on the first warning. |
| `autoescape` | `boolean` | `false` | HTML-escape every `{{ }}` output, as `{% autoescape %}` does: macro output and `\|escape` on plain text are escaped too (see [templates](templates.md)). HubSpot doesn't do this by default. |
| `trimBlocks` | `boolean` | `false` | Remove the first newline after a block tag. Jinjava's default is off. |
| `lstripBlocks` | `boolean` | `false` | Strip whitespace before a block tag on its line. |
| `maxDepth` | `number` | `50` | Maximum include, extends and macro nesting, to catch infinite recursion. |
| `locale` | `string` | `"en-US"` | The portal's language as a BCP 47 tag. Used for number and date formatting, for parsing numbers in `\|int` and `\|float`, and for the HubL `locale` variable (`en_US`). |
| `currency` | `string` | `"USD"` | The portal's currency, the default for `format_currency_value`. |

Use `new Environment(options)` for the bare engine without any HubL functions.

## Rendering

```ts
// From the loader
const tpl = env.getTemplate('templates/home.html');
const html = tpl.render({ site_name: 'Acme' });

// From a string
env.renderString('Hello {{ name }}', { name: 'Ada' });
const t = env.fromString('{{ x|upper }}', 'inline.html');   // the name appears in warnings
```

`render()` returns just the output. `renderWithDetails()` also returns warnings
and data that extensions collected:

```ts
const { output, warnings, extras } = tpl.renderWithDetails(vars);
for (const w of warnings) console.warn(`${w.template}:${w.line} ${w.message}`);
```

| Field | Type | Description |
|---|---|---|
| `output` | `string` | The rendered text. |
| `warnings` | `RenderWarning[]` | `{ message, template?, line? }` for each non-fatal problem (see [Troubleshooting](troubleshooting.md)). |
| `extras` | `Map<string, unknown>` | Data that tags and functions stored during the render, such as the CSS and JavaScript that `require_css`, `require_js` and modules collected for the page (`extras.get('assets')`: `{ list, seen }`, where each item of `list` is `{ slot, html }` and `slot` is `meta` (require_head), `css` (the template's CSS), `module-css` (modules' CSS), `head` or `footer`; the shape is internal and may change). |

### Errors

| Error | When |
|---|---|
| `TemplateSyntaxError` | A structural problem: an unclosed `{% if %}`, a bad tag head, an unterminated string. It has `.line` and `.template`. Problems inside a single expression become warnings instead, as on HubSpot. |
| `TemplateNotFoundError` | `getTemplate()` couldn't find the file. A missing `include` is only a warning. |
| `TemplateError` | Recursion deeper than `maxDepth`, or any warning when `strict` is on. |

## Template variables

Variables are plain JavaScript values:

| JS value | In HubL |
|---|---|
| `string`, `number`, `boolean`, `null` | string, number, boolean, `none` |
| arrays | lists |
| plain objects, `Map` | dicts. Attribute (`d.key`) and item (`d['key']`) access both work. |
| functions | callables. Called with `this` set to the `RenderContext`; keyword arguments arrive as a trailing `Kwargs`. |
| `Date` | datetime. Works with the date filters, and prints as `yyyy-MM-dd HH:mm:ss` (UTC). For another zone, pass a `ZonedDate`: `new ZonedDate(ms, 'Asia/Tokyo')` prints and reads its parts in Tokyo time. The zone must be a valid id (case matters); an invalid one reads its parts in UTC. |
| `SafeString` | a string that is never auto-escaped |
| `JDouble` | a float with an integral value, which prints as `2.0` (see [Fidelity](fidelity.md#numbers)) |

Numbers that come from JSON lose the int/float distinction (`2.0` becomes `2`).
Wrap them with `dbl(n)` if a template's output depends on it.

## Loaders

```ts
new FileSystemLoader('/path/to/theme')         // reads from disk, re-reads changed files
new MemoryLoader({ 'base.html': '...', 'partials/nav.html': '...' })   // for tests
```

A custom loader implements:

```ts
interface Loader {
  resolve(name: string, from?: string): { name: string; mtime?: number; load(): string } | null;
  list?(): string[];   // optional: every file's root-relative path
}
```

`from` is the canonical name of the template doing the including, so relative
paths can be resolved. Return a canonical, root-relative `name`; it is used as
the cache key and appears in warnings. `joinTemplatePath(name, from)` from
`src/core/loader.ts` implements HubSpot's path rules if you want to reuse them.
It returns a list of candidate paths (today, always one).

`list()` is optional. Without it, saved drag-and-drop modules on a pulled page
can't be found by the `module_id` in their `meta.json`, only by path.

## Extending

### Filters

```ts
env.addFilter('shout', (value, args, kwargs, ctx) => {
  const times = Number(args[0] ?? kwargs.times ?? 1);
  return String(value).toUpperCase() + '!'.repeat(times);
});
// {{ "hi"|shout(3) }}  →  HI!!!
```

Return a `SafeString` (`markSafe(html)`) for HTML output. Call `ctx.warn(msg)`
to report a problem without stopping the render.

### Tests

```ts
env.addTest('prime', (value) => isPrime(Number(value)));
// {% if n is prime %}
```

### Globals and functions

```ts
env.addGlobal('site', { name: 'Acme', year: 2026 });
env.addGlobal('today_iso', function (this: RenderContext) { return new Date().toISOString().slice(0, 10); });
```

A function global is found only when called: a bare `today_iso` is an
undefined variable, as in Jinjava. For a value that depends on the render, such
as the page being rendered, use `addLazyGlobal`. It is computed the first time
a render reads it, then reused for that render:

```ts
env.addLazyGlobal('page_name', (ctx) => ctx.page);   // ctx.page is the page template, even inside includes
```

A value that stands for one of HubSpot's Java objects can say how it prints
with the `TO_STRING` symbol, and what `|pprint` calls it with `JAVA_TYPE`
(both exported):

```ts
const node = { label: 'Home' };
Object.defineProperty(node, TO_STRING, { value: () => `PageTreeNode{label=${node.label}}` });
Object.defineProperty(node, JAVA_TYPE, { value: 'PageTreeNode' });   // |pprint: (PageTreeNode: PageTreeNode{label=Home})
```

Mark it with `JAVA_BEAN` (`value: true`) to read it as Jinjava reads a Java
bean: `node.page_title` reads `pageTitle`, and dict methods such as `keys()`
don't exist.

`TO_JSON` gives a function whose result `|tojson` writes instead of the
object's own fields.

### Tags

HubL-style tags (`{% name arg1 key=value %}`, optionally with a body closed by
`{% end_name %}` or `{% endname %}`) need no parser changes:

```ts
env.addTag('callout', {
  hasBody: true,
  render({ args, kwargs, body, ctx }) {
    const kind = String(kwargs.kind ?? 'info');
    return markSafe(`<aside class="callout callout--${kind}">${body()}</aside>`);
  },
});
// {% callout kind="warning" %}Careful!{% end_callout %}
```

`body()` renders the tag's contents in the current scope. A tag that reads its
contents as structure instead (as `dnd_area` does) gets the parsed nodes as
`nodes`, and can render any of them with `renderNodes(nodes)`. Register tags before
loading templates; `addTag` clears the template cache.

With `rawArgs: true`, the arguments aren't parsed as expressions: the tag gets
the text after its name as `raw` (`{% module %}` works this way, because
HubSpot doesn't evaluate its arguments).

`env.addFinisher((output, ctx) => output)` post-processes each page's finished
output. `standard_header_includes` uses it to fill in assets that modules
further down the page added.

`env.addTemplateTransform((ast) => ast)` changes each template's syntax tree
after it's parsed: the page template, and every template it extends,
includes or imports. `createHublEnvironment` uses it to leave out each
template's `templateType:` annotation comment. Like `addTag`, it clears the
template cache.

## Rendering a pulled page

```ts
import { createHublEnvironment, findPage, pageTemplate, pageHubDbTable, SqliteContent } from 'hublocal';

const content = new SqliteContent('hublocal.sqlite', { readOnly: true });
const found = findPage(content, '/about');   // by id, URL path, full URL or slug
if (found) {
  const env = createHublEnvironment({ root: './portal', page: found.page, providers: { content } });
  const { output } = env.getTemplate(pageTemplate(found.page)!).renderWithDetails({});
}
```

`findPage` returns `{ page, rowPath, others }`. For a path below a HubDB
dynamic page, `rowPath` is the row's path: pass `site: { dynamicPage: { table:
pageHubDbTable(found.page), path: found.rowPath } }` (without `dynamicPage`, a
dynamic page renders as its listing page). `others` are pages with the same
path that weren't picked. See
[Rendering a pulled page](content.md#rendering-a-pulled-page).

## Dev server from code

`hublocal serve` is `createDevServer` (see [CLI](cli.md#hublocal-serve) for
how URLs map to templates):

```ts
import { createDevServer, SqliteHubDb } from 'hublocal';

const dev = createDevServer({
  root: './my-theme',
  routes: { '/': 'templates/home.html' },
  env: { locale: 'en-US', providers: { hubdb: new SqliteHubDb('hublocal.sqlite', { readOnly: true }) } },
  context: { site_name: 'Acme' },
});
dev.server.listen(3000, '127.0.0.1');
// dev.notify() reloads open pages; await dev.close() stops watching and closes the server.
```

`routes` and `context` can be functions, read again on every request. Other
options: `site` (a function returning the site config for each request),
`watchFiles` (files outside `root` that reload pages when they change),
`privateFiles` (files never to serve, such as the database), `pages` (render
pulled pages at their own paths, from `env.providers.content`), `allowedHosts`
(host names to answer to besides `localhost` and IP addresses), and
`reload`/`overlay` (both default to `true`).

## HubDB from code

```ts
const db = new SqliteHubDb('hublocal.sqlite');   // or ':memory:'

db.createTable({
  name: 'events',
  label: 'Events',
  useForPages: true,
  columns: [
    { name: 'title', type: 'TEXT' },
    { name: 'starts', type: 'DATETIME' },
    { name: 'kind', type: 'SELECT', options: ['webinar', 'meetup'] },
    { name: 'venue', type: 'LOCATION' },
  ],
});

db.insertRows('events', [
  { hs_path: 'launch', hs_name: 'Launch', values: { title: 'Launch party', starts: '2026-12-10T18:00:00Z', kind: 'meetup', venue: '42.36,-71.06' } },
]);

db.getRows('events', 'kind=meetup&orderBy=starts');
db.getRowByPath('events', 'launch');
db.listTables();
db.dropTable('events');
```

Import helpers:

```ts
importJson(db, JSON.parse(fs.readFileSync('team.json', 'utf8')), { replace: true, onWarning: console.warn });
importCsv(db, fs.readFileSync('team.csv', 'utf8'), { name: 'team', types: { Department: 'SELECT' } });
await pullTable(db, 'team', { token: process.env.HUBSPOT_ACCESS_TOKEN!, replace: true });
await pullAllTables(db, { get: hsCliApi('my-portal'), replace: true });    // through the HubSpot CLI's login
```

Without `replace: true`, importing or pulling a table that's already in the
database is an error (`hublocal hubdb pull` always replaces).

Imports run in one transaction (`db.transaction(fn)`, which nests), so a bad
table or row leaves the database unchanged. `new SqliteHubDb(path, { readOnly: true })`
opens an existing file without writing to it.

See the [HubDB guide](hubdb.md) for value formats.

### Writing your own HubDB provider

Anything that implements `HubDbProvider` can back the `hubdb_*` functions. For
example, a fixture-only provider for unit tests:

```ts
interface HubDbProvider {
  getTable(idOrName: string | number): HubDbTable | null;
  getRows(idOrName: string | number, query?: string): HubDbRow[];
  getRow(idOrName: string | number, rowId: number | string): HubDbRow | null;
  getRowByPath(idOrName: string | number, path: string): HubDbRow | null;
}
```

Throw `HubDbQueryError` for problems the template author should see. The HubL
functions turn it into a warning and return no rows.
