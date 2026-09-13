// Standalone mini frontend for the ban-appeal page (public/appeal.html) —
// intentionally separate from the main dashboard SPA (app.js), since the
// person here isn't a server manager and needs none of that.
const token = location.pathname.split('/').pop();

function showState(name) {
  document.querySelectorAll('.appeal-state').forEach((el) => el.classList.remove('active'));
  document.getElementById(`appeal-${name}`).classList.add('active');
}

async function load() {
  document.getElementById('appeal-login-btn').href = `/auth/login?returnTo=${encodeURIComponent(location.pathname)}`;

  const res = await fetch(`/api/appeal/${token}`, { credentials: 'same-origin' });

  if (res.status === 401) {
    showState('login');
    return;
  }
  if (res.status === 403) {
    const data = await res.json().catch(() => ({}));
    document.getElementById('appeal-wrong-account-text').textContent = data.error || "This appeal link isn't for your account.";
    showState('wrong-account');
    return;
  }
  if (!res.ok) {
    showState('invalid');
    return;
  }

  const data = await res.json();

  if (data.status === 'accepted' || data.status === 'denied') {
    const accepted = data.status === 'accepted';
    document.getElementById('appeal-decided-badge').textContent = accepted ? 'Accepted' : 'Denied';
    document.getElementById('appeal-decided-badge').className = `appeal-status-badge appeal-status-${data.status}`;
    document.getElementById('appeal-decided-title').textContent = accepted ? 'Your appeal was accepted' : 'Your appeal was denied';
    document.getElementById('appeal-decided-text').textContent = accepted
      ? `You've been unbanned from ${data.guildName}.`
      : `Your appeal for ${data.guildName} was reviewed and denied.`;
    showState('decided');
    return;
  }

  if (data.status === 'submitted') {
    showState('submitted');
    return;
  }

  // status === 'pending' — show the form
  document.getElementById('appeal-guild-name').textContent = `Ban Appeal — ${data.guildName}`;
  document.getElementById('appeal-reason').textContent = data.reason || 'No reason given.';
  document.getElementById('appeal-custom-message').textContent = data.customMessage || '';
  showState('form');
}

async function submitAppeal() {
  const feedback = document.getElementById('appeal-feedback');
  const message = document.getElementById('appeal-message').value.trim();
  if (!message) {
    feedback.textContent = 'Please write something explaining your appeal.';
    feedback.className = 'feedback-text error';
    return;
  }
  const btn = document.getElementById('appeal-submit-btn');
  btn.disabled = true;
  try {
    const res = await fetch(`/api/appeal/${token}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
    });
    const data = await res.json();
    if (res.ok) {
      showState('submitted');
    } else {
      feedback.textContent = data.error || 'Something went wrong — please try again.';
      feedback.className = 'feedback-text error';
      btn.disabled = false;
    }
  } catch {
    feedback.textContent = 'Network error — please try again.';
    feedback.className = 'feedback-text error';
    btn.disabled = false;
  }
}

document.getElementById('appeal-submit-btn').addEventListener('click', submitAppeal);
load();
