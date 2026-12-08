// Touch: tapping/holding the preview lights up the window dots (hover doesn't exist on touch screens).
(function () {
  var frames = document.querySelectorAll('.lp-frame, .x-frame');
  frames.forEach(function (f) {
    var t;
    var on = function () { f.classList.add('is-live'); clearTimeout(t); };
    var off = function () { clearTimeout(t); t = setTimeout(function () { f.classList.remove('is-live'); }, 2500); };
    f.addEventListener('touchstart', on, { passive: true });
    f.addEventListener('touchend', off, { passive: true });
    f.addEventListener('touchcancel', off, { passive: true });
  });
})();
