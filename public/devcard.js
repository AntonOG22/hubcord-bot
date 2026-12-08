(function () {
  var card = document.getElementById('dev-card');
  if (!card) return;
  var $ = function (id) { return document.getElementById(id); };
  var LABEL = { online: 'Online', idle: 'Idle', dnd: 'Do Not Disturb', offline: 'Offline' };
  function render(d) {
    var status = d && d.tracked ? d.status : 'offline';
    card.dataset.status = status;
    if (d && d.tracked) {
      $('dev-name').textContent = d.username;
      if (d.avatar) $('dev-avatar').src = d.avatar;
    }
    var text = LABEL[status] || 'Offline';
    if (d && d.tracked && d.customStatus && d.customStatus.text) text = (d.customStatus.emoji ? d.customStatus.emoji + ' ' : '') + d.customStatus.text;
    $('dev-status-text').textContent = d && d.tracked ? text : 'Status unavailable right now';
    var title = 'Status', line = LABEL[status] || 'Offline';
    if (d && d.tracked && d.spotify) { title = 'Listening to Spotify'; line = d.spotify.song + ' — ' + d.spotify.artist; }
    else if (d && d.tracked && d.activity) { title = d.activity.type === 0 ? 'Playing' : 'Activity'; line = d.activity.name + (d.activity.details ? ' · ' + d.activity.details : ''); }
    else if (status !== 'offline') { line = 'Available on Discord'; }
    else { line = 'Not online right now'; }
    $('dev-act-title').textContent = title;
    $('dev-act-line').textContent = line;
  }
  function poll() {
    fetch('/api/public/dev-presence').then(function (r) { return r.json(); }).then(render).catch(function () { render(null); });
  }
  poll();
  setInterval(poll, 20000);
})();
