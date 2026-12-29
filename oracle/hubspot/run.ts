// SPDX-License-Identifier: GPL-3.0-or-later
//
// Renders conformance cases on a real HubSpot portal and records the output in
// oracle/hubspot-results.json, for `npm run oracle:hubspot`.
//
//   node oracle/hubspot/run.ts --account <name-or-id> [--only a,b] [--hublet na1] [--skip-upload]
//
// Needs the HubSpot CLI (`hs`) authenticated for that account. Use a test
// portal: the script uploads one page template per case into the folder named
// in oracle/hubspot/portal.json. Set that file's locale and currency to the
// portal's, since HubSpot formats numbers and dates with them. The HubDB cases
// need the tables in oracle/hubspot/hubdb-setup/ (see oracle/hubspot/README.md).
//
// How it works (the same flow HubSpot's local dev server uses for previews):
//   1. Each case becomes a page template, uploaded with `hs cms upload`.
//   2. GET /designmanager/v1/templates/by-path/<path> gives a previewKey.
//   3. POST /url-signer-rest/v1/signing signs the template-preview URL.
//   4. Fetching the signed URL returns the rendered template.
// Only this tool talks to HubSpot; the engine never does.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, cpSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const run = promisify(execFile);
const dir = dirname(fileURLToPath(import.meta.url));
const oracleDir = join(dir, '..');

/**
 * `dir` puts the case template in a folder under cases/ (such as
 * _fx/hl_theme/templates, inside a theme). `templateType` uploads it as
 * another kind of template (such as "email"); the default is "page".
 */
type Case = { name: string; template: string; context: Record<string, unknown>; dir?: string; templateType?: string };
type Result = { name: string; output: string | null; blankPage?: boolean; error?: string };

const { values: opts } = parseArgs({
  options: {
    account: { type: 'string', short: 'a' },
    hublet: { type: 'string' },
    only: { type: 'string' },
    concurrency: { type: 'string', default: '4' },
    'skip-upload': { type: 'boolean', default: false },
  },
});

if (!opts.account) {
  console.error('Pass --account <name-or-id>. Use a test portal: this uploads templates to it.');
  process.exit(2);
}
const account = opts.account;
const concurrency = Number(opts.concurrency);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) {
  console.error(`--concurrency must be a whole number from 1 to 32, got "${opts.concurrency}"`);
  process.exit(2);
}
const portal = JSON.parse(readFileSync(join(dir, 'portal.json'), 'utf8')) as { folder: string };
const folder = portal.folder;

function loadCases(): Case[] {
  const files = ['cases.json', 'hubspot-cases.json'].map((f) => join(oracleDir, f)).filter(existsSync);
  const all: Case[] = files.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
  const only = opts.only ? new Set(opts.only.split(',')) : null;
  return only ? all.filter((c) => only.has(c.name)) : all;
}

/** A JSON value as a HubL literal. */
function hubl(v: unknown): string {
  if (v === null || v === undefined) return 'none';
  if (typeof v === 'string') return `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `[${v.map(hubl).join(', ')}]`;
  return `{${Object.entries(v as object).map(([k, x]) => `${hubl(k)}: ${hubl(x)}`).join(', ')}}`;
}

/** Template paths can't contain every character a case name might. */
const fileName = (name: string) => `${name.replace(/[^A-Za-z0-9_-]/g, '_')}.html`;
/** A case's path under cases/. */
const casePath = (c: Case) => (c.dir ? `${c.dir.replace(/^\/+|\/+$/g, '')}/` : '') + fileName(c.name);

function probe(c: Case): string {
  // {{FOLDER}} in a template is the portal folder holding the cases, for absolute include paths.
  const template = c.template.replaceAll('{{FOLDER}}', `${folder}/cases`);
  const sets = Object.entries(c.context).map(([k, v]) => `{% set ${k} = ${hubl(v)} %}`).join('');
  return [
    '<!--',
    `  templateType: ${c.templateType ?? 'page'}`,
    '  isAvailableForNewContent: false',
    `  label: hublocal ${c.name}`,
    '-->',
    `@@CASE@@${sets}${template}@@END@@`,
  ].join('\n');
}

async function hsApi(path: string, data?: unknown): Promise<any> {
  const args = ['api', path, '-a', account, '--json'];
  if (data !== undefined) args.push('--data', JSON.stringify(data));
  try {
    const { stdout } = await run('hs', args, { maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(stdout.slice(stdout.indexOf('{')));
  } catch (e) {
    // Report hs's own message, not the command line (which holds preview keys).
    const err = e as { stderr?: string; stdout?: string; message: string };
    const msg = (err.stderr || err.stdout || '').trim().split('\n').filter(Boolean).pop();
    throw new Error(`${path.split('?')[0]}: ${msg ?? 'hs api failed'}`);
  }
}

/** The hublet (na1, na2, eu1, ...) the portal is hosted on. */
async function getHublet(): Promise<string> {
  if (opts.hublet) return opts.hublet;
  const info = await hsApi('/account-info/v3/details');
  return info.dataHostingLocation ?? 'na1';
}

async function render(c: Case, hublet: string): Promise<Result> {
  const path = `${folder}/cases/${casePath(c)}`;
  try {
    const tpl = await hsApi(`/designmanager/v1/templates/by-path/${encodeURI(path)}`);
    const portal = tpl.portalId;
    const unsigned = `https://${portal}.hubspotpreview-${hublet}.com/_hcms/preview/template/multi?` + new URLSearchParams({
      template_file_path: path, hs_preview_key: tpl.previewKey, hsCacheBuster: String(Date.now()), portalId: String(portal),
    });
    const { signedUrl } = await hsApi('/url-signer-rest/v1/signing', { unsignedUrl: unsigned, httpMethod: 'GET' });
    const res = await fetch(signedUrl, { headers: { Accept: 'text/html', Referer: 'https://api.hubspot.com' }, signal: AbortSignal.timeout(30_000) });
    const body = await res.text();
    // A template-fatal error makes HubSpot serve an empty page (still HTTP 200).
    if (res.ok && body.trim() === '') return { name: c.name, output: '', blankPage: true };
    const m = /@@CASE@@([\s\S]*?)@@END@@/.exec(body);
    if (!m) {
      const text = body.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      return { name: c.name, output: null, error: `HTTP ${res.status}; no case markers. Page: ${text.slice(0, 300)}` };
    }
    return { name: c.name, output: m[1] };
  } catch (e) {
    return { name: c.name, output: null, error: (e as Error).message.split('\n')[0] };
  }
}

async function main() {
  const cases = loadCases();
  const hublet = await getHublet();
  if (!opts['skip-upload']) {
    const tmp = mkdtempSync(join(tmpdir(), 'hublocal-hs-'));
    try {
      // Partials that include cases use, uploaded to cases/_fx/.
      cpSync(join(dir, 'fixtures'), join(tmp, '_fx'), { recursive: true });
      for (const c of cases) {
        mkdirSync(dirname(join(tmp, casePath(c))), { recursive: true });
        writeFileSync(join(tmp, casePath(c)), probe(c));
      }
      console.error(`Uploading ${cases.length} templates to ${folder}/cases on ${account}...`);
      await run('hs', ['cms', 'upload', tmp, `${folder}/cases`, '-a', account], { maxBuffer: 64 * 1024 * 1024 });
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
  const results: Result[] = new Array(cases.length);
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const i = next++;
      results[i] = await render(cases[i], hublet);
      process.stderr.write(results[i].output === null ? 'x' : '.');
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  process.stderr.write('\n');

  const outPath = join(oracleDir, 'hubspot-results.json');
  // --only updates entries in place, so a partial run doesn't discard the rest.
  const prev: Result[] = opts.only && existsSync(outPath) ? JSON.parse(readFileSync(outPath, 'utf8')) : [];
  const merged = new Map(prev.map((r) => [r.name, r]));
  for (const r of results) merged.set(r.name, r);
  writeFileSync(outPath, JSON.stringify([...merged.values()], null, 1) + '\n');
  const failed = results.filter((r) => r.output === null);
  for (const f of failed) console.error(`  ${f.name}: ${f.error}`);
  console.error(`Rendered ${results.length - failed.length}/${results.length} cases; wrote ${outPath}`);
}

await main();
