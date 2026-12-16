const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createStore(file = process.env.LOGS_DB || path.join(__dirname, '..', 'data', 'logs.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE IF NOT EXISTS config (guild_id TEXT PRIMARY KEY, data TEXT NOT NULL)');
  const select = db.prepare('SELECT data FROM config WHERE guild_id = ?');
  const upsert = db.prepare('INSERT INTO config VALUES (?, ?) ON CONFLICT (guild_id) DO UPDATE SET data = excluded.data');
  const get = (guildId) => {
    const row = select.get(guildId);
    return { enabled: false, categoryId: null, roles: [], users: [], types: {}, ...(row ? JSON.parse(row.data) : {}) };
  };
  const save = (guildId, config) => upsert.run(guildId, JSON.stringify(config));
  return { get, save, close: () => db.close() };
}

module.exports = { createStore };
