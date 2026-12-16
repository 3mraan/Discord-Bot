const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { PermissionFlagsBits: P } = require('discord.js');
const { createStore } = require('../giveaways/store');
const { command } = require('../giveaways/commands');
const { drawWinners, parseDuration } = require('../giveaways/draw');
const { createGiveawayHandlers } = require('../giveaways');

function temporaryStore(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'giveaways-test-'));
  const file = path.join(dir, 'giveaways.db');
  let store = createStore(file);
  t.after(() => { try { store.close(); } catch {} rmSync(dir, { recursive: true, force: true }); });
  return { file, get store() { return store; }, reopen() { store.close(); store = createStore(file); return store; } };
}

const data = (overrides = {}) => ({ channelId: 'channel-1', prize: 'جائزة اختبار', title: 'سحب', description: 'شارك', color: '#5865F2',
  durationMs: 60_000, winnerCount: 2, requiredRoleId: null, bonusRoles: [], createdBy: 'admin-1', ...overrides });
function activate(store, guildId = 'guild-1', override = {}, now = 1000) {
  const giveaway = store.createGiveaway(guildId, data(override), now);
  return store.activateGiveaway(guildId, giveaway.id, 'channel-1', `message-${giveaway.id}`);
}

function makeGuild() {
  const messages = new Map();
  const channel = {
    id: 'channel-1', isTextBased: () => true, permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async (id) => messages.get(id) || null },
    send: async (payload) => {
      const id = `message-${messages.size + 1}`;
      const message = { id, payload, edit: async (next) => { message.payload = next; return message; } };
      messages.set(id, message); return message;
    },
  };
  const membersById = new Map();
  const bot = { id: 'bot-1', permissions: { has: () => true } };
  const guild = { id: 'guild-1', ownerId: 'owner-1', members: { me: bot,
    fetch: async (id) => membersById.get(id) || null, fetchMe: async () => bot },
    channels: { fetch: async (id) => id === channel.id ? channel : null }, roles: { cache: { has: () => true } } };
  return { guild, channel, messages, addMember(id, roles = []) {
    const member = { id, roles: { cache: { has: (roleId) => roles.includes(roleId) } }, permissions: { has: () => false } };
    membersById.set(id, member); return member;
  } };
}

function buttonInteraction({ guild, channel, message, giveawayId, userId, roles = [] }) {
  const interaction = { customId: `giveaway:join:${giveawayId}`, guildId: guild.id, channelId: channel.id,
    guild, channel, message, user: { id: userId, bot: false }, member: { id: userId, roles: { cache: { has: (id) => roles.includes(id) } } },
    inGuild: () => true, isButton: () => true, isChatInputCommand: () => false,
    deferReply: async () => {}, editReply: async (payload) => { interaction.replyPayload = payload; return payload; } };
  return interaction;
}

test('تعريف /giveaway يحتوي جميع الأوامر، الصلاحيات وخيارات Embed والرتب', () => {
  const json = command.toJSON();
  assert.equal(json.name, 'giveaway');
  assert.deepEqual(json.options.map((option) => option.name), ['create', 'end', 'cancel', 'reroll', 'participants', 'exclude', 'active', 'history']);
  assert.equal(json.default_member_permissions, String(P.Administrator));
  assert.ok(json.options[0].options.length <= 25);
  assert.ok(json.options[0].options.some((option) => option.name === 'channel' && option.type === 7));
  assert.ok(json.options[0].options.some((option) => option.name === 'required_role' && option.type === 8));
  assert.ok(json.options[0].options.some((option) => option.name === 'bonus_role_4'));
});

test('تحليل المدة يقيّد الصيغة والمدة بين دقيقة و30 يومًا', () => {
  assert.equal(parseDuration('30m'), 1_800_000);
  assert.equal(parseDuration('6H'), 21_600_000);
  assert.equal(parseDuration('7d'), 604_800_000);
  assert.throws(() => parseDuration('0m'), /بين دقيقة واحدة و30 يومًا/);
  assert.throws(() => parseDuration('31d'), /بين دقيقة واحدة و30 يومًا/);
  assert.throws(() => parseDuration('later'), /صيغة المدة/);
});

test('المشاركات فريدة لكل سحب، منفصلة حسب السيرفر، وتستعيد مع الأوزان والاستبعادات من SQLite', (t) => {
  const temp = temporaryStore(t);
  const store = temp.store;
  const a = activate(store, 'guild-a', { bonusRoles: [{ roleId: 'vip', entries: 3 }] });
  const b = activate(store, 'guild-b');
  assert.deepEqual(store.recordJoin('guild-a', a.id, 'member-1', 4, ['vip'], 2000), { status: 'joined', count: 1 });
  assert.deepEqual(store.recordJoin('guild-a', a.id, 'member-1', 99, [], 2100), { status: 'duplicate', count: 1 });
  assert.equal(store.recordJoin('guild-b', b.id, 'member-1', 1, [], 2200).status, 'joined');
  const excluded = store.exclude('guild-a', a.id, 'member-1', 'admin-1', 'اختبار', 2300);
  assert.equal(excluded.wasParticipant, true);
  assert.equal(excluded.count, 0);
  assert.equal(store.recordJoin('guild-a', a.id, 'member-2', 1, [], 2400).status, 'joined');
  assert.equal(store.recordJoin('guild-a', a.id, 'member-1', 1, [], 2500).status, 'excluded');

  const reopened = temp.reopen();
  assert.equal(reopened.get('guild-a', a.id).status, 'active');
  assert.equal(reopened.participantCount(a.id), 1);
  assert.equal(reopened.listParticipants(a.id)[0].tickets, 4);
  assert.ok(reopened.listParticipants(a.id).some((row) => row.user_id === 'member-1' && row.excluded_at));
  assert.equal(reopened.get('guild-b', a.id), null);
  assert.ok(reopened.events(a.id).some((event) => event.action === 'joined'));
});

test('السحب الموزون لا يكرر الفائز، ويدعم اختيارًا عشوائيًا قابلًا للاختبار', () => {
  const calls = [];
  const winners = drawWinners([
    { user_id: 'a', tickets: 3 }, { user_id: 'b', tickets: 1 }, { user_id: 'c', tickets: 2 }, { user_id: 'a', tickets: 50 },
  ], 3, (max) => { calls.push(max); return 0; });
  assert.deepEqual(winners, ['a', 'b', 'c']);
  assert.deepEqual(calls, [6, 3, 2]);
  assert.deepEqual(drawWinners([{ user_id: 'only', tickets: 2 }], 5, () => 0), ['only']);
});

test('استعادة البوت تُنهي السحب المنتهي في قاعدة البيانات وتحدّث رسالة الزر', async (t) => {
  const store = temporaryStore(t).store;
  const { guild, channel } = makeGuild();
  const pending = store.createGiveaway(guild.id, data({ durationMs: 1000, winnerCount: 1 }), 1000);
  const message = await channel.send({});
  store.activateGiveaway(guild.id, pending.id, channel.id, message.id);
  const handlers = createGiveawayHandlers(store, { clock: () => 3000, randomInt: () => 0 });
  await handlers.recoverGuild(guild);
  assert.equal(store.get(guild.id, pending.id).status, 'ended');
  assert.deepEqual(JSON.parse(store.get(guild.id, pending.id).latest_winners_json), []);
  assert.equal(message.payload.components[0].components[0].data.disabled, true);
});

test('زر المشاركة يتحقق من الرتبة المطلوبة ويمنع التكرار مع تسجيل فرص الرتبة الإضافية', async (t) => {
  const store = temporaryStore(t).store;
  const { guild, channel, addMember } = makeGuild();
  const pending = store.createGiveaway(guild.id, data({ requiredRoleId: 'required', bonusRoles: [{ roleId: 'vip', entries: 2 }], winnerCount: 1 }), 1000);
  const message = await channel.send({});
  const giveaway = store.activateGiveaway(guild.id, pending.id, channel.id, message.id);
  addMember('user-1', ['required', 'vip']);
  const handlers = createGiveawayHandlers(store, { log: async () => true, clock: () => 2000 });

  const denied = buttonInteraction({ guild, channel, message, giveawayId: giveaway.id, userId: 'user-2', roles: ['vip'] });
  await handlers.onInteraction(denied);
  assert.match(denied.replyPayload.content, /تحتاج رتبة/);

  const first = buttonInteraction({ guild, channel, message, giveawayId: giveaway.id, userId: 'user-1', roles: ['required', 'vip'] });
  const second = buttonInteraction({ guild, channel, message, giveawayId: giveaway.id, userId: 'user-1', roles: ['required', 'vip'] });
  await Promise.all([handlers.onInteraction(first), handlers.onInteraction(second)]);
  assert.equal(store.participantCount(giveaway.id), 1);
  assert.equal(store.listParticipants(giveaway.id)[0].tickets, 3);
  assert.ok([first.replyPayload.content, second.replyPayload.content].some((text) => text.includes('❌')));
  assert.ok(store.events(giveaway.id).some((event) => event.action === 'joined'));
});

test('الإنهاء يحفظ الفائز، وإعادة السحب لا تعيد اختيار فائز سابق، والإلغاء متاح للنشط', (t) => {
  const store = temporaryStore(t).store;
  const first = activate(store, 'guild-1', { winnerCount: 1 });
  store.recordJoin('guild-1', first.id, 'one', 1, [], 1100);
  store.recordJoin('guild-1', first.id, 'two', 1, [], 1200);
  const finished = store.recordDraw('guild-1', first.id, ['one'], 'admin-1', 2000);
  assert.equal(finished.status, 'ended');
  assert.deepEqual(JSON.parse(finished.latest_winners_json), ['one']);
  const reroll = store.recordDraw('guild-1', first.id, ['two'], 'admin-1', 3000, { reroll: true });
  assert.deepEqual(JSON.parse(reroll.latest_winners_json), ['two']);
  assert.equal(store.listDraws(first.id).length, 2);

  const cancelled = activate(store, 'guild-1', {}, 5000);
  assert.equal(store.cancel('guild-1', cancelled.id, 'admin-1', 'للتجربة', 6000).status, 'cancelled');
  assert.equal(store.cancel('guild-1', cancelled.id, 'admin-1', '', 7000), null);
  assert.equal(store.listHistory('guild-1').some((row) => row.id === cancelled.id), true);
});


test('أمر الإنشاء ينشر Embed وزرًا بعد حفظ السحب ويتحقق من Administrator', async (t) => {
  const store = temporaryStore(t).store;
  const { guild, channel } = makeGuild();
  const handlers = createGiveawayHandlers(store, { log: async () => true, clock: () => 5000 });
  const strings = { prize: 'بطاقة هدية', duration: '2h', title: 'سحب أسبوعي', description: 'حظًا موفقًا', color: '#123456' };
  const integers = { winners: 2 };
  const options = { getSubcommand: () => 'create', getChannel: () => channel,
    getString: (name) => strings[name] ?? null, getInteger: (name) => integers[name] ?? null,
    getRole: () => null };
  const interaction = { guild, guildId: guild.id, user: { id: 'admin-1' }, options, commandName: 'giveaway',
    memberPermissions: { has: (permission) => permission === P.Administrator },
    inGuild: () => true, isButton: () => false, isChatInputCommand: () => true,
    deferReply: async () => {}, editReply: async (payload) => { interaction.replyPayload = payload; return payload; } };
  await handlers.onInteraction(interaction);
  const [giveaway] = store.listActive(guild.id);
  assert.ok(giveaway);
  assert.equal(giveaway.prize, 'بطاقة هدية');
  assert.equal(giveaway.ends_at, 7_205_000);
  assert.match(interaction.replyPayload.content, /بدأ السحب/);
  const message = await channel.messages.fetch(giveaway.message_id);
  assert.equal(message.payload.embeds[0].data.title, 'سحب أسبوعي');
  assert.equal(message.payload.embeds[0].data.color, 0x123456);
  assert.equal(message.payload.components[0].components[0].data.custom_id, `giveaway:join:${giveaway.id}`);
});
