// React with a country flag emoji on any message to get it translated —
// opt-in per server, off by default. Uses the same Groq account/model as
// aiAutomod.js (cheap, reliable rate limit), with its own hard timeout so a
// slow/stuck translation call can never hang the reaction handler.
const { EmbedBuilder } = require('discord.js');
const { makeGuildStore } = require('./guildStore');
const { brandFooter } = require('./brand');

const configStore = makeGuildStore('translate-config.json', () => ({ enabled: false }));

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
const MODEL = 'openai/gpt-oss-20b';
const TIMEOUT_MS = 15_000;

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

async function translate(text, language) {
  if (!process.env.GROQ_API_KEY) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(GROQ_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.GROQ_API_KEY}` },
      signal: controller.signal,
      body: JSON.stringify({
        model: MODEL,
        messages: [
          {
            role: 'system',
            content: `Translate the user's message to ${language}. Reply with only the translation, nothing else — no quotes, no explanation. If it's already in ${language}, just repeat it as-is.`,
          },
          { role: 'user', content: text.slice(0, 1500) },
        ],
        temperature: 0.2,
        reasoning_effort: 'low',
        reasoning_format: 'hidden',
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() || null;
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
