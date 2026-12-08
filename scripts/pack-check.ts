// SPDX-License-Identifier: GPL-3.0-or-later
//
// Check the package as npm would install it: pack it, install the tarball in a
// temporary project, then run the CLI, import the library, and typecheck a
// TypeScript consumer against the shipped declarations.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const root = join(import.meta.dirname, '..');
// On Windows npm is a .cmd file, which Node runs only through a shell (CVE-2024-27980).
const win = process.platform === 'win32';
const run = (cmd: string, args: string[], cwd: string) => execFileSync(cmd, args, { cwd, encoding: 'utf8', shell: win && cmd === 'npm' });

// Real path: on macOS the temp folder is under /var, a link to /private/var.
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'hublocal-pack-')));
try {
  const tarball = run('npm', ['pack', '--silent', '--pack-destination', dir], root).trim().split('\n').pop()!;
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'pack-check', private: true, type: 'module' }));
  run('npm', ['install', '--silent', '--no-audit', '--no-fund', join(dir, tarball)], dir);

  writeFileSync(join(dir, 'page.html'), '{% set n = "World" %}Hello {{ n|upper }}!');
  // The bin itself on POSIX (which checks the shebang); the file it points at on Windows, where .bin holds shims.
  const bin = join(dir, 'node_modules', '.bin', 'hublocal');
  const args = ['render', 'page.html', '--root', dir];
  const cli = win ? run(process.execPath, [join(dir, 'node_modules', 'hublocal', 'dist', 'cli', 'index.js'), ...args], dir) : run(bin, args, dir);
  assert.match(cli, /Hello WORLD!/);

  writeFileSync(join(dir, 'use.mjs'), "import { Environment } from 'hublocal';\nconsole.log(new Environment().renderString('{{ 1 + 2 }}', {}));\n");
  assert.equal(run(process.execPath, ['use.mjs'], dir).trim(), '3');

  writeFileSync(join(dir, 'use.ts'), "import { Environment, createHublEnvironment, type Providers } from 'hublocal';\nconst p: Providers = {};\nconst out: string = new Environment().renderString('{{ x }}', { x: 1 });\nvoid createHublEnvironment({ providers: p }); void out;\n");
  writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { module: 'nodenext', moduleResolution: 'nodenext', strict: true, noEmit: true, skipLibCheck: false, types: ['node'], typeRoots: [join(root, 'node_modules', '@types')] }, files: ['use.ts'] }));
  run(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-p', dir], dir);
  console.log(`pack check passed (${tarball})`);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
