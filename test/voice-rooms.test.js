const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { ChannelType, PermissionFlagsBits: P } = require('discord.js');
const { createStore } = require('../voice-rooms/store');
const { createVoiceHandlers } = require('../voice-rooms');
const { command } = require('../voice-rooms/commands');

function temporaryStore(t) {
  const store = createStore(':memory:');
  t.after(() => store.close());
  return store;
}
function member(guild, id, { bot = false, name = id, permissions = false } = {}) {
  const item = { id, user: { id, username: name, bot }, displayName: name,
    permissions: { has: (permission) => permissions && (permission === P.Administrator || Array.isArray(permission)) },
    roles: { cache: new Map(), highest: { comparePositionTo: () => -1 } }, voice: { channelId: null } };
  item.voice.setChannel = async (channel) => {
    const previousId = item.voice.channelId;
    if (previousId) guild.channels.cache.get(previousId)?.members.delete(item.id);
    item.voice.channelId = channel?.id || null;
    if (channel) channel.members.set(item.id, item);
  };
  item.voice.setMute = async (value) => { item.voice.serverMute = value; };
  return item;
}
function makeGuild() {
  const channels = new Map();
  let sequence = 10000000000000000n;
  const bot = { id: 'bot-10000000000000001', user: { id: 'bot-10000000000000001', username: 'bot', bot: true },
    permissions: { has: () => true }, roles: { highest: { comparePositionTo: () => 1 } } };
  const guild = { id: 'guild-voice', ownerId: 'owner-1', name: 'Voice test', maximumBitrate: 128000, channels: null, members: null };
  const cache = channels;
  guild.channels = {
    cache,
    fetch: async (id) => cache.get(id) || null,
    create: async (options) => {
      const channel = { id: String(sequence++), guild, type: options.type, name: options.name, topic: options.topic, createdTimestamp: Date.now(), parentId: options.parent || null,
        bitrate: options.bitrate, userLimit: options.userLimit, members: new Map(), deleted: false,
        overwriteData: new Map(),
        permissionOverwrites: {
          edit: async (id, values) => channel.overwriteData.set(id, values),
          delete: async (id) => channel.overwriteData.delete(id),
        },
        setName: async (name) => { channel.name = name; },
        setUserLimit: async (limit) => { channel.userLimit = limit; },
        setBitrate: async (value) => { channel.bitrate = value; },
        delete: async () => { channel.deleted = true; cache.delete(channel.id); },
      };
      cache.set(channel.id, channel);
      return channel;
    },
  };
  const members = new Map([[bot.id, bot]]);
  guild.members = { me: bot, cache: members,
    fetch: async (id) => members.get(id) || null,
    fetchMe: async () => bot,
  };
  guild.addMember = (id, opts) => { const result = member(guild, id, opts); members.set(id, result); return result; };
  guild.client = { users: { fetch: async () => null } };
  return guild;
}
function configuredStore(store, guildId, categoryId = 'category-1') {
  const config = store.ensureConfig(guildId);
  config.enabled = true; config.triggerChannelId = 'trigger-1'; config.categoryId = categoryId;
  store.saveConfig(guildId, config);
}
async function invokeRoom(handlers, guild, actor, sub, { user = null, strings = {}, rawMember = null, memberPermissions = null } = {}) {
  const interaction = {
    guild, guildId: guild.id, user: actor.user, member: rawMember || actor, memberPermissions, commandName: 'voice',
    isButton: () => false, isModalSubmit: () => false, isChatInputCommand: () => true, inGuild: () => true,
    options: { getSubcommandGroup: () => 'room', getSubcommand: () => sub,
      getUser: () => user, getString: (key) => strings[key] ?? null, getInteger: (key) => strings[key] ?? null },
    deferReply: async () => { interaction.deferred = true; },
    editReply: async (payload) => { interaction.response = payload; return payload; },
  };
  await handlers.onInteraction(interaction);
  return interaction.response;
}
async function invokeSetup(handlers, guild, owner, sub, { strings = {}, channels = {}, role = null } = {}) {
  const interaction = {
    guild, guildId: guild.id, user: owner.user, member: owner, commandName: 'voice',
    isButton: () => false, isModalSubmit: () => false, isChatInputCommand: () => true, inGuild: () => true,
    options: { getSubcommandGroup: () => 'setup', getSubcommand: () => sub,
      getString: (key) => strings[key] ?? null, getChannel: (key) => channels[key] ?? null, getRole: () => role },
    deferReply: async () => { interaction.deferred = true; },
    editReply: async (payload) => { interaction.response = payload; return payload; },
  };
  await handlers.onInteraction(interaction);
  return interaction.response;
}

test('تعريف /voice يضم مجموعات الإعداد والتحكم والإدارة ضمن حدود Discord', () => {
  const json = command.toJSON();
  assert.equal(json.name, 'voice');
  assert.deepEqual(json.options.map((group) => group.name), ['setup', 'room', 'system']);
  assert.ok(json.options.every((group) => group.options.length <= 25));
  const room = json.options.find((group) => group.name === 'room');
  assert.ok(['rename', 'limit', 'visibility', 'lock', 'allow', 'deny', 'transfer', 'mute', 'unmute', 'kick', 'bitrate', 'count', 'panel']
    .every((name) => room.options.some((sub) => sub.name === name)));
});

test('إعداد النظام يدعم Category تلقائية قابلة لإعادة الاستخدام وCategory موجودة والتخصيص والتشغيل', async (t) => {
  const store = temporaryStore(t); const guild = makeGuild(); const owner = guild.addMember('owner-1');
  const handlers = createVoiceHandlers(store, { log: async () => true });
  await invokeSetup(handlers, guild, owner, 'category', { strings: { mode: 'auto' } });
  const autoId = store.getConfig(guild.id).categoryId;
  await invokeSetup(handlers, guild, owner, 'category', { strings: { mode: 'auto' } });
  assert.equal(store.getConfig(guild.id).categoryId, autoId);
  assert.equal(guild.channels.cache.size, 1);
  const existing = await guild.channels.create({ name: 'selected', type: ChannelType.GuildCategory });
  await invokeSetup(handlers, guild, owner, 'category', { strings: { mode: 'existing' }, channels: { category: existing } });
  const trigger = await guild.channels.create({ name: 'join-to-create', type: ChannelType.GuildVoice });
  await invokeSetup(handlers, guild, owner, 'trigger', { channels: { channel: trigger } });
  await invokeSetup(handlers, guild, owner, 'default-name', { strings: { name: 'Private {user}' } });
  await invokeSetup(handlers, guild, owner, 'customize', { strings: { message: 'Hello {owner}', 'lock-label': 'Toggle lock' } });
  await invokeSetup(handlers, guild, owner, 'staff-role', { strings: { action: 'add' }, role: { id: 'voice-staff', name: 'Voice Staff' } });
  const result = await invokeSetup(handlers, guild, owner, 'enable');
  assert.equal(store.getConfig(guild.id).enabled, true);
  assert.equal(store.getConfig(guild.id).triggerChannelId, trigger.id);
  assert.equal(store.getConfig(guild.id).categoryId, existing.id);
  assert.equal(store.getConfig(guild.id).defaultName, 'Private {user}');
  assert.equal(store.getConfig(guild.id).panelMessage, 'Hello {owner}');
  assert.equal(store.getConfig(guild.id).buttonLabels.lock, 'Toggle lock');
  assert.deepEqual(store.getConfig(guild.id).staffRoles, ['voice-staff']);
  assert.match(result.content, /تم تشغيل النظام/);
});

test('إعدادات كل سيرفر وحالة الغرف تُحفظ مستقلّة بعد إعادة فتح قاعدة البيانات', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'voice-rooms-test-'));
  const file = path.join(dir, 'voice.db');
  let store = createStore(file);
  t.after(() => { try { store.close(); } catch {} rmSync(dir, { recursive: true, force: true }); });
  const a = store.ensureConfig('guild-a');
  a.enabled = true; a.triggerChannelId = 'trigger-a'; a.categoryId = 'category-a'; a.staffRoles = ['role-a'];
  store.saveConfig('guild-a', a);
  store.ensureConfig('guild-b');
  store.addRoom('guild-a', 'room-a', 'owner-a', { createdAt: 101, isPrivate: true, locked: true });
  store.close();
  store = createStore(file);
  assert.equal(store.getConfig('guild-a').enabled, true);
  assert.equal(store.getConfig('guild-b').triggerChannelId, null);
  assert.deepEqual(store.getConfig('guild-a').staffRoles, ['role-a']);
  assert.deepEqual(store.getRoom('guild-a', 'room-a'), { guild_id: 'guild-a', channel_id: 'room-a', owner_id: 'owner-a', created_at: 101, is_private: true, locked: true });
  assert.equal(store.getRoom('guild-b', 'room-a'), null);
  store.close();
});

test('إنشاء متزامن متكرر للعضو نفسه ينتج رومًا واحدة ويعيد استخدام الغرفة', async (t) => {
  const store = temporaryStore(t); configuredStore(store, 'guild-voice');
  const guild = makeGuild();
  guild.channels.cache.set('category-1', { id: 'category-1', guild, type: ChannelType.GuildCategory, members: new Map() });
  const user = guild.addMember('member-1', { name: 'Rana' });
  const logs = [];
  const handlers = createVoiceHandlers(store, { log: async (...args) => { logs.push(args); return true; }, clock: () => 500 });
  const [first, second] = await Promise.all([handlers.createRoom(guild, user), handlers.createRoom(guild, user)]);
  assert.equal(guild.channels.cache.size, 2);
  assert.equal(first.channel.id, second.channel.id);
  assert.equal(first.reused, false);
  assert.equal(second.reused, true);
  assert.equal(user.voice.channelId, first.channel.id);
  assert.equal(store.listRooms(guild.id).length, 1);
  assert.equal(first.channel.name, 'غرفة Rana');
  assert.ok(logs.some(([g, , title]) => title === 'أُنشئت روم صوتية مؤقتة'));
});

test('إذا غادر المالك تبقى الروم المشغولة وتنتقل ملكيتها، وإذا فرغت تحذف تلقائيًا', async (t) => {
  const store = temporaryStore(t); configuredStore(store, 'guild-voice');
  const guild = makeGuild();
  const channel = await guild.channels.create({ name: 'room', type: ChannelType.GuildVoice });
  store.addRoom(guild.id, channel.id, 'owner-1');
  const owner = guild.addMember('owner-1');
  const nextOwner = guild.addMember('member-2');
  channel.members.set(nextOwner.id, nextOwner);
  const handlers = createVoiceHandlers(store, { log: async () => true });
  await handlers.processVoiceState({ guild, member: owner, channelId: channel.id, channel }, { guild, member: owner, channelId: null, channel: null });
  assert.equal(channel.deleted, false);
  assert.equal(store.getRoom(guild.id, channel.id).owner_id, nextOwner.id);
  channel.members.clear();
  await handlers.processVoiceState({ guild, member: nextOwner, channelId: channel.id, channel }, { guild, member: nextOwner, channelId: null, channel: null });
  assert.equal(channel.deleted, true);
  assert.equal(store.getRoom(guild.id, channel.id), null);
});

test('استعادة الحالة تنظف الغرف المحذوفة والفارغة وتحافظ على الروم المشغولة', async (t) => {
  const store = temporaryStore(t);
  const guild = makeGuild();
  const occupied = await guild.channels.create({ name: 'occupied', type: ChannelType.GuildVoice });
  const empty = await guild.channels.create({ name: 'empty', type: ChannelType.GuildVoice });
  const present = guild.addMember('present'); occupied.members.set(present.id, present);
  store.addRoom(guild.id, occupied.id, 'owner-1');
  store.addRoom(guild.id, empty.id, 'owner-2');
  store.addRoom(guild.id, 'missing-channel', 'owner-3');
  const handlers = createVoiceHandlers(store, { log: async () => true });
  const count = await handlers.recoverGuild(guild);
  assert.equal(count, 1);
  assert.equal(store.getRoom(guild.id, occupied.id).owner_id, present.id);
  assert.equal(empty.deleted, true);
  assert.equal(store.getRoom(guild.id, 'missing-channel'), null);
});

test('الاستعادة تكتشف رومًا منشأة قبل انقطاع مفاجئ وتنظف اليتيمة الفارغة', async (t) => {
  const store = temporaryStore(t); const guild = makeGuild();
  const owner = guild.addMember('recovered-owner');
  const orphan = await guild.channels.create({ name: 'orphan', type: ChannelType.GuildVoice, topic: `pmc-temp-voice:v1:${owner.id}` });
  orphan.members.set(owner.id, owner);
  const emptyOrphan = await guild.channels.create({ name: 'empty-orphan', type: ChannelType.GuildVoice, topic: 'pmc-temp-voice:v1:old-owner' });
  const handlers = createVoiceHandlers(store, { log: async () => true });
  await handlers.recoverGuild(guild);
  assert.equal(store.getRoom(guild.id, orphan.id).owner_id, owner.id);
  assert.equal(emptyOrphan.deleted, true);
  assert.equal(store.getRoom(guild.id, emptyOrphan.id), null);
});

test('التنظيف لا يحذف الرومات التي ما زال فيها عضو', async (t) => {
  const store = temporaryStore(t);
  const guild = makeGuild();
  const occupied = await guild.channels.create({ name: 'occupied', type: ChannelType.GuildVoice });
  const empty = await guild.channels.create({ name: 'empty', type: ChannelType.GuildVoice });
  occupied.members.set('member', guild.addMember('member'));
  store.addRoom(guild.id, occupied.id, 'owner-1'); store.addRoom(guild.id, empty.id, 'owner-2');
  const handlers = createVoiceHandlers(store, { log: async () => true });
  assert.equal(await handlers.cleanupGuild(guild), 1);
  assert.equal(occupied.deleted, false);
  assert.equal(empty.deleted, true);
  assert.ok(store.getRoom(guild.id, occupied.id));
});

test('إيقاف النظام يمنع إنشاء روم جديدة ولا يمس الرومات والإعدادات المحفوظة', async (t) => {
  const store = temporaryStore(t);
  const config = store.ensureConfig('guild-voice'); config.triggerChannelId = 'trigger'; config.categoryId = 'category';
  store.saveConfig('guild-voice', config);
  const guild = makeGuild();
  const user = guild.addMember('member-1');
  const handlers = createVoiceHandlers(store);
  await assert.rejects(handlers.createRoom(guild, user), /متوقف/);
  assert.equal(store.listRooms(guild.id).length, 0);
  assert.equal(store.getConfig(guild.id).triggerChannelId, 'trigger');
});

test('أوامر الروم تتحقق من المالك قبل تغيير الاسم', async (t) => {
  const store = temporaryStore(t); const guild = makeGuild();
  const channel = await guild.channels.create({ name: 'before', type: ChannelType.GuildVoice });
  const owner = guild.addMember('owner-1'); owner.voice.channelId = channel.id; channel.members.set(owner.id, owner);
  const other = guild.addMember('other-user'); other.voice.channelId = channel.id; channel.members.set(other.id, other);
  store.addRoom(guild.id, channel.id, owner.id);
  const handlers = createVoiceHandlers(store, { log: async () => true });
  const denied = await invokeRoom(handlers, guild, other, 'rename', { strings: { name: 'not-allowed' } });
  assert.match(denied.content, /مالك الروم أو الإدارة المصرح/);
  assert.equal(channel.name, 'before');
  const allowed = await invokeRoom(handlers, guild, owner, 'rename', { strings: { name: 'new-name' } });
  assert.equal(channel.name, 'new-name');
  assert.match(allowed.content, /new-name/);
});

test('Administrator في كائن Discord الخام يستطيع التحكم بعد جلب عضويته وصلاحياته', async (t) => {
  const store = temporaryStore(t); const guild = makeGuild();
  const channel = await guild.channels.create({ name: 'before', type: ChannelType.GuildVoice });
  const owner = guild.addMember('owner-1'); owner.voice.channelId = channel.id; channel.members.set(owner.id, owner);
  const admin = guild.addMember('admin-user'); admin.voice.channelId = channel.id; channel.members.set(admin.id, admin);
  store.addRoom(guild.id, channel.id, owner.id);
  const handlers = createVoiceHandlers(store, { log: async () => true });
  const result = await invokeRoom(handlers, guild, admin, 'rename', { rawMember: { id: admin.id, roles: [], permissions: '8' }, memberPermissions: { has: (permission) => permission === P.Administrator }, strings: { name: 'admin-renamed' } });
  assert.equal(channel.name, 'admin-renamed');
  assert.match(result.content, /admin-renamed/);
});

test('الكتم وإلغاؤه يقيّدان Speak في الروم فقط', async (t) => {
  const store = temporaryStore(t); const guild = makeGuild();
  const channel = await guild.channels.create({ name: 'room', type: ChannelType.GuildVoice });
  const owner = guild.addMember('owner-1'); owner.voice.channelId = channel.id; channel.members.set(owner.id, owner);
  const target = guild.addMember('target-user'); target.voice.channelId = channel.id; channel.members.set(target.id, target);
  store.addRoom(guild.id, channel.id, owner.id);
  const handlers = createVoiceHandlers(store, { log: async () => true });
  const muted = await invokeRoom(handlers, guild, owner, 'mute', { user: target.user });
  assert.match(muted.content, /منع .* من التحدث في هذه الروم/);
  assert.equal(channel.overwriteData.get(target.id).Speak, false);
  const unmuted = await invokeRoom(handlers, guild, owner, 'unmute', { user: target.user });
  assert.match(unmuted.content, /أُلغي كتم/);
  assert.equal(channel.overwriteData.get(target.id).Speak, null);
});

test('أوامر التحكم تطبق حد الأعضاء والـ bitrate والصلاحيات وتنقل الملكية والطرد', async (t) => {
  const store = temporaryStore(t); const guild = makeGuild();
  const channel = await guild.channels.create({ name: 'room', type: ChannelType.GuildVoice });
  const owner = guild.addMember('owner-1'); owner.voice.channelId = channel.id; channel.members.set(owner.id, owner);
  const target = guild.addMember('target-user'); target.voice.channelId = channel.id; channel.members.set(target.id, target);
  const guest = guild.addMember('guest-user'); guest.voice.channelId = channel.id; channel.members.set(guest.id, guest);
  store.addRoom(guild.id, channel.id, owner.id);
  const handlers = createVoiceHandlers(store, { log: async () => true });
  await invokeRoom(handlers, guild, owner, 'limit', { strings: { members: 7 } });
  await invokeRoom(handlers, guild, owner, 'bitrate', { strings: { kbps: 64 } });
  assert.equal(channel.userLimit, 7);
  assert.equal(channel.bitrate, 64000);
  const tooFast = await invokeRoom(handlers, guild, owner, 'bitrate', { strings: { kbps: 256 } });
  assert.match(tooFast.content, /حد السيرفر الحالي 128 kbps/);
  await invokeRoom(handlers, guild, owner, 'visibility', { strings: { mode: 'private' } });
  assert.equal(channel.overwriteData.get(guild.id).ViewChannel, false);
  await invokeRoom(handlers, guild, owner, 'lock', { strings: { mode: 'lock' } });
  assert.equal(store.getRoom(guild.id, channel.id).locked, true);
  await invokeRoom(handlers, guild, owner, 'allow', { user: target.user });
  assert.equal(channel.overwriteData.get(target.id).Connect, true);
  await invokeRoom(handlers, guild, owner, 'deny', { user: target.user });
  assert.equal(channel.overwriteData.get(target.id).Connect, false);
  assert.equal(target.voice.channelId, null);
  await target.voice.setChannel(channel);
  await invokeRoom(handlers, guild, owner, 'allow', { user: target.user });
  await invokeRoom(handlers, guild, owner, 'transfer', { user: target.user });
  assert.equal(store.getRoom(guild.id, channel.id).owner_id, target.id);
  const kicked = await invokeRoom(handlers, guild, target, 'kick', { user: guest.user });
  assert.equal(guest.voice.channelId, null);
  assert.match(kicked.content, /تم إخراج/);
  const count = await invokeRoom(handlers, guild, target, 'count');
  assert.match(count.content, /عدد الموجودين/);
});
