const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_MESSAGE = 'وداعاً **{username}** 💔 نتمنى لك التوفيق. عددنا الآن {count}.';

function createStore(file = process.env.LEAVE_DB || path.join(__dirname, '..', 'data', 'leave.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE IF NOT EXISTS leave_settings (
    guild_id   TEXT PRIMARY KEY,
    channel_id TEXT,
    enabled    INTEGER NOT NULL DEFAULT 0,
    message    TEXT
  )`);
  const select = db.prepare('SELECT * FROM leave_settings WHERE guild_id = ?');
  const upsert = db.prepare(`INSERT INTO leave_settings (guild_id, channel_id, enabled, message)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET
      channel_id = excluded.channel_id, enabled = excluded.enabled, message = excluded.message`);

  const get = (guildId) => {
    const row = select.get(guildId);
    return {
      channelId: row?.channel_id ?? null,
      enabled: Boolean(row?.enabled),
      message: row?.message ?? null,
    };
  };
  const set = (guildId, patch) => {
    const next = { ...get(guildId), ...patch };
    upsert.run(guildId, next.channelId, next.enabled ? 1 : 0, next.message);
    return next;
  };
  return { get, set, close: () => db.close() };
}

module.exports = { createStore, DEFAULT_MESSAGE };
