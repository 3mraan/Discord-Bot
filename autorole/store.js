const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const TYPES = ['join', 'condition', 'delay'];

function createStore(file = process.env.AUTOROLE_DB || path.join(__dirname, '..', 'data', 'autorole.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL, role_id TEXT NOT NULL, type TEXT NOT NULL,
      condition TEXT NOT NULL DEFAULT '', value INTEGER NOT NULL DEFAULT 0,
      approved TEXT NOT NULL DEFAULT '0',
      UNIQUE (guild_id, role_id, type, condition));
    CREATE TABLE IF NOT EXISTS toggles (
      guild_id TEXT NOT NULL, type TEXT NOT NULL, enabled INTEGER NOT NULL,
      PRIMARY KEY (guild_id, type));
    CREATE TABLE IF NOT EXISTS delayed (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL, rule_id INTEGER NOT NULL,
      due_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (guild_id, user_id, rule_id));
    CREATE TABLE IF NOT EXISTS screening (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, user_id));
  `);
  const run = (sql, ...p) => db.prepare(sql).run(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const one = (sql, ...p) => db.prepare(sql).get(...p);

  return {
    rules: (guildId) => all('SELECT * FROM rules WHERE guild_id = ? ORDER BY id', guildId),
    rule: (id) => one('SELECT * FROM rules WHERE id = ?', id),
    addRule: ({ guildId, roleId, type, condition = '', value = 0, approved = 0n }) =>
      run(`INSERT INTO rules (guild_id, role_id, type, condition, value, approved) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (guild_id, role_id, type, condition) DO UPDATE SET value = excluded.value, approved = excluded.approved`,
        guildId, roleId, type, condition, value, String(approved)),
    removeRole(guildId, roleId, type = null) {
      const ids = this.rules(guildId).filter((r) => r.role_id === roleId && (!type || r.type === type));
      for (const r of ids) {
        run('DELETE FROM delayed WHERE rule_id = ?', r.id);
        run('DELETE FROM rules WHERE id = ?', r.id);
      }
      return ids.length;
    },
    enabled: (guildId, type) =>
      Boolean(one('SELECT enabled FROM toggles WHERE guild_id = ? AND type = ?', guildId, type)?.enabled),
    toggle: (guildId, type, on) =>
      run(`INSERT INTO toggles VALUES (?, ?, ?)
        ON CONFLICT (guild_id, type) DO UPDATE SET enabled = excluded.enabled`, guildId, type, on ? 1 : 0),
    schedule: (guildId, userId, ruleId, dueAt) =>
      run(`INSERT INTO delayed (guild_id, user_id, rule_id, due_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (guild_id, user_id, rule_id) DO UPDATE SET due_at = excluded.due_at, attempts = 0`,
        guildId, userId, ruleId, dueAt),
    // المواعيد المستحقة للسيرفرات اللي مشغلة نوع delay بس
    due: (now) => all(`SELECT d.* FROM delayed d JOIN toggles t ON t.guild_id = d.guild_id
      AND t.type = 'delay' AND t.enabled = 1 WHERE d.due_at <= ? ORDER BY d.due_at LIMIT 50`, now),
    postpone: (row, dueAt, attempts) =>
      run('UPDATE delayed SET due_at = ?, attempts = ? WHERE guild_id = ? AND user_id = ? AND rule_id = ?',
        dueAt, attempts, row.guild_id, row.user_id, row.rule_id),
    done: (row) => run('DELETE FROM delayed WHERE guild_id = ? AND user_id = ? AND rule_id = ?',
      row.guild_id, row.user_id, row.rule_id),
    setScreening: (guildId, userId) => run('INSERT OR IGNORE INTO screening VALUES (?, ?)', guildId, userId),
    takeScreening: (guildId, userId) =>
      run('DELETE FROM screening WHERE guild_id = ? AND user_id = ?', guildId, userId).changes > 0,
    forget(guildId, userId) {
      run('DELETE FROM delayed WHERE guild_id = ? AND user_id = ?', guildId, userId);
      run('DELETE FROM screening WHERE guild_id = ? AND user_id = ?', guildId, userId);
    },
    close: () => db.close(),
  };
}

module.exports = { createStore, TYPES };
