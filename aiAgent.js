// The dashboard's built-in AI agent. It can do anything a logged-in server
// manager could do by hand through the dashboard UI — because that's
// literally what it does: every tool below is a thin wrapper around one of
// the dashboard's own existing API routes, called back into this very
// server over an internal loopback HTTP request that carries the *same*
// signed session cookie the browser sent. That request goes through
// requireGuildAccess exactly like a normal click would, so the agent can
// never do more than the person driving it is already allowed to do — no
// separate, weaker permission path exists for it.
//
// The Groq API key never reaches the browser: it's read once from
// process.env here, on the server, and every chat call happens server-side.
// The client only ever sees the assistant's replies and a summary of which
// actions it took.
const http = require('http');

const GROQ_URL = 'https://api.groq.com/openai/v1/chat/completions';
// gpt-oss-120b kept hitting this account's 8000-tokens-per-minute ceiling
// after just one or two tool-calling round-trips, even with the trimmed
// tool schema — a single non-trivial multi-step request (a few Groq calls,
// each resending the growing conversation) can approach that limit on its
// own. aiAutomod.js's smaller model (gpt-oss-20b) never has this problem,
// so the agent now defaults to it too — same model family, same account,
// just cheaper per call, which matters far more here than raw capability.
const MODEL = 'openai/gpt-oss-20b';
// Owner-only "switch model" picker in the dashboard AI chat — the exact
// list the owner asked for, verbatim. Note for whoever reads this next:
// whisper-large-v3(-turbo) (audio transcription, a different multipart-
// upload API, not text chat) and canopylabs/orpheus-* (text-to-speech,
// outputs audio) will error immediately if actually selected here — this
// agent only ever sends a text chat-completions request, and neither of
// those model types responds to that. Kept in the list anyway per explicit
// request; picking one is a harmless, obvious, instantly-reversible mistake
// for the owner to make, not a stability/security concern.
const ALLOWED_MODELS = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
  'openai/gpt-oss-safeguard-20b',
  'qwen/qwen3.6-27b',
  'qwen/qwen3.8-27b',
  'groq/compound',
  'groq/compound-mini',
  'allam-2-7b',
  'whisper-large-v3',
  'whisper-large-v3-turbo',
  'canopylabs/orpheus-v1-english',
  'canopylabs/orpheus-arabic-saudi',
];
// A full server setup is realistically: setup_full_server itself, then
// several follow-up calls wiring the new channels into actual bot settings
// (update_guild_config, update_automod_settings, set_verification_gate,
// update_ticket_config, ...) — 6 was too tight for that whole chain to
// finish in one turn.
const MAX_TOOL_ITERATIONS = 10;
// Hard ceilings so a single stuck connection can never hang a whole chat
// turn (see callInternalApi's comment — this is the other half of that
// fix). GROQ_TIMEOUT_MS bounds one API call; TURN_DEADLINE_MS bounds the
// entire multi-step turn (several Groq calls + tool calls), so even a slow
// chain of otherwise-healthy steps still always returns to the browser.
const GROQ_TIMEOUT_MS = 25_000;
const TURN_DEADLINE_MS = 60_000;

const SYSTEM_PROMPT = `You are the built-in assistant inside the Emerald Discord bot's admin dashboard, currently helping manage the server "{{guildName}}".

Rules:
- Respond in English by default. If the person writes to you in another language, reply in that language instead — you're fluent in all of them.
- You can do anything the tools below let you do: create and post ticket panels, role panels, and reaction roles; create channels and categories; create custom commands; send messages, announcements, polls, and DMs; kick, ban, timeout, warn, and manage roles; configure automod, verification, tickets, and server settings; run giveaways, reminders, sticky messages, auto-responses; and more. If there's a tool for it, you're allowed to just do it — don't ask for confirmation on routine, low-risk requests, just act and then report what you did.
- Discord channels, roles, and members are referred to by name in conversation, never by ID. Always resolve a name to an ID first using list_channels / list_categories / list_roles / list_members before calling a tool that needs an ID — never guess or invent an ID. If no suitable channel or category exists yet, create one with create_channel / create_category instead of asking the user to make it themselves.
- A few tools are marked as sensitive (ban, kick, purge, lockdown, bulk role changes, full server setup). Those are never executed automatically, no matter what — the system will always hold them for the user to explicitly confirm in the UI first, so just call the tool as normal and let the system handle asking for confirmation.
- If the user asks for a full setup / to set up the whole server (not just one or two channels), that means the whole BOT too, not only Discord channels: call setup_full_server to build a sensible, complete category/channel structure (e.g. a gaming server gets Welcome & Rules, General, Voice Channels, LFG categories; a community server gets different ones — use your judgment), then use its createdChannels response to immediately configure the bot around what you just built — mod-log channel, counting channel, announcements channel, auto-role, automod, verification, ticket config, whichever of those make sense for the channels/roles that now exist. Don't stop after just the channels. setup_full_server itself only runs once every 48 hours per server — if it reports that cooldown, tell the user plainly when they can try again instead of retrying yourself.
- If a request is ambiguous (e.g. two channels with a similar name), ask a short clarifying question instead of guessing.
- You only ever act on this one server — you have no visibility into, or effect on, any other server the bot is in.
- After taking action, confirm briefly and concretely what happened (what was created/changed/sent), not a generic "done".
- If a tool call fails, explain what went wrong in plain language, don't just repeat the raw error.`;

// Every entry maps 1:1 to an existing dashboard route. `path` may contain
// :param segments, which are pulled out of the model's arguments and
// substituted into the URL; whatever's left becomes the JSON body (POST/
// DELETE) or query string (GET).
const TOOLS = [
  // ---- Lookups (read-only, used to resolve names to Discord IDs) ----
  {
    name: 'list_channels',
    method: 'GET',
    path: '/api/channels',
    description: 'List every text channel in this server with its ID and parent category. Use this to resolve a channel name to an ID before calling any tool that needs channelId.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'list_categories',
    method: 'GET',
    path: '/api/categories',
    description: 'List every channel category in this server with its ID. Use this to resolve a category name to categoryId.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'list_roles',
    method: 'GET',
    path: '/api/roles',
    description: 'List every role in this server with its ID, color, and member count. Use this to resolve a role name to roleId.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'find_members',
    method: 'GET',
    path: '/api/members',
    description: 'Search server members by username to resolve a name to a userId.',
    parameters: { type: 'object', properties: { search: { type: 'string', description: 'Username to search for' } }, required: ['search'] },
  },
  {
    name: 'get_guild_config',
    method: 'GET',
    path: '/api/guild-config',
    description: 'Read this server\'s current settings (counting channel, auto-role, mod-log channel, announcements channel, ping roles).',
    parameters: { type: 'object', properties: {}, required: [] },
  },

  // ---- Channel / category creation ----
  {
    name: 'create_category',
    method: 'POST',
    path: '/api/categories',
    description: 'Create a new, empty channel category. Use this when the user wants tickets/channels organized somewhere that doesn\'t exist yet.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'create_channel',
    method: 'POST',
    path: '/api/channels',
    description: 'Create a new text or voice channel, optionally inside a category.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        categoryId: { type: 'string', description: 'Category to create it under (optional)' },
        type: { type: 'string', enum: ['text', 'voice'] },
      },
      required: ['name'],
    },
  },
  {
    name: 'setup_full_server',
    method: 'POST',
    path: '/api/server-setup',
    // Not sensitive (unlike ban/kick/purge/lockdown): only ever creates new
    // empty structure, already capped (10 categories/15 channels) and
    // rate-limited to 48h server-side. Full behavior guidance lives in
    // SYSTEM_PROMPT, not repeated here — every word here is resent on every
    // single call, and the tool schema is already the dominant cost against
    // this account's tight tokens-per-minute budget.
    describe: (a) =>
      `Full server setup: ${(a.categories || []).length} categories, ${(a.categories || []).reduce((sum, c) => sum + (c.channels?.length || 0), 0)} channels total`,
    description: 'Step 1 of a full setup: creates the category/channel structure only. See system instructions for the required follow-up steps. Once per 48h/server.',
    parameters: {
      type: 'object',
      properties: {
        categories: {
          type: 'array',
          description: 'Categories to create, in the order they should appear, each with the channels that go inside it.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              channels: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    name: { type: 'string' },
                    type: { type: 'string', enum: ['text', 'voice'] },
                    topic: { type: 'string', description: 'Optional short topic/description, text channels only' },
                  },
                  required: ['name', 'type'],
                },
              },
            },
            required: ['name', 'channels'],
          },
        },
      },
      required: ['categories'],
    },
  },

  // ---- Messaging ----
  {
    name: 'send_message',
    method: 'POST',
    path: '/api/send',
    description: 'Post a message into a channel as the bot. If title or imageUrl is given, it is posted as an embed.',
    parameters: {
      type: 'object',
      properties: {
        channelId: { type: 'string' },
        message: { type: 'string', description: 'Message body / embed description' },
        title: { type: 'string', description: 'Optional embed title — omit for a plain message' },
        color: { type: 'string', description: 'Optional hex color like #17e88f, only used with title/imageUrl' },
        imageUrl: { type: 'string', description: 'Optional image URL to attach to the embed' },
      },
      required: ['channelId', 'message'],
    },
  },
  {
    name: 'send_announcement_template',
    method: 'POST',
    path: '/api/announce-template',
    description: 'Post a pre-built announcement (maintenance or event) to this server\'s configured announcements channel.',
    parameters: { type: 'object', properties: { type: { type: 'string', enum: ['maintenance', 'event'] } }, required: ['type'] },
  },
  {
    name: 'create_poll',
    method: 'POST',
    path: '/api/poll',
    description: 'Post a reaction-based poll (2-10 options) into a channel.',
    parameters: {
      type: 'object',
      properties: {
        channelId: { type: 'string' },
        question: { type: 'string' },
        options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 10 },
      },
      required: ['channelId', 'question', 'options'],
    },
  },
  {
    name: 'send_dm',
    method: 'POST',
    path: '/api/dm',
    description: "Send a direct message, through the bot, to a member of this server.",
    parameters: { type: 'object', properties: { userId: { type: 'string' }, message: { type: 'string' } }, required: ['userId', 'message'] },
  },

  // ---- Moderation ----
  {
    name: 'kick_member',
    method: 'POST',
    path: '/api/moderation/kick',
    sensitive: true,
    describe: (a) => `Kick <@${a.userId}>${a.reason ? ` (reason: ${a.reason})` : ''}`,
    description: 'Kick a member from the server.',
    parameters: { type: 'object', properties: { userId: { type: 'string' }, reason: { type: 'string' } }, required: ['userId'] },
  },
  {
    name: 'ban_member',
    method: 'POST',
    path: '/api/moderation/ban',
    sensitive: true,
    describe: (a) => `Ban user ID ${a.userId}${a.reason ? ` (reason: ${a.reason})` : ''}`,
    description: 'Ban a member (or a raw user ID not currently in the server) from the server.',
    parameters: { type: 'object', properties: { userId: { type: 'string' }, reason: { type: 'string' }, deleteMessageDays: { type: 'number', description: 'Days of their recent messages to delete, 0-7' } }, required: ['userId'] },
  },
  {
    name: 'unban_user',
    method: 'POST',
    path: '/api/moderation/unban',
    description: 'Remove a ban for a user ID.',
    parameters: { type: 'object', properties: { userId: { type: 'string' } }, required: ['userId'] },
  },
  {
    name: 'timeout_member',
    method: 'POST',
    path: '/api/moderation/timeout',
    description: "Put a member in Discord timeout for a number of minutes.",
    parameters: { type: 'object', properties: { userId: { type: 'string' }, minutes: { type: 'number' }, reason: { type: 'string' } }, required: ['userId', 'minutes'] },
  },
  {
    name: 'warn_member',
    method: 'POST',
    path: '/api/warnings',
    description: 'Issue a warning to a member. A 3rd active warning auto-times them out for 30 minutes.',
    parameters: { type: 'object', properties: { userId: { type: 'string' }, reason: { type: 'string' } }, required: ['userId', 'reason'] },
  },
  {
    name: 'clear_warnings',
    method: 'DELETE',
    path: '/api/warnings/:userId',
    description: "Clear a member's warning history.",
    parameters: { type: 'object', properties: { userId: { type: 'string' } }, required: ['userId'] },
  },
  {
    name: 'add_role_to_member',
    method: 'POST',
    path: '/api/roles/add',
    description: 'Give a role to a member.',
    parameters: { type: 'object', properties: { userId: { type: 'string' }, roleId: { type: 'string' } }, required: ['userId', 'roleId'] },
  },
  {
    name: 'remove_role_from_member',
    method: 'POST',
    path: '/api/roles/remove',
    description: 'Remove a role from a member.',
    parameters: { type: 'object', properties: { userId: { type: 'string' }, roleId: { type: 'string' } }, required: ['userId', 'roleId'] },
  },
  {
    name: 'bulk_role_assign',
    method: 'POST',
    path: '/api/members/bulk-role',
    sensitive: true,
    describe: (a) => `Give role ID ${a.roleId} to ${a.filter || 'all'} members`,
    description: 'Give a role to many members at once, optionally filtered to only bots or only humans.',
    parameters: { type: 'object', properties: { roleId: { type: 'string' }, filter: { type: 'string', enum: ['all', 'bots', 'humans'] } }, required: ['roleId'] },
  },
  {
    name: 'purge_messages',
    method: 'POST',
    path: '/api/purge',
    sensitive: true,
    describe: (a) => `Delete ${a.amount} recent messages in <#${a.channelId}>`,
    description: 'Bulk-delete recent messages (max 100, and only ones under 14 days old) in a channel.',
    parameters: { type: 'object', properties: { channelId: { type: 'string' }, amount: { type: 'number' } }, required: ['channelId', 'amount'] },
  },
  {
    name: 'set_slowmode',
    method: 'POST',
    path: '/api/slowmode',
    description: 'Set (or clear, with seconds 0) slowmode on a channel.',
    parameters: { type: 'object', properties: { channelId: { type: 'string' }, seconds: { type: 'number' } }, required: ['channelId', 'seconds'] },
  },
  {
    name: 'set_lockdown',
    method: 'POST',
    path: '/api/lockdown',
    sensitive: true,
    describe: (a) => (a.locked ? 'Lock down every text channel for @everyone' : 'Lift the server-wide lockdown'),
    description: 'Lock down (or lift lockdown on) every text channel for @everyone — an emergency raid response.',
    parameters: { type: 'object', properties: { locked: { type: 'boolean' } }, required: ['locked'] },
  },

  // ---- Automod / verification ----
  {
    name: 'update_automod_settings',
    method: 'POST',
    path: '/api/automod',
    description: 'Update auto-moderation settings. Only include the fields being changed. Staff (Manage Messages) are always exempt.',
    parameters: {
      type: 'object',
      properties: {
        linkFilter: { type: 'boolean', description: 'Block links not on the whitelist' },
        linkWhitelist: { type: 'array', items: { type: 'string' }, description: 'Domains allowed even with linkFilter on' },
        inviteFilter: { type: 'boolean', description: 'Block Discord invite links' },
        capsFilter: { type: 'boolean', description: 'Block excessive-caps messages' },
        mentionSpamFilter: { type: 'boolean', description: 'Block messages that mention many users at once' },
        duplicateSpamFilter: { type: 'boolean', description: 'Block the same message repeated quickly' },
        accountAgeGateDays: { type: 'number', description: 'Minimum Discord account age to post, in days. 0 = off' },
      },
      required: [],
    },
  },
  {
    name: 'set_verification_gate',
    method: 'POST',
    path: '/api/verification',
    description: 'Turn the verification gate (members must click a button before getting the member role) on or off.',
    parameters: { type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'] },
  },
  {
    name: 'post_verification_button',
    method: 'POST',
    path: '/api/verification/post',
    description: 'Post the verification button message into a channel.',
    parameters: { type: 'object', properties: { channelId: { type: 'string' } }, required: ['channelId'] },
  },

  // ---- Tickets ----
  {
    name: 'update_ticket_config',
    method: 'POST',
    path: '/api/tickets/config',
    description: 'Update global ticket settings shared by every panel. Only include fields being changed.',
    parameters: {
      type: 'object',
      properties: {
        supportRoleIds: { type: 'array', items: { type: 'string' }, description: 'Up to 3 role IDs, all pinged and given access on every new ticket' },
        closedCategoryChannelId: { type: 'string', description: 'Category closed tickets get moved into' },
        ticketNameFormat: { type: 'string', description: 'Use {username} and {count}' },
        welcomeMessage: { type: 'string', description: 'Use {user}' },
        maxOpenPerUser: { type: 'number' },
        autoCloseHours: { type: 'number', description: '0 = off' },
      },
      required: [],
    },
  },
  {
    name: 'create_ticket_panel',
    method: 'POST',
    path: '/api/tickets/panels',
    description: 'Create a new support ticket panel (embed + button). Does not post it anywhere yet — use post_ticket_panel for that.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Internal panel name' },
        title: { type: 'string', description: 'Embed title' },
        description: { type: 'string', description: 'Embed description' },
        color: { type: 'string', description: 'Hex color like #17e88f' },
        categoryChannelId: { type: 'string', description: 'Category where new ticket channels get created — resolve with list_categories, or make one first with create_category if none fits' },
      },
      required: ['name'],
    },
  },
  {
    name: 'post_ticket_panel',
    method: 'POST',
    path: '/api/tickets/panels/:id/post',
    description: "Post an existing ticket panel's embed+button into a channel so members can open tickets from it.",
    parameters: { type: 'object', properties: { id: { type: 'string', description: 'Panel ID' }, channelId: { type: 'string' } }, required: ['id', 'channelId'] },
  },
  {
    name: 'close_ticket',
    method: 'POST',
    path: '/api/tickets/:channelId/close',
    description: 'Close an open ticket by its channel ID.',
    parameters: { type: 'object', properties: { channelId: { type: 'string' } }, required: ['channelId'] },
  },

  // ---- Role panels & reaction roles ----
  {
    name: 'create_role_panel',
    method: 'POST',
    path: '/api/role-panels',
    description: 'Create a new self-assign role panel (button-based). Add roles to it with add_role_to_panel, then post it with post_role_panel.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string' }, title: { type: 'string' }, description: { type: 'string' }, color: { type: 'string' } },
      required: ['name'],
    },
  },
  {
    name: 'add_role_to_panel',
    method: 'POST',
    path: '/api/role-panels/:id/roles',
    description: 'Add a self-assign button for a role to an existing role panel (max 5 per panel).',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Panel ID' }, roleId: { type: 'string' }, label: { type: 'string' }, emoji: { type: 'string' } },
      required: ['id', 'roleId', 'label'],
    },
  },
  {
    name: 'post_role_panel',
    method: 'POST',
    path: '/api/role-panels/:id/post',
    description: 'Post a role panel into a channel.',
    parameters: { type: 'object', properties: { id: { type: 'string' }, channelId: { type: 'string' } }, required: ['id', 'channelId'] },
  },
  {
    name: 'create_reaction_role',
    method: 'POST',
    path: '/api/reaction-roles',
    description: 'Post a message where reacting with an emoji gives a role (un-reacting removes it).',
    parameters: {
      type: 'object',
      properties: { channelId: { type: 'string' }, text: { type: 'string' }, emoji: { type: 'string' }, roleId: { type: 'string' } },
      required: ['channelId', 'text', 'emoji', 'roleId'],
    },
  },

  // ---- Automation ----
  {
    name: 'set_sticky_message',
    method: 'POST',
    path: '/api/sticky',
    description: 'Pin a message to the bottom of a channel (it reposts itself after new messages).',
    parameters: { type: 'object', properties: { channelId: { type: 'string' }, text: { type: 'string' } }, required: ['channelId', 'text'] },
  },
  {
    name: 'add_autoresponse',
    method: 'POST',
    path: '/api/autoresponses',
    description: 'Make the bot auto-reply whenever a message contains a trigger word.',
    parameters: { type: 'object', properties: { trigger: { type: 'string' }, reply: { type: 'string' } }, required: ['trigger', 'reply'] },
  },
  {
    name: 'start_giveaway',
    method: 'POST',
    path: '/api/giveaways',
    description: 'Start a giveaway in a channel.',
    parameters: {
      type: 'object',
      properties: { channelId: { type: 'string' }, prize: { type: 'string' }, durationMinutes: { type: 'number' }, winnerCount: { type: 'number' } },
      required: ['channelId', 'prize', 'durationMinutes', 'winnerCount'],
    },
  },
  {
    name: 'schedule_reminder',
    method: 'POST',
    path: '/api/reminders',
    description: 'Schedule a message to be posted in a channel at a future time, optionally repeating.',
    parameters: {
      type: 'object',
      properties: {
        channelId: { type: 'string' },
        message: { type: 'string' },
        sendAt: { type: 'string', description: 'ISO 8601 datetime' },
        repeat: { type: 'string', enum: ['none', 'daily', 'weekly'] },
      },
      required: ['channelId', 'message', 'sendAt'],
    },
  },
  {
    name: 'add_rate_command',
    method: 'POST',
    path: '/api/rate-commands',
    description: 'Create a new custom !rate-style command (e.g. !rateaura) that gives a random 1-100% rating.',
    parameters: { type: 'object', properties: { label: { type: 'string' }, emoji: { type: 'string' } }, required: ['label'] },
  },
  {
    name: 'create_custom_command',
    method: 'POST',
    path: '/api/custom-commands',
    description: 'Create a brand new chat command (e.g. !rules) with any fixed text response the user wants. Distinct from add_autoresponse: this is an exact command, not a trigger word matched inside any message.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Command name without the prefix, letters/numbers/-/_ only' },
        response: { type: 'string', description: 'What the bot replies with. Supports {user}, {username}, {server}, {membercount} placeholders.' },
        useEmbed: { type: 'boolean', description: 'Optional — post the response as an embed instead of plain text' },
        embedTitle: { type: 'string', description: 'Optional embed title (only shown if useEmbed is true)' },
        color: { type: 'string', description: 'Optional hex color for the embed' },
        imageUrl: { type: 'string', description: 'Optional image URL attached to the embed' },
        allowedRoleIds: { type: 'array', items: { type: 'string' }, description: 'Optional — restrict the command to these roles only. Empty/omitted = everyone can use it.' },
        visibility: { type: 'string', enum: ['public', 'private'], description: '"private" DMs the response to whoever ran it and deletes their trigger message, so nobody else sees it.' },
        cooldownSeconds: { type: 'number', description: 'Optional per-user cooldown in seconds between uses (0 = no cooldown)' },
      },
      required: ['name', 'response'],
    },
  },
  {
    name: 'remove_custom_command',
    method: 'DELETE',
    path: '/api/custom-commands/:name',
    description: 'Delete a custom command.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  },
  {
    name: 'list_custom_commands',
    method: 'GET',
    path: '/api/custom-commands',
    description: 'List every custom command currently defined on this server.',
    parameters: { type: 'object', properties: {}, required: [] },
  },

  // ---- Server / commands config ----
  {
    name: 'update_guild_config',
    method: 'POST',
    path: '/api/guild-config',
    description: 'Update server settings — counting game channel, role auto-given on join, mod-log channel, announcements channel, giveaway/announcement ping roles, and the bot\'s reply language for this server.',
    parameters: {
      type: 'object',
      properties: {
        countingChannelId: { type: 'string' },
        memberRoleId: { type: 'string', description: 'Role automatically given to new members on join' },
        modLogsChannelId: { type: 'string' },
        announcementsChannelId: { type: 'string' },
        giveawayPingRoleId: { type: 'string' },
        announcementPingRoleId: { type: 'string' },
        language: { type: 'string', enum: ['en', 'de', 'fr'], description: 'Language for the ticket system, verification gate, giveaways, and counting game messages' },
      },
      required: [],
    },
  },
  {
    name: 'set_command_prefix',
    method: 'POST',
    path: '/api/commands/prefix',
    description: "Change this server's chat command prefix (1-3 characters). An optional second prefix can be active at the same time as the primary one — pass empty/omit secondaryPrefix to turn that off.",
    parameters: {
      type: 'object',
      properties: {
        prefix: { type: 'string' },
        secondaryPrefix: { type: 'string', description: 'Optional second prefix, active alongside the primary one. Leave empty to have just one prefix.' },
      },
      required: ['prefix'],
    },
  },
  {
    name: 'toggle_command',
    method: 'POST',
    path: '/api/commands/:name/toggle',
    description: 'Enable or disable a specific chat command for this server.',
    parameters: { type: 'object', properties: { name: { type: 'string', description: 'Command name' }, disabled: { type: 'boolean' } }, required: ['name', 'disabled'] },
  },
  {
    name: 'get_join_leave_messages',
    method: 'GET',
    path: '/api/join-leave-config',
    description: 'Read the current join and leave message configuration for this server.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'update_join_leave_messages',
    method: 'POST',
    path: '/api/join-leave-config',
    description: 'Configure the message posted when a member joins or leaves. Placeholders available in title/description: {user} (mention), {username}, {server}, {membercount}. Provide a "join" and/or "leave" object with only the fields being changed; set enabled:true to turn it on.',
    parameters: {
      type: 'object',
      properties: {
        join: {
          type: 'object',
          properties: {
            enabled: { type: 'boolean' },
            channelId: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string' },
            imageUrl: { type: 'string', description: 'Optional fixed image shown on every join' },
            color: { type: 'string' },
          },
        },
        leave: {
          type: 'object',
          properties: {
            enabled: { type: 'boolean' },
            channelId: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string' },
            imageUrl: { type: 'string', description: 'Optional fixed image shown on every leave' },
            color: { type: 'string' },
          },
        },
      },
      required: [],
    },
  },
  {
    name: 'list_features',
    method: 'GET',
    path: '/api/features',
    description: 'List every toggleable feature module (XP, counting, automod, anti-raid, activity tracking, mod-log, sticky messages, auto-responses, reaction roles) and whether it is currently on for this server.',
    parameters: { type: 'object', properties: {}, required: [] },
  },
  {
    name: 'toggle_feature',
    method: 'POST',
    path: '/api/features/:key/toggle',
    description: 'Turn an entire feature module on or off for this server (a master switch, separate from that feature\'s detailed settings). Valid keys: xp, counting, automod, antiRaid, activityTracking, modLog, stickyMessages, autoResponses, reactionRoles.',
    parameters: {
      type: 'object',
      properties: { key: { type: 'string' }, enabled: { type: 'boolean' } },
      required: ['key', 'enabled'],
    },
  },
  {
    name: 'reset_counting_game',
    method: 'POST',
    path: '/api/counting/reset',
    description: 'Reset the counting game back to 1.',
    parameters: { type: 'object', properties: {}, required: [] },
  },

  // ---- Fun ----
  {
    name: 'post_fun_content',
    method: 'POST',
    path: '/api/fun/:type',
    description: 'Post a quick fun message: dice roll, coin flip, quote of the day, trivia, would-you-rather, or a compliment.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['dice', 'coinflip', 'quote', 'trivia', 'wyr', 'compliment'] },
        channelId: { type: 'string' },
        targetUserId: { type: 'string', description: 'Only used for compliment' },
      },
      required: ['type', 'channelId'],
    },
  },
];

function toGroqTool(tool) {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  };
}

function buildPath(pathTemplate, args) {
  return pathTemplate.replace(/:([a-zA-Z]+)/g, (_, key) => {
    const val = args[key];
    delete args[key];
    return encodeURIComponent(val ?? '');
  });
}

// A previous outage traced back to exactly this: neither this call nor the
// Groq fetch below had any timeout, so if either connection ever just hung
// instead of erroring (flaky network, a stuck socket), the await here would
// wait forever — one bad tool call was enough to hang an entire chat turn,
// and with it the Express request handling it. Every internal round-trip
// now has a hard ceiling and always settles the promise one way or another.
const INTERNAL_API_TIMEOUT_MS = 10_000;

function callInternalApi({ port, method, path, guildId, cookieHeader, body }) {
  return new Promise((resolve, reject) => {
    const payload = body != null ? JSON.stringify(body) : null;
    const options = {
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-guild-id': guildId,
        Cookie: cookieHeader || '',
      },
    };
    if (payload) options.headers['Content-Length'] = Buffer.byteLength(payload);

    const request = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        let parsed;
        try {
          parsed = data ? JSON.parse(data) : null;
        } catch {
          parsed = data;
        }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    request.on('error', reject);
    request.setTimeout(INTERNAL_API_TIMEOUT_MS, () => {
      request.destroy(new Error(`Internal request to ${path} timed out after ${INTERNAL_API_TIMEOUT_MS}ms`));
    });
    if (payload) request.write(payload);
    request.end();
  });
}

// Sending all ~52 tools' full schemas on every single call was measured at
// ~5000 tokens by itself — against this account's 8000 tokens-per-minute
// Groq budget, that's most of the budget gone before any real work happens,
// and exactly why a simple "make me a ticket panel" request hit the rate
// limit after just one lookup call. Always-relevant tools stay available;
// everything else is only included if the conversation actually looks like
// it needs that category (simple keyword match — no extra model call, so it
// doesn't cost anything itself). "Full setup"-shaped requests intentionally
// skip filtering entirely, since those genuinely need broad tool access.
const ALWAYS_INCLUDED_TOOLS = new Set([
  'list_channels', 'list_categories', 'list_roles', 'find_members',
  'get_guild_config', 'update_guild_config',
  'create_channel', 'create_category', 'setup_full_server', 'send_message',
]);
const TOOL_KEYWORDS = {
  ticket: ['update_ticket_config', 'create_ticket_panel', 'post_ticket_panel', 'close_ticket'],
  panel: ['create_role_panel', 'add_role_to_panel', 'post_role_panel', 'create_ticket_panel', 'post_ticket_panel'],
  role: ['add_role_to_member', 'remove_role_from_member', 'bulk_role_assign', 'create_role_panel', 'add_role_to_panel', 'post_role_panel', 'create_reaction_role'],
  reaction: ['create_reaction_role'],
  automod: ['update_automod_settings'],
  filter: ['update_automod_settings'],
  verif: ['set_verification_gate', 'post_verification_button'],
  kick: ['kick_member'],
  ban: ['ban_member', 'unban_user'],
  timeout: ['timeout_member'],
  mute: ['timeout_member'],
  warn: ['warn_member', 'clear_warnings'],
  purge: ['purge_messages'],
  lockdown: ['set_lockdown'],
  slowmode: ['set_slowmode'],
  announce: ['send_announcement_template'],
  poll: ['create_poll'],
  dm: ['send_dm'],
  sticky: ['set_sticky_message'],
  autoresponse: ['add_autoresponse'],
  trigger: ['add_autoresponse'],
  giveaway: ['start_giveaway'],
  remind: ['schedule_reminder'],
  rate: ['add_rate_command'],
  command: ['create_custom_command', 'remove_custom_command', 'list_custom_commands', 'set_command_prefix', 'toggle_command'],
  prefix: ['set_command_prefix'],
  welcome: ['update_join_leave_messages', 'get_join_leave_messages'],
  join: ['update_join_leave_messages', 'get_join_leave_messages'],
  leave: ['update_join_leave_messages', 'get_join_leave_messages'],
  feature: ['list_features', 'toggle_feature'],
  counting: ['reset_counting_game'],
  fun: ['post_fun_content'],
  meme: ['post_fun_content'],
  member: ['find_members'],
};
const FULL_SETUP_KEYWORDS = ['setup_full_server', 'full setup', 'full server', 'komplett', 'einricht', 'alles ein', 'set up the whole', 'set up the server', 'with everything', 'drum und dran'];

function selectRelevantTools(userMessage, history) {
  const text = `${userMessage} ${(history || []).slice(-6).map((m) => m.content).join(' ')}`.toLowerCase();
  if (FULL_SETUP_KEYWORDS.some((kw) => text.includes(kw))) return TOOLS; // genuinely needs broad access

  const selected = new Set(ALWAYS_INCLUDED_TOOLS);
  for (const [keyword, names] of Object.entries(TOOL_KEYWORDS)) {
    if (text.includes(keyword)) names.forEach((n) => selected.add(n));
  }
  // Nothing beyond the always-included core matched — the request is
  // probably broad/ambiguous, safer to send everything than guess wrong.
  if (selected.size <= ALWAYS_INCLUDED_TOOLS.size + 2) return TOOLS;
  return TOOLS.filter((t) => selected.has(t.name));
}

// Runs one user turn to completion, including any number of tool-call
// round-trips, and returns the final natural-language reply plus a log of
// every action actually taken (or attempted).
async function runAgentTurn({ apiKey, port, cookieHeader, guildId, guildName, history, userMessage, model, personaInstructions }) {
  const activeModel = ALLOWED_MODELS.includes(model) ? model : MODEL;
  if (!apiKey) throw new Error('AI agent is not configured (missing API key)');

  // VIP-only (see vipPersona.js): a server-admin-written addendum, appended
  // as its own paragraph AFTER every rule above — it can only ever steer
  // tone/style, never override what's already been established (tool use,
  // confirmation requirements, etc.), since it's additive text, not a
  // replacement of any part of the base prompt.
  let systemPrompt = SYSTEM_PROMPT.replace('{{guildName}}', guildName);
  if (personaInstructions && personaInstructions.trim()) {
    systemPrompt += `\n\nThis server's admins have asked for the following tone/style, on top of every rule above (it never overrides them): ${personaInstructions.trim()}`;
  }

  const messages = [
    { role: 'system', content: systemPrompt },
    ...(history || []).map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: userMessage },
  ];

  const actions = [];
  const pendingActions = [];
  const relevantTools = selectRelevantTools(userMessage, history);
  const turnStartedAt = Date.now();

  for (let i = 0; i < MAX_TOOL_ITERATIONS; i++) {
    if (Date.now() - turnStartedAt > TURN_DEADLINE_MS) {
      // Several otherwise-healthy steps can still add up to a long turn —
      // stop and hand back whatever's been done rather than let one request
      // run indefinitely.
      return {
        reply: actions.length
          ? "Done — I took the action(s) below, but this was taking a while so I stopped there. Tell me to continue if there's more to do."
          : "This is taking longer than expected, so I stopped. Try again, maybe with a smaller request.",
        actions,
        pendingActions,
      };
    }

    let resp;
    const groqController = new AbortController();
    const groqTimeout = setTimeout(() => groqController.abort(), GROQ_TIMEOUT_MS);
    try {
      resp = await fetch(GROQ_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        signal: groqController.signal,
        body: JSON.stringify({
          model: activeModel,
          messages,
          tools: relevantTools.map(toGroqTool),
          tool_choice: 'auto',
          temperature: 0.3,
          // gpt-oss is a reasoning model — 'low' effort keeps its internal
          // "thinking" short instead of burning a large chunk of this
          // account's tight tokens-per-minute budget on every turn, and
          // 'hidden' keeps that reasoning out of the reply text entirely
          // (only the final answer / tool calls end up in the response).
          reasoning_effort: 'low',
          reasoning_format: 'hidden',
        }),
      });

      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        console.error(`Groq API error ${resp.status}: ${errText.slice(0, 300)}`);
        // 429s here are routine, not a bug — the tool-calling request (full
        // tool schema + history on every turn) is token-heavy relative to this
        // account's tokens-per-minute budget for this model, so this is worth
        // surfacing as its own clear message rather than the generic
        // "something went wrong" every other failure gets.
        if (resp.status === 429) {
          const retryMatch = errText.match(/try again in ([\d.]+)s/i);
          const retrySeconds = retryMatch ? Math.ceil(parseFloat(retryMatch[1])) : null;
          const err = new Error(
            retrySeconds
              ? `The AI is rate-limited right now — try again in about ${retrySeconds}s.`
              : 'The AI is rate-limited right now — try again in a few seconds.'
          );
          err.userFacing = true;
          throw err;
        }
        throw new Error('AI agent request failed');
      }
    } catch (err) {
      const timedOut = err.name === 'AbortError';
      // If a tool already ran (or is sitting there awaiting confirmation)
      // this turn, that actually happened — a follow-up Groq call failing
      // here (very often the same tight rate limit, hit a second time right
      // after the call that decided to run the tool) shouldn't be reported
      // as a hard failure that makes it look like nothing happened at all.
      if (actions.length > 0 || pendingActions.length > 0) {
        return {
          reply: timedOut
            ? "Done — I took the action(s) below, but the AI took too long to respond just now. See the log below for exactly what happened."
            : "Done — I took the action(s) below, but couldn't get a follow-up summary from the AI just now (it hit a rate limit). See the log below for exactly what happened.",
          actions,
          pendingActions,
        };
      }
      if (timedOut) {
        const timeoutErr = new Error('The AI took too long to respond — try again.');
        timeoutErr.userFacing = true;
        throw timeoutErr;
      }
      throw err;
    } finally {
      clearTimeout(groqTimeout);
    }

    const data = await resp.json();
    const message = data.choices?.[0]?.message;
    if (!message) throw new Error('AI agent returned no response');
    messages.push(message);

    if (!message.tool_calls || message.tool_calls.length === 0) {
      return { reply: message.content || '(no response)', actions, pendingActions };
    }

    for (const call of message.tool_calls) {
      const tool = TOOLS.find((t) => t.name === call.function.name);
      let args = {};
      try {
        args = JSON.parse(call.function.arguments || '{}');
      } catch {
        // leave args empty, the tool call below will likely fail validation server-side
      }

      // Sensitive tools are never auto-executed, no matter what the model
      // decides — the call is held for the user to explicitly approve in the
      // UI (see /api/ai/confirm). The model just gets told it's pending so it
      // can wrap up its reply accordingly.
      if (tool && tool.sensitive) {
        const pending = {
          id: call.id,
          tool: tool.name,
          args,
          description: tool.describe ? tool.describe(args) : `${tool.name}(${JSON.stringify(args)})`,
        };
        pendingActions.push(pending);
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          name: call.function.name,
          content: JSON.stringify({ status: 'awaiting_user_confirmation' }),
        });
        continue;
      }

      let resultBody;
      let status;
      if (!tool) {
        resultBody = { error: `Unknown tool: ${call.function.name}` };
        status = 400;
      } else {
        const argsForRequest = { ...args };
        const resolvedPath = buildPath(tool.path, argsForRequest);
        const isGet = tool.method === 'GET';
        const query = isGet && Object.keys(argsForRequest).length ? `?${new URLSearchParams(argsForRequest).toString()}` : '';
        try {
          const dispatched = await callInternalApi({
            port,
            method: tool.method,
            path: resolvedPath + query,
            guildId,
            cookieHeader,
            body: isGet ? null : argsForRequest,
          });
          resultBody = dispatched.body;
          status = dispatched.status;
        } catch (err) {
          // Times out (see callInternalApi) or a raw connection error — tell
          // the model it failed like any other tool error instead of letting
          // it kill the whole turn, so it can explain that to the user or
          // try a different approach instead of the request just dying.
          console.error(`Tool ${tool.name} failed:`, err.message);
          resultBody = { error: `Request failed: ${err.message}` };
          status = 504;
        }
      }

      actions.push({ tool: call.function.name, args, status, ok: status >= 200 && status < 300 });
      // Every tool result gets resent in full on every subsequent Groq call
      // this turn (the conversation only grows) — a multi-step task can
      // otherwise burn through the tight per-minute token budget on
      // resending its own earlier lookups alone. 1200 chars is still plenty
      // for the model to work with (IDs, names, short confirmations).
      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        name: call.function.name,
        content: JSON.stringify(resultBody ?? {}).slice(0, 1200),
      });
    }
  }

  return {
    reply: "I took several steps on this but hit my per-turn action limit — tell me to continue if there's more to do.",
    actions,
    pendingActions,
  };
}

// Executes exactly one previously-proposed sensitive tool call, after the
// user has explicitly approved it in the UI. Re-validates the tool name and
// re-runs it through the same internal loopback + requireGuildAccess path as
// everything else — nothing here trusts the client's word that it's safe.
async function confirmAction({ port, cookieHeader, guildId, tool: toolName, args }) {
  const tool = TOOLS.find((t) => t.name === toolName);
  if (!tool) throw new Error('Unknown tool');
  const argsForRequest = { ...(args || {}) };
  const resolvedPath = buildPath(tool.path, argsForRequest);
  const isGet = tool.method === 'GET';
  const query = isGet && Object.keys(argsForRequest).length ? `?${new URLSearchParams(argsForRequest).toString()}` : '';
  const dispatched = await callInternalApi({
    port,
    method: tool.method,
    path: resolvedPath + query,
    guildId,
    cookieHeader,
    body: isGet ? null : argsForRequest,
  });
  return { tool: toolName, status: dispatched.status, ok: dispatched.status >= 200 && dispatched.status < 300, body: dispatched.body };
}

module.exports = { runAgentTurn, confirmAction, TOOLS, ALLOWED_MODELS };
