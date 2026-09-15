// Standalone mini frontend for the VIP redemption page (public/vip-redeem.html).
// Deliberately requires an explicit button click (POST) to actually activate —
// the initial GET only checks/displays the link's status and never consumes it,
// so a chat app's link-preview bot fetching the URL can't burn a real link.
const token = location.pathname.split('/').pop();

function showState(name) {
  document.querySelectorAll('.vip-state').forEach((el) => el.classList.remove('active'));
  document.getElementById(`vip-${name}`).classList.add('active');
}

async function load() {
  const res = await fetch(`/api/vip/redeem/${token}`, { credentials: 'same-origin' });
  const data = await res.json();

  if (!data.valid) {
    if (data.reason === 'used') {
      document.getElementById('vip-invalid-text').textContent = 'This VIP link has already been used.';
    } else if (data.reason === 'expired') {
      document.getElementById('vip-invalid-text').textContent = 'This VIP link has expired (links are only valid for 24 hours).';
    }
    showState('invalid');
    return;
  }

  document.getElementById('vip-guild-name').textContent = data.guildName || 'this server';
  showState('confirm');
}

async function confirmRedeem() {
  const feedback = document.getElementById('vip-feedback');
  const btn = document.getElementById('vip-confirm-btn');
  btn.disabled = true;
  try {
    const res = await fetch(`/api/vip/redeem/${token}`, { method: 'POST', credentials: 'same-origin' });
    const data = await res.json();
    if (res.ok) {
      document.getElementById('vip-done-guild-name').textContent = data.guildName || 'This server';
      showState('done');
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

document.getElementById('vip-confirm-btn').addEventListener('click', confirmRedeem);
load();
