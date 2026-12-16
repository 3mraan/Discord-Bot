const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const sharp = require('sharp');

// بديل بسيط لـ discord.js: بنختبر منطقنا من غير اتصال بديسكورد
const chain = () => new Proxy(function () {}, {
  get: (_, p) => (p === 'toJSON' ? () => ({ name: 'leave' }) : (...args) => {
    for (const a of args) if (typeof a === 'function') a(chain());
    return chain();
  }),
});
const stub = {
  SlashCommandBuilder: function () { return chain(); },
  AttachmentBuilder: class { constructor(data, o) { this.data = data; this.name = o.name; } },
  Events: {}, ChannelType: {}, InteractionContextType: {}, MessageFlags: { Ephemeral: 64 },
  PermissionFlagsBits: { ViewChannel: 1n, SendMessages: 2n, AttachFiles: 4n, ManageGuild: 8n },
};
const load = Module._load;
Module._load = function (request, ...rest) {
  return request === 'discord.js' ? stub : load.call(this, request, ...rest);
};

const { createStore } = require('../leave/store');
const { createHandlers, formatMessage } = require('../leave');
const { createLeaveCard } = require('../leave/card');

const avatar = () => sharp({ create: { width: 256, height: 256, channels: 4, background: '#5865f2' } }).png().toBuffer();

function world({ allowed = true } = {}) {
  const sent = [];
  const channel = { id: 'c1', permissionsFor: () => ({ has: () => allowed }), send: async (p) => sent.push(p) };
  const guild = { id: 'g1', name: 'PMC', memberCount: 41, members: { me: {} }, channels: { fetch: async () => channel } };
  const member = { id: 'u1', displayName: 'Sara_*', guild, client: { user: { id: 'bot' } }, displayAvatarURL: () => 'x' };
  return { sent, channel, guild, member };
}

function interaction(w, sub, { manage = true, value } = {}) {
  const out = [];
  return {
    out, commandName: 'leave', guild: w.guild, guildId: w.guild.id, member: w.member,
    isChatInputCommand: () => true, inGuild: () => true,
    memberPermissions: { has: () => manage },
    options: { getSubcommand: () => sub, getChannel: () => w.channel, getString: () => value },
    reply: async (p) => out.push(p), deferReply: async () => {}, editReply: async (p) => out.push(p),
  };
}

test.beforeEach(async (t) => {
  const png = await avatar();
  t.mock.method(global, 'fetch', async () => new Response(png));
});

test('الإعدادات بتتحفظ بعد إعادة التشغيل ومستقلة لكل سيرفر', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'leave-')), 'a.db');
  let store = createStore(file);
  store.set('g1', { channelId: 'c1', enabled: true });
  store.set('g1', { message: "it's'; DROP TABLE x;--" });
  store.close();
  store = createStore(file);
  assert.deepStrictEqual(store.get('g1'), { channelId: 'c1', enabled: true, message: "it's'; DROP TABLE x;--" });
  assert.deepStrictEqual(store.get('g2'), { channelId: null, enabled: false, message: null });
});

test('المتغيرات بتتبدل', () => {
  const { member } = world();
  assert.strictEqual(formatMessage('{user} {username} {server} {count}', member), '<@u1> Sara\\_\\* PMC 41');
});

test('الأوامر ونظام المغادرة', async () => {
  const w = world();
  const store = createStore(':memory:');
  const { onInteraction, onMemberRemove } = createHandlers(store);
  const run = async (sub, o) => { const i = interaction(w, sub, o); await onInteraction(i); return i.out.at(-1); };

  assert.match((await run('enable')).content, /setchannel/);
  await run('setchannel');
  await onMemberRemove(w.member);
  assert.strictEqual(w.sent.length, 0, 'متوقف افتراضياً');
  await run('enable');
  await run('message', { value: 'باي {username}' });
  await onMemberRemove(w.member);
  assert.match(w.sent[0].content, /^باي /);
  assert.strictEqual(w.sent[0].files[0].name, 'leave.jpg');
  assert.deepStrictEqual(w.sent[0].allowedMentions.parse, []);
  assert.ok((await run('preview')).files);
  assert.strictEqual(w.sent.length, 1, 'المعاينة ما بتتبعتش في الروم');
  await run('test');
  assert.strictEqual(w.sent.length, 2);
  await run('message', { value: 'default' });
  assert.strictEqual(store.get('g1').message, null);
  assert.match((await run('status')).content, /c1/);
  await run('disable');
  await onMemberRemove(w.member);
  assert.strictEqual(w.sent.length, 2);
  assert.match((await run('enable', { manage: false })).content, /Manage Server/);
  assert.strictEqual(store.get('g1').enabled, false);
});

test('روم من غير صلاحيات', async () => {
  const w = world({ allowed: false });
  const store = createStore(':memory:');
  const { onInteraction, onMemberRemove } = createHandlers(store);
  await onInteraction(interaction(w, 'setchannel'));
  assert.strictEqual(store.get('g1').channelId, null);
  store.set('g1', { channelId: 'c1', enabled: true });
  await onMemberRemove(w.member);
  assert.strictEqual(w.sent.length, 0);
});

test('الصورة بأسماء مختلفة', async () => {
  for (const name of ['Ahmed', 'محمد العتيبي', '<b>&', '🔥🔥', 'W'.repeat(32), '   ']) {
    const card = await createLeaveCard({ avatar: await avatar(), name, memberCount: 1234567 });
    const meta = await sharp(card).metadata();
    assert.deepStrictEqual([meta.format, meta.width, meta.height], ['jpeg', 1600, 900]);
  }
});
