(function () {
  var f = document.getElementById('rf'); if (!f) return;
  var q = new URLSearchParams(location.search);
  if (q.get('image')) { document.getElementById('rt').value = 'image'; document.getElementById('rg').value = location.origin + '/i/' + q.get('image').replace(/[^\w.]/g, ''); }
  f.addEventListener('submit', function (e) {
    e.preventDefault();
    var b = document.getElementById('rb'), m = document.getElementById('rm');
    var reason = document.getElementById('rr').value.trim();
    if (reason.length < 5) { m.textContent = 'Please describe the problem in a few words.'; return; }
    b.disabled = true; m.textContent = 'Sending…';
    fetch('/api/report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: document.getElementById('rt').value, target: document.getElementById('rg').value, reason: reason, contact: document.getElementById('rc').value, hp: document.getElementById('hp').value }) })
      .then(function (r) { return r.json().then(function (j) { return [r.ok, j, r.status]; }); })
      .then(function (x) { if (x[2] === 401) { location.href = '/auth/login?next=/report'; return; } m.textContent = x[0] ? 'Thank you. Your report was sent.' : (x[1].error || 'Could not send the report.'); if (x[0]) f.reset(); b.disabled = false; })
      .catch(function () { m.textContent = 'Network error. Please try again.'; b.disabled = false; });
  });
})();
