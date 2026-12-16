/* Meta Ads hero visual: plays three real client ads in turn, each with its
   sponsored card. Decorative only. With no JS or with
   reduced motion it stays on the first ad's still frame. */
(function () {
  "use strict";
  var root = document.querySelector("[data-sh-reel]");
  if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var phone = root.querySelector(".sh-reel"), video = root.querySelector("video"),
      post = root.querySelector(".sh-post"), logo = post.querySelector("img"),
      name = post.querySelector("b"), go = post.querySelector(".sh-go");
  var ads = [
    ["aarons", "Aaron\u2019s", "Send message"],
    ["chicken-on-the-run", "Chicken On The Run", "Order online"],
    ["dmt", "DMT Building Group", "Get a quote"]
  ];
  var n = 0, visible = true;
  function play() {
    if (!visible || document.hidden) return;
    var p = video.play();
    if (p && p.catch) p.catch(function () {}); /* blocked: the still frame stays */
  }
  function show() {
    var a = ads[n];
    video.poster = "/assets/ads/hero/" + a[0] + ".jpg";
    video.src = "/assets/ads/hero/" + a[0] + ".mp4";
    logo.src = "/assets/ads/hero/" + a[0] + "-logo.png?v=2";
    name.textContent = a[1]; go.textContent = a[2];
    phone.classList.remove("out"); post.classList.remove("out");
    play();
  }
  video.addEventListener("ended", function () {
    phone.classList.add("out"); post.classList.add("out");
    n = (n + 1) % ads.length;
    setTimeout(show, 320);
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
