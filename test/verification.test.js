const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const sharp = require('sharp');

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
  SlashCommandBuilder: Builder, ActionRowBuilder: Builder, ButtonBuilder: Builder, EmbedBuilder: Builder,
  ModalBuilder: Builder, TextInputBuilder: Builder, AttachmentBuilder: Builder, ButtonStyle: {}, TextInputStyle: {},
  PermissionFlagsBits: P, InteractionContextType: {}, ChannelType: {}, Events: {}, MessageFlags: { Ephemeral: 64 },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'discord.js' ? stub : load.call(this, request, ...rest);
};

const { createStore } = require('../verification/store');
const { createEngine } = require('../verification/engine');
const { createHandlers } = require('../verification');
const { renderCaptcha, randomCode } = require('../verification/captcha');
const autorole = { store: require('../autorole/store'), engine: require('../autorole/engine') };
const triggers = { store: require('../triggers/store'), engine: require('../triggers/engine') };
const { addGate } = require('../gate');

function world() {
  const roles = new Map();
  for (const [id, position, perms] of [['member', 1, 0n], ['new', 2, 0n], ['admin', 3, P.Administrator], ['high', 20, 0n]]) {
    roles.set(id, { id, position, managed: false, permissions: { bitfield: perms } });
  }
  const sent = [];
  const channel = {
    id: 'c1', permissionsFor: () => ({ has: () => true }),
    send: async () => {
      const m = { id: `p${sent.length}`, deleted: false, edits: 0, delete: async () => { m.deleted = true; }, edit: async () => { m.edits++; } };
      sent.push(m);
      return m;
    },
    messages: { fetch: async (id) => sent.find((m) => m.id === id && !m.deleted) ?? Promise.reject(new Error('gone')) },
  };
  const guild = {
    id: 'g1', ownerId: 'owner', roles: { cache: roles }, channels: { fetch: async () => channel },
    members: { me: { permissions: { has: () => true }, roles: { highest: { comparePositionTo: (r) => 10 - r.position } } } },
  };
  const join = (id, extra = {}) => {
    const cache = new Map();
    return {
      id, guild, user: { bot: false, createdTimestamp: 0 }, pending: false,
      roles: { cache, add: async (r) => cache.set(r, 1), remove: async (r) => cache.delete(r) },
      ...extra,
    };
  };
  return { guild, channel, sent, join };
}
const got = (m) => [...m.roles.cache.keys()].sort();

function setup() {
  const w = world();
  const store = createStore(':memory:');
  store.set('g1', { enabled: true, channelId: 'c1', verifiedRoleId: 'member', unverifiedRoleId: 'new' });
  const time = { now: 1_000_000 };
  const engine = createEngine(store, { clock: () => time.now, newCode: () => 'ABCDE' });
  return { w, store, time, engine };
}

test('تحقق ناجح: يدي العضو ويشيل رتبة الانتظار، ومرة واحدة بس', async () => {
  const { w, engine } = setup();
  const m = w.join('u');
  await engine.giveUnverified(m);
  assert.deepStrictEqual(got(m), ['new']);
  assert.match(await engine.submit(m, 'ABCDE'), /انتهى/, 'من غير كود');
  await engine.start(m);
  assert.match(await engine.submit(m, ' abcde '), /بنجاح/);
  assert.deepStrictEqual(got(m), ['member']);
  assert.match((await engine.start(m)).error, /بالفعل/);
  assert.match(await engine.submit(m, 'ABCDE'), /بالفعل/);
});

test('محاولات غلط، قفل، انتهاء الكود، وسبام', async () => {
  const { w, store, time, engine } = setup();
  const m = w.join('u');
  await engine.start(m);
  assert.match((await engine.start(m)).error, /استنى/);
  await engine.submit(m, 'x');
  time.now += 11_000;
  await engine.start(m); // كود جديد ما بيصفرش المحاولات
  await engine.submit(m, 'x');
  assert.match(await engine.submit(m, 'x'), /10 دقايق/);
  store.onLeave('g1', 'u');
  assert.match((await engine.start(m)).error, /حاولت كتير/);
  time.now += 11 * 60_000;
  await engine.start(m);
  time.now += 6 * 60_000;
  assert.match(await engine.submit(m, 'ABCDE'), /انتهى/);
  assert.deepStrictEqual(got(m), []);
});

test('فشل إعطاء الرتبة ما يسجلش العضو متحقق', async () => {
  const { w, store, engine } = setup();
  const m = w.join('u');
  await engine.start(m);
  m.roles.add = async () => { throw new Error('Missing Permissions'); };
  assert.match(await engine.submit(m, 'ABCDE'), /مقدرتش/);
  assert.strictEqual(store.member('g1', 'u').verified, 0);
});

test('ضغطتين في نفس الوقت', async () => {
  const { w, engine } = setup();
  const m = w.join('u');
  await engine.start(m);
  let adds = 0;
  m.roles.add = async (r) => { adds++; await new Promise((ok) => setImmediate(ok)); m.roles.cache.set(r, 1); };
  await Promise.all([engine.submit(m, 'ABCDE'), engine.submit(m, 'ABCDE')]);
  assert.strictEqual(adds, 1);
});

test('Screening ونظام متوقف', async () => {
  const { w, store, engine } = setup();
  const m = w.join('u', { pending: true });
  await engine.giveUnverified(m);
  assert.deepStrictEqual(got(m), []);
  assert.match((await engine.start(m)).error, /قوانين/);
  store.set('g1', { enabled: false });
  m.pending = false;
  assert.match((await engine.start(m)).error, /متوقف/);
  assert.strictEqual(engine.gate(m, w.guild.roles.cache.get('member')), null);
});

test('التكامل مع Auto Role و roletrigger', async (t) => {
  const { w, engine } = setup();
  t.after(addGate(engine.gate));
  const rules = autorole.store.createStore(':memory:');
  rules.toggle('g1', 'join', true);
  rules.addRule({ guildId: 'g1', roleId: 'member', type: 'join' });
  const auto = autorole.engine.createEngine(rules);
  const trig = triggers.store.createStore(':memory:');
  trig.add('g1', 'message', 'member', { text: 'hi', match: 'exact' });
  const onMessage = triggers.engine.createEngine(trig).onMessage;
  const m = w.join('u');
  const say = () => onMessage({ guild: w.guild, author: { id: 'u', bot: false }, member: m, content: 'hi', react: async () => {} });
  await auto.onJoin(m);
  await say();
  assert.deepStrictEqual(got(m), []);
  await engine.start(m);
  await engine.submit(m, 'ABCDE');
  assert.deepStrictEqual(got(m), ['member']);
});

test('الأوامر واللوحة', async () => {
  const { w, store, engine } = setup();
  store.set('g1', { enabled: false, verifiedRoleId: null, unverifiedRoleId: null, channelId: null });
  const { onInteraction } = createHandlers(store, engine);
  const run = async (sub, o = {}) => {
    let out;
    await onInteraction({
      isButton: () => false, isModalSubmit: () => false, isChatInputCommand: () => true, commandName: 'verify',
      inGuild: () => true, memberPermissions: { has: () => true }, guild: w.guild, guildId: 'g1', user: { id: 'owner' },
      options: {
        getSubcommand: () => sub, getRole: (k) => w.guild.roles.cache.get(o[k]) ?? null,
        getChannel: () => w.channel, getString: (k) => o[k] ?? null,
      },
      deferReply: async () => {}, editReply: async (p) => { out = p.content; },
    });
    return out;
  };
  assert.match(await run('enable'), /❌/);
  await run('setchannel');
  assert.match(await run('roles', { verified: 'admin' }), /إدارية/);
  assert.match(await run('roles', { verified: 'high' }), /أعلى/);
  assert.match(await run('roles', { verified: 'member', unverified: 'member' }), /مختلفتين/);
  await run('roles', { verified: 'member', unverified: 'new' });
  assert.match(await run('customize', { color: 'red' }), /❌/);
  await run('customize', { title: 'T', color: '#000000' });
  await run('send');
  await run('send');
  assert.deepStrictEqual(w.sent.map((m) => m.deleted), [true, false]);
  await run('update');
  assert.strictEqual(w.sent[1].edits, 1);
  await run('enable');
  assert.strictEqual(store.get('g1').enabled, true);
  assert.match(await run('status'), /شغال/);
  assert.match(await run('test'), /سليمة/);
  await run('delete');
  assert.strictEqual(w.sent[1].deleted, true);
  await run('disable');
  assert.strictEqual(store.get('g1').enabled, false);
});

test('صورة الكابتشا', async () => {
  assert.match(randomCode(), /^[A-HJ-NP-Z2-9]{5}$/);
  const image = await renderCaptcha('WM8QJ');
  require('node:fs').writeFileSync(require('node:os').tmpdir() + '/captcha-sample.png', image);
  assert.strictEqual((await sharp(image).metadata()).width, 400);
});
