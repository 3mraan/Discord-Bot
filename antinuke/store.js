const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { normalize } = require('./defaults');

const KEEP = 1000; // أقصى عدد حوادث محفوظة لكل سيرفر

function createStore(file = process.env.ANTINUKE_DB || path.join(__dirname, '..', 'data', 'antinuke.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS config (guild_id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS incidents (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, module TEXT NOT NULL, user_id TEXT,
      action TEXT NOT NULL, monitor INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 1,
      error TEXT, details TEXT, count INTEGER, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS incidents_guild ON incidents (guild_id, id);
  `);
  const select = db.prepare('SELECT data FROM config WHERE guild_id = ?');
  const upsert = db.prepare('INSERT INTO config VALUES (?, ?) ON CONFLICT (guild_id) DO UPDATE SET data = excluded.data');
  const cache = new Map();

  function load(guildId) {
    if (!cache.has(guildId)) {
      const row = select.get(guildId);
      let raw = null;
      try { raw = row ? JSON.parse(row.data) : null; } catch { /* JSON تالف: نرجع للافتراضي */ }
      cache.set(guildId, normalize(raw));
    }
    return cache.get(guildId);
  }

  return {
    // للقراءة فقط (مسار الرسائل السريع). لا تعدّل الكائن المرجع، استخدم get ثم save
    view: load,
    get: (guildId) => structuredClone(load(guildId)),
    save(guildId, config) {
      const clean = normalize(config);
      upsert.run(guildId, JSON.stringify(clean));
      cache.set(guildId, clean);
      return structuredClone(clean);
    },
    addIncident(i) {
      db.prepare(`INSERT INTO incidents (guild_id, module, user_id, action, monitor, ok, error, details, count, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(i.guildId, i.module, i.userId ?? null, i.action, i.monitor ? 1 : 0,
        i.ok === false ? 0 : 1, i.error ?? null, i.details ?? null, i.count ?? null, i.at);
      db.prepare(`DELETE FROM incidents WHERE guild_id = ? AND id <= COALESCE(
        (SELECT id FROM incidents WHERE guild_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?), 0)`).run(i.guildId, i.guildId, KEEP);
    },
    incidents: (guildId, userId, limit = 10) => (userId
      ? db.prepare('SELECT * FROM incidents WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?').all(guildId, userId, limit)
      : db.prepare('SELECT * FROM incidents WHERE guild_id = ? ORDER BY id DESC LIMIT ?').all(guildId, limit)),
    close: () => db.close(),
  };
}

module.exports = { createStore };
