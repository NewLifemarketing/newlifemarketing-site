/* Google Ads hero visual: types a search, shows the ad, then the call it earns.
   Decorative only. The markup already shows a finished state, so with no JS or
   with reduced motion it simply stays still. */
(function () {
  "use strict";
  var root = document.querySelector("[data-sh-demo]");
  if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var q = root.querySelector(".sh-q"), ad = root.querySelector(".sh-ad"),
      text = root.querySelector(".sh-ad-text"), call = root.querySelector(".sh-call");
  var demos = [
    ["roofer near me", "Roof repairs and replacements. Free estimates. Call and talk to a real person today."],
    ["emergency plumber", "Burst pipe or blocked drain? Same-day service from a licensed local plumber."],
    ["furnace repair near me", "No heat? Book a repair visit online or call now. All makes and models serviced."]
  ];
  var n = 0, visible = true;
  function put(el, t) { el.querySelector("sh-t").setAttribute("data-t", t); } /* words are drawn by CSS, not page text */
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function ready() { while (!visible || document.hidden) await wait(400); }
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (e) { visible = e[0].isIntersecting; }).observe(root);
  }
  (async function loop() {
    for (;;) {
      await wait(4200);
      await ready();
      n = (n + 1) % demos.length;
      call.classList.add("out"); ad.classList.add("out");
      await wait(320);
      put(q, "");
      put(text, demos[n][1]);
      for (var i = 1; i <= demos[n][0].length; i++) {
        put(q, demos[n][0].slice(0, i));
        await wait(58);
      }
      await wait(300);
      ad.classList.remove("out");
      await wait(1000);
      call.classList.remove("out");
    }
  })();
})();
