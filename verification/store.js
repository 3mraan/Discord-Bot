const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULTS = {
  channelId: null, messageId: null, panelChannelId: null, verifiedRoleId: null, unverifiedRoleId: null,
  enabled: false,
  title: '🌸 التحقق من العضوية',
  description: 'أهلاً بك! اضغط على الزر وحل الكود عشان تدخل السيرفر.',
  color: '#f48fb1',
  button: 'تحقق الآن',
  success: '✅ تم التحقق بنجاح، أهلاً بك!',
};

function createStore(file = process.env.VERIFY_DB || path.join(__dirname, '..', 'data', 'verify.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE IF NOT EXISTS config (guild_id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS members (guild_id TEXT, user_id TEXT,
      verified INTEGER NOT NULL DEFAULT 0, fails INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (guild_id, user_id));
  `);
  const run = (sql, ...p) => db.prepare(sql).run(...p);
  const one = (sql, ...p) => db.prepare(sql).get(...p);

  const get = (guildId) => {
    const row = one('SELECT data FROM config WHERE guild_id = ?', guildId);
    return { ...DEFAULTS, ...(row ? JSON.parse(row.data) : {}) };
  };
  const set = (guildId, patch) => {
    const next = { ...get(guildId), ...patch };
    run(`INSERT INTO config VALUES (?, ?) ON CONFLICT (guild_id) DO UPDATE SET data = excluded.data`,
      guildId, JSON.stringify(next));
    return next;
  };
  const member = (g, u) => one('SELECT * FROM members WHERE guild_id = ? AND user_id = ?', g, u)
    ?? { verified: 0, fails: 0, locked_until: 0 };
  const save = (g, u, patch) => {
    const m = { ...member(g, u), ...patch };
    run(`INSERT INTO members VALUES (?, ?, ?, ?, ?) ON CONFLICT (guild_id, user_id)
      DO UPDATE SET verified = excluded.verified, fails = excluded.fails, locked_until = excluded.locked_until`,
      g, u, m.verified, m.fails, m.locked_until);
  };
  return {
    get, set, member, save,
    // الخروج بيلغي التحقق، بس القفل المؤقت بيفضل عشان محدش يهرب منه بالخروج والدخول
    onLeave: (g, u) => run('UPDATE members SET verified = 0 WHERE guild_id = ? AND user_id = ?', g, u),
    close: () => db.close(),
  };
}

module.exports = { createStore, DEFAULTS };
