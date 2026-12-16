const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const STATUSES = new Set(['pending', 'review', 'accepted', 'rejected']);
const VOTES = new Set(['approve', 'reject']);

function createStore(file = process.env.SUGGESTIONS_DB || path.join(__dirname, '..', 'data', 'suggestions.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS suggestion_config (
      guild_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0, 1)),
      channel_id TEXT,
      reviewer_role_id TEXT,
      results_channel_id TEXT,
      message_template TEXT,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      message_id TEXT,
      title TEXT NOT NULL,
      details TEXT NOT NULL,
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'review', 'accepted', 'rejected')),
      status_reason TEXT,
      reviewed_by TEXT,
      reviewed_at INTEGER,
      voting_closed INTEGER NOT NULL DEFAULT 0 CHECK(voting_closed IN (0, 1)),
      voting_closed_by TEXT,
      voting_closed_at INTEGER,
      deleted_at INTEGER,
      deleted_by TEXT,
      delete_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS suggestions_by_guild ON suggestions(guild_id, deleted_at, id DESC);
    CREATE TABLE IF NOT EXISTS suggestion_votes (
      suggestion_id INTEGER NOT NULL REFERENCES suggestions(id),
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      vote TEXT NOT NULL CHECK(vote IN ('approve', 'reject')),
      created_at INTEGER NOT NULL,
      PRIMARY KEY(suggestion_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS suggestion_votes_guild ON suggestion_votes(guild_id, suggestion_id);
    CREATE TABLE IF NOT EXISTS suggestion_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      suggestion_id INTEGER REFERENCES suggestions(id),
      action TEXT NOT NULL,
      actor_id TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS suggestion_events_by_proposal ON suggestion_events(guild_id, suggestion_id, id);
    CREATE TABLE IF NOT EXISTS suggestion_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      suggestion_id INTEGER NOT NULL REFERENCES suggestions(id),
      author_id TEXT NOT NULL,
      body TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS suggestion_comments_by_proposal ON suggestion_comments(guild_id, suggestion_id, id DESC);
  `);

  // ترحيل إضافي آمن لقواعد البيانات التي أُنشئت بإصدار أقدم من الوحدة.
  const configColumns = new Set(db.prepare('PRAGMA table_info(suggestion_config)').all().map((column) => column.name));
  if (!configColumns.has('results_channel_id')) db.exec('ALTER TABLE suggestion_config ADD COLUMN results_channel_id TEXT');
  if (!configColumns.has('message_template')) db.exec('ALTER TABLE suggestion_config ADD COLUMN message_template TEXT');

  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const transaction = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const proposalRow = (guildId, id) => one('SELECT * FROM suggestions WHERE guild_id=? AND id=?', String(guildId), Number(id)) || null;
  const addEvent = (guildId, suggestionId, action, actorId, details, now) => run(
    'INSERT INTO suggestion_events (guild_id, suggestion_id, action, actor_id, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    String(guildId), suggestionId ?? null, action, actorId || null, JSON.stringify(details || {}), Number(now),
  );
  const counts = (id) => {
    const row = one(`SELECT SUM(CASE WHEN vote='approve' THEN 1 ELSE 0 END) AS approve,
      SUM(CASE WHEN vote='reject' THEN 1 ELSE 0 END) AS reject, COUNT(*) AS total
      FROM suggestion_votes WHERE suggestion_id=?`, Number(id)) || {};
    return { approve: Number(row.approve || 0), reject: Number(row.reject || 0), total: Number(row.total || 0) };
  };

  function getConfig(guildId) {
    const row = one('SELECT * FROM suggestion_config WHERE guild_id=?', String(guildId));
    return row ? { enabled: Boolean(row.enabled), channelId: row.channel_id, reviewerRoleId: row.reviewer_role_id,
      resultsChannelId: row.results_channel_id ?? null, messageTemplate: row.message_template ?? null, updatedAt: row.updated_at }
      : { enabled: false, channelId: null, reviewerRoleId: null, resultsChannelId: null, messageTemplate: null, updatedAt: null };
  }

  function saveConfig(guildId, config, actorId, now = Date.now()) {
    return transaction(() => {
      const normalized = {
        enabled: Boolean(config.enabled), channelId: config.channelId || null,
        reviewerRoleId: config.reviewerRoleId || null, resultsChannelId: config.resultsChannelId || null,
        messageTemplate: config.messageTemplate || null,
      };
      run(`INSERT INTO suggestion_config (guild_id, enabled, channel_id, reviewer_role_id, results_channel_id, message_template, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(guild_id) DO UPDATE SET enabled=excluded.enabled,
        channel_id=excluded.channel_id, reviewer_role_id=excluded.reviewer_role_id,
        results_channel_id=excluded.results_channel_id, message_template=excluded.message_template, updated_at=excluded.updated_at`,
      String(guildId), normalized.enabled ? 1 : 0, normalized.channelId, normalized.reviewerRoleId,
      normalized.resultsChannelId, normalized.messageTemplate, Number(now));
      addEvent(guildId, null, 'config_changed', actorId, normalized, now);
      return getConfig(guildId);
    });
  }

  function createProposal(guildId, data, now = Date.now()) {
    return transaction(() => {
      const result = run(`INSERT INTO suggestions (guild_id, channel_id, title, details, created_by, created_at, status)
        VALUES (?, ?, ?, ?, ?, ?, 'pending')`, String(guildId), String(data.channelId), String(data.title).trim(),
      String(data.details).trim(), String(data.createdBy), Number(now));
      const id = Number(result.lastInsertRowid);
      addEvent(guildId, id, 'created', data.createdBy, { title: String(data.title).trim() }, now);
      return proposalRow(guildId, id);
    });
  }

  function publishProposal(guildId, id, channelId, messageId, now = Date.now()) {
    return transaction(() => {
      const changed = run(`UPDATE suggestions SET channel_id=?, message_id=? WHERE guild_id=? AND id=?
        AND message_id IS NULL AND deleted_at IS NULL`, String(channelId), String(messageId), String(guildId), Number(id)).changes;
      if (!changed) return null;
      addEvent(guildId, id, 'published', null, { channelId: String(channelId), messageId: String(messageId) }, now);
      return proposalRow(guildId, id);
    });
  }

  function failPublish(guildId, id, reason, now = Date.now()) {
    return transaction(() => {
      const changed = run(`UPDATE suggestions SET deleted_at=?, delete_reason=? WHERE guild_id=? AND id=? AND message_id IS NULL AND deleted_at IS NULL`,
        Number(now), String(reason || 'تعذر نشر المقترح').slice(0, 500), String(guildId), Number(id)).changes;
      if (changed) addEvent(guildId, id, 'publish_failed', null, { reason: String(reason || '').slice(0, 300) }, now);
      return Boolean(changed);
    });
  }

  function get(guildId, id, { includeDeleted = false } = {}) {
    const row = proposalRow(guildId, id);
    return row && (includeDeleted || row.deleted_at === null) ? row : null;
  }

  function list(guildId, limit = 20, offset = 0) {
    return all(`SELECT * FROM suggestions WHERE guild_id=? AND deleted_at IS NULL
      ORDER BY id DESC LIMIT ? OFFSET ?`, String(guildId), Math.max(1, Math.min(100, Number(limit) || 20)), Math.max(0, Number(offset) || 0));
  }

  function setStatus(guildId, id, status, actorId, reason = '', now = Date.now()) {
    if (!STATUSES.has(status)) throw new TypeError('حالة المقترح غير صالحة.');
    return transaction(() => {
      const existing = proposalRow(guildId, id);
      if (!existing || existing.deleted_at !== null) return null;
      const normalizedReason = String(reason || '').trim().slice(0, 500) || null;
      const closeVoting = ['accepted', 'rejected'].includes(status) && !existing.voting_closed;
      run(`UPDATE suggestions SET status=?, status_reason=?, reviewed_by=?, reviewed_at=?,
        voting_closed=CASE WHEN ? THEN 1 ELSE voting_closed END,
        voting_closed_by=CASE WHEN ? THEN ? ELSE voting_closed_by END,
        voting_closed_at=CASE WHEN ? THEN ? ELSE voting_closed_at END
        WHERE guild_id=? AND id=?`,
      status, normalizedReason, String(actorId), Number(now), closeVoting ? 1 : 0,
      closeVoting ? 1 : 0, String(actorId), closeVoting ? 1 : 0, Number(now), String(guildId), Number(id));
      addEvent(guildId, id, 'status_changed', actorId, { from: existing.status, to: status, reason: normalizedReason }, now);
      if (closeVoting) addEvent(guildId, id, 'voting_closed', actorId, { automatic: true }, now);
      return proposalRow(guildId, id);
    });
  }

  function closeVoting(guildId, id, actorId, now = Date.now()) {
    return transaction(() => {
      const existing = proposalRow(guildId, id);
      if (!existing || existing.deleted_at !== null || existing.voting_closed) return null;
      run('UPDATE suggestions SET voting_closed=1, voting_closed_by=?, voting_closed_at=? WHERE guild_id=? AND id=?',
        String(actorId), Number(now), String(guildId), Number(id));
      addEvent(guildId, id, 'voting_closed', actorId, {}, now);
      return proposalRow(guildId, id);
    });
  }

  function softDelete(guildId, id, actorId, reason = '', now = Date.now()) {
    return transaction(() => {
      const existing = proposalRow(guildId, id);
      if (!existing || existing.deleted_at !== null) return null;
      const normalizedReason = String(reason || '').trim().slice(0, 300) || null;
      run('UPDATE suggestions SET deleted_at=?, deleted_by=?, delete_reason=? WHERE guild_id=? AND id=?',
        Number(now), String(actorId), normalizedReason, String(guildId), Number(id));
      addEvent(guildId, id, 'soft_deleted', actorId, { reason: normalizedReason }, now);
      return proposalRow(guildId, id);
    });
  }

  function recordVote(guildId, id, userId, vote, now = Date.now()) {
    if (!VOTES.has(vote)) throw new TypeError('نوع التصويت غير صالح.');
    return transaction(() => {
      const proposal = proposalRow(guildId, id);
      if (!proposal || proposal.deleted_at !== null || !proposal.message_id) return { status: 'unavailable' };
      if (proposal.voting_closed || ['accepted', 'rejected'].includes(proposal.status)) return { status: 'closed', counts: counts(id) };
      const inserted = run(`INSERT OR IGNORE INTO suggestion_votes (suggestion_id, guild_id, user_id, vote, created_at)
        VALUES (?, ?, ?, ?, ?)`, Number(id), String(guildId), String(userId), vote, Number(now)).changes;
      if (!inserted) return { status: 'duplicate', counts: counts(id) };
      addEvent(guildId, id, 'voted', userId, { vote }, now);
      return { status: 'voted', counts: counts(id) };
    });
  }

  function voteCounts(guildId, id) {
    const proposal = proposalRow(guildId, id);
    return proposal ? counts(id) : null;
  }

  function addComment(guildId, id, authorId, body, now = Date.now()) {
    return transaction(() => {
      const proposal = proposalRow(guildId, id);
      if (!proposal || proposal.deleted_at !== null || !proposal.message_id) return null;
      const text = String(body || '').trim().slice(0, 1500);
      if (!text) throw new TypeError('اكتب نص الرد الإداري.');
      const result = run(`INSERT INTO suggestion_comments (guild_id, suggestion_id, author_id, body, created_at)
        VALUES (?, ?, ?, ?, ?)`, String(guildId), Number(id), String(authorId), text, Number(now));
      const comment = one('SELECT * FROM suggestion_comments WHERE id=?', Number(result.lastInsertRowid));
      addEvent(guildId, id, 'comment_added', authorId, { commentId: comment.id }, now);
      return comment;
    });
  }

  function comments(guildId, id, limit = 10) {
    return all(`SELECT * FROM suggestion_comments WHERE guild_id=? AND suggestion_id=?
      ORDER BY id DESC LIMIT ?`, String(guildId), Number(id), Math.max(1, Math.min(50, Number(limit) || 10)));
  }

  function events(guildId, id = null) {
    const rows = id === null
      ? all('SELECT * FROM suggestion_events WHERE guild_id=? ORDER BY id', String(guildId))
      : all('SELECT * FROM suggestion_events WHERE guild_id=? AND suggestion_id=? ORDER BY id', String(guildId), Number(id));
    return rows.map((row) => ({ ...row, details: JSON.parse(row.details_json || '{}') }));
  }

  return { getConfig, saveConfig, createProposal, publishProposal, failPublish, get, list, setStatus,
    closeVoting, softDelete, recordVote, voteCounts, addComment, comments, events, close: () => db.close() };
}

module.exports = { createStore, STATUSES, VOTES };
