const { EmbedBuilder, Events, MessageFlags } = require('discord.js');
const { command, commandGroups } = require('./commands');

function createHelpEmbed() {
  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle('أوامر البوت')
    .setDescription('الأوامر مرتبة حسب النظام. اختر الأمر من قائمة Discord لعرض خياراته.');

  embed.addFields(commandGroups.map((group) => ({
    name: group.name,
    value: group.commands.map((definition) => {
      const { name, description } = definition.toJSON();
      return `\`/${name}\` — ${description || 'أمر متاح في هذا النظام'}`;
    }).join('\n').slice(0, 1024),
  })));
  embed.setFooter({ text: 'قد تتطلب بعض الأوامر صلاحيات إدارية.' });
  return embed;
}

function createHelpHandlers() {
  async function onInteraction(interaction) {
    if (!interaction.isChatInputCommand?.() || interaction.commandName !== command.name) return false;
    await interaction.reply({
      embeds: [createHelpEmbed()],
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    return true;
  }
  return { onInteraction };
}

function setupHelp(client) {
  const handlers = createHelpHandlers();
  const safe = (label, fn) => (...args) => Promise.resolve().then(() => fn(...args))
    .catch((error) => console.warn(`[help] ${label}:`, error?.message || error));
  const register = safe('command registration failed', async (guild) => {
    const registered = await guild.commands.fetch();
    const existing = registered.find((item) => item.name === command.name);
    if (existing) await guild.commands.edit(existing.id, command.toJSON());
    else await guild.commands.create(command.toJSON());
  });

  client.once(Events.ClientReady, (readyClient) => readyClient.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.InteractionCreate, safe('interaction failed', handlers.onInteraction));
  return handlers;
}

module.exports = { setupHelp, createHelpHandlers, createHelpEmbed };
