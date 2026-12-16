const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PermissionFlagsBits: P } = require('discord.js');
const { createStore } = require('../reaction-roles/store');
const { command } = require('../reaction-roles/commands');
const { createReactionRoleHandlers } = require('../reaction-roles');

const ROLE_A = '10000000000000001';
const ROLE_B = '10000000000000002';
const ROLE_C = '10000000000000003';
const ROLE_D = '10000000000000004';
const ROLE_ADMIN = '10000000000000005';
const ROLE_HIGH = '10000000000000006';

function world() {
  const roles = new Map();
  const addRole = (id, name, position, bits = 0n, managed = false) => {
    const role = { id, name, position, managed, permissions: { bitfield: bits }, mention: `<@&${id}>` };
    roles.set(id, role);
    return role;
  };
  addRole(ROLE_A, 'Alpha', 2);
  addRole(ROLE_B, 'Beta', 3);
  addRole(ROLE_C, 'Gamma', 4);
  addRole(ROLE_D, 'Delta', 5);
  addRole(ROLE_ADMIN, 'Admin', 6, P.Administrator);
  addRole(ROLE_HIGH, 'Higher than bot', 11);
  const members = new Map();
  const bot = { id: 'bot-1', permissions: { has: (permission) => permission === P.ManageRoles || Array.isArray(permission) },
    roles: { highest: { comparePositionTo: (role) => 10 - role.position } } };
  const guild = {
    id: 'guild-1', ownerId: 'owner-1',
    roles: { cache: roles, fetch: async (id) => roles.get(id) || null },
    members: {
      me: bot,
      fetchMe: async () => bot,
      fetch: async (id) => members.get(id) || null,
    },
    channels: { fetch: async () => null },
  };
  function join(id = 'member-1') {
    const cache = new Map();
    const member = {
      id, guild, roles: { cache,
        add: async (role) => { cache.set(role.id, role); return member; },
        remove: async (role) => { cache.delete(role.id); return member; } },
    };
    members.set(id, member);
    return member;
  }
  return { guild, roles, addRole, join };
}

function addEntry(store, panelId, roleId, name, options = {}) {
  return store.addRole('guild-1', panelId, { roleId, name, label: options.label || name,
    description: options.description || '', emoji: options.emoji || null,
    exclusiveGroup: options.exclusiveGroup || null, adminApproved: options.adminApproved || false });
}

function makeCommandInteraction(worldRef, panelId, roleId, { actor = 'owner-1', allowAdmin = false } = {}) {
  return {
    guild: worldRef.guild, guildId: worldRef.guild.id,
    user: { id: actor },
    options: {
      getSubcommandGroup: () => 'roles', getSubcommand: () => 'add',
      getInteger: (name) => name === 'panel_id' ? panelId : null,
      getRole: (name) => name === 'role' ? worldRef.roles.get(roleId) : null,
      getString: (name) => ({ name: 'Admin role', label: 'Get admin', description: '', emoji: null, exclusive_group: null })[name] ?? null,
      getBoolean: (name) => name === 'allow_admin' ? allowAdmin : null,
    },
  };
}

function temporaryFile(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reaction-roles-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'reaction-roles.db');
}

test('Slash Command يضم مجموعات اللوحات والرتب والنظام وخيارات اختيار Discord الأصلية', () => {
  const json = command.toJSON();
  assert.equal(json.name, 'reactionroles');
  assert.deepEqual(json.options.map((group) => group.name), ['panels', 'roles', 'system']);
  const roleAdd = json.options.find((group) => group.name === 'roles').options.find((sub) => sub.name === 'add');
  assert.ok(roleAdd.options.some((option) => option.name === 'role' && option.type === 8));
  const send = json.options.find((group) => group.name === 'panels').options.find((sub) => sub.name === 'send');
  assert.ok(send.options.some((option) => option.name === 'channel' && option.type === 7));
  assert.ok(json.options.every((group) => group.options.length <= 25));
});

test('البيانات مستقلة لكل سيرفر وتُستعاد اللوحات والرتب بعد إعادة فتح SQLite', (t) => {
  const file = temporaryFile(t);
  let store = createStore(file);
  store.setEnabled('guild-1', true, 100);
  const panel = store.createPanel('guild-1', { name: 'Gaming', title: 'اختر رتبتك', description: 'لوحة', color: '#123456', mode: 'select', maxRoles: 3 }, 101);
  addEntry(store, panel.id, ROLE_A, 'لاعب', { description: 'ألعاب' });
  store.setPanelMessage('guild-1', panel.id, 'channel-1', 'message-1', 102);
  store.createPanel('guild-2', { name: 'Other', title: 'Other', description: 'Other' });
  store.close();
  store = createStore(file);
  t.after(() => store.close());
  const saved = store.getPanel('guild-1', panel.id);
  assert.equal(store.getConfig('guild-1').enabled, true);
  assert.equal(saved.mode, 'select');
  assert.equal(saved.max_roles, 3);
  assert.equal(saved.message_id, 'message-1');
  assert.equal(saved.roles[0].name, 'لاعب');
  assert.equal(store.getConfig('guild-2').enabled, false);
  assert.equal(store.listPanels('guild-2').length, 1);
  assert.equal(store.listPanels('guild-1').length, 1);
});

test('مكونات الأزرار وقائمة الاختيار تُبنى مع نصوصها وحد الاختيار المحدد', (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const panel = store.createPanel('guild-1', { name: 'Board', title: 'Roles', description: 'Choose', mode: 'buttons', maxRoles: 2 });
  addEntry(store, panel.id, ROLE_A, 'Gamer', { label: 'Gaming', description: 'For games', emoji: '🎮' });
  addEntry(store, panel.id, ROLE_B, 'Artist', { label: 'Art' });
  const handlers = createReactionRoleHandlers(store, { log: async () => true });
  let current = store.getPanel('guild-1', panel.id);
  const buttons = handlers.componentsForPanel(current);
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].components.length, 2);
  const gaming = buttons[0].components.find((component) => component.data.label === 'Gaming');
  assert.ok(gaming);
  assert.equal(gaming.data.emoji.name, '🎮');
  store.updatePanel('guild-1', panel.id, { mode: 'select', maxRoles: 2 });
  current = store.getPanel('guild-1', panel.id);
  const menus = handlers.componentsForPanel(current);
  assert.equal(menus.length, 1);
  assert.equal(menus[0].components[0].data.max_values, 2);
  assert.equal(menus[0].components[0].options.length, 2);
});

test('الأعضاء يبدّلون الرتبة، مع احترام الحد الأقصى والمجموعات الحصرية', async (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  store.setEnabled('guild-1', true);
  const panel = store.createPanel('guild-1', { name: 'Choices', title: 'Choose', description: 'Pick', mode: 'select', maxRoles: 2 });
  addEntry(store, panel.id, ROLE_A, 'Alpha', { exclusiveGroup: 'tier' });
  addEntry(store, panel.id, ROLE_B, 'Beta', { exclusiveGroup: 'tier' });
  addEntry(store, panel.id, ROLE_C, 'Gamma');
  addEntry(store, panel.id, ROLE_D, 'Delta');
  const worldRef = world();
  const member = worldRef.join();
  const handlers = createReactionRoleHandlers(store, { log: async () => true });
  const interaction = { guild: worldRef.guild, guildId: 'guild-1', user: { id: member.id } };
  assert.match(await handlers.applySelection(interaction, panel.id, [ROLE_A, ROLE_C]), /أُضيفت/);
  assert.equal(member.roles.cache.size, 2);
  await assert.rejects(handlers.applySelection(interaction, panel.id, [ROLE_B]), /المجموعة الحصرية/);
  await assert.rejects(handlers.applySelection(interaction, panel.id, [ROLE_D]), /الحد الأقصى/);
  await handlers.applySelection(interaction, panel.id, [ROLE_A]);
  assert.equal(member.roles.cache.has(ROLE_A), false, 'إعادة اختيار الرتبة تزيلها');
  await handlers.applySelection(interaction, panel.id, [ROLE_B]);
  assert.equal(member.roles.cache.has(ROLE_B), true);
});

test('الرتبة الإدارية تتطلب موافقة المالك الصريحة عند إضافتها، وغير المالك ممنوع', async (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const panel = store.createPanel('guild-1', { name: 'Admin', title: 'Admin', description: 'Admin' });
  const worldRef = world();
  const handlers = createReactionRoleHandlers(store, { log: async () => true });
  await assert.rejects(handlers.runCommand(makeCommandInteraction(worldRef, panel.id, ROLE_ADMIN)), /موافقة المالك الصريحة/);
  await assert.rejects(handlers.runCommand(makeCommandInteraction(worldRef, panel.id, ROLE_ADMIN, { actor: 'moderator' , allowAdmin: true })), /مالك السيرفر فقط/);
  await handlers.runCommand(makeCommandInteraction(worldRef, panel.id, ROLE_ADMIN, { allowAdmin: true }));
  assert.equal(store.getRole('guild-1', panel.id, ROLE_ADMIN).admin_approved, 1);
  store.setEnabled('guild-1', true);
  const member = worldRef.join();
  const result = await handlers.applySelection({ guild: worldRef.guild, user: { id: member.id } }, panel.id, [ROLE_ADMIN]);
  assert.match(result, /أُضيفت/);
  assert.equal(member.roles.cache.has(ROLE_ADMIN), true);
});

test('فحص الهرمية والصلاحيات يُعاد قبل التغيير حتى لو دخلت الرتبة يدويًا في قاعدة البيانات', async (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  store.setEnabled('guild-1', true);
  const panel = store.createPanel('guild-1', { name: 'Unsafe', title: 'Unsafe', description: 'Unsafe' });
  addEntry(store, panel.id, ROLE_HIGH, 'High');
  const worldRef = world();
  const member = worldRef.join();
  const handlers = createReactionRoleHandlers(store, { log: async () => true });
  await assert.rejects(handlers.applySelection({ guild: worldRef.guild, user: { id: member.id } }, panel.id, [ROLE_HIGH]), /أعلى من الرتبة المختارة/);
  assert.equal(member.roles.cache.has(ROLE_HIGH), false);
});

test('حذف رتبة من السيرفر يزيل روابطها ويُبقي اللوحة وبقية رتبها', (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const panel = store.createPanel('guild-1', { name: 'Board', title: 'Board', description: 'Board' });
  addEntry(store, panel.id, ROLE_A, 'A');
  addEntry(store, panel.id, ROLE_B, 'B');
  assert.equal(store.removeRoleFromGuild('guild-1', ROLE_A), 1);
  assert.deepEqual(store.getPanel('guild-1', panel.id).roles.map((role) => role.role_id), [ROLE_B]);
});


test('إرسال اللوحة يربط رسالة Discord، ثم update يحررها وdelete يزيلها', async (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const panel = store.createPanel('guild-1', { name: 'Public', title: 'Public roles', description: 'Pick one' });
  addEntry(store, panel.id, ROLE_A, 'Alpha');
  const worldRef = world();
  let payloadSent;
  let edits = 0;
  let deleted = false;
  const message = { id: 'message-1', edit: async (payload) => { edits++; message.lastEdit = payload; return message; },
    delete: async () => { deleted = true; } };
  const channel = { id: 'channel-1', type: 0, isTextBased: () => true,
    permissionsFor: () => ({ has: () => true }),
    send: async (payload) => { payloadSent = payload; return message; },
    messages: { fetch: async (id) => id === 'message-1' ? message : null },
  };
  worldRef.guild.channels.fetch = async (id) => id === 'channel-1' ? channel : null;
  const handlers = createReactionRoleHandlers(store, { log: async () => true });
  const invoke = (sub, channelOverride = null) => handlers.runCommand({
    guild: worldRef.guild, guildId: 'guild-1', user: { id: 'owner-1' },
    options: { getSubcommandGroup: () => 'panels', getSubcommand: () => sub,
      getInteger: () => panel.id, getChannel: () => channelOverride },
  });
  assert.match(await invoke('send', channel), /أُرسلت اللوحة/);
  assert.ok(payloadSent.embeds.length);
  assert.equal(store.getPanel('guild-1', panel.id).message_id, 'message-1');
  assert.match(await invoke('update'), /تم تحديث اللوحة/);
  assert.equal(edits, 1);
  assert.match(await invoke('delete'), /حُذفت اللوحة/);
  assert.equal(deleted, true);
  assert.equal(store.getPanel('guild-1', panel.id), null);
});

test('النظام متوقف افتراضيًا ولا يمنح رتبًا قبل تشغيله', async (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const panel = store.createPanel('guild-1', { name: 'Paused', title: 'Paused', description: 'Paused' });
  addEntry(store, panel.id, ROLE_A, 'Alpha');
  const worldRef = world();
  const member = worldRef.join();
  const handlers = createReactionRoleHandlers(store, { log: async () => true });
  await assert.rejects(handlers.applySelection({ guild: worldRef.guild, user: { id: member.id } }, panel.id, [ROLE_A]), /متوقف/);
  assert.equal(member.roles.cache.size, 0);
});
