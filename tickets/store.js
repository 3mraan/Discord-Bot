const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createStore(file = process.env.TICKETS_DB || path.join(__dirname, '..', 'data', 'tickets.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS config (
      guild_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0, mode TEXT NOT NULL DEFAULT 'channel',
      panel_channel_id TEXT, ticket_category_id TEXT, transcript_channel_id TEXT,
      auto_panel_channel_id TEXT, auto_category_id TEXT,
      max_open_per_user INTEGER NOT NULL DEFAULT 1, staff_roles TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS ticket_types (
      guild_id TEXT NOT NULL, type_key TEXT NOT NULL, label TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '', button_label TEXT NOT NULL,
      support_role_id TEXT, created_at INTEGER NOT NULL,
      PRIMARY KEY (guild_id, type_key)
    );
    CREATE TABLE IF NOT EXISTS panels (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, channel_id TEXT,
      message_id TEXT, title TEXT NOT NULL, description TEXT NOT NULL, color TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS panel_types (
      panel_id INTEGER NOT NULL REFERENCES panels(id) ON DELETE CASCADE,
      type_key TEXT NOT NULL, PRIMARY KEY (panel_id, type_key)
    );
    CREATE TABLE IF NOT EXISTS tickets (
      id INTEGER PRIMARY KEY AUTOINCREMENT, guild_id TEXT NOT NULL, channel_id TEXT UNIQUE,
      user_id TEXT NOT NULL, type_key TEXT NOT NULL, type_label TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'creating', claimed_by TEXT,
      created_at INTEGER NOT NULL, closed_at INTEGER, closed_by TEXT,
      transcript_at INTEGER, last_error TEXT
    );
    CREATE INDEX IF NOT EXISTS tickets_user_status ON tickets(guild_id, user_id, status);
    CREATE INDEX IF NOT EXISTS tickets_guild_status ON tickets(guild_id, status, id DESC);
    CREATE TABLE IF NOT EXISTS ticket_members (
      ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL, added_by TEXT NOT NULL, added_at INTEGER NOT NULL,
      PRIMARY KEY(ticket_id, user_id)
    );
  `);
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  function ensureConfig(guildId) {
    run('INSERT OR IGNORE INTO config (guild_id) VALUES (?)', guildId);
    return getConfig(guildId);
  }
  function getConfig(guildId) {
    const row = one('SELECT * FROM config WHERE guild_id = ?', guildId);
    if (!row) return { guildId, enabled: false, mode: 'channel', panelChannelId: null, ticketCategoryId: null,
      transcriptChannelId: null, autoPanelChannelId: null, autoCategoryId: null, maxOpenPerUser: 1, staffRoles: [] };
    return { guildId, enabled: Boolean(row.enabled), mode: row.mode, panelChannelId: row.panel_channel_id,
      ticketCategoryId: row.ticket_category_id, transcriptChannelId: row.transcript_channel_id,
      autoPanelChannelId: row.auto_panel_channel_id, autoCategoryId: row.auto_category_id,
      maxOpenPerUser: row.max_open_per_user, staffRoles: JSON.parse(row.staff_roles || '[]') };
  }
  function saveConfig(guildId, config) {
    run(`INSERT INTO config (guild_id, enabled, mode, panel_channel_id, ticket_category_id, transcript_channel_id,
      auto_panel_channel_id, auto_category_id, max_open_per_user, staff_roles)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(guild_id) DO UPDATE SET enabled=excluded.enabled, mode=excluded.mode,
      panel_channel_id=excluded.panel_channel_id, ticket_category_id=excluded.ticket_category_id,
      transcript_channel_id=excluded.transcript_channel_id, auto_panel_channel_id=excluded.auto_panel_channel_id,
      auto_category_id=excluded.auto_category_id, max_open_per_user=excluded.max_open_per_user,
      staff_roles=excluded.staff_roles`, guildId, config.enabled ? 1 : 0, config.mode,
      config.panelChannelId ?? null, config.ticketCategoryId ?? null, config.transcriptChannelId ?? null,
      config.autoPanelChannelId ?? null, config.autoCategoryId ?? null,
      config.maxOpenPerUser ?? 1, JSON.stringify(config.staffRoles ?? []));
  }
  function listTypes(guildId) { return all('SELECT * FROM ticket_types WHERE guild_id = ? ORDER BY created_at, type_key', guildId); }
  function getType(guildId, key) { return one('SELECT * FROM ticket_types WHERE guild_id = ? AND type_key = ?', guildId, key); }
  function addType(guildId, type, now = Date.now()) {
    run('INSERT INTO ticket_types (guild_id, type_key, label, description, button_label, support_role_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      guildId, type.key, type.label, type.description || '', type.buttonLabel || type.label, type.supportRoleId || null, now);
    return getType(guildId, type.key);
  }
  function updateType(guildId, key, fields) {
    const current = getType(guildId, key);
    if (!current) return null;
    const next = { label: fields.label ?? current.label, description: fields.description ?? current.description,
      buttonLabel: fields.buttonLabel ?? current.button_label, supportRoleId: fields.supportRoleId === undefined ? current.support_role_id : fields.supportRoleId };
    run('UPDATE ticket_types SET label=?, description=?, button_label=?, support_role_id=? WHERE guild_id=? AND type_key=?',
      next.label, next.description, next.buttonLabel, next.supportRoleId, guildId, key);
    return getType(guildId, key);
  }
  function removeType(guildId, key) {
    const used = one("SELECT COUNT(*) AS n FROM tickets WHERE guild_id=? AND type_key=? AND status IN ('creating','open')", guildId, key).n;
    if (used) return false;
    db.prepare('DELETE FROM panel_types WHERE type_key=? AND panel_id IN (SELECT id FROM panels WHERE guild_id=?)').run(key, guildId);
    return run('DELETE FROM ticket_types WHERE guild_id=? AND type_key=?', guildId, key).changes > 0;
  }
  function createPanel(guildId, panel, now = Date.now()) {
    const result = run('INSERT INTO panels (guild_id, channel_id, title, description, color, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      guildId, panel.channelId ?? null, panel.title, panel.description, panel.color || '#5865F2', now, now);
    const id = Number(result.lastInsertRowid);
    const types = panel.typeKeys ?? listTypes(guildId).map((t) => t.type_key);
    for (const key of types) run('INSERT OR IGNORE INTO panel_types (panel_id, type_key) VALUES (?, ?)', id, key);
    return getPanel(guildId, id);
  }
  function getPanel(guildId, id) {
    const row = one('SELECT * FROM panels WHERE guild_id=? AND id=?', guildId, id);
    return row ? { ...row, active: Boolean(row.active), typeKeys: all('SELECT type_key FROM panel_types WHERE panel_id=? ORDER BY type_key', id).map((r) => r.type_key) } : null;
  }
  function listPanels(guildId) { return all('SELECT id FROM panels WHERE guild_id=? ORDER BY id').map((r) => getPanel(guildId, r.id)); }
  function updatePanel(guildId, id, fields) {
    const panel = getPanel(guildId, id);
    if (!panel) return null;
    run('UPDATE panels SET title=?, description=?, color=?, updated_at=? WHERE guild_id=? AND id=?',
      fields.title ?? panel.title, fields.description ?? panel.description, fields.color ?? panel.color, Date.now(), guildId, id);
    return getPanel(guildId, id);
  }
  function setPanelTypes(guildId, id, action, key) {
    if (!getPanel(guildId, id)) return false;
    if (action === 'add') run('INSERT OR IGNORE INTO panel_types (panel_id, type_key) VALUES (?, ?)', id, key);
    else run('DELETE FROM panel_types WHERE panel_id=? AND type_key=?', id, key);
    run('UPDATE panels SET updated_at=? WHERE id=?', Date.now(), id);
    return true;
  }
  function deletePanel(guildId, id) { return run('DELETE FROM panels WHERE guild_id=? AND id=?', guildId, id).changes > 0; }
  function setPanelMessage(guildId, id, channelId, messageId) {
    run('UPDATE panels SET channel_id=?, message_id=?, updated_at=? WHERE guild_id=? AND id=?', channelId, messageId, Date.now(), guildId, id);
    return getPanel(guildId, id);
  }
  function reserveTicket(guildId, userId, type, now = Date.now()) {
    const result = run(`INSERT INTO tickets (guild_id, user_id, type_key, type_label, status, created_at)
      VALUES (?, ?, ?, ?, 'creating', ?)`, guildId, userId, type.type_key, type.label, now);
    return getTicketById(Number(result.lastInsertRowid));
  }
  function getTicketById(id) { return one('SELECT * FROM tickets WHERE id=?', id) || null; }
  function getTicket(guildId, channelId) { return one('SELECT * FROM tickets WHERE guild_id=? AND channel_id=?', guildId, channelId) || null; }
  function getTicketByIdForGuild(guildId, id) { return one('SELECT * FROM tickets WHERE guild_id=? AND id=?', guildId, id) || null; }
  function setTicketChannel(id, channelId) { run("UPDATE tickets SET channel_id=?, status='open' WHERE id=?", channelId, id); return getTicketById(id); }
  function rollbackTicket(id) { run('DELETE FROM tickets WHERE id=?', id); }
  function markDeleted(id) { run("UPDATE tickets SET status='deleted' WHERE id=?", id); }
  function countOpen(guildId, userId) { return one("SELECT COUNT(*) AS n FROM tickets WHERE guild_id=? AND user_id=? AND status IN ('creating','open')", guildId, userId).n; }
  function listTickets(guildId, status = 'all', userId = null, limit = 50) {
    const allowed = new Set(['all', 'open', 'closed', 'creating']);
    const state = allowed.has(status) ? status : 'all';
    return all(`SELECT * FROM tickets WHERE guild_id=? AND (?='all' OR status=?) AND (? IS NULL OR user_id=?) ORDER BY id DESC LIMIT ?`,
      guildId, state, state, userId, userId, limit);
  }
  function claimTicket(id, userId) {
    return run("UPDATE tickets SET claimed_by=? WHERE id=? AND status='open' AND claimed_by IS NULL", userId, id).changes > 0;
  }
  function unclaimTicket(id, userId, force = false) {
    return run("UPDATE tickets SET claimed_by=NULL WHERE id=? AND status='open' AND (?=1 OR claimed_by=?)", id, force ? 1 : 0, userId).changes > 0;
  }
  function closeTicket(id, userId, now = Date.now()) {
    return run("UPDATE tickets SET status='closed', closed_at=?, closed_by=? WHERE id=? AND status='open'", now, userId, id).changes > 0;
  }
  function reopenTicket(id) { return run("UPDATE tickets SET status='open', closed_at=NULL, closed_by=NULL WHERE id=? AND status='closed'", id).changes > 0; }
  function moveTicket(id, type) { run('UPDATE tickets SET type_key=?, type_label=? WHERE id=?', type.type_key, type.label, id); return getTicketById(id); }
  function setTranscriptAt(id, now = Date.now()) { run('UPDATE tickets SET transcript_at=? WHERE id=?', now, id); }
  function addMember(ticketId, userId, addedBy, now = Date.now()) {
    return run('INSERT OR IGNORE INTO ticket_members VALUES (?, ?, ?, ?)', ticketId, userId, addedBy, now).changes > 0;
  }
  function removeMember(ticketId, userId) { return run('DELETE FROM ticket_members WHERE ticket_id=? AND user_id=?', ticketId, userId).changes > 0; }
  function ticketMembers(ticketId) { return all('SELECT * FROM ticket_members WHERE ticket_id=?', ticketId); }
  return { ensureConfig, getConfig, saveConfig, listTypes, getType, addType, updateType, removeType,
    createPanel, getPanel, listPanels, updatePanel, setPanelTypes, deletePanel, setPanelMessage,
    reserveTicket, getTicketById, getTicket, getTicketByIdForGuild, setTicketChannel, rollbackTicket, markDeleted,
    countOpen, listTickets, claimTicket, unclaimTicket, closeTicket, reopenTicket, moveTicket,
    setTranscriptAt, addMember, removeMember, ticketMembers, close: () => db.close() };
}
module.exports = { createStore };
