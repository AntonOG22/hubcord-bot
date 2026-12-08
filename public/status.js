(function () {
  var card = document.getElementById('st-card');
  if (!card) return;
  var $ = function (id) { return document.getElementById(id); };
  function dur(ms) {
    var s = Math.floor(ms / 1000), d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;
    return d ? d + 'd ' + h + 'h ' + m + 'm' : h ? h + 'h ' + m + 'm' : m + 'm ' + (s % 60) + 's';
  }
  function dot(k, state) { var e = card.querySelector('i[data-k="' + k + '"]'); if (e) e.dataset.s = state; }
  var base = null;
  function render(d) {
    if (!d) {
      card.dataset.state = 'unknown';
      $('st-title').textContent = 'Status unavailable';
      $('st-sub').textContent = 'Could not reach the status endpoint';
      return;
    }
    var slow = d.online && d.ping != null && d.ping > 500;
    card.dataset.state = !d.online ? 'down' : slow ? 'degraded' : 'up';
    $('st-title').textContent = !d.online ? 'Bot is offline' : slow ? 'Running slower than usual' : 'All systems operational';
    $('st-sub').textContent = !d.online ? 'The bot is not connected to Discord right now' : slow ? 'High latency to Discord' : 'Everything is running normally';
    $('st-gw').textContent = d.online ? (slow ? 'Degraded' : 'Operational') : 'Offline';
    dot('gw', !d.online ? 'down' : slow ? 'degraded' : 'up');
    $('st-dash').textContent = 'Operational'; dot('dash', 'up');
    $('st-ping').textContent = d.ping != null ? d.ping + ' ms' : '—';
    $('st-srv').textContent = d.servers != null ? String(d.servers) : '—';
    base = { ms: d.uptimeMs, at: Date.now() };
    tick();
    $('st-time').textContent = 'Updated ' + new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function tick() { if (base) $('st-up').textContent = dur(base.ms + (Date.now() - base.at)); }
  var DEMO = { online: true, ping: 48, uptimeMs: 93784000, servers: 12 };
  function fail() { render(window.EMERALD_DEMO ? DEMO : null); }
  function poll() { fetch('/api/public/status').then(function (r) { return r.json(); }).then(render).catch(fail); }
  poll(); setInterval(poll, 8000); setInterval(tick, 1000);
})();
