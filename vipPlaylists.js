// VIP feature: saved music playlists. A VIP server's admins save a named
// list of song queries/links from the dashboard, then load the whole thing
// into the queue at once from chat with `!playlist <name>` — for a
// recurring event, a stream's intro music, whatever gets played every time.
const { makeGuildStore } = require('./guildStore');

const MAX_PLAYLISTS_PER_GUILD = 15;
const MAX_TRACKS_PER_PLAYLIST = 30;

const store = makeGuildStore('vip-playlists.json', () => ({ list: [] })); // [{ id, name, queries: [] }]

function list(guildId) {
  return store.get(guildId).list;
}

function find(guildId, id) {
  return store.get(guildId).list.find((p) => p.id === id);
}

// Case-insensitive exact-name lookup — used by the `!playlist <name>` chat
// command, where whoever's typing won't know or care about the internal id.
function findByName(guildId, name) {
  const normalized = (name || '').trim().toLowerCase();
  return store.get(guildId).list.find((p) => p.name.toLowerCase() === normalized);
}

function create(guildId, name) {
  const data = store.get(guildId);
  if (data.list.length >= MAX_PLAYLISTS_PER_GUILD) {
    throw new Error(`This server already has the maximum of ${MAX_PLAYLISTS_PER_GUILD} playlists.`);
  }
  const trimmed = (name || '').trim();
  if (!trimmed) throw new Error('A playlist name is required.');
  if (findByName(guildId, trimmed)) throw new Error('A playlist with that name already exists.');

  const playlist = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: trimmed.slice(0, 40), queries: [] };
  data.list.push(playlist);
  store.save();
  return playlist;
}

function remove(guildId, id) {
  const data = store.get(guildId);
  data.list = data.list.filter((p) => p.id !== id);
  store.save();
}

function addTrack(guildId, id, query) {
  const playlist = find(guildId, id);
  if (!playlist) throw new Error('Playlist not found.');
  if (playlist.queries.length >= MAX_TRACKS_PER_PLAYLIST) {
    throw new Error(`This playlist already has the maximum of ${MAX_TRACKS_PER_PLAYLIST} tracks.`);
  }
  const trimmed = (query || '').trim();
  if (!trimmed) throw new Error('A song name or link is required.');
  playlist.queries.push(trimmed.slice(0, 300));
  store.save();
  return playlist;
}

function removeTrack(guildId, id, index) {
  const playlist = find(guildId, id);
  if (!playlist) throw new Error('Playlist not found.');
  playlist.queries.splice(index, 1);
  store.save();
  return playlist;
}

module.exports = { list, find, findByName, create, remove, addTrack, removeTrack, MAX_PLAYLISTS_PER_GUILD, MAX_TRACKS_PER_PLAYLIST };
