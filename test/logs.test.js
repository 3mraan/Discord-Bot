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
const same = new Proxy({}, { get: (_, k) => k });
class PermissionsBitField {
  constructor(v) { this.v = v; }
  toArray() { return [...bits].filter(([, b]) => this.v & b).map(([k]) => k); }
}
const stub = {
  SlashCommandBuilder: function () { return chain(); }, PermissionFlagsBits: P, PermissionsBitField,
  AuditLogEvent: same, Events: same, InteractionContextType: {}, MessageFlags: { Ephemeral: 64 },
  ChannelType: { GuildText: 0, GuildCategory: 4 }, OverwriteType: { Role: 0, Member: 1 },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'discord.js' ? stub : load.call(this, request, ...rest);
};

const { createStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');
const { createAudit } = require('../logs/audit');
const { createEvents } = require('../logs/events');
const { createHandlers, setupLogging, EVENT_KEYS } = require('../logs');
const { TYPES } = require('../logs/types');

function world() {
  const channels = new Map();
  let next = 0;
  const everyone = { id: 'g1' };
  const me = { id: 'bot', missing: new Set(), permissions: { has: (p) => ![p].flat().some((x) => me.missing.has(x)) } };
  const make = (o) => {
    const ch = {
      id: `c${++next}`, ...o, sent: [], overwrites: o.permissionOverwrites ?? [],
      permissionsFor: (t) => ({ has: () => t !== everyone || !ch.overwrites.some((x) => x.id === 'g1' && x.deny?.includes(P.ViewChannel)) }),
      send: async (m) => ch.sent.push(m),
    };
    ch.permissionOverwrites = { set: async (v) => { ch.overwrites = v; } };
    channels.set(ch.id, ch);
    return ch;
  };
  const guild = {
    id: 'g1', ownerId: 'owner', memberCount: 5, members: { me, cache: new Map() },
    roles: { cache: new Map([['g1', everyone], ['staff', { id: 'staff' }]]) },
    channels: { create: async (o) => make(o), fetch: async (id) => channels.get(id) ?? Promise.reject(new Error('Unknown Channel')) },
  };
  return { guild, channels, make, me };
}

async function setup() {
  const w = world();
  const store = createStore(':memory:');
  const log = createLogger(store);
  const audit = createAudit({ delay: 0 });
  const events = createEvents(store, log, audit);
  const { onInteraction } = createHandlers(store, log);
  const run = async (sub, o = {}, admin = true) => {
    let out;
    await onInteraction({
      isChatInputCommand: () => true, commandName: 'logs', inGuild: () => true,
      memberPermissions: { has: () => admin }, guild: w.guild, guildId: 'g1', user: { id: 'owner' },
      options: {
        getSubcommand: () => sub, getString: (k) => o[k] ?? null, getBoolean: (k) => o[k] ?? null,
        getRole: (k) => o[k] ?? null, getUser: (k) => o[k] ?? null, getChannel: () => o.channel,
      },
      deferReply: async () => {}, editReply: async (p) => { out = p.content; },
    });
    return out;
  };
  const room = (type) => w.channels.get(store.get('g1').types[type].channelId);
  const titles = (type) => room(type).sent.map((m) => m.embeds[0].title);
  const clear = () => w.channels.forEach((c) => { c.sent.length = 0; });
  return { w, store, events, audit, run, room, titles, clear };
}
const client = { user: { id: 'bot' } };
const msg = (w, extra) => ({
  guild: w.guild, client, channelId: 'general', id: 'm1', partial: false, content: 'hello',
  author: { id: 'u1', tag: 'sara' }, attachments: new Map(), editedTimestamp: 1, url: 'u', ...extra,
});
const member = (w, roles = [], extra = {}) => ({
  guild: w.guild, id: 'u1', partial: false, user: { id: 'u1', tag: 'sara', createdTimestamp: 0 },
  nickname: null, avatar: null, communicationDisabledUntilTimestamp: null,
  roles: { cache: new Map(roles.map((r) => [r, 1])) }, ...extra,
});
const perms = (b) => ({ bitfield: b });

test('setup: كاتيجوري و9 رومات خاصة، ومن غير تكرار', async () => {
  const { w, store, run } = await setup();
  assert.match(await run('setup', { viewer_role: { id: 'staff' }, viewer_user: { id: 'u9' } }), /اتعمل: 10/);
  assert.strictEqual(w.channels.size, 10);
  for (const ch of w.channels.values()) {
    assert.ok(ch.overwrites.find((o) => o.id === 'g1').deny.includes(P.ViewChannel));
    assert.ok(ch.overwrites.some((o) => o.id === 'staff') && ch.overwrites.some((o) => o.id === 'u9'));
  }
  assert.match(await run('setup'), /اتعمل: 0/);
  assert.strictEqual(store.get('g1').enabled, true);
  assert.strictEqual(store.get('g2').enabled, false);
  await run('viewers', { action: 'remove', user: { id: 'u9' } });
  assert.ok(![...w.channels.values()].some((c) => c.overwrites.some((o) => o.id === 'u9')));
});

test('repair، صلاحيات مفتوحة، روم ناقص، ونقص صلاحيات', async () => {
  const { w, store, events, run, room } = await setup();
  w.me.missing.add(P.ManageChannels);
  assert.match(await run('setup'), /محتاج/);
  w.me.missing.clear();
  await run('setup');
  w.channels.delete(room('voice').id);
  assert.match(await run('status'), /ناقص/);
  await events.voiceStateUpdate({ channelId: null }, { guild: w.guild, channelId: 'v', id: 'u1' });
  assert.match(await run('repair'), /اتعمل: 1/);
  room('members').overwrites = [];
  await events.guildMemberAdd(member(w));
  assert.ok(room('members').overwrites.length, 'رجعت خاصة قبل الإرسال');
  room('members').send = async () => { throw new Error('Missing Access'); };
  await events.guildMemberAdd(member(w));
  const open = w.make({ name: 'open' });
  assert.match(await run('channel', { type: 'voice', channel: open }), /@everyone/);
  assert.match(await run('setup', {}, false), /Administrator/);
  assert.strictEqual(store.get('g1').types.voice.managed, true);
});

test('الرسائل: حذف وتعديل، ومن غير رسائل البوت', async () => {
  const { w, events, audit, run, room, titles } = await setup();
  await run('setup');
  await events.messageDelete(msg(w, { author: { id: 'bot' } }));
  await events.messageDelete(msg(w, { author: null, partial: true, channelId: room('voice').id }));
  await events.messageUpdate(msg(w), msg(w));
  assert.deepStrictEqual(titles('messages'), []);
  setImmediate(() => {});
  audit.record({ action: 'MessageDelete', targetId: 'u1', executorId: 'mod', extra: { channel: { id: 'general' } } }, w.guild);
  await events.messageDelete(msg(w));
  await events.messageUpdate(msg(w), msg(w, { content: 'x'.repeat(3000) }));
  await events.messageDelete(msg(w, { partial: true, author: null, content: null }));
  await events.messageDeleteBulk({ size: 7 }, { id: 'general', guild: w.guild });
  const [first, second] = room('messages').sent.map((m) => m.embeds[0]);
  assert.match(first.fields.find((f) => f.name === 'حذفها').value, /mod/);
  assert.ok(second.fields.every((f) => f.value.length <= 1024));
  assert.strictEqual(room('messages').sent.length, 4);
});

test('الأعضاء والعقوبات والأسماء والرتب', async () => {
  const { w, events, audit, run, titles, clear } = await setup();
  await run('setup');
  await events.guildMemberAdd(member(w));
  audit.record({ action: 'MemberKick', targetId: 'u1', executorId: 'mod' }, w.guild);
  await events.guildMemberRemove(member(w, ['staff']));
  await events.guildBanAdd({ guild: w.guild, user: { id: 'u1' } });
  await events.guildBanRemove({ guild: w.guild, user: { id: 'u1' } });
  assert.strictEqual(titles('members').length, 2);
  assert.strictEqual(titles('moderation').length, 3);
  clear();
  await events.guildMemberUpdate(member(w), member(w, ['staff'], { nickname: 'n', communicationDisabledUntilTimestamp: 9e12 }));
  assert.strictEqual(titles('permissions').length, 1);
  assert.strictEqual(titles('profiles').length, 1);
  assert.strictEqual(titles('moderation').length, 1);
  w.guild.members.cache.set('u1', 1);
  const u = (name) => ({ id: 'u1', username: name, globalName: 'g', avatar: 'a', partial: false, client: { guilds: { cache: new Map([['g1', w.guild]]) } } });
  await events.userUpdate(u('a'), u('b'));
  assert.strictEqual(titles('profiles').length, 2);
});

test('الرتب والرومات والصلاحيات والفويس والسيرفر', async () => {
  const { w, events, run, titles, clear, room } = await setup();
  await run('setup');
  const role = (name, b) => ({ guild: w.guild, id: 'r', name, permissions: perms(b) });
  await events.roleCreate(role('x', 0n));
  await events.roleUpdate(role('x', 0n), role('y', P.BanMembers));
  await events.roleDelete(role('y', 0n));
  assert.strictEqual(titles('roles').length, 3);
  assert.match(JSON.stringify(room('permissions').sent[0]), /BanMembers/);
  clear();
  const chan = (name, ow = []) => ({ guild: w.guild, id: 'x', name, permissionOverwrites: { cache: new Map(ow) } });
  await events.channelCreate(chan('a'));
  await events.channelUpdate(chan('a'), chan('b', [['staff', { type: 0, allow: perms(P.ViewChannel), deny: perms(0n) }]]));
  await events.channelDelete(chan('b'));
  assert.strictEqual(titles('channels').length, 3);
  assert.strictEqual(titles('permissions').length, 1);
  await events.channelDelete({ guild: w.guild, id: room('voice').id, name: 'v' });
  assert.match(titles('server')[0], /repair/);
  clear();
  const vs = (channelId) => ({ guild: w.guild, channelId, id: 'u1' });
  await events.voiceStateUpdate(vs(null), vs('a'));
  await events.voiceStateUpdate(vs('a'), vs('a'));
  await events.voiceStateUpdate(vs('a'), vs('b'));
  await events.voiceStateUpdate(vs('b'), vs(null));
  assert.strictEqual(titles('voice').length, 3);
  await events.guildUpdate({ ...w.guild, name: 'a' }, Object.assign(w.guild, { name: 'b' }));
  await events.emojiCreate({ guild: w.guild, id: 'e', name: 'e' });
  await events.emojiDelete({ guild: w.guild, id: 'e', name: 'e' });
  assert.strictEqual(titles('server').length, 3);
});

test('toggle و disable و channel و test', async () => {
  const { w, events, run, titles, room, clear } = await setup();
  await run('setup');
  await run('toggle', { type: 'members', enabled: false });
  await events.guildMemberAdd(member(w));
  assert.strictEqual(titles('members').length, 0);
  await run('disable');
  await events.guildBanAdd({ guild: w.guild, user: { id: 'u' } });
  assert.strictEqual(titles('moderation').length, 0);
  await run('enable');
  assert.strictEqual((await run('test')).split('\n').length, Object.keys(TYPES).length - 1);
  clear();
  const custom = w.make({ permissionOverwrites: [{ id: 'g1', deny: [P.ViewChannel] }] });
  await run('channel', { type: 'voice', channel: custom });
  assert.strictEqual(room('voice'), custom);
});

test('كل الأحداث مربوطة', () => {
  const bound = [];
  setupLogging({ on: (e) => bound.push(e), once: () => {} }, createStore(':memory:'));
  for (const key of Object.values(EVENT_KEYS)) assert.ok(bound.includes(key), key);
  assert.ok(!bound.includes(undefined));
});
