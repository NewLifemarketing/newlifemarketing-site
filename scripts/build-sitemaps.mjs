#!/usr/bin/env node
// build-sitemaps.mjs - make both sitemaps match the pages that exist on disk.
//
//   node scripts/build-sitemaps.mjs            write both
//   node scripts/build-sitemaps.mjs --check    report only, exit 1 if stale
//
// A doer, not a gate. The previous arrangement had sitemap-sort.mjs --add
// called by whoever published, and a guard that failed the PR when they
// forgot. That guard never once completed on a blog branch: the pipeline
// squash-merges a blog PR about 40 seconds after opening it, so the run was
// created, the branch deleted underneath it, and it died with zero jobs. Seven
// Sitemap guard runs and fifteen Tracking guard runs on blog/* branches, all
// failures, none of which ran a single step. A red X every morning that meant
// nothing is how a real failure gets waved past.
//
// So nothing is asked to remember. This reads the filesystem, so a page that
// slipped through last time is picked up on the next run, and a page that was
// deleted or turned into a redirect drops off - which the "only ever add"
// rule could never do.
//
// Run on main only (.github/workflows/sitemap-page.yml). A blog/<slug> branch
// is cut from an older main, so rebuilding there would drop every page added
// to main since the branch was created.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CHECK = process.argv.includes("--check");
const SITE = "https://newlifemarketing.ca";
const read = (rel) => readFileSync(join(ROOT, rel), "utf8");

// The sitemap page does not list ITSELF on the human page, but it is a real
// URL and belongs in sitemap.xml like any other. Excluding it from both is
// how the first version of this quietly proposed deleting it from the XML.
const SKIP_HTML = new Set(["/sitemap/"]);

// Nesting is the URL path: /a/b/ sits under /a/ when /a/ is itself a page.
// These seven are the exception, filed where a reader would look for them
// rather than where their URL puts them. Nothing in a path can express that,
// so it is declared. Remove an entry here and the page returns to top level.
const GROUP = new Map([
  ["/guides/account-based-marketing/", "/services/"],
  ["/guides/demand-generation/",       "/services/"],
  ["/guides/go-to-market-strategy/",   "/services/"],
  ["/guides/intent-signal-marketing/", "/services/"],
  ["/growth-partner-system/",          "/services/"],
  ["/starter-system/",                 "/services/"],
  ["/trades-growth-system/",           "/services/"],
]);

const decode = (s) => s
  .replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "\u2019")
  .replace(/&quot;/g, '"').replace(/&nbsp;/g, " ")
  .replace(/&mdash;/g, "\u2014").replace(/&ndash;/g, "\u2013");
const esc = (s) => String(s ?? "")
  .replace(/&(?![a-zA-Z#0-9]+;)/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\u2019/g, "&rsquo;");

// The label is the page title with its "| NewLife ..." tail removed, which is
// the convention the file already follows, 185 entries to 0. NOT the first
// pipe-separated segment: "SEO Services Barrie | Barrie SEO Agency | NewLife
// Marketing" is listed as "SEO Services Barrie | Barrie SEO Agency", and
// splitting on the first pipe would silently retitle about 185 entries.
const label = (title) => title.replace(/\s*[|\u2013\u2014]\s*NewLife\b[\s\S]*$/i, "").trim() || title;

// core.quotePath=false: with git's default a non-ASCII path comes back wrapped
// in quotes with octal escapes and matches nothing. Two cafe posts are the only
// ones affected, which is exactly why it would go unnoticed.
const files = execFileSync("git", ["-c", "core.quotePath=false", "ls-files", "*.html"],
  { cwd: ROOT, encoding: "utf8" })
  .split("\n").filter((f) => f.endsWith("index.html") && !f.startsWith("partials/"));

const pages = [];
for (const f of files) {
  const src = read(f);
  if (/http-equiv=["']refresh["']/i.test(src)) continue;
  if (/<meta[^>]+name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(src)) continue;
  const url = ("/" + f.replace(/(^|\/)index\.html$/, "$1")).normalize("NFC");
  const t = src.match(/<title>([\s\S]*?)<\/title>/i);
  pages.push({ url, label: t ? label(decode(t[1].replace(/\s+/g, " ").trim())) : url });
}

// ------------------------------------------------------------- /sitemap/ ----
const sortKey = (s) => s.toLowerCase().replace(/^[^a-z0-9]+/, "");
const listed = pages.filter((p) => !SKIP_HTML.has(p.url));
const byUrl = new Map(listed.map((p) => [p.url, p]));
const kids = new Map(), top = [];
for (const p of listed) {
  const segs = p.url.replace(/^\/|\/$/g, "").split("/");
  const derived = segs.length > 1 ? "/" + segs.slice(0, -1).join("/") + "/" : null;
  const parent = GROUP.get(p.url) ?? derived;
  if (parent && byUrl.has(parent)) {
    if (!kids.has(parent)) kids.set(parent, []);
    kids.get(parent).push(p);
  } else top.push(p);
}
const sort = (a) => a.sort((x, y) => sortKey(x.label) < sortKey(y.label) ? -1 : sortKey(x.label) > sortKey(y.label) ? 1 : 0);
for (const v of kids.values()) sort(v);
const li = (p) => `<li><a href="${p.url}">${esc(p.label)}</a>`
  + (kids.has(p.url) ? `<ul>${sort(kids.get(p.url)).map(li).join("")}</ul>` : "") + "</li>";
const listHtml = `<ul class="sitemap-list">${sort(top).map(li).join("")}</ul>`;

// Find the list's MATCHING close. A greedy match runs to the last </ul> in the
// document, which is in the footer, and would delete the page below it.
function findList(html) {
  const start = html.indexOf('<ul class="sitemap-list">');
  if (start === -1) return null;
  const re = /<ul\b[^>]*>|<\/ul>/g; re.lastIndex = start;
  let depth = 0, m;
  while ((m = re.exec(html)) !== null) {
    depth += m[0] === "</ul>" ? -1 : 1;
    if (depth === 0) return { start, end: m.index + m[0].length };
  }
  return null;
}
const smPath = join(ROOT, "sitemap", "index.html");
if (!existsSync(smPath)) { console.error("  ! sitemap/index.html is missing"); process.exit(2); }
const curHtml = readFileSync(smPath, "utf8");
const loc = findList(curHtml);
if (!loc) { console.error("  ! could not locate the list - leaving it alone"); process.exit(2); }
let htmlStale = curHtml.slice(loc.start, loc.end) !== listHtml;
if (htmlStale && !CHECK) {
  const next = curHtml.slice(0, loc.start) + listHtml + curHtml.slice(loc.end);
  if (!next.includes("<footer")) { console.error("  ! refusing to write: footer would be lost"); process.exit(2); }
  writeFileSync(smPath, next, "utf8");
}

// ------------------------------------------------------------ sitemap.xml ---
// Existing <lastmod> values are kept. A page that is new here gets today's
// date; a page that stopped being indexable is dropped.
const xmlRaw = read("sitemap.xml");
const had = new Map();
for (const m of xmlRaw.matchAll(/<url>\s*<loc>\s*([^<\s]+)\s*<\/loc>\s*(?:<lastmod>\s*([^<\s]+)\s*<\/lastmod>)?\s*<\/url>/g)) {
  had.set(m[1].replace(SITE, ""), m[2] || null);
}
// A page that is new to the file takes its date from git, not from today.
// Today's date on a page that last changed in July is an invented freshness
// claim, and a sitemap is read by Google as a statement of fact. This matters
// most in the case this script exists for: an entry that went missing and is
// being restored did not change just because it was restored.
const today = new Date().toISOString().slice(0, 10);
const gitDate = (url) => {
  const f = (url === "/" ? "" : url.slice(1)) + "index.html";
  try {
    const d = execFileSync("git", ["log", "-1", "--format=%cs", "--", f],
      { cwd: ROOT, encoding: "utf8" }).trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : today;
  } catch { return today; }
};
const wantXml = ["<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
  "<urlset xmlns=\"http://www.sitemaps.org/schemas/sitemap/0.9\">",
  ...pages.map((p) => p.url).sort().map((u) => {
    const mod = had.has(u) ? had.get(u) : gitDate(u);
    return `  <url><loc>${SITE}${u}</loc>${mod ? `<lastmod>${mod}</lastmod>` : ""}</url>`;
  }),
  "</urlset>", ""].join("\n");
let xmlStale = xmlRaw !== wantXml;
if (xmlStale && !CHECK) writeFileSync(join(ROOT, "sitemap.xml"), wantXml, "utf8");

// ----------------------------------------------------------------- report ---
const added = pages.filter((p) => !had.has(p.url)).map((p) => p.url);
const all = new Set(pages.map((p) => p.url));
const gone = [...had.keys()].filter((u) => !all.has(u));
console.log(`indexable pages   : ${pages.length}`);
console.log(`/sitemap/         : ${htmlStale ? (CHECK ? "STALE" : "rewritten") : "up to date"}`);
console.log(`sitemap.xml       : ${xmlStale ? (CHECK ? "STALE" : "rewritten") : "up to date"}`);
if (added.length) console.log(`  + added   : ${added.join(", ")}`);
if (gone.length)  console.log(`  - removed : ${gone.join(", ")}`);
if (CHECK && (htmlStale || xmlStale)) {
  console.error("\nFAIL - run: node scripts/build-sitemaps.mjs");
  process.exit(1);
}
console.log(CHECK ? "\nOK - both sitemaps are current." : "\nDone.");
