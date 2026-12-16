const fs = require('node:fs');
const path = require('node:path');
const { METRIC_TYPES, METRICS } = require('./metrics');

const DEFAULTS = Object.freeze({
  enabled: false,
  categoryId: null,
  intervalSeconds: 300,
  nextMetricId: 1,
  metrics: [],
});
const isSnowflake = (value) => typeof value === 'string' && /^\d{1,25}$/.test(value);
const validInt = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

function normalizeConfig(input) {
  const raw = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const seen = new Set();
  const metrics = [];
  if (Array.isArray(raw.metrics)) {
    for (const item of raw.metrics.slice(0, 50)) {
      if (!item || typeof item !== 'object' || !METRIC_TYPES.includes(item.type)) continue;
      const id = typeof item.id === 'string' && /^m\d{1,8}$/.test(item.id) ? item.id : null;
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const fallbackName = METRICS[item.type].name;
      const nameTemplate = typeof item.nameTemplate === 'string' && item.nameTemplate.trim()
        ? item.nameTemplate.trim().slice(0, 80) : fallbackName;
      metrics.push({
        id,
        type: item.type,
        channelId: isSnowflake(item.channelId) ? item.channelId : null,
        nameTemplate: nameTemplate.includes('{value}') ? nameTemplate : `${nameTemplate}-{value}`.slice(0, 80),
        numberFormat: ['raw', 'commas', 'compact'].includes(item.numberFormat) ? item.numberFormat : 'raw',
        periodDays: validInt(item.periodDays, 1, 3650) ? item.periodDays : 7,
      });
    }
  }
  const nextMetricId = validInt(raw.nextMetricId, 1, 99_999_999) ? raw.nextMetricId : 1;
  return {
    enabled: raw.enabled === true,
    categoryId: isSnowflake(raw.categoryId) ? raw.categoryId : null,
    intervalSeconds: validInt(raw.intervalSeconds, 60, 86_400) ? raw.intervalSeconds : DEFAULTS.intervalSeconds,
    nextMetricId: Math.max(nextMetricId, ...metrics.map((m) => Number(m.id.slice(1)) + 1), 1),
    metrics,
  };
}

function createStore(file = process.env.STATISTICS_DB || path.join(__dirname, '..', 'data', 'statistics.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS config (
      guild_id TEXT PRIMARY KEY,
      data TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS member_joins (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS member_joins_recent ON member_joins (guild_id, joined_at);
  `);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const one = (sql, ...params) => db.prepare(sql).get(...params);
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
    recordJoin(guildId, userId, joinedAt = Date.now()) {
      if (!isSnowflake(String(guildId)) || !isSnowflake(String(userId)) || !Number.isSafeInteger(joinedAt) || joinedAt < 0) return false;
      run(`INSERT INTO member_joins (guild_id, user_id, joined_at) VALUES (?, ?, ?)
        ON CONFLICT (guild_id, user_id) DO UPDATE SET joined_at = MAX(member_joins.joined_at, excluded.joined_at)`,
      String(guildId), String(userId), joinedAt);
      return true;
    },
    countJoins(guildId, from, to = Date.now()) {
      const row = one('SELECT COUNT(*) AS count FROM member_joins WHERE guild_id = ? AND joined_at >= ? AND joined_at <= ?', guildId, from, to);
      return Number(row?.count || 0);
    },
    pruneJoins(before) {
      return run('DELETE FROM member_joins WHERE joined_at < ?', before).changes;
    },
    close: () => db.close(),
  };
}

module.exports = { createStore, normalizeConfig, DEFAULTS };
