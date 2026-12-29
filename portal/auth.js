/* NewLife Client Portal — auth layer (Supabase, LIVE — no demo mode).
   Email/password sign-in, session guarding on every portal page, profile
   loading (per-client identity via public.profiles → public.clients),
   logout and password reset. The anon key in config.js is browser-safe by
   design; all real protection is Supabase Auth + Row-Level Security. */
(function () {
  "use strict";

  var cfg = window.PORTAL_CONFIG || {};
  var LIB = window.supabase; /* UMD global from the supabase-js CDN script */
  var configured = !!(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && LIB);

  /* ---- "Keep me signed in": persistent (localStorage) vs tab-only
     (sessionStorage). The preference is recorded at login time; this
     adapter reads from either store so an existing session is found on
     any portal page, and writes to whichever store the user chose. ---- */
  var REMEMBER_KEY = "pl-remember";
  function rememberOn() {
    try { return localStorage.getItem(REMEMBER_KEY) !== "0"; } catch (e) { return true; }
  }
  var dualStorage = {
    getItem: function (k) {
      var v = null;
      try { v = sessionStorage.getItem(k); } catch (e) {}
      if (v === null) { try { v = localStorage.getItem(k); } catch (e) {} }
      return v;
    },
    setItem: function (k, v) {
      try { (rememberOn() ? localStorage : sessionStorage).setItem(k, v); } catch (e) {}
    },
    removeItem: function (k) {
      try { sessionStorage.removeItem(k); } catch (e) {}
      try { localStorage.removeItem(k); } catch (e) {}
    }
  };

  var sb = configured
    ? LIB.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
        auth: {
          storage: dualStorage,
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true /* handles the password-recovery link hash */
        }
      })
    : null;

  function qs(id) { return document.getElementById(id); }
  function go(path) { window.location.href = path; }

  var NOT_CONFIGURED_MSG =
    "Sign-in is temporarily unavailable — the portal isn't connected to its " +
    "authentication service. Please email contact@newlifemarketing.ca.";

  /* ---- Show/hide on every password box ----------------------------------

     Typing a password you cannot see, into a form that answers a wrong one
     with "that email and password don't match", is a guessing game. Every
     password field on every portal page gets a Show button, including the
     two on the reset page, where a typo you cannot see becomes a password
     you cannot use.

     Built here rather than in the markup so there is one copy of it and a
     password box added later is covered without anyone remembering to. It
     degrades honestly: if this never runs, the fields are ordinary password
     inputs and sign-in still works.

     The button is type=button. A bare <button> inside a form submits it,
     which here would mean trying to sign in every time somebody looks at
     what they typed. */
  function addPasswordToggles() {
    var boxes = document.querySelectorAll('input[type="password"]');
    Array.prototype.forEach.call(boxes, function (input) {
      if (input.parentNode && input.parentNode.className === "pl-pw-wrap") return;

      var wrap = document.createElement("span");
      wrap.className = "pl-pw-wrap";
      input.parentNode.insertBefore(wrap, input);
      wrap.appendChild(input);

      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pl-pw-toggle";
      btn.textContent = "Show";
      /* The label says what the button DOES, not what the field is doing,
         which is what a screen reader user needs to hear before pressing. */
      btn.setAttribute("aria-label", "Show password");
      wrap.appendChild(btn);

      btn.addEventListener("click", function () {
        var hidden = input.type === "password";
        input.type = hidden ? "text" : "password";
        btn.textContent = hidden ? "Hide" : "Show";
        btn.setAttribute("aria-label", hidden ? "Hide password" : "Show password");
        /* Focus goes back to the box at the end of what is already typed,
           so looking at it does not cost you your place. */
        input.focus();
        var end = input.value.length;
        try { input.setSelectionRange(end, end); } catch (e) {}
      });
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", addPasswordToggles);
  } else {
    addPasswordToggles();
  }

  /* ================= LOGIN PAGE ================= */
  var loginForm = qs("pl-login-form");
  if (loginForm) {
    var errBox = qs("pl-login-error");
    function showErr(msg) {
      if (!errBox) { alert(msg); return; }
      errBox.textContent = msg;
      errBox.style.display = "block";
    }

    /* Already signed in? Straight to the dashboard. */
    if (sb) {
      sb.auth.getSession().then(function (res) {
        if (res.data && res.data.session) window.location.replace("/portal/dashboard/");
      });
    }

    loginForm.addEventListener("submit", function (e) {
      e.preventDefault();
      if (errBox) errBox.style.display = "none";
      if (!sb) { showErr(NOT_CONFIGURED_MSG); return; }

      /* Record the "Keep me signed in" choice BEFORE the token is stored,
         so the storage adapter writes it to the right place. */
      var remember = loginForm.querySelector("[name=remember]");
      try { localStorage.setItem(REMEMBER_KEY, (remember && remember.checked) ? "1" : "0"); } catch (err) {}

      var email = loginForm.querySelector("[name=email]").value.trim();
      var password = loginForm.querySelector("[name=password]").value;
      if (!email || !password) { showErr("Enter your email and password."); return; }
      var btn = loginForm.querySelector("button[type=submit]");
      btn.disabled = true; btn.textContent = "Signing in…";
      sb.auth.signInWithPassword({ email: email, password: password })
        .then(function (res) {
          if (res.error) {
            showErr(res.error.message === "Invalid login credentials"
              ? "That email and password don't match an account. Check both, or use “Forgot password?”."
              : res.error.message);
            btn.disabled = false; btn.textContent = "Sign In";
            return;
          }
          go("/portal/dashboard/");
        })
        .catch(function () {
          showErr("Couldn't reach the sign-in service. Check your connection and try again.");
          btn.disabled = false; btn.textContent = "Sign In";
        });
    });

    var forgot = qs("pl-forgot");
    if (forgot) forgot.addEventListener("click", function (e) {
      e.preventDefault();
      if (!sb) { showErr(NOT_CONFIGURED_MSG); return; }
      var email = (loginForm.querySelector("[name=email]").value || "").trim();
      if (!email) { showErr("Enter your email above first, then click “Forgot password?”."); return; }
      /* Only claim a link was sent if the request actually succeeded. This
         used to announce "a reset link is on its way" from an unconditional
         .then() with no error check and no .catch() — so when the Supabase
         project was paused (free tier sleeps after inactivity) nothing was
         sent and the page still said it was. That reads as a forgotten
         password when the real problem is that the backend is down.

         The success wording stays deliberately vague about whether the
         address has an account — that part is on purpose, so the form cannot
         be used to discover who has a login. */
      sb.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + "/portal/reset/" })
        .then(function (res) {
          if (res && res.error) {
            showErr("Couldn't send a reset link just now — " + res.error.message +
                    " If this keeps happening, email contact@newlifemarketing.ca.");
            return;
          }
          showErr("If that email has an account, a reset link is on its way.");
        })
        .catch(function () {
          showErr("Couldn't reach the sign-in service, so no reset link was sent. " +
                  "Check your connection and try again.");
        });
    });
  }

  /* ================= PORTAL PAGE GUARD =================
     Any page with #pl-app (dashboard + future report pages) requires a
     valid session. Content stays hidden (see the pl-guard style in the
     page <head>) until the session is confirmed; no session — or no
     Supabase config at all — bounces straight to the login page. */
  /* Persistent bar so an admin can never mistake a client's dashboard for
     their own — and always has one click back to the console. */
  function adminBanner(clientName) {
    if (document.getElementById("pl-admin-bar")) return;
    var bar = document.createElement("div");
    bar.id = "pl-admin-bar";
    bar.className = "pl-admin-bar";
    bar.innerHTML =
      '<span class="pl-admin-dot" aria-hidden="true"></span>' +
      '<span>Viewing as <strong></strong> \u2014 read-only admin view</span>' +
      '<a class="pl-admin-exit" href="/portal/admin/">Back to console</a>';
    bar.querySelector("strong").textContent = clientName || "client";
    document.body.appendChild(bar);
    document.body.classList.add("has-admin-bar");
  }

  var app = qs("pl-app");
  if (app) {
    if (!sb) {
      window.location.replace("/portal/");
    } else {
      sb.auth.getSession().then(function (res) {
        var session = res.data && res.data.session;
        if (!session) { window.location.replace("/portal/"); return; }

        /* Session confirmed — reveal the app. */
        document.documentElement.classList.add("pl-authed");

        /* Identity: start with the signed-in email, upgrade to the
           profile + client name from public.profiles once loaded. */
        var nameEl = qs("pl-clientname"), bizEl = qs("pl-clientbiz"), initEl = qs("pl-initials");
        function setInitials(src) {
          if (!initEl || !src) return;
          initEl.classList.remove("has-logo");
          initEl.textContent = src.split(/[\s@]+/).slice(0, 2).map(function (w) { return (w[0] || "").toUpperCase(); }).join("");
        }

        /* THE CLIENT'S OWN LOGO in the sidebar, in place of their initials.
           Rudy, 2026-12-23. The same files the admin console lists them with,
           from portal/logos.js, so there is one mapping rather than two.

           Keyed on clients.name, not on the display name: business_name is
           what the sidebar shows ("Sophia's Artisan Gardens"), while the list
           is keyed on the shorter name the clients table holds. Falls back to
           whatever initials setInitials already put there, so a client we hold
           no logo for loses nothing. */
        function setLogo(clientName, label) {
          if (!initEl || !window.PORTAL_LOGOS) return;
          var url = window.PORTAL_LOGOS.urlFor(clientName);
          if (!url) return;
          var img = new Image();
          img.alt = label || clientName || "";
          img.decoding = "async";
          /* Only swap the initials out once the file has actually loaded. A
             renamed or missing file then leaves the initials standing instead
             of an empty box. */
          img.onload = function () {
            initEl.textContent = "";
            initEl.classList.add("has-logo");
            initEl.appendChild(img);
            /* The row becomes a stack so the logo gets the sidebar's full
               width. Marked on the parent rather than matched with :has() so
               the rule needs nothing of the browser. */
            if (initEl.parentNode) initEl.parentNode.classList.add("with-logo");
          };
          img.src = url;
        }
        if (nameEl) nameEl.textContent = session.user.email || "Signed in";
        if (bizEl) bizEl.textContent = "";
        setInitials(session.user.email || "");

        /* The picker shown to somebody who holds more than one portal.
           Switching reloads the page with ?client=<id> rather than re-reading
           everything in place. That is the whole of it on purpose: every
           renderer, chart and cached period in portal.js is built around one
           client, and teaching each of them to swap underneath would be a far
           larger change than this is worth for the handful of people who have
           two. A reload cannot leave one panel showing the other client. */
        function buildClientSwitcher(mine, activeId) {
          var foot = document.querySelector(".pl-sidebar-foot");
          if (!foot || document.getElementById("pl-client-switch")) return;

          var sel = document.createElement("select");
          sel.id = "pl-client-switch";
          sel.className = "pl-input pl-client-switch";
          sel.setAttribute("aria-label", "Which business you are looking at");

          mine.slice().sort(function (a, b) {
            var an = (a.clients.business_name || a.clients.name || "");
            var bn = (b.clients.business_name || b.clients.name || "");
            return an.localeCompare(bn);
          }).forEach(function (row) {
            var o = document.createElement("option");
            o.value = row.client_id;
            o.textContent = row.clients.business_name || row.clients.name || "Unnamed";
            if (row.client_id === activeId) o.selected = true;
            sel.appendChild(o);
          });

          sel.addEventListener("change", function () {
            var u = new URL(window.location.href);
            u.searchParams.set("client", sel.value);
            /* The hash is a view name, which every client has, so keeping it
               means switching business leaves you on the same page. */
            window.location.href = u.toString();
          });

          foot.insertBefore(sel, foot.firstChild);
        }

        sb.from("profiles")
          .select("client_id, full_name, role, clients(name, business_name, sections, business_type)")
          .eq("id", session.user.id)
          .single()
          .then(function (r) {
            var p = r.data;
            var isAdmin = !!(p && p.role === "admin");

            /* Admin "view as": ?client=<uuid> renders that client's dashboard.
               This is NOT auth impersonation — no session is swapped and no
               elevated key is used. The admin stays themselves; RLS already
               lets an admin read every client's rows, so the ordinary
               dashboard simply reads a different client_id. A non-admin who
               types the same URL is ignored below, and would be stopped by RLS
               even if it weren't. */
            var asClient = null;
            var wanted = null;
            try {
              var qp = new URLSearchParams(window.location.search).get("client");
              if (qp && /^[0-9a-f-]{36}$/i.test(qp)) {
                /* Held back until the list of this person's own portals has
                   loaded. An admin may name any client; anybody else may only
                   name one of their own, and the check is below where that
                   list exists. */
                wanted = qp;
                if (isAdmin) asClient = qp;
              }
            } catch (e) {}

            /* Staff have no client of their own, so the client dashboard is an
               empty room for them — and it carries no link to the console.
               Signing in therefore dropped an admin on a blank page with no
               way through to the back office except typing the URL. Send them
               where they actually work, unless they deliberately asked to view
               a specific client. Guarded on the path so this never fires on
               the console itself, which uses this same session guard. */
            if (isAdmin && !asClient && /\/portal\/dashboard\/?$/.test(window.location.pathname)) {
              window.location.replace("/portal/admin/");
              return;
            }

            /* WHICH PORTALS THIS PERSON MAY SEE.
               profile_clients is the only record of that, because one person
               can hold several: Al Pereira runs Aaron's Sudbury and Aaron's
               Thunder Bay and signs in once. Reading profiles.client_id alone
               would have shown him exactly one of the two, with nothing on
               screen to say the other existed.

               Row security already limits this to his own rows, so no filter
               here is doing any protecting - the .eq is there to keep an
               admin, who can read every row, from pulling the whole table. */
            sb.from("profile_clients")
              .select("client_id, is_primary, clients(id, name, business_name, sections, business_type)")
              .eq("profile_id", session.user.id)
              .then(function (pcr) {
            var mine = (pcr && pcr.data ? pcr.data : [])
              .filter(function (row) { return row.clients; });
            var mineIds = mine.map(function (row) { return row.client_id; });

            /* A client admin may name one of their OWN portals in ?client=.
               Anything else is ignored rather than refused: the id may simply
               be stale, and dropping them on their main portal is kinder than
               an error page.

               asClient is deliberately left alone here. It is set only for a
               NewLife admin, and for them ?client= always means "view as",
               banner and all, even in the odd case of an admin who also holds
               a client row of their own. Clearing it when the id happened to
               be one of their own took the banner away and made staff look
               like the client - which is exactly what the banner is there to
               prevent. */
            var activeId = (wanted && mineIds.indexOf(wanted) !== -1) ? wanted
              : (p && p.client_id) ? p.client_id
              : (mineIds.length ? mineIds[0] : null);
            var activeRow = null;
            mine.forEach(function (row) {
              if (row.client_id === activeId) activeRow = row.clients;
            });

            function publish(clientRow) {
              /* The client this page is actually showing. Under "view as" that
                 is the row an admin asked for; otherwise it is the portal they
                 have switched to, falling back to the one joined onto the
                 profile so a person whose profile_clients row is missing still
                 sees something rather than an empty dashboard. */
              var ownRow = activeRow || (p && p.clients) || null;
              window.PORTAL_CTX = {
                sb: sb,
                session: session,
                profile: p || null,
                isAdmin: isAdmin,
                viewingAs: asClient ? (clientRow || { id: asClient }) : null,
                clientId: asClient ? asClient : (activeId || (p ? p.client_id : null)),
                client: asClient ? (clientRow || null) : ownRow,
                sections: asClient
                  ? ((clientRow && clientRow.sections) || [])
                  : ((ownRow && ownRow.sections) || []),
                /* Which of the two dashboards this client gets: "ecommerce"
                   leads on purchase value and ROAS, "service" on leads and
                   cost per lead. Defaulting to "service" matters - a client
                   whose row predates the column must not be shown a revenue
                   headline built from columns that are null for them. */
                businessType: (asClient
                  ? (clientRow && clientRow.business_type)
                  : (ownRow && ownRow.business_type)) || "service"
              };
              document.dispatchEvent(new CustomEvent("portal:ready", { detail: window.PORTAL_CTX }));

              var shown = asClient
                ? (clientRow ? (clientRow.business_name || clientRow.name) : "Unknown client")
                : (ownRow ? (ownRow.business_name || ownRow.name) : "");
              if (nameEl) nameEl.textContent = asClient
                ? shown
                : ((p && p.full_name) || session.user.email || "Signed in");
              if (bizEl) bizEl.textContent = asClient ? "Viewed by " + (p && p.full_name ? p.full_name : "admin") : shown;
              setInitials(shown || (p && p.full_name) || session.user.email || "");
              /* The client's name as the clients table holds it, which is what
                 the logo list is keyed on - under "view as" that is the client
                 being viewed, not the admin doing the viewing. */
              var logoName = asClient
                ? (clientRow && clientRow.name)
                : (ownRow && ownRow.name);
              setLogo(logoName, shown);
              if (asClient) adminBanner(shown);
            }

            if (asClient) {
              /* Pull the impersonated client's own row so sections and name are
                 theirs, not the admin's. */
              sb.from("clients").select("id, name, business_name, sections, business_type")
                .eq("id", asClient).single()
                .then(function (cr) { publish(cr.data || null); });
            } else {
              publish(null);
            }

            /* Only drawn for somebody who actually holds more than one. For
               everyone else there is nothing to choose between, and a picker
               with a single entry reads as a missing portal. */
            if (mine.length > 1) buildClientSwitcher(mine, activeId);
              });
          });
      });

      /* If the session dies while the page is open (expiry / signed out
         elsewhere), bounce to login. */
      sb.auth.onAuthStateChange(function (event) {
        if (event === "SIGNED_OUT") window.location.replace("/portal/");
      });
    }

    var logout = qs("pl-logout");
    if (logout) logout.addEventListener("click", function (e) {
      e.preventDefault();
      if (!sb) { window.location.replace("/portal/"); return; }
      sb.auth.signOut().then(function () { window.location.replace("/portal/"); });
    });
  }

  /* ================= PASSWORD RESET PAGE =================
     Reached from the Supabase recovery email; detectSessionInUrl picks up
     the recovery token from the URL when the page loads. */
  var resetForm = qs("pl-reset-form");
  if (resetForm) {
    var rErr = qs("pl-reset-msg");
    function rMsg(m) { if (rErr) { rErr.textContent = m; rErr.style.display = "block"; } }
    if (!sb) { rMsg(NOT_CONFIGURED_MSG); }
    resetForm.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!sb) { rMsg(NOT_CONFIGURED_MSG); return; }
      var pw = resetForm.querySelector("[name=password]").value;
      var pw2 = resetForm.querySelector("[name=confirm]").value;
      /* Six is Supabase's own floor and the lowest this can go; it will
         refuse anything shorter itself. Matches the admin console. */
      if (pw.length < 6) { rMsg("Use at least 6 characters."); return; }
      if (pw !== pw2) { rMsg("Passwords don't match."); return; }
      sb.auth.updateUser({ password: pw }).then(function (res) {
        if (res.error) {
          rMsg(res.error.message.indexOf("session") !== -1
            ? "This page only works from the reset link in your email. Request a new link from the sign-in page."
            : res.error.message);
          return;
        }
        rMsg("Password updated. Redirecting to sign in…");
        setTimeout(function () { window.location.replace("/portal/"); }, 1500);
      });
    });
  }
})();
