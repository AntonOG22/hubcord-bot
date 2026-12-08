// React with a country flag emoji on any message to get it translated —
// opt-in per server, off by default. Uses Google Translate (the keyless web
// endpoint — no AI, no API key), with its own hard timeout so a slow/stuck
// translation call can never hang the reaction handler.
const { EmbedBuilder } = require('discord.js');
const { makeGuildStore } = require('./guildStore');
const { brandFooter } = require('./brand');

const configStore = makeGuildStore('translate-config.json', () => ({ enabled: false }));

const GOOGLE_URL = 'https://translate.googleapis.com/translate_a/single';
const TIMEOUT_MS = 10_000;

// Flag emoji -> language to translate into. Not exhaustive — covers the
// languages people actually reach for, not literally every UN flag.
const FLAG_LANGUAGES = {
  '🇬🇧': 'English', '🇺🇸': 'English', '🇦🇺': 'English', '🇨🇦': 'English',
  '🇩🇪': 'German', '🇦🇹': 'German', '🇫🇷': 'French', '🇪🇸': 'Spanish', '🇲🇽': 'Spanish',
  '🇮🇹': 'Italian', '🇵🇹': 'Portuguese', '🇧🇷': 'Portuguese (Brazilian)', '🇳🇱': 'Dutch',
  '🇵🇱': 'Polish', '🇷🇺': 'Russian', '🇺🇦': 'Ukrainian', '🇹🇷': 'Turkish', '🇸🇦': 'Arabic',
  '🇯🇵': 'Japanese', '🇰🇷': 'Korean', '🇨🇳': 'Chinese (Simplified)', '🇹🇼': 'Chinese (Traditional)',
  '🇮🇳': 'Hindi', '🇸🇪': 'Swedish', '🇳🇴': 'Norwegian', '🇩🇰': 'Danish', '🇫🇮': 'Finnish',
  '🇬🇷': 'Greek', '🇨🇿': 'Czech', '🇭🇺': 'Hungarian', '🇷🇴': 'Romanian', '🇻🇳': 'Vietnamese',
  '🇹🇭': 'Thai', '🇮🇩': 'Indonesian',
};

const LANGUAGE_CODES = {
  'English': 'en',
  'German': 'de',
  'French': 'fr',
  'Spanish': 'es',
  'Italian': 'it',
  'Portuguese': 'pt',
  'Portuguese (Brazilian)': 'pt',
  'Dutch': 'nl',
  'Polish': 'pl',
  'Russian': 'ru',
  'Ukrainian': 'uk',
  'Turkish': 'tr',
  'Arabic': 'ar',
  'Japanese': 'ja',
  'Korean': 'ko',
  'Chinese (Simplified)': 'zh-CN',
  'Chinese (Traditional)': 'zh-TW',
  'Hindi': 'hi',
  'Swedish': 'sv',
  'Norwegian': 'no',
  'Danish': 'da',
  'Finnish': 'fi',
  'Greek': 'el',
  'Czech': 'cs',
  'Hungarian': 'hu',
  'Romanian': 'ro',
  'Vietnamese': 'vi',
  'Thai': 'th',
  'Indonesian': 'id',
};

async function translate(text, language) {
  const code = LANGUAGE_CODES[language];
  if (!code) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const url = `${GOOGLE_URL}?client=gtx&sl=auto&tl=${encodeURIComponent(code)}&dt=t&q=${encodeURIComponent(text.slice(0, 1500))}`;
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json();
    const out = Array.isArray(data?.[0]) ? data[0].map((seg) => (seg && seg[0]) || '').join('').trim() : '';
    return out || null;
  } catch (err) {
    console.error('Translate request failed:', err.message);
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function setupTranslate(client) {
  client.on('messageReactionAdd', async (reaction, user) => {
    if (user.bot || !reaction.message.guild) return;
    const language = FLAG_LANGUAGES[reaction.emoji.name];
    if (!language) return;
    if (!configStore.get(reaction.message.guild.id).enabled) return;

    try {
      if (reaction.partial) await reaction.fetch();
      if (reaction.message.partial) await reaction.message.fetch();
    } catch {
      return;
    }

    const original = reaction.message.content;
    if (!original || !original.trim()) return;

    const translated = await translate(original, language);
    if (!translated) return;

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setDescription(translated.slice(0, 2000))
      .setFooter(brandFooter(client, reaction.message.guild.id, `Translated to ${language} for ${user.tag}`));
    await reaction.message.reply({ embeds: [embed], allowedMentions: { repliedUser: false } }).catch(() => {});
  });

  console.log('Auto-translate active (react with a flag emoji, per-server opt-in).');
}

function getConfig(guildId) {
  return configStore.get(guildId);
}

function updateConfig(guildId, patch) {
  const config = configStore.get(guildId);
  config.enabled = !!(patch && patch.enabled);
  configStore.save();
  return config;
}

module.exports = { setupTranslate, getConfig, updateConfig };
