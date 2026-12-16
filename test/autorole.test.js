const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// بديل بسيط لـ discord.js: بنختبر منطقنا من غير اتصال بديسكورد
const chain = () => new Proxy(function () {}, {
  get: (_, p) => (...args) => {
    for (const a of args) if (typeof a === 'function') a(chain());
    return chain();
  },
});
const bits = new Map();
const P = new Proxy({}, { get: (_, k) => bits.get(k) ?? bits.set(k, 1n << BigInt(bits.size)).get(k) });
const stub = {
  SlashCommandBuilder: function () { return chain(); },
  PermissionFlagsBits: P, InteractionContextType: {}, Events: {}, MessageFlags: { Ephemeral: 64 },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'discord.js' ? stub : load.call(this, request, ...rest);
};

const { createStore } = require('../autorole/store');
const { createEngine } = require('../autorole/engine');
const { createHandlers } = require('../autorole');

const DAY = 86_400_000;
const NOW = 1_800_000_000_000;
const highest = (position) => ({ position, comparePositionTo: (r) => position - r.position });

function world() {
  const roles = new Map();
  const role = (id, position, perms = 0n, managed = false) =>
    roles.set(id, { id, position, managed, permissions: { bitfield: perms } }).get(id);
  role('member', 1); role('vip', 2); role('bot', 3); role('admin', 4, P.Administrator);
  role('high', 20); role('booster', 2, 0n, true);
  const members = new Map();
  const guild = {
    id: 'g1', ownerId: 'owner',
    roles: { cache: roles },
    members: {
      me: { permissions: { has: () => true }, roles: { highest: highest(10) } },
      fetch: async (id) => members.get(id) ?? Promise.reject(Object.assign(new Error('gone'), { code: 10007 })),
    },
  };
  const join = (id, { bot = false, age = 100, pending = false } = {}) => {
    const have = new Map();
    const m = {
      id, guild, pending, joinedTimestamp: NOW,
      user: { bot, createdTimestamp: NOW - age * DAY },
      roles: { cache: have, highest: highest(5), add: async (r) => have.set(r, true) },
    };
    members.set(id, m);
    return m;
  };
  return { guild, role, roles, members, join, client: { guilds: { cache: new Map([['g1', guild]]) } } };
}
const got = (m) => [...m.roles.cache.keys()].sort();

function setup(store = createStore(':memory:')) {
  const w = world();
  const time = { now: NOW };
  const engine = createEngine(store, () => time.now);
  const { onInteraction } = createHandlers(store, engine);
  async function run(sub, opts = {}, by = 'owner') {
    let out;
    const actor = w.members.get(by) ?? w.join(by);
    await onInteraction({
      commandName: 'autorole', guild: w.guild, guildId: 'g1', user: { id: by }, member: actor,
      isChatInputCommand: () => true, inGuild: () => true, memberPermissions: { has: () => true },
      options: {
        getSubcommand: () => sub,
        getRole: () => w.roles.get(opts.role),
        getMember: () => opts.member ?? null,
        getString: (k) => opts[k] ?? null,
        getInteger: (k) => opts[k] ?? null,
        getBoolean: (k) => opts[k] ?? null,
      },
      reply: async (p) => { out = p.content; },
      deferReply: async () => {},
      editReply: async (p) => { out = p.content ?? p; },
    });
    return out;
  }
  return { w, store, engine, time, run };
}
const on = (store, ...types) => types.forEach((t) => store.toggle('g1', t, true));

test('كل نوع بيتشغل ويتقفل لوحده والشروط صح', async () => {
  const { w, store, engine, run } = setup();
  await run('add', { role: 'member' });
  await run('add-condition', { role: 'vip', condition: 'older', days: 30 });
  await run('add-condition', { role: 'bot', condition: 'bots' });
  let m = w.join('a'); await engine.onJoin(m);
  assert.deepStrictEqual(got(m), []);
  on(store, 'condition');
  m = w.join('b'); await engine.onJoin(m);
  assert.deepStrictEqual(got(m), ['vip']);
  on(store, 'join');
  m = w.join('c', { age: 3 }); await engine.onJoin(m);
  assert.deepStrictEqual(got(m), ['member']);
  m = w.join('d', { bot: true }); await engine.onJoin(m);
  assert.deepStrictEqual(got(m), ['bot']);
});

test('الرتب الممنوعة والإدارية', async () => {
  const { w, store, engine, run } = setup();
  on(store, 'join');
  assert.match(await run('add', { role: 'high' }), /أعلى/);
  assert.match(await run('add', { role: 'booster' }), /Integration/);
  assert.match(await run('add', { role: 'admin' }), /allow_admin/);
  assert.match(await run('add', { role: 'admin', allow_admin: true }, 'mod'), /رتبتك|المالك|مالك/);
  assert.strictEqual(store.rules('g1').length, 0);
  await run('add', { role: 'member' });
  // رتبة عادية اتضافلها صلاحيات إدارية بعدين
  w.roles.get('member').permissions.bitfield = P.BanMembers;
  let m = w.join('a'); await engine.onJoin(m);
  assert.deepStrictEqual(got(m), []);
  await run('add', { role: 'admin', allow_admin: true });
  m = w.join('b'); await engine.onJoin(m);
  assert.deepStrictEqual(got(m), ['admin']);
  const alt = w.join('alt');
  await run('test', { member: alt, apply: true }, 'mod');
  assert.deepStrictEqual(got(alt), []);
  w.roles.delete('admin');
  assert.match(await run('list'), /اتمسحت/);
  await engine.onJoin(w.join('c'));
});

test('الرتبة المؤجلة', async () => {
  const { w, store, engine, time, run } = setup();
  on(store, 'delay');
  await run('add-delay', { role: 'vip', amount: 2, unit: 'h' });
  const m = w.join('a'); await engine.onJoin(m);
  await engine.tick(w.client);
  assert.deepStrictEqual(got(m), []);
  time.now += 3 * 3_600_000;
  store.toggle('g1', 'delay', false);
  await engine.tick(w.client);
  assert.deepStrictEqual(got(m), [], 'متوقف');
  store.toggle('g1', 'delay', true);
  await engine.tick(w.client);
  assert.deepStrictEqual(got(m), ['vip']);
  assert.strictEqual(store.due(time.now + DAY).length, 0);
  // عضو خرج قبل الموعد
  await engine.onJoin(w.join('b'));
  w.members.delete('b');
  time.now += DAY;
  await engine.tick(w.client);
  assert.strictEqual(store.due(time.now + DAY).length, 0);
});

test('فشل مؤقت في الرتبة المؤجلة بيتعاد', async () => {
  const { w, store, engine, time, run } = setup();
  on(store, 'delay');
  await run('add-delay', { role: 'vip', amount: 1, unit: 'm' });
  const m = w.join('a'); await engine.onJoin(m);
  const add = m.roles.add;
  m.roles.add = async () => { throw new Error('boom'); };
  time.now += 60_000;
  await engine.tick(w.client);
  m.roles.add = add;
  time.now += 5 * 60_000;
  await engine.tick(w.client);
  assert.deepStrictEqual(got(m), ['vip']);
});

test('Membership Screening: الرتبة بعد الموافقة', async () => {
  const { w, store, engine, run } = setup();
  on(store, 'join');
  await run('add', { role: 'member' });
  const m = w.join('a', { pending: true });
  await engine.onJoin(m);
  await engine.onUpdate(m);
  assert.deepStrictEqual(got(m), []);
  m.pending = false;
  await engine.onUpdate(m);
  assert.deepStrictEqual(got(m), ['member']);
});

test('الحفظ بعد إعادة التشغيل، استقلال السيرفرات، والإزالة', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ar-')), 'a.db');
  const first = setup(createStore(file));
  on(first.store, 'delay');
  await first.run('add-delay', { role: 'vip', amount: 1, unit: 'd' });
  await first.engine.onJoin(first.w.join('a'));
  first.store.close();
  const { store, run } = setup(createStore(file));
  assert.strictEqual(store.rules('g1').length, 1);
  assert.strictEqual(store.rules('g2').length, 0);
  assert.strictEqual(store.enabled('g2', 'delay'), false);
  assert.strictEqual(store.due(NOW + 2 * DAY).length, 1);
  assert.match(await run('list'), /بعد 1 يوم/);
  await run('remove', { role: 'vip' });
  assert.strictEqual(store.rules('g1').length, 0);
  assert.strictEqual(store.due(NOW + 2 * DAY).length, 0);
});
