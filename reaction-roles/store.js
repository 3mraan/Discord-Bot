const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createStore(file = process.env.REACTION_ROLES_DB || path.join(__dirname, '..', 'data', 'reaction-roles.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS reaction_role_config (
      guild_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS reaction_role_panels (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      name TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#5865F2',
      mode TEXT NOT NULL DEFAULT 'buttons' CHECK(mode IN ('buttons', 'select')),
      max_roles INTEGER NOT NULL DEFAULT 1 CHECK(max_roles BETWEEN 1 AND 25),
      channel_id TEXT,
      message_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS reaction_role_panels_guild ON reaction_role_panels(guild_id, id);
    CREATE TABLE IF NOT EXISTS reaction_role_entries (
      panel_id INTEGER NOT NULL REFERENCES reaction_role_panels(id) ON DELETE CASCADE,
      role_id TEXT NOT NULL,
      name TEXT NOT NULL,
      label TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      emoji TEXT,
      exclusive_group TEXT,
      admin_approved INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY(panel_id, role_id)
    );
    CREATE INDEX IF NOT EXISTS reaction_role_entries_role ON reaction_role_entries(role_id);
  `);
  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);

  function ensureGuild(guildId) {
    run('INSERT OR IGNORE INTO reaction_role_config (guild_id, enabled, updated_at) VALUES (?, 0, ?)', guildId, Date.now());
    return getConfig(guildId);
  }
  function getConfig(guildId) {
    const row = one('SELECT * FROM reaction_role_config WHERE guild_id=?', guildId);
    return row ? { guildId, enabled: Boolean(row.enabled), updatedAt: row.updated_at } : { guildId, enabled: false, updatedAt: 0 };
  }
  function setEnabled(guildId, enabled, now = Date.now()) {
    run(`INSERT INTO reaction_role_config (guild_id, enabled, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(guild_id) DO UPDATE SET enabled=excluded.enabled, updated_at=excluded.updated_at`, guildId, enabled ? 1 : 0, now);
    return getConfig(guildId);
  }
  function getPanel(guildId, id) {
    const row = one('SELECT * FROM reaction_role_panels WHERE guild_id=? AND id=?', guildId, id);
    return row ? { ...row, roles: listRoles(guildId, id) } : null;
  }
  function listPanels(guildId) {
    return all('SELECT id FROM reaction_role_panels WHERE guild_id=? ORDER BY id', guildId).map((r) => getPanel(guildId, r.id));
  }
  function createPanel(guildId, panel, now = Date.now()) {
    const result = run(`INSERT INTO reaction_role_panels
      (guild_id, name, title, description, color, mode, max_roles, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, guildId, panel.name, panel.title, panel.description,
    panel.color || '#5865F2', panel.mode || 'buttons', panel.maxRoles || 1, now, now);
    return getPanel(guildId, Number(result.lastInsertRowid));
  }
  function updatePanel(guildId, id, fields, now = Date.now()) {
    const panel = getPanel(guildId, id);
    if (!panel) return null;
    run(`UPDATE reaction_role_panels SET name=?, title=?, description=?, color=?, mode=?, max_roles=?, updated_at=?
      WHERE guild_id=? AND id=?`, fields.name ?? panel.name, fields.title ?? panel.title,
    fields.description ?? panel.description, fields.color ?? panel.color, fields.mode ?? panel.mode,
    fields.maxRoles ?? panel.max_roles, now, guildId, id);
    return getPanel(guildId, id);
  }
  function deletePanel(guildId, id) {
    return run('DELETE FROM reaction_role_panels WHERE guild_id=? AND id=?', guildId, id).changes > 0;
  }
  function listRoles(guildId, panelId) {
    return all(`SELECT e.* FROM reaction_role_entries e JOIN reaction_role_panels p ON p.id=e.panel_id
      WHERE p.guild_id=? AND e.panel_id=? ORDER BY e.created_at, e.name`, guildId, panelId);
  }
  function getRole(guildId, panelId, roleId) {
    return one(`SELECT e.* FROM reaction_role_entries e JOIN reaction_role_panels p ON p.id=e.panel_id
      WHERE p.guild_id=? AND e.panel_id=? AND e.role_id=?`, guildId, panelId, roleId) || null;
  }
  function addRole(guildId, panelId, entry, now = Date.now()) {
    if (!getPanel(guildId, panelId)) return null;
    run(`INSERT INTO reaction_role_entries
      (panel_id, role_id, name, label, description, emoji, exclusive_group, admin_approved, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, panelId, entry.roleId, entry.name, entry.label,
    entry.description || '', entry.emoji || null, entry.exclusiveGroup || null, entry.adminApproved ? 1 : 0, now);
    run('UPDATE reaction_role_panels SET updated_at=? WHERE id=?', now, panelId);
    return getRole(guildId, panelId, entry.roleId);
  }
  function removeRole(guildId, panelId, roleId, now = Date.now()) {
    const changed = run(`DELETE FROM reaction_role_entries WHERE panel_id=? AND role_id=?
      AND panel_id IN (SELECT id FROM reaction_role_panels WHERE guild_id=?)`, panelId, roleId, guildId).changes > 0;
    if (changed) run('UPDATE reaction_role_panels SET updated_at=? WHERE guild_id=? AND id=?', now, guildId, panelId);
    return changed;
  }
  function removeRoleFromGuild(guildId, roleId) {
    return run(`DELETE FROM reaction_role_entries WHERE role_id=? AND panel_id IN
      (SELECT id FROM reaction_role_panels WHERE guild_id=?)`, roleId, guildId).changes;
  }
  function setPanelMessage(guildId, id, channelId, messageId, now = Date.now()) {
    run('UPDATE reaction_role_panels SET channel_id=?, message_id=?, updated_at=? WHERE guild_id=? AND id=?',
      channelId, messageId, now, guildId, id);
    return getPanel(guildId, id);
  }
  return { ensureGuild, getConfig, setEnabled, getPanel, listPanels, createPanel, updatePanel,
    deletePanel, listRoles, getRole, addRole, removeRole, removeRoleFromGuild, setPanelMessage,
    close: () => db.close() };
}

module.exports = { createStore };
