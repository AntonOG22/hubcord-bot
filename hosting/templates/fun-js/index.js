// Fun and utility bot: /8ball /coinflip /dice /choose /poll /avatar /userinfo /serverinfo
// No privileged intents and no database needed. Add your own commands in the "commands" list and the "handlers" object.
const { Client, GatewayIntentBits, Events, SlashCommandBuilder, EmbedBuilder } = require('discord.js');

const client = new Client({ intents: [GatewayIntentBits.Guilds] });
const GREEN = 0x3ecf8e;
const pick = (list) => list[Math.floor(Math.random() * list.length)];

const commands = [
  new SlashCommandBuilder().setName('8ball').setDescription('Ask the magic 8-ball')
    .addStringOption((o) => o.setName('question').setDescription('Your question').setRequired(true).setMaxLength(200)),
  new SlashCommandBuilder().setName('coinflip').setDescription('Flip a coin'),
  new SlashCommandBuilder().setName('dice').setDescription('Roll a dice')
    .addIntegerOption((o) => o.setName('sides').setDescription('Number of sides (default 6)').setMinValue(2).setMaxValue(1000)),
  new SlashCommandBuilder().setName('choose').setDescription('Let the bot choose')
    .addStringOption((o) => o.setName('options').setDescription('Separate options with commas, e.g. pizza, pasta, sushi').setRequired(true).setMaxLength(300)),
  new SlashCommandBuilder().setName('poll').setDescription('Start a quick yes/no poll')
    .addStringOption((o) => o.setName('question').setDescription('What to ask').setRequired(true).setMaxLength(200)).setDMPermission(false),
  new SlashCommandBuilder().setName('avatar').setDescription('Show a profile picture')
    .addUserOption((o) => o.setName('user').setDescription('Whose avatar (default: yours)')),
  new SlashCommandBuilder().setName('userinfo').setDescription('Info about a person')
    .addUserOption((o) => o.setName('user').setDescription('Who (default: you)')),
  new SlashCommandBuilder().setName('serverinfo').setDescription('Info about this server').setDMPermission(false),
].map((c) => c.toJSON());

const handlers = {
  '8ball': (i) => i.reply(`🎱 **${i.options.getString('question')}**\n${pick(['Yes.', 'No.', 'Maybe.', 'Definitely!', 'Ask again later.', 'I would not count on it.', 'Without a doubt.', 'Very doubtful.'])}`),
  coinflip: (i) => i.reply(`🪙 ${pick(['Heads', 'Tails'])}!`),
  dice: (i) => { const n = i.options.getInteger('sides') || 6; return i.reply(`🎲 d${n}: **${1 + Math.floor(Math.random() * n)}**`); },
  choose: (i) => {
    const opts = i.options.getString('options').split(',').map((s) => s.trim()).filter(Boolean);
    if (opts.length < 2) return i.reply({ content: 'Give me at least two options separated by commas.', ephemeral: true });
    return i.reply(`I choose: **${pick(opts)}**`);
  },
  poll: async (i) => {
    const msg = await i.reply({ embeds: [new EmbedBuilder().setColor(GREEN).setTitle('📊 ' + i.options.getString('question')).setFooter({ text: `Poll by ${i.user.username}` })], fetchReply: true });
    await msg.react('👍'); await msg.react('👎');
  },
  avatar: (i) => { const u = i.options.getUser('user') || i.user; return i.reply({ embeds: [new EmbedBuilder().setColor(GREEN).setTitle(u.username).setImage(u.displayAvatarURL({ size: 512 }))] }); },
  userinfo: (i) => {
    const u = i.options.getUser('user') || i.user;
    return i.reply({ embeds: [new EmbedBuilder().setColor(GREEN).setTitle(u.username).setThumbnail(u.displayAvatarURL()).addFields(
      { name: 'ID', value: u.id, inline: true }, { name: 'Account created', value: `<t:${Math.floor(u.createdTimestamp / 1000)}:D>`, inline: true }, { name: 'Bot', value: u.bot ? 'Yes' : 'No', inline: true })] });
  },
  serverinfo: (i) => {
    const g = i.guild;
    return i.reply({ embeds: [new EmbedBuilder().setColor(GREEN).setTitle(g.name).setThumbnail(g.iconURL()).addFields(
      { name: 'Members', value: String(g.memberCount), inline: true }, { name: 'Created', value: `<t:${Math.floor(g.createdTimestamp / 1000)}:D>`, inline: true }, { name: 'Owner', value: `<@${g.ownerId}>`, inline: true })] });
  },
};

client.once(Events.ClientReady, async (c) => {
  console.log(`Logged in as ${c.user.tag}`);
  await c.application.commands.set(commands);
});

client.on(Events.InteractionCreate, async (i) => {
  if (!i.isChatInputCommand() || !handlers[i.commandName]) return;
  try { await handlers[i.commandName](i); }
  catch (err) { console.error('Command failed:', err); if (!i.replied && !i.deferred) i.reply({ content: 'Something went wrong.', ephemeral: true }).catch(() => {}); }
});

client.login(process.env.DISCORD_TOKEN);
