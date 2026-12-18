/* LinkedIn Ads hero visual: three B2B advertisers, each shown to the person it is
   meant for. Decorative only. With no JS or with reduced motion the first one stays
   on screen. Words are drawn by CSS from data-t, so they are not page text. */
(function () {
  "use strict";
  var root = document.querySelector("[data-sh-feed]");
  if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var who = root.querySelector(".sh-q"), card = root.querySelector(".sh-feed"),
      text = root.querySelector(".sh-feed-text"), img = root.querySelector(".sh-feed-img"),
      name = root.querySelector(".sh-feed-top b"), logo = root.querySelector(".sh-ava img"),
      url = root.querySelector(".sh-url");
  /* shown to, ad text, picture and logo, advertiser, website */
  var ads = [
    ["Retail Buyer", "Made and tested in Thunder Bay. Licensed retailers can see our full range in the portal.", "sophias", "Sophia\u2019s Garden Artisan", "sophiasartisan.ca"],
    ["Business Owner", "You already know which companies you want to win. We get you in front of them.", "office", "NewLife Marketing", "newlifemarketing.ca"],
    ["Restaurant Owner", "Fresh, Canadian-sourced meat delivered to your kitchen by a Barrie family butcher.", "cotr", "Chicken On The Run", "chickenontherun.ca"]
  ];
  var n = 0, visible = true;
  function put(el, t) { el.querySelector("sh-t").setAttribute("data-t", t); }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function load(src) { return new Promise(function (r) { var i = new Image(); i.onload = i.onerror = r; i.src = src; }); }
  function pic(a) { return "/assets/ads/hero/linkedin-" + a[2] + ".jpg"; }
  function mark(a) { return a[2] === "office" ? "/assets/brand/nl-icon.png" : "/assets/ads/hero/linkedin-" + a[2] + "-logo.png"; }
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (e) { visible = e[e.length - 1].isIntersecting; }).observe(root);
  }
  (async function loop() {
    for (;;) {
      await wait(4200);
      while (!visible || document.hidden) await wait(400);
      n = (n + 1) % ads.length;
      var a = ads[n];
      await Promise.all([load(pic(a)), load(mark(a))]);
      card.classList.add("out");
      await wait(320);
      put(text, a[1]); put(name, a[3]); put(url, a[4]); img.src = pic(a); logo.src = mark(a);
      for (var i = 1; i <= a[0].length; i++) { put(who, a[0].slice(0, i)); await wait(45); }
      await wait(200);
      card.classList.remove("out");
    }
  })();
})();
