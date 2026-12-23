/* NewLife Client Portal — reporting layer.
   Every number on every report page comes from public.report_cache via RLS
   (a client can only ever read their own rows). Nothing is hardcoded.
   Payload contract: portal/REPORT-DATA-FORMAT.md */
(function () {
  "use strict";

  var app = document.getElementById("pl-app");
  var titleEl = document.getElementById("pl-view-title");
  /* THE DATE PICKER lives in its own module near the bottom of this file.
     Everything it shows is already in memory, so opening it, paging its
     months and staging a range all cost nothing; only Update loads a period.
     These are the handles the rest of the file needs. */
  var periodWrap = document.getElementById("pl-period-wrap");
  var drTrigger = document.getElementById("pl-dr-trigger");
  var drPanel = document.getElementById("pl-dr-panel");
  var drLabelEl = document.getElementById("pl-dr-label");

  /* The whole control hides together - hiding only the panel would leave the
     trigger sitting there promising a choice that leads nowhere. */
  function setPeriodHidden(hide) {
    if (periodWrap) periodWrap.hidden = !!hide;
    if (hide) drClose();
  }

  /* view key -> { title, platform (db enum), section (clients.sections entry) } */
  var VIEWS = {
    overview: { title: "Overview", platform: null, section: "overview" },
    meta:     { title: "Meta Ads", platform: "meta", section: "meta" },
    google:   { title: "Google Ads", platform: "google_ads", section: "google_ads" },
    gbp:      { title: "Google Business Profile", platform: "gbp", section: "gbp" },
    seo:      { title: "Search Engine Optimization", platform: "seo", section: "seo" },
    organic:  { title: "Social Media Analytics", platform: "organic", section: "organic" },
    website:  { title: "Website Analytics", platform: "website", section: "website" },
    /* Not a reporting channel: the Friday video + PDF. No platform, and no
       section gate — every client gets it. */
    onboarding: { title: "Onboarding", platform: null, section: null }
  };
  /* Overview channel blocks, in display order */
  var CHANNELS = [
    { view: "meta", platform: "meta", label: "Meta Ads" },
    { view: "google", platform: "google_ads", label: "Google Ads" },
    { view: "gbp", platform: "gbp", label: "Google Business Profile" },
    { view: "seo", platform: "seo", label: "Search Engine Optimization" },
    { view: "organic", platform: "organic", label: "Social Media Analytics" },
    { view: "website", platform: "website", label: "Website Analytics" }
  ];

  var ctx = null;          /* from auth.js: { sb, clientId, sections } */
  var periods = [];        /* [{ start, end, label }] newest first */
  var current = null;      /* selected period */
  var reports = {};        /* platform -> row for the current period */
  var charts = {};         /* live Chart instances, destroyed on period change */
  var currentView = "overview";

  /* ---------------- helpers ---------------- */
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function qsa(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function fmtDate(iso) {
    if (!iso) return "";
    var p = String(iso).split("-");
    var M = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    return M[parseInt(p[1], 10) - 1] + " " + parseInt(p[2], 10) + ", " + p[0];
  }
  function fmtRange(a, b) {
    if (!a || !b) return "";
    var pa = String(a).split("-"), pb = String(b).split("-");
    var M = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
    var sameYear = pa[0] === pb[0];
    var left = M[parseInt(pa[1], 10) - 1] + " " + parseInt(pa[2], 10) + (sameYear ? "" : ", " + pa[0]);
    return left + " – " + M[parseInt(pb[1], 10) - 1] + " " + parseInt(pb[2], 10) + ", " + pb[0];
  }
  function fmtUpdated(ts) {
    if (!ts) return "";
    try {
      var d = new Date(ts);
      return d.toLocaleDateString("en-CA", { month: "short", day: "numeric", year: "numeric" }) +
             " at " + d.toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" });
    } catch (e) { return ""; }
  }
  function num(v) { return typeof v === "number" && isFinite(v) ? v : 0; }
  /* compact() and money() lived here. They abbreviated a number to "4.4K" or
     "248K", which reads well and is not what a client needs from a figure
     they are checking against their own statement: it rounds. Everything is
     written out in full now - see exact() below. */

  /* EXACT, WITH THE DECIMALS SHOWN, trailing zeros included. Rudy asked for
     this on 2026-12-23 and it was more than a cosmetic point: money ran
     through compact(), which does not merely hide ".00" - it ROUNDS. DMT's
     Google spend of $577.68 was printed as "$578" and Elite Cards' $4,418.63
     as "$4.4K". Those are the figures a client checks against their own card
     statement, so they have to be the real ones, to the cent, every time. */
  function exact(n, dp) {
    n = num(n);
    return n.toLocaleString(undefined, { minimumFractionDigits: dp, maximumFractionDigits: dp });
  }
  function moneyExact(n) { return "$" + exact(n, 2); }
  function countExact(n) { return exact(Math.round(num(n)), 0); }
  function arrow(dir) { return dir === "up" ? "▲ " : dir === "down" ? "▼ " : ""; }
  /* Payloads are written by hand, so delta text often already carries its own
     arrow. Strip a leading one rather than rendering "▲ ▲ 3.1".

     `dir` means COLOUR, not arithmetic (see REPORT-DATA-FORMAT.md): a cost that
     fell is good, so it is sent as dir:"up" to render green. Deriving the arrow
     from `dir` therefore drew ▲ next to a number that had gone DOWN. Optional
     `trend` carries the real direction of movement and wins when present;
     without it the old behaviour is unchanged. */
  function deltaText(dir, text, trend) {
    var a = arrow(trend || dir);
    return a + String(text || "").replace(/^\s*[▲▼↑↓▴▾]\s*/, "");
  }

  /* ---------------- renderers ---------------- */
  function renderKpis(host, kpis) {
    if (!host) return;
    if (!kpis || !kpis.length) { host.innerHTML = ""; host.hidden = true; return; }
    host.hidden = false;
    host.innerHTML = kpis.map(function (k) {
      var d = k.delta;
      /* Test the RENDERED text, not just the presence of the fields: a delta of
         { dir: "flat", text: "" } passed the old check and drew an empty chip. */
      var dtext = d ? deltaText(d.dir, d.text, d.trend).trim() : "";
      var delta = dtext
        ? '<div class="k-delta ' + (d.dir === "down" ? "down" : d.dir === "up" ? "up" : "") + '">' +
          esc(dtext) + '</div>'
        : "";
      return '<div class="pl-kpi"><div class="k-label">' + esc(k.label) + '</div>' +
             '<div class="k-value">' + esc(k.value) + '</div>' + delta + '</div>';
    }).join("");
  }

  /* ---------------- metric cards that drive the chart ----------------
     Ads Manager's arrangement: the metrics sit above the chart and clicking
     one plots it. Two at a time, because two is what a second axis can carry
     honestly - spend in thousands against leads in tens needs its own scale,
     and a third series would need a third.

     No up/down chip here. Rudy asked for it gone, and it was in the way: on a
     card you are being invited to click, a coloured badge saying something
     else is the loudest thing on it. The comparison still exists where it
     reads properly, on the Overview.

     Selection lives per view and per column, so switching pages and coming
     back does not forget what the client was looking at. */
  var picked = {};

  /* A METRIC'S COLOUR IS ITS OWN, not the slot it happens to occupy. Rudy,
     2026-12-23: spend is always red, what the spend bought is always blue,
     and what each one cost is always green. Pick spend second and it is
     still red, so the colour means something across pages and periods
     rather than only within one chart.

     The three roles are exactly the headline trio, in order: money out,
     money or leads in, and the ratio between them. That holds for both
     dashboards - ecommerce reads spend / purchase value / ROAS and leads
     reads spend / leads / cost per lead - which is why this can key off
     position in `cards` instead of a hand-written list of column names that
     would need editing every time a metric is added.

     Everything outside the trio gets a tone of its own so two of them can
     still be told apart on one chart; they just do not carry a fixed
     meaning, because they do not have one. */
  var TONES = {
    red:    cssVar("--red", "#C93A3A"),
    blue:   cssVar("--blue", "#1573D6"),
    green:  cssVar("--green", "#147A4D"),
    deep:   cssVar("--blue-hot", "#0D57A8"),
    grey:   cssVar("--dim", "#858FA0"),
    /* Two more, for the third and fourth metric on a chart. Not in the
       palette file because nothing else uses them; they only have to be
       told apart from the five above and from each other. */
    amber:  "#B8761A",
    purple: "#6B4FA8"
  };
  var TRIO_TONES = ["red", "blue", "green"];
  /* What a metric with no tone of its own gets, by position in the selection. */
  var SPARE_TONES = ["deep", "grey", "amber", "purple"];

  /* FOUR METRICS AT ONCE, Rudy 2026-12-23, because that is what Google Ads
     Manager allows and this picker is modelled on it. Two was arbitrary. */
  var MAX_PICKS = 4;

  /* A metric may name its own tone. The ad channels do not - theirs comes
     from the trio, because "spend" means the same thing on every one of them -
     but Search Console has no spend, so red would be claiming a meaning that
     is not there. Clicks read blue, impressions deep, rates green, on both
     surfaces, so the Google block and the AI block can be read against each
     other at a glance. */
  function toneFor(col, trioCols, slot, toneMap) {
    if (toneMap && toneMap[col]) return toneMap[col];
    var at = trioCols.indexOf(col);
    if (at !== -1 && at < 3) return TRIO_TONES[at];
    return SPARE_TONES[slot] || "deep";
  }

  function kpiCardHtml(k, sel, trioCols, toneMap) {
    var at = sel.indexOf(k.col);
    var on = at !== -1 ? " on c-" + toneFor(k.col, trioCols, at, toneMap) : "";
    var plot = k.plottable ? "" : " noplot";
    /* A CHECKBOX, like Search Console. The cards ARE the legend there: each
       carries a tick in its metric's colour, and the tick is what says the
       line is on the chart. A card that cannot go on because four are
       already there is dimmed rather than silently swapping one out. */
    var full = sel.length >= MAX_PICKS && at === -1;
    var box = k.plottable
      ? '<span class="k-check" aria-hidden="true"></span>'
      : "";
    return '<button type="button" class="pl-kpi' + on + plot + (full ? " full" : "") + '"' +
           (k.plottable ? ' data-col="' + esc(k.col) + '"' : " disabled") +
           ' aria-pressed="' + (at !== -1) + '">' + box +
           '<div class="k-label">' + esc(k.label) + '</div>' +
           '<div class="k-value">' + esc(k.value) + '</div></button>';
  }

  function renderKpiCards(host, kpis, sel, trioCols, toneMap) {
    if (!host) return;
    if (!kpis || !kpis.length) { host.innerHTML = ""; host.hidden = true; return; }
    host.hidden = false;
    host.innerHTML = kpis.map(function (k) { return kpiCardHtml(k, sel, trioCols, toneMap); }).join("");
  }

  /* Per-view render caps. A deep channel report legitimately carries several
     charts and tables; without a ceiling one bad payload could render forever. */
  var MAX_CHARTS = 6;
  var MAX_TABLES = 6;

  /* Chart colours are read from the CSS custom properties so the charts always
     follow the stylesheet's theme instead of carrying their own hard-coded
     palette (which is how they stayed dark-theme after the page went light). */
  function cssVar(name, fallback) {
    try {
      var v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
      return v || fallback;
    } catch (e) { return fallback; }
  }
  var PALETTE = {
    blue:  cssVar("--blue", "#1573D6"),
    blue2: cssVar("--blue-hot", "#0D57A8"),
    green: cssVar("--green", "#147A4D"),
    grey:  cssVar("--dim", "#78829A")
  };
  var CYCLE = [PALETTE.blue, PALETTE.blue2, PALETTE.green, PALETTE.grey];
  var GRID = cssVar("--line", "#DFE4EC");
  var TICK = cssVar("--dim", "#78829A");
  var LEGEND = cssVar("--muted", "#4A5468");
  var SURFACE = cssVar("--surface", "#FFFFFF");

  /* THE VERTICAL LINE UNDER THE POINTER, the way Search Console draws it.
     Chart.js has no crosshair of its own, so this is a plugin: when a tooltip
     is up it paints one line down the full height of the plot at the hovered
     day, behind the data rather than over it. */
  var CROSSHAIR = {
    id: "crosshair",
    beforeDatasetsDraw: function (chart) {
      var tt = chart.tooltip;
      if (!tt || !tt.getActiveElements || !tt.getActiveElements().length) return;
      var x = tt.getActiveElements()[0].element.x;
      var area = chart.chartArea;
      var g = chart.ctx;
      g.save();
      g.beginPath();
      g.moveTo(x, area.top);
      g.lineTo(x, area.bottom);
      g.lineWidth = 1;
      g.strokeStyle = GRID;
      g.stroke();
      g.restore();
    }
  };

  function baseOpts(extra) {
    return Object.assign({
      responsive: true, maintainAspectRatio: false,
      /* ANYWHERE ALONG THE DAY, not only on the line itself. "index" picks the
         nearest day by x and intersect:false means the pointer does not have
         to find a two-pixel point to do it, so one box lists every metric for
         that day at once - which is the whole use of putting two of them on
         one chart. */
      interaction: { mode: "index", intersect: false, axis: "x" },
      hover: { mode: "index", intersect: false },
      plugins: {
        /* FILLED SQUARES in the key, like Search Console's. Chart.js draws a
           legend box using the dataset's fill, and a line series has none, so
           every key was a hollow outline - the colour was a thin ring you had
           to look at twice. generateLabels paints the box in the line's own
           colour instead. */
        legend: {
          labels: {
            color: LEGEND, boxWidth: 11, boxHeight: 11, padding: 16,
            font: { size: 11 },
            generateLabels: function (chart) {
              return chart.data.datasets.map(function (d, i) {
                return {
                  text: d.label,
                  fillStyle: d.borderColor,
                  strokeStyle: d.borderColor,
                  lineWidth: 0,
                  borderRadius: 2,
                  hidden: !chart.isDatasetVisible(i),
                  datasetIndex: i
                };
              });
            }
          }
        },
        /* THE HOVER BOX, after Search Console's. White card, thin border, a
           soft drop shadow, the date on its own line in grey above the
           figures, and each metric marked by a small filled SQUARE in its
           line's colour - not Chart.js's default bordered swatch, which
           draws a second colour around the first and reads as a button. */
        tooltip: {
          mode: "index", intersect: false,
          backgroundColor: "#FFFFFF",
          titleColor: "#5F6B7C", bodyColor: "#0A0E17",
          borderColor: "rgba(10,14,23,0.12)", borderWidth: 1,
          padding: { top: 9, bottom: 9, left: 11, right: 13 },
          cornerRadius: 8,
          displayColors: true, boxWidth: 9, boxHeight: 9, boxPadding: 5,
          usePointStyle: false,
          titleFont: { size: 11, weight: "500" }, titleMarginBottom: 7,
          bodyFont: { size: 12.5, weight: "500" }, bodySpacing: 5,
          caretSize: 0, caretPadding: 12,
          callbacks: {
            /* The series carries its own formatter, so the box shows a figure
               the same way the card above it does - "$4,369.20", not 4369.2. */
            label: function (item) {
              var fmt = (item.dataset || {}).plFmt;
              var v = item.parsed.y;
              return item.dataset.label + "  " +
                     (fmt ? fmtMetric(v, fmt) : exact(v, 2));
            },
            /* Square, filled, no second colour round the edge. */
            labelColor: function (item) {
              var c = item.dataset.borderColor;
              return { backgroundColor: c, borderColor: c, borderWidth: 0, borderRadius: 2 };
            }
          }
        }
      },
      scales: {
        /* No vertical gridlines. They were one line per day, so a 90-day
           range drew ninety of them and the chart read as a grid with a
           line somewhere in it. The horizontal ones stay - those are what
           you actually measure a value against. */
        /* No vertical gridlines, and the dates BREATHE. One label per day ran
           them together into an unreadable band and tilted them on their
           side; Search Console prints a handful of upright dates across the
           axis and lets the tooltip name the exact day. */
        x: {
          grid: { display: false },
          ticks: {
            color: TICK, font: { size: 11 },
            autoSkip: true, maxTicksLimit: 8, maxRotation: 0, minRotation: 0,
            padding: 6
          }
        },
        y: { grid: { color: GRID }, ticks: { color: TICK, font: { size: 11 } }, beginAtZero: true }
      }
    }, extra || {});
  }
  var DONUT_OPTS = {
    responsive: true, maintainAspectRatio: false, cutout: "62%",
    plugins: { legend: { position: "bottom", labels: { color: LEGEND, boxWidth: 12, font: { size: 11 } } } }
  };

  function renderCharts(host, specs, key) {
    if (!host) return;
    host.innerHTML = "";
    if (!specs || !specs.length) return;
    /* Channel pages carry real depth now (campaign mix, queries, rankings,
       reviews), so the old hard cap of two charts was throwing data away.
       A single chart runs full width; anything more pairs into rows of two. */
    specs = specs.slice(0, MAX_CHARTS);
    var wrap = document.createElement("div");
    wrap.className = specs.length > 1 ? "pl-chart-grid" : "";
    specs.forEach(function (spec, i) {
      var id = "chart-" + key + "-" + i;
      var panel = document.createElement("div");
      panel.className = "pl-panel";
      panel.innerHTML = '<div class="pl-panel-head"><h3>' + esc(spec.title || "") + '</h3></div>' +
                        '<div class="pl-chart-wrap"><canvas id="' + id + '"></canvas></div>';
      wrap.appendChild(panel);
    });
    host.appendChild(wrap);
    if (typeof Chart === "undefined") return;
    specs.forEach(function (spec, i) {
      var id = "chart-" + key + "-" + i;
      var el = document.getElementById(id);
      if (!el) return;
      var type = spec.type === "doughnut" ? "doughnut" : spec.type === "bar" ? "bar" : "line";
      var datasets = (spec.datasets || []).map(function (ds, di) {
        var col = PALETTE[ds.color] || CYCLE[di % CYCLE.length];
        if (type === "doughnut") {
          return { data: ds.data || [], label: ds.label || "",
                   backgroundColor: (ds.data || []).map(function (_, si) { return CYCLE[si % CYCLE.length]; }),
                   borderColor: SURFACE, borderWidth: 2 };
        }
        if (type === "bar") {
          return { data: ds.data || [], label: ds.label || "",
                   backgroundColor: (ds.data || []).map(function (_, si) { return CYCLE[si % CYCLE.length]; }),
                   borderRadius: 6 };
        }
        return { data: ds.data || [], label: ds.label || "", borderColor: col,
                 backgroundColor: ds.fill ? hexToRgba(col, 0.14) : undefined,
                 fill: !!ds.fill, tension: 0, borderWidth: 2 };
      });
      /* Reports routinely plot spend (thousands) against conversions (tens) on the
         same chart. On one shared axis the small series is flattened onto the
         baseline and tells the client nothing, so give it its own right-hand
         axis whenever the magnitudes are an order apart. */
      var dualAxis = false;
      if (type !== "doughnut" && datasets.length === 2) {
        var mx = datasets.map(function (d) {
          return (d.data || []).reduce(function (a, b) {
            var n = Number(b); return isFinite(n) && n > a ? n : a;
          }, 0);
        });
        var hi = Math.max(mx[0], mx[1]), lo = Math.min(mx[0], mx[1]);
        if (lo > 0 && hi / lo >= 8) {
          dualAxis = true;
          var smallIdx = mx[0] < mx[1] ? 0 : 1;
          datasets[smallIdx].yAxisID = "y1";
          datasets[1 - smallIdx].yAxisID = "y";
        }
      }
      var extra = {};
      if (type === "bar" && datasets.length === 1) extra.plugins = { legend: { display: false } };
      var opts = type === "doughnut" ? DONUT_OPTS : baseOpts(extra);
      if (dualAxis) {
        opts.scales = Object.assign({}, opts.scales, {
          y1: {
            position: "right", beginAtZero: true,
            grid: { drawOnChartArea: false },
            ticks: { color: TICK, font: { size: 11 } }
          }
        });
      }
      /* Re-selecting campaigns re-renders this host, so an instance may already
         be registered under this id. Chart.js keeps its own registry of live
         charts; dropping our reference without destroying leaks the old one
         (and its resize/animation listeners) for the life of the session. */
      if (charts[id]) { try { charts[id].destroy(); } catch (e) {} }
      charts[id] = new Chart(el, { type: type, data: { labels: spec.labels || [], datasets: datasets },
                                   options: opts, plugins: type === "doughnut" ? [] : [CROSSHAIR] });
    });
  }
  function hexToRgba(hex, a) {
    var m = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    if (!m) return hex;
    return "rgba(" + parseInt(m[1], 16) + "," + parseInt(m[2], 16) + "," + parseInt(m[3], 16) + "," + a + ")";
  }

  /* ---------------- breakdown: per-campaign / per-account reporting ----------
     A channel total answers "how did Meta do". It does not answer "which of my
     four campaigns did that". `payload.breakdown` carries the individual
     campaigns (or social accounts, or locations) and the portal recombines them
     for whatever the client selects — one, several, or all.

     Aggregation is declared, not guessed, because the arithmetic differs per
     metric. Summing spend is right; summing ROAS is nonsense. So each metric
     says how it combines:
       sum    — add the selected values
       avg    — mean across the selected entities
       ratio  — Σnumerator / Σdenominator, which is the ONLY correct way to
                recompute a rate for a subset (averaging per-campaign ROAS
                weights a $50 campaign the same as a $5,000 one)
       first  — not combinable; shown only when exactly one entity is selected
  */
  var breakdownSel = {};   /* view -> array of selected entity ids, or null = all */

  function fmtMetric(v, format) {
    if (v === null || v === undefined || !isFinite(v)) return "—";
    switch (format) {
      case "money":   return moneyExact(v);
      case "money2":  return moneyExact(v);
      /* Counts are whole things - there is no such thing as .00 of an
         impression - but they are still written out in full rather than
         compacted, so "248K" does not stand in for 248,392. */
      case "int":     return exact(Math.round(v), 0);
      case "decimal": return exact(v, 2);
      case "percent": return exact(v, 2) + "%";
      case "x":       return exact(v, 2) + "x";
      /* Average position is the one place a second decimal is noise: nobody
         acts on the difference between 13.14 and 13.1. */
      case "position":return exact(v, 1);
      default:        return exact(v, 2);
    }
  }

  function aggregate(def, items) {
    if (!items.length) return null;
    var vals = items.map(function (it) { return num((it.values || {})[def.key]); });
    switch (def.agg) {
      case "ratio": {
        var n = 0, d = 0;
        items.forEach(function (it) {
          n += num((it.values || {})[def.num]);
          d += num((it.values || {})[def.den]);
        });
        return d ? n / d : null;
      }
      case "avg":
        /* Unweighted. Correct only when the entities are comparable in size. */
        return vals.reduce(function (a, b) { return a + b; }, 0) / items.length;
      case "wavg": {
        /* Weighted mean — what an average position or average rate actually
           needs. A 6-keyword group must not move the average as much as a
           34-keyword one. */
        var wn = 0, wd = 0;
        items.forEach(function (it) {
          var w = num((it.values || {})[def.weight]);
          wn += num((it.values || {})[def.key]) * w;
          wd += w;
        });
        return wd ? wn / wd : null;
      }
      case "first":
        return items.length === 1 ? vals[0] : null;
      case "max": return Math.max.apply(null, vals);
      case "min": return Math.min.apply(null, vals);
      default:
        return vals.reduce(function (a, b) { return a + b; }, 0);
    }
  }

  function selectedItems(bd, view) {
    var sel = breakdownSel[view];
    var items = bd.items || [];
    if (!sel || !sel.length) return items.slice();
    var hit = items.filter(function (it) { return sel.indexOf(it.id) !== -1; });
    /* Campaigns start and stop between periods, so a selection carried over
       from the last period can match nothing in this one. Falling back to all
       beats showing a page of em-dashes. */
    if (!hit.length) { breakdownSel[view] = null; return items.slice(); }
    return hit;
  }

  function renderBreakdown(host, bd, view) {
    if (!host) return;
    host.innerHTML = "";
    if (!bd || !(bd.items || []).length) return;

    var defs = (bd.metrics || []).filter(Boolean);
    var noun = bd.label || "Items";
    var all = bd.items;
    var sel = breakdownSel[view];
    var isAll = !sel || !sel.length || sel.length === all.length;

    var panel = document.createElement("div");
    panel.className = "pl-panel pl-bd";
    panel.innerHTML =
      '<div class="pl-panel-head"><h3>' + esc(noun) + "</h3>" +
      '<span class="pl-dim pl-bd-count"></span></div>' +
      '<p class="pl-muted pl-bd-hint">Select one, several, or all to see how they combine.</p>' +
      '<div class="pl-chips" role="group" aria-label="Select ' + esc(noun.toLowerCase()) + '"></div>' +
      '<div class="pl-bd-out"></div>';
    var chipHost = panel.querySelector(".pl-chips");
    var out = panel.querySelector(".pl-bd-out");
    var countEl = panel.querySelector(".pl-bd-count");

    function chip(id, label, note, active) {
      var b = document.createElement("button");
      b.type = "button";
      b.className = "pl-chip" + (active ? " on" : "");
      b.setAttribute("aria-pressed", active ? "true" : "false");
      b.innerHTML = '<span class="c-nm">' + esc(label) + "</span>" +
                    (note ? '<span class="c-note">' + esc(note) + "</span>" : "");
      b.addEventListener("click", function () { toggle(id); });
      return b;
    }

    function toggle(id) {
      if (id === "__all") { breakdownSel[view] = null; return paint(); }
      var cur = breakdownSel[view];
      if (!cur || !cur.length || cur.length === all.length) {
        /* Coming from "All", clicking one entity means "just this one" — that is
           what people expect from a filter, rather than de-selecting one of N. */
        breakdownSel[view] = [id];
      } else {
        var i = cur.indexOf(id);
        if (i === -1) cur.push(id);
        else cur.splice(i, 1);
        if (!cur.length) breakdownSel[view] = null;   /* never leave it empty */
      }
      paint();
    }

    function paint() {
      var s = breakdownSel[view];
      var on = !s || !s.length || s.length === all.length;
      var items = selectedItems(bd, view);

      chipHost.innerHTML = "";
      chipHost.appendChild(chip("__all", "All " + noun.toLowerCase(), all.length + "", on));
      all.forEach(function (it) {
        chipHost.appendChild(chip(it.id, it.name, it.note || "", !on && s.indexOf(it.id) !== -1));
      });

      countEl.textContent = on
        ? "All " + all.length + " selected"
        : items.length + " of " + all.length + " selected";

      out.innerHTML = "";

      /* combined figures for the selection */
      if (defs.length) {
        var kpiRow = document.createElement("div");
        kpiRow.className = "pl-kpis pl-bd-kpis";
        kpiRow.innerHTML = defs.map(function (d) {
          var v = aggregate(d, items);
          var note = (d.agg === "ratio" || d.agg === "avg") && items.length > 1
            ? '<div class="k-delta">combined</div>' : "";
          return '<div class="pl-kpi"><div class="k-label">' + esc(d.label) + "</div>" +
                 '<div class="k-value">' + esc(fmtMetric(v, d.format)) + "</div>" + note + "</div>";
        }).join("");
        out.appendChild(kpiRow);
      }

      /* combined time series */
      var chartDefs = defs.filter(function (d) {
        return d.chart && all.some(function (it) { return it.series && it.series[d.key]; });
      });
      if (chartDefs.length && (bd.labels || []).length) {
        var datasets = chartDefs.map(function (d, i) {
          var sums = bd.labels.map(function (_, ix) {
            var t = 0;
            items.forEach(function (it) {
              var arr = (it.series || {})[d.key];
              if (arr && isFinite(Number(arr[ix]))) t += Number(arr[ix]);
            });
            return t;
          });
          return { label: d.label, data: sums, color: i === 0 ? "blue" : "green", fill: i === 0 };
        });
        var wrap = document.createElement("div");
        out.appendChild(wrap);
        renderCharts(wrap, [{
          title: (on ? "All " + noun.toLowerCase() : items.length + " selected") + " over time",
          type: "line", labels: bd.labels, datasets: datasets
        }], view + "-bd");
      }

      /* side-by-side comparison — only meaningful with more than one */
      if (items.length > 1 && defs.length) {
        var cols = [{ key: "__name", label: noun.replace(/s$/, "") }].concat(
          defs.map(function (d) { return { key: d.key, label: d.label, align: "num" }; }));
        var rows = items.map(function (it) {
          var r = { __name: it.name };
          defs.forEach(function (d) { r[d.key] = fmtMetric(aggregate(d, [it]), d.format); });
          return r;
        });
        var tw = document.createElement("div");
        out.appendChild(tw);
        renderTables(tw, [{ title: "Side by side", columns: cols, rows: rows }]);
      }
    }

    /* Attach BEFORE painting. Chart.js sizes a responsive chart from its
       container at construction time, and a container that is still in a
       detached subtree measures zero — the chart then renders blank until some
       later resize happens to rescue it. Same trap as an <img> that is given a
       src before it is in the document. */
    host.appendChild(panel);
    paint();
  }

  /* A channel's Overview band used to be three numbers in a very wide white
     box. The channel already carries a time series for its own page, so draw it
     small here: the band then says "and this is the shape of it" at a glance. */
  function sparkline(report) {
    var ch = report && report.payload && report.payload.charts;
    if (!ch || !ch.length) return "";
    /* Only a time series may be drawn as a sparkline. A bar chart is usually
       categorical ("reach by format"), and a line through categories invents a
       trend that does not exist. */
    var type = ch[0].type || "line";
    if (type !== "line") return "";
    var ds = (ch[0].datasets || [])[0];
    var data = (ds && ds.data || []).map(Number).filter(function (n) { return isFinite(n); });
    if (data.length < 2) return "";

    var W = 148, H = 40, pad = 3;
    var lo = Math.min.apply(null, data), hi = Math.max.apply(null, data);
    var span = (hi - lo) || 1;
    var pts = data.map(function (v, i) {
      var x = pad + (i / (data.length - 1)) * (W - pad * 2);
      var y = H - pad - ((v - lo) / span) * (H - pad * 2);
      return [x, y];
    });
    var line = pts.map(function (p, i) {
      return (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1);
    }).join(" ");
    var area = line + " L" + pts[pts.length - 1][0].toFixed(1) + " " + H + " L" +
               pts[0][0].toFixed(1) + " " + H + " Z";
    var rising = data[data.length - 1] >= data[0];
    var col = rising ? PALETTE.green : PALETTE.blue;
    var uid = "sp" + (sparkline._n = (sparkline._n || 0) + 1);
    var last = pts[pts.length - 1];

    return '<svg class="pl-spark" viewBox="0 0 ' + W + " " + H + '" width="' + W + '" height="' + H +
      '" aria-hidden="true" focusable="false">' +
      '<defs><linearGradient id="' + uid + '" x1="0" y1="0" x2="0" y2="1">' +
        '<stop offset="0%" stop-color="' + col + '" stop-opacity="0.20"/>' +
        '<stop offset="100%" stop-color="' + col + '" stop-opacity="0"/>' +
      "</linearGradient></defs>" +
      '<path d="' + area + '" fill="url(#' + uid + ')"/>' +
      '<path d="' + line + '" fill="none" stroke="' + col +
        '" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>' +
      '<circle cx="' + last[0].toFixed(1) + '" cy="' + last[1].toFixed(1) +
        '" r="2.6" fill="' + col + '"/></svg>';
  }

  function cell(val, col) {
    if (val && typeof val === "object") {
      var cls = val.dir === "up" ? "up" : val.dir === "down" ? "down" : "";
      return '<span class="pl-delta ' + cls + '">' + esc(deltaText(val.dir, val.text, val.trend)) + "</span>";
    }
    return esc(val);
  }
  function renderTables(host, tables) {
    if (!host) return;
    host.innerHTML = "";
    if (!tables || !tables.length) return;
    tables.slice(0, MAX_TABLES).forEach(function (t) {
      var cols = t.columns || [];
      var head = cols.map(function (c) {
        return '<th' + (c.align === "num" ? ' class="num"' : "") + ">" + esc(c.label) + "</th>";
      }).join("");
      var body = (t.rows || []).map(function (r) {
        return "<tr>" + cols.map(function (c) {
          var cls = [];
          if (c.align === "num") cls.push("num");
          if (c.hot) cls.push("hot");
          return "<td" + (cls.length ? ' class="' + cls.join(" ") + '"' : "") + ">" + cell(r[c.key], c) + "</td>";
        }).join("") + "</tr>";
      }).join("");
      var panel = document.createElement("div");
      panel.className = "pl-panel";
      /* A table may carry a note. The top searches one needs it: its figures
         deliberately do not add up to the total above, and a client who adds
         them up should find the reason here rather than assume a fault. */
      panel.innerHTML = '<div class="pl-panel-head"><h3>' + esc(t.title || "") + "</h3></div>" +
        (t.note ? '<p class="pl-table-note">' + esc(t.note) + "</p>" : "") +
        '<div class="pl-table-scroll"><table class="pl-table"><thead><tr>' + head +
        "</tr></thead><tbody>" + body + "</tbody></table></div>";
      host.appendChild(panel);
    });
  }

  function renderMeta(el, row) {
    if (!el) return;
    if (!row) { el.innerHTML = ""; return; }
    /* The period is already stated in full below, so repeating it as a tag was
       just noise. Only the sample badge earns the space. */
    var tag = row.is_sample ? '<span class="pl-sample-tag">Sample data</span>' : "";
    /* Weekly collector rows carry a report DATE, not a timestamp - rendering it
       as a datetime showed "8:00 p.m." the evening before, which is wrong and
       looks like a bug. */
    var upd = row.report_date
      ? ' <span class="pl-dim">· Report produced ' + esc(fmtDate(row.report_date)) + "</span>"
      : (row.refreshed_at ? ' <span class="pl-dim">· Last updated ' + esc(fmtUpdated(row.refreshed_at)) + "</span>" : "");
    /* Search Console does not finalise a day for about three days. The figures
       are now collected for the day they are filed under, so most of the time
       this window IS the report period and there is nothing to explain. It
       falls short only at the front of the newest week, where the last day or
       two has not been finalised yet — and then the client is told, rather than
       being shown a short week's clicks under a full week's heading. */
    var short = row.platform === "seo" && row.row_period_end &&
                row.period_end && row.period_end < row.row_period_end;
    var note = short
      ? '<br><span class="pl-dim" style="font-size:0.82rem">Search Console data through ' +
        esc(fmtDate(row.period_end)) + " so far. The rest of this period is " +
        "pending and appears here once Google finalises it.</span>"
      : "";
    el.innerHTML = '<p class="pl-muted" style="margin:0 0 1.25rem">Reporting period: <strong>' +
      esc(fmtRange(row.period_start, row.period_end)) + "</strong> " + tag + upd + note + "</p>";
  }

  function emptyState(view, label, reason) {
    var host = document.querySelector('[data-empty="' + view + '"]');
    if (!host) return;
    host.hidden = false;
    /* When the collector recorded WHY a source produced nothing, say so. An
       empty panel with no explanation looks like a broken portal; "we could
       not read it this week" is a different thing from "there was nothing". */
    var why = reason
      ? '<p class="pl-muted" style="margin:0.6rem 0 0;font-size:0.85rem">' + esc(reason) + "</p>"
      : "";
    host.innerHTML =
      '<div class="pl-panel" style="text-align:center;padding:3rem 1.5rem">' +
      '<div style="font-size:2rem;line-height:1;margin-bottom:0.75rem">📊</div>' +
      "<h3 style=\"margin:0 0 0.4rem\">" + (reason
        ? "No " + esc(label) + " figures for this week"
        : esc(label) + " data pending") + "</h3>" +
      '<p class="pl-muted" style="margin:0;font-size:0.9rem">' + (reason
        ? "Everything else on this report is unaffected."
        : "These figures are not in yet. They appear here as soon as they arrive.") +
      "</p>" + why + "</div>";
  }

  /* ---------------- automatic period-over-period deltas ----------------
     A payload may carry a hand-written delta ("12% vs prev"). Most do not —
     none of the 48 months of loaded history does. Rather than ask whoever
     builds each payload to work the change out by hand across five channels
     and ten clients every fortnight (which will eventually be wrong, and wrong
     silently), the portal derives it from the period before.

     A hand-written delta always wins. This only fills in the gaps. */

  var prevReports = {};      /* platform -> previous period's row */
  var weeklyRowForNotes = null; /* the collector row backing the current period */
  var prevComparable = false; /* are the two periods the same rough length? */
  var prevLabel = "";

  function periodDays(p) {
    if (!p) return 0;
    var a = new Date(p.start + "T00:00:00Z"), b = new Date(p.end + "T00:00:00Z");
    if (isNaN(a) || isNaN(b)) return 0;
    return Math.round((b - a) / 86400000) + 1;
  }

  /* Values in `kpis` are pre-formatted for display ("$34.6K", "2.4%", "3.9x"),
     so the number has to be read back out of the string. */
  function parseValue(v) {
    if (typeof v === "number") return isFinite(v) ? v : null;
    if (v == null) return null;
    var t = String(v).trim();
    var m = t.match(/-?[\d,]*\.?\d+/);
    if (!m) return null;
    var n = parseFloat(m[0].replace(/,/g, ""));
    if (!isFinite(n)) return null;
    var after = t.slice(t.indexOf(m[0]) + m[0].length);
    if (/^\s*k/i.test(after)) n *= 1e3;
    else if (/^\s*m/i.test(after)) n *= 1e6;
    if (/^\s*\(/.test(t) || /^-/.test(t)) n = -Math.abs(n);
    return n;
  }

  /* A rate, multiple or rating moves in POINTS — 2.4% to 2.7% is +0.3, not
     +12.5%. A count or a dollar amount moves in percent. Mirrors how the
     hand-written examples in REPORT-DATA-FORMAT.md are written. */
  function valueUnit(v) {
    var t = String(v == null ? "" : v);
    if (/%/.test(t)) return "%";
    if (/\u2605/.test(t)) return "\u2605";
    if (/\dx\b/i.test(t) || /x$/i.test(t.trim())) return "x";
    return null;
  }

  /* For these, DOWN is the good direction, so the chip should be green when the
     number falls. `dir` is colour only; `trend` carries the real movement. */
  var LOWER_IS_BETTER = /(^|[^a-z])(cost|cpc|cpa|cpl|cpm|spend per|cost per|cost \/)/i;

  function computeDelta(label, nowVal, prevVal) {
    var a = parseValue(nowVal), b = parseValue(prevVal);
    if (a === null || b === null) return null;
    if (b === 0) return null;                 /* no honest percentage off zero */
    var unit = valueUnit(nowVal);
    var diff = a - b;
    if (Math.abs(diff) < 1e-9) return { dir: "flat", trend: "flat", text: "no change" };

    var text;
    if (unit === "%" || unit === "x" || unit === "\u2605") {
      var d = Math.abs(diff);
      text = (Math.round(d * 100) / 100) + (unit === "%" ? "%" : "");
    } else {
      text = Math.round(Math.abs(diff / b) * 1000) / 10 + "%";
    }

    var trend = diff > 0 ? "up" : "down";
    var good = LOWER_IS_BETTER.test(String(label)) ? diff < 0 : diff > 0;
    return { dir: good ? "up" : "down", trend: trend, text: text + " vs prev" };
  }


  /* ---------------- overview (derived, never stored) ---------------- */
  function renderOverview() {
    var visible = CHANNELS.filter(function (c) { return hasSection(c.section || c.platform); });
    var withData = visible.filter(function (c) { return reports[c.platform]; });
    var metaHost = document.getElementById("pl-meta-overview");
    var kpiHost = document.querySelector('[data-kpis="overview"]');
    var chanHost = document.getElementById("pl-overview-channels");
    var emptyHost = document.querySelector('[data-empty="overview"]');
    if (chanHost) chanHost.innerHTML = "";
    if (emptyHost) { emptyHost.hidden = true; emptyHost.innerHTML = ""; }

    if (!withData.length) {
      renderKpis(kpiHost, null);
      if (metaHost) metaHost.innerHTML = "";
      emptyState("overview", "");
      return;
    }

    /* period + sample badge from any loaded row */
    var any = reports[withData[0].platform];
    var anySample = withData.some(function (c) { return reports[c.platform].is_sample; });
    var latestUpd = withData.map(function (c) { return reports[c.platform].refreshed_at; })
      .filter(Boolean).sort().pop();
    if (metaHost) {
      /* The range is already spelled out, so the tag beside it just repeated
         itself. Only the sample badge earns its place. */
      var produced = any.report_date
        ? ' <span class="pl-dim">· Report produced ' + esc(fmtDate(any.report_date)) + "</span>"
        : (latestUpd ? ' <span class="pl-dim">· Last updated ' + esc(fmtUpdated(latestUpd)) + "</span>" : "");
      metaHost.innerHTML = '<p class="pl-muted" style="margin:0 0 1.25rem">Reporting period: <strong>' +
        esc(fmtRange(any.period_start, any.period_end)) + "</strong>" +
        (anySample ? ' <span class="pl-sample-tag">Sample data</span>' : "") + produced + "</p>";
    }

    /* headline cards across channels.
       `has` and `m` are deliberately separate: a metric that was never
       collected must not become a zero on the Overview. "GBP calls 0" reads as
       "nobody rang this week" when the truth is "we could not read it", and
       the collectors are explicit that null is not zero. A card only appears
       when at least one contributing channel actually reported the number. */
    function has(platform, key) {
      var r = reports[platform];
      var sm = r && r.payload && r.payload.summary && r.payload.summary.metrics;
      return !!(sm && sm[key] !== undefined && sm[key] !== null);
    }
    function m(platform, key) {
      var r = reports[platform];
      var s = r && r.payload && r.payload.summary;
      return s && s.metrics ? num(s.metrics[key]) : 0;
    }

    function present(platform) { return !!reports[platform]; }
    var spend = m("meta", "spend") + m("google_ads", "spend");
    var leads = m("meta", "leads") + m("google_ads", "leads");
    var value = m("meta", "conversion_value") + m("google_ads", "conversion_value");
    /* Overview totals come from summary.metrics, which are real numbers rather
       than formatted strings — so the comparison here is exact arithmetic, not
       a value parsed back out of "$34.6K". */
    function pm(platform, key) {
      var r = prevReports[platform];
      var sm = r && r.payload && r.payload.summary;
      return sm && sm.metrics ? num(sm.metrics[key]) : null;
    }
    function pair(label, nowNum, prevNum, fmt) {
      var card = { label: label, value: fmt(nowNum) };
      if (prevComparable && prevNum !== null && prevNum !== 0) {
        var d = computeDelta(label, nowNum, prevNum);
        if (d) card.delta = d;
      }
      return card;
    }
    function prevSum() {
      var t = null;
      for (var i = 0; i < arguments.length; i++) {
        var v = arguments[i];
        if (v !== null) t = (t === null ? 0 : t) + v;
      }
      return t;
    }
    /* THE TOP ROW, AND THERE ARE TWO OF THEM.

       Rudy's order, 2026-12-23. A client who buys purchases from us opens on
       what they spent, what it brought in, and the ratio between the two. A
       client who buys leads opens on what they spent, how many leads it
       bought, and what each one cost. Everything else keeps its place lower
       down the page, including messaging conversations, which are on the
       leads page but deliberately not at the top.

       ROAS is recomputed from the period's own totals rather than averaged
       across its days - see meta_purchase_roas_return_on_ad_spend in
       DERIVED_COLUMNS for why that distinction is not pedantry. */
    var cards = [];
    if (has("meta", "spend") || has("google_ads", "spend")) {
      cards.push(pair("Amount spent", spend, prevSum(pm("meta", "spend"), pm("google_ads", "spend")), moneyExact));
    }

    if (clientType() === "ecommerce") {
      if (has("meta", "conversion_value") || has("google_ads", "conversion_value")) {
        cards.push(pair("Purchase value", value,
          prevSum(pm("meta", "conversion_value"), pm("google_ads", "conversion_value")), moneyExact));
      }
      /* Built from the two totals, not read from a ROAS column, so that a
         period spanning several days is the period's revenue over the
         period's spend. No spend means no ratio, not a division by zero. */
      if (spend > 0 && value > 0) {
        var prevSpend = prevSum(pm("meta", "spend"), pm("google_ads", "spend"));
        var prevValue = prevSum(pm("meta", "conversion_value"), pm("google_ads", "conversion_value"));
        cards.push(pair("ROAS", value / spend,
          (prevSpend > 0 && prevValue !== null) ? prevValue / prevSpend : null,
          function (n) { return exact(n, 2) + "x"; }));
      }
    } else {
      if (has("meta", "leads") || has("google_ads", "leads")) {
        cards.push(pair("Leads", leads, prevSum(pm("meta", "leads"), pm("google_ads", "leads")), countExact));
      }
      /* Cost per lead over the whole period, for the same reason ROAS is:
         the mean of several days' costs per lead is not the period's. */
      if (spend > 0 && leads > 0) {
        var pSpend = prevSum(pm("meta", "spend"), pm("google_ads", "spend"));
        var pLeads = prevSum(pm("meta", "leads"), pm("google_ads", "leads"));
        cards.push(pair("Cost per lead", spend / leads,
          (pLeads > 0 && pSpend !== null) ? pSpend / pLeads : null,
          function (n) { return moneyExact(n); }));
      }
    }
    if (has("gbp", "calls")) cards.push(pair("GBP calls", m("gbp", "calls"), pm("gbp", "calls"), countExact));
    if (has("organic", "engagements")) cards.push(pair("Organic engagements", m("organic", "engagements"), pm("organic", "engagements"), countExact));
    if (has("seo", "keywords_top10")) cards.push(pair("Keywords in top 10", m("seo", "keywords_top10"), pm("seo", "keywords_top10"), countExact));
    renderKpis(kpiHost, cards);

    /* compact per-channel blocks */
    if (chanHost) {
      chanHost.innerHTML = visible.map(function (c) {
        var r = reports[c.platform];
        if (!r) {
          var why = weeklyFailureReason(weeklyRowForNotes, c.platform);
          return '<div class="pl-panel pl-chan pl-chan-empty"><div class="pl-panel-head"><h3>' + esc(c.label) + "</h3></div>" +
            '<p class="pl-muted" style="margin:0;font-size:0.9rem">' +
            (why ? "Nothing for this week — " + esc(why) : "Data pending.") +
            "</p></div>";
        }
        var s = (r.payload && r.payload.summary) || {};
        var mini = (s.cards || []).slice(0, 4).map(function (k) {
          return '<div class="pl-mini"><div class="m-label">' + esc(k.label) + "</div>" +
                 '<div class="m-value">' + esc(k.value) + "</div></div>";
        }).join("");
        return '<div class="pl-panel pl-chan"><div class="pl-panel-head"><h3>' + esc(c.label) + "</h3>" +
          '<button class="pl-btn ghost sm" data-goto="' + c.view + '">View full report →</button></div>' +
          '<div class="pl-chan-body"><div class="pl-minis">' + mini + "</div>" +
          sparkline(r) + "</div></div>";
      }).join("");
      qsa("[data-goto]").forEach(function (b) {
        b.addEventListener("click", function () { showView(b.getAttribute("data-goto")); });
      });
    }
  }

  /* ---------------- per-channel page ---------------- */
  function renderChannel(view) {
    var cfg = VIEWS[view];
    if (!cfg || !cfg.platform) return;
    var row = reports[cfg.platform];
    var mainHost = document.querySelector('[data-kpis-main="' + view + '"]');
    var kpiHost = document.querySelector('[data-kpis="' + view + '"]');
    var chartHost = document.querySelector('[data-charts="' + view + '"]');
    var tableHost = document.querySelector('[data-tables="' + view + '"]');
    var bdHost    = document.querySelector('[data-breakdown="' + view + '"]');
    var emptyHost = document.querySelector('[data-empty="' + view + '"]');
    if (emptyHost) { emptyHost.hidden = true; emptyHost.innerHTML = ""; }
    renderMeta(document.getElementById("pl-meta-" + view), row);
    if (!row) {
      if (mainHost) { mainHost.innerHTML = ""; mainHost.hidden = true; }
      renderKpis(kpiHost, null);
      if (chartHost) chartHost.innerHTML = "";
      if (tableHost) tableHost.innerHTML = "";
      if (bdHost) bdHost.innerHTML = "";
      emptyState(view, cfg.title, weeklyFailureReason(weeklyRowForNotes, cfg.platform));
      return;
    }
    var pl = row.payload || {};
    var series = pl.series || { labels: [], cols: {} };

    /* THE MAIN THREE, bigger, at the top. Which three is the client's own
       question answered: spend, what it bought, and what each one cost. An
       ecommerce client reads that as Amount spent / Purchase value / ROAS and
       a leads client as Amount spent / Leads / Cost per lead, which is what
       `cards` has always held per business type - it was only ever shown on
       the Overview. The rest of the metrics keep their grid underneath. */
    var trio = (pl.summary && pl.summary.cards) || [];
    var trioCols = trio.map(function (c) { return c.col; });
    var rest = (pl.kpis || []).filter(function (k) { return trioCols.indexOf(k.col) === -1; });

    /* A metric is clickable only if there is a series behind it. */
    function mark(k) {
      var out = {}; for (var q in k) if (k.hasOwnProperty(q)) out[q] = k[q];
      out.plottable = !!(series.cols && series.cols[k.col] && series.labels.length > 1);
      return out;
    }
    var trioC = trio.map(mark), restC = rest.map(mark);

    /* What is selected, defaulting to the pair the fixed chart used to draw.
       Anything no longer plottable is dropped rather than silently charted as
       a flat line - a client can switch period and lose a metric entirely. */
    var all = trioC.concat(restC).filter(function (k) { return k.plottable; });
    var sel = (picked[view] || series.initial || []).filter(function (c) {
      return all.some(function (k) { return k.col === c; });
    });
    if (!sel.length && all.length) sel = [all[0].col];
    picked[view] = sel;

    /* A tone a metric asked for beats the one its position would give it. */
    var toneMap = {};
    trioC.concat(restC).forEach(function (k) { if (k.tone) toneMap[k.col] = k.tone; });

    if (pl.groups && mainHost) {
      /* SECTIONS. The cards are laid out per section with a heading, rather
         than as one headline row and one grid, because on this page the
         question is not "which three matter most" but "how does each surface
         compare with the other". The grid classes move onto the inner blocks,
         so mainHost stops being a grid itself - see .pl-grouped. */
      var byCol = {};
      trioC.concat(restC).forEach(function (k) { byCol[k.col] = k; });
      mainHost.hidden = false;
      mainHost.classList.add("pl-grouped");
      mainHost.innerHTML = pl.groups.map(function (g) {
        var cards = g.cols.map(function (c) { return byCol[c]; })
                          .filter(function (k) { return !!k; });
        if (!cards.length) return "";
        var head = cards.slice(0, 3), tail = cards.slice(3);
        return '<section class="pl-group">' +
          '<h3 class="pl-group-title">' + esc(g.title) + '</h3>' +
          (g.note ? '<p class="pl-group-note">' + esc(g.note) + '</p>' : "") +
          '<div class="pl-kpis pl-kpis-main">' +
            head.map(function (k) { return kpiCardHtml(k, sel, [], toneMap); }).join("") +
          '</div>' +
          (tail.length ? '<div class="pl-kpis">' +
            tail.map(function (k) { return kpiCardHtml(k, sel, [], toneMap); }).join("") +
          '</div>' : "") +
        '</section>';
      }).join("");
      if (kpiHost) { kpiHost.innerHTML = ""; kpiHost.hidden = true; }
    } else {
      if (mainHost) mainHost.classList.remove("pl-grouped");
      renderKpiCards(mainHost, trioC, sel, trioCols, toneMap);
      renderKpiCards(kpiHost, restC, sel, trioCols, toneMap);
    }
    drawPicked(chartHost, view, series, trioC.concat(restC), sel, trioCols, toneMap);
    renderBreakdown(bdHost, pl.breakdown, view);
    renderTables(tableHost, pl.tables);
  }

  /* Draw whatever is selected. Built here rather than taken from the payload's
     prebuilt chart, because the point of this is that the selection changes
     and the payload cannot know in advance what someone will click.

     Two series get two axes. The right-hand one exists because spend in
     thousands and leads in tens on one scale flattens the leads onto the
     baseline, which tells the client nothing - the same reason the fixed
     chart had it. */
  /* WHICH AXIS EACH LINE HANGS ON. With two metrics it was simply left and
     right. With four it cannot be, because three of them would share one
     scale: spend in thousands beside a conversion rate in single digits
     flattens the rate onto the baseline and the client learns nothing from
     the line.

     So the lines are grouped by ORDER OF MAGNITUDE rather than by position.
     The first metric anchors the left axis; each later one joins whichever
     axis it is closest in size to, and opens the right-hand axis if it is
     far from both. Twenty-to-one is the threshold - beyond that the smaller
     line is visually flat. */
  /* "Clicks, Impressions and Average CTR" - not "Clicks and Impressions and
     Average CTR", which is what joining on " and " gives you once a third
     metric goes on the chart, and four can. */
  function listOf(items) {
    if (!items || !items.length) return "";
    if (items.length === 1) return items[0];
    return items.slice(0, -1).join(", ") + " and " + items[items.length - 1];
  }

  function axesFor(sel, series) {
    function topOf(col) {
      var a = series.cols[col] || [], m = 0;
      for (var i = 0; i < a.length; i++) {
        var v = Math.abs(Number(a[i]));
        if (a[i] !== null && isFinite(v) && v > m) m = v;
      }
      return m;
    }
    function near(a, b) {
      var hi = Math.max(a, b), lo = Math.min(a, b);
      if (!hi) return true;
      if (!lo) return false;
      return hi / lo <= 20;
    }
    var out = [], anchors = {};
    sel.forEach(function (col) {
      var v = topOf(col);
      if (anchors.y === undefined) { anchors.y = v; out.push("y"); return; }
      if (near(v, anchors.y)) { anchors.y = Math.max(anchors.y, v); out.push("y"); return; }
      if (anchors.y1 === undefined) { anchors.y1 = v; out.push("y1"); return; }
      if (near(v, anchors.y1)) { anchors.y1 = Math.max(anchors.y1, v); out.push("y1"); return; }
      /* Close to neither: the nearer of the two, so it is at least on the
         scale it distorts least. */
      var dy = Math.abs(Math.log((v || 1) / (anchors.y || 1)));
      var dy1 = Math.abs(Math.log((v || 1) / (anchors.y1 || 1)));
      out.push(dy <= dy1 ? "y" : "y1");
    });
    return out;
  }

  function drawPicked(host, view, series, cards, sel, trioCols, toneMap) {
    if (!host) return;
    try { if (charts[view]) { charts[view].destroy(); delete charts[view]; } } catch (e) {}
    if (!sel.length || !series.labels || series.labels.length < 2) { host.innerHTML = ""; return; }

    function cardFor(col) {
      for (var i = 0; i < cards.length; i++) if (cards[i].col === col) return cards[i];
      return { label: col, fmt: "int" };
    }
    var titles = sel.map(function (c) { var k = cardFor(c); return k.chartLabel || k.label; });
    var id = "chart-pick-" + view;
    host.innerHTML = '<div class="pl-panel"><div class="pl-panel-head"><h3>' +
      esc(listOf(titles)) + '</h3>' +
      '<span class="pl-dim" style="font-size:0.78rem">' + series.labels.length + ' days</span></div>' +
      '<div class="pl-chart-wrap"><canvas id="' + id + '"></canvas></div></div>';

    var el = document.getElementById(id);
    if (!el || typeof Chart === "undefined") return;
    /* The line takes the metric's own colour, so it matches the card that
       turned it on. */
    var used = [];
    var axes = axesFor(sel, series);
    var datasets = sel.map(function (col, i) {
      var tone = TONES[toneFor(col, trioCols, i, toneMap)] || TONES.deep;
      /* A COLOUR MEANS A METRIC, so two metrics of the same kind resolve to
         the same colour - Search Console's clicks and its AI clicks are both
         blue, and drawn plainly they were two blue lines nobody could tell
         apart. The colour is the part that carries meaning, so the second
         line is dashed instead of recoloured; Chart.js draws the dash in the
         legend too, so the key still identifies both. */
      var clash = used.indexOf(tone) !== -1;
      used.push(tone);
      return {
        label: cardFor(col).chartLabel || cardFor(col).label,
        data: series.cols[col] || [],
        borderColor: tone, backgroundColor: hexToRgba(tone, 0.14),
        borderDash: clash ? [5, 4] : undefined,
        /* STRAIGHT, not curved. Rudy, 2026-12-23: Search Console draws it
           this way and it is the honest shape - a spline between two daily
           points invents values on the days in between and can bulge above
           a peak that never happened. */
        fill: i === 0 && sel.length === 1, tension: 0, borderWidth: 2,
        plFmt: cardFor(col).fmt,
        yAxisID: axes[i], pointRadius: 0, pointHitRadius: 8
      };
    });
    var opts = baseOpts({});
    /* The right-hand axis is drawn only when something actually hangs on it.
       With four metrics of one size they all sit on the left, and a second
       empty scale down the right edge would be furniture. */
    if (axes.indexOf("y1") !== -1) {
      opts.scales = opts.scales || {};
      opts.scales.y1 = {
        position: "right",
        grid: { drawOnChartArea: false },
        ticks: { color: TICK, font: { size: 11 } }
      };
    }
    try {
      charts[view] = new Chart(el.getContext("2d"), { type: "line",
        data: { labels: series.labels, datasets: datasets }, options: opts, plugins: [CROSSHAIR] });
    } catch (e) {}
  }

  /* One handler for every channel page. Clicking a metric adds it; clicking a
     selected one removes it, unless it is the last - an empty chart is not a
     state worth being able to reach. A third click replaces the OLDER of the
     two, so the metric just clicked is always on screen, which is how Ads
     Manager behaves and the only ordering that does not surprise. */
  document.addEventListener("click", function (e) {
    var btn = e.target && e.target.closest ? e.target.closest(".pl-kpi[data-col]") : null;
    if (!btn) return;
    var sec = btn.closest(".pl-view");
    var view = sec && sec.getAttribute("data-view");
    if (!view || !VIEWS[view] || !VIEWS[view].platform) return;
    var col = btn.getAttribute("data-col");
    var sel = (picked[view] || []).slice();
    var at = sel.indexOf(col);
    /* NOTHING IS DESELECTED BEHIND YOUR BACK. Rudy, 2026-12-23: this used to
       drop the oldest to make room, so picking a fifth metric quietly took
       one off the chart. Search Console does not do that - at the limit the
       remaining boxes simply stop accepting a tick until you clear one, and
       the card says so by dimming. The last one on cannot be cleared either;
       an empty chart is not a state worth being able to reach. */
    if (at !== -1) { if (sel.length > 1) sel.splice(at, 1); }
    else if (sel.length < MAX_PICKS) sel.push(col);
    else return;
    picked[view] = sel;
    renderChannel(view);
  });

  var dirtyChannels = {};

  function renderAll() {
    Object.keys(charts).forEach(function (k) { try { charts[k].destroy(); } catch (e) {} });
    charts = {};
    renderOverview();
    /* Only the channel on screen is rendered now. The rest are marked and
       rendered the first time they are opened.

       This is not an optimisation. A Chart.js chart built against a container
       that measures zero — which is every hidden view — writes width:0 and
       height:0 onto its canvas and is then unrecoverable: resize(), clearing
       the inline style and a window resize event were all tried and none of
       them bring it back. The only reliable answer is to not build it until
       the container is genuinely on screen. */
    ["meta", "google", "gbp", "seo", "organic", "website"].forEach(function (v) {
      if (v === currentView) { dirtyChannels[v] = false; renderChannel(v); }
      else { dirtyChannels[v] = true; }
    });
    resizeChartsIn(currentView);
  }

  /* Render a channel once its panel is actually visible and settled. The view
     fade animates a transform for 0.25s and measuring through it gives a bogus
     size, so wait for the animation to finish (with timed fallbacks for when
     it never fires). */
  function renderChannelWhenVisible(view) {
    var sec = document.querySelector('.pl-view[data-view="' + view + '"]');
    if (!sec) { renderChannel(view); return; }
    var done = false;
    function go() {
      if (done) return;
      if (!sec.classList.contains("active")) return;   /* moved on already */
      done = true;
      renderChannel(view);
    }
    sec.addEventListener("animationend", function onEnd() {
      sec.removeEventListener("animationend", onEnd);
      go();
    });
    setTimeout(go, 300);
    setTimeout(go, 650);
  }

  /* ---------------- onboarding checklist ----------------
     Six fixed steps, stored per client in public.onboarding_items (one row per
     client+key, status todo/in_progress/done). Staff tick a client off as they
     move through onboarding; clients see the state read-only.

     Only admins get the control. RLS lets a client UPDATE their own rows but
     not INSERT one, so a client clicking a step that has no row yet would fail
     silently — rather than ship that, the circles are inert for them. */

  var ONBOARD_KEYS = ["discovery", "contract", "access", "strategy", "filming", "launch"];
  var onboardState = {};

  function paintStep(el, status) {
    var key = el.getAttribute("data-step");
    onboardState[key] = status;
    var done = status === "done";
    var active = status === "in_progress";
    el.classList.toggle("done", done);
    el.classList.toggle("active", active);
    var circle = el.querySelector(".check");
    var label = el.querySelector(".s-status");
    if (circle) {
      circle.textContent = done ? "✓" : "";
      circle.setAttribute("aria-pressed", done ? "true" : "false");
      circle.title = done ? "Mark this step not done" : "Mark this step complete";
    }
    if (label) {
      label.textContent = done ? "Complete" : active ? "In progress" : "To do";
      label.className = "s-status" + (done || active ? "" : " todo");
    }
  }

  /* The bar shipped hard-coded at 50%. It happened to match three of six
     steps, so it looked computed — a client who finished everything would
     still have been told they were halfway. */
  function refreshOnboardProgress() {
    var steps = qsa(".pl-step[data-step]");
    if (!steps.length) return;
    var done = steps.filter(function (el) { return el.classList.contains("done"); }).length;
    var pct = Math.round((done / steps.length) * 100);
    var bar = document.getElementById("pl-onboard-bar");
    var pctEl = document.getElementById("pl-onboard-pct");
    if (bar) bar.style.width = pct + "%";
    if (pctEl) pctEl.textContent = pct + "%";
  }

  /* The access cards shipped with fixed statuses, so every client was told we
     were still waiting on Meta and Google when in fact we have access to all
     of them. They follow the "Account access" step now, and a card for a
     channel the client does not have is not shown at all. */
  function refreshAccessCards() {
    var host = document.getElementById("pl-access-cards");
    if (!host) return;
    var granted = onboardState.access === "done";
    var anyShown = false;

    qsa("#pl-access-cards .a-card").forEach(function (card) {
      var key = card.getAttribute("data-access");
      var relevant = hasSection(key);
      card.hidden = !relevant;
      if (!relevant) return;
      anyShown = true;
      var tag = card.querySelector(".a-status");
      if (!tag) return;
      tag.textContent = granted ? "\u25cf Granted" : "\u25cf Pending";
      tag.className = "a-status " + (granted ? "granted" : "pending");
    });

    host.hidden = granted || !anyShown;
    var allGood = document.getElementById("pl-access-allgood");
    if (allGood) allGood.hidden = !(granted && anyShown);
  }

  function loadOnboarding() {
    var steps = qsa(".pl-step[data-step]");
    if (!steps.length || !ctx || !ctx.clientId) return Promise.resolve();
    var app = document.getElementById("pl-app");
    if (app) app.classList.toggle("can-edit-onboarding", !!ctx.isAdmin);

    return ctx.sb.from("onboarding_items")
      .select("key, status")
      .eq("client_id", ctx.clientId)
      .then(function (r) {
        var byKey = {};
        (r && r.data ? r.data : []).forEach(function (row) { byKey[row.key] = row.status; });
        steps.forEach(function (el) {
          var key = el.getAttribute("data-step");
          /* No row yet means not started. The markup ships with a couple of
             steps pre-marked as a sample; real state wins over that. */
          paintStep(el, byKey[key] || "todo");
        });
        refreshOnboardProgress();
        refreshAccessCards();
      })
      .catch(function () { /* leave the markup as-is if the read fails */ });
  }

  function toggleStep(el) {
    if (!ctx || !ctx.isAdmin || !ctx.clientId) return;
    var key = el.getAttribute("data-step");
    var before = onboardState[key] || "todo";
    var after = before === "done" ? "todo" : "done";

    paintStep(el, after);                     /* optimistic: it must feel instant */
    refreshOnboardProgress();
    refreshAccessCards();
    el.classList.add("saving");

    ctx.sb.from("onboarding_items")
      .upsert({ client_id: ctx.clientId, key: key, status: after, updated_at: new Date().toISOString() },
              { onConflict: "client_id,key" })
      .then(function (r) {
        el.classList.remove("saving");
        if (r && r.error) {
          paintStep(el, before);              /* put it back - it did not save */
          refreshOnboardProgress();
          refreshAccessCards();
          el.classList.add("save-failed");
          setTimeout(function () { el.classList.remove("save-failed"); }, 2000);
        }
      })
      .catch(function () {
        el.classList.remove("saving");
        paintStep(el, before);
        refreshOnboardProgress();
        refreshAccessCards();
      });
  }

  qsa(".pl-step[data-step] .check").forEach(function (circle) {
    circle.addEventListener("click", function (e) {
      e.preventDefault();
      toggleStep(circle.closest(".pl-step"));
    });
  });

  /* ---------------- weekly collector metrics ----------------
     The collectors write one row per client per week into nine per-client
     tables, surfaced to the portal through the `client_weekly_metrics` view
     (the base tables have RLS with no policies, so the view is the only way
     in, and it filters to the signed-in client).

     Rather than a second rendering path, each weekly row is turned into the
     SAME payload shape the portal already renders. Everything downstream -
     KPI cards, charts, tables, automatic period-over-period deltas, chart
     sizing - is reused untouched.

     Two conventions from the collectors are load-bearing here:
       * NULL IS NOT ZERO. Null means not collected, or collected and
         rejected. Zero means the platform reported zero. A null metric is
         omitted entirely rather than rendered as 0, and a channel whose
         metrics are all null is treated as having no report at all, with the
         reason taken from `sources_failed`.
       * SEO IS LABELLED WITH THE DAYS IT ACTUALLY COVERS, read from
         gsc_period_start / gsc_period_end, never from the row's
         period_start/period_end. Until 2026-12-23 the collector shifted its
         window three days back, so those were a different week entirely.
         They now agree, except at the front of the newest week where Google
         has not finalised the last day or two — so the columns are still the
         truth about the figures beside them and are still what the panel is
         labelled with. Rows written before that date keep the old shift and
         go on describing themselves correctly. */

  var metricWeeks = [];   /* folded weeks, newest first */
  var metricDays = [];    /* the daily rows they were folded from, newest first */

  /* col: source column · label: what the client sees · fmt: see fmtMetric
     snapshot: describes the account at capture time, never a weekly total -
     these must never be summed across weeks. */
  var WEEKLY_METRICS = {
    /* TWO DASHBOARDS, ONE DEFINITION. `only` keeps a row off the type it does
       not belong to, and a label written as {service, ecommerce} is read per
       client. The split is Rudy's, 2026-12-23: a client is "ecommerce" when we
       are bought PURCHASES for them and "service" when we are bought LEADS -
       not by what the business sells.

       Meta's own word is "Results", which means whatever each campaign
       optimises for. On a leads account that is a lead, so the client is shown
       "Leads" and "Cost per lead", which is what they actually bought and the
       language they use. The underlying column is untouched, so nothing about
       how it is collected or added up changes with the label. */
    meta: {
      kpis: [
        { col: "meta_amount_spent",   label: "Amount spent",    fmt: "money" },
        { col: "meta_purchase_value", label: "Purchase value",  fmt: "money",   only: "ecommerce" },
        { col: "meta_purchase_roas_return_on_ad_spend",
                                      label: "ROAS",            fmt: "x",       only: "ecommerce" },
        { col: "meta_purchases",      label: "Purchases",       fmt: "int",     only: "ecommerce" },
        { col: "meta_cost_per_purchase",
                                      label: "Cost per purchase", fmt: "money2", only: "ecommerce" },
        { col: "meta_results",        label: { service: "Leads", ecommerce: "Results" }, fmt: "int" },
        { col: "meta_cost_per_result",
          label: { service: "Cost per lead", ecommerce: "Cost per result" }, fmt: "money2" },
        /* Kept on the page but below the headline, per Rudy: a messaging
           conversation is a real lead on the accounts that run click-to-
           Message, and invisible on the ones that do not, where the column
           is null and the row is dropped. */
        { col: "meta_messaging_conversations_started",
                                      label: "Conversations started", fmt: "int" },
        { col: "meta_cost_per_messaging_conversation",
                                      label: "Cost per conversation", fmt: "money2" },
        { col: "meta_impressions",    label: "Impressions",     fmt: "int" },
        { col: "meta_ctr_all",        label: "CTR",             fmt: "percent" },
        { col: "meta_cpc_all",        label: "CPC",             fmt: "money2" }
        /* Reach and Frequency were here. Dropped at Rudy's request on
           2026-12-23: they are Meta's own diagnostics, not answers to a
           question a client asks, and they were taking two tiles on a page
           whose job is spend, results and what each one cost. Both are still
           collected and still stored, so putting them back is one line. */
      ],
      cards: {
        service: ["meta_amount_spent", "meta_results", "meta_cost_per_result"],
        ecommerce: ["meta_amount_spent", "meta_purchase_value",
                    "meta_purchase_roas_return_on_ad_spend"]
      },
      metrics: {
        spend: "meta_amount_spent", leads: "meta_results",
        purchases: "meta_purchases", conversion_value: "meta_purchase_value",
        cost_per_lead: "meta_cost_per_result",
        conversations: "meta_messaging_conversations_started"
      },
      trend: {
        service: [
          { col: "meta_amount_spent", label: "Spend ($)", color: "blue", fill: true },
          { col: "meta_results",      label: "Leads",     color: "green" }
        ],
        ecommerce: [
          { col: "meta_amount_spent",   label: "Spend ($)",      color: "blue", fill: true },
          { col: "meta_purchase_value", label: "Purchase value", color: "green" }
        ]
      }
    },
    google_ads: {
      kpis: [
        /* Named as Meta names them, not as Google does. A client reading
           two ad channels should not have to work out that Meta's "Amount
           spent" and Google's "Cost" are the same thing, or that a
           "conversion" on this page is the "lead" on that one. Google's own
           wording stays in the full table lower down. */
        { col: "google_cost",        label: "Amount spent",  fmt: "money" },
        { col: "google_clicks",      label: "Clicks",        fmt: "int" },
        { col: "google_impr",        label: "Impressions",   fmt: "int" },
        { col: "google_ctr",         label: "CTR",           fmt: "percent" },
        { col: "google_avg_cpc",     label: "Avg. CPC",      fmt: "money2" },
        { col: "google_conversions",
          label: { service: "Leads", ecommerce: "Conversions" }, fmt: "decimal" },
        { col: "google_cost_conv",
          label: { service: "Cost per lead", ecommerce: "Cost / conv." }, fmt: "money2" },
        { col: "google_conv_rate",   label: "Conv. rate",    fmt: "percent" },
        { col: "google_conv_value",  label: "Purchase value", fmt: "money", only: "ecommerce" },
        { col: "google_roas",        label: "ROAS",          fmt: "x",      only: "ecommerce" }
      ],
      cards: {
        /* The same three questions as Meta's, so the two pages answer alike:
           what was spent, what it bought, what each one cost. Clicks used to
           sit in the middle here, which answered none of them. */
        service:   ["google_cost", "google_conversions", "google_cost_conv"],
        ecommerce: ["google_cost", "google_conv_value", "google_roas"]
      },
      metrics: { spend: "google_cost", leads: "google_conversions", conversion_value: "google_conv_value" },
      trend: [
        { col: "google_cost",        label: "Cost ($)",    color: "blue", fill: true },
        { col: "google_conversions", label: "Conversions", color: "green" }
      ]
    },
    gbp: {
      kpis: [
        { col: "gbp_business_profile_interactions", label: "Interactions",      fmt: "int" },
        { col: "gbp_calls",          label: "Calls",              fmt: "int" },
        { col: "gbp_directions",     label: "Direction requests", fmt: "int" },
        { col: "gbp_website_clicks", label: "Website clicks",     fmt: "int" },
        { col: "gbp_views_on_search",label: "Views on search",    fmt: "int" },
        { col: "gbp_views_on_maps",  label: "Views on maps",      fmt: "int" },
        { col: "gbp_total_reviews",  label: "Total reviews",      fmt: "int",     snapshot: true },
        { col: "gbp_average_rating", label: "Average rating",     fmt: "decimal", snapshot: true }
      ],
      cards: ["gbp_calls", "gbp_directions", "gbp_website_clicks"],
      metrics: { calls: "gbp_calls" },
      trend: [
        { col: "gbp_business_profile_interactions", label: "Interactions", color: "blue", fill: true },
        { col: "gbp_calls", label: "Calls", color: "green" }
      ]
    },
    seo: {
      /* window comes from gsc_period_start/end, not period_start/end */
      window: ["gsc_period_start", "gsc_period_end"],
      kpis: [
        /* SEARCH CONSOLE'S OWN FOUR COLOURS: clicks blue, impressions purple,
           CTR green, position amber. Clicks and impressions were blue and a
           darker blue, which on the chart were two blue lines you had to
           compare against the key to tell apart. The AI section repeats the
           three roles, so AI clicks is blue too - and two blue lines at once
           still get the dashed treatment that separates them. */
        { col: "gsc_total_clicks",      label: "Clicks",            fmt: "int",      tone: "blue" },
        { col: "gsc_total_impressions", label: "Impressions",       fmt: "int",      tone: "purple" },
        { col: "gsc_average_ctr",       label: "Average CTR",       fmt: "percent",  tone: "green" },
        { col: "gsc_average_position",  label: "Average position",  fmt: "position", tone: "amber" },
        { col: "gsc_generative_ai_clicks",      label: "Clicks",      fmt: "int",     tone: "blue",   chartLabel: "AI clicks" },
        { col: "gsc_generative_ai_impressions", label: "Impressions", fmt: "int",     tone: "purple", chartLabel: "AI impressions" },
        { col: "gsc_generative_ai_ctr",         label: "CTR",         fmt: "percent", tone: "green",  chartLabel: "AI CTR" }
      ],
      /* TWO SECTIONS ON ONE PAGE, Rudy 2026-12-23: the blue links first, then
         the AI answers. They are the same site measured on two different
         surfaces, which is why they belong on one page rather than two nav
         items - a client wants to see them against each other, and sharing
         the chart means they can put Google clicks and AI clicks on it side
         by side.

         The AI metrics keep the SHORT labels - Clicks, Impressions, CTR - and
         take their meaning from the heading above them. "AI clicks" under a
         heading that already says AI is noise. */
      groups: [
        { title: "Google Search",
          note: "Blue links, images and the other classic result types.",
          cols: ["gsc_total_clicks", "gsc_total_impressions", "gsc_average_ctr", "gsc_average_position"] },
        { title: "AI Overviews and AI Mode",
          note: "Where Google's AI answers cite this site. No average position: a citation inside an answer has no rank the way a link does.",
          cols: ["gsc_generative_ai_clicks", "gsc_generative_ai_impressions", "gsc_generative_ai_ctr"] }
      ],
      cards: ["gsc_total_clicks", "gsc_total_impressions", "gsc_average_position"],
      metrics: {},
      trend: [
        { col: "gsc_total_clicks",      label: "Clicks",      color: "blue", fill: true },
        { col: "gsc_total_impressions", label: "Impressions", color: "green" }
      ]
    },
    organic: {
      kpis: [
        { col: "social_views",                label: "Views",             fmt: "int" },
        { col: "social_viewers",              label: "Viewers",           fmt: "int" },
        { col: "social_content_interactions", label: "Interactions",      fmt: "int" },
        { col: "social_net_follows",          label: "Net new follows",   fmt: "int" },
        { col: "social_link_clicks",          label: "Link clicks",       fmt: "int" },
        { col: "social_conversations_started",label: "Conversations",     fmt: "int" },
        { col: "social_leads",                label: "Leads",             fmt: "int" }
      ],
      cards: ["social_views", "social_content_interactions", "social_net_follows"],
      metrics: { engagements: "social_content_interactions" },
      trend: [
        { col: "social_views",                label: "Views",        color: "blue", fill: true },
        { col: "social_content_interactions", label: "Interactions", color: "green" }
      ]
    },
    website: {
      kpis: [
        { col: "ga4_active_users",     label: "Active users",    fmt: "int" },
        { col: "ga4_new_users",        label: "New users",       fmt: "int" },
        { col: "ga4_sessions",         label: "Sessions",        fmt: "int" },
        { col: "ga4_engaged_sessions", label: "Engaged sessions",fmt: "int" },
        { col: "ga4_engagement_rate",  label: "Engagement rate", fmt: "percent" },
        { col: "ga4_views",            label: "Page views",      fmt: "int" },
        { col: "ga4_key_events",       label: "Key events",      fmt: "int" },
        { col: "ga4_form_submissions", label: "Form submissions",fmt: "int" }
      ],
      cards: ["ga4_active_users", "ga4_sessions", "ga4_form_submissions"],
      metrics: {},
      trend: [
        { col: "ga4_sessions",     label: "Sessions",     color: "blue", fill: true },
        { col: "ga4_active_users", label: "Active users", color: "green" }
      ]
    }
  };

  /* Collector columns arrive as strings from PostgREST (numeric type). */
  function colNum(row, col) {
    if (!row) return null;
    var v = row[col];
    if (v === null || v === undefined || v === "") return null;   /* null is NOT zero */
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  /* Which source produced this channel, for reading sources_failed. */
  var SOURCE_KEY = { meta: "meta_ads", google_ads: "google_ads", gbp: "gbp",
                     seo: "seo", organic: "social", website: "website" };

  /* weeklyDelta and WEEKLY_LOWER_IS_BETTER lived here. They built the
     up/down chip on every channel metric, which Rudy asked to be removed on
     2026-12-23: on a card you are being invited to click, a coloured badge
     saying something else is the loudest thing on it. The Overview still
     compares periods, through computeDelta, where it reads properly. */

  /* "service" unless the client row says otherwise, so a client whose row
     predates business_type is never shown a revenue headline built from
     columns that are null for them. */
  function clientType() {
    return (ctx && ctx.businessType) === "ecommerce" ? "ecommerce" : "service";
  }

  /* Reads one channel definition for THIS client's dashboard: drops rows
     marked for the other type, resolves a {service, ecommerce} label to the
     word this client should see, and picks the right cards and trend. A
     definition with plain values is returned untouched, so every channel
     except Meta is unaffected. */
  function forType(def) {
    var type = clientType();
    var pick = function (v) {
      return (v && !Array.isArray(v) && typeof v === "object" && (v.service || v.ecommerce))
        ? v[type] : v;
    };
    return {
      window: def.window,
      kpis: def.kpis.filter(function (k) { return !k.only || k.only === type; })
                    .map(function (k) {
        /* Copied rather than mutated: the definition is module-level and an
           admin switching between clients would otherwise carry one client's
           labels onto the next. */
        var out = {}; for (var p in k) if (k.hasOwnProperty(p)) out[p] = k[p];
        out.label = pick(k.label);
        return out;
      }),
      cards: pick(def.cards) || [],
      metrics: def.metrics || {},
      /* This function REBUILDS the definition rather than copying it, so a key
         that is not named here is silently dropped - which is how `groups`
         went missing the first time and Search Console rendered as one flat
         list with two cards both called "Impressions". */
      groups: def.groups || null,
      trend: pick(def.trend) || []
    };
  }

  function weeklyPayload(platform, row, history, prevRow) {
    var def = WEEKLY_METRICS[platform];
    if (!def || !row) return null;
    def = forType(def);

    var present = def.kpis.filter(function (k) { return colNum(row, k.col) !== null; });
    if (!present.length) return null;        /* nothing collected for this channel */

    /* `col` and `fmt` ride along now. A metric card is a chart control, so it
       has to be able to say WHICH series it stands for and how that series is
       written - the label alone is a display string and two channels can
       share one. The up/down chip that used to be built here is gone: see
       renderKpis. */
    var kpis = present.map(function (k) {
      return { col: k.col, fmt: k.fmt, label: k.label,
               /* The chart says "AI clicks"; the card under the AI heading
                  says "Clicks". Without this a chart of both surfaces reads
                  "Clicks and Clicks". */
               chartLabel: k.chartLabel || k.label,
               tone: k.tone || null,
               value: fmtMetric(colNum(row, k.col), k.fmt),
               snapshot: !!k.snapshot };
    });

    /* Sections, where a channel has them, carrying only the metrics that
       actually came back - an empty heading is worse than no heading. */
    var groups = null;
    if (def.groups) {
      groups = def.groups.map(function (g) {
        return { title: g.title, note: g.note || "",
                 cols: g.cols.filter(function (c) {
                   return present.some(function (k) { return k.col === c; });
                 }) };
      }).filter(function (g) { return g.cols.length; });
      if (!groups.length) groups = null;
    }

    /* THE WHOLE HISTORY, one array per metric, so clicking a card redraws the
       chart out of what is already here. No request, no refetch: the days are
       in memory for the folding anyway, and a client switching between eight
       metrics should not cost eight round trips. Snapshots are left out - a
       figure that describes the account "as at capture" is not a series and
       plotting it would draw a line through numbers that never moved. */
    var series = { labels: history.map(function (h) { return fmtDate(h.report_date); }), cols: {} };
    present.forEach(function (k) {
      if (k.snapshot) return;
      series.cols[k.col] = history.map(function (h) { return colNum(h, k.col); });
    });

    var cards = def.cards.map(function (c) {
      var d = null;
      for (var i = 0; i < def.kpis.length; i++) if (def.kpis[i].col === c) d = def.kpis[i];
      var v = colNum(row, c);
      /* tone and chartLabel ride along with the headline cards exactly as they
         do with the rest. Without them a metric that is BOTH in the trio and
         in a section got one colour on its card and another on the chart -
         Search Console's Clicks drew red in the chart while its card was
         grey, because the trio built here had no tone to fall back from. */
      return (d && v !== null)
        ? { col: c, fmt: d.fmt, label: d.label, chartLabel: d.chartLabel || d.label,
            tone: d.tone || null, value: fmtMetric(v, d.fmt) }
        : null;
    }).filter(Boolean);

    var metrics = {};
    Object.keys(def.metrics || {}).forEach(function (key) {
      var v = colNum(row, def.metrics[key]);
      if (v !== null) metrics[key] = v;
    });

    /* Trend over the weeks up to and including this one - never ahead of it,
       so an older week never shows numbers that had not happened yet. */
    var charts = [];
    var series2 = (def.trend || []).filter(function (t) {
      return history.some(function (h) { return colNum(h, t.col) !== null; });
    });
    /* What the page opens on: the same two the fixed chart always drew, now
       expressed as a selection the client can change. */
    series.initial = series2.map(function (t) { return t.col; }).slice(0, 2);
    if (series2.length && history.length > 1) {
      /* History is weeks when a week is selected and DAYS when a range is -
         each entry says which it is, so the title reads from the data rather
         than from a flag that could fall out of step with it. */
      var byDay = history.every(function (h) { return h.period_start === h.period_end; });
      charts.push({
        title: history.length + (byDay ? " days" : " weeks"),
        type: "line",
        labels: history.map(function (h) { return fmtDate(h.report_date); }),
        datasets: series2.map(function (t) {
          return { label: t.label, color: t.color, fill: !!t.fill,
                   data: history.map(function (h) { return colNum(h, t.col); }) };
        })
      });
    }

    var tables = [];

    /* TOP QUERIES, where there are any. Above the metric dump, because this
       is the part of a Search Console report a client reads first: the
       clicks total says the site got 304 visits, and this says what for. */
    var tq = row.gsc_top_queries;
    if (typeof tq === "string") { try { tq = JSON.parse(tq); } catch (e) { tq = null; } }
    if (platform === "seo" && tq && tq.length) {
      var named = tq.reduce(function (a, r) { return a + num(r.c); }, 0);
      var total = row.gsc_top_queries_clicks;
      tables.push({
        title: "Top searches",
        /* Said plainly, because the figures below do NOT add up to the clicks
           total above and a client who adds them will notice. Google withholds
           rare searches for privacy; what share it withholds is not something
           we choose or can change. */
        /* "of 206 clicks", not "of this period's 206 clicks": 206 is the
           clicks on the days a list was collected for, which is the period's
           total only once every day has one. */
        note: (total
          ? "Google names the searches behind " + countExact(named) + " of " + countExact(total) + " clicks. "
          : "") +
          "It holds back searches too rare to report without identifying someone, so these are a part of the total rather than all of it.",
        columns: [
          { key: "q", label: "Search" },
          { key: "c", label: "Clicks", align: "num" },
          { key: "i", label: "Impressions", align: "num" },
          { key: "ctr", label: "CTR", align: "num" },
          { key: "p", label: "Position", align: "num" }
        ],
        rows: tq.slice(0, 25).map(function (r) {
          return {
            q: r.q,
            c: countExact(r.c),
            i: countExact(r.i),
            ctr: exact(num(r.ctr), 2) + "%",
            p: r.p == null ? "—" : exact(num(r.p), 1)
          };
        })
      });
    }

    tables.push({
      title: "Every metric for this period",
      columns: [{ key: "m", label: "Metric" }, { key: "v", label: "Value", align: "num" }],
      /* chartLabel, not label. On a channel split into sections the card says
         "Clicks" under a heading that supplies the rest, but this table has no
         headings - it listed Clicks and Impressions twice over with nothing to
         tell the Google rows from the AI ones. */
      rows: present.map(function (k) {
        return { m: (k.chartLabel || k.label) + (k.snapshot ? " (as at capture)" : ""),
                 v: fmtMetric(colNum(row, k.col), k.fmt) };
      })
    });

    return { summary: { cards: cards, metrics: metrics }, kpis: kpis, groups: groups,
             charts: charts, series: series, tables: tables };
  }

  /* Why a channel has nothing this week, straight from the collector. */
  function weeklyFailureReason(row, platform) {
    if (!row || !row.sources_failed) return "";
    var key = SOURCE_KEY[platform];
    try {
      var f = typeof row.sources_failed === "string" ? JSON.parse(row.sources_failed) : row.sources_failed;
      return (f && f[key]) ? String(f[key]) : "";
    } catch (e) { return ""; }
  }

  /* Which channels actually carry numbers, across every week we loaded.
     `clients.sections` is a hand-maintained list of what a client buys, and it
     goes stale: DMT's said meta + google_ads from before the collectors
     existed, so their SEO data was collected, stored, and then hidden behind a
     nav item that would not even appear. A channel we have numbers for is a
     channel the client should be able to open. */
  var channelsWithData = {};

  function computeChannelsWithData() {
    channelsWithData = {};
    Object.keys(WEEKLY_METRICS).forEach(function (platform) {
      var def = WEEKLY_METRICS[platform];
      var found = metricWeeks.some(function (row) {
        return def.kpis.some(function (k) { return colNum(row, k.col) !== null; });
      });
      if (found) channelsWithData[platform] = true;
    });
  }

  /* ---------------- days into weeks ----------------

     THE COLLECTORS NOW STORE ONE ROW PER DAY. Before 2026-12-22 a row was the
     seven days ending the day before it was written, and this page could show
     a stored row as a period directly. It cannot any more: a straight list of
     daily rows would fill the period dropdown with yesterday, the day before
     and the day before that, and every "vs previous" would compare one day
     with one other day.

     So days are rolled into calendar weeks here, Monday to Sunday, and the
     rest of this file carries on receiving week-shaped rows exactly as it did.

     THE OLD ROWS ARE STILL THERE and are not touched. A row whose
     period_start differs from its period_end already covers a span and is
     passed through as its own period. The two shapes are told apart by their
     own dates, never by how old they are.

     ADDING DAYS UP IS NOT ONE RULE. Three kinds of column behave differently
     and treating them alike is how a portal ends up showing a 700% click
     rate:

       * COUNTS AND MONEY add up. Clicks, cost, impressions, sessions.
       * RATES AND AVERAGES DO NOT. The week's click rate is the week's clicks
         over the week's impressions, which is not the average of seven daily
         rates — a day with two impressions would otherwise count as much as a
         day with two thousand. Each one is rebuilt from the two columns it
         came from.
       * SOME CANNOT BE REBUILT AT ALL, because the number they are made from
         is not stored. Those are left out of a rolled-up week rather than
         approximated. An absent metric is already handled everywhere here; a
         plausible wrong one is not.

     Visitor counts are summed, which overcounts anybody who came back on a
     second day. That was Rudy's decision on 2026-12-22, asked and answered,
     and it is written down here so it is never mistaken for an oversight. */

  var SUM_COLUMNS = [
    "google_clicks", "google_cost", "google_conversions", "google_conv_value",
    "google_impr",
    "gsc_total_clicks", "gsc_total_impressions",
    "gsc_generative_ai_clicks", "gsc_generative_ai_impressions",
    "meta_amount_spent", "meta_impressions", "meta_results", "meta_reach",
    "meta_clicks_all", "meta_link_clicks", "meta_unique_clicks_all",
    "meta_unique_link_clicks",
    "meta_purchases", "meta_purchase_value", "meta_messaging_conversations_started",
    "ga4_sessions", "ga4_views", "ga4_engaged_sessions", "ga4_event_count",
    "ga4_key_events", "ga4_active_users", "ga4_total_users", "ga4_new_users",
    "ga4_returning_users", "ga4_form_submissions"
  ];

  /* num / den, times scale. Computed from the SUMMED columns, so the week's
     own totals decide the week's rate. */
  var DERIVED_COLUMNS = {
    google_ctr:        { num: "google_clicks", den: "google_impr", scale: 100, dp: 2 },
    google_avg_cpc:    { num: "google_cost", den: "google_clicks", dp: 2 },
    google_conv_rate:  { num: "google_conversions", den: "google_clicks", scale: 100, dp: 2 },
    /* Cost per lead, and it has to be DERIVED. The collector does not ask
       Google for it, so the stored column is null on every single day - which
       went unnoticed while it was one tile among twelve and became obvious
       the moment it was promoted to a leads client's headline, where it was
       simply absent. Deriving is also the only correct answer over a period:
       a month's cost per lead is the month's spend over the month's leads,
       never the average of thirty daily figures. */
    google_cost_conv:  { num: "google_cost", den: "google_conversions", dp: 2 },
    /* Same rule as Meta's: the period's revenue over the period's spend. */
    google_roas:       { num: "google_conv_value", den: "google_cost", dp: 2 },
    /* TWO DECIMALS, not one. Rates are now DISPLAYED to two, so rounding the
       derive to one and letting the formatter pad the second invents a digit
       and gets it wrong: DMT's December was 304 clicks on 28,892 impressions,
       which is 1.05%, and a dp of 1 rounded that to 1.1 and printed "1.10%".
       Every other rate here was already at 2. */
    gsc_average_ctr:   { num: "gsc_total_clicks", den: "gsc_total_impressions", scale: 100, dp: 2 },
    /* The AI CTR of a PERIOD is its clicks over its impressions, never the
       mean of each day's rate - a day with four impressions would otherwise
       weigh as much as a day with four hundred. Same reason gsc_average_ctr
       above is derived rather than summed, and the same reason a stored
       value is ignored here even though the collector writes one per day. */
    gsc_generative_ai_ctr: { num: "gsc_generative_ai_clicks", den: "gsc_generative_ai_impressions", scale: 100, dp: 2 },
    meta_ctr_all:      { num: "meta_clicks_all", den: "meta_impressions", scale: 100, dp: 2 },
    meta_cpc_all:      { num: "meta_amount_spent", den: "meta_clicks_all", dp: 2 },
    meta_ctr_link_click_through_rate: { num: "meta_link_clicks", den: "meta_impressions", scale: 100, dp: 2 },
    meta_cpc_cost_per_link_click:     { num: "meta_amount_spent", den: "meta_link_clicks", dp: 2 },
    meta_cpm_cost_per_1_000_impressions: { num: "meta_amount_spent", den: "meta_impressions", scale: 1000, dp: 2 },
    meta_cost_per_result:             { num: "meta_amount_spent", den: "meta_results", dp: 2 },
    /* ROAS FOR A PERIOD IS THE PERIOD'S REVENUE OVER THE PERIOD'S SPEND, and
       never the average of its days. A week of 2x, 2x and 50x does not have a
       ROAS of 18 - the 50x day may have been a $3 spend. Rebuilding it here
       from the two summed columns is the only way it survives a roll-up, and
       it is why purchase value is collected as a number of its own rather
       than the stored daily ROAS being reused. Checked against Meta on Elite
       Cards, 2026-12-22: $5,906.89 over $121.32 is 48.69, and Meta's own
       purchase_roas for that day is 48.69. */
    meta_purchase_roas_return_on_ad_spend:
      { num: "meta_purchase_value", den: "meta_amount_spent", dp: 2 },
    meta_cost_per_purchase:           { num: "meta_amount_spent", den: "meta_purchases", dp: 2 },
    meta_cost_per_messaging_conversation:
      { num: "meta_amount_spent", den: "meta_messaging_conversations_started", dp: 2 },
    meta_cost_per_unique_click_all:   { num: "meta_amount_spent", den: "meta_unique_clicks_all", dp: 2 },
    meta_unique_ctr_all:              { num: "meta_unique_clicks_all", den: "meta_reach", scale: 100, dp: 2 },
    meta_unique_ctr_link_click_through_rate: { num: "meta_unique_link_clicks", den: "meta_reach", scale: 100, dp: 2 },
    meta_frequency:    { num: "meta_impressions", den: "meta_reach", dp: 2 },
    ga4_engagement_rate:    { num: "ga4_engaged_sessions", den: "ga4_sessions", scale: 100, dp: 2 },
    ga4_views_per_session:  { num: "ga4_views", den: "ga4_sessions", dp: 2 },
    ga4_sessions_per_active_user: { num: "ga4_sessions", den: "ga4_active_users", dp: 2 }
  };

  /* Weighted by the column that says how much each day counted for. An average
     position over a week is the position every impression saw, not the mean of
     seven daily averages. */
  var WEIGHTED_COLUMNS = {
    gsc_average_position: { weight: "gsc_total_impressions", dp: 1 }
  };

  /* Bounce rate is whatever engagement rate is not. Stored that way by the
     collector and rebuilt that way here, so the pair can never disagree. */
  var COMPLEMENT_COLUMNS = { ga4_bounce_rate: "ga4_engagement_rate" };

  /* Stored per day and genuinely not rebuildable for a week, because what they
     are made of is not stored:
       ga4_average_engagement_time_per_active_user - needs total engagement
         seconds, which is never written to a column.
       ga4_session_key_event_rate - GA4 counts SESSIONS THAT HAD a key event,
         not key events; dividing events by sessions is a different number that
         would look like the same one.
     Left out of a rolled-up week on purpose. */

  function mondayOf(iso) {
    var d = new Date(iso + "T00:00:00Z");
    var dow = d.getUTCDay();              /* 0 Sun .. 6 Sat */
    d.setUTCDate(d.getUTCDate() - ((dow + 6) % 7));
    return d.toISOString().slice(0, 10);
  }

  function round(n, dp) {
    var f = Math.pow(10, dp == null ? 2 : dp);
    return Math.round(n * f) / f;
  }

  /* One week's row, built from the days in it. */
  function foldDays(days) {
    days = days.slice().sort(function (a, b) {
      return a.period_start < b.period_start ? -1 : 1;
    });

    var out = {
      client_id: days[0].client_id,
      period_start: days[0].period_start,
      period_end: days[days.length - 1].period_end,
      report_date: days[days.length - 1].report_date,
      days_counted: days.length
    };

    /* sources_ok is what worked on ANY day of the week; sources_failed keeps
       the reason from the most recent day that failed, so a week where one day
       went wrong still explains itself. */
    var okSet = {}, failed = {};
    days.forEach(function (d) {
      (d.sources_ok || []).forEach(function (k) { okSet[k] = true; });
      Object.keys(d.sources_failed || {}).forEach(function (k) {
        failed[k] = d.sources_failed[k];
      });
    });
    Object.keys(okSet).forEach(function (k) { delete failed[k]; });
    out.sources_ok = Object.keys(okSet);
    out.sources_failed = failed;

    /* Search Console covers its own shifted window; carry the real edges. */
    var withGsc = days.filter(function (d) { return d.gsc_period_start; });
    if (withGsc.length) {
      out.gsc_period_start = withGsc[0].gsc_period_start;
      out.gsc_period_end = withGsc[withGsc.length - 1].gsc_period_end;
    }

    /* A column with no value on any day stays absent, which is not the same as
       nothing happening. Only days that actually carry the column count. */
    SUM_COLUMNS.forEach(function (col) {
      var total = null;
      days.forEach(function (d) {
        var v = d[col];
        if (v === null || v === undefined || v === "") return;
        v = Number(v);
        if (!isFinite(v)) return;
        total = (total === null ? 0 : total) + v;
      });
      if (total !== null) out[col] = round(total, 2);
    });

    Object.keys(DERIVED_COLUMNS).forEach(function (col) {
      var r = DERIVED_COLUMNS[col];
      var num = out[r.num], den = out[r.den];
      if (num == null || den == null || !den) return;
      out[col] = round((num / den) * (r.scale || 1), r.dp);
    });

    Object.keys(WEIGHTED_COLUMNS).forEach(function (col) {
      var r = WEIGHTED_COLUMNS[col];
      var top = 0, bottom = 0;
      days.forEach(function (d) {
        var v = d[col], w = d[r.weight];
        if (v == null || w == null) return;
        v = Number(v); w = Number(w);
        if (!isFinite(v) || !isFinite(w) || w <= 0) return;
        top += v * w; bottom += w;
      });
      if (bottom > 0) out[col] = round(top / bottom, r.dp);
    });

    Object.keys(COMPLEMENT_COLUMNS).forEach(function (col) {
      var other = out[COMPLEMENT_COLUMNS[col]];
      if (other != null) out[col] = round(100 - other, 1);
    });

    /* The query list AND the clicks on the days it was built from. Those are
       not the period's total clicks whenever a day carries no list - before
       the backfill reaches it, say - and comparing the list against the
       period total would then blame Google's privacy filter for a day we
       never asked about. */
    var fq = foldQueries(days);
    out.gsc_top_queries = fq ? fq.list : null;
    out.gsc_top_queries_clicks = fq ? fq.clicks : null;

    return out;
  }

  /* THE PERIOD'S TOP QUERIES, from the daily lists.

     Each day's row holds what Search Console named for that date - up to a
     hundred queries with their clicks, impressions and position. Adding the
     days up means one query appears once with its totals, which is what a
     client wants to read.

     Position is weighted by IMPRESSIONS, not averaged flat. A query that was
     seen 400 times at position 4 and twice at position 60 sits at 4, which is
     where searchers actually found it; a flat mean would say 32 and be true
     of no day.

     WHAT THIS CANNOT SHOW. Google withholds rare queries for privacy, and it
     withholds more of them the shorter the window - measured on these
     accounts on 2026-12-23, a single day names 5-9% of clicks where a
     thirty-day window names 9-27%. A query clicked once a day is therefore
     hidden on every day and never appears here however long the period. The
     table says so on its face rather than letting the figures imply they add
     up to the total. Rudy chose this over a fixed window that would not
     follow the date picker. */
  function foldQueries(days) {
    var by = {}, any = false, basis = 0;
    days.forEach(function (d) {
      var list = d.gsc_top_queries;
      if (typeof list === "string") {
        try { list = JSON.parse(list); } catch (e) { return; }
      }
      if (!list || !list.length) return;
      any = true;
      basis += num(d.gsc_total_clicks);
      list.forEach(function (r) {
        if (!r || !r.q) return;
        var e = by[r.q] || (by[r.q] = { q: r.q, c: 0, i: 0, pTop: 0, pBot: 0 });
        e.c += num(r.c);
        e.i += num(r.i);
        var w = num(r.i);
        if (w > 0 && r.p != null) { e.pTop += num(r.p) * w; e.pBot += w; }
      });
    });
    /* No day in this period carried a list: we never asked, which is not the
       same as a period in which nobody searched. */
    if (!any) return null;

    var list = Object.keys(by).map(function (k) {
      var e = by[k];
      return {
        q: e.q, c: e.c, i: e.i,
        ctr: e.i ? round((e.c / e.i) * 100, 2) : 0,
        p: e.pBot ? round(e.pTop / e.pBot, 1) : null
      };
    }).sort(function (a, b) {
      /* Clicks first, then impressions - most of these have no clicks at all,
         and ordering those by impressions puts the ones people actually saw
         above the ones they did not. */
      return (b.c - a.c) || (b.i - a.i);
    });
    return { list: list, clicks: basis };
  }

  /* Daily rows become weeks; anything already covering a span is left alone. */
  function rollUp(rows) {
    var spans = [], byWeek = {};
    rows.forEach(function (r) {
      if (!r.period_start || !r.period_end) return;
      if (r.period_start !== r.period_end) { spans.push(r); return; }
      var k = mondayOf(r.period_start);
      (byWeek[k] = byWeek[k] || []).push(r);
    });

    /* THE WEEK IN PROGRESS IS LEFT OUT.

       Days arrive the night after they happen, so the current week is always
       part of a week. On a Tuesday it would be Monday alone, and because it is
       the newest period it would be the one a client lands on: one day's spend
       shown as the period, against a full week before it, with a cheerful
       "down 86% vs prev" under it. Both numbers would be true and the
       comparison nonsense.

       A week shows once its Sunday has passed. Days are still collected every
       night and nothing is thrown away - the week simply appears when it is a
       week. Older weeks are kept even if short, because a short week at the
       start of history is all there ever was of it. */
    var todayIso = new Date().toISOString().slice(0, 10);
    var weeks = Object.keys(byWeek)
      .filter(function (monday) {
        var sunday = new Date(monday + "T00:00:00Z");
        sunday.setUTCDate(sunday.getUTCDate() + 6);
        return sunday.toISOString().slice(0, 10) < todayIso;
      })
      .map(function (k) { return foldDays(byWeek[k]); });

    /* A seven-day row covering ground the daily rows already cover is a
       leftover from the day the collectors changed over, and showing it would
       put "Dec 15 - Dec 21" in the list beside the very days it is made of.
       Older spans are real history from before daily collection and stay. */
    var firstDay = null;
    Object.keys(byWeek).forEach(function (k) {
      byWeek[k].forEach(function (d) {
        if (!firstDay || d.period_start < firstDay) firstDay = d.period_start;
      });
    });
    if (firstDay) {
      spans = spans.filter(function (r) { return r.period_end < firstDay; });
    }

    return weeks.concat(spans).sort(function (a, b) {
      if (a.period_end === b.period_end) return a.period_start < b.period_start ? 1 : -1;
      return a.period_end < b.period_end ? 1 : -1;
    });
  }

  /* ------------------------------------------------------------------ *
     RANGES

     The picker offers what Ads Manager offers: a few presets and any two
     dates. All of it runs off the daily rows already in memory, so choosing
     a range costs no round trip and any range is as cheap as any other.

     EVERY RANGE ENDS YESTERDAY AT THE LATEST. Today is never collected - the
     collectors only ever store a day that has finished - so including it
     would add an empty day to the end of every period and drag every average
     down. "Last 7 days" therefore means the seven finished days, which is
     what Ads Manager means by it too.
     ------------------------------------------------------------------ */
  function isoDay(d) { return d.toISOString().slice(0, 10); }
  function shiftDay(iso, n) {
    var d = new Date(iso + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return isoDay(d);
  }
  function daysBetween(a, b) {
    return Math.round(
      (new Date(b + "T00:00:00Z") - new Date(a + "T00:00:00Z")) / 86400000
    ) + 1;
  }
  function yesterday() { return shiftDay(isoDay(new Date()), -1); }

  /* Oldest first, which is the order a chart wants. */
  function daysIn(start, end) {
    return metricDays.filter(function (d) {
      return d.period_start >= start && d.period_start <= end;
    }).slice().reverse();
  }

  /* One row standing for the whole range, or null when no day in it was ever
     collected. foldDays is the same function the weeks are built with, so a
     range of exactly seven days gives the identical answer to that week. */
  function foldRange(start, end) {
    var ds = daysIn(start, end);
    return ds.length ? foldDays(ds) : null;
  }

  function rangePeriod(label, start, end) {
    return { start: start, end: end, label: label, range: true,
             display: label + " · " + fmtRange(start, end) };
  }

  /* The named periods Ads Manager offers, in its order, plus the completed
     weeks underneath. A preset is DEFINED here and JUDGED here: one whose
     days were never collected is still listed, so the list reads the same
     every time, but it cannot be chosen - a number under a heading it does
     not answer to is worse than no number.

     "Today" and "Today and yesterday" are permanently in that state. The
     collectors only ever store a day that has finished, so today's figures
     arrive tonight. Ads Manager can offer today because it reads live; we
     say so instead of quietly showing a short day. */
  var DR_MONTHS = ["January", "February", "March", "April", "May", "June",
                   "July", "August", "September", "October", "November", "December"];
  var DR_DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

  function firstOf(iso) { return iso.slice(0, 8) + "01"; }
  /* sunOf() and quarterStart() lived here, for the week and quarter presets
     that 2026-12-23 removed. */
  function drFmtDay(iso) {
    return DR_MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3) + " " +
           Number(iso.slice(8, 10)) + ", " + iso.slice(0, 4);
  }
  function drOldest() {
    return metricDays.length ? metricDays[metricDays.length - 1].period_start : null;
  }

  function drDefs() {
    var y = yesterday();
    var today = isoDay(new Date());
    var oldest = drOldest();
    var defs = [];
    function add(key, label, start, end, group) {
      defs.push({ key: key, label: label, start: start, end: end, group: group });
    }
    /* THREE PRESETS, the months, and a custom range. Rudy cut it to this on
       2026-12-23 and the reasoning is the same one that removed "Today":
       every entry here has to be a period this portal can actually answer
       for, and a list of fourteen named ranges mostly offers ways of asking
       the same question.

       "Today" and "Today and yesterday" are GONE rather than greyed out. The
       collectors only ever store a day that has finished - today's figures
       arrive tonight - so "Today" was permanently unselectable, and an option
       that can never be chosen is a worse explanation than no option at all.
       Ads Manager can offer today because it reads live; this reads a table.

       This week, last week, the quarters and the years went with them: the
       months below cover looking back, and they line up with how an invoice,
       a bank statement and a budget are cut. */
    add("yesterday", "Yesterday", y, y, "popular");
    [7, 30].forEach(function (n) {
      add("last_" + n + "d", "Last " + n + " days", shiftDay(y, -(n - 1)), y, "popular");
    });
    if (oldest) add("maximum", "Maximum", oldest, y, "more");

    /* EVERY MONTH WE HOLD, newest first. Rudy asked for these on 2026-12-23
       and they earn their place: a month is how an invoice, a bank statement
       and a budget are cut, so "how did November go" is a question people
       actually ask. The current month runs to yesterday, not to its last day,
       for the same reason every other period does. */
    if (oldest) {
      var mIso = firstOf(y), guard = 0;
      while (mIso >= firstOf(oldest) && guard++ < 120) {
        var mEnd = shiftDay(addMonths(mIso, 1), -1);
        if (mEnd > y) mEnd = y;
        add("m:" + mIso,
            DR_MONTHS[Number(mIso.slice(5, 7)) - 1] + " " + mIso.slice(0, 4),
            mIso, mEnd, "months");
        mIso = addMonths(mIso, -1);
      }
    }

    defs.forEach(function (d) {
      if (d.end > y) { d.off = true; d.why = "tonight"; }
      else if (!daysIn(d.start, d.end).length) { d.off = true; d.why = "no data"; }
    });
    return defs;
  }

  /* `periods` is what the rest of the file reads: every choosable period,
     presets first, then the weeks. Order no longer carries meaning for a
     range - a range works out its own previous window by shifting its own
     length back, in loadPeriod - so this is a menu, not a timeline. */
  function presetPeriods() {
    if (!metricDays.length) return [];
    var out = [];
    drDefs().forEach(function (d) {
      if (d.off) return;
      var pp = rangePeriod(d.label, d.start, d.end);
      pp.key = d.key;
      /* Carried so boot can open on the newest month without naming it. */
      pp.group = d.group;
      out.push(pp);
    });
    /* The report weeks used to be listed under the presets. Rudy dropped them
       on 2026-12-23, now that months are here: a week running Friday to
       Thursday is a reporting artefact, not a period anyone thinks in, and
       any week is still reachable by picking its two dates. metricWeeks is
       still built - it is what tells loadPeriods there are collector rows at
       all - it is just no longer something to choose. */
    return out;
  }

  function loadMetricWeeks() {
    if (!ctx || !ctx.clientId) { metricWeeks = []; return Promise.resolve([]); }
    /* Daily rows, so the limit is in days now. 400 is a bit over a year, and
       the roll-up turns them into about 57 weeks. */
    return ctx.sb.from("client_weekly_metrics")
      .select("*")
      .eq("client_id", ctx.clientId)
      .order("report_date", { ascending: false })
      .limit(400)
      .then(function (r) {
        var rows = (r && r.data) || [];
        /* The DAYS are kept as well as the weeks. A chosen range is folded
           out of these on the spot, which is what lets the picker offer any
           two dates instead of a fixed list, and what lets a chart plot a
           point per day across ninety of them. Daily rows only: the handful
           of seven-day rows written before 2026-12-22 cannot be cut into a
           range and would double-count anything they overlap. */
        metricDays = rows.filter(function (d) {
          return d.period_start && d.period_start === d.period_end;
        }).sort(function (a, b) { return a.period_start < b.period_start ? 1 : -1; });
        metricWeeks = rollUp(rows);
        return metricWeeks;
      })
      .catch(function () { metricWeeks = []; metricDays = []; return []; });
  }


  /* ---------------- sections / sidebar ---------------- */
  function hasSection(section) {
    if (!section || section === "overview") return true;
    /* DATA DECIDES, and only data. Rudy, 2026-12-23: a section with nothing
       behind it should not be in the menu for any client.

       This used to fall back to the client's stored plan, so a channel that
       was sold but never collected - Business Profile on every client, social
       on most - put a permanently empty page in the menu. A client clicking
       it learned nothing except that we have nothing.

       It still works the other way round: a channel we hold numbers for
       appears on its own the day the collector first returns it, with nobody
       editing a client row. channelsWithData is built from every stored row
       rather than the chosen period, so a page does not come and go as the
       date picker moves. */
    return !!channelsWithData[section];
  }
  function applySections() {
    qsa(".pl-nav-item[data-section]").forEach(function (b) {
      var s = b.getAttribute("data-section");
      var ok = hasSection(s);
      b.hidden = !ok;
      if (!ok) b.setAttribute("aria-hidden", "true");
    });
  }

  /* Charts built while their view was display:none measured a zero-sized
     container and drew nothing, staying blank until an unrelated window resize
     happened to rescue them — which is how this reached production looking fine.

     Resizing on reveal is the fix, but WHEN matters: `.pl-view.active` runs a
     0.25s fade that animates `transform: translateY(6px)`. Chart.js measures
     the container mid-animation, gets a bogus size and caches it, so a resize
     fired in the first frames is silently thrown away. Wait for the animation
     to finish — `animationend` normally, with timed attempts as a backstop for
     when it never fires (reduced-motion, interrupted animation, no support).
     Every attempt stops early once the canvases have real dimensions. */
  function resizeChartsIn(view) {
    if (typeof Chart === "undefined" || !Chart.getChart) return;
    var sec = document.querySelector('.pl-view[data-view="' + view + '"]');
    if (!sec) return;

    function attempt() {
      var canvases = qsa('.pl-view[data-view="' + view + '"] canvas');
      if (!canvases.length) return true;          /* nothing to size: done */
      var allSized = true;
      canvases.forEach(function (c) {
        var inst = Chart.getChart(c);
        if (!inst) return;
        /* NOTE: if Chart.js ever locks a canvas at 0x0 (it writes the measured
           size inline), resize() cannot recover it — not by clearing the
           inline style, and not with explicit dimensions. Both were tried and
           neither works; only destroying and recreating the chart does. That
           state needs a window with no width at construction, which a real
           browser tab does not have, so it is left unhandled rather than
           carrying machinery that would never run in production. */
        try { inst.resize(); } catch (e) {}
        if (!c.width || !c.height) allSized = false;
      });
      return allSized;
    }

    var done = false;
    function tryOnce() {
      if (done) return;
      if (attempt()) done = true;
    }

    sec.addEventListener("animationend", function onEnd() {
      sec.removeEventListener("animationend", onEnd);
      tryOnce();
    });
    /* 250ms is the animation; 300 lands just after it, 650 covers a slow first
       paint. Both no-op once the charts are correct. */
    setTimeout(tryOnce, 300);
    setTimeout(tryOnce, 650);
  }

  /* ---------------- navigation ----------------
     Views are addressable by URL hash (#meta, #seo, ...) so a refresh keeps the
     client on the page they were reading, the browser Back button works, and a
     link to one channel can be sent to them directly. */
  var hashLock = false;
  function viewFromHash() {
    var h = (location.hash || "").replace(/^#/, "").split("|")[0];
    return VIEWS[h] ? h : "";
  }

  /* THE HASH CARRIES THE DATES AS WELL AS THE VIEW: #meta|2026-11-01..2026-11-30.

     Switching pages in the sidebar never reloaded anything, so the chosen
     period already survived that. What did not survive was a RELOAD - a
     refresh, the back button, or the NewLife logo in the corner, which is an
     ordinary link back to this page. The view came back, because the view was
     in the hash; the period did not, so it dropped to Last 30 days and the
     portal looked like it had forgotten. Putting both in the hash makes them
     behave the same, and a link sent to a client now lands on the figures
     that were meant, not on whatever thirty days end today. */
  function periodFromHash() {
    var m = (location.hash || "").match(/\|(\d{4}-\d\d-\d\d)\.\.(\d{4}-\d\d-\d\d)$/);
    return m ? { start: m[1], end: m[2] } : null;
  }
  function writeHash() {
    if (!currentView) return;
    var h = "#" + currentView +
      ((current && current.start && current.end) ? "|" + current.start + ".." + current.end : "");
    hashLock = true;
    try {
      if (history && history.replaceState) history.replaceState(null, "", h);
      else location.hash = h;
    } catch (e) { location.hash = h; }
    hashLock = false;
  }
  function showView(view, fromHash) {
    if (!VIEWS[view]) view = "overview";
    /* A client whose plan does not include a channel must not be able to land on
       that channel's view by typing or keeping its hash. */
    if (VIEWS[view].section && !hasSection(VIEWS[view].section)) view = "overview";
    currentView = view;
    if (!fromHash) writeHash();
    qsa(".pl-nav-item[data-view]").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-view") === view);
    });
    qsa(".pl-view").forEach(function (v) {
      v.classList.toggle("active", v.getAttribute("data-view") === view);
    });
    if (titleEl) titleEl.textContent = VIEWS[view].title;
    /* Charts constructed while their view was display:none measured a
       zero-sized container and drew nothing. Chart.js re-measures only when the
       element itself resizes, which never happens for a panel that was simply
       revealed — so the chart stayed blank until an unrelated window resize
       rescued it. That is exactly why this reached production looking fine.
       Resize this view's charts once it is genuinely on screen. */
    if (dirtyChannels[view]) { dirtyChannels[view] = false; renderChannelWhenVisible(view); }
    else resizeChartsIn(view);
    setPeriodHidden((view === "onboarding") || !periods.length);
    if (app) app.classList.remove("nav-open");
    window.scrollTo(0, 0);
  }
  qsa(".pl-nav-item[data-view]").forEach(function (b) {
    b.addEventListener("click", function () { showView(b.getAttribute("data-view")); });
  });
  window.addEventListener("hashchange", function () {
    if (hashLock) return;
    var v = viewFromHash();
    if (v && v !== currentView) showView(v, true);
  });
  qsa("[data-open-nav]").forEach(function (b) {
    b.addEventListener("click", function () { app.classList.add("nav-open"); });
  });
  qsa("[data-close-nav]").forEach(function (b) {
    b.addEventListener("click", function () { app.classList.remove("nav-open"); });
  });

  /* ---------------- data loading ---------------- */
  function loadPeriods() {
    /* The weekly collectors are the system going forward. When they have rows
       for this client, those weeks ARE the periods. report_cache (the older
       monthly backfill) is only consulted when there are none, so a client
       with history but no collector runs yet still sees something. */
    if (metricWeeks.length) {
      periods = presetPeriods();
      setPeriodHidden(!periods.length || currentView === "onboarding");
      drRender();
      return Promise.resolve(periods);
    }
    /* Scope every read to one client explicitly. A client is already confined to
       their own rows by RLS, but an ADMIN is not — the policies deliberately let
       an admin read every client, so an unscoped select during "view as" would
       merge every client's periods into one list and load the wrong company's
       numbers under this company's name. The filter must be in the query, not
       left to RLS. */
    return ctx.sb.from("report_cache")
      .select("period_start, period_end")
      .eq("client_id", ctx.clientId)
      .order("period_start", { ascending: false })
      .then(function (r) {
        var seen = {}, out = [];
        (r.data || []).forEach(function (row) {
          var k = row.period_start + "|" + row.period_end;
          if (seen[k]) return;
          seen[k] = 1;
          out.push({ start: row.period_start, end: row.period_end, label: fmtRange(row.period_start, row.period_end) });
        });
        periods = out;
        setPeriodHidden(!out.length || currentView === "onboarding");
        drRender();
        return out;
      });
  }
  function fetchPeriod(p) {
    return ctx.sb.from("report_cache")
      .select("platform, period_start, period_end, payload, is_sample, refreshed_at")
      .eq("client_id", ctx.clientId)   /* see loadPeriods — admins can read every client */
      .eq("period_start", p.start)
      .eq("period_end", p.end)
      .then(function (r) {
        var out = {};
        /* Only keep platforms this client is actually subscribed to, so a
           stored-but-unsubscribed report can never surface in the sidebar,
           a channel page or the Overview totals. */
        (r.data || []).forEach(function (row) {
          if (hasSection(row.platform)) out[row.platform] = row;
        });
        return out;
      });
  }

  function loadPeriod(p) {
    current = p;
    drSetApplied(p);
    /* Record it straight away, so a refresh at any moment comes back here. */
    writeHash();
    reports = {};
    prevReports = {};
    prevComparable = false;
    prevLabel = "";
    if (!p) { renderAll(); return Promise.resolve(); }

    /* The period before this one, for automatic deltas. `periods` is newest
       first, so the previous period is the next entry. */
    var idx = -1;
    for (var i = 0; i < periods.length; i++) {
      if (periods[i].start === p.start && periods[i].end === p.end) { idx = i; break; }
    }
    var prev = (idx >= 0 && idx + 1 < periods.length) ? periods[idx + 1] : null;

    /* History is monthly; going forward reporting is two-weekly. Comparing a
       14-day period against a 30-day one would show a ~50% "drop" that is
       nothing but the calendar. Only compare periods of a similar length, and
       otherwise show no delta at all rather than a misleading one. */
    if (prev) {
      var dn = periodDays(p), dp = periodDays(prev);
      prevComparable = !!(dn && dp && Math.abs(dn - dp) <= Math.max(dn, dp) * 0.25);
      prevLabel = prev.label;
    }

    /* A period that came from the collectors is built from the row we already
       hold - no extra round trip, and the previous week is right there too. */
    /* beforePrevRow is only there so the PREVIOUS period's own panels can
       show a delta of their own; it is the period before the previous one. */
    var row = null, prevRow = null, beforePrevRow = null;
    var history = [], prevHistory = [], haveRow = false;

    if (p.range) {
      /* A CHOSEN RANGE, folded out of the daily rows on the spot.

         The period before it is the same number of days ending the day
         before it starts, which is what "vs prev" has to mean for a
         comparison to be fair: thirty days against thirty, not against a
         calendar month that happens to be thirty-one.

         The chart gets the DAYS, not folded weeks, so ninety days is ninety
         points and the client can see the shape of it. That is the part of
         Ads Manager this was missing. */
      row = foldRange(p.start, p.end);
      if (row) {
        var span = daysBetween(p.start, p.end);
        var prevEnd = shiftDay(p.start, -1);
        var prevStart = shiftDay(prevEnd, -(span - 1));
        prevRow = foldRange(prevStart, prevEnd);
        history = daysIn(p.start, p.end);
        prevHistory = prevRow ? daysIn(prevStart, prevEnd) : [];
        /* Said in full, because the presets are a menu now and the entry
           under this one in the list is not the window being compared. */
        prevLabel = fmtRange(prevStart, prevEnd);
        var beforeEnd = shiftDay(prevStart, -1);
        beforePrevRow = foldRange(shiftDay(beforeEnd, -(span - 1)), beforeEnd);
        haveRow = true;
      }
    } else if (p.week) {
      var at = -1;
      for (var k = 0; k < metricWeeks.length; k++) {
        if (metricWeeks[k].report_date === p.week) { at = k; break; }
      }
      if (at !== -1) {
        row = metricWeeks[at];
        prevRow = metricWeeks[at + 1] || null;
        /* Oldest-first, ending at the selected week. */
        history = metricWeeks.slice(at, at + 8).slice().reverse();
        prevHistory = prevRow ? metricWeeks.slice(at + 1, at + 9).slice().reverse() : [];
        beforePrevRow = metricWeeks[at + 2] || null;
        haveRow = true;
      }
    }

    if (haveRow) {
      {
        Object.keys(WEEKLY_METRICS).forEach(function (platform) {
          if (!hasSection(platform)) return;
          var def = WEEKLY_METRICS[platform];
          var win = def.window || ["period_start", "period_end"];
          var payload = weeklyPayload(platform, row, history, prevRow);
          if (payload) {
            reports[platform] = {
              platform: platform,
              period_start: row[win[0]] || row.period_start,
              period_end: row[win[1]] || row.period_end,
              /* The period the ROW claims, kept beside the one this channel's
                 figures actually cover. They match now that Search Console is
                 collected for the day it is filed under; they differ only when
                 the newest day or two is not finalised yet, and the note under
                 the panel appears exactly then. */
              row_period_start: row.period_start,
              row_period_end: row.period_end,
              payload: payload, is_sample: false,
              report_date: row.report_date,
              refreshed_at: null
            };
          }
          var prevPayload = prevRow ? weeklyPayload(platform, prevRow, prevHistory, beforePrevRow) : null;
          if (prevPayload) {
            prevReports[platform] = {
              platform: platform, payload: prevPayload,
              period_start: prevRow[win[0]] || prevRow.period_start,
              period_end: prevRow[win[1]] || prevRow.period_end
            };
          }
        });
        /* A PREVIOUS PERIOD IS ONLY A COMPARISON IF IT IS THE SAME SIZE.

           The window before a range is always asked for at the same length,
           but history runs out: ask for the fourteen days before a fourteen
           day range and you may get five, because that is all that was ever
           collected. Showing "down 64%" against five days would be a
           fabrication. Same tolerance as the list-neighbour check above. */
        if (prevRow) {
          var dNow = row.days_counted || 1, dPrev = prevRow.days_counted || 0;
          prevComparable = Math.abs(dNow - dPrev) <= Math.max(dNow, dPrev) * 0.25;
        } else {
          prevComparable = false;
        }
        weeklyRowForNotes = row;
        renderAll();
        return Promise.resolve();
      }
    }

    return fetchPeriod(p).then(function (cur) {
      reports = cur;
      if (!prev || !prevComparable) { renderAll(); return; }
      return fetchPeriod(prev).then(function (pr) {
        prevReports = pr;
        renderAll();
      });
    });
  }
  /* ================================================================== *
     THE DATE PICKER

     Built to match Meta Ads Manager's, because that is the picker Rudy and
     the clients already read: presets down the left, two months of calendar
     on the right, two date boxes, and NOTHING HAPPENS UNTIL UPDATE. Staging
     a choice and applying it are separate on purpose - half a range picked
     by one click should not reload the dashboard.

     Every day it offers comes from metricDays, already in memory, so paging
     the months and staging a range cost no request.
     ================================================================== */
  var drRail = document.getElementById("pl-dr-rail");
  var drMonthA = document.getElementById("pl-dr-month-a");
  var drMonthB = document.getElementById("pl-dr-month-b");
  var drPrevBtn = document.getElementById("pl-dr-prev");
  var drNextBtn = document.getElementById("pl-dr-next");
  var drFromEl = document.getElementById("pl-dr-from");
  var drToEl = document.getElementById("pl-dr-to");
  var drNote = document.getElementById("pl-dr-note");
  var drTz = document.getElementById("pl-dr-tz");
  var drCancelBtn = document.getElementById("pl-dr-cancel");
  var drUpdateBtn = document.getElementById("pl-dr-update");

  var drKey = null;        /* the staged preset's key, or "custom" */
  var drFrom = null, drTo = null;   /* the staged range */
  var drAnchor = null;     /* first click of a two-click range */
  var drLeft = null;       /* ISO first-of-month shown in the LEFT calendar */

  function addMonths(iso, n) {
    var y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7)) - 1 + n;
    y += Math.floor(m / 12);
    m = ((m % 12) + 12) % 12;
    return y + "-" + (m < 9 ? "0" : "") + (m + 1) + "-01";
  }

  /* What the trigger says, in Ads Manager's words: the preset's name, then
     the dates it actually resolved to. The dates are not decoration - "Last
     30 days" means nothing to someone checking a figure against an invoice. */
  function drTriggerLabel(pp) {
    if (!pp) return "Select a period";
    var span = drFmtDay(pp.start) + " - " + drFmtDay(pp.end);
    if (pp.week) return span;
    return (pp.label || "Custom") + ": " + span;
  }
  function drSetApplied(pp) {
    if (drLabelEl) drLabelEl.textContent = drTriggerLabel(pp);
  }

  function drOptHtml(key, label, off, why) {
    return '<button class="pl-dr-opt" type="button" role="radio" data-key="' + esc(key) +
           '" aria-checked="' + (drKey === key ? "true" : "false") + '"' +
           (off ? " disabled" : "") + '>' +
           '<span class="pl-dr-radio"></span><span>' + esc(label) + "</span>" +
           (why ? '<span class="pl-dr-opt-why">' + esc(why) + "</span>" : "") +
           "</button>";
  }

  function drRenderRail() {
    if (!drRail) return;
    var defs = drDefs(), h = "";
    h += '<p class="pl-dr-head">Popular</p>';
    defs.forEach(function (d) {
      if (d.group === "popular") h += drOptHtml(d.key, d.label, d.off, d.why);
    });
    h += drOptHtml("custom", "Custom", false, "");
    /* "See more" and the More group went with the presets they held. The
       three above plus the months below are the whole list now, so a
       disclosure that opens onto nothing would be the only thing it hid. */

    /* Months get their own heading and are always shown, not hidden behind
       See more. They are the reason this section exists. */
    var months = [];
    defs.forEach(function (d) { if (d.group === "months") months.push(d); });
    if (months.length) {
      h += '<p class="pl-dr-head">Months</p>';
      months.forEach(function (d) { h += drOptHtml(d.key, d.label, d.off, d.why); });
    }
    drRail.innerHTML = h;
  }

  function drMonthHtml(mIso, side) {
    var yr = Number(mIso.slice(0, 4)), mo = Number(mIso.slice(5, 7)) - 1;
    var lead = new Date(Date.UTC(yr, mo, 1)).getUTCDay();
    var count = new Date(Date.UTC(yr, mo + 1, 0)).getUTCDate();
    var oldest = drOldest(), newest = yesterday();
    /* Month and year are dropdowns, not just text, because a client with a
       year of history should not have to click the arrow eleven times to
       reach January. Ads Manager does the same. */
    var oldestY = drOldest(), newestY = yesterday();
    var h = '<div class="pl-dr-mhead">';
    h += '<select class="pl-dr-sel" data-jump="m" data-side="' + side + '">';
    for (var mi = 0; mi < 12; mi++) {
      h += '<option value="' + mi + '"' + (mi === mo ? " selected" : "") + ">" +
           esc(DR_MONTHS[mi].slice(0, 3)) + "</option>";
    }
    h += "</select>";
    h += '<select class="pl-dr-sel" data-jump="y" data-side="' + side + '">';
    var y0 = Number((oldestY || newestY).slice(0, 4)), y1 = Number(newestY.slice(0, 4));
    for (var yy = y0; yy <= y1; yy++) {
      h += '<option value="' + yy + '"' + (yy === yr ? " selected" : "") + ">" + yy + "</option>";
    }
    h += "</select></div>";
    h += '<div class="pl-dr-grid">';
    DR_DOW.forEach(function (d) { h += '<div class="pl-dr-dow">' + d + "</div>"; });
    for (var i = 0; i < lead; i++) h += '<span class="pl-dr-day is-empty"></span>';
    for (var d = 1; d <= count; d++) {
      var iso = mIso.slice(0, 8) + (d < 10 ? "0" : "") + d;
      /* A day outside what was ever collected cannot be picked. Ads Manager
         greys out the future for the same reason: there is nothing there. */
      var usable = !!oldest && iso >= oldest && iso <= newest;
      var cls = "pl-dr-day";
      if (drFrom && drTo && iso >= drFrom && iso <= drTo) {
        cls += (iso === drFrom || iso === drTo) ? " is-end" : " in-range";
      }
      h += '<button class="' + cls + '" type="button" data-day="' + iso + '"' +
           (usable ? "" : " disabled") + ">" + d + "</button>";
    }
    return h + "</div>";
  }

  function drRender() {
    if (!drPanel) return;
    var oldest = drOldest(), newest = yesterday();
    if (!drLeft) drLeft = addMonths(firstOf(newest), -1);

    drRenderRail();
    if (drMonthA) drMonthA.innerHTML = drMonthHtml(drLeft, "a");
    if (drMonthB) drMonthB.innerHTML = drMonthHtml(addMonths(drLeft, 1), "b");

    if (drFromEl) {
      drFromEl.value = drFrom || "";
      drFromEl.min = drToEl.min = oldest || "";
      drFromEl.max = drToEl.max = newest;
    }
    if (drToEl) drToEl.value = drTo || "";

    if (drPrevBtn) drPrevBtn.disabled = !oldest || drLeft <= firstOf(oldest);
    if (drNextBtn) drNextBtn.disabled = addMonths(drLeft, 1) >= firstOf(newest);

    /* THE RANGE AND ITS COVERAGE ARE TWO DIFFERENT THINGS. A preset names a
       span of calendar; what we hold for it may be less, because collection
       started when it started. Saying so here is the difference between a
       total the client can check and one that quietly understates. */
    var covered = (drFrom && drTo) ? daysIn(drFrom, drTo).length : 0;
    var span = (drFrom && drTo) ? daysBetween(drFrom, drTo) : 0;
    if (drNote) {
      drNote.textContent = !span ? ""
        : !covered ? "Nothing was collected in these dates."
        : covered < span ? covered + " of these " + span + " days have been collected."
        : "";
    }
    if (drUpdateBtn) drUpdateBtn.disabled = !covered;
    if (drTz) drTz.textContent = "Each day is counted in the ad account's own time zone.";
  }

  function drStage(key) {
    drKey = key;
    if (key === "custom") { drAnchor = null; drRender(); return; }
    var hit = null;
    drDefs().forEach(function (d) { if (d.key === key) hit = d; });
    if (!hit) return;
    drFrom = hit.start; drTo = hit.end; drAnchor = null;
    drLeft = addMonths(firstOf(drTo), -1);
    var oldest = drOldest();
    if (oldest && drLeft < firstOf(oldest)) drLeft = firstOf(oldest);
    drRender();
  }

  function drOpen() {
    if (!drPanel) return;
    /* Opens on whatever is showing, so the usual edit - nudge one end of the
       range - is one click, not a fresh start. */
    if (current) {
      drKey = current.key || "custom";
      drFrom = current.start; drTo = current.end;
      drLeft = addMonths(firstOf(current.end), -1);
      var oldest = drOldest();
      if (oldest && drLeft < firstOf(oldest)) drLeft = firstOf(oldest);
    }
    drAnchor = null;
    drPanel.hidden = false;
    if (drTrigger) drTrigger.setAttribute("aria-expanded", "true");
    drRender();

    /* KEEP IT ON SCREEN. The panel hangs from the right edge of its trigger,
       which is fine on a wide monitor and wrong on a laptop: at 1024px its
       left edge lands outside the window and the preset rail is cut in half,
       so half the list cannot be read or clicked. Measure it once it has been
       laid out and nudge it back in by however much is missing. Done here
       rather than in CSS because how much it overhangs depends on the window,
       the sidebar and the length of the trigger's own label. */
    drPanel.style.transform = "";
    var box = drPanel.getBoundingClientRect();
    if (box.left < 8) drPanel.style.transform = "translateX(" + Math.ceil(8 - box.left) + "px)";
  }
  function drClose() {
    if (!drPanel || drPanel.hidden) return;
    drPanel.hidden = true;
    if (drTrigger) drTrigger.setAttribute("aria-expanded", "false");
  }
  function drApply() {
    if (!drFrom || !drTo) return;
    var pp = null;
    for (var i = 0; i < periods.length; i++) {
      if (periods[i].start === drFrom && periods[i].end === drTo) { pp = periods[i]; break; }
    }
    if (!pp) { pp = rangePeriod("Custom", drFrom, drTo); pp.key = "custom"; }
    drClose();
    drSetApplied(pp);
    loadPeriod(pp);
  }

  if (drTrigger) drTrigger.addEventListener("click", function () {
    if (drPanel && drPanel.hidden) drOpen(); else drClose();
  });
  if (drCancelBtn) drCancelBtn.addEventListener("click", drClose);
  if (drUpdateBtn) drUpdateBtn.addEventListener("click", drApply);
  if (drPrevBtn) drPrevBtn.addEventListener("click", function () {
    drLeft = addMonths(drLeft, -1); drRender();
  });
  if (drNextBtn) drNextBtn.addEventListener("click", function () {
    drLeft = addMonths(drLeft, 1); drRender();
  });

  if (drRail) drRail.addEventListener("click", function (e) {
    var opt = e.target.closest ? e.target.closest(".pl-dr-opt") : null;
    if (opt && !opt.disabled) drStage(opt.getAttribute("data-key"));
  });

  /* Two clicks make a range, the way Ads Manager does it: the first names a
     day, the second says how far it runs. Clicked back to front is a slip,
     not an error, so the two swap. */
  function drDayClick(e) {
    var btn = e.target.closest ? e.target.closest("[data-day]") : null;
    if (!btn || btn.disabled) return;
    var iso = btn.getAttribute("data-day");
    if (drAnchor === null) { drAnchor = iso; drFrom = iso; drTo = iso; }
    else {
      drFrom = drAnchor < iso ? drAnchor : iso;
      drTo = drAnchor < iso ? iso : drAnchor;
      drAnchor = null;
    }
    drKey = "custom";
    drRender();
  }
  if (drMonthA) drMonthA.addEventListener("click", drDayClick);
  if (drMonthB) drMonthB.addEventListener("click", drDayClick);

  /* Jumping by month or year moves the PAIR. The right calendar is always the
     month after the left one, so choosing March on the right puts February on
     the left - the two never come apart or show the same month twice. */
  function drJump(e) {
    var sel = e.target;
    if (!sel.matches || !sel.matches("[data-jump]")) return;
    var side = sel.getAttribute("data-side");
    var shown = side === "b" ? addMonths(drLeft, 1) : drLeft;
    var yr = Number(shown.slice(0, 4)), mo = Number(shown.slice(5, 7)) - 1;
    if (sel.getAttribute("data-jump") === "m") mo = Number(sel.value);
    else yr = Number(sel.value);
    var want = yr + "-" + (mo < 9 ? "0" : "") + (mo + 1) + "-01";
    drLeft = side === "b" ? addMonths(want, -1) : want;
    drRender();
  }
  if (drMonthA) drMonthA.addEventListener("change", drJump);
  if (drMonthB) drMonthB.addEventListener("change", drJump);

  function drTyped() {
    var f = drFromEl.value, t = drToEl.value;
    if (!f || !t) return;
    if (f > t) { var sw = f; f = t; t = sw; }
    drFrom = f; drTo = t; drKey = "custom"; drAnchor = null;
    drLeft = addMonths(firstOf(drTo), -1);
    drRender();
  }
  [drFromEl, drToEl].forEach(function (el) {
    if (!el) return;
    el.addEventListener("change", drTyped);
    el.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); drTyped(); drApply(); }
    });
  });

  /* Clicking away closes it, like any menu. Escape does too, and puts focus
     back where it came from.

     A click INSIDE the picker is stopped here rather than tested for down in
     the document handler, because choosing a preset re-renders the rail: by
     the time that handler ran, the button that was clicked had already been
     replaced and was no longer a descendant of anything, so "did this click
     land outside?" answered yes and the panel shut on every choice. */
  if (periodWrap) periodWrap.addEventListener("click", function (e) {
    e.stopPropagation();
  });
  document.addEventListener("click", function () {
    if (!drPanel || drPanel.hidden) return;
    drClose();
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && drPanel && !drPanel.hidden) {
      drClose();
      if (drTrigger) drTrigger.focus();
    }
  });

  /* ---------------- boot ---------------- */
  document.addEventListener("portal:ready", function (e) {
    ctx = e.detail;
    applySections();
    var start = viewFromHash() || "overview";
    if (!ctx.clientId) { showView(start); renderAll(); return; }
    loadOnboarding();
    loadMetricWeeks().then(function () {
      /* Sidebar visibility depends on what the weeks contain, so it is built
         after they load, not before. */
      computeChannelsWithData();
      applySections();
      return loadPeriods();
    }).then(function (list) {
      /* Read the hash BEFORE showView, which rewrites it. At this point
         `current` is still null, so letting it write first would strip the
         dates out of the address and then read the address back empty. */
      var want = periodFromHash();
      showView(start);
      var first = null;

      /* Dates in the hash win: the client got here from a link, a bookmark or
         a refresh, and those dates are the whole point of the address. Match
         a preset where one has the same span so it keeps its name, and
         otherwise rebuild it as a custom range rather than dropping the
         request on the floor. Dates we hold nothing for are ignored, which
         also covers a hash that was typed or truncated. */
      if (want) {
        for (var w = 0; w < list.length; w++) {
          if (list[w].start === want.start && list[w].end === want.end) { first = list[w]; break; }
        }
        if (!first && want.start <= want.end && daysIn(want.start, want.end).length) {
          first = rangePeriod("Custom", want.start, want.end);
        }
      }

      /* OPENS ON THE CURRENT MONTH. Rudy, 2026-12-23: the month is the unit
         the business is actually run in, so the portal should already be on
         it rather than on a thirty-day window that straddles two of them.

         Taken as the FIRST month in the list, which is the newest, rather
         than named anywhere: the list is built newest-first from the days we
         hold, so the day January's figures first arrive the default becomes
         January with nothing to change here.

         Falling back matters for a client we hold only a few days for - their
         newest month exists but "Last 30 days" may not, or the reverse. */
      if (!first) {
        for (var mi = 0; mi < list.length; mi++) {
          if (list[mi].group === "months") { first = list[mi]; break; }
        }
      }
      if (!first) {
        ["last_30d", "last_7d", "yesterday"].forEach(function (k) {
          if (first) return;
          for (var i = 0; i < list.length; i++) if (list[i].key === k) { first = list[i]; break; }
        });
      }
      return loadPeriod(first || list[0] || null);
    });
  });

  /* ---------------- onboarding extras (unchanged behaviour) ---------------- */
  qsa("[data-sample-dl]").forEach(function (a) {
    a.addEventListener("click", function (ev) {
      ev.preventDefault();
      alert("Sample document. Real per-client files attach in a later phase.");
    });
  });
  var drop = document.getElementById("pl-drop");
  var fileInput = document.getElementById("pl-fileinput");
  var uploaded = document.getElementById("pl-uploaded");
  function addFiles(files) {
    Array.prototype.forEach.call(files, function (f) {
      var li = document.createElement("li");
      var kb = f.size ? " · " + Math.max(1, Math.round(f.size / 1024)) + " KB" : "";
      li.innerHTML = '<span class="ok">✓</span> <span>' + esc(f.name) + kb +
        ' <span class="pl-dim">(queued — upload activates in a later phase)</span></span>';
      uploaded.appendChild(li);
    });
  }
  if (drop) {
    drop.addEventListener("click", function () { fileInput.click(); });
    fileInput.addEventListener("change", function () { addFiles(fileInput.files); });
    ["dragenter", "dragover"].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.add("drag"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      drop.addEventListener(ev, function (e) { e.preventDefault(); drop.classList.remove("drag"); });
    });
    drop.addEventListener("drop", function (e) { if (e.dataTransfer) addFiles(e.dataTransfer.files); });
  }
})();
