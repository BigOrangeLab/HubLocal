// SPDX-License-Identifier: GPL-3.0-or-later
//
// Build the npm package: tsc compiles src/ to JavaScript and .d.ts files in
// dist/ (tsconfig.build.json), rewriting relative ".ts" imports to ".js".
// tsc leaves ".ts" in the .d.ts files' imports, so those are rewritten here.
// Node 24 runs src/ directly; this is only for the published package, because
// Node won't strip types inside node_modules.

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '..');
const dist = join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', join(root, 'tsconfig.build.json')], { stdio: 'inherit' });

let rewritten = 0;
for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith('.d.ts')) continue;
  const file = join(entry.parentPath, entry.name);
  const text = readFileSync(file, 'utf8');
  const out = text.replace(/(from\s+['"]|import\(\s*['"])(\.{1,2}\/[^'"]+?)\.ts(['"])/g, '$1$2.js$3');
  if (out !== text) { writeFileSync(file, out); rewritten++; }
}
// On stderr, so `npm pack --json` (which runs prepare) still prints only JSON.
console.error(`Built dist/ (${rewritten} declaration files rewritten)`);
