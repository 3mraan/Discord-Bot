const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_CARD = Object.freeze({
  primary: '#8B5CF6',
  secondary: '#22D3EE',
  font: 'dejavu',
  backgroundFile: null,
});
const DEFAULTS = Object.freeze({
  enabled: false,
  minXp: 15,
  maxXp: 25,
  cooldownSeconds: 60,
  minLength: 5,
  repeatMinutes: 5,
  excludedChannels: [],
  roleBonuses: {},
  excludedRoles: [],
  removePreviousRoles: true,
  thresholds: {},
  card: DEFAULT_CARD,
});
const int = (value, fallback, min, max) => Number.isSafeInteger(value) && value >= min && value <= max ? value : fallback;
const ids = (value) => Array.isArray(value) ? [...new Set(value.filter((x) => typeof x === 'string' && /^\d{1,25}$/.test(x)))].slice(0, 500) : [];
function safeBackgroundPath(value) {
  if (typeof value !== 'string') return null;
  if (/^data[\\/]levels[\\/]backgrounds[\\/]\d{1,25}\.png$/.test(value)) return value.split(path.sep).join('/');
  if (!path.isAbsolute(value)) return null;
  const root = path.resolve(__dirname, '..', 'data', 'levels', 'backgrounds') + path.sep;
  return path.resolve(value).startsWith(root) ? path.resolve(value) : null;
}
function normalizeConfig(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const bonuses = {};
  if (raw.roleBonuses && typeof raw.roleBonuses === 'object' && !Array.isArray(raw.roleBonuses)) {
    for (const [id, value] of Object.entries(raw.roleBonuses)) {
      if (/^\d{1,25}$/.test(id) && Number.isSafeInteger(value) && value >= 0 && value <= 10_000) bonuses[id] = value;
    }
  }
  const thresholds = {};
  if (raw.thresholds && typeof raw.thresholds === 'object' && !Array.isArray(raw.thresholds)) {
    for (const [level, value] of Object.entries(raw.thresholds)) {
      if (/^\d{1,4}$/.test(level) && Number(level) >= 1 && Number(level) <= 1000
        && Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000_000) thresholds[level] = value;
    }
  }
  const card = raw.card && typeof raw.card === 'object' ? raw.card : {};
  return {
    enabled: raw.enabled === true,
    minXp: int(raw.minXp, DEFAULTS.minXp, 1, 10_000),
    maxXp: int(raw.maxXp, DEFAULTS.maxXp, 1, 10_000),
    cooldownSeconds: int(raw.cooldownSeconds, DEFAULTS.cooldownSeconds, 0, 86_400),
    minLength: int(raw.minLength, DEFAULTS.minLength, 1, 500),
    repeatMinutes: int(raw.repeatMinutes, DEFAULTS.repeatMinutes, 0, 1440),
    excludedChannels: ids(raw.excludedChannels),
    roleBonuses: bonuses,
    excludedRoles: ids(raw.excludedRoles),
    removePreviousRoles: typeof raw.removePreviousRoles === 'boolean' ? raw.removePreviousRoles : DEFAULTS.removePreviousRoles,
    thresholds,
    card: {
      primary: /^#[0-9a-fA-F]{6}$/.test(card.primary || '') ? card.primary : DEFAULT_CARD.primary,
      secondary: /^#[0-9a-fA-F]{6}$/.test(card.secondary || '') ? card.secondary : DEFAULT_CARD.secondary,
      font: ['dejavu', 'greatvibes'].includes(card.font) ? card.font : DEFAULT_CARD.font,
      backgroundFile: safeBackgroundPath(card.backgroundFile),
    },
  };
}

function createStore(file = process.env.LEVELS_DB || path.join(__dirname, '..', 'data', 'levels.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS config (
      guild_id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS members (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
      last_xp_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (guild_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS members_leaderboard ON members (guild_id, xp DESC, user_id ASC);
    CREATE TABLE IF NOT EXISTS rewards (
      guild_id TEXT NOT NULL,
      level INTEGER NOT NULL CHECK (level >= 1),
      role_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, level, role_id)
    );
  `);
  const run = (sql, ...p) => db.prepare(sql).run(...p);
  const all = (sql, ...p) => db.prepare(sql).all(...p);
  const one = (sql, ...p) => db.prepare(sql).get(...p);
  const getConfig = (guildId) => {
    const row = one('SELECT data FROM config WHERE guild_id = ?', guildId);
    let raw = {};
    if (row) { try { raw = JSON.parse(row.data); } catch {} }
    return normalizeConfig(raw);
  };
  return {
    getConfig,
    saveConfig(guildId, config) {
      const normalized = normalizeConfig(config);
      run(`INSERT INTO config (guild_id, data) VALUES (?, ?)
        ON CONFLICT (guild_id) DO UPDATE SET data = excluded.data`, guildId, JSON.stringify(normalized));
      return normalized;
    },
    getMember(guildId, userId) {
      return one('SELECT guild_id, user_id, xp, last_xp_at, updated_at FROM members WHERE guild_id = ? AND user_id = ?', guildId, userId)
        || { guild_id: guildId, user_id: userId, xp: 0, last_xp_at: 0, updated_at: 0 };
    },
    applyXp(guildId, userId, delta, now = Date.now(), lastXpAt = null) {
      if (!Number.isSafeInteger(delta) || Math.abs(delta) > 1_000_000_000) throw new RangeError('XP delta is out of range');
      run(`INSERT INTO members (guild_id, user_id, xp, last_xp_at, updated_at)
        VALUES (?, ?, MAX(0, ?), COALESCE(?, 0), ?)
        ON CONFLICT (guild_id, user_id) DO UPDATE SET
          xp = MAX(0, members.xp + ?),
          last_xp_at = COALESCE(?, members.last_xp_at),
          updated_at = excluded.updated_at`,
      guildId, userId, delta, lastXpAt, now, delta, lastXpAt);
      return this.getMember(guildId, userId);
    },
    leaderboard(guildId, limit = 10, offset = 0) {
      return all('SELECT user_id, xp FROM members WHERE guild_id = ? AND xp > 0 ORDER BY xp DESC, user_id ASC LIMIT ? OFFSET ?', guildId, limit, offset);
    },
    stats(guildId) {
      const row = one('SELECT COUNT(*) AS members, COALESCE(SUM(xp), 0) AS total_xp, COALESCE(MAX(xp), 0) AS top_xp FROM members WHERE guild_id = ?', guildId);
      return { members: Number(row.members), totalXp: Number(row.total_xp), topXp: Number(row.top_xp) };
    },
    addReward(guildId, level, roleId) {
      return run('INSERT OR IGNORE INTO rewards (guild_id, level, role_id) VALUES (?, ?, ?)', guildId, level, roleId).changes > 0;
    },
    removeReward(guildId, level, roleId) {
      return run('DELETE FROM rewards WHERE guild_id = ? AND level = ? AND role_id = ?', guildId, level, roleId).changes > 0;
    },
    rewards(guildId) {
      return all('SELECT guild_id, level, role_id FROM rewards WHERE guild_id = ? ORDER BY level ASC, role_id ASC', guildId);
    },
    removeRole(guildId, roleId) {
      run('DELETE FROM rewards WHERE guild_id = ? AND role_id = ?', guildId, roleId);
      const config = getConfig(guildId);
      delete config.roleBonuses[roleId];
      config.excludedRoles = config.excludedRoles.filter((id) => id !== roleId);
      this.saveConfig(guildId, config);
    },
    close: () => db.close(),
  };
}

module.exports = { createStore, DEFAULTS, DEFAULT_CARD, normalizeConfig };
