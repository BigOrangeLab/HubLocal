// SPDX-License-Identifier: GPL-3.0-or-later
//
// Checks HubDB dynamic pages against a PUBLISHED page on a test portal (#36):
// fetches each URL, takes the part of the page between <!--hl--> and
// <!--/hl--> (fixtures/hl_dynamic.html prints the dynamic page variables
// there), renders the same template locally from the hubdb/ snapshots, and
// compares. Pages are fetched like any visitor would; nothing is sent but
// the request.
//
//   node oracle/hubspot/dynamic-check.ts --base https://<test domain>/hl-dyn [--paths ",first,first/child"] [--write]
//
// --write records what the portal printed in dynamic-results.json, with the
// page's origin replaced by https://example.com. Without it, it compares
// HubLocal with the live pages (and with dynamic-results.json when the site
// is gone, using --offline).
//
// Setting up the page (once): upload fixtures/hl_dynamic.html (run.ts uploads
// fixtures/ to <folder>/cases/_fx/), create a website page from it, and in the
// page's settings choose the hublocal_conf table as its dynamic data source,
// and give it the name, HTML title and meta description in PAGE below.
// Publish it at /hl-dyn. The template is noindex; unpublish the page after a run.
// The tables' snapshots show the settings child pages and meta tags need:
// child tables turned on, the "first" row's child table, and dynamicMetaTags.

import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHublEnvironment, MemoryLoader, SqliteHubDb, importJson } from '../../src/index.ts';
import { pageSiteConfig } from '../../src/hubl/page.ts';

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: {
  base: { type: 'string' },
  paths: { type: 'string', default: ',first,second,third,first/red,first/blue' },
  write: { type: 'boolean', default: false },
  offline: { type: 'boolean', default: false },
} });
const resultsFile = join(here, 'dynamic-results.json');
const recorded: Record<string, string> = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')) : {};
if (!values.offline && !values.base) throw new Error('pass --base https://<test domain>/<page path>, or --offline to compare with dynamic-results.json');

const portal = JSON.parse(readFileSync(join(here, 'portal.json'), 'utf8')) as { locale?: string; currency?: string; timeZone?: string };
const template = readFileSync(join(here, 'fixtures', 'hl_dynamic.html'), 'utf8');
const hubdb = new SqliteHubDb(':memory:');
importJson(hubdb, readdirSync(join(here, 'hubdb')).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(here, 'hubdb', f), 'utf8'))));
const table = 'hublocal_conf';
// The page's own settings, which the check template prints too: set them when making the page.
const PAGE = {
  name: 'hublocal dyn check (temporary) & x', htmlTitle: 'hublocal dyn & "check"', metaDescription: "temporary test page & 'more' <i>x</i>",
  featuredImage: 'https://example.com/page.png?a=1&b=2', featuredImageAltText: 'Page & "alt"', subcategory: 'site_page',
};

const section = (html: string) => {
  const m = /<!--hl-->([\s\S]*?)<!--\/hl-->/.exec(html);
  return m ? m[1].trim() : null;
};

// The page's path is kept with the results (under "/prefix"), so --offline
// renders with the same request.path as the recording.
const PREFIX_KEY = '/prefix';
const origin = values.base ? new URL(values.base).origin : 'https://example.com';
const prefix = values.base ? new URL(values.base).pathname.replace(/\/+$/, '') : recorded[PREFIX_KEY] ?? '/hl-dyn';
let failed = 0;
let fetched = 0;
// Recordings made under another page path print another request.path, so they're dropped.
const out: Record<string, string> = { ...(recorded[PREFIX_KEY] === undefined || recorded[PREFIX_KEY] === prefix ? recorded : {}), [PREFIX_KEY]: prefix };
const paths = values.paths.split(',').map((p) => p.trim().replace(/^\/+|\/+$/g, ''));
for (const path of paths) {
  const urlPath = `${prefix}${path ? `/${path}` : ''}`;
  let theirs: string | null = null;
  let note = '';
  if (values.offline) {
    theirs = recorded[path] ?? null;
    if (theirs === null) note = 'not recorded in dynamic-results.json';
  } else {
    try {
      const res = await fetch(`${origin}${urlPath}`);
      if (!res.ok) note = `HTTP ${res.status}`;
      else {
        theirs = section(await res.text());
        if (theirs === null) note = 'no <!--hl--> section on the page; is it built from the HubLocal dynamic page check template?';
        // Replace the origin the page was served from, which may differ after a redirect.
        else for (const o of new Set([origin, new URL(res.url || origin).origin])) theirs = theirs.split(o).join('https://example.com');
      }
    } catch (e) {
      note = `fetch failed: ${(e as Error).message}`;
    }
  }
  if (values.write && theirs !== null) { out[path] = theirs; fetched++; }
  const env = createHublEnvironment({ loader: new MemoryLoader({ 't.html': template }), providers: { hubdb }, normalizeHtml: true, locale: portal.locale, currency: portal.currency, timeZone: portal.timeZone,
    site: pageSiteConfig(PAGE, { domain: 'example.com', dynamicPage: { table, path }, request: { path: urlPath } }) });
  const r = env.getTemplate('t.html').renderWithDetails({});
  const ours = section(r.output);
  const ok = theirs !== null && theirs === ours;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : theirs === null ? 'SKIP' : 'DIFF'} /${path}${note ? ` (${note})` : ''}`);
  if (!ok) console.log(`  HubSpot:  ${theirs === null ? '(none)' : JSON.stringify(theirs)}\n  HubLocal: ${JSON.stringify(ours)}`);
  for (const w of r.warnings) console.log(`  warning: ${w.message}`);
}
if (values.write && !fetched) console.log('nothing was recorded, so dynamic-results.json is left as it was');
else if (values.write) { writeFileSync(resultsFile, JSON.stringify(out, null, 1) + '\n'); console.log(`wrote ${resultsFile}`); }
process.exitCode = failed ? 1 : 0;
