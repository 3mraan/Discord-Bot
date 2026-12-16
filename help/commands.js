const { SlashCommandBuilder, InteractionContextType } = require('discord.js');
const { command: syncCommand } = require('../sync/commands');
const { command: antiNukeCommand } = require('../antinuke/commands');
const { command: autoReplyCommand } = require('../auto-replies/commands');
const { command: autoRoleCommand } = require('../autorole/commands');
const { command: customCommand } = require('../custom-commands/commands');
const { command: giveawayCommand } = require('../giveaways/commands');
const { command: leaveCommand } = require('../leave/commands');
const { command: levelsCommand } = require('../levels/commands');
const { command: logsCommand } = require('../logs/commands');
const { commands: moderationCommands } = require('../moderation/commands');
const { command: reactionRolesCommand } = require('../reaction-roles/commands');
const { command: scheduledCommand } = require('../scheduled-messages/commands');
const { command: statisticsCommand } = require('../statistics/commands');
const { command: suggestionsCommand } = require('../suggestions/commands');
const { command: ticketsCommand } = require('../tickets/commands');
const { command: roleTriggerCommand } = require('../triggers/commands');
const { command: informationCommand, adminCommand: adminInformationCommand } = require('../utilities/commands');
const { command: verificationCommand } = require('../verification/commands');
const { command: voiceCommand } = require('../voice-rooms/commands');
const { command: welcomeCommand } = require('../welcome-system/commands');

const command = new SlashCommandBuilder()
  .setName('help')
  .setDescription('عرض الأوامر المتاحة مرتبة حسب الأنظمة والفئات')
  .setContexts(InteractionContextType.Guild);

const commandGroups = [
  { name: 'المساعدة', commands: [command] },
  { name: 'مزامنة الأوامر', commands: [syncCommand] },
  { name: 'الترحيب والمغادرة', commands: [welcomeCommand, leaveCommand] },
  {
    name: 'الإدارة والحماية',
    commands: [
      ...moderationCommands,
      logsCommand,
      antiNukeCommand,
      verificationCommand,
      autoRoleCommand,
      roleTriggerCommand,
    ],
  },
  {
    name: 'التفاعل والمجتمع',
    commands: [ticketsCommand, reactionRolesCommand, autoReplyCommand, customCommand, giveawayCommand, suggestionsCommand],
  },
  { name: 'المستويات والإحصاءات', commands: [levelsCommand, statisticsCommand] },
  { name: 'الصوت والجدولة', commands: [voiceCommand, scheduledCommand] },
  { name: 'المعلومات والأدوات', commands: [informationCommand, adminInformationCommand] },
];

module.exports = { command, commandGroups };
