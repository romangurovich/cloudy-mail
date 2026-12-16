#!/usr/bin/env node
// Builds cloudy-mail.dev into site/dist. Plain Node plus `marked`, which the app already depends on.
//
//   npm run site:build     build once, and fail on a broken internal link
//   npm run site:dev       build, then serve it locally
//
// site/home.html    the landing page
// site/docs/*.md    the documentation, in the order of NAV below
// site/assets/      copied as they are

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked } from 'marked';
import { markdownToText, renderEmailHtml } from '../src/markdown.js';
import { heroSky, stampSky } from './sky.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const OUT = join(ROOT, 'dist');
const ORIGIN = 'https://cloudy-mail.dev';
const REPO = 'https://github.com/romangurovich/cloudy-mail';
const DEPLOY = `https://deploy.workers.cloudflare.com/?url=${REPO}`;

const NAV = [
  ['Get started', ['index', 'setup', 'deploy-button', 'access']],
  ['Use it', ['using', 'agents']],
  ['Run it', ['configuration', 'deploy-on-merge', 'upgrading', 'uninstall']],
  ['Reference', ['how-it-works', 'security', 'limits', 'development']],
];

const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
function write(path, content) {
  mkdirSync(dirname(join(OUT, path)), { recursive: true });
  writeFileSync(join(OUT, path), content);
}

/* ------------------------------------------------------------------------------------------------ */
/* Markdown                                                                                         */

const slug = (html) =>
  html.replace(/<[^>]+>|&#?\w+;/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const codeBlock = (text, lang = '') =>
  `<div class="code"><pre tabindex="0"${lang ? ` data-lang="${esc(lang)}"` : ''}><code>${esc(text)}</code></pre><button type="button" class="copy" hidden>Copy</button></div>\n`;

function renderMarkdown(source) {
  const toc = [];
  const marked = new Marked({
    gfm: true,
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        const id = slug(html);
        if (depth === 2) toc.push([id, html]);
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}">${html}</a></h${depth}>\n`;
      },
      code({ text, lang }) {
        return codeBlock(text, lang);
      },
    },
  });
  // Wide tables scroll on their own, so they need to be focusable, and named after their columns.
  const html = marked.parse(source).replace(/<table>[\s\S]*?<\/table>/g, (table) => {
    const columns = [...table.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map((m) => m[1].replace(/<[^>]+>/g, '')).join(', ');
    return `<div class="table" tabindex="0" role="region" aria-label="Table: ${columns}">${table}</div>`;
  });
  return { html, toc };
}

function loadDoc(name) {
  const [, front, body] = read(`docs/${name}.md`).match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/);
  const meta = Object.fromEntries(front.split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
  return { name, url: name === 'index' ? '/docs/' : `/docs/${name}/`, nav: meta.nav || meta.title, ...meta, ...renderMarkdown(fill(body)) };
}

/* ------------------------------------------------------------------------------------------------ */
/* Templates                                                                                        */

const demo = read('demo.md').trim();
const VALUES = {
  repo: REPO,
  deploy: esc(DEPLOY),
  routes: () => read('routes.html').trim(),
  install: () => codeBlock(`git clone ${REPO}\ncd cloudy-mail\nnpm install\nnpm run setup`, 'bash'),
  'demo.markdown': () => esc(demo),
  'demo.html': () => esc(renderEmailHtml(demo)),
  'demo.text': () => esc(markdownToText(demo)),
};
function fill(text) {
  return text.replace(/\{\{([\w.]+)\}\}/g, (m, key) => {
    if (!(key in VALUES)) throw new Error(`Unknown placeholder ${m}`);
    return typeof VALUES[key] === 'function' ? VALUES[key]() : VALUES[key];
  });
}

const MARK = read('assets/mark.svg').replace('<svg ', '<svg aria-hidden="true" class="mark" ').trim();

function page({ url, title, description, body, className, scripts = [], noindex = false }) {
  const here = (prefix) => (url.startsWith(prefix) ? ' aria-current="true"' : '');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${noindex ? '<meta name="robots" content="noindex">' : `<link rel="canonical" href="${ORIGIN}${url}">`}
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#1b57c9" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#15296a" media="(prefers-color-scheme: dark)">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Cloudy Mail">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${ORIGIN}${url}">
<meta property="og:image" content="${ORIGIN}/assets/og.png">
<meta property="og:image:alt" content="Cloudy Mail: a mailbox of your own, with no mail server to run">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/assets/mark.svg" type="image/svg+xml">
<link rel="preload" href="/assets/fonts/besley.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/assets/fonts/libre-franklin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/assets/site.css">
<script type="module" src="/assets/site.js"></script>
${scripts.map((s) => `<script type="module" src="${s}"></script>\n`).join('')}</head>
<body class="${className}">
<a class="skip" href="#main">Skip to content</a>
<div class="sky">
<header class="top wrap">
<a class="brand" href="/">${MARK}<span>Cloudy Mail</span></a>
<nav aria-label="Main">
<a class="wide" href="/#cost">Cost</a>
<a href="/docs/"${here('/docs/')}>Docs</a>
<a href="${REPO}">GitHub</a>
</nav>
</header>
${body}
<footer class="foot">
<div class="wrap">
<p>Cloudy Mail is open source under the <a href="${REPO}/blob/main/LICENSE">MIT license</a>. It runs on Cloudflare but isn't a Cloudflare product. Made by <a href="https://0to1.pro/">Roman Gurovich</a>.</p>
<nav aria-label="Footer"><a href="/docs/">Docs</a><a href="${REPO}">GitHub</a><a href="${REPO}/issues">Report a problem</a></nav>
</div>
</footer>
</body>
</html>
`;
}

function docPage(doc, docs) {
  const i = docs.indexOf(doc);
  const links = NAV.map(
    ([group, names]) =>
      `<p id="nav-${slug(group)}">${group}</p><ul aria-labelledby="nav-${slug(group)}">${names
        .map((n) => docs.find((d) => d.name === n))
        .map((d) => `<li><a href="${d.url}"${d === doc ? ' aria-current="page"' : ''}>${esc(d.nav)}</a></li>`)
        .join('')}</ul>`,
  ).join('\n');
  const step = (d, label, cls) => (d ? `<a class="${cls}" href="${d.url}"><span>${label}</span>${esc(d.nav)}</a>` : '<span></span>');
  return page({
    url: doc.url,
    title: doc.name === 'index' ? 'Cloudy Mail documentation' : `${doc.title} · Cloudy Mail docs`,
    description: doc.description,
    className: 'docs',
    body: `</div>
<div class="wrap docs-grid">
<details class="menu"><summary>All documentation pages</summary><nav aria-label="Documentation, menu">${links.replaceAll('"nav-', '"menu-')}</nav></details>
<nav class="side" aria-label="Documentation">${links}</nav>
<main id="main">
<article>
<h1>${esc(doc.title)}</h1>
<p class="lede">${esc(doc.description)}</p>
${doc.html}</article>
<nav class="steps" aria-label="Previous and next page">${step(docs[i - 1], 'Previous', 'prev')}${step(docs[i + 1], 'Next', 'next')}</nav>
<p class="edit"><a href="${REPO}/edit/main/site/docs/${doc.name}.md">Suggest a change to this page</a></p>
</main>
${doc.toc.length > 1 ? `<nav class="toc" aria-labelledby="toc-title"><p id="toc-title">On this page</p><ul>${doc.toc.map(([id, html]) => `<li><a href="#${id}">${html}</a></li>`).join('')}</ul></nav>` : ''}
</div>`,
  });
}

/* ------------------------------------------------------------------------------------------------ */
/* Link check                                                                                       */

/** Every internal link, image and #anchor in the built pages must lead somewhere. */
function brokenLinks() {
  const pages = readdirSync(OUT, { recursive: true }).map((f) => f.replaceAll('\\', '/')).filter((f) => f.endsWith('.html'));
  const ids = (file) => new Set([...readFileSync(join(OUT, file), 'utf8').matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const broken = [];
  for (const file of pages) {
    const html = readFileSync(join(OUT, file), 'utf8').replace(/srcdoc="[^"]*"/g, '');
    const base = `${ORIGIN}/${file.replace(/index\.html$/, '')}`;
    const refs = [...html.matchAll(/\s(?:(?:href|src|srcset)="((?:[/#]|https:\/\/cloudy-mail\.dev)[^"]*)"|content="(https:\/\/cloudy-mail\.dev[^"]*)")/g)];
    for (const ref of refs.map((m) => (m[1] || m[2]).replaceAll('&amp;', '&'))) {
      const { pathname, hash } = new URL(ref.split(' ')[0], base);
      const target = pathname.endsWith('/') ? `${pathname}index.html` : pathname;
      if (!existsSync(join(OUT, target))) broken.push(`${file}: ${ref}`);
      else if (hash && !ids(target).has(decodeURIComponent(hash.slice(1)))) broken.push(`${file}: ${ref} (no such section)`);
    }
  }
  return { pages: pages.length, broken };
}

/* ------------------------------------------------------------------------------------------------ */

rmSync(OUT, { recursive: true, force: true });
cpSync(join(ROOT, 'assets'), join(OUT, 'assets'), { recursive: true });
cpSync(join(ROOT, '_headers'), join(OUT, '_headers'));
write('assets/sky.svg', heroSky());
write('assets/stamp.svg', stampSky());

// The landing page's composer runs the app's real renderer, so both files ship as they are.
write('assets/marked.js', readFileSync(fileURLToPath(import.meta.resolve('marked')), 'utf8').replace(/\n\/\/# sourceMappingURL=.*\s*$/, '\n'));
write('assets/markdown.js', read('../src/markdown.js').replace("from 'marked'", "from './marked.js'"));

const names = NAV.flatMap(([, list]) => list);
const unlisted = readdirSync(join(ROOT, 'docs')).filter((f) => !names.includes(f.replace(/\.md$/, '')));
if (unlisted.length) throw new Error(`Add to NAV in site/build.mjs: ${unlisted.join(', ')}`);
const docs = names.map(loadDoc);
for (const doc of docs) write(`${doc.url.slice(1)}index.html`, docPage(doc, docs));

write(
  'index.html',
  page({
    url: '/',
    title: 'Cloudy Mail: a self-hosted mailbox on Cloudflare',
    description: 'An open-source mail client for an address on your own domain. It sends, receives and stores mail in your own Cloudflare account.',
    className: 'home',
    scripts: ['/assets/demo.js'],
    body: fill(read('home.html')),
  }),
);
write(
  '404.html',
  page({
    url: '/404.html',
    title: 'Page not found · Cloudy Mail',
    description: 'There is no page at this address.',
    className: 'lost',
    noindex: true,
    body: `<main id="main" class="wrap"><h1>Return to sender</h1><p>There is no page at this address. Try the <a href="/docs/">documentation</a> or the <a href="/">home page</a>.</p></main></div>`,
  }),
);
write('robots.txt', `User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`);
write(
  'sitemap.xml',
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${['/', ...docs.map((d) => d.url)].map((u) => `<url><loc>${ORIGIN}${u}</loc></url>`).join('\n')}\n</urlset>\n`,
);

const { pages, broken } = brokenLinks();
if (broken.length) {
  console.error(`Broken internal links:\n  ${broken.join('\n  ')}`);
  process.exit(1);
}
console.log(`Built ${pages} pages in site/dist. All internal links work.`);
