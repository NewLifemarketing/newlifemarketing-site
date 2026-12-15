// Inserts /js/seo-attribution.js right after <head> on every real page.
// Idempotent: pages already carrying the marker are left alone, so it is safe
// to re-run after new pages are published.
//
// Skips: redirect stubs (http-equiv=refresh), portal/* (private client pages),
// partials/, and anything without a <head> tag. Same rules as add-gtm.mjs.
//
//   node scripts/add-attribution.mjs           # dry run, lists what would change
//   node scripts/add-attribution.mjs --write   # apply
//   node scripts/add-attribution.mjs --check   # exit 1 if any eligible page is missing it
//
// WHY EVERY PAGE AND NOT JUST THE PAGES WITH FORMS
//
// The page that earns the lead is almost never the page that takes it. Somebody
// arrives on a blog post from a search, reads it, clicks through to /contact/
// and fills the form there. If this only ran on /contact/, the referrer it saw
// would be our own blog post and the search would get no credit at all -- which
// is the exact bug the whole attribution system exists to avoid.
//
// So it has to be on the landing page, and any page can be a landing page.
// js/main.js reaches 531 of 683 and js/tracking.js reaches 456, which is why
// neither of them could carry this.
//
// WHY A SEPARATE FILE AND NOT A LINE IN add-gtm.mjs
//
// Different container, different failure. GTM breaking stops Google Ads
// counting conversions; this breaking stops us knowing which channel produced
// them. Keeping them apart means one can be rolled back without the other.
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const SRC = "/js/seo-attribution.js";
const MARK = "<!-- SEO attribution -->";
// Loaded synchronously and early, on purpose. It reads document.referrer, and
// a deferred script can run after a client-side redirect has already replaced
// it. The file is ~19KB and does no network work.
const SNIPPET = `${MARK}<script src="${SRC}"></script><!-- End SEO attribution -->`;

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MODE = process.argv.includes("--write") ? "write" : process.argv.includes("--check") ? "check" : "dry";
const SKIP_DIRS = new Set([".git", "node_modules", "partials", "portal", ".github"]);
const RX_HEAD = /<head(\s[^>]*)?>/i;

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (!SKIP_DIRS.has(name)) yield* walk(p); }
    else if (name.endsWith(".html")) yield p;
  }
}

const todo = [];
let already = 0, skipped = 0, duplicated = [];
for (const file of walk(ROOT)) {
  const src = readFileSync(file, "utf8");
  if (/http-equiv=["']refresh["']/i.test(src) || !RX_HEAD.test(src)) { skipped++; continue; }
  const n = src.split(SRC).length - 1;
  if (n > 1) { duplicated.push(file); continue; }
  if (n === 1) { already++; continue; }
  todo.push(file);
  if (MODE === "write") writeFileSync(file, src.replace(RX_HEAD, (m) => m + "\n" + SNIPPET));
}

const rel = (f) => relative(ROOT, f).split(sep).join("/");
console.log(`${MODE}: ${todo.length} page(s) ${MODE === "write" ? "updated" : "missing attribution"}, ${already} already have it, ${skipped} skipped (stubs/no head)`);
if (MODE !== "write") todo.slice(0, 15).forEach((f) => console.log("  - " + rel(f)));

// Two copies would run the capture twice. It is idempotent, so nothing breaks,
// but it is a sign a page was hand-edited and the next thing hand-edited may
// not be idempotent.
if (duplicated.length) {
  console.log(`\n${duplicated.length} page(s) load ${SRC} more than once:`);
  duplicated.slice(0, 10).forEach((f) => console.log("  - " + rel(f)));
}

if (MODE === "check" && (todo.length || duplicated.length)) process.exit(1);
