/* Meta Ads hero visual: plays three real client ads in turn, each with its
   sponsored card and the result pop-up. Decorative only. With no JS or with
   reduced motion it stays on the first ad's still frame. */
(function () {
  "use strict";
  var root = document.querySelector("[data-sh-reel]");
  if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var phone = root.querySelector(".sh-reel"), video = root.querySelector("video"),
      post = root.querySelector(".sh-post"), logo = post.querySelector("img"),
      name = post.querySelector("b"), go = post.querySelector(".sh-go"),
      call = root.querySelector(".sh-call"), what = call.querySelector("b"),
      from = call.querySelector("span");
  var ads = [
    ["chicken-on-the-run", "Chicken On The Run", "Order online", "New order", "From your Instagram ad"],
    ["aarons", "Aaron\u2019s", "Send message", "New message", "From your Facebook ad"],
    ["dmt", "DMT Building Group", "Get a quote", "New lead", "From your Instagram ad"]
  ];
  var n = 0, visible = true, timer;
  function play() {
    if (!visible || document.hidden) return;
    var p = video.play();
    if (p && p.catch) p.catch(function () {}); /* blocked: the still frame stays */
  }
  function show() {
    var a = ads[n];
    video.poster = "/assets/ads/hero/" + a[0] + ".jpg";
    video.src = "/assets/ads/hero/" + a[0] + ".mp4";
    logo.src = "/assets/ads/hero/" + a[0] + "-logo.png";
    name.textContent = a[1]; go.textContent = a[2];
    what.textContent = a[3]; from.textContent = a[4];
    phone.classList.remove("out"); post.classList.remove("out");
    timer = setTimeout(function () { call.classList.remove("out"); }, 1800);
    play();
  }
  video.addEventListener("ended", function () {
    clearTimeout(timer);
    phone.classList.add("out"); post.classList.add("out"); call.classList.add("out");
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
