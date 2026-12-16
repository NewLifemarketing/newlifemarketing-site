/* Service hero visual made of slides: shows each .sh-slide in turn. Where there are two
   screens (laptop and phone), each is a .sh-set and they change together. All content is in
   the page and all motion is in css/svc-hero.css, so this only moves the "on" class.
   Decorative only. With no JS or with reduced motion the first slide stays. */
(function () {
  "use strict";
  var root = document.querySelector("[data-sh-slides]");
  if (!root || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var sets = root.querySelectorAll(".sh-set"), n = 0, visible = true;
  sets = [].map.call(sets.length ? sets : [root], function (s) { return s.querySelectorAll(".sh-slide"); });
  if (sets[0].length < 2) return;
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(function (e) { visible = e[e.length - 1].isIntersecting; }).observe(root);
  }
  setInterval(function () {
    if (!visible || document.hidden) return;
    sets.forEach(function (s) { s[n].classList.remove("on"); });
    n = (n + 1) % sets[0].length;
    sets.forEach(function (s) { s[n].classList.add("on"); });
  }, +root.getAttribute("data-sh-slides") || 5500);
})();
