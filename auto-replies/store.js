const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createStore(file = process.env.AUTO_REPLIES_DB || path.join(__dirname, '..', 'data', 'auto-replies.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS auto_reply_guilds (
      guild_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS auto_replies (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      name TEXT NOT NULL,
      triggers TEXT NOT NULL,
      match_type TEXT NOT NULL DEFAULT 'contains',
      response_type TEXT NOT NULL DEFAULT 'text',
      response_text TEXT NOT NULL,
      embed_title TEXT NOT NULL DEFAULT '',
      embed_color TEXT NOT NULL DEFAULT '#5865F2',
      cooldown_seconds INTEGER NOT NULL DEFAULT 0,
      include_channels TEXT NOT NULL DEFAULT '[]',
      exclude_channels TEXT NOT NULL DEFAULT '[]',
      allowed_roles TEXT NOT NULL DEFAULT '[]',
      excluded_roles TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (guild_id, name)
    );
    CREATE INDEX IF NOT EXISTS auto_replies_guild_enabled ON auto_replies(guild_id, enabled, id);
    CREATE TABLE IF NOT EXISTS auto_reply_cooldowns (
      rule_id INTEGER NOT NULL REFERENCES auto_replies(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      last_triggered_at INTEGER NOT NULL,
      PRIMARY KEY (rule_id, user_id)
    );
  `);
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const parse = (row) => row && ({
    id: Number(row.id), guildId: row.guild_id, name: row.name,
    triggers: JSON.parse(row.triggers || '[]'), matchType: row.match_type, responseType: row.response_type,
    responseText: row.response_text, embedTitle: row.embed_title, embedColor: row.embed_color,
    cooldownSeconds: row.cooldown_seconds, includeChannels: JSON.parse(row.include_channels || '[]'),
    excludeChannels: JSON.parse(row.exclude_channels || '[]'), allowedRoles: JSON.parse(row.allowed_roles || '[]'),
    excludedRoles: JSON.parse(row.excluded_roles || '[]'), enabled: Boolean(row.enabled),
    createdAt: row.created_at, updatedAt: row.updated_at,
  });
  function ensureGuild(guildId) {
    run('INSERT OR IGNORE INTO auto_reply_guilds (guild_id) VALUES (?)', guildId);
    return getGuild(guildId);
  }
  function getGuild(guildId) {
    const row = one('SELECT enabled FROM auto_reply_guilds WHERE guild_id=?', guildId);
    return { guildId, enabled: row ? Boolean(row.enabled) : true };
  }
  function setSystemEnabled(guildId, enabled) {
    run('INSERT INTO auto_reply_guilds (guild_id, enabled) VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET enabled=excluded.enabled', guildId, enabled ? 1 : 0);
    return getGuild(guildId);
  }
  function createRule(guildId, rule, now = Date.now()) {
    const result = run(`INSERT INTO auto_replies
      (guild_id,name,triggers,match_type,response_type,response_text,embed_title,embed_color,cooldown_seconds,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, guildId, rule.name, JSON.stringify(rule.triggers), rule.matchType, rule.responseType,
      rule.responseText, rule.embedTitle || '', rule.embedColor || '#5865F2', rule.cooldownSeconds || 0, now, now);
    return getRule(guildId, Number(result.lastInsertRowid));
  }
  function getRule(guildId, id) {
    return parse(one('SELECT * FROM auto_replies WHERE guild_id=? AND id=?', guildId, id)) || null;
  }
  function listRules(guildId, { enabledOnly = false } = {}) {
    const rows = enabledOnly
      ? all('SELECT * FROM auto_replies WHERE guild_id=? AND enabled=1 ORDER BY id', guildId)
      : all('SELECT * FROM auto_replies WHERE guild_id=? ORDER BY id', guildId);
    return rows.map(parse);
  }
  function updateRule(guildId, id, fields, now = Date.now()) {
    const current = getRule(guildId, id);
    if (!current) return null;
    const next = { ...current, ...fields };
    run(`UPDATE auto_replies SET name=?,triggers=?,match_type=?,response_type=?,response_text=?,embed_title=?,embed_color=?,
      cooldown_seconds=?,include_channels=?,exclude_channels=?,allowed_roles=?,excluded_roles=?,enabled=?,updated_at=?
      WHERE guild_id=? AND id=?`, next.name, JSON.stringify(next.triggers), next.matchType, next.responseType, next.responseText,
      next.embedTitle || '', next.embedColor || '#5865F2', next.cooldownSeconds || 0,
      JSON.stringify(next.includeChannels || []), JSON.stringify(next.excludeChannels || []),
      JSON.stringify(next.allowedRoles || []), JSON.stringify(next.excludedRoles || []), next.enabled ? 1 : 0, now, guildId, id);
    return getRule(guildId, id);
  }
  function deleteRule(guildId, id) {
    return run('DELETE FROM auto_replies WHERE guild_id=? AND id=?', guildId, id).changes > 0;
  }
  function claimCooldown(ruleId, userId, now, cooldownSeconds) {
    if (cooldownSeconds <= 0) return true;
    const result = run(`INSERT INTO auto_reply_cooldowns (rule_id,user_id,last_triggered_at) VALUES (?,?,?)
      ON CONFLICT(rule_id,user_id) DO UPDATE SET last_triggered_at=excluded.last_triggered_at
      WHERE auto_reply_cooldowns.last_triggered_at <= excluded.last_triggered_at - ?`, ruleId, userId, now, cooldownSeconds * 1000);
    return result.changes > 0;
  }
  function clearCooldown(ruleId, userId, now) {
    run('DELETE FROM auto_reply_cooldowns WHERE rule_id=? AND user_id=? AND last_triggered_at=?', ruleId, userId, now);
  }
  return { ensureGuild, getGuild, setSystemEnabled, createRule, getRule, listRules, updateRule, deleteRule,
    claimCooldown, clearCooldown, close: () => db.close() };
}

module.exports = { createStore };
