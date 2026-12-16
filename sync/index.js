const { Events, MessageFlags } = require('discord.js');
const { globalCommands } = require('../slash-commands');
const { command } = require('./commands');

async function syncGlobalCommands(client, { cleanGuildDuplicates = true } = {}) {
  const manager = client?.application?.commands;
  if (!manager?.set) throw new Error('Global application command manager is unavailable.');

  const registered = await manager.set(globalCommands.map((definition) => definition.toJSON()));
  const globalNames = new Set(globalCommands.map((definition) => definition.name));
  let removedGuildDuplicates = 0;

  // Remove old built-in guild commands that would otherwise shadow their global versions.
  if (cleanGuildDuplicates) {
    for (const guild of client.guilds?.cache?.values?.() ?? []) {
      try {
        const existing = await guild.commands.fetch();
        const items = Array.from(typeof existing?.values === 'function' ? existing.values() : existing ?? []);
        const retained = items.filter((item) => !globalNames.has(item.name));
        if (retained.length === items.length) continue;
        await guild.commands.set(retained.map((item) => item.toJSON?.() ?? item));
        removedGuildDuplicates += items.length - retained.length;
      } catch (error) {
        console.warn(`[sync] Could not remove legacy commands in guild ${guild.id}:`, error?.message || error);
      }
    }
  }

  return {
    registered: Array.isArray(registered) ? registered.length : registered?.size ?? globalCommands.length,
    removedGuildDuplicates,
  };
}

function setupSync(client) {
  const safe = (label, fn) => (...args) => Promise.resolve().then(() => fn(...args))
    .catch((error) => console.warn(`[sync] ${label}:`, error?.message || error));

  client.once(Events.ClientReady, (readyClient) => syncGlobalCommands(readyClient)
    .catch((error) => console.warn('[sync] Initial global command registration failed:', error?.message || error)));

  const onInteraction = async (interaction) => {
    if (!interaction.isChatInputCommand?.() || interaction.commandName !== command.name) return false;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const result = await syncGlobalCommands(client, { cleanGuildDuplicates: false });
      await interaction.editReply({
        content: `✅ تمت مزامنة ${result.registered} أمرًا عالميًا. إذا لم تظهر القائمة فورًا، أغلق قائمة الأوامر وافتحها مجددًا.`,
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      console.error('[sync] Global command synchronization failed:', error);
      await interaction.editReply({
        content: '❌ تعذرت مزامنة الأوامر الآن. حاول مرة أخرى بعد قليل.',
        allowedMentions: { parse: [] },
      });
    }
    return true;
  };

  client.on(Events.InteractionCreate, safe('interaction failed', onInteraction));
  return { onInteraction, syncGlobalCommands: () => syncGlobalCommands(client) };
}

module.exports = { setupSync, syncGlobalCommands };
