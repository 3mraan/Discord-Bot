const test = require('node:test');
const assert = require('node:assert/strict');
const { ChannelType, PermissionFlagsBits } = require('discord.js');
const { createStore, DEFAULT_MESSAGE } = require('../welcome-system/store');
const { command } = require('../welcome-system/commands');
const { createWelcomeHandlers, formatMessage } = require('../welcome-system');

function makeInteraction({ guild, sub, options = {} }) {
  const interaction = {
    guild, guildId: guild.id, commandName: 'welcome', memberPermissions: { has: (permission) => permission === PermissionFlagsBits.ManageGuild },
    options: {
      getSubcommand: () => sub,
      getChannel: (name) => options[name] ?? null,
      getString: (name) => options[name] ?? null,
      getBoolean: (name) => options[name] ?? null,
    },
    inGuild: () => true,
    reply: async (payload) => { interaction.replyPayload = payload; return payload; },
    deferReply: async () => { interaction.deferred = true; },
    editReply: async (payload) => { interaction.replyPayload = payload; return payload; },
  };
  return interaction;
}

function guildWithChannel(id = 'guild-a') {
  const channel = {
    id: `channel-${id}`, type: ChannelType.GuildText, guildId: id,
    isTextBased: () => true, send: async () => ({ id: 'sent' }),
    permissionsFor: () => ({ has: (permissions) => permissions.includes(PermissionFlagsBits.ViewChannel)
      && permissions.includes(PermissionFlagsBits.SendMessages)
      && permissions.includes(PermissionFlagsBits.AttachFiles) }),
  };
  const bot = { id: 'bot' };
  return {
    id,
    members: { me: bot },
    channels: { cache: new Map([[channel.id, channel]]), fetch: async (channelId) => channelId === channel.id ? channel : null },
    channel,
  };
}

test('تعريف أوامر الترحيب يغطي الإعداد والمعاينة والاختبار والعرض والإعادة الافتراضية', () => {
  const json = command.toJSON();
  assert.equal(json.name, 'welcome');
  assert.deepEqual(json.options.map((option) => option.name), [
    'setchannel', 'enable', 'disable', 'message', 'preview', 'test', 'settings', 'reset', 'templates',
  ]);
});

test('متغيرات رسالة الترحيب تستبدل بالاسم والمنشن والسيرفر وعدد الأعضاء', () => {
  const member = {
    id: 'member-1', displayName: 'سارة', guild: { name: 'المجتمع', memberCount: 42 },
  };
  assert.equal(formatMessage('{user}|{mention}|{server}|{memberCount}', member),
    'سارة|<@member-1>|المجتمع|42');
  assert.match(formatMessage(DEFAULT_MESSAGE, member), /<@member-1>/);
});

test('إعدادات الترحيب معزولة لكل سيرفر وتُحفظ في SQLite', (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  assert.deepEqual(store.get('guild-a'), { channelId: null, enabled: false, message: null, updatedAt: null, templateId: null });
  store.set('guild-a', { channelId: 'channel-a', enabled: true, message: 'مرحبًا {user}' }, 100);
  assert.equal(store.get('guild-a').enabled, true);
  assert.equal(store.get('guild-a').message, 'مرحبًا {user}');
  assert.equal(store.get('guild-b').channelId, null);
  store.reset('guild-a', 200);
  assert.deepEqual(store.get('guild-a'), { channelId: null, enabled: false, message: null, updatedAt: 200, templateId: null });
});

test('أوامر الإعداد تتحقق من صلاحية البوت قبل تشغيل النظام', async (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const guild = guildWithChannel();
  const handlers = createWelcomeHandlers({}, store);
  const setChannel = makeInteraction({ guild, sub: 'setchannel', options: { channel: guild.channel } });
  await handlers.handleCommand(setChannel);
  assert.match(setChannel.replyPayload.content, /روم الترحيب/);
  assert.equal(store.get(guild.id).channelId, guild.channel.id);
  const enable = makeInteraction({ guild, sub: 'enable' });
  await handlers.handleCommand(enable);
  assert.equal(store.get(guild.id).enabled, true);
});
