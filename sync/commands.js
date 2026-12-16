const { SlashCommandBuilder, InteractionContextType } = require('discord.js');

const command = new SlashCommandBuilder()
  .setName('sync')
  .setDescription('مزامنة أوامر البوت عالميًا')
  .setContexts(InteractionContextType.Guild);

module.exports = { command };
