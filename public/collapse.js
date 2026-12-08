// Collapses the settings that belong to a toggle while that toggle is off.
(function () {
  var isRow = function (n) { return n.classList && n.classList.contains('toggle-row'); };
  var isBtn = function (n) { return n.tagName === 'BUTTON'; };
  var upTo = function (stop) { return { stop: stop }; };
  var CONFIG = [
    { id: 'joinmsg-enabled', stop: function (n) { return isRow(n) && n.querySelector('#leavemsg-enabled'); } },
    { id: 'leavemsg-enabled', stop: function (n) { return n.id === 'joinleave-save-btn'; } },
    { id: 'automod-escalation-toggle', stop: function (n) { return isRow(n); } },
    { id: 'automod-raid-slowmode-toggle', stop: function (n) { return isRow(n) || isBtn(n) || /^H[23]$/.test(n.tagName); } },
    { id: 'appeals-toggle', stop: function (n) { return isBtn(n); } },
    { id: 'ai-automod-enabled', stop: function (n) { return isBtn(n); } },
    { id: 'customcmd-use-embed', stop: function (n) { return n.classList && n.classList.contains('image-field'); } },
    { id: 'music-voteskip-enabled', stop: function (n) { return isRow(n); } },
    { id: 'level-roles-enabled', deps: ['level-roles-tiers', 'level-roles-add-tier-btn'] }
  ];

  function resolve(cfg) {
    var input = document.getElementById(cfg.id);
    if (!input) return null;
    var deps = [];
    if (cfg.deps) {
      cfg.deps.forEach(function (id) { var e = document.getElementById(id); if (e) deps.push(e); });
    } else {
      var row = input.closest('.toggle-row');
      for (var n = row && row.nextElementSibling; n && !cfg.stop(n); n = n.nextElementSibling) deps.push(n);
    }
    return { input: input, deps: deps };
  }

  var items = [];
  function build() {
    items = CONFIG.map(resolve).filter(Boolean);
    items.forEach(function (it) {
      if (it.bound) return;
      it.bound = true;
      it.input.addEventListener('change', sync);
    });
  }
  function sync() {
    items.forEach(function (it) {
      var off = !it.input.checked;
      it.deps.forEach(function (e) {
        if (e.classList.contains('dep-collapsed') !== off) e.classList.toggle('dep-collapsed', off);
      });
    });
  }
  function init() { build(); sync(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
  // app.js fills the toggles programmatically (no change event), so keep them in sync.
  setInterval(sync, 250);
})();
