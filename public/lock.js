// Locks the page: no pinch/zoom, no copying or context menu (except inside inputs), no sideways movement.
(function () {
  var stop = function (e) { e.preventDefault(); };
  var editable = function (t) { return t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]'); };
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (n) { document.addEventListener(n, stop, { passive: false }); });
  document.addEventListener('wheel', function (e) { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
  document.addEventListener('touchmove', function (e) { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
  var last = 0;
  document.addEventListener('touchend', function (e) { var n = Date.now(); if (n - last < 300 && !editable(e.target)) e.preventDefault(); last = n; }, { passive: false });
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && ['+', '=', '-', '_', '0'].indexOf(e.key) !== -1) e.preventDefault();
    if ((e.ctrlKey || e.metaKey) && ['c', 'x', 'a', 's', 'u'].indexOf(e.key.toLowerCase()) !== -1 && !editable(e.target)) e.preventDefault();
  });
  ['copy', 'cut', 'contextmenu', 'dragstart', 'selectstart'].forEach(function (n) {
    document.addEventListener(n, function (e) { if (!editable(e.target)) e.preventDefault(); });
  });
  // never scroll sideways at page level
  window.addEventListener('scroll', function () { if (window.scrollX) window.scrollTo(0, window.scrollY); }, { passive: true });
})();
