const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createStore(file = process.env.TRIGGERS_DB || path.join(__dirname, '..', 'data', 'triggers.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, type TEXT NOT NULL,
      role_id TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS off (guild_id TEXT, type TEXT, PRIMARY KEY (guild_id, type));
    CREATE TABLE IF NOT EXISTS stats (guild_id TEXT, user_id TEXT,
      messages INTEGER NOT NULL DEFAULT 0, voice INTEGER NOT NULL DEFAULT 0, last_message INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (guild_id, user_id));
    CREATE TABLE IF NOT EXISTS grants (guild_id TEXT, user_id TEXT, role_id TEXT, kind TEXT,
      PRIMARY KEY (guild_id, user_id, role_id, kind));
  `);
  const run = (sql, ...p) => db.prepare(sql).run(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const parse = (r) => r && { id: r.id, guildId: r.guild_id, type: r.type, roleId: r.role_id, ...JSON.parse(r.data) };

  return {
    add: (guildId, type, roleId, data = {}) => Number(run(
      'INSERT INTO rules (guild_id, type, role_id, data) VALUES (?, ?, ?, ?)',
      guildId, type, roleId, JSON.stringify(data)).lastInsertRowid),
    get: (id) => parse(one('SELECT * FROM rules WHERE id = ?', id)),
    all: (guildId) => all('SELECT * FROM rules WHERE guild_id = ? ORDER BY id', guildId).map(parse),
    // القواعد الشغالة فقط
    active: (guildId, type) => (one('SELECT 1 FROM off WHERE guild_id = ? AND type = ?', guildId, type) ? []
      : all('SELECT * FROM rules WHERE guild_id = ? AND type = ?', guildId, type).map(parse)),
    remove: (guildId, id) => run('DELETE FROM rules WHERE guild_id = ? AND id = ?', guildId, id).changes > 0,
    removeRole: (guildId, roleId) => run(`DELETE FROM rules WHERE guild_id = ?
      AND (role_id = ? OR json_extract(data, '$.sourceId') = ?)`, guildId, roleId, roleId),
    toggle: (guildId, type, on) => (on
      ? run('DELETE FROM off WHERE guild_id = ? AND type = ?', guildId, type)
      : run('INSERT OR IGNORE INTO off VALUES (?, ?)', guildId, type)),
    enabled: (guildId, type) => !one('SELECT 1 FROM off WHERE guild_id = ? AND type = ?', guildId, type),
    // رسالة واحدة بتتحسب كل 10 ثواني عشان السبام
    countMessage(guildId, userId, now) {
      run('INSERT OR IGNORE INTO stats (guild_id, user_id) VALUES (?, ?)', guildId, userId);
      run(`UPDATE stats SET messages = messages + 1, last_message = ?
        WHERE guild_id = ? AND user_id = ? AND ? - last_message >= 10000`, now, guildId, userId, now);
      return one('SELECT messages FROM stats WHERE guild_id = ? AND user_id = ?', guildId, userId).messages;
    },
    countVoice(guildId, userId) {
      run('INSERT OR IGNORE INTO stats (guild_id, user_id) VALUES (?, ?)', guildId, userId);
      run('UPDATE stats SET voice = voice + 1 WHERE guild_id = ? AND user_id = ?', guildId, userId);
      return one('SELECT voice FROM stats WHERE guild_id = ? AND user_id = ?', guildId, userId).voice;
    },
    addGrant: (g, u, r, kind) => run('INSERT OR IGNORE INTO grants VALUES (?, ?, ?, ?)', g, u, r, kind),
    grants: (g, u, kind) => all('SELECT role_id FROM grants WHERE guild_id = ? AND user_id = ? AND kind = ?', g, u, kind)
      .map((r) => r.role_id),
    dropGrant: (g, u, r, kind) =>
      run('DELETE FROM grants WHERE guild_id = ? AND user_id = ? AND role_id = ? AND kind = ?', g, u, r, kind),
    forget: (g, u) => run('DELETE FROM grants WHERE guild_id = ? AND user_id = ?', g, u),
    close: () => db.close(),
  };
}

module.exports = { createStore };
