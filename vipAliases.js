// VIP feature: per-server custom aliases for built-in prefix commands —
// e.g. a server can make "!rauswurf" run the same code as "!ban". Purely
// cosmetic renaming, never a way to grant a command that server didn't
// already have: the alias only ever points at an existing command name,
// and commandHandler.js still runs that command's own permission check
// against whoever typed the alias.
const { makeGuildStore } = require('./guildStore');

const MAX_ALIASES_PER_GUILD = 40;
const ALIAS_PATTERN = /^[a-z0-9_-]{1,20}$/i;

const store = makeGuildStore('vip-aliases.json', () => ({})); // alias -> baseCommandName

function listAliases(guildId) {
  return { ...store.get(guildId) };
}

// `knownCommandNames` is passed in by the caller (dashboard.js), which
// already has commandRegistry's real command list — keeps this module from
// needing to know about that table's shape.
function setAlias(guildId, alias, baseCommandName, knownCommandNames) {
  const normalizedAlias = (alias || '').trim().toLowerCase();
  const normalizedBase = (baseCommandName || '').trim().toLowerCase();
  if (!ALIAS_PATTERN.test(normalizedAlias)) {
    throw new Error('Alias must be 1-20 letters, numbers, "-", or "_".');
  }
  if (!knownCommandNames.includes(normalizedBase)) {
    throw new Error(`"${normalizedBase}" isn't a real command.`);
  }
  if (knownCommandNames.includes(normalizedAlias)) {
    throw new Error(`"${normalizedAlias}" is already a real command name — pick another alias.`);
  }

  const aliases = store.get(guildId);
  if (!(normalizedAlias in aliases) && Object.keys(aliases).length >= MAX_ALIASES_PER_GUILD) {
    throw new Error(`This server already has the maximum of ${MAX_ALIASES_PER_GUILD} aliases.`);
  }
  aliases[normalizedAlias] = normalizedBase;
  store.save();
  return { ...aliases };
}

function removeAlias(guildId, alias) {
  const aliases = store.get(guildId);
  delete aliases[(alias || '').trim().toLowerCase()];
  store.save();
  return { ...aliases };
}

// Returns the real command name an alias points to, or null. Case-
// insensitive, matching how commandHandler.js already lowercases everything.
function resolveAlias(guildId, typedName) {
  const aliases = store.get(guildId);
  return aliases[(typedName || '').toLowerCase()] || null;
}

module.exports = { listAliases, setAlias, removeAlias, resolveAlias };
