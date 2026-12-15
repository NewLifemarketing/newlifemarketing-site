/* GENERATED FILE — DO NOT EDIT.
 *
 * Built from:
 *   lib/attribution.mjs                        (the rules, shared with Node)
 *   optimization/conversions/browser/capture.js (the browser half)
 *
 * Edit those, then run:
 *   node optimization/conversions/scripts/build-browser-attribution.mjs --client <slug> --write
 *
 * CI runs the same script with --check and fails when this file is stale,
 * because a site whose rules disagree with the reporting side produces
 * numbers that are wrong without anything erroring.
 */
(function () {
  "use strict";

/**
 * attribution.mjs — what sent this visitor, decided from the referrer and the
 * URL they arrived on. Pure functions, no imports, no I/O.
 *
 *   import { classify } from './lib/attribution.mjs';
 *   classify({ referrer: 'https://chatgpt.com/', url: 'https://x.ca/p/?utm_source=chatgpt.com' })
 *     -> { channel: 'ai', source: 'chatgpt', certainty: 'declared', query: null, ... }
 *
 * WHY THIS FILE HAS NO IMPORTS, AND WHY THAT IS LOAD-BEARING
 *
 * The same decision has to be made twice: once in the browser, at the moment a
 * visitor lands, and once in Node, when a run reads a lead back and reports on
 * it. Two copies of a rule table drift, and the drift is invisible -- the site
 * would file a visit as `organic` and the report would file the same visit as
 * `referral`, and nothing would error.
 *
 * So this is the only copy. `optimization/conversions/scripts/build-browser-attribution.mjs`
 * generates the browser build from this exact file, and a check in CI fails
 * when the generated file no longer matches. Keeping it import-free is what
 * makes that generation a wrapper rather than a bundler.
 *
 * WHAT THIS CANNOT DO, SAID ONCE SO NOBODY LOOKS FOR IT
 *
 * It cannot tell you the keyword. Google stopped passing the search query in
 * the referrer in 2013; an organic visit arrives carrying `https://www.google.com/`
 * and nothing else. ChatGPT and Perplexity pass a referrer and never the
 * prompt. `query` is non-null only when the engine really did pass one (a few
 * still do), and then it is deterministic and worth having. Otherwise the
 * keyword is a separate, inferred question answered by joining the landing
 * page and date against Search Console -- see
 * `optimization/conversions/CLAUDE.md`.
 *
 * `certainty` carries that distinction on every row:
 *
 *   declared   the visit said so itself: a utm tag, a click id, a known host
 *   inferred   worked out from weaker evidence
 *   unknown    no referrer and no tags. NOT the same as direct-by-choice:
 *              it is also what a stripped referrer looks like.
 */

/* ------------------------------------------------------------------ tables
 *
 * Hosts are matched as a domain or any subdomain of it, never as a substring:
 * `notgoogle.com` must not match `google.com`, and
 * `chatgpt.com.phishing.example` must not match `chatgpt.com`.
 */

const AI_ASSISTANTS = {
  'chatgpt.com': 'chatgpt',
  'chat.openai.com': 'chatgpt',
  'openai.com': 'chatgpt',
  'perplexity.ai': 'perplexity',
  'claude.ai': 'claude',
  'anthropic.com': 'claude',
  'gemini.google.com': 'gemini',
  'bard.google.com': 'gemini',
  'copilot.microsoft.com': 'copilot',
  'm365.cloud.microsoft': 'copilot',
  'you.com': 'you',
  'phind.com': 'phind',
  'poe.com': 'poe',
  'meta.ai': 'meta-ai',
  'grok.com': 'grok',
  'x.ai': 'grok',
  'chat.mistral.ai': 'mistral',
  'chat.deepseek.com': 'deepseek',
  'kagi.com': 'kagi',
};

const SEARCH_ENGINES = {
  'google.com': 'google',
  'google.ca': 'google',
  'bing.com': 'bing',
  'duckduckgo.com': 'duckduckgo',
  'search.yahoo.com': 'yahoo',
  'yahoo.com': 'yahoo',
  'ecosia.org': 'ecosia',
  'search.brave.com': 'brave',
  'startpage.com': 'startpage',
  'yandex.com': 'yandex',
  'baidu.com': 'baidu',
  'search.marginalia.nu': 'marginalia',
};

const SOCIAL = {
  'facebook.com': 'facebook',
  'm.facebook.com': 'facebook',
  'l.facebook.com': 'facebook',
  'lm.facebook.com': 'facebook',
  'instagram.com': 'instagram',
  'l.instagram.com': 'instagram',
  'linkedin.com': 'linkedin',
  'lnkd.in': 'linkedin',
  'twitter.com': 'twitter',
  'x.com': 'twitter',
  't.co': 'twitter',
  'tiktok.com': 'tiktok',
  'youtube.com': 'youtube',
  'youtu.be': 'youtube',
  'reddit.com': 'reddit',
  'out.reddit.com': 'reddit',
  'pinterest.com': 'pinterest',
  'threads.com': 'threads',
  'threads.net': 'threads',
};

/* Click ids that prove the visit was paid, and who charged for it. A click id
 * is stronger evidence than any utm tag, because the ad platform put it there
 * and a person cannot mistype it into existence. */
const PAID_CLICK_IDS = {
  gclid: 'google-ads',
  gbraid: 'google-ads',
  wbraid: 'google-ads',
  msclkid: 'microsoft-ads',
  fbclid: 'meta-ads',
  ttclid: 'tiktok-ads',
  li_fat_id: 'linkedin-ads',
  epik: 'pinterest-ads',
  twclid: 'twitter-ads',
};

/* Bare utm_source values that name an assistant without being a hostname,
 * e.g. `utm_source=chatgpt`. Derived from AI_ASSISTANTS so the two cannot
 * drift: every assistant's short name maps to itself. */
const AI_BY_NAME = Object.fromEntries(
  [...new Set(Object.values(AI_ASSISTANTS))].map((n) => [n, n])
);

/* Params a search engine may still pass the query in. Most no longer do. */
const QUERY_PARAMS = ['q', 'query', 'p', 'text', 'wd', 'search'];

const PAID_MEDIA = ['cpc', 'ppc', 'paid', 'paidsearch', 'paid-search', 'cpm', 'display', 'retargeting'];
const EMAIL_MEDIA = ['email', 'e-mail', 'newsletter', 'mail'];
const ORGANIC_MEDIA = ['organic', 'seo'];
const SOCIAL_MEDIA_TAGS = ['social', 'social-organic', 'paid-social', 'social_paid'];

/* ----------------------------------------------------------------- helpers */

/** Host of a URL, lowercased, `www.` dropped. '' when unparseable or absent. */
function hostOf(u) {
  if (!u || typeof u !== 'string') return '';
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h.startsWith('www.') ? h.slice(4) : h;
  } catch (e) {
    return '';
  }
}

/**
 * Is `host` this domain or a subdomain of it.
 *
 * The substring version of this check is the classic hole: 'google.com' is a
 * substring of 'notgoogle.com' and of 'google.com.evil.net', so a referrer
 * anybody can set would be filed as Google.
 */
function hostMatches(host, domain) {
  if (!host || !domain) return false;
  return host === domain || host.endsWith('.' + domain);
}

/** First table entry whose domain `host` is at or under. Longest match wins,
 *  so `gemini.google.com` beats `google.com`. */
function lookup(host, table) {
  let best = null;
  let bestLen = -1;
  for (const domain of Object.keys(table)) {
    if (hostMatches(host, domain) && domain.length > bestLen) {
      best = table[domain];
      bestLen = domain.length;
    }
  }
  return best;
}

/** Params of a URL as a plain lowercase-keyed object. */
function paramsOf(u) {
  const out = {};
  if (!u || typeof u !== 'string') return out;
  let sp;
  try {
    sp = new URL(u).searchParams;
  } catch (e) {
    const i = String(u).indexOf('?');
    if (i === -1) return out;
    try {
      sp = new URLSearchParams(String(u).slice(i + 1));
    } catch (e2) {
      return out;
    }
  }
  sp.forEach((v, k) => {
    const key = k.toLowerCase();
    if (!(key in out)) out[key] = v;
  });
  return out;
}

const lc = (v) => (typeof v === 'string' ? v.trim().toLowerCase() : '');

/* -------------------------------------------------------------- the decision
 *
 * Order is the whole algorithm, and each step is here because it beats the one
 * below it on evidence, not on convenience.
 */

/**
 * @param {object} input
 * @param {string} input.referrer  document.referrer, or '' / null when absent
 * @param {string} input.url       the full landing URL, with its query string
 * @param {string} [input.selfHost] this site's host, so own-domain referrers
 *                                  are reported as internal instead of as a
 *                                  referral from ourselves
 * @returns {{channel,source,certainty,query,referrer_host,landing_path,paid_click_id,utm}}
 */
function classify({ referrer = '', url = '', selfHost = '' } = {}) {
  const p = paramsOf(url);
  const refHost = hostOf(referrer);
  const self = selfHost ? hostOf('https://' + String(selfHost).replace(/^https?:\/\//, '')) : '';

  let landing_path = '';
  try {
    landing_path = new URL(url).pathname;
  } catch (e) {
    landing_path = '';
  }

  const utm = {
    source: lc(p.utm_source) || null,
    medium: lc(p.utm_medium) || null,
    campaign: p.utm_campaign || null,
    term: p.utm_term || null,
    content: p.utm_content || null,
  };

  const base = {
    referrer_host: refHost || null,
    landing_path,
    utm,
    paid_click_id: null,
    query: null,
  };

  // A query the engine actually passed. Deterministic, and almost never there.
  for (const k of QUERY_PARAMS) {
    if (p[k] && refHost && (lookup(refHost, SEARCH_ENGINES) || lookup(refHost, AI_ASSISTANTS))) {
      base.query = p[k];
      break;
    }
  }

  // 1. A paid click id. The ad platform minted it; nothing outranks that.
  for (const k of Object.keys(PAID_CLICK_IDS)) {
    if (p[k]) {
      return { ...base, channel: 'paid', source: PAID_CLICK_IDS[k], certainty: 'declared', paid_click_id: k };
    }
  }

  // 2. utm_source naming an AI assistant. ChatGPT appends
  //    `utm_source=chatgpt.com` to links it surfaces, and that tag survives a
  //    referrer the browser stripped, so it is checked before the referrer.
  const utmAi = utm.source ? lookup(hostOf('https://' + utm.source), AI_ASSISTANTS) || AI_BY_NAME[utm.source] || null : null;
  if (utmAi) {
    return { ...base, channel: 'ai', source: utmAi, certainty: 'declared' };
  }

  // 3. The referrer is an AI assistant.
  const refAi = lookup(refHost, AI_ASSISTANTS);
  if (refAi) {
    return { ...base, channel: 'ai', source: refAi, certainty: 'declared' };
  }

  // 4. A utm_medium we tagged ourselves. Trusted, but only as far as whoever
  //    built the link: these are the one input a human types by hand.
  if (utm.medium) {
    const m = utm.medium.replace(/\s+/g, '');
    if (PAID_MEDIA.includes(m)) {
      return { ...base, channel: 'paid', source: utm.source || 'unknown', certainty: 'declared' };
    }
    if (EMAIL_MEDIA.includes(m)) {
      return { ...base, channel: 'email', source: utm.source || 'unknown', certainty: 'declared' };
    }
    if (ORGANIC_MEDIA.includes(m)) {
      return { ...base, channel: 'organic', source: utm.source || lookup(refHost, SEARCH_ENGINES) || 'unknown', certainty: 'declared' };
    }
    if (SOCIAL_MEDIA_TAGS.includes(m)) {
      return { ...base, channel: 'social', source: utm.source || lookup(refHost, SOCIAL) || 'unknown', certainty: 'declared' };
    }
    if (m === 'referral') {
      return { ...base, channel: 'referral', source: utm.source || refHost || 'unknown', certainty: 'declared' };
    }
  }

  // 5. Our own domain. Not a referral from ourselves; an internal hop whose
  //    real origin was recorded on the visit that started the session.
  if (self && hostMatches(refHost, self)) {
    return { ...base, channel: 'internal', source: self, certainty: 'declared' };
  }

  // 6. A search engine referrer with no ad click id: organic.
  const engine = lookup(refHost, SEARCH_ENGINES);
  if (engine) {
    return { ...base, channel: 'organic', source: engine, certainty: 'declared' };
  }

  // 7. A social host.
  const social = lookup(refHost, SOCIAL);
  if (social) {
    return { ...base, channel: 'social', source: social, certainty: 'declared' };
  }

  // 8. Some other site linked to us.
  if (refHost) {
    return { ...base, channel: 'referral', source: refHost, certainty: 'declared' };
  }

  // 9. Nothing at all. A bookmark, a typed address, a message app, a PDF, or
  //    a referrer the browser stripped. `unknown` says that honestly; calling
  //    it `direct` would turn four different things into one confident claim.
  const tagged = utm.source || utm.campaign;
  return {
    ...base,
    channel: 'direct',
    source: utm.source || 'none',
    certainty: tagged ? 'declared' : 'unknown',
  };
}

/** The channels this module can return. Anything else is a bug, and the
 *  reporting side asserts against this rather than against a second list. */
const CHANNELS = ['ai', 'organic', 'paid', 'social', 'email', 'referral', 'direct', 'internal'];

/**
 * Is the keyword for this visit worth asking Search Console about.
 *
 * Only organic and AI. A paid visit already carries its term, a referral never
 * had one, and an internal hop is not an arrival.
 */
function wantsKeywordJoin(c) {
  return c && (c.channel === 'organic' || c.channel === 'ai') && !c.query;
}

/* ------------------------------------------------------------------------
 * The capture layer. Everything above this line is generated from
 * lib/attribution.mjs and must not be edited here -- edit that file and
 * rebuild. This half is the part only a browser needs: remembering what the
 * first visit said, long after the visitor has forgotten it themselves.
 *
 * WHY FIRST TOUCH IS THE ONE THAT MATTERS
 *
 * Somebody searches "icf contractors barrie", reads a page, leaves, and comes
 * back four days later by typing the domain in. Last touch calls that lead
 * direct and credits the search with nothing. First touch calls it organic,
 * which is what actually happened. Both are stored, because last touch is
 * what tells you which page was open when they finally filled the form.
 *
 * An internal hop never overwrites either. That is the entire reason this is
 * not just `document.referrer` read at submit time: by the time a visitor
 * reaches /contact/, the referrer is our own previous page, and the real
 * origin is three clicks behind them.
 * --------------------------------------------------------------------- */

var FIRST_KEY = 'nl_attr_first';
var LAST_KEY = 'nl_attr_last';
var SEEN_KEY = 'nl_attr_seen';
var SESSION_KEY = 'nl_attr_session';
var SESSION_MINUTES = 30;

function readJSON(key) {
  try {
    var raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

function writeJSON(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (e) {
    /* Private window, blocked storage, quota. The visit still classifies; it
       just will not be remembered. Never throw: a storage failure must not
       take the form down with it. */
    return false;
  }
}

/* Our own phones and laptops are flagged by js/tracking.js and must not be
   counted as leads. Read the same flag rather than inventing a second one. */
function isInternal() {
  try {
    if (window.localStorage.getItem('nl_internal') === '1') return true;
    if (window.localStorage.getItem('nl_internal_label')) return true;
  } catch (e) {}
  return /[?&]nl_internal=(?!0)/.test(window.location.search);
}

function nowISO() {
  return new Date().toISOString();
}

/** A visit is a new session when none is open or the last one went quiet. */
function startsNewSession() {
  var prev = readJSON(SESSION_KEY);
  var now = Date.now();
  writeJSON(SESSION_KEY, { at: now });
  if (!prev || !prev.at) return true;
  return now - prev.at > SESSION_MINUTES * 60 * 1000;
}

/** The stored shape. Flat, small, and the same for first and last. */
function record(c) {
  return {
    ts: nowISO(),
    channel: c.channel,
    source: c.source,
    certainty: c.certainty,
    landing_path: c.landing_path,
    referrer_host: c.referrer_host,
    query: c.query,
    paid_click_id: c.paid_click_id,
    utm_campaign: c.utm.campaign,
    utm_term: c.utm.term,
    utm_content: c.utm.content,
    utm_medium: c.utm.medium,
    utm_source: c.utm.source,
  };
}

function capture() {
  if (isInternal()) return null;

  var c = classify({
    referrer: document.referrer || '',
    url: window.location.href,
    selfHost: window.location.hostname,
  });

  /* An internal hop is not an arrival. Leave both touches alone. */
  if (c.channel === 'internal') return readJSON(FIRST_KEY);

  var r = record(c);
  var first = readJSON(FIRST_KEY);

  if (!first) {
    writeJSON(FIRST_KEY, r);
    first = r;
    writeJSON(SEEN_KEY, 1);
  } else if (startsNewSession()) {
    /* A real return visit. Count it, and move last touch. */
    var seen = Number(readJSON(SEEN_KEY) || 1) + 1;
    writeJSON(SEEN_KEY, seen);
  }

  /* Last touch moves on every external arrival, including the first. */
  writeJSON(LAST_KEY, r);
  return first;
}

/* --------------------------------------------------------------- the API
 *
 * `window.nlAttribution()` returns a FLAT object, because its destination is
 * GoHighLevel custom fields and those are flat. Nesting here would mean
 * flattening at three call sites instead of one.
 *
 * Every key is prefixed `attr_` so a field list in the CRM sorts together and
 * so nothing collides with a form's own inputs.
 */

function flat() {
  var first = readJSON(FIRST_KEY);
  var last = readJSON(LAST_KEY);
  var out = {
    attr_first_channel: '',
    attr_first_source: '',
    attr_first_landing: '',
    attr_first_at: '',
    attr_first_certainty: '',
    attr_first_query: '',
    attr_first_campaign: '',
    attr_first_term: '',
    attr_last_channel: '',
    attr_last_source: '',
    attr_last_landing: '',
    attr_last_at: '',
    attr_last_referrer: '',
    attr_paid_click_id: '',
    attr_visits: '',
    attr_submit_path: window.location.pathname,
    attr_version: '1',
  };
  if (first) {
    out.attr_first_channel = first.channel || '';
    out.attr_first_source = first.source || '';
    out.attr_first_landing = first.landing_path || '';
    out.attr_first_at = first.ts || '';
    out.attr_first_certainty = first.certainty || '';
    out.attr_first_query = first.query || '';
    out.attr_first_campaign = first.utm_campaign || '';
    out.attr_first_term = first.utm_term || '';
  }
  if (last) {
    out.attr_last_channel = last.channel || '';
    out.attr_last_source = last.source || '';
    out.attr_last_landing = last.landing_path || '';
    out.attr_last_at = last.ts || '';
    out.attr_last_referrer = last.referrer_host || '';
    out.attr_paid_click_id = last.paid_click_id || first && first.paid_click_id || '';
  }
  try {
    out.attr_visits = String(readJSON(SEEN_KEY) || 1);
  } catch (e) {}
  return out;
}

var firstTouch = null;
try {
  firstTouch = capture();
} catch (e) {
  /* Nothing in attribution may break a page. */
}

window.nlAttribution = function () {
  try {
    return flat();
  } catch (e) {
    return { attr_version: '1', attr_error: '1' };
  }
};

/* Exposed for the console and for js/tracking.js, which can send the same
   values to PostHog as person properties without re-deriving them. */
window.nlAttributionRaw = function () {
  return { first: readJSON(FIRST_KEY), last: readJSON(LAST_KEY), visits: readJSON(SEEN_KEY) };
};

/* Let anything already listening know, without it having to poll. */
try {
  document.dispatchEvent(
    new CustomEvent('nl:attribution-ready', { detail: firstTouch ? { channel: firstTouch.channel } : {} })
  );
} catch (e) {}
})();
