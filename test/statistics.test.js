const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ChannelType, PermissionFlagsBits: P, OverwriteType } = require('discord.js');
const { createStore } = require('../statistics/store');
const { command } = require('../statistics/commands');
const { createStatisticsHandlers } = require('../statistics/engine');
const { METRICS, getMetricValue, renderChannelName } = require('../statistics/metrics');

const GUILD_ID = '111111111111111111';
const USER_ID = '222222222222222222';

function bits(value) {
  if (Array.isArray(value)) return value.reduce((result, flag) => result | BigInt(flag), 0n);
  return BigInt(value || 0);
}
function overwrite(item) {
  return { id: item.id, type: item.type, allow: { bitfield: bits(item.allow) }, deny: { bitfield: bits(item.deny) } };
}
function createWorld() {
  const channels = new Map();
  let channelIdCounter = 1n;
  const members = new Map([
    ['333333333333333333', { id: '333333333333333333', user: { bot: false }, joinedTimestamp: Date.now() - 1000 }],
    ['444444444444444444', { id: '444444444444444444', user: { bot: true }, joinedTimestamp: Date.now() - 2000 }],
  ]);
  const everyone = { id: GUILD_ID };
  const roles = new Map([[GUILD_ID, everyone], ['555555555555555555', { id: '555555555555555555' }]]);
  const guild = {
    id: GUILD_ID,
    ownerId: USER_ID,
    memberCount: 2,
    premiumSubscriptionCount: 3,
    members: {
      me: { id: '999999999999999999', permissions: { has: (flag) => flag === P.ManageChannels } },
      cache: members,
      fetchMe: async () => guild.members.me,
    },
    channels: {
      cache: channels,
      fetch: async (id) => channels.get(id) || null,
      create: async (data) => {
        const id = String(700000000000000000n + channelIdCounter++);
        const item = {
          id,
          name: data.name,
          type: data.type,
          parentId: data.parent || null,
          permissionOverwrites: { cache: new Map((data.permissionOverwrites || []).map((entry) => [entry.id, overwrite(entry)])) },
          setName: async function setName(name) { this.name = name; this.renames = (this.renames || 0) + 1; return this; },
          setParent: async function setParent(parentId) { this.parentId = parentId; return this; },
          delete: async function remove() { channels.delete(this.id); this.deleted = true; return this; },
        };
        channels.set(id, item);
        return item;
      },
    },
    roles: { cache: roles },
    voiceStates: { cache: new Map([['a', { channelId: 'voice' }], ['b', { channelId: null }]]) },
    presences: { cache: new Map([['a', { status: 'online' }], ['b', { status: 'offline' }], ['c', { status: 'idle' }]]) },
  };
  return guild;
}
function interaction(guild, subcommand, values = {}) {
  return {
    guild,
    guildId: guild.id,
    user: { id: USER_ID },
    options: {
      getSubcommand: () => subcommand,
      getChannel: (key) => values[key] ?? null,
      getString: (key, required = false) => values[key] ?? (required ? null : null),
      getInteger: (key) => values[key] ?? null,
      getBoolean: (key) => values[key] ?? null,
    },
  };
}

 test('SQLite isolates guild settings and persists configuration and recent joins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'statistics-test-'));
  const file = path.join(dir, 'statistics.db');
  let store = createStore(file);
  const config = store.getConfig(GUILD_ID);
  config.enabled = true;
  config.categoryId = '666666666666666666';
  config.intervalSeconds = 120;
  config.metrics.push({ id: 'm1', type: 'new_members', channelId: '777777777777777777', nameTemplate: 'new-{value}', periodDays: 14 });
  config.nextMetricId = 2;
  store.saveConfig(GUILD_ID, config);
  store.recordJoin(GUILD_ID, USER_ID, 1000);
  store.recordJoin(GUILD_ID, '888888888888888888', 2000);
  assert.equal(store.countJoins(GUILD_ID, 500, 1500), 1);
  assert.equal(store.getConfig('123456789012345678').metrics.length, 0);
  store.close();
  store = createStore(file);
  assert.equal(store.getConfig(GUILD_ID).intervalSeconds, 120);
  assert.equal(store.getConfig(GUILD_ID).metrics[0].periodDays, 14);
  assert.equal(store.countJoins(GUILD_ID, 0, 3000), 2);
  store.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('تطبيع أسماء الأرقام وقيم الأنواع وتغطية حالة Presence غير المفعلة', () => {
  assert.equal(renderChannelName({ id: 'm1', type: 'members_total', nameTemplate: 'Members-{value}', numberFormat: 'commas', periodDays: 7 }, 12345), 'Members-12_345');
  assert.ok(renderChannelName({ id: 'm2', type: 'members_total', nameTemplate: '👥 أعضاء {value}', numberFormat: 'raw', periodDays: 7 }, 4).includes('4'));
  assert.equal(getMetricValue({ id: GUILD_ID, memberCount: 9 }, { type: 'members_online' }, null, Date.now(), false), null);
  const guild = createWorld();
  const store = { countJoins: () => 12 };
  assert.equal(getMetricValue(guild, { type: 'humans' }, store), 1);
  assert.equal(getMetricValue(guild, { type: 'bots' }, store), 1);
  assert.equal(getMetricValue(guild, { type: 'voice_members' }, store), 1);
  assert.equal(getMetricValue(guild, { type: 'text_channels' }, store), 0);
  assert.equal(getMetricValue(guild, { type: 'voice_channels' }, store), 0);
  assert.equal(getMetricValue(guild, { type: 'roles' }, store), 1);
  assert.equal(getMetricValue(guild, { type: 'boosts' }, store), 3);
  assert.equal(getMetricValue(guild, { type: 'new_members', periodDays: 7 }, store), 12);
  assert.equal(getMetricValue(guild, { type: 'members_online' }, store, Date.now(), true), 2);
  assert.equal(METRICS.members_total.label, 'إجمالي الأعضاء');
});

test('إعداد الفئة وإضافة روم إحصائية وتحديثه فقط عند تغير القيمة ثم إصلاح الروم الناقص وحذفه مع اللوج', async () => {
  const guild = createWorld();
  const store = createStore(':memory:');
  const logs = [];
  const handlers = createStatisticsHandlers(store, { log: async (...args) => { logs.push(args); return true; } });
  try {
    const setupReply = await handlers.runCommand(interaction(guild, 'setup'));
    assert.match(setupReply, /تم إعداد النظام/);
    let config = store.getConfig(GUILD_ID);
    assert.equal(config.enabled, true);
    assert.equal(guild.channels.cache.get(config.categoryId).type, ChannelType.GuildCategory);

    const addReply = await handlers.runCommand(interaction(guild, 'add', { type: 'members_total', name: 'members-{value}', number_format: 'raw' }));
    assert.match(addReply, /#m1/);
    config = store.getConfig(GUILD_ID);
    const metric = config.metrics[0];
    const room = guild.channels.cache.get(metric.channelId);
    assert.equal(room.type, ChannelType.GuildVoice);
    assert.equal(room.name, 'members-2');
    const channelCount = guild.channels.cache.size;
    await handlers.runCommand(interaction(guild, 'setup'));
    assert.equal(guild.channels.cache.size, channelCount, 'تكرار setup لا ينشئ فئة أو رومًا مكررًا');

    const unchanged = await handlers.syncGuild(guild);
    assert.equal(unchanged.unchanged, 1);
    assert.equal(room.renames || 0, 0);
    guild.memberCount = 5;
    const changed = await handlers.syncGuild(guild);
    assert.equal(changed.updated, 1);
    assert.equal(room.name, 'members-5');
    const repeated = await handlers.syncGuild(guild);
    assert.equal(repeated.unchanged, 1);
    assert.equal(room.renames, 1);

    const editReply = await handlers.runCommand(interaction(guild, 'edit', { metric_id: 'm1', name: 'count-{value}', number_format: 'commas', period_days: 14 }));
    assert.match(editReply, /تم تعديل الإحصائية/);
    assert.equal(room.name, 'count-5');
    await handlers.runCommand(interaction(guild, 'interval', { seconds: 60 }));
    assert.equal(store.getConfig(GUILD_ID).intervalSeconds, 60);
    await handlers.runCommand(interaction(guild, 'toggle', { enabled: false }));
    assert.equal(store.getConfig(GUILD_ID).enabled, false);
    const settings = await handlers.runCommand(interaction(guild, 'settings'));
    assert.match(settings, /count-\{value\}/);
    const manual = await handlers.runCommand(interaction(guild, 'refresh'));
    assert.match(manual, /اكتمل التحديث/);
    await handlers.runCommand(interaction(guild, 'toggle', { enabled: true }));

    guild.channels.cache.delete(room.id);
    const repaired = await handlers.repairGuild(guild);
    assert.equal(repaired.created, 1);
    config = store.getConfig(GUILD_ID);
    assert.notEqual(config.metrics[0].channelId, room.id);
    const removeReply = await handlers.runCommand(interaction(guild, 'remove', { metric_id: 'm1' }));
    assert.match(removeReply, /حُذفت الإحصائية/);
    assert.equal(store.getConfig(GUILD_ID).metrics.length, 0);
    assert.ok(logs.some((entry) => entry[2] === 'إعداد نظام الإحصائيات'));
    assert.ok(logs.some((entry) => entry[2] === 'حذف إحصائية'));
  } finally {
    handlers.close();
    store.close();
  }
});

test('تعريف Slash Command صالح ويحتوي أدوات الإعداد والتعديل والتشغيل والإصلاح', () => {
  const schema = command.toJSON();
  assert.equal(schema.name, 'stats');
  assert.deepEqual(schema.options.map((option) => option.name), ['setup', 'add', 'remove', 'edit', 'toggle', 'interval', 'refresh', 'settings', 'repair']);
  assert.equal(schema.options.find((option) => option.name === 'add').options[0].choices.length, 10);
  assert.equal(OverwriteType.Role, 0);
});
