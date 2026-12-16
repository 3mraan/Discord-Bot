const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { PermissionFlagsBits: P } = require('discord.js');
const { createStore } = require('../suggestions/store');
const { command } = require('../suggestions/commands');
const { createSuggestionHandlers } = require('../suggestions');

function temporaryStore(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'suggestions-test-'));
  const file = path.join(dir, 'suggestions.db');
  let store = createStore(file);
  t.after(() => { try { store.close(); } catch {} rmSync(dir, { recursive: true, force: true }); });
  return { get store() { return store; }, reopen() { store.close(); store = createStore(file); return store; } };
}
const proposalData = (overrides = {}) => ({ channelId: 'channel-1', title: 'فكرة مفيدة', details: 'شرح الفكرة', createdBy: 'member-1', ...overrides });
function published(store, guildId = 'guild-1', overrides = {}, now = 1000) {
  const draft = store.createProposal(guildId, proposalData(overrides), now);
  return store.publishProposal(guildId, draft.id, draft.channel_id, `message-${draft.id}`, now + 1);
}

function world() {
  const messages = new Map();
  let seq = 0;
  const channel = {
    id: 'channel-1', isTextBased: () => true, permissionsFor: () => ({ has: () => true }),
    messages: { fetch: async (id) => messages.get(id) || null },
    send: async (payload) => {
      const id = `message-${++seq}`;
      const message = { id, payload, replies: [], edit: async (next) => { message.payload = { ...message.payload, ...next }; return message; },
        reply: async (replyPayload) => { message.replies.push(replyPayload); return replyPayload; } };
      messages.set(id, message); return message;
    },
  };
  const members = new Map();
  const bot = { id: 'bot', permissions: { has: () => true } };
  const guild = { id: 'guild-1', members: { me: bot, fetch: async (id) => members.get(id) || null, fetchMe: async () => bot },
    channels: { cache: new Map([[channel.id, channel]]), fetch: async (id) => id === channel.id ? channel : null },
    roles: { cache: new Map([['reviewers', { id: 'reviewers' }]]), fetch: async (id) => id === 'reviewers' ? { id } : null } };
  return { guild, channel, messages };
}
function commandInteraction({ guild, sub, options = {}, admin = false, roles = [] }) {
  const interaction = {
    guild, guildId: guild.id, user: { id: 'actor-1', bot: false }, commandName: 'suggestion',
    member: { permissions: { has: (permission) => admin && permission === P.Administrator }, roles: { cache: { has: (role) => roles.includes(role) } } },
    memberPermissions: { has: (permission) => admin && permission === P.Administrator },
    options: {
      getSubcommand: () => sub,
      getString: (key, required) => options[key] ?? (required ? null : null),
      getInteger: (key) => options[key] ?? null,
      getBoolean: (key) => options[key] ?? null,
      getChannel: (key) => options[key] ?? null,
      getRole: (key) => options[key] ?? null,
    },
    inGuild: () => true, isButton: () => false, isChatInputCommand: () => true,
    deferReply: async () => {}, reply: async (payload) => { interaction.replyPayload = payload; },
    editReply: async (payload) => { interaction.replyPayload = payload; return payload; },
  };
  return interaction;
}
function voteInteraction({ guild, channel, message, id, vote = 'approve', userId = 'user-1' }) {
  const interaction = { customId: `suggestion:vote:${vote}:${id}`, guildId: guild.id, guild, channelId: channel.id, message,
    user: { id: userId, bot: false }, inGuild: () => true, isButton: () => true, isChatInputCommand: () => false,
    deferReply: async () => {}, editReply: async (payload) => { interaction.replyPayload = payload; return payload; } };
  return interaction;
}

test('تعريف /suggestion شامل ولا يقيد الإرسال، مع خيارات تحت حد Discord', () => {
  const json = command.toJSON();
  assert.equal(json.name, 'suggestion');
  assert.deepEqual(json.options.map((option) => option.name), ['submit', 'list', 'view', 'configure', 'settings', 'reset', 'review', 'reply', 'close', 'delete']);
  assert.notEqual(json.default_member_permissions, String(P.Administrator));
  assert.ok(json.options.every((option) => (option.options || []).length <= 25));
  assert.ok(json.options.find((option) => option.name === 'submit').options.length <= 25);
});

test('الإعدادات والمقترحات محفوظة ومستقلة بين السيرفرات بعد إعادة فتح SQLite', (t) => {
  const temp = temporaryStore(t);
  const store = temp.store;
  store.saveConfig('guild-a', { enabled: true, channelId: 'channel-a', reviewerRoleId: 'role-a' }, 'admin-a', 50);
  store.saveConfig('guild-b', { enabled: false, channelId: 'channel-b', reviewerRoleId: null }, 'admin-b', 60);
  const a = published(store, 'guild-a');
  const b = published(store, 'guild-b');
  store.recordVote('guild-a', a.id, 'user-1', 'approve', 100);
  const reopened = temp.reopen();
  assert.deepEqual(reopened.getConfig('guild-a'), { enabled: true, channelId: 'channel-a', reviewerRoleId: 'role-a',
    resultsChannelId: null, messageTemplate: null, updatedAt: 50 });
  assert.equal(reopened.getConfig('guild-b').enabled, false);
  assert.equal(reopened.get('guild-a', a.id).title, 'فكرة مفيدة');
  assert.equal(reopened.get('guild-b', a.id), null);
  assert.equal(reopened.voteCounts('guild-a', a.id).approve, 1);
  assert.equal(reopened.voteCounts('guild-b', b.id).total, 0);
  assert.ok(reopened.events('guild-a').some((event) => event.action === 'config_changed'));
});

test('ترحيل إعدادات قاعدة قديمة يضيف الحقول الجديدة مع الاحتفاظ بالقيم السابقة', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'suggestions-migration-'));
  const file = path.join(dir, 'suggestions.db');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const oldDb = new DatabaseSync(file);
  oldDb.exec(`CREATE TABLE suggestion_config (
    guild_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, channel_id TEXT,
    reviewer_role_id TEXT, updated_at INTEGER NOT NULL
  )`);
  oldDb.prepare('INSERT INTO suggestion_config VALUES (?, ?, ?, ?, ?)')
    .run('legacy-guild', 1, 'old-channel', 'old-reviewer', 123);
  oldDb.close();

  const store = createStore(file);
  t.after(() => store.close());
  assert.deepEqual(store.getConfig('legacy-guild'), { enabled: true, channelId: 'old-channel',
    reviewerRoleId: 'old-reviewer', resultsChannelId: null, messageTemplate: null, updatedAt: 123 });
  store.saveConfig('legacy-guild', { enabled: true, channelId: 'old-channel', reviewerRoleId: 'old-reviewer',
    resultsChannelId: 'results', messageTemplate: 'اقتراح من {user}' }, 'admin', 456);
  assert.equal(store.getConfig('legacy-guild').resultsChannelId, 'results');
});

test('التصويت فريد ذريًا لكل مستخدم ولكل مقترح ولا يتكرر في المحاولات المتزامنة', (t) => {
  const store = temporaryStore(t).store;
  const first = published(store, 'guild-1');
  const second = published(store, 'guild-1');
  const results = Array.from({ length: 12 }, (_, i) => store.recordVote('guild-1', first.id, 'same-user', i % 2 ? 'reject' : 'approve', 2000 + i));
  assert.equal(results.filter((result) => result.status === 'voted').length, 1);
  assert.equal(results.filter((result) => result.status === 'duplicate').length, 11);
  assert.equal(store.voteCounts('guild-1', first.id).total, 1);
  assert.equal(store.recordVote('guild-1', second.id, 'same-user', 'reject', 3000).status, 'voted');
  assert.equal(store.voteCounts('guild-1', second.id).reject, 1);
  assert.equal(store.recordVote('guild-2', first.id, 'someone', 'approve').status, 'unavailable');
  assert.equal(store.events('guild-1', first.id).filter((event) => event.action === 'voted').length, 1);
});

test('دورة الحالة تحفظ ملاحظات وأحداثًا، والتصويت يغلق دون إسقاط الأعداد', (t) => {
  const store = temporaryStore(t).store;
  const proposal = published(store);
  assert.equal(store.setStatus('guild-1', proposal.id, 'review', 'reviewer', 'قيد الدراسة', 2000).status, 'review');
  assert.equal(store.recordVote('guild-1', proposal.id, 'voter', 'approve', 2500).status, 'voted');
  assert.equal(store.closeVoting('guild-1', proposal.id, 'admin', 3000).voting_closed, 1);
  assert.equal(store.recordVote('guild-1', proposal.id, 'late-voter', 'reject', 3500).status, 'closed');
  assert.equal(store.setStatus('guild-1', proposal.id, 'accepted', 'reviewer', 'تم اعتمادها', 4000).status_reason, 'تم اعتمادها');
  assert.equal(store.voteCounts('guild-1', proposal.id).approve, 1);
  assert.deepEqual(store.events('guild-1', proposal.id).map((event) => event.action), ['created', 'published', 'status_changed', 'voted', 'voting_closed', 'status_changed']);
  const finalized = published(store, 'guild-1', { title: 'قرار نهائي' }, 6000);
  assert.equal(store.setStatus('guild-1', finalized.id, 'rejected', 'reviewer', 'مرفوض', 7000).voting_closed, 1);
  assert.equal(store.recordVote('guild-1', finalized.id, 'late-voter', 'approve', 8000).status, 'closed');
  assert.throws(() => store.setStatus('guild-1', proposal.id, 'invalid', 'admin'), /حالة المقترح/);
});

test('الإخفاء ناعم: يختفي من القوائم والتصويت، لكنه يبقى محفوظًا مع الأحداث والأصوات', (t) => {
  const store = temporaryStore(t).store;
  const proposal = published(store);
  store.recordVote('guild-1', proposal.id, 'voter', 'reject', 2000);
  assert.equal(store.softDelete('guild-1', proposal.id, 'admin', 'مخالفة', 3000).delete_reason, 'مخالفة');
  assert.equal(store.get('guild-1', proposal.id), null);
  assert.equal(store.list('guild-1').length, 0);
  assert.equal(store.recordVote('guild-1', proposal.id, 'late', 'approve', 4000).status, 'unavailable');
  assert.equal(store.get('guild-1', proposal.id, { includeDeleted: true }).deleted_by, 'admin');
  assert.equal(store.voteCounts('guild-1', proposal.id).reject, 1);
  assert.ok(store.events('guild-1', proposal.id).some((event) => event.action === 'soft_deleted'));
  assert.equal(store.softDelete('guild-1', proposal.id, 'admin'), null);
});

test('الإرسال والنشر يضبطان Embed والأزرار؛ التصويت يحدث العدد ويرفض التكرار', async (t) => {
  const store = temporaryStore(t).store;
  const { guild, channel, messages } = world();
  store.saveConfig(guild.id, { enabled: true, channelId: channel.id, reviewerRoleId: 'reviewers' }, 'admin');
  const handlers = createSuggestionHandlers(store, { log: async () => true, clock: () => 5000 });
  const submit = commandInteraction({ guild, sub: 'submit', options: { title: 'تحسين النادي', details: 'إضافة مصدر مياه' } });
  await handlers.onInteraction(submit);
  const [proposal] = store.list(guild.id);
  assert.ok(proposal);
  assert.match(submit.replyPayload.content, /تم إرسال مقترحك/);
  const message = messages.get(proposal.message_id);
  assert.equal(message.payload.embeds[0].data.title, '💡 تحسين النادي');
  assert.equal(message.payload.components[0].components[0].data.custom_id, `suggestion:vote:approve:${proposal.id}`);
  const one = voteInteraction({ guild, channel, message, id: proposal.id, userId: 'member-voter' });
  const two = voteInteraction({ guild, channel, message, id: proposal.id, userId: 'member-voter' });
  await Promise.all([handlers.onInteraction(one), handlers.onInteraction(two)]);
  assert.equal(store.voteCounts(guild.id, proposal.id).approve, 1);
  assert.ok([one.replyPayload.content, two.replyPayload.content].some((text) => /صوّت بالفعل/.test(text)));
  assert.match(message.payload.embeds[0].data.fields.find((field) => field.name === 'التصويت').value, /مؤيد: \*\*1\*\*/);
});

test('المراجع يستطيع تغيير الحالة لكن لا يستطيع الإعداد أو الإخفاء؛ الإدارة وحدها تغلق وتخفي', async (t) => {
  const store = temporaryStore(t).store;
  const { guild } = world();
  store.saveConfig(guild.id, { enabled: true, channelId: 'channel-1', reviewerRoleId: 'reviewers' }, 'admin');
  const proposal = published(store);
  const handlers = createSuggestionHandlers(store);
  const review = commandInteraction({ guild, sub: 'review', roles: ['reviewers'], options: { id: proposal.id, status: 'review', reason: 'يُدرس' } });
  await handlers.onInteraction(review);
  assert.equal(store.get(guild.id, proposal.id).status, 'review');
  const denied = commandInteraction({ guild, sub: 'delete', roles: ['reviewers'], options: { id: proposal.id, reason: 'x' } });
  await handlers.onInteraction(denied);
  assert.match(denied.replyPayload.content, /Administrator/);
  assert.equal(store.get(guild.id, proposal.id).deleted_at, null);
  const close = commandInteraction({ guild, sub: 'close', admin: true, options: { id: proposal.id } });
  await handlers.onInteraction(close);
  assert.equal(store.get(guild.id, proposal.id).voting_closed, 1);
  const deletion = commandInteraction({ guild, sub: 'delete', admin: true, options: { id: proposal.id, reason: 'أزيل' } });
  await handlers.onInteraction(deletion);
  assert.equal(store.get(guild.id, proposal.id), null);
  assert.ok(store.events(guild.id, proposal.id).some((event) => event.action === 'soft_deleted'));
});

test('إعدادات روم النتائج والنص المخصص والردود الإدارية محفوظة وتعمل لكل سيرفر', async (t) => {
  const store = temporaryStore(t).store;
  const { guild, channel, messages } = world();
  const handlers = createSuggestionHandlers(store, { log: async () => true, clock: () => 6000 });
  const configured = commandInteraction({ guild, sub: 'configure', admin: true, options: {
    enabled: true, channel, results_channel: channel, message: 'فكرة من {user} رقم {id}',
  } });
  await handlers.onInteraction(configured);
  assert.deepEqual(store.getConfig(guild.id), { enabled: true, channelId: channel.id, reviewerRoleId: null,
    resultsChannelId: channel.id, messageTemplate: 'فكرة من {user} رقم {id}', updatedAt: 6000 });

  const submit = commandInteraction({ guild, sub: 'submit', options: { title: 'مقترح', details: 'تفاصيل' } });
  await handlers.onInteraction(submit);
  const [proposal] = store.list(guild.id);
  const original = messages.get(proposal.message_id);
  assert.match(original.payload.content, new RegExp(`فكرة من عضو رقم ${proposal.id}`));

  const review = commandInteraction({ guild, sub: 'review', admin: true, options: { id: proposal.id, status: 'accepted', reason: 'مقبول' } });
  await handlers.onInteraction(review);
  assert.equal(original.payload.components[0].components.every((button) => button.data.disabled), true);
  assert.ok([...messages.values()].some((message) => message.payload.embeds?.[0]?.data.title === `نتيجة المقترح #${proposal.id}`));

  const reply = commandInteraction({ guild, sub: 'reply', admin: true, options: { id: proposal.id, text: 'سنبدأ التنفيذ قريبًا.' } });
  await handlers.onInteraction(reply);
  assert.equal(store.comments(guild.id, proposal.id)[0].body, 'سنبدأ التنفيذ قريبًا.');
  assert.equal(original.replies.length, 1);

  const reset = commandInteraction({ guild, sub: 'reset', admin: true });
  await handlers.onInteraction(reset);
  assert.deepEqual(store.getConfig(guild.id), { enabled: false, channelId: null, reviewerRoleId: null,
    resultsChannelId: null, messageTemplate: null, updatedAt: 6000 });
});
