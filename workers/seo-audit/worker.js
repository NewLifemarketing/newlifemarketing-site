/**
 * seo-audit worker — the crawl behind /seo-audit/.
 *
 * A browser cannot fetch another origin's HTML; CORS forbids it, and the site
 * is static on GitHub Pages. So the crawl lives here, on the same Cloudflare
 * account as the Elite editor worker.
 *
 * POST /  {website, company, name, email, phone, is_owner}
 *   ->   {origin, crawled, capped, pages[], services[], areas[], footerNap}
 *
 * IT DOES NOT COMPUTE THE GRID OR THE SCORE. Both depend on which services and
 * which areas are real, and only the owner knows that -- the page asks them,
 * and recomputes in the browser from their answer. A grid computed here would
 * have to be thrown away the moment they corrected a service, and a second
 * round trip to recompute arithmetic is a round trip for nothing.
 *
 * ---------------------------------------------------------------------------
 * THE SUBREQUEST CEILING DECIDES THE PAGE CAP
 *
 * A Worker gets 50 subrequests per request on the free plan and 1000 on paid.
 * Every page fetched is one. So MAX_PAGES is 40 by default, which fits the free
 * plan with room for robots.txt and the sitemaps; the page's copy must agree
 * with whatever this is set to. Raising it to 300 REQUIRES the paid plan and is
 * one line, but say it out loud rather than letting a run truncate silently.
 *
 * ---------------------------------------------------------------------------
 * THE ELEVEN SLOTS ARE DEFINED TWICE AND THAT IS A KNOWN DEBT
 *
 * lib/keyword-placement.mjs in seo-system is the source of truth, read by the
 * blog gate and the on-page floor so a post and its page can never be held to
 * two ideas of what optimised means. A Worker cannot import from that repo, so
 * the slot list below is a RESTATEMENT. It will drift. The honest fix is to
 * generate this file's SLOTS from that module at deploy time; until then,
 * anybody changing one changes the other, and README.md says so.
 */

/* 20, measured, not chosen. The free plan allows 50 subrequests per
 * invocation and EVERY FETCH COSTS TWO, so the real ceiling is 25: on a live
 * run 22 pages succeeded, robots + sitemap + homepage made 25, and the next 18
 * threw "Too many subrequests". None of that reproduces in `wrangler dev
 * --local`, which has no ceiling at all.
 *
 * 20 leaves room for the three overhead fetches and a second sitemap. It is
 * also too few to see a whole grid -- DMT has 22 towns -- so `capped` is in the
 * response and the report must say so. A truncated crawl reports pages as never
 * built when we simply never looked, which is the one error that flatters us.
 *
 * Workers Paid raises the limit to 1000, i.e. ~500 pages. That is the fix. */
const MAX_PAGES = 20;          // see the subrequest ceiling above
const CONCURRENCY = 6;
const FETCH_TIMEOUT_MS = 6000;

/* THE FULL CRAWL, AND WHY IT CAN NEVER BE REACHED FROM THE PUBLIC ENDPOINT.
 *
 * Everything above is the free plan's ceiling, and it binds only inside a
 * Worker. The same `audit()` run from Node has no subrequest limit at all, so
 * seo-system imports this file and calls it with `{ full: true }`: every
 * sitemap the site declares, then every internal link on every page read,
 * until nothing new turns up. That is the nightly audit sales calls from, and
 * a sales rep repeating "we read 20 of your 143 pages" is not a talk track.
 *
 * One crawler, two hosts. Writing a second crawler for the nightly run would
 * put two readers on one website, and two readers disagree inside a fortnight.
 *
 * The HTTP handler never passes options through, so a visitor cannot ask the
 * Worker for a full crawl and spend the subrequest ceiling on one request. */
let LIMITS = { maxPages: MAX_PAGES, sitemapBudget: 3, follow: false, timeoutMs: FETCH_TIMEOUT_MS, retry: false };
function limitsFor(opts) {
  if (!opts || !opts.full) {
    return { maxPages: MAX_PAGES, sitemapBudget: SITEMAP_FETCH_BUDGET, follow: false, timeoutMs: FETCH_TIMEOUT_MS, retry: false };
  }
  return {
    /* A bound on run time, not a sample. Reaching it sets `capped` exactly
     * as the 20-page cap does, so a report can never read a truncated full
     * crawl as a complete one. */
    maxPages: Number(opts.maxPages) > 0 ? Number(opts.maxPages) : 20000,
    sitemapBudget: Number(opts.sitemapBudget) > 0 ? Number(opts.sitemapBudget) : 500,
    follow: opts.follow !== false,
    timeoutMs: Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 15000,
    /* A timeout or a 5xx is the network's answer, not the site's. Asked once
     * more before it is recorded, because "this page is broken" is a claim a
     * sales rep will repeat to the owner. */
    retry: true,
    /* A bound on wall time for an unattended run. Reaching it sets `capped`,
     * like the page bound, so it can never read as a complete crawl. */
    maxSeconds: Number(opts.maxSeconds) > 0 ? Number(opts.maxSeconds) : 0,
    onProgress: typeof opts.onProgress === 'function' ? opts.onProgress : null,
  };
}
/* Files that are not pages. A link to a PDF is not a page to grade, and
 * assessing one reports a blank page with no title. */
const NOT_A_PAGE = /\.(pdf|jpe?g|png|gif|webp|avif|svg|ico|bmp|tiff?|zip|rar|7z|gz|docx?|xlsx?|pptx?|csv|mp4|mov|webm|mp3|wav|m4a|ics|xml|txt|css|js|json|woff2?|ttf|eot)$/i;
const UA = 'NewLifeSEOAudit/1.0 (+https://newlifemarketing.ca/seo-audit/)';

/* ---------------------------------------------------------------------------
 * IS THIS A CATALOGUE? A RESTATEMENT, AND IT IS THE SAME DEBT AS SLOTS.
 *
 * seo-system's optimization/seo-audit/scripts/profile-gate.mjs is the source
 * of truth for this grammar and for the two thresholds below. A Worker cannot
 * import from that repo, so this is a restatement and it WILL drift. Anybody
 * changing one changes the other. The gate carries the same warning pointing
 * back here, and it records a disagreement rather than silently preferring
 * its own answer, so drift surfaces in a run report instead of in a client's
 * PDF.
 *
 * What it is FOR here is narrower than what the gate does. The gate decides
 * which audit gets written. This decides which twenty pages are worth
 * fetching, which has to happen before anything has been read.
 * ------------------------------------------------------------------------ */
  /* 'store' used to be here, and the product check runs first, so a bare
   * /store/ read as a single product. On the Magento retailer this was
   * measured against it is the store LOCATOR, which the key-page rule now
   * picks up -- a page carrying the NAP, which the audit wants to read. */
const PRODUCT_SEGMENTS = new Set(['products', 'product', 'item', 'catalog', 'p']);
const COLLECTION_SEGMENTS = new Set([
  'collections', 'collection', 'categories', 'category', 'product-category',
  'product-tag', 'shop', 'brands', 'brand', 'range',
]);
const TRANSACTION_SEGMENTS = new Set([
  'cart', 'checkout', 'basket', 'bag', 'my-account', 'account', 'order-tracking', 'orders',
  /* Magento's SEARCH RESULTS page, which was sitting in the collection list.
   * It is not a category: it cannot rank, it should never be in a sitemap,
   * and counting it inflated the category total while spending a fetch on
   * an empty result set. */
  'catalogsearch',
]);
/* Tag, category, author and pagination URLs look exactly like posts in a
 * sitemap and are not posts. Counting them turned four articles into five on
 * the first real shop, and on a WordPress blog with tags it is the difference
 * between "no content programme" and "a healthy one" -- it inverts the
 * finding rather than nudging it. Same list as content-inventory.mjs in
 * seo-system; change both. */
const ARCHIVE_SEGMENTS = new Set([
  'tagged', 'tag', 'tags', 'category', 'categories', 'author', 'authors',
  'archive', 'archives', 'page', 'feed', 'rss', 'amp', 'print',
]);
const CONTENT_SEGMENTS = new Set([
  'blog', 'blogs', 'news', 'article', 'articles', 'guide', 'guides',
  'resource', 'resources', 'learn', 'insights', 'posts', 'stories', 'journal',
]);
/* Pages a shop has that are neither catalogue nor editorial, and that the
 * audit genuinely wants to see: they carry the NAP and the trust signals. */
const KEY_PAGE = /^(contact|about|about-us|locations?|stores?|visit|shipping|delivery|returns|faq|help)$/i;

/* Below twenty products, or below a third of the site, the catalogue is not
 * the main event and a shop is audited as the business it mostly is. Matches
 * profile-gate.mjs; change both. */
const CATALOGUE_FLOOR = 20;
const CATALOGUE_SHARE = 0.3;

function pathKind(pathname) {
  const segs = String(pathname || '').split('?')[0].split('#')[0]
    .split('/').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (!segs.length) return 'home';
  for (const seg of segs) if (TRANSACTION_SEGMENTS.has(seg)) return 'transaction';
  /* Read the LAST match, not the first: Shopify's
   * /collections/<c>/products/<p> is a product reached through a collection,
   * and counting it as a collection overstates the thing shops are short of. */
  let kind = null;
  for (const seg of segs) {
    if (PRODUCT_SEGMENTS.has(seg)) kind = 'product';
    else if (COLLECTION_SEGMENTS.has(seg)) kind = 'collection';
  }
  if (kind) return kind;
  if (CONTENT_SEGMENTS.has(segs[0])) {
    /* An archive anywhere below the root makes the whole URL an archive,
     * and so does a trailing page number. */
    for (const seg of segs.slice(1)) if (ARCHIVE_SEGMENTS.has(seg)) return 'archive';
    if (/^\d+$/.test(segs[segs.length - 1]) && segs.length > 2) return 'archive';
    /* Shopify names the blog itself: /blogs/news is the HUB and
     * /blogs/news/<slug> are its articles. Read naively, the hub counts as a
     * post -- which fills the one article slot with an index page and leaves
     * the hub slot empty, so the crawl reads no real article at all. Same
     * rule as content-inventory.mjs in seo-system; change both. */
    if (segs[0] === 'blogs') return segs.length > 2 ? 'article' : 'content-hub';
    return segs.length > 1 ? 'article' : 'content-hub';
  }
  if (segs.length === 1 && KEY_PAGE.test(segs[0])) return 'key';
  if (segs.length === 2 && segs[0] === 'pages' && KEY_PAGE.test(segs[1])) return 'key';
  return 'other';
}

/* Routes that only exist because shop software is installed. Magento and
 * its kin put these at the root whatever the catalogue URLs look like, so
 * they identify a shop even when nothing else does. */
const SHOP_SOFTWARE = new Set([
  'customer', 'sales', 'checkout', 'cart', 'catalogsearch', 'wishlist',
  'onepage', 'onestepcheckout', 'quickorder', 'multishipping', 'paypal',
]);
/* Root slugs a shop has that are not products, so a flat-URL catalogue is
 * not counted with the brochure pages mixed in. */
const NOT_A_PRODUCT = /^(about|about-us|contact|contact-us|blog|news|careers|jobs|privacy|terms|returns|shipping|delivery|faq|faqs|help|support|stores?|locations?|gift-?cards?|giftcard|wholesale|clearance|sale|new|brands?|copyright|accessibility|sitemap|search|login|register|account|wishlist|rewards|financing|warranty|press|media|affiliate|catalog(ue)?)$/i;

const FLAT_MIN_PAGES = 200;      // below this, a flat site is just a website
const FLAT_MAX_CLASSIFIED = 0.05; // the named grammar found essentially nothing

/* ONE CLASSIFIER FOR BOTH THE COUNT AND THE PICK. The census decides how
 * many products a site has; the picker decides which ones get fetched. When
 * those two disagree the report counts a catalogue it never sampled, so the
 * flat-URL rule lives here once rather than in each of them. */
function kindOf(url, flat) {
  const k = pathKind(url);
  if (!flat || k !== 'other') return k;
  const segs = String(url || '').split('/').filter(Boolean).map((x) => x.toLowerCase());
  if (!segs.length) return k;
  if (SHOP_SOFTWARE.has(segs[0]) || CONTENT_SEGMENTS.has(segs[0])) return 'other';
  if (segs.length === 1) return NOT_A_PRODUCT.test(segs[0]) ? 'other' : 'product';
  return 'collection';
}

function census(paths) {
  const c = { home: 0, product: 0, collection: 0, transaction: 0, article: 0,
    'content-hub': 0, archive: 0, key: 0, other: 0 };
  for (const u of paths) c[pathKind(u)] += 1;
  const total = paths.length || 1;
  let catalogue = c.product + c.collection;
  let flat = false;

  /* THE FLAT-URL CATALOGUE, AND IT IS NOT A RARE CASE.
   *
   * The grammar above is Shopify's and WooCommerce's: a /products/ or
   * /collections/ segment names what the page is. Magento, and any site on
   * a custom build, puts products at the ROOT -- /milano, /axis-linea --
   * and categories one or two levels down -- /bed-bath/bedding/pillows.
   * Nothing in the path says which is which.
   *
   * Measured on a real 6,464-page Magento store: 6,454 URLs fell through as
   * "other", the census said is_catalogue FALSE, and a shop with thousands
   * of products was sampled and audited as a service business. Declaring it
   * a shop on the form made it WORSE, not better -- every bucket was empty,
   * so the report would have stated, as fact, that the store has 1 product.
   *
   * What identifies it is not the catalogue URLs, which are unreadable, but
   * the shop SOFTWARE: /customer/account/, /sales/order/, /catalogsearch/
   * and /checkout/ exist because somebody installed a store. Those plus
   * scale are the test. Then depth does the splitting: a root slug that is
   * not a known brochure page is a product, and anything nested is a
   * category. That is a heuristic and is marked as one -- `flat: true` --
   * so a reader can tell a counted catalogue from an inferred one. */
  const hasShopSoftware = paths.some((u) => {
    const segs = String(u || '').split('/').filter(Boolean);
    return segs.length > 0 && SHOP_SOFTWARE.has(segs[0].toLowerCase());
  });
  if (hasShopSoftware && total >= FLAT_MIN_PAGES && (catalogue / total) < FLAT_MAX_CLASSIFIED) {
    flat = true;
    c.product = 0; c.collection = 0;
    for (const u of paths) {
      const k = kindOf(u, true);
      if (k === 'product') c.product += 1;
      else if (k === 'collection') c.collection += 1;
    }
    c.other = total - (c.product + c.collection + c.home + c.transaction
      + c.article + c['content-hub'] + c.archive + c.key);
    catalogue = c.product + c.collection;
  }

  return {
    ...c, catalogue, total, flat,
    share: Math.round((catalogue / total) * 1000) / 1000,
    is_catalogue: catalogue >= CATALOGUE_FLOOR && (catalogue / total) >= CATALOGUE_SHARE,
  };
}

/* What the visitor said they are, if they said anything. The form asks; the
 * crawl decides when they pick "not sure", which is the default. */
const DECLARED = {
  service: 'local_service', local_service: 'local_service',
  ecom: 'ecommerce', ecommerce: 'ecommerce',
  hybrid: 'hybrid', both: 'hybrid',
};

const ALLOWED_ORIGINS = [
  'https://newlifemarketing.ca',
  'https://www.newlifemarketing.ca',
  'http://127.0.0.1:8812',
  'http://localhost:8812',
];

function cors(origin) {
  const ok = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': ok,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };
}

const json = (body, status, origin) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json; charset=utf-8', ...cors(origin) },
});

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get('Origin') || '';
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(origin) });
    if (request.method !== 'POST') return json({ error: 'POST only' }, 405, origin);

    let body;
    try { body = await request.json(); }
    catch { return json({ error: 'Send JSON.' }, 400, origin); }

    let target;
    try { target = normaliseTarget(body.website); }
    catch (e) { return json({ error: e.message }, 400, origin); }

    /* Anyone can post any URL, so this is a crawler pointed at whatever the
     * internet asks it to crawl. Rate limiting belongs here before it is
     * public -- see README. Refusing our own site and obvious non-sites is the
     * floor, not the whole answer. */
    /* Our own site used to be refused here, and that was wrong twice over: it
     * is the one site we are plainly entitled to crawl, and it is the obvious
     * thing to type when checking whether the tool works at all. The refusal
     * was meant to stop the crawler being aimed at us, which is not something
     * we need protecting from -- the private-host and loopback refusals above
     * are the ones doing real work. */

    try {
      const result = await audit(target, env, body.profile);

      const lead = {
        website: target.origin,
        company: String(body.company || '').slice(0, 200),
        name: String(body.name || '').slice(0, 200),
        email: String(body.email || '').slice(0, 200),
        phone: String(body.phone || '').slice(0, 60),
        is_owner: body.is_owner === 'yes' ? 'yes' : body.is_owner === 'no' ? 'no' : '',
        /* The visitor's own answer to the first question, kept on the lead:
         * it is the single most useful qualifier on the form and sales reads
         * it before the report. */
        business_type: (result.profile && result.profile.declared) || '',
        sampled_as: (result.profile && result.profile.sampled_as) || '',
        at: new Date().toISOString(),
        pages_crawled: result.crawled,
        pages_found: result.discovered,
        services: (result.services || []).map((x) => x.name).join(', '),
        areas: (result.areas || []).map((x) => x.name).join(', '),
        tag: 'seo audit',
      };

      // The lead is worth keeping whatever the crawl found.
      if (env && env.AUDIT_LEADS) {
        await env.AUDIT_LEADS.put(
          `${new Date().toISOString()}-${target.hostname}`,
          JSON.stringify(lead),
          { expirationTtl: 60 * 60 * 24 * 365 },
        ).catch(() => {});
      }

      /* THE CRM, AND IT MUST NOT BE ABLE TO BREAK THE REPORT.
       *
       * GHL_WEBHOOK is a secret -- `wrangler secret put GHL_WEBHOOK` -- never a
       * file in this repo. Where it is unset, the audit still runs and still
       * returns; the lead simply is not forwarded, and `lead_sent` says so.
       *
       * waitUntil, not await: the visitor asked for a report, not for our CRM
       * to be reachable. A slow or broken webhook must not hold their report
       * back or fail it, which is the same rule as the KV write above. */
      let leadSent = null;
      if (env && env.GHL_WEBHOOK) {
        leadSent = 'queued';
        const send = fetch(env.GHL_WEBHOOK, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(lead),
        }).catch(() => {});
        if (ctx && ctx.waitUntil) ctx.waitUntil(send); else await send;
      }

      return json({ ...result, lead_sent: leadSent }, 200, origin);
    } catch (e) {
      return json({ error: String(e && e.message || e).slice(0, 300) }, 502, origin);
    }
  },
};

// ------------------------------------------------------------------ input --
function normaliseTarget(raw) {
  let v = String(raw || '').trim();
  if (!v) throw new Error('No website given.');
  if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
  let u;
  try { u = new URL(v); } catch { throw new Error('That does not look like a website address.'); }
  if (!/^https?:$/.test(u.protocol)) throw new Error('Only http and https.');
  if (!u.hostname.includes('.')) throw new Error('That does not look like a website address.');
  // No private hosts: a public endpoint that will fetch any URL must not be
  // usable to probe an internal network.
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/i.test(u.hostname)
      || /^172\.(1[6-9]|2\d|3[01])\./.test(u.hostname)
      || u.hostname.endsWith('.local') || u.hostname.endsWith('.internal')) {
    throw new Error('That address is not reachable from here.');
  }
  return u;
}

let SUBREQ = 0;
/* BEING TOLD TO SLOW DOWN, AND DOING IT.
 *
 * Shopify answers 429 once a crawl passes its rate limit, and keeps
 * answering it to every request until the crawl backs off. One retry after
 * five seconds was not backing off: on a 1,335-page card shop 694 pages came
 * back 429 and the audit read under half the store (2026-12-29). So a 429
 * slows the WHOLE crawl, not just the request that got it: every worker waits
 * out Retry-After (or a doubling pause), and requests are spaced from then on.
 * The crawl gets slower and finishes; it does not get faster and fail. */
const THROTTLE = { until: 0, spacing: 0 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(url, accept) {
  if (!LIMITS.retry) return getOnce(url, accept);
  let r;
  for (let attempt = 0; attempt < 6; attempt++) {
    r = await getOnce(url, accept);
    if (attempt) r.retried = true;
    if (r.status === 429) {
      const ra = Number(r.retryAfter);
      const secs = Math.min(90, ra > 0 ? ra : 5 * 2 ** attempt);
      THROTTLE.until = Math.max(THROTTLE.until, Date.now() + secs * 1000);
      THROTTLE.spacing = Math.min(3000, Math.max(400, THROTTLE.spacing * 2));
      continue;
    }
    if ((r.status === 0 || r.status >= 500) && attempt < 1) { await sleep(1500); continue; }
    return r;
  }
  return r;
}

/* A response with no headers object is a test stub, not a site; reading it
 * must not turn a good fetch into status 0. */
const header = (res, name) => (res && res.headers && typeof res.headers.get === 'function' ? res.headers.get(name) || '' : '');

async function getOnce(url, accept) {
  if (LIMITS.retry) {
    while (Date.now() < THROTTLE.until) await sleep(Math.min(1000, THROTTLE.until - Date.now()));
    if (THROTTLE.spacing) await sleep(THROTTLE.spacing);
  }
  SUBREQ++;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), LIMITS.timeoutMs);
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: accept || 'text/html,*/*' },
    });
    const text = res.ok ? await res.text() : '';
    return {
      ok: res.ok, status: res.status, url: res.url, text,
      type: header(res, 'content-type'),
      robots: header(res, 'x-robots-tag'),
      retryAfter: header(res, 'retry-after'),
    };
  } catch (e) {
    return { ok: false, status: 0, url, text: '', why: String(e && e.message || e).slice(0, 120) };
  } finally { clearTimeout(t); }
}

// ------------------------------------------------------------------ crawl --
/* Spread k picks evenly across a list instead of taking the first k.
 * Alphabetical order is not a sample: the first six products of a card shop
 * are six variations on the same thing, and reading them tells you about one
 * corner of the catalogue. An even stride costs nothing and covers it. */
function spread(list, k) {
  if (k <= 0 || !list.length) return [];
  if (list.length <= k) return list.slice();
  /* k of 1 divides by k-1 and lands on list[NaN], which is undefined, which
   * becomes a fetch of the string "undefined". Caught by the test the first
   * time it ran: the single article slot was filling with nothing. */
  if (k === 1) return [list[0]];
  const out = [];
  for (let i = 0; i < k; i++) out.push(list[Math.round((i * (list.length - 1)) / (k - 1))]);
  return [...new Set(out)];
}

/* WHICH TWENTY PAGES, ON A CATALOGUE.
 *
 * The rank-then-slice below this is right for a trade, where twenty pages is
 * most of the site and the question is "did they build a page per service".
 * On a shop it spends the whole budget on whatever sorts first. Measured on a
 * real 716-page card shop: sixteen brochure pages, three products and a blog
 * index, so the audit graded three of six hundred and seventy product pages
 * and said nothing about the catalogue at all.
 *
 * The strata are chosen by what each kind of page can tell you. Collections
 * get the largest share because they are the money pages of a shop and the
 * ones most often left as a bare grid of tiles. Products get a strided sample
 * because the failure there is systemic -- one templated meta description
 * across the catalogue -- so six spread across the range answer the question
 * that six consecutive ones cannot. Key pages carry the NAP. One article
 * tells you whether the content is real.
 *
 * Unused budget flows on, so a shop with four collections does not waste
 * four slots. */
function pickForCatalogue(urls, budget, flat) {
  const by = { home: [], collection: [], product: [], key: [], article: [],
    'content-hub': [], archive: [], other: [], transaction: [] };
  for (const u of urls) {
    let k;
    try { k = kindOf(new URL(u).pathname, flat); } catch { k = 'other'; }
    (by[k] || by.other).push(u);
  }
  const PLAN = [
    ['home', 1], ['collection', 8], ['product', 6], ['key', 3], ['article', 1], ['content-hub', 1],
  ];
  const picked = [];
  let spare = 0;
  for (const [kind, want] of PLAN) {
    const take = Math.min(want + spare, by[kind].length);
    /* Home and the hubs are not sampled: there is one of each and it is the
     * one you want. Everything else is strided. */
    picked.push(...(kind === 'home' || kind === 'content-hub'
      ? by[kind].slice(0, take) : spread(by[kind], take)));
    spare = Math.max(0, want + spare - take);
  }
  /* Whatever is left over goes to pages of no particular kind, shallowest
   * first, and then to more products -- never to cart or checkout, which
   * cannot rank and are a finding rather than a page to grade. */
  const rest = [...by.other].sort((a, b) => a.length - b.length);
  const seen = new Set(picked);
  for (const u of [...rest, ...by.product, ...by.collection, ...by.article]) {
    if (picked.length >= budget) break;
    if (!seen.has(u)) { picked.push(u); seen.add(u); }
  }
  return picked.slice(0, budget);
}

async function audit(target, env, declaredRaw, opts) {
  LIMITS = limitsFor(opts);
  THROTTLE.until = 0; THROTTLE.spacing = 0;
  SVC_DROPPED = [];
  MAP_TRIES = [];
  BRAND_FROM_HOST = String(target.hostname).replace(/^www\./i, '').split('.')[0] || '';
  SUBREQ = 0;
  /* RESOLVE THE CANONICAL ORIGIN FIRST, AND SPEND ONE SUBREQUEST DOING IT.
   *
   * Measured on the first live run: a visitor types dmtbuilding.ca, every page
   * on that host 301s to www.dmtbuilding.ca, and a redirect is a SECOND
   * subrequest. 40 pages became 80 against the free plan's ceiling of 50, so
   * 17 of 40 fetches failed -- and the failures were silent, because failed
   * pages are dropped from the report. The areas went from 18 to 9 and the
   * report would have told a builder they had never built nine towns we simply
   * never looked at. A crawl that flatters us by losing pages is the worst
   * failure this tool has.
   *
   * Locally none of this showed: there is no subrequest ceiling in `wrangler
   * dev --local`. The ceiling only exists in production, which is the whole
   * reason "it works on my machine" is not a test of a Worker.
   *
   * So: follow the homepage once, adopt wherever it lands, crawl there. Every
   * later fetch then costs one subrequest instead of two, and the report names
   * the origin it actually audited rather than the one that was typed. */
  const first = await get(target.origin + '/');
  let origin = target.origin;
  if (first.ok && first.url) {
    try {
      const landed = new URL(first.url);
      if (sameSite(landed.href, target.origin) || landed.hostname.replace(/^www\./, '') === target.hostname.replace(/^www\./, '')) {
        origin = landed.origin;
      }
    } catch { /* keep what was typed */ }
  }

  /* A SITEMAP IS A CLAIM, NOT AN INVENTORY. Union it with the links on the home
   * page, always -- not only when the sitemap is empty.
   *
   * Measured on our own site: sitemap.xml lists 11 service pages and the site
   * has 17. Google Ads, SEO, Social Media, Creative Production, CRM and
   * Websites all return 200 and all are missing from it, so the audit reported
   * 11 services and was reading correctly from a file that was wrong. A
   * stale or partial sitemap is one of the commonest faults on a trades site --
   * it is the kind of thing this tool is FOR -- so depending on it alone meant
   * the sites with the problem got the worst reading of it.
   *
   * The home page costs nothing: it is already fetched to resolve the origin.
   * Its menu is what a visitor navigates by and what Google follows, and when
   * the two disagree the union is the honest answer. */
  const fromMap = await fromSitemaps(origin);
  const linked = [];
  if (first.ok && first.text) {
    for (const m of String(first.text).matchAll(/<a [^>]*href=["']([^"'#]+)["']/gi)) {
      try { linked.push(new URL(m[1], origin).toString().split('#')[0]); } catch { /* skip */ }
    }
  }
  const mapUrls = fromMap.urls;
  let urls = mapUrls.concat(linked);
  let source = mapUrls.length >= 2 ? (linked.length ? 'sitemap + links' : 'sitemap') : 'links';

  if (urls.length < 2) {
    urls = await fromLinks(origin, first);
    source = 'links';
  }
  /* A crawl that never read a sitemap knows the site only through the home
   * page's own links, which is a fraction of any real site. That is a floor
   * too, and a louder one. */
  const censusComplete = fromMap.complete && source !== 'links';

  /* One site, one address for each page. A sitemap written as http:// on a
   * site that now answers on https:// (or with www, or without) named every
   * page twice, so each was read twice, counted as two pages sharing a title,
   * and reported missing from its own sitemap (muskokahydrovac.com,
   * 2026-12-29). Every same-site URL moves onto the origin the homepage
   * actually answered on before anything is compared. */
  urls = dedupe(urls.map((u) => onOrigin(u, origin))).filter((u) => sameSite(u, origin));

  /* PRIORITISE BEFORE CAPPING. A sitemap is usually alphabetical, so slicing
   * the first 40 spent them on /about/ and /blog/* and never reached
   * /services/* at all -- measured on a real builder's site, which returned
   * "Ajax Home Builders" as a service and no services whatsoever. The cap has
   * to take the pages that answer the question, not the pages that sort first. */
  const rank = (u) => {
    const seg = new URL(u).pathname.replace(/\/+$/, '').split('/').filter(Boolean);
    if (seg.length === 0) return 0;                                    // home
    if (/^services?$/i.test(seg[0])) return seg.length > 1 ? 1 : 2;    // service pages
    if (AREA_WORDS.test(seg[0])) return seg.length > 1 ? 1 : 2;        // area pages
    /* `blogs` plural was missing, and it is Shopify's own: every /blogs/*
     * URL therefore ranked as a money page and ate crawl budget on a shop. */
    if (/^(blog|blogs|news|article|articles|post|posts|tag|tags|category|categories|author)$/i.test(seg[0])) return 9;
    if (NOT_A_SERVICE.test(seg[0])) return 7;   // furniture and theme demos, last
    return 3 + Math.min(seg.length - 1, 3);                            // money-ish, shallow first
  };
  urls.sort((a, b) => rank(a) - rank(b) || a.length - b.length);

  /* How many pages the site HAS, kept before the slice. Without it the report
   * can say "we read 20" but not "of 41", and "20 of 41" is the difference
   * between a partial audit and one that looks complete. */
  const discovered = urls.length;
  /* AT LEAST, NOT EXACTLY. When a declared sitemap could not be read, or
   * the budget ran out, `discovered` and every count drawn off it are
   * floors. The report prints "6,000+" rather than "6,000", because the
   * estate's own rule says missing data may not become a number. */
  const discoveredExact = censusComplete;
  let capped = urls.length > LIMITS.maxPages;
  /* EVERY URL THE SITE HAS, as paths, kept whole. Two different questions are
   * being answered here and only one of them is expensive:
   *
   *   does the page EXIST?   -> is it in this list. Free, complete, uncapped.
   *   is the page ANY GOOD?  -> needs the HTML. 20 pages, and that is the cap.
   *
   * Conflating them is what made the report dishonest. The grid was matched
   * against the 20 CRAWLED pages, so on a 145-page site a real page we simply
   * had not fetched came back as "missing" -- and "missing" is the word that
   * sells the service. Most of DMT's grid was being reported as unbuilt when
   * it was built and merely unread. */
  const sitemap = [...new Set(urls.map((u) => { try { return new URL(u).pathname; } catch { return null; } }).filter(Boolean))];

  /* WHICH KIND OF SITE, DECIDED BEFORE THE BUDGET IS SPENT.
   *
   * It has to happen here and not after the crawl, because it changes which
   * pages get fetched and there is no second chance at that. The visitor's
   * own answer wins where they gave one; "not sure" is the form's default and
   * the census decides. */
  const declared = DECLARED[String(declaredRaw || '').toLowerCase().trim()] || null;
  const shape = census(sitemap);
  const asCatalogue = declared
    ? (declared === 'ecommerce' || declared === 'hybrid')
    : shape.is_catalogue;

  /* A full crawl reads everything, so there is nothing to choose between and
   * the catalogue sampler is not needed. */
  urls = LIMITS.follow ? urls.slice()
    : asCatalogue ? pickForCatalogue(urls, LIMITS.maxPages, shape.flat) : urls.slice(0, LIMITS.maxPages);
  // The home page is the one URL that must be in every crawl.
  const homeIn = urls.some((u) => { try { return new URL(u).pathname.replace(/\/+$/, '') === ''; } catch { return false; } });
  if (!homeIn) urls.unshift(origin + '/');

  /* The homepage HTML is kept, not just assessed. The nav is the one place a
   * site states which pages are services and which are areas in its owner's
   * own words, and a parsed page summary has thrown that away. */
  let homeHtml = first.ok ? first.text : '';
  let hubHtml = '';
  /* FOLLOWING LINKS, ON A FULL CRAWL ONLY. Every page read hands over its
   * internal links, and any not already known join the queue. Each new URL
   * remembers the first page that linked to it, so a dead one can be reported
   * as "this page links to a page that does not exist" with both ends named,
   * which is a thing an owner can check in ten seconds. */
  const known = new Set(urls.map(urlKey));
  const initial = new Set(known);
  const linkedFrom = new Map();
  const landed = new Set();
  const assets = [];
  const harvest = (from, html) => {
    if (!LIMITS.follow) return;
    for (const m of strip(html).matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)) {
      let abs;
      try { abs = new URL(decode(m[1]), origin + from).toString().split('#')[0]; } catch { continue; }
      /* query strings are dropped by urlKey anyway; dropping them here keeps
       * the Shopify rewrite below working on a clean path. */
      if (!/^https?:/i.test(abs) || !sameSite(abs, origin)) continue;
      abs = onOrigin(abs, origin);
      let pn;
      try { pn = new URL(abs).pathname; } catch { continue; }
      if (NOT_A_PAGE.test(pn) || kindOf(pn, shape.flat) === 'transaction') continue;
      /* Cloudflare's own endpoints. /cdn-cgi/l/email-protection is the link
       * its email obfuscation writes into the page; it 404s to a crawler and
       * works in a browser, so following it reports a broken link that is not
       * one. Measured on a real prospect, 2026-12-29. */
      if (/^\/cdn-cgi\//i.test(pn)) continue;
      /* CRAWL TRAPS, AND THE ONE PLATFORM WHOSE TRAP IS UNAMBIGUOUS. Shopify
       * serves every product at /products/<p> AND at
       * /collections/<c>/products/<p> for every collection it sits in, and
       * every tag filter at /collections/<c>/<tag>. Followed literally, a
       * 700-product shop became an open-ended crawl. The first is the same
       * page (Shopify's own canonical says so) and is read once at its real
       * address; the second is a filtered view, not a page, unless the
       * sitemap lists it. */
      const shop = pn.match(/^\/collections\/[^/]+\/products\/([^/]+)\/?$/i);
      if (shop) abs = origin + '/products/' + shop[1];
      else if (/^\/collections\/[^/]+\/[^/]+\/?$/i.test(pn) && !initial.has(urlKey(abs))) continue;
      const k = urlKey(abs);
      if (!linkedFrom.has(k)) linkedFrom.set(k, from);
      if (known.has(k)) continue;
      known.add(k);
      queue.push(k);
    }
  };
  const readOne = async (u) => {
    // The homepage is already in hand from the origin resolution above. Fetching
    // it twice would spend a subrequest to learn nothing.
    if (path(u) === '/' && homeHtml) { landed.add(urlKey(origin + '/')); harvest('/', homeHtml); return assess('/', homeHtml); }
    const res = await get(u);
    if (!res.ok || !res.text) return { url: path(u), status: res.status, error: true, why: res.why, retried: !!res.retried };
    if (LIMITS.follow) {
      /* Two URLs that redirect to one page are one page, read once. */
      const lk = urlKey(res.url || u);
      if (landed.has(lk)) return { url: path(u), duplicate_of: path(res.url), skip: true };
      landed.add(lk);
      if (res.type && !/html/i.test(res.type)) { assets.push(path(u)); return { url: path(u), skip: true, asset: true }; }
      if (res.url && !sameSite(res.url, origin)) return { url: path(u), skip: true, offsite: res.url };
    }
    if (path(u) === '/') homeHtml = res.text;
    if (HUB_PATH.test(path(u))) hubHtml = res.text;
    const a = assess(path(u), res.text);
    /* A PAGE THAT NAMES ANOTHER AS CANONICAL IS A COPY OF IT. Its links are
     * the original's links, so harvesting them again is how a crawl walks
     * into a trap; and reporting two pages that "share a title" when one
     * declares itself a copy of the other is reporting the fix as a fault.
     * The original is queued instead, and the copy is marked. */
    let canon = null;
    if (LIMITS.follow && a.tech && a.tech.canonical) {
      try {
        const c = new URL(a.tech.canonical, res.url || u).toString();
        if (sameSite(c, origin) && urlKey(c) !== urlKey(res.url || u)) canon = c;
      } catch { /* a malformed canonical is just ignored */ }
    }
    if (canon) {
      a.canonical_to = path(canon);
      const ck = urlKey(canon);
      if (!known.has(ck)) { known.add(ck); queue.push(ck); }
    } else {
      harvest(path(res.url || u), res.text);
    }
    if (res.robots) a.x_robots = res.robots.toLowerCase();
    if (res.url && urlKey(res.url) !== urlKey(u)) a.redirected_to = path(res.url);
    return a;
  };
  const queue = urls.map(urlKey);
  let pages = [];
  let fetched = 0;
  const t0 = Date.now();
  while (queue.length && fetched < LIMITS.maxPages
    && !(LIMITS.maxSeconds && (Date.now() - t0) / 1000 > LIMITS.maxSeconds)) {
    if (LIMITS.onProgress) LIMITS.onProgress({ fetched, queued: queue.length, known: known.size });
    const batch = queue.splice(0, Math.min(queue.length, LIMITS.maxPages - fetched, LIMITS.follow ? 60 : queue.length));
    fetched += batch.length;
    pages.push(...await mapLimit(batch, CONCURRENCY, readOne));
  }
  if (LIMITS.follow) {
    capped = queue.length > 0;
    FULL_SKIPPED = pages.filter((p) => p.skip).length;
    pages = pages.filter((p) => !p.skip);
    for (const p of pages) if (p.error) p.linked_from = linkedFrom.get(urlKey(origin + p.url)) || null;
    /* What the links found that the sitemap did not list. Only meaningful
     * when a sitemap was actually read; a site with none has every page here. */
    const added = [...known].filter((k) => !initial.has(k));
    for (const k of added) { try { const pn = new URL(k).pathname; if (!sitemap.includes(pn)) sitemap.push(pn); } catch { /* skip */ } }
    FULL = {
      mode: 'full',
      links_followed: true,
      queued_unread: queue.length,
      not_in_sitemap: mapUrls.length >= 2
        ? pages.filter((p) => !p.error && !initial.has(urlKey(origin + p.url))).map((p) => p.url)
        : null,
      assets_skipped: assets.length,
      /* Whether the site told us to slow down. A crawl that finished under a
       * throttle is fine; one that still has 429s in `unreadable` is not
       * complete, and the notes say so. */
      throttled: THROTTLE.spacing > 0,
      rate_limited: pages.filter((p) => p.error && p.status === 429).length,
    };
  } else {
    FULL = { mode: 'sample', links_followed: false };
  }

  const good = pages.filter((p) => !p.error);
  /* THE RULES PROPOSE, THE MODEL DISPOSES.
   *
   * Suppressing the URL passes whenever the model answered was an overcorrection
   * and it cost real data: DMT's 34 service-area pages -- 34 towns with 34 real
   * pages behind them -- collapsed to the two its homepage happens to name. A
   * URL is evidence. /home-additions-barrie/ existing IS a Barrie page, whether
   * or not a sentence anywhere says Barrie.
   *
   * The junk was never the URLs either; it was blog slugs read as towns, and
   * telling a place from a blog topic is a reading job. So the rules run first
   * and hand their candidates over, and the model keeps the real places, drops
   * "Mulch", and adds whatever the prose names that no URL did. */
  /* ASK THE PAGES WHAT THEY ARE. This is the primary path now; the name-to-slug
   * machinery below it is the fallback for when there is no model to ask. */
  const labels = await labelPages(env, good, sitemap, origin);
  const pre = detectGrid(good, homeHtml, sitemap, hubHtml, null, null, null);
  /* BOTH READS, AND THEY ANSWER DIFFERENT QUESTIONS.
   *
   * Labelling the pages says what EXISTS. It cannot say what is missing,
   * because a town with no page has no page to label -- and the towns with no
   * page are the entire product. The landscaper names Midhurst, Innisfil and
   * Wasaga on its home page and has a page for none of them, which is the
   * finding and was invisible to the labeller.
   *
   * So the page reader supplies the roster of places the business claims, and
   * the labeller supplies which of them have a page. */
  const read = await readWithModel(env, homeHtml, hubHtml, origin, pre.areas.map((a) => a.name), sitemap);
  /* What the site's own menu calls each page, keyed by slug. */
  const linkText = new Map();
  if (first.ok && first.text) {
    for (const m of String(first.text).matchAll(/<a [^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
      /* A MENU ITEM IS ITS TITLE, NOT ITS TITLE PLUS ITS TEASER. A mega-menu
       * link holds a title span and a sentence selling it, so taking the whole
       * anchor produced "Meta Ads Facebook & Instagram funnels". Where the
       * anchor has child elements the first one is the title; where it has
       * none, the anchor's own text is. Trailing arrows go either way. */
      const inner = m[2];
      // The backreference is built as a string and compiled: a backslash-one
      // typed through a shell heredoc arrives here as the control character
      // 0x01 and matches nothing, silently. Same class of fault as the
      // backspace that check-no-control-chars.mjs exists to catch.
      const FIRST_EL = new RegExp('<([a-z]+)[^>]*>([^]*?)<[/]' + String.fromCharCode(92) + '1>', 'i');
      const firstEl = inner.match(FIRST_EL);
      const src = firstEl ? firstEl[2] : inner;
      const t = decode(String(src).replace(/<[^>]+>/g, ' '))
        .replace(/[→»>]+\s*$/, '')
        .replace(/\s+/g, ' ').trim();
      if (!t || t.length > 48) continue;
      // "See the full stack" is a link to a service page, not the name of one.
      if (NOT_A_LABEL.test(t)) continue;
      try {
        const seg = new URL(m[1], origin).pathname.replace(/\/+$/, '').split('/').filter(Boolean);
        const k = seg[seg.length - 1];
        if (k && !linkText.has(k)) linkText.set(k, t);
      } catch { /* skip */ }
    }
  }

  const grid = labels ? gridFromLabels(labels) : detectGrid(good, homeHtml, sitemap, hubHtml, read, pre, linkText);

  /* A SERVICES FOLDER BEATS THE MODEL. When a site files its services under
   * /services/<name>/, the site has said what its services are, in its own
   * structure, and no reading of the prose can know better. The labeller
   * overrode it anyway: on our own site, eleven real services under
   * /services/ came back as "Demand Generation, Paid Ads, Google Ads, Ads"
   * (2026-12-29), while the markup rules, with no model at all, read all
   * eleven correctly. The model still supplies areas and the services of a
   * site that has no such folder; where it agrees, its page match is kept. */
  if (labels) preferServicesTree(grid, pre, linkText);

  if (labels && read) {
    const seen = new Set(grid.areas.map((a) => a.slug));
    const kc = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    /* THREE SOURCES OF TOWN, AND THE LABELLER IS THE NARROWEST.
     *
     * It only sees the ~90 urls that fit one answer, and only labels what it
     * can finish, so on a 145-page site DMT's towns fell from 36 to 18 when
     * labelling replaced the url passes. That is a regression and it is the
     * expensive direction: a town that is never listed cannot be reported as
     * missing, and the missing ones are the product.
     *
     * So all three go in: what the pages say they are, what the prose names,
     * and the url-derived candidates the model did not reject as non-places. */
    const add = (name, from) => {
      const k = kc(name);
      if (k && !seen.has(k) && grid.areas.length < 60) {
        seen.add(k);
        grid.areas.push({ slug: k, name, from, own: null });
      }
    };
    for (const name of read.areas) add(name, 'named on your site');
    for (const a of pre.areas) {
      if (!read.notPlaces || !read.notPlaces.has(String(a.name).toLowerCase())) add(a.name, a.from);
    }
  }
  /* ON A CATALOGUE, `areas` AND `cells` ARE NOISE AND ARE EMPTIED HERE.
   *
   * The area reader looks for proper nouns a business says it serves. Pointed
   * at a card shop it returned Solgaleo, Squishmallows, Toploaders and Hange
   * -- a Pokemon, a plush-toy brand, a card supply and an anime character --
   * as towns, and the report offered to build a landing page for each. It was
   * reading exactly as designed against input it had never been shown.
   *
   * seo-system's audit already ignores these fields on a catalogue, so this
   * is belt and braces, and it is worth having both: the free report on the
   * public page reads this response directly, and anything that never
   * receives the list cannot print it. What is NOT emptied is `services` -- a
   * shop really can sell services, and grading and live breaks are two of
   * them on the site this was measured against. */
  /* EVERY PAGE CARRIES WHAT THE CRAWL DECIDED IT IS.
   *
   * Without this the report has to work it out again from the URL, and the
   * first version of the public page did exactly that with a Shopify-shaped
   * regex: on the flat-URL Magento store it matched nothing, so the report
   * said "Category H1s 0 / 0" underneath a heading announcing 273 category
   * pages. The crawl writes, the template reads -- the same rule that keeps
   * the PDF and the screen agreeing. */
  for (const p of good) p.ckind = kindOf(p.url, shape.flat);

  const areasOut = asCatalogue ? [] : grid.areas;
  const cellsOut = asCatalogue ? null : (grid.cells || null);

  return {
    origin,
    discovered_by: source,
    /* WHAT KIND OF BUSINESS, AND HOW WE KNOW. Read by the public report to
     * decide which of the two it is rendering, and carried into the JSON so
     * seo-system can see what this crawl believed. The gate over there is
     * still the authority on the verdict; when the two disagree it records
     * the disagreement rather than quietly preferring itself. */
    profile: {
      value: declared || (shape.is_catalogue ? 'ecommerce' : null),
      source: declared ? 'declared' : (shape.is_catalogue ? 'inferred' : 'inferred'),
      declared,
      sampled_as: asCatalogue ? 'catalogue' : 'service',
      census: shape,
      areas_suppressed: asCatalogue && grid.areas.length > 0 ? grid.areas.length : 0,
    },
    crawled: good.length,
    failed: pages.length - good.length,
    capped,
    cap: LIMITS.maxPages,
    crawl: FULL,
    /* On a full crawl every known URL was either read, failed, or turned out
     * to be a redirect twin, a file or an off-site hop; those last three are
     * not pages and are not counted as ones. Unread URLs left in a capped
     * queue are counted, because they exist. */
    discovered: LIMITS.follow ? known.size - FULL_SKIPPED : discovered,
    /* False means `discovered`, and every structural count below it, is a
     * FLOOR. Printing it as a total is how one site was reported at 6,464
     * pages on one run and 326 on the next, an hour apart. */
    discovered_exact: discoveredExact,
    sitemaps: {
      declared: fromMap.declared,
      read: fromMap.read,
      failed: fromMap.failed,
      truncated: fromMap.truncated,
    },
    sitemap,
    read_by: labels ? 'pages labelled by model' : read ? 'model, name matched' : 'markup rules',
    label_why: LABEL_WHY,
    /* WHY THE WEAK ANSWER, IN THE RESPONSE. Out of quota, the audit falls back
     * to the markup rules and quietly returns 3 services where there are 13.
     * A degraded run that looks like a normal one is the exact failure this
     * estate has a rule against -- silence is never green -- so the reason
     * travels with the report and the page says it on screen. */
    degraded: labels ? null : (LABEL_WHY || 'the reader was unavailable'),
    // Which page is which cell, read off the pages themselves.
    cells: cellsOut,
    /* The pages that could not be read, with their status. Silent drops are
     * what let 17 failed fetches read as "nine towns you never built". */
    subrequests: SUBREQ,
    unreadable: pages.filter((p) => p.error).map((p) => ({
      url: p.url, status: p.status, why: p.why,
      ...(LIMITS.follow ? { linked_from: p.linked_from || null, retried: !!p.retried } : {}),
    })),
    footer_nap: good.some((p) => p.footer_nap),
    nap: {
      name: good.some((p) => p.nap && p.nap.name),
      address: good.some((p) => p.nap && p.nap.address),
      phone: good.some((p) => p.nap && p.nap.phone),
    },
    services: grid.services,
    /* What the model said, kept when the services folder overruled it, so a
     * disagreement can be seen rather than silently resolved. */
    ...(grid.services_from_model ? { services_from_model: grid.services_from_model } : {}),
    areas: areasOut,
    pages: good,
  };
}

/* What robots.txt and the sitemaps answered. Kept so a failure can say whether
 * ONE page is missing or the whole host is refusing us -- those are different
 * answers and the report used to give neither. */
let MAP_TRIES = [];

/* How many sitemap documents one crawl may fetch. The ceiling is 25 effective
 * subrequests: robots (1), the home page (1) and MAX_PAGES leave exactly this
 * many. It is a hard budget, not a preference. */
const SITEMAP_FETCH_BUDGET = 3;
/* A bound on memory, not on honesty. Hitting it marks the read partial. */
const MAX_SITEMAP_URLS = 50000;

/* WHAT THE SITE SAYS IT HAS, AND HOW MUCH OF THAT WE ACTUALLY GOT.
 *
 * The second half is the point, and it was missing. This used to stop as
 * soon as it held MAX_PAGES * 2 URLs and to skip a sitemap that failed with
 * `continue`, saying nothing either way. Both are silent, and together they
 * made the reported page count arbitrary.
 *
 * Measured on a real Magento retailer whose robots.txt declares three
 * sitemaps -- cms (21 URLs), product (6,141) and category:
 *
 *   one run read cms + product, hit the 40-URL break, and reported 6,464
 *   the next run had product fail, skipped it in silence, and reported 326
 *
 * Same site, same hour, a twentyfold difference in a number the report
 * prints as a fact about the business, and on the catalogue audit that same
 * list is where "6,174 products" comes from. A number that moves like that
 * is not a measurement.
 *
 * So: attempt every sitemap the site declares, within the budget, and return
 * what was attempted against what succeeded. A caller that cannot read all
 * of them has a FLOOR, not a total, and has to say so. */
async function fromSitemaps(origin) {
  const robots = await get(origin + '/robots.txt', 'text/plain');
  MAP_TRIES.push(robots);
  let maps = [...String(robots.text).matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  let fromRobots = maps.length > 0;
  if (!maps.length) maps = [origin + '/sitemap.xml', origin + '/sitemap_index.xml'];

  const out = [];
  const seen = new Set();
  const failed = [];
  let declared = maps.length;
  let read = 0;
  let spent = 0;
  let truncated = false;

  const locsIn = (text) => [...String(text).matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((x) => x[1]);

  for (const m of maps) {
    if (seen.has(m)) continue;
    /* Out of budget is not the same as read, and the difference is the whole
     * point of this function now. */
    if (spent >= LIMITS.sitemapBudget) { truncated = true; break; }
    seen.add(m);
    const r = await get(m, 'application/xml,text/xml');
    spent += 1;
    MAP_TRIES.push(r);
    /* The default guesses are guesses: /sitemap_index.xml missing on a site
     * that never claimed to have one is not a failure to report. */
    if (!r.ok) { if (fromRobots) failed.push({ url: m, status: r.status }); continue; }
    read += 1;
    const locs = locsIn(r.text);
    if (/<sitemapindex/i.test(r.text)) {
      declared += locs.length - 1;   // the index itself is not a page list
      for (const child of locs) {
        if (seen.has(child)) continue;
        if (spent >= LIMITS.sitemapBudget) { truncated = true; break; }
        seen.add(child);
        const c = await get(child, 'application/xml,text/xml');
        spent += 1;
        if (!c.ok) { failed.push({ url: child, status: c.status }); continue; }
        read += 1;
        out.push(...locsIn(c.text));
        if (out.length >= MAX_SITEMAP_URLS) { truncated = true; break; }
      }
    } else {
      out.push(...locs);
    }
    if (out.length >= MAX_SITEMAP_URLS) { truncated = true; break; }
  }

  return {
    urls: out,
    /* `complete` is the only field a caller should branch on. False means the
     * URL list is a floor and no total drawn from it may be stated as one. */
    complete: !truncated && failed.length === 0 && read > 0,
    declared,
    read,
    failed,
    truncated,
  };
}

/* SAY WHICH FAILURE IT WAS.
 *
 * This threw one sentence -- "Could not load that website." -- for a DNS
 * failure, a timeout, a 404, and an edge that refuses anything that is not a
 * browser. Four causes, four different things the reader should do, and the
 * report named none of them. The status was already in hand from `get` and was
 * being dropped on the floor.
 *
 * Measured on a real prospect, 2026-11-12: the site answered 200 to this
 * crawler's own user agent from a laptop, the crawl failed anyway, and nothing
 * in the output could say the host had refused the Worker. A tool whose only
 * failure message is "could not load" cannot be debugged from its own output. */
function whyUnreadable(origin, home) {
  const h = home || { status: 0, why: 'no response' };
  const said = (r) => (r.status ? `answered ${r.status}` : `did not answer (${r.why || 'network error'})`);
  let msg = `Could not read ${origin}/ -- it ${said(h)}.`;
  if (MAP_TRIES.length && MAP_TRIES.every((t) => t.status === h.status)) {
    msg += ` robots.txt and the sitemap ${said(h)} too, so the whole host is refusing this crawler rather than missing one page.`;
  } else if (MAP_TRIES.length) {
    msg += ` (${MAP_TRIES.map((t) => `${t.url.replace(origin, '')} ${said(t)}`).join(', ')}.)`;
  }
  return msg.slice(0, 280);
}

async function fromLinks(origin, fetched) {
  /* The home page is already in hand -- `audit` spends a subrequest on it to
   * resolve the canonical origin. Fetching it again cost a second subrequest
   * off a ceiling of about 25 AND threw away the first attempt's status. */
  const home = fetched && fetched.ok ? fetched : (fetched || await get(origin + '/'));
  if (!home.ok) throw new Error(whyUnreadable(origin, home));
  const hrefs = [...String(home.text).matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)].map((m) => m[1]);
  const abs = [];
  for (const h of hrefs) {
    try { abs.push(new URL(h, origin).toString().split('#')[0]); } catch { /* skip */ }
  }
  return [origin + '/', ...abs];
}

/* A folder gets its trailing slash; a file does not. `/about.html/` is not
 * the page `/about.html`, and a call note that hands a rep that address sends
 * them, and our own re-check, to the wrong place (muskokahydrovac.com,
 * 2026-12-29: four true points lost because every URL was re-fetched with a
 * slash the site never had). */
const path = (u) => {
  try {
    const x = new URL(u);
    const p = /\/[^/]+\.[a-z0-9]{2,5}$/i.test(x.pathname) ? x.pathname : x.pathname.replace(/\/?$/, '/');
    return p + x.search;
  } catch { return u; }
};
const sameSite = (u, origin) => { try { return new URL(u).host.replace(/^www\./, '') === new URL(origin).host.replace(/^www\./, ''); } catch { return false; } };
/* `https://x.ca` and `https://x.ca/` are one page, and both were being
 * crawled -- the home page appeared twice in the first real run. */
const onOrigin = (u, origin) => {
  try {
    const x = new URL(u); const o = new URL(origin);
    if (x.hostname.replace(/^www\./, '') !== o.hostname.replace(/^www\./, '')) return u;
    x.protocol = o.protocol; x.host = o.host;
    return x.toString();
  } catch { return u; }
};
const urlKey = (u) => {
  try { const x = new URL(u); x.hash = ''; x.search = ''; x.pathname = x.pathname.replace(/\/+$/, '') || '/'; return x.toString(); }
  catch { return u; }
};
let FULL = null;
let FULL_SKIPPED = 0;
const dedupe = (a) => {
  const seen = new Set(); const out = [];
  for (const u of a) {
    const k = urlKey(u);
    if (seen.has(k)) continue;
    seen.add(k); out.push(k);
  }
  return out;
};

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const n = i++; out[n] = await fn(items[n]); }
  }));
  return out;
}

// ------------------------------------------------------------------ parse --
const strip = (h) => String(h)
  .replace(/<(script|style|noscript|template|svg)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<!--[\s\S]*?-->/g, ' ');

/* Headings carry entities and the report prints them, so "A&amp;R Build
 * Process" shipped verbatim into the services column. Decode on the way out of
 * the HTML, once, rather than at every place that renders a name. */
const ENTS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…' };
const decode = (t) => String(t)
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&([a-z]+);/gi, (m, n) => (ENTS[n.toLowerCase()] !== undefined ? ENTS[n.toLowerCase()] : m));

const tagText = (html, tag) => [...strip(html).matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'gi'))]
  .map((m) => decode(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim())
  .filter(Boolean);

const attr = (tagStr, name) => {
  const m = tagStr.match(new RegExp(`${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return m ? (m[2] !== undefined ? m[2] : m[3]) : null;
};

const norm = (s) => String(s || '').toLowerCase().match(/[a-z0-9']+/g)?.join(' ') || '';

function assess(p, html) {
  const clean = strip(html);
  const title = (tagText(html, 'title')[0] || '').trim();
  const metaTag = clean.match(/<meta\b[^>]*name\s*=\s*["']description["'][^>]*>/i);
  const meta = metaTag ? (attr(metaTag[0], 'content') || '') : '';
  const h1 = tagText(html, 'h1');
  const h2 = tagText(html, 'h2');
  const h3 = tagText(html, 'h3');

  // Body text, with the chrome taken out as far as tags allow. Imperfect by
  // nature -- sites do not mark their furniture the same way -- so density is
  // reported rather than scored.
  const main = clean.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const bodySrc = main ? main[1] : clean.replace(/<(header|nav|footer)\b[\s\S]*?<\/\1>/gi, ' ');
  const body = bodySrc.replace(/<[^>]+>/g, ' ').replace(/&[a-z#0-9]+;/gi, ' ').replace(/\s+/g, ' ').trim();
  const firstSentence = (body.split(/(?<=[.!?])\s+/)[0] || '').trim();

  const imgs = [...clean.matchAll(/<img\b[^>]*>/gi)].map((m) => m[0]);
  const alts = imgs.map((i) => attr(i, 'alt'));

  /* THE TECHNICAL FACTS, READ RAW AND JUDGED ELSEWHERE. Each is something a
   * person can confirm by viewing the page source, which is the bar for
   * anything a sales rep may say on a call. An EMPTY alt is correct for a
   * decorative image, so only a missing attribute is counted. */
  const robotsTag = clean.match(/<meta\b[^>]*name\s*=\s*["'](?:robots|googlebot)["'][^>]*>/i);
  const canonTag = clean.match(/<link\b[^>]*rel\s*=\s*["']canonical["'][^>]*>/i);
  const schemaTypes = [...new Set([...String(html).matchAll(/"@type"\s*:\s*(\[[^\]]*\]|"[^"]+")/g)]
    .flatMap((m) => m[1].replace(/[\[\]"]/g, '').split(',').map((x) => x.trim()).filter(Boolean)))];
  const tech = {
    robots: robotsTag ? String(attr(robotsTag[0], 'content') || '').toLowerCase() : '',
    canonical: canonTag ? String(attr(canonTag[0], 'href') || '') : '',
    viewport: /<meta\b[^>]*name\s*=\s*["']viewport["']/i.test(clean),
    lang: (clean.match(/<html\b[^>]*\blang\s*=\s*["']([^"']+)["']/i) || [])[1] || '',
    schema: schemaTypes.slice(0, 20),
    images: imgs.length,
    images_no_alt: alts.filter((a) => a === null).length,
    /* Which images, so one logo missing its alt on every page reads as one
     * image and not as forty. */
    images_no_alt_src: [...new Set(imgs.filter((i, n) => alts[n] === null)
      .map((i) => attr(i, 'src') || attr(i, 'data-src') || '').filter(Boolean))].slice(0, 20),
    title_length: title.length,
    meta_length: meta.length,
  };

  /* NO <footer> TAG IS NOT NO FOOTER. A landscaper's site scored 0/3 with its
   * phone number plainly on the page, because this read the <footer> ELEMENT
   * and that site is built out of divs. Every bug in this file has been the
   * same one: reading markup where a person reads content.
   *
   * A footer is the bottom of the page, whatever it is made of. Where the
   * element exists it is exact and is used; where it does not, the last stretch
   * of visible text is the footer, because that is where the contact block sits
   * on every site ever built. */
  const footerEl = (clean.match(/<footer\b[\s\S]*?<\/footer>/i) || [''])[0]
    .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const pageText = decode(clean.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
  const footer = footerEl.trim().length > 40 ? footerEl : pageText.slice(-2200);
  const hasPhone = /(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/.test(footer);
  const hasPostal = /\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/i.test(footer)
    || /\b\d{1,6}\s+[A-Za-z][A-Za-z.\- ]{2,40}\s(st|street|rd|road|ave|avenue|dr|drive|blvd|way|hwy|highway|cres|crescent|lane|ln|court|ct)\b/i.test(footer);

  /* NAME, ADDRESS, PHONE: THREE FACTS, SCORED SEPARATELY. One boolean for all
   * three said "Yes" to a footer carrying a phone and no address, and "No" to
   * one missing only the business name -- and either way the owner cannot tell
   * from the report which of the three to go and fix. Google reads them
   * separately and so should this.
   *
   * The name is tried three ways, because a title tag is not a reliable place
   * to find one: the last clause ("Service | Brand"), the first ("Brand -
   * Service"), and the domain, which is the one spelling that always exists.
   * Compared with the punctuation and spaces taken out of both, so a footer
   * saying "MC Landscaping" matches mclandscaping.ca. */
  const squash = (x) => String(x).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const flatFooter = squash(footer);
  const brands = String(title).split(/[|–—·]/).map((x) => x.trim()).concat([BRAND_FROM_HOST]);
  const hasName = brands.some((b) => {
    const f = squash(b);
    return f.length > 3 && flatFooter.includes(f);
  });

  const faq = /<details\b/i.test(clean)
    || /"@type"\s*:\s*"FAQPage"/i.test(html)
    || /\b(frequently asked|faqs?)\b/i.test([...h2, ...h3].join(' '));

  const keyword = inferKeyword(p, title, h1[0]);
  const k = norm(keyword);
  const kIn = (s) => !!k && norm(s).includes(k);

  const slots = {
    title: kIn(title),
    slug: !!k && norm(p.replace(/[/-]/g, ' ')).includes(k),
    h1: h1.length === 1 && kIn(h1[0]),
    meta: !!meta && kIn(meta),
    first_sentence: kIn(firstSentence),
    h2: h2.some(kIn),
    h3: h3.length === 0 ? null : h3.some(kIn),
    /* An alt="" is CORRECT markup for a decorative image -- a logo mark, a
     * spacer, an icon beside text that already says the same thing. This slot
     * used to also require `!alts.some((a) => a === '')`, so one properly
     * marked-up decorative image failed the slot even when another image's alt
     * carried the keyword perfectly.
     *
     * That is not a hypothetical. Every page of newlifemarketing.ca carries
     * <img class="logo-mark" ... alt=""> in the header, so every page of a site
     * built to spec scored image_alt false, and an audit of it reported "20 of
     * 20 pages do not carry their keyword in any image alt text" while two alts
     * on the page did exactly that. The check punished the correct behaviour.
     *
     * The slot asks one question: does any alt carry the keyword. Images with
     * NO alt attribute at all are a real failure, but a different one, counted
     * separately as alt_missing below. */
    image_alt: alts.some((a) => a && kIn(a)),
    body: kIn(body),
    faq: faq,
    footer_nap: hasName && hasPhone && hasPostal,
  };
  /* alt attribute absent entirely (attr() returns null), which is the real
   * accessibility failure -- as opposed to alt="", which is deliberate. */
  const altMissing = alts.filter((a) => a === null).length;

  const applicable = Object.values(slots).filter((v) => v !== null).length;
  const filled = Object.values(slots).filter((v) => v === true).length;

  const words = body ? body.split(/\s+/).length : 0;
  const occurrences = k ? (norm(body).match(new RegExp('\\b' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g')) || []).length : 0;

  return {
    url: p,
    kind: classify(p, title, h1[0]),
    keyword,
    keyword_inferred: true,
    title, meta,
    h1_count: h1.length,
    h1_text: h1[0] || '',
    words,
    occurrences,
    images: alts.length,
    alt_missing: altMissing,
    slots, filled, applicable,
    footer_nap: slots.footer_nap,
    // The three parts on their own, so the report can say WHICH is missing.
    nap: { name: hasName, address: hasPostal, phone: hasPhone },
    tech,
  };
}

/* The keyword is INFERRED: from the slug, then the title, then the h1. We do
 * not know what the page was aimed at. The registry calls this a
 * candidate_keyword and forbids using one as a target; it is used here only to
 * measure the page against what the page itself says it is about, and the page
 * says so on every panel. */
function inferKeyword(p, title, h1) {
  const fromSlug = p.replace(/\/+$/, '').split('/').filter(Boolean).pop() || '';
  const slugWords = fromSlug.replace(/[-_]+/g, ' ').replace(/\.(html?|php|aspx?)$/i, '').trim();
  if (slugWords && slugWords.split(' ').length >= 2) return slugWords;
  const t = String(title).split(/[|–—·:]/)[0].trim();
  if (t && t.split(' ').length >= 2) return t.toLowerCase();
  if (h1 && String(h1).split(' ').length >= 2) return String(h1).toLowerCase();
  return slugWords || '';
}

/* BOILERPLATE IS NOT A SERVICE, and nothing stopped it being offered as one.
 * A real site came back with exactly one candidate service: "Block Content
 * Examples" -- a page the WordPress theme ships with. It is worse than finding
 * nothing. Finding nothing asks the owner what they sell; finding one wrong
 * thing asks them to confirm it, which is a question about our bug dressed up
 * as a question about their business.
 *
 * Two jobs, and the first is the one that was costing most: these pages sit at
 * the ROOT, so the crawl ranked them as money pages and spent the 20-page
 * budget on them ahead of real services. */
const NOT_A_SERVICE = new RegExp('^(' + [
  // what a theme ships with
  'block-content-examples?', 'sample-page', 'hello-world', 'elementor(-.*)?', 'typography',
  'shortcodes?', 'style-?guide', 'kitchen-sink', 'patterns?', 'blocks?', 'elements?', 'widgets?',
  'icons?', 'buttons?', 'demo(-.*)?', 'test(-page)?', 'lorem-ipsum', 'coming-soon', 'maintenance',
  // site furniture
  'about(-us)?', 'contact(-us)?', 'home(page)?', 'index', 'blog', 'news', 'articles?', 'posts?',
  'services?', 'our-services', 'what-we-do', 'service-areas?', 'areas-we-serve', 'locations?',
  'privacy-?(and|&)?-?terms', 'terms-?(and|&)?-?privacy', 'legal', 'policies', 'refund-policy',
  'privacy(-policy)?', 'terms(-of-service|-and-conditions)?', 'cookies?(-policy)?', 'disclaimer',
  'accessibility', 'sitemap', 'search', 'cart', 'checkout', 'my-account', 'account', 'login',
  'thank(s|-you)?', 'careers?', 'jobs?', 'faqs?', 'reviews?', 'testimonials?', 'gallery',
  'portfolio', 'projects?', 'our-work', 'book(-a-call)?', 'quote', 'request-a-quote', 'estimate',
  'financing', 'warranty', 'team', 'our-team', 'staff', 'process', 'how-we-build', 'packages?',
  'free-plans?', 'home-plans?', 'promotions?', 'pricing', 'subscribe', 'newsletter',
].join('|') + ')$', 'i');

const AREA_WORDS = /\b(service[- ]areas?|areas?[- ]served|locations?|where[- ]we[- ]work)\b/i;

function classify(p, title, h1) {
  const seg = p.replace(/\/+$/, '').split('/').filter(Boolean);
  if (seg.length === 0) return 'home';
  if (/^(blog|news|article|articles|post|posts)$/i.test(seg[0])) return 'content';
  if (/^(about|contact|privacy|terms|careers|sitemap|thank|thanks|404)/i.test(seg[0])) return 'no-keyword';
  if (AREA_WORDS.test(seg[0])) return seg.length > 1 ? 'area' : 'areas-hub';
  if (/^services?$/i.test(seg[0])) return seg.length > 1 ? 'service' : 'services-hub';
  // A slug carrying both a service word and a place word is a grid cell. We
  // cannot tell a place from a product without the owner, which is exactly why
  // the page asks them.
  return 'other';
}

/* ---------------------------------------------------------------- detect --
 * THE SLUG IS NOT THE SIGNAL, and a version of this that assumed it was got a
 * real builder's site wrong in both columns -- two grid cells reported as the
 * services, and no areas at all.
 *
 * Trades sites do not agree on a shape. All four of these are ordinary:
 *
 *   /services/attic-insulation/   a tree          -- certain
 *   /spray-foam-insulation/       flat, no tree   -- repeated head noun
 *   /ajax-home-builders/          a grid cell     -- factorises
 *   /barrie/                      a bare area     -- nothing to go on
 *
 * The last one is the point: in `/barrie/` there is no token that says
 * "place". No amount of slug reading settles it, because the information is
 * not in the slug. So detection reads FOUR signals, in order of how much each
 * one actually knows, and every candidate carries which one found it:
 *
 *   1. the /services/ or /service-areas/ tree      certain
 *   2. the site's own nav grouping                 strong -- the owner
 *                                                  grouped these themselves
 *   3. the slug factorisation across the crawl     good on grid sites
 *   4. a head noun repeated while modifiers vary   the flat-site fallback
 *
 * Names come from the site's own words -- nav anchor text, then the page's H1
 * -- never from titleising a slug, because "Ajax Home Builders" and
 * "ajax-home-builders" are the same mistake twice.
 *
 * None of it is presented as fact. The page asks the owner to confirm both
 * columns, and that is not a fallback for weak detection -- it is the only
 * thing that can be right, because which pages are services and which are
 * areas is a fact about the business, not about its URLs.
 */
const STOP_SLUG = new Set(['the', 'and', 'for', 'our', 'your', 'with', 'in', 'of', 'a', 'an', 'to',
  'services', 'service', 'company', 'companies', 'contractor', 'contractors', 'near', 'me',
  'best', 'top', 'local', 'pro', 'pros', 'ontario', 'canada', 'ca', 'on', 'index', 'home', 'page']);

/* NOT "our work" -- that is a portfolio, and reading it as a services menu
 * put six project case studies in the services column on a real site. */
/* TEST THE NAME, NOT JUST THE SLUG. The blocklist above only ever looked at
 * URLs, so "Privacy & Terms" was offered as a service because its slug was not
 * on the list -- and "Services", the hub page, because nothing said a hub is
 * not one of the things it lists. Both read as nonsense to anyone looking at
 * the screen, which is the test that was missing: the slug is what we parse,
 * the NAME is what a person sees, and only one of them was being checked. */
const NOT_A_SERVICE_NAME = new RegExp('^\s*(' + [
  'services?', 'our services', 'all services', 'what we do', 'service areas?', 'areas we serve',
  'privacy', 'privacy policy', 'terms', 'terms of service', 'terms (and|&) conditions',
  'privacy (and|&) terms', 'terms (and|&) privacy', 'legal', 'cookie policy', 'cookies',
  'disclaimer', 'accessibility', 'sitemap', 'site map', 'home', 'about', 'about us', 'contact',
  'contact us', 'blog', 'news', 'gallery', 'portfolio', 'projects', 'our work', 'reviews',
  'testimonials', 'careers', 'faqs?', 'book a call', 'get a quote', 'request a quote', 'financing',
  'login', 'client login', 'my account', 'cart', 'checkout', 'search',
].join('|') + ')\s*$', 'i');

const NAV_SERVICE_LABEL = /\b(services?|what\s+we\s+do)\b/i;
const NAV_AREA_LABEL = /\b(service\s*areas?|areas?\s*(we\s*)?(served?)?|locations?|where\s+we\s+(work|serve)|cities|towns)\b/i;

const slugOf = (u) => String(u).replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').filter(Boolean);
const lastSeg = (u) => (slugOf(u).pop() || '').replace(/\.(html?|php|aspx?)$/i, '');
const tokensOf = (u) => lastSeg(u).split(/[-_]+/).filter(Boolean);

/** A page's own name for itself: its H1, else the title's first clause. Falls
 *  back to the slug only when it has neither. */
function pageName(p) {
  if (!p) return '';
  const h1 = String(p.h1_text || '').trim();
  if (h1 && h1.length <= 60 && h1.split(' ').length <= 7) return h1;
  const t = String(p.title || '').split(/[|–—·:]/)[0].trim();
  if (t && t.length <= 60) return t;
  return titleise(lastSeg(p.url));
}

/* -- signal 2: the nav ----------------------------------------------------
 * A dropdown puts its label before its links in source order, near enough
 * always, so a label followed by a run of internal links IS the group. On a
 * flat site this is the strongest signal there is, for the reason that
 * matters: the owner put those pages under "Services" themselves. */
function navGroups(html) {
  const services = new Map();
  const areas = new Map();
  if (!html) return { services, areas };

  const chrome = [...strip(html).matchAll(/<(nav|header)\b[\s\S]*?<\/\1>/gi)].map((m) => m[0]).join('\n');
  if (!chrome) return { services, areas };

  const LINK = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const links = [...chrome.matchAll(LINK)].map((m) => ({
    at: m.index,
    href: m[1],
    text: decode(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(),
  }));

  const OTHER_TOP = /^(about|contact|blog|gallery|reviews|testimonials|careers|home|financing|faq|quote|estimate)/i;

  for (const label of links) {
    const isArea = NAV_AREA_LABEL.test(label.text);
    const isSvc = !isArea && NAV_SERVICE_LABEL.test(label.text);  // "service areas" is an area
    if (!isSvc && !isArea) continue;
    const bucket = isArea ? areas : services;
    /* A DROPDOWN'S ITEMS ARE SIBLINGS, and that is what ends the run. Without
     * it the Services run read straight on through the next menu and put six
     * project case studies in the services column -- they were simply the
     * links that came after. A change of parent path once the run has started
     * is the menu ending. */
    let parent = null;
    let taken = 0;
    for (const l of links) {
      if (l.at <= label.at) continue;
      if (OTHER_TOP.test(l.text)) break;
      if (NAV_SERVICE_LABEL.test(l.text) || NAV_AREA_LABEL.test(l.text)) break;
      if (taken >= 14) break;
      let seg;
      try { seg = slugOf(new URL(l.href, 'https://x.invalid').pathname); } catch { continue; }
      if (!seg.length) continue;
      const here = seg.slice(0, -1).join('/');
      if (parent === null) parent = here;
      else if (here !== parent) break;
      const key = seg[seg.length - 1];
      if (!key || key.length < 3) continue;
      if (l.text && l.text.length <= 48) { bucket.set(key, l.text); taken++; }
    }
  }
  return { services, areas };
}

/* A hub is a top-level page whose name is about services in general: /services,
 * /our-services, /all-services, /what-we-do. One real site uses /all-services
 * and was missed, so its hub went unread and its services came back named off
 * their slugs -- "Interlock Service" instead of the "Interlock" its own menu
 * says. Matching the shape rather than listing the spellings. */
const HUB_PATH = /^[/](all[-_]?)?(our[-_]?)?services?[/]?$|^[/](what[-_]we[-_]do|services[-_]we[-_]offer)[/]?$/i;

/* ----------------------------------------------------------- labelling --
 * ASK WHAT EACH PAGE IS. DO NOT MATCH A NAME TO A SLUG.
 *
 * Everything before this tried to pair a service NAME with a URL and failed on
 * a real landscaper's site: the model read "Interlock Patios & Walkways" and
 * "Stone Steps" off the pages, both correct, and the pages are at
 * /interlock-service and /stone-staircases-service. Nothing that compares those
 * two strings finds the pair, and loosening the comparison enough to catch
 * "Stone Steps" also hands it /stone-work.
 *
 * The question was wrong. /stone-staircases-service is the Stone Steps page
 * because THAT PAGE SAYS SO -- its own title and H1 say so, and they were sitting
 * in the crawl the whole time, unread for this purpose. So each page is asked
 * what it is, once, and the grid is assembled from what the pages say about
 * themselves rather than from arithmetic over their spelling.
 *
 * This also gets the grid cells right for free. /custom-home-builder-barrie/ is
 * not "a service token plus a leftover"; it is a page that says it is custom
 * home building in Barrie, which is a thing to read, not to compute.
 */
function pageDigest(pages, paths) {
  const seen = new Set();
  const rows = [];
  for (const p of pages) {
    seen.add(p.url);
    const t = String(p.title || '').replace(/\s+/g, ' ').slice(0, 90);
    const h = String(p.h1_text || '').replace(/\s+/g, ' ').slice(0, 70);
    rows.push(p.url + ' | ' + t + (h && h !== t ? ' | ' + h : ''));
  }
  // Pages we never fetched still have a URL, and a URL is still evidence.
  for (const u of (paths || [])) {
    if (!seen.has(u) && rows.length < 90) rows.push(u + ' |');
  }
  return rows;
}

async function labelPages(env, pages, paths, origin) {
  if (!env || !env.AI) return null;
  const rows = pageDigest(pages, paths);
  if (rows.length < 2) return null;

  const prompt = [
    'You are reading the page list of a trades or home-service business.',
    'Each line is:  url | title | h1',
    '',
    'For every url, say what that page IS. Return ONLY JSON:',
    '{"pages":{"/url":{"service":"...","area":"..."}}}',
    '',
    'service: the service that page is about, in the words the business uses.',
    '  null if the page is not about a service.',
    'area: the town, city, county or region the page TARGETS. null if none.',
    '  Set it ONLY when the page is specifically for that place - the place is',
    '  normally in the title or the h1. Nearly every page of a local business',
    '  mentions its home town somewhere; that does NOT make it a page for that',
    '  town. A landscaper whose every page says "serving Barrie" still has one',
    '  interlock page, not an interlock-in-Barrie page, and calling it the',
    '  latter loses the service page entirely.',
    '',
    'So:',
    '  a page about one service, no place        -> service set, area null',
    '  a page about one place, no service        -> service null, area set',
    '  a page about one service in one place     -> both set',
    '  home, about, contact, blog, legal, faqs   -> both null',
    '  a hub listing all services or all areas   -> both null',
    '',
    'READ THE TITLE, NOT THE URL SPELLING. /stone-staircases-service titled',
    '"Stone Steps" is the Stone Steps page. Use the SAME wording for a service',
    'every time it appears, so pages about one service group together.',
    'Invent nothing: if a url is not in the list below, do not mention it.',
    '',
    'PAGES (' + origin + '):',
    rows.join('\n'),
  ].join('\n');

  let raw;
  try {
    const res = await env.AI.run(AI_MODEL, {
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 3000,
      temperature: 0,
    });
    const c = res && res.choices && res.choices[0];
    raw = [
      res, res && res.response, res && res.response && res.response.content,
      c && c.message && c.message.content, c && c.text, res && res.result,
    ].find((x) => typeof x === 'string' && x.trim()) || '';
  } catch (e) {
    LABEL_WHY = 'run threw: ' + String(e && e.message || e).slice(0, 120);
    return null;
  }

  /* Fences first, then a repair for the one failure a long list produces: the
   * answer runs out of tokens mid-object, which is valid JSON with the end
   * missing. Closing it keeps the pages it did label instead of throwing the
   * lot away and falling back -- measured, a six-page site hit this. */
  let body = String(raw).replace(/^[\s\S]*?```(?:json)?/i, '').replace(/```[\s\S]*$/, '');
  const open = body.indexOf('{');
  if (open === -1) { LABEL_WHY = 'no json'; return null; }
  body = body.slice(open);
  let parsed = null;
  for (let cut = body.length; cut > 40 && !parsed; cut = body.lastIndexOf('}', cut - 1)) {
    const attempt = body.slice(0, cut + 1);
    const depth = (attempt.match(/\{/g) || []).length - (attempt.match(/\}/g) || []).length;
    try { parsed = JSON.parse(attempt + '}'.repeat(Math.max(0, depth))); } catch { /* try shorter */ }
  }
  if (!parsed) { LABEL_WHY = 'bad json: ' + body.slice(0, 120); return null; }
  if (!parsed.pages || typeof parsed.pages !== 'object') { LABEL_WHY = 'no pages key'; return null; }

  const known = new Set(rows.map((r) => r.split(' |')[0]));
  const tidy = (v) => {
    if (typeof v !== 'string') return null;
    const t = v.replace(/\s+/g, ' ').trim();
    if (!t || t.length > 48 || t.split(' ').length > 6) return null;
    if (/^(null|none|n\/a|-)$/i.test(t)) return null;
    if (NOT_A_SERVICE_NAME.test(t)) return null;
    return t;
  };

  /* THE PLACE HAS TO BE ON THE PAGE. Told plainly that a page merely mentioning
   * the home town is not a page for that town, the model still labelled a
   * landscaper's /interlock-service with "Barrie & Simcoe County" -- every page
   * on that site says it, so it read as targeting it. The service page was then
   * a grid cell and the service had no page of its own, which is the exact
   * complaint: three pages that exist, reported as missing.
   *
   * Instruction is not enforcement. A page that TARGETS a place says so where
   * targeting lives -- the url, the title or the h1 -- so that is checked here
   * rather than asked for. */
  const said = new Map();
  for (const pg of pages) said.set(pg.url, (pg.url + ' ' + (pg.title || '') + ' ' + (pg.h1_text || '')).toLowerCase());
  const targets = (url, area) => {
    const hay = said.get(url) || url.toLowerCase();
    const words = String(area).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
    if (!words.length) return false;
    return words.some((w) => hay.includes(w));
  };

  const labels = new Map();
  for (const [url, v] of Object.entries(parsed.pages)) {
    const u = String(url).replace(/^https?:\/\/[^/]+/, '') || '/';
    /* A url the crawl never saw is one the model invented, and an invented url
     * becomes a page reported as built. That is the one direction of error this
     * report may never make, so unknown urls are dropped without apology. */
    if (!known.has(u)) continue;
    if (!v || typeof v !== 'object') continue;
    const service = tidy(v.service);
    let area = tidy(v.area);
    if (area && !targets(u, area)) area = null;
    if (!service && !area) continue;
    labels.set(u, { service, area });
  }
  if (!labels.size) { LABEL_WHY = 'nothing labelled'; return null; }
  LABEL_WHY = 'ok';
  return labels;
}

/** Services, areas and cells, taken from what the pages said they were.
 *  One spelling per service: the first one seen wins, and the rest fold into
 *  it, because "Stone Steps" and "Stone steps" are one row of the grid. */
function gridFromLabels(labels) {
  const services = new Map();
  const areas = new Map();
  const cells = [];

  /* ONE SERVICE, ONE SPELLING. Asked to keep its wording consistent the model
   * still returned "Home Addition", "Home Additions" and "House Addition" as
   * three services off one site's grid pages. Singular and plural are the same
   * word, so names whose stemmed words match are one service and the first
   * spelling seen wins. "House" and "home" are genuinely different words and
   * are left alone -- the owner can untick one. */
  const stemKey = (n) => String(n).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .sort().join('-');
  const canon = new Map();
  const key = (n) => {
    const sk = stemKey(n);
    if (!canon.has(sk)) canon.set(sk, String(n).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''));
    return canon.get(sk);
  };

  /* ONE AREA ON EVERY PAGE IS THE HOME TERRITORY, NOT A GRID AXIS.
   *
   * A landscaper's pages are titled "Interlock Patios, Walkways & Driveways in
   * Barrie & Simcoe County" and "Stone Steps & Staircases in Barrie & Simcoe
   * County". The model was right to call those Barrie pages -- they say so --
   * but taking that as a grid dimension made a 3x1 grid of cells and left the
   * service-page column empty, so three pages that plainly exist were reported
   * as missing. That was the complaint, and the model was not the one wrong.
   *
   * A business says where it works. Saying it on every service page makes it
   * their territory, not a targeting choice, and their interlock page is the
   * interlock page. A town is a grid axis when SOME pages carry it and others
   * do not -- that is what makes it a dimension rather than a letterhead. */
  const svcPages = [...labels.values()].filter((l) => l.service).length;
  const areaTally = new Map();
  for (const l of labels.values()) if (l.service && l.area) areaTally.set(l.area, (areaTally.get(l.area) || 0) + 1);
  let home = null;
  for (const [a, n] of areaTally) {
    if (areaTally.size === 1 && svcPages > 1 && n >= svcPages * 0.6) home = a;
  }

  for (const [url, raw] of labels) {
    // The home territory is dropped from the page's label, so a service page
    // that names it is the service's own page rather than a cell.
    const l = (home && raw.area === home) ? { service: raw.service, area: null } : raw;
    if (l.service) {
      const k = key(l.service);
      if (!services.has(k)) services.set(k, { slug: k, name: l.service, from: 'read off your pages', own: null });
      if (!l.area && !services.get(k).own) services.get(k).own = url;
    }
    if (l.area) {
      const k = key(l.area);
      if (!areas.has(k)) areas.set(k, { slug: k, name: l.area, from: 'read off your pages', own: null });
      if (!l.service && !areas.get(k).own) areas.get(k).own = url;
    }
    if (l.service && l.area) cells.push({ service: key(l.service), area: key(l.area), url });
  }

  return {
    services: [...services.values()].slice(0, 24),
    areas: [...areas.values()].slice(0, 60),
    cells,
    home,
  };
}

let LABEL_WHY = '';
let SVC_DROPPED = [];

/* The domain's own label, e.g. mclandscaping.ca -> "mclandscaping". The one
 * spelling of a business name that is guaranteed to exist, and the fallback
 * when a title tag does not carry it. Set per audit. */
let BRAND_FROM_HOST = '';

/* ---------------------------------------------------------------- read --
 * A MODEL READS THE PAGE. Everything below it is a fallback.
 *
 * Four rounds of this were fixed by hand and each one failed the same way: a
 * business's services and towns were plainly on screen and the parser could not
 * see them, because every rule here was written about MARKUP. The services were
 * in <strong> and the rule looked at <h2>. The towns were in the first sentence
 * of the hero -- "Locally Serving Collingwood, Blue Mountain, Creemore, Stayner,
 * Mansfield" -- and the rule only ever looked at URL slugs. There was no rule
 * for prose at all, so no site that writes its coverage as a sentence, which is
 * most of them, could ever be read.
 *
 * Widening the rules cannot fix that. The next site puts it in a <span>, or an
 * image caption, or a line of italics under the phone number. The thing being
 * asked for -- "what does this business sell and where" -- is a reading
 * comprehension question, and it should be answered by something that reads.
 *
 * So: the page text goes to a model, and the markup rules stay as the backstop
 * for when the model is unavailable, over quota, or returns nothing usable.
 * They are not deleted, because an audit that fails when a binding is missing
 * is worse than one that falls back to being a bit thick.
 *
 * THE MODEL IS NOT TRUSTED, IT IS ASKED. What it returns is a candidate list
 * shown to the owner for confirmation, exactly like every other signal here --
 * which is the same reason it is safe to let it read a stranger's website at
 * all: nothing it says reaches the report without a human ticking it.
 */
/* Named exactly, and checked against the catalogue: llama-3.1-8b-instruct was
 * deprecated on 2026-05-30 and the first deploy failed silently against it --
 * silently, because readWithModel swallows its own errors so a dead model
 * cannot take the audit down. That is right, and it is why the reason is
 * reported in the response: a fallback nobody can see runs for months. */
const AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';

/** Visible text, collapsed, with the furniture left in -- a nav tells a reader
 *  what a business does too, and the model can tell a menu from a service. */
function visibleText(html, max) {
  if (!html) return '';
  return decode(strip(html).replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max || 4000);
}

async function readWithModel(env, homeHtml, hubHtml, origin, candidateAreas, paths) {
  if (!env || !env.AI) return null;

  const text = [
    'HOME PAGE:\n' + visibleText(homeHtml, 14000),
    hubHtml ? '\nSERVICES PAGE:\n' + visibleText(hubHtml, 6000) : '',
  ].join('\n');
  if (text.replace(/\s/g, '').length < 200) return null;

  const prompt = [
    'You are reading the website of a trades or home-service business.',
    /* ASK FOR THE REJECTS, NOT THE LIST.
     *
     * Asking it to echo back every real place cost DMT 24 of its 34 towns: 34
     * names plus the services does not fit a sane token budget, and a model
     * asked for a long list it cannot finish returns a short one instead. The
     * answer looked clean and was quietly two-thirds short, which is the worst
     * shape of wrong this tool can produce.
     *
     * The rejects are the short list. "Mulch, Fertilizer, Watering Tips" is
     * three names where the keepers are thirty, so asking which ones are NOT
     * places is both the cheaper question and the one it can finish. Candidates
     * are then kept unless named, which also means a truncated answer loses
     * nothing: it keeps too much, and the owner unticks. */
    'Return ONLY a JSON object, no prose, in exactly this shape:',
    '{"services":["..."],"areas":["..."],"not_places":["..."],"service_pages":{}}',
    '',
    'services: the things this business is hired to do, in their own words.',
    '  Not "Services", not "About", not "Contact", not "Privacy" - those are',
    '  pages, not services. Not slogans. Usually between 3 and 10 of them.',
    'areas: the towns, cities, counties or regions it serves, as the TEXT says',
    '  them. Often one sentence or paragraph, e.g. "proudly serving X, Y and Z",',
    '  and often near the bottom of the page. Place names only - drop "and',
    '  surrounding area" and "and more".',
    (candidateAreas && candidateAreas.length
      ? 'not_places: the list below was taken from this site\'s own page URLs,'
        + ' and most of them are towns. Return ONLY the entries that are NOT'
        + ' real places - products, materials, blog topics, fragments of a'
        + ' sentence. A place is somewhere a person could live and that you'
        + ' could put on a map. "Mulch", "Fertilizer", "Watering Tips" and'
        + ' "What Clippings" are not places. Do not repeat the good ones. If'
        + ' they are all places, return []. The list: ' + candidateAreas.join(', ')
      : 'not_places: return [].'),
    'Use [] for any of the three if the page genuinely does not say.',
    '',
    /* ASK WHICH PAGE EACH SERVICE IS, BECAUSE THE NAME IS NOT THE URL.
     *
     * A landscaper's site: the model named "Interlock Patios & Walkways" and
     * "Stone Steps" off the page, correctly, and the pages are at
     * /interlock-service and /stone-staircases-service. Matching the name's
     * words against the URL's words finds neither, so three pages that exist
     * were reported as never built -- the single worst thing this tool can say.
     *
     * No amount of fuzzier matching fixes that: "Stone Steps" against
     * /stone-staircases-service and /stone-work is a judgement, and loosening
     * the match enough to catch one catches the other too. Which page is which
     * is a reading question, and the model is already reading. It just has
     * never been shown the URLs. */
    (paths && paths.length
      ? 'service_pages: these are this site\'s page URLs. For each service you'
        + ' listed, give the ONE url that is that service\'s own page, or null if'
        + ' it has none. Match on meaning, not spelling: a service called'
        + ' "Interlock Patios & Walkways" may live at /interlock-service. Shape:'
        + ' {"service_pages":{"Service Name":"/its-url"}}. The urls:\n'
        + paths.slice(0, 80).join('\n')
      : ''),
    '',
    'WEBSITE (' + origin + '):',
    text,
  ].join('\n');

  let raw;
  try {
    const res = await env.AI.run(AI_MODEL, {
      messages: [{ role: 'user', content: prompt }],
      max_tokens: 700,
      temperature: 0,
    });
    /* THE SHAPE IS NOT PROMISED, SO TAKE THE FIRST CANDIDATE THAT IS A STRING.
     * Guessed wrong three times running, each one deployed before being looked
     * at: `response` on the deprecated model, then OpenAI's
     * choices[0].message.content, then `response` again -- which on this model
     * EXISTS and is an OBJECT, so a `||` chain took it and stringified it to
     * the literal "[object Object]", 15 characters, no JSON in it. The model
     * had answered correctly every single time.
     *
     * A truthiness test cannot tell a string from an object. A type check can,
     * and it keeps working when the next model answers in a third shape. */
    const c = res && res.choices && res.choices[0];
    raw = [
      res,
      res && res.response,
      res && res.response && res.response.content,
      c && c.message && c.message.content,
      c && c.text,
      res && res.result,
      res && res.result && res.result.response,
    ].find((x) => typeof x === 'string' && x.trim()) || '';
  } catch {
    return null;   // over quota, not enabled, model gone: fall back, never fail
  }

  // The model is told to return only JSON and sometimes wraps it anyway.
  const m = String(raw).match(/\{[\s\S]*\}/);
  if (!m) return null;
  let parsed;
  try { parsed = JSON.parse(m[0]); } catch { return null; }

  const clean = (arr) => (Array.isArray(arr) ? arr : [])
    .map((x) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim())
    .filter((x) => x && x.length <= 48 && x.split(' ').length <= 6 && /[a-z]/i.test(x))
    .filter((x) => !NOT_A_SERVICE_NAME.test(x))
    .slice(0, 24);

  /* The name -> url mapping, kept only where the url is one we actually saw.
   * A model naming a page that does not exist would otherwise invent a built
   * page, which is the one direction of error this report must never make. */
  const known = new Set(paths || []);
  const pageFor = new Map();
  if (parsed.service_pages && typeof parsed.service_pages === 'object') {
    for (const [name, url] of Object.entries(parsed.service_pages)) {
      if (typeof url !== 'string') continue;
      const u = url.replace(/^https?:\/\/[^/]+/, '') || '/';
      if (known.has(u) || known.has(u.replace(/\/+$/, ''))) pageFor.set(String(name).trim(), known.has(u) ? u : u.replace(/\/+$/, ''));
    }
  }

  const services = clean(parsed.services);

  /* WHAT THE MODEL LEFT UNMAPPED, MATCHED BY OVERLAP. It mapped "Interlock
   * Patios & Walkways" to /interlock-service and left "Stone Steps" unmapped,
   * though /stone-staircases-service was sitting in the list. Asking again is
   * not the answer; the pairing is now a small assignment problem with a
   * correct greedy solution.
   *
   * Every service-url pair that shares a real word is scored, the strongest
   * pairing is taken first, and both sides are then spent -- so "Stone Steps"
   * takes /stone-staircases-service and "Stone Work", sharing only the word
   * already spent, correctly gets nothing. One page, one service. */
  {
    const tk = (x) => String(x).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
      .filter((w) => w.length > 2 && !['and', 'the', 'our', 'service', 'services', 'page'].includes(w))
      .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));

    const taken = new Set(pageFor.values());
    const pairs = [];
    for (const name of services) {
      if (pageFor.has(name)) continue;
      const want = tk(name);
      if (!want.length) continue;
      for (const u of (paths || [])) {
        if (taken.has(u)) continue;
        const have = tk(u);
        const shared = want.filter((w) => have.includes(w)).length;
        if (shared) pairs.push({ name, u, score: shared / Math.max(want.length, have.length) });
      }
    }
    pairs.sort((a, b) => b.score - a.score);
    const spentName = new Set();
    for (const pr of pairs) {
      if (spentName.has(pr.name) || taken.has(pr.u)) continue;
      pageFor.set(pr.name, pr.u);
      spentName.add(pr.name);
      taken.add(pr.u);
    }
  }
  const areas = clean(parsed.areas);
  const notPlaces = new Set(clean(parsed.not_places).map((x) => x.toLowerCase()));
  if (!services.length && !areas.length && !notPlaces.size && !pageFor.size) return null;
  return { services, areas, notPlaces, pageFor };
}

/** A name with no URL behind it still needs a key, and the key is what the grid
 *  matches against the sitemap. Derived from the name, so a service that has no
 *  page simply matches nothing -- which is the finding, not an error. */
const keyOf = (name) => String(name).toLowerCase()
  .replace(/&/g, ' and ')
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');

/* -- signal 2: READ THE PAGE THE WAY A PERSON READS IT ----------------------
 * Three times now a site came back with no services while anyone opening it
 * could name them instantly. Reproduced on a real one, and the services were
 * sitting in plain sight:
 *
 *     /services/   <strong>Lot Clearing</strong> then a sentence about it
 *     /            <li class="has-large-font-size">Lot Clearing</li>
 *
 * Tree Removal & Pruning, Lot Clearing, Wood Chips, Firewood Delivery -- four
 * services, no <h2>, no <a>, nothing to click. Every reader in here looked only
 * at headings and links, so it found nothing and said so, on a page whose whole
 * purpose is to list what the business sells.
 *
 * A PERSON DOES NOT READ TAGS. They read short bold phrases followed by a
 * sentence, and bulleted lists. So this takes candidates from all four shapes
 * -- links, headings, bold runs and list items -- in that order, because that
 * is the order of how much each one usually means. Anything 1-5 words that is
 * not furniture is a candidate, and candidates are confirmed by the owner.
 *
 * A candidate with no URL still counts. A business that sells four services off
 * one page HAS four services and nought pages for them, and that is the finding
 * -- reporting "no services" instead both insults them and buries the thing we
 * are there to sell.
 */
/* A SERVICE IS A THING YOU BUY. A SLOGAN IS A THING YOU READ.
 *
 * Reading a flat site's home page for services returned, alongside four real
 * ones, "What We Build", "Competitive Pricing, Clearly Quoted", "Dates You Can
 * Plan Around", "Designed Around Your Property", "Our Work Is Guaranteed",
 * "Owner-Operated", an email address and the web designer's domain. Every one
 * came from a <strong> or an <li>, exactly like the real ones.
 *
 * What separates them is not markup, it is grammar: a slogan speaks TO the
 * reader and about the firm. "Interlock" and "Armourstone" name a thing you
 * can buy and contain none of these words. The address and the domain give
 * themselves away with an @ or a TLD. */
/* Written WITHOUT a word-boundary escape on purpose. Twice now a word-boundary escape written
 * through a shell heredoc has arrived here as a literal backspace (0x08),
 * making a regex that can never match and a filter that silently does
 * nothing -- which is how "heavyads.ca" survived three deploys in a list of
 * services while the rule looked right in the source. A character class
 * cannot be mangled that way. check-no-control-chars.mjs exists for this. */

/* Not services either, all from one real home page: "46 Five-Star Reviews",
 * "Direct Contact", "Services Interlock". Proof, a contact heading, and a
 * menu label with its parent still attached. None of them a thing to buy. */
/* Cloudflare rewrites addresses to the literal text "[email protected]", which
 * carries no @ for the rule above to catch, and it reached the services list. */

const NOT_A_LABEL = /^(read|learn|see|view|more|details?|get|book|call|contact|back|next|prev(ious)?|home|menu|skip|close|toggle|submit|send|click)\b/i;

function contentServices(html, scope, known) {
  const out = new Map();
  const backed = new Set();
  if (!html) return out;

  let clean = strip(html).replace(/<(header|nav|footer|aside|form)\b[\s\S]*?<\/\1>/gi, ' ');
  const main = clean.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  let body = main ? main[1] : clean;

  /* `scope` narrows to a services section on a page that is not itself the
   * services page -- a homepage's "What we do" block. Without it the whole
   * homepage is fair game, which is right only as a last resort. */
  if (scope) {
    const heads = [...body.matchAll(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi)].map((m) => ({
      at: m.index, lvl: Number(m[1]),
      text: decode(m[2].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim(),
    }));
    const a = heads.find((h) => /\b(our\s+)?services\b|what\s+we\s+(do|offer)|how\s+we\s+help|our\s+expertise/i.test(h.text));
    if (!a) return out;
    const n = heads.find((h) => h.at > a.at && h.lvl <= a.lvl);
    body = body.slice(a.at, n ? n.at : Math.min(body.length, a.at + 14000));
  }

  const take = (raw, href) => {
    const text = decode(String(raw).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!text || text.length > 48) return;
    if (text.split(' ').length > 5) return;
    if (NOT_A_LABEL.test(text) || NOT_A_SERVICE_NAME.test(text)) return;
    if (!/[a-z]/i.test(text)) return;

    let slug = null;
    if (href && !/^(tel:|mailto:|javascript:|#)/i.test(href)) {
      try {
        const seg = slugOf(new URL(href, 'https://x.invalid').pathname);
        if (seg.length) slug = seg[seg.length - 1];
      } catch { /* fall through to the name */ }
    }
    // No URL is not a disqualification. A service listed on one page is still a
    // service; it simply has no page, which is the point of the report.
    if (!slug) {
      slug = text.toLowerCase().replace(/&/g, ' and ')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    }
    if (!slug || slug.length < 3 || NOT_A_SERVICE.test(slug)) return;
    if (!out.has(slug) && out.size < 16) {
      out.set(slug, text);
      if (known && [...known].some((k) => lastSeg(k) === slug)) backed.add(slug);
    }
  };

  for (const m of body.matchAll(/<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) take(m[2], m[1]);
  for (const m of body.matchAll(/<h([2-4])\b[^>]*>([\s\S]*?)<\/h\1>/gi)) take(m[2]);
  for (const m of body.matchAll(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi)) take(m[2]);
  for (const m of body.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) take(m[1]);

  /* Where two or more candidates have a page of their own, only those are
   * offered. Evidence, not vocabulary: a footer link to the web designer's
   * domain has no page here and drops out without anybody listing it. */
  if (backed.size >= 2) {
    for (const k of [...out.keys()]) if (!backed.has(k)) out.delete(k);
  }
  return out;
}

/* -- signals 3 and 4: what the flat slugs can and cannot say ---------------
 * Measured on a real builder's site, and the slugs look like this:
 *
 *   /ajax-home-builders/          service LAST
 *   /home-additions-barrie/       service FIRST
 *   /home-addition-aurora/        and singular
 *   /custom-home-builder-angus/   and a different service word
 *   /commercial-contractors-ajax/ and another
 *
 * Same business, same grid, four slug shapes and no fixed position. So nothing
 * that keys off "the first segment" or "the last token" can work, and the
 * earlier version of this that tried both got "Ajax" and "Builders" back as
 * services.
 *
 * What DOES separate the two axes is how often a thing recurs. A trades site
 * sells a handful of services into a lot of towns, so across the flat slugs:
 *
 *   home addition(s)   18 slugs      <- the service
 *   custom home builder 5 slugs      <- the service
 *   barrie              2 slugs      <- the town
 *   angus               1 slug       <- the town
 *
 * A gram recurring 4+ times is a service family. What is left of a slug once
 * its family is removed is the area. That is the whole method, and it survives
 * the position and the plural because it never looks at either.
 *
 * SINGULAR AND PLURAL ARE ONE THING. Counted apart, "home addition" (6) and
 * "home additions" (12) each look minor and the single word "builder" wins on
 * count instead -- which is how a page of real services became "Builders".
 */
const stem = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);
const stemsOf = (u) => tokensOf(u).map(stem);

/** Token runs recurring across 4+ of the flat slugs: the service families, and
 *  the thing an area has to have stripped off it. */
function recurringGrams(urls) {
  const freq = new Map();
  for (const u of urls) {
    const t = stemsOf(u);
    const seen = new Set();
    for (let n = Math.min(4, t.length); n >= 1; n--) {
      for (let i = 0; i + n <= t.length; i++) {
        const g = t.slice(i, i + n).join(' ');
        if (g.length < 4) continue;
        if (g.split(' ').every((w) => STOP_SLUG.has(w))) continue;
        if (!seen.has(g)) { seen.add(g); freq.set(g, (freq.get(g) || 0) + 1); }
      }
    }
  }
  /* 4, not 3. At 3 a town that happens to sit in three cells -- Ajax did --
   * reads as a service, and an area reported as a service is the one error the
   * owner is least likely to catch, because it is a real page with a real name. */
  return [...freq.entries()]
    .filter(([, n]) => n >= 4)
    .sort((a, b) => (b[1] - a[1]) || (b[0].split(' ').length - a[0].split(' ').length))
    .map(([g, n]) => ({ gram: g, slugs: n }));
}

/** The best-named member of a family: the longest gram that still covers most
 *  of it, so "home builder" is preferred to the bare "builder" it contains. */
function pickFamilyNames(grams) {
  const out = [];
  for (const { gram, slugs } of grams) {
    const covered = out.find((o) => o.gram.includes(gram) || gram.includes(o.gram));
    if (!covered) { out.push({ gram, slugs }); continue; }
    // A longer gram replaces a shorter one when it still accounts for most of it.
    if (gram.length > covered.gram.length && slugs >= covered.slugs * 0.6) {
      covered.gram = gram; covered.slugs = slugs;
    }
  }
  return out;
}

/** What is left of each slug once the service is taken off it.
 *
 * STRIPPING FAMILY GRAMS DOES NOT SURVIVE A REAL SITEMAP. On 20 crawled URLs it
 * worked; over all 145 it produced "Construction Barrie", "Builder Toronto",
 * "Custom Barrie", "House Addition" and "Builder" as service AREAS, because
 * with more URLs there are more families, a slug contains several, and removing
 * only the busiest leaves the others sitting in the answer.
 *
 * So no stripping. Each TOKEN is placed by how many slugs it appears in, within
 * its own slug:
 *
 *   home-additions-barrie     home 30, addition 25, barrie 5   -> Barrie
 *   construction-barrie       construction 10, barrie 5        -> Barrie
 *   angus-custom-home-builder angus 1, custom 15, builder 20    -> Angus
 *
 * A trade sells a few services into many towns, so the service tokens are the
 * frequent ones in every slug they appear in and the town is the rare one. The
 * comparison is WITHIN the slug, which is what makes it hold: "construction"
 * beats "barrie" there while being nowhere near as frequent as "home", and no
 * global threshold could have separated both cases at once.
 *
 * THE NAME COMES FROM THE ORIGINAL TOKENS, NEVER THE STEMS. Matching stems
 * singular and plural together -- that is the only reason it exists -- and a
 * stem reaching the screen printed Angus as "Angu".
 */
/* THE FREE PATH READS THE ONE SENTENCE THAT NAMES THE TOWNS.
 *
 * Without a model, a flat site returned no areas at all -- yet its footer says
 * "Interlock and natural stone for homes and commercial properties across
 * Barrie, Midhurst and Simcoe County", and its heading says "Service Areas
 * Barrie Midhurst Innisfil Wasaga Simcoe County". Every town is on the page in
 * plain sight; nothing deterministic was looking at prose.
 *
 * This is a narrow rule for a phrasing the trade uses constantly: a cue word,
 * then a run of capitalised names. It will not read every site. It reads the
 * common case, for nothing, with no model, and a wrong one is a chip to untick. */
const NOT_A_PLACE_WORD = new Set(['before', 'after', 'many', 'more', 'most', 'now', 'today',
  'all', 'every', 'each', 'new', 'other', 'others', 'both', 'some', 'any', 'this', 'that',
  'these', 'those', 'here', 'there', 'homes', 'home', 'property', 'properties', 'project',
  'projects', 'commercial', 'residential', 'areas', 'area', 'region', 'regions', 'and']);

const AREA_CUE = /(serving|service areas?|areas? we serve|areas? served|proudly serve[sd]?|work(?:ing)? (?:in|throughout)|across|around)(?![a-z])/i;

function areasFromProse(text) {
  const out = new Map();
  if (!text) return out;
  const hay = String(text).replace(/\s+/g, ' ');
  let m;
  const cue = new RegExp(AREA_CUE.source, 'gi');
  while ((m = cue.exec(hay)) !== null) {
    // The run that follows the cue, stopping at a full stop or a cue for
    // something else. 160 characters is about as long as such a list gets.
    const after = hay.slice(m.index + m[0].length, m.index + m[0].length + 160).split(/[.!?|]/)[0];
    const names = after.match(/[A-Z][a-z]+(?:[ -][A-Z][a-z]+){0,2}/g) || [];
    for (const n of names) {
      const t = n.trim();
      if (t.length < 3 || t.split(' ').length > 3) continue;
      if (NOT_A_SERVICE_NAME.test(t)) continue;
      /* A capitalised word after "across" is not automatically a town. One
       * real footer gave Barrie, Midhurst and Simcoe County -- correct -- and
       * alongside them "Before", "Your Property Many" and "Landscaping", which
       * is half the company's own name. Three cheap tests, in order of how
       * often each fires: words that address the reader, words that are not
       * names at all, and the brand itself. */
      const words = t.toLowerCase().split(' ');
      if (words.some((w) => NOT_A_PLACE_WORD.has(w))) continue;
      if (BRAND_FROM_HOST && words.some((w) => w.length > 3 && BRAND_FROM_HOST.includes(w))) continue;
      const k = t.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      if (k && !out.has(k) && out.size < 30) out.set(k, t);
    }
  }
  return out;
}

function residueAreas(urls) {
  const df = new Map();
  const rows = [];
  for (const u of urls) {
    const raw = tokensOf(u);
    if (raw.length < 2) continue;                 // one word cannot split
    const st = raw.map(stem);
    rows.push({ raw, st });
    for (const t of new Set(st)) df.set(t, (df.get(t) || 0) + 1);
  }

  const out = new Map();
  for (const { raw, st } of rows) {
    const counts = st.map((t) => df.get(t) || 0);
    const top = Math.max(...counts);
    /* No repeating family in this slug at all: it is a one-off page, not a grid
     * cell, and guessing an area off it is how "Garden Suite" became a town. */
    if (top < 3) continue;

    const cut = Math.max(1, Math.floor(top * 0.4));
    const low = [];
    for (let i = 0; i < raw.length; i++) {
      if (counts[i] <= cut && !STOP_SLUG.has(st[i]) && raw[i].length > 2) low.push(raw[i]);
    }
    // One or two tokens. Three is a sentence, not a place name.
    if (!low.length || low.length > 2) continue;
    // And it has to be genuinely rarer than the service, not merely tied.
    if (low.every((w) => (df.get(stem(w)) || 0) === top)) continue;

    const name = low.join(' ');
    out.set(name.toLowerCase().replace(/\s+/g, '-'), titleise(name));
  }
  return out;
}

function detectGrid(pages, homeHtml, sitemapPaths, hubHtml, read, pre, linkText) {
  const byUrl = new Map(pages.map((p) => [p.url, p]));

  const services = new Map();   // slug -> {name, from}
  const areas = new Map();
  /* Keyed on the NAME as well as the slug. The model calls it "Multi-Storey
   * Construction" and derives the slug from that; the /services/ tree calls it
   * the same thing with the slug "multi-storey". Two keys, one service, and it
   * appeared twice on screen. */
  const seenNames = new Set();
  const nameKey = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '');

  const addSvc = (slug, name, from) => {
    if (!slug || NOT_A_SERVICE.test(slug)) return;
    if (name && NOT_A_SERVICE_NAME.test(name)) return;
    if (name && seenNames.has(nameKey(name))) return;
    if (name) seenNames.add(nameKey(name));
    if (!services.has(slug) && !areas.has(slug)) services.set(slug, { name: name || titleise(slug), from });
  };
  const addArea = (slug, name, from) => {
    if (!slug || NOT_A_SERVICE.test(slug)) return;
    if (name && NOT_A_SERVICE_NAME.test(name)) return;
    if (name && seenNames.has(nameKey(name))) return;
    if (name) seenNames.add(nameKey(name));
    if (!areas.has(slug) && !services.has(slug)) areas.set(slug, { name: name || titleise(slug), from });
  };

  /* 0. WHAT THE MODEL READ. First, because it is the only signal here that
   * reads PROSE. A site whose coverage is one sentence in the hero -- "Locally
   * Serving Collingwood, Blue Mountain, Creemore, Stayner, Mansfield" -- has
   * nothing for any rule below to find, because every one of them reads markup
   * or URLs and none of them reads a sentence. */
  if (read) {
    /* A name the model kept that came from a URL keeps THAT URL's slug. The
     * slug is what the grid matches against the sitemap, so deriving a new one
     * from the name would throw away the page it was found on. */
    const nk = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '');
    const preSlug = new Map();
    for (const x of (pre ? pre.areas.concat(pre.services) : [])) preSlug.set(nk(x.name), x.slug);
    const slugFor = (n) => preSlug.get(nk(n)) || keyOf(n);

    /* A service whose page the model identified takes THAT page's slug, so
     * the grid finds the page that exists. Otherwise it falls back to the name,
     * and correctly finds nothing. */
    for (const name of read.services) {
      const url = read.pageFor && read.pageFor.get(name);
      addSvc(url ? (lastSeg(url) || keyOf(name)) : slugFor(name), name, 'read off your site');
    }
    for (const name of read.areas) addArea(slugFor(name), name, 'read off your site');

    /* Every candidate the model did NOT name as a non-place is kept. This is
     * the half that makes a truncated answer harmless -- it keeps too much, and
     * a wrong chip costs one click while a missing town costs a page. */
    for (const a of (pre ? pre.areas : [])) {
      if (!read.notPlaces.has(String(a.name).toLowerCase())) addArea(a.slug, a.name, a.from);
    }
  }

  /* 1. THE TREES, OVER THE WHOLE SITEMAP -- certain, and free.
   *
   * This read the 20 CRAWLED pages. So a site with 11 service pages and 45
   * service-area pages in its sitemap came back with the 3 services that
   * happened to get crawled, and guessed the rest into nonsense -- "Google",
   * "Automation", "Thunder" and "Firms" offered to a marketing agency as towns
   * it serves.
   *
   * /service-areas/barrie IS a Barrie page. Knowing that costs nothing: the
   * sitemap is one fetch and we already have it. No cleverness downstream beats
   * reading the list a site publishes of its own pages. The crawl cap limits
   * what can be GRADED and has never had anything to do with what can be
   * FOUND, and conflating the two is what produced the guessing. */
  let treeS = 0;
  let treeA = 0;
  const treeSrc = (sitemapPaths && sitemapPaths.length) ? sitemapPaths : pages.map((p) => p.url);
  for (const url of treeSrc) {
    const seg = slugOf(url);
    if (seg.length < 2) continue;
    const slug = seg[seg.length - 1];
    // Named by the page itself where we read it, else by its own slug.
    /* Named by the page where we read it, then by the words the site's own
     * menu uses, then by the slug. A slug gives "Linkedin Ads" and "Seo"; the
     * menu says "LinkedIn Ads" and "Search Engine Optimization", which is what
     * the business calls it and what the owner expects to see. */
    const named = byUrl.get(url) ? pageName(byUrl.get(url))
      : (linkText && linkText.get(slug)) || titleise(slug);
    if (/^services?$/i.test(seg[0])) { const n = services.size; addSvc(slug, named, 'services tree'); if (services.size > n) treeS++; }
    else if (AREA_WORDS.test(seg[0])) { const n = areas.size; addArea(slug, named, 'areas tree'); if (areas.size > n) treeA++; }
  }

  // 2. the nav the owner built themselves
  /* THE MENU IS ONLY ASKED WHEN THE TREE DID NOT ANSWER.
   *
   * Our own site has a "Service Areas" link in its header followed by Portfolio,
   * Client Login and a menu of CLIENTS, all at the top level -- so the run that
   * starts at the label swallowed them, and the audit offered "Dmt Building",
   * "Chicken The Run", "Custom Homes" and "Heavy Projects" as towns served.
   * They are client names from a navigation menu.
   *
   * The sibling-path rule cannot catch this: every one of those links is
   * top-level, so the parent path never changes and the run never ends. But
   * none of it was needed -- /service-areas/* had already given 45 towns off
   * the sitemap. A menu is a guess about where the areas are; the tree is the
   * site telling us. Having been told, stop guessing. */
  const knownPaths = new Set(sitemapPaths || pages.map((x) => x.url));

  const nav = navGroups(homeHtml);
  /* SERVICES FIRST, THEN AREAS. A nav label matching "Service Areas" starts a
   * run, and on a site with no areas menu that run collected the SERVICE links
   * sitting after it -- so /interlock-service came back as a town called
   * "Interlock". Reading the services first means addArea already knows those
   * slugs are services and refuses them, with no list of words involved. */
  if (treeS < 2) for (const [slug, text] of nav.services) addSvc(slug, text, 'your menu');
  if (treeA < 2) for (const [slug, text] of nav.areas) addArea(slug, text, 'your menu');

  /* 2b and 2c: READ THE HOMEPAGE, but only once the signals that actually
   * know have come back with less than a list. A site with a /services/ tree
   * does not need its menu guessed at. */
  /* Three reads, widening only when the one before came back with less than a
   * list: the services page, then a services section on the homepage, then the
   * homepage entire. Widening last is deliberate -- the whole homepage will
   * offer some rubbish, and that is still better than telling a business we
   * could not find services it lists on its front page. */
  if (!read && services.size < 2) {
    for (const [slug, text] of contentServices(hubHtml, false, knownPaths)) addSvc(slug, text, 'your services page');
  }
  if (!read && services.size < 2) {
    for (const [slug, text] of contentServices(homeHtml, true, knownPaths)) addSvc(slug, text, 'your services section');
  }
  /* THE UNSCOPED WHOLE-HOMEPAGE PASS IS GONE, AND SO IS WHAT IT NEEDED.
   *
   * It read every <strong> and <li> on the page and offered what it found as
   * services, which is how "46 Five-Star Reviews", "Direct Contact", "Our Work
   * Is Guaranteed", an obfuscated email address and the web designer's domain
   * arrived in a list of things a landscaper sells. Six word lists then grew to
   * strike those out by name -- five-star, reviews, guaranteed, before -- and
   * that could never converge: the next site says "Fully Insured" and the list
   * grows again, while a real service called "Quality Roofing" gets struck out
   * for containing a marketing word.
   *
   * The fault was never the vocabulary. It was asking a question with no
   * evidence behind it. A services region -- a /services/ page, or a homepage
   * section under a services heading -- is a place a site has SAID these are
   * its services. Arbitrary bold text is not evidence of anything, so it is no
   * longer asked, and nothing has to be struck out by name afterwards. */

  // 3 and 4 run on the flat pages only. Anything a tree or the nav already
  // placed is settled and must not be guessed at a second time.
  /* THE SLUG PASSES RUN OVER THE WHOLE SITEMAP, NOT THE 20 PAGES READ.
   *
   * Reading a URL costs nothing -- it is a string we already have -- and
   * restricting these passes to the crawl made the cap self-fulfilling: areas
   * were only ever found on pages we had fetched, so the grid could never show
   * a town past page 20, and looking existence up in the sitemap afterwards
   * could not help because the town was never a candidate in the first place.
   * Measured on a 145-page builder: 7 areas from the crawl, and the other 15
   * towns invisible, each one of them a cell reported as never built.
   *
   * Grading still needs the HTML and is still capped at 20. Finding out what
   * exists does not. */
  const flat = (sitemapPaths && sitemapPaths.length ? sitemapPaths : pages.map((p) => p.url))
    .filter((u) => {
      const seg = slugOf(u);
      if (!seg.length) return false;
      if (seg.some((x) => NOT_A_SERVICE.test(x))) return false;
      return !services.has(lastSeg(u)) && !areas.has(lastSeg(u));
    });

  const families = pickFamilyNames(recurringGrams(flat));

  /* A SITE THAT STATES ITS SERVICES DOES NOT NEED THEM INFERRED. DMT lists
   * seven under /services/; adding "Builders" from the grid slugs on top of
   * them is not extra information, it is noise over an answer we already had.
   * So the families are only offered as services where the site named too few
   * to go on -- below, they are still used to find the areas. */
  if (!read && services.size < 2) {
    for (const f of families) {
      const slug = f.gram.replace(/\s+/g, '-');
      let name = titleise(f.gram);
      for (const [u, p] of byUrl) if (stemsOf(u).join(' ') === f.gram) { name = pageName(p); break; }
      addSvc(slug, name, 'repeats across your URLs');
    }
  }

  /* THE GUESSWORK ONLY RUNS WHEN THE READING DID NOT.
   *
   * This is what "no common sense" meant, exactly. A lawn-care site was read
   * correctly -- Simcoe County, the GTA -- and then this line unioned slug
   * arithmetic over blog posts on top of it and offered the owner the towns of
   * "Mulch", "Fertilizer", "Watering Tips", "When Aerate" and "What Clippings".
   * /how-to-get-rid-of-grubs/ became "Rid".
   *
   * The fault was not the arithmetic. It was running the dumb system ALONGSIDE
   * the one that can read and merging the two, which can only ever make the
   * better answer worse. A fallback that runs when the primary succeeded is not
   * a fallback. So where the model read the page, nothing below guesses at
   * areas; where it could not, the arithmetic is still better than nothing. */
  /* A site that publishes a /service-areas/ tree has told us its towns. Running
   * the slug arithmetic on top could only add wrong ones, which is exactly what
   * it did. Same reasoning as not inferring services when the site lists them. */
  if (!read && treeA < 2) {
    for (const [slug, name] of residueAreas(flat)) addArea(slug, name, 'your URLs name it');
    // And the sentence that says where they work, which no URL pass can see.
    if (areas.size < 2 && homeHtml) {
      const txt = decode(strip(homeHtml).replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ');
      for (const [slug, name] of areasFromProse(txt)) addArea(slug, name, 'named on your page');
    }
  }

  /* The flat-site fallback: no family recurs 4+ times and no tree or menu said
   * anything, so there is no grid to read. Each page with a multi-word slug is
   * offered as its own service, named by its own H1. */
  if (!read && !families.length && services.size < 2) {
    for (const u of flat) {
      if (tokensOf(u).length < 2) continue;
      addSvc(lastSeg(u), pageName(byUrl.get(u)), 'a page of yours');
    }
  }

  /* STRIP THE TRADE OUT OF THE TOWN.
   *
   * An agency site came back serving "Online Marketing Aurora", "Internet
   * Marketing Guelph", "Digital Marketing Oshawa" and "Advertising Agency
   * Orillia" -- those are its own page TITLES, and the model handed them back
   * as places because that is what they look like in a menu. The town is in
   * each one; the trade words around it are the noise.
   *
   * A word that recurs across many area names cannot be the thing that makes
   * them different places, so it is not part of any of their names. Aurora,
   * Guelph, Oshawa and Orillia differ; "marketing" does not. Same for any word
   * already in a service name -- it was a service before it was a town.
   *
   * Deterministic on purpose. The model is better at reading than at being
   * consistent, and this is arithmetic over its answer rather than a second
   * question for it. */
  {
    const tok = (n) => String(n).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const freq = new Map();
    for (const v of areas.values()) for (const t of new Set(tok(v.name))) freq.set(t, (freq.get(t) || 0) + 1);
    const inServices = new Set();
    for (const v of services.values()) for (const t of tok(v.name)) inServices.add(t);

    /* Always noise, however rarely it appears. Frequency alone left "Call",
     * "Agencies", "Agency Toronto" and "Digital Ottawa" standing on a site
     * where each occurred once or twice. These are words about a business, not
     * about a place, in any town in the country. */
    const TRADE_WORDS = new Set(['call', 'agency', 'agencies', 'digital', 'online', 'internet',
      'advertising', 'marketing', 'seo', 'web', 'website', 'websites', 'consulting', 'consultant',
      'consultants', 'company', 'companies', 'enterprise', 'enterprises', 'group', 'service',
      'services', 'contracting', 'contractor', 'contractors', 'excavation', 'construction',
      'builder', 'builders', 'design', 'build', 'solutions', 'media', 'studio', 'studios',
      'professional', 'professionals', 'experts', 'expert', 'specialists', 'specialist',
      'near', 'best', 'top', 'local', 'free', 'quote', 'quotes', 'book', 'now', 'today']);

    const filler = new Set(TRADE_WORDS);
    for (const [t, n] of freq) {
      // A word in 3+ area names, or in a service name, and never a name entire.
      const isWholeName = [...areas.values()].some((v) => tok(v.name).length === 1 && tok(v.name)[0] === t);
      if (!isWholeName && (n >= 3 || inServices.has(t))) filler.add(t);
    }

    for (const [slug, v] of [...areas.entries()]) {
      // length > 1, not > 2: dropping two-letter tokens turned St Catharines
      // into "Catharines" and would do the same to Mt Albert.
      const kept = tok(v.name).filter((t) => !filler.has(t) && !/[0-9]/.test(t) && t.length > 1);
      // Nothing left once the trade is removed: it was never a place.
      if (!kept.length || kept.length > 3) { areas.delete(slug); continue; }
      const name = kept.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
      if (name.toLowerCase() !== String(v.name).toLowerCase()) {
        areas.delete(slug);
        const k = kept.join('-');
        if (!areas.has(k) && !services.has(k)) areas.set(k, { name, from: v.from });
      }
    }
  }

  /* THE SHORTER NAME IS THE PLACE. Over a whole sitemap the same town arrives
   * twice -- once clean and once with a service word still attached: "Barrie"
   * and "Additions Barrie", "Ajax" and "House Ajax", "Muskoka" and "Muskoka
   * Cottage". Both halves of each pair are the same town, and the longer one is
   * the one that failed to shed its service. So where one area's words are a
   * superset of another's, the superset goes.
   *
   * Dropping rather than merging is deliberate: a town listed twice is a town
   * the owner has to untick twice, and every wrong chip costs more trust than
   * a missing one, because a missing town can be typed into the box underneath. */
  for (const [slug, v] of [...areas.entries()]) {
    const mine = new Set(slug.split('-').filter(Boolean));
    for (const other of areas.keys()) {
      if (other === slug) continue;
      const theirs = other.split('-').filter(Boolean);
      if (theirs.length < mine.size && theirs.every((t) => mine.has(t))) { areas.delete(slug); break; }
    }
    void v;
  }

  const out = (m) => [...m.entries()].map(([slug, v]) => ({ slug, name: v.name, from: v.from }));
  return { services: out(services).slice(0, 24), areas: out(areas).slice(0, 60) };
}

const titleise = (s) => String(s).replace(/[-_]+/g, ' ')
  .replace(/\b([a-z])/g, (m, c) => c.toUpperCase()).trim();

/* ---------------------------------------------------------------------------
 * EXPORTED FOR THE TESTS, AND FOR NO OTHER REASON.
 *
 * Wrangler only looks for the default export, so these cost nothing at
 * runtime. They exist because which twenty pages get fetched is a decision
 * nothing could previously see: it happened inside audit(), behind a network
 * call, and the only way to find out what it chose was to run a real crawl
 * against a real site. test-sampling.mjs exercises them directly.
 * ------------------------------------------------------------------------ */

/* A SERVICES FOLDER BEATS THE MODEL. See the call site in audit(). Pulled out
 * so test-services-tree.mjs can hold it: the model's answer varies run to run,
 * and a rule that only applies behind a live model call is a rule nothing can
 * check. Mutates and returns `grid`. */
function preferServicesTree(grid, pre, linkText) {
  const tree = ((pre && pre.services) || []).filter((x) => x.from === 'services tree');
  if (tree.length < 2) return grid;
  const kn = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const byName = new Map(grid.services.map((x) => [kn(x.name), x]));
  grid.services_from_model = grid.services.map((x) => x.name);
  const byOwn = new Map();
  for (const x of grid.services) {
    if (!x.own) continue;
    const seg = String(x.own).replace(/[?#].*$/, '').replace(/\/+$/, '').split('/').filter(Boolean).pop();
    if (seg && !byOwn.has(seg)) byOwn.set(seg, x);
  }
  grid.services = tree.map((x) => {
    const m = byOwn.get(x.slug) || byName.get(kn(x.name)) || {};
    const name = (linkText && linkText.get(x.slug)) || m.name || x.name;
    return { ...x, name, own: x.own || m.own || null };
  });
  return grid;
}

export { preferServicesTree, pathKind, kindOf, census, spread, pickForCatalogue, fromSitemaps, audit, normaliseTarget, assess };
