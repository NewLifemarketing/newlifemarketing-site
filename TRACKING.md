# Conversion tracking: rules for anyone editing this site

**Read this before changing forms, the booking page, phone links, `js/main.js`, or the `<head>` of any page.** That applies to people and to Claude sessions, including the blog, SEO and landing-page pipelines.

Google Ads counts leads through Google Tag Manager container **`GTM-K4PD7QK5`**. The container itself is managed outside this repo, in the NewLife Ads tracking setup. It needs the five things below from this site. Break any one of them and conversions silently stop counting: ads keep spending money, but Google can't see the leads.

| # | Keep this | Where | Feeds |
|---|---|---|---|
| 1 | The GTM snippet right after `<head>` on every page (one copy, this ID only) | every `*.html` | everything, including the ad click ID (Conversion Linker) |
| 2 | `document.dispatchEvent(new CustomEvent("nl:form-success", {detail:{form:"…"}}))` fired **after** the GHL webhook succeeds | `js/main.js` **and** `js/main.min.js` (book + contact forms), `js/contact-popup.js` **and** `.min.js` (the "Talk to Our Experts" corner pop-up on every page), `trades/free-website/index.html` | Form Lead |
| 3 | The GoHighLevel calendar embed (`api.leadconnectorhq.com/widget/booking/…`) | `book/call/index.html` (and any other page that embeds it) | Booked Call |
| 4 | The phone number as a link: `<a href="tel:+17053021097">` | `partials/header.html`, `partials/footer.html`, any page that shows the number | Phone Click |
| 5 | The hardcoded GA4 tag `G-N3TBK96H9F` | page `<head>` | Bookings reported to GA4 |
| 6 | `<script src="/js/seo-attribution.js">` right after `<head>` on every page (one copy) | every `*.html` | Which channel produced each lead |
| 7 | Every lead payload sent through `nlAttr(payload)` | `js/main.js` **and** `js/main.min.js`, `js/contact-popup.js` **and** `.min.js`, `trades/free-website/index.html` | Which channel produced each lead |

## What #6 and #7 are for (SEO attribution)

Rows 1 to 5 tell **Google Ads** that a lead happened. Rows 6 and 7 tell **us**
where that lead came from: organic search, an AI assistant like ChatGPT, paid,
social, or direct. That answer goes onto the contact in GoHighLevel as
`attr_*` custom fields.

**It fails the same way GTM does: silently.** Remove it and the forms still
work, the leads still arrive, and nothing looks wrong. The only symptom is that
every lead from that day on reads as "direct" in the reports, months later,
with no way to backfill. A visit nobody recorded is gone.

Two things are worth knowing before touching it:

- **`js/seo-attribution.js` is GENERATED. Do not hand-edit it.** It is built
  from `lib/attribution.mjs` in the `seo-system` repo so the browser and the
  reporting side can never disagree about what counts as organic. A CI check
  there rebuilds it and fails if this copy has drifted. To regenerate:
  `node optimization/conversions/scripts/build-browser-attribution.mjs --client newlife --write`

- **It has to be on every page, not just the pages with forms.** The page that
  earns the lead is almost never the page that takes it: somebody lands on a
  blog post from a search, reads it, then clicks through to `/contact/`. By the
  time they reach the form the referrer is our own blog post, so a script that
  only ran on `/contact/` would credit the search with nothing. That is the
  whole reason the thing exists.

The full design, and the reason a per-lead keyword is **inferred** rather than
known, is in `optimization/conversions/CLAUDE.md` in the `seo-system` repo.

## Safe to change freely

Copy, design, layout, CSS, images, new sections, new pages, URLs, and form fields. Form fields are fine as long as #2 still fires on success.

## Adding things

- **A new page:** nothing to do. The **Tracking guard** workflow adds the GTM snippet *and* the attribution script automatically once the page is on `main`. To add them immediately, run `node scripts/add-gtm.mjs --write` and `node scripts/add-attribution.mjs --write`.
- **A new form:** either embed a GoHighLevel form (it's tracked automatically through its iframe message), or copy the book/contact pattern from `js/main.js` *including* the `nl:form-success` dispatch **and** the `nlAttr(payload)` wrapper on the body you POST.
- **A different booking tool** (Calendly, etc.): the Booked Call conversion will stop. The GTM listener needs updating first.
- **Landing pages hosted elsewhere** (GHL funnels, other domains): add the GTM snippet in that platform's head tracking code. This repo can't cover them.

## Checks

```
node scripts/check-tracking.mjs          # what CI runs on every PR
node scripts/add-gtm.mjs --check         # just the GTM snippet coverage
node scripts/add-attribution.mjs --check # just the attribution script coverage
```

The **Tracking guard** workflow (`.github/workflows/tracking-guard.yml`) does two jobs. On every PR, it fails the PR if #2 to #5 or #7 break, or if a page has a different or duplicate GTM container. On every push to `main`, it adds GTM and the attribution script to any page that's missing either.

## Don't

- Add a second Tag Manager container, or paste Google Ads `AW-` tags straight into pages. Conversions would double count. All Ads tags live inside GTM.
- Rename the dataLayer events `nl_form_success`, `ghl_form_submit` or `ghl_booking_complete`, or the `nl:form-success` document event. The GTM triggers match these names exactly.
- Hand-edit `js/seo-attribution.js`, or rename `window.nlAttribution` or the `attr_*` field names. The first gets overwritten by the next rebuild; the second two silently stop the lead's channel reaching GoHighLevel.
