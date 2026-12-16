const { Events, MessageFlags, EmbedBuilder } = require('discord.js');
const { createStore } = require('./store');
const { command } = require('./commands');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');

const HEX = /^#[0-9a-fA-F]{6}$/;
const expected = (message) => Object.assign(new Error(message), { expected: true });
const norm = (value) => String(value ?? '').normalize('NFC').toLocaleLowerCase().trim();

function parseTriggers(value) {
  const triggers = [...new Set(String(value ?? '').split(',').map((x) => x.trim()).filter(Boolean))];
  if (!triggers.length) throw expected('أدخل كلمة أو عبارة واحدة على الأقل، وافصل بينها بفاصلة.');
  if (triggers.length > 20) throw expected('الحد الأقصى 20 كلمة أو عبارة لكل رد.');
  if (triggers.some((x) => x.length > 100)) throw expected('كل كلمة أو عبارة يجب ألا تتجاوز 100 حرف.');
  const unique = new Map(triggers.map((x) => [norm(x), x]));
  return [...unique.values()];
}

function phraseIncludes(text, phrase) {
  let start = 0;
  while ((start = text.indexOf(phrase, start)) !== -1) {
    const before = start ? [...text.slice(0, start)].at(-1) : '';
    const after = [...text.slice(start + phrase.length)][0] || '';
    const word = (ch) => Boolean(ch && /[\p{L}\p{N}_]/u.test(ch));
    if (!word(before) && !word(after)) return true;
    start += Math.max(phrase.length, 1);
  }
  return false;
}

function matches(rule, messageText) {
  const text = norm(messageText);
  return rule.triggers.some((raw) => {
    const trigger = norm(raw);
    if (!trigger) return false;
    if (rule.matchType === 'exact') return text === trigger;
    if (rule.matchType === 'phrase') return phraseIncludes(text, trigger);
    return text.includes(trigger);
  });
}

function inScope(rule, channelId, member) {
  if (rule.includeChannels.length && !rule.includeChannels.includes(channelId)) return false;
  if (rule.excludeChannels.includes(channelId)) return false;
  const roleIds = member?.roles?.cache;
  const hasRole = (id) => Boolean(roleIds?.has?.(id));
  if (rule.allowedRoles.length && !rule.allowedRoles.some(hasRole)) return false;
  if (rule.excludedRoles.some(hasRole)) return false;
  return true;
}

function createAutoReplyHandlers(store = createStore(), { log = async () => false, clock = Date.now } = {}) {
  const requireOwner = (interaction) => {
    if (interaction.user.id !== interaction.guild.ownerId) throw expected('إدارة الردود التلقائية متاحة لمالك السيرفر فقط.');
  };
  const getRule = (guildId, id) => {
    const rule = store.getRule(guildId, id);
    if (!rule) throw expected('الرد التلقائي غير موجود في هذا السيرفر.');
    return rule;
  };
  const logChange = async (guild, title, actorId, rule, detail = '') => {
    await log(guild, 'server', title, [
      ['المنفذ', `<@${actorId}>`, true],
      ...(rule ? [['الرد', `#${rule.id} — ${rule.name}`, true]] : []),
      ...(detail ? [['التفاصيل', detail]] : []),
    ]).catch(() => {});
  };
  const splitPages = (lines, limit = 1800) => {
    const pages = [];
    let page = '';
    for (const line of lines) {
      const next = page ? `${page}\n${line}` : line;
      if (next.length > limit && page) { pages.push(page); page = line; }
      else page = next;
    }
    if (page) pages.push(page);
    return pages.length ? pages : ['لا توجد بيانات.'];
  };
  const responseEmbed = (rule) => {
    const embed = new EmbedBuilder().setDescription(rule.responseText).setColor(Number.parseInt(rule.embedColor.slice(1), 16));
    if (rule.embedTitle) embed.setTitle(rule.embedTitle);
    return embed;
  };

  async function runCommand(interaction) {
    const { guild, guildId, options } = interaction;
    requireOwner(interaction);
    store.ensureGuild(guildId);
    const sub = options.getSubcommand();
    const id = options.getInteger('rule_id');
    if (sub === 'create') {
      const name = options.getString('name', true).trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(name)) throw expected('الاسم يجب أن يبدأ بحرف أو رقم إنجليزي، ويحتوي أحرفًا صغيرة أو أرقامًا أو - أو _ فقط.');
      if (store.listRules(guildId).some((r) => r.name === name)) throw expected('يوجد رد بهذا الاسم بالفعل.');
      const triggers = parseTriggers(options.getString('triggers', true));
      const matchType = options.getString('match', true);
      const responseType = options.getString('type', true);
      const color = (options.getString('color') || '#5865F2').toUpperCase();
      if (!HEX.test(color)) throw expected('لون Embed يجب أن يكون HEX مثل `#5865F2`.');
      const responseText = options.getString('response', true).trim();
      if (!responseText) throw expected('نص الرد لا يمكن أن يكون فارغًا.');
      const rule = store.createRule(guildId, {
        name, triggers, matchType, responseType, responseText,
        embedTitle: options.getString('title') || '', embedColor: color,
        cooldownSeconds: options.getInteger('cooldown') ?? 0,
      }, clock());
      await logChange(guild, 'أُنشئ رد تلقائي', interaction.user.id, rule, `المطابقة: ${rule.matchType}؛ الحالة: متوقف حتى تشغيله.`);
      return `أُنشئ الرد **#${rule.id} — ${rule.name}** وهو متوقف افتراضيًا. اختبره عبر /autoreply test ثم شغّله عبر /autoreply toggle.`;
    }
    if (sub === 'list') {
      const rules = store.listRules(guildId);
      if (!rules.length) return ['لا توجد ردود تلقائية. أضف أول رد عبر `/autoreply create`.'];
      return splitPages(rules.map((r) => `#${r.id} **${r.name}** — ${r.enabled ? 'شغال' : 'متوقف'} — ${r.matchType} — ${r.responseType} — الكلمات: ${r.triggers.join('، ')} — مهلة: ${r.cooldownSeconds}ث`));
    }
    if (sub === 'settings') {
      const rules = store.listRules(guildId);
      const config = store.getGuild(guildId);
      return [`النظام: ${config.enabled ? 'شغال' : 'متوقف'}`, `عدد الردود: ${rules.length}`, `الردود المفعلة: ${rules.filter((r) => r.enabled).length}`,
        'تُطبّق أول قاعدة مطابقة ومسموح بها فقط لكل رسالة؛ المهلة لكل عضو ولكل قاعدة.',
        'الترتيب حسب رقم الرد (الأقدم أولًا).'].join('\n');
    }
    if (sub === 'system') {
      const enabled = options.getBoolean('enabled', true);
      store.setSystemEnabled(guildId, enabled);
      await logChange(guild, enabled ? 'شُغّل نظام الردود التلقائية' : 'أُوقف نظام الردود التلقائية', interaction.user.id, null);
      return enabled ? 'تم تشغيل نظام الردود التلقائية.' : 'تم إيقاف النظام بالكامل؛ إعدادات وقواعد الردود محفوظة.';
    }
    const rule = getRule(guildId, id);
    if (sub === 'edit') {
      const fields = {};
      const triggerText = options.getString('triggers');
      const matchType = options.getString('match');
      const responseType = options.getString('type');
      const responseText = options.getString('response');
      const title = options.getString('title');
      const color = options.getString('color');
      const cooldown = options.getInteger('cooldown');
      if (triggerText !== null) fields.triggers = parseTriggers(triggerText);
      if (matchType !== null) fields.matchType = matchType;
      if (responseType !== null) fields.responseType = responseType;
      if (responseText !== null) {
        if (!responseText.trim()) throw expected('نص الرد لا يمكن أن يكون فارغًا.');
        fields.responseText = responseText.trim();
      }
      if (title !== null) fields.embedTitle = title;
      if (color !== null) {
        if (!HEX.test(color)) throw expected('لون Embed يجب أن يكون HEX مثل `#5865F2`.');
        fields.embedColor = color.toUpperCase();
      }
      if (cooldown !== null) fields.cooldownSeconds = cooldown;
      if (!Object.keys(fields).length) throw expected('حدّد إعدادًا واحدًا على الأقل لتعديله.');
      const updated = store.updateRule(guildId, id, fields, clock());
      await logChange(guild, 'تم تعديل رد تلقائي', interaction.user.id, updated);
      return `تم تعديل الرد #${id}.`;
    }
    if (sub === 'delete') {
      store.deleteRule(guildId, id);
      await logChange(guild, 'حُذف رد تلقائي', interaction.user.id, rule);
      return `حُذف الرد #${id} (**${rule.name}**).`;
    }
    if (sub === 'toggle') {
      const enabled = options.getBoolean('enabled', true);
      const updated = store.updateRule(guildId, id, { enabled }, clock());
      await logChange(guild, enabled ? 'شُغّل رد تلقائي' : 'عُطّل رد تلقائي', interaction.user.id, updated);
      return enabled ? `تم تشغيل الرد #${id}.` : `تم تعطيل الرد #${id}.`;
    }
    if (sub === 'channel' || sub === 'role') {
      const action = options.getString('action', true);
      const policy = options.getString('policy', true);
      const isChannel = sub === 'channel';
      const target = isChannel ? options.getChannel('channel', true) : options.getRole('role', true);
      if (!isChannel && target.id === guild.id) throw expected('لا يمكن استخدام @everyone كرتبة مسموحة أو مستثناة.');
      const field = isChannel
        ? (policy === 'include' ? 'includeChannels' : 'excludeChannels')
        : (policy === 'allow' ? 'allowedRoles' : 'excludedRoles');
      const previous = rule[field];
      const next = action === 'add' ? [...new Set([...previous, target.id])] : previous.filter((x) => x !== target.id);
      if (action === 'remove' && next.length === previous.length) throw expected('هذا القيد غير موجود على الرد.');
      const updated = store.updateRule(guildId, id, { [field]: next }, clock());
      const actionLabel = action === 'add' ? 'أُضيف' : 'أُزيل';
      const policyLabel = isChannel ? (policy === 'include' ? 'قائمة الرومات المسموحة' : 'الرومات المستثناة')
        : (policy === 'allow' ? 'قائمة الرتب المسموحة' : 'الرتب المستثناة');
      await logChange(guild, `${actionLabel} قيد نطاق لرد تلقائي`, interaction.user.id, updated, `${policyLabel}: ${target.id}`);
      return `${actionLabel} ${isChannel ? `<#${target.id}>` : `<@&${target.id}>`} ${action === 'add' ? 'إلى' : 'من'} ${policyLabel} للرد #${id}.`;
    }
    if (sub === 'test') {
      const text = options.getString('message', true);
      const match = matches(rule, text) && inScope(rule, interaction.channelId, interaction.member);
      if (!match) return { content: `المعاينة الخاصة — لم تطابق الرسالة قاعدة **#${rule.id} ${rule.name}** أو أنها خارج نطاقها.\nالمهلة والحالة تشغيل/إيقاف لا تمنع المعاينة.`, allowedMentions: { parse: [] } };
      const prefix = `معاينة خاصة للرد #${rule.id} (${rule.responseType}). لن تُرسل هذه المعاينة إلى الروم.`;
      if (rule.responseType === 'embed') return { content: prefix, embeds: [responseEmbed(rule)], allowedMentions: { parse: [] } };
      return { content: `${prefix}\n\n${rule.responseText}`.slice(0, 2000), allowedMentions: { parse: [] } };
    }
    throw expected('الأمر غير معروف.');
  }

  async function onInteraction(interaction) {
    if (!interaction.isChatInputCommand?.() || interaction.commandName !== 'autoreply') return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const send = async (result) => {
      if (Array.isArray(result)) {
        await interaction.editReply({ content: result[0].slice(0, 2000), allowedMentions: { parse: [] } });
        for (const page of result.slice(1)) await interaction.followUp({ content: page.slice(0, 2000), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      } else if (typeof result === 'string') await interaction.editReply({ content: result.slice(0, 2000), allowedMentions: { parse: [] } });
      else await interaction.editReply(result);
    };
    if (!interaction.inGuild?.() || !interaction.guild) return send('هذا الأمر يعمل داخل السيرفر فقط.');
    if (interaction.user.id !== interaction.guild.ownerId) return send('إدارة الردود التلقائية متاحة لمالك السيرفر فقط.');
    try {
      await send(await runCommand(interaction));
    } catch (error) {
      if (!error.expected) console.error('[auto-replies]', error);
      await send(error.expected ? `❌ ${error.message}` : '❌ تعذر تنفيذ الأمر؛ راجع سجل البوت.');
    }
  }

  async function onMessage(message) {
    if (!message?.guild || !message.author || message.author.bot || message.webhookId
      || message.author.id === message.client?.user?.id) return false;
    if (!message.content || !message.guildId && !message.guild.id) return false;
    const guildId = message.guildId || message.guild.id;
    if (!store.getGuild(guildId).enabled) return false;
    for (const rule of store.listRules(guildId, { enabledOnly: true })) {
      if (!matches(rule, message.content) || !inScope(rule, message.channelId, message.member)) continue;
      const now = clock();
      if (!store.claimCooldown(rule.id, message.author.id, now, rule.cooldownSeconds)) continue;
      try {
        const payload = rule.responseType === 'embed'
          ? { embeds: [responseEmbed(rule)], allowedMentions: { parse: [] } }
          : { content: rule.responseText, allowedMentions: { parse: [] } };
        await message.channel.send(payload);
        return rule;
      } catch (error) {
        store.clearCooldown(rule.id, message.author.id, now);
        console.warn('[auto-replies send]', error.message);
        return false;
      }
    }
    return false;
  }

  return { onInteraction, onMessage, runCommand, matches, inScope };
}

function setupAutoReplies(client, store = createStore()) {
  const logsStore = createLogsStore();
  const log = createLogger(logsStore);
  const handlers = createAutoReplyHandlers(store, { log });
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch((error) => console.warn('[auto-replies]', error.message));
  const register = safe(async (guild) => {
    const current = await guild.commands.fetch();
    const existing = current.find((item) => item.name === command.name);
    if (existing) await existing.edit(command.toJSON());
    else await guild.commands.create(command.toJSON());
  });
  client.once(Events.ClientReady, () => client.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.InteractionCreate, safe(handlers.onInteraction));
  client.on(Events.MessageCreate, safe(handlers.onMessage));
  return { ...handlers, store, close: () => { store.close(); logsStore.close(); } };
}

module.exports = { setupAutoReplies, createAutoReplyHandlers, parseTriggers, matches, phraseIncludes, inScope };
