const test = require('node:test');
const assert = require('node:assert/strict');
const { PermissionFlagsBits: P, ChannelType } = require('discord.js');
const { command, adminCommand } = require('../utilities/commands');
const { makeHandlers, durationText } = require('../utilities');

function permissions({ admin = false, manageGuild = false, values = [] } = {}) {
  const set = new Set(values);
  return {
    has: (permission) => permission === P.Administrator ? admin : permission === P.ManageGuild ? manageGuild : set.has(permission),
    toArray: () => [...set].map(String),
  };
}
function makeUser(id, overrides = {}) {
  return {
    id, username: `user-${id}`, globalName: `Global ${id}`, tag: `user-${id}#0001`, bot: false,
    createdAt: new Date('2020-01-01T00:00:00.000Z'),
    displayAvatarURL: () => `https://cdn.example/${id}.png`,
    ...overrides,
  };
}
function makeMember(guild, user, { roleList = [], joinedAt = new Date('2024-01-01T00:00:00.000Z'), perms = permissions() } = {}) {
  const roleCache = new Map(roleList.map((role) => [role.id, role]));
  return {
    id: user.id, user, guild, displayName: `Member ${user.id}`, joinedAt,
    roles: { cache: roleCache, highest: [...roleList].sort((a, b) => b.position - a.position)[0] || { name: '@everyone' } },
    permissions: perms, voice: { channel: null }, premiumSince: null,
    toString: () => `<@${user.id}>`,
  };
}
function makeGuild() {
  const everyone = { id: 'g', name: '@everyone', position: 0, permissions: permissions() };
  const roleA = { id: 'role-a', name: 'مشرف', position: 4, color: 0xf6c9d8, hexColor: '#f6c9d8',
    createdAt: new Date('2022-01-01T00:00:00Z'), permissions: permissions({ values: ['ManageMessages'] }),
    members: new Map(), hoist: true, mentionable: false, managed: false };
  const roleB = { id: 'role-b', name: 'عضو', position: 1, color: 0, hexColor: '#000000',
    createdAt: new Date('2023-01-01T00:00:00Z'), permissions: permissions(), members: new Map(), hoist: false, mentionable: false, managed: false };
  const channel = { id: 'ch-1', name: 'general', type: ChannelType.GuildText, position: 0, createdAt: new Date('2023-02-01T00:00:00Z'),
    parent: null, topic: 'عام', nsfw: false };
  const guild = {
    id: 'g', name: 'Test server', createdAt: new Date('2021-01-01T00:00:00Z'), memberCount: 2,
    premiumSubscriptionCount: 3, premiumTier: 1,
    channels: { cache: new Map([[channel.id, channel]]) },
    roles: { cache: new Map([['g', everyone], [roleA.id, roleA], [roleB.id, roleB]]) },
    members: { cache: new Map(), fetch: async (id) => guild.members.cache.get(id) || null },
    iconURL: () => 'https://cdn.example/guild.png', bannerURL: () => null,
  };
  guild.testRoleA = roleA; guild.testRoleB = roleB; guild.testChannel = channel;
  return guild;
}
function makeClient(guild, overrides = {}) {
  return {
    user: makeUser('bot', { username: 'PMC-bot', tag: 'PMC-bot#0001', bot: true }),
    users: { fetch: async (id) => makeUser(id) },
    guilds: { cache: new Map([[guild.id, guild]]) },
    ws: { status: 0, ping: 42 }, uptime: 60_000, isReady: () => true,
    ...overrides,
  };
}
async function invoke(handlers, { commandName = command.name, subcommand, guild, client, actor = makeUser('actor'), actorPermissions = permissions(), users = {}, strings = {}, roles = {}, channels = {}, user = null, channel = guild?.testChannel } = {}) {
  const interaction = {
    commandName, guild, guildId: guild?.id, client, user: actor,
    member: { permissions: actorPermissions }, memberPermissions: actorPermissions,
    appPermissions: permissions({ values: [P.CreateInstantInvite] }), channel,
    isChatInputCommand: () => true, inGuild: () => Boolean(guild),
    options: {
      getSubcommand: () => subcommand,
      getUser: (name) => users[name] || (name === 'العضو' ? user : null) || null,
      getString: (name) => strings[name] ?? null,
      getRole: (name) => roles[name] || null,
      getChannel: (name) => channels[name] || null,
    },
    deferReply: async (payload) => { interaction.deferred = true; interaction.deferPayload = payload; },
    editReply: async (payload) => { interaction.response = payload; return payload; },
    reply: async (payload) => { interaction.response = payload; interaction.replied = true; return payload; },
    followUp: async (payload) => { interaction.response = payload; return payload; },
  };
  await handlers.onInteraction(interaction);
  return interaction;
}

test('تعريف /معلومات و/إدارة صالح ويغطي مجموعات الأدوات مع حد خيارات Discord', () => {
  const publicJson = command.toJSON();
  const adminJson = adminCommand.toJSON();
  assert.equal(publicJson.name, 'معلومات');
  assert.equal(adminJson.name, 'إدارة');
  assert.equal(publicJson.options.length, 16);
  assert.equal(adminJson.options.length, 7);
  assert.ok([...publicJson.options, ...adminJson.options].every((item) => item.options === undefined || item.options.length <= 25));
  assert.ok(adminJson.default_member_permissions);
  for (const required of ['عضو', 'صورة_العضو', 'غلاف_العضو', 'مدة_العضوية', 'السيرفر', 'صورة_السيرفر', 'دعوة', 'القنوات', 'الرتب', 'الرتبة', 'الروم', 'الاتصال']) {
    assert.ok(publicJson.options.some((option) => option.name === required), `missing /معلومات ${required}`);
  }
  for (const required of ['رتب_مشتركة', 'بحث_عضو', 'أعضاء_الصوت', 'صلاحيات_عضو', 'صلاحيات_رتبة', 'معلومات_روم']) {
    assert.ok(adminJson.options.some((option) => option.name === required), `missing /إدارة ${required}`);
  }
});

test('مدة العضوية تُحسب بصيغة مفهومة وتتعامل مع التاريخ غير الصالح', () => {
  assert.match(durationText(new Date('2024-01-01T00:00:00Z'), new Date('2024-01-11T00:00:00Z')), /10 يوم/);
  assert.equal(durationText(null), 'غير متاح');
  assert.equal(durationText(new Date('2030-01-01'), new Date('2024-01-01')), 'غير متاح');
});

test('ملف العضو يعرض تواريخ الانضمام والحساب والرتب والصورة', async () => {
  const guild = makeGuild(); const user = makeUser('u1');
  const member = makeMember(guild, user, { roleList: [guild.testRoleA, guild.testRoleB] });
  guild.members.cache.set(user.id, member);
  const handlers = makeHandlers({ clock: () => new Date('2025-01-01').getTime() });
  const interaction = await invoke(handlers, { subcommand: 'عضو', guild, client: makeClient(guild), user });
  const [result] = interaction.response.embeds;
  assert.equal(interaction.deferred, true);
  assert.equal(result.data.thumbnail.url, 'https://cdn.example/u1.png');
  const fields = result.data.fields;
  assert.ok(fields.some((field) => field.name === 'تاريخ الانضمام'));
  assert.ok(fields.some((field) => field.name === 'تاريخ إنشاء الحساب'));
  assert.match(fields.find((field) => field.name === 'الرتب').value, /role-a/);
});

test('الصورة والغلاف يعرضان البيانات المتاحة دون خطأ عند غياب الغلاف', async () => {
  const guild = makeGuild(); const user = makeUser('u2');
  const handlers = makeHandlers();
  const avatar = await invoke(handlers, { subcommand: 'صورة_العضو', guild, client: makeClient(guild), user });
  assert.equal(avatar.response.embeds[0].data.image.url, 'https://cdn.example/u2.png');
  const banner = await invoke(handlers, { subcommand: 'غلاف_العضو', guild, client: makeClient(guild), user });
  assert.match(banner.response.embeds[0].data.description, /لا يوجد غلاف/);
});

test('معلومات السيرفر والرتبة والروم تُنشأ كـ Embeds', async () => {
  const guild = makeGuild(); const handlers = makeHandlers(); const client = makeClient(guild);
  const server = await invoke(handlers, { subcommand: 'السيرفر', guild, client });
  assert.ok(server.response.embeds[0].data.fields.some((field) => field.name === 'عدد التعزيزات' && field.value === '3'));
  const role = await invoke(handlers, { subcommand: 'الرتبة', guild, client, roles: { 'الرتبة': guild.testRoleA } });
  assert.equal(role.response.embeds[0].data.title, 'معلومات الرتبة: مشرف');
  const channel = await invoke(handlers, { subcommand: 'الروم', guild, client, channels: { 'الروم': guild.testChannel } });
  assert.equal(channel.response.embeds[0].data.title, 'معلومات الروم: #general');
});

test('أدوات الإدارة تُمنع عن غير المخولين وتُتاح لصاحب ManageGuild أو Administrator', async () => {
  const guild = makeGuild(); const handlers = makeHandlers(); const client = makeClient(guild); const user = makeUser('target');
  const denied = await invoke(handlers, { commandName: adminCommand.name, subcommand: 'عضو', guild, client, users: { 'العضو': user } });
  assert.match(denied.response.content, /متاح لأصحاب صلاحية/);
  assert.equal(denied.deferred, undefined);
  const member = makeMember(guild, user); guild.members.cache.set(user.id, member);
  const allowed = await invoke(handlers, { commandName: adminCommand.name, subcommand: 'عضو', guild, client,
    actorPermissions: permissions({ manageGuild: true }), users: { 'العضو': user } });
  assert.equal(allowed.deferred, true);
  assert.match(allowed.response.embeds[0].data.title, /تفاصيل العضو/);
  const adminAllowed = await invoke(handlers, { commandName: adminCommand.name, subcommand: 'عضو', guild, client,
    actorPermissions: permissions({ admin: true }), users: { 'العضو': user } });
  assert.ok(adminAllowed.response.embeds);
});

test('الأدوات الإدارية تعرض الرتب المشتركة وتبحث بالذاكرة عند تعذر البحث المباشر', async () => {
  const guild = makeGuild(); const userA = makeUser('a'); const userB = makeUser('b');
  const memberA = makeMember(guild, userA, { roleList: [guild.testRoleA, guild.testRoleB] });
  const memberB = makeMember(guild, userB, { roleList: [guild.testRoleA] });
  guild.members.cache.set('a', memberA); guild.members.cache.set('b', memberB);
  guild.members.search = async () => { throw new Error('search unavailable'); };
  const handlers = makeHandlers(); const client = makeClient(guild); const modPerms = permissions({ manageGuild: true });
  const shared = await invoke(handlers, { commandName: adminCommand.name, subcommand: 'رتب_مشتركة', guild, client, actorPermissions: modPerms,
    users: { 'العضو_الأول': userA, 'العضو_الثاني': userB } });
  assert.match(shared.response.embeds[0].data.description, /role-a/);
  const search = await invoke(handlers, { commandName: adminCommand.name, subcommand: 'بحث_عضو', guild, client, actorPermissions: modPerms, strings: { 'الاسم': 'user-a' } });
  assert.match(search.response.embeds[0].data.description, /user-a/);
});

test('حالة الاتصال تعرض خدمة Discord والبوابة حتى عند تعذر جلب الحالة الخارجية', async () => {
  const guild = makeGuild(); const client = makeClient(guild); const handlers = makeHandlers({ fetchStatus: async () => null });
  const interaction = await invoke(handlers, { subcommand: 'الاتصال', guild, client });
  const fields = interaction.response.embeds[0].data.fields;
  assert.ok(fields.some((field) => field.name === 'اتصال البوت بالبوابة' && field.value === 'متصل وجاهز'));
  assert.ok(fields.some((field) => field.name === 'زمن استجابة البوابة' && field.value === '42 ms'));
  assert.ok(fields.some((field) => field.name === 'حالة خدمات Discord' && /تعذر/.test(field.value)));
});

test('البوت يعرض معلوماته ويُنشئ رابط الدعوة عند توفر الصلاحية', async () => {
  const guild = makeGuild(); const client = makeClient(guild); const handlers = makeHandlers();
  const botInfo = await invoke(handlers, { subcommand: 'البوت', guild, client });
  assert.match(botInfo.response.embeds[0].data.title, /PMC-bot/);
  const channel = { ...guild.testChannel, createInvite: async () => ({ url: 'https://discord.gg/test' }) };
  const invitation = await invoke(handlers, { subcommand: 'دعوة', guild, client, channel });
  assert.match(invitation.response.embeds[0].data.description, /discord\.gg\/test/);
});

test('كل الأوامر الفرعية العامة والإدارية تُنفّذ وتعيد Embed أو ردًا مناسبًا', async () => {
  const guild = makeGuild(); const client = makeClient(guild); const handlers = makeHandlers();
  const user = makeUser('target');
  const member = makeMember(guild, user, { roleList: [guild.testRoleA, guild.testRoleB] });
  guild.members.cache.set(user.id, member);
  const publicCases = [
    ['عضو', { user }], ['صورة_العضو', { user }], ['غلاف_العضو', { user }], ['معرف_العضو', { user }],
    ['تاريخ_الحساب', { user }], ['مدة_العضوية', { user }], ['السيرفر', {}], ['صورة_السيرفر', {}],
    ['معرف_السيرفر', {}], ['دعوة', { channel: { ...guild.testChannel, createInvite: async () => ({ url: 'https://discord.gg/test' }) } }],
    ['القنوات', {}], ['الرتب', {}], ['الرتبة', { roles: { 'الرتبة': guild.testRoleA } }],
    ['الروم', { channels: { 'الروم': guild.testChannel } }], ['البوت', {}], ['الاتصال', {}],
  ];
  for (const [subcommand, args] of publicCases) {
    const result = await invoke(handlers, { subcommand, guild, client, ...args });
    assert.ok(result.response?.embeds?.length || result.response?.content, `/معلومات ${subcommand} returned no response`);
  }

  const voiceChannel = { id: 'voice-1', name: 'Voice', type: ChannelType.GuildVoice, members: new Map([[member.id, member]]) };
  const permissionChannel = { ...guild.testChannel, permissionsFor: () => permissions({ values: ['ManageMessages'] }) };
  const adminCases = [
    ['عضو', { users: { 'العضو': user } }],
    ['رتب_مشتركة', { users: { 'العضو_الأول': user, 'العضو_الثاني': user } }],
    ['بحث_عضو', { strings: { 'الاسم': 'target' } }],
    ['أعضاء_الصوت', { channels: { 'الروم': voiceChannel } }],
    ['صلاحيات_عضو', { users: { 'العضو': user }, channels: { 'الروم': permissionChannel } }],
    ['صلاحيات_رتبة', { roles: { 'الرتبة': guild.testRoleA }, channels: { 'الروم': permissionChannel } }],
    ['معلومات_روم', { channels: { 'الروم': guild.testChannel } }],
  ];
  for (const [subcommand, args] of adminCases) {
    const result = await invoke(handlers, { commandName: adminCommand.name, subcommand, guild, client,
      actorPermissions: permissions({ manageGuild: true }), ...args });
    assert.ok(result.response?.embeds?.length || result.response?.content, `/إدارة ${subcommand} returned no response`);
  }
});
