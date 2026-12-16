const { Events, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger, cut } = require('../logs/logger');
const { createStore } = require('./store');
const { commands, KEYS, RULE_ACTIONS } = require('./commands');
const checks = require('./checks');
const { createRecorder, createPunisher, createAuto, LABELS } = require('./actions');
const { parseDuration, formatDuration, fail, UserError, MAX_TIMEOUT } = require('./util');

const { isAdmin, isOwner, authorized, fetchMember, needBot, checkTarget, roleProblem, channelCheck, deny, restore, TALK } = checks;
const NAMES = new Set(commands.map((c) => c.name));
const PAGE = 8;
const MAX_RULES = 25;
// اسم الأمر ← مفتاح الصلاحية
const KEY_OF = {
  warn: ['warn'], kick: ['kick'], ban: ['ban'], unban: ['ban'], timeout: ['timeout'], untimeout: ['timeout'],
  purge: ['purge'], lock: ['lock'], unlock: ['lock'], mute: ['mute'], unmute: ['mute'], modhistory: ['warn', 'warnings'],
};
const time = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;
const short = (text) => cut(text, 100);

function describeRule(r) {
  const label = RULE_ACTIONS.find((a) => a.value === r.action).name;
  const extra = r.action === 'timeout' || r.action === 'ban' ? ` — ${formatDuration(r.duration)}`
    : r.action === 'swap_role' ? ` — <@&${r.role_id}> ← <@&${r.new_role_id}>`
      : r.action === 'replace_top' ? ` — الجديدة <@&${r.new_role_id}>`
        : r.role_id ? ` — <@&${r.role_id}>` : '';
  return `**#${r.id}** عند ${r.count} تحذيرات: ${label}${extra}`;
}

function createHandlers(store, log, { clock = Date.now } = {}) {
  const record = createRecorder(store, log, clock);
  const punisher = createPunisher(store, clock);
  const auto = createAuto(store, punisher, record);
  const queues = new Map();
  // عمليات نفس العضو تتنفذ بالترتيب حتى لا تتداخل التحذيرات
  const serial = (key, fn) => {
    const next = (queues.get(key) ?? Promise.resolve()).then(fn);
    const tail = next.catch(() => {}).finally(() => { if (queues.get(key) === tail) queues.delete(key); });
    queues.set(key, tail);
    return next;
  };

  function buildRule(i, current) {
    const { options, guild } = i;
    const rule = {
      count: options.getInteger('count') ?? current?.count,
      action: options.getString('action') ?? current?.action,
    };
    const same = current && current.action === rule.action;
    const raw = options.getString('duration');
    const forever = rule.action === 'ban' && ['دائم', 'permanent'].includes(raw?.trim());
    const text = forever ? null : raw;
    const timed = rule.action === 'timeout' || rule.action === 'ban';
    rule.duration = !timed ? null : text !== null
      ? parseDuration(text, rule.action === 'timeout' ? MAX_TIMEOUT : undefined) : same && !forever ? current.duration : null;
    if (rule.action === 'timeout' && !rule.duration) fail('الـ Timeout يحتاج `duration` (حتى 28d).');
    const roleId = (name, saved) => options.getRole(name)?.id ?? (same ? saved : null);
    rule.role_id = ['add_role', 'remove_role', 'swap_role'].includes(rule.action) ? roleId('role', current?.role_id) : null;
    rule.new_role_id = ['swap_role', 'replace_top'].includes(rule.action) ? roleId('new_role', current?.new_role_id) : null;
    if (['add_role', 'remove_role', 'swap_role'].includes(rule.action) && !rule.role_id) fail('هذا الإجراء يحتاج `role`.');
    if (['swap_role', 'replace_top'].includes(rule.action) && !rule.new_role_id) fail('هذا الإجراء يحتاج `new_role`.');
    if (rule.role_id && rule.role_id === rule.new_role_id) fail('الرتبتان متطابقتان.');
    const needs = { timeout: [P.ModerateMembers, 'Moderate Members'], kick: [P.KickMembers, 'Kick Members'], ban: [P.BanMembers, 'Ban Members'] };
    needBot(guild, ...(needs[rule.action] ?? [P.ManageRoles, 'Manage Roles']));
    const adds = rule.action === 'add_role' ? rule.role_id : rule.new_role_id;
    for (const [id, adding] of [[adds, true], [rule.action === 'add_role' ? null : rule.role_id, false]]) {
      const problem = id && roleProblem(guild, id, { adding });
      if (problem) fail(`<@&${id}>: ${problem}.`);
    }
    const clash = store.ruleAt(i.guildId, rule.count);
    if (clash && clash.id !== current?.id) fail(`توجد قاعدة بنفس العدد (#${clash.id}). عدّلها أو احذفها.`);
    return rule;
  }

  function configure(i) {
    const { guild, guildId, commandName: name, options } = i;
    const sub = options.getSubcommand();
    if (name === 'modperms') {
      if (!isAdmin(i)) fail('هذا الأمر للمالك أو من يملك Administrator.');
      if (sub === 'list') {
        const rows = store.modRoles(guildId);
        return rows.length ? `**الرتب المسموحة:**\n${rows.map((r) => `• <@&${r.role_id}> — ${KEYS.find((k) => k.value === r.command).name}`).join('\n')}`
          : 'لا توجد رتب مضافة. الإشراف متاح لأصحاب صلاحيات Discord المناسبة فقط.';
      }
      const role = options.getRole('role', true);
      const key = options.getString('command', true);
      if (role.id === guildId) fail('لا يمكن إضافة @everyone.');
      if (!isOwner(guild, i.user.id) && i.member.roles.highest.comparePositionTo(role) <= 0) fail('الرتبة ليست أقل من رتبتك.');
      if (sub === 'add') return store.allowRole(guildId, role.id, key) ? `✅ تم السماح لـ <@&${role.id}>.` : 'الرتبة مضافة بالفعل.';
      return store.denyRole(guildId, role.id, key) ? `🗑️ تم سحب السماح من <@&${role.id}>.`
        : 'لا يوجد سماح بهذا الأمر لهذه الرتبة (إن كانت مضافة على "كل الأوامر" فأزلها منه).';
    }

    if (!isOwner(guild, i.user.id)) fail('العقوبات التلقائية يتحكم فيها مالك السيرفر فقط.');
    switch (sub) {
      case 'add': {
        if (store.rules(guildId).length >= MAX_RULES) fail(`الحد الأقصى ${MAX_RULES} قاعدة.`);
        const ruleId = store.addRule(guildId, buildRule(i));
        const off = store.autoEnabled(guildId) ? '' : '\n⏸️ العقوبات التلقائية معطلة، فعّلها بـ `/warnrules toggle`.';
        return `✅ أُنشئت القاعدة:\n${describeRule(store.rule(guildId, ruleId))}${off}`;
      }
      case 'edit': {
        const current = store.rule(guildId, options.getInteger('id', true));
        if (!current) fail('لا توجد قاعدة بهذا الرقم.');
        store.editRule(guildId, current.id, buildRule(i, current));
        return `✅ عُدلت القاعدة:\n${describeRule(store.rule(guildId, current.id))}`;
      }
      case 'remove':
        return store.removeRule(guildId, options.getInteger('id', true)) ? '🗑️ حُذفت القاعدة.' : '❌ لا توجد قاعدة بهذا الرقم.';
      case 'toggle': {
        const on = options.getBoolean('enabled', true);
        store.setAuto(guildId, on);
        return on ? '✅ العقوبات التلقائية مفعلة.' : '⏸️ العقوبات التلقائية معطلة. التحذيرات ما زالت تُسجل.';
      }
      default: {
        const rules = store.rules(guildId);
        return [`العقوبات التلقائية: ${store.autoEnabled(guildId) ? '✅ مفعلة' : '⏸️ معطلة'}`,
          ...(rules.length ? rules.map(describeRule) : ['لا توجد قواعد. التحذيرات تُسجل فقط دون أي عقوبة.'])].join('\n');
      }
    }
  }

  async function warnings(i, why) {
    const { guild, guildId, options } = i;
    const sub = options.getSubcommand();
    const allowed = sub === 'list' ? authorized(store, i, 'warn', 'warnings') : authorized(store, i, 'warnings');
    if (!allowed) fail('لا تملك صلاحية استخدام هذا الأمر.');
    if (sub === 'list') {
      const user = options.getUser('member', true);
      const rows = store.warnings(guildId, user.id);
      if (!rows.length) return `لا توجد تحذيرات على <@${user.id}>.`;
      const pages = Math.ceil(rows.length / PAGE);
      const page = Math.min(options.getInteger('page') ?? 1, pages);
      return [`**تحذيرات <@${user.id}>: ${rows.length}** (صفحة ${page}/${pages})`,
        ...rows.slice((page - 1) * PAGE, page * PAGE).map((w) =>
          `\`#${w.id}\` ${time(w.created_at)} بواسطة <@${w.moderator_id}>: ${short(w.reason)}`)].join('\n');
    }
    const warning = sub === 'remove' ? store.warning(guildId, options.getInteger('id', true)) : null;
    if (sub === 'remove' && !warning) fail('لا يوجد تحذير بهذا الرقم في هذا السيرفر.');
    const userId = warning?.user_id ?? options.getUser('member', true).id;
    checkTarget(guild, i.member, userId, await fetchMember(guild, userId), { botRank: false });
    const base = { userId, moderatorId: i.user.id };
    if (warning) {
      store.removeWarning(guildId, warning.id);
      await record(guild, { ...base, action: 'unwarn', reason: warning.reason, details: `التحذير #${warning.id}` });
      return `🗑️ حُذف التحذير #${warning.id}. المتبقي: ${store.countWarnings(guildId, userId)}.`;
    }
    const n = store.clearWarnings(guildId, userId);
    if (!n) return 'لا توجد تحذيرات لمسحها.';
    await record(guild, { ...base, action: 'clearwarns', reason: why, details: `عدد التحذيرات: ${n}` });
    return `🧽 مُسحت ${n} تحذيرات.`;
  }

  async function moderate(i) {
    const { guild, guildId, commandName: name, options, member: actor } = i;
    if (name === 'modperms' || name === 'warnrules') return configure(i);
    const why = options.getString('reason') ?? 'بدون سبب';
    if (name === 'warnings') return warnings(i, why);
    if (!authorized(store, i, ...KEY_OF[name])) fail('لا تملك صلاحية استخدام هذا الأمر.');
    const audit = cut(`${i.user.username}: ${why}`, 500); // يظهر في Audit Log
    const act = (action, userId, extra = {}) => record(guild, { action, userId, moderatorId: i.user.id, reason: why, ...extra });
    const done = (action, userId, text = '') => `✅ ${LABELS[action]}${userId ? ` — <@${userId}>` : ''}${text}\nالسبب: ${why}`;

    switch (name) {
      case 'warn': {
        const user = options.getUser('member', true);
        if (user.bot) fail('لا يمكن تحذير البوتات.');
        return serial(`${guildId}:${user.id}`, async () => {
          const target = await fetchMember(guild, user.id);
          if (!target) fail('هذا المستخدم ليس عضوًا في السيرفر.');
          checkTarget(guild, actor, user.id, target, { botRank: false });
          const warnId = store.addWarning(guildId, user.id, i.user.id, why, clock());
          const count = store.countWarnings(guildId, user.id);
          await act('warn', user.id, { details: `التحذير #${warnId} — الإجمالي ${count}` });
          const result = await auto(guild, user.id);
          return `${done('warn', user.id)}\nرقم التحذير: #${warnId} | الإجمالي: ${count}${result ? `\n${result.text}` : ''}`;
        });
      }
      case 'kick': {
        const { id } = options.getUser('member', true);
        await punisher.kick(guild, actor, id, audit);
        await act('kick', id);
        return done('kick', id);
      }
      case 'ban': {
        const { id } = options.getUser('member', true);
        const ms = parseDuration(options.getString('duration'));
        await punisher.ban(guild, actor, id, audit, ms, options.getInteger('delete_days') ?? 0);
        await act('ban', id, { duration: ms });
        return done('ban', id, ` (${formatDuration(ms)})`);
      }
      case 'unban': {
        const id = options.getString('user_id', true).trim();
        if (!/^\d{17,20}$/.test(id)) fail('أدخل ID صحيحًا للمستخدم.');
        needBot(guild, P.BanMembers, 'Ban Members');
        await guild.bans.remove(id, audit).catch((err) => {
          if (err.code === 10026) fail('هذا المستخدم غير محظور.');
          throw err;
        });
        store.dropTempBan(guildId, id);
        await act('unban', id);
        return done('unban', id);
      }
      case 'timeout':
      case 'untimeout': {
        const { id } = options.getUser('member', true);
        if (name === 'timeout') {
          const ms = parseDuration(options.getString('duration', true), MAX_TIMEOUT);
          await punisher.timeout(guild, actor, id, audit, ms);
          await act('timeout', id, { duration: ms });
          return done('timeout', id, ` (${formatDuration(ms)})`);
        }
        needBot(guild, P.ModerateMembers, 'Moderate Members');
        const target = await fetchMember(guild, id);
        if (!target) fail('هذا المستخدم ليس عضوًا في السيرفر.');
        checkTarget(guild, actor, id, target);
        if (!(target.communicationDisabledUntilTimestamp > clock())) fail('العضو ليس تحت الإسكات المؤقت.');
        await target.timeout(null, audit);
        await act('untimeout', id);
        return done('untimeout', id);
      }
      case 'purge': {
        const channel = i.channel;
        const needed = [P.ViewChannel, P.ManageMessages, P.ReadMessageHistory];
        if (!channel.bulkDelete) fail('لا يمكن الحذف في هذا الروم.');
        if (!channel.permissionsFor(guild.members.me)?.has(needed)) fail('البوت يحتاج Manage Messages و Read Message History هنا.');
        if (!channel.permissionsFor(actor)?.has(P.ViewChannel)) fail('لا تملك صلاحية رؤية هذا الروم.');
        const amount = options.getInteger('amount', true);
        const user = options.getUser('member');
        if (user && user.id !== i.user.id && user.id !== guild.members.me.id) {
          checkTarget(guild, actor, user.id, await fetchMember(guild, user.id), { botRank: false });
        }
        const fetched = await channel.messages.fetch({ limit: user ? 100 : amount });
        const list = [...fetched.values()].filter((m) => !m.pinned && (!user || m.author.id === user.id)).slice(0, amount);
        const deleted = list.length ? await channel.bulkDelete(list, true) : { size: 0 };
        await act('purge', user?.id, { channelId: channel.id, details: `عدد المحذوف: ${deleted.size}` });
        return `🧹 حُذفت ${deleted.size} رسالة.\n(المثبتة والأقدم من 14 يومًا لا تُحذف${user ? '، ويتم البحث في آخر 100 رسالة' : ''})`;
      }
      default: { // lock | unlock | mute | unmute
        const channel = options.getChannel('channel') ?? i.channel;
        channelCheck(guild, actor, channel, TALK.map((n) => P[n]));
        const isLock = name === 'lock' || name === 'unlock';
        const kind = isLock ? 'lock' : 'mute';
        const userId = isLock ? undefined : options.getUser('member', true).id;
        const targetId = userId ?? guildId;
        const type = isLock ? 'role' : 'member';
        if (!isLock) {
          const target = await fetchMember(guild, userId);
          if (name === 'mute' && !target) fail('هذا المستخدم ليس عضوًا في السيرفر.');
          checkTarget(guild, actor, userId, target);
          if (target?.permissions.has(P.Administrator)) fail('صلاحية Administrator تتجاوز منع الكتابة.');
        }
        return serial(`${channel.id}:${targetId}`, async () => {
          const saved = store.block(guildId, channel.id, targetId, kind);
          const extra = { channelId: channel.id };
          if (name === 'lock' || name === 'mute') {
            const ms = parseDuration(options.getString('duration'));
            const previous = await deny(channel, targetId, type, audit);
            store.saveBlock(guildId, channel.id, targetId, kind, saved?.previous ?? previous, ms ? clock() + ms : null);
            await act(name, userId, { ...extra, duration: ms });
            return done(name, userId, ` في <#${channel.id}> (${formatDuration(ms)})`);
          }
          if (!saved) fail(isLock ? 'هذا الروم لم يُقفل بواسطة البوت.' : 'العضو ليس ممنوعًا من الكتابة هنا بواسطة البوت.');
          await restore(channel, targetId, type, saved.previous, audit);
          store.dropBlock(guildId, channel.id, targetId, kind);
          await act(name, userId, extra);
          return done(name, userId, ` في <#${channel.id}>`);
        });
      }
    }
  }

  function history(i) {
    const user = i.options.getUser('member');
    const rows = store.history(i.guildId, user?.id);
    if (!rows.length) return 'لا توجد إجراءات مسجلة.';
    return ['**آخر الإجراءات:**', ...rows.map((a) =>
      `${time(a.created_at)} ${LABELS[a.action]}${a.error ? ' ❌' : ''}${a.user_id ? ` <@${a.user_id}>` : ''}`
      + ` — ${a.auto ? '🤖 تلقائي' : `<@${a.moderator_id}>`}: ${cut(a.reason, 60)}`)].join('\n');
  }

  async function onInteraction(i) {
    if (!i.isChatInputCommand() || !NAMES.has(i.commandName)) return;
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const send = (content) => i.editReply({ content: content.slice(0, 2000), allowedMentions: { parse: [] } });
    if (!i.inGuild()) return send('❌ الأمر يعمل داخل السيرفر فقط.');
    try {
      if (i.commandName !== 'modhistory') return await send(await moderate(i));
      if (!authorized(store, i, ...KEY_OF.modhistory)) fail('لا تملك صلاحية استخدام هذا الأمر.');
      return await send(history(i));
    } catch (err) {
      if (err instanceof UserError) return send(`❌ ${err.message}`);
      console.error('[moderation]', err);
      return send(err.code === 50013 ? '❌ رفض Discord العملية: صلاحيات البوت أو ترتيب رتبته غير كافٍ.'
        : '❌ حدث خطأ غير متوقع أثناء التنفيذ. حاول مرة أخرى.');
    }
  }

  // إنهاء الحظر والقفل والمنع المؤقت. لو فشلت العملية تبقى محفوظة ونعيد المحاولة
  async function tick(client) {
    for (const row of store.dueBans(clock())) {
      const guild = client.guilds.cache.get(row.guild_id);
      if (!guild) continue;
      try {
        await guild.bans.remove(row.user_id, 'انتهت مدة الحظر').catch((e) => { if (e.code !== 10026) throw e; });
        store.dropTempBan(row.guild_id, row.user_id);
        await record(guild, { action: 'unban', userId: row.user_id, auto: true, reason: 'انتهت مدة الحظر' });
      } catch (err) { console.warn('[moderation] unban:', err.message); }
    }
    for (const row of store.dueBlocks(clock())) {
      const guild = client.guilds.cache.get(row.guild_id);
      if (!guild) continue;
      try {
        const channel = await guild.channels.fetch(row.channel_id).catch((e) => { if (e.code !== 10003) throw e; });
        const isLock = row.kind === 'lock';
        if (channel) await restore(channel, row.target_id, isLock ? 'role' : 'member', row.previous, 'انتهت المدة');
        store.dropBlock(row.guild_id, row.channel_id, row.target_id, row.kind);
        if (channel) {
          await record(guild, { action: isLock ? 'unlock' : 'unmute', userId: isLock ? undefined : row.target_id,
            channelId: row.channel_id, auto: true, reason: 'انتهت المدة' });
        }
      } catch (err) { console.warn('[moderation] restore:', err.message); }
    }
  }

  return { onInteraction, tick };
}

function setupModeration(client, store = createStore(), log = createLogger(createLogsStore())) {
  const { onInteraction, tick } = createHandlers(store, log);
  const warn = (err) => console.warn('[moderation]', err.message);
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch(warn);
  const register = safe(async (guild) => {
    for (const command of commands) await guild.commands.create(command.toJSON());
  });
  let running = false;
  const run = safe(async () => {
    if (running) return;
    running = true;
    try { await tick(client); } finally { running = false; }
  });

  client.once(Events.ClientReady, () => {
    client.guilds.cache.forEach(register);
    run();
    setInterval(run, 30_000);
  });
  client.on(Events.GuildCreate, register);
  client.on(Events.InteractionCreate, safe(onInteraction));
  client.on(Events.GuildBanRemove, safe((ban) => store.dropTempBan(ban.guild.id, ban.user.id)));
  client.on(Events.ChannelDelete, safe((channel) => channel.guild && store.dropChannel(channel.guild.id, channel.id)));
  client.on(Events.GuildRoleDelete, safe(async (role) => {
    const removed = store.dropRole(role.guild.id, role.id);
    if (removed.length) {
      await log(role.guild, 'moderation', '⚠️ حُذفت قواعد تلقائية لأن رتبتها حُذفت',
        [['القواعد', removed.map((r) => `#${r.id} (عند ${r.count})`).join('، ')]]);
    }
  }));
}

module.exports = { setupModeration, createHandlers };
