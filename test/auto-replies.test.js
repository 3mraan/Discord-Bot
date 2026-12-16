const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

function builder() {
  const root = { options: [], name: null };
  const make = (target = {}) => new Proxy(target, {
    get(obj, prop) {
      if (prop === 'toJSON') return () => obj;
      if (prop === 'addSubcommand' || prop === 'addStringOption' || prop === 'addIntegerOption'
        || prop === 'addBooleanOption' || prop === 'addChannelOption' || prop === 'addRoleOption') {
        return (fn) => { const child = make({}); fn(child); obj.options ||= []; obj.options.push(child); return proxy; };
      }
      if (prop === 'addChoices' || prop === 'addChannelTypes') return (...args) => { obj[prop] = args; return proxy; };
      if (typeof prop === 'string' && prop.startsWith('set')) return (...args) => {
        const key = prop.slice(3).replace(/^./, (x) => x.toLowerCase()); obj[key] = args[0]; return proxy;
      };
      return obj[prop];
    },
  });
  const proxy = make(root);
  return proxy;
}
const bits = new Map();
const P = new Proxy({}, { get: (_, key) => bits.get(key) ?? bits.set(key, 1n << BigInt(bits.size)).get(key) });
class EmbedBuilder {
  constructor() { this.data = {}; }
  setTitle(value) { this.data.title = value; return this; }
  setDescription(value) { this.data.description = value; return this; }
  setColor(value) { this.data.color = value; return this; }
}
const stub = {
  SlashCommandBuilder: builder, EmbedBuilder, PermissionFlagsBits: P, InteractionContextType: { Guild: 0 },
  Events: { ClientReady: 'ready', GuildCreate: 'guildCreate', InteractionCreate: 'interactionCreate', MessageCreate: 'messageCreate' },
  MessageFlags: { Ephemeral: 64 }, ChannelType: { GuildText: 0, GuildAnnouncement: 5, GuildCategory: 4 },
  OverwriteType: { Role: 0, Member: 1 },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'discord.js' ? stub : load.call(this, request, ...rest); };

const { createStore } = require('../auto-replies/store');
const { createAutoReplyHandlers, matches, parseTriggers } = require('../auto-replies');
const { command } = require('../auto-replies/commands');

function setup() {
  const store = createStore(':memory:');
  const logs = [];
  let now = 1_800_000_000_000;
  const handlers = createAutoReplyHandlers(store, { log: async (...args) => { logs.push(args); return true; }, clock: () => now });
  const sent = [];
  const guild = { id: 'g1', ownerId: 'owner', channels: {} };
  const channel = { send: async (payload) => sent.push(payload) };
  const roles = new Map();
  const member = { roles: { cache: roles } };
  const msg = (content, { authorId = 'u1', bot = false, channelId = 'c1', inGuild = true } = {}) => ({
    guild: inGuild ? guild : null, guildId: inGuild ? guild.id : null, channelId, content,
    author: { id: authorId, bot }, member, channel, client: { user: { id: 'bot-id' } },
  });
  function interaction(sub, values = {}, userId = 'owner') {
    const calls = [];
    const i = {
      commandName: 'autoreply', guild, guildId: guild.id, channelId: 'c1', member,
      user: { id: userId }, isChatInputCommand: () => true, inGuild: () => true,
      deferReply: async () => {}, editReply: async (p) => calls.push(p),
      followUp: async (p) => calls.push(p),
      options: {
        getSubcommand: () => sub,
        getString: (key) => values[key] ?? null,
        getInteger: (key) => values[key] ?? null,
        getBoolean: (key) => values[key] ?? null,
        getChannel: (key) => values[key] ?? null,
        getRole: (key) => values[key] ?? null,
      }, calls,
    };
    return i;
  }
  return { store, handlers, logs, sent, guild, roles, member, channel, msg, interaction, setNow: (v) => { now = v; } };
}

test('SQLite stores rules per guild and restores rules and scopes after restart', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-replies-'));
  const file = path.join(dir, 'auto.db');
  let store = createStore(file);
  const created = store.createRule('g1', { name: 'help', triggers: ['help'], matchType: 'exact', responseType: 'text', responseText: 'hello', cooldownSeconds: 0 }, 10);
  store.updateRule('g1', created.id, { enabled: true, includeChannels: ['c1'], allowedRoles: ['r1'] }, 11);
  store.setSystemEnabled('g1', false);
  store.close();
  store = createStore(file);
  assert.equal(store.getGuild('g1').enabled, false);
  assert.equal(store.getGuild('g2').enabled, true);
  assert.deepEqual(store.getRule('g1', created.id).includeChannels, ['c1']);
  assert.deepEqual(store.getRule('g1', created.id).allowedRoles, ['r1']);
  assert.equal(store.listRules('g2').length, 0);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('supports exact, contains, and phrase matching with case-insensitive text', () => {
  assert.equal(matches({ triggers: ['Hello'], matchType: 'exact' }, ' hello '), true);
  assert.equal(matches({ triggers: ['hello'], matchType: 'exact' }, 'hello there'), false);
  assert.equal(matches({ triggers: ['ell'], matchType: 'contains' }, 'Hello'), true);
  assert.equal(matches({ triggers: ['art'], matchType: 'phrase' }, 'party'), false);
  assert.equal(matches({ triggers: ['art'], matchType: 'phrase' }, 'the art room'), true);
  assert.equal(matches({ triggers: ['كيف حالك'], matchType: 'phrase' }, 'يا كيف حالك اليوم'), true);
  assert.deepEqual(parseTriggers('help, support, help'), ['help', 'support']);
});

test('one reply per message, bots ignored, scopes and per-user cooldown enforced', async () => {
  const x = setup();
  const first = x.store.createRule('g1', { name: 'first', triggers: ['hi'], matchType: 'contains', responseType: 'text', responseText: 'one', cooldownSeconds: 10 }, 0);
  x.store.updateRule('g1', first.id, { enabled: true, includeChannels: ['c1'], allowedRoles: ['vip'] }, 0);
  const second = x.store.createRule('g1', { name: 'second', triggers: ['hi'], matchType: 'contains', responseType: 'text', responseText: 'two' }, 0);
  x.store.updateRule('g1', second.id, { enabled: true, includeChannels: ['c1'], allowedRoles: ['vip'] }, 0);
  const noRole = x.msg('hi');
  assert.equal(await x.handlers.onMessage(noRole), false);
  x.roles.set('vip', {});
  assert.equal((await x.handlers.onMessage(x.msg('hi'))).name, 'first');
  assert.equal(x.sent.length, 1);
  assert.equal(x.sent[0].content, 'one');
  assert.deepEqual(x.sent[0].allowedMentions.parse, []);
  assert.equal((await x.handlers.onMessage(x.msg('hi'))).name, 'second', 'first rule is on cooldown; only the next eligible rule answers');
  assert.equal(x.sent.length, 2);
  assert.equal(await x.handlers.onMessage(x.msg('hi', { bot: true })), false);
  assert.equal(await x.handlers.onMessage(x.msg('hi', { authorId: 'bot-id' })), false);
  assert.equal(await x.handlers.onMessage(x.msg('hi', { channelId: 'c2' })), false);
  assert.equal(x.sent.length, 2);
  x.store.close();
});

test('cooldown reservations persist across store restart and respect cooldown window', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-cooldown-'));
  const file = path.join(dir, 'auto.db');
  let store = createStore(file);
  const rule = store.createRule('g1', { name: 'hi', triggers: ['hi'], matchType: 'exact', responseType: 'text', responseText: 'hello' });
  assert.equal(store.claimCooldown(rule.id, 'u1', 1000, 60), true);
  assert.equal(store.claimCooldown(rule.id, 'u1', 2000, 60), false);
  store.close();
  store = createStore(file);
  assert.equal(store.claimCooldown(rule.id, 'u1', 61_000, 60), true);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('commands preview disabled rules privately and restrict management to server owner', async () => {
  const x = setup();
  const rule = x.store.createRule('g1', { name: 'help', triggers: ['help'], matchType: 'exact', responseType: 'embed', responseText: 'Assistance', embedTitle: 'Help', embedColor: '#123456' });
  const testInteraction = x.interaction('test', { rule_id: rule.id, message: 'help' });
  await x.handlers.onInteraction(testInteraction);
  assert.equal(testInteraction.calls[0].embeds[0].data.title, 'Help');
  assert.match(testInteraction.calls[0].content, /لن تُرسل/);
  const unauthorized = x.interaction('list', {}, 'not-owner');
  await x.handlers.onInteraction(unauthorized);
  assert.match(unauthorized.calls[0].content, /مالك السيرفر/);
  assert.ok(x.logs.length >= 0);
  x.store.close();
});

test('slash command definition uses the expected root and all requested management operations', () => {
  const json = command.toJSON();
  assert.equal(json.name, 'autoreply');
  const names = json.options.map((item) => item.name);
  for (const name of ['create', 'edit', 'delete', 'list', 'toggle', 'channel', 'role', 'test', 'system', 'settings']) assert.ok(names.includes(name), name);
});

test('command lifecycle persists edits, scopes, enable state, system pause, and audit logs', async () => {
  const x = setup();
  const run = async (sub, values = {}) => {
    const i = x.interaction(sub, values);
    await x.handlers.onInteraction(i);
    return i.calls[0];
  };
  const created = await run('create', { name: 'welcome', triggers: 'hello, hi', match: 'exact', type: 'text', response: 'Welcome!', cooldown: 0 });
  assert.match(created.content, /متوقف افتراضيًا/);
  const rule = x.store.listRules('g1')[0];
  await run('toggle', { rule_id: rule.id, enabled: true });
  await run('channel', { rule_id: rule.id, action: 'add', policy: 'include', channel: { id: 'c1' } });
  await run('role', { rule_id: rule.id, action: 'add', policy: 'allow', role: { id: 'vip' } });
  assert.deepEqual(x.store.getRule('g1', rule.id).includeChannels, ['c1']);
  assert.deepEqual(x.store.getRule('g1', rule.id).allowedRoles, ['vip']);
  assert.equal(await x.handlers.onMessage(x.msg('hello')), false, 'allow-role scope blocks members without the role');
  x.roles.set('vip', {});
  assert.equal((await x.handlers.onMessage(x.msg('hello'))).name, 'welcome');
  await run('channel', { rule_id: rule.id, action: 'add', policy: 'exclude', channel: { id: 'c1' } });
  assert.equal(await x.handlers.onMessage(x.msg('hello')), false, 'channel exclusion takes precedence');
  await run('channel', { rule_id: rule.id, action: 'remove', policy: 'exclude', channel: { id: 'c1' } });
  await run('role', { rule_id: rule.id, action: 'add', policy: 'exclude', role: { id: 'vip' } });
  assert.equal(await x.handlers.onMessage(x.msg('hello')), false, 'excluded role takes precedence over allowed role');
  await run('edit', { rule_id: rule.id, triggers: 'hey', response: 'Updated' });
  assert.deepEqual(x.store.getRule('g1', rule.id).triggers, ['hey']);
  assert.equal(x.store.getRule('g1', rule.id).responseText, 'Updated');
  await run('system', { enabled: false });
  assert.equal(await x.handlers.onMessage(x.msg('hey')), false, 'global system switch pauses all rules');
  assert.match((await run('settings')).content, /النظام: متوقف/);
  await run('system', { enabled: true });
  await run('delete', { rule_id: rule.id });
  assert.equal(x.store.getRule('g1', rule.id), null);
  assert.ok(x.logs.length >= 8, 'important administrative actions are logged');
  x.store.close();
});
