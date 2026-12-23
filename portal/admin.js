/* admin.js — NewLife admin console.
   Loads only on /portal/admin/. Everything here runs as the signed-in admin
   under normal RLS: there is no service-role key in the browser and no session
   impersonation. An admin can read every client because the policies say so,
   and can write because the admin-console migration granted the privileges
   those policies were always waiting on. A non-admin who loads this page sees
   the refusal below and, even if they bypassed it, would read nothing. */
(function () {
  "use strict";

  var host = document.getElementById("pl-client-list");
  if (!host) return;                       /* not the admin page */

  var PLATFORMS = [
    { key: "meta",       label: "Meta Ads" },
    { key: "google_ads", label: "Google Ads" },
    { key: "gbp",        label: "Google Business Profile" },
    { key: "seo",        label: "Search Engine Optimization" },
    { key: "organic",    label: "Social Media Analytics" },
    { key: "website",    label: "Website Analytics" }
  ];
  var PLATFORM_LABEL = {};
  PLATFORMS.forEach(function (p) { PLATFORM_LABEL[p.key] = p.label; });

  var ctx = null, clients = [], editing = null;

  /* One full reporting cycle. Reports are dropped every two weeks. */
  var STALE_DAYS = 14;

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function qsa(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function fmtDate(d) {
    if (!d) return "—";
    var t = new Date(d + (String(d).length === 10 ? "T00:00:00" : ""));
    return isNaN(t) ? "—" : t.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  }
  /* Monthly value is mirrored from HQ purely to order this list. It is staff-
     only - the RPC refuses anyone who is not an admin - and never reaches a
     client's dashboard. */
  function money(v) {
    var n = Number(v);
    if (!isFinite(n) || v === null || v === undefined) return "";
    return "$" + Math.round(n).toLocaleString("en-CA") + "/mo";
  }

  function daysSince(d) {
    if (!d) return null;
    var t = new Date(d);
    if (isNaN(t)) return null;
    return Math.floor((Date.now() - t.getTime()) / 86400000);
  }

  function notAdmin(msg) {
    host.innerHTML = '<p class="pl-muted" style="margin:0">' + esc(msg) + "</p>";
    qsa(".pl-view").forEach(function (v) {
      if (v.getAttribute("data-av") !== "clients") v.innerHTML = "";
    });
  }

  /* ---------------- view switching ---------------- */
  var TITLES = { clients: "Clients", rollup: "Roll-up", health: "Data health", accounts: "Accounts" };
  qsa(".pl-nav-item[data-av]").forEach(function (b) {
    b.addEventListener("click", function () {
      var v = b.getAttribute("data-av");
      qsa(".pl-nav-item[data-av]").forEach(function (x) { x.classList.toggle("active", x === b); });
      qsa(".pl-view[data-av]").forEach(function (s) { s.classList.toggle("active", s.getAttribute("data-av") === v); });
      document.getElementById("pl-admin-title").textContent = TITLES[v] || "Console";
      /* The subtitle counts clients and report rows, which says nothing about
         a page listing people and reads as though it does. Hide it there and
         put it back on the way out. */
      var sub = document.getElementById("pl-admin-sub");
      if (sub) sub.hidden = (v === "accounts");
      /* Loaded on open rather than with the console, so a page that is only
         ever used to look at reports does not fetch the staff list. */
      if (v === "accounts") renderAccounts();
      document.querySelector(".pl-app").classList.remove("nav-open");
      window.scrollTo(0, 0);
    });
  });
  qsa("[data-open-nav]").forEach(function (b) {
    b.addEventListener("click", function () { document.querySelector(".pl-app").classList.add("nav-open"); });
  });
  qsa("[data-close-nav]").forEach(function (b) {
    b.addEventListener("click", function () { document.querySelector(".pl-app").classList.remove("nav-open"); });
  });

  /* Client logos live in portal/logos.js, shared with the client dashboard
     so one list serves both and neither can drift. */
  var LOGOS = window.PORTAL_LOGOS;

  function logoHtml(c) {
    var label = c.business_name || c.name || "";
    var url = LOGOS.urlFor(c.name);
    var mono = LOGOS.monogram(label);
    if (!url) {
      return '<div class="pl-crow-logo is-mono" aria-hidden="true">' + esc(mono) + "</div>";
    }
    /* onerror, not a bare img: a renamed or deleted file would otherwise
       leave a broken-image icon sitting in the list. */
    return '<div class="pl-crow-logo">' +
             '<img src="' + esc(url) + '" alt="' + esc(label) + '" ' +
             'loading="lazy" decoding="async" ' +
             'onerror="this.parentNode.className=\'pl-crow-logo is-mono\';' +
             'this.parentNode.textContent=\'' + esc(mono) + '\';">' +
           "</div>";
  }

  /* ---------------- render: client list ---------------- */
  function renderClients() {
    document.getElementById("pl-client-count").textContent =
      clients.length + (clients.length === 1 ? " client" : " clients");
    document.getElementById("pl-admin-sub").textContent =
      clients.length + " clients · " +
      clients.reduce(function (a, c) { return a + (c.rows_total || 0); }, 0) + " report rows · highest value first";

    if (!clients.length) {
      host.innerHTML = '<p class="pl-muted" style="margin:0">No clients yet.</p>';
      return;
    }
    host.innerHTML = clients.map(function (c) {
      var chans = (c.sections || []).map(function (s) {
        var has = (c.platforms || []).indexOf(s) !== -1;
        return '<span class="pl-tag' + (has ? " on" : "") + '" title="' +
               (has ? "Has data" : "Enabled but no data loaded") + '">' +
               esc(PLATFORM_LABEL[s] || s) + "</span>";
      }).join("");
      var stale = daysSince(c.last_refresh);
      /* Reporting is two-weekly, so 14 days is one full cycle. Anything past
         that means a cycle was missed. (Was 21 — correct when reports were
         monthly.) */
      var freshness = c.last_refresh
        ? (stale > STALE_DAYS
            ? '<span class="pl-stale">' + stale + " days since last load</span>"
            : '<span class="pl-fresh">Updated ' + fmtDate(c.last_refresh) + '</span>')
        : '<span class="pl-stale">No data loaded</span>';
      return '' +
        '<div class="pl-crow">' +
          logoHtml(c) +
          '<div class="pl-crow-main">' +
            '<div class="pl-crow-name">' + esc(c.business_name || c.name) +
              (c.monthly_value ? ' <span class="pl-mrr">' + esc(money(c.monthly_value)) + "</span>" : "") +
            "</div>" +
            '<div class="pl-crow-meta">' +
              (c.periods || 0) + (c.periods === 1 ? " period" : " periods") + " · " +
              (c.rows_total || 0) + " rows · " +
              (c.users || 0) + (c.users === 1 ? " login" : " logins") + " · " +
              "latest " + fmtDate(c.latest_start) + " – " + fmtDate(c.latest_end) +
            "</div>" +
            '<div class="pl-crow-tags">' + (chans || '<span class="pl-tag">No channels enabled</span>') + "</div>" +
          "</div>" +
          '<div class="pl-crow-side">' + freshness +
            '<div class="pl-crow-btns">' +
              '<a class="pl-btn sm" href="/portal/dashboard/?client=' + encodeURIComponent(c.client_id) + '">View as client →</a>' +
              '<button class="pl-btn ghost sm" type="button" data-people="' + esc(c.client_id) + '">People</button>' +
              '<button class="pl-btn ghost sm" type="button" data-edit="' + esc(c.client_id) + '">Edit</button>' +
            "</div>" +
          "</div>" +
        "</div>";
    }).join("");

    qsa("[data-edit]").forEach(function (b) {
      b.addEventListener("click", function () { openEdit(b.getAttribute("data-edit")); });
    });
    qsa("[data-people]").forEach(function (b) {
      b.addEventListener("click", function () { openPeople(b.getAttribute("data-people")); });
    });
  }

  /* ---------------- render: roll-up ---------------- */
  function renderRollup() {
    var withData = clients.filter(function (c) { return c.rows_total > 0; });
    var kpis = [
      { label: "Clients", value: String(clients.length) },
      { label: "Live with data", value: String(withData.length) },
      { label: "Report rows", value: String(clients.reduce(function (a, c) { return a + (c.rows_total || 0); }, 0)) },
      { label: "Client logins", value: String(clients.reduce(function (a, c) { return a + (c.users || 0); }, 0)) }
    ];
    document.getElementById("pl-rollup-kpis").innerHTML = kpis.map(function (k) {
      return '<div class="pl-kpi"><div class="k-label">' + esc(k.label) + '</div>' +
             '<div class="k-value">' + esc(k.value) + "</div></div>";
    }).join("");

    var rows = clients.map(function (c) {
      return '<tr><td>' + esc(c.business_name || c.name) + "</td>" +
        "<td>" + fmtDate(c.latest_start) + " – " + fmtDate(c.latest_end) + "</td>" +
        '<td class="num">' + (c.periods || 0) + "</td>" +
        '<td class="num">' + (c.rows_total || 0) + "</td>" +
        "<td>" + ((c.platforms || []).map(function (p) { return PLATFORM_LABEL[p] || p; }).join(", ") || "—") + "</td>" +
        '<td class="num hot">' + fmtDate(c.last_refresh) + "</td></tr>";
    }).join("");
    document.getElementById("pl-rollup-table").innerHTML =
      '<div class="pl-table-scroll"><table class="pl-table"><thead><tr>' +
      "<th>Client</th><th>Latest period</th><th class='num'>Periods</th>" +
      "<th class='num'>Rows</th><th>Channels with data</th><th class='num'>Last load</th>" +
      "</tr></thead><tbody>" + rows + "</tbody></table></div>";
  }

  /* ---------------- render: data health ---------------- */
  function renderHealth() {
    var issues = [];
    clients.forEach(function (c) {
      var nm = c.business_name || c.name;
      if (!c.users) issues.push([nm, "No login exists yet — this client cannot sign in."]);
      if (!c.rows_total) issues.push([nm, "No report data loaded — they would see empty channel pages."]);
      if (!(c.sections || []).length) issues.push([nm, "No channels enabled — their sidebar would be empty."]);
      (c.sections || []).forEach(function (s) {
        if ((c.platforms || []).indexOf(s) === -1 && c.rows_total)
          issues.push([nm, (PLATFORM_LABEL[s] || s) + " is switched on but has no data loaded."]);
      });
      (c.platforms || []).forEach(function (p) {
        if ((c.sections || []).indexOf(p) === -1)
          issues.push([nm, (PLATFORM_LABEL[p] || p) + " has data loaded but is hidden from the client."]);
      });
      var d = daysSince(c.last_refresh);
      if (d !== null && d > STALE_DAYS) issues.push([nm, "Last load was " + d + " days ago — reports are due every two weeks."]);
    });
    var el = document.getElementById("pl-health");
    if (!issues.length) {
      el.innerHTML = '<p class="pl-muted" style="margin:0">Nothing to flag. Every client has a login, enabled channels and current data.</p>';
      return;
    }
    el.innerHTML = '<div class="pl-table-scroll"><table class="pl-table"><thead><tr>' +
      "<th>Client</th><th>What a client would see</th></tr></thead><tbody>" +
      issues.map(function (i) {
        return "<tr><td>" + esc(i[0]) + '</td><td class="pl-warn">' + esc(i[1]) + "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }

  /* ---------------- edit client ---------------- */
  var modal = document.getElementById("pl-edit");
  var form = document.getElementById("pl-edit-form");
  var msg = document.getElementById("pl-edit-msg");

  function closeEdit() { modal.hidden = true; editing = null; msg.style.display = "none"; }
  qsa("[data-edit-close]").forEach(function (b) { b.addEventListener("click", closeEdit); });
  modal.addEventListener("click", function (e) { if (e.target === modal) closeEdit(); });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape" && !modal.hidden) closeEdit(); });

  /* ================= WHO CAN SIGN IN =================
     The only place a client admin account can be created. The client settings
     page lets a client admin invite viewers onto their own portal; nothing
     else in the portal creates a login at all, so without this the thirteen
     client admins could not exist and the portal would have no users.

     Nothing here is a security control. The page sends role and client, and
     portal-users accepts them ONLY because the caller's token says NewLife;
     the same request from a client admin is pinned to their own portal and to
     the lowest role, whatever the body asks for. */
  var peopleFor = null;        /* client_id, or null for NewLife's own staff */

  function peopleCall(action, payload) {
    var token = ctx && ctx.session && ctx.session.access_token;
    var base = (window.PORTAL_CONFIG && window.PORTAL_CONFIG.SUPABASE_URL) || "";
    if (!token || !base) return Promise.reject(new Error("You are signed out. Sign in again."));
    return fetch(base + "/functions/v1/portal-users", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify(Object.assign({ action: action }, payload || {}))
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || ("Request failed (" + r.status + ")"));
        return j;
      });
    });
  }

  function roleLabel(r) {
    return r === "admin" ? "NewLife" : r === "client_admin" ? "Client admin" : "Viewer";
  }

  function renderPeople() {
    var host = document.getElementById("pl-people-list");
    if (!host) return;
    host.innerHTML = '<p class="pl-muted" style="margin:0 0 1rem">Loading\u2026</p>';

    var q = ctx.sb.from("profiles").select("id, full_name, role, profile_clients(client_id)");
    q.then(function (r) {
      if (r.error) {
        host.innerHTML = '<p class="pl-stale" style="margin:0 0 1rem">' + esc(r.error.message) + "</p>";
        return;
      }
      var rows = (r.data || []).filter(function (p) {
        var ids = (p.profile_clients || []).map(function (x) { return x.client_id; });
        /* NewLife staff are the people with no client at all, which is why
           the team list cannot simply be "role = admin": an admin who also
           holds a client row would then appear in two places. */
        return peopleFor ? ids.indexOf(peopleFor) !== -1 : (p.role === "admin" && !ids.length);
      });

      if (!rows.length) {
        host.innerHTML = '<p class="pl-muted" style="margin:0 0 1rem">' +
          (peopleFor ? "Nobody can sign in to this client yet." : "No NewLife accounts yet.") + "</p>";
        return;
      }
      host.innerHTML = '<div class="pl-people-rows">' + rows.map(function (p) {
        var isSelf = ctx.session && p.id === ctx.session.user.id;
        return '<div class="pl-people-row">' +
          '<span class="nm">' + esc(p.full_name || "Unnamed") + "</span>" +
          '<span class="rl">' + roleLabel(p.role) + "</span>" +
          '<span class="ac">' +
            (isSelf
              ? '<span class="pl-dim" style="font-size:0.8rem">that is you</span>'
              : '<button class="pl-btn ghost sm" type="button" data-prename="' + esc(p.id) + '">Rename</button>' +
                '<button class="pl-btn ghost sm" type="button" data-prem="' + esc(p.id) + '">Remove</button>') +
          "</span></div>";
      }).join("") + "</div>";
    });
  }

  function openPeople(id) {
    peopleFor = id || null;
    var c = id ? clients.filter(function (x) { return x.client_id === id; })[0] : null;
    document.getElementById("pl-people-title").textContent = c
      ? "Who can sign in to " + (c.business_name || c.name)
      : "NewLife team";
    /* Staff see every client, so there is no client to choose and no role to
       pick: the only account this makes is a NewLife one. */
    document.getElementById("pl-people-rolewrap").hidden = !id;
    var pf = document.getElementById("pl-people-form");
    pf.reset();
    document.getElementById("pl-people-msg").style.display = "none";
    document.getElementById("pl-people-send").textContent = id ? "Send invite" : "Invite to NewLife";
    renderPeople();
    document.getElementById("pl-people").hidden = false;
  }

  function peopleMsg(text, bad) {
    var m = document.getElementById("pl-people-msg");
    if (!m) return;
    m.textContent = text;
    m.className = bad ? "full pl-stale" : "full pl-fresh";
    m.style.display = text ? "block" : "none";
  }

  document.addEventListener("click", function (e) {
    var t = e.target;
    if (t.closest && t.closest("[data-people-close]")) {
      document.getElementById("pl-people").hidden = true;
      return;
    }
    var teamBtn = t.closest && t.closest("#pl-team-btn");
    if (teamBtn) { openPeople(null); return; }

    var rem = t.closest && t.closest("[data-prem]");
    if (rem) {
      /* Remove appears in two places now: the People modal, where the row is
         a div, and the Accounts table, where it is a tr. Reading the name
         from one shape threw on the other, so ask the row what it is and
         refresh whichever list is actually on screen. */
      var modalRow = rem.closest(".pl-people-row");
      var tableRow = rem.closest("tr");
      var who = modalRow
        ? modalRow.querySelector(".nm").textContent
        : (tableRow ? tableRow.cells[0].textContent.replace(/\s*\(you\)\s*$/, "").trim() : "this account");

      /* The account is deleted, not parked, so the name goes in the question
         rather than a bare "Are you sure?". */
      if (!window.confirm("Remove " + who + "? They lose access immediately and this cannot be undone.")) return;
      rem.disabled = true;
      peopleCall("remove", { profile_id: rem.getAttribute("data-prem") })
        .then(function () {
          if (modalRow) { peopleMsg(who + " removed."); renderPeople(); }
          else { renderAccounts(); load(); }
        })
        .catch(function (err) {
          rem.disabled = false;
          if (modalRow) peopleMsg(err.message, true); else window.alert(err.message);
        });
      return;
    }
    var ren = t.closest && t.closest("[data-prename]");
    if (ren) {
      var cell = ren.closest(".pl-people-row").querySelector(".nm");
      var next = window.prompt("Name", cell.textContent);
      if (next == null || !next.trim()) return;
      peopleCall("rename", { profile_id: ren.getAttribute("data-prename"), full_name: next.trim() })
        .then(function () { peopleMsg("Renamed."); renderPeople(); })
        .catch(function (err) { peopleMsg(err.message, true); });
    }
  });

  var peopleForm = document.getElementById("pl-people-form");
  if (peopleForm) peopleForm.addEventListener("submit", function () {
    var btn = document.getElementById("pl-people-send");
    var name = (peopleForm.full_name.value || "").trim();
    var email = (peopleForm.email.value || "").trim();
    if (!name || !email) { peopleMsg("Both a name and an email, please.", true); return; }

    var role = peopleFor ? document.getElementById("pl-people-role").value : "admin";
    var label = btn.textContent;
    btn.disabled = true; btn.textContent = "Sending\u2026";
    peopleCall("invite", { full_name: name, email: email, role: role, client_id: peopleFor })
      .then(function () {
        btn.disabled = false; btn.textContent = label;
        peopleForm.reset();
        peopleMsg(name + " has been emailed a link to set their own password.");
        renderPeople();
        /* The client list shows a login count, and it is now wrong. */
        load();
      })
      .catch(function (err) {
        btn.disabled = false; btn.textContent = label;
        peopleMsg(err.message, true);
      });
  });

  /* ================= ACCOUNTS =================
     Every login in one table. There is no password column and there cannot
     be one: auth.users holds bcrypt hashes, which are one-way, so there is
     no stored password for any screen to show.

     The email does not come from profiles, which has no email column, nor
     from auth.users, which the browser cannot read - that table also holds
     the hashes and the recovery tokens. It comes from admin_accounts(), a
     security-definer function that returns five named columns and refuses
     anybody who is not an admin. */
  var accounts = [];

  function clientsLabel(list) {
    if (!list || !list.length) return '<span class="pl-dim">every client</span>';
    return list.map(function (c) { return '<span class="pl-tag">' + esc(c.name) + "</span>"; }).join(" ");
  }

  function renderAccounts() {
    var host = document.getElementById("pl-acct-table");
    var count = document.getElementById("pl-acct-count");
    if (!host) return;
    host.innerHTML = '<p class="pl-muted" style="margin:0">Loading\u2026</p>';

    ctx.sb.rpc("admin_accounts").then(function (r) {
      if (r.error) {
        host.innerHTML = '<p class="pl-stale" style="margin:0">' + esc(r.error.message) + "</p>";
        return;
      }
      accounts = r.data || [];
      if (count) count.textContent = accounts.length + (accounts.length === 1 ? " account" : " accounts");

      host.innerHTML =
        '<table class="pl-table pl-acct"><thead><tr>' +
          "<th>Name</th><th>Email</th><th>Role</th><th>Can see</th><th></th>" +
        "</tr></thead><tbody>" +
        accounts.map(function (a) {
          var isSelf = ctx.session && a.id === ctx.session.user.id;
          return "<tr>" +
            "<td>" + esc(a.full_name || "Unnamed") + (isSelf ? ' <span class="pl-dim">(you)</span>' : "") + "</td>" +
            '<td class="em">' + esc(a.email) + "</td>" +
            "<td>" + roleLabel(a.role) + "</td>" +
            '<td class="cs">' + clientsLabel(a.clients) + "</td>" +
            '<td class="ac">' +
              '<button class="pl-btn ghost sm" type="button" data-setpw="' + esc(a.id) + '">Set password</button>' +
              '<button class="pl-btn ghost sm" type="button" data-sendlink="' + esc(a.email) + '">Send link</button>' +
              /* No Remove on your own row. It would work - NewLife is allowed
                 to delete a NewLife account, since stale admins have to be
                 removable - and it would delete the account you are using. */
              (isSelf ? "" :
                '<button class="pl-btn ghost sm danger" type="button" data-prem="' + esc(a.id) + '">Remove</button>') +
            "</td></tr>";
        }).join("") +
        "</tbody></table>";
    });
  }

  /* ---- set password ---- */
  var pwFor = null;

  document.addEventListener("click", function (e) {
    var t = e.target;

    var setpw = t.closest && t.closest("[data-setpw]");
    if (setpw) {
      pwFor = setpw.getAttribute("data-setpw");
      var who = accounts.filter(function (a) { return a.id === pwFor; })[0];
      document.getElementById("pl-pw-title").textContent =
        "Set a password for " + ((who && who.full_name) || "this account");
      document.getElementById("pl-pw-form").reset();
      document.getElementById("pl-pw-msg").style.display = "none";
      document.getElementById("pl-pw").hidden = false;
      document.getElementById("pl-pw-new").focus();
      return;
    }
    if (t.closest && t.closest("[data-pw-close]")) {
      /* Cleared rather than left in the field: the console is often open on a
         screen somebody else can see. */
      document.getElementById("pl-pw-form").reset();
      document.getElementById("pl-pw").hidden = true;
      return;
    }

    var link = t.closest && t.closest("[data-sendlink]");
    if (link) {
      var addr = link.getAttribute("data-sendlink");
      if (!window.confirm("Email " + addr + " a link to set a new password?")) return;
      link.disabled = true;
      peopleCall("reset", { email: addr })
        .then(function (res) { link.disabled = false; window.alert(res.note || "Sent."); })
        .catch(function (err) { link.disabled = false; window.alert(err.message); });
    }
  });

  var pwForm = document.getElementById("pl-pw-form");
  if (pwForm) pwForm.addEventListener("submit", function () {
    var msg = document.getElementById("pl-pw-msg");
    var btn = document.getElementById("pl-pw-save");
    var value = document.getElementById("pl-pw-new").value;
    /* Six is Supabase's own floor, not a rule of ours - the auth service
       refuses anything shorter whatever this page does. */
    if (value.length < 6) {
      msg.textContent = "Supabase will not accept fewer than 6 characters.";
      msg.className = "full pl-stale"; msg.style.display = "block";
      return;
    }
    btn.disabled = true; btn.textContent = "Setting\u2026";
    peopleCall("set_password", { profile_id: pwFor, password: value })
      .then(function (res) {
        btn.disabled = false; btn.textContent = "Set password";
        pwForm.reset();
        document.getElementById("pl-pw").hidden = true;
        window.alert(res.note || "Done.");
      })
      .catch(function (err) {
        btn.disabled = false; btn.textContent = "Set password";
        msg.textContent = err.message;
        msg.className = "full pl-stale"; msg.style.display = "block";
      });
  });

  function openEdit(id) {
    var c = clients.filter(function (x) { return x.client_id === id; })[0];
    if (!c) return;
    editing = c;
    document.getElementById("pl-edit-title").textContent = "Edit " + (c.business_name || c.name);
    form.name.value = c.name || "";
    form.business_name.value = c.business_name || "";
    document.getElementById("pl-edit-sections").innerHTML = PLATFORMS.map(function (p) {
      var on = (c.sections || []).indexOf(p.key) !== -1;
      var hasData = (c.platforms || []).indexOf(p.key) !== -1;
      return '<label class="pl-check"><input type="checkbox" value="' + p.key + '"' +
        (on ? " checked" : "") + "> <span>" + esc(p.label) + "</span>" +
        (hasData ? '<span class="pl-tag on">has data</span>' : "") + "</label>";
    }).join("");
    msg.style.display = "none";
    modal.hidden = false;
  }

  form.addEventListener("submit", function () {
    if (!editing || !ctx) return;
    var btn = document.getElementById("pl-edit-save");
    var sections = qsa("#pl-edit-sections input:checked").map(function (i) { return i.value; });
    btn.disabled = true; btn.textContent = "Saving…";
    ctx.sb.from("clients").update({
      name: form.name.value.trim(),
      business_name: form.business_name.value.trim() || null,
      sections: sections
    }).eq("id", editing.client_id).then(function (r) {
      btn.disabled = false; btn.textContent = "Save changes";
      if (r.error) {
        msg.className = "pl-warn";
        msg.textContent = "Could not save: " + r.error.message +
          " — if this says permission denied, the admin-console migration has not been run yet.";
        msg.style.display = "block";
        return;
      }
      closeEdit();
      load();
    });
  });


  /* ---------------- load ---------------- */
  function load() {
    ctx.sb.rpc("admin_client_overview").then(function (r) {
      if (r.error) {
        notAdmin("Could not load clients: " + r.error.message +
                 " — if this function is missing, run the admin-console migration.");
        return;
      }
      clients = r.data || [];
      if (!clients.length && !ctx.isAdmin) {
        notAdmin("This console is for NewLife staff. Your account is not an admin.");
        return;
      }
      /* initWeekly() used to stand here. It filled in the weekly video and
         PDF upload panel, and that whole panel went when Rudy had video
         reporting removed - but the call was left behind, so the admin
         console threw "initWeekly is not defined" on every single load.
         Nothing ran after it, which is why the symptom was invisible. */
      renderClients(); renderRollup(); renderHealth();
    });
  }

  document.addEventListener("portal:ready", function (e) {
    ctx = e.detail;
    if (!ctx || !ctx.sb) { notAdmin("Not signed in."); return; }
    if (!ctx.isAdmin) {
      notAdmin("This console is for NewLife staff. Your account is not an admin, so there is nothing to show here.");
      document.getElementById("pl-admin-sub").textContent = "";
      return;
    }
    load();
  });
})();
