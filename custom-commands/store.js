const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createStore(file = process.env.CUSTOM_COMMANDS_DB || path.join(__dirname, '..', 'data', 'custom-commands.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS custom_command_guilds (
      guild_id TEXT PRIMARY KEY,
      prefix TEXT
    );
    CREATE TABLE IF NOT EXISTS custom_commands (
      guild_id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      response_text TEXT NOT NULL,
      response_type TEXT NOT NULL DEFAULT 'text',
      embed_title TEXT NOT NULL DEFAULT '',
      embed_color TEXT NOT NULL DEFAULT '#5865F2',
      input_type TEXT NOT NULL DEFAULT 'none',
      admin_only INTEGER NOT NULL DEFAULT 0,
      cooldown_seconds INTEGER NOT NULL DEFAULT 0,
      allowed_roles TEXT NOT NULL DEFAULT '[]',
      include_channels TEXT NOT NULL DEFAULT '[]',
      exclude_channels TEXT NOT NULL DEFAULT '[]',
      enabled INTEGER NOT NULL DEFAULT 0,
      platform_command_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, name)
    );
    CREATE INDEX IF NOT EXISTS custom_commands_guild_enabled ON custom_commands(guild_id, enabled, name);
    CREATE TABLE IF NOT EXISTS custom_command_cooldowns (
      guild_id TEXT NOT NULL,
      command_name TEXT NOT NULL,
      user_id TEXT NOT NULL,
      last_triggered_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, command_name, user_id)
    );
  `);
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const parse = (row) => row && ({
    guildId: row.guild_id,
    name: row.name,
    description: row.description,
    responseText: row.response_text,
    responseType: row.response_type,
    embedTitle: row.embed_title,
    embedColor: row.embed_color,
    inputType: row.input_type,
    adminOnly: Boolean(row.admin_only),
    cooldownSeconds: Number(row.cooldown_seconds),
    allowedRoles: JSON.parse(row.allowed_roles || '[]'),
    includeChannels: JSON.parse(row.include_channels || '[]'),
    excludeChannels: JSON.parse(row.exclude_channels || '[]'),
    enabled: Boolean(row.enabled),
    platformCommandId: row.platform_command_id || null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  });
  const columns = {
    description: 'description', responseText: 'response_text', responseType: 'response_type',
    embedTitle: 'embed_title', embedColor: 'embed_color', inputType: 'input_type', adminOnly: 'admin_only',
    cooldownSeconds: 'cooldown_seconds', allowedRoles: 'allowed_roles', includeChannels: 'include_channels',
    excludeChannels: 'exclude_channels', enabled: 'enabled', platformCommandId: 'platform_command_id',
  };
  const valueFor = (key, value) => {
    if (['allowedRoles', 'includeChannels', 'excludeChannels'].includes(key)) return JSON.stringify(value || []);
    if (key === 'adminOnly' || key === 'enabled') return value ? 1 : 0;
    return value;
  };

  function ensureGuild(guildId) {
    run('INSERT OR IGNORE INTO custom_command_guilds (guild_id) VALUES (?)', guildId);
    return getGuild(guildId);
  }
  function getGuild(guildId) {
    const row = one('SELECT guild_id,prefix FROM custom_command_guilds WHERE guild_id=?', guildId);
    return row ? { guildId: row.guild_id, prefix: row.prefix } : { guildId, prefix: null };
  }
  function setPrefix(guildId, prefix) {
    run(`INSERT INTO custom_command_guilds (guild_id,prefix) VALUES (?,?)
      ON CONFLICT(guild_id) DO UPDATE SET prefix=excluded.prefix`, guildId, prefix || null);
    return getGuild(guildId);
  }
  function createCommand(guildId, fields, now = Date.now()) {
    run(`INSERT INTO custom_commands
      (guild_id,name,description,response_text,response_type,embed_title,embed_color,input_type,admin_only,
       cooldown_seconds,allowed_roles,include_channels,exclude_channels,enabled,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, guildId, fields.name, fields.description, fields.responseText,
      fields.responseType || 'text', fields.embedTitle || '', fields.embedColor || '#5865F2', fields.inputType || 'none',
      fields.adminOnly ? 1 : 0, fields.cooldownSeconds || 0, JSON.stringify(fields.allowedRoles || []),
      JSON.stringify(fields.includeChannels || []), JSON.stringify(fields.excludeChannels || []), fields.enabled ? 1 : 0, now, now);
    return getCommand(guildId, fields.name);
  }
  function getCommand(guildId, name) {
    return parse(one('SELECT * FROM custom_commands WHERE guild_id=? AND name=?', guildId, name)) || null;
  }
  function listCommands(guildId, { enabledOnly = false } = {}) {
    const rows = enabledOnly
      ? all('SELECT * FROM custom_commands WHERE guild_id=? AND enabled=1 ORDER BY name', guildId)
      : all('SELECT * FROM custom_commands WHERE guild_id=? ORDER BY name', guildId);
    return rows.map(parse);
  }
  function updateCommand(guildId, name, fields, now = Date.now()) {
    const current = getCommand(guildId, name);
    if (!current) return null;
    const next = { ...current, ...fields };
    const changes = Object.keys(fields).filter((key) => columns[key]);
    if (changes.length) {
      const assignments = changes.map((key) => `${columns[key]}=?`).join(',');
      run(`UPDATE custom_commands SET ${assignments},updated_at=? WHERE guild_id=? AND name=?`,
        ...changes.map((key) => valueFor(key, next[key])), now, guildId, name);
    }
    if (next.name !== name) {
      run('UPDATE custom_commands SET name=?,updated_at=? WHERE guild_id=? AND name=?', next.name, now, guildId, name);
      run('UPDATE custom_command_cooldowns SET command_name=? WHERE guild_id=? AND command_name=?', next.name, guildId, name);
    }
    return getCommand(guildId, next.name);
  }
  function setPlatformCommandId(guildId, name, id) {
    run('UPDATE custom_commands SET platform_command_id=?,updated_at=? WHERE guild_id=? AND name=?', id || null, Date.now(), guildId, name);
    return getCommand(guildId, name);
  }
  function deleteCommand(guildId, name) {
    run('DELETE FROM custom_command_cooldowns WHERE guild_id=? AND command_name=?', guildId, name);
    return run('DELETE FROM custom_commands WHERE guild_id=? AND name=?', guildId, name).changes > 0;
  }
  function claimCooldown(guildId, name, userId, now, cooldownSeconds) {
    if (cooldownSeconds <= 0) return true;
    const result = run(`INSERT INTO custom_command_cooldowns (guild_id,command_name,user_id,last_triggered_at) VALUES (?,?,?,?)
      ON CONFLICT(guild_id,command_name,user_id) DO UPDATE SET last_triggered_at=excluded.last_triggered_at
      WHERE custom_command_cooldowns.last_triggered_at <= excluded.last_triggered_at - ?`,
    guildId, name, userId, now, cooldownSeconds * 1000);
    return result.changes > 0;
  }
  function cooldownRemaining(guildId, name, userId, now, cooldownSeconds) {
    if (cooldownSeconds <= 0) return 0;
    const row = one('SELECT last_triggered_at FROM custom_command_cooldowns WHERE guild_id=? AND command_name=? AND user_id=?', guildId, name, userId);
    return row ? Math.max(0, Math.ceil((Number(row.last_triggered_at) + cooldownSeconds * 1000 - now) / 1000)) : 0;
  }
  function clearCooldown(guildId, name, userId, now) {
    run('DELETE FROM custom_command_cooldowns WHERE guild_id=? AND command_name=? AND user_id=? AND last_triggered_at=?', guildId, name, userId, now);
  }

  return {
    ensureGuild, getGuild, setPrefix, createCommand, getCommand, listCommands, updateCommand,
    setPlatformCommandId, deleteCommand, claimCooldown, cooldownRemaining, clearCooldown,
    close: () => db.close(),
  };
}

module.exports = { createStore };
