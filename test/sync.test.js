const test = require('node:test');
const assert = require('node:assert/strict');
const { globalCommands } = require('../slash-commands');
const { command: syncCommand } = require('../sync/commands');
const { setupSync, syncGlobalCommands } = require('../sync');

test('global slash command registry includes /sync and has unique names', () => {
  const names = globalCommands.map((definition) => definition.name);
  assert.ok(names.includes('sync'));
  assert.ok(names.includes('help'));
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.length < 100);
  assert.equal(syncCommand.toJSON().contexts[0], 0);
});

test('syncGlobalCommands registers globally and preserves unrelated per-guild custom commands', async () => {
  let payload;
  let guildPayload;
  const legacyCommands = [
    { id: 'old-help', name: 'help', toJSON() { return { name: this.name }; } },
    { id: 'old-welcome', name: 'welcome', toJSON() { return { name: this.name }; } },
    { id: 'custom-faq', name: 'faq', toJSON() { return { name: this.name }; } },
  ];
  const guild = {
    id: 'test-guild',
    commands: {
      fetch: async () => new Map(legacyCommands.map((item) => [item.id, item])),
      set: async (commands) => { guildPayload = commands; },
    },
  };
  const client = {
    application: {
      commands: {
        set: async (commands) => {
          payload = commands;
          return { size: commands.length };
        },
      },
    },
    guilds: { cache: new Map([[guild.id, guild]]) },
  };

  const result = await syncGlobalCommands(client);
  const names = payload.map((definition) => definition.name);
  assert.deepEqual(names, globalCommands.map((definition) => definition.name));
  assert.ok(names.includes('sync'));
  assert.ok(names.includes('welcome'));
  assert.deepEqual(guildPayload, [{ name: 'faq' }]);
  assert.equal(result.registered, globalCommands.length);
  assert.equal(result.removedGuildDuplicates, 2);
});

test('/sync re-registers globally and replies privately without a guild ID', async () => {
  let globalSetCount = 0;
  let guildFetchCount = 0;
  let reply;
  let deferred = false;
  const client = {
    application: { commands: { set: async (commands) => { globalSetCount += 1; return { size: commands.length }; } } },
    guilds: { cache: new Map([['test-guild', { id: 'test-guild', commands: { fetch: async () => { guildFetchCount += 1; return new Map(); } } }]]) },
    once() {},
    on() {},
  };
  const { onInteraction } = setupSync(client);
  const handled = await onInteraction({
    isChatInputCommand: () => true,
    commandName: 'sync',
    deferReply: async () => { deferred = true; },
    editReply: async (value) => { reply = value; },
  });

  assert.equal(handled, true);
  assert.equal(globalSetCount, 1);
  assert.equal(guildFetchCount, 0);
  assert.equal(deferred, true);
  assert.match(reply.content, /36 أمرًا عالميًا/);
  assert.deepEqual(reply.allowedMentions, { parse: [] });
});
