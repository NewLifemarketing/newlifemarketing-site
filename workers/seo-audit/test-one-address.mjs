#!/usr/bin/env node
/**
 * One page, one address.
 *
 *   node workers/seo-audit/test-one-address.mjs
 *
 * muskokahydrovac.com, 2026-12-29: the sitemap names every page as http://,
 * the site answers on https://, and the links on the pages are https://. The
 * full crawl read every page twice, the call note told a sales rep "2 pages
 * are all titled About" with the same address printed twice, and said the
 * sitemap left out ten pages it lists. Separately, `/about.html` was reported
 * as `/about.html/`, an address the site does not have, so every claim about
 * those pages failed its re-check and four true points were lost.
 */
import { audit } from './worker.js';

const S = 'https://hydro.test';
const page = (title, links) => `<html><head><title>${title}</title></head><body><h1>${title}</h1>`
  + `<p>${'word '.repeat(80)}</p>` + links.map((l) => `<a href="${l}">x</a>`).join('') + '</body></html>';
const routes = {
  [`${S}/`]: { redirect: `${S}/index.html` },
  [`${S}/index.html`]: { body: page('Home', [`${S}/about.html`, `${S}/contact.html`]) },
  [`${S}/about.html`]: { body: page('About', [`${S}/index.html`]) },
  [`${S}/contact.html`]: { body: page('Contact', [`${S}/about.html`]) },
  [`${S}/robots.txt`]: { body: 'Sitemap: http://hydro.test/sitemap.xml' },
  'http://hydro.test/sitemap.xml': { body: '<urlset><loc>http://hydro.test/index.html</loc><loc>http://hydro.test/about.html</loc><loc>http://hydro.test/contact.html</loc></urlset>', xml: true },
};
globalThis.fetch = async (url, init) => {
  await new Promise((r) => setTimeout(r, 30)); /* concurrent reads overlap, as on a real network */
  let u = String(url); let r = routes[u];
  /* http:// serves the same page without redirecting, as the real site does */
  if (!r && u.startsWith('http://')) r = routes[u.replace('http://', 'https://')];
  if (r && r.redirect) { u = r.redirect; r = routes[u]; }
  const headers = new Headers({ 'content-type': r && r.xml ? 'application/xml' : 'text/html' });
  if (!r) return { ok: false, status: 404, url: u, headers, text: async () => '' };
  return { ok: true, status: 200, url: u, headers, text: async () => r.body };
};

const a = await audit(new URL(S), {}, '', { full: true, maxSeconds: 30 });
const urls = a.pages.filter((p) => !p.error).map((p) => p.url);
const cases = [
  ['each page is read once', () => new Set(urls).size === urls.length || 'read twice: ' + urls.join(' ')],
  ['a file keeps its own address, with no slash added', () => urls.includes('/about.html') && !urls.some((u) => /\.html\/$/.test(u)) || urls.join(' ')],
  ['an http:// sitemap still lists the https:// pages', () => (Array.isArray(a.crawl && a.crawl.not_in_sitemap) && !a.crawl.not_in_sitemap.some((u) => /about|contact/.test(u))) || JSON.stringify(a.crawl && a.crawl.not_in_sitemap)],
];
let pass = 0;
for (const [n, f] of cases) { const r = f(); if (r === true) { pass++; console.log('  pass  ' + n); } else console.log('  FAIL  ' + n + '\n        ' + r); }
console.log(`\n  ${pass}/${cases.length} cases`);
if (pass !== cases.length) process.exitCode = 1;
