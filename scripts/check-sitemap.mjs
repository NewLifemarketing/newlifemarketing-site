// Every indexable page must be listed in sitemap.xml and on /sitemap/.
//
//   node scripts/check-sitemap.mjs            report, exit 1 if anything fails
//   node scripts/check-sitemap.mjs --list     also print every page it skipped
//
// Why this exists, and why it is repo-wide.
//
// sitemap-sort.mjs --check already guards alphabetical order, but it is only
// called from validate-blog-pr.mjs and validate-landing-pr.mjs. That means the
// sitemap is only ever checked when the PR happens to be a blog post or a
// landing page. On 2026-12-03 the PR "Client pages: in-depth rewrites with
// website links" published two full case studies:
//
//   /case-studies/chicken-on-the-run-fall-2026/
//   /case-studies/ecommerce-black-friday-2026/
//
// Neither validator runs on a PR of that shape, so nothing asked whether the
// new pages were in the sitemap. They were not, and stayed unlisted for four
// days until somebody counted the files by hand. The gap is not "case studies
// were forgotten": it is that the only sitemap gate was attached to two page
// types out of however many the site grows. This check is attached to the
// repository instead, so the next page type is covered before it exists.
//
// What counts as indexable, and what is deliberately skipped:
//
//   skipped  a redirect stub (meta http-equiv=refresh). 135 of these exist
//            from the October URL moves. They must stay OUT of the sitemap:
//            their job is to hand their history to the page their canonical
//            names, and listing them would ask Google to keep them instead.
//   skipped  any page carrying robots noindex. If a page says don't index me,
//            the sitemap agreeing with it is correct, not a bug. This is the
//            single most important exemption: it is what lets somebody take a
//            page out of the index without this gate fighting them.
//   skipped  partials/ (fragments, not pages) and 404.html (not a URL).
//   skipped  anything in SKIP below, each with the reason written down.
//
// Everything else is a page a person can reach and Google is allowed to keep,
// so it must be findable from the sitemap. Both sitemaps: sitemap.xml is for
// crawlers and /sitemap/ is the human one, and sitemap-sort.mjs --add writes
// both, so a page in one and not the other means somebody edited by hand.
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const LIST = process.argv.includes("--list");

// Pages that are real, indexable, and still not sitemap entries. Each one needs
// a reason here, so that "why isn't this listed?" has an answer that is not
// "nobody noticed". An empty list is the healthy state.
const SKIP = new Map([
  ["/sitemap/", "the sitemap page itself; it does not list itself"],
]);

const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

// foo/bar/index.html -> /foo/bar/ , index.html -> /
// Normalised to NFC because this is compared against the sitemap by string
// equality, and the same "é" can be one code point or two depending on which
// machine created the directory.
const urlOf = (file) => ("/" + file.replace(/(^|\/)index\.html$/, "$1").replace(/^\/+/, "")).normalize("NFC");

const fails = [], skipped = [];

// ---------------------------------------------------------------- the pages
// core.quotePath=false matters: with git's default, a path containing any
// non-ASCII character comes back wrapped in quotes with octal escapes
// ("blog/how-caf\303\251s-get-more-customers/index.html"), which then matches
// nothing. This check's first CI run failed for exactly that reason while
// passing locally, and reported two live pages as missing. The two café posts
// are the only ones affected today, which is precisely why it would have gone
// unnoticed: it looks like a correct failure until you open the page.
const files = execFileSync("git", ["-c", "core.quotePath=false", "ls-files", "*.html"], { cwd: ROOT, encoding: "utf8" })
  .split("\n")
  .filter((f) => f.endsWith("index.html") && !f.startsWith("partials/"));

const indexable = [];
// Link text on /sitemap/ is compared against these, so the two cannot drift.
const titleOf = new Map();
const text = (t) => t.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "\u2019")
  .replace(/&quot;/g, '"').replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
// The convention, 185 entries to 0: the page title with its "| NewLife ..."
// tail dropped. Both forms are accepted so a full title is never a failure.
const noSuffix = (t) => t.replace(/\s*[|\u2013\u2014]\s*NewLife\b[\s\S]*$/i, "").trim();
const norm = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
for (const f of files) {
  const s = read(f);
  const url = urlOf(f);
  // A stub is identified by the refresh it sends, not by its size or its text,
  // because the only thing that makes it a stub is that it forwards.
  if (/http-equiv=["']refresh["']/i.test(s)) { skipped.push([url, "redirect stub"]); continue; }
  // Matches noindex anywhere in the robots content, so "noindex, follow" counts.
  // A pattern of content="noindex" alone missed two pages when this was first
  // written by hand, which is exactly the kind of near-miss a gate is for.
  if (/<meta[^>]+name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(s)) { skipped.push([url, "noindex"]); continue; }
  if (SKIP.has(url)) { skipped.push([url, SKIP.get(url)]); continue; }
  const tm = s.match(/<title>([\s\S]*?)<\/title>/i);
  titleOf.set(url, tm ? text(tm[1]) : null);
  indexable.push(url);
}

// -------------------------------------------------------------- the sitemaps
if (!existsSync(join(ROOT, "sitemap.xml"))) { console.log("::error::sitemap.xml is missing."); process.exit(1); }

const xml = read("sitemap.xml");
const locs = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1]);
const xmlUrls = new Set(locs.map((u) => u.replace(/^https?:\/\/[^/]+/, "")));

const htmlSitemap = existsSync(join(ROOT, "sitemap", "index.html")) ? read("sitemap/index.html") : "";
// Only the sitemap's OWN list counts. Collecting every <a> in the file let the
// header mega-nav stand in for a missing entry: /editor/ and
// /clients/southern-tree-service/ were absent from the list for weeks and this
// check passed, because both are in the nav.
const listBlock = (() => {
  const i = htmlSitemap.indexOf('<ul class="sitemap-list">');
  if (i === -1) return "";
  let d = 0;
  for (const m of htmlSitemap.slice(i).matchAll(/<(\/?)ul\b[^>]*>/g)) {
    d += m[1] ? -1 : 1;
    if (d === 0) return htmlSitemap.slice(i, i + m.index + m[0].length);
  }
  return "";
})();
const humanText = new Map();
for (const m of listBlock.matchAll(/<a href="(\/[^"#?]*)"[^>]*>([\s\S]*?)<\/a>/g)) {
  if (!humanText.has(m[1])) humanText.set(m[1], text(m[2]));
}
const humanUrls = new Set(humanText.keys());

// 1. Indexable page not in sitemap.xml. The failure this check was built for.
for (const url of indexable) {
  if (!xmlUrls.has(url)) fails.push(`${url} is indexable but is not in sitemap.xml. Add it with: node scripts/sitemap-sort.mjs --add https://newlifemarketing.ca${url} --title "<the page's title>"`);
}

// 2. In sitemap.xml but not on /sitemap/. Both are written by --add together,
//    so a page in one and not the other means one was edited by hand.
if (htmlSitemap) {
  for (const url of indexable) {
    if (xmlUrls.has(url) && !humanUrls.has(url)) fails.push(`${url} is in sitemap.xml but not listed on /sitemap/. Both are written together by sitemap-sort.mjs --add.`);
  }
}

// 2b. Listed under the wrong name. A sitemap is also internal linking, so the
//     anchor text is a ranking signal; seven service pages still said "Ontario"
//     in the list while their titles and their locked primary keywords said
//     "Barrie". Nothing compared the two, so it drifted silently.
for (const url of indexable) {
  const link = humanText.get(url);
  const title = titleOf.get(url);
  if (!link || !title) continue;
  if (norm(link) === norm(title) || norm(link) === norm(noSuffix(title))) continue;
  fails.push(`/sitemap/ lists ${url} as "${link}", but the page's title is "${title}". Use the title, without its "| NewLife ..." tail.`);
}

// 3. A sitemap entry whose page does not exist, or exists but must not be
//    indexed. Either one asks Google to crawl something it should not.
const onDisk = new Map(files.map((f) => [urlOf(f), f]));
const skippedUrls = new Map(skipped);
for (const url of xmlUrls) {
  if (SKIP.has(url)) continue;
  if (!onDisk.has(url)) fails.push(`sitemap.xml lists ${url}, but no page exists at that path.`);
  else if (skippedUrls.has(url)) fails.push(`sitemap.xml lists ${url}, but that page is a ${skippedUrls.get(url)} and must not be listed.`);
}

// 4. Alphabetical order, which until now only blog and landing PRs checked.
const sorted = [...locs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const firstOutOfOrder = locs.findIndex((u, i) => u !== sorted[i]);
if (firstOutOfOrder !== -1) fails.push(`sitemap.xml is out of alphabetical order, first at entry ${firstOutOfOrder + 1} (${locs[firstOutOfOrder]}). Fix with: node scripts/sitemap-sort.mjs --write`);

// ------------------------------------------------------------------- report
console.log(`${indexable.length} indexable page(s), ${xmlUrls.size} sitemap entries, ${skipped.length} skipped.`);
if (LIST) for (const [url, why] of skipped) console.log(`  skip  ${url}  (${why})`);

for (const f of fails) console.log(`::error::${f}`);
console.log(fails.length ? `\nSitemap check FAILED (${fails.length}).` : "\nSitemap check passed: every indexable page is listed.");
process.exit(fails.length ? 1 : 0);
