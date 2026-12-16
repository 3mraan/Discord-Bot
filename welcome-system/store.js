const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_MESSAGE = 'أهلاً بك {mention} في **{server}** 👋';

function createStore(file = process.env.WELCOME_DB || path.join(__dirname, '..', 'data', 'welcome.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS welcome_settings (
      guild_id TEXT PRIMARY KEY,
      channel_id TEXT,
      enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1)),
      message TEXT,
      updated_at INTEGER NOT NULL DEFAULT 0
    )
  `);
  // ترحيل آمن: يضيف العمود للقواعد القديمة بدون لمس البيانات الموجودة
  if (!db.prepare('PRAGMA table_info(welcome_settings)').all().some((column) => column.name === 'template_id')) {
    db.exec('ALTER TABLE welcome_settings ADD COLUMN template_id TEXT');
  }
  const select = db.prepare('SELECT * FROM welcome_settings WHERE guild_id = ?');
  const upsert = db.prepare(`INSERT INTO welcome_settings (guild_id, channel_id, enabled, message, updated_at, template_id)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET channel_id=excluded.channel_id,
      enabled=excluded.enabled, message=excluded.message, updated_at=excluded.updated_at,
      template_id=excluded.template_id`);

  function get(guildId) {
    const row = select.get(String(guildId));
    return {
      channelId: row?.channel_id ?? null,
      enabled: Boolean(row?.enabled),
      message: row?.message ?? null,
      updatedAt: row?.updated_at ?? null,
      templateId: row?.template_id ?? null, // null = القالب الافتراضي
    };
  }

  function set(guildId, patch, now = Date.now()) {
    const current = get(guildId);
    const next = {
      channelId: Object.hasOwn(patch, 'channelId') ? patch.channelId || null : current.channelId,
      enabled: Object.hasOwn(patch, 'enabled') ? Boolean(patch.enabled) : current.enabled,
      message: Object.hasOwn(patch, 'message') ? patch.message || null : current.message,
      templateId: Object.hasOwn(patch, 'templateId') ? patch.templateId || null : current.templateId,
    };
    upsert.run(String(guildId), next.channelId, next.enabled ? 1 : 0, next.message, Number(now), next.templateId);
    return { ...next, updatedAt: Number(now) };
  }

  function reset(guildId, now = Date.now()) {
    return set(guildId, { channelId: null, enabled: false, message: null, templateId: null }, now);
  }

  return { get, set, reset, close: () => db.close() };
}

module.exports = { createStore, DEFAULT_MESSAGE };
