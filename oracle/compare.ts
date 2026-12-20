// SPDX-License-Identifier: GPL-3.0-or-later
//
// Renders the oracle cases with hublocal and compares the output against a
// reference, exiting non-zero if any case differs and isn't a known difference.
//
//   node oracle/compare.ts                    # against open-source Jinjava (oracle/run.sh)
//   node oracle/compare.ts --against hubspot  # against a real portal (oracle/hubspot/run.ts)
//   add -v to also print the known differences

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Environment, createHublEnvironment, MemoryLoader, SqliteHubDb, SqliteCrm, SqliteContent, importJson, importCrmJson, importContentJson } from '../src/index.ts';

type Case = { name: string; template: string; context: Record<string, unknown>; dir?: string; templateType?: string };
type Expected = { name: string; output: string | null; errors?: string[]; blankPage?: boolean; error?: string };

const dir = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => JSON.parse(readFileSync(p, 'utf8'));
const argv = process.argv.slice(2);
const verbose = argv.includes('-v');
const against = argv.includes('--against') ? argv[argv.indexOf('--against') + 1] : 'jinjava';
if (against !== 'jinjava' && against !== 'hubspot') {
  console.error('--against must be "jinjava" or "hubspot"');
  process.exit(2);
}

let cases: Case[] = read(join(dir, 'cases.json'));
let resultsPath = join(dir, 'jinjava-results.json');
let knownPath = join(dir, 'known-differences.json');
let env: Environment = new Environment();
let envFor = (_c: Case): Environment => env;
let templateName = (c: Case) => c.name;

if (against === 'hubspot') {
  const hs = join(dir, 'hubspot');
  // The portal's settings, and the folder the cases were uploaded to (see oracle/hubspot/run.ts).
  const { folder: portalFolder, ...config } = read(join(hs, 'portal.json')) as { locale: string; currency: string; timeZone: string; folder: string };
  const folder = `${portalFolder}/cases`;
  cases = cases.concat(read(join(dir, 'hubspot-cases.json')));
  resultsPath = join(dir, 'hubspot-results.json');
  knownPath = join(hs, 'known-differences.json');

  const files: Record<string, string> = {};
  const fx = join(hs, 'fixtures');
  for (const f of readdirSync(fx, { recursive: true, encoding: 'utf8' })) {
    if (/\.(html|json|css|js)$/.test(f)) files[`${folder}/_fx/${relative(fx, join(fx, f))}`] = readFileSync(join(fx, f), 'utf8');
  }
  const hubdb = new SqliteHubDb(':memory:');
  const hubdbDir = join(hs, 'hubdb');
  // Referenced tables first, so FOREIGN_ID columns resolve.
  const tables = readdirSync(hubdbDir).filter((f) => f.endsWith('.json')).map((f) => read(join(hubdbDir, f)));
  tables.sort((a, b) => (a.columns.some((c: { type: string }) => c.type === 'FOREIGN_ID') ? 1 : 0) - (b.columns.some((c: { type: string }) => c.type === 'FOREIGN_ID') ? 1 : 0));
  importJson(hubdb, tables);
  // CRM records the crm_* cases read (HubSpot's sample records), as `hublocal crm pull --out` writes them.
  const crm = new SqliteCrm(':memory:');
  importCrmJson(crm, read(join(hs, 'crm.json')));
  // Files the hs_file_* cases read (two test uploads), as the Files v3 API gives them.
  const content = new SqliteContent(':memory:');
  importContentJson(content, read(join(hs, 'content.json')));
  env = createHublEnvironment({ loader: new MemoryLoader(files), providers: { hubdb, crm, content }, ...config });
  // Cases uploaded as email templates (templateType: email) render as an email.
  const emailEnv = createHublEnvironment({ loader: new MemoryLoader(files), providers: { hubdb, crm, content }, ...config, site: { pageType: 'email' } });
  envFor = (c) => (c.templateType === 'email' ? emailEnv : env);
  for (const c of cases) c.template = c.template.replaceAll('{{FOLDER}}', folder);
  templateName = (c) => `${folder}/${c.dir ? `${c.dir.replace(/^\/+|\/+$/g, '')}/` : ''}${c.name.replace(/[^A-Za-z0-9_-]/g, '_')}.html`;
}

if (!existsSync(resultsPath)) {
  console.error(against === 'hubspot'
    ? 'No hubspot-results.json yet. Run oracle/hubspot/run.ts (needs a HubSpot test portal).'
    : 'No jinjava-results.json yet. Run oracle/run.sh first (needs Docker).');
  process.exit(2);
}
const expected: Expected[] = read(resultsPath);
const byName = new Map(expected.map((e) => [e.name, e]));
const known: Record<string, string> = existsSync(knownPath) ? read(knownPath) : {};

let pass = 0;
let compared = 0;
const fails: string[] = [];
const knownFails: string[] = [];

for (const c of cases) {
  const exp = byName.get(c.name);
  if (!exp || exp.output === null) continue;
  compared++;
  let actual: string;
  let warnings: string[] = [];
  try {
    const res = envFor(c).fromString(c.template, templateName(c)).renderWithDetails(structuredClone(c.context));
    actual = res.output;
    warnings = res.warnings.map((w) => w.message);
  } catch (e) {
    actual = `<<threw: ${(e as Error).message}>>`;
  }
  if (actual === exp.output) { pass++; continue; }
  const errs = exp.errors?.length ? `\n    ${against} errors: ${exp.errors.join(' | ')}` : '';
  const report = `✗ ${c.name}\n    template: ${JSON.stringify(c.template)}\n    ${against}:${' '.repeat(Math.max(1, 9 - against.length))}${JSON.stringify(exp.output)}${exp.blankPage ? ' (blank page)' : ''}${errs}\n    hublocal: ${JSON.stringify(actual)}${warnings.length ? `\n    hublocal warnings: ${warnings.join(' | ')}` : ''}`;
  if (known[c.name]) knownFails.push(report + `\n    known: ${known[c.name]}`);
  else fails.push(report);
}

if (verbose && knownFails.length) console.log(knownFails.join('\n') + '\n');
if (fails.length) console.log(fails.join('\n'));
console.log(`\n${pass}/${compared} match ${against === 'hubspot' ? 'HubSpot' : 'Jinjava'}; ${fails.length} differ; ${knownFails.length} known differences.`);
process.exit(fails.length ? 1 : 0);
