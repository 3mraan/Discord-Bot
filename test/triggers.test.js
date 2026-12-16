const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

const chain = () => new Proxy(function () {}, {
  get: (_, p) => (...args) => {
    for (const a of args) if (typeof a === 'function') a(chain());
    return chain();
  },
});
const bits = new Map();
const P = new Proxy({}, { get: (_, k) => bits.get(k) ?? bits.set(k, 1n << BigInt(bits.size)).get(k) });
const Builder = function () { return chain(); };
const stub = {
  SlashCommandBuilder: Builder, ActionRowBuilder: Builder, ButtonBuilder: Builder, ButtonStyle: {},
  PermissionFlagsBits: P, InteractionContextType: {}, ChannelType: {}, Events: {}, MessageFlags: { Ephemeral: 64 },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'discord.js' ? stub : load.call(this, request, ...rest);
};

const { createStore } = require('../triggers/store');
const { createEngine } = require('../triggers/engine');
const { createHandlers } = require('../triggers');

function world() {
  const roles = new Map();
  for (const [id, position, perms] of [['a', 1, 0n], ['b', 2, 0n], ['admin', 3, P.Administrator]]) {
    roles.set(id, { id, position, managed: false, permissions: { bitfield: perms } });
  }
  const members = new Map();
  const guild = {
    id: 'g1', ownerId: 'owner', afkChannelId: 'afk', roles: { cache: roles }, voiceStates: { cache: new Map() },
    members: {
      me: { permissions: { has: () => true }, roles: { highest: { comparePositionTo: (r) => 10 - r.position } } },
      fetch: async (id) => members.get(id),
    },
  };
  const join = (id, extra = {}) => {
    const cache = new Map();
    const m = {
      id, guild, user: { bot: false }, pending: false, premiumSince: null,
      roles: { cache, add: async (r) => cache.set(r, 1), remove: async (r) => cache.delete(r) },
      ...extra,
    };
    members.set(id, m);
    return m;
  };
  return { guild, join, client: { guilds: { cache: new Map([['g1', guild]]) } } };
}
function setup() {
  const w = world();
  const store = createStore(':memory:');
  const time = { now: 1_000_000 };
  return { w, store, time, engine: createEngine(store, () => time.now) };
}
const got = (m) => [...m.roles.cache.keys()].sort();
const msg = (w, m, content, channelId = 'c') =>
  ({ guild: w.guild, author: { id: m.id, bot: false }, member: m, content, channelId, react: async () => {} });

test('رسالة معينة وعدد الرسايل', async () => {
  const { w, store, time, engine } = setup();
  store.add('g1', 'message', 'a', { text: 'انا موافق', match: 'exact', channelId: 'rules' });
  store.add('g1', 'count', 'b', { amount: 3 });
  const m = w.join('u');
  await engine.onMessage(msg(w, m, 'أنا  مُوافق', 'other'));
  assert.deepStrictEqual(got(m), []);
  await engine.onMessage(msg(w, m, 'أنا  مُوافق', 'rules'));
  assert.deepStrictEqual(got(m), ['a']);
  for (let i = 0; i < 2; i++) await engine.onMessage(msg(w, m, 'x'));
  assert.deepStrictEqual(got(m), ['a'], 'السبام ما بيتحسبش');
  for (let i = 0; i < 2; i++) { time.now += 11_000; await engine.onMessage(msg(w, m, 'x')); }
  assert.deepStrictEqual(got(m), ['a', 'b']);
});

test('الرتبة الإدارية ما بتتمنحش أبداً', async () => {
  const { w, store, engine } = setup();
  store.add('g1', 'message', 'admin', { text: 'hi', match: 'contains' });
  const m = w.join('u');
  await engine.onMessage(msg(w, m, 'oh hi'));
  assert.deepStrictEqual(got(m), []);
});

test('زرار ورياكشن وإيقاف', async () => {
  const { w, store, engine } = setup();
  const id = store.add('g1', 'button', 'a', { removable: true });
  const m = w.join('u');
  const click = { customId: `rt:${id}`, guildId: 'g1', guild: w.guild, user: { id: 'u' } };
  await engine.onButton(click);
  assert.deepStrictEqual(got(m), ['a']);
  await engine.onButton(click);
  assert.deepStrictEqual(got(m), []);
  store.toggle('g1', 'button', false);
  assert.match(await engine.onButton(click), /متوقف/);
  store.add('g1', 'reaction', 'b', { messageId: 'm1', emoji: '✅', removable: true });
  const reaction = { message: { id: 'm1', guildId: 'g1', guild: w.guild }, emoji: { id: null, name: '✅' } };
  await engine.onReaction(reaction, { id: 'u', bot: false }, true);
  assert.deepStrictEqual(got(m), ['b']);
  await engine.onReaction(reaction, { id: 'u', bot: false }, false);
  assert.deepStrictEqual(got(m), []);
});

test('Boost ورتبة تجيب رتبة', async () => {
  const { w, store, engine } = setup();
  store.add('g1', 'boost', 'a');
  store.add('g1', 'hasrole', 'b', { sourceId: 'src' });
  const m = w.join('u', { premiumSince: new Date() });
  const old = { partial: false, roles: { cache: new Map() } };
  m.roles.cache.set('src', 1);
  await engine.onUpdate(old, m);
  assert.deepStrictEqual(got(m), ['a', 'b', 'src']);
  m.premiumSince = null;
  await engine.onUpdate({ partial: true }, m);
  assert.deepStrictEqual(got(m), ['b', 'src']);
});

test('الفويس: AFK والـ deaf ما بيتحسبوش', async () => {
  const { w, store, engine } = setup();
  store.add('g1', 'voice', 'a', { amount: 2 });
  const m = w.join('u');
  const state = { id: 'u', member: m, channelId: 'afk', deaf: false };
  w.guild.voiceStates.cache.set('u', state);
  await engine.voiceTick(w.client);
  await engine.voiceTick(w.client);
  assert.deepStrictEqual(got(m), []);
  state.channelId = 'v';
  await engine.voiceTick(w.client);
  await engine.voiceTick(w.client);
  assert.deepStrictEqual(got(m), ['a']);
});

test('رابط الدعوة مع Screening', async () => {
  const { w, store, engine } = setup();
  let uses = 0;
  w.guild.invites = { fetch: async () => new Map([['abc', { code: 'abc', uses }]]) };
  store.add('g1', 'invite', 'a', { code: 'abc' });
  await engine.cacheInvites(w.guild);
  const m = w.join('u', { pending: true });
  uses = 1;
  await engine.onJoin(m);
  assert.deepStrictEqual(got(m), []);
  m.pending = false;
  await engine.onUpdate({ partial: true }, m);
  assert.deepStrictEqual(got(m), ['a']);
});

test('الأوامر: رفض الإدارية، إضافة، قائمة، حذف', async () => {
  const { w, store, engine } = setup();
  const { onInteraction } = createHandlers(store, engine);
  const run = async (sub, o = {}) => {
    let out;
    await onInteraction({
      isButton: () => false, isChatInputCommand: () => true, commandName: 'roletrigger', inGuild: () => true,
      memberPermissions: { has: () => true }, guild: w.guild, guildId: 'g1', user: { id: 'owner' },
      options: {
        getSubcommand: () => sub, getRole: () => w.guild.roles.cache.get(o.role), getString: (k) => o[k] ?? null,
        getInteger: (k) => o[k] ?? null, getBoolean: () => null, getChannel: () => null,
      },
      deferReply: async () => {}, editReply: async (p) => { out = p.content; },
    });
    return out;
  };
  assert.match(await run('message', { role: 'admin', text: 'x' }), /ممنوع/);
  assert.match(await run('message', { role: 'a', text: 'هلا' }), /رقم 1/);
  assert.match(await run('list'), /هلا/);
  assert.match(await run('remove', { id: 1 }), /اتحذفت/);
  assert.strictEqual(store.all('g1').length, 0);
});
