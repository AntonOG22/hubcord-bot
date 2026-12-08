// Role colors can be near-black (Discord's default "#000000"), which vanishes on the dark UI.
// Lift dark colors toward white so chips stay readable.
function readableRoleColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) return '#c9d3ce';
  const n = parseInt(m[1], 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum < 0.55) {
    const t = Math.min(1, (0.62 - lum) / (1 - lum));
    r = Math.round(r + (255 - r) * t); g = Math.round(g + (255 - g) * t); b = Math.round(b + (255 - b) * t);
  }
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}

// ---------- Screens ----------

const landingScreen = document.getElementById('landing-screen');
const pickerScreen = document.getElementById('picker-screen');
const appScreen = document.getElementById('app-screen');

let selectedGuildId = null;
let me = null; // { userId, username, avatar }
let guildsCache = { withBot: [], withoutBot: [] };
let vipActive = false; // kept in sync by refreshVipTab() — gates VIP-only UI elsewhere (e.g. full ticket panel editing)

function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (selectedGuildId) headers['x-guild-id'] = selectedGuildId;
  return fetch(path, { ...options, credentials: 'same-origin', headers });
}

// /auth/logout is POST-only (a GET would let a third-party page force-log-out
// a visitor via a plain cross-site navigation, which SameSite=lax doesn't
// block) — this is the one place that should ever navigate there.
function logout() {
  fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' }).finally(() => {
    window.location.href = '/';
  });
}

function showScreen(name) {
  landingScreen.classList.toggle('hidden', name !== 'landing');
  pickerScreen.classList.toggle('hidden', name !== 'picker');
  appScreen.classList.toggle('hidden', name !== 'app');
}

// ---------- Login error banner ----------
//
// /auth/login and /auth/callback redirect back here with ?auth_error=... on
// failure instead of showing a bare text page. The "cooldown" case also
// disables every Login with Discord link for the remaining wait, mirroring
// the real server-side lockout (see dashboard.js) so nobody keeps clicking
// through a block that's just going to redirect them right back here.
function checkAuthError() {
  const params = new URLSearchParams(window.location.search);
  const err = params.get('auth_error');
  if (!err) return;

  const banner = document.getElementById('auth-error-banner');
  const text = document.getElementById('auth-error-text');
  const loginLinks = document.querySelectorAll('a[href="/auth/login"]');
  if (!banner || !text) return;

  const MESSAGES = {
    state: 'Your login link expired or was already used — click "Login with Discord" to start a fresh one.',
    failed: "Login failed on Discord's side — this is usually temporary. Please try again in a moment.",
    blocked: 'This account has been blocked from accessing the dashboard.',
  };

  banner.classList.remove('hidden');

  if (err === 'cooldown') {
    let seconds = parseInt(params.get('retry'), 10) || 60;
    loginLinks.forEach((link) => {
      link.dataset.href = link.getAttribute('href');
      link.removeAttribute('href');
      link.classList.add('disabled-link');
    });

    const tick = () => {
      const mins = Math.floor(seconds / 60);
      const secs = String(seconds % 60).padStart(2, '0');
      text.textContent = `Too many login attempts — please wait ${mins}:${secs} before trying again.`;
      if (seconds <= 0) {
        clearInterval(interval);
        banner.classList.add('hidden');
        loginLinks.forEach((link) => {
          link.setAttribute('href', link.dataset.href);
          link.classList.remove('disabled-link');
        });
        return;
      }
      seconds -= 1;
    };
    tick();
    const interval = setInterval(tick, 1000);
  } else {
    text.textContent = MESSAGES[err] || 'Something went wrong logging in — please try again.';
  }

  history.replaceState(null, '', window.location.pathname);
}

checkAuthError();

// ---------- Image upload ----------
//
// Every "image URL" field also accepts a direct file upload as an
// alternative to pasting a link — links are fragile (hotlink protection,
// deleted images, expired CDN links), an uploaded file keeps working
// indefinitely. Uploading just fills in the same URL text field every
// other part of the page already reads, so nothing downstream needs to
// know the difference.
async function uploadImageFile(file, urlInputId, feedbackId, btnEl) {
  const feedback = document.getElementById(feedbackId);
  const urlInput = document.getElementById(urlInputId);
  const label = btnEl.querySelector('.upload-btn-text');
  const originalText = label.textContent;
  btnEl.classList.add('uploading');
  label.textContent = 'Uploading…';

  try {
    const formData = new FormData();
    formData.append('image', file);
    const headers = {};
    if (selectedGuildId) headers['x-guild-id'] = selectedGuildId;
    const res = await fetch('/api/upload-image', { method: 'POST', credentials: 'same-origin', headers, body: formData });
    const data = await res.json();
    if (res.ok) {
      urlInput.value = data.url;
      if (feedback) setFeedback(feedback, 'Uploaded!', true);
    } else {
      if (feedback) setFeedback(feedback, `Failed: ${data.error || 'unknown error'}`, false);
    }
  } catch {
    if (feedback) setFeedback(feedback, 'Upload failed — try again.', false);
  } finally {
    btnEl.classList.remove('uploading');
    label.textContent = originalText;
  }
}

function wireImageUpload(fileInputId, urlInputId, feedbackId) {
  const fileInput = document.getElementById(fileInputId);
  if (!fileInput) return;
  fileInput.addEventListener('change', () => {
    const file = fileInput.files[0];
    if (!file) return;
    uploadImageFile(file, urlInputId, feedbackId, fileInput.closest('.upload-btn'));
    fileInput.value = '';
  });
}

wireImageUpload('image-input-file', 'image-input', 'image-input-feedback');
wireImageUpload('customcmd-image-file', 'customcmd-image', 'customcmd-image-feedback');
wireImageUpload('joinmsg-image-file', 'joinmsg-image', 'joinmsg-image-feedback');
wireImageUpload('leavemsg-image-file', 'leavemsg-image', 'leavemsg-image-feedback');

// ---------- @mention member autocomplete ----------
//
// Works in every text field on the dashboard, not just dedicated "User ID"
// ones — type @ followed by part of a name to search this server's members
// AND roles live, tagged so it's obvious which is which, same as Discord's
// own message box.
//
// Two insertion modes, chosen per field:
//  - "id" fields (the handful that only ever hold a single raw ID, like the
//    Warnings User ID box) — selecting a result replaces the whole field
//    with that ID, since a mention token would break the API call it feeds.
//  - Every other field — a real Discord mention (<@id> / <@&id>) is spliced
//    in at the cursor, so it works fine mixed into a longer message.
const MENTION_ID_ONLY_FIELDS = new Set(['warn-user-id', 'dm-user-id', 'fun-target', 'vip-badge-assign-user']);
// preview-message-input and preview-member-search get their own guild-scoped
// wiring below (Server Preview) — the shared one always uses selectedGuildId,
// which can be a different server than the one open in that panel.
const MENTION_EXCLUDED_FIELDS = new Set(['member-search', 'feature-search-input', 'cmd-search', 'preview-message-input', 'preview-member-search']);

let mentionRolesCache = { guildId: null, roles: [] };

async function getMentionRoles() {
  if (mentionRolesCache.guildId === selectedGuildId) return mentionRolesCache.roles;
  const res = await api('/api/roles');
  const roles = res.ok ? await res.json() : [];
  mentionRolesCache = { guildId: selectedGuildId, roles };
  return roles;
}

function wireMentionAutocomplete(input) {
  const idOnly = MENTION_ID_ONLY_FIELDS.has(input.id);

  let dropdown = null;
  let debounceTimer = null;
  let atIndex = -1;

  function closeDropdown() {
    if (dropdown) {
      dropdown.remove();
      dropdown = null;
    }
  }

  function positionDropdown() {
    if (!dropdown) return;
    const rect = input.getBoundingClientRect();
    dropdown.style.left = `${rect.left}px`;
    dropdown.style.top = `${rect.bottom + 4}px`;
    dropdown.style.width = `${Math.max(rect.width, 220)}px`;
  }

  function selectResult(type, id) {
    if (idOnly) {
      input.value = id;
    } else {
      const value = input.value;
      const caret = input.selectionStart;
      const token = type === 'role' ? `<@&${id}> ` : `<@${id}> `;
      const newValue = value.slice(0, atIndex) + token + value.slice(caret);
      input.value = newValue;
      const newCaret = atIndex + token.length;
      input.focus();
      input.setSelectionRange(newCaret, newCaret);
    }
    closeDropdown();
  }

  function renderResults(members, roles) {
    closeDropdown();
    const rows = [
      ...roles.map((r) => ({ type: 'role', id: r.id, label: r.name, sub: 'Role', color: r.color })),
      ...members.map((m) => ({ type: 'user', id: m.id, label: m.tag, sub: 'User', avatar: m.avatar })),
    ].slice(0, 10);

    dropdown = document.createElement('div');
    dropdown.className = 'mention-dropdown';
    dropdown.innerHTML = rows.length
      ? rows
          .map(
            (r) => `
        <div class="mention-result" data-type="${r.type}" data-id="${r.id}">
          ${
            r.type === 'role'
              ? `<span class="mention-role-dot" style="background:${r.color && r.color !== '#000000' ? readableRoleColor(r.color) : '#99aab5'}"></span>`
              : `<img src="${r.avatar}" alt="" />`
          }
          <span class="mention-label">${escapeHtml(r.label)}</span>
          <span class="mention-tag mention-tag-${r.type}">${r.sub}</span>
        </div>`
          )
          .join('')
      : '<div class="mention-empty">No matching members or roles</div>';

    document.body.appendChild(dropdown);
    positionDropdown();

    dropdown.querySelectorAll('[data-id]').forEach((row) => {
      // mousedown (not click) fires before the input's blur, so the
      // dropdown is still there to read from when the user clicks it.
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        selectResult(row.dataset.type, row.dataset.id);
      });
    });
  }

  input.addEventListener('input', () => {
    const value = input.value;
    const caret = input.selectionStart;
    const textBeforeCaret = value.slice(0, caret);
    const foundAt = textBeforeCaret.lastIndexOf('@');
    if (foundAt === -1 || /\s/.test(textBeforeCaret.slice(foundAt + 1))) {
      closeDropdown();
      return;
    }
    atIndex = foundAt;
    const query = textBeforeCaret.slice(foundAt + 1);
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(async () => {
      const [membersRes, roles] = await Promise.all([api(`/api/members?search=${encodeURIComponent(query)}`), getMentionRoles()]);
      const members = membersRes.ok ? await membersRes.json() : [];
      const matchingRoles = query
        ? roles.filter((r) => r.name.toLowerCase().includes(query.toLowerCase()))
        : roles;
      renderResults(members, matchingRoles.slice(0, 5));
    }, 200);
  });

  input.addEventListener('blur', () => setTimeout(closeDropdown, 150));
  window.addEventListener('scroll', () => dropdown && positionDropdown(), true);
}

document.querySelectorAll('input[type="text"], textarea').forEach((el) => {
  if (MENTION_EXCLUDED_FIELDS.has(el.id)) return;
  wireMentionAutocomplete(el);
});

// ---------- { placeholder autocomplete ----------
//
// Same idea as the @mention autocomplete above, triggered by { instead —
// only wired to the fields that actually support placeholders.js's shared
// variable set (see the Guides tab), so it doesn't pop up somewhere a { is
// just a literal character with no special meaning.
const PLACEHOLDER_LIST = [
  { token: '{user}', desc: 'mention of the member' },
  { token: '{username}', desc: 'their plain Discord tag' },
  { token: '{userid}', desc: 'their raw user ID' },
  { token: '{useravatar}', desc: 'link to their avatar image' },
  { token: '{server}', desc: "this server's name" },
  { token: '{serverid}', desc: "this server's raw ID" },
  { token: '{servericon}', desc: "link to this server's icon" },
  { token: '{membercount}', desc: 'total member count' },
  { token: '{boostcount}', desc: 'Nitro boost count' },
  { token: '{rolecount}', desc: 'number of roles' },
  { token: '{channelname}', desc: 'the channel name' },
  { token: '{channelmention}', desc: 'a clickable channel mention' },
  { token: '{date}', desc: "today's date" },
  { token: '{time}', desc: 'the current time' },
];
const PLACEHOLDER_FIELDS = new Set(['customcmd-response', 'customcmd-embed-title', 'autoresponse-reply', 'message-input', 'title-input']);

function wirePlaceholderAutocomplete(input) {
  let dropdown = null;
  let braceIndex = -1;

  function closeDropdown() {
    if (dropdown) {
      dropdown.remove();
      dropdown = null;
    }
  }

  function positionDropdown() {
    if (!dropdown) return;
    const rect = input.getBoundingClientRect();
    dropdown.style.left = `${rect.left}px`;
    dropdown.style.top = `${rect.bottom + 4}px`;
    dropdown.style.width = `${Math.max(rect.width, 260)}px`;
  }

  function selectResult(token) {
    const value = input.value;
    const caret = input.selectionStart;
    const newValue = value.slice(0, braceIndex) + token + value.slice(caret);
    input.value = newValue;
    const newCaret = braceIndex + token.length;
    input.focus();
    input.setSelectionRange(newCaret, newCaret);
    closeDropdown();
  }

  function renderResults(matches) {
    closeDropdown();
    dropdown = document.createElement('div');
    dropdown.className = 'mention-dropdown';
    dropdown.innerHTML = matches.length
      ? matches
          .map((p) => `<div class="mention-result" data-token="${escapeHtml(p.token)}"><span class="mention-label"><code>${escapeHtml(p.token)}</code> — ${escapeHtml(p.desc)}</span></div>`)
          .join('')
      : '<div class="mention-empty">No matching placeholder</div>';

    document.body.appendChild(dropdown);
    positionDropdown();

    dropdown.querySelectorAll('[data-token]').forEach((row) => {
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        selectResult(row.dataset.token);
      });
    });
  }

  input.addEventListener('input', () => {
    const value = input.value;
    const caret = input.selectionStart;
    const textBeforeCaret = value.slice(0, caret);
    const foundBrace = textBeforeCaret.lastIndexOf('{');
    if (foundBrace === -1 || /[\s{}]/.test(textBeforeCaret.slice(foundBrace + 1))) {
      closeDropdown();
      return;
    }
    braceIndex = foundBrace;
    const query = textBeforeCaret.slice(foundBrace + 1).toLowerCase();
    const matches = PLACEHOLDER_LIST.filter((p) => p.token.slice(1).toLowerCase().startsWith(query));
    renderResults(matches);
  });

  input.addEventListener('blur', () => setTimeout(closeDropdown, 150));
  window.addEventListener('scroll', () => dropdown && positionDropdown(), true);
}

PLACEHOLDER_FIELDS.forEach((id) => {
  const el = document.getElementById(id);
  if (el) wirePlaceholderAutocomplete(el);
});

// ---------- § color-code autocomplete ----------
//
// §color wraps text in an ANSI-colored code block when the bot sends it as
// plain content — Discord has no real per-word text color otherwise. Only
// wired to fields that actually get sent as plain content in at least one
// of their modes (custom command response, auto-response reply, Send a
// Message's message box) — title/embed-only fields never render color at
// all, so no autocomplete there. See textFormatting.js for the full story,
// including why this doesn't work in embeds and mobile can't show it either.
const COLOR_CODE_LIST = [
  { token: '§red', desc: 'red text', color: '#ed4245' },
  { token: '§green', desc: 'green text', color: '#57f287' },
  { token: '§yellow', desc: 'yellow text', color: '#fee75c' },
  { token: '§blue', desc: 'blue text', color: '#5865f2' },
  { token: '§pink', desc: 'pink text', color: '#eb459e' },
  { token: '§cyan', desc: 'cyan text', color: '#3fe8d6' },
  { token: '§white', desc: 'white text', color: '#ffffff' },
  { token: '§gray', desc: 'gray text', color: '#99aab5' },
  { token: '§reset', desc: 'back to normal', color: '#747f8d' },
];
const COLOR_CODE_FIELDS = new Set(['customcmd-response', 'autoresponse-reply', 'message-input']);

function wireColorCodeAutocomplete(input) {
  let dropdown = null;
  let markIndex = -1;

  function closeDropdown() {
    if (dropdown) {
      dropdown.remove();
      dropdown = null;
    }
  }

  function positionDropdown() {
    if (!dropdown) return;
    const rect = input.getBoundingClientRect();
    dropdown.style.left = `${rect.left}px`;
    dropdown.style.top = `${rect.bottom + 4}px`;
    dropdown.style.width = `${Math.max(rect.width, 220)}px`;
  }

  function selectResult(token) {
    const value = input.value;
    const caret = input.selectionStart;
    const newValue = value.slice(0, markIndex) + token + ' ' + value.slice(caret);
    input.value = newValue;
    const newCaret = markIndex + token.length + 1;
    input.focus();
    input.setSelectionRange(newCaret, newCaret);
    closeDropdown();
  }

  function renderResults(matches) {
    closeDropdown();
    dropdown = document.createElement('div');
    dropdown.className = 'mention-dropdown';
    dropdown.innerHTML = matches.length
      ? matches
          .map(
            (c) => `
        <div class="mention-result" data-token="${escapeHtml(c.token)}">
          <span class="mention-role-dot" style="background:${c.color}"></span>
          <span class="mention-label"><code>${escapeHtml(c.token)}</code> — ${escapeHtml(c.desc)}</span>
        </div>`
          )
          .join('')
      : '<div class="mention-empty">No matching color</div>';

    document.body.appendChild(dropdown);
    positionDropdown();

    dropdown.querySelectorAll('[data-token]').forEach((row) => {
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        selectResult(row.dataset.token);
      });
    });
  }

  input.addEventListener('input', () => {
    const value = input.value;
    const caret = input.selectionStart;
    const textBeforeCaret = value.slice(0, caret);
    const foundMark = textBeforeCaret.lastIndexOf('§');
    if (foundMark === -1 || /\s/.test(textBeforeCaret.slice(foundMark + 1))) {
      closeDropdown();
      return;
    }
    markIndex = foundMark;
    const query = textBeforeCaret.slice(foundMark + 1).toLowerCase();
    const matches = COLOR_CODE_LIST.filter((c) => c.token.slice(1).toLowerCase().startsWith(query));
    renderResults(matches);
  });

  input.addEventListener('blur', () => setTimeout(closeDropdown, 150));
  window.addEventListener('scroll', () => dropdown && positionDropdown(), true);
}

COLOR_CODE_FIELDS.forEach((id) => {
  const el = document.getElementById(id);
  if (el) wireColorCodeAutocomplete(el);
});

async function boot() {
  try {
    const res = await api('/api/me');
    if (!res.ok) return showScreen('landing');
    me = await res.json();
    // Logged in: landing shows "Dashboard" instead of "Login with Discord".
    document.querySelectorAll('#landing-screen a[href="/auth/login"]').forEach((a) => {
      a.href = '/dashboard';
      a.textContent = 'Dashboard';
    });
    if (!/^\/dashboard/.test(window.location.pathname)) return showScreen('landing');
    showScreen('picker');
    await loadPicker();
  } catch {
    showScreen('landing');
  }
}

// ---------- Server picker ----------

async function loadPicker() {
  document.getElementById('picker-username').textContent = me.username;
  document.getElementById('picker-avatar').src = me.avatar;

  const res = await api('/api/guilds');
  if (!res.ok) {
    showScreen('landing');
    return;
  }
  guildsCache = await res.json();
  renderPicker();
}

function guildCardHtml(g, withBot) {
  const icon = g.icon
    ? `<img src="${g.icon}" alt="" />`
    : `<div class="guild-fallback-icon">${escapeHtml(g.name.slice(0, 1).toUpperCase())}</div>`;
  const actionAttr = withBot ? `data-guild-select="${g.id}"` : `data-guild-invite="${g.id}"`;
  return `
    <button class="guild-card" ${actionAttr}>
      ${icon}
      <div>
        <div class="guild-card-name">${escapeHtml(g.name)}</div>
        <div class="guild-card-sub">${withBot ? `${g.memberCount ?? '—'} members` : 'Add Emerald →'}</div>
      </div>
    </button>`;
}

function renderPicker() {
  const withBotEl = document.getElementById('picker-with-bot');
  const withoutBotEl = document.getElementById('picker-without-bot');

  withBotEl.innerHTML = guildsCache.withBot.length
    ? guildsCache.withBot.map((g) => guildCardHtml(g, true)).join('')
    : '<span class="picker-empty">No servers yet — invite the bot to one you manage below.</span>';

  withoutBotEl.innerHTML = guildsCache.withoutBot.length
    ? guildsCache.withoutBot.map((g) => guildCardHtml(g, false)).join('')
    : '<span class="picker-empty">Emerald is already in every server you manage. 🎉</span>';

  document.querySelectorAll('[data-guild-select]').forEach((btn) => {
    btn.addEventListener('click', () => enterDashboard(btn.dataset.guildSelect));
  });
  document.querySelectorAll('[data-guild-invite]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      inviteBotTo(btn.dataset.guildInvite);
    });
  });
}

async function inviteBotTo(guildId) {
  // Open the tab synchronously, inside the click's user-activation window —
  // opening it only after an `await` gets silently popup-blocked in most browsers.
  const tab = window.open('', '_blank', 'noopener');
  try {
    const res = await api(`/api/invite-url?guildId=${guildId}`);
    if (!res.ok) {
      if (tab) tab.close();
      return;
    }
    const { url } = await res.json();
    if (tab) {
      tab.location.href = url;
    } else {
      // Popup blocker still got us (e.g. blocked even the blank tab) — fall back
      // to navigating the current tab so the click always does *something* visible.
      window.location.href = url;
    }
  } catch {
    if (tab) tab.close();
  }
}

function enterDashboard(guildId) {
  selectedGuildId = guildId;
  showScreen('app');
  init();
}

document.getElementById('switch-server-link').addEventListener('click', (e) => {
  e.preventDefault();
  selectedGuildId = null;
  initialized = false;
  showScreen('picker');
  loadPicker();
});

document.getElementById('picker-logout-link')?.addEventListener('click', (e) => {
  e.preventDefault();
  logout();
});
document.getElementById('topbar-logout-link')?.addEventListener('click', (e) => {
  e.preventDefault();
  logout();
});

// ---------- Helpers ----------

// Note: setting textContent then reading innerHTML back only gets the DOM
// to encode &, <, > — a bare " or ' is perfectly valid inside a text node so
// the browser leaves it alone. That's fine when this output only ever lands
// between tags, but this app also interpolates it straight into HTML
// ATTRIBUTES everywhere (src="${escapeHtml(...)}", title="...", value="...",
// etc.) — and in an attribute, an unescaped " breaks out of it. Any Discord
// user can put a " in an attachment filename, a message, a custom command
// name... so without this, that's a real stored XSS into the owner's
// authenticated dashboard session. Escaping both quote characters here means
// every existing call site is safe in both contexts at once, instead of
// auditing/fixing each interpolation individually.
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function setFeedback(el, text, ok) {
  el.textContent = text;
  el.className = 'feedback-text ' + (ok ? 'ok' : 'err');
}

function formatUptime(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(totalSeconds / 86400);
  const h = Math.floor((totalSeconds % 86400) / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  return d > 0 ? `${d}d ${h}h ${m}m ${s}s` : `${h}h ${m}m ${s}s`;
}

// The server only reports uptime when /api/status is polled (every 5s), so the
// counter used to jump in 5-second steps. We remember the last real value and
// when it arrived, and tick it forward locally every second; each poll
// re-syncs it to the true value, so it never drifts.
let uptimeBase = null; // { ms, at }
function renderLiveUptime() {
  if (!uptimeBase) return;
  const el = document.getElementById('bot-uptime');
  if (el) el.textContent = formatUptime(uptimeBase.ms + (Date.now() - uptimeBase.at));
}
setInterval(renderLiveUptime, 1000);

function timeAgo(iso) {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

async function populateChannelSelect(selectEl, { withNone } = {}) {
  const res = await api('/api/channels');
  if (!res.ok) return;
  const channels = await res.json();

  selectEl.innerHTML = '';
  if (withNone) {
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '— none —';
    selectEl.appendChild(none);
  }
  for (const c of channels) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.parent ? `${c.parent} / ${c.name}` : c.name;
    selectEl.appendChild(opt);
  }
}

async function populateVoiceChannelSelect(selectEl, { withNone } = {}) {
  const res = await api('/api/voice-channels');
  if (!res.ok) return;
  const channels = await res.json();

  selectEl.innerHTML = '';
  if (withNone) {
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '— none —';
    selectEl.appendChild(none);
  }
  for (const c of channels) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.parent ? `${c.parent} / ${c.name}` : c.name;
    selectEl.appendChild(opt);
  }
}

async function populateCategorySelect(selectEl, { withNone } = {}) {
  const res = await api('/api/categories');
  if (!res.ok) return;
  const categories = await res.json();

  selectEl.innerHTML = '';
  if (withNone) {
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '— none —';
    selectEl.appendChild(none);
  }
  for (const c of categories) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = c.name;
    selectEl.appendChild(opt);
  }
}

async function populateRoleSelect(selectEl, { withNone, withEveryone } = {}) {
  const res = await api('/api/roles');
  if (!res.ok) return;
  const roles = await res.json();

  selectEl.innerHTML = '';
  if (withNone) {
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '— none —';
    selectEl.appendChild(none);
  }
  if (withEveryone) {
    const everyone = document.createElement('option');
    everyone.value = 'everyone';
    everyone.textContent = '@everyone';
    selectEl.appendChild(everyone);
  }
  for (const r of roles) {
    const opt = document.createElement('option');
    opt.value = r.id;
    opt.textContent = r.name;
    selectEl.appendChild(opt);
  }
}

// ---------- Server switcher (inside the dashboard) ----------

function refreshGuildSelect() {
  const select = document.getElementById('guild-select');
  select.innerHTML = guildsCache.withBot
    .map((g) => `<option value="${g.id}" ${g.id === selectedGuildId ? 'selected' : ''}>${escapeHtml(g.name)}</option>`)
    .join('');
}

function switchGuildInline() {
  selectedGuildId = document.getElementById('guild-select').value;
  initialized = false;
  init();
}

// ---------- Tabs ----------

function setupTabs() {
  const buttons = document.querySelectorAll('.nav-button');
  buttons.forEach((btn) => {
    btn.addEventListener('click', () => {
      buttons.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');

      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.add('hidden'));
      document.getElementById(`tab-${btn.dataset.tab}`).classList.remove('hidden');

      if (btn.dataset.tab === 'admin') {
        enterAdminTab();
      } else {
        leaveAdminTab();
      }
    });
  });
}

// ---------- Owner-only admin tab ----------
//
// The nav button and this tab are only ever shown client-side when the
// server already told us (via /api/me) that this session belongs to the
// owner account — that's pure UI convenience, not the security boundary.
// The real boundary is server-side: every /api/admin/* call is re-checked
// against the signed session cookie on every single request, regardless of
// what this tab does or doesn't show. The 5-second poll below exists so a
// revoked/expired session gets kicked out of this specific view quickly
// even if nothing else on the page happens to trigger a request meanwhile —
// it is a UX nicety layered on top of the real, always-on server check, not
// a replacement for it.
let adminPollTimer = null;
let adminGuildsCache = []; // populated by loadAdminOverview(), reused by the Server Preview search below

function enterAdminTab() {
  loadAdminOverview();
  refreshGlobalFeatures();
  refreshBlockedUsers();
  refreshVipAdmin();
  if (adminPollTimer) return;
  adminPollTimer = setInterval(async () => {
    try {
      const res = await api('/api/me');
      if (!res.ok) throw new Error('unauthorized');
      const fresh = await res.json();
      if (!fresh.isOwner) throw new Error('no longer owner');
    } catch {
      logout();
    }
  }, 5000);
}

function leaveAdminTab() {
  if (adminPollTimer) {
    clearInterval(adminPollTimer);
    adminPollTimer = null;
  }
}

// ---------- Server Preview (owner-only Discord-like browser view) ----------
// Deliberately does NOT use the shared api() helper / selectedGuildId — the
// owner could have a totally different server open in the main dashboard
// switcher while previewing this one, and api() always stamps whatever
// selectedGuildId currently is onto the x-guild-id header. This has its own
// small fetch wrapper so preview actions always target the previewed
// server, never whatever's selected elsewhere on the page.
let previewGuildId = null;
let previewChannels = [];
let previewCategories = [];
let previewActiveChannelId = null;
let previewRolesCache = [];

function previewApi(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (previewGuildId) headers['x-guild-id'] = previewGuildId;
  return fetch(path, { ...options, credentials: 'same-origin', headers });
}

function populatePreviewGuildOptions() {
  const list = document.getElementById('preview-guild-options');
  if (!list) return;
  list.innerHTML = adminGuildsCache.map((g) => `<option value="${escapeHtml(g.name)}" data-id="${g.id}"></option>`).join('');
}

document.getElementById('preview-guild-search')?.addEventListener('change', (e) => {
  const match = adminGuildsCache.find((g) => g.name === e.target.value);
  if (match) loadPreviewGuild(match.id);
});

async function loadPreviewGuild(guildId) {
  const feedback = document.getElementById('preview-feedback');
  setFeedback(feedback, '', true);
  previewGuildId = guildId;
  previewActiveChannelId = null;

  const [structureRes, rolesRes] = await Promise.all([
    fetch(`/api/admin/preview/${guildId}/structure`, { credentials: 'same-origin' }),
    previewApi('/api/roles'),
  ]);
  if (!structureRes.ok) {
    const data = await structureRes.json().catch(() => ({}));
    setFeedback(feedback, data.error || 'Could not load that server.', false);
    return;
  }
  const structure = await structureRes.json();
  previewCategories = structure.categories;
  previewChannels = structure.channels;
  previewRolesCache = rolesRes.ok ? await rolesRes.json() : [];

  document.getElementById('preview-empty-hint').classList.add('hidden');
  document.getElementById('preview-shell').classList.remove('hidden');
  document.getElementById('preview-guild-name').textContent = structure.guildName;

  renderPreviewChannelList();
  document.getElementById('preview-channel-header').textContent = '— select a channel —';
  document.getElementById('preview-messages').innerHTML = '';
  document.getElementById('preview-message-input').disabled = true;
  document.getElementById('preview-message-send').disabled = true;
  refreshPreviewMembers('');
}

const PREVIEW_CHANNEL_TYPE_ICON = { 0: '#', 5: '📢', 2: '🔊', 13: '🔊' }; // GuildText, GuildAnnouncement, GuildVoice, GuildStageVoice

function renderPreviewChannelList() {
  const container = document.getElementById('preview-channel-list');
  const topLevel = previewChannels.filter((c) => !c.parentId).sort((a, b) => a.position - b.position);
  const byCategory = [...previewCategories].sort((a, b) => a.position - b.position);

  const channelRow = (c) => `
    <div class="server-preview-channel-row">
      <button type="button" class="server-preview-channel-btn ${c.id === previewActiveChannelId ? 'active' : ''}" data-preview-channel="${c.id}">
        ${PREVIEW_CHANNEL_TYPE_ICON[c.type] || '#'} ${escapeHtml(c.name)}
      </button>
      <button type="button" class="server-preview-move-btn" data-preview-move="${c.id}" data-dir="up" title="Move up">▲</button>
      <button type="button" class="server-preview-move-btn" data-preview-move="${c.id}" data-dir="down" title="Move down">▼</button>
    </div>`;

  let html = topLevel.map(channelRow).join('');
  for (const cat of byCategory) {
    const inCat = previewChannels.filter((c) => c.parentId === cat.id).sort((a, b) => a.position - b.position);
    html += `<div class="server-preview-category">${escapeHtml(cat.name)}</div>${inCat.map(channelRow).join('')}`;
  }
  container.innerHTML = html || '<p class="muted small">No channels.</p>';

  container.querySelectorAll('[data-preview-channel]').forEach((btn) => {
    btn.addEventListener('click', () => selectPreviewChannel(btn.dataset.previewChannel));
  });
  container.querySelectorAll('[data-preview-move]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await fetch(`/api/admin/preview/${previewGuildId}/channels/reorder`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelId: btn.dataset.previewMove, direction: btn.dataset.dir }),
      });
      const structureRes = await fetch(`/api/admin/preview/${previewGuildId}/structure`, { credentials: 'same-origin' });
      if (structureRes.ok) {
        const structure = await structureRes.json();
        previewCategories = structure.categories;
        previewChannels = structure.channels;
        renderPreviewChannelList();
      }
    });
  });
}

let previewOldestMessageId = null; // for "load older messages" pagination
let previewHasMoreMessages = true;

async function selectPreviewChannel(channelId) {
  previewActiveChannelId = channelId;
  previewOldestMessageId = null;
  previewHasMoreMessages = true;
  renderPreviewChannelList();
  const channel = previewChannels.find((c) => c.id === channelId);
  document.getElementById('preview-channel-header').textContent = `${PREVIEW_CHANNEL_TYPE_ICON[channel?.type] || '#'} ${channel?.name || ''}`;

  const input = document.getElementById('preview-message-input');
  const sendBtn = document.getElementById('preview-message-send');
  const canSend = !!channel?.isText;
  input.disabled = !canSend;
  sendBtn.disabled = !canSend;

  const messagesEl = document.getElementById('preview-messages');
  if (!channel?.isText) {
    messagesEl.innerHTML = '<p class="muted small">This channel has no text messages to show.</p>';
    return;
  }
  messagesEl.innerHTML = '<p class="muted small">Loading…</p>';
  const res = await fetch(`/api/admin/preview/${previewGuildId}/messages?channelId=${channelId}&limit=50`, { credentials: 'same-origin' });
  if (!res.ok) {
    messagesEl.innerHTML = '<p class="muted small">Could not load messages.</p>';
    return;
  }
  const messages = await res.json();
  if (messages.length < 50) previewHasMoreMessages = false;
  if (messages.length) previewOldestMessageId = messages[0].id;
  renderPreviewMessages(messages, { append: false });
}

async function loadOlderPreviewMessages() {
  if (!previewActiveChannelId || !previewOldestMessageId) return;
  const res = await fetch(
    `/api/admin/preview/${previewGuildId}/messages?channelId=${previewActiveChannelId}&limit=50&before=${previewOldestMessageId}`,
    { credentials: 'same-origin' }
  );
  if (!res.ok) return;
  const older = await res.json();
  if (older.length < 50) previewHasMoreMessages = false;
  if (older.length) previewOldestMessageId = older[0].id;
  renderPreviewMessages(older, { append: 'before' });
}

// Escapes plain text but turns bare URLs into real clickable links — done as
// one pass so a URL's own characters never get treated as HTML.
function linkifyEscaped(text) {
  const urlPattern = /https?:\/\/[^\s<]+[^\s<.,)!?'"]/g;
  let result = '';
  let lastIndex = 0;
  let match;
  while ((match = urlPattern.exec(text))) {
    result += escapeHtml(text.slice(lastIndex, match.index));
    const url = match[0];
    result += `<a href="${escapeHtml(url)}" target="_blank" rel="noopener">${escapeHtml(url)}</a>`;
    lastIndex = match.index + url.length;
  }
  result += escapeHtml(text.slice(lastIndex));
  return result;
}

function renderPreviewEmbed(e) {
  const fields = (e.fields || [])
    .map(
      (f) => `
      <div class="server-preview-embed-field">
        <div class="server-preview-embed-field-name">${escapeHtml(f.name)}</div>
        <div class="server-preview-embed-field-value">${linkifyEscaped(f.value)}</div>
      </div>`
    )
    .join('');
  const title = e.title
    ? e.url
      ? `<a href="${escapeHtml(e.url)}" target="_blank" rel="noopener">${escapeHtml(e.title)}</a>`
      : escapeHtml(e.title)
    : '';
  return `
    <div class="server-preview-embed" style="border-left-color:${e.color || 'var(--border)'}">
      ${e.author ? `<div class="server-preview-embed-author">${escapeHtml(e.author)}</div>` : ''}
      ${title ? `<div class="server-preview-embed-title">${title}</div>` : ''}
      ${e.description ? `<div class="server-preview-embed-description">${linkifyEscaped(e.description)}</div>` : ''}
      ${fields}
      ${e.image ? `<img class="server-preview-embed-image" src="${escapeHtml(e.image)}" alt="" />` : ''}
      ${e.footer ? `<div class="server-preview-embed-footer">${escapeHtml(e.footer)}</div>` : ''}
    </div>`;
}

// Renders one action row's buttons/select menus — a faithful visual
// reconstruction, not wired to actually do anything when clicked (these are
// historical messages from arbitrary channels; making them functional would
// mean re-triggering real ticket/role/giveaway button logic from here).
function renderPreviewComponentRow(row) {
  const parts = row.map((c) => {
    if (c.type === 2) {
      const label = `${c.emoji ? `${escapeHtml(c.emoji)} ` : ''}${escapeHtml(c.label || '')}`;
      return `<span class="server-preview-component-btn" data-style="${c.style || 2}" title="${c.url ? escapeHtml(c.url) : 'Button'}">${label || '(button)'}</span>`;
    }
    // Select menus (string/user/role/channel/mentionable) — shown as a
    // disabled-looking dropdown with their placeholder text.
    return `<span class="server-preview-component-select">${escapeHtml(c.placeholder || 'Select menu')}</span>`;
  });
  return `<div class="server-preview-component-row">${parts.join('')}</div>`;
}

function renderPreviewAttachment(a) {
  const type = a.contentType || '';
  const blur = a.spoiler ? ' server-preview-spoiler' : '';
  if (a.isVoiceMessage) {
    return `<div class="server-preview-voice-message">🎤 Voice message${a.duration ? ` (${Math.round(a.duration)}s)` : ''} — <a href="${escapeHtml(a.url)}" target="_blank" rel="noopener">play</a></div>`;
  }
  if (type.startsWith('image/')) {
    return `<img class="server-preview-message-attachment${blur}" src="${escapeHtml(a.url)}" alt="${escapeHtml(a.name)}" title="${a.spoiler ? 'Spoiler — click to view in a new tab' : escapeHtml(a.name)}" />`;
  }
  if (type.startsWith('video/')) {
    return `<video class="server-preview-message-attachment${blur}" src="${escapeHtml(a.url)}" controls></video>`;
  }
  if (type.startsWith('audio/')) {
    return `<audio src="${escapeHtml(a.url)}" controls></audio>`;
  }
  return `<a class="server-preview-file" href="${escapeHtml(a.url)}" target="_blank" rel="noopener">📎 ${escapeHtml(a.name)}</a>`;
}

function renderPreviewMessageRow(m) {
  if (m.system) {
    const time = new Date(m.timestamp).toLocaleString();
    return `<div class="server-preview-system-message" data-message-id="${m.id}">${escapeHtml(m.systemText || '')} <span class="server-preview-message-meta">· ${escapeHtml(time)}</span></div>`;
  }

  const time = new Date(m.timestamp).toLocaleString();
  const attachments = (m.attachments || []).map(renderPreviewAttachment).join('');
  const embeds = (m.embeds || []).map(renderPreviewEmbed).join('');
  const components = (m.componentRows || []).length
    ? `<div class="server-preview-components">${m.componentRows.map(renderPreviewComponentRow).join('')}</div>`
    : '';
  const stickers = (m.stickers || [])
    .map((s) => `<img class="server-preview-sticker" src="${escapeHtml(s.url)}" alt="${escapeHtml(s.name)}" title="${escapeHtml(s.name)}" />`)
    .join('');
  const poll = m.poll
    ? `<div class="server-preview-poll">
        <div class="server-preview-poll-question">📊 ${escapeHtml(m.poll.question)}</div>
        ${m.poll.answers
          .map((a) => `<div class="server-preview-poll-answer">${a.emoji ? `${escapeHtml(a.emoji)} ` : ''}${escapeHtml(a.text)} — <strong>${a.votes}</strong> vote${a.votes === 1 ? '' : 's'}</div>`)
          .join('')}
      </div>`
    : '';
  const reactions = (m.reactions || []).length
    ? `<div class="server-preview-reactions">${m.reactions.map((r) => `<span class="server-preview-reaction">${r.emoji} ${r.count}</span>`).join('')}</div>`
    : '';
  const replyLine = m.replyTo
    ? `<div class="server-preview-reply-line">↪ Replying to ${m.replyTo.authorTag ? `<strong>${escapeHtml(m.replyTo.authorTag)}</strong>: ${escapeHtml(m.replyTo.content || '')}` : '<em>(original message deleted)</em>'}</div>`
    : '';

  return `
    <div class="server-preview-message" data-message-id="${m.id}">
      <img class="avatar" src="${escapeHtml(m.authorAvatar)}" alt="" />
      <div class="server-preview-message-body">
        ${replyLine}
        <div class="server-preview-message-meta">
          <strong>${escapeHtml(m.authorTag)}</strong>
          ${m.webhook ? ' <span class="server-preview-app-badge">APP</span>' : m.bot ? ' 🤖' : ''}
          · ${escapeHtml(time)}${m.edited ? ' <span class="muted small">(edited)</span>' : ''}${m.pinned ? ' 📌' : ''}
        </div>
        ${m.content ? `<div class="server-preview-message-content">${linkifyEscaped(m.content)}</div>` : ''}
        ${attachments}
        ${stickers}
        ${embeds}
        ${poll}
        ${components}
        ${reactions}
      </div>
      <button type="button" class="server-preview-message-delete" data-preview-delete-message="${m.id}" title="Delete message">✕</button>
    </div>`;
}

function wirePreviewMessageDeleteButtons(scope) {
  scope.querySelectorAll('[data-preview-delete-message]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this message?')) return;
      const messageId = btn.dataset.previewDeleteMessage;
      const res = await fetch(`/api/admin/preview/${previewGuildId}/channels/${previewActiveChannelId}/messages/${messageId}`, {
        method: 'DELETE',
        credentials: 'same-origin',
      });
      if (res.ok) btn.closest('.server-preview-message')?.remove();
    });
  });
}

function renderPreviewMessages(messages, { append } = {}) {
  const messagesEl = document.getElementById('preview-messages');

  if (!append) {
    if (messages.length === 0) {
      messagesEl.innerHTML = '<p class="muted small">No messages yet.</p>';
      return;
    }
    messagesEl.innerHTML =
      (previewHasMoreMessages ? '<button type="button" class="secondary-button server-preview-load-older" id="preview-load-older">Load older messages</button>' : '') +
      messages.map(renderPreviewMessageRow).join('');
    document.getElementById('preview-load-older')?.addEventListener('click', loadOlderPreviewMessages);
    wirePreviewMessageDeleteButtons(messagesEl);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return;
  }

  // Prepending older messages — keep the scroll position steady on the
  // message that was at the top before, instead of jumping the view.
  const anchor = messagesEl.querySelector('.server-preview-message, .server-preview-load-older');
  const anchorOffset = anchor ? anchor.offsetTop - messagesEl.scrollTop : 0;
  document.getElementById('preview-load-older')?.remove();
  const html = (previewHasMoreMessages ? '<button type="button" class="secondary-button server-preview-load-older" id="preview-load-older">Load older messages</button>' : '') + messages.map(renderPreviewMessageRow).join('');
  messagesEl.insertAdjacentHTML('afterbegin', html);
  document.getElementById('preview-load-older')?.addEventListener('click', loadOlderPreviewMessages);
  wirePreviewMessageDeleteButtons(messagesEl);
  if (anchor) messagesEl.scrollTop = anchor.offsetTop - anchorOffset;
}

async function sendPreviewMessage() {
  const input = document.getElementById('preview-message-input');
  const text = input.value.trim();
  if (!text || !previewActiveChannelId) return;
  const res = await previewApi('/api/send', {
    method: 'POST',
    body: JSON.stringify({ channelId: previewActiveChannelId, message: text }),
  });
  if (res.ok) {
    input.value = '';
    selectPreviewChannel(previewActiveChannelId); // reload so the sent message shows up
  } else {
    const data = await res.json().catch(() => ({}));
    setFeedback(document.getElementById('preview-feedback'), data.error || 'Failed to send.', false);
  }
}

document.getElementById('preview-message-send')?.addEventListener('click', sendPreviewMessage);
document.getElementById('preview-message-input')?.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    sendPreviewMessage();
  }
});

// This composer needs its own @mention autocomplete because the page-wide
// one (wireMentionAutocomplete, above) always searches/sends against
// selectedGuildId — the guild picked in the main dashboard switcher, which
// can easily be a different server than the one currently open in this
// preview panel.
function wirePreviewMentionAutocomplete() {
  const input = document.getElementById('preview-message-input');
  if (!input) return;
  let dropdown = null;
  let debounceTimer = null;
  let atIndex = -1;

  function close() {
    if (dropdown) {
      dropdown.remove();
      dropdown = null;
    }
  }

  function select(type, id) {
    const value = input.value;
    const caret = input.selectionStart;
    const token = type === 'role' ? `<@&${id}> ` : `<@${id}> `;
    input.value = value.slice(0, atIndex) + token + value.slice(caret);
    const newCaret = atIndex + token.length;
    input.focus();
    input.setSelectionRange(newCaret, newCaret);
    close();
  }

  function render(members, roles) {
    close();
    const rows = [
      ...roles.map((r) => ({ type: 'role', id: r.id, label: r.name, color: r.color })),
      ...members.map((m) => ({ type: 'user', id: m.id, label: m.tag, avatar: m.avatar })),
    ].slice(0, 10);
    if (rows.length === 0) return;

    dropdown = document.createElement('div');
    dropdown.className = 'mention-dropdown';
    dropdown.innerHTML = rows
      .map(
        (r) => `
      <div class="mention-result" data-type="${r.type}" data-id="${r.id}">
        ${r.type === 'role' ? `<span class="mention-role-dot" style="background:${r.color && r.color !== '#000000' ? readableRoleColor(r.color) : '#99aab5'}"></span>` : `<img src="${r.avatar}" alt="" />`}
        <span class="mention-label">${escapeHtml(r.label)}</span>
        <span class="mention-tag mention-tag-${r.type}">${r.type === 'role' ? 'Role' : 'User'}</span>
      </div>`
      )
      .join('');
    document.body.appendChild(dropdown);
    const rect = input.getBoundingClientRect();
    dropdown.style.left = `${rect.left}px`;
    dropdown.style.top = `${rect.bottom + 4}px`;
    dropdown.style.width = `${Math.max(rect.width, 220)}px`;
    dropdown.querySelectorAll('[data-id]').forEach((row) => {
      row.addEventListener('mousedown', (e) => {
        e.preventDefault();
        select(row.dataset.type, row.dataset.id);
      });
    });
  }

  input.addEventListener('input', () => {
    const value = input.value;
    const caret = input.selectionStart;
    const textBeforeCaret = value.slice(0, caret);
    const foundAt = textBeforeCaret.lastIndexOf('@');
    if (foundAt === -1 || /\s/.test(textBeforeCaret.slice(foundAt + 1))) {
      close();
      return;
    }
    atIndex = foundAt;
    const query = textBeforeCaret.slice(foundAt + 1);
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(async () => {
      if (!previewGuildId) return;
      const membersRes = await previewApi(`/api/members?search=${encodeURIComponent(query)}`);
      const members = membersRes.ok ? await membersRes.json() : [];
      const matchingRoles = query ? previewRolesCache.filter((r) => r.name.toLowerCase().includes(query.toLowerCase())) : previewRolesCache;
      render(members, matchingRoles.slice(0, 5));
    }, 200);
  });
  input.addEventListener('blur', () => setTimeout(close, 150));
}
wirePreviewMentionAutocomplete();

async function refreshPreviewMembers(query) {
  const container = document.getElementById('preview-member-list');
  if (!previewGuildId) return;
  const res = await previewApi(`/api/members?search=${encodeURIComponent(query || '')}`);
  if (!res.ok) return;
  const members = await res.json();

  container.innerHTML = members
    .map((m) => {
      const roleChips = previewRolesCache
        .map((r) => {
          const has = m.roles.some((mr) => mr.id === r.id);
          return `<span class="server-preview-role-chip ${has ? 'has-role' : ''}" style="color:${has ? readableRoleColor(r.color) : ''}" data-preview-role-toggle data-user="${m.id}" data-role="${r.id}" data-has="${has}">${escapeHtml(r.name)}</span>`;
        })
        .join('');
      return `
        <div class="server-preview-member">
          <div class="server-preview-member-name">${escapeHtml(m.tag)}${m.bot ? ' 🤖' : ''}</div>
          <div>${roleChips}</div>
          ${
            m.bot
              ? ''
              : `<div class="server-preview-member-actions">
                  <button type="button" data-preview-mod="timeout" data-user="${m.id}">Timeout 10m</button>
                  <button type="button" data-preview-mod="kick" data-user="${m.id}">Kick</button>
                  <button type="button" class="danger" data-preview-mod="ban" data-user="${m.id}">Ban</button>
                </div>`
          }
        </div>`;
    })
    .join('');

  container.querySelectorAll('[data-preview-role-toggle]').forEach((chip) => {
    chip.addEventListener('click', async () => {
      const hasRole = chip.dataset.has === 'true';
      const res = await previewApi(hasRole ? '/api/roles/remove' : '/api/roles/add', {
        method: 'POST',
        body: JSON.stringify({ userId: chip.dataset.user, roleId: chip.dataset.role }),
      });
      if (res.ok) refreshPreviewMembers(document.getElementById('preview-member-search').value);
    });
  });

  container.querySelectorAll('[data-preview-mod]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.dataset.previewMod;
      const userId = btn.dataset.user;
      if (action === 'ban' && !confirm('Ban this member?')) return;
      if (action === 'kick' && !confirm('Kick this member?')) return;
      const path = action === 'timeout' ? '/api/moderation/timeout' : `/api/moderation/${action}`;
      const body = action === 'timeout' ? { userId, minutes: 10, reason: 'Owner server preview' } : { userId, reason: 'Owner server preview' };
      const res = await previewApi(path, { method: 'POST', body: JSON.stringify(body) });
      const feedback = document.getElementById('preview-feedback');
      if (res.ok) {
        setFeedback(feedback, `${action} applied.`, true);
        if (action === 'kick' || action === 'ban') refreshPreviewMembers(document.getElementById('preview-member-search').value);
      } else {
        const data = await res.json().catch(() => ({}));
        setFeedback(feedback, data.error || `Failed to ${action}.`, false);
      }
    });
  });
}

let previewMemberSearchTimer = null;
document.getElementById('preview-member-search')?.addEventListener('input', (e) => {
  clearTimeout(previewMemberSearchTimer);
  previewMemberSearchTimer = setTimeout(() => refreshPreviewMembers(e.target.value), 300);
});

async function loadAdminOverview() {
  const res = await api('/api/admin/overview');
  if (!res.ok) {
    // Server-side gate said no — bounce out immediately, this session isn't
    // (or is no longer) the owner, no matter what the client-side UI showed.
    logout();
    return;
  }
  const data = await res.json();
  adminGuildsCache = data.guilds;
  populatePreviewGuildOptions();

  document.getElementById('admin-total-guilds').textContent = data.totalGuilds;
  document.getElementById('admin-total-members').textContent = data.totalMembers.toLocaleString();
  document.getElementById('admin-bot-ping').textContent = data.botPing;
  document.getElementById('admin-bot-uptime').textContent = formatUptime(data.botUptimeMs);
  document.getElementById('admin-watermark-toggle').checked = !!data.watermarkDisabled;

  const announceGuildSelect = document.getElementById('admin-announce-guild');
  const previousChoice = announceGuildSelect.value;
  announceGuildSelect.innerHTML =
    '<option value="">— select a server —</option>' +
    data.guilds.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}</option>`).join('');
  if (previousChoice && data.guilds.some((g) => g.id === previousChoice)) announceGuildSelect.value = previousChoice;

  const list = document.getElementById('admin-guild-list');
  list.innerHTML = data.guilds
    .map((g) => {
      const icon = g.icon
        ? `<img src="${g.icon}" class="list-avatar" alt="" />`
        : `<div class="list-avatar guild-fallback-icon" style="display:flex;align-items:center;justify-content:center;">${escapeHtml(g.name.slice(0, 1).toUpperCase())}</div>`;
      return `
        <div class="list-row">
          ${icon}
          <div class="list-main">
            <div class="list-title">${escapeHtml(g.name)}</div>
            <div class="list-sub"><span>${g.memberCount.toLocaleString()} members</span><span>Boost tier ${g.boostTier}</span></div>
          </div>
          <label class="toggle-switch" title="Hide the Emerald watermark on this server's embeds only (announcements/broadcasts always keep it)">
            <input type="checkbox" data-admin-guild-watermark="${g.id}" ${g.watermarkDisabled ? 'checked' : ''} />
            <span class="toggle-slider"></span>
          </label>
          <div class="list-actions">
            <button class="secondary-button" data-admin-manage="${g.id}">Manage</button>
            <button class="danger-button" data-admin-leave="${g.id}" data-admin-leave-name="${escapeHtml(g.name)}">Leave</button>
          </div>
        </div>`;
    })
    .join('');

  list.querySelectorAll('[data-admin-guild-watermark]').forEach((input) => {
    input.addEventListener('change', async () => {
      const guildId = input.dataset.adminGuildWatermark;
      const disabled = input.checked;
      const res = await api(`/api/admin/guilds/${guildId}/watermark`, { method: 'POST', body: JSON.stringify({ disabled }) });
      if (!res.ok) input.checked = !disabled; // revert on failure
    });
  });

  list.querySelectorAll('[data-admin-leave]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(`Remove the bot from "${btn.dataset.adminLeaveName}"? It will need to be re-invited to come back.`)) return;
      const res = await api(`/api/admin/guilds/${btn.dataset.adminLeave}`, { method: 'DELETE' });
      if (res.ok) loadAdminOverview();
      else alert('Failed to leave that server — try again.');
    });
  });

  list.querySelectorAll('[data-admin-manage]').forEach((btn) => {
    btn.addEventListener('click', () => {
      leaveAdminTab();
      selectedGuildId = btn.dataset.adminManage;
      initialized = false;
      init();
      document.querySelector('.nav-button[data-tab="overview"]').click();
    });
  });
}

document.getElementById('admin-watermark-toggle').addEventListener('change', async (e) => {
  const feedback = document.getElementById('admin-watermark-feedback');
  const disabled = e.target.checked;
  const res = await api('/api/admin/watermark', { method: 'POST', body: JSON.stringify({ disabled }) });
  if (res.ok) {
    setFeedback(feedback, disabled ? 'Watermark hidden bot-wide until you switch this back off.' : 'Watermark restored on every server.', true);
  } else {
    e.target.checked = !disabled; // revert the visual toggle, the server didn't accept it
    setFeedback(feedback, 'Failed to save — try again.', false);
  }
});

// ---------- Admin: global feature kill-switch ----------

async function refreshGlobalFeatures() {
  const res = await api('/api/admin/global-features');
  if (!res.ok) return;
  const list = await res.json();
  const el = document.getElementById('admin-global-features');

  el.innerHTML = list
    .map(
      (f) => `
      <div class="toggle-row">
        <div>
          <div class="toggle-label">${escapeHtml(f.label)}</div>
          <div class="muted small">${escapeHtml(f.description)}</div>
        </div>
        <label class="toggle-switch">
          <input type="checkbox" data-global-feature-key="${f.key}" ${f.enabled ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
      </div>`
    )
    .join('');

  el.querySelectorAll('[data-global-feature-key]').forEach((input) => {
    input.addEventListener('change', async () => {
      const key = input.dataset.globalFeatureKey;
      const enabled = input.checked;
      const res = await api(`/api/admin/global-features/${key}/toggle`, { method: 'POST', body: JSON.stringify({ enabled }) });
      if (!res.ok) input.checked = !enabled; // revert on failure
    });
  });
}

// ---------- Admin: blocked users ----------

async function refreshBlockedUsers() {
  const res = await api('/api/admin/blocked-users');
  if (!res.ok) return;
  const { blockedUserIds } = await res.json();
  const el = document.getElementById('admin-blocked-users-list');

  if (blockedUserIds.length === 0) {
    el.innerHTML = '<span class="empty-hint">No one is blocked.</span>';
    return;
  }

  el.innerHTML = blockedUserIds
    .map(
      (id) => `
      <div class="list-row">
        <div class="list-main"><div class="list-title">User ID: ${escapeHtml(id)}</div></div>
        <div class="list-actions">
          <button class="secondary-button" data-unblock-user-id="${escapeHtml(id)}">Unblock</button>
        </div>
      </div>`
    )
    .join('');

  el.querySelectorAll('[data-unblock-user-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/admin/blocked-users/${btn.dataset.unblockUserId}`, { method: 'DELETE' });
      refreshBlockedUsers();
    });
  });
}

document.getElementById('admin-block-user-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('admin-block-user-feedback');
  const input = document.getElementById('admin-block-user-id');
  const userId = input.value.trim();

  if (!/^\d{15,25}$/.test(userId)) {
    setFeedback(feedback, 'Enter a valid Discord user ID (right-click their name in Discord → Copy User ID, Developer Mode must be on).', false);
    return;
  }
  if (!confirm(`Block user ID ${userId} from logging into the dashboard?`)) return;

  const res = await api('/api/admin/blocked-users', { method: 'POST', body: JSON.stringify({ userId }) });
  if (res.ok) {
    setFeedback(feedback, 'Blocked.', true);
    input.value = '';
    refreshBlockedUsers();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
});

// ---------- Admin: grant VIP ----------

async function refreshVipAdmin() {
  const res = await api('/api/admin/vip/guilds');
  if (!res.ok) return;
  const { guilds } = await res.json();

  const select = document.getElementById('admin-vip-guild');
  const previousChoice = select.value;
  select.innerHTML =
    '<option value="">— select a server —</option>' +
    guilds.map((g) => `<option value="${escapeHtml(g.id)}">${escapeHtml(g.name)}${g.vip.active ? ' 👑' : ''}</option>`).join('');
  if (previousChoice && guilds.some((g) => g.id === previousChoice)) select.value = previousChoice;

  const list = document.getElementById('admin-vip-guild-list');
  list.innerHTML = guilds
    .map((g) => {
      const statusText = g.vip.active
        ? '<span class="toggle-label" style="color:#f0b132;">👑 VIP active</span>'
        : g.pendingLink
        ? `<span class="muted small">Link pending — expires ${new Date(g.pendingLink.expiresAt).toLocaleString()}</span>`
        : '<span class="muted small">Not VIP</span>';
      return `
        <div class="list-row">
          <div class="list-main">
            <div class="list-title">${escapeHtml(g.name)}</div>
            <div class="list-sub">${statusText}</div>
          </div>
          <div class="list-actions">
            ${g.vip.active ? `<button class="danger-button" data-vip-revoke="${g.id}" data-vip-revoke-name="${escapeHtml(g.name)}">Revoke VIP</button>` : ''}
          </div>
        </div>`;
    })
    .join('');

  list.querySelectorAll('[data-vip-revoke]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(`Revoke VIP from "${btn.dataset.vipRevokeName}"? Their VIP section (badges, aliases, scheduled announcements) stays saved but becomes inaccessible until VIP is granted again.`)) return;
      const res = await api(`/api/admin/vip/guilds/${btn.dataset.vipRevoke}/revoke`, { method: 'POST' });
      if (res.ok) refreshVipAdmin();
    });
  });
}

document.getElementById('admin-vip-generate-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('admin-vip-feedback');
  const guildId = document.getElementById('admin-vip-guild').value;
  if (!guildId) {
    setFeedback(feedback, 'Select a server first.', false);
    return;
  }
  const res = await api(`/api/admin/vip/guilds/${guildId}/link`, { method: 'POST' });
  const data = await res.json();
  if (res.ok) {
    try {
      await navigator.clipboard.writeText(data.url);
      setFeedback(feedback, `Link copied to clipboard — valid until ${new Date(data.expiresAt).toLocaleString()}.`, true);
    } catch {
      setFeedback(feedback, `Link (valid until ${new Date(data.expiresAt).toLocaleString()}): ${data.url}`, true);
    }
    refreshVipAdmin();
  } else {
    setFeedback(feedback, data.error || 'Failed to generate link.', false);
  }
});

document.getElementById('admin-announce-guild').addEventListener('change', async (e) => {
  const channelSelect = document.getElementById('admin-announce-channel');
  const guildId = e.target.value;
  if (!guildId) {
    channelSelect.innerHTML = '<option value="">— select a server first —</option>';
    return;
  }
  channelSelect.innerHTML = '<option value="">Loading channels…</option>';
  const res = await api(`/api/admin/guilds/${guildId}/channels`);
  if (!res.ok) {
    channelSelect.innerHTML = '<option value="">Failed to load channels</option>';
    return;
  }
  const { channels } = await res.json();
  channelSelect.innerHTML =
    '<option value="">— select a channel —</option>' +
    channels.map((c) => `<option value="${escapeHtml(c.id)}">#${escapeHtml(c.name)}</option>`).join('');
});

document.getElementById('admin-announce-send').addEventListener('click', async () => {
  const feedback = document.getElementById('admin-announce-feedback');
  const guildId = document.getElementById('admin-announce-guild').value;
  const channelId = document.getElementById('admin-announce-channel').value;
  const title = document.getElementById('admin-announce-title').value.trim();
  const message = document.getElementById('admin-announce-message').value.trim();

  if (!guildId || !channelId || !title || !message) {
    setFeedback(feedback, 'Pick a server and channel, and fill in both title and message.', false);
    return;
  }
  const guildName = document.getElementById('admin-announce-guild').selectedOptions[0]?.textContent || 'this server';
  const channelName = document.getElementById('admin-announce-channel').selectedOptions[0]?.textContent || 'the selected channel';
  if (!confirm(`Send this official announcement to ${channelName} in ${guildName}? This posts immediately and can't be unsent automatically.`)) return;

  const btn = document.getElementById('admin-announce-send');
  btn.disabled = true;
  const res = await api('/api/admin/announcement', { method: 'POST', body: JSON.stringify({ guildId, channelId, title, message }) });
  btn.disabled = false;
  if (res.ok) {
    setFeedback(feedback, 'Official announcement sent.', true);
    document.getElementById('admin-announce-title').value = '';
    document.getElementById('admin-announce-message').value = '';
  } else {
    const err = await res.json().catch(() => ({}));
    setFeedback(feedback, err.error || 'Failed to send — try again.', false);
  }
});

document.getElementById('admin-broadcast-send').addEventListener('click', async () => {
  const feedback = document.getElementById('admin-broadcast-feedback');
  const resultsEl = document.getElementById('admin-broadcast-results');
  const title = document.getElementById('admin-broadcast-title').value.trim();
  const message = document.getElementById('admin-broadcast-message').value.trim();

  if (!title || !message) {
    setFeedback(feedback, 'Fill in both title and message.', false);
    return;
  }
  if (!confirm('Send this official announcement to EVERY server the bot is in, right now? This can\'t be unsent automatically.')) return;

  const btn = document.getElementById('admin-broadcast-send');
  btn.disabled = true;
  setFeedback(feedback, 'Sending…', true);
  const res = await api('/api/admin/broadcast', { method: 'POST', body: JSON.stringify({ title, message }) });
  btn.disabled = false;

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    setFeedback(feedback, err.error || 'Failed to send — try again.', false);
    return;
  }

  const { results } = await res.json();
  const okCount = results.filter((r) => r.ok).length;
  setFeedback(feedback, `Sent to ${okCount}/${results.length} server(s).`, okCount === results.length);
  document.getElementById('admin-broadcast-title').value = '';
  document.getElementById('admin-broadcast-message').value = '';

  resultsEl.innerHTML = results
    .map(
      (r) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">${r.ok ? '✅' : '❌'} ${escapeHtml(r.guildName)}</div>
          <div class="list-sub">${r.ok ? `Sent to #${escapeHtml(r.channelName)}` : escapeHtml(r.error || 'Failed')}</div>
        </div>
      </div>`
    )
    .join('');
});

// ---------- VIP ----------
// The whole section (nav button + tab content) only ever shows up for a
// server that actually has VIP — granted from the owner's Admin panel, see
// refreshVipAdmin() above. Everything under here 403s server-side too
// (requireVip in dashboard.js), this client-side hide is just so a non-VIP
// server's admins don't see a tab full of buttons that would all fail.

async function refreshVipTab() {
  const navBtn = document.getElementById('vip-nav-button');
  const res = await api('/api/vip/status');
  if (!res.ok) {
    navBtn.classList.add('hidden');
    vipActive = false;
    document.body.classList.remove('vip-theme');
    return;
  }
  const state = await res.json();
  navBtn.classList.toggle('hidden', !state.active);
  document.getElementById('vip-locked').classList.toggle('hidden', state.active);
  document.getElementById('vip-unlocked').classList.toggle('hidden', !state.active);
  // Whole-dashboard gold theme for a VIP server — see style.css's
  // .vip-theme block. Icons are untouched (same SVGs everywhere); only
  // the accent color tokens they and everything else already reference
  // change, so this is a reskin, not a redesign.
  document.body.classList.toggle('vip-theme', state.active);
  const wasVip = vipActive;
  vipActive = state.active;
  if (wasVip !== vipActive) renderTicketPanels(); // show/hide the VIP "Edit Panel" button immediately
  if (!state.active) return;

  refreshVipBadges();
  refreshVipAliases();
  refreshVipAnnouncements();
  refreshVipPlaylists();
  refreshVip247();
  refreshVipPersona();
  refreshVipRatings();
}

async function refreshVipBadges() {
  const res = await api('/api/vip/badges');
  if (!res.ok) return;
  const { badges, assignments } = await res.json();

  const list = document.getElementById('vip-badge-list');
  list.innerHTML = badges.length
    ? badges
        .map(
          (b) => `
        <div class="list-row">
          <div class="list-main"><div class="list-title">${b.emoji} ${escapeHtml(b.label)}</div></div>
          <div class="list-actions"><button class="danger-button" data-vip-badge-delete="${b.id}">Delete</button></div>
        </div>`
        )
        .join('')
    : '<span class="empty-hint">No badges yet.</span>';
  list.querySelectorAll('[data-vip-badge-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this badge? It will be removed from anyone who has it.')) return;
      await api(`/api/vip/badges/${btn.dataset.vipBadgeDelete}`, { method: 'DELETE' });
      refreshVipBadges();
    });
  });

  const select = document.getElementById('vip-badge-assign-select');
  select.innerHTML = badges.length
    ? badges.map((b) => `<option value="${b.id}">${b.emoji} ${escapeHtml(b.label)}</option>`).join('')
    : '<option value="">— create a badge first —</option>';

  const assignEl = document.getElementById('vip-badge-assignments');
  assignEl.innerHTML = assignments.length
    ? assignments
        .map(
          (a) => `
        <div class="list-row">
          <div class="list-main">
            <div class="list-title">User ID: ${escapeHtml(a.userId)}</div>
            <div class="list-sub">${a.badges.map((b) => b.emoji).join(' ')}</div>
          </div>
          <div class="list-actions">${a.badges
            .map((b) => `<button class="secondary-button" data-vip-badge-unassign="${b.id}" data-vip-badge-unassign-user="${escapeHtml(a.userId)}">Remove ${b.emoji}</button>`)
            .join('')}</div>
        </div>`
        )
        .join('')
    : '<span class="empty-hint">No badges assigned yet.</span>';
  assignEl.querySelectorAll('[data-vip-badge-unassign]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/vip/badges/${btn.dataset.vipBadgeUnassign}/unassign`, {
        method: 'POST',
        body: JSON.stringify({ userId: btn.dataset.vipBadgeUnassignUser }),
      });
      refreshVipBadges();
    });
  });
}

document.getElementById('vip-badge-create-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('vip-badge-feedback');
  const emoji = document.getElementById('vip-badge-emoji').value.trim();
  const label = document.getElementById('vip-badge-label').value.trim();
  if (!emoji || !label) {
    setFeedback(feedback, 'Emoji and label are required.', false);
    return;
  }
  const res = await api('/api/vip/badges', { method: 'POST', body: JSON.stringify({ emoji, label }) });
  const data = await res.json();
  if (res.ok) {
    setFeedback(feedback, 'Badge created.', true);
    document.getElementById('vip-badge-emoji').value = '';
    document.getElementById('vip-badge-label').value = '';
    refreshVipBadges();
  } else {
    setFeedback(feedback, data.error || 'Failed to create badge.', false);
  }
});

document.getElementById('vip-badge-assign-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('vip-badge-assign-feedback');
  const userId = document.getElementById('vip-badge-assign-user').value.trim();
  const badgeId = document.getElementById('vip-badge-assign-select').value;
  if (!userId || !badgeId) {
    setFeedback(feedback, 'Pick a member and a badge.', false);
    return;
  }
  const res = await api(`/api/vip/badges/${badgeId}/assign`, { method: 'POST', body: JSON.stringify({ userId }) });
  const data = await res.json();
  if (res.ok) {
    setFeedback(feedback, 'Badge assigned.', true);
    document.getElementById('vip-badge-assign-user').value = '';
    refreshVipBadges();
  } else {
    setFeedback(feedback, data.error || 'Failed to assign badge.', false);
  }
});

async function refreshVipAliases() {
  const res = await api('/api/vip/aliases');
  if (!res.ok) return;
  const { aliases, commands } = await res.json();

  const select = document.getElementById('vip-alias-command');
  select.innerHTML = commands.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');

  const list = document.getElementById('vip-alias-list');
  const entries = Object.entries(aliases);
  list.innerHTML = entries.length
    ? entries
        .map(
          ([alias, base]) => `
        <div class="list-row">
          <div class="list-main"><div class="list-title">${escapeHtml(alias)} → ${escapeHtml(base)}</div></div>
          <div class="list-actions"><button class="danger-button" data-vip-alias-delete="${escapeHtml(alias)}">Delete</button></div>
        </div>`
        )
        .join('')
    : '<span class="empty-hint">No aliases yet.</span>';
  list.querySelectorAll('[data-vip-alias-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/vip/aliases/${encodeURIComponent(btn.dataset.vipAliasDelete)}`, { method: 'DELETE' });
      refreshVipAliases();
    });
  });
}

document.getElementById('vip-alias-create-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('vip-alias-feedback');
  const alias = document.getElementById('vip-alias-name').value.trim();
  const command = document.getElementById('vip-alias-command').value;
  if (!alias || !command) {
    setFeedback(feedback, 'Alias and command are required.', false);
    return;
  }
  const res = await api('/api/vip/aliases', { method: 'POST', body: JSON.stringify({ alias, command }) });
  const data = await res.json();
  if (res.ok) {
    setFeedback(feedback, 'Alias saved.', true);
    document.getElementById('vip-alias-name').value = '';
    refreshVipAliases();
  } else {
    setFeedback(feedback, data.error || 'Failed to save alias.', false);
  }
});

async function refreshVipAnnouncements() {
  const res = await api('/api/vip/announcements');
  if (!res.ok) return;
  const { list: entries } = await res.json();

  const el = document.getElementById('vip-announce-list');
  el.innerHTML = entries.length
    ? entries
        .map(
          (e) => `
        <div class="list-row">
          <div class="list-main">
            <div class="list-title">${escapeHtml(e.title)}</div>
            <div class="list-sub">${e.active ? `Next: ${new Date(e.sendAt).toLocaleString()}${e.repeat !== 'none' ? ` (${e.repeat})` : ''}` : 'Sent'}</div>
          </div>
          <div class="list-actions"><button class="danger-button" data-vip-announce-delete="${e.id}">Delete</button></div>
        </div>`
        )
        .join('')
    : '<span class="empty-hint">Nothing scheduled.</span>';
  el.querySelectorAll('[data-vip-announce-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/vip/announcements/${btn.dataset.vipAnnounceDelete}`, { method: 'DELETE' });
      refreshVipAnnouncements();
    });
  });
}

document.getElementById('vip-announce-create-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('vip-announce-feedback');
  const channelId = document.getElementById('vip-announce-channel').value;
  const title = document.getElementById('vip-announce-title').value.trim();
  const description = document.getElementById('vip-announce-description').value.trim();
  const color = document.getElementById('vip-announce-color').value;
  const timeVal = document.getElementById('vip-announce-time').value;
  const repeat = document.getElementById('vip-announce-repeat').value;

  if (!channelId || !title || !description || !timeVal) {
    setFeedback(feedback, 'Fill in channel, title, message, and time.', false);
    return;
  }
  const sendAtISO = new Date(timeVal).toISOString();

  const res = await api('/api/vip/announcements', {
    method: 'POST',
    body: JSON.stringify({ channelId, title, description, color, sendAtISO, repeat }),
  });
  const data = await res.json();
  if (res.ok) {
    setFeedback(feedback, 'Scheduled.', true);
    document.getElementById('vip-announce-title').value = '';
    document.getElementById('vip-announce-description').value = '';
    document.getElementById('vip-announce-time').value = '';
    refreshVipAnnouncements();
  } else {
    setFeedback(feedback, data.error || 'Failed to schedule.', false);
  }
});

async function refreshVipPlaylists() {
  const res = await api('/api/vip/playlists');
  if (!res.ok) return;
  const { list: playlists } = await res.json();

  const el = document.getElementById('vip-playlist-list');
  el.innerHTML = playlists.length
    ? playlists
        .map(
          (p) => `
        <div class="list-row" style="flex-direction:column; align-items:stretch; gap:8px;">
          <div class="list-main" style="display:flex; justify-content:space-between; align-items:center;">
            <div class="list-title">${escapeHtml(p.name)} <span class="muted small">(${p.queries.length} tracks)</span></div>
            <button class="danger-button" data-vip-playlist-delete="${p.id}">Delete Playlist</button>
          </div>
          <div>
            ${p.queries
              .map(
                (q, i) => `
              <div class="list-row">
                <div class="list-main"><div class="list-title">${i + 1}. ${escapeHtml(q)}</div></div>
                <div class="list-actions"><button class="secondary-button" data-vip-track-delete="${p.id}" data-vip-track-index="${i}">Remove</button></div>
              </div>`
              )
              .join('') || '<span class="empty-hint">No tracks yet.</span>'}
          </div>
          <div class="row">
            <input type="text" placeholder="Song name or link…" data-vip-track-add-input="${p.id}" />
            <button class="secondary-button" data-vip-track-add-btn="${p.id}">Add Track</button>
          </div>
        </div>`
        )
        .join('')
    : '<span class="empty-hint">No playlists yet.</span>';

  el.querySelectorAll('[data-vip-playlist-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm('Delete this playlist?')) return;
      await api(`/api/vip/playlists/${btn.dataset.vipPlaylistDelete}`, { method: 'DELETE' });
      refreshVipPlaylists();
    });
  });
  el.querySelectorAll('[data-vip-track-delete]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/vip/playlists/${btn.dataset.vipTrackDelete}/tracks/${btn.dataset.vipTrackIndex}`, { method: 'DELETE' });
      refreshVipPlaylists();
    });
  });
  el.querySelectorAll('[data-vip-track-add-btn]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const playlistId = btn.dataset.vipTrackAddBtn;
      const input = el.querySelector(`[data-vip-track-add-input="${playlistId}"]`);
      const query = input.value.trim();
      if (!query) return;
      const res = await api(`/api/vip/playlists/${playlistId}/tracks`, { method: 'POST', body: JSON.stringify({ query }) });
      if (res.ok) refreshVipPlaylists();
    });
  });
}

document.getElementById('vip-playlist-create-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('vip-playlist-feedback');
  const input = document.getElementById('vip-playlist-name');
  const name = input.value.trim();
  if (!name) {
    setFeedback(feedback, 'A playlist name is required.', false);
    return;
  }
  const res = await api('/api/vip/playlists', { method: 'POST', body: JSON.stringify({ name }) });
  const data = await res.json();
  if (res.ok) {
    setFeedback(feedback, 'Playlist created.', true);
    input.value = '';
    refreshVipPlaylists();
  } else {
    setFeedback(feedback, data.error || 'Failed to create playlist.', false);
  }
});

async function refreshVip247() {
  const res = await api('/api/music/settings');
  if (!res.ok) return;
  const { settings } = await res.json();
  document.getElementById('vip-247-toggle').checked = !!settings.vip247;
}

document.getElementById('vip-247-toggle').addEventListener('change', async (e) => {
  const feedback = document.getElementById('vip-247-feedback');
  const enabled = e.target.checked;
  const res = await api('/api/vip/music/247', { method: 'POST', body: JSON.stringify({ enabled }) });
  if (res.ok) {
    setFeedback(feedback, enabled ? '24/7 mode enabled.' : '24/7 mode disabled.', true);
  } else {
    e.target.checked = !enabled;
    setFeedback(feedback, 'Failed to save — try again.', false);
  }
});

async function refreshVipPersona() {
  const res = await api('/api/vip/persona');
  if (!res.ok) return;
  const data = await res.json();
  document.getElementById('vip-persona-input').value = data.instructions || '';
}

document.getElementById('vip-persona-save-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('vip-persona-feedback');
  const instructions = document.getElementById('vip-persona-input').value.trim();
  const res = await api('/api/vip/persona', { method: 'POST', body: JSON.stringify({ instructions }) });
  const data = await res.json();
  if (res.ok) {
    setFeedback(feedback, 'Persona saved.', true);
  } else {
    setFeedback(feedback, data.error || 'Failed to save.', false);
  }
});

async function refreshVipRatings() {
  const res = await api('/api/vip/ticket-ratings');
  if (!res.ok) return;
  const data = await res.json();

  document.getElementById('vip-rating-average').textContent = data.average != null ? `${'⭐'.repeat(Math.round(data.average))} ${data.average.toFixed(1)} / 5 (${data.count} rating${data.count === 1 ? '' : 's'})` : 'No ratings yet';

  const list = document.getElementById('vip-rating-list');
  list.innerHTML = data.recent.length
    ? data.recent
        .map(
          (r) => `
        <div class="list-row">
          <div class="list-main">
            <div class="list-title">Ticket #${r.number} — ${escapeHtml(r.userTag)}</div>
            <div class="list-sub">${'⭐'.repeat(r.rating)} — ${timeAgo(r.ratedAt)}</div>
          </div>
        </div>`
        )
        .join('')
    : '<span class="empty-hint">No ratings yet.</span>';
}

document.getElementById('vip-analytics-export-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('vip-analytics-feedback');
  const res = await api('/api/vip/analytics/export.csv');
  if (!res.ok) {
    setFeedback(feedback, 'Failed to export — try again.', false);
    return;
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `analytics-${selectedGuildId}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  setFeedback(feedback, 'Downloaded.', true);
});

// ---------- Init ----------

let initialized = false;

function init() {
  document.getElementById('topbar-avatar').src = me.avatar;
  document.getElementById('topbar-username').textContent = me.username;
  document.getElementById('admin-nav-button').classList.toggle('hidden', !me.isOwner);
  document.getElementById('ai-model-select').classList.toggle('hidden', !me.isOwner);
  refreshGuildSelect();

  if (initialized) {
    refreshEverything();
    return;
  }
  initialized = true;

  setupTabs();
  document.getElementById('guild-select').addEventListener('change', switchGuildInline);

  populateChannelSelect(document.getElementById('channel-select'));
  populateChannelSelect(document.getElementById('purge-channel'));
  populateChannelSelect(document.getElementById('slowmode-channel'));
  populateChannelSelect(document.getElementById('poll-channel'));
  populateChannelSelect(document.getElementById('sticky-channel'));
  populateChannelSelect(document.getElementById('giveaway-channel'));
  populateChannelSelect(document.getElementById('reminder-channel'));
  populateChannelSelect(document.getElementById('stream-alert-channel'));
  populateRoleSelect(document.getElementById('stream-alert-role'), { withNone: true, withEveryone: true });
  populateChannelSelect(document.getElementById('bridge-channel'));
  populateChannelSelect(document.getElementById('fun-channel'));
  populateChannelSelect(document.getElementById('rr-channel'));
  populateChannelSelect(document.getElementById('verification-channel'));
  populateChannelSelect(document.getElementById('vip-announce-channel'));
  populateRoleSelect(document.getElementById('rr-role'));
  Promise.all([
    populateChannelSelect(document.getElementById('settings-counting-channel'), { withNone: true }),
    populateChannelSelect(document.getElementById('settings-modlogs-channel'), { withNone: true }),
    populateChannelSelect(document.getElementById('settings-announcements-channel'), { withNone: true }),
    populateChannelSelect(document.getElementById('settings-levelup-channel'), { withNone: true }),
    populateRoleSelect(document.getElementById('settings-member-role'), { withNone: true }),
    populateRoleSelect(document.getElementById('settings-giveaway-ping-role'), { withNone: true }),
    populateRoleSelect(document.getElementById('settings-announcement-ping-role'), { withNone: true }),
  ]).then(refreshGuildSettings);

  Promise.all([
    populateChannelSelect(document.getElementById('joinmsg-channel'), { withNone: true }),
    populateChannelSelect(document.getElementById('leavemsg-channel'), { withNone: true }),
  ]).then(refreshJoinLeaveConfig);

  populateChannelSelect(document.getElementById('ticket-post-channel'));
  Promise.all([
    populateCategorySelect(document.getElementById('ticket-closed-category'), { withNone: true }),
    populateCategorySelect(document.getElementById('ticket-panel-category'), { withNone: true }),
    populateRoleSelect(document.getElementById('ticket-support-role-1'), { withNone: true }),
    populateRoleSelect(document.getElementById('ticket-support-role-2'), { withNone: true }),
    populateRoleSelect(document.getElementById('ticket-support-role-3'), { withNone: true }),
  ]).then(refreshTicketConfig);
  populateChannelSelect(document.getElementById('appeals-notify-channel'), { withNone: true }).then(refreshAppealsConfig);
  createMenuOptionsEditor(document.getElementById('ticket-panel-menu-options'), []).then((editor) => { newPanelMenuEditor = editor; });

  refreshMusicSettings();

  refreshEverything();

  setInterval(refreshStatus, 5000);
  setInterval(refreshActivity, 8000);
  setInterval(refreshAuditLog, 6000);
  setInterval(refreshCountingState, 6000);
  setInterval(refreshLeaderboard, 15000);
  setInterval(refreshGiveaways, 10000);
  setInterval(refreshReminders, 10000);
  setInterval(refreshStreamAlerts, 20000);
  setInterval(refreshBridges, 20000);
  setInterval(refreshInsights, 20000);
  setInterval(refreshOpenTickets, 10000);
  setInterval(refreshClosedTickets, 15000);
  setInterval(refreshTicketStats, 20000);
  setInterval(refreshMusicStatus, 5000);
  setInterval(refreshMusicHistory, 20000);

  document.getElementById('send-button').addEventListener('click', sendMessage);
  document.getElementById('purge-btn').addEventListener('click', purgeMessages);
  document.getElementById('slowmode-btn').addEventListener('click', applySlowmode);
  document.getElementById('member-search-btn').addEventListener('click', () => {
    refreshMembers(document.getElementById('member-search').value.trim());
  });
  document.getElementById('member-search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') refreshMembers(document.getElementById('member-search').value.trim());
  });
  document.getElementById('counting-reset-btn').addEventListener('click', resetCounting);
  document.getElementById('dm-button').addEventListener('click', sendDm);
  document.getElementById('poll-add-option').addEventListener('click', addPollOption);
  document.getElementById('poll-create-btn').addEventListener('click', createPoll);
  document.getElementById('warn-btn').addEventListener('click', warnMember);
  document.getElementById('sticky-btn').addEventListener('click', setSticky);
  document.getElementById('autoresponse-btn').addEventListener('click', addAutoResponse);
  document.getElementById('giveaway-btn').addEventListener('click', startGiveaway);
  document.getElementById('reminder-btn').addEventListener('click', scheduleReminder);
  document.getElementById('stream-alert-btn').addEventListener('click', addStreamAlert);
  document.getElementById('stream-alert-platform').addEventListener('change', updateStreamAlertPlatformFields);
  document.getElementById('bridge-link-btn').addEventListener('click', linkBridge);
  document.getElementById('automod-save-btn').addEventListener('click', saveAutomod);
  document.getElementById('lockdown-on-btn').addEventListener('click', () => setLockdown(true));
  document.getElementById('lockdown-off-btn').addEventListener('click', () => setLockdown(false));
  document.getElementById('verification-save-btn').addEventListener('click', saveVerification);
  document.getElementById('verification-post-btn').addEventListener('click', postVerification);
  document.getElementById('rr-btn').addEventListener('click', createReactionRole);
  document.getElementById('cmd-prefix-save-btn').addEventListener('click', saveCommandPrefix);
  document.getElementById('cmd-search').addEventListener('input', () => renderCommandList());
  document.getElementById('settings-save-btn').addEventListener('click', saveGuildSettings);
  document.getElementById('joinleave-save-btn').addEventListener('click', saveJoinLeaveConfig);
  document.getElementById('ticket-config-save-btn').addEventListener('click', saveTicketConfig);
  document.getElementById('appeals-config-save-btn').addEventListener('click', saveAppealsConfig);
  document.getElementById('translate-save-btn').addEventListener('click', saveTranslateConfig);
  document.getElementById('ticket-panel-add-btn').addEventListener('click', addTicketPanel);
  document.getElementById('ticket-panel-menu-editor-save').addEventListener('click', saveMenuOptionsEditor);
  document.getElementById('ticket-panel-menu-editor-cancel').addEventListener('click', cancelMenuOptionsEditor);
  document.getElementById('ticket-panel-full-editor-save').addEventListener('click', saveFullPanelEditor);
  document.getElementById('ticket-panel-full-editor-cancel').addEventListener('click', cancelFullPanelEditor);
  document.getElementById('ticket-post-btn').addEventListener('click', postTicketPanel);
  document.getElementById('rate-command-add-btn').addEventListener('click', addRateCommand);
  document.getElementById('customcmd-add-btn').addEventListener('click', addCustomCommand);
  document.getElementById('rp-add-btn').addEventListener('click', addRolePanel);
  document.getElementById('music-settings-save-btn').addEventListener('click', saveMusicSettings);
  document.getElementById('music-permissions-save-btn').addEventListener('click', saveMusicPermissions);
  document.getElementById('music-pause-btn').addEventListener('click', () => musicControl('pause'));
  document.getElementById('music-resume-btn').addEventListener('click', () => musicControl('resume'));
  document.getElementById('music-skip-btn').addEventListener('click', () => musicControl('skip'));
  document.getElementById('music-stop-btn').addEventListener('click', () => musicControl('stop'));
  document.getElementById('music-clearqueue-btn').addEventListener('click', () => musicControl('clear-queue'));
  document.getElementById('music-volume-btn').addEventListener('click', setMusicVolume);
  document.getElementById('music-play-btn').addEventListener('click', queueMusicFromDashboard);
  document.getElementById('music-play-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') queueMusicFromDashboard();
  });

  document.querySelectorAll('[data-template]').forEach((btn) => {
    btn.addEventListener('click', () => sendTemplate(btn.dataset.template));
  });
  document.querySelectorAll('[data-fun]').forEach((btn) => {
    btn.addEventListener('click', () => triggerFun(btn.dataset.fun));
  });
}

function refreshEverything() {
  refreshStatus();
  refreshGuildInfo();
  refreshBotNickname();
  refreshActivity();
  refreshBans();
  refreshRoles();
  refreshCountingState();
  refreshAuditLog();
  refreshMembers('');
  refreshWarned();
  refreshLeaderboard();
  refreshStickies();
  refreshAutoResponses();
  refreshGiveaways();
  refreshReminders();
  refreshStreamAlerts();
  refreshBridges();
  refreshAutomod();
  refreshAiAutomod();
  refreshVerification();
  refreshReactionRoles();
  refreshInsights();
  refreshCommands();
  refreshTicketStats();
  refreshOpenTickets();
  refreshClosedTickets();
  refreshRateCommands();
  refreshCustomCommands();
  refreshRolePanels();
  refreshGuildSettings();
  refreshLevelRoles();
  refreshXpBoosts();
  refreshJoinLeaveConfig();
  refreshFeatureToggles();
  refreshTicketConfig();
  refreshAppealsConfig();
  refreshAppealsList();
  refreshTranslateConfig();
  refreshMusicStatus();
  refreshMusicHistory();
  refreshVipTab();
}

// ---------- Overview ----------

async function refreshStatus() {
  try {
    const res = await api('/api/status');
    if (!res.ok) return;
    const data = await res.json();

    document.getElementById('bot-ping').textContent = data.botPing >= 0 ? data.botPing : '—';
    document.getElementById('member-count').textContent = data.memberCount ?? '—';
    uptimeBase = { ms: data.botUptimeMs, at: Date.now() };
    renderLiveUptime();

    document.getElementById('vitals-bot-tag').textContent = data.botTag || '—';
    document.getElementById('vitals-ping').textContent = data.botPing >= 0 ? `${data.botPing}ms` : '—';
    document.getElementById('vitals-members').textContent = data.memberCount ?? '—';
    document.getElementById('vitals-guild').textContent = data.guildName || '—';
  } catch {
    // network hiccup, ignore until next poll
  }
}

async function refreshGuildInfo() {
  const res = await api('/api/guild-info');
  const el = document.getElementById('guild-info');
  if (!res.ok) {
    el.innerHTML = '<span class="empty-hint">Could not load server info.</span>';
    return;
  }
  const g = await res.json();

  document.getElementById('boost-tier-quick').textContent = g.boostTier;

  el.innerHTML = `
    ${g.icon ? `<img src="${g.icon}" alt="" />` : ''}
    <div class="guild-info-stats">
      <div><span class="label">Name</span><span class="value">${escapeHtml(g.name)}</span></div>
      <div><span class="label">Members</span><span class="value">${g.memberCount}</span></div>
      <div><span class="label">Channels</span><span class="value">${g.channelCount}</span></div>
      <div><span class="label">Roles</span><span class="value">${g.roleCount}</span></div>
      <div><span class="label">Boost Tier</span><span class="value">${g.boostTier} (${g.boostCount} boosts)</span></div>
      <div><span class="label">Created</span><span class="value">${new Date(g.createdAt).toLocaleDateString()}</span></div>
    </div>
  `;
}

async function refreshActivity() {
  const res = await api('/api/activity');
  const el = document.getElementById('activity-feed');
  if (!res.ok) return;
  const events = await res.json();

  if (events.length === 0) {
    el.innerHTML = '<span class="empty-hint">No activity yet.</span>';
    return;
  }

  el.innerHTML = events
    .slice(0, 20)
    .map(
      (e) => `
      <div class="list-row">
        ${e.avatar ? `<img class="list-avatar" src="${e.avatar}" alt="" />` : ''}
        <div class="list-main">
          <div class="list-title"><span class="act-ico ${e.type === 'join' ? 'join' : 'leave'}" aria-hidden="true"><svg viewBox="0 0 24 24">${e.type === 'join' ? '<path d="M12 5v14M5 12h14"/>' : '<path d="M5 12h14"/>'}</svg></span>${escapeHtml(e.tag)}</div>
          <div class="list-sub">${e.type === 'join' ? 'Joined' : 'Left'} · ${timeAgo(e.time)}</div>
        </div>
      </div>
    `
    )
    .join('');
}

// ---------- Moderation ----------

let cachedRoles = [];

async function refreshMembers(search) {
  const res = await api(`/api/members?search=${encodeURIComponent(search || '')}`);
  const el = document.getElementById('member-list');
  if (!res.ok) {
    el.innerHTML = '<span class="empty-hint">Could not load members.</span>';
    return;
  }
  const members = await res.json();

  if (members.length === 0) {
    el.innerHTML = '<span class="empty-hint">No members found.</span>';
    return;
  }

  el.innerHTML = members
    .map((m) => {
      const roleChips = m.roles
        .map((r) => `<span class="role-chip" style="border-color:${readableRoleColor(r.color)};color:${readableRoleColor(r.color)}">${escapeHtml(r.name)}</span>`)
        .join('');
      return `
      <div class="list-row">
        <img class="list-avatar" src="${m.avatar}" alt="" />
        <div class="list-main">
          <div class="list-title">${escapeHtml(m.tag)}${m.bot ? ' <span class="muted small">BOT</span>' : ''}</div>
          <div class="list-sub">${roleChips || '<span class="muted">No roles</span>'}</div>
        </div>
        <div class="list-actions">
          <button class="secondary-button" data-member-action="roles" data-member-id="${escapeHtml(m.id)}">Roles</button>
          <button class="secondary-button" data-member-action="timeout" data-member-id="${escapeHtml(m.id)}" data-member-tag="${escapeHtml(m.tag)}">Timeout</button>
          <button class="danger-button" data-member-action="kick" data-member-id="${escapeHtml(m.id)}" data-member-tag="${escapeHtml(m.tag)}">Kick</button>
          <button class="danger-button" data-member-action="ban" data-member-id="${escapeHtml(m.id)}" data-member-tag="${escapeHtml(m.tag)}">Ban</button>
        </div>
      </div>
    `;
    })
    .join('');

  // data-* attributes instead of inline onclick="fn('${tag}')" — a Discord
  // display name containing a quote character could otherwise break out of
  // the inline handler's JS string and run arbitrary script. dataset reads
  // back the raw text safely, no re-parsing as code.
  el.querySelectorAll('[data-member-action]').forEach((btn) => {
    const { memberAction, memberId, memberTag } = btn.dataset;
    btn.addEventListener('click', () => {
      if (memberAction === 'roles') openRoleMenu(memberId);
      else if (memberAction === 'timeout') timeoutMember(memberId, memberTag);
      else if (memberAction === 'kick') kickMember(memberId, memberTag);
      else if (memberAction === 'ban') banMember(memberId, memberTag);
    });
  });
}

async function kickMember(userId, tag) {
  if (!confirm(`Kick ${tag}?`)) return;
  const reason = prompt('Reason (optional):', '') || '';
  const res = await api('/api/moderation/kick', { method: 'POST', body: JSON.stringify({ userId, reason }) });
  if (res.ok) {
    refreshMembers(document.getElementById('member-search').value.trim());
    refreshAuditLog();
  } else {
    const data = await res.json();
    alert(`Failed: ${data.error}`);
  }
}

async function banMember(userId, tag) {
  if (!confirm(`Permanently ban ${tag}? This can be undone from the Banned Users list.`)) return;
  const reason = prompt('Reason (optional):', '') || '';
  const res = await api('/api/moderation/ban', { method: 'POST', body: JSON.stringify({ userId, reason }) });
  if (res.ok) {
    refreshMembers(document.getElementById('member-search').value.trim());
    refreshBans();
    refreshAuditLog();
  } else {
    const data = await res.json();
    alert(`Failed: ${data.error}`);
  }
}

async function timeoutMember(userId, tag) {
  const minutes = prompt(`Timeout ${tag} for how many minutes?`, '10');
  if (!minutes) return;
  const reason = prompt('Reason (optional):', '') || '';
  const res = await api('/api/moderation/timeout', { method: 'POST', body: JSON.stringify({ userId, minutes, reason }) });
  if (res.ok) {
    refreshAuditLog();
  } else {
    const data = await res.json();
    alert(`Failed: ${data.error}`);
  }
}

async function refreshBans() {
  const res = await api('/api/moderation/bans');
  const el = document.getElementById('ban-list');
  if (!res.ok) return;
  const bans = await res.json();

  if (bans.length === 0) {
    el.innerHTML = '<span class="empty-hint">No banned users.</span>';
    return;
  }

  el.innerHTML = bans
    .map(
      (b) => `
      <div class="list-row">
        <img class="list-avatar" src="${b.avatar}" alt="" />
        <div class="list-main">
          <div class="list-title">${escapeHtml(b.tag)}</div>
          <div class="list-sub">${b.reason ? escapeHtml(b.reason) : 'No reason given'}</div>
        </div>
        <div class="list-actions">
          <button class="secondary-button" data-unban-id="${escapeHtml(b.id)}">Unban</button>
        </div>
      </div>
    `
    )
    .join('');

  el.querySelectorAll('[data-unban-id]').forEach((btn) => {
    btn.addEventListener('click', () => unbanUser(btn.dataset.unbanId));
  });
}

async function unbanUser(userId) {
  if (!confirm('Unban this user?')) return;
  const res = await api('/api/moderation/unban', { method: 'POST', body: JSON.stringify({ userId }) });
  if (res.ok) {
    refreshBans();
    refreshAuditLog();
  } else {
    const data = await res.json();
    alert(`Failed: ${data.error}`);
  }
}

async function refreshAppealsConfig() {
  const res = await api('/api/appeals/config');
  if (!res.ok) return;
  const config = await res.json();
  document.getElementById('appeals-toggle').checked = !!config.enabled;
  document.getElementById('appeals-notify-channel').value = config.notifyChannelId || '';
  document.getElementById('appeals-custom-message').value = config.customMessage || '';
  document.getElementById('appeals-cooldown').value = config.cooldownHours || 24;
}

async function saveAppealsConfig() {
  const feedback = document.getElementById('appeals-config-feedback');
  const patch = {
    enabled: document.getElementById('appeals-toggle').checked,
    notifyChannelId: document.getElementById('appeals-notify-channel').value || null,
    customMessage: document.getElementById('appeals-custom-message').value,
    cooldownHours: parseInt(document.getElementById('appeals-cooldown').value, 10) || 24,
  };
  const res = await api('/api/appeals/config', { method: 'POST', body: JSON.stringify(patch) });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

const APPEAL_STATUS_LABELS = {
  pending: 'Awaiting submission',
  submitted: 'Needs a decision',
  accepted: 'Accepted',
  denied: 'Denied',
};

async function refreshAppealsList() {
  const res = await api('/api/appeals');
  const el = document.getElementById('appeals-list');
  if (!res.ok) return;
  const list = await res.json();

  if (list.length === 0) {
    el.innerHTML = '<span class="empty-hint">No ban appeals yet.</span>';
    return;
  }

  el.innerHTML = list
    .map(
      (a) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">${escapeHtml(a.userTag)} <span class="muted small">— ${escapeHtml(APPEAL_STATUS_LABELS[a.status] || a.status)}</span></div>
          <div class="list-sub">Ban reason: ${a.reason ? escapeHtml(a.reason) : 'No reason given'}</div>
          ${a.message ? `<div class="list-sub">Their appeal: ${escapeHtml(a.message)}</div>` : ''}
        </div>
        ${
          a.status === 'submitted'
            ? `<div class="list-actions">
                <button class="secondary-button" data-appeal-decide="${escapeHtml(a.token)}" data-decision="accept">Accept</button>
                <button class="danger-button" data-appeal-decide="${escapeHtml(a.token)}" data-decision="deny">Deny</button>
              </div>`
            : ''
        }
      </div>`
    )
    .join('');

  el.querySelectorAll('[data-appeal-decide]').forEach((btn) => {
    btn.addEventListener('click', () => decideAppeal(btn.dataset.appealDecide, btn.dataset.decision));
  });
}

async function decideAppeal(token, decision) {
  if (decision === 'accept' && !confirm('Accept this appeal? The user will be unbanned immediately.')) return;
  if (decision === 'deny' && !confirm('Deny this appeal?')) return;
  const res = await api(`/api/appeals/${token}/decide`, { method: 'POST', body: JSON.stringify({ decision }) });
  if (res.ok) {
    refreshAppealsList();
    refreshBans();
    refreshAuditLog();
  } else {
    const data = await res.json();
    alert(`Failed: ${data.error}`);
  }
}

async function refreshTranslateConfig() {
  const res = await api('/api/translate/config');
  if (!res.ok) return;
  const config = await res.json();
  document.getElementById('translate-toggle').checked = !!config.enabled;
}

async function saveTranslateConfig() {
  const feedback = document.getElementById('translate-feedback');
  const res = await api('/api/translate/config', {
    method: 'POST',
    body: JSON.stringify({ enabled: document.getElementById('translate-toggle').checked }),
  });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
  } else {
    setFeedback(feedback, 'Failed to save.', false);
  }
}

async function refreshRoles() {
  const res = await api('/api/roles');
  const el = document.getElementById('role-list');
  if (!res.ok) return;
  cachedRoles = await res.json();

  el.innerHTML = cachedRoles
    .map(
      (r) => `
      <div class="list-row">
        <span class="role-chip" style="border-color:${readableRoleColor(r.color)};color:${readableRoleColor(r.color)}">${escapeHtml(r.name)}</span>
        <div class="list-main">
          <div class="list-sub">${r.memberCount} member${r.memberCount === 1 ? '' : 's'}</div>
        </div>
      </div>
    `
    )
    .join('');
}

function openRoleMenu(userId) {
  const roleName = prompt(
    `Type a role name to ADD, or prefix with "-" to REMOVE (e.g. "VIP" or "-VIP"):\n\nAvailable: ${cachedRoles.map((r) => r.name).join(', ')}`
  );
  if (!roleName) return;

  const remove = roleName.startsWith('-');
  const cleanName = (remove ? roleName.slice(1) : roleName).trim().toLowerCase();
  const role = cachedRoles.find((r) => r.name.toLowerCase() === cleanName);

  if (!role) {
    alert('Role not found (check spelling/case).');
    return;
  }

  api(`/api/roles/${remove ? 'remove' : 'add'}`, { method: 'POST', body: JSON.stringify({ userId, roleId: role.id }) }).then(async (res) => {
    if (res.ok) {
      refreshMembers(document.getElementById('member-search').value.trim());
      refreshRoles();
      refreshAuditLog();
    } else {
      const data = await res.json();
      alert(`Failed: ${data.error}`);
    }
  });
}

async function purgeMessages() {
  const channelId = document.getElementById('purge-channel').value;
  const amount = document.getElementById('purge-amount').value;
  const feedback = document.getElementById('purge-feedback');

  if (!confirm(`Delete the last ${amount} messages in this channel? This cannot be undone.`)) return;

  const res = await api('/api/purge', { method: 'POST', body: JSON.stringify({ channelId, amount }) });
  const data = await res.json();

  if (res.ok) {
    setFeedback(feedback, `Deleted ${data.deleted} messages.`, true);
  } else {
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function applySlowmode() {
  const channelId = document.getElementById('slowmode-channel').value;
  const seconds = document.getElementById('slowmode-seconds').value;
  const feedback = document.getElementById('slowmode-feedback');

  const res = await api('/api/slowmode', { method: 'POST', body: JSON.stringify({ channelId, seconds }) });
  const data = await res.json();

  if (res.ok) {
    setFeedback(feedback, `Slowmode set to ${seconds}s.`, true);
  } else {
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

// ---------- Messaging ----------

async function sendMessage() {
  const button = document.getElementById('send-button');
  const feedback = document.getElementById('send-feedback');
  const channelId = document.getElementById('channel-select').value;
  const title = document.getElementById('title-input').value.trim();
  const color = document.getElementById('color-input').value;
  const imageUrl = document.getElementById('image-input').value.trim();
  const message = document.getElementById('message-input').value.trim();

  if (!channelId || !message) {
    setFeedback(feedback, 'Pick a channel and write a message first.', false);
    return;
  }

  button.disabled = true;
  button.textContent = 'Sending…';

  try {
    const res = await api('/api/send', { method: 'POST', body: JSON.stringify({ channelId, message, title: title || undefined, color, imageUrl: imageUrl || undefined }) });
    const data = await res.json();

    if (res.ok) {
      setFeedback(feedback, 'Sent!', true);
      document.getElementById('message-input').value = '';
      document.getElementById('title-input').value = '';
      document.getElementById('image-input').value = '';
      refreshAuditLog();
    } else {
      setFeedback(feedback, `Failed: ${data.error || 'unknown error'}`, false);
    }
  } catch (err) {
    setFeedback(feedback, `Failed: ${err.message}`, false);
  } finally {
    button.disabled = false;
    button.textContent = 'Send';
  }
}

async function sendTemplate(type) {
  const feedback = document.getElementById('template-feedback');
  const res = await api('/api/announce-template', { method: 'POST', body: JSON.stringify({ type }) });
  const data = await res.json();

  if (res.ok) {
    setFeedback(feedback, 'Announcement sent!', true);
    refreshAuditLog();
  } else {
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function sendDm() {
  const feedback = document.getElementById('dm-feedback');
  const userId = document.getElementById('dm-user-id').value.trim();
  const message = document.getElementById('dm-message').value.trim();

  if (!userId || !message) {
    setFeedback(feedback, 'User ID and message are required.', false);
    return;
  }

  const res = await api('/api/dm', { method: 'POST', body: JSON.stringify({ userId, message }) });
  const data = await res.json();

  if (res.ok) {
    setFeedback(feedback, 'DM sent!', true);
    document.getElementById('dm-message').value = '';
    refreshAuditLog();
  } else {
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

function addPollOption() {
  const container = document.getElementById('poll-options');
  if (container.children.length >= 10) return;
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'poll-option';
  input.placeholder = `Option ${container.children.length + 1}`;
  container.appendChild(input);
}

async function createPoll() {
  const feedback = document.getElementById('poll-feedback');
  const channelId = document.getElementById('poll-channel').value;
  const question = document.getElementById('poll-question').value.trim();
  const options = [...document.querySelectorAll('.poll-option')].map((i) => i.value.trim()).filter(Boolean);

  if (!channelId || !question || options.length < 2) {
    setFeedback(feedback, 'Channel, a question, and at least 2 options are required.', false);
    return;
  }

  const res = await api('/api/poll', { method: 'POST', body: JSON.stringify({ channelId, question, options }) });
  const data = await res.json();

  if (res.ok) {
    setFeedback(feedback, 'Poll posted!', true);
    document.getElementById('poll-question').value = '';
    document.querySelectorAll('.poll-option').forEach((i) => (i.value = ''));
    refreshAuditLog();
  } else {
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

// ---------- Server tab ----------

async function refreshCountingState() {
  const res = await api('/api/counting/state');
  if (!res.ok) return;
  const state = await res.json();

  document.getElementById('counting-next').textContent = `Next number: ${state.currentCount}`;
  document.getElementById('counting-last').textContent = state.lastUserId ? `Last counted by user ID ${state.lastUserId}` : 'No one has counted yet';
}

async function resetCounting() {
  if (!confirm('Reset the counting game back to 1?')) return;
  const feedback = document.getElementById('counting-feedback');
  const res = await api('/api/counting/reset', { method: 'POST' });
  if (res.ok) {
    setFeedback(feedback, 'Counting game reset.', true);
    refreshCountingState();
    refreshAuditLog();
  } else {
    setFeedback(feedback, 'Failed to reset.', false);
  }
}

async function refreshAuditLog() {
  const res = await api('/api/audit');
  const el = document.getElementById('audit-log');
  if (!res.ok) return;
  const entries = await res.json();

  if (entries.length === 0) {
    el.innerHTML = '<span class="empty-hint">No actions yet.</span>';
    return;
  }

  el.innerHTML = entries
    .slice(0, 40)
    .map(
      (e) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">${escapeHtml(e.action)}</div>
          <div class="list-sub">${escapeHtml(e.detail)} · ${timeAgo(e.time)}</div>
        </div>
      </div>
    `
    )
    .join('');
}

// ---------- Warnings ----------

async function refreshWarned() {
  const res = await api('/api/warnings');
  const el = document.getElementById('warned-list');
  if (!res.ok) return;
  const warned = await res.json();

  if (warned.length === 0) {
    el.innerHTML = '<span class="empty-hint">No warnings issued.</span>';
    return;
  }

  el.innerHTML = warned
    .map(
      (w) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">User ${w.userId}</div>
          <div class="list-sub">${w.count} warning${w.count === 1 ? '' : 's'}</div>
        </div>
        <div class="list-actions">
          <button class="secondary-button" data-clear-warnings-id="${escapeHtml(w.userId)}">Clear</button>
        </div>
      </div>
    `
    )
    .join('');

  el.querySelectorAll('[data-clear-warnings-id]').forEach((btn) => {
    btn.addEventListener('click', () => clearWarnings(btn.dataset.clearWarningsId));
  });
}

async function warnMember() {
  const feedback = document.getElementById('warn-feedback');
  const userId = document.getElementById('warn-user-id').value.trim();
  const reason = document.getElementById('warn-reason').value.trim();

  if (!userId || !reason) {
    setFeedback(feedback, 'User ID and reason are required.', false);
    return;
  }

  const res = await api('/api/warnings', { method: 'POST', body: JSON.stringify({ userId, reason }) });
  const data = await res.json();

  if (res.ok) {
    setFeedback(feedback, data.autoTimedOut ? `Warned! ${data.warnings.length} warnings — auto-timed out.` : `Warned (${data.warnings.length} total).`, true);
    document.getElementById('warn-reason').value = '';
    refreshWarned();
    refreshAuditLog();
  } else {
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function clearWarnings(userId) {
  if (!confirm('Clear all warnings for this user?')) return;
  await api(`/api/warnings/${userId}`, { method: 'DELETE' });
  refreshWarned();
  refreshAuditLog();
}

// ---------- Leveling ----------

async function refreshLeaderboard() {
  const res = await api('/api/leaderboard');
  const el = document.getElementById('leaderboard-list');
  if (!res.ok) return;
  const leaderboard = await res.json();

  if (leaderboard.length === 0) {
    el.innerHTML = '<span class="empty-hint">No XP earned yet — leaderboard fills in as people chat.</span>';
    return;
  }

  const medalClass = ['gold', 'silver', 'bronze'];

  el.innerHTML = leaderboard
    .map(
      (u, i) => `
      <div class="list-row">
        <div class="rank-num ${medalClass[i] || ''}">${i + 1}</div>
        <div class="list-main">
          <div class="list-title">${escapeHtml(u.tag || u.userId)}</div>
          <div class="list-sub">Level ${u.level} · ${u.xp} XP</div>
        </div>
      </div>
    `
    )
    .join('');
}

// ---------- Automation: sticky messages ----------

async function refreshStickies() {
  const res = await api('/api/sticky');
  const el = document.getElementById('sticky-list');
  if (!res.ok) return;
  const stickies = await res.json();

  if (stickies.length === 0) {
    el.innerHTML = '<span class="empty-hint">No sticky messages set.</span>';
    return;
  }

  el.innerHTML = stickies
    .map(
      (s) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">📌 ${escapeHtml(s.text)}</div>
          <div class="list-sub">Channel ID: ${s.channelId}</div>
        </div>
        <div class="list-actions">
          <button class="danger-button" data-remove-sticky-id="${escapeHtml(s.channelId)}">Remove</button>
        </div>
      </div>
    `
    )
    .join('');

  el.querySelectorAll('[data-remove-sticky-id]').forEach((btn) => {
    btn.addEventListener('click', () => removeSticky(btn.dataset.removeStickyId));
  });
}

async function setSticky() {
  const feedback = document.getElementById('sticky-feedback');
  const channelId = document.getElementById('sticky-channel').value;
  const text = document.getElementById('sticky-text').value.trim();

  if (!channelId || !text) {
    setFeedback(feedback, 'Pick a channel and write the sticky text.', false);
    return;
  }

  const res = await api('/api/sticky', { method: 'POST', body: JSON.stringify({ channelId, text }) });

  if (res.ok) {
    setFeedback(feedback, 'Sticky set!', true);
    document.getElementById('sticky-text').value = '';
    refreshStickies();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function removeSticky(channelId) {
  await api(`/api/sticky/${channelId}`, { method: 'DELETE' });
  refreshStickies();
  refreshAuditLog();
}

// ---------- Automation: auto-responses ----------

async function refreshAutoResponses() {
  const res = await api('/api/autoresponses');
  const el = document.getElementById('autoresponse-list');
  if (!res.ok) return;
  const responses = await res.json();

  if (responses.length === 0) {
    el.innerHTML = '<span class="empty-hint">No auto-responses configured.</span>';
    return;
  }

  el.innerHTML = responses
    .map(
      (r) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">"${escapeHtml(r.trigger)}" → ${escapeHtml(r.reply)}</div>
        </div>
        <div class="list-actions">
          <button class="danger-button" data-remove-autoresponse-id="${escapeHtml(r.id)}">Remove</button>
        </div>
      </div>
    `
    )
    .join('');

  el.querySelectorAll('[data-remove-autoresponse-id]').forEach((btn) => {
    btn.addEventListener('click', () => removeAutoResponse(btn.dataset.removeAutoresponseId));
  });
}

async function addAutoResponse() {
  const feedback = document.getElementById('autoresponse-feedback');
  const trigger = document.getElementById('autoresponse-trigger').value.trim();
  const reply = document.getElementById('autoresponse-reply').value.trim();

  if (!trigger || !reply) {
    setFeedback(feedback, 'Trigger and reply are required.', false);
    return;
  }

  const res = await api('/api/autoresponses', { method: 'POST', body: JSON.stringify({ trigger, reply }) });

  if (res.ok) {
    setFeedback(feedback, 'Added!', true);
    document.getElementById('autoresponse-trigger').value = '';
    document.getElementById('autoresponse-reply').value = '';
    refreshAutoResponses();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function removeAutoResponse(id) {
  await api(`/api/autoresponses/${id}`, { method: 'DELETE' });
  refreshAutoResponses();
  refreshAuditLog();
}

// ---------- Automation: giveaways ----------

async function refreshGiveaways() {
  const res = await api('/api/giveaways');
  const el = document.getElementById('giveaway-list');
  if (!res.ok) return;
  const list = await res.json();

  if (list.length === 0) {
    el.innerHTML = '<span class="empty-hint">No giveaways yet.</span>';
    return;
  }

  el.innerHTML = list
    .slice()
    .reverse()
    .map(
      (g) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">🎉 ${escapeHtml(g.prize)}</div>
          <div class="list-sub">${g.ended ? `Ended · ${g.winners?.length || 0} winner(s)` : `Ends ${new Date(g.endsAt).toLocaleString()}`}</div>
        </div>
        ${g.ended ? '' : `<div class="list-actions"><button class="danger-button" data-end-giveaway-id="${escapeHtml(g.messageId)}">End Now</button></div>`}
      </div>
    `
    )
    .join('');

  el.querySelectorAll('[data-end-giveaway-id]').forEach((btn) => {
    btn.addEventListener('click', () => endGiveaway(btn.dataset.endGiveawayId));
  });
}

async function startGiveaway() {
  const feedback = document.getElementById('giveaway-feedback');
  const channelId = document.getElementById('giveaway-channel').value;
  const prize = document.getElementById('giveaway-prize').value.trim();
  const durationMinutes = document.getElementById('giveaway-duration').value;
  const winnerCount = document.getElementById('giveaway-winners').value;

  if (!channelId || !prize || !durationMinutes || !winnerCount) {
    setFeedback(feedback, 'All fields are required.', false);
    return;
  }

  const res = await api('/api/giveaways', { method: 'POST', body: JSON.stringify({ channelId, prize, durationMinutes, winnerCount }) });

  if (res.ok) {
    setFeedback(feedback, 'Giveaway started!', true);
    document.getElementById('giveaway-prize').value = '';
    refreshGiveaways();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function endGiveaway(messageId) {
  if (!confirm('End this giveaway now and pick winners?')) return;
  await api(`/api/giveaways/${messageId}/end`, { method: 'POST' });
  refreshGiveaways();
  refreshAuditLog();
}

// ---------- Automation: reminders ----------

async function refreshReminders() {
  const res = await api('/api/reminders');
  const el = document.getElementById('reminder-list');
  if (!res.ok) return;
  const list = await res.json();

  if (list.length === 0) {
    el.innerHTML = '<span class="empty-hint">No reminders scheduled.</span>';
    return;
  }

  el.innerHTML = list
    .map(
      (r) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">⏰ ${escapeHtml(r.message)}</div>
          <div class="list-sub">${new Date(r.sendAt).toLocaleString()}</div>
        </div>
        <div class="list-actions">
          <button class="danger-button" data-cancel-reminder-id="${escapeHtml(r.id)}">Cancel</button>
        </div>
      </div>
    `
    )
    .join('');

  el.querySelectorAll('[data-cancel-reminder-id]').forEach((btn) => {
    btn.addEventListener('click', () => cancelReminder(btn.dataset.cancelReminderId));
  });
}

async function scheduleReminder() {
  const feedback = document.getElementById('reminder-feedback');
  const channelId = document.getElementById('reminder-channel').value;
  const message = document.getElementById('reminder-text').value.trim();
  const sendAt = document.getElementById('reminder-time').value;
  const repeat = document.getElementById('reminder-repeat').value;

  if (!channelId || !message || !sendAt) {
    setFeedback(feedback, 'Channel, message, and time are required.', false);
    return;
  }

  const res = await api('/api/reminders', { method: 'POST', body: JSON.stringify({ channelId, message, sendAt: new Date(sendAt).toISOString(), repeat }) });

  if (res.ok) {
    setFeedback(feedback, 'Reminder scheduled!', true);
    document.getElementById('reminder-text').value = '';
    refreshReminders();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function cancelReminder(id) {
  await api(`/api/reminders/${id}`, { method: 'DELETE' });
  refreshReminders();
  refreshAuditLog();
}

// ---------- Automation: stream alerts (Twitch live / YouTube new video) ----------

function updateStreamAlertPlatformFields() {
  const platform = document.getElementById('stream-alert-platform').value;
  const label = document.getElementById('stream-alert-identifier-label');
  const input = document.getElementById('stream-alert-identifier');
  if (platform === 'youtube') {
    label.textContent = 'YouTube channel ID';
    input.placeholder = 'e.g. UCxxxxxxxxxxxxxxxxxxxxxx';
  } else {
    label.textContent = 'Twitch username';
    input.placeholder = 'e.g. shroud';
  }
}

async function refreshStreamAlerts() {
  const res = await api('/api/stream-alerts');
  const el = document.getElementById('stream-alert-list');
  const note = document.getElementById('stream-alerts-twitch-note');
  if (!res.ok) return;
  const { tracked, twitchConfigured } = await res.json();

  if (!twitchConfigured) {
    note.textContent = 'Twitch live alerts aren\'t configured on the bot yet (YouTube alerts still work) — ask the bot owner to add Twitch API credentials.';
    note.classList.remove('hidden');
  } else {
    note.classList.add('hidden');
  }

  if (tracked.length === 0) {
    el.innerHTML = '<span class="empty-hint">Not tracking any channels yet.</span>';
    return;
  }

  el.innerHTML = tracked
    .map((s) => {
      const icon = `<img class="plat-ico" src="icons/${s.platform === 'twitch' ? 'twitch' : 'youtube'}.png" alt="" width="18" height="18" />`;
      const label = s.platform === 'twitch' ? 'Twitch' : 'YouTube';
      return `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">${icon} ${escapeHtml(s.identifier)}</div>
          <div class="list-sub">${label} · Channel ID: ${escapeHtml(s.notifyChannelId)}${s.pingRoleId === 'everyone' ? ' · pings @everyone' : s.pingRoleId ? ' · pings a role' : ''}</div>
        </div>
        <div class="list-actions">
          <button class="danger-button" data-remove-stream-alert-id="${escapeHtml(s.id)}">Remove</button>
        </div>
      </div>
    `;
    })
    .join('');

  el.querySelectorAll('[data-remove-stream-alert-id]').forEach((btn) => {
    btn.addEventListener('click', () => removeStreamAlert(btn.dataset.removeStreamAlertId));
  });
}

async function addStreamAlert() {
  const feedback = document.getElementById('stream-alert-feedback');
  const platform = document.getElementById('stream-alert-platform').value;
  const identifier = document.getElementById('stream-alert-identifier').value.trim();
  const notifyChannelId = document.getElementById('stream-alert-channel').value;
  const pingRoleId = document.getElementById('stream-alert-role').value || null;

  if (!identifier || !notifyChannelId) {
    setFeedback(feedback, 'Fill in the channel/username and pick a notification channel.', false);
    return;
  }

  const res = await api('/api/stream-alerts', { method: 'POST', body: JSON.stringify({ platform, identifier, notifyChannelId, pingRoleId }) });

  if (res.ok) {
    setFeedback(feedback, 'Tracking!', true);
    document.getElementById('stream-alert-identifier').value = '';
    refreshStreamAlerts();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function removeStreamAlert(id) {
  await api(`/api/stream-alerts/${id}`, { method: 'DELETE' });
  refreshStreamAlerts();
  refreshAuditLog();
}

// ---------- Twitch chat bridge ----------

async function refreshBridges() {
  const res = await api('/api/bridges');
  const el = document.getElementById('bridge-list');
  if (!res.ok) return;
  const bridges = await res.json();

  if (bridges.length === 0) {
    el.innerHTML = '<span class="empty-hint">No Twitch channel linked yet.</span>';
    return;
  }

  el.innerHTML = bridges
    .map((b) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title"><img class="plat-ico" src="icons/twitch.png" alt="" width="18" height="18" /> ${escapeHtml(b.twitch_login)}</div>
          <div class="list-sub">
            Twitch→Discord ${b.twitch_to_discord ? '✅' : '❌'} ·
            Discord→Twitch ${b.discord_to_twitch ? '✅ approved' : '⏳ not approved'}
          </div>
        </div>
        <div class="list-actions">
          ${b.discord_to_twitch ? '' : `<button class="secondary-button" data-bridge-request="${escapeHtml(b.twitch_broadcaster_id)}">Request Discord→Twitch</button>`}
          <button class="danger-button" data-bridge-remove="${escapeHtml(b.twitch_broadcaster_id)}">Unlink</button>
        </div>
      </div>
    `)
    .join('');

  el.querySelectorAll('[data-bridge-remove]').forEach((btn) => {
    btn.addEventListener('click', () => removeBridge(btn.dataset.bridgeRemove));
  });
  el.querySelectorAll('[data-bridge-request]').forEach((btn) => {
    btn.addEventListener('click', () => requestBridgeApproval(btn.dataset.bridgeRequest));
  });
}

async function linkBridge() {
  const feedback = document.getElementById('bridge-feedback');
  const twitchLogin = document.getElementById('bridge-twitch-login').value.trim();
  const channelId = document.getElementById('bridge-channel').value;
  if (!twitchLogin || !channelId) {
    setFeedback(feedback, 'Enter a Twitch username and pick a channel.', false);
    return;
  }
  const res = await api('/api/bridges/link', { method: 'POST', body: JSON.stringify({ twitchLogin, channelId }) });
  if (res.ok) {
    setFeedback(feedback, 'Linked!', true);
    document.getElementById('bridge-twitch-login').value = '';
    refreshBridges();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function requestBridgeApproval(broadcasterId) {
  const feedback = document.getElementById('bridge-feedback');
  const res = await api(`/api/bridges/${broadcasterId}/request-approval`, { method: 'POST' });
  if (res.ok) {
    const { url } = await res.json();
    try {
      await navigator.clipboard.writeText(url);
      setFeedback(feedback, 'Approval link copied to clipboard — send it to the streamer!', true);
    } catch {
      setFeedback(feedback, `Approval link: ${url}`, true);
    }
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function removeBridge(broadcasterId) {
  await api(`/api/bridges/${broadcasterId}`, { method: 'DELETE' });
  refreshBridges();
  refreshAuditLog();
}

// ---------- Security: auto-mod ----------

const AUTOMOD_LABELS = {
  linkFilter: 'Block links (except whitelisted domains)',
  inviteFilter: 'Block Discord invite links',
  capsFilter: 'Block excessive CAPS spam',
  mentionSpamFilter: 'Block mass mentions (5+)',
  duplicateSpamFilter: 'Block repeated duplicate messages',
  wordFilterEnabled: 'Block banned words (list below)',
  linkBlacklistEnabled: 'Block blacklisted link domains (list below)',
  scamDomainFilter: 'Block known scam/phishing link patterns (starter list, built in)',
  zalgoFilter: 'Block zalgo / excessive unicode spam',
  wallOfTextFilter: 'Block wall-of-text messages (limits below)',
  emojiSpamFilter: 'Block excessive emoji spam (limit below)',
  attachmentBlocklistEnabled: 'Block disallowed file attachments (list below)',
};

// Checkbox lists for "pick any number of these" settings — much clearer
// than a native <select multiple>, which needs an undiscoverable ctrl/cmd-
// click gesture to select more than one item.
async function renderCheckboxList(containerId, apiPath, selectedIds, labelFn) {
  const container = document.getElementById(containerId);
  const res = await api(apiPath);
  if (!res.ok) return;
  const items = await res.json();
  const selected = new Set(selectedIds || []);

  if (items.length === 0) {
    container.innerHTML = '<span class="empty-hint">Nothing here yet.</span>';
    return;
  }

  container.innerHTML = items
    .map(
      (item) => `
      <div class="toggle-row">
        <span class="toggle-label">${escapeHtml(labelFn(item))}</span>
        <label class="toggle-switch">
          <input type="checkbox" data-checkbox-id="${escapeHtml(item.id)}" ${selected.has(item.id) ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
      </div>`
    )
    .join('');
}

function getCheckedIds(containerId) {
  return [...document.querySelectorAll(`#${containerId} [data-checkbox-id]`)]
    .filter((input) => input.checked)
    .map((input) => input.dataset.checkboxId);
}

async function refreshAutomod() {
  const res = await api('/api/automod');
  if (!res.ok) return;
  const config = await res.json();

  const el = document.getElementById('automod-toggles');
  el.innerHTML = Object.entries(AUTOMOD_LABELS)
    .map(
      ([key, label]) => `
      <div class="toggle-row">
        <span class="toggle-label">${escapeHtml(label)}</span>
        <label class="toggle-switch">
          <input type="checkbox" data-automod-key="${key}" ${config[key] ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
      </div>
    `
    )
    .join('');

  document.getElementById('automod-age-gate').value = config.accountAgeGateDays || 0;
  document.getElementById('automod-banned-words').value = (config.bannedWords || []).join('\n');
  document.getElementById('automod-link-blacklist').value = (config.linkBlacklist || []).join('\n');
  document.getElementById('automod-attachment-blocklist').value = (config.attachmentBlocklist || []).join(', ');
  document.getElementById('automod-wall-lines').value = config.wallOfTextMaxLines || 15;
  document.getElementById('automod-wall-chars').value = config.wallOfTextMaxChars || 2000;
  document.getElementById('automod-emoji-max').value = config.emojiSpamMax || 10;
  document.getElementById('automod-punishment').value = config.defaultPunishment || 'delete';
  document.getElementById('automod-timeout-minutes').value = config.timeoutMinutes || 10;
  document.getElementById('automod-escalation-toggle').checked = !!config.escalationEnabled;
  document.getElementById('automod-escalation-reset').value = config.escalationResetHours || 24;
  document.getElementById('automod-raid-slowmode-toggle').checked = !!config.raidSlowmodeEnabled;
  document.getElementById('automod-raid-threshold').value = config.raidSlowmodeThreshold || 5;
  document.getElementById('automod-raid-window').value = config.raidSlowmodeWindowSeconds || 30;
  document.getElementById('automod-raid-slowmode-seconds').value = config.raidSlowmodeSeconds || 10;
  document.getElementById('automod-raid-duration').value = config.raidSlowmodeDurationMinutes || 5;

  renderCheckboxList('automod-ignore-roles', '/api/roles', config.ignoreRoleIds, (r) => r.name);
  renderCheckboxList('automod-ignore-channels', '/api/channels', config.ignoreChannelIds, (c) => (c.parent ? `${c.parent} / ${c.name}` : c.name));
}

async function saveAutomod() {
  const feedback = document.getElementById('automod-feedback');
  const patch = {};
  document.querySelectorAll('[data-automod-key]').forEach((input) => {
    patch[input.dataset.automodKey] = input.checked;
  });
  patch.accountAgeGateDays = parseInt(document.getElementById('automod-age-gate').value, 10) || 0;
  patch.bannedWords = document.getElementById('automod-banned-words').value.split('\n').map((s) => s.trim()).filter(Boolean);
  patch.linkBlacklist = document.getElementById('automod-link-blacklist').value.split('\n').map((s) => s.trim()).filter(Boolean);
  patch.attachmentBlocklist = document.getElementById('automod-attachment-blocklist').value.split(',').map((s) => s.trim().replace(/^\./, '').toLowerCase()).filter(Boolean);
  patch.wallOfTextMaxLines = parseInt(document.getElementById('automod-wall-lines').value, 10) || 15;
  patch.wallOfTextMaxChars = parseInt(document.getElementById('automod-wall-chars').value, 10) || 2000;
  patch.emojiSpamMax = parseInt(document.getElementById('automod-emoji-max').value, 10) || 10;
  patch.defaultPunishment = document.getElementById('automod-punishment').value;
  patch.timeoutMinutes = parseInt(document.getElementById('automod-timeout-minutes').value, 10) || 10;
  patch.escalationEnabled = document.getElementById('automod-escalation-toggle').checked;
  patch.escalationResetHours = parseInt(document.getElementById('automod-escalation-reset').value, 10) || 24;
  patch.raidSlowmodeEnabled = document.getElementById('automod-raid-slowmode-toggle').checked;
  patch.raidSlowmodeThreshold = parseInt(document.getElementById('automod-raid-threshold').value, 10) || 5;
  patch.raidSlowmodeWindowSeconds = parseInt(document.getElementById('automod-raid-window').value, 10) || 30;
  patch.raidSlowmodeSeconds = parseInt(document.getElementById('automod-raid-slowmode-seconds').value, 10) || 10;
  patch.raidSlowmodeDurationMinutes = parseInt(document.getElementById('automod-raid-duration').value, 10) || 5;
  patch.ignoreRoleIds = getCheckedIds('automod-ignore-roles');
  patch.ignoreChannelIds = getCheckedIds('automod-ignore-channels');

  const res = await api('/api/automod', { method: 'POST', body: JSON.stringify(patch) });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
  } else {
    const data = await res.json().catch(() => ({}));
    setFeedback(feedback, data.error || 'Failed to save.', false);
  }
}

// ---------- Security: AI automod ----------

async function refreshAiAutomod() {
  const res = await api('/api/ai-automod');
  if (!res.ok) return;
  const config = await res.json();

  const note = document.getElementById('ai-automod-unconfigured-note');
  const enabledToggle = document.getElementById('ai-automod-enabled');
  if (!config.configured) {
    note.textContent = "AI automod isn't configured on this bot yet (missing API key) — ask the bot owner to set it up. Every other automod filter above still works normally.";
    note.classList.remove('hidden');
    enabledToggle.disabled = true;
  } else {
    note.classList.add('hidden');
    enabledToggle.disabled = false;
  }

  enabledToggle.checked = !!config.enabled;
  document.getElementById('ai-automod-strictness').value = config.strictness || 'moderate';
  document.getElementById('ai-automod-prompt').value = config.systemPrompt || '';
}

document.getElementById('ai-automod-save-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('ai-automod-feedback');
  const patch = {
    enabled: document.getElementById('ai-automod-enabled').checked,
    strictness: document.getElementById('ai-automod-strictness').value,
    systemPrompt: document.getElementById('ai-automod-prompt').value.trim(),
  };
  const res = await api('/api/ai-automod', { method: 'POST', body: JSON.stringify(patch) });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
  } else {
    const data = await res.json().catch(() => ({}));
    setFeedback(feedback, data.error || 'Failed to save.', false);
  }
});

async function setLockdown(locked) {
  const feedback = document.getElementById('lockdown-feedback');
  if (locked && !confirm('Lock down ALL text channels right now?')) return;

  const res = await api('/api/lockdown', { method: 'POST', body: JSON.stringify({ locked }) });
  const data = await res.json();

  if (res.ok) {
    setFeedback(feedback, locked ? `Locked ${data.channelsAffected} channels.` : `Unlocked ${data.channelsAffected} channels.`, true);
    refreshAuditLog();
  } else {
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

// ---------- Security: verification gate ----------

async function refreshVerification() {
  const res = await api('/api/verification');
  if (!res.ok) return;
  const data = await res.json();
  document.getElementById('verification-toggle').value = String(data.enabled);
}

async function saveVerification() {
  const feedback = document.getElementById('verification-feedback');
  const enabled = document.getElementById('verification-toggle').value === 'true';
  const res = await api('/api/verification', { method: 'POST', body: JSON.stringify({ enabled }) });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
  } else {
    setFeedback(feedback, 'Failed to save.', false);
  }
}

async function postVerification() {
  const feedback = document.getElementById('verification-feedback');
  const channelId = document.getElementById('verification-channel').value;
  if (!channelId) return;

  const res = await api('/api/verification/post', { method: 'POST', body: JSON.stringify({ channelId }) });
  if (res.ok) {
    setFeedback(feedback, 'Verify button posted!', true);
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

// ---------- Commands ----------

let commandsCache = [];

async function refreshCommands() {
  const res = await api('/api/commands');
  if (!res.ok) return;
  const data = await res.json();
  commandsCache = data.commands;
  document.getElementById('cmd-prefix-input').value = data.prefix;
  document.getElementById('cmd-prefix-secondary-input').value = data.secondaryPrefix || '';
  document.getElementById('cmd-count-label').textContent = `${data.commands.length} commands available, grouped by category.`;
  renderCommandList();
}

function renderCommandList() {
  const query = (document.getElementById('cmd-search').value || '').toLowerCase();
  const filtered = commandsCache.filter((c) => c.name.includes(query) || c.category.toLowerCase().includes(query) || c.description.toLowerCase().includes(query));

  const byCategory = {};
  for (const c of filtered) {
    (byCategory[c.category] = byCategory[c.category] || []).push(c);
  }

  const prefix = document.getElementById('cmd-prefix-input').value || '!';
  const el = document.getElementById('cmd-list');
  el.innerHTML = Object.entries(byCategory)
    .map(
      ([category, cmds]) => `
      <div class="command-category">
        <h3>${escapeHtml(category)}</h3>
        ${cmds
          .map(
            (c) => `
          <div class="toggle-row">
            <div>
              <span class="toggle-label"><code>${escapeHtml(prefix + c.name)}</code> ${escapeHtml(c.usage)}</span>
              <p class="muted small" style="margin:2px 0 0">${escapeHtml(c.description)}${c.permission ? ` — requires <strong>${escapeHtml(c.permission)}</strong>` : ' — everyone'}</p>
            </div>
            <label class="toggle-switch">
              <input type="checkbox" data-cmd-toggle="${c.name}" ${c.disabled ? '' : 'checked'} />
              <span class="toggle-slider"></span>
            </label>
          </div>`
          )
          .join('')}
      </div>`
    )
    .join('');

  document.querySelectorAll('[data-cmd-toggle]').forEach((input) => {
    input.addEventListener('change', () => toggleCommand(input.dataset.cmdToggle, !input.checked));
  });
}

async function saveCommandPrefix() {
  const feedback = document.getElementById('cmd-prefix-feedback');
  const prefix = document.getElementById('cmd-prefix-input').value.trim();
  const secondaryPrefix = document.getElementById('cmd-prefix-secondary-input').value.trim();
  if (!prefix) return setFeedback(feedback, 'Prefix cannot be empty.', false);

  const res = await api('/api/commands/prefix', { method: 'POST', body: JSON.stringify({ prefix, secondaryPrefix }) });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
    refreshCommands();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function toggleCommand(name, disabled) {
  await api(`/api/commands/${name}/toggle`, { method: 'POST', body: JSON.stringify({ disabled }) });
  refreshAuditLog();
  refreshCommands();
}

// ---------- Custom rate commands ----------

async function refreshRateCommands() {
  const res = await api('/api/rate-commands');
  if (!res.ok) return;
  const types = await res.json();
  const el = document.getElementById('rate-commands-list');

  if (types.length === 0) {
    el.innerHTML = '<span class="empty-hint">No rate commands yet.</span>';
    return;
  }

  el.innerHTML = types
    .map(
      (t) => `
    <div class="list-row">
      <div class="list-main">
        <div class="list-title">${escapeHtml(t.emoji)} <code>!rate${escapeHtml(t.key)}</code> <span class="muted small">(${escapeHtml(t.label)})</span></div>
      </div>
      <div class="list-actions">
        <button class="danger-button" data-rate-remove="${t.key}">Remove</button>
      </div>
    </div>`
    )
    .join('');

  document.querySelectorAll('[data-rate-remove]').forEach((btn) => {
    btn.addEventListener('click', () => removeRateCommand(btn.dataset.rateRemove));
  });
}

async function addRateCommand() {
  const feedback = document.getElementById('rate-command-feedback');
  const label = document.getElementById('rate-command-label').value.trim();
  const emoji = document.getElementById('rate-command-emoji').value.trim();
  if (!label) return setFeedback(feedback, 'Give it a name.', false);

  const res = await api('/api/rate-commands', { method: 'POST', body: JSON.stringify({ label, emoji }) });
  if (res.ok) {
    document.getElementById('rate-command-label').value = '';
    document.getElementById('rate-command-emoji').value = '';
    setFeedback(feedback, 'Added!', true);
    refreshRateCommands();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function removeRateCommand(key) {
  await api(`/api/rate-commands/${key}`, { method: 'DELETE' });
  refreshRateCommands();
  refreshAuditLog();
}

// ---------- Custom commands ----------

async function refreshCustomCommands() {
  const res = await api('/api/custom-commands');
  if (!res.ok) return;
  const list = await res.json();
  const el = document.getElementById('customcmd-list');

  renderCheckboxList('customcmd-roles', '/api/roles', [], (r) => r.name);

  if (list.length === 0) {
    el.innerHTML = '<span class="empty-hint">No custom commands yet.</span>';
    return;
  }

  el.innerHTML = list
    .map((c) => {
      const badges = [
        c.useEmbed ? '📋 embed' : null,
        c.visibility === 'private' ? '🔒 private' : null,
        c.cooldownSeconds ? `⏳ ${c.cooldownSeconds}s cooldown` : null,
        c.allowedRoleIds?.length ? `🎭 ${c.allowedRoleIds.length} role(s)` : null,
        `used ${c.useCount || 0}×`,
      ].filter(Boolean).join(' · ');
      return `
    <div class="list-row">
      <div class="list-main">
        <div class="list-title"><code>!${escapeHtml(c.name)}</code></div>
        <div class="list-sub">${escapeHtml(c.response.slice(0, 80))}${c.response.length > 80 ? '…' : ''}</div>
        <div class="list-sub muted small">${badges}</div>
      </div>
      <div class="list-actions">
        <button class="danger-button" data-customcmd-remove="${escapeHtml(c.name)}">Remove</button>
      </div>
    </div>`;
    })
    .join('');

  document.querySelectorAll('[data-customcmd-remove]').forEach((btn) => {
    btn.addEventListener('click', () => removeCustomCommand(btn.dataset.customcmdRemove));
  });
}

async function addCustomCommand() {
  const feedback = document.getElementById('customcmd-feedback');
  const name = document.getElementById('customcmd-name').value.trim();
  const response = document.getElementById('customcmd-response').value.trim();
  const imageUrl = document.getElementById('customcmd-image').value.trim();
  const useEmbed = document.getElementById('customcmd-use-embed').checked;
  const embedTitle = document.getElementById('customcmd-embed-title').value.trim();
  const color = document.getElementById('customcmd-color').value;
  const visibility = document.getElementById('customcmd-visibility').value;
  const cooldownSeconds = parseInt(document.getElementById('customcmd-cooldown').value, 10) || 0;
  const allowedRoleIds = getCheckedIds('customcmd-roles');
  if (!name || !response) return setFeedback(feedback, 'Give it a name and a response.', false);

  const res = await api('/api/custom-commands', {
    method: 'POST',
    body: JSON.stringify({
      name, response, useEmbed,
      embedTitle: embedTitle || undefined,
      color: useEmbed ? color : undefined,
      imageUrl: imageUrl || undefined,
      visibility, cooldownSeconds, allowedRoleIds,
    }),
  });
  if (res.ok) {
    document.getElementById('customcmd-name').value = '';
    document.getElementById('customcmd-response').value = '';
    document.getElementById('customcmd-image').value = '';
    document.getElementById('customcmd-embed-title').value = '';
    document.getElementById('customcmd-use-embed').checked = false;
    document.getElementById('customcmd-visibility').value = 'public';
    document.getElementById('customcmd-cooldown').value = 0;
    setFeedback(feedback, 'Added!', true);
    refreshCustomCommands();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function removeCustomCommand(name) {
  await api(`/api/custom-commands/${encodeURIComponent(name)}`, { method: 'DELETE' });
  refreshCustomCommands();
  refreshAuditLog();
}

// ---------- Role panels ----------

async function refreshRolePanels() {
  const [panelsRes, rolesRes, channelsRes] = await Promise.all([api('/api/role-panels'), api('/api/roles'), api('/api/channels')]);
  if (!panelsRes.ok) return;
  const panels = await panelsRes.json();
  const roles = rolesRes.ok ? await rolesRes.json() : [];
  const channels = channelsRes.ok ? await channelsRes.json() : [];
  renderRolePanels(panels, roles, channels);
}

function renderRolePanels(panels, roles, channels) {
  const el = document.getElementById('role-panels-list');
  if (panels.length === 0) {
    el.innerHTML = '<span class="empty-hint">No role panels yet — add one below.</span>';
    return;
  }

  const roleOptions = roles.map((r) => `<option value="${r.id}">${escapeHtml(r.name)}</option>`).join('');
  const channelOptions = channels.map((c) => `<option value="${c.id}">${c.parent ? escapeHtml(c.parent) + ' / ' : ''}${escapeHtml(c.name)}</option>`).join('');

  el.innerHTML = panels
    .map(
      (p) => `
    <div class="list-row" style="align-items:flex-start; flex-direction:column; gap:10px;">
      <div style="display:flex; justify-content:space-between; width:100%; align-items:center;">
        <div class="list-title">${escapeHtml(p.name)} <span class="muted small">(${p.roles.length}/5 roles)</span></div>
        <button class="danger-button" data-rp-remove-panel="${p.id}">Remove Panel</button>
      </div>
      <div style="display:flex; flex-wrap:wrap; gap:6px;">
        ${
          p.roles
            .map(
              (r) => `<span class="role-chip" style="border-color:var(--border); color:var(--text);">${escapeHtml(r.emoji)} ${escapeHtml(r.label)}
            <a href="#" data-rp-remove-role="${p.id}:${r.roleId}" style="margin-left:6px; color:var(--red);">×</a></span>`
            )
            .join('') || '<span class="muted small">No roles on this panel yet.</span>'
        }
      </div>
      <div class="row" style="margin-top:0; width:100%;">
        <select data-rp-role-select="${p.id}">${roleOptions}</select>
        <input type="text" placeholder="Label, e.g. Giveaway Pings" data-rp-role-label="${p.id}" />
        <input type="text" placeholder="Emoji" style="max-width:70px" data-rp-role-emoji="${p.id}" />
        <button class="secondary-button" data-rp-add-role="${p.id}">Add Role</button>
      </div>
      <div class="row" style="margin-top:0; width:100%;">
        <select data-rp-post-channel="${p.id}">${channelOptions}</select>
        <button class="primary-button" data-rp-post="${p.id}">Post Panel</button>
      </div>
    </div>`
    )
    .join('');

  document.querySelectorAll('[data-rp-remove-panel]').forEach((btn) => {
    btn.addEventListener('click', () => removeRolePanel(btn.dataset.rpRemovePanel));
  });
  document.querySelectorAll('[data-rp-remove-role]').forEach((link) => {
    link.addEventListener('click', (e) => {
      e.preventDefault();
      const [panelId, roleId] = link.dataset.rpRemoveRole.split(':');
      removeRoleFromPanel(panelId, roleId);
    });
  });
  document.querySelectorAll('[data-rp-add-role]').forEach((btn) => {
    btn.addEventListener('click', () => addRoleToPanel(btn.dataset.rpAddRole));
  });
  document.querySelectorAll('[data-rp-post]').forEach((btn) => {
    btn.addEventListener('click', () => postRolePanel(btn.dataset.rpPost));
  });
}

async function addRolePanel() {
  const feedback = document.getElementById('rp-add-feedback');
  const name = document.getElementById('rp-new-name').value.trim();
  if (!name) return setFeedback(feedback, 'Give the panel a name.', false);

  const body = {
    name,
    color: document.getElementById('rp-new-color').value || '#3fe8d6',
    title: document.getElementById('rp-new-title').value.trim() || name,
    description: document.getElementById('rp-new-description').value.trim() || 'Click a button below to toggle a notification role on or off.',
  };

  const res = await api('/api/role-panels', { method: 'POST', body: JSON.stringify(body) });
  if (res.ok) {
    ['rp-new-name', 'rp-new-title', 'rp-new-description'].forEach((id) => (document.getElementById(id).value = ''));
    setFeedback(feedback, 'Panel added!', true);
    refreshRolePanels();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function removeRolePanel(id) {
  await api(`/api/role-panels/${id}`, { method: 'DELETE' });
  refreshRolePanels();
  refreshAuditLog();
}

async function addRoleToPanel(panelId) {
  const roleId = document.querySelector(`[data-rp-role-select="${panelId}"]`).value;
  const label = document.querySelector(`[data-rp-role-label="${panelId}"]`).value.trim();
  const emoji = document.querySelector(`[data-rp-role-emoji="${panelId}"]`).value.trim();
  if (!roleId || !label) return alert('Pick a role and give it a label.');

  const res = await api(`/api/role-panels/${panelId}/roles`, { method: 'POST', body: JSON.stringify({ roleId, label, emoji }) });
  if (res.ok) {
    refreshRolePanels();
    refreshAuditLog();
  } else {
    const data = await res.json();
    alert(`Could not add role: ${data.error}`);
  }
}

async function removeRoleFromPanel(panelId, roleId) {
  await api(`/api/role-panels/${panelId}/roles/${roleId}`, { method: 'DELETE' });
  refreshRolePanels();
  refreshAuditLog();
}

async function postRolePanel(panelId) {
  const channelId = document.querySelector(`[data-rp-post-channel="${panelId}"]`).value;
  if (!channelId) return;
  const res = await api(`/api/role-panels/${panelId}/post`, { method: 'POST', body: JSON.stringify({ channelId }) });
  if (res.ok) {
    refreshAuditLog();
    alert('Panel posted!');
  } else {
    const data = await res.json();
    alert(`Could not post: ${data.error}`);
  }
}

// ---------- Join / leave messages ----------

async function refreshJoinLeaveConfig() {
  const res = await api('/api/join-leave-config');
  if (!res.ok) return;
  const config = await res.json();

  document.getElementById('joinmsg-enabled').checked = !!config.join.enabled;
  document.getElementById('joinmsg-channel').value = config.join.channelId || '';
  document.getElementById('joinmsg-title').value = config.join.title || '';
  document.getElementById('joinmsg-description').value = config.join.description || '';
  document.getElementById('joinmsg-image').value = config.join.imageUrl || '';
  document.getElementById('joinmsg-avatar-enabled').checked = config.join.avatarEnabled !== false;
  document.getElementById('joinmsg-color').value = config.join.color || '#3ecf8e';

  document.getElementById('leavemsg-enabled').checked = !!config.leave.enabled;
  document.getElementById('leavemsg-channel').value = config.leave.channelId || '';
  document.getElementById('leavemsg-title').value = config.leave.title || '';
  document.getElementById('leavemsg-description').value = config.leave.description || '';
  document.getElementById('leavemsg-image').value = config.leave.imageUrl || '';
  document.getElementById('leavemsg-avatar-enabled').checked = config.leave.avatarEnabled !== false;
  document.getElementById('leavemsg-color').value = config.leave.color || '#f0655f';
}

async function saveJoinLeaveConfig() {
  const feedback = document.getElementById('joinleave-feedback');
  const patch = {
    join: {
      enabled: document.getElementById('joinmsg-enabled').checked,
      channelId: document.getElementById('joinmsg-channel').value || null,
      title: document.getElementById('joinmsg-title').value,
      description: document.getElementById('joinmsg-description').value,
      imageUrl: document.getElementById('joinmsg-image').value,
      avatarEnabled: document.getElementById('joinmsg-avatar-enabled').checked,
      color: document.getElementById('joinmsg-color').value,
    },
    leave: {
      enabled: document.getElementById('leavemsg-enabled').checked,
      channelId: document.getElementById('leavemsg-channel').value || null,
      title: document.getElementById('leavemsg-title').value,
      description: document.getElementById('leavemsg-description').value,
      imageUrl: document.getElementById('leavemsg-image').value,
      avatarEnabled: document.getElementById('leavemsg-avatar-enabled').checked,
      color: document.getElementById('leavemsg-color').value,
    },
  };
  const res = await api('/api/join-leave-config', { method: 'POST', body: JSON.stringify(patch) });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
  } else {
    setFeedback(feedback, 'Failed to save.', false);
  }
}

// ---------- Per-server settings ----------

async function refreshGuildSettings() {
  const res = await api('/api/guild-config');
  if (!res.ok) return;
  const config = await res.json();
  document.getElementById('settings-counting-channel').value = config.countingChannelId || '';
  document.getElementById('settings-member-role').value = config.memberRoleId || '';
  document.getElementById('settings-modlogs-channel').value = config.modLogsChannelId || '';
  document.getElementById('settings-announcements-channel').value = config.announcementsChannelId || '';
  document.getElementById('settings-levelup-channel').value = config.levelUpChannelId || '';
  document.getElementById('settings-giveaway-ping-role').value = config.giveawayPingRoleId || '';
  document.getElementById('settings-announcement-ping-role').value = config.announcementPingRoleId || '';
  document.getElementById('settings-language').value = config.language || 'en';
  document.getElementById('emoji-style-select').value = config.emojiStyle || 'standard';
}

document.getElementById('emoji-style-save-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('emoji-style-feedback');
  const emojiStyle = document.getElementById('emoji-style-select').value;
  const res = await api('/api/guild-config', { method: 'POST', body: JSON.stringify({ emojiStyle }) });
  setFeedback(feedback, res.ok ? 'Saved!' : 'Failed to save.', res.ok);
  if (res.ok) refreshAuditLog();
});

async function refreshBotNickname() {
  const res = await api('/api/bot-nickname');
  if (!res.ok) return;
  const { nickname } = await res.json();
  document.getElementById('bot-nickname-input').value = nickname || '';
}

document.getElementById('bot-nickname-save-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('bot-nickname-feedback');
  const nickname = document.getElementById('bot-nickname-input').value.trim();
  const res = await api('/api/bot-nickname', { method: 'POST', body: JSON.stringify({ nickname: nickname || null }) });
  if (res.ok) {
    setFeedback(feedback, nickname ? `Nickname on this server set to "${nickname}".` : 'Reset to the bot\'s default name.', true);
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, data.error || 'Failed to save — try again.', false);
  }
});

async function refreshFeatureToggles() {
  const res = await api('/api/features');
  if (!res.ok) return;
  const list = await res.json();
  const el = document.getElementById('feature-toggles');

  el.innerHTML = list
    .map(
      (f) => `
      <div class="toggle-row">
        <div>
          <div class="toggle-label">${escapeHtml(f.label)}</div>
          <div class="muted small">${escapeHtml(f.description)}${f.globallyDisabled ? ' <strong>· turned off bot-wide by the owner right now, this switch has no effect until they turn it back on</strong>' : ''}</div>
        </div>
        <label class="toggle-switch">
          <input type="checkbox" data-feature-key="${f.key}" ${f.enabled ? 'checked' : ''} ${f.globallyDisabled ? 'disabled' : ''} />
          <span class="toggle-slider"></span>
        </label>
      </div>`
    )
    .join('');

  el.querySelectorAll('[data-feature-key]').forEach((input) => {
    input.addEventListener('change', async () => {
      const key = input.dataset.featureKey;
      const enabled = input.checked;
      const res = await api(`/api/features/${key}/toggle`, { method: 'POST', body: JSON.stringify({ enabled }) });
      if (!res.ok) input.checked = !enabled; // revert on failure
      refreshAuditLog();
    });
  });
}

async function saveGuildSettings() {
  const feedback = document.getElementById('settings-feedback');
  const patch = {
    countingChannelId: document.getElementById('settings-counting-channel').value || null,
    memberRoleId: document.getElementById('settings-member-role').value || null,
    modLogsChannelId: document.getElementById('settings-modlogs-channel').value || null,
    announcementsChannelId: document.getElementById('settings-announcements-channel').value || null,
    giveawayPingRoleId: document.getElementById('settings-giveaway-ping-role').value || null,
    announcementPingRoleId: document.getElementById('settings-announcement-ping-role').value || null,
    language: document.getElementById('settings-language').value || 'en',
  };
  const res = await api('/api/guild-config', { method: 'POST', body: JSON.stringify(patch) });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
  } else {
    setFeedback(feedback, 'Failed to save.', false);
  }
}

document.getElementById('levelup-channel-save-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('levelup-channel-feedback');
  const levelUpChannelId = document.getElementById('settings-levelup-channel').value || null;
  const res = await api('/api/guild-config', { method: 'POST', body: JSON.stringify({ levelUpChannelId }) });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
  } else {
    setFeedback(feedback, 'Failed to save.', false);
  }
});

// ---------- Level roles ----------

function renderLevelRoleTierRow(tier = { name: '', minLevel: '', maxLevel: '' }) {
  const row = document.createElement('div');
  row.className = 'level-role-tier-row';
  row.innerHTML = `
    <input type="text" class="tier-name" placeholder="Role name (e.g. Level 1-4)" value="${escapeHtml(tier.name || '')}" />
    <input type="number" class="tier-min" placeholder="Min level" min="0" value="${tier.minLevel ?? ''}" />
    <input type="number" class="tier-max" placeholder="Max level (blank = no cap)" min="0" value="${tier.maxLevel ?? ''}" />
    <button type="button" class="secondary-button tier-remove-btn">Remove</button>
  `;
  row.querySelector('.tier-remove-btn').addEventListener('click', () => row.remove());
  return row;
}

async function refreshLevelRoles() {
  const res = await api('/api/level-roles');
  if (!res.ok) return;
  const data = await res.json();
  document.getElementById('level-roles-enabled').checked = !!data.enabled;
  const container = document.getElementById('level-roles-tiers');
  container.innerHTML = '';
  (data.tiers || []).forEach((tier) => container.appendChild(renderLevelRoleTierRow(tier)));
}

document.getElementById('level-roles-add-tier-btn').addEventListener('click', () => {
  document.getElementById('level-roles-tiers').appendChild(renderLevelRoleTierRow());
});

document.getElementById('level-roles-save-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('level-roles-feedback');
  const enabled = document.getElementById('level-roles-enabled').checked;
  const tiers = Array.from(document.querySelectorAll('#level-roles-tiers .level-role-tier-row')).map((row) => ({
    name: row.querySelector('.tier-name').value.trim(),
    minLevel: row.querySelector('.tier-min').value,
    maxLevel: row.querySelector('.tier-max').value === '' ? null : row.querySelector('.tier-max').value,
  }));
  const res = await api('/api/level-roles', { method: 'POST', body: JSON.stringify({ enabled, tiers }) });
  if (res.ok) {
    setFeedback(feedback, enabled ? 'Saved — tier roles created/synced!' : 'Saved.', true);
    refreshAuditLog();
    refreshLevelRoles();
  } else {
    const data = await res.json().catch(() => ({}));
    setFeedback(feedback, data.error || 'Failed to save.', false);
  }
});

// ---------- XP boosts (double-XP voice channel + role multipliers) ----------

let xpBoostRolesCache = [];

function renderXpMultiplierRow(entry = { roleId: '', multiplier: '' }) {
  const row = document.createElement('div');
  row.className = 'level-role-tier-row xp-multiplier-row';
  const roleOptions = xpBoostRolesCache
    .map((r) => `<option value="${escapeHtml(r.id)}" ${r.id === entry.roleId ? 'selected' : ''}>${escapeHtml(r.name)}</option>`)
    .join('');
  row.innerHTML = `
    <select class="xp-mult-role">${roleOptions}</select>
    <input type="number" class="xp-mult-value" placeholder="Multiplier (e.g. 1.5)" min="0.1" max="10" step="0.1" value="${entry.multiplier ?? ''}" />
    <button type="button" class="secondary-button xp-mult-remove-btn">Remove</button>
  `;
  row.querySelector('.xp-mult-remove-btn').addEventListener('click', () => row.remove());
  return row;
}

async function refreshXpBoosts() {
  const [rolesRes, boostsRes] = await Promise.all([api('/api/roles'), api('/api/xp-boosts')]);
  if (rolesRes.ok) xpBoostRolesCache = await rolesRes.json();
  await populateVoiceChannelSelect(document.getElementById('xp-double-voice-channel'), { withNone: true });
  if (!boostsRes.ok) return;
  const data = await boostsRes.json();
  document.getElementById('xp-double-voice-channel').value = data.doubleXpVoiceChannelId || '';
  const container = document.getElementById('xp-role-multipliers');
  container.innerHTML = '';
  (data.multipliers || []).forEach((m) => container.appendChild(renderXpMultiplierRow(m)));
}

document.getElementById('xp-boosts-add-role-btn').addEventListener('click', () => {
  const container = document.getElementById('xp-role-multipliers');
  if (container.children.length >= 10) return;
  container.appendChild(renderXpMultiplierRow());
});

document.getElementById('xp-boosts-save-btn').addEventListener('click', async () => {
  const feedback = document.getElementById('xp-boosts-feedback');
  const doubleXpVoiceChannelId = document.getElementById('xp-double-voice-channel').value || null;
  const multipliers = Array.from(document.querySelectorAll('#xp-role-multipliers .xp-multiplier-row')).map((row) => ({
    roleId: row.querySelector('.xp-mult-role').value,
    multiplier: row.querySelector('.xp-mult-value').value,
  }));
  const res = await api('/api/xp-boosts', { method: 'POST', body: JSON.stringify({ doubleXpVoiceChannelId, multipliers }) });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
    refreshXpBoosts();
  } else {
    const data = await res.json().catch(() => ({}));
    setFeedback(feedback, data.error || 'Failed to save.', false);
  }
});

// ---------- Tickets ----------

let ticketPanelsCache = [];

// ---------- Ticket panel menu options editor ----------
//
// Shared by the "New panel" form (always mounted, starts empty) and the
// "Edit Menu Options" card (mounted fresh with a specific panel's current
// options whenever "Edit Menu" is clicked). Up to 5 rows, each its own
// emoji/label/description/category, all client-side state until Save/Add
// Panel actually posts it — the server re-validates and clamps to 5
// regardless (see dashboard.js/tickets.js), this is just the UI.
let ticketCategoriesCache = null;

async function getTicketCategories() {
  if (ticketCategoriesCache) return ticketCategoriesCache;
  const res = await api('/api/categories');
  ticketCategoriesCache = res.ok ? await res.json() : [];
  return ticketCategoriesCache;
}

async function createMenuOptionsEditor(containerEl, initialOptions) {
  const categories = await getTicketCategories();
  let options = (initialOptions || []).map((o) => ({ ...o }));

  function render() {
    const rows = options
      .map(
        (o, i) => `
      <div class="row menu-option-row" data-index="${i}">
        <input type="text" class="menu-opt-emoji" placeholder="🎫" maxlength="8" value="${escapeHtml(o.emoji || '')}" style="max-width:60px" />
        <input type="text" class="menu-opt-label" placeholder="Label, e.g. Bug Report" maxlength="100" value="${escapeHtml(o.label || '')}" />
        <input type="text" class="menu-opt-desc" placeholder="Description (optional)" maxlength="100" value="${escapeHtml(o.description || '')}" />
        <select class="menu-opt-category">
          <option value="">— use panel's category —</option>
          ${categories.map((c) => `<option value="${escapeHtml(c.id)}" ${c.id === o.categoryChannelId ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}
        </select>
        <button type="button" class="danger-button menu-opt-remove">×</button>
      </div>`
      )
      .join('');
    const addBtn = options.length < 5 ? `<button type="button" class="secondary-button menu-opt-add">+ Add Option</button>` : `<p class="muted small">Max 5 options.</p>`;
    containerEl.innerHTML = rows + addBtn;

    containerEl.querySelectorAll('.menu-option-row').forEach((rowEl) => {
      const idx = parseInt(rowEl.dataset.index, 10);
      rowEl.querySelector('.menu-opt-emoji').addEventListener('input', (e) => { options[idx].emoji = e.target.value; });
      rowEl.querySelector('.menu-opt-label').addEventListener('input', (e) => { options[idx].label = e.target.value; });
      rowEl.querySelector('.menu-opt-desc').addEventListener('input', (e) => { options[idx].description = e.target.value; });
      rowEl.querySelector('.menu-opt-category').addEventListener('change', (e) => { options[idx].categoryChannelId = e.target.value || null; });
      rowEl.querySelector('.menu-opt-remove').addEventListener('click', () => { options.splice(idx, 1); render(); });
    });
    const addBtnEl = containerEl.querySelector('.menu-opt-add');
    if (addBtnEl) addBtnEl.addEventListener('click', () => { options.push({ emoji: '', label: '', description: '', categoryChannelId: null }); render(); });
  }

  render();
  return {
    getOptions: () => options.filter((o) => o.label && o.label.trim()).map((o) => ({ ...o, label: o.label.trim() })),
    reset: () => { options = []; render(); },
  };
}

let newPanelMenuEditor = null;
let editPanelMenuEditor = null;
let editingPanelId = null;

async function refreshTicketConfig() {
  const res = await api('/api/tickets/config');
  if (!res.ok) return;
  const config = await res.json();

  const supportRoleIds = config.supportRoleIds || [];
  document.getElementById('ticket-support-role-1').value = supportRoleIds[0] || '';
  document.getElementById('ticket-support-role-2').value = supportRoleIds[1] || '';
  document.getElementById('ticket-support-role-3').value = supportRoleIds[2] || '';
  document.getElementById('ticket-closed-category').value = config.closedCategoryChannelId || '';
  document.getElementById('ticket-name-format').value = config.ticketNameFormat || '';
  document.getElementById('ticket-welcome-message').value = config.welcomeMessage || '';
  document.getElementById('ticket-max-open').value = config.maxOpenPerUser || 1;
  document.getElementById('ticket-autoclose').value = config.autoCloseHours || 0;
  document.getElementById('ticket-ai-summary-toggle').checked = !!config.aiSummaryEnabled;

  ticketPanelsCache = config.panels || [];
  renderTicketPanels();
  renderTicketPanelSelect();
}

function renderTicketPanels() {
  const el = document.getElementById('ticket-panels-list');
  if (ticketPanelsCache.length === 0) {
    el.innerHTML = '<span class="empty-hint">No panels yet — add one below.</span>';
    return;
  }
  el.innerHTML = ticketPanelsCache
    .map(
      (p) => `
    <div class="list-row">
      <div class="list-main">
        <div class="list-title">${escapeHtml(p.buttonEmoji || '🎫')} ${escapeHtml(p.name)} <span class="muted small">→ ${escapeHtml(p.buttonLabel)}</span></div>
        <div class="list-sub">Category: ${p.categoryChannelId ? escapeHtml(p.categoryChannelId) : 'none set'}</div>
        <div class="list-sub muted small">${p.menuOptions && p.menuOptions.length ? `🔽 ${p.menuOptions.length} menu option${p.menuOptions.length === 1 ? '' : 's'}` : 'Single button (no menu options)'}</div>
      </div>
      <div class="list-actions">
        ${vipActive ? `<button class="secondary-button vip-button" data-panel-edit-full="${p.id}">👑 Edit Panel</button>` : ''}
        <button class="secondary-button" data-panel-edit-menu="${p.id}">Edit Menu</button>
        <button class="danger-button" data-panel-remove="${p.id}">Remove</button>
      </div>
    </div>`
    )
    .join('');

  document.querySelectorAll('[data-panel-remove]').forEach((btn) => {
    btn.addEventListener('click', () => removeTicketPanel(btn.dataset.panelRemove));
  });
  document.querySelectorAll('[data-panel-edit-menu]').forEach((btn) => {
    btn.addEventListener('click', () => openMenuOptionsEditor(btn.dataset.panelEditMenu));
  });
  document.querySelectorAll('[data-panel-edit-full]').forEach((btn) => {
    btn.addEventListener('click', () => openFullPanelEditor(btn.dataset.panelEditFull));
  });
}

// VIP: full panel editor — name, button, embed (title/description/color),
// and category, all editable after the panel already exists (everyone can
// already set these up front when creating a panel; this is what unlocks
// changing them afterward). See dashboard.js's requireVip check on
// POST /api/tickets/panels/:id for the actual server-side enforcement —
// this button just doesn't render for a non-VIP server.
let editingFullPanelId = null;

async function openFullPanelEditor(panelId) {
  const panel = ticketPanelsCache.find((p) => p.id === panelId);
  if (!panel) return;
  editingFullPanelId = panelId;
  document.getElementById('ticket-panel-full-editor-name').textContent = panel.name;
  document.getElementById('ticket-panel-full-name').value = panel.name || '';
  document.getElementById('ticket-panel-full-button-label').value = panel.buttonLabel || '';
  document.getElementById('ticket-panel-full-button-emoji').value = panel.buttonEmoji || '';
  document.getElementById('ticket-panel-full-title').value = panel.panelTitle || '';
  document.getElementById('ticket-panel-full-description').value = panel.panelDescription || '';
  document.getElementById('ticket-panel-full-color').value = panel.panelColor || '#3fe8d6';
  await populateCategorySelect(document.getElementById('ticket-panel-full-category'), { withNone: true });
  document.getElementById('ticket-panel-full-category').value = panel.categoryChannelId || '';
  document.getElementById('ticket-panel-full-editor-card').classList.remove('hidden');
  document.getElementById('ticket-panel-full-editor-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function saveFullPanelEditor() {
  const feedback = document.getElementById('ticket-panel-full-editor-feedback');
  if (!editingFullPanelId) return;
  const name = document.getElementById('ticket-panel-full-name').value.trim();
  if (!name) return setFeedback(feedback, 'Give the panel a name.', false);

  const patch = {
    name,
    buttonLabel: document.getElementById('ticket-panel-full-button-label').value.trim() || name,
    buttonEmoji: document.getElementById('ticket-panel-full-button-emoji').value.trim() || '🎫',
    panelTitle: document.getElementById('ticket-panel-full-title').value.trim() || name,
    panelDescription: document.getElementById('ticket-panel-full-description').value.trim(),
    panelColor: document.getElementById('ticket-panel-full-color').value || '#3fe8d6',
    categoryChannelId: document.getElementById('ticket-panel-full-category').value || null,
  };

  const res = await api(`/api/tickets/panels/${editingFullPanelId}`, { method: 'POST', body: JSON.stringify(patch) });
  if (res.ok) {
    setFeedback(feedback, 'Panel saved!', true);
    cancelFullPanelEditor();
    refreshTicketConfig();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

function cancelFullPanelEditor() {
  editingFullPanelId = null;
  document.getElementById('ticket-panel-full-editor-card').classList.add('hidden');
  document.getElementById('ticket-panel-full-editor-feedback').textContent = '';
}

async function openMenuOptionsEditor(panelId) {
  const panel = ticketPanelsCache.find((p) => p.id === panelId);
  if (!panel) return;
  editingPanelId = panelId;
  document.getElementById('ticket-panel-menu-editor-name').textContent = panel.name;
  document.getElementById('ticket-panel-menu-editor-card').classList.remove('hidden');
  editPanelMenuEditor = await createMenuOptionsEditor(document.getElementById('ticket-panel-menu-editor'), panel.menuOptions || []);
  document.getElementById('ticket-panel-menu-editor-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function saveMenuOptionsEditor() {
  const feedback = document.getElementById('ticket-panel-menu-editor-feedback');
  if (!editingPanelId || !editPanelMenuEditor) return;
  const res = await api(`/api/tickets/panels/${editingPanelId}`, {
    method: 'POST',
    body: JSON.stringify({ menuOptions: editPanelMenuEditor.getOptions() }),
  });
  if (res.ok) {
    setFeedback(feedback, 'Menu options saved!', true);
    refreshTicketConfig();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

function cancelMenuOptionsEditor() {
  editingPanelId = null;
  editPanelMenuEditor = null;
  document.getElementById('ticket-panel-menu-editor-card').classList.add('hidden');
  document.getElementById('ticket-panel-menu-editor-feedback').textContent = '';
}

function renderTicketPanelSelect() {
  const select = document.getElementById('ticket-post-panel-select');
  select.innerHTML = ticketPanelsCache.map((p) => `<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('') || '<option value="">No panels yet</option>';
}

async function addTicketPanel() {
  const feedback = document.getElementById('ticket-panel-add-feedback');
  const name = document.getElementById('ticket-panel-name').value.trim();
  if (!name) return setFeedback(feedback, 'Give the panel a name.', false);

  const body = {
    name,
    buttonLabel: document.getElementById('ticket-panel-button-label').value.trim() || name,
    buttonEmoji: document.getElementById('ticket-panel-button-emoji').value.trim() || '🎫',
    panelTitle: document.getElementById('ticket-panel-title').value.trim() || name,
    panelDescription: document.getElementById('ticket-panel-description').value.trim() || 'Click the button below to open a private ticket with our staff.',
    panelColor: document.getElementById('ticket-panel-color').value || '#3fe8d6',
    categoryChannelId: document.getElementById('ticket-panel-category').value || null,
    menuOptions: newPanelMenuEditor ? newPanelMenuEditor.getOptions() : [],
  };

  const res = await api('/api/tickets/panels', { method: 'POST', body: JSON.stringify(body) });
  if (res.ok) {
    ['ticket-panel-name', 'ticket-panel-button-label', 'ticket-panel-button-emoji', 'ticket-panel-title', 'ticket-panel-description'].forEach((id) => {
      document.getElementById(id).value = '';
    });
    if (newPanelMenuEditor) newPanelMenuEditor.reset();
    setFeedback(feedback, 'Panel added!', true);
    refreshTicketConfig();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function removeTicketPanel(id) {
  await api(`/api/tickets/panels/${id}`, { method: 'DELETE' });
  refreshTicketConfig();
  refreshAuditLog();
}

async function saveTicketConfig() {
  const feedback = document.getElementById('ticket-config-feedback');
  const supportRoleIds = [...new Set(
    [
      document.getElementById('ticket-support-role-1').value,
      document.getElementById('ticket-support-role-2').value,
      document.getElementById('ticket-support-role-3').value,
    ].filter(Boolean)
  )];
  const patch = {
    supportRoleIds,
    closedCategoryChannelId: document.getElementById('ticket-closed-category').value || null,
    ticketNameFormat: document.getElementById('ticket-name-format').value || 'ticket-{username}',
    welcomeMessage: document.getElementById('ticket-welcome-message').value,
    maxOpenPerUser: parseInt(document.getElementById('ticket-max-open').value, 10) || 1,
    autoCloseHours: parseInt(document.getElementById('ticket-autoclose').value, 10) || 0,
    aiSummaryEnabled: document.getElementById('ticket-ai-summary-toggle').checked,
  };

  const res = await api('/api/tickets/config', { method: 'POST', body: JSON.stringify(patch) });
  if (res.ok) {
    setFeedback(feedback, 'Saved!', true);
    refreshAuditLog();
  } else {
    setFeedback(feedback, 'Failed to save.', false);
  }
}

async function postTicketPanel() {
  const feedback = document.getElementById('ticket-post-feedback');
  const panelId = document.getElementById('ticket-post-panel-select').value;
  const channelId = document.getElementById('ticket-post-channel').value;
  if (!panelId || !channelId) return setFeedback(feedback, 'Pick a panel and a channel.', false);

  const res = await api(`/api/tickets/panels/${panelId}/post`, { method: 'POST', body: JSON.stringify({ channelId }) });
  if (res.ok) {
    setFeedback(feedback, 'Panel posted!', true);
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function refreshTicketStats() {
  const res = await api('/api/tickets/stats');
  if (!res.ok) return;
  const s = await res.json();
  document.getElementById('ticket-stat-open').textContent = s.open;
  document.getElementById('ticket-stat-closed').textContent = s.closedTotal;
  document.getElementById('ticket-stat-avg').textContent = s.avgResolutionMinutes;
  document.getElementById('ticket-stat-total').textContent = s.totalTickets;
}

async function refreshOpenTickets() {
  const res = await api('/api/tickets?status=open');
  if (!res.ok) return;
  const list = await res.json();
  const el = document.getElementById('ticket-open-list');

  if (list.length === 0) {
    el.innerHTML = '<span class="empty-hint">No open tickets right now.</span>';
    return;
  }

  el.innerHTML = list
    .map(
      (t) => `
    <div class="list-row">
      <div class="list-main">
        <div class="list-title">#${t.number} — ${escapeHtml(t.userTag)} <span class="muted small">(${escapeHtml(t.panelName)})</span></div>
        <div class="list-sub">opened ${new Date(t.createdAt).toLocaleString()}</div>
      </div>
      <div class="list-actions">
        <button class="danger-button" data-ticket-close="${t.channelId}">Close</button>
      </div>
    </div>`
    )
    .join('');

  document.querySelectorAll('[data-ticket-close]').forEach((btn) => {
    btn.addEventListener('click', () => closeTicketAction(btn.dataset.ticketClose));
  });
}

async function refreshClosedTickets() {
  const res = await api('/api/tickets?status=closed');
  if (!res.ok) return;
  const list = await res.json();
  const el = document.getElementById('ticket-closed-list');

  if (list.length === 0) {
    el.innerHTML = '<span class="empty-hint">No closed tickets.</span>';
    return;
  }

  el.innerHTML = list
    .slice(0, 30)
    .map(
      (t) => `
    <div class="list-row">
      <div class="list-main">
        <div class="list-title">#${t.number} — ${escapeHtml(t.userTag)} <span class="muted small">(${escapeHtml(t.panelName)})</span></div>
        <div class="list-sub">closed by ${escapeHtml(t.closedBy || 'unknown')} · ${new Date(t.closedAt).toLocaleString()}</div>
      </div>
      <div class="list-actions">
        <button class="secondary-button" data-ticket-reopen="${t.channelId}">Reopen</button>
        <button class="danger-button" data-ticket-delete="${t.channelId}">Delete</button>
      </div>
    </div>`
    )
    .join('');

  document.querySelectorAll('[data-ticket-reopen]').forEach((btn) => {
    btn.addEventListener('click', () => reopenTicketAction(btn.dataset.ticketReopen));
  });
  document.querySelectorAll('[data-ticket-delete]').forEach((btn) => {
    btn.addEventListener('click', () => deleteTicketAction(btn.dataset.ticketDelete));
  });
}

async function closeTicketAction(channelId) {
  if (!confirm('Close this ticket? It will be hidden from the opener and moved to the closed-tickets category.')) return;
  const res = await api(`/api/tickets/${channelId}/close`, { method: 'POST' });
  if (res.ok) {
    refreshOpenTickets();
    refreshClosedTickets();
    refreshTicketStats();
    refreshAuditLog();
  } else {
    const data = await res.json();
    alert(`Could not close: ${data.error}`);
  }
}

async function reopenTicketAction(channelId) {
  const res = await api(`/api/tickets/${channelId}/reopen`, { method: 'POST' });
  if (res.ok) {
    refreshOpenTickets();
    refreshClosedTickets();
    refreshTicketStats();
    refreshAuditLog();
  } else {
    const data = await res.json();
    alert(`Could not reopen: ${data.error}`);
  }
}

async function deleteTicketAction(channelId) {
  if (!confirm('Permanently delete this ticket channel? This cannot be undone.')) return;
  const res = await api(`/api/tickets/${channelId}`, { method: 'DELETE' });
  if (res.ok) {
    refreshClosedTickets();
    refreshTicketStats();
    refreshAuditLog();
  } else {
    const data = await res.json();
    alert(`Could not delete: ${data.error}`);
  }
}

// ---------- Fun ----------

async function triggerFun(type) {
  const feedback = document.getElementById('fun-feedback');
  const channelId = document.getElementById('fun-channel').value;
  const targetUserId = document.getElementById('fun-target').value.trim() || undefined;

  if (!channelId) {
    setFeedback(feedback, 'Pick a channel first.', false);
    return;
  }

  const res = await api(`/api/fun/${type}`, { method: 'POST', body: JSON.stringify({ channelId, targetUserId }) });

  if (res.ok) {
    setFeedback(feedback, 'Posted!', true);
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

// ---------- Reaction roles ----------

async function refreshReactionRoles() {
  const res = await api('/api/reaction-roles');
  const el = document.getElementById('rr-list');
  if (!res.ok) return;
  const list = await res.json();

  if (list.length === 0) {
    el.innerHTML = '<span class="empty-hint">No reaction roles set up.</span>';
    return;
  }

  el.innerHTML = list
    .map(
      (r) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">${escapeHtml(r.emoji)} → role ${escapeHtml(r.roleId)}</div>
        </div>
        <div class="list-actions">
          <button class="danger-button" data-remove-reactionrole-id="${escapeHtml(r.messageId)}">Remove</button>
        </div>
      </div>
    `
    )
    .join('');

  el.querySelectorAll('[data-remove-reactionrole-id]').forEach((btn) => {
    btn.addEventListener('click', () => removeReactionRole(btn.dataset.removeReactionroleId));
  });
}

async function createReactionRole() {
  const feedback = document.getElementById('rr-feedback');
  const channelId = document.getElementById('rr-channel').value;
  const text = document.getElementById('rr-text').value.trim();
  const emoji = document.getElementById('rr-emoji').value.trim();
  const roleId = document.getElementById('rr-role').value;

  if (!channelId || !text || !emoji || !roleId) {
    setFeedback(feedback, 'All fields are required.', false);
    return;
  }

  const res = await api('/api/reaction-roles', { method: 'POST', body: JSON.stringify({ channelId, text, emoji, roleId }) });

  if (res.ok) {
    setFeedback(feedback, 'Reaction role created!', true);
    document.getElementById('rr-text').value = '';
    refreshReactionRoles();
    refreshAuditLog();
  } else {
    const data = await res.json();
    setFeedback(feedback, `Failed: ${data.error}`, false);
  }
}

async function removeReactionRole(messageId) {
  await api(`/api/reaction-roles/${messageId}`, { method: 'DELETE' });
  refreshReactionRoles();
  refreshAuditLog();
}

// ---------- Insights ----------

async function refreshInsights() {
  const [summaryRes, channelsRes, membersRes, growthRes] = await Promise.all([
    api('/api/stats/summary'),
    api('/api/stats/channels'),
    api('/api/stats/most-active'),
    api('/api/stats/growth'),
  ]);

  if (summaryRes.ok) {
    const summary = await summaryRes.json();
    document.getElementById('insights-new-members').textContent = summary.newMembersThisWeek;
    document.getElementById('insights-actions-total').textContent = summary.dashboardActionsTotal;
  }

  if (channelsRes.ok) {
    const channels = await channelsRes.json();
    const el = document.getElementById('insights-channels');
    el.innerHTML = channels.length
      ? channels.map((c) => `<div class="list-row"><div class="list-main"><div class="list-title">${escapeHtml(c.channel)}</div><div class="list-sub">${c.count} messages today</div></div></div>`).join('')
      : '<span class="empty-hint">No messages yet today.</span>';
  }

  if (membersRes.ok) {
    const members = await membersRes.json();
    const el = document.getElementById('insights-members');
    el.innerHTML = members.length
      ? members.map((m) => `<div class="list-row"><div class="list-main"><div class="list-title">${escapeHtml(m.tag)}</div><div class="list-sub">${m.count} messages all-time</div></div></div>`).join('')
      : '<span class="empty-hint">No activity recorded yet.</span>';
  }

  if (growthRes.ok) {
    const growth = await growthRes.json();
    const el = document.getElementById('insights-growth');
    el.innerHTML = growth.length
      ? growth
          .slice()
          .reverse()
          .map((g) => `<div class="list-row"><div class="list-main"><div class="list-title">${g.count} members</div><div class="list-sub">${new Date(g.time).toLocaleDateString()}</div></div></div>`)
          .join('')
      : '<span class="empty-hint">Not enough history yet — check back tomorrow.</span>';
  }
}

// ---------- Feature search ----------
//
// A static index of "feature label -> which tab it lives on", searched
// client-side with a plain substring match — no backend involved, this is
// purely a faster way to find a setting than clicking through every tab.

const FEATURE_INDEX = [
  { label: 'Bot Ping', tab: 'overview' },
  { label: 'Members count', tab: 'overview' },
  { label: 'Dashboard Uptime', tab: 'overview' },
  { label: 'Boost Tier', tab: 'overview' },
  { label: 'Server Info', tab: 'overview' },
  { label: 'Recent Activity', tab: 'overview' },

  { label: 'Members (search/list)', tab: 'moderation' },
  { label: 'Warnings', tab: 'moderation' },
  { label: 'Purge Messages', tab: 'moderation' },
  { label: 'Slowmode', tab: 'moderation' },
  { label: 'Banned Users', tab: 'moderation' },
  { label: 'Roles', tab: 'moderation' },

  { label: 'Send a Message', tab: 'messaging' },
  { label: 'Announcement Templates', tab: 'messaging' },
  { label: 'Direct Message a Member', tab: 'messaging' },
  { label: 'Create a Poll', tab: 'messaging' },

  { label: 'Auto-Moderation', tab: 'security' },
  { label: 'AI Automod', tab: 'security' },
  { label: 'Server Lockdown', tab: 'security' },
  { label: 'Verification Gate', tab: 'security' },

  { label: 'Command Prefix', tab: 'commands' },
  { label: 'Command List', tab: 'commands' },
  { label: 'Custom Commands', tab: 'commands' },

  { label: 'Ticket Global Settings', tab: 'tickets' },
  { label: 'Ticket Panels', tab: 'tickets' },
  { label: 'Post a Ticket Panel', tab: 'tickets' },
  { label: 'Open Tickets', tab: 'tickets' },
  { label: 'Closed Tickets', tab: 'tickets' },

  { label: 'Quick Fun', tab: 'fun' },
  { label: 'Custom Rate Commands', tab: 'fun' },
  { label: 'Role Panels', tab: 'fun' },
  { label: 'Reaction Roles', tab: 'fun' },

  { label: 'New Members (7 days)', tab: 'insights' },
  { label: 'Dashboard Actions Total', tab: 'insights' },
  { label: 'Most Active Channels', tab: 'insights' },
  { label: 'Most Active Members', tab: 'insights' },
  { label: 'Member Growth', tab: 'insights' },

  { label: 'Sticky Messages', tab: 'automation' },
  { label: 'Auto-Responses', tab: 'automation' },
  { label: 'Giveaways', tab: 'automation' },
  { label: 'Reminders', tab: 'automation' },
  { label: 'Join & Leave Messages', tab: 'automation' },
  { label: 'Stream Alerts (Twitch/YouTube)', tab: 'automation' },

  { label: 'Leaderboard / XP', tab: 'leveling' },
  { label: 'Level-Up Announcement Channel', tab: 'leveling' },

  { label: 'Bot Nickname', tab: 'server' },
  { label: 'Server Settings', tab: 'server' },
  { label: 'Bot Language', tab: 'server' },
  { label: 'Feature Toggles (XP, automod, anti-raid, etc.)', tab: 'server' },
  { label: 'Counting Game', tab: 'server' },
  { label: 'Dashboard Audit Log', tab: 'server' },

  { label: 'Guides / Variables Reference', tab: 'guides' },
  { label: 'Ticket variables ({count}, {username}, {user})', tab: 'guides' },
  { label: 'Join/Leave variables', tab: 'guides' },
  { label: 'Every Server (owner)', tab: 'admin' },
  { label: 'Branding / Watermark toggle (owner)', tab: 'admin' },
];

const featureSearchInput = document.getElementById('feature-search-input');
const featureSearchResults = document.getElementById('feature-search-results');

function renderFeatureSearch(query) {
  const q = query.trim().toLowerCase();
  if (!q) {
    featureSearchResults.classList.add('hidden');
    featureSearchResults.innerHTML = '';
    return;
  }

  const matches = FEATURE_INDEX.filter((f) => f.label.toLowerCase().includes(q)).slice(0, 8);
  featureSearchResults.innerHTML = matches.length
    ? matches
        .map(
          (f) => `<div class="feature-search-result" data-search-tab="${f.tab}">
            <span>${escapeHtml(f.label)}</span>
            <span class="feature-search-result-tab">${escapeHtml(f.tab)}</span>
          </div>`
        )
        .join('')
    : '<div class="feature-search-empty">No matching feature.</div>';
  featureSearchResults.classList.remove('hidden');

  featureSearchResults.querySelectorAll('[data-search-tab]').forEach((row) => {
    row.addEventListener('click', () => {
      const btn = document.querySelector(`.nav-button[data-tab="${row.dataset.searchTab}"]`);
      if (btn && !btn.classList.contains('hidden')) btn.click();
      featureSearchInput.value = '';
      featureSearchResults.classList.add('hidden');
      featureSearchInput.blur();
    });
  });
}

if (featureSearchInput) {
  featureSearchInput.addEventListener('input', () => renderFeatureSearch(featureSearchInput.value));
  featureSearchInput.addEventListener('focus', () => {
    if (featureSearchInput.value.trim()) renderFeatureSearch(featureSearchInput.value);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.appbar-search')) featureSearchResults.classList.add('hidden');
  });
  featureSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      featureSearchInput.value = '';
      featureSearchResults.classList.add('hidden');
      featureSearchInput.blur();
    }
  });
}

// ---------- AI agent widget ----------
//
// Everything here is UI plumbing only. The actual API key and every tool
// call live entirely server-side (see aiAgent.js) — this code just sends
// plain text to /api/ai/chat (guild-scoped like every other call, via the
// api() helper's x-guild-id header) and renders whatever comes back.

let aiHistory = [];
let aiBusy = false;

const aiToggleBtn = document.getElementById('ai-toggle-btn');
const aiPanel = document.getElementById('ai-panel');
const aiCloseBtn = document.getElementById('ai-close-btn');
const aiForm = document.getElementById('ai-form');
const aiInput = document.getElementById('ai-input');
const aiMessages = document.getElementById('ai-messages');
const aiSendBtn = document.getElementById('ai-send-btn');

function setAiOpen(open) {
  aiPanel.classList.toggle('hidden', !open);
  aiToggleBtn.classList.toggle('open', open);
  aiToggleBtn.setAttribute('aria-label', open ? 'Close Emerald AI' : 'Open Emerald AI');
  if (open && !aiInput.disabled) aiInput.focus();
}

aiToggleBtn.addEventListener('click', () => setAiOpen(aiPanel.classList.contains('hidden')));

aiCloseBtn.addEventListener('click', () => setAiOpen(false));

function addAiMessage(role, text) {
  const div = document.createElement('div');
  div.className = `ai-msg ai-msg-${role}`;
  div.textContent = text;
  aiMessages.appendChild(div);
  aiMessages.scrollTop = aiMessages.scrollHeight;
  return div;
}

// Every action chip names the concrete thing that happened, not just a raw
// tool identifier — e.g. "Created ticket panel" rather than "create_ticket_panel" —
// so a normal user can actually tell the work was done correctly without
// needing to know what the tools are called internally.
const AI_ACTION_LABELS = {
  create_ticket_panel: 'Created ticket panel',
  post_ticket_panel: 'Posted ticket panel',
  update_ticket_config: 'Updated ticket settings',
  close_ticket: 'Closed ticket',
  create_role_panel: 'Created role panel',
  add_role_to_panel: 'Added role to panel',
  post_role_panel: 'Posted role panel',
  create_reaction_role: 'Created reaction role',
  create_category: 'Created category',
  create_channel: 'Created channel',
  setup_full_server: 'Built out the full server structure',
  send_message: 'Sent message',
  send_announcement_template: 'Sent announcement',
  create_poll: 'Created poll',
  send_dm: 'Sent DM',
  timeout_member: 'Timed out member',
  warn_member: 'Warned member',
  clear_warnings: 'Cleared warnings',
  add_role_to_member: 'Added role',
  remove_role_from_member: 'Removed role',
  set_slowmode: 'Set slowmode',
  update_automod_settings: 'Updated automod settings',
  set_verification_gate: 'Updated verification gate',
  post_verification_button: 'Posted verification button',
  set_sticky_message: 'Set sticky message',
  add_autoresponse: 'Added auto-response',
  start_giveaway: 'Started giveaway',
  schedule_reminder: 'Scheduled reminder',
  add_rate_command: 'Added rate command',
  create_custom_command: 'Created custom command',
  remove_custom_command: 'Removed custom command',
  update_guild_config: 'Updated server settings',
  set_command_prefix: 'Changed command prefix',
  toggle_command: 'Toggled command',
  reset_counting_game: 'Reset counting game',
  post_fun_content: 'Posted fun content',
};

function aiActionLabel(toolName) {
  return AI_ACTION_LABELS[toolName] || toolName.replace(/_/g, ' ');
}

function addAiActions(actions) {
  if (!actions || !actions.length) return;
  const wrap = document.createElement('div');
  wrap.className = 'ai-actions';
  wrap.innerHTML = actions
    .map((a) => `<span class="ai-action-chip ${a.ok ? 'ok' : 'fail'}">${a.ok ? '<svg class="ai-chip-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' : '<svg class="ai-chip-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'}${escapeHtml(aiActionLabel(a.tool))}</span>`)
    .join('');
  aiMessages.appendChild(wrap);
  aiMessages.scrollTop = aiMessages.scrollHeight;
}

// Sensitive tool calls (ban, kick, purge, lockdown, bulk role changes) come
// back as *proposals*, never already executed — this renders each one with
// its own Confirm/Cancel buttons. Nothing happens until the user clicks
// Confirm, which is a fresh, separately-authorized request to the server;
// this UI is just a prompt, not the thing enforcing the pause.
function addAiPendingActions(pendingActions) {
  if (!pendingActions || !pendingActions.length) return;
  pendingActions.forEach((pending) => {
    const div = document.createElement('div');
    div.className = 'ai-msg ai-msg-confirm';
    div.innerHTML = `
      <div class="ai-confirm-text"><svg class="ai-warn-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4l9 16H3L12 4z"/><path d="M12 10v4M12 17.2v.1"/></svg><span>${escapeHtml(pending.description)}</span></div>
      <div class="ai-confirm-buttons">
        <button class="danger-button ai-confirm-yes">Confirm</button>
        <button class="secondary-button ai-confirm-no">Cancel</button>
      </div>`;
    aiMessages.appendChild(div);
    aiMessages.scrollTop = aiMessages.scrollHeight;

    div.querySelector('.ai-confirm-yes').addEventListener('click', async () => {
      div.querySelectorAll('button').forEach((b) => (b.disabled = true));
      try {
        const res = await api('/api/ai/confirm', {
          method: 'POST',
          body: JSON.stringify({ tool: pending.tool, args: pending.args }),
        });
        const data = await res.json();
        div.querySelector('.ai-confirm-buttons').innerHTML = res.ok && data.ok
          ? `<span class="ai-action-chip ok"><svg class="ai-chip-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>${escapeHtml(aiActionLabel(pending.tool))}</span>`
          : `<span class="ai-action-chip fail"><svg class="ai-chip-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>Failed — try again</span>`;
        if (res.ok && data.ok) refreshEverything();
      } catch {
        div.querySelector('.ai-confirm-buttons').innerHTML = `<span class="ai-action-chip fail"><svg class="ai-chip-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>Failed — try again</span>`;
      }
    });

    div.querySelector('.ai-confirm-no').addEventListener('click', () => {
      div.querySelector('.ai-confirm-buttons').innerHTML = `<span class="ai-action-chip fail">Cancelled</span>`;
    });
  });
}

document.querySelectorAll('#ai-suggestions button').forEach((btn) => {
  btn.addEventListener('click', () => {
    aiInput.value = btn.dataset.prompt;
    aiForm.requestSubmit();
  });
});

aiForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = aiInput.value.trim();
  if (!text || aiBusy || !selectedGuildId) return;
  document.getElementById('ai-suggestions')?.remove();

  addAiMessage('user', text);
  aiInput.value = '';
  aiBusy = true;
  aiSendBtn.disabled = true;
  const thinking = addAiMessage('thinking', '');
  thinking.className = 'ai-thinking';
  thinking.innerHTML = '<span></span><span></span><span></span>';
  thinking.setAttribute('aria-label', 'Working on it');

  try {
    const res = await api('/api/ai/chat', {
      method: 'POST',
      body: JSON.stringify({ message: text, history: aiHistory, model: document.getElementById('ai-model-select').value }),
    });
    thinking.remove();
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      addAiMessage('error', errData.message || 'Failed — try again.');
      return;
    }
    const data = await res.json();
    addAiMessage('assistant', data.reply);
    addAiActions(data.actions);
    addAiPendingActions(data.pendingActions);
    if (data.actions && data.actions.length) refreshEverything();
    aiHistory.push({ role: 'user', content: text }, { role: 'assistant', content: data.reply });
    if (aiHistory.length > 20) aiHistory = aiHistory.slice(-20);
  } catch (err) {
    thinking.remove();
    addAiMessage('error', 'Failed — try again.');
  } finally {
    aiBusy = false;
    aiSendBtn.disabled = false;
  }
});

// ---------- Music ----------

async function refreshMusicSettings() {
  const res = await api('/api/music/settings');
  if (!res.ok) return;
  const { settings, commands } = await res.json();
  document.getElementById('music-announce').checked = !!settings.announceNowPlaying;
  document.getElementById('music-default-volume').value = settings.defaultVolume;
  document.getElementById('music-max-queue').value = settings.maxQueueSize;
  document.getElementById('music-max-duration').value = Math.round((settings.maxSongDurationSeconds || 0) / 60);
  document.getElementById('music-idle-timeout').value = settings.idleDisconnectSeconds;
  document.getElementById('music-voteskip-enabled').checked = !!settings.voteSkipEnabled;
  document.getElementById('music-voteskip-threshold').value = settings.voteSkipThresholdPercent;
  document.getElementById('music-lyrics-enabled').checked = !!settings.lyricsEnabled;
  await renderMusicPermissions(commands, settings.commandPermissions || {});
}

// One compact multi-select per command (roles fetched once and reused for
// all of them) instead of a full checkbox list repeated 13 times — same
// "pick one or more roles" control already used elsewhere in the dashboard
// (ctrl/cmd-click or shift-click to select multiple), just far less
// vertical space than a scroll-list toggle-row per role per command.
async function renderMusicPermissions(commands, commandPermissions) {
  const container = document.getElementById('music-permissions-list');
  const res = await api('/api/roles');
  const roles = res.ok ? await res.json() : [];

  container.innerHTML = commands
    .map((c) => {
      const selected = new Set(commandPermissions[c.key] || []);
      const options = roles
        .map((r) => `<option value="${escapeHtml(r.id)}" ${selected.has(r.id) ? 'selected' : ''}>${escapeHtml(r.name)}</option>`)
        .join('');
      return `
      <div class="row music-perm-row" title="${escapeHtml(c.description)}">
        <span class="music-perm-label">${c.defaultOpen ? '' : '🔒 '}<code>${escapeHtml(c.label)}</code></span>
        <select id="music-perm-${escapeHtml(c.key)}" multiple size="3">${options}</select>
      </div>`;
    })
    .join('');
}

async function saveMusicSettings() {
  const feedback = document.getElementById('music-settings-feedback');
  const patch = {
    announceNowPlaying: document.getElementById('music-announce').checked,
    defaultVolume: parseInt(document.getElementById('music-default-volume').value, 10) || 100,
    maxQueueSize: parseInt(document.getElementById('music-max-queue').value, 10) || 100,
    maxSongDurationSeconds: (parseInt(document.getElementById('music-max-duration').value, 10) || 0) * 60,
    idleDisconnectSeconds: parseInt(document.getElementById('music-idle-timeout').value, 10) || 180,
    voteSkipEnabled: document.getElementById('music-voteskip-enabled').checked,
    voteSkipThresholdPercent: parseInt(document.getElementById('music-voteskip-threshold').value, 10) || 50,
    lyricsEnabled: document.getElementById('music-lyrics-enabled').checked,
  };
  const res = await api('/api/music/settings', { method: 'POST', body: JSON.stringify(patch) });
  setFeedback(feedback, res.ok ? 'Saved!' : 'Failed to save.', res.ok);
  if (res.ok) refreshAuditLog();
}

async function saveMusicPermissions() {
  const feedback = document.getElementById('music-permissions-feedback');
  const res = await api('/api/music/settings');
  if (!res.ok) return setFeedback(feedback, 'Failed to save.', false);
  const { commands } = await res.json();
  const commandPermissions = {};
  for (const c of commands) {
    const select = document.getElementById(`music-perm-${c.key}`);
    commandPermissions[c.key] = select ? [...select.selectedOptions].map((o) => o.value) : [];
  }
  const saveRes = await api('/api/music/settings', { method: 'POST', body: JSON.stringify({ commandPermissions }) });
  setFeedback(feedback, saveRes.ok ? 'Saved!' : 'Failed to save.', saveRes.ok);
  if (saveRes.ok) refreshAuditLog();
}

async function refreshMusicStatus() {
  const el = document.getElementById('music-nowplaying');
  const queueEl = document.getElementById('music-queue-list');
  if (!el || !queueEl) return;
  const res = await api('/api/music/status');
  if (!res.ok) return;
  const status = await res.json();

  const automaticBanner = status.automatic
    ? `<p class="feedback-text ok">🔀 Automatic mode running: <strong>${escapeHtml(status.automatic.mood)}</strong> — only admins can control music (<code>!automaticstop</code> to end it).</p>`
    : '';

  if (!status.connected || !status.current) {
    el.innerHTML = automaticBanner + '<p class="muted small">Nothing is playing right now.</p>';
  } else {
    el.innerHTML = automaticBanner + `<p>${status.paused ? '⏸️' : '▶️'} <strong>${escapeHtml(status.current.title)}</strong>${status.current.isAdmin ? ' 👑' : ''} — requested by ${escapeHtml(status.current.requestedByTag || status.current.requestedBy)}</p><p class="muted small">Volume: ${status.volume}% ${status.looping ? '• Looping' : ''}</p>`;
  }

  if (status.queue.length === 0) {
    queueEl.innerHTML = '<span class="empty-hint">Nothing queued.</span>';
  } else {
    queueEl.innerHTML = status.queue
      .map(
        (e, i) => `
      <div class="list-row">
        <div class="list-main"><div class="list-title">${i + 1}. ${escapeHtml(e.title)}${e.isAdmin ? ' 👑' : ''}</div></div>
        <div class="list-actions">
          <button class="danger-button" data-music-remove="${escapeHtml(e.id)}">Remove</button>
        </div>
      </div>`
      )
      .join('');
    queueEl.querySelectorAll('[data-music-remove]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await api(`/api/music/queue/${btn.dataset.musicRemove}`, { method: 'DELETE' });
        refreshMusicStatus();
      });
    });
  }
}

async function musicControl(action) {
  const feedback = document.getElementById('music-control-feedback');
  const res = await api(`/api/music/${action}`, { method: 'POST' });
  const data = await res.json().catch(() => ({}));
  setFeedback(feedback, res.ok ? 'Done.' : data.error || 'Failed.', res.ok);
  refreshMusicStatus();
}

async function setMusicVolume() {
  const feedback = document.getElementById('music-control-feedback');
  const volume = document.getElementById('music-volume-input').value;
  const res = await api('/api/music/volume', { method: 'POST', body: JSON.stringify({ volume }) });
  const data = await res.json().catch(() => ({}));
  setFeedback(feedback, res.ok ? `Volume set to ${data.volume}%.` : data.error || 'Failed.', res.ok);
}

async function queueMusicFromDashboard() {
  const feedback = document.getElementById('music-play-feedback');
  const input = document.getElementById('music-play-input');
  const query = input.value.trim();
  if (!query) return;
  const res = await api('/api/music/play', { method: 'POST', body: JSON.stringify({ query }) });
  const data = await res.json().catch(() => ({}));
  if (res.ok) {
    setFeedback(feedback, data.startingNow ? `Now playing: ${data.title}` : `Queued at position ${data.position + 1}: ${data.title}`, true);
    input.value = '';
    refreshMusicStatus();
  } else {
    setFeedback(feedback, data.error || 'Failed.', false);
  }
}

async function refreshMusicHistory() {
  const el = document.getElementById('music-history-list');
  if (!el) return;
  const res = await api('/api/music/history');
  if (!res.ok) return;
  const entries = await res.json();
  if (entries.length === 0) {
    el.innerHTML = '<span class="empty-hint">Nothing played yet.</span>';
    return;
  }
  el.innerHTML = entries
    .map(
      (e) => `
      <div class="list-row">
        <div class="list-main">
          <div class="list-title">${escapeHtml(e.title)}${e.isAdmin ? ' 👑' : ''}</div>
          <div class="muted small">Requested by ${escapeHtml(e.requestedByTag || e.requestedBy)} • ${new Date(e.playedAt).toLocaleString()}</div>
        </div>
      </div>`
    )
    .join('');
}

boot();
