#!/usr/bin/env node
/**
 * Prove the crawl spends its twenty pages on the right twenty.
 *
 *   node workers/seo-audit/test-sampling.mjs
 *
 * WHY THIS EXISTS. Which pages get fetched was previously a decision nothing
 * could see: it happened inside audit(), behind a network call, and the only
 * way to learn what it chose was to run a real crawl against a real site and
 * read the result. It chose badly on every catalogue and nobody found out
 * for months -- on a 716-page card shop it spent sixteen of twenty slots on
 * brochure pages and read three of six hundred and seventy products, so
 * every on-page finding in that report described 0.4% of the site.
 *
 * The fixture below is that site's real sitemap, rebuilt to the same shape.
 */
import { pathKind, kindOf, census, spread, pickForCatalogue } from './worker.js';

const O = 'https://shop.test';
const u = (p) => O + p;

/* The real proportions: 670 products, 20 collections, 16 brochure pages,
 * 6 blog paths, cart and checkout. */
const SHOP = [
  u('/'), u('/cart/'), u('/checkout/'),
  ...['events', 'contact', 'whatnot', 'grading', 'about-us', 'community', 'shipping',
      'returns', 'faq', 'live-breaks', 'break-types', 'privacy', 'terms', 'careers',
      'wholesale', 'press'].map((x) => u('/pages/' + x + '/')),
  u('/blogs/news'), ...['a', 'b', 'c', 'd'].map((x) => u('/blogs/news/' + x)),
  u('/blogs/news/tagged/research'),
  ...Array.from({ length: 20 }, (_, i) => u('/collections/c' + i + '/')),
  ...Array.from({ length: 670 }, (_, i) => u('/products/p' + i + '/')),
];

const TRADE = [
  u('/'), u('/contact/'), u('/about/'),
  ...Array.from({ length: 11 }, (_, i) => u('/services/s' + i + '/')),
  ...Array.from({ length: 38 }, (_, i) => u('/service-areas/a' + i + '/')),
  ...Array.from({ length: 64 }, (_, i) => u('/blog/post-' + i + '/')),
];

const tally = (list, flat) => {
  const t = {};
  for (const x of list) { const k = kindOf(new URL(x).pathname, flat); t[k] = (t[k] || 0) + 1; }
  return t;
};

/* A real Magento store, to the shape measured off a live 6,464-page one:
 * products are flat slugs at the ROOT and categories are nested, which is
 * the exact inverse of Shopify. Nothing in a path says which is which; the
 * shop SOFTWARE routes are what give it away. */
const FLAT = [
  u('/'), u('/checkout/cart'), u('/customer/account/create'), u('/sales/order/history'),
  u('/catalogsearch/result'), u('/wishlist'),
  u('/about-us'), u('/contact'), u('/stores'), u('/returns'), u('/giftcard'), u('/wholesale'),
  u('/clearance'), u('/new'), u('/brands'),
  ...['dining-bar/food', 'bed-bath/bedding', 'tools-knives/knives', 'christmas/decor',
      'bed-bath/bedding/pillows', 'dining-bar/serving/trivets', 'tools-knives/utensils/tongs']
    .map((x) => u('/' + x)),
  ...Array.from({ length: 900 }, (_, i) => u('/milano-item-' + i)),
];

const PATHS = [
  ['/', 'home'],
  ['/products/thing/', 'product'],
  ['/collections/hockey/', 'collection'],
  ['/catalogsearch/result/?q=x', 'transaction'],
  /* 'store' is genuinely ambiguous and used to resolve the worst way: it sat
   * in the PRODUCT list, the product check runs first, so a bare /store/ read
   * as a single product. On the Magento retailer this was measured against,
   * /store/ is the store LOCATOR -- a key page carrying the NAP, which is
   * what it now classifies as and what the audit wants to read.
   * /store/<thing> stays deliberately unclassified rather than guessed: it is
   * a product on some platforms and a section on others, and 'other' means
   * neither counted nor preferentially fetched. */
  ['/store/', 'key'],
  ['/store/mixing-bowl/', 'other'],
  ['/collections/hockey/products/thing/', 'product'],
  ['/cart/', 'transaction'],
  ['/checkout/', 'transaction'],
  ['/blogs/news', 'content-hub'],
  ['/blogs/news/a-post', 'article'],
  ['/blog/a-post/', 'article'],
  ['/blogs/news/tagged/research', 'archive'],
  ['/blog/tag/roofing/', 'archive'],
  ['/blog/author/sam/', 'archive'],
  ['/blog/page/2/', 'archive'],
  ['/contact/', 'key'],
  ['/pages/contact/', 'key'],
  ['/services/roofing/', 'other'],
  ['/pages/whatnot/', 'other'],
];

const CASES = [
  // ------------------------------- the flat-URL catalogue (Magento and kin)
  {
    name: 'THE MAGENTO CASE: a flat-URL store is still a store',
    /* Measured on a live 6,464-page Magento site: 6,454 URLs fell through
     * as "other", is_catalogue came back FALSE, and a shop with thousands
     * of products was audited as a service business. */
    run: () => census(FLAT.map((x) => new URL(x).pathname)),
    check: (c) => (c.is_catalogue === true && c.flat === true)
      || `is_catalogue=${c.is_catalogue} flat=${c.flat}, catalogue=${c.catalogue} of ${c.total}`,
  },
  {
    name: 'and its root slugs are products, its nested paths categories',
    run: () => census(FLAT.map((x) => new URL(x).pathname)),
    /* 7 nested paths plus /brands, which the named grammar already reads as
     * a category listing and which genuinely is one. */
    check: (c) => (c.product === 900 && c.collection === 8)
      || `expected 900 products and 8 categories, got ${c.product} and ${c.collection}`,
  },
  {
    name: 'brochure pages at the root are not counted as products',
    /* /about-us and /returns are root slugs too. Counted as products they
     * inflate the catalogue and then get sampled as if they were one. */
    run: () => census(FLAT.map((x) => new URL(x).pathname)),
    check: (c) => c.product === 900 || `${c.product - 900} brochure page(s) counted as products`,
  },
  {
    name: 'the flat store is sampled as a catalogue, not as 20 brochure pages',
    run: () => tally(pickForCatalogue(FLAT, 20, true), true),
    check: (t) => ((t.product || 0) >= 5 && (t.collection || 0) >= 5)
      || `sampled ${t.product || 0} products and ${t.collection || 0} categories: ${JSON.stringify(t)}`,
  },
  {
    name: 'shop software routes are never fetched',
    /* /customer/account/create and /sales/order/history cannot rank and
     * each one costs a subrequest off a ceiling of twenty-five. */
    run: () => pickForCatalogue(FLAT, 20, true),
    check: (p) => !p.some((x) => /\/(customer|sales|catalogsearch|checkout|wishlist)\//.test(x))
      || `fetched shop plumbing: ${p.filter((x) => /\/(customer|sales|catalogsearch|checkout|wishlist)\//.test(x)).join(', ')}`,
  },
  {
    name: 'the flat rule does NOT fire on a trade with a few hundred pages',
    /* The dangerous direction. A trade has no shop software, so the rule
     * cannot reach it however many pages it has. */
    run: () => census([...TRADE.map((x) => new URL(x).pathname),
      ...Array.from({ length: 400 }, (_, i) => '/project-' + i)]),
    check: (c) => (c.is_catalogue === false && c.flat === false)
      || `a 400-page trade read as a flat catalogue: ${JSON.stringify({cat: c.catalogue, flat: c.flat})}`,
  },
  {
    name: 'nor on a small site that merely has a cart',
    /* A trade selling five parts online is not a shop, and below the page
     * floor the rule must not reach it either. */
    run: () => census(['/', '/checkout/cart', '/customer/account',
      ...Array.from({ length: 30 }, (_, i) => '/thing-' + i)]),
    check: (c) => c.flat === false || 'a 33-page site with a cart was read as a catalogue',
  },
  {
    name: 'nor on Shopify, where the named grammar already works',
    /* The rule only fires when the grammar found essentially nothing. If it
     * fired on Shopify too it would recount a catalogue already counted. */
    run: () => census(SHOP.map((x) => new URL(x).pathname)),
    check: (c) => (c.flat === false && c.product === 670)
      || `flat=${c.flat}, products=${c.product} -- the flat rule overrode a working grammar`,
  },

  {
    name: 'an archive is never counted as an article',
    /* A tag page looks exactly like a post in a sitemap. Counted, it
     * inverts the finding: a shop with no content programme reads as
     * having one. This fixture holds four posts and one tag archive. */
    run: () => census(SHOP.map((x) => new URL(x).pathname)),
    check: (c) => (c.article === 4 && c.archive === 1)
      || `expected 4 articles and 1 archive, got ${c.article} and ${c.archive}`,
  },
  {
    name: 'an archive never fills the one article slot either',
    run: () => pickForCatalogue(SHOP, 20).filter((x) => /tagged|\/tag\//.test(x)),
    check: (p) => p.length === 0 || `an archive was fetched as the article sample: ${p.join(', ')}`,
  },
  {
    name: 'the census sees the shop for what it is',
    run: () => census(SHOP.map((x) => new URL(x).pathname)),
    check: (c) => (c.is_catalogue === true && c.product === 670 && c.collection === 20)
      || `got is_catalogue=${c.is_catalogue}, ${c.product} products, ${c.collection} collections`,
  },
  {
    name: 'and does not mistake a trade for one',
    run: () => census(TRADE.map((x) => new URL(x).pathname)),
    check: (c) => c.is_catalogue === false || `a trade read as a catalogue: ${JSON.stringify(c)}`,
  },
  {
    name: 'THE REGRESSION: products actually get read now',
    /* The whole point. Before this, three of twenty slots went to products. */
    run: () => tally(pickForCatalogue(SHOP, 20)),
    check: (t) => (t.product >= 5)
      || `only ${t.product || 0} product page(s) in the sample of 20: ${JSON.stringify(t)}`,
  },
  {
    name: 'and so do the collections, which are the money pages',
    run: () => tally(pickForCatalogue(SHOP, 20)),
    check: (t) => (t.collection >= 6)
      || `only ${t.collection || 0} collection page(s): ${JSON.stringify(t)}`,
  },
  {
    name: 'brochure pages no longer eat the budget',
    /* Sixteen of twenty was the measured failure. */
    run: () => tally(pickForCatalogue(SHOP, 20)),
    check: (t) => ((t.other || 0) <= 6)
      || `${t.other} slots went to pages of no particular kind: ${JSON.stringify(t)}`,
  },
  {
    name: 'the homepage is always in the sample',
    run: () => pickForCatalogue(SHOP, 20),
    check: (p) => p.some((x) => new URL(x).pathname === '/') || 'no homepage in the sample',
  },
  {
    name: 'cart and checkout are never fetched',
    /* They cannot rank, they are a finding rather than a page to grade, and
     * each one costs a subrequest off a ceiling of twenty-five. */
    run: () => pickForCatalogue(SHOP, 20),
    check: (p) => !p.some((x) => /\/(cart|checkout)\//.test(x))
      || `a transaction page was fetched: ${p.filter((x) => /\/(cart|checkout)\//.test(x)).join(', ')}`,
  },
  {
    name: 'the budget is spent, not under-spent',
    run: () => pickForCatalogue(SHOP, 20),
    check: (p) => p.length === 20 || `picked ${p.length} of a budget of 20`,
  },
  {
    name: 'nothing is picked twice',
    run: () => pickForCatalogue(SHOP, 20),
    check: (p) => new Set(p).size === p.length || `${p.length - new Set(p).size} duplicate(s) in the sample`,
  },
  {
    name: 'products are sampled across the catalogue, not off the front',
    /* Six consecutive alphabetical products are six variations on one thing.
     * A strided sample reaches the far end of the range. */
    run: () => pickForCatalogue(SHOP, 20).filter((x) => pathKind(new URL(x).pathname) === 'product'),
    check: (p) => {
      const n = p.map((x) => Number(x.match(/p(\d+)/)[1]));
      return Math.max(...n) > 400 || `every product sampled came from the first part of the catalogue: ${n.join(', ')}`;
    },
  },
  {
    name: 'an article is read, so content depth can be spoken about',
    run: () => tally(pickForCatalogue(SHOP, 20)),
    check: (t) => (t.article || 0) >= 1 || `no article in the sample: ${JSON.stringify(t)}`,
  },
  {
    name: 'the key pages that carry the NAP are read',
    run: () => tally(pickForCatalogue(SHOP, 20)),
    check: (t) => (t.key || 0) >= 2 || `only ${t.key || 0} key page(s): ${JSON.stringify(t)}`,
  },
  {
    name: 'a small shop does not waste the slots it cannot fill',
    /* Four collections must not mean four empty slots. */
    run: () => pickForCatalogue([u('/'), u('/contact/'),
      ...Array.from({ length: 4 }, (_, i) => u('/collections/c' + i + '/')),
      ...Array.from({ length: 60 }, (_, i) => u('/products/p' + i + '/'))], 20),
    check: (p) => p.length === 20 || `picked ${p.length} of 20 when there was plenty to pick`,
  },
  {
    name: 'spread reaches both ends and never duplicates',
    run: () => spread([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 4),
    check: (r) => (r[0] === 1 && r[r.length - 1] === 10 && new Set(r).size === r.length)
      || `spread gave ${JSON.stringify(r)}`,
  },
  {
    name: 'spread of exactly one divides by zero if nobody guards it',
    /* k-1 is 0, the index is NaN, list[NaN] is undefined, and the crawler
     * then fetches the string "undefined". This is the bug the suite found
     * on its first run. */
    run: () => spread([1, 2, 3, 4, 5], 1),
    check: (r) => (r.length === 1 && r[0] !== undefined) || `spread(list,1) gave ${JSON.stringify(r)}`,
  },
  {
    name: 'nothing undefined ever reaches the fetch list',
    run: () => pickForCatalogue(SHOP, 20),
    check: (p) => p.every((x) => typeof x === 'string' && x.startsWith('http'))
      || `non-URL entries in the sample: ${JSON.stringify(p.filter((x) => typeof x !== 'string'))}`,
  },
  {
    name: 'spread of a list shorter than the ask returns the list',
    run: () => spread([1, 2], 5),
    check: (r) => r.length === 2 || `expected 2, got ${JSON.stringify(r)}`,
  },
  {
    name: 'spread of nothing is nothing, not a crash',
    run: () => spread([], 5),
    check: (r) => r.length === 0 || 'expected an empty list',
  },
];

let failed = 0;
for (const [p, want] of PATHS) {
  const got = pathKind(p);
  const ok = got === want;
  if (!ok) failed++;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  kind  ${p}`);
  if (!ok) console.log(`        expected ${want}, got ${got}`);
}
for (const c of CASES) {
  let got;
  try { got = c.check(c.run()); } catch (e) { got = `threw: ${e.message}`; }
  const ok = got === true;
  if (!ok) failed++;
  console.log(`  ${ok ? 'pass' : 'FAIL'}  ${c.name}`);
  if (!ok) console.log(`        ${got}`);
}

const total = PATHS.length + CASES.length;
console.log(`\n  ${total - failed}/${total} cases`);
if (failed) {
  console.error('\nThe crawl is spending its twenty pages badly. Fix it before deploying.');
  process.exit(1);
}
const sample = tally(pickForCatalogue(SHOP, 20));
console.log('  Sample of 20 on a 716-page shop: ' + JSON.stringify(sample));
