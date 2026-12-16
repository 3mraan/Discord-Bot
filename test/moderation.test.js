const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

const bits = new Map();
const P = new Proxy({}, { get: (_, k) => bits.get(k) ?? bits.set(k, 1n << BigInt(bits.size)).get(k) });
const same = new Proxy({}, { get: (_, k) => k });

// بديل للـ builders يطبق قيود Discord على الأسماء والأوصاف وترتيب الخيارات
class Option {
  options = []; required = false;
  setName(n) { assert.match(n, /^[a-z_-]{1,32}$/); this.name = n; return this; }
  setDescription(d) { assert.ok(d.length >= 1 && d.length <= 100); this.description = d; return this; }
  setRequired(v) { this.required = v; return this; }
  addChoices(...c) { assert.ok(c.length <= 25); this.choices = c; return this; }
  addChannelTypes() { return this; } setMinValue() { return this; } setMaxValue() { return this; } setMaxLength() { return this; }
  setContexts() { return this; } setDefaultMemberPermissions() { return this; }
  add(fn) {
    const o = fn(new Option());
    assert.ok(o.name && o.description);
    assert.ok(!this.options.some((x) => x.name === o.name), `مكرر ${o.name}`);
    assert.ok(!o.required || this.options.every((x) => x.required), `خيار مطلوب بعد اختياري: ${o.name}`);
    this.options.push(o);
    assert.ok(this.options.length <= 25);
    return this;
  }
  toJSON() { return this; }
}
for (const k of ['Subcommand', 'StringOption', 'IntegerOption', 'UserOption', 'RoleOption', 'ChannelOption', 'BooleanOption']) {
  Option.prototype[`add${k}`] = Option.prototype.add;
}
const stub = {
  SlashCommandBuilder: Option, PermissionFlagsBits: P, Events: same, InteractionContextType: {},
  MessageFlags: { Ephemeral: 64 }, ChannelType: {}, OverwriteType: { Role: 0, Member: 1 },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'discord.js' ? stub : load.call(this, request, ...rest);
};

const { createStore } = require('../moderation/store');
const { createHandlers } = require('../moderation');
const { commands } = require('../moderation/commands');
const { parseDuration } = require('../moderation/util');

const perms = (...names) => ({ has: (p) => names.includes('all') || [p].flat().every((x) => names.some((n) => P[n] === x)) });

function world() {
  const calls = [];
  const logs = [];
  const roles = new Map();
  const role = (id, position, extra = {}) => {
    const r = { id, position, managed: false, permissions: { bitfield: 0n }, comparePositionTo: (o) => position - o.position, ...extra };
    roles.set(id, r);
    return r;
  };
  role('g', 0); role('low', 1); role('mid', 2); role('staff', 5); role('bot', 10); role('high', 20);
  role('danger', 3, { permissions: { bitfield: P.Administrator } });

  const members = new Map();
  const bans = new Set();
  const member = (id, roleIds = [], permissions = []) => {
    const cache = new Map(['g', ...roleIds].map((r) => [r, roles.get(r)]));
    const m = {
      id, user: { id, username: id, bot: false }, permissions: perms(...permissions),
      communicationDisabledUntilTimestamp: null,
      roles: {
        cache,
        get highest() { return [...cache.values()].sort((a, b) => b.position - a.position)[0]; },
        add: async (r) => { cache.set(r, roles.get(r)); calls.push(`add:${id}:${r}`); },
        remove: async (r) => { cache.delete(r); calls.push(`remove:${id}:${r}`); },
      },
      kick: async () => { members.delete(id); calls.push(`kick:${id}`); },
      timeout: async (ms) => { m.communicationDisabledUntilTimestamp = ms ? 1000 + ms : null; calls.push(`timeout:${id}:${ms}`); },
    };
    members.set(id, m);
    return m;
  };
  const me = member('botuser', ['bot'], ['all']);
  const guild = {
    id: 'g', ownerId: 'owner', roles: { cache: roles },
    members: { me, fetch: async (id) => members.get(id) ?? Promise.reject(Object.assign(new Error('Unknown Member'), { code: 10007 })) },
    bans: {
      create: async (id) => { bans.add(id); members.delete(id); calls.push(`ban:${id}`); },
      remove: async (id) => {
        if (!bans.delete(id)) throw Object.assign(new Error('Unknown Ban'), { code: 10026 });
        calls.push(`unban:${id}`);
      },
    },
  };
  const overwrites = new Map();
  const messages = new Map([1, 2, 3, 4].map((n) => [n, { n, pinned: n === 4, author: { id: n % 2 ? 'user' : 'other' } }]));
  const channel = {
    id: 'chan',
    permissionsFor: () => ({ has: () => true }),
    permissionOverwrites: {
      cache: overwrites,
      edit: async (id, values) => {
        const has = (want) => ({ has: (p) => Object.entries(values).some(([k, v]) => P[k] === p && v === want) });
        overwrites.set(id, { values, allow: has(true), deny: has(false) });
      },
    },
    messages: { fetch: async ({ limit }) => new Map([...messages].slice(0, limit)) },
    bulkDelete: async (list) => ({ size: list.length }),
  };
  guild.channels = { fetch: async () => channel };

  member('owner', ['high'], ['all']);
  member('admin', ['staff'], ['Administrator']);
  member('mod', ['staff']);
  member('user', ['low']);
  member('other', ['low']);
  member('boss', ['high']);
  return { guild, channel, overwrites, calls, logs, member, members, bans };
}

function setup() {
  const w = world();
  const store = createStore(':memory:');
  let now = 1000;
  const log = async (_, type, title, fields) => { w.logs.push({ type, title, fields }); return true; };
  const { onInteraction, tick } = createHandlers(store, log, { clock: () => now });
  const run = async (line, o = {}, by = 'owner') => {
    const [name, sub] = line.split(' ');
    const command = commands.find((c) => c.name === name);
    const spec = sub ? command.options.find((x) => x.name === sub) : command;
    // كل خيار نمرره لازم يكون معرفًا في الأمر، وكل مطلوب لازم يتمرر
    for (const k of Object.keys(o)) assert.ok(spec.options.some((x) => x.name === k), `${line}: ${k}`);
    for (const x of spec.options.filter((y) => y.required)) assert.ok(x.name in o, `${line}: ناقص ${x.name}`);
    let out;
    const get = (k) => o[k] ?? null;
    const user = (k) => (o[k] ? { id: o[k], bot: false } : null);
    await onInteraction({
      isChatInputCommand: () => true, commandName: name, inGuild: () => true, guild: w.guild, guildId: 'g',
      channel: w.channel, user: { id: by, username: by }, member: w.members.get(by),
      options: {
        getSubcommand: () => sub, getString: get, getInteger: get, getBoolean: get, getUser: user,
        getRole: (k) => (o[k] ? w.guild.roles.cache.get(o[k]) : null), getChannel: () => null,
      },
      deferReply: async () => {}, editReply: async (p) => { out = p.content; },
    });
    return out;
  };
  return { w, store, run, tick: () => tick({ guilds: { cache: new Map([['g', w.guild]]) } }), advance: (ms) => { now += ms; } };
}

test('المدة', () => {
  assert.strictEqual(parseDuration('1d12h'), 129_600_000);
  assert.strictEqual(parseDuration('٥m'), 300_000);
  for (const bad of ['abc', '5', '1s', '999d']) assert.throws(() => parseDuration(bad));
});

test('الصلاحيات والرتب', async () => {
  const { w, run } = setup();
  assert.match(await run('warn', { member: 'user' }, 'mod'), /لا تملك صلاحية/);
  assert.match(await run('modperms add', { role: 'staff', command: 'warn' }, 'mod'), /❌/);
  assert.match(await run('modperms add', { role: 'staff', command: 'warn' }), /✅/);
  assert.match(await run('modperms list'), /staff/);
  assert.match(await run('warn', { member: 'user' }, 'mod'), /✅/);
  assert.match(await run('kick', { member: 'user' }, 'mod'), /لا تملك صلاحية/);
  assert.match(await run('warn', { member: 'boss' }, 'mod'), /أعلى/);
  assert.match(await run('warn', { member: 'owner' }, 'mod'), /مالك/);
  assert.match(await run('warn', { member: 'mod' }, 'mod'), /نفسك/);
  w.member('giant', ['high']);
  assert.match(await run('kick', { member: 'giant' }), /رتبة البوت/);
  assert.match(await run('modperms remove', { role: 'staff', command: 'warn' }), /سحب/);
  assert.match(await run('warn', { member: 'user' }, 'mod'), /لا تملك صلاحية/);
});

test('التحذيرات: سجل فقط افتراضيًا، وحذف ومسح', async () => {
  const { w, run, store } = setup();
  for (let n = 0; n < 6; n++) await run('warn', { member: 'user', reason: 'سبام' });
  assert.strictEqual(store.countWarnings('g', 'user'), 6);
  assert.ok(!w.calls.length, 'لا عقوبات بدون قواعد');
  assert.match(await run('warnings list', { member: 'user' }), /6/);
  assert.match(await run('warnings remove', { id: 1 }), /المتبقي: 5/);
  assert.match(await run('warnings remove', { id: 99 }), /لا يوجد/);
  assert.match(await run('warnings clear', { member: 'user' }), /5/);
  assert.match(await run('modhistory', { member: 'user' }), /تحذير/);
  assert.ok(w.logs.every((l) => l.type === 'moderation'));
});

test('أوامر العقوبات', async () => {
  const { w, run, tick, advance } = setup();
  assert.match(await run('timeout', { member: 'user', duration: '29d' }), /❌/);
  assert.match(await run('timeout', { member: 'user', duration: '10m' }), /✅/);
  assert.match(await run('untimeout', { member: 'user' }), /✅/);
  assert.match(await run('untimeout', { member: 'user' }), /ليس تحت/);
  assert.match(await run('purge', { amount: 4 }), /حُذفت 3/);
  assert.match(await run('purge', { amount: 10, member: 'user' }), /حُذفت 2/);
  assert.match(await run('kick', { member: 'other' }), /✅/);
  assert.match(await run('kick', { member: 'other' }), /ليس عضوًا/);
  assert.match(await run('ban', { member: 'user', duration: '1h', delete_days: 1 }), /✅/);
  advance(3_600_001);
  await tick();
  assert.ok(w.calls.includes('unban:user'));
  await run('ban', { member: '123456789012345678' });
  assert.match(await run('unban', { user_id: '123456789012345678' }), /✅/);
  assert.match(await run('unban', { user_id: '123456789012345678' }), /غير محظور/);
  assert.match(await run('unban', { user_id: 'x' }), /ID/);
});

test('القفل ومنع الكتابة يعيدان الحالة السابقة', async () => {
  const { w, run, tick, advance } = setup();
  await w.channel.permissionOverwrites.edit('g', { SendMessages: true });
  assert.match(await run('unlock'), /لم يُقفل/);
  await run('lock');
  await run('lock');
  assert.strictEqual(w.overwrites.get('g').values.SendMessages, false);
  assert.match(await run('unlock'), /✅/);
  assert.strictEqual(w.overwrites.get('g').values.SendMessages, true);
  assert.strictEqual(w.overwrites.get('g').values.CreatePublicThreads, null);
  assert.match(await run('mute', { member: 'user' }), /✅/);
  assert.match(await run('unmute', { member: 'user' }), /✅/);
  await run('mute', { member: 'user', duration: '1m' });
  await run('lock', { duration: '1m' });
  advance(61_000);
  await tick();
  assert.strictEqual(w.overwrites.get('user').values.SendMessages, null);
  assert.strictEqual(w.overwrites.get('g').values.SendMessages, true);
});

test('القواعد التلقائية: كل الإجراءات، مرة واحدة، للمالك فقط', async () => {
  const { w, run, store } = setup();
  assert.match(await run('warnrules add', { count: 1, action: 'kick' }, 'admin'), /مالك/);
  assert.match(await run('warnrules add', { count: 1, action: 'timeout' }), /duration/);
  assert.match(await run('warnrules add', { count: 1, action: 'add_role', role: 'danger' }), /❌/);
  assert.match(await run('warnrules add', { count: 1, action: 'add_role', role: 'high' }), /❌/);
  const rules = [
    { count: 1, action: 'timeout', duration: '1h' }, { count: 2, action: 'add_role', role: 'mid' },
    { count: 3, action: 'remove_role', role: 'mid' }, { count: 4, action: 'swap_role', role: 'low', new_role: 'mid' },
    { count: 5, action: 'replace_top', new_role: 'low' }, { count: 6, action: 'ban', duration: '1d' }, { count: 7, action: 'kick' },
  ];
  for (const r of rules) assert.match(await run('warnrules add', r), /✅/);
  assert.match(await run('warnrules add', { count: 1, action: 'kick' }), /بنفس العدد/);
  assert.match(await run('warnrules list'), /#7/);
  for (let n = 0; n < 6; n++) assert.match(await run('warn', { member: 'user' }), /🤖/);
  assert.deepStrictEqual(w.calls, ['timeout:user:3600000', 'add:user:mid', 'remove:user:mid', 'add:user:mid',
    'remove:user:low', 'add:user:low', 'remove:user:mid', 'ban:user']);

  // حذف تحذير ثم الوصول لنفس العدد لا يكرر القاعدة
  w.calls.length = 0;
  await run('warn', { member: 'other' });
  await run('warnings remove', { id: store.warnings('g', 'other')[0].id });
  await run('warn', { member: 'other' });
  assert.strictEqual(w.calls.length, 1);

  assert.match(await run('warnrules edit', { id: 2, count: 9 }), /9/);
  assert.match(await run('warnrules edit', { id: 6, duration: 'دائم' }), /دائم/);
  assert.match(await run('warnrules toggle', { enabled: false }), /معطلة/);
  w.member('third', ['low']);
  w.calls.length = 0;
  await run('warn', { member: 'third' });
  assert.strictEqual(w.calls.length, 0);
  assert.match(await run('warnrules remove', { id: 7 }), /🗑️/);
  assert.strictEqual(store.history('g', 'user').filter((a) => a.auto).length, 6);
});

test('فشل القاعدة يُسجل ولا يستهلكها، والسيرفرات مستقلة', async () => {
  const { w, run, store } = setup();
  await run('warnrules add', { count: 1, action: 'kick' });
  w.member('giant', ['high']);
  assert.match(await run('warn', { member: 'giant' }), /تعذر/);
  assert.ok(store.history('g', 'giant')[0].error);
  assert.ok(store.claim('g', 'giant', 1));
  assert.strictEqual(store.rules('g2').length, 0);
  assert.strictEqual(store.countWarnings('g2', 'giant'), 0);
  assert.strictEqual(store.dropRole('g', 'low').length, 0);
});
