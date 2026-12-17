#!/usr/bin/env node
/**
 * Fills every card on /blog/ from the post it links to.
 *
 *   node scripts/blog-cards.mjs           # report only, exit 1 if anything is stale
 *   node scripts/blog-cards.mjs --write   # fix
 *
 * The blog page shows the newest post large and the rest four to a row, each
 * with its title, a summary and a date. All of that already exists in the post,
 * so it is read from there rather than typed twice. The title is the post's
 * title tag, so the card, the h1 and the search result always say the same
 * thing. A writer only has to add the plain card; this completes it.
 *
 * The large card is not marked up differently. css/blog-index.css makes the
 * FIRST card in the grid the large one, so run this after sort-blog-index.mjs.
 *
 * Cards are never added, removed or reordered here. The card's own image is kept.
 */
import fs from 'node:fs';

const WRITE = process.argv.includes('--write');
const INDEX = 'blog/index.html';
const read = (f) => fs.readFileSync(f, 'utf8');
const attr = (s) => s.replace(/&(?!(?:[a-z]+|#\d+);)/gi, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const longDate = (iso) => new Date(`${iso}T12:00:00Z`)
  .toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

function facts(slug) {
  const f = `blog/${slug}/index.html`;
  if (!fs.existsSync(f)) return null;
  const h = read(f);
  const desc = (h.match(/<meta name="description" content="([^"]*)"/) || [])[1];
  const date = (h.match(/"datePublished"\s*:\s*"(\d{4}-\d{2}-\d{2})/) || [])[1];
  const title = (h.match(/<title>([\s\S]*?)<\/title>/) || [, ''])[1].replace(/\s*\|\s*NewLife[^|]*$/, '').trim();
  if (!desc || !date || !title) return null;
  return { title, desc: attr(desc), date: longDate(date) };
}

const html = read(INDEX);
let first = true; let changed = 0; let total = 0; const skipped = [];
const out = html.replace(/<a class="card reveal blog-card" href="\/blog\/([^"/]+)\/">([\s\S]*?)<\/a>/g, (whole, slug, inner) => {
  total += 1;
  const lead = first; first = false;
  const img = (inner.match(/<img\b[^>]*>/) || [])[0];
  const p = facts(slug);
  if (!img || !p) { skipped.push(slug); return whole; }
  const pic = img.replace(/ loading="[^"]*"/, lead ? ' loading="eager"' : ' loading="lazy"');
  const next = `<a class="card reveal blog-card" href="/blog/${slug}/"><div class="blog-thumb">${pic}</div>`
    + `<div class="blog-body"><span class="meta">${p.date}</span><h3>${p.title}</h3><p class="blog-sum">${p.desc}</p><span class="go">Read the post →</span></div></a>`;
  if (next !== whole) changed += 1;
  return next;
});

for (const s of skipped) console.warn(`left as it was (no image, title, description or date): ${s}`);
if (!changed) { console.log(`${INDEX}: ${total} cards, all up to date.`); process.exit(0); }
console.log(`${INDEX}: ${changed} of ${total} cards need filling in.`);
if (!WRITE) { console.log('Re-run with --write to fix.'); process.exit(1); }
fs.writeFileSync(INDEX, out);
console.log('Done. No card added, removed or moved.');
