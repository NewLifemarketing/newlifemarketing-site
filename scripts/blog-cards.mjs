#!/usr/bin/env node
/**
 * Fills every card on /blog/ from the post it links to.
 *
 *   node scripts/blog-cards.mjs           # report only, exit 1 if anything is stale
 *   node scripts/blog-cards.mjs --write   # fix
 *
 * The blog page shows the newest post large and the rest four to a row, each
 * with a topic, a summary, a date and a reading time. All of that already
 * exists in the post, so it is read from there rather than typed twice. A
 * writer only has to add the plain card (link, image, title); this completes it.
 *
 * The large card is not marked up differently. css/blog-index.css makes the
 * FIRST card in the grid the large one, so run this after sort-blog-index.mjs.
 *
 * Cards are never added, removed or reordered here. The card's own title and
 * image are kept.
 */
import fs from 'node:fs';

const WRITE = process.argv.includes('--write');
const INDEX = 'blog/index.html';
const WPM = 225;

const TOPICS = [
  [/account-based|\babm\b/i, 'ABM'],
  [/go-to-market|positioning|segmentation/i, 'Go-To-Market'],
  [/demand gen|intent|signal/i, 'Demand Gen'],
  [/measurement|attribution|marketing roi|\bkpi\b|\bcac\b/i, 'Measurement'],
  [/linkedin/i, 'LinkedIn'],
  [/google ads/i, 'Google Ads'],
  [/meta ads|facebook/i, 'Meta Ads'],
  [/paid (media|ads|marketing)|\bads\b|\bppc\b/i, 'Paid Ads'],
  [/\bseo\b|google business profile|search engine|organic/i, 'SEO'],
  [/social media/i, 'Social Media'],
  [/email|automation|lifecycle/i, 'Automation'],
  [/\bcrm\b|sales|follow-up/i, 'CRM & Sales'],
  [/creative production|video/i, 'Video'],
  [/content/i, 'Content'],
  [/web design|website|\bsites?\b|landing page/i, 'Websites'],
  [/ecommerce|online store|shopify/i, 'Ecommerce'],
  [/\bleads?\b|more (customers|clients|patients)/i, 'Lead Generation'],
];
const topicOf = (s) => (TOPICS.find(([re]) => re.test(s)) || [])[1];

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
  if (!desc || !date) return null;

  // The post's own tags first, one at a time, then its address.
  const tags = [...((h.match(/class="post-tags">([\s\S]*?)<\/p>/) || [, ''])[1]).matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1]);
  const topic = tags.map(topicOf).find(Boolean) || topicOf(slug.replace(/-/g, ' ')) || 'Strategy';

  // Words a reader reads: the article, without related posts, FAQ chrome or CTA.
  const main = (h.match(/<main[\s\S]*?<\/main>/) || [''])[0]
    .split(/<div class="post-related"|<section class="cta-band/)[0]
    .replace(/<(script|style|svg|aside)\b[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ');
  const mins = Math.max(1, Math.round(main.split(/\s+/).filter(Boolean).length / WPM));
  return { desc: attr(desc), date: longDate(date), topic: attr(topic), mins };
}

const html = read(INDEX);
let first = true; let changed = 0; let total = 0; const skipped = [];
const out = html.replace(/<a class="card reveal blog-card" href="\/blog\/([^"/]+)\/">([\s\S]*?)<\/a>/g, (whole, slug, inner) => {
  total += 1;
  const lead = first; first = false;
  const img = (inner.match(/<img\b[^>]*>/) || [])[0];
  const title = (inner.match(/<h3>([\s\S]*?)<\/h3>/) || [])[1];
  const p = facts(slug);
  if (!img || !title || !p) { skipped.push(slug); return whole; }
  const pic = img.replace(/ loading="[^"]*"/, lead ? ' loading="eager"' : ' loading="lazy"');
  const next = `<a class="card reveal blog-card" href="/blog/${slug}/"><div class="blog-thumb">${pic}<span class="blog-topic">${p.topic}</span></div>`
    + `<div class="blog-body"><span class="meta">${p.date} · ${p.mins} min read</span><h3>${title}</h3><p class="blog-sum">${p.desc}</p><span class="go">Read the post →</span></div></a>`;
  if (next !== whole) changed += 1;
  return next;
});

for (const s of skipped) console.warn(`left as it was (no image, title, description or date): ${s}`);
if (!changed) { console.log(`${INDEX}: ${total} cards, all up to date.`); process.exit(0); }
console.log(`${INDEX}: ${changed} of ${total} cards need filling in.`);
if (!WRITE) { console.log('Re-run with --write to fix.'); process.exit(1); }
fs.writeFileSync(INDEX, out);
console.log('Done. No card added, removed or moved.');
