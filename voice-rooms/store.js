const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULTS = Object.freeze({
  enabled: false, triggerChannelId: null, categoryId: null, autoCategory: false,
  defaultName: 'غرفة {user}', panelMessage: 'مرحبًا {owner} في {room}. عدد الموجودين: {members}',
  buttonLabels: { lock: 'قفل / فتح', visibility: 'عامة / خاصة', count: 'عدد الأعضاء', rename: 'تغيير الاسم' }, staffRoles: [],
});

function createStore(file = process.env.VOICE_ROOMS_DB || path.join(__dirname, '..', 'data', 'voice-rooms.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS config (
      guild_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0,
      trigger_channel_id TEXT, category_id TEXT, auto_category INTEGER NOT NULL DEFAULT 0,
      default_name TEXT NOT NULL DEFAULT 'غرفة {user}', panel_message TEXT NOT NULL DEFAULT 'مرحبًا {owner} في {room}. عدد الموجودين: {members}',
      button_labels TEXT NOT NULL DEFAULT '{"lock":"قفل / فتح","visibility":"عامة / خاصة","count":"عدد الأعضاء","rename":"تغيير الاسم"}',
      staff_roles TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS active_rooms (
      guild_id TEXT NOT NULL, channel_id TEXT NOT NULL, owner_id TEXT NOT NULL,
      created_at INTEGER NOT NULL, is_private INTEGER NOT NULL DEFAULT 0, locked INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (guild_id, channel_id), UNIQUE (guild_id, owner_id)
    );
    CREATE INDEX IF NOT EXISTS active_rooms_owner ON active_rooms(guild_id, owner_id);
  `);
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  function ensureConfig(guildId) {
    run('INSERT OR IGNORE INTO config (guild_id) VALUES (?)', guildId);
    return getConfig(guildId);
  }
  function getConfig(guildId) {
    const row = one('SELECT * FROM config WHERE guild_id=?', guildId);
    if (!row) return { guildId, ...DEFAULTS, buttonLabels: { ...DEFAULTS.buttonLabels }, staffRoles: [] };
    let buttonLabels = DEFAULTS.buttonLabels;
    let staffRoles = [];
    try { buttonLabels = { ...DEFAULTS.buttonLabels, ...JSON.parse(row.button_labels || '{}') }; } catch {}
    try { staffRoles = JSON.parse(row.staff_roles || '[]'); } catch {}
    return { guildId, enabled: Boolean(row.enabled), triggerChannelId: row.trigger_channel_id,
      categoryId: row.category_id, autoCategory: Boolean(row.auto_category), defaultName: row.default_name,
      panelMessage: row.panel_message, buttonLabels, staffRoles };
  }
  function saveConfig(guildId, config) {
    run(`INSERT INTO config (guild_id, enabled, trigger_channel_id, category_id, auto_category, default_name, panel_message, button_labels, staff_roles)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id) DO UPDATE SET enabled=excluded.enabled, trigger_channel_id=excluded.trigger_channel_id,
      category_id=excluded.category_id, auto_category=excluded.auto_category, default_name=excluded.default_name,
      panel_message=excluded.panel_message, button_labels=excluded.button_labels, staff_roles=excluded.staff_roles`,
    guildId, config.enabled ? 1 : 0, config.triggerChannelId ?? null, config.categoryId ?? null,
    config.autoCategory ? 1 : 0, config.defaultName || DEFAULTS.defaultName,
    config.panelMessage || DEFAULTS.panelMessage, JSON.stringify(config.buttonLabels || DEFAULTS.buttonLabels),
    JSON.stringify(config.staffRoles || []));
    return getConfig(guildId);
  }
  function addRoom(guildId, channelId, ownerId, { createdAt = Date.now(), isPrivate = false, locked = false } = {}) {
    run('INSERT INTO active_rooms (guild_id, channel_id, owner_id, created_at, is_private, locked) VALUES (?, ?, ?, ?, ?, ?)',
      guildId, channelId, ownerId, createdAt, isPrivate ? 1 : 0, locked ? 1 : 0);
    return getRoom(guildId, channelId);
  }
  function getRoom(guildId, channelId) {
    const row = one('SELECT * FROM active_rooms WHERE guild_id=? AND channel_id=?', guildId, channelId);
    return row ? { ...row, is_private: Boolean(row.is_private), locked: Boolean(row.locked) } : null;
  }
  function getRoomByOwner(guildId, ownerId) {
    const row = one('SELECT * FROM active_rooms WHERE guild_id=? AND owner_id=?', guildId, ownerId);
    return row ? { ...row, is_private: Boolean(row.is_private), locked: Boolean(row.locked) } : null;
  }
  function listRooms(guildId) {
    return all('SELECT * FROM active_rooms WHERE guild_id=? ORDER BY created_at, channel_id', guildId)
      .map((row) => ({ ...row, is_private: Boolean(row.is_private), locked: Boolean(row.locked) }));
  }
  function setOwner(guildId, channelId, ownerId) {
    return run('UPDATE active_rooms SET owner_id=? WHERE guild_id=? AND channel_id=?', ownerId, guildId, channelId).changes > 0;
  }
  function setRoomFlags(guildId, channelId, fields) {
    const current = getRoom(guildId, channelId);
    if (!current) return null;
    const isPrivate = fields.isPrivate ?? current.is_private;
    const locked = fields.locked ?? current.locked;
    run('UPDATE active_rooms SET is_private=?, locked=? WHERE guild_id=? AND channel_id=?', isPrivate ? 1 : 0, locked ? 1 : 0, guildId, channelId);
    return getRoom(guildId, channelId);
  }
  function removeRoom(guildId, channelId) { return run('DELETE FROM active_rooms WHERE guild_id=? AND channel_id=?', guildId, channelId).changes > 0; }
  function clearRooms(guildId) { return run('DELETE FROM active_rooms WHERE guild_id=?', guildId).changes; }
  function resetGuild(guildId) {
    db.exec('BEGIN IMMEDIATE');
    try { clearRooms(guildId); run('DELETE FROM config WHERE guild_id=?', guildId); db.exec('COMMIT'); }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return { ensureConfig, getConfig, saveConfig, addRoom, getRoom, getRoomByOwner, listRooms,
    setOwner, setRoomFlags, removeRoom, clearRooms, resetGuild, close: () => db.close() };
}

module.exports = { createStore, DEFAULTS };
