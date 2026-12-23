#!/usr/bin/env node
/**
 * sitemap-sort.mjs — keep sitemap.xml in alphabetical order by <loc>.
 *
 *   node scripts/sitemap-sort.mjs            report order, change nothing
 *   node scripts/sitemap-sort.mjs --check    exit 1 if out of order (CI gate)
 *   node scripts/sitemap-sort.mjs --write    sort in place
 *   node scripts/sitemap-sort.mjs --add URL  insert one URL in the right place
 *   node scripts/sitemap-sort.mjs --touch URL   set one page's <lastmod> to today
 *   node scripts/sitemap-sort.mjs --backfill    fill missing <lastmod> from git
 *                                               (--min-lines N, default 25)
 *
 * --add and --touch accept --on YYYY-MM-DD, for a page that went live before
 * anyone got round to listing it.
 *
 * Owner instruction, 2026-09-30: when a new page is added it must be added to
 * the sitemap IN ALPHABETICAL ORDER.
 *
 * Why a script and not just an instruction in the agent files. Every
 * site-publisher currently says "append one <url>", which is how all four
 * sitemaps drifted out of order in the first place -- 134 of NewLife's 234
 * entries, 44 of DMT's 32. Appending also puts every blog PR's edit on the same
 * final line, which is a guaranteed conflict the moment two PRs are open, and
 * that is a large part of why ten PRs sat stranded for three weeks. Sorting
 * spreads inserts across the file and makes most of those conflicts disappear.
 *
 * An instruction alone would not hold. The duplicated-lead bug on 2026-09-29
 * was already written down as a rule and still shipped, in about a minute,
 * because nothing checked. So --check runs in the PR validator.
 *
 * Each <url> block is moved verbatim, never rebuilt: several entries carry
 * lastmod/changefreq/priority and rewriting them would silently drop those.
 *
 * ---------------------------------------------------------------- <lastmod>
 *
 * Added 2026-12-10. Google crawls this site on a budget, 532 URLs and nothing
 * to tell it which have moved on, so a post rewritten last week can sit
 * unrecrawled while pages untouched for a year get re-fetched. <lastmod> is
 * the hint that fixes that. It says nothing about ranking.
 *
 * THE ONE RULE: a date in here corresponds to a real change to that page.
 *
 * Google honours lastmod only while it matches what it actually finds, and the
 * usual way to lose that is to stamp every URL with today's date on every
 * deploy, because that is the easy thing to script. Do it and the field is
 * discounted across the whole site, which is worse than the nothing we had
 * before. Hence four commands and a prohibition:
 *
 *   --add        dates the new entry, because that page is new today
 *   --touch      dates one page, run when that page is genuinely edited
 *   --backfill   reads each page's real last-commit date out of git
 *   --write      sorts, and never adds or alters a lastmod
 *
 * The last one is load-bearing. Sorting rewrites 500 blocks at a time and runs
 * after almost every change, so stamping there would reproduce exactly the
 * everything-changed-today pattern that gets the field ignored. The sort moves
 * blocks verbatim, and that is what keeps this honest.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'sitemap.xml');
const HTML_FILE = path.join(ROOT, 'sitemap', 'index.html');

/**
 * Insert one <li><a href=URL>TITLE</a></li> into /sitemap/index.html,
 * alphabetically by title, inside the right parent list.
 *
 * Returns the new HTML, the original unchanged if the URL is already listed,
 * or null if no list could be found (caller reports rather than guessing).
 */
function insertIntoHtmlSitemap(html, url, title) {
  const slugPath = url.replace(/^https?:\/\/[^/]+/, '');

  // Titles usually arrive already HTML-escaped, because --title is lifted from
  // the page's own <title> tag. Escaping "&" unconditionally turned an existing
  // "&amp;" into "&amp;amp;", which a browser renders as the literal text
  // "&amp;" -- six links on /sitemap/ read "Awards &amp; Recognition" that way.
  // The lookahead leaves a well-formed entity alone and escapes a bare "&".
  const esc = (t) => t
    .replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#[xX][0-9a-fA-F]+);)/g, '&amp;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const li = `<li><a href="${slugPath}">${esc(title)}</a></li>`;

  // A child page (/blog/x/, /articles/x/) belongs in the nested <ul> that
  // follows its parent's own link. Anything else is a top-level entry.
  const seg = slugPath.replace(/^\/|\/$/g, '').split('/');
  const parentPath = seg.length > 1 ? `/${seg[0]}/` : null;

  // Everything below must be scoped to the sitemap list itself. The page's own
  // nav mega-menu also contains href="/blog/" followed by a <ul>, and matching
  // that put the first test insert at the very top of the list instead of in
  // alphabetical position. Find the list first, then search inside it.
  const listAnchor = html.indexOf('<ul class="sitemap-list"');
  if (listAnchor === -1) return null;

  // "Already there?" has to be asked of the LIST, not of the page. It used to
  // be asked of the whole file, which meant any page linked from the site
  // header could never be added: /portal/ is "Client Login" in the header of
  // every page, so this returned "already listed, nothing to do" while
  // check-sitemap.mjs -- which reads only the list -- kept failing on it. The
  // two disagreed, and the one that writes was the one that was wrong.
  const listBlock = (() => {
    let d = 0;
    for (const m of html.slice(listAnchor).matchAll(/<(\/?)ul\b[^>]*>/g)) {
      d += m[1] ? -1 : 1;
      if (d === 0) return html.slice(listAnchor, listAnchor + m.index + m[0].length);
    }
    return html.slice(listAnchor);
  })();
  if (listBlock.includes(`href="${slugPath}"`)) return html;      // already there

  let listStart = -1, listEnd = -1;
  if (parentPath) {
    const anchor = html.indexOf(`href="${parentPath}"`, listAnchor);
    if (anchor !== -1) {
      const ulAt = html.indexOf('<ul>', anchor);
      if (ulAt !== -1) {
        // match to the matching </ul>, allowing for deeper nesting
        let depth = 0, i = ulAt;
        while (i < html.length) {
          if (html.startsWith('<ul', i)) { depth++; i = html.indexOf('>', i) + 1; continue; }
          if (html.startsWith('</ul>', i)) { depth--; if (!depth) { listEnd = i; break; } i += 5; continue; }
          i++;
        }
        listStart = html.indexOf('>', ulAt) + 1;
      }
    }
  }
  if (listStart === -1) {
    const ulAt = html.indexOf('<ul class="sitemap-list"');
    if (ulAt === -1) return null;
    listStart = html.indexOf('>', ulAt) + 1;
    // the top-level list ends at its own matching </ul>
    let depth = 0, i = ulAt;
    while (i < html.length) {
      if (html.startsWith('<ul', i)) { depth++; i = html.indexOf('>', i) + 1; continue; }
      if (html.startsWith('</ul>', i)) { depth--; if (!depth) { listEnd = i; break; } i += 5; continue; }
      i++;
    }
  }
  if (listStart === -1 || listEnd === -1) return null;

  const inner = html.slice(listStart, listEnd);
  // Only this list's OWN <li> items: split on top-level <li>, ignoring nested.
  const items = [];
  let d = 0, start = -1;
  for (let i = 0; i < inner.length; i++) {
    if (inner.startsWith('<li', i)) { if (d === 0) start = i; d++; }
    else if (inner.startsWith('</li>', i)) { d--; if (d === 0) { items.push(inner.slice(start, i + 5)); } }
  }
  const textOf = (s) => {
    const m = s.match(/<a[^>]*>([\s\S]*?)<\/a>/i);
    return (m ? m[1] : s).replace(/<[^>]+>/g, '').trim().toLowerCase();
  };
  const key = title.trim().toLowerCase();
  let at = items.findIndex((it) => textOf(it) > key);
  if (at === -1) at = items.length;
  const rebuilt = items.slice(0, at).join('') + li + items.slice(at).join('');
  return html.slice(0, listStart) + rebuilt + html.slice(listEnd);
}

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const valOf = (f) => { const i = argv.indexOf(f); return i > -1 ? argv[i + 1] : null; };

const mode = has('--write') ? 'write'
  : has('--check') ? 'check'
  : has('--add') ? 'add'
  : has('--touch') ? 'touch'
  : has('--backfill') ? 'backfill'
  : 'report';
const addUrl = valOf('--add');
const addTitle = valOf('--title');
const touchUrl = valOf('--touch');

// --on dates an entry something other than today, for a page that went live
// before anyone listed it. Validated rather than trusted: a malformed date is
// worse than no date, because Google drops the whole entry's hint and nothing
// here would ever say so.
const onDate = valOf('--on');
if (onDate && !/^\d{4}-\d{2}-\d{2}$/.test(onDate)) {
  console.error(`--on must be YYYY-MM-DD, got: ${onDate}`);
  process.exit(2);
}
// UTC, so the same change produces the same date on a laptop and in Actions.
const today = () => new Date().toISOString().slice(0, 10);
const stampDate = onDate || today();

// How big a diff counts as that page really changing, for --backfill. See
// lastRealEdit below for why this is not simply "git touched the file".
const minLines = Number(valOf('--min-lines') ?? 25);
if (!Number.isFinite(minLines) || minLines < 1) {
  console.error(`--min-lines must be a positive number, got: ${valOf('--min-lines')}`);
  process.exit(2);
}

if (!fs.existsSync(FILE)) {
  console.error(`No sitemap.xml at ${FILE}`);
  process.exit(2);
}

const src = fs.readFileSync(FILE, 'utf8');
const nl = src.includes('\r\n') ? '\r\n' : '\n';

// Capture whole <url>…</url> blocks with their own indentation, plus whatever
// sits before the first and after the last, so the XML declaration, the
// <urlset> attributes and any comments survive untouched.
const BLOCK = /[ \t]*<url>[\s\S]*?<\/url>[ \t]*\r?\n?/g;
const blocks = src.match(BLOCK) || [];
if (!blocks.length) {
  console.error('No <url> blocks found — is this a sitemap?');
  process.exit(2);
}

const firstAt = src.indexOf(blocks[0]);
const lastBlock = blocks[blocks.length - 1];
const endAt = src.lastIndexOf(lastBlock) + lastBlock.length;
const head = src.slice(0, firstAt);
const tail = src.slice(endAt);

const locOf = (b) => {
  const m = b.match(/<loc>([\s\S]*?)<\/loc>/i);
  return m ? m[1].trim() : '';
};

const lastmodOf = (b) => {
  const m = b.match(/<lastmod>([\s\S]*?)<\/lastmod>/i);
  return m ? m[1].trim() : null;
};

/**
 * Set (or replace) one block's <lastmod>, leaving everything else in the block
 * exactly as it was -- changefreq and priority included, which is why this
 * edits in place instead of rebuilding the block from its loc.
 */
const setLastmod = (block, date) => {
  if (/<lastmod>/i.test(block)) {
    return block.replace(/<lastmod>[\s\S]*?<\/lastmod>/i, `<lastmod>${date}</lastmod>`);
  }
  // Sitemaps 0.9 requires loc first and lastmod straight after it.
  return block.replace(/(<\/loc>)/i, `$1<lastmod>${date}</lastmod>`);
};

/** https://site/foo/ -> foo/index.html ; https://site/ -> index.html */
const fileForUrl = (url) => {
  const rel = url.replace(/^https?:\/\/[^/]+/, '').replace(/^\/+|\/+$/g, '');
  return rel === '' ? 'index.html' : path.join(rel, 'index.html');
};

/**
 * When each page was last REALLY edited: { 'foo/index.html': '2026-10-23' }.
 *
 * Not simply "when git last touched the file", which was the first attempt and
 * was wrong in a way worth recording. Two sitewide commits -- a reviews widget
 * on 2026-12-07 (307 files) and a cleanup on 2026-12-03 -- are the most recent
 * commit for almost every page in the repo, so that rule dated 526 of 532
 * pages inside one week and produced five distinct dates across the whole
 * site. Every one of those dates was true at the file level and the result was
 * still useless: a sitemap claiming the entire site changed last Monday gives
 * Google nothing to prioritise, and invites it to stop believing the field.
 *
 * So a page's date is the last commit that changed THAT PAGE by at least
 * --min-lines lines (default 25). A one-line sweep through 300 files does not
 * count as that page changing; a rewrite does. On this repo that gives 70
 * distinct dates spanning five months, which is a signal rather than a shrug.
 *
 * The threshold errs deliberately towards saying nothing. A small but real
 * edit (a changed price, a new headline) falls under it and leaves the page
 * dated earlier than the truth, which costs a little crawl priority. The
 * opposite error, claiming a change that did not happen, is the one that gets
 * lastmod discounted site-wide. Under-claiming is recoverable; over-claiming is
 * not. --touch exists for the small edit that does matter: running it is a
 * person saying so.
 *
 * One `git log --numstat` pass, because the first version shelled out once per
 * URL and took 35 seconds to be wrong.
 */
const lastRealEdit = (minLines) => {
  const out = execFileSync('git',
    ['-c', 'core.quotePath=false', 'log', '--format=C %cs', '--numstat'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });

  // git log is newest first, so the first date seen for a file is the latest.
  const seen = new Map();
  let date = null;
  for (const line of out.split('\n')) {
    if (line.startsWith('C ')) { date = line.slice(2).trim(); continue; }
    if (!line || !date) continue;
    const parts = line.split('\t');
    if (parts.length !== 3) continue;
    const [added, deleted, file] = parts;
    if (added === '-' || deleted === '-') continue;          // binary
    if (Number(added) + Number(deleted) < minLines) continue;
    if (!seen.has(file)) seen.set(file, date);
  }
  return seen;
};

let working = blocks.slice();

// --add: refuse a duplicate rather than creating a second entry for one page.
if (mode === 'add') {
  if (!addUrl) { console.error('--add needs a URL'); process.exit(2); }
  const url = addUrl.trim();
  // Present in the XML is NOT "nothing to do" -- the page may still be missing
  // from /sitemap/. This exited early and left local-seo-for-dentists-in-newmarket
  // in sitemap.xml but absent from the human sitemap, which is exactly the drift
  // between the two files that --add exists to prevent. Fall through instead.
  if (working.some((b) => locOf(b) === url)) {
    console.log(`Already in sitemap.xml: ${url}`);
  } else {
    const indent = (blocks[0].match(/^[ \t]*/) || [''])[0];
    // The page is new today, so this date is true by construction. It is the
    // only stamp that needs no evidence beyond the fact that we are adding it.
    working.push(`${indent}<url><loc>${url}</loc><lastmod>${stampDate}</lastmod></url>${nl}`);
  }
}

// --touch: one page was edited, so say so. Separate from --add because an edit
// and a publication are different events and only one of them creates a <url>.
if (mode === 'touch') {
  if (!touchUrl) { console.error('--touch needs a URL'); process.exit(2); }
  const url = touchUrl.trim();
  const at = working.findIndex((b) => locOf(b) === url);
  if (at === -1) {
    console.error(`Not in sitemap.xml: ${url}`);
    console.error('A page that is not listed needs --add, not --touch.');
    process.exit(1);
  }
  const was = lastmodOf(working[at]);
  working[at] = setLastmod(working[at], stampDate);
  console.log(was ? `${url}: lastmod ${was} -> ${stampDate}` : `${url}: lastmod set to ${stampDate}`);
}

// --backfill: the 532 entries that predate this feature. Their honest date is
// whenever git last touched that page, which is a fact rather than a guess, so
// this is the one bulk operation allowed to write dates. It fills only blanks:
// an existing lastmod is somebody's deliberate statement and is left alone.
if (mode === 'backfill') {
  const edits = lastRealEdit(minLines);
  let filled = 0;
  const undated = [];
  for (let i = 0; i < working.length; i++) {
    if (lastmodOf(working[i])) continue;   // somebody's deliberate date; leave it
    const url = locOf(working[i]);
    // Git reports forward slashes on every platform; path.join would give
    // backslashes here on Windows and match nothing.
    const file = fileForUrl(url).split(path.sep).join('/');
    const date = edits.get(file);
    if (!date) { undated.push(url); continue; }
    working[i] = setLastmod(working[i], date);
    filled++;
  }

  // A date nobody can distinguish from its neighbours is not worth sending, so
  // say how well this actually separated the pages instead of only how many it
  // wrote. If 'distinct' is small, the threshold is too low for this history.
  const dates = working.map(lastmodOf).filter(Boolean).sort();
  const distinct = new Set(dates).size;
  const busiest = dates.reduce((best, d, _i, all) => {
    const c = all.filter((x) => x === d).length;
    return c > best[1] ? [d, c] : best;
  }, ['', 0]);

  console.log(`Filled ${filled} lastmod at >=${minLines} changed lines.`);
  if (dates.length) {
    console.log(`${distinct} distinct date(s), ${dates[0]} to ${dates[dates.length - 1]}; `
      + `busiest ${busiest[0]} with ${busiest[1]}.`);
    if (distinct < 10) {
      console.log('\nThat is barely a signal. Nearly every page shares a date, which tells');
      console.log('Google nothing about what to recrawl. Raise --min-lines and run it again.');
    }
  }
  if (undated.length) {
    console.log(`\n${undated.length} page(s) left undated, having no edit that size:`);
    for (const u of undated.slice(0, 10)) console.log(`  ${u}`);
    if (undated.length > 10) console.log(`  ... and ${undated.length - 10} more`);
    console.log('That is fine. No date is better than one that is not true.');
  }
}

const locs = working.map(locOf);
// Plain byte order, so it matches `sort` and is stable across machines and
// locales. Locale-aware collation would order differently on a different box,
// and then --check fails for nobody's benefit.
const sorted = working.slice().sort((a, b) => (locOf(a) < locOf(b) ? -1 : locOf(a) > locOf(b) ? 1 : 0));
const sortedLocs = sorted.map(locOf);

const outOfOrder = locs.filter((l, i) => l !== sortedLocs[i]);

const dupes = locs.filter((l, i) => locs.indexOf(l) !== i);
if (dupes.length) {
  console.error(`\n${dupes.length} DUPLICATE <loc> entr(ies):`);
  for (const d of [...new Set(dupes)]) console.error(`  ! ${d}`);
}

if (mode === 'report' || mode === 'check') {
  const dated = working.filter((b) => lastmodOf(b)).length;
  console.log(`${locs.length} url(s) in sitemap.xml, ${dated} with <lastmod>`);
  if (outOfOrder.length) {
    console.log(`${outOfOrder.length} out of alphabetical order. First few:`);
    for (let i = 0, shown = 0; i < locs.length && shown < 5; i++) {
      if (locs[i] !== sortedLocs[i]) { console.log(`  line ${i + 1}: ${locs[i]}`); shown++; }
    }
  } else {
    console.log('Alphabetical order: OK');
  }
}

if (mode === 'check') {
  if (outOfOrder.length || dupes.length) {
    console.error('\nFAIL — run: node scripts/sitemap-sort.mjs --write');
    process.exit(1);
  }
  process.exit(0);
}

if (mode === 'write' || mode === 'add' || mode === 'touch' || mode === 'backfill') {
  const out = head + sorted.join('') + tail;
  fs.writeFileSync(FILE, out);
  if (mode === 'add') console.log(`Added and sorted: ${addUrl}`);
  else if (mode === 'touch') console.log('Sitemap written.');
  else if (mode === 'backfill') console.log(`Sitemap written, ${sorted.length} url(s).`);
  else console.log(`Sorted ${sorted.length} url(s).`);

  // ---- the HUMAN sitemap page, /sitemap/ ---------------------------------
  // Added 2026-09-30 with the page itself. sitemap.xml is for crawlers; this
  // is the page people and internal links actually use, and a new post that
  // reaches one but not the other is exactly the kind of drift that goes
  // unnoticed for weeks. `--add` keeps them in step.
  //
  // Structure, as authored: a flat <ul class="sitemap-list"> sorted
  // alphabetically by LINK TEXT (the page title, not the URL), with child
  // pages in a nested <ul> under their parent -- blog posts under /blog/,
  // articles under /articles/.
  if (mode === 'add' && fs.existsSync(HTML_FILE) && addTitle) {
    const before = fs.readFileSync(HTML_FILE, 'utf8');
    const after = insertIntoHtmlSitemap(before, addUrl.trim(), addTitle);
    if (after === null) {
      console.error(`Could not place ${addUrl} in ${path.basename(HTML_FILE)} — `
        + 'no parent list found. Add it by hand, alphabetically by title.');
      process.exit(1);
    }
    if (after === before) {
      console.log('Already listed on /sitemap/, nothing to do.');
    } else {
      fs.writeFileSync(HTML_FILE, after);
      console.log(`Added to /sitemap/ under its parent, alphabetically by title.`);
    }
  } else if (mode === 'add' && fs.existsSync(HTML_FILE) && !addTitle) {
    console.error('\n/sitemap/ exists but no --title was given, so the page was NOT '
      + 'updated. Re-run with: --add <url> --title "<page title>"');
    process.exit(1);
  }
  process.exit(0);
}
