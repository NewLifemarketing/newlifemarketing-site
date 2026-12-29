/* settings.js — the Settings view: your account, your password, and (for a
   client admin) the people on your portal.

   WHAT IS AND IS NOT ENFORCED HERE. Nothing on this page is a security
   control. Hiding the Users panel from a client user is tidiness, not
   protection: anyone can edit a page in their own browser. The real rules
   live in two places a browser cannot reach — row security on public.profiles
   and public.profile_clients, and the portal-users function, which reads the
   caller's role from their token and ignores whatever the body claims. If you
   change what this page offers, change those too, or you have changed
   nothing.

   Rudy's model, 2026-12-23: NewLife admins manage everyone; a client admin
   adds, renames and removes plain viewers on their own portal and may not
   touch another admin; a client user manages only themselves. */
(function () {
  "use strict";

  var FN = "/functions/v1/portal-users";
  var ctx = null;
  var opened = false;

  function qs(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function say(el, text, kind) {
    if (!el) return;
    el.textContent = text;
    el.className = "pl-set-msg" + (kind ? " " + kind : "");
    el.hidden = !text;
  }

  /* One place that talks to the function, so the token is attached the same
     way every time and a signed-out session cannot quietly send an
     unauthenticated request that reads as a server error. */
  function call(action, payload) {
    var token = ctx && ctx.session && ctx.session.access_token;
    if (!token) return Promise.reject(new Error("You are signed out. Sign in again."));
    var base = (window.PORTAL_CONFIG && window.PORTAL_CONFIG.SUPABASE_URL) || "";
    if (!base) return Promise.reject(new Error("The portal is not configured."));
    return fetch(base + FN, {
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

  /* ------------------------------------------------------------ your account */
  function fillAccount() {
    var p = ctx.profile || {};
    var nameEl = qs("pl-set-name");
    if (nameEl) nameEl.value = p.full_name || "";

    var em = qs("pl-set-email");
    if (em) em.textContent = (ctx.session && ctx.session.user && ctx.session.user.email) || "—";

    /* Said in plain words rather than printing the enum at a client. */
    var access = qs("pl-set-access");
    if (access) {
      var who = ctx.client && (ctx.client.business_name || ctx.client.name);
      access.textContent =
        p.role === "admin" ? "NewLife — every client"
        : p.role === "client_admin" ? (who || "Your portal") + " — you can add people"
        : (who || "Your portal") + " — viewing only";
    }
  }

  function wireAccount() {
    var save = qs("pl-set-name-save");
    var msg = qs("pl-set-acct-msg");
    if (!save) return;
    save.addEventListener("click", function () {
      var v = (qs("pl-set-name").value || "").trim();
      if (!v) { say(msg, "Your name cannot be empty.", "bad"); return; }
      save.disabled = true;
      /* Straight to the table: row security already limits this to your own
         row, and the grant is on the full_name COLUMN only, so there is
         nothing here for the function to protect. */
      ctx.sb.from("profiles").update({ full_name: v }).eq("id", ctx.session.user.id)
        .then(function (r) {
          save.disabled = false;
          if (r.error) { say(msg, r.error.message, "bad"); return; }
          if (ctx.profile) ctx.profile.full_name = v;
          say(msg, "Saved.", "ok");
        });
    });
  }

  /* --------------------------------------------------------------- password */
  function wirePassword() {
    var form = qs("pl-set-pw-form");
    var msg = qs("pl-set-pw-msg");
    if (!form) return;
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var a = qs("pl-set-pw1").value, b = qs("pl-set-pw2").value;
      /* Asked twice because a password you cannot see is a password you can
         mistype, and the next thing that happens is being locked out. */
      if (a !== b) { say(msg, "Those two do not match.", "bad"); return; }
      /* Supabase's own floor, and the lowest this can go. */
      if (a.length < 6) { say(msg, "Use at least 6 characters.", "bad"); return; }
      say(msg, "Changing…");
      ctx.sb.auth.updateUser({ password: a }).then(function (r) {
        if (r.error) { say(msg, r.error.message, "bad"); return; }
        qs("pl-set-pw1").value = ""; qs("pl-set-pw2").value = "";
        say(msg, "Password changed. It is in use from now on.", "ok");
      });
    });
  }

  /* ------------------------------------------------------------------ people */
  function canManage() {
    var r = ctx.profile && ctx.profile.role;
    /* An admin "viewing as" a client is inspecting that client's portal, not
       running it. Offering to add people from inside that view would create a
       user against whichever client happened to be on screen. */
    return (r === "client_admin" || r === "admin") && !ctx.viewingAs;
  }

  function renderUsers() {
    var host = qs("pl-set-user-list");
    if (!host) return;
    host.innerHTML = '<p class="pl-set-note">Loading…</p>';

    /* Row security decides what comes back: your own row, plus the people on
       the portals you administer. No client filter is needed here, and adding
       one from the browser would not make it safer. */
    ctx.sb.from("profiles")
      .select("id, full_name, role, profile_clients(client_id)")
      .order("full_name")
      .then(function (r) {
        if (r.error) { host.innerHTML = '<p class="pl-set-msg bad">' + esc(r.error.message) + "</p>"; return; }
        var rows = (r.data || []).filter(function (p) { return p.id !== ctx.session.user.id; });
        if (!rows.length) {
          host.innerHTML = '<p class="pl-set-note">Nobody else has access yet.</p>';
          return;
        }
        host.innerHTML =
          '<table class="pl-table pl-set-table"><tbody>' +
          rows.map(function (p) {
            var isViewer = p.role === "client_user";
            return '<tr>' +
              '<td class="nm">' + esc(p.full_name || "Unnamed") + "</td>" +
              '<td class="rl">' + (isViewer ? "Viewer" : p.role === "admin" ? "NewLife" : "Admin") + "</td>" +
              '<td class="ac">' +
                (isViewer
                  ? '<button class="pl-btn ghost sm" type="button" data-rename="' + esc(p.id) + '">Rename</button>' +
                    '<button class="pl-btn ghost sm danger" type="button" data-remove="' + esc(p.id) + '">Remove</button>'
                  /* Rudy, 2026-12-23: client admins cannot remove or demote
                     each other. Showing disabled buttons would only invite
                     the question, so there are none. */
                  : '<span class="pl-set-fixed">NewLife manages this one</span>') +
              "</td></tr>";
          }).join("") +
          "</tbody></table>";
      });
  }

  function wireUsers() {
    var panel = qs("pl-set-users");
    var addBtn = qs("pl-set-add");
    var form = qs("pl-set-add-form");
    var cancel = qs("pl-set-add-cancel");
    var msg = qs("pl-set-add-msg");
    if (!panel) return;

    if (addBtn) addBtn.addEventListener("click", function () {
      form.hidden = !form.hidden;
      say(msg, "");
      if (!form.hidden) qs("pl-set-add-name").focus();
    });
    if (cancel) cancel.addEventListener("click", function () { form.hidden = true; say(msg, ""); });

    if (form) form.addEventListener("submit", function (e) {
      e.preventDefault();
      var name = (qs("pl-set-add-name").value || "").trim();
      var email = (qs("pl-set-add-email").value || "").trim();
      say(msg, "Sending the invite…");
      /* client_id is sent because a NewLife admin may be acting for a client.
         A client admin's copy is IGNORED by the function, which uses their
         own portal instead — see portal-users/index.ts. */
      call("invite", { full_name: name, email: email, client_id: ctx.clientId })
        .then(function () {
          qs("pl-set-add-name").value = ""; qs("pl-set-add-email").value = "";
          form.hidden = true;
          say(msg, "");
          renderUsers();
        })
        .catch(function (err) { say(msg, err.message, "bad"); });
    });

    /* Delegated, because the rows are rebuilt after every change. */
    panel.addEventListener("click", function (e) {
      var rm = e.target.closest && e.target.closest("[data-remove]");
      var rn = e.target.closest && e.target.closest("[data-rename]");

      if (rm) {
        var id = rm.getAttribute("data-remove");
        var who = rm.closest("tr").querySelector(".nm").textContent;
        /* Removing a login cannot be undone — the account is deleted, not
           parked — so the name is in the question rather than "Are you
           sure?". */
        if (!window.confirm("Remove " + who + "? They lose access immediately and this cannot be undone.")) return;
        rm.disabled = true;
        call("remove", { profile_id: id })
          .then(renderUsers)
          .catch(function (err) { rm.disabled = false; window.alert(err.message); });
      }

      if (rn) {
        var rid = rn.getAttribute("data-rename");
        var cell = rn.closest("tr").querySelector(".nm");
        var next = window.prompt("Name", cell.textContent);
        if (next == null) return;
        next = next.trim();
        if (!next) return;
        call("rename", { profile_id: rid, full_name: next })
          .then(renderUsers)
          .catch(function (err) { window.alert(err.message); });
      }
    });
  }

  /* -------------------------------------------------------------------- open */
  function open() {
    if (!ctx) return;
    fillAccount();
    var panel = qs("pl-set-users");
    if (panel) panel.hidden = !canManage();
    if (canManage()) renderUsers();
  }

  function start(detail) {
    ctx = detail;
    if (opened) return;
    opened = true;
    wireAccount();
    wirePassword();
    wireUsers();
    if (document.querySelector('.pl-view[data-view="settings"].active')) open();
  }

  window.PORTAL_SETTINGS = { open: open };

  if (window.PORTAL_CTX) start(window.PORTAL_CTX);
  else document.addEventListener("portal:ready", function (e) { start(e.detail); });
})();
