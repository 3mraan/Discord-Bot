const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

const bits = new Map();
const P = new Proxy({}, { get: (_, name) => bits.get(name) ?? bits.set(name, 1n << BigInt(bits.size)).get(name) });
const events = { ClientReady: 'ready', GuildCreate: 'guildCreate', InteractionCreate: 'interactionCreate' };
class EmbedBuilder {
  constructor() { this.data = {}; }
  setColor(value) { this.data.color = value; return this; }
  setTitle(value) { this.data.title = value; return this; }
  setDescription(value) { this.data.description = value; return this; }
}
function builder() {
  const make = (data = {}) => {
    let proxy;
    proxy = new Proxy(data, {
      get(target, key) {
        if (key === 'toJSON') return () => target;
        if (['addSubcommand','addStringOption','addIntegerOption','addChannelOption','addBooleanOption'].includes(key)) {
          return (fn) => { const child = make({}); fn(child); (target.options ||= []).push(child); return proxy; };
        }
        if (key === 'addChoices' || key === 'addChannelTypes') return (...args) => { target[key] = args; return proxy; };
        if (typeof key === 'string' && key.startsWith('set')) return (...args) => {
          target[key.slice(3).replace(/^./, (s) => s.toLowerCase())] = args[0]; return proxy;
        };
        return target[key];
      },
    });
    return proxy;
  };
  return make({ options: [] });
}
const discordStub = {
  SlashCommandBuilder: builder, InteractionContextType: { Guild: 0 }, ChannelType: { GuildText: 0, GuildAnnouncement: 5 },
  PermissionFlagsBits: P, Events: events, MessageFlags: { Ephemeral: 64 }, EmbedBuilder,
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'discord.js' ? discordStub : load.call(this, request, ...rest); };
const { createStore } = require('../scheduled-messages/store');
const { command } = require('../scheduled-messages/commands');
const { createScheduledMessageHandlers, validateTimezone, parseLocalDateTime, localToTimestamp,
  parseSchedule, nextLocalOccurrence } = require('../scheduled-messages');

const NOW = Date.UTC(2026, 0, 1, 12, 0);
function makeJob(store, guildId, values = {}) {
  const zone = values.timezone || 'UTC';
  const localDateTime = values.localDateTime || '2026-01-01 12:00';
  return store.create(guildId, {
    channelId: values.channelId || 'c1', text: values.text ?? 'hello', embedTitle: values.embedTitle || null,
    embedDescription: values.embedDescription || null, embedColor: '#5865F2', recurrence: values.recurrence || 'once',
    timezone: zone, localDateTime, runAt: values.runAt ?? localToTimestamp(localDateTime, zone),
    endDate: values.endDate || null, anchorDay: values.anchorDay || Number(localDateTime.slice(8, 10)), createdBy: 'admin',
  }, NOW);
}
function mockGuild({ channels = new Map(), permissions = true } = {}) {
  const bot = { id: 'bot', permissions: { has: () => true } };
  const guild = { id: 'g1', members: { me: bot, fetchMe: async () => bot }, channels: { fetch: async (id) => channels.get(id) || null } };
  guild.channelMap = channels;
  const textChannel = (id, { fail = false, allow = permissions } = {}) => {
    const sent = [];
    const channel = { id, isTextBased: () => true, permissionsFor: () => ({ has: (needed) => allow && needed.every((permission) => permission === P.ViewChannel || permission === P.SendMessages || permission === P.EmbedLinks) }),
      send: async (payload) => { if (fail) throw new Error('simulated send failure'); sent.push(payload); return { id: `m${sent.length}` }; }, sent };
    channels.set(id, channel); return channel;
  };
  return { guild, textChannel };
}

test('IANA zone and local date/time parsing reject invalid inputs', () => {
  assert.equal(validateTimezone('Asia/Riyadh'), 'Asia/Riyadh');
  assert.throws(() => validateTimezone('Mars/Olympus'), /غير صالحة/);
  assert.deepEqual(parseLocalDateTime('2026-02-28 23:59'), { year: 2026, month: 2, day: 28, hour: 23, minute: 59, second: 0 });
  assert.throws(() => parseLocalDateTime('2026-02-30 10:00'), /غير صالح/);
  assert.throws(() => parseLocalDateTime('2026-01-01 24:00'), /غير صالح/);
  assert.throws(() => parseSchedule('2026-01-02 10:00', 'UTC', 'daily', '2026-01-01'), /تاريخ النهاية/);
});

test('local date/time conversion handles offsets, nonexistent DST times, and repeated hour deterministically', () => {
  assert.equal(new Date(localToTimestamp('2026-01-01 15:00', 'Asia/Riyadh')).toISOString(), '2026-01-01T12:00:00.000Z');
  assert.throws(() => localToTimestamp('2026-03-08 02:30', 'America/New_York'), /غير موجود/);
  const first = localToTimestamp('2026-11-01 01:30', 'America/New_York');
  assert.equal(new Date(first).toISOString(), '2026-11-01T05:30:00.000Z');
});

test('calendar recurrence preserves local wall-clock time across DST and clamps monthly dates using the anchor day', () => {
  const daily = { recurrence: 'daily', timezone: 'America/New_York', next_local_datetime: '2026-03-07 09:15', anchor_day: 7 };
  const dailyNext = nextLocalOccurrence(daily);
  assert.equal(dailyNext.localDateTime, '2026-03-08 09:15');
  assert.equal(new Date(dailyNext.runAt).toISOString(), '2026-03-08T13:15:00.000Z');
  const monthly = { recurrence: 'monthly', timezone: 'UTC', next_local_datetime: '2025-01-31 08:00', anchor_day: 31 };
  assert.equal(nextLocalOccurrence(monthly).localDateTime, '2025-02-28 08:00');
  assert.equal(nextLocalOccurrence({ ...monthly, next_local_datetime: '2025-02-28 08:00' }).localDateTime, '2025-03-31 08:00');
  assert.equal(nextLocalOccurrence({ ...daily, end_date: '2026-03-08' }).localDateTime, '2026-03-08 09:15');
  assert.equal(nextLocalOccurrence({ ...daily, next_local_datetime: '2026-03-08 09:15', end_date: '2026-03-08' }), null);
});

test('claim ledger is unique and restart recovery marks in-flight delivery ambiguous without resending', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scheduled-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fileDir = path.join(dir, 'db');
  let store = createStore(fileDir);
  const job = makeJob(store, 'g1', { recurrence: 'once', runAt: NOW - 1000 });
  const claim = store.claimDue('g1', job.id, NOW, nextLocalOccurrence);
  assert.ok(claim);
  assert.equal(claim.status, 'claimed');
  assert.equal(store.claimDue('g1', job.id, NOW + 1000, nextLocalOccurrence), null);
  store.close();
  store = createStore(fileDir);
  const recovered = store.recoverInflight('g1', NOW + 2000);
  assert.equal(recovered.length, 1);
  assert.equal(store.occurrences('g1', job.id)[0].status, 'ambiguous');
  assert.equal(store.claimDue('g1', job.id, NOW + 3000, nextLocalOccurrence), null);
  store.close();
});

test('SQLite databases isolate guild settings, jobs, events, and occurrences', () => {
  const store = createStore(':memory:');
  try {
    store.setTimezone('g1', 'Asia/Riyadh', 'admin', NOW);
    store.setTimezone('g2', 'Europe/London', 'admin', NOW);
    const first = makeJob(store, 'g1', { localDateTime: '2026-01-01 15:00', timezone: store.timezone('g1') });
    assert.equal(store.timezone('g1'), 'Asia/Riyadh');
    assert.equal(store.timezone('g2'), 'Europe/London');
    assert.equal(store.get('g2', first.id), null);
    assert.equal(store.list('g2').length, 0);
    assert.equal(store.events('g2').length, 1); // its own timezone setting only
  } finally { store.close(); }
});

test('pause/resume preserve the scheduled occurrence and status changes are scoped', () => {
  const store = createStore(':memory:');
  try {
    const job = makeJob(store, 'g1', { recurrence: 'daily' });
    assert.equal(store.pause('g1', job.id, 'admin', NOW + 1).status, 'paused');
    assert.equal(store.due('g1', NOW + 999999).length, 0);
    assert.equal(store.resume('g1', job.id, 'admin', NOW + 2).status, 'active');
    assert.equal(store.get('g1', job.id).next_run_at, job.next_run_at);
    assert.equal(store.pause('g2', job.id, 'admin'), null);
    assert.deepEqual(store.events('g1', job.id).map((row) => row.action), ['created', 'paused', 'active']);
  } finally { store.close(); }
});

test('failed delivery is recorded and does not stop another due job from being sent', async () => {
  const store = createStore(':memory:');
  const logs = [];
  try {
    const { guild, textChannel } = mockGuild();
    const failing = textChannel('bad', { fail: true });
    const succeeding = textChannel('good');
    const first = makeJob(store, 'g1', { channelId: 'bad', runAt: NOW - 20 });
    const second = makeJob(store, 'g1', { channelId: 'good', runAt: NOW - 10 });
    const handlers = createScheduledMessageHandlers(store, { clock: () => NOW, log: async (...args) => { logs.push(args); return true; } });
    await handlers.processGuild(guild, NOW);
    assert.equal(store.occurrences('g1', first.id)[0].status, 'failed');
    assert.match(store.occurrences('g1', first.id)[0].error, /simulated send failure/);
    assert.equal(store.occurrences('g1', second.id)[0].status, 'delivered');
    assert.equal(succeeding.sent.length, 1);
    assert.equal(failing.sent.length, 0);
    assert.ok(logs.some((entry) => entry[2] === 'فشل تسليم رسالة مجدولة'));
    assert.ok(logs.some((entry) => entry[2] === 'تم تسليم رسالة مجدولة'));
  } finally { store.close(); }
});

test('deleted channel and missing send/embed permissions fail only their occurrences', async () => {
  const store = createStore(':memory:');
  try {
    const channels = new Map();
    const bot = { id: 'bot' };
    const guild = { id: 'g1', members: { me: bot }, channels: { fetch: async (id) => channels.get(id) || null } };
    const noPermissions = { id: 'nope', isTextBased: () => true, permissionsFor: () => ({ has: () => false }), send: async () => assert.fail('must not send') };
    channels.set('nope', noPermissions);
    const absent = makeJob(store, 'g1', { channelId: 'gone', runAt: NOW - 20 });
    const denied = makeJob(store, 'g1', { channelId: 'nope', embedTitle: 'عنوان', runAt: NOW - 10 });
    const handlers = createScheduledMessageHandlers(store, { clock: () => NOW });
    await handlers.processGuild(guild, NOW);
    assert.equal(store.occurrences('g1', absent.id)[0].status, 'failed');
    assert.match(store.occurrences('g1', denied.id)[0].error, /لا يملك/);
  } finally { store.close(); }
});

test('embed-only creation works and content-only edits preserve the next recurring occurrence', async () => {
  const store = createStore(':memory:');
  try {
    const { guild, textChannel } = mockGuild();
    const channel = textChannel('announcements');
    const handlers = createScheduledMessageHandlers(store, { clock: () => NOW });
    const invoke = async (sub, values = {}, expectFailure = false) => {
      const interaction = {
        commandName: 'scheduled', guild, guildId: guild.id, user: { id: 'admin' },
        memberPermissions: { has: (permission) => permission === P.Administrator },
        isChatInputCommand: () => true, inGuild: () => true,
        options: {
          getSubcommand: () => sub,
          getChannel: (name) => values[name] ?? null,
          getString: (name) => values[name] ?? null,
          getInteger: (name) => values[name] ?? null,
          getBoolean: (name) => values[name] ?? null,
        },
        deferReply: async () => {},
        editReply: async (payload) => { interaction.replyPayload = payload; return payload; },
      };
      await handlers.onInteraction(interaction);
      if (expectFailure) assert.match(interaction.replyPayload.content, /^❌/);
      else assert.doesNotMatch(interaction.replyPayload.content, /^❌/);
      return interaction;
    };
    await invoke('create', { channel, date_time: '2026-01-02 12:00', recurrence: 'daily', title: 'تنبيه', description: 'وصف' });
    const [job] = store.list(guild.id);
    assert.equal(job.text, '');
    await invoke('edit', { job_id: job.id, clear_embed: true }, true);
    await handlers.processGuild(guild, Date.UTC(2026, 0, 2, 12));
    assert.equal(channel.sent[0].content, undefined);
    assert.equal(channel.sent[0].embeds[0].data.title, 'تنبيه');

    const beforeEdit = store.get(guild.id, job.id);
    assert.equal(beforeEdit.next_local_datetime, '2026-01-03 12:00');
    await invoke('edit', { job_id: job.id, text: 'نص مضاف لاحقًا' });
    const afterEdit = store.get(guild.id, job.id);
    assert.equal(afterEdit.next_local_datetime, beforeEdit.next_local_datetime);
    assert.equal(afterEdit.next_run_at, beforeEdit.next_run_at);
    assert.equal(afterEdit.text, 'نص مضاف لاحقًا');
  } finally { store.close(); }
});

test('slash command stays inside Discord subcommand/option limits and handlers enforce admin permissions', async () => {
  const json = command.toJSON();
  assert.equal(json.name, 'scheduled');
  assert.equal(json.options.length, 9);
  assert.ok(json.options.every((sub) => (sub.options || []).length <= 25));
  assert.ok(json.options.every((sub) => (sub.options || []).every((option) => option.name.length <= 32 && option.description.length <= 100)));
  const store = createStore(':memory:');
  try {
    const handlers = createScheduledMessageHandlers(store);
    let response;
    const interaction = { commandName: 'scheduled', guild: { id: 'g1' }, inGuild: () => true, isChatInputCommand: () => true,
      memberPermissions: { has: () => false }, reply: async (payload) => { response = payload; },
      options: { getSubcommand: () => 'list' } };
    await handlers.onInteraction(interaction);
    assert.match(response.content, /Administrator/);
  } finally { store.close(); }
});

test('أمر التفاصيل يعرض محتوى المهمة وحالة آخر مناسبة إرسال', async (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const job = makeJob(store, 'g1', { text: 'إعلان تجريبي', runAt: NOW - 1000 });
  const occurrence = store.claimDue('g1', job.id, NOW, nextLocalOccurrence);
  store.finishOccurrence('g1', occurrence.id, 'failed', { error: 'send failed' }, NOW + 1);
  const handlers = createScheduledMessageHandlers(store, { clock: () => NOW });
  const interaction = {
    commandName: 'scheduled', guild: { id: 'g1' }, inGuild: () => true, isChatInputCommand: () => true,
    memberPermissions: { has: (permission) => permission === P.Administrator },
    options: { getSubcommand: () => 'details', getInteger: () => job.id },
    deferReply: async () => {}, editReply: async (payload) => { interaction.replyPayload = payload; return payload; },
  };
  await handlers.onInteraction(interaction);
  assert.match(interaction.replyPayload.content, /إعلان تجريبي/);
  assert.match(interaction.replyPayload.content, /failed — send failed/);
});
