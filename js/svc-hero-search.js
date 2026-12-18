/* SEO hero: the phone types searches our clients' customers make, then the results come in. */
(function () {
  var q = document.querySelector(".sh-gt"), list = document.querySelector(".sh-gr");
  if (!q || !list || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  var searches = ["card store near me", "home builder near me", "personal trainer", "butcher near me", "insulation company", "furniture store", "tile installer", "tree removal"];
  var n = 0, i = 0;
  function put(el, t) { el.querySelector("sh-t").setAttribute("data-t", t); } /* words are drawn by CSS, not page text */
  function type() {
    var s = searches[n];
    put(q, s.slice(0, ++i));
    if (i < s.length) return setTimeout(type, 65);
    setTimeout(function () { list.classList.remove("wait"); }, 300);
    setTimeout(next, 3000);
  }
  function next() {
    list.classList.add("wait");
    n = (n + 1) % searches.length; i = 0;
    setTimeout(function () { put(q, ""); setTimeout(type, 250); }, 350);
  }
  setTimeout(next, 2600);
})();
