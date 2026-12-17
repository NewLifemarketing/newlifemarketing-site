/* Video hero visual (Meta Ads, Social Media, Creative Production): plays three real
   client clips in turn, each with its own name and button. data-sh-reel picks the set. Decorative only. With no JS or reduced motion it stays on the first ad's still frame. */
(function () {
  "use strict";
  var root = document.querySelector("[data-sh-reel]");
  if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var phone = root.querySelector(".sh-reel"), video = root.querySelector("video"),
      feed = root.querySelector(".ig-feed"), post = root.querySelector(".sh-post"),
      logos = post ? post.querySelectorAll("img") : [],
      name = post && post.querySelector("b"), go = post && post.querySelector(".sh-go");
  /* file, name, button. Film has no Reels feed around it, just the footage. */
  var sets = {
    meta: [
      ["aarons", "Aaron\u2019s", "Send message"],
      ["chicken-on-the-run", "Chicken On The Run", "Order online"],
      ["dmt", "DMT Building Group", "Get a quote"]
    ],
    social: [
      ["social-cotr", "Chicken On The Run", "Follow"],
      ["social-ja", "J&A Contracting", "Follow"],
      ["social-aarons", "Aaron\u2019s", "Follow"]
    ],
    film: [["film-elite"]]
  };
  var ads = sets[root.getAttribute("data-sh-reel")] || sets.meta;
  var n = 0, visible = true;
  function put(el, t) { el.querySelector("sh-t").setAttribute("data-t", t); } /* words are drawn by CSS, not page text */
  function play() {
    if (!visible || document.hidden) return;
    var p = video.play();
    if (p && p.catch) p.catch(function () {}); /* blocked: the still frame stays */
  }
  function show() {
    var a = ads[n];
    video.poster = "/assets/ads/hero/" + a[0] + ".jpg";
    video.src = "/assets/ads/hero/" + a[0] + ".mp4";
    if (post) {
      put(name, a[1]); logos.forEach(function (i) { i.src = "/assets/ads/hero/" + a[0] + "-logo.png?v=2"; }); put(go, a[2]);
    }
    phone.classList.remove("out");
    play();
  }
  video.loop = ads.length === 1;
  video.addEventListener("ended", function () {
    n = (n + 1) % ads.length;
    if (!feed) { phone.classList.add("out"); setTimeout(show, 320); return; }
    /* swipe up to the next reel */
    feed.classList.add("up");
    setTimeout(function () {
      feed.classList.remove("up"); feed.classList.add("below"); show();
      void feed.offsetHeight;
      feed.classList.remove("below");
    }, 380);
  });
  document.addEventListener("visibilitychange", function () { if (video.src) document.hidden ? video.pause() : play(); });
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (e) {
      visible = e[e.length - 1].isIntersecting;
      if (video.src) visible ? play() : video.pause();
    }).observe(root);
  }
  /* wait for the page itself to finish loading before fetching video */
  if (document.readyState === "complete") show(); else window.addEventListener("load", show);
})();
