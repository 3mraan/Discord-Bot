const { Events, PermissionFlagsBits: P, MessageFlags, EmbedBuilder } = require('discord.js');
const { createStore } = require('./store');
const { command } = require('./commands');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');

const DEFAULT_COLOR = '#5865F2';
const EXPECTED = (message) => Object.assign(new Error(message), { expected: true });
const dateFmtCache = new Map();

function formatter(timezone) {
  if (!dateFmtCache.has(timezone)) dateFmtCache.set(timezone, new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }));
  return dateFmtCache.get(timezone);
}
function validateTimezone(timezone) {
  const zone = String(timezone || '').trim();
  if (!zone || zone.length > 64) throw new Error('اكتب اسم منطقة زمنية صالحًا من قاعدة IANA، مثل Asia/Riyadh.');
  try { formatter(zone).format(new Date(0)); }
  catch { throw new Error(`المنطقة الزمنية «${zone}» غير صالحة؛ استخدم اسم IANA مثل Asia/Riyadh.`); }
  return zone;
}
function zonedParts(timestamp, timezone) {
  const parts = Object.fromEntries(formatter(timezone).formatToParts(new Date(timestamp))
    .filter((part) => part.type !== 'literal').map((part) => [part.type, Number(part.value)]));
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second };
}
function dateString({ year, month, day }) { return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`; }
function localString(parts) { return `${dateString(parts)} ${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`; }
function parseDate(date) {
  const match = String(date || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new Error('صيغة التاريخ غير صحيحة؛ استخدم YYYY-MM-DD.');
  const [, y, m, d] = match.map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() + 1 !== m || check.getUTCDate() !== d) {
    throw new Error(`التاريخ «${date}» غير صالح.`);
  }
  return { year: y, month: m, day: d };
}
function parseLocalDateTime(input) {
  const value = String(input || '').trim().replace('T', ' ');
  const match = value.match(/^(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2})$/);
  if (!match) throw new Error('صيغة التاريخ والوقت غير صحيحة؛ استخدم YYYY-MM-DD HH:mm بنظام 24 ساعة.');
  const date = parseDate(match[1]);
  const hour = Number(match[2]); const minute = Number(match[3]);
  if (hour > 23 || minute > 59) throw new Error(`الوقت «${match[2]}:${match[3]}» غير صالح.`);
  return { ...date, hour, minute, second: 0 };
}
function sameLocal(a, b) { return a.year === b.year && a.month === b.month && a.day === b.day && a.hour === b.hour && a.minute === b.minute; }
function localToTimestamp(input, timezone) {
  const zone = validateTimezone(timezone);
  const local = typeof input === 'string' ? parseLocalDateTime(input) : input;
  const naive = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  const offsets = new Set();
  // Sampling the surrounding 72-hour window finds both offsets around DST transitions.
  for (let delta = -36; delta <= 36; delta += 6) {
    const sample = naive + delta * 60 * 60 * 1000;
    const p = zonedParts(sample, zone);
    offsets.add(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(sample / 1000) * 1000);
  }
  const candidates = [...offsets].map((offset) => naive - offset)
    .filter((candidate) => sameLocal(zonedParts(candidate, zone), local)).sort((a, b) => a - b);
  if (!candidates.length) throw new Error(`الوقت المحلي «${localString(local)}» غير موجود في ${zone} بسبب تغيير التوقيت؛ اختر وقتًا آخر.`);
  // For the repeated hour at autumn DST transitions, choose the first matching instant consistently.
  return candidates[0];
}
function parseEndDate(input) { return dateString(parseDate(input)); }
function nextLocalOccurrence(job) {
  if (job.recurrence === 'once') return null;
  const current = parseLocalDateTime(job.next_local_datetime);
  const date = new Date(Date.UTC(current.year, current.month - 1, current.day));
  if (job.recurrence === 'daily') date.setUTCDate(date.getUTCDate() + 1);
  else if (job.recurrence === 'weekly') date.setUTCDate(date.getUTCDate() + 7);
  else if (job.recurrence === 'monthly') {
    const monthStart = new Date(Date.UTC(current.year, current.month, 1));
    const year = monthStart.getUTCFullYear(); const month = monthStart.getUTCMonth() + 1;
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const day = Math.min(Number(job.anchor_day || current.day), days);
    date.setTime(Date.UTC(year, month - 1, day));
  } else throw new Error(`نوع التكرار «${job.recurrence}» غير معروف.`);
  const parts = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: current.hour, minute: current.minute };
  const localDateTime = localString(parts);
  const localDate = localDateTime.slice(0, 10);
  if (job.end_date && localDate > job.end_date) return null;
  return { localDateTime, runAt: localToTimestamp(localDateTime, job.timezone) };
}
function parseSchedule(dateTime, timezone, recurrence, endDate) {
  const local = parseLocalDateTime(dateTime);
  const localDateTime = localString(local);
  const runAt = localToTimestamp(localDateTime, timezone);
  const normalizedEndDate = endDate ? parseEndDate(endDate) : null;
  if (normalizedEndDate && normalizedEndDate < localDateTime.slice(0, 10)) throw new Error('تاريخ النهاية يجب أن يكون في يوم الموعد أو بعده.');
  if (recurrence !== 'once' && recurrence && !['daily','weekly','monthly'].includes(recurrence)) throw new Error('اختر تكرارًا صالحًا.');
  return { localDateTime, runAt, endDate: normalizedEndDate, anchorDay: local.day };
}
function hasEmbed(job) { return Boolean(job.embed_title || job.embed_description); }
function buildPayload(job) {
  const payload = { allowedMentions: { parse: [] } };
  if (job.text) payload.content = job.text;
  if (hasEmbed(job)) {
    const embed = new EmbedBuilder().setColor(Number.parseInt((job.embed_color || DEFAULT_COLOR).slice(1), 16));
    if (job.embed_title) embed.setTitle(job.embed_title);
    if (job.embed_description) embed.setDescription(job.embed_description);
    payload.embeds = [embed];
  }
  return payload;
}
function formatWhen(job) { return `${job.next_local_datetime || '—'} (${job.timezone})`; }

function createScheduledMessageHandlers(store = createStore(), { log = async () => false, clock = Date.now } = {}) {
  const logEvent = (guild, title, job, actorId, details = '—') => Promise.resolve().then(() => log(guild, 'server', title, [
    ['المهمة', job ? `#${job.id}` : 'إعداد السيرفر', true],
    ['المنفذ', actorId ? `<@${actorId}>` : 'النظام', true],
    ['الروم', job?.channel_id ? `<#${job.channel_id}>` : '—', true],
    ['التفاصيل', details],
  ])).catch(() => false);

  function validateChannel(guild, channel, withEmbed) {
    if (!channel?.isTextBased?.() || !channel.send) throw EXPECTED('اختر رومًا نصية أو إعلانات صالحة.');
    const bot = guild.members.me;
    const needed = [P.ViewChannel, P.SendMessages, ...(withEmbed ? [P.EmbedLinks] : [])];
    if (!bot || !channel.permissionsFor(bot)?.has(needed)) {
      throw EXPECTED(withEmbed ? 'البوت يحتاج View Channel وSend Messages وEmbed Links في الروم المحددة.' : 'البوت يحتاج View Channel وSend Messages في الروم المحددة.');
    }
  }

  async function handleCreate(interaction) {
    const { guild, options, user } = interaction;
    const channel = options.getChannel('channel', true);
    const text = (options.getString('text') || '').trim();
    const title = options.getString('title')?.trim() || null;
    const description = options.getString('description')?.trim() || null;
    if (!text && !title && !description) throw EXPECTED('أضف نص الرسالة أو عنوانًا أو وصفًا للـ Embed.');
    let color = options.getString('color') || DEFAULT_COLOR;
    if (!/^#[\da-f]{6}$/i.test(color)) throw EXPECTED('اللون يجب أن يكون HEX سداسيًا مثل #5865F2.');
    color = color.toUpperCase();
    const timezone = store.timezone(guild.id);
    let schedule;
    try { schedule = parseSchedule(options.getString('date_time', true), timezone, options.getString('recurrence', true), options.getString('end_date')); }
    catch (error) { throw EXPECTED(error.message); }
    validateChannel(guild, channel, Boolean(title || description));
    const job = store.create(guild.id, { channelId: channel.id, text, embedTitle: title, embedDescription: description,
      embedColor: color, recurrence: options.getString('recurrence', true), timezone,
      localDateTime: schedule.localDateTime, runAt: schedule.runAt, endDate: schedule.endDate,
      anchorDay: schedule.anchorDay, createdBy: user.id }, clock());
    await logEvent(guild, 'أُنشئت رسالة مجدولة', job, user.id, `${job.recurrence} • ${formatWhen(job)}`);
    return `✅ أُنشئت الرسالة المجدولة **#${job.id}** في <#${job.channel_id}> — ${formatWhen(job)}.`;
  }

  async function handleEdit(interaction) {
    const { guild, options, user } = interaction;
    const id = options.getInteger('job_id', true);
    const current = store.get(guild.id, id);
    if (!current || !['active','paused'].includes(current.status)) throw EXPECTED('الرسالة غير موجودة أو لا يمكن تعديلها بعد اكتمالها.');
    const patch = {};
    const channel = options.getChannel('channel');
    const text = options.getString('text'); const title = options.getString('title');
    const description = options.getString('description'); const colorOption = options.getString('color');
    if (channel) patch.channel_id = channel.id;
    if (text !== null) patch.text = text.trim();
    if (options.getBoolean('clear_embed')) { patch.embed_title = null; patch.embed_description = null; }
    else {
      if (title !== null) patch.embed_title = title.trim() || null;
      if (description !== null) patch.embed_description = description.trim() || null;
    }
    if (colorOption !== null) {
      if (!/^#[\da-f]{6}$/i.test(colorOption)) throw EXPECTED('اللون يجب أن يكون HEX سداسيًا مثل #5865F2.');
      patch.embed_color = colorOption.toUpperCase();
    }
    if (options.getBoolean('clear_end_date')) patch.end_date = null;
    else if (options.getString('end_date') !== null) {
      try { patch.end_date = parseEndDate(options.getString('end_date')); }
      catch (error) { throw EXPECTED(error.message); }
    }
    const recurrenceOption = options.getString('recurrence');
    const dateInput = options.getString('date_time');
    const scheduleChanged = dateInput !== null || recurrenceOption !== null || Object.hasOwn(patch, 'end_date');
    if (scheduleChanged) {
      const recurrence = recurrenceOption || current.recurrence;
      // A job keeps its timezone snapshot unless the administrator enters a new local date/time.
      const timezone = dateInput !== null ? store.timezone(guild.id) : current.timezone;
      const localInput = dateInput || current.next_local_datetime || current.local_datetime;
      const endDate = Object.hasOwn(patch, 'end_date') ? patch.end_date : current.end_date;
      let schedule;
      try { schedule = parseSchedule(localInput, timezone, recurrence, endDate); }
      catch (error) { throw EXPECTED(error.message); }
      patch.recurrence = recurrence;
      patch.timezone = timezone;
      patch.anchor_day = dateInput !== null ? schedule.anchorDay : current.anchor_day;
      if (dateInput !== null) patch.local_datetime = schedule.localDateTime;
      // Merely changing the end date must not rewind the next occurrence.
      if (dateInput !== null || recurrenceOption !== null) {
        patch.next_local_datetime = schedule.localDateTime;
        patch.next_run_at = schedule.runAt;
      }
    }
    const proposed = { ...current, ...patch };
    if (!String(proposed.text || '').trim() && !hasEmbed(proposed)) {
      throw EXPECTED('يجب أن تحتوي الرسالة المجدولة على نص أو Embed واحد على الأقل.');
    }
    if (channel || Object.hasOwn(patch, 'embed_title') || Object.hasOwn(patch, 'embed_description')) {
      const target = channel || await guild.channels.fetch(patch.channel_id || current.channel_id).catch(() => null);
      validateChannel(guild, target, hasEmbed(proposed));
    }
    const updated = store.update(guild.id, id, patch, user.id, clock());
    if (!updated) throw EXPECTED('تعذر تعديل الرسالة؛ ربما تغيرت حالتها.');
    await logEvent(guild, 'عُدّلت رسالة مجدولة', updated, user.id, `الحقول: ${Object.keys(patch).join('، ')}`);
    return `✅ تم تعديل الرسالة المجدولة **#${id}** — ${formatWhen(updated)}.`;
  }

  async function processGuild(guild, now = clock()) {
    for (const due of store.due(guild.id, now)) {
      let occurrence;
      try {
        occurrence = store.claimDue(guild.id, due.id, now, nextLocalOccurrence);
        if (!occurrence) continue;
        const channel = await guild.channels.fetch(due.channel_id).catch(() => null);
        if (!channel?.isTextBased?.() || !channel.send) throw new Error('الروم المحفوظة غير موجودة أو لم تعد رومًا نصية.');
        const withEmbed = hasEmbed(due);
        const bot = guild.members.me || await guild.members.fetchMe();
        const needed = [P.ViewChannel, P.SendMessages, ...(withEmbed ? [P.EmbedLinks] : [])];
        if (!channel.permissionsFor(bot)?.has(needed)) throw new Error(withEmbed
          ? 'البوت لا يملك View Channel أو Send Messages أو Embed Links في الروم.'
          : 'البوت لا يملك View Channel أو Send Messages في الروم.');
        const sent = await channel.send(buildPayload(due));
        const delivered = store.finishOccurrence(guild.id, occurrence.id, 'delivered', { messageId: sent?.id || null }, clock());
        if (delivered) await logEvent(guild, 'تم تسليم رسالة مجدولة', due, null, `${occurrence.local_datetime} • الرسالة ${sent?.id || '—'}`);
      } catch (error) {
        if (occurrence) {
          try {
            const failed = store.finishOccurrence(guild.id, occurrence.id, 'failed', { error: error.message }, clock());
            if (failed) await logEvent(guild, 'فشل تسليم رسالة مجدولة', due, null, `${occurrence.local_datetime} • ${error.message}`);
          } catch (recordError) {
            console.warn(`[scheduled-messages:${guild.id}] could not record failed occurrence #${occurrence.id}:`, recordError.message);
          }
        } else console.warn(`[scheduled-messages:${guild.id}] #${due.id}`, error);
      }
    }
  }

  async function recoverGuild(guild) {
    const rows = store.recoverInflight(guild.id, clock());
    for (const occurrence of rows) {
      const job = store.get(guild.id, occurrence.job_id);
      await logEvent(guild, 'تعذر تأكيد تسليم رسالة بعد إعادة التشغيل', job, null,
        `${occurrence.local_datetime} • سُجلت كحالة ملتبسة ولم تُعَد المحاولة لمنع التكرار.`);
    }
    await processGuild(guild);
  }

  async function handleSlash(interaction) {
    if (!interaction.inGuild?.() || !interaction.guild) return;
    if (!interaction.memberPermissions?.has(P.Administrator)) {
      await interaction.reply({ content: '❌ إدارة الرسائل المجدولة متاحة لأصحاب Administrator فقط.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild, options, user } = interaction;
    const sub = options.getSubcommand();
    try {
      let response;
      if (sub === 'create') response = await handleCreate(interaction);
      else if (sub === 'edit') response = await handleEdit(interaction);
      else if (sub === 'delete') {
        const id = options.getInteger('job_id', true); const job = store.remove(guild.id, id, user.id, clock());
        if (!job) throw EXPECTED('الرسالة غير موجودة أو محذوفة بالفعل.');
        await logEvent(guild, 'حُذفت رسالة مجدولة', job, user.id);
        response = `✅ حُذفت الرسالة المجدولة **#${id}**.`;
      } else if (sub === 'pause' || sub === 'resume') {
        const id = options.getInteger('job_id', true);
        const job = sub === 'pause' ? store.pause(guild.id, id, user.id, clock()) : store.resume(guild.id, id, user.id, clock());
        if (!job) throw EXPECTED(sub === 'pause' ? 'الرسالة غير موجودة أو متوقفة بالفعل.' : 'الرسالة غير موجودة أو ليست متوقفة.');
        await logEvent(guild, sub === 'pause' ? 'أُوقفت رسالة مجدولة مؤقتًا' : 'استؤنفت رسالة مجدولة', job, user.id);
        response = sub === 'pause' ? `⏸️ أُوقفت الرسالة **#${id}**.` : `▶️ استؤنفت الرسالة **#${id}** — ${formatWhen(job)}.`;
      } else if (sub === 'timezone') {
        let timezone;
        try { timezone = validateTimezone(options.getString('timezone', true)); }
        catch (error) { throw EXPECTED(error.message); }
        store.setTimezone(guild.id, timezone, user.id, clock());
        response = `✅ المنطقة الزمنية للسيرفر أصبحت **${timezone}**. سيُستخدم هذا الإعداد عند إنشاء الرسائل أو تعديلها.`;
      } else if (sub === 'details') {
        const id = options.getInteger('job_id', true);
        const job = store.get(guild.id, id);
        if (!job || job.status === 'deleted') throw EXPECTED('الرسالة غير موجودة أو محذوفة.');
        const occurrences = store.occurrences(guild.id, id).slice(-5);
        const history = occurrences.length
          ? occurrences.map((item) => `• ${item.local_datetime}: ${item.status}${item.error ? ` — ${item.error}` : ''}`).join('\n')
          : 'لا توجد محاولات إرسال بعد.';
        response = [
          `**الرسالة المجدولة #${job.id}**`,
          `الحالة: ${job.status} | التكرار: ${job.recurrence}`,
          `الروم: <#${job.channel_id}> | المنطقة الزمنية: ${job.timezone}`,
          `الموعد الأول: ${job.local_datetime} | الموعد التالي: ${formatWhen(job)}`,
          `النص: ${job.text || '—'}`,
          `Embed: ${[job.embed_title, job.embed_description].filter(Boolean).join(' — ') || '—'}`,
          `آخر عمليات الإرسال:\n${history}`,
        ].join('\n').slice(0, 1900);
      } else if (sub === 'list' || sub === 'upcoming') {
        const rows = store.list(guild.id, { upcomingOnly: sub === 'upcoming', limit: 20 });
        const lines = rows.map((job) => `• **#${job.id}** ${job.status === 'paused' ? '⏸️ متوقفة' : job.status === 'completed' ? '✅ مكتملة' : job.status === 'active' ? '🟢 نشطة' : '—'} — <#${job.channel_id}> — ${formatWhen(job)} — ${job.recurrence}`);
        response = lines.length ? `${sub === 'upcoming' ? 'المواعيد القادمة' : 'الرسائل المجدولة'} (${rows.length}${rows.length === 20 ? '+' : ''}):\n${lines.join('\n')}` : 'لا توجد رسائل مجدولة.';
      } else throw EXPECTED('أمر غير معروف.');
      await interaction.editReply({ content: response.slice(0, 1900), allowedMentions: { parse: [] } });
    } catch (error) {
      if (!error.expected) console.error('[scheduled-messages]', error);
      const message = error.expected ? error.message : `تعذر تنفيذ الأمر: ${error.message}`;
      await interaction.editReply({ content: `❌ ${message}`.slice(0, 2000), allowedMentions: { parse: [] } });
    }
  }
  async function onInteraction(interaction) {
    if (!interaction.isChatInputCommand?.() || interaction.commandName !== 'scheduled') return;
    return handleSlash(interaction);
  }
  return { onInteraction, processGuild, recoverGuild, store };
}

function setupScheduledMessages(client, store = createStore()) {
  const logsStore = createLogsStore();
  const log = createLogger(logsStore);
  const handlers = createScheduledMessageHandlers(store, { log });
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch((error) => console.warn('[scheduled-messages]', error.message));
  const register = safe(async (guild) => {
    const current = await guild.commands.fetch();
    const existing = current.find((item) => item.name === command.name);
    if (existing) await existing.edit(command.toJSON());
    else await guild.commands.create(command.toJSON());
  });
  const readyGuild = safe(async (guild) => { await handlers.recoverGuild(guild); });
  client.once(Events.ClientReady, (readyClient) => {
    readyClient.guilds.cache.forEach((guild) => { register(guild); readyGuild(guild); });
  });
  client.on(Events.GuildCreate, (guild) => { register(guild); readyGuild(guild); });
  client.on(Events.InteractionCreate, safe(handlers.onInteraction));
  const timer = setInterval(() => {
    for (const guild of client.guilds.cache.values()) safe(() => handlers.processGuild(guild))();
  }, 5000);
  timer.unref?.();
  return { ...handlers, close: () => { clearInterval(timer); store.close(); logsStore.close(); } };
}

module.exports = { setupScheduledMessages, createScheduledMessageHandlers, validateTimezone, parseLocalDateTime,
  localToTimestamp, parseSchedule, nextLocalOccurrence, buildPayload };
