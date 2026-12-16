const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');

const bits = new Map();
const P = new Proxy({}, { get: (_, k) => bits.get(k) ?? bits.set(k, 1n << BigInt(bits.size)).get(k) });
const same = new Proxy({}, { get: (_, k) => k });
class PermissionsBitField {
  constructor(v) { this.v = v; }
  toArray() { return [...bits].filter(([, b]) => this.v & b).map(([k]) => k); }
}

// بديل للـ builders يطبق قيود Discord على الأسماء والأوصاف وترتيب الخيارات والمجموعات
class Option {
  options = []; required = false;
  setName(n) { assert.match(n, /^[a-z_-]{1,32}$/); this.name = n; return this; }
  setDescription(d) { assert.ok(d.length >= 1 && d.length <= 100, `وصف طويل: ${d}`); this.description = d; return this; }
  setRequired(v) { this.required = v; return this; }
  addChoices(...c) { assert.ok(c.length <= 25); c.forEach((x) => assert.ok(x.name.length <= 100)); this.choices = c; return this; }
  addChannelTypes() { return this; } setMinValue() { return this; } setMaxValue() { return this; } setMaxLength() { return this; }
  setContexts() { return this; } setDefaultMemberPermissions() { return this; }
  add(fn, kind) {
    const o = fn(new Option());
    o.kind = kind;
    assert.ok(o.name && o.description);
    assert.ok(!this.options.some((x) => x.name === o.name), `مكرر ${o.name}`);
    assert.ok(!o.required || this.options.every((x) => x.required), `خيار مطلوب بعد اختياري: ${o.name}`);
    this.options.push(o);
    assert.ok(this.options.length <= 25);
    return this;
  }
  toJSON() { return this; }
}
for (const k of ['Subcommand', 'SubcommandGroup', 'StringOption', 'IntegerOption', 'UserOption', 'RoleOption', 'ChannelOption', 'BooleanOption']) {
  Option.prototype[`add${k}`] = function (fn) { return this.add(fn, k); };
}
const stub = {
  SlashCommandBuilder: Option, PermissionFlagsBits: P, PermissionsBitField, AuditLogEvent: same, Events: same,
  InteractionContextType: {}, MessageFlags: { Ephemeral: 64 }, ChannelType: {},
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'discord.js' ? stub : load.call(this, request, ...rest);
};

const { createStore } = require('../antinuke/store');
const { createEngine } = require('../antinuke/engine');
const { createHandlers, setupAntiNuke } = require('../antinuke');
const { command } = require('../antinuke/commands');
const { createTracker } = require('../antinuke/tracker');
const { classify } = require('../antinuke/detect');
const { findLinks, cleanDomain } = require('../antinuke/links');
const { MODULES, normalize, defaults } = require('../antinuke/defaults');
const { parseDuration } = require('../antinuke/util');

const SECOND = 1000;

function world() {
  const calls = [];
  const logs = [];
  const roles = new Map();
  const members = new Map();
  const channels = new Map();
  const bans = new Set();
  const deleted = [];
  const notices = [];
  const invites = {};
  const missing = new Set();

  const role = (id, position, permNames = [], extra = {}) => {
    const r = {
      id, name: id, position, managed: false, permissions: { bitfield: permNames.reduce((a, n) => a | P[n], 0n) },
      comparePositionTo: (o) => position - o.position, ...extra,
    };
    roles.set(id, r);
    return r;
  };
  role('g', 0); role('low', 1); role('mid', 2); role('mod', 4, ['KickMembers']); role('admin', 5, ['Administrator']);
  role('bot', 10); role('high', 20, ['Administrator']); role('botrole', 6, ['ManageRoles'], { managed: true });
  role('trust', 3);

  const member = (id, roleIds = [], { bot = false, dmFails = false } = {}) => {
    const cache = new Map(['g', ...roleIds].map((r) => [r, roles.get(r)]));
    const bitsOf = () => [...cache.values()].reduce((a, r) => a | r.permissions.bitfield, 0n);
    const m = {
      id, user: { id, bot, send: async () => { if (dmFails) throw new Error('DM closed'); calls.push(`dm:${id}`); } },
      permissions: { has: (p) => ([p].flat().every((x) => (bitsOf() & P.Administrator) || (bitsOf() & x) === x)) },
      roles: {
        cache,
        get highest() { return [...cache.values()].sort((a, b) => b.position - a.position)[0]; },
        remove: async (ids) => { ids.forEach((r) => cache.delete(r)); calls.push(`strip:${id}:${ids.join(',')}`); },
      },
      timeout: async (ms) => { calls.push(`timeout:${id}:${ms}`); },
    };
    members.set(id, m);
    return m;
  };
  const me = member('botuser', ['bot']);
  me.permissions = { has: (p) => ![p].flat().some((x) => missing.has(x)) };

  const channel = (id) => {
    const ch = {
      id,
      permissionsFor: () => ({ has: (p) => !missing.has(p) || p !== P.ManageMessages }),
      bulkDelete: async (ids) => { deleted.push(...ids); return { size: ids.length }; },
      send: async (m) => { notices.push({ channel: id, ...m }); return { delete: async () => {} }; },
    };
    channels.set(id, ch);
    return ch;
  };
  channel('c1'); channel('c2');

  const guild = {
    id: 'g', name: 'PMC', ownerId: 'owner', vanityURLCode: null, roles: { cache: roles },
    members: {
      me, cache: members,
      fetch: async (id) => members.get(id) ?? Promise.reject(Object.assign(new Error('Unknown Member'), { code: 10007 })),
    },
    bans: { create: async (id) => { bans.add(id); members.delete(id); calls.push(`ban:${id}`); } },
    channels: { cache: channels },
    client: {
      user: { id: 'botuser' },
      users: { fetch: async (id) => members.get(id)?.user ?? null },
      fetchInvite: async (code) => invites[code] ?? Promise.reject(Object.assign(new Error('Unknown Invite'), { code: 10006 })),
    },
  };

  member('owner', ['high']);
  member('evil', ['low', 'admin']);
  member('mod1', ['mod']);
  member('user', ['low']);
  member('boss', ['high']);
  member('helper', ['trust', 'admin']);
  member('botty', ['low'], { bot: true });
  return { guild, calls, logs, roles, members, bans, deleted, notices, invites, missing, member, role, channels };
}

function setup(configure, { enforce = true } = {}) {
  const w = world();
  const store = createStore(':memory:');
  let now = 1_000_000;
  const log = async (_, type, title, fields) => { w.logs.push({ type, title, fields }); return true; };
  const engine = createEngine({ store, log, clock: () => now });
  const config = store.get('g');
  config.enabled = true;
  config.monitorOnly = !enforce;
  configure?.(config);
  store.save('g', config);
  let n = 0;
  const entry = (action, executorId, extra = {}) => ({ id: `e${++n}`, action, executorId, targetId: `t${n}`, changes: [], ...extra });
  const audit = (action, executorId, extra) => engine.onAudit(entry(action, executorId, extra), w.guild);
  const msg = (author, content, extra = {}) => ({
    id: `m${++n}`, guild: w.guild, author: { id: author, bot: false }, member: w.members.get(author), content,
    channelId: 'c1', channel: w.channels.get('c1'), mentions: { users: new Map(), roles: new Map(), everyone: false }, ...extra,
  });
  return { ...w, w, store, engine, audit, entry, msg, advance: (ms) => { now += ms; }, setConfig(fn) { const c = store.get('g'); fn(c); store.save('g', c); } };
}

const bans = (s) => s.calls.filter((c) => c.startsWith('ban:'));

// ───────────── الأوامر والإعدادات ─────────────
test('تعريف الأمر صالح (أسماء، أوصاف، ترتيب الخيارات، حدود 25)', () => {
  assert.strictEqual(command.name, 'antinuke');
  const names = command.options.map((o) => o.name);
  for (const n of ['enable', 'disable', 'mode', 'toggle', 'limit', 'action', 'exempt', 'domain', 'link', 'spam', 'status', 'history', 'test']) {
    assert.ok(names.includes(n), `ناقص ${n}`);
  }
  const protection = command.options.find((o) => o.name === 'toggle').options.find((o) => o.name === 'protection');
  assert.strictEqual(protection.choices.length, Object.keys(MODULES).length);
  assert.deepStrictEqual(command.options.find((o) => o.name === 'exempt').options.map((o) => o.name), ['add', 'remove', 'list']);
});

test('الإعدادات الافتراضية: متوقف + مراقبة فقط، والتطبيع يصلح البيانات التالفة', () => {
  const d = defaults();
  assert.strictEqual(d.enabled, false);
  assert.strictEqual(d.monitorOnly, true);
  assert.deepStrictEqual(Object.keys(d.modules), Object.keys(MODULES));
  const bad = normalize({ enabled: true, modules: { channelDelete: { limit: -5, window: 'x', action: 'nuke' }, ghost: {} }, trusted: [{ kind: 'x', id: 1 }, { kind: 'user', id: 'u', module: 'all' }], spam: { mentions: 999 }, link: { invites: 'zzz', domains: ['a.com', 5] } });
  assert.strictEqual(bad.enabled, true);
  assert.strictEqual(bad.modules.channelDelete.limit, MODULES.channelDelete.limit);
  assert.strictEqual(bad.modules.channelDelete.action, 'ban');
  assert.ok(!('ghost' in bad.modules));
  assert.strictEqual(bad.trusted.length, 1);
  assert.strictEqual(bad.spam.mentions, 6);
  assert.strictEqual(bad.link.invites, 'allow_own');
  assert.deepStrictEqual(bad.link.domains, ['a.com']);
  assert.strictEqual(normalize('junk').enabled, false);
});

test('الإعدادات مستقلة لكل سيرفر وتُحفظ بين المرات', () => {
  const file = require('node:path').join(require('node:os').tmpdir(), `an-${process.pid}-${Date.now()}.db`);
  const a = createStore(file);
  const c = a.get('g1');
  c.enabled = true; c.modules.spam.limit = 9;
  a.save('g1', c);
  assert.strictEqual(a.get('g2').enabled, false);
  assert.strictEqual(a.get('g2').modules.spam.limit, MODULES.spam.limit);
  a.addIncident({ guildId: 'g1', module: 'spam', userId: 'u', action: 'ban', at: 5 });
  a.addIncident({ guildId: 'g2', module: 'spam', userId: 'u', action: 'ban', at: 6 });
  a.close();
  const b = createStore(file);
  assert.strictEqual(b.get('g1').enabled, true);
  assert.strictEqual(b.get('g1').modules.spam.limit, 9);
  assert.strictEqual(b.incidents('g1').length, 1);
  assert.strictEqual(b.incidents('g2').length, 1);
  // التعديل على النسخة لا يغير الإعدادات المخزنة بدون save
  const copy = b.get('g1'); copy.enabled = false;
  assert.strictEqual(b.view('g1').enabled, true);
  b.close();
  require('node:fs').rmSync(file, { force: true });
});

test('الحوادث القديمة تُقص عند تجاوز الحد', () => {
  const s = createStore(':memory:');
  for (let i = 0; i < 1010; i++) s.addIncident({ guildId: 'g', module: 'spam', action: 'warn', at: i });
  assert.ok(s.incidents('g', undefined, 5000).length <= 1001);
  s.close();
});

test('العداد: نافذة منزلقة ووزن وفترة هدوء', () => {
  let now = 0;
  const t = createTracker(() => now);
  assert.strictEqual(t.hit('k', 10_000).count, 1);
  now = 5_000; assert.strictEqual(t.hit('k', 10_000).count, 2);
  now = 11_000; assert.strictEqual(t.hit('k', 10_000).count, 2); // الأول خرج من النافذة
  assert.strictEqual(t.hit('k', 10_000, 5).count, 7);
  t.reset('k');
  assert.strictEqual(t.hit('k', 10_000).count, 1);
  t.quietFor('k', 1000);
  assert.ok(t.isQuiet('k'));
  now += 1001;
  assert.ok(!t.isQuiet('k'));
  assert.strictEqual(parseDuration('1h30m'), 5_400_000);
  assert.throws(() => parseDuration('5s'));
});

// ───────────── تصنيف أحداث Audit Log ─────────────
test('التصنيف: كل حدث يذهب لحمايته الصحيحة', () => {
  const w = world();
  const c = (action, extra = {}) => classify({ action, targetId: 't', changes: [], ...extra }, w.guild).map((e) => e.module);
  assert.deepStrictEqual(c('ChannelDelete'), ['channelDelete']);
  assert.deepStrictEqual(c('RoleDelete'), ['roleDelete']);
  assert.deepStrictEqual(c('ChannelCreate'), ['channelCreate']);
  assert.deepStrictEqual(c('RoleCreate'), ['roleCreate']);
  assert.deepStrictEqual(c('ChannelOverwriteUpdate'), ['permissions']);
  assert.deepStrictEqual(c('MemberKick'), ['memberKick']);
  assert.deepStrictEqual(c('MemberBanAdd'), ['memberBan']);
  assert.deepStrictEqual(c('BotAdd'), ['adminChanges']);
  assert.deepStrictEqual(c('MessageDelete'), []);
  // تعديل رتبة: صلاحيات عادية فقط
  const safe = c('RoleUpdate', { changes: [{ key: 'permissions', old: '0', new: String(P.SendMessages) }] });
  assert.deepStrictEqual(safe, ['permissions']);
  // تعديل اسم الرتبة فقط ليس تعديل صلاحيات
  assert.deepStrictEqual(c('RoleUpdate', { changes: [{ key: 'name', old: 'a', new: 'b' }] }), []);
  // منح صلاحية إدارية
  const risky = c('RoleUpdate', { changes: [{ key: 'permissions', old: '0', new: String(P.BanMembers) }] });
  assert.deepStrictEqual(risky, ['permissions', 'adminChanges']);
  // سحب الصلاحية الإدارية ليس تصعيدًا
  assert.deepStrictEqual(c('RoleUpdate', { changes: [{ key: 'permissions', old: String(P.BanMembers), new: '0' }] }), ['permissions']);
  // منح رتبة إدارية لعضو مقابل رتبة عادية
  assert.deepStrictEqual(c('MemberRoleUpdate', { changes: [{ key: '$add', new: [{ id: 'admin', name: 'admin' }] }] }), ['adminChanges']);
  assert.deepStrictEqual(c('MemberRoleUpdate', { changes: [{ key: '$add', new: [{ id: 'low', name: 'low' }] }] }), []);
  assert.deepStrictEqual(c('GuildUpdate', { changes: [{ key: 'vanity_url_code' }] }), ['adminChanges']);
  assert.deepStrictEqual(c('GuildUpdate', { changes: [{ key: 'afk_timeout' }] }), []);
  const prune = classify({ action: 'MemberPrune', extra: { removed: 40 }, changes: [] }, w.guild);
  assert.strictEqual(prune[0].weight, 40);
});

// ───────────── الحمايات المعتمدة على Audit Log ─────────────
test('حذف رومات: أقل من الحد لا شيء، عند الحد حظر مرة واحدة فقط', async () => {
  const s = setup();
  await s.audit('ChannelDelete', 'evil');
  await s.audit('ChannelDelete', 'evil');
  assert.strictEqual(bans(s).length, 0);
  await s.audit('ChannelDelete', 'evil');
  assert.deepStrictEqual(bans(s), ['ban:evil']);
  const log = s.logs.find((l) => l.type === 'moderation');
  assert.match(log.title, /حذف الرومات/);
  assert.ok(log.fields.some(([k, v]) => k === 'النتيجة' && /✅/.test(v)));
  // أحداث متأخرة بعد الحظر لا تكرره
  await s.audit('ChannelDelete', 'evil'); await s.audit('ChannelDelete', 'evil'); await s.audit('ChannelDelete', 'evil');
  assert.strictEqual(bans(s).length, 1);
  assert.strictEqual(s.store.incidents('g').length, 1);
});

test('عمليات متزامنة كثيرة تنتج عقوبة واحدة', async () => {
  const s = setup();
  await Promise.all(Array.from({ length: 8 }, () => s.audit('RoleDelete', 'evil')));
  assert.strictEqual(bans(s).length, 1);
});

test('العمليات المتباعدة خارج النافذة الزمنية لا تُعاقب', async () => {
  const s = setup();
  for (let i = 0; i < 6; i++) { await s.audit('ChannelDelete', 'evil'); s.advance(11 * SECOND); }
  assert.strictEqual(bans(s).length, 0);
});

test('الحد والنافذة قابلان للتعديل لكل حماية', async () => {
  const s = setup((c) => { c.modules.channelDelete.limit = 2; c.modules.channelDelete.window = 30; });
  await s.audit('ChannelDelete', 'evil'); s.advance(20 * SECOND);
  await s.audit('ChannelDelete', 'evil');
  assert.strictEqual(bans(s).length, 1);
});

test('المالك والبوت نفسه لا يُعاقبان أبدًا', async () => {
  const s = setup();
  for (let i = 0; i < 10; i++) { await s.audit('ChannelDelete', 'owner'); await s.audit('ChannelDelete', 'botuser'); }
  assert.strictEqual(s.calls.length, 0);
  assert.strictEqual(s.logs.length, 0);
});

test('الاستثناءات: عضو ورتبة، ومحصورة بالحماية المحددة', async () => {
  const s = setup((c) => {
    c.trusted.push({ kind: 'user', id: 'evil', module: 'channelDelete' }, { kind: 'role', id: 'trust', module: 'all' });
  });
  for (let i = 0; i < 4; i++) await s.audit('ChannelDelete', 'evil');
  for (let i = 0; i < 4; i++) await s.audit('RoleDelete', 'helper'); // رتبة موثوقة
  assert.strictEqual(bans(s).length, 0);
  // الاستثناء على ChannelDelete فقط، حذف الرتب ما زال محميًا
  for (let i = 0; i < 3; i++) await s.audit('RoleDelete', 'evil');
  assert.deepStrictEqual(bans(s), ['ban:evil']);
});

test('منفذ غير معروف: لا عقوبة، لوج فقط (ومرة واحدة في الدقيقة)', async () => {
  const s = setup();
  for (let i = 0; i < 6; i++) await s.audit('ChannelDelete', null);
  assert.strictEqual(s.calls.length, 0);
  assert.strictEqual(s.logs.length, 1);
  assert.match(s.logs[0].title, /منفذ غير معروف/);
  const inc = s.store.incidents('g')[0];
  assert.strictEqual(inc.action, 'none');
  assert.strictEqual(inc.ok, 0);
});

test('فشل جلب المنفذ لسبب غير "غادر" لا يؤدي لعقوبة', async () => {
  const s = setup();
  s.guild.members.fetch = async () => { throw Object.assign(new Error('rate limited'), { code: 0 }); };
  for (let i = 0; i < 3; i++) await s.audit('ChannelDelete', 'evil');
  assert.strictEqual(s.calls.length, 0);
  assert.match(s.logs[0].title, /تعذر التحقق/);
});

test('منفذ غادر السيرفر: يُحظر بالـ ID، لكن Timeout مستحيل ويُسجل الفشل', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) await s.audit('MemberBanAdd', 'ghost');
  assert.deepStrictEqual(bans(s), ['ban:ghost']);
  const t = setup((c) => { c.modules.memberBan.action = 'timeout'; });
  for (let i = 0; i < 3; i++) await t.audit('MemberBanAdd', 'ghost');
  assert.strictEqual(t.calls.length, 0);
  assert.match(t.logs[0].title, /تعذر تنفيذ/);
});

test('وضع المراقبة: يسجل فقط بدون أي عقوبة', async () => {
  const s = setup(null, { enforce: false });
  for (let i = 0; i < 3; i++) await s.audit('ChannelDelete', 'evil');
  assert.strictEqual(s.calls.length, 0);
  assert.match(s.logs[0].title, /مراقبة/);
  assert.ok(s.logs[0].fields.some(([k, v]) => k === 'الإجراء' && /كان سيُنفذ/.test(v)));
  assert.strictEqual(s.store.incidents('g')[0].monitor, 1);
});

test('النظام المتوقف أو الحماية المعطلة لا تفعل شيئًا', async () => {
  const off = setup((c) => { c.enabled = false; });
  for (let i = 0; i < 5; i++) await off.audit('ChannelDelete', 'evil');
  assert.strictEqual(off.calls.length, 0);
  const one = setup((c) => { c.modules.channelDelete.enabled = false; });
  for (let i = 0; i < 5; i++) await one.audit('ChannelDelete', 'evil');
  for (let i = 0; i < 3; i++) await one.audit('RoleDelete', 'evil');
  assert.deepStrictEqual(bans(one), ['ban:evil']);
});

test('نفس مدخل Audit Log يُحسب مرة واحدة فقط', async () => {
  const s = setup();
  const e = s.entry('ChannelDelete', 'evil');
  for (let i = 0; i < 5; i++) await s.engine.onAudit(e, s.guild);
  assert.strictEqual(bans(s).length, 0);
});

test('إنشاء رتب ورومات وطرد وحظر وصلاحيات: كل واحدة تعمل بحدها', async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) await s.audit('ChannelCreate', 'evil');
  assert.strictEqual(bans(s).length, 1);
  const r = setup();
  for (let i = 0; i < 4; i++) await r.audit('RoleCreate', 'evil');
  assert.strictEqual(bans(r).length, 0);
  await r.audit('RoleCreate', 'evil');
  assert.strictEqual(bans(r).length, 1);
  const k = setup();
  for (let i = 0; i < 3; i++) await k.audit('MemberKick', 'evil');
  assert.strictEqual(bans(k).length, 1);
  const p = setup();
  for (let i = 0; i < 5; i++) await p.audit(i % 2 ? 'ChannelOverwriteUpdate' : 'RoleUpdate', 'evil', i % 2 ? {} : { changes: [{ key: 'permissions', old: '0', new: String(P.SendMessages) }] });
  assert.deepStrictEqual(p.calls, ['strip:evil:admin']); // الصلاحيات: إزالة الرتب الإدارية فقط، والرتبة العادية باقية
  assert.ok(p.members.get('evil').roles.cache.has('low'));
});

test('Prune: عدد المطرودين يُحسب بوزنه', async () => {
  const s = setup();
  await s.audit('MemberPrune', 'evil', { extra: { removed: 50 } });
  assert.strictEqual(bans(s).length, 1);
});

test('تغييرات إدارية غير مصرح بها: تُعاقب غير المصرح لهم فقط', async () => {
  const grant = (target) => ({ changes: [{ key: '$add', new: [{ id: target, name: target }] }] });
  const s = setup();
  await s.audit('MemberRoleUpdate', 'owner', grant('admin'));
  await s.audit('MemberRoleUpdate', 'evil', grant('low')); // رتبة عادية، لا مشكلة
  assert.strictEqual(s.calls.length, 0);
  await s.audit('MemberRoleUpdate', 'evil', grant('admin'));
  assert.deepStrictEqual(s.calls, ['strip:evil:admin']);
  const t = setup((c) => { c.trusted.push({ kind: 'user', id: 'evil', module: 'adminChanges' }); });
  await t.audit('BotAdd', 'evil');
  await t.audit('RoleUpdate', 'evil', { changes: [{ key: 'permissions', old: '0', new: String(P.Administrator) }] });
  assert.strictEqual(t.calls.length, 0);
  const b = setup((c) => { c.modules.adminChanges.action = 'ban'; });
  await b.audit('BotAdd', 'evil');
  assert.deepStrictEqual(bans(b), ['ban:evil']);
});

// ───────────── العقوبات والتحقق من الصلاحيات ─────────────
test('Timeout: ينجح على عادي، ويُرفض على Administrator بدون أي طلب', async () => {
  const s = setup((c) => { c.modules.roleDelete.action = 'timeout'; c.modules.roleDelete.timeout = 120_000; });
  s.member('plain', ['low']);
  for (let i = 0; i < 3; i++) await s.audit('RoleDelete', 'plain');
  assert.deepStrictEqual(s.calls, ['timeout:plain:120000']);
  for (let i = 0; i < 3; i++) await s.audit('RoleDelete', 'evil'); // evil لديه Administrator
  assert.ok(!s.calls.some((c) => c.startsWith('timeout:evil')));
  assert.match(s.logs.at(-1).fields.find(([k]) => k === 'النتيجة')[1], /Administrator/);
  assert.strictEqual(s.store.incidents('g')[0].ok, 0);
});

test('الهرمية: لا محاولة على من رتبته أعلى من البوت أو مساوية', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) await s.audit('ChannelDelete', 'boss'); // رتبة high فوق البوت
  assert.strictEqual(s.calls.length, 0);
  assert.match(s.logs.at(-1).fields.find(([k]) => k === 'النتيجة')[1], /أعلى/);
});

test('نقص صلاحية البوت يُسجل كفشل واضح دون تنفيذ', async () => {
  const s = setup();
  s.missing.add(P.BanMembers);
  for (let i = 0; i < 3; i++) await s.audit('ChannelDelete', 'evil');
  assert.strictEqual(s.calls.length, 0);
  assert.match(s.logs.at(-1).fields.find(([k]) => k === 'النتيجة')[1], /Ban Members/);
});

test('إزالة الرتب الإدارية: تُبقي العادية وتتجاوز التابعة لبوت وتبلغ عنها', async () => {
  const s = setup((c) => { c.modules.roleDelete.action = 'strip'; });
  s.member('x', ['low', 'admin', 'botrole', 'mod']);
  for (let i = 0; i < 3; i++) await s.audit('RoleDelete', 'x');
  assert.deepStrictEqual(s.calls, ['strip:x:admin,mod']);
  const msg = s.logs.at(-1).fields.find(([k]) => k === 'النتيجة')[1];
  assert.match(msg, /botrole/);
  assert.ok(s.members.get('x').roles.cache.has('low'));
  // لو كل رتبه الإدارية غير قابلة للإزالة: فشل صريح
  const t = setup((c) => { c.modules.roleDelete.action = 'strip'; });
  t.member('y', ['botrole']);
  for (let i = 0; i < 3; i++) await t.audit('RoleDelete', 'y');
  assert.strictEqual(t.calls.length, 0);
  assert.strictEqual(t.store.incidents('g')[0].ok, 0);
});

test('تحذير: رسالة خاصة، ونجاح حتى لو الخاص مغلق', async () => {
  const s = setup((c) => { c.modules.channelCreate.action = 'warn'; });
  s.member('closed', ['low'], { dmFails: true });
  for (let i = 0; i < 5; i++) await s.audit('ChannelCreate', 'user');
  assert.deepStrictEqual(s.calls, ['dm:user']);
  for (let i = 0; i < 5; i++) await s.audit('ChannelCreate', 'closed');
  assert.strictEqual(s.store.incidents('g')[0].ok, 1);
  assert.match(s.logs.at(-1).fields.find(([k]) => k === 'النتيجة')[1], /تعذر/);
});

test('بوت آخر يُراقب مثل أي عضو، والمستثنى يُتجاهل', async () => {
  const s = setup();
  for (let i = 0; i < 3; i++) await s.audit('ChannelDelete', 'botty');
  assert.deepStrictEqual(bans(s), ['ban:botty']);
  assert.ok(s.logs[0].fields.some(([, v]) => /بوت/.test(String(v))));
});

// ───────────── Anti-Spam ─────────────
test('سبام: تجاوز المعدل يحذف الرسائل ويعاقب', async () => {
  const s = setup();
  for (let i = 0; i < 5; i++) await s.engine.onMessage(s.msg('user', `hi ${i}`));
  assert.strictEqual(s.calls.length, 0);
  await s.engine.onMessage(s.msg('user', 'hi 6'));
  assert.strictEqual(s.deleted.length, 6);
  assert.deepStrictEqual(s.calls, ['timeout:user:600000']);
  // استمرار السبام أثناء فترة الهدوء: حذف فقط بدون عقوبة ثانية
  await s.engine.onMessage(s.msg('user', 'again'));
  assert.strictEqual(s.deleted.length, 7);
  assert.strictEqual(s.calls.length, 1);
});

test('سبام: الرسائل البطيئة والبوتات والمالك والمستثنون لا يُعاقبون', async () => {
  const s = setup((c) => { c.trusted.push({ kind: 'role', id: 'trust', module: 'spam' }, { kind: 'channel', id: 'c2', module: 'all' }); });
  for (let i = 0; i < 10; i++) { await s.engine.onMessage(s.msg('user', `m${i}`)); s.advance(2 * SECOND); }
  for (let i = 0; i < 10; i++) await s.engine.onMessage(s.msg('owner', 'x'));
  for (let i = 0; i < 10; i++) await s.engine.onMessage(s.msg('botty', 'x', { author: { id: 'botty', bot: true } }));
  for (let i = 0; i < 10; i++) await s.engine.onMessage(s.msg('helper', 'x'));
  for (let i = 0; i < 10; i++) await s.engine.onMessage(s.msg('user', 'x', { channelId: 'c2', channel: s.channels.get('c2') }));
  for (let i = 0; i < 10; i++) await s.engine.onMessage(s.msg('user', 'x', { webhookId: 'w' }));
  assert.strictEqual(s.calls.length, 0);
});

test('سبام المنشن: رسالة واحدة بمنشن كثير تكفي', async () => {
  const s = setup();
  const users = new Map(Array.from({ length: 7 }, (_, i) => [`u${i}`, {}]));
  await s.engine.onMessage(s.msg('user', 'يا جماعة', { mentions: { users, roles: new Map(), everyone: false } }));
  assert.deepStrictEqual(s.calls, ['timeout:user:600000']);
  assert.strictEqual(s.deleted.length, 1);
  const off = setup((c) => { c.spam.mentions = 0; });
  await off.engine.onMessage(off.msg('user', 'x', { mentions: { users, roles: new Map(), everyone: false } }));
  assert.strictEqual(off.calls.length, 0);
});

test('سبام في وضع المراقبة: لا حذف ولا عقوبة', async () => {
  const s = setup(null, { enforce: false });
  for (let i = 0; i < 8; i++) await s.engine.onMessage(s.msg('user', `x${i}`));
  assert.strictEqual(s.calls.length, 0);
  assert.strictEqual(s.deleted.length, 0);
  assert.match(s.logs[0].title, /مراقبة/);
  assert.strictEqual(s.logs.length, 1);
});

// ───────────── Anti-Link ─────────────
test('روابط: تُحذف مع تحذير، والنطاقات المسموحة تمر', async () => {
  const s = setup((c) => { c.link.domains.push('youtube.com'); });
  await s.engine.onMessage(s.msg('user', 'شوف https://www.youtube.com/watch?v=1 و https://m.youtube.com/x'));
  assert.strictEqual(s.deleted.length, 0);
  await s.engine.onMessage(s.msg('user', 'اضغط http://evil.example/login'));
  assert.deepStrictEqual(s.deleted.length, 1);
  assert.deepStrictEqual(s.calls, ['dm:user']);
  assert.ok(s.notices.some((n) => /ممنوع نشر الروابط/.test(n.content)));
  assert.match(s.logs[0].fields.find(([k]) => k === 'تفاصيل')[1], /evil\.example/);
  const off = setup((c) => { c.link.links = false; });
  await off.engine.onMessage(off.msg('user', 'https://anything.com'));
  assert.strictEqual(off.deleted.length, 0);
});

test('دعوات: دعوة السيرفر نفسه مسموحة والخارجية ممنوعة وحسب السياسة', async () => {
  const s = setup();
  s.invites.mine = { guild: { id: 'g' } };
  s.invites.other = { guild: { id: 'other' } };
  await s.engine.onMessage(s.msg('user', 'discord.gg/mine'));
  assert.strictEqual(s.deleted.length, 0);
  await s.engine.onMessage(s.msg('user', 'تعالوا discord.gg/other'));
  assert.strictEqual(s.deleted.length, 1);
  s.advance(61 * SECOND);
  await s.engine.onMessage(s.msg('user', 'd i s c o r d . gg/zzz'.replace(/ /g, '')));
  assert.strictEqual(s.deleted.length, 2); // دعوة غير صالحة = خارجية
  s.advance(61 * SECOND);
  await s.engine.onMessage(s.msg('user', 'https://discord.com/invite/other'));
  assert.strictEqual(s.deleted.length, 3);
  s.guild.vanityURLCode = 'pmc';
  s.advance(61 * SECOND);
  await s.engine.onMessage(s.msg('user', 'discord.gg/pmc'));
  assert.strictEqual(s.deleted.length, 3);
  s.setConfig((c) => { c.link.invites = 'block_all'; });
  await s.engine.onMessage(s.msg('user', 'discord.gg/mine'));
  assert.strictEqual(s.deleted.length, 4);
  s.setConfig((c) => { c.link.invites = 'allow_all'; });
  await s.engine.onMessage(s.msg('user', 'discord.gg/other'));
  assert.strictEqual(s.deleted.length, 4);
});

test('روابط: المالك والمستثنون والمراقبة، وتعديل الرسالة لإضافة رابط', async () => {
  const s = setup((c) => { c.trusted.push({ kind: 'user', id: 'mod1', module: 'link' }, { kind: 'channel', id: 'c2', module: 'link' }); });
  await s.engine.onMessage(s.msg('owner', 'https://x.com'));
  await s.engine.onMessage(s.msg('mod1', 'https://x.com'));
  await s.engine.onMessage(s.msg('user', 'https://x.com', { channelId: 'c2', channel: s.channels.get('c2') }));
  assert.strictEqual(s.deleted.length, 0);
  const before = s.msg('user', 'hello');
  const after = { ...before, content: 'hello https://bad.com' };
  await s.engine.onMessageUpdate(before, after);
  assert.strictEqual(s.deleted.length, 1);
  await s.engine.onMessageUpdate(after, { ...after }); // نفس المحتوى (معاينة رابط) لا يُعالج
  assert.strictEqual(s.deleted.length, 1);
  const m = setup(null, { enforce: false });
  await m.engine.onMessage(m.msg('user', 'https://bad.com'));
  assert.strictEqual(m.deleted.length, 0);
  assert.strictEqual(m.calls.length, 0);
  assert.match(m.logs[0].title, /مراقبة/);
});

test('كشف الروابط والنطاقات', () => {
  assert.deepStrictEqual(findLinks('a https://www.Foo.com/x b www.bar.org').hosts, ['foo.com', 'bar.org']);
  assert.deepStrictEqual(findLinks('discord.gg/abc dsc.gg/xyz').codes, ['abc', 'xyz']);
  assert.deepStrictEqual(findLinks('discord.gg/abc').hosts, []);
  assert.deepStrictEqual(findLinks('disc\u200bord.gg/abc'.replace('\u200b', '')).codes, ['abc']);
  assert.deepStrictEqual(findLinks('file.js و hello.world').hosts, []);
  assert.strictEqual(cleanDomain('https://www.YouTube.com/watch'), 'youtube.com');
  assert.strictEqual(cleanDomain('not a domain'), null);
});

// ───────────── أوامر الإعداد ─────────────
function commandWorld() {
  const w = world();
  const store = createStore(':memory:');
  const logs = [];
  const log = async (_, type, title, fields) => { logs.push({ type, title, fields }); return true; };
  const logsStore = { get: () => ({ enabled: true, types: { moderation: { enabled: true } } }) };
  const { onInteraction } = createHandlers(store, { log, logsStore });
  const run = async (line, o = {}, by = 'owner') => {
    const [name, a, b] = line.split(' ');
    const top = command.options.find((x) => x.name === a);
    const group = top.kind === 'SubcommandGroup';
    const spec = group ? top.options.find((x) => x.name === b) : top;
    for (const k of Object.keys(o)) assert.ok(spec.options.some((x) => x.name === k), `${line}: ${k}`);
    for (const x of spec.options.filter((y) => y.required)) assert.ok(x.name in o, `${line}: ناقص ${x.name}`);
    const get = (k) => o[k] ?? null;
    let out;
    await onInteraction({
      isChatInputCommand: () => true, commandName: name, inGuild: () => true, guild: w.guild, guildId: 'g',
      user: { id: by }, member: w.members.get(by),
      memberPermissions: { has: () => w.members.get(by)?.permissions.has(P.Administrator) ?? false },
      options: {
        getSubcommandGroup: () => (group ? a : null), getSubcommand: () => (group ? b : a),
        getString: get, getInteger: get, getBoolean: get,
        getUser: (k) => (o[k] ? { id: o[k] } : null), getRole: (k) => (o[k] ? w.roles.get(o[k]) ?? { id: o[k] } : null),
        getChannel: (k) => (o[k] ? { id: o[k] } : null),
      },
      deferReply: async () => {}, editReply: async (p) => { out = p.content; },
    });
    return out;
  };
  return { w, store, run, logs };
}

test('الأوامر: التعديل للمالك فقط، والعرض لأصحاب Administrator', async () => {
  const c = commandWorld();
  assert.match(await c.run('antinuke enable', {}, 'evil'), /مالك السيرفر فقط/); // evil أدمن لكنه ليس المالك
  assert.match(await c.run('antinuke toggle', { protection: 'spam', enabled: false }, 'evil'), /مالك السيرفر فقط/);
  assert.match(await c.run('antinuke status', {}, 'evil'), /نظام الحماية/);
  assert.match(await c.run('antinuke status', {}, 'user'), /Administrator/);
  assert.match(await c.run('antinuke exempt list', {}, 'evil'), /لا يوجد مستثنون/);
  assert.match(await c.run('antinuke exempt add', { user: 'user' }, 'evil'), /مالك السيرفر فقط/);
  assert.strictEqual(c.store.get('g').enabled, false);
});

test('الأوامر: تشغيل وإيقاف ووضع ثم عرض الحالة', async () => {
  const c = commandWorld();
  assert.match(await c.run('antinuke enable'), /مراقبة فقط/);
  assert.strictEqual(c.store.get('g').enabled, true);
  assert.match(await c.run('antinuke mode', { mode: 'enforce' }), /وضع التنفيذ/);
  assert.strictEqual(c.store.get('g').monitorOnly, false);
  assert.match(await c.run('antinuke mode', { mode: 'monitor' }), /المراقبة/);
  assert.match(await c.run('antinuke toggle', { protection: 'roleDelete', enabled: false }), /عُطّلت/);
  const status = await c.run('antinuke status');
  assert.match(status, /⏸️ حذف الرتب/);
  assert.match(status, /✅ حذف الرومات — 3 خلال 10ث/);
  assert.match(await c.run('antinuke disable'), /متوقف/);
  assert.strictEqual(c.store.get('g').enabled, false);
});

test('الأوامر: الحد والعقوبة والمدة', async () => {
  const c = commandWorld();
  assert.match(await c.run('antinuke limit', { protection: 'memberBan', count: 5, window: 30 }), /5 عمليات خلال 30/);
  assert.deepStrictEqual([c.store.get('g').modules.memberBan.limit, c.store.get('g').modules.memberBan.window], [5, 30]);
  await c.run('antinuke limit', { protection: 'memberBan', count: 4 }); // النافذة تبقى
  assert.strictEqual(c.store.get('g').modules.memberBan.window, 30);
  assert.match(await c.run('antinuke action', { protection: 'spam', action: 'timeout', duration: '1h' }), /Timeout 1 ساعة/);
  assert.strictEqual(c.store.get('g').modules.spam.timeout, 3_600_000);
  assert.match(await c.run('antinuke action', { protection: 'spam', action: 'ban', duration: '1h' }), /Timeout فقط/);
  assert.match(await c.run('antinuke action', { protection: 'spam', action: 'timeout', duration: 'abc' }), /صيغة المدة/);
  assert.match(await c.run('antinuke action', { protection: 'spam', action: 'timeout', duration: '90d' }), /أقصى مدة/);
  assert.match(await c.run('antinuke action', { protection: 'channelDelete', action: 'timeout' }), /Administrator/);
  assert.match(await c.run('antinuke action', { protection: 'channelDelete', action: 'strip' }), /إزالة الرتب/);
  assert.strictEqual(c.store.get('g').modules.channelDelete.action, 'strip');
});

test('الأوامر: إدارة الاستثناءات وقيودها', async () => {
  const c = commandWorld();
  assert.match(await c.run('antinuke exempt add', { user: 'user' }), /أُضيف/);
  assert.match(await c.run('antinuke exempt add', { user: 'user' }), /موجود بالفعل/);
  assert.match(await c.run('antinuke exempt add', { role: 'trust', protection: 'spam' }), /أُضيف/);
  assert.match(await c.run('antinuke exempt add', { channel: 'c1', protection: 'link' }), /أُضيف/);
  assert.match(await c.run('antinuke exempt add', { channel: 'c1', protection: 'channelDelete' }), /السبام والروابط فقط/);
  assert.match(await c.run('antinuke exempt add', {}), /اختر واحدًا/);
  assert.match(await c.run('antinuke exempt add', { user: 'a', role: 'trust' }), /اختر واحدًا/);
  assert.match(await c.run('antinuke exempt add', { role: 'g' }), /everyone/);
  assert.match(await c.run('antinuke exempt add', { user: 'botuser' }), /البوت نفسه/);
  assert.strictEqual(c.store.get('g').trusted.length, 3);
  assert.match(await c.run('antinuke exempt list'), /<@user> — كل الحمايات[\s\S]*<@&trust> — السبام[\s\S]*<#c1> — الروابط/);
  assert.match(await c.run('antinuke exempt remove', { user: 'user' }), /أُزيل/);
  assert.match(await c.run('antinuke exempt remove', { user: 'user' }), /لا يوجد استثناء/);
  assert.strictEqual(c.store.get('g').trusted.length, 2);
  for (let i = 0; i < 60; i++) await c.run('antinuke exempt add', { user: `x${i}` });
  assert.strictEqual(c.store.get('g').trusted.length, 50);
});

test('الأوامر: الروابط والنطاقات والمنشن', async () => {
  const c = commandWorld();
  assert.match(await c.run('antinuke domain', { action: 'add', domain: 'https://www.YouTube.com/x' }), /youtube\.com/);
  assert.match(await c.run('antinuke domain', { action: 'add', domain: 'youtube.com' }), /مضاف بالفعل/);
  assert.match(await c.run('antinuke domain', { action: 'add', domain: 'nope' }), /نطاقًا صحيحًا/);
  assert.match(await c.run('antinuke domain', { action: 'list' }, 'evil'), /youtube\.com/);
  assert.match(await c.run('antinuke domain', { action: 'remove', domain: 'youtube.com' }), /أُزيل/);
  assert.match(await c.run('antinuke domain', { action: 'remove', domain: 'youtube.com' }), /غير موجود/);
  assert.match(await c.run('antinuke domain', { action: 'add', domain: 'a.com' }, 'evil'), /مالك السيرفر فقط/);
  assert.match(await c.run('antinuke link', {}), /خيارًا واحدًا/);
  assert.match(await c.run('antinuke link', { links: false, invites: 'block_all' }), /مسموحة[\s\S]*منع كل الدعوات/);
  assert.deepStrictEqual([c.store.get('g').link.links, c.store.get('g').link.invites], [false, 'block_all']);
  assert.match(await c.run('antinuke spam', { mentions: 10 }), /10/);
  assert.match(await c.run('antinuke spam', { mentions: 0 }), /معطلة/);
});

test('الأوامر: كل تغيير يُسجل في نظام اللوجات، والتجربة والسجل', async () => {
  const c = commandWorld();
  await c.run('antinuke enable');
  await c.run('antinuke limit', { protection: 'spam', count: 8 });
  await c.run('antinuke exempt add', { user: 'user' });
  assert.strictEqual(c.logs.filter((l) => l.type === 'server').length, 3);
  assert.ok(c.logs.every((l) => /🛡️/.test(l.title)));
  assert.match(await c.run('antinuke test'), /✅ أُرسل لوج/);
  assert.strictEqual(c.logs.at(-1).type, 'moderation');
  assert.match(await c.run('antinuke history'), /لا توجد حوادث/);
  c.store.addIncident({ guildId: 'g', module: 'channelDelete', userId: 'evil', action: 'ban', at: 5000 });
  c.store.addIncident({ guildId: 'g', module: 'spam', userId: 'user', action: 'timeout', ok: false, error: 'x', at: 6000 });
  const all = await c.run('antinuke history');
  assert.match(all, /حذف الرومات[\s\S]*<@evil>/);
  assert.match(all, /❌/);
  assert.doesNotMatch(await c.run('antinuke history', { member: 'evil' }), /السبام/);
});

test('الجاهزية: تنبيه لنقص الصلاحيات وتعطل اللوجات', async () => {
  const c = commandWorld();
  c.w.missing.add(P.ViewAuditLog); c.w.missing.add(P.BanMembers);
  const status = await c.run('antinuke status');
  assert.match(status, /View Audit Log/);
  assert.match(status, /Ban Members/);
  const off = createHandlers(createStore(':memory:'), { log: async () => true, logsStore: { get: () => ({ enabled: false, types: {} }) } });
  assert.match(off.status(c.w.guild), /نظام اللوجات متوقف/);
});

// ───────────── الربط بالبوت ─────────────
test('setupAntiNuke يسجل الأحداث المطلوبة والأمر', async () => {
  const handlers = {};
  const client = {
    once: (e, f) => { handlers[e] = f; }, on: (e, f) => { handlers[e] = f; },
    guilds: { cache: new Map() },
  };
  const registered = [];
  setupAntiNuke(client, createStore(':memory:'), { get: () => ({}) }, async () => true);
  for (const e of ['ClientReady', 'GuildCreate', 'InteractionCreate', 'GuildAuditLogEntryCreate', 'MessageCreate', 'MessageUpdate']) {
    assert.strictEqual(typeof handlers[e], 'function', e);
  }
  await handlers.GuildCreate({ commands: { create: async (c) => registered.push(c.name) } });
  assert.deepStrictEqual(registered, ['antinuke']);
  // خطأ داخل أي معالج لا يرمي للخارج
  await assert.doesNotReject(async () => handlers.GuildAuditLogEntryCreate(null, null));
  await assert.doesNotReject(async () => handlers.MessageCreate({ guild: { id: 'g', get ownerId() { throw new Error('boom'); } }, author: { id: 'u' } }));
});
