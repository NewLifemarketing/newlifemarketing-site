/* LinkedIn Ads hero visual: one advertiser, shown to three different people at a
   company, each with their own message. Decorative only. With no JS or with
   reduced motion the first one stays on screen. */
(function () {
  "use strict";
  var root = document.querySelector("[data-sh-feed]");
  if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var who = root.querySelector(".sh-q"), card = root.querySelector(".sh-feed"),
      text = root.querySelector(".sh-feed-text"), img = root.querySelector(".sh-feed-img");
  var ads = [
    ["Business Owner", "You already know which companies you want to win. We get you in front of them.", "dock"],
    ["Operations Lead", "See how it works before you ever book a call. Real people, real work, on video.", "studio"],
    ["Finance Director", "Know what every qualified lead costs you, right down to the closed deal.", "edit"]
  ];
  var n = 0, visible = true;
  function put(el, t) { el.querySelector("sh-t").setAttribute("data-t", t); } /* words are drawn by CSS, not page text */
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function load(src) { return new Promise(function (r) { var i = new Image(); i.onload = i.onerror = r; i.src = src; }); }
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (e) { visible = e[e.length - 1].isIntersecting; }).observe(root);
  }
  (async function loop() {
    for (;;) {
      await wait(4200);
      while (!visible || document.hidden) await wait(400);
      n = (n + 1) % ads.length;
      var src = "/assets/ads/hero/linkedin-" + ads[n][2] + ".jpg?v=3";
      await load(src);
      card.classList.add("out");
      await wait(320);
      put(text, ads[n][1]); img.src = src;
      for (var i = 1; i <= ads[n][0].length; i++) { put(who, ads[n][0].slice(0, i)); await wait(45); }
      await wait(200);
      card.classList.remove("out");
    }
  })();
})();
