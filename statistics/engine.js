const {
  Events, ChannelType, OverwriteType, PermissionFlagsBits: P, MessageFlags,
} = require('discord.js');
const { createStore } = require('./store');
const { command } = require('./commands');
const { METRICS, METRIC_TYPES, getMetricValue, renderChannelName } = require('./metrics');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');

const expected = (message) => Object.assign(new Error(message), { expected: true });
const CATEGORY_NAME = '📊・إحصائيات';
const DAY_MS = 86_400_000;

async function fetchChannel(guild, id) {
  if (!id) return null;
  return guild.channels.cache.get(id) || guild.channels.fetch(id).catch(() => null);
}

function hasManageChannels(guild) {
  return Boolean(guild.members.me?.permissions?.has(P.ManageChannels));
}

function categoryPermissionOverwrites(guild) {
  const everyone = {
    id: guild.id,
    type: OverwriteType.Role,
    allow: [P.ViewChannel],
    deny: [P.Connect],
  };
  const bot = {
    id: guild.members.me.id,
    type: OverwriteType.Member,
    allow: [P.ViewChannel],
    deny: [],
  };
  return [everyone, bot];
}

function childPermissionOverwrites(category, guild) {
  const existing = [...(category.permissionOverwrites?.cache?.values?.() || [])];
  const entries = new Map(existing.map((overwrite) => [overwrite.id, {
    id: overwrite.id,
    type: overwrite.type,
    allow: BigInt(overwrite.allow.bitfield).toString(),
    deny: BigInt(overwrite.deny.bitfield).toString(),
  }]));
  const everyone = entries.get(guild.id) || { id: guild.id, type: OverwriteType.Role, allow: '0', deny: '0' };
  const connect = BigInt(P.Connect);
  everyone.allow = (BigInt(everyone.allow) & ~connect).toString();
  everyone.deny = (BigInt(everyone.deny) | connect).toString();
  entries.set(guild.id, everyone);
  const bot = entries.get(guild.members.me.id) || { id: guild.members.me.id, type: OverwriteType.Member, allow: '0', deny: '0' };
  bot.allow = (BigInt(bot.allow) | BigInt(P.ViewChannel)).toString();
  entries.set(guild.members.me.id, bot);
  return [...entries.values()];
}

async function createCategory(guild) {
  return guild.channels.create({
    name: CATEGORY_NAME,
    type: ChannelType.GuildCategory,
    permissionOverwrites: categoryPermissionOverwrites(guild),
    reason: 'إعداد فئة نظام إحصائيات السيرفر',
  });
}

function makeTemplate(value, type) {
  if (value === null || value === undefined) return METRICS[type].name;
  const trimmed = String(value).trim();
  if (!trimmed) throw expected('قالب اسم الروم لا يمكن أن يكون فارغًا.');
  if (trimmed.length > 80) throw expected('قالب الاسم يجب ألا يتجاوز 80 حرفًا.');
  return trimmed.includes('{value}') ? trimmed : `${trimmed}-{value}`.slice(0, 80);
}

function getValue(guild, metric, store, clock, presenceEnabled) {
  return getMetricValue(guild, metric, store, clock(), presenceEnabled);
}

function createStatisticsHandlers(store = createStore(), {
  log = async () => false,
  clock = Date.now,
  presenceEnabled = false,
} = {}) {
  const pollTimers = new Map();
  const eventTimers = new Map();
  const lastSyncAt = new Map();
  const syncing = new Map();

  const logChange = async (guild, title, actorId, detail = '') => {
    try {
      await log(guild, 'server', title, [
        ['المنفذ', actorId ? `<@${actorId}>` : 'النظام', true],
        ['النظام', 'إحصائيات السيرفر', true],
        ...(detail ? [['التفاصيل', detail]] : []),
      ]);
    } catch {}
  };

  async function requireManageChannels(guild) {
    const bot = guild.members.me || await guild.members.fetchMe();
    if (!bot.permissions.has(P.ManageChannels)) throw expected('يحتاج البوت إلى صلاحية Manage Channels لإنشاء وإصلاح رومات الإحصائيات.');
    return bot;
  }

  async function findOrCreateCategory(guild, config, selectedCategory = null) {
    await requireManageChannels(guild);
    let category = selectedCategory;
    if (category && category.type !== ChannelType.GuildCategory) throw expected('اختر فئة Category وليست رومًا عاديًا.');
    if (!category && config.categoryId) category = await fetchChannel(guild, config.categoryId);
    if (category && category.type !== ChannelType.GuildCategory) throw expected('الفئة المحفوظة لم تعد Category صالحة؛ استخدم /stats setup واختر فئة أخرى.');
    if (!category) category = await createCategory(guild);
    config.categoryId = category.id;
    store.saveConfig(guild.id, config);
    return category;
  }

  async function createMetricChannel(guild, category, metric) {
    const value = getValue(guild, metric, store, clock, presenceEnabled);
    const name = renderChannelName(metric, value);
    return guild.channels.create({
      name,
      type: ChannelType.GuildVoice,
      parent: category.id,
      permissionOverwrites: childPermissionOverwrites(category, guild),
      reason: `روم إحصائية ${metric.id} (${metric.type})`,
    });
  }

  async function repairGuild(guild) {
    await requireManageChannels(guild);
    const config = store.getConfig(guild.id);
    let category = config.categoryId ? await fetchChannel(guild, config.categoryId) : null;
    if (category && category.type !== ChannelType.GuildCategory) throw expected('الفئة المحفوظة ليست Category صالحة؛ اختر فئة أخرى عبر /stats setup.');
    if (!category) {
      category = await createCategory(guild);
      config.categoryId = category.id;
      store.saveConfig(guild.id, config);
    }
    const report = { created: 0, renamed: 0, moved: 0, missing: 0 };
    for (const metric of config.metrics) {
      let channel = await fetchChannel(guild, metric.channelId);
      if (channel && channel.type !== ChannelType.GuildVoice) channel = null;
      if (!channel) {
        channel = await createMetricChannel(guild, category, metric);
        metric.channelId = channel.id;
        report.created += 1;
        store.saveConfig(guild.id, config);
        continue;
      }
      if (channel.parentId !== category.id) {
        await channel.setParent(category.id, { lockPermissions: false, reason: 'نقل روم الإحصائية إلى فئتها المحددة' });
        report.moved += 1;
      }
      const name = renderChannelName(metric, getValue(guild, metric, store, clock, presenceEnabled));
      if (channel.name !== name) {
        await channel.setName(name, 'إصلاح اسم روم الإحصائية');
        report.renamed += 1;
      }
      metric.channelId = channel.id;
    }
    store.saveConfig(guild.id, config);
    return report;
  }

  async function syncGuild(guild, { ignoreEnabled = false } = {}) {
    if (syncing.has(guild.id)) return syncing.get(guild.id);
    const operation = (async () => {
      const config = store.getConfig(guild.id);
      if (!config.categoryId) return { updated: 0, unchanged: 0, missing: config.metrics.length, skipped: true };
      if (!ignoreEnabled && !config.enabled) return { updated: 0, unchanged: 0, missing: 0, skipped: true };
      const report = { updated: 0, unchanged: 0, missing: 0 };
      for (const metric of config.metrics) {
        const channel = await fetchChannel(guild, metric.channelId);
        if (!channel || channel.type !== ChannelType.GuildVoice) { report.missing += 1; continue; }
        const name = renderChannelName(metric, getValue(guild, metric, store, clock, presenceEnabled));
        if (channel.name === name) { report.unchanged += 1; continue; }
        await channel.setName(name, 'تحديث إحصائية السيرفر');
        report.updated += 1;
      }
      lastSyncAt.set(guild.id, clock());
      return report;
    })();
    syncing.set(guild.id, operation);
    try { return await operation; }
    finally { if (syncing.get(guild.id) === operation) syncing.delete(guild.id); }
  }

  function stopGuild(guildId) {
    const poll = pollTimers.get(guildId);
    const event = eventTimers.get(guildId);
    if (poll) clearTimeout(poll);
    if (event) clearTimeout(event);
    pollTimers.delete(guildId);
    eventTimers.delete(guildId);
  }

  function startGuild(guild) {
    stopGuild(guild.id);
    const config = store.getConfig(guild.id);
    if (!config.enabled) return false;
    const tick = async () => {
      pollTimers.delete(guild.id);
      const current = store.getConfig(guild.id);
      if (!current.enabled) return;
      try { await syncGuild(guild); }
      catch (error) { console.warn(`[statistics ${guild.id}]`, error.message); }
      const latest = store.getConfig(guild.id);
      if (!latest.enabled) return;
      const timer = setTimeout(tick, latest.intervalSeconds * 1000);
      timer.unref?.();
      pollTimers.set(guild.id, timer);
    };
    const timer = setTimeout(tick, 0);
    timer.unref?.();
    pollTimers.set(guild.id, timer);
    return true;
  }

  function queueUpdate(guild) {
    if (!guild) return false;
    const config = store.getConfig(guild.id);
    if (!config.enabled) return false;
    const prior = eventTimers.get(guild.id);
    if (prior) clearTimeout(prior);
    const intervalMs = config.intervalSeconds * 1000;
    const since = clock() - (lastSyncAt.get(guild.id) || 0);
    const delay = Math.max(2000, intervalMs - since);
    const timer = setTimeout(async () => {
      eventTimers.delete(guild.id);
      try { await syncGuild(guild); }
      catch (error) { console.warn(`[statistics ${guild.id}]`, error.message); }
    }, delay);
    timer.unref?.();
    eventTimers.set(guild.id, timer);
    return true;
  }

  function seedJoinHistory(guild) {
    for (const member of guild.members.cache.values()) {
      if (member.joinedTimestamp) store.recordJoin(guild.id, member.id, member.joinedTimestamp);
    }
    store.pruneJoins(clock() - 3650 * DAY_MS);
  }

  function findMetric(config, id) {
    const metric = config.metrics.find((item) => item.id === id);
    if (!metric) throw expected(`الإحصائية ${id} غير موجودة؛ اعرض المعرّفات عبر /stats settings.`);
    return metric;
  }

  async function runCommand(interaction) {
    const { guild, guildId, options, user } = interaction;
    const sub = options.getSubcommand();
    let config = store.getConfig(guildId);

    if (sub === 'setup') {
      const selected = options.getChannel('category');
      const category = await findOrCreateCategory(guild, config, selected);
      config.enabled = true;
      store.saveConfig(guildId, config);
      const report = config.metrics.length ? await repairGuild(guild) : { created: 0, renamed: 0, moved: 0 };
      startGuild(guild);
      await logChange(guild, 'إعداد نظام الإحصائيات', user.id, `الفئة: <#${category.id}>؛ الرومات التي أُنشئت: ${report.created}`);
      return `✅ تم إعداد النظام في <#${category.id}> وتشغيله. أضف الإحصائيات عبر /stats add.${report.created ? ` أُنشئت ${report.created} رومًا أثناء الإصلاح.` : ''}`;
    }

    if (sub === 'add') {
      if (!config.categoryId || !(await fetchChannel(guild, config.categoryId))) {
        throw expected('شغّل /stats setup لاختيار أو إنشاء Category أولًا.');
      }
      if (config.metrics.length >= 50) throw expected('وصل النظام إلى الحد الأقصى وهو 50 إحصائية لكل سيرفر.');
      const type = options.getString('type', true);
      if (!METRIC_TYPES.includes(type)) throw expected('نوع الإحصائية غير معروف.');
      const metric = {
        id: `m${config.nextMetricId++}`,
        type,
        channelId: null,
        nameTemplate: makeTemplate(options.getString('name'), type),
        numberFormat: options.getString('number_format') || 'raw',
        periodDays: options.getInteger('period_days') || 7,
      };
      config.metrics.push(metric);
      store.saveConfig(guildId, config);
      let report;
      try { report = await repairGuild(guild); }
      catch (error) {
        await logChange(guild, 'إضافة إحصائية (تحتاج إصلاحًا)', user.id, `#${metric.id} ${METRICS[type].label}`);
        throw expected(`حُفظت الإحصائية #${metric.id} لكن تعذر إنشاء رومها: ${error.message} استخدم /stats repair.`);
      }
      if (config.enabled) startGuild(guild);
      await logChange(guild, 'إضافة إحصائية', user.id, `#${metric.id} ${METRICS[type].label}؛ روم: <#${store.getConfig(guildId).metrics.find((item) => item.id === metric.id)?.channelId}>`);
      return `✅ أُضيفت الإحصائية **#${metric.id} — ${METRICS[type].label}**. ${report.created ? 'أُنشئ رومها الصوتي.' : ''}`;
    }

    if (sub === 'remove') {
      const metric = findMetric(config, options.getString('metric_id', true).trim());
      const channel = await fetchChannel(guild, metric.channelId);
      if (channel?.type === ChannelType.GuildVoice) await channel.delete(`حذف الإحصائية ${metric.id}`);
      config.metrics = config.metrics.filter((item) => item.id !== metric.id);
      store.saveConfig(guildId, config);
      await logChange(guild, 'حذف إحصائية', user.id, `#${metric.id} ${METRICS[metric.type].label}${channel ? '؛ حُذف الروم المرتبط' : ''}`);
      return `✅ حُذفت الإحصائية #${metric.id}${channel ? ' ورومها الصوتي' : ''}.`;
    }

    if (sub === 'edit') {
      const metric = findMetric(config, options.getString('metric_id', true).trim());
      const nextType = options.getString('type');
      const nextName = options.getString('name');
      const nextFormat = options.getString('number_format');
      const nextDays = options.getInteger('period_days');
      if (nextType !== null) {
        if (!METRIC_TYPES.includes(nextType)) throw expected('نوع الإحصائية غير معروف.');
        metric.type = nextType;
      }
      if (nextName !== null) metric.nameTemplate = makeTemplate(nextName, metric.type);
      if (nextFormat !== null) metric.numberFormat = nextFormat;
      if (nextDays !== null) metric.periodDays = nextDays;
      store.saveConfig(guildId, config);
      const report = await syncGuild(guild, { ignoreEnabled: true });
      await logChange(guild, 'تعديل إحصائية', user.id, `#${metric.id} ${METRICS[metric.type].label}`);
      return `✅ تم تعديل الإحصائية #${metric.id}. ${report.updated ? `تحدّث اسم ${report.updated} روم.` : 'لا حاجة لتغيير اسم الروم.'}`;
    }

    if (sub === 'toggle') {
      config.enabled = options.getBoolean('enabled', true);
      store.saveConfig(guildId, config);
      if (config.enabled) startGuild(guild); else stopGuild(guildId);
      await logChange(guild, config.enabled ? 'تشغيل نظام الإحصائيات' : 'إيقاف نظام الإحصائيات', user.id);
      return config.enabled ? '✅ تم تشغيل التحديث التلقائي.' : '⏸️ تم إيقاف التحديث التلقائي؛ الإعدادات والرومات محفوظة.';
    }

    if (sub === 'interval') {
      config.intervalSeconds = options.getInteger('seconds', true);
      store.saveConfig(guildId, config);
      if (config.enabled) startGuild(guild);
      await logChange(guild, 'تعديل فترة تحديث الإحصائيات', user.id, `${config.intervalSeconds} ثانية`);
      return `✅ فترة التحديث التلقائي: ${config.intervalSeconds} ثانية.`;
    }

    if (sub === 'refresh') {
      const report = await syncGuild(guild, { ignoreEnabled: true });
      await logChange(guild, 'تحديث إحصائيات يدوي', user.id, `تحدّث: ${report.updated}؛ دون تغيير: ${report.unchanged}؛ ناقص: ${report.missing}`);
      return `🔄 اكتمل التحديث: ${report.updated} تغيّر، ${report.unchanged} دون تغيير، ${report.missing} روم ناقص.`;
    }

    if (sub === 'settings') {
      const rows = await Promise.all(config.metrics.map(async (metric) => {
        const channel = await fetchChannel(guild, metric.channelId);
        return `• **#${metric.id}** ${METRICS[metric.type].label} — ${channel ? `<#${channel.id}>` : 'الروم ناقص'}؛ قالب: \`${metric.nameTemplate}\`؛ تنسيق: ${metric.numberFormat}${metric.type === 'new_members' ? `؛ الفترة: ${metric.periodDays} يوم` : ''}`;
      }));
      return [
        `النظام: ${config.enabled ? 'شغال ✅' : 'متوقف ⏸️'}`,
        `الفئة: ${config.categoryId ? `<#${config.categoryId}>` : 'غير محددة'}`,
        `فترة التحديث: ${config.intervalSeconds} ثانية`,
        `الإحصائيات (${config.metrics.length}/50):`,
        ...(rows.length ? rows : ['لا توجد إحصائيات بعد؛ استخدم /stats add.']),
        `حساب المتصلين: ${presenceEnabled ? 'متاح حسب Presence cache' : 'غير متاح؛ راجع دليل الإعداد لتفعيله'}`,
      ].join('\n').slice(0, 1950);
    }

    if (sub === 'repair') {
      const report = await repairGuild(guild);
      if (config.enabled) startGuild(guild);
      await logChange(guild, 'إصلاح نظام الإحصائيات', user.id, `أُنشئ: ${report.created}؛ تغيّر الاسم: ${report.renamed}؛ نُقل: ${report.moved}`);
      return `🔧 اكتمل الإصلاح: أُنشئ ${report.created}، تغيّر اسم ${report.renamed}، نُقل ${report.moved}.`;
    }

    throw expected('أمر إحصائيات غير معروف.');
  }

  async function onInteraction(interaction) {
    if (!interaction.isChatInputCommand?.() || interaction.commandName !== 'stats') return;
    if (!interaction.inGuild?.() || !interaction.guild) {
      await interaction.reply({ content: 'هذا الأمر متاح داخل السيرفر فقط.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (!interaction.memberPermissions?.has(P.Administrator)) {
      await interaction.reply({ content: 'إدارة الإحصائيات متاحة لأصحاب Administrator فقط.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const result = await runCommand(interaction);
      await interaction.editReply({ content: result.slice(0, 1950), allowedMentions: { parse: [] } });
    } catch (error) {
      if (!error.expected) console.error('[statistics]', error);
      const message = error.expected ? error.message : `تعذر تنفيذ الأمر: ${error.message}`;
      await interaction.editReply({ content: `❌ ${message}`.slice(0, 1950), allowedMentions: { parse: [] } });
    }
  }

  return {
    onInteraction, runCommand, syncGuild, repairGuild, startGuild, stopGuild, queueUpdate, seedJoinHistory,
    store,
    close() {
      for (const timer of [...pollTimers.values(), ...eventTimers.values()]) clearTimeout(timer);
      pollTimers.clear(); eventTimers.clear(); lastSyncAt.clear();
    },
  };
}

function setupStatistics(client, store = createStore(), { log, presenceEnabled = false } = {}) {
  const logsStore = log ? null : createLogsStore();
  const logger = log || createLogger(logsStore);
  const handlers = createStatisticsHandlers(store, { log: logger, presenceEnabled });
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args))
    .catch((error) => console.warn('[statistics]', error.message));
  const register = safe(async (guild) => {
    const current = await guild.commands.fetch();
    const existing = current.find((item) => item.name === command.name);
    if (existing) await existing.edit(command.toJSON());
    else await guild.commands.create(command.toJSON());
  });
  const start = safe((guild) => {
    handlers.seedJoinHistory(guild);
    handlers.startGuild(guild);
  });

  client.once(Events.ClientReady, (readyClient) => {
    readyClient.guilds.cache.forEach((guild) => { register(guild); start(guild); });
  });
  client.on(Events.GuildCreate, (guild) => { register(guild); start(guild); });
  client.on(Events.GuildDelete, (guild) => handlers.stopGuild(guild.id));
  client.on(Events.InteractionCreate, safe(handlers.onInteraction));
  client.on(Events.GuildMemberAdd, safe((member) => {
    store.recordJoin(member.guild.id, member.id, member.joinedTimestamp || Date.now());
    handlers.queueUpdate(member.guild);
  }));
  client.on(Events.GuildMemberRemove, (member) => handlers.queueUpdate(member.guild));
  client.on(Events.GuildMemberUpdate, (_oldMember, member) => handlers.queueUpdate(member.guild));
  client.on(Events.VoiceStateUpdate, (_oldState, newState) => handlers.queueUpdate(newState.guild));
  client.on(Events.ChannelCreate, (channel) => { if (channel.guild) handlers.queueUpdate(channel.guild); });
  client.on(Events.ChannelDelete, (channel) => { if (channel.guild) handlers.queueUpdate(channel.guild); });
  client.on(Events.GuildRoleCreate, (role) => handlers.queueUpdate(role.guild));
  client.on(Events.GuildRoleDelete, (role) => handlers.queueUpdate(role.guild));
  client.on(Events.GuildUpdate, (_oldGuild, guild) => handlers.queueUpdate(guild));
  if (presenceEnabled) client.on(Events.PresenceUpdate, (_oldPresence, presence) => {
    if (presence.guild) handlers.queueUpdate(presence.guild);
  });

  return {
    ...handlers,
    close() { handlers.close(); store.close(); if (logsStore) logsStore.close(); },
  };
}

module.exports = { setupStatistics, createStatisticsHandlers, fetchChannel, renderChannelName, getMetricValue };
