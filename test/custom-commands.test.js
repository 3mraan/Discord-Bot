const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');

function builder() {
  const root = { options: [] };
  const make = (target = {}) => new Proxy(target, {
    get(obj, prop) {
      if (prop === 'toJSON') return () => obj;
      if (['addSubcommand', 'addStringOption', 'addIntegerOption', 'addBooleanOption', 'addChannelOption', 'addRoleOption', 'addUserOption'].includes(prop)) {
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
  SlashCommandBuilder: builder, EmbedBuilder, PermissionFlagsBits: P,
  InteractionContextType: { Guild: 0 },
  Events: { ClientReady: 'ready', GuildCreate: 'guildCreate', InteractionCreate: 'interactionCreate', MessageCreate: 'messageCreate' },
  MessageFlags: { Ephemeral: 64 },
  ChannelType: { GuildText: 0, GuildAnnouncement: 5 },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'discord.js' ? stub : load.call(this, request, ...rest); };

const { createStore } = require('../custom-commands/store');
const { createCustomCommandHandlers, createRegistry, registerManagerCommand, commandJSON, validateName } = require('../custom-commands');
const { command } = require('../custom-commands/commands');

function setup() {
  const store = createStore(':memory:');
  const logs = [];
  let now = 2_000_000_000_000;
  const guild = { id: 'guild-1', ownerId: 'owner', name: 'Test Guild', memberCount: 9, members: { cache: new Map(), fetch: async (id) => members.get(id) || null } };
  const roles = new Map();
  const members = new Map();
  const owner = { id: 'owner', guild, displayName: 'Owner', user: { id: 'owner', username: 'owner', globalName: 'Owner' }, roles: { cache: roles }, permissions: { has: () => true } };
  const target = { id: 'target', guild, displayName: 'Target', user: { id: 'target', username: 'target' }, roles: { cache: new Map() }, permissions: { has: () => false } };
  members.set('owner', owner);
  members.set('target', target);
  const registryCalls = [];
  const registry = {
    assertAvailable: async (...args) => registryCalls.push(['assert', ...args.slice(1)]),
    sync: async (_guild, rule) => { registryCalls.push(['sync', rule.name]); return { id: 'slash-id' }; },
    remove: async (_guild, rule) => { registryCalls.push(['remove', rule.name]); return true; },
  };
  const handlers = createCustomCommandHandlers(store, {
    log: async (...args) => { logs.push(args); return true; },
    clock: () => now,
    registry,
  });
  const sent = [];
  const channel = { send: async (payload) => sent.push(payload) };
  const makeMessage = (content, { user = owner.user, member = owner, channelId = 'chan-1', bot = false } = {}) => ({
    guild, guildId: guild.id, channelId, content, author: { ...user, bot }, member,
    channel, webhookId: null,
  });
  const makeInteraction = (sub, values = {}, user = owner.user, member = owner) => {
    const calls = [];
    const selected = (key) => values[key] ?? null;
    return {
      commandName: 'custom', guild, guildId: guild.id, channelId: 'chan-1', user: { ...user }, member,
      inGuild: () => true, isChatInputCommand: () => true,
      deferReply: async () => {}, editReply: async (payload) => calls.push(payload),
      followUp: async (payload) => calls.push(payload),
      options: {
        getSubcommand: () => sub,
        getString: (key) => selected(key), getInteger: (key) => selected(key), getBoolean: (key) => selected(key),
        getRole: (key) => selected(key), getChannel: (key) => selected(key), getUser: (key) => selected(key),
        getMember: (key) => selected(key),
      }, calls,
    };
  };
  return { store, handlers, logs, registryCalls, sent, guild, roles, members, owner, target, channel, makeMessage, makeInteraction, setNow: (v) => { now = v; } };
}

test('SQLite isolates guild settings and restores command scopes, enable state, IDs and cooldowns', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-commands-'));
  const file = path.join(dir, 'custom.db');
  let store = createStore(file);
  store.setPrefix('g1', '!');
  const rule = store.createCommand('g1', { name: 'help', description: 'Help', responseText: 'hello', inputType: 'text' }, 10);
  store.updateCommand('g1', rule.name, { enabled: true, allowedRoles: ['vip'], includeChannels: ['c1'], excludeChannels: ['c2'], platformCommandId: 'slash-1' }, 11);
  assert.equal(store.claimCooldown('g1', 'help', 'u1', 1000, 60), true);
  store.close();
  store = createStore(file);
  assert.equal(store.getGuild('g1').prefix, '!');
  assert.equal(store.getGuild('g2').prefix, null);
  assert.deepEqual(store.getCommand('g1', 'help').allowedRoles, ['vip']);
  assert.deepEqual(store.getCommand('g1', 'help').includeChannels, ['c1']);
  assert.equal(store.getCommand('g1', 'help').enabled, true);
  assert.equal(store.getCommand('g1', 'help').platformCommandId, 'slash-1');
  assert.equal(store.listCommands('g2').length, 0);
  assert.equal(store.claimCooldown('g1', 'help', 'u1', 2000, 60), false);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('renders only supported placeholders as data and returns safe text/Embed payloads', () => {
  const x = setup();
  const rule = { name: 'greet', responseType: 'text', responseText: 'Hello {user} {user_mention} {server} {member_count}; {input}; {target_user}', embedTitle: '', embedColor: '#5865F2' };
  const result = x.handlers.buildPayload(rule, { member: x.owner, guild: x.guild, input: '{server} <script>alert(1)</script>' });
  assert.equal(result.content, 'Hello Owner <@owner> Test Guild 9; {server} <script>alert(1)</script>; ');
  assert.deepEqual(result.allowedMentions.parse, []);
  const embed = x.handlers.buildPayload({ ...rule, responseType: 'embed', embedTitle: 'For {user}', responseText: 'Hi {target_user}' }, { member: x.owner, targetMember: x.target, guild: x.guild });
  assert.equal(embed.embeds[0].data.title, 'For Owner');
  assert.equal(embed.embeds[0].data.description, 'Hi Target');
  assert.throws(() => validateName('bad name'), /اسم الأمر/);
  x.store.close();
});

test('prefix invocation enforces allowed role/channel, text input, cooldown and usage logs', async () => {
  const x = setup();
  x.store.setPrefix(x.guild.id, '!');
  const rule = x.store.createCommand(x.guild.id, { name: 'echo', description: 'Echo text', responseText: 'Hi {user}: {input}', inputType: 'text', cooldownSeconds: 10, enabled: true }, 0);
  x.store.updateCommand(x.guild.id, rule.name, { allowedRoles: ['vip'], includeChannels: ['chan-1'] });
  const member = { id: 'u1', guild: x.guild, displayName: 'TestUser', user: { id: 'u1', username: 'testuser' }, roles: { cache: new Map() }, permissions: { has: () => false } };
  assert.equal(await x.handlers.onMessage(x.makeMessage('!echo hello', { user: member.user, member })), true);
  assert.match(x.sent[0].content, /رتبة مسموح/);
  member.roles.cache.set('vip', {});
  assert.equal(await x.handlers.onMessage(x.makeMessage('!echo hello', { user: member.user, member })), true);
  assert.equal(x.sent[1].content, 'Hi TestUser: hello');
  assert.deepEqual(x.sent[1].allowedMentions.parse, []);
  await x.handlers.onMessage(x.makeMessage('!echo again', { user: member.user, member }));
  assert.match(x.sent[2].content, /انتظر 10 ثانية/);
  assert.equal(x.logs.filter((entry) => entry[2] === 'استُخدم أمر مخصص').length, 1);
  await x.handlers.onMessage(x.makeMessage('!echo elsewhere', { user: member.user, member, channelId: 'chan-2' }));
  assert.match(x.sent[3].content, /رومات محددة/);
  x.store.close();
});

test('Slash invocation resolves member input and enforces admin-only and mention limits', async () => {
  const x = setup();
  x.store.createCommand(x.guild.id, { name: 'profile', description: 'Show member', responseText: 'Requested {target_user} by {user_mention} in {server}', inputType: 'member', enabled: true });
  const payloads = [];
  const interaction = {
    commandName: 'profile', guild: x.guild, guildId: x.guild.id, channelId: 'chan-1', user: x.owner.user, member: x.owner,
    memberPermissions: { has: () => false }, inGuild: () => true, isChatInputCommand: () => true,
    options: { getMember: () => x.target, getUser: () => x.target.user, getString: () => null },
    reply: async (payload) => payloads.push(payload),
  };
  await x.handlers.onInteraction(interaction);
  assert.equal(payloads[0].content, 'Requested Target by <@owner> in Test Guild');
  assert.deepEqual(payloads[0].allowedMentions.parse, []);
  x.store.updateCommand(x.guild.id, 'profile', { adminOnly: true });
  const user = { id: 'u1', username: 'u1' };
  const denied = { ...interaction, user, member: { ...x.target, id: 'u1' }, reply: async (payload) => payloads.push(payload) };
  await x.handlers.onInteraction(denied);
  assert.match(payloads[1].content, /متاح للإدارة فقط/);
  assert.equal(payloads[1].flags, 64);
  x.store.close();
});

test('management command creates, previews, scopes, edits, toggles and deletes only for guild owner', async () => {
  const x = setup();
  const run = async (sub, values = {}, user = x.owner.user, member = x.owner) => {
    const interaction = x.makeInteraction(sub, values, user, member);
    const result = await x.handlers.runManagement(interaction);
    return { result, interaction };
  };
  const created = await run('create', { name: 'welcome', description: 'Welcome', response: 'Hello {user}', type: 'text', input: 'none', admin_only: false, cooldown: 0 });
  assert.match(created.result, /متوقف افتراضيًا/);
  assert.equal(x.store.getCommand(x.guild.id, 'welcome').enabled, false);
  const preview = await run('test', { command: 'welcome' });
  assert.match(preview.result.content, /Hello Owner/);
  const role = { id: 'staff', guild: x.guild };
  await run('permissions', { command: 'welcome', action: 'add', role });
  assert.deepEqual(x.store.getCommand(x.guild.id, 'welcome').allowedRoles, ['staff']);
  await run('edit', { command: 'welcome', response: 'Updated {server}', description: 'Updated help' });
  assert.equal(x.store.getCommand(x.guild.id, 'welcome').responseText, 'Updated {server}');
  await run('toggle', { command: 'welcome', enabled: true });
  assert.equal(x.store.getCommand(x.guild.id, 'welcome').enabled, true);
  assert.ok(x.registryCalls.some((call) => call[0] === 'sync'));
  await assert.rejects(() => x.handlers.runManagement(x.makeInteraction('delete', { command: 'welcome' }, { id: 'other' })), /مالك السيرفر/);
  await run('delete', { command: 'welcome' });
  assert.equal(x.store.getCommand(x.guild.id, 'welcome'), null);
  assert.ok(x.logs.length >= 5);
  x.store.close();
});

test('registers custom slash commands without overwriting built-in commands', async () => {
  const x = setup();
  const rule = x.store.createCommand(x.guild.id, { name: 'faq', description: 'FAQ', responseText: 'Answers', responseType: 'text', inputType: 'none', enabled: true });
  const collection = new Map([['built-id', { id: 'built-id', name: 'faq' }]]);
  collection.find = (fn) => [...collection.values()].find(fn);
  const manager = {
    fetch: async () => collection,
    create: async (data) => { const item = { ...data, id: `id-${data.name}` }; collection.set(item.id, item); return item; },
    edit: async (id, data) => { const item = { ...data, id }; collection.set(id, item); return item; },
    delete: async (id) => collection.delete(id),
  };
  const guild = { ...x.guild, commands: manager };
  const registry = createRegistry(x.store);
  await assert.rejects(() => registry.sync(guild, rule), /مستخدم بالفعل/);
  collection.delete('built-id');
  const registered = await registry.sync(guild, rule);
  assert.equal(registered.name, 'faq');
  assert.equal(x.store.getCommand(x.guild.id, 'faq').platformCommandId, 'id-faq');
  assert.deepEqual(commandJSON({ ...rule, inputType: 'text' }).options[0], {
    type: 3, name: 'custom_text', description: 'النص المطلوب للأمر', required: true, max_length: 1000,
  });
  await registry.remove(guild, x.store.getCommand(x.guild.id, 'faq'));
  assert.equal(collection.has('id-faq'), false);
  x.store.close();
});

test('registers the `/custom` management Slash command and refuses an unrelated name collision', async () => {
  const collection = new Map();
  collection.find = (fn) => [...collection.values()].find(fn);
  const edits = [];
  const manager = {
    fetch: async () => collection,
    create: async (data) => { const item = { ...data, id: 'manager-id' }; collection.set(item.id, item); return item; },
    edit: async (id, data) => { edits.push(id); const item = { ...data, id }; collection.set(id, item); return item; },
  };
  const guild = { commands: manager };
  assert.equal(await registerManagerCommand(guild), true);
  assert.equal(collection.get('manager-id').name, 'custom');
  assert.equal(await registerManagerCommand(guild), true);
  assert.deepEqual(edits, ['manager-id']);
  collection.delete('manager-id');
  collection.set('foreign-id', { id: 'foreign-id', name: 'custom', description: 'Other integration' });
  assert.equal(await registerManagerCommand(guild), false);
  assert.deepEqual(edits, ['manager-id']);
});

test('management slash schema includes all requested control operations', () => {
  const json = command.toJSON();
  assert.equal(json.name, 'custom');
  const names = json.options.map((item) => item.name);
  for (const name of ['create', 'edit', 'delete', 'list', 'permissions', 'channel', 'test', 'toggle', 'settings', 'prefix']) assert.ok(names.includes(name), name);
});
