const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function createStore(location = process.env.SCHEDULED_MESSAGES_DB || path.join(__dirname, '..', 'data', 'scheduled-messages')) {
  const memory = location === ':memory:';
  if (!memory) fs.mkdirSync(location, { recursive: true });
  const databases = new Map();
  const databaseFor = (guildId) => {
    const key = String(guildId);
    if (!databases.has(key)) {
      const file = memory ? ':memory:' : path.join(location, `${key}.sqlite`);
      const db = new DatabaseSync(file);
      db.exec(`
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
        CREATE TABLE IF NOT EXISTS guild_settings (
          guild_id TEXT PRIMARY KEY,
          timezone TEXT NOT NULL DEFAULT 'UTC'
        );
        CREATE TABLE IF NOT EXISTS scheduled_jobs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          guild_id TEXT NOT NULL,
          channel_id TEXT NOT NULL,
          text TEXT NOT NULL DEFAULT '',
          embed_title TEXT,
          embed_description TEXT,
          embed_color TEXT NOT NULL DEFAULT '#5865F2',
          recurrence TEXT NOT NULL CHECK(recurrence IN ('once','daily','weekly','monthly')),
          timezone TEXT NOT NULL,
          local_datetime TEXT NOT NULL,
          end_date TEXT,
          anchor_day INTEGER NOT NULL,
          next_local_datetime TEXT,
          next_run_at INTEGER,
          status TEXT NOT NULL CHECK(status IN ('active','paused','completed','deleted')),
          created_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS scheduled_jobs_due ON scheduled_jobs(status, next_run_at);
        CREATE TABLE IF NOT EXISTS scheduled_occurrences (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id INTEGER NOT NULL,
          guild_id TEXT NOT NULL,
          occurrence_key TEXT NOT NULL,
          scheduled_at INTEGER NOT NULL,
          local_datetime TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('claimed','delivered','failed','ambiguous')),
          claimed_at INTEGER NOT NULL,
          finished_at INTEGER,
          message_id TEXT,
          error TEXT,
          UNIQUE(job_id, occurrence_key)
        );
        CREATE INDEX IF NOT EXISTS scheduled_occurrences_job ON scheduled_occurrences(job_id, id DESC);
        CREATE TABLE IF NOT EXISTS scheduled_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          job_id INTEGER,
          action TEXT NOT NULL,
          actor_id TEXT,
          details_json TEXT NOT NULL DEFAULT '{}',
          created_at INTEGER NOT NULL
        );
      `);
      databases.set(key, db);
    }
    return databases.get(key);
  };
  const one = (guildId, sql, ...params) => databaseFor(guildId).prepare(sql).get(...params);
  const all = (guildId, sql, ...params) => databaseFor(guildId).prepare(sql).all(...params);
  const run = (guildId, sql, ...params) => databaseFor(guildId).prepare(sql).run(...params);
  const transaction = (guildId, fn) => {
    const db = databaseFor(guildId);
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const addEvent = (guildId, jobId, action, actorId, details, now) => run(guildId,
    'INSERT INTO scheduled_events (job_id, action, actor_id, details_json, created_at) VALUES (?, ?, ?, ?, ?)',
    jobId ?? null, action, actorId || null, JSON.stringify(details || {}), now);
  const getRaw = (guildId, id) => one(guildId, 'SELECT * FROM scheduled_jobs WHERE guild_id=? AND id=?', String(guildId), id) || null;

  function timezone(guildId) {
    const id = String(guildId);
    const row = one(id, 'SELECT timezone FROM guild_settings WHERE guild_id=?', id);
    return row?.timezone || 'UTC';
  }
  function setTimezone(guildId, zone, actorId = null, now = Date.now()) {
    const id = String(guildId);
    transaction(id, () => {
      run(id, `INSERT INTO guild_settings (guild_id, timezone) VALUES (?, ?)
        ON CONFLICT(guild_id) DO UPDATE SET timezone=excluded.timezone`, id, zone);
      addEvent(id, null, 'timezone_changed', actorId, { timezone: zone }, now);
    });
    return zone;
  }
  function create(guildId, data, now = Date.now()) {
    const id = String(guildId);
    return transaction(id, () => {
      const result = run(id, `INSERT INTO scheduled_jobs
        (guild_id, channel_id, text, embed_title, embed_description, embed_color, recurrence,
         timezone, local_datetime, end_date, anchor_day, next_local_datetime, next_run_at,
         status, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
      id, data.channelId, data.text || '', data.embedTitle || null, data.embedDescription || null,
      data.embedColor || '#5865F2', data.recurrence, data.timezone, data.localDateTime, data.endDate || null,
      data.anchorDay, data.localDateTime, data.runAt, data.createdBy, now, now);
      const job = getRaw(id, Number(result.lastInsertRowid));
      addEvent(id, job.id, 'created', data.createdBy, { channelId: data.channelId, localDateTime: data.localDateTime,
        recurrence: data.recurrence, timezone: data.timezone }, now);
      return job;
    });
  }
  function get(guildId, id) { return getRaw(guildId, Number(id)); }
  function list(guildId, { upcomingOnly = false, limit = 20 } = {}) {
    const id = String(guildId);
    return upcomingOnly
      ? all(id, `SELECT * FROM scheduled_jobs WHERE status IN ('active','paused') ORDER BY next_run_at, id LIMIT ?`, limit)
      : all(id, 'SELECT * FROM scheduled_jobs WHERE status <> \'deleted\' ORDER BY id DESC LIMIT ?', limit);
  }
  function due(guildId, now = Date.now(), limit = 100) {
    const id = String(guildId);
    return all(id, `SELECT * FROM scheduled_jobs WHERE guild_id=? AND status='active' AND next_run_at<=?
      ORDER BY next_run_at, id LIMIT ?`, id, now, limit);
  }
  function update(guildId, id, patch, actorId, now = Date.now()) {
    const gid = String(guildId);
    return transaction(gid, () => {
      const current = getRaw(gid, Number(id));
      if (!current || current.status !== 'active' && current.status !== 'paused') return null;
      const fields = ['channel_id','text','embed_title','embed_description','embed_color','recurrence','timezone','local_datetime','end_date','anchor_day','next_local_datetime','next_run_at'];
      const assignments = fields.filter((field) => Object.hasOwn(patch, field));
      if (!assignments.length) return current;
      run(gid, `UPDATE scheduled_jobs SET ${assignments.map((field) => `${field}=?`).join(', ')}, updated_at=? WHERE guild_id=? AND id=?`,
        ...assignments.map((field) => patch[field]), now, gid, Number(id));
      const updated = getRaw(gid, Number(id));
      addEvent(gid, Number(id), 'edited', actorId, { fields: assignments }, now);
      return updated;
    });
  }
  function remove(guildId, id, actorId, now = Date.now()) {
    const gid = String(guildId);
    return transaction(gid, () => {
      const changed = run(gid, `UPDATE scheduled_jobs SET status='deleted', updated_at=?
        WHERE guild_id=? AND id=? AND status IN ('active','paused')`, now, gid, Number(id)).changes;
      if (!changed) return null;
      addEvent(gid, Number(id), 'deleted', actorId, {}, now);
      return getRaw(gid, Number(id));
    });
  }
  function pause(guildId, id, actorId, now = Date.now()) { return setStatus(guildId, id, 'paused', actorId, now); }
  function resume(guildId, id, actorId, now = Date.now()) { return setStatus(guildId, id, 'active', actorId, now); }
  function setStatus(guildId, id, status, actorId, now) {
    const gid = String(guildId);
    return transaction(gid, () => {
      const changed = run(gid, `UPDATE scheduled_jobs SET status=?, updated_at=? WHERE guild_id=? AND id=? AND status=?`,
        status, now, gid, Number(id), status === 'paused' ? 'active' : 'paused').changes;
      if (!changed) return null;
      addEvent(gid, Number(id), status, actorId, {}, now);
      return getRaw(gid, Number(id));
    });
  }
  // Atomic durable claim: unique(job_id, occurrence_key) is the final duplicate-send guard.
  // The schedule advances in the same transaction, before any network send is attempted.
  function claimDue(guildId, id, now, next) {
    const gid = String(guildId);
    return transaction(gid, () => {
      const job = getRaw(gid, Number(id));
      if (!job || job.status !== 'active' || job.next_run_at > now || !job.next_local_datetime) return null;
      const key = job.next_local_datetime;
      const scheduledAt = job.next_run_at;
      const inserted = run(gid, `INSERT OR IGNORE INTO scheduled_occurrences
        (job_id, guild_id, occurrence_key, scheduled_at, local_datetime, status, claimed_at)
        VALUES (?, ?, ?, ?, ?, 'claimed', ?)`, Number(id), gid, key, scheduledAt, key, now).changes;
      if (!inserted) return null;
      const following = next(job);
      if (following) {
        run(gid, `UPDATE scheduled_jobs SET next_local_datetime=?, next_run_at=?, updated_at=? WHERE guild_id=? AND id=?`,
          following.localDateTime, following.runAt, now, gid, Number(id));
      } else {
        run(gid, `UPDATE scheduled_jobs SET status='completed', next_local_datetime=NULL, next_run_at=NULL, updated_at=? WHERE guild_id=? AND id=?`,
          now, gid, Number(id));
      }
      const occurrence = one(gid, 'SELECT * FROM scheduled_occurrences WHERE job_id=? AND occurrence_key=?', Number(id), key);
      addEvent(gid, Number(id), 'delivery_claimed', null, { occurrenceId: occurrence.id, localDateTime: key }, now);
      return occurrence;
    });
  }
  function finishOccurrence(guildId, occurrenceId, status, { messageId = null, error = null } = {}, now = Date.now()) {
    if (!['delivered','failed','ambiguous'].includes(status)) throw new TypeError('حالة التسليم غير صالحة.');
    const gid = String(guildId);
    return transaction(gid, () => {
      const row = one(gid, 'SELECT * FROM scheduled_occurrences WHERE guild_id=? AND id=?', gid, Number(occurrenceId));
      if (!row || row.status !== 'claimed') return null;
      run(gid, 'UPDATE scheduled_occurrences SET status=?, finished_at=?, message_id=?, error=? WHERE guild_id=? AND id=? AND status=\'claimed\'',
        status, now, messageId, error ? String(error).slice(0, 1000) : null, gid, Number(occurrenceId));
      addEvent(gid, row.job_id, status === 'delivered' ? 'delivered' : status === 'failed' ? 'delivery_failed' : 'delivery_ambiguous',
        null, { occurrenceId: row.id, localDateTime: row.local_datetime, messageId, error: error ? String(error).slice(0, 300) : null }, now);
      return one(gid, 'SELECT * FROM scheduled_occurrences WHERE guild_id=? AND id=?', gid, Number(occurrenceId));
    });
  }
  function recoverInflight(guildId, now = Date.now()) {
    const gid = String(guildId);
    return transaction(gid, () => {
      const rows = all(gid, `SELECT * FROM scheduled_occurrences WHERE guild_id=? AND status='claimed'`, gid);
      for (const row of rows) {
        run(gid, `UPDATE scheduled_occurrences SET status='ambiguous', finished_at=?, error=?
          WHERE guild_id=? AND id=? AND status='claimed'`, now, 'تعذر تأكيد الإرسال بعد إعادة تشغيل البوت؛ لم تُعَد المحاولة منعًا للتكرار.', gid, row.id);
        addEvent(gid, row.job_id, 'delivery_ambiguous', null,
          { occurrenceId: row.id, localDateTime: row.local_datetime, reason: 'restart_recovery' }, now);
      }
      return rows;
    });
  }
  function occurrences(guildId, jobId) { return all(String(guildId), 'SELECT * FROM scheduled_occurrences WHERE guild_id=? AND job_id=? ORDER BY id', String(guildId), Number(jobId)); }
  function events(guildId, jobId = null) {
    const gid = String(guildId);
    return jobId == null
      ? all(gid, 'SELECT * FROM scheduled_events ORDER BY id')
      : all(gid, 'SELECT * FROM scheduled_events WHERE job_id=? ORDER BY id', Number(jobId));
  }
  function close() { for (const db of databases.values()) db.close(); databases.clear(); }

  return { timezone, setTimezone, create, get, list, due, update, remove, pause, resume,
    claimDue, finishOccurrence, recoverInflight, occurrences, events, close };
}

module.exports = { createStore };
