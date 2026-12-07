// SPDX-License-Identifier: GPL-3.0-or-later
//
// The development server (src/server/index.ts).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDevServer, resolveRoute, checkRoutes, listTemplates, type DevServer } from '../src/server/index.ts';

const dir = mkdtempSync(join(tmpdir(), 'hublocal-serve-'));
const write = (p: string, s: string) => { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), s); };
write('templates/home.html', '<html><body><h1>Home {{ request.path }}</h1></body></html>');
write('templates/about.html', '<p>About {{ who }} {{ request.query_dict.x }} {{ content.slug }}</p>');
write('templates/warn.html', '<body>{{ "x"|nosuchfilter }}</body>');
write('templates/broken.html', '{% if %}');
write('templates/assets.html', '<link href="{{ get_asset_url("../css/main.css") }}">');
write('css/main.css', 'body { color: red }');
write('blog/index.html', 'Blog index');
write('mod.module/module.html', 'module');
write('templates/routed.html', 'Routed {{ who }} {{ extra }}');
write('theme/theme.json', '{"label": "T"}');
write('theme/fields.json', '[{"name": "max_width", "type": "number", "default": 1200}]');
write('theme/css/main.css', "{% include './reset.css' %}\n.w { max-width: {{ theme.max_width }}px; color: {{ who }}; }");
write('theme/css/reset.css', 'body { margin: 0; }');
write('theme/css/broken.css', '{% if %}*/\n.x { color: red; }');
write('theme/js/app.js', "{% include './part.js' %}\nconst w = {{ theme.max_width }}, msg = 'Go to slide {{index}}';");
write('theme/js/part.js', 'const who = "{{ who }}";');
write('theme/m.module/module.css', '.m { width: {{ theme.max_width }}px; }');
write('theme/m.module/module.js', 'const m = "{{ theme.max_width }}";');
write('theme/node_modules/lib/lib.css', '.lib { content: "{{ raw }}"; }');

let dev: DevServer;
let base: string;

function get(path: string): Promise<{ status: number; type: string; body: string }> {
  return new Promise((done, fail) => {
    // A raw path, so "../" reaches the server as written.
    const req = request(`${base}${path}`, { method: 'GET' }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => done({ status: res.statusCode ?? 0, type: String(res.headers['content-type'] ?? ''), body }));
    });
    req.on('error', fail);
    req.end();
  });
}

before(async () => {
  dev = createDevServer({
    root: dir,
    routes: { '/r': { template: 'templates/routed.html', context: { extra: 'E' } }, '/plain': 'templates/about.html' },
    context: () => ({ who: 'World' }),
    reload: true,
  });
  await new Promise<void>((done) => dev.server.listen(0, '127.0.0.1', () => done()));
  base = `http://127.0.0.1:${(dev.server.address() as AddressInfo).port}`;
});
after(async () => {
  await dev.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('serve', () => {
  test('"/" renders templates/home.html, with request following the URL and the reload script before </body>', async () => {
    const r = await get('/');
    assert.equal(r.status, 200);
    assert.match(r.type, /text\/html/);
    assert.match(r.body, /<h1>Home \/<\/h1><script>.*EventSource\("\/__hublocal\/events"\).*<\/script><\/body>/);
  });
  test('paths map to templates, with the query in request', async () => {
    const r = await get('/about/?x=1');
    assert.match(r.body, /<p>About World 1 about<\/p>/);
    assert.equal((await get('/blog')).body.startsWith('Blog index'), true);
    assert.match((await get('/templates/about.html')).body, /About World/);
  });
  test('routes, with their own context', async () => {
    assert.match((await get('/r')).body, /^Routed World E/);
    assert.match((await get('/plain')).body, /About World/);
  });
  test('theme files are served as they are, so get_asset_url paths load', async () => {
    const page = await get('/templates/assets.html');
    assert.match(page.body, /href="\/css\/main\.css"/);
    const css = await get('/css/main.css');
    assert.equal(css.status, 200);
    assert.match(css.type, /text\/css/);
    assert.equal(css.body, 'body { color: red }');
  });
  test('stylesheets render through HubL, with the theme and context a page gets (#92)', async () => {
    const css = await get('/theme/css/main.css');
    assert.equal(css.status, 200);
    assert.match(css.type, /text\/css/);
    assert.equal(css.body, 'body { margin: 0; }\n.w { max-width: 1200px; color: World; }');
    assert.doesNotMatch(css.body, /EventSource|hublocal-overlay/);
  });
  test('a stylesheet with a template error is a 500 with the message in a CSS comment', async () => {
    const css = await get('/theme/css/broken.css');
    assert.equal(css.status, 500);
    assert.match(css.type, /text\/css/);
    assert.match(css.body, /^\/\* HubLocal: template error in theme\/css\/broken\.css: .* \*\/\n$/s);
    assert.equal(css.body.match(/\*\//g)?.length, 1);
  });
  // A published page's theme JavaScript had a library's "{{index}}" placeholders rendered away.
  test('JavaScript renders through HubL too', async () => {
    const js = await get('/theme/js/app.js');
    assert.equal(js.status, 200);
    assert.match(js.type, /text\/javascript/);
    assert.equal(js.body, "const who = \"World\";\nconst w = 1200, msg = 'Go to slide ';");
  });
  test('a module\'s own module.css and module.js, and node_modules, are served as they are', async () => {
    assert.equal((await get('/theme/m.module/module.css')).body, '.m { width: {{ theme.max_width }}px; }');
    assert.equal((await get('/theme/m.module/module.js')).body, 'const m = "{{ theme.max_width }}";');
    assert.equal((await get('/theme/node_modules/lib/lib.css')).body, '.lib { content: "{{ raw }}"; }');
  });
  test('warnings show in an overlay; syntax errors get an error page', async () => {
    const w = await get('/warn');
    assert.equal(w.status, 200);
    assert.match(w.body, /id="hublocal-overlay".*1 warning.*nosuchfilter/s);
    const e = await get('/broken');
    assert.equal(e.status, 500);
    assert.match(e.body, /Template error/);
    assert.match(e.body, /EventSource/);
  });
  test('paths outside the root are never served', async () => {
    for (const p of ['/../package.json', '/%2e%2e/%2e%2e/package.json', '/..%2f..%2fetc%2fpasswd', '/__hublocal/render/../../x.html', '/__hublocal/render/%2e%2e/x.html']) {
      assert.equal((await get(p)).status, 404, p);
    }
  });
  test('unknown paths list the templates', async () => {
    const r = await get('/nothing-here');
    assert.equal(r.status, 404);
    assert.match(r.body, /templates\/about\.html/);
    assert.doesNotMatch(r.body, /module\.html/);
    assert.match((await get('/__hublocal')).body, /href="\/__hublocal\/render\/templates\/home\.html"/);
  });
  test('notify() sends a reload event', async () => {
    const got = await new Promise<string>((done, fail) => {
      const req = request(`${base}/__hublocal/events`, (res) => {
        res.setEncoding('utf8');
        let buf = '';
        res.on('data', (c) => {
          buf += c;
          if (buf.includes(': connected')) dev.notify();
          if (buf.includes('data: reload')) { req.destroy(); done(buf); }
        });
      });
      req.on('error', (e) => { if (!/aborted|socket hang up/.test(String(e))) fail(e); });
      req.end();
    });
    assert.match(got, /data: reload/);
  });
  test('only GET and HEAD', async () => {
    const status = await new Promise<number>((done) => {
      const req = request(`${base}/`, { method: 'POST' }, (res) => { res.resume(); done(res.statusCode ?? 0); });
      req.end();
    });
    assert.equal(status, 405);
  });
});

test('resolveRoute and listTemplates', () => {
  assert.equal(resolveRoute(dir, '/'), 'templates/home.html');
  assert.equal(resolveRoute(dir, '/about'), 'templates/about.html');
  assert.equal(resolveRoute(dir, '/blog/'), 'blog/index.html');
  assert.equal(resolveRoute(dir, '/nope'), null);
  assert.equal(resolveRoute(dir, '/../x'), null);
  assert.ok(listTemplates(dir).includes('templates/home.html'));
  assert.ok(!listTemplates(dir).some((t) => t.includes('.module/')));
});

test('checkRoutes', () => {
  assert.deepEqual(checkRoutes({ '/': 'templates/home.html' }), { '/': 'templates/home.html' });
  assert.throws(() => checkRoutes([]), /JSON object/);
  assert.throws(() => checkRoutes({ about: 'x.html' }), /starting with "\/"/);
  assert.throws(() => checkRoutes({ '/a': 1 }), /should name a template/);
  assert.throws(() => checkRoutes({ '/a': { template: 'x.html', context: [] } }), /"context" should be an object/);
});

test('hublocal serve: listens, prints its URL and renders with --site', async () => {
  const { spawn } = await import('node:child_process');
  const cli = join(import.meta.dirname, '..', 'src', 'cli', 'index.ts');
  write('site.json', JSON.stringify({ domain: 'www.example.com', siteSettings: { companyName: 'Acme' } }));
  write('templates/site.html', '{{ request.domain }} {{ site_settings.company_name }} {{ request.path }}');
  const child = spawn(process.execPath, [cli, 'serve', '--root', dir, '--port', '0', '--site', join(dir, 'site.json'), '--no-reload'], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const url = await new Promise<string>((done, fail) => {
      let out = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (c) => { out += c; const m = /at (http:\/\/\S+?)\/ /.exec(out); if (m) done(m[1]); });
      child.on('exit', (code) => fail(new Error(`serve exited with ${code}`)));
    });
    const body = await (await fetch(`${url}/site`)).text();
    assert.equal(body, 'www.example.com Acme /site');
    // --site is read again on each request.
    write('site.json', JSON.stringify({ domain: 'www.example.org', siteSettings: { companyName: 'Acme 2' } }));
    assert.equal(await (await fetch(`${url}/site`)).text(), 'www.example.org Acme 2 /site');
  } finally {
    child.kill();
  }
});

describe('serve: what it refuses', () => {
  const d2 = mkdtempSync(join(tmpdir(), 'hublocal-serve2-'));
  const out = mkdtempSync(join(tmpdir(), 'hublocal-outside-'));
  const w2 = (p: string, s: string) => { mkdirSync(join(d2, p, '..'), { recursive: true }); writeFileSync(join(d2, p), s); };
  let dev2: DevServer;
  let base2: string;
  let routes: Record<string, string> = { '/about/': 'templates/raw.html' };
  const req2 = (path: string, opts: { method?: string; host?: string } = {}): Promise<{ status: number; body: string }> =>
    new Promise((done, fail) => {
      const r = request(`${base2}${path}`, { method: opts.method ?? 'GET', headers: opts.host ? { host: opts.host } : {} }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; });
        res.on('end', () => done({ status: res.statusCode ?? 0, body }));
      });
      r.on('error', fail);
      r.end();
    });
  before(async () => {
    w2('.env', 'SECRET=1');
    w2('.git/config', '[core]');
    w2('hublocal.sqlite', 'db');
    w2('private.json', '{}');
    w2('templates/about.html', 'template');
    w2('templates/raw.html', 'routed raw');
    w2('about', 'raw file');
    w2('noperm.css', 'x');
    chmodSync(join(d2, 'noperm.css'), 0);
    writeFileSync(join(out, 'secret.txt'), 'outside');
    symlinkSync(out, join(d2, 'link'));
    symlinkSync(join(d2, 'hublocal.sqlite'), join(d2, 'data'));
    symlinkSync(join(d2, 'private.json'), join(d2, 'alias.txt'));
    dev2 = createDevServer({ root: d2, routes: () => routes, reload: false, privateFiles: [join(d2, 'private.json')] });
    await new Promise<void>((done) => dev2.server.listen(0, '127.0.0.1', () => done()));
    base2 = `http://127.0.0.1:${(dev2.server.address() as AddressInfo).port}`;
  });
  after(async () => {
    await dev2.close();
    rmSync(d2, { recursive: true, force: true });
    rmSync(out, { recursive: true, force: true });
  });
  test('dotfiles, databases and private files', async () => {
    const caseless = existsSync(join(d2, 'PRIVATE.JSON'));
    for (const p of ['/.env', '/.git/config', '/__hublocal/render/.env', '/hublocal.sqlite', '/private.json', '/data', '/alias.txt',
      '/__hublocal/render/private.json', '/__hublocal/render/hublocal.sqlite', ...(caseless ? ['/PRIVATE.JSON', '/Private.json'] : [])]) {
      assert.equal((await req2(p)).status, 404, p);
    }
  });
  test('symlinks that lead outside the root', async () => {
    assert.equal((await req2('/link/secret.txt')).status, 404);
  });
  test('host names other than localhost and IP addresses (DNS rebinding)', async () => {
    assert.equal((await req2('/templates/about.html', { host: 'evil.example' })).status, 403);
    assert.equal((await req2('/templates/about.html', { host: 'localhost:1234' })).status, 200);
    assert.equal((await req2('/templates/about.html', { host: '[::1]:1234' })).status, 200);
  });
  test('an unreadable file is an error page, not a crash', { skip: process.getuid?.() === 0 }, async () => {
    assert.equal((await req2('/noperm.css')).status, 500);
    assert.equal((await req2('/templates/about.html')).status, 200);
  });
  test('templates come before raw files; routes are read on each request and ignore a trailing slash', async () => {
    assert.equal((await req2('/about')).body, 'routed raw');
    routes = {};
    assert.equal((await req2('/about')).body, 'template');
  });
  test('HEAD on the event stream ends', async () => {
    assert.equal((await req2('/__hublocal/events', { method: 'HEAD' })).status, 200);
  });
});

test('serve reloads after an outside file is replaced by a rename', async () => {
  const d3 = mkdtempSync(join(tmpdir(), 'hublocal-serve3-'));
  const outside = mkdtempSync(join(tmpdir(), 'hublocal-watch-'));
  const f = join(outside, 'site.json');
  writeFileSync(f, '{}');
  const dev3 = createDevServer({ root: d3, watchFiles: [f] });
  await new Promise<void>((done) => dev3.server.listen(0, '127.0.0.1', () => done()));
  const port = (dev3.server.address() as AddressInfo).port;
  let count = 0;
  const until = async (ok: () => boolean, ms: number): Promise<void> => {
    const end = Date.now() + ms;
    while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  };
  let connected = false;
  const stream = request(`http://127.0.0.1:${port}/__hublocal/events`, (res) => {
    res.setEncoding('utf8');
    res.on('data', (c: string) => { if (c.includes(': connected')) connected = true; count += (c.match(/data: reload/g) ?? []).length; });
  });
  stream.on('error', () => {});
  stream.end();
  try {
    await until(() => connected, 5000);
    for (let i = 0; i < 2; i++) {
      const before = count;
      writeFileSync(join(outside, 'tmp'), `{"n":${i}}`);
      renameSync(join(outside, 'tmp'), f);
      await until(() => count > before, 5000);
      assert.ok(count > before, `save ${i + 1} gave no reload`);
      // Let this burst's debounce settle before the next save.
      await new Promise((r) => setTimeout(r, 100));
    }
  } finally {
    stream.destroy();
    await dev3.close();
    rmSync(d3, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test('checkRoutes drops trailing slashes from paths', () => {
  assert.deepEqual(checkRoutes({ '/about/': 'a.html', '/': 'h.html' }), { '/about': 'a.html', '/': 'h.html' });
});
