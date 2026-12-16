const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const sharp = require('sharp');
const registry = require('../welcome-templates/registry');
const { renderCard, nameLayer, cleanName } = require('../welcome-templates/render');
const { createStore } = require('../welcome-system/store');
const { createWelcomeHandlers } = require('../welcome-system');

const templates = registry.listTemplates();
const avatar = (w = 256, h = 256) => sharp({ create: { width: w, height: h, channels: 4, background: '#22c55eaa' } }).png().toBuffer();

test('22 قالبًا، لكل منها صورة مستقلة بأبعادها المسجلة', async () => {
  assert.equal(templates.length, 22);
  assert.equal(new Set(templates.map((t) => t.image)).size, 22);
  for (const t of templates) {
    const meta = await sharp(registry.resolve(t.image)).metadata();
    assert.deepEqual([meta.width, meta.height], [t.width, t.height], t.id);
  }
});

test('الاسم يبقى داخل مساحته ولا يغطي الصورة الشخصية في كل القوالب', async () => {
  const names = ['Al', 'Test Member', 'W'.repeat(32), 'عضو تجريبي', 'عبدالرحمن بن محمد العبدالله القحطاني'];
  for (const t of templates) {
    for (const name of names) {
      const { fitted } = await nameLayer(cleanName(name), t);
      assert.ok(fitted.width <= t.username.width, `${t.id} ${name} width`);
      assert.ok(fitted.height <= t.username.height, `${t.id} ${name} height`);
      assert.ok(fitted.size >= t.font.minSize, `${t.id} ${name} size`);
    }
    const a = t.avatar;
    const u = t.username;
    const dx = Math.max(u.x - a.centerX, 0, a.centerX - (u.x + u.width));
    const dy = Math.max(u.y - a.centerY, 0, a.centerY - (u.y + u.height));
    assert.ok(Math.hypot(dx, dy) >= a.width / 2, `${t.id}: الاسم يتقاطع مع الدائرة`);
  }
});

test('كل قالب يرسم صورة، حتى بصورة شخصية غير مربعة وشفافة', async () => {
  const input = await avatar(400, 200);
  for (const t of templates) {
    const meta = await sharp(await renderCard(t, { avatar: input, name: 'سارة Sara' })).metadata();
    assert.equal(meta.format, 'jpeg', t.id);
    assert.equal(meta.width, Math.min(1600, t.width), t.id);
  }
});

test('تنظيف الاسم: إيموجي ومحارف اتجاه وأسماء فارغة', () => {
  assert.equal(cleanName('🔥 Ali 🔥'), 'Ali');
  assert.equal(cleanName('‮abc'), 'abc');
  assert.equal(cleanName('🎮'), 'New Member');
  assert.equal(cleanName('player123'), 'player123');
  assert.ok(cleanName('x'.repeat(50)).endsWith('…'));
});

test('ترحيل قاعدة قديمة يحفظ الإعدادات، والقالب يبقى بعد إعادة التشغيل ولكل سيرفر وحده', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'welcome.db');
  const old = new DatabaseSync(file);
  old.exec(`CREATE TABLE welcome_settings (guild_id TEXT PRIMARY KEY, channel_id TEXT,
    enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1)), message TEXT, updated_at INTEGER NOT NULL DEFAULT 0)`);
  old.prepare('INSERT INTO welcome_settings VALUES (?, ?, 1, ?, 5)').run('a', 'c1', 'أهلا');
  old.close();

  let store = createStore(file);
  assert.deepEqual(store.get('a'), { channelId: 'c1', enabled: true, message: 'أهلا', updatedAt: 5, templateId: null });
  store.set('a', { templateId: 'neon-city' });
  store.set('b', { templateId: 'minecraft-nether' });
  store.set('a', { templateId: 'hud-grid' });
  store.close();

  store = createStore(file);
  assert.equal(store.get('a').templateId, 'hud-grid');
  assert.equal(store.get('a').channelId, 'c1');
  assert.equal(store.get('a').message, 'أهلا');
  assert.equal(store.get('b').templateId, 'minecraft-nether');
  assert.equal(store.get('c').templateId, null);
  store.close();
});

test('المعرض: معاينة بدون حفظ، ثم اعتماد، ورفض غير المخول', async (t) => {
  const store = createStore(':memory:');
  t.after(() => store.close());
  const png = await avatar();
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: true, arrayBuffer: async () => png });
  t.after(() => { global.fetch = realFetch; });
  const { onInteraction } = createWelcomeHandlers({}, store);
  const click = (customId, { values, allowed = true } = {}) => {
    const i = {
      customId, values, guildId: 'g1', guild: { id: 'g1' }, out: null,
      member: { displayName: 'Test', displayAvatarURL: () => 'https://cdn.invalid/a.png' },
      memberPermissions: { has: () => allowed },
      inGuild: () => true,
      isChatInputCommand: () => false,
      isButton: () => !values,
      isStringSelectMenu: () => Boolean(values),
      reply: async (p) => { i.out = p; },
      deferUpdate: async () => {},
      editReply: async (p) => { i.out = p; },
      followUp: async (p) => { i.out = p; },
    };
    return i;
  };

  const category = click('welcome-tpl:cat:general');
  await onInteraction(category);
  assert.equal(category.out.files[0].name, 'templates.jpg');

  const pick = click('welcome-tpl:pick:general:0', { values: ['neon-city'] });
  await onInteraction(pick);
  assert.equal(pick.out.files[0].name, 'preview.jpg');
  assert.equal(store.get('g1').templateId, null);

  await onInteraction(click('welcome-tpl:apply:neon-city'));
  assert.equal(store.get('g1').templateId, 'neon-city');
  await onInteraction(click('welcome-tpl:apply:comic-burst'));
  assert.equal(store.get('g1').templateId, 'comic-burst');

  const denied = click('welcome-tpl:apply:hud-grid', { allowed: false });
  await onInteraction(denied);
  assert.match(denied.out.content, /Manage Server/);
  await onInteraction(click('welcome-tpl:apply:../../etc'));
  assert.equal(store.get('g1').templateId, 'comic-burst');
});
