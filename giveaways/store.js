const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createStore(file = process.env.GIVEAWAYS_DB || path.join(__dirname, '..', 'data', 'giveaways.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS giveaways (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      channel_id TEXT NOT NULL,
      message_id TEXT,
      prize TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      color TEXT NOT NULL,
      duration_ms INTEGER NOT NULL,
      winner_count INTEGER NOT NULL,
      required_role_id TEXT,
      bonus_roles_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK(status IN ('pending', 'active', 'ended', 'cancelled')),
      created_by TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      ended_at INTEGER,
      ended_by TEXT,
      latest_winners_json TEXT NOT NULL DEFAULT '[]',
      cancel_reason TEXT
    );
    CREATE INDEX IF NOT EXISTS giveaways_active_due ON giveaways(status, ends_at);
    CREATE INDEX IF NOT EXISTS giveaways_guild_history ON giveaways(guild_id, status, id DESC);
    CREATE TABLE IF NOT EXISTS giveaway_participants (
      giveaway_id INTEGER NOT NULL REFERENCES giveaways(id),
      user_id TEXT NOT NULL,
      tickets INTEGER NOT NULL CHECK(tickets >= 1),
      bonus_role_ids_json TEXT NOT NULL DEFAULT '[]',
      entered_at INTEGER NOT NULL,
      PRIMARY KEY(giveaway_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS giveaway_participants_order ON giveaway_participants(giveaway_id, entered_at, user_id);
    CREATE TABLE IF NOT EXISTS giveaway_exclusions (
      giveaway_id INTEGER NOT NULL REFERENCES giveaways(id),
      user_id TEXT NOT NULL,
      excluded_by TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      excluded_at INTEGER NOT NULL,
      PRIMARY KEY(giveaway_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS giveaway_draws (
      giveaway_id INTEGER NOT NULL REFERENCES giveaways(id),
      attempt INTEGER NOT NULL,
      winners_json TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      drawn_at INTEGER NOT NULL,
      PRIMARY KEY(giveaway_id, attempt)
    );
    CREATE TABLE IF NOT EXISTS giveaway_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      giveaway_id INTEGER NOT NULL REFERENCES giveaways(id),
      action TEXT NOT NULL,
      actor_id TEXT,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS giveaway_events_by_draw ON giveaway_events(giveaway_id, id);
  `);

  const one = (sql, ...params) => db.prepare(sql).get(...params);
  const all = (sql, ...params) => db.prepare(sql).all(...params);
  const run = (sql, ...params) => db.prepare(sql).run(...params);
  const transaction = (fn) => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const getGiveaway = (guildId, id) => one('SELECT * FROM giveaways WHERE guild_id=? AND id=?', guildId, id) || null;
  const addEvent = (id, action, actorId, details, now) => run(
    'INSERT INTO giveaway_events (giveaway_id, action, actor_id, details_json, created_at) VALUES (?, ?, ?, ?, ?)',
    id, action, actorId || null, JSON.stringify(details || {}), now,
  );

  function createGiveaway(guildId, data, now = Date.now()) {
    return transaction(() => {
      const result = run(`INSERT INTO giveaways
        (guild_id, channel_id, prize, title, description, color, duration_ms, winner_count,
         required_role_id, bonus_roles_json, status, created_by, created_at, ends_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      guildId, data.channelId, data.prize, data.title, data.description, data.color, data.durationMs,
      data.winnerCount, data.requiredRoleId || null, JSON.stringify(data.bonusRoles || []), data.createdBy,
      now, now + data.durationMs);
      const giveaway = one('SELECT * FROM giveaways WHERE id=?', Number(result.lastInsertRowid));
      addEvent(giveaway.id, 'created', data.createdBy, { prize: data.prize, endsAt: giveaway.ends_at }, now);
      return giveaway;
    });
  }

  function activateGiveaway(guildId, id, channelId, messageId) {
    return transaction(() => {
      const changed = run(`UPDATE giveaways SET status='active', channel_id=?, message_id=?
        WHERE guild_id=? AND id=? AND status='pending'`, channelId, messageId, guildId, id).changes;
      if (changed) addEvent(id, 'published', null, { channelId, messageId }, Date.now());
      return changed ? getGiveaway(guildId, id) : null;
    });
  }

  function failPending(guildId, id, reason, now = Date.now()) {
    return transaction(() => {
      const changed = run(`UPDATE giveaways SET status='cancelled', ended_at=?, cancel_reason=?
        WHERE guild_id=? AND id=? AND status='pending'`, now, String(reason || 'لم يكتمل نشر الرسالة').slice(0, 500), guildId, id).changes;
      if (changed) addEvent(id, 'publish_failed', null, { reason: String(reason || '').slice(0, 300) }, now);
      return Boolean(changed);
    });
  }

  function get(guildId, id) { return getGiveaway(guildId, id); }
  function listActive(guildId) {
    return guildId
      ? all("SELECT * FROM giveaways WHERE guild_id=? AND status='active' ORDER BY ends_at", guildId)
      : all("SELECT * FROM giveaways WHERE status='active' ORDER BY ends_at");
  }
  function listHistory(guildId, limit = 20, offset = 0) {
    return all(`SELECT * FROM giveaways WHERE guild_id=? AND status IN ('ended','cancelled')
      ORDER BY COALESCE(ended_at, created_at) DESC, id DESC LIMIT ? OFFSET ?`, guildId, limit, offset);
  }
  function listPending() { return all("SELECT * FROM giveaways WHERE status='pending'"); }

  function recordJoin(guildId, id, userId, tickets, bonusRoleIds = [], now = Date.now()) {
    return transaction(() => {
      const giveaway = getGiveaway(guildId, id);
      if (!giveaway || giveaway.status !== 'active') return { status: 'unavailable' };
      if (giveaway.ends_at <= now) return { status: 'expired' };
      if (one('SELECT 1 FROM giveaway_exclusions WHERE giveaway_id=? AND user_id=?', id, userId)) return { status: 'excluded' };
      const changed = run(`INSERT OR IGNORE INTO giveaway_participants
        (giveaway_id, user_id, tickets, bonus_role_ids_json, entered_at) VALUES (?, ?, ?, ?, ?)`,
      id, userId, tickets, JSON.stringify(bonusRoleIds), now).changes;
      const count = one(`SELECT COUNT(*) AS count FROM giveaway_participants p
        LEFT JOIN giveaway_exclusions x ON x.giveaway_id=p.giveaway_id AND x.user_id=p.user_id
        WHERE p.giveaway_id=? AND x.user_id IS NULL`, id).count;
      if (changed) addEvent(id, 'joined', userId, { tickets, bonusRoleIds }, now);
      return { status: changed ? 'joined' : 'duplicate', count };
    });
  }

  function participantCount(id) {
    return one(`SELECT COUNT(*) AS count FROM giveaway_participants p
      LEFT JOIN giveaway_exclusions x ON x.giveaway_id=p.giveaway_id AND x.user_id=p.user_id
      WHERE p.giveaway_id=? AND x.user_id IS NULL`, id)?.count || 0;
  }
  function listParticipants(id, limit = 25, offset = 0) {
    return all(`SELECT p.*, x.excluded_by, x.reason AS exclusion_reason, x.excluded_at
      FROM giveaway_participants p LEFT JOIN giveaway_exclusions x
        ON x.giveaway_id=p.giveaway_id AND x.user_id=p.user_id
      WHERE p.giveaway_id=? ORDER BY p.entered_at, p.user_id LIMIT ? OFFSET ?`, id, limit, offset);
  }
  function eligibleParticipants(id) {
    return all(`SELECT p.* FROM giveaway_participants p
      LEFT JOIN giveaway_exclusions x ON x.giveaway_id=p.giveaway_id AND x.user_id=p.user_id
      WHERE p.giveaway_id=? AND x.user_id IS NULL ORDER BY p.entered_at, p.user_id`, id);
  }
  function listDraws(id) {
    return all('SELECT * FROM giveaway_draws WHERE giveaway_id=? ORDER BY attempt', id);
  }

  function exclude(guildId, id, userId, actorId, reason = '', now = Date.now()) {
    return transaction(() => {
      const giveaway = getGiveaway(guildId, id);
      if (!giveaway || giveaway.status !== 'active') return { status: 'unavailable' };
      const existed = Boolean(one('SELECT 1 FROM giveaway_participants WHERE giveaway_id=? AND user_id=?', id, userId));
      run(`INSERT INTO giveaway_exclusions (giveaway_id, user_id, excluded_by, reason, excluded_at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(giveaway_id, user_id) DO UPDATE SET
          excluded_by=excluded.excluded_by, reason=excluded.reason, excluded_at=excluded.excluded_at`,
      id, userId, actorId, String(reason).slice(0, 500), now);
      addEvent(id, 'excluded', actorId, { userId, reason: String(reason).slice(0, 300), wasParticipant: existed }, now);
      return { status: 'excluded', wasParticipant: existed, count: participantCount(id) };
    });
  }

  function recordDraw(guildId, id, winners, actorId, now = Date.now(), { reroll = false } = {}) {
    return transaction(() => {
      const giveaway = getGiveaway(guildId, id);
      if (!giveaway || (reroll ? giveaway.status !== 'ended' : giveaway.status !== 'active')) return null;
      const previous = one('SELECT MAX(attempt) AS attempt FROM giveaway_draws WHERE giveaway_id=?', id)?.attempt || 0;
      const attempt = previous + 1;
      const winnerIds = winners.map((winner) => String(typeof winner === 'string' ? winner : winner.user_id));
      run('INSERT INTO giveaway_draws (giveaway_id, attempt, winners_json, actor_id, drawn_at) VALUES (?, ?, ?, ?, ?)',
        id, attempt, JSON.stringify(winnerIds), actorId, now);
      run(`UPDATE giveaways SET status='ended', ended_at=?, ended_by=?, latest_winners_json=?
        WHERE guild_id=? AND id=?`, now, actorId, JSON.stringify(winnerIds), guildId, id);
      addEvent(id, reroll ? 'rerolled' : 'ended', actorId, { attempt, winners: winnerIds }, now);
      return getGiveaway(guildId, id);
    });
  }

  function cancel(guildId, id, actorId, reason = 'إلغاء إداري', now = Date.now()) {
    return transaction(() => {
      const changed = run(`UPDATE giveaways SET status='cancelled', ended_at=?, ended_by=?, cancel_reason=?
        WHERE guild_id=? AND id=? AND status='active'`, now, actorId, String(reason).slice(0, 500), guildId, id).changes;
      if (!changed) return null;
      addEvent(id, 'cancelled', actorId, { reason: String(reason).slice(0, 300) }, now);
      return getGiveaway(guildId, id);
    });
  }

  function events(id) { return all('SELECT * FROM giveaway_events WHERE giveaway_id=? ORDER BY id', id); }

  return {
    createGiveaway, activateGiveaway, failPending, get, listActive, listHistory, listPending,
    recordJoin, participantCount, listParticipants, eligibleParticipants, listDraws,
    exclude, recordDraw, cancel, events, close: () => db.close(),
  };
}

module.exports = { createStore };
