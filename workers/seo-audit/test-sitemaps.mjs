#!/usr/bin/env node
/**
 * Prove the crawl knows how much of a site it actually saw.
 *
 *   node workers/seo-audit/test-sitemaps.mjs
 *
 * WHY THIS EXISTS, measured on a live Magento retailer whose robots.txt
 * declares three sitemaps -- cms (21 URLs), product (6,141) and category:
 *
 *   one run read cms + product, hit a 40-URL break, and reported 6,464 pages
 *   the next run had product fail, skipped it in silence, reported 326
 *
 * Same site, one hour apart, a twentyfold difference in a number the report
 * prints as a fact about somebody's business -- and on the catalogue audit
 * that same list is where the product count comes from. Neither run logged
 * anything. Both looked exactly like a good crawl.
 *
 * Nothing could catch this before, because fromSitemaps did network I/O and
 * returned a bare array: there was no value to assert on and no way to run
 * it without a live site. It now reports what it attempted against what it
 * got, and these cases stub fetch so each failure can be forced.
 */
import { fromSitemaps } from './worker.js';

const O = 'https://shop.test';
const xml = (urls) => '<urlset>' + urls.map((u) => `<loc>${O}${u}</loc>`).join('') + '</urlset>';
const index = (children) => '<sitemapindex>' + children.map((c) => `<loc>${c}</loc>`).join('') + '</sitemapindex>';
const many = (prefix, n) => Array.from({ length: n }, (_, i) => `/${prefix}-${i}`);

/* routes: a map of url -> {status, body}. Anything unlisted 404s. */
function stub(routes) {
  globalThis.fetch = async (url) => {
    const r = routes[String(url)];
    if (!r) return { ok: false, status: 404, url: String(url), text: async () => '' };
    if (r.status && r.status >= 400) return { ok: false, status: r.status, url: String(url), text: async () => '' };
    return { ok: true, status: 200, url: String(url), text: async () => r.body };
  };
}

const ROBOTS3 = `Sitemap: ${O}/sitemap_cms.xml\nSitemap: ${O}/sitemap_product.xml\nSitemap: ${O}/sitemap_category.xml\n`;

const CASES = [
  {
    name: 'THE REGRESSION: a big sitemap no longer stops the small ones being read',
    /* The old 40-URL break meant whichever sitemap came first decided the
     * answer and the rest were never fetched. */
    routes: {
      [`${O}/robots.txt`]: { body: ROBOTS3 },
      [`${O}/sitemap_cms.xml`]: { body: xml(many('page', 21)) },
      [`${O}/sitemap_product.xml`]: { body: xml(many('prod', 6141)) },
      [`${O}/sitemap_category.xml`]: { body: xml(many('cat', 273)) },
    },
    check: (r) => (r.urls.length === 21 + 6141 + 273 && r.complete === true)
      || `got ${r.urls.length} urls, complete=${r.complete}, read ${r.read} of ${r.declared}`,
  },
  {
    name: 'A SITEMAP THAT FAILS IS NEVER SILENT',
    /* This is the run that reported 326 pages for a 6,000-page shop. */
    routes: {
      [`${O}/robots.txt`]: { body: ROBOTS3 },
      [`${O}/sitemap_cms.xml`]: { body: xml(many('page', 21)) },
      [`${O}/sitemap_product.xml`]: { status: 403 },
      [`${O}/sitemap_category.xml`]: { body: xml(many('cat', 273)) },
    },
    check: (r) => (r.complete === false && r.failed.length === 1 && r.failed[0].status === 403)
      || `complete=${r.complete}, failed=${JSON.stringify(r.failed)}`,
  },
  {
    name: 'and the pages it did get are still returned, not thrown away',
    /* A floor is worth having. Refusing to report anything would be its own
     * kind of wrong. */
    routes: {
      [`${O}/robots.txt`]: { body: ROBOTS3 },
      [`${O}/sitemap_cms.xml`]: { body: xml(many('page', 21)) },
      [`${O}/sitemap_product.xml`]: { status: 403 },
      [`${O}/sitemap_category.xml`]: { body: xml(many('cat', 273)) },
    },
    check: (r) => r.urls.length === 294 || `expected 294 urls, got ${r.urls.length}`,
  },
  {
    name: 'running out of budget is marked, and is not the same as reading them',
    /* Four declared sitemaps against a budget of three. The fourth was never
     * attempted, which must not read as "the site has only these pages". */
    routes: {
      [`${O}/robots.txt`]: { body: `Sitemap: ${O}/a.xml\nSitemap: ${O}/b.xml\nSitemap: ${O}/c.xml\nSitemap: ${O}/d.xml\n` },
      [`${O}/a.xml`]: { body: xml(['/1']) }, [`${O}/b.xml`]: { body: xml(['/2']) },
      [`${O}/c.xml`]: { body: xml(['/3']) }, [`${O}/d.xml`]: { body: xml(['/4']) },
    },
    check: (r) => (r.truncated === true && r.complete === false && r.read === 3 && r.declared === 4)
      || `truncated=${r.truncated} complete=${r.complete} read=${r.read} declared=${r.declared}`,
  },
  {
    name: 'a sitemap index counts its children as declared, not itself',
    /* Reading the index and one of four children is not a complete read, and
     * saying "1 of 1" would hide that. */
    routes: {
      [`${O}/robots.txt`]: { body: `Sitemap: ${O}/sitemap.xml\n` },
      [`${O}/sitemap.xml`]: { body: index([`${O}/c1.xml`, `${O}/c2.xml`, `${O}/c3.xml`, `${O}/c4.xml`]) },
      [`${O}/c1.xml`]: { body: xml(many('a', 10)) }, [`${O}/c2.xml`]: { body: xml(many('b', 10)) },
      [`${O}/c3.xml`]: { body: xml(many('c', 10)) }, [`${O}/c4.xml`]: { body: xml(many('d', 10)) },
    },
    check: (r) => (r.declared === 4 && r.complete === false && r.truncated === true)
      || `declared=${r.declared} complete=${r.complete} truncated=${r.truncated} read=${r.read}`,
  },
  {
    name: 'a child of an index that 500s is recorded too',
    routes: {
      [`${O}/robots.txt`]: { body: `Sitemap: ${O}/sitemap.xml\n` },
      [`${O}/sitemap.xml`]: { body: index([`${O}/c1.xml`, `${O}/c2.xml`]) },
      [`${O}/c1.xml`]: { body: xml(many('a', 10)) }, [`${O}/c2.xml`]: { status: 500 },
    },
    check: (r) => (r.failed.length === 1 && r.failed[0].status === 500 && r.complete === false)
      || `failed=${JSON.stringify(r.failed)} complete=${r.complete}`,
  },
  {
    name: 'a clean single sitemap is complete, so the flag means something',
    /* If it were never true the report would hedge on every site alive and
     * the hedge would stop being read. */
    routes: {
      [`${O}/robots.txt`]: { body: `Sitemap: ${O}/sitemap.xml\n` },
      [`${O}/sitemap.xml`]: { body: xml(many('p', 120)) },
    },
    check: (r) => (r.complete === true && r.urls.length === 120 && r.failed.length === 0)
      || `complete=${r.complete} urls=${r.urls.length} failed=${r.failed.length}`,
  },
  {
    name: 'a guessed sitemap that 404s is not reported as a failure',
    /* With no robots.txt the worker TRIES /sitemap.xml and
     * /sitemap_index.xml. A site that never claimed the second one has not
     * failed to serve it, and saying so would make every small site look
     * broken. */
    routes: {
      [`${O}/robots.txt`]: { status: 404 },
      [`${O}/sitemap.xml`]: { body: xml(many('p', 30)) },
    },
    check: (r) => (r.failed.length === 0 && r.complete === true)
      || `a guess was reported as a failure: ${JSON.stringify(r.failed)}`,
  },
  {
    name: 'a site with no sitemap at all is not complete',
    /* read === 0 must never read as a clean result. */
    routes: { [`${O}/robots.txt`]: { status: 404 } },
    check: (r) => (r.complete === false && r.read === 0)
      || `complete=${r.complete} read=${r.read}`,
  },
];

const realFetch = globalThis.fetch;
let failed = 0;
for (const c of CASES) {
  stub(c.routes);
  let got;
  try { got = c.check(await fromSitemaps(O)); } catch (e) { got = `threw: ${e.message}`; }
  const ok = got === true;
  if (!ok) failed++;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${c.name}`);
  if (!ok) console.log(`        ${got}`);
}
globalThis.fetch = realFetch;

console.log(`\n  ${CASES.length - failed}/${CASES.length} cases`);
if (failed) {
  console.error('\nThe crawl does not know how much of the site it saw. Fix it before deploying.');
  process.exit(1);
}
console.log('  A partial read is reported as partial, and a clean one as clean.');
