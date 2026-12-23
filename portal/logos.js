/* CLIENT LOGOS, in one place.

   The site already carries every client's logo in assets/logos/wall, put
   there for the logo wall on the marketing pages, so the portal serves the
   same files from the same origin: no upload panel, no storage bucket, no
   third-party favicon service, and no second copy to keep in step.

   This file exists because TWO pages need the mapping - the admin console
   lists every client, and a signed-in client sees their own logo in the
   sidebar. A copy in each would be a copy to forget when a client is added.

   Keyed on clients.name, which is what the console already shows and reads
   as English where the ids are opaque. Both Aaron's share one logo: it is
   one brand in two cities. */
(function () {
  "use strict";

  var FILES = {
    "a&r design":          "ar-design-build.png",
    "aaron's sudbury":     "aarons-furniture.png",
    "aaron's thunder bay": "aarons-furniture.png",
    "barrie insulation":   "barrie-insulation-systems.png",
    "chicken on the run":  "chicken-on-the-run.png",
    "dmt building":        "dmt-building-group.png",
    "elite cards toronto": "elite-cards-toronto.png",
    "raw gourmet":         "raw-gourmet.png",
    "samantha joeo":       "samantha-joe-fitness.png",
    "sophia's garden":     "sophias-garden-artisan.png",
    "yr firearms":         "yr-firearms.png"
  };

  /* The URL of a client's logo, or null when we hold none - a new client, or
     one whose name has been edited since this list was written. Callers fall
     back to initials rather than leaving a hole. */
  function urlFor(name) {
    var f = FILES[String(name || "").trim().toLowerCase()];
    return f ? "/assets/logos/wall/" + f : null;
  }

  /* Initials for a client we hold no logo for: two letters from two words,
     otherwise the first two of the one word. */
  function monogram(name) {
    var parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
    if (parts.length > 1) return (parts[0][0] + parts[1][0]).toUpperCase();
    return String(parts[0] || "?").slice(0, 2).toUpperCase();
  }

  window.PORTAL_LOGOS = { urlFor: urlFor, monogram: monogram };
})();
