const fs = require('node:fs');
const { Client, Partials, GatewayIntentBits, Events } = require('discord.js');
const { CONFIG } = require('./welcome');
const { setupWelcomeSystem } = require('./welcome-system');
const { setupLeaveSystem } = require('./leave');
const { setupAutoRole } = require('./autorole');
const { setupRoleTriggers } = require('./triggers');
const { setupVerification } = require('./verification');
const { setupLogging } = require('./logs');
const { setupModeration } = require('./moderation');
const { setupAntiNuke } = require('./antinuke');
const { setupTickets } = require('./tickets');
const { setupReactionRoles } = require('./reaction-roles');
const { setupAutoReplies } = require('./auto-replies');
const { setupCustomCommands } = require('./custom-commands');
const { setupLevels } = require('./levels');
const { setupGiveaways } = require('./giveaways');
const { setupStatistics } = require('./statistics/engine');
const { setupVoiceRooms } = require('./voice-rooms');
const { setupUtilities } = require('./utilities');
const { setupSuggestions } = require('./suggestions');
const { setupScheduledMessages } = require('./scheduled-messages');
const { setupHelp } = require('./help');
const { setupSync } = require('./sync');

const { DISCORD_TOKEN } = process.env;
const enablePresenceIntent = process.env.ENABLE_PRESENCE_INTENT === 'true';
if (!DISCORD_TOKEN) {
  console.error('حط DISCORD_TOKEN في ملف .env');
  process.exit(1);
}
if (!fs.existsSync(CONFIG.fontFile)) {
  console.error(`ملف الخط مش موجود: ${CONFIG.fontFile}`);
  process.exit(1);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildInvites,
    GatewayIntentBits.GuildModeration, GatewayIntentBits.GuildExpressions,
    ...(enablePresenceIntent ? [GatewayIntentBits.GuildPresences] : [])],
  partials: [Partials.GuildMember, Partials.Message, Partials.Reaction, Partials.User], // عشان المغادرة تشتغل حتى لو العضو مش في الكاش
});

client.once(Events.ClientReady, (c) => console.log(`✅ ${c.user.tag} شغال`));

setupWelcomeSystem(client);
setupLeaveSystem(client);
setupAutoRole(client);
setupRoleTriggers(client);
setupVerification(client);
setupLogging(client);
setupModeration(client);
setupAntiNuke(client);
setupTickets(client);
setupReactionRoles(client);
setupAutoReplies(client);
setupCustomCommands(client);
setupLevels(client);
setupGiveaways(client);
setupStatistics(client, undefined, { presenceEnabled: enablePresenceIntent });
setupVoiceRooms(client);
setupUtilities(client);
setupSuggestions(client);
setupScheduledMessages(client);
setupHelp(client);
setupSync(client);

client.login(DISCORD_TOKEN);
