'use strict';
// Terms of Service, Privacy Policy and Acceptable Use rules, rendered as plain standalone pages.
// TERMS_V must be raised whenever the texts change materially: every user then has to accept again.
const TERMS_V = 1;
const UPDATED = '2026-12-09';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const PAGES = {
  terms: {
    title: 'Terms of Service',
    body: `
<p class="lead">These terms apply to everyone who uses Emerald Hosting ("the service"), a free hosting service for Discord bots, small bot dashboards and images. By logging in you agree to them, to the <a href="/rules">Acceptable Use Rules</a> and to the <a href="/privacy">Privacy Policy</a>.</p>
<h2>1. What the service is</h2>
<p>Emerald Hosting runs your Discord bot code on shared, small hardware and gives you a control panel, logs, an optional dashboard address and an image host. It is a free hobby service run by one person. It is not a company product and comes with no service agreement.</p>
<h2>2. Your account</h2>
<ul><li>You log in with Discord. You must meet the minimum age that Discord requires in your country and you must follow the <a href="https://discord.com/terms" rel="noopener">Discord Terms of Service</a> and Community Guidelines.</li>
<li>One person, one account. Each account may host up to 3 bots. Creating additional accounts to get around limits is not allowed; the service checks this with an anonymous network fingerprint.</li>
<li>You are responsible for everything that happens under your account, including API tokens you create. Keep tokens and bot tokens secret.</li></ul>
<h2>3. Your content and your bots</h2>
<ul><li>You keep all rights to your code and images. You give the service the limited permission to store, run, scan and (for images and dashboards) publicly serve them, only to operate the service.</li>
<li>You promise that you own your content or have permission to use it, and that it does not break the law, the <a href="/rules">Acceptable Use Rules</a> or the rights of others.</li>
<li>Images you upload receive a public link. Anyone with the link can see the image. Do not upload anything private.</li></ul>
<h2>4. Moderation and enforcement</h2>
<ul><li>The service scans project files before every start. Software that is clearly forbidden cannot be started. Repeated attempts lead to an automatic suspension.</li>
<li>Images can be reported by anyone. Reported images are hidden automatically after several independent reports and reviewed by the operator.</li>
<li>The operator may stop, lock or delete any bot, dashboard, image or account at any time, with or without notice, especially in cases of abuse, security risks, legal requests or to protect the platform. Bots that exceed resource limits are stopped automatically.</li>
<li>Abuse may be reported to Discord, hosting providers or the authorities where the law allows or requires it.</li></ul>
<h2>5. Limits and fair use</h2>
<p>Memory, CPU, disk, bandwidth and the number of bots, files and images are limited and may change. Do not try to avoid, test or attack these limits. Do not attack, probe or overload the service or other users.</p>
<h2>6. No guarantee, availability and data</h2>
<ul><li>The service is provided "as is" and "as available". It can be slow, restart or be unavailable, and it can end at any time.</li>
<li>There is no guarantee that your bot runs without interruption, and no guarantee that data is never lost. Keep your own backups of your code.</li></ul>
<h2>7. Liability</h2>
<p>To the extent permitted by law, the operator is not liable for lost data, lost profit, downtime or damage caused by the use of the service or by other users. Nothing in these terms limits liability that cannot be limited by law (for example for intent or for injury to life, body or health).</p>
<h2>8. Your responsibility towards others</h2>
<p>If a third party makes a claim because of your bot, your dashboard or your images, you are responsible for it and you agree to release the operator from claims that result from your content, as far as the law permits.</p>
<h2>9. Ending</h2>
<p>You can stop using the service at any time and delete your bots and images in the panel. The operator can end or change the service at any time. Sections that are meant to continue (such as 4, 7 and 8) continue after the end.</p>
<h2>10. Changes</h2>
<p>These terms can change. Important changes require you to accept the new version when you next use the service. If you do not agree, stop using it.</p>
<h2>11. Contact</h2>
<p>Questions or complaints: use the contact options in the "Developer" section of the start page, or the <a href="/report">report form</a>.</p>
<p class="muted">This is a plain-language template for a free hobby service. It is not legal advice and does not replace a review for your country.</p>`,
  },
  privacy: {
    title: 'Privacy Policy',
    body: `
<p class="lead">This page explains which data Emerald Hosting processes, why, and what you can do about it. We keep it small on purpose.</p>
<h2>1. Who is responsible</h2>
<p>The operator of the service (see the "Developer" section of the start page and the <a href="/report">contact form</a>).</p>
<h2>2. Data and purposes</h2>
<table>
<tr><th>Data</th><th>Why</th><th>How long</th></tr>
<tr><td>Discord user id, username, avatar link (from Discord login, "identify" scope only)</td><td>Account, login, ownership of bots</td><td>Until you delete the account or ask for deletion</td></tr>
<tr><td>Anonymous network fingerprint (a keyed hash of your IP address, not the IP itself)</td><td>Prevent several accounts per person and abuse</td><td>While the account exists</td></tr>
<tr><td>Bot files, start command, settings</td><td>Run your bot</td><td>Until you delete the bot</td></tr>
<tr><td>Environment variables (such as your bot token)</td><td>Passed to your bot; stored encrypted (AES-256-GCM)</td><td>Until you delete them or the bot</td></tr>
<tr><td>Images you upload</td><td>Public image hosting for you</td><td>Until you delete them or the account</td></tr>
<tr><td>Bot console output</td><td>Show you the logs</td><td>Kept in memory only, lost on restart</td></tr>
<tr><td>Activity log (starts, stops, moderation events)</td><td>Security, abuse handling, your activity page</td><td>60 days</td></tr>
<tr><td>Reports you send</td><td>Handle abuse reports</td><td>60 days</td></tr>
<tr><td>Technical request data (IP address, time, URL) in server and provider logs</td><td>Operation and security</td><td>As long as the hosting provider keeps its logs</td></tr>
</table>
<p>Legal bases (for users in the EU/EEA): performance of the service you asked for (Art. 6(1)(b) GDPR) and the legitimate interest in security and abuse prevention (Art. 6(1)(f) GDPR).</p>
<h2>3. What we do not do</h2>
<p>No advertising, no tracking cookies, no analytics, no selling of data. The only cookie is the login session cookie (strictly necessary). Fonts are served from the site itself.</p>
<h2>4. Processors and recipients</h2>
<ul><li><b>Discord</b> (login, and the optional message that Emerald Bot sends you when your bot crashes, if you switch it on).</li>
<li><b>Render</b> (server hosting) and <b>Supabase</b> (database), which store and process the data above on our behalf.</li>
<li>Public information (a bot's dashboard, your images) is visible to everyone who has the link.</li></ul>
<p>Providers can process data outside your country, for example in the USA or the EU.</p>
<h2>5. Your rights</h2>
<p>You can access, correct or delete your data, restrict or object to its processing and receive your data, as far as the law of your country gives you these rights. You can delete bots, images and API tokens yourself in the panel. For full account deletion or any other request, use the <a href="/report">contact form</a> or the contact options on the start page. You can also complain to your local data protection authority.</p>
<h2>6. Security</h2>
<p>Connections use HTTPS, secrets are encrypted, bots run in isolated users with limits, and uploaded files are checked. No system is perfectly secure; tell us about problems via the <a href="/report">report form</a>.</p>
<h2>7. Children</h2>
<p>The service is not meant for people below the minimum age that Discord requires in their country.</p>
<h2>8. Changes</h2>
<p>This policy can change; the date below shows the current version.</p>
<p class="muted">This is a plain-language template for a free hobby service. It is not legal advice and does not replace a review for your country (for example a legal notice / imprint, if your law requires one).</p>`,
  },
  rules: {
    title: 'Acceptable Use Rules',
    body: `
<p class="lead">Emerald Hosting is free and shared. These rules keep it safe and fast for everyone. Breaking them can lead to a locked bot, deleted content or a suspended account.</p>
<h2>Not allowed: software</h2>
<ul>
<li>Crypto mining or anything that burns CPU for profit</li>
<li>DDoS, flooding, stress-testing or "booter" tools; port scanners, exploit and hacking tools</li>
<li>Token grabbers, stealers, keyloggers, phishing, fake "free Nitro" pages, scams</li>
<li>Self-bots (automating a normal user account) and anything else against the <a href="https://discord.com/terms" rel="noopener">Discord Terms</a> or Developer Policy</li>
<li>Nuke or raid bots; bots meant to spam, mass-DM, harass or mass-ban</li>
<li>Reverse shells, remote access tools, proxies, VPNs, tunnels, torrent or file-sharing software</li>
<li>Code that is hidden or obfuscated so it cannot be reviewed</li>
<li>Attempts to leave the sandbox, read other bots' data, reach the platform's internal network or its secrets</li>
</ul>
<h2>Not allowed: images and content</h2>
<ul>
<li>Sexual content involving minors, or any sexual content you are not allowed to share. Zero tolerance: such content is deleted at once and reported to the authorities</li>
<li>Pornography, extreme violence, gore, or content that shows real people without their permission</li>
<li>Hate, harassment, threats, doxxing or other people's private data</li>
<li>Copyrighted material you have no right to share; counterfeit, illegal goods or services</li>
<li>Malware, hidden code or archives disguised as images. Only real PNG, JPG, GIF and WebP images are accepted</li>
<li>Using the image host as a general file host, a CDN for other websites at large scale, or for adverts and spam</li>
</ul>
<h2>Fair use</h2>
<ul><li>3 bots per person, no alternate accounts to avoid limits.</li>
<li>Stay within memory, CPU, disk and image limits. A bot above its memory limit for 10 seconds is stopped; far above it is stopped immediately and locked.</li>
<li>Do not attack or test the platform. Report security problems with the <a href="/report">report form</a> instead.</li></ul>
<h2>How we enforce</h2>
<ul><li>Automatic scan before every start. Forbidden software cannot start. Three blocked attempts in a week suspend the account.</li>
<li>Anyone can report an image or bot. Images with several independent reports are hidden automatically and reviewed.</li>
<li>The operator may remove content and suspend accounts, and may report serious cases to Discord and the authorities.</li></ul>
<p>Found something that breaks these rules? <a href="/report">Report it</a>.</p>`,
  },
};

function page(key) {
  const p = PAGES[key];
  if (!p) return null;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(p.title)} · Emerald Hosting</title><meta name="robots" content="index,follow">
<link rel="icon" type="image/png" href="/favicon.png"><link rel="stylesheet" href="/fonts.css?v=1"><link rel="stylesheet" href="/legal.css?v=2"></head>
<body><header><a class="brand" href="/"><img src="/logo-s.png" width="28" height="28" alt="">Emerald Hosting</a><nav><a href="/terms"${key === 'terms' ? ' class="on"' : ''}>Terms</a><a href="/privacy"${key === 'privacy' ? ' class="on"' : ''}>Privacy</a><a href="/rules"${key === 'rules' ? ' class="on"' : ''}>Rules</a><a href="/report">Report</a><a class="go" href="/dashboard">Open panel</a></nav></header>
<main><h1>${esc(p.title)}</h1><p class="muted">Version ${TERMS_V} · last updated ${UPDATED}</p>${p.body}</main>
<footer><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/rules">Rules</a> · <a href="/report">Report abuse</a></footer></body></html>`;
}

function reportPage(loggedIn, nextPath) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Report abuse · Emerald Hosting</title><meta name="robots" content="noindex">
<link rel="icon" type="image/png" href="/favicon.png"><link rel="stylesheet" href="/fonts.css?v=1"><link rel="stylesheet" href="/legal.css?v=2"></head>
<body><header><a class="brand" href="/"><img src="/logo-s.png" width="28" height="28" alt="">Emerald Hosting</a><nav><a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/rules">Rules</a><a class="on" href="/report">Report</a><a class="go" href="/dashboard">Open panel</a></nav></header>
<main><h1>Report abuse or contact us</h1><p class="lead">Use this form to report an image, a bot or a dashboard that breaks the <a href="/rules">rules</a>, to report a security problem, or to ask a privacy question. You need to be logged in with Discord, so reports can not be used for spam.</p>
${loggedIn ? '' : `<div id="gate"><p>Please log in with Discord to send a report.</p><a class="dcbtn" href="/auth/login?next=${encodeURIComponent(nextPath || '/report')}"><svg class=\"dc\" xmlns=\"http://www.w3.org/2000/svg\" width=\"16\" height=\"16\" fill=\"currentColor\" viewBox=\"0 0 16 16\" aria-hidden=\"true\"><path d=\"M13.545 2.907a13.2 13.2 0 0 0-3.257-1.011.05.05 0 0 0-.052.025c-.141.25-.297.577-.406.833a12.2 12.2 0 0 0-3.658 0 8 8 0 0 0-.412-.833.05.05 0 0 0-.052-.025c-1.125.194-2.22.534-3.257 1.011a.04.04 0 0 0-.021.018C.356 6.024-.213 9.047.066 12.032q.003.022.021.037a13.3 13.3 0 0 0 3.995 2.02.05.05 0 0 0 .056-.019q.463-.63.818-1.329a.05.05 0 0 0-.01-.059l-.018-.011a9 9 0 0 1-1.248-.595.05.05 0 0 1-.02-.066l.015-.019q.127-.095.248-.195a.05.05 0 0 1 .051-.007c2.619 1.196 5.454 1.196 8.041 0a.05.05 0 0 1 .053.007q.121.1.248.195a.05.05 0 0 1-.004.085 8 8 0 0 1-1.249.594.05.05 0 0 0-.03.03.05.05 0 0 0 .003.041c.24.465.515.909.817 1.329a.05.05 0 0 0 .056.019 13.2 13.2 0 0 0 4.001-2.02.05.05 0 0 0 .021-.037c.334-3.451-.559-6.449-2.366-9.106a.03.03 0 0 0-.02-.019m-8.198 7.307c-.789 0-1.438-.724-1.438-1.612s.637-1.613 1.438-1.613c.807 0 1.45.73 1.438 1.613 0 .888-.637 1.612-1.438 1.612m5.316 0c-.788 0-1.438-.724-1.438-1.612s.637-1.613 1.438-1.613c.807 0 1.451.73 1.438 1.613 0 .888-.631 1.612-1.438 1.612\"/></svg>Log in with Discord</a></div>`}
<form id="rf" autocomplete="off"${loggedIn ? '' : ' hidden'}>
<label>What do you want to report?<select id="rt"><option value="image">An image</option><option value="bot">A bot or dashboard</option><option value="security">A security problem</option><option value="privacy">A privacy or deletion request</option><option value="other">Something else</option></select></label>
<label>Link or address <span class="muted">(for an image: the full image link, for a bot: its address)</span><input id="rg" maxlength="200" placeholder="https://…/i/abc123.png"></label>
<label>What is wrong?<textarea id="rr" maxlength="500" rows="5" placeholder="Short description"></textarea></label>
<label>How can we reach you? <span class="muted">(optional, for example a Discord name)</span><input id="rc" maxlength="80"></label>
<input id="hp" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;opacity:0">
<button type="submit" id="rb">Send report</button><p id="rm" class="note" role="status"></p></form>
<p class="muted">Reports are read by the operator. We only use them to handle the case (see the <a href="/privacy">Privacy Policy</a>). Sending false reports on purpose is abuse too.</p></main>
<footer><a href="/terms">Terms</a> · <a href="/privacy">Privacy</a> · <a href="/rules">Rules</a></footer><script src="/legal.js?v=2"></script></body></html>`;
}

module.exports = { TERMS_V, page, reportPage };
