// VIP feature: a custom instruction block a server's admins can add to the
// dashboard AI assistant's system prompt (see aiAgent.js). This only ever
// changes tone/style — it's appended as its own clearly-labeled paragraph,
// never replacing the base system prompt, so the assistant's actual rules
// (which tools it may use, when it must ask for confirmation, etc.) stay
// exactly as aiAgent.js defines them regardless of what's written here.
const { makeGuildStore } = require('./guildStore');

const MAX_LENGTH = 500;

const store = makeGuildStore('vip-persona.json', () => ({ instructions: '' }));

function getPersona(guildId) {
  return store.get(guildId);
}

function setPersona(guildId, instructions) {
  const trimmed = (instructions || '').trim();
  if (trimmed.length > MAX_LENGTH) throw new Error(`Keep it under ${MAX_LENGTH} characters.`);
  const data = store.get(guildId);
  data.instructions = trimmed;
  store.save();
  return data;
}

module.exports = { getPersona, setPersona, MAX_LENGTH };
