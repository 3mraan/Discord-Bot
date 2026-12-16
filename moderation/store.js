const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createStore(file = process.env.MODERATION_DB || path.join(__dirname, '..', 'data', 'moderation.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS warnings (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT NOT NULL,
      moderator_id TEXT NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS warnings_user ON warnings (guild_id, user_id);
    CREATE TABLE IF NOT EXISTS mod_roles (
      guild_id TEXT NOT NULL, role_id TEXT NOT NULL, command TEXT NOT NULL,
      PRIMARY KEY (guild_id, role_id, command));
    CREATE TABLE IF NOT EXISTS settings (guild_id TEXT PRIMARY KEY, auto_enabled INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, count INTEGER NOT NULL,
      action TEXT NOT NULL, duration INTEGER, role_id TEXT, new_role_id TEXT,
      UNIQUE (guild_id, count));
    CREATE TABLE IF NOT EXISTS applied (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL, rule_id INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id, rule_id));
    CREATE TABLE IF NOT EXISTS actions (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, user_id TEXT, moderator_id TEXT,
      action TEXT NOT NULL, reason TEXT, duration INTEGER, auto INTEGER NOT NULL DEFAULT 0,
      error TEXT, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tempbans (
      guild_id TEXT NOT NULL, user_id TEXT NOT NULL, until INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id));
    CREATE TABLE IF NOT EXISTS blocks (
      guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, target_id TEXT NOT NULL, kind TEXT NOT NULL,
      previous TEXT NOT NULL, until INTEGER,
      PRIMARY KEY (guild_id, channel_id, target_id, kind));
  `);
  const run = (sql, ...p) => db.prepare(sql).run(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const one = (sql, ...p) => db.prepare(sql).get(...p);

  return {
    addWarning: (g, u, mod, reason, now) => Number(run(
      'INSERT INTO warnings (guild_id, user_id, moderator_id, reason, created_at) VALUES (?, ?, ?, ?, ?)',
      g, u, mod, reason, now).lastInsertRowid),
    warnings: (g, u) => all('SELECT * FROM warnings WHERE guild_id = ? AND user_id = ? ORDER BY id DESC', g, u),
    warning: (g, id) => one('SELECT * FROM warnings WHERE guild_id = ? AND id = ?', g, id),
    countWarnings: (g, u) => one('SELECT COUNT(*) AS n FROM warnings WHERE guild_id = ? AND user_id = ?', g, u).n,
    removeWarning: (g, id) => run('DELETE FROM warnings WHERE guild_id = ? AND id = ?', g, id).changes,
    clearWarnings(g, u) {
      run('DELETE FROM applied WHERE guild_id = ? AND user_id = ?', g, u); // مسح الكل يعيد تفعيل القواعد للعضو
      return run('DELETE FROM warnings WHERE guild_id = ? AND user_id = ?', g, u).changes;
    },

    allowRole: (g, r, c) => run('INSERT OR IGNORE INTO mod_roles VALUES (?, ?, ?)', g, r, c).changes,
    denyRole: (g, r, c) => (c === 'all'
      ? run('DELETE FROM mod_roles WHERE guild_id = ? AND role_id = ?', g, r)
      : run('DELETE FROM mod_roles WHERE guild_id = ? AND role_id = ? AND command = ?', g, r, c)).changes,
    modRoles: (g) => all('SELECT role_id, command FROM mod_roles WHERE guild_id = ? ORDER BY command', g),

    autoEnabled: (g) => (one('SELECT auto_enabled FROM settings WHERE guild_id = ?', g)?.auto_enabled ?? 1) === 1,
    setAuto: (g, on) => run(`INSERT INTO settings VALUES (?, ?)
      ON CONFLICT (guild_id) DO UPDATE SET auto_enabled = excluded.auto_enabled`, g, on ? 1 : 0),
    rules: (g) => all('SELECT * FROM rules WHERE guild_id = ? ORDER BY count', g),
    rule: (g, id) => one('SELECT * FROM rules WHERE guild_id = ? AND id = ?', g, id),
    ruleAt: (g, count) => one('SELECT * FROM rules WHERE guild_id = ? AND count = ?', g, count),
    addRule: (g, r) => Number(run(
      'INSERT INTO rules (guild_id, count, action, duration, role_id, new_role_id) VALUES (?, ?, ?, ?, ?, ?)',
      g, r.count, r.action, r.duration, r.role_id, r.new_role_id).lastInsertRowid),
    editRule(g, id, r) {
      run('UPDATE rules SET count = ?, action = ?, duration = ?, role_id = ?, new_role_id = ? WHERE guild_id = ? AND id = ?',
        r.count, r.action, r.duration, r.role_id, r.new_role_id, g, id);
      run('DELETE FROM applied WHERE guild_id = ? AND rule_id = ?', g, id);
    },
    removeRule(g, id) {
      run('DELETE FROM applied WHERE guild_id = ? AND rule_id = ?', g, id);
      return run('DELETE FROM rules WHERE guild_id = ? AND id = ?', g, id).changes;
    },
    // ذرّية: ترجع true مرة واحدة فقط لكل عضو وقاعدة
    claim: (g, u, rule) => run('INSERT OR IGNORE INTO applied VALUES (?, ?, ?)', g, u, rule).changes === 1,
    release: (g, u, rule) => run('DELETE FROM applied WHERE guild_id = ? AND user_id = ? AND rule_id = ?', g, u, rule),

    record: (a) => run(`INSERT INTO actions (guild_id, user_id, moderator_id, action, reason, duration, auto, error, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, a.guildId, a.userId ?? null, a.moderatorId ?? null, a.action,
      a.reason ?? null, a.duration ?? null, a.auto ? 1 : 0, a.error ?? null, a.at),
    history: (g, u, limit = 15) => (u
      ? all('SELECT * FROM actions WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT ?', g, u, limit)
      : all('SELECT * FROM actions WHERE guild_id = ? ORDER BY id DESC LIMIT ?', g, limit)),

    tempBan: (g, u, until) => run(`INSERT INTO tempbans VALUES (?, ?, ?)
      ON CONFLICT (guild_id, user_id) DO UPDATE SET until = excluded.until`, g, u, until),
    dropTempBan: (g, u) => run('DELETE FROM tempbans WHERE guild_id = ? AND user_id = ?', g, u),
    dueBans: (now) => all('SELECT * FROM tempbans WHERE until <= ? LIMIT 50', now),

    block: (g, c, t, kind) => one('SELECT * FROM blocks WHERE guild_id = ? AND channel_id = ? AND target_id = ? AND kind = ?', g, c, t, kind),
    saveBlock: (g, c, t, kind, previous, until) => run(`INSERT INTO blocks VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (guild_id, channel_id, target_id, kind) DO UPDATE SET until = excluded.until`,
      g, c, t, kind, previous, until),
    dropBlock: (g, c, t, kind) => run('DELETE FROM blocks WHERE guild_id = ? AND channel_id = ? AND target_id = ? AND kind = ?', g, c, t, kind),
    dueBlocks: (now) => all('SELECT * FROM blocks WHERE until IS NOT NULL AND until <= ? LIMIT 50', now),
    dropChannel: (g, c) => run('DELETE FROM blocks WHERE guild_id = ? AND channel_id = ?', g, c),

    dropRole(g, r) {
      run('DELETE FROM mod_roles WHERE guild_id = ? AND role_id = ?', g, r);
      const dead = all('SELECT * FROM rules WHERE guild_id = ? AND (role_id = ? OR new_role_id = ?)', g, r, r);
      dead.forEach((rule) => this.removeRule(g, rule.id));
      return dead;
    },
    close: () => db.close(),
  };
}

module.exports = { createStore };
