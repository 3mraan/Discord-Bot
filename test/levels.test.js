const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const { createStore } = require('../levels/store');
const { createEngine, getLevel, levelProgress, requiredXp } = require('../levels/engine');
const { command } = require('../levels/commands');
const { buildRankCard } = require('../levels/card');
const { PermissionFlagsBits: P } = require('discord.js');

function role(id, position) {
  return { id, name: id, position, managed: false, permissions: { bitfield: 0n }, comparePositionTo(other) { return position - other.position; } };
}
function world() {
  const guildRoles = new Map();
  const everyone = role('g', 0);
  const oldReward = role('101', 1);
  const newReward = role('102', 2);
  const memberRole = role('103', 3);
  const botRole = role('bot-role', 10);
  for (const r of [everyone, oldReward, newReward, memberRole, botRole]) guildRoles.set(r.id, r);
  const guild = { id: 'g', name: 'Test guild', ownerId: 'owner', roles: { cache: guildRoles }, members: { me: null, fetch: null } };
  const bot = { id: 'bot', permissions: { has: (bit) => bit === P.ManageRoles }, roles: { highest: botRole } };
  guild.members.me = bot;
  const member = (id = 'u1', roleIds = []) => {
    const cache = new Map(roleIds.map((id) => [id, guildRoles.get(id)]).filter((x) => x[1]));
    const m = {
      id, guild, user: { id, bot: false }, displayName: id,
      roles: {
        cache,
        add: async (roleId) => { cache.set(roleId, guildRoles.get(roleId)); },
        remove: async (roleId) => { cache.delete(roleId); },
      },
    };
    return m;
  };
  const target = member('u1');
  guild.members.fetch = async (id) => id === target.id ? target : null;
  const logs = [];
  const log = async (...args) => { logs.push(args); return true; };
  return { guild, guildRoles, target, member, logs, log };
}
function message(guild, member, content, extra = {}) {
  return { guild, guildId: guild.id, member, author: { id: member.id, bot: false }, content,
    channelId: 'c1', channel: {}, ...extra };
}

test('SQLite يفصل إعدادات وسجلات كل سيرفر ويستعيد XP والمكافآت بعد إعادة الفتح', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'levels-test-'));
  const file = path.join(dir, 'levels.db');
  let store = createStore(file);
  const config = store.getConfig('g1');
  config.enabled = true; config.minXp = 17; config.thresholds['2'] = 250;
  store.saveConfig('g1', config);
  store.applyXp('g1', 'u1', 333, 1000, 900);
  store.addReward('g1', 2, 'r1');
  assert.equal(store.getConfig('g2').enabled, false);
  assert.equal(store.getMember('g2', 'u1').xp, 0);
  store.close();
  store = createStore(file);
  assert.equal(store.getConfig('g1').minXp, 17);
  assert.equal(store.getConfig('g1').thresholds['2'], 250);
  assert.equal(store.getMember('g1', 'u1').xp, 333);
  assert.equal(store.getMember('g1', 'u1').last_xp_at, 900);
  assert.deepEqual(store.rewards('g1').map((r) => [r.level, r.role_id]), [[2, 'r1']]);
  assert.equal(store.getMember('g2', 'u1').xp, 0);
  store.close(); fs.rmSync(dir, { recursive: true, force: true });
});

test('احتساب المستوى يقبل متطلبات مخصصة ويحسب نسبة التقدم', () => {
  const config = { thresholds: { '1': 100, '2': 250, '3': 500 } };
  assert.equal(getLevel(0, config), 0);
  assert.equal(getLevel(249, config), 1);
  assert.equal(getLevel(250, config), 2);
  assert.equal(requiredXp(3, config), 500);
  assert.deepEqual(levelProgress(325, 2, config), { progressXp: 75, neededXp: 250, progress: 30 });
});

test('الرسائل القصيرة والمكررة والبوتات والرومات والرتب المستثناة لا تكسب XP؛ المكافأة العشوائية والمهلة والزيادة تعمل', async () => {
  const w = world();
  const store = createStore(':memory:');
  const config = store.getConfig('g');
  config.enabled = true; config.minXp = 10; config.maxXp = 20; config.cooldownSeconds = 60;
  config.minLength = 5; config.repeatMinutes = 5; config.excludedChannels = ['200'];
  config.roleBonuses['103'] = 7;
  store.saveConfig('g', config);
  w.target.roles.cache.set('103', w.guildRoles.get('103'));
  let now = 10_000;
  const engine = createEngine(store, { log: w.log, clock: () => now, random: () => 0 });
  assert.equal(await engine.onMessage(message(w.guild, w.target, 'hey')), null);
  assert.equal(await engine.onMessage(message(w.guild, w.target, 'long enough message', { channelId: '200' })), null);
  assert.equal(await engine.onMessage(message(w.guild, w.target, 'long enough message', { author: { id: 'u1', bot: true } })), null);
  const first = await engine.onMessage(message(w.guild, w.target, 'A useful message'));
  assert.equal(first.gained, 17);
  assert.equal(first.after.xp, 17);
  assert.equal(await engine.onMessage(message(w.guild, w.target, 'a useful message')), null, 'case-insensitive duplicate is blocked');
  assert.equal(await engine.onMessage(message(w.guild, w.target, 'another useful message')), null, 'cooldown blocks a different message too');
  now += 60_001;
  const second = await engine.onMessage(message(w.guild, w.target, 'a different useful message'));
  assert.equal(second.gained, 17);
  assert.equal(second.after.xp, 34);
  config.excludedRoles = ['103']; store.saveConfig('g', config);
  w.target.roles.cache.set('103', w.guildRoles.get('103'));
  now += 60_001;
  assert.equal(await engine.onMessage(message(w.guild, w.target, 'another allowed long message')), null);
  assert.equal(store.getMember('g', 'u1').xp, 34);
  store.close();
});

test('الرتب تمنح عند تجاوز المستوى وتزيل رتب المستوى السابق مع فحص ترتيب البوت', async () => {
  const w = world();
  const store = createStore(':memory:');
  const config = store.getConfig('g');
  config.enabled = true; config.minXp = 100; config.maxXp = 100; config.cooldownSeconds = 0; config.minLength = 1; config.repeatMinutes = 0;
  config.thresholds['2'] = 200;
  store.saveConfig('g', config);
  store.addReward('g', 1, '101'); store.addReward('g', 2, '102');
  const engine = createEngine(store, { log: w.log, clock: () => 1_000, random: () => 0 });
  const first = await engine.onMessage(message(w.guild, w.target, 'first message'));
  assert.equal(first.newLevel, 1);
  assert.equal(w.target.roles.cache.has('101'), true);
  const second = await engine.onMessage(message(w.guild, w.target, 'second message'));
  assert.equal(second.newLevel, 2);
  assert.equal(w.target.roles.cache.has('101'), false);
  assert.equal(w.target.roles.cache.has('102'), true);
  assert.equal(w.logs.filter((r) => r[2].includes('مُنحت رتبة مكافأة مستوى')).length, 2);
  // رتبة أعلى من رتبة البوت لا تُمنح.
  const tooHigh = role('1000', 11); w.guildRoles.set(tooHigh.id, tooHigh); store.addReward('g', 3, tooHigh.id);
  const third = await engine.applyDelta(w.guild, w.target, 500, { actorId: 'admin' });
  assert.equal(third.newLevel, 3);
  assert.equal(w.target.roles.cache.has('1000'), false);
  store.close();
});

test('إدارة XP اليدوية تحفظ التغيير وتسجل السبب وتمنح مكافآت الترقية', async () => {
  const w = world();
  const store = createStore(':memory:');
  const engine = createEngine(store, { log: w.log, clock: () => 5000 });
  let reply;
  const interaction = {
    commandName: 'levels', guild: w.guild, guildId: 'g', user: { id: 'owner' },
    memberPermissions: { has: () => true }, isChatInputCommand: () => true, inGuild: () => true,
    options: {
      getSubcommand: () => 'xp', getString: (k) => ({ action: 'add', reason: 'event reward' })[k] ?? null,
      getUser: () => ({ id: 'u1' }), getInteger: (k) => k === 'amount' ? 150 : null,
    }, reply: async (payload) => { reply = payload; },
  };
  await engine.handleInteraction(interaction);
  assert.equal(store.getMember('g', 'u1').xp, 150);
  assert.match(reply.content, /150 XP/);
  assert.ok(w.logs.some((r) => r[2] === 'مُنح XP يدويًا'));
  store.close();
});

test('تعريف أمر Slash صالح وبطاقة المستوى تخرج صورة PNG بأبعاد صحيحة', async () => {
  const schema = command.toJSON();
  assert.equal(schema.name, 'levels');
  assert.deepEqual(schema.options.map((o) => o.name), ['rank', 'leaderboard', 'toggle', 'settings', 'threshold', 'xp', 'channel', 'role', 'reward', 'card', 'stats']);
  const avatar = Buffer.from('<svg width="256" height="256" xmlns="http://www.w3.org/2000/svg"><rect width="256" height="256" fill="#ff8833"/><circle cx="128" cy="128" r="80" fill="#ffffff"/></svg>');
  for (const font of ['dejavu', 'greatvibes']) {
    const image = await buildRankCard({ avatar, name: 'Member <Test>', level: 4, xp: 350, progress: 50, progressXp: 50, neededXp: 100, config: { primary: '#123456', secondary: '#ABCDEF', font } });
    const metadata = await sharp(image).metadata();
    assert.equal(metadata.format, 'png'); assert.equal(metadata.width, 1000); assert.equal(metadata.height, 320);
  }
});
