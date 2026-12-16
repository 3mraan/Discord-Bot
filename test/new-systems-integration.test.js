const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Events } = require('discord.js');
const { createStore: createWelcomeStore } = require('../welcome-system/store');
const { setupWelcomeSystem } = require('../welcome-system');
const { createStore: createSuggestionStore } = require('../suggestions/store');
const { setupSuggestions } = require('../suggestions');
const { createStore: createScheduleStore } = require('../scheduled-messages/store');
const { setupScheduledMessages } = require('../scheduled-messages');

test('all three systems attach to one client and register distinct guild slash commands', async () => {
  const previousLogsDb = process.env.LOGS_DB;
  process.env.LOGS_DB = ':memory:';
  const client = new EventEmitter();
  const registered = [];
  const guild = {
    id: 'guild-integration',
    commands: {
      fetch: async () => registered,
      create: async (json) => { registered.push(json); return json; },
    },
  };
  client.guilds = { cache: new Map([[guild.id, guild]]) };
  const welcome = setupWelcomeSystem(client, createWelcomeStore(':memory:'));
  const suggestions = setupSuggestions(client, createSuggestionStore(':memory:'));
  const scheduled = setupScheduledMessages(client, createScheduleStore(':memory:'));
  try {
    assert.equal(client.listenerCount(Events.InteractionCreate), 3);
    client.emit(Events.ClientReady, client);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(registered.map((item) => item.name).sort(), ['scheduled', 'suggestion', 'welcome']);
    assert.equal(new Set(registered.map((item) => item.name)).size, 3);
  } finally {
    welcome.close();
    suggestions.close();
    scheduled.close();
    client.removeAllListeners();
    if (previousLogsDb === undefined) delete process.env.LOGS_DB;
    else process.env.LOGS_DB = previousLogsDb;
  }
});
