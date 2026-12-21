// SPDX-License-Identifier: GPL-3.0-or-later
//
// Builds the HubLocal documentation site (GitHub Pages) from docs/*.md.
// Usage: node website/build.ts [--out <dir>]
//
// The site is flat: every page is <slug>.html next to index.html, so it works
// from a file:// URL as well as from GitHub Pages under /HubLocal/. Links
// between Markdown files become links between pages; links to other files in
// the repository go to GitHub. The build fails if an internal link or anchor
// does not resolve, so it also checks the docs.

import fs from 'node:fs';
import path from 'node:path';
import { Marked, Renderer, type Tokens } from 'marked';

const HERE = import.meta.dirname;
const REPO = path.resolve(HERE, '..');
const REPO_URL = 'https://github.com/BigOrangeLab/HubLocal';
const BRANCH = 'main';

const outArg = process.argv.indexOf('--out');
const OUT = outArg > -1 ? path.resolve(process.argv[outArg + 1]) : path.join(HERE, '_site');

interface NavPage { slug: string; label: string; source: string; blurb: string }
interface NavSection { title: string; pages: NavPage[] }

const NAV: NavSection[] = [
  {
    title: 'Start here',
    pages: [
      { slug: 'getting-started', label: 'Getting started', source: 'docs/getting-started.md', blurb: 'Install, render a first template, load HubDB data.' },
      { slug: 'cli', label: 'CLI reference', source: 'docs/cli.md', blurb: 'Every command and option.' },
      { slug: 'library-api', label: 'Library API', source: 'docs/library-api.md', blurb: 'Environments, loaders, render results, custom filters, tags and functions.' },
      { slug: 'troubleshooting', label: 'Troubleshooting', source: 'docs/troubleshooting.md', blurb: 'What each warning means, and FAQs.' },
    ],
  },
  {
    title: 'Templates',
    pages: [
      { slug: 'templates', label: 'HubL language support', source: 'docs/templates.md', blurb: 'Tags, expressions, scoping, inheritance and includes.' },
      { slug: 'filters-and-tests', label: 'Filters and tests', source: 'docs/filters-and-tests.md', blurb: 'Every filter and test, with arguments.' },
      { slug: 'hubl-coverage', label: 'HubL coverage', source: 'docs/hubl-coverage.md', blurb: "HubSpot's filters, functions and tests, and which HubLocal has." },
      { slug: 'modules', label: 'Modules', source: 'docs/modules.md', blurb: '{% module %}, {% module_block %} and fields.json defaults.' },
      { slug: 'drag-and-drop', label: 'Drag-and-drop areas', source: 'docs/drag-and-drop.md', blurb: '{% dnd_area %} and the dnd_* tags.' },
      { slug: 'email', label: 'Email templates', source: 'docs/email.md', blurb: 'Unsubscribe links, contact tokens, email wrappers.' },
    ],
  },
  {
    title: 'Data',
    pages: [
      { slug: 'hubdb', label: 'HubDB', source: 'docs/hubdb.md', blurb: 'The SQLite store, query language, column types, import and pull.' },
      { slug: 'crm', label: 'CRM objects', source: 'docs/crm.md', blurb: 'crm_object(s), crm_associations, and crm pull.' },
      { slug: 'blog', label: 'Blogs', source: 'docs/blog.md', blurb: 'blog_* functions, listing and post pages, and blog pull.' },
      { slug: 'content', label: 'Content lookups', source: 'docs/content.md', blurb: 'content_by_id, file_by_id and follow_me_links.' },
      { slug: 'site', label: 'Site and page variables', source: 'docs/site.md', blurb: 'content, request, page_meta, menus and --site.' },
    ],
  },
  {
    title: 'Under the hood',
    pages: [
      { slug: 'fidelity', label: 'Fidelity: HubL vs Jinja2', source: 'docs/fidelity.md', blurb: "How HubSpot's engine differs from Jinja2, and how we test for it." },
      { slug: 'architecture', label: 'Architecture', source: 'docs/architecture.md', blurb: 'How the engine and the data providers fit together.' },
      { slug: 'agent-skill', label: 'Agent skill', source: 'skills/hublocal/SKILL.md', blurb: 'Teach coding agents to use HubLocal.' },
    ],
  },
];

const PAGES = NAV.flatMap(s => s.pages);
const BY_SOURCE = new Map(PAGES.map(p => [p.source, p]));

// ---------- helpers ----------

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const decode = (s: string) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const stripTags = (s: string) => decode(s.replace(/<[^>]*>/g, ''));

/** GitHub's heading-anchor algorithm (github-slugger), so links written for github.com keep working. */
function makeSlugger() {
  // Same loop as github-slugger's slug(): the second "Examples" is examples-1.
  const occurrences = new Map<string, number>();
  return (text: string) => {
    const base = text.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
    let slug = base;
    while (occurrences.has(slug)) {
      const n = (occurrences.get(base) ?? 0) + 1;
      occurrences.set(base, n);
      slug = `${base}-${n}`;
    }
    occurrences.set(slug, 0);
    return slug;
  };
}

/** Light highlighting for HubL delimiters and shell prompts. Input is already escaped. */
function highlight(escaped: string, lang: string): string {
  if (lang === 'console') {
    return escaped.replace(/^(\$ )(.*)$/gm, '<span class="tok-prompt">$1</span><span class="tok-cmd">$2</span>');
  }
  if (/\{[{%#]/.test(escaped)) {
    return escaped.replace(/\{#[\s\S]*?#\}|\{%[\s\S]*?%\}|\{\{[\s\S]*?\}\}/g, m =>
      `<span class="${m[1] === '#' ? 'tok-comment' : m[1] === '%' ? 'tok-tag' : 'tok-expr'}">${m}</span>`);
  }
  return escaped;
}

interface Heading { depth: number; id: string; text: string }
interface LinkRef { from: string; page: string; hash: string; raw: string }

const errors: string[] = [];
const linkRefs: LinkRef[] = [];
const anchors = new Map<string, Set<string>>();
const searchIndex: { t: string; p: string; u: string; x: string }[] = [];

/** Rewrites a Markdown link found in `source` (a repo-relative path). */
function rewriteHref(href: string, source: string, page: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) return href;
  const [p, hash = ''] = href.split('#') as [string, string?];
  if (p === '') {
    linkRefs.push({ from: source, page, hash, raw: href });
    return href;
  }
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(source), decodeURIComponent(p)));
  const target = BY_SOURCE.get(resolved);
  if (target) {
    if (hash) linkRefs.push({ from: source, page: target.slug, hash, raw: href });
    return `${target.slug}.html${hash ? '#' + hash : ''}`;
  }
  if (resolved === 'README.md' || resolved === 'docs/README.md') return `index.html${hash ? '#' + hash : ''}`;
  const abs = path.join(REPO, resolved);
  if (resolved.startsWith('..') || !fs.existsSync(abs)) {
    errors.push(`${source}: link to missing file ${href}`);
    return href;
  }
  const kind = fs.statSync(abs).isDirectory() ? 'tree' : 'blob';
  return `${REPO_URL}/${kind}/${BRANCH}/${resolved}${hash ? '#' + hash : ''}`;
}

function renderMarkdown(md: string, source: string, page: string) {
  const headings: Heading[] = [];
  const slug = makeSlugger();
  const renderer = new Renderer();

  renderer.heading = function ({ tokens, depth }: Tokens.Heading) {
    const inner = this.parser.parseInline(tokens);
    const text = stripTags(inner);
    const id = slug(text);
    headings.push({ depth, id, text });
    if (depth === 1) return `<h1 id="${id}">${inner}</h1>\n`;
    return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-label="Link to this section">#</a>${inner}</h${depth}>\n`;
  };
  renderer.link = function (token: Tokens.Link) {
    const href = rewriteHref(token.href, source, page);
    const inner = this.parser.parseInline(token.tokens);
    const external = /^https?:/.test(href) && !href.startsWith(REPO_URL) ? ' rel="noopener"' : '';
    const title = token.title ? ` title="${esc(token.title)}"` : '';
    return `<a href="${esc(href)}"${title}${external}>${inner}</a>`;
  };
  renderer.code = function ({ text, lang }: Tokens.Code) {
    const l = (lang ?? '').trim().split(/\s+/)[0];
    const cls = l ? ` class="language-${esc(l)}"` : '';
    return `<div class="code"><pre><code${cls}>${highlight(esc(text), l)}</code></pre></div>\n`;
  };
  const baseTable = Renderer.prototype.table;
  renderer.table = function (token: Tokens.Table) {
    return `<div class="table-wrap">${baseTable.call(this, token)}</div>\n`;
  };

  const marked = new Marked({ gfm: true, renderer });
  const html = marked.parse(md, { async: false }) as string;
  // Raw HTML in the Markdown can carry ids and hrefs too.
  for (const m of html.matchAll(/\sid="([^"]+)"/g)) headings.push({ depth: 0, id: m[1], text: '' });
  return { html, headings };
}

// ---------- layout ----------

function sidebar(current: string): string {
  return NAV.map(section => `
      <div class="nav-section">
        <h2>${esc(section.title)}</h2>
        <ul>${section.pages.map(p => `
          <li><a href="${p.slug}.html"${p.slug === current ? ' aria-current="page"' : ''}>${esc(p.label)}</a></li>`).join('')}
        </ul>
      </div>`).join('');
}

function layout(o: { title: string; slug: string; body: string; toc?: string; description: string; home?: boolean }): string {
  const fullTitle = o.home ? 'HubLocal: render HubSpot HubL templates locally' : `${o.title} · HubLocal`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(o.description)}">
<meta property="og:title" content="${esc(fullTitle)}">
<meta property="og:description" content="${esc(o.description)}">
<meta name="theme-color" content="#0a1930">
<link rel="icon" type="image/png" sizes="32x32" href="assets/favicon-32x32.png">
<link rel="apple-touch-icon" href="assets/apple-touch-icon.png">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Montserrat:wght@500;600;700&family=JetBrains+Mono:wght@400;600&display=swap">
<link rel="stylesheet" href="assets/site.css">
</head>
<body class="${o.home ? 'home' : 'doc'}">
<a class="skip" href="#main">Skip to content</a>
<header class="topbar">
  <div class="topbar-inner">
    ${o.home ? '' : '<button class="menu-toggle" aria-label="Show navigation" aria-expanded="false" aria-controls="sidebar">☰</button>'}
    <a class="brand" href="index.html"><img class="brand-mark" src="assets/bol-logo.svg" alt="" width="30" height="30"><span><b>HubL</b>ocal</span></a>
    <div class="search">
      <input id="search" type="search" placeholder="Search the docs" autocomplete="off" aria-label="Search the docs">
      <ul id="search-results" role="listbox" hidden></ul>
    </div>
    <nav class="toplinks">
      <a href="getting-started.html">Docs</a>
      <a href="${REPO_URL}">GitHub</a>
    </nav>
  </div>
</header>
${o.home ? `<main id="main">${o.body}</main>` : `
<div class="shell">
  <nav id="sidebar" class="sidebar" aria-label="Documentation">${sidebar(o.slug)}
  </nav>
  <main id="main" class="content">
    <article class="prose">${o.body}</article>
  </main>
  <aside class="toc" aria-label="On this page">${o.toc ?? ''}</aside>
</div>`}
<footer class="footer">
  <div class="footer-inner">
    <a class="bol" href="https://www.bigorangelab.com/"><img src="assets/bol-logo.svg" alt="" width="44" height="44"><span>Big Orange Lab</span></a>
    <p><strong>HubLocal</strong> is free software from <a href="https://www.bigorangelab.com/">Big Orange Lab</a>, a full-service digital agency specialising in WordPress and HubSpot website design, development, branding, and UX for B2B organisations.</p>
    <p class="fineprint">Licensed under the <a href="${REPO_URL}/blob/${BRANCH}/LICENSE">GPL-3.0-or-later</a>. HubLocal is an independent project, not made or endorsed by HubSpot. “HubSpot” and “HubL” are trademarks of HubSpot, Inc.</p>
  </div>
</footer>
<script src="search-index.js"></script>
<script src="assets/site.js"></script>
</body>
</html>
`;
}

// ---------- build ----------

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, 'assets'), { recursive: true });
for (const f of fs.readdirSync(path.join(HERE, 'assets'))) {
  fs.copyFileSync(path.join(HERE, 'assets', f), path.join(OUT, 'assets', f));
}

PAGES.forEach((p, i) => {
  let md = fs.readFileSync(path.join(REPO, p.source), 'utf8');
  md = md.replace(/^---\n[\s\S]*?\n---\n/, ''); // front matter (SKILL.md)
  const { html, headings } = renderMarkdown(md, p.source, p.slug);
  anchors.set(p.slug, new Set(headings.map(h => h.id)));

  const h1 = headings.find(h => h.depth === 1);
  const title = h1?.text.replace(/\s+/g, ' ').trim() || p.label;
  const sub = headings.filter(h => h.depth === 2 || h.depth === 3);
  // Search: one entry per h1-h3 section, with the section's text (capped) for body matches.
  const marks = [...html.matchAll(/<h([123]) id="([^"]+)"/g)];
  marks.forEach((m, k) => {
    const end = k + 1 < marks.length ? marks[k + 1].index : html.length;
    const body = stripTags(html.slice(m.index, end)).replace(/\s+/g, ' ').slice(0, 1500);
    const h = headings.find(x => x.id === m[2]);
    if (m[1] === '1') searchIndex.push({ t: p.label, p: '', u: `${p.slug}.html`, x: body });
    else searchIndex.push({ t: h?.text ?? m[2], p: p.label, u: `${p.slug}.html#${m[2]}`, x: body });
  });

  const toc = sub.length > 1 ? `
    <h2>On this page</h2>
    <ul>${sub.map(h => `<li class="d${h.depth}"><a href="#${h.id}">${esc(h.text)}</a></li>`).join('')}</ul>` : '';

  const prev = PAGES[i - 1];
  const next = PAGES[i + 1];
  const pager = `
    <nav class="pager" aria-label="Previous and next">
      ${prev ? `<a class="prev" href="${prev.slug}.html"><small>Previous</small>${esc(prev.label)}</a>` : '<span></span>'}
      ${next ? `<a class="next" href="${next.slug}.html"><small>Next</small>${esc(next.label)}</a>` : '<span></span>'}
    </nav>`;
  const edit = `<p class="edit"><a href="${REPO_URL}/edit/${BRANCH}/${p.source}">Edit this page on GitHub</a></p>`;

  fs.writeFileSync(path.join(OUT, `${p.slug}.html`),
    layout({ title, slug: p.slug, body: html + edit + pager, toc, description: p.blurb }));
});

// Home page: website/home.html, with the docs index filled in.
const cards = NAV.map(s => `
      <div class="card-group">
        <h3>${esc(s.title)}</h3>
        ${s.pages.map(p => `<a class="card" href="${p.slug}.html"><strong>${esc(p.label)}</strong><span>${esc(p.blurb)}</span></a>`).join('\n        ')}
      </div>`).join('');
const home = fs.readFileSync(path.join(HERE, 'home.html'), 'utf8').replace('<!-- DOCS-INDEX -->', cards);
fs.writeFileSync(path.join(OUT, 'index.html'), layout({
  title: 'HubLocal', slug: 'index', body: home, home: true,
  description: "Render HubSpot HubL templates on your own machine, the way HubSpot's Jinjava engine does, with HubDB, CRM and blog data in SQLite.",
}));
for (const m of home.matchAll(/href="([a-z-]+)\.html(?:#([^"]+))?"/g)) {
  if (m[1] !== 'index' && !anchors.has(m[1])) errors.push(`website/home.html: link to missing page ${m[1]}.html`);
}

fs.writeFileSync(path.join(OUT, 'search-index.js'), `window.SEARCH_INDEX=${JSON.stringify(searchIndex)};\n`);
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');

for (const ref of linkRefs) {
  if (!ref.hash) continue;
  const ids = anchors.get(ref.page);
  if (!ids?.has(decodeURIComponent(ref.hash))) errors.push(`${ref.from}: no heading for ${ref.raw}`);
}

if (errors.length) {
  console.error(`${errors.length} broken link(s):\n  ${errors.join('\n  ')}`);
  process.exit(1);
}
console.log(`Built ${PAGES.length + 1} pages into ${path.relative(process.cwd(), OUT) || '.'}`);
