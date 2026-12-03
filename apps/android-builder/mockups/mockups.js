/*
 * Android Builder mockups: the two things the framework runtime does that a static page has to do itself.
 *  1. Stamp the layout asset's viewport attributes (data-fx-tiny / -small / -narrow / -medium / -large) on <html>,
 *     from the cut-offs build.mjs read out of the layout rules (data-ab-cuts), so the CSS selects on them the way
 *     every framework screen does. No px breakpoints anywhere.
 *  2. Switch the baked colour theme (?theme=light or the index page's switch; remembered for the visit).
 */
(function () {
  var root = document.documentElement;
  var cuts = [];
  try { cuts = JSON.parse(root.getAttribute('data-ab-cuts') || '[]'); } catch (e) { cuts = []; }
  function stamp() {
    var w = window.innerWidth;
    cuts.forEach(function (c) { if (w <= c[1]) root.setAttribute(c[0], '1'); else root.removeAttribute(c[0]); });
  }
  stamp();
  window.addEventListener('resize', stamp);

  var KEY = 'ab-mock-theme';
  function setTheme(t) {
    if (t === 'light') root.setAttribute('data-ab-theme', 'light'); else root.removeAttribute('data-ab-theme');
    try { sessionStorage.setItem(KEY, t); } catch (e) { /* private mode */ }
    var sw = document.querySelector('[data-ab-theme-switch]');
    if (sw) sw.checked = t === 'light';
  }
  var asked = new URLSearchParams(location.search).get('theme');
  var kept = null;
  try { kept = sessionStorage.getItem(KEY); } catch (e) { kept = null; }
  setTheme(asked || kept || 'dark');
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t && t.matches && t.matches('[data-ab-theme-switch]')) setTheme(t.checked ? 'light' : 'dark');
  });
})();
