/* Service hero visual made of slides: shows each .sh-slide in turn. Where there are two
   screens (laptop and phone), each is a .sh-set and they change together. All content is in
   the page and all motion is in css/svc-hero.css, so this only moves the "on" class.
   data-sh-slides is the time per slide, or "scroll": then each slide is a whole website that
   scrolls down its screen, and the next one comes in when it reaches the bottom.
   Decorative only. With no JS or with reduced motion the first slide stays. */
(function () {
  "use strict";
  var root = document.querySelector("[data-sh-slides]");
  if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var sets = root.querySelectorAll(".sh-set"), n = 0, visible = true;
  var scroll = root.getAttribute("data-sh-slides") === "scroll";
  sets = [].map.call(sets.length ? sets : [root], function (s) { return s.querySelectorAll(".sh-slide"); });
  if (sets[0].length < 2) return;
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (e) { visible = e[e.length - 1].isIntersecting; }).observe(root);
  }
  function next() {
    var last = n;
    n = (n + 1) % sets[0].length;
    sets.forEach(function (s) {
      [].forEach.call(s, function (x) { x.classList.remove("was"); });
      s[last].classList.remove("on"); s[last].classList.add("was");
      s[n].classList.add("on");
    });
  }
  if (!scroll) {
    setInterval(function () { if (visible && !document.hidden) next(); }, +root.getAttribute("data-sh-slides") || 5500);
    return;
  }
  /* the other sites are fetched only once the page itself has loaded */
  function fetchRest() {
    [].forEach.call(root.querySelectorAll("img[data-src]"), function (i) { i.src = i.getAttribute("data-src"); i.removeAttribute("data-src"); });
  }
  if (document.readyState === "complete") fetchRest(); else window.addEventListener("load", fetchRest);
  root.addEventListener("animationend", function (e) {
    if (e.target.parentNode === sets[0][n]) setTimeout(next, 900); /* a short rest at the bottom */
  });
})();
