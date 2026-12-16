const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { PermissionFlagsBits: P } = require('discord.js');
const { createStore } = require('../tickets/store');
const { createTicketHandlers, safeName } = require('../tickets');
const { command } = require('../tickets/commands');

function temporaryStore(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'tickets-test-'));
  const file = path.join(dir, 'tickets.db');
  let store = createStore(file);
  t.after(() => { try { store.close(); } catch {} rmSync(dir, { recursive: true, force: true }); });
  return { file, get store() { return store; }, reopen() { store.close(); store = createStore(file); return store; } };
}

function setupConfig(store, guildId = 'guild-1') {
  const config = store.ensureConfig(guildId);
  config.enabled = true;
  config.mode = 'channel';
  config.maxOpenPerUser = 1;
  store.saveConfig(guildId, config);
}

function makeGuild() {
  const sent = [];
  const created = [];
  const channelsById = new Map();
  const bot = { id: 'bot-1', permissions: { has: () => true } };
  const guild = {
    id: 'guild-1', ownerId: 'owner-1', name: 'Test Guild', members: {
      me: bot,
      fetch: async (id) => ({ id, user: { id, username: 'Member One' }, roles: { cache: new Map() }, permissions: { has: () => false } }),
    }, roles: { cache: { has: () => false } },
    channels: {
      fetch: async (id) => channelsById.get(id) || null,
      create: async (options) => {
        const channel = { id: `channel-${sent.length + 1}`, type: 0, options, permissionOverwrites: { edit: async () => {}, delete: async () => {} },
          send: async (payload) => { sent.push(payload); return { id: `message-${sent.length}` }; }, delete: async () => { channel.deleted = true; } };
        channelsById.set(channel.id, channel);
        created.push({ channel, options });
        return channel;
      },
    },
    client: { users: { fetch: async () => null } },
  };
  return { guild, sent, created, removeChannel: (id) => channelsById.delete(id) };
}

test('تعريف أمر Slash يضم المجموعات المطلوبة وخيارات Discord الأصلية للروم والرتبة', () => {
  const json = command.toJSON();
  assert.equal(json.name, 'tickets');
  assert.deepEqual(json.options.map((group) => group.name), ['setup', 'types', 'panels', 'ticket']);
  const setup = json.options.find((group) => group.name === 'setup');
  const mode = setup.options.find((sub) => sub.name === 'mode');
  assert.ok(mode.options.some((option) => option.name === 'channel' && option.type === 7));
  assert.ok(mode.options.some((option) => option.name === 'category' && option.type === 7));
  assert.ok(setup.options.find((sub) => sub.name === 'support-role').options.some((option) => option.type === 8));
  assert.ok(json.options.every((group) => group.options.length <= 25));
});

test('الإعدادات والأنواع واللوحات والتذاكر مستقلة حسب السيرفر ومحفوظة بعد إعادة فتح SQLite', (t) => {
  const temp = temporaryStore(t);
  const a = temp.store;
  setupConfig(a, 'guild-a');
  const config = a.getConfig('guild-a');
  config.staffRoles = ['role-staff']; config.ticketCategoryId = 'category-a'; config.maxOpenPerUser = 3;
  a.saveConfig('guild-a', config);
  a.addType('guild-a', { key: 'support', label: 'الدعم الفني', buttonLabel: 'افتح طلبًا', description: 'مساعدة', supportRoleId: 'role-special' });
  a.addType('guild-b', { key: 'report', label: 'بلاغ', buttonLabel: 'إبلاغ' });
  const panel = a.createPanel('guild-a', { title: 'تواصل معنا', description: 'اختر نوع الطلب', color: '#123456' });
  const ticket = a.reserveTicket('guild-a', 'member-a', a.getType('guild-a', 'support'), 1000);
  a.setTicketChannel(ticket.id, 'ticket-channel-a');
  const reopened = temp.reopen();
  assert.equal(reopened.getConfig('guild-a').maxOpenPerUser, 3);
  assert.deepEqual(reopened.getConfig('guild-a').staffRoles, ['role-staff']);
  assert.equal(reopened.getConfig('guild-b').ticketCategoryId, null);
  assert.equal(reopened.getType('guild-a', 'support').support_role_id, 'role-special');
  assert.equal(reopened.getType('guild-b', 'support') || null, null);
  assert.equal(reopened.getPanel('guild-a', panel.id).typeKeys.includes('support'), true);
  assert.equal(reopened.getTicket('guild-a', 'ticket-channel-a').type_label, 'الدعم الفني');
});

test('فتح التذكرة يطبق الحد المتزامن مرة واحدة ويخزن القناة كحالة مفتوحة', async (t) => {
  const temp = temporaryStore(t); const store = temp.store; setupConfig(store);
  store.addType('guild-1', { key: 'support', label: 'الدعم الفني', buttonLabel: 'الدعم' });
  const panel = store.createPanel('guild-1', { title: 'مركز الدعم', description: 'اختر نوع الطلب' });
  const { guild, sent, created } = makeGuild();
  const handlers = createTicketHandlers(store, { log: async () => true, clock: () => 123456 });
  const results = await Promise.allSettled([
    handlers.createTicket(guild, { id: 'user-1' }, store.getType('guild-1', 'support'), panel),
    handlers.createTicket(guild, { id: 'user-1' }, store.getType('guild-1', 'support'), panel),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
  const rows = store.listTickets('guild-1', 'open');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].user_id, 'user-1');
  assert.equal(rows[0].status, 'open');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].allowedMentions.users[0], 'user-1');
  assert.ok(created[0].options.permissionOverwrites.some((o) => o.id === guild.id && o.deny.includes(P.ViewChannel)));
  assert.ok(created[0].options.permissionOverwrites.some((o) => o.id === 'user-1' && o.allow.includes(P.ViewChannel)));
});

test('القناة المحذوفة يدويًا لا تُحسب كتذكرة مفتوحة ولا تمنع إعادة الفتح', async (t) => {
  const store = temporaryStore(t).store; setupConfig(store);
  store.addType('guild-1', { key: 'support', label: 'الدعم' });
  const panel = store.createPanel('guild-1', { title: 'الدعم', description: 'اختر نوع الطلب' });
  const { guild, created, removeChannel } = makeGuild();
  const handlers = createTicketHandlers(store, { log: async () => true });
  const first = await handlers.createTicket(guild, { id: 'user-1' }, store.getType('guild-1', 'support'), panel);
  removeChannel(first.channel_id);
  const second = await handlers.createTicket(guild, { id: 'user-1' }, store.getType('guild-1', 'support'), panel);
  assert.equal(store.getTicketById(first.id).status, 'deleted');
  assert.equal(second.status, 'open');
  assert.notEqual(second.id, first.id);
  assert.equal(created.length, 2);
});

test('عمليات Claim وUnclaim وClose وReopen وDelete ذريّة وتحتفظ بالسجل', (t) => {
  const store = temporaryStore(t).store; setupConfig(store);
  store.addType('guild-1', { key: 'support', label: 'الدعم' });
  const ticket = store.reserveTicket('guild-1', 'member', store.getType('guild-1', 'support'));
  store.setTicketChannel(ticket.id, 'channel-1');
  assert.equal(store.claimTicket(ticket.id, 'staff-1'), true);
  assert.equal(store.claimTicket(ticket.id, 'staff-2'), false);
  assert.equal(store.unclaimTicket(ticket.id, 'staff-2'), false);
  assert.equal(store.unclaimTicket(ticket.id, 'staff-1'), true);
  assert.equal(store.closeTicket(ticket.id, 'member', 2000), true);
  assert.equal(store.closeTicket(ticket.id, 'member', 3000), false);
  assert.equal(store.reopenTicket(ticket.id), true);
  assert.equal(store.closeTicket(ticket.id, 'staff-1', 4000), true);
  store.markDeleted(ticket.id);
  assert.equal(store.getTicketById(ticket.id).status, 'deleted');
  assert.equal(store.listTickets('guild-1', 'all').length, 1);
});

test('لا يُحذف نوع له تذاكر مفتوحة، ويمكن حذفه بعد الإغلاق مع بقاء التاريخ', (t) => {
  const store = temporaryStore(t).store; setupConfig(store);
  const type = store.addType('guild-1', { key: 'question', label: 'استفسار' });
  const ticket = store.reserveTicket('guild-1', 'member', type);
  store.setTicketChannel(ticket.id, 'channel-1');
  assert.equal(store.removeType('guild-1', 'question'), false);
  store.closeTicket(ticket.id, 'member');
  assert.equal(store.removeType('guild-1', 'question'), true);
  assert.equal(store.getTicketById(ticket.id).type_label, 'استفسار');
});

test('عضو غير مخوّل لا يستطيع حذف تذكرة من زر التحكم', async (t) => {
  const store = temporaryStore(t).store; setupConfig(store);
  store.addType('guild-1', { key: 'support', label: 'الدعم' });
  const panel = store.createPanel('guild-1', { title: 'الدعم', description: 'اختر نوع الطلب' });
  const { guild, created } = makeGuild();
  const handlers = createTicketHandlers(store, { log: async () => true });
  const ticket = await handlers.createTicket(guild, { id: 'owner-of-ticket' }, store.getType('guild-1', 'support'), panel);
  const member = { id: 'intruder', roles: { cache: new Map() }, permissions: { has: () => false } };
  await assert.rejects(handlers.doTicketAction({ guild, user: { id: 'intruder', tag: 'intruder' }, channel: created[0].channel,
    member }, ticket, 'delete'), /فريق الدعم فقط/);
  assert.equal(created[0].channel.deleted, undefined);
  assert.equal(store.getTicketById(ticket.id).status, 'open');
});

test('نسخة HTML تهرّب محتوى الرسائل وتعرض المرفقات دون تنفيذ HTML المرسل', async (t) => {
  const store = temporaryStore(t).store;
  const handlers = createTicketHandlers(store, { log: async () => true });
  const message = { content: '<script>alert(1)</script> & hello', createdTimestamp: 1234,
    author: { username: 'Member', displayAvatarURL: () => 'https://cdn.example/avatar.png' },
    member: { displayName: 'العضو' }, attachments: new Map([['a', { url: 'https://cdn.example/file.png', name: 'image.png' }]]) };
  const collection = new Map([['m1', message]]); collection.last = () => message;
  const channel = { messages: { fetch: async () => collection } };
  const { buffer, count } = await handlers.transcriptBuffer({ id: 7, type_label: 'دعم', status: 'closed', user_id: 'user-1' }, channel);
  const html = buffer.toString('utf8');
  assert.equal(count, 1);
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('image.png'));
});

test('تنظيف أسماء القنوات آمن ومتوافق مع Discord', () => {
  assert.equal(safeName('طلب دعم عربي!'), 'member');
  assert.match(safeName('My Request #2'), /^[a-z0-9-]+$/);
});
