const {
  Events, MessageFlags, EmbedBuilder, PermissionFlagsBits: P,
} = require('discord.js');
const { createStore } = require('./store');
const { command } = require('./commands');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');

const HEX = /^#[0-9a-fA-F]{6}$/;
const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const expected = (message) => Object.assign(new Error(message), { expected: true });

function validateName(value) {
  const name = String(value ?? '').trim().toLowerCase();
  if (!NAME.test(name)) throw expected('اسم الأمر يجب أن يبدأ بحرف أو رقم إنجليزي، ويحتوي أحرفًا صغيرة أو أرقامًا أو - أو _ فقط (حتى 32 حرفًا).');
  return name;
}

function validateCooldown(value) {
  if (!Number.isInteger(value) || value < 0 || value > 86400) throw expected('المهلة يجب أن تكون عددًا صحيحًا من 0 إلى 86400 ثانية.');
  return value;
}

function commandJSON(rule) {
  const options = [];
  if (rule.inputType === 'text') options.push({ type: 3, name: 'custom_text', description: 'النص المطلوب للأمر', required: true, max_length: 1000 });
  if (rule.inputType === 'member') options.push({ type: 6, name: 'custom_member', description: 'العضو المطلوب للأمر', required: true });
  return {
    name: rule.name,
    description: rule.description,
    type: 1,
    options,
    contexts: [0],
    default_member_permissions: rule.adminOnly ? String(P.Administrator) : null,
  };
}

function createCustomCommandHandlers(store = createStore(), {
  log = async () => false,
  clock = Date.now,
  registry = {
    assertAvailable: async () => true,
    sync: async () => null,
    remove: async () => null,
  },
} = {}) {
  const requireOwner = (interaction) => {
    if (interaction.user.id !== interaction.guild.ownerId) throw expected('إدارة الأوامر المخصصة متاحة لمالك السيرفر فقط.');
  };
  const getCommand = (guildId, name) => {
    const rule = store.getCommand(guildId, name);
    if (!rule) throw expected('الأمر المخصص غير موجود في هذا السيرفر.');
    return rule;
  };
  const logChange = async (guild, title, actorId, rule, detail = '') => {
    await log(guild, 'server', title, [
      ['المنفذ', `<@${actorId}>`, true],
      ...(rule ? [['الأمر', `/${rule.name}`, true]] : []),
      ...(detail ? [['التفاصيل', detail]] : []),
    ]).catch(() => {});
  };
  const pages = (lines, limit = 1850) => {
    const output = [];
    let current = '';
    for (const line of lines) {
      const next = current ? `${current}\n${line}` : line;
      if (next.length > limit && current) { output.push(current); current = line; }
      else current = next;
    }
    if (current) output.push(current);
    return output.length ? output : ['لا توجد بيانات.'];
  };
  const isAdmin = (member, memberPermissions) => Boolean(
    member?.guild?.ownerId === member?.id
      || memberPermissions?.has?.(P.Administrator)
      || member?.permissions?.has?.(P.Administrator),
  );

  function render(rule, { member, targetMember = null, input = '', guild } = {}) {
    const userName = member?.displayName || member?.user?.globalName || member?.user?.username || member?.username || 'عضو';
    const targetName = targetMember?.displayName || targetMember?.user?.globalName || targetMember?.user?.username || targetMember?.username || '';
    const values = {
      user: userName,
      user_name: userName,
      username: member?.user?.username || member?.username || userName,
      user_mention: member?.id ? `<@${member.id}>` : '',
      server: guild?.name || '',
      member_count: String(guild?.memberCount ?? guild?.members?.cache?.size ?? 0),
      input: String(input ?? ''),
      target_user: targetName,
      target_mention: targetMember?.id ? `<@${targetMember.id}>` : '',
    };
    const replace = (value) => String(value ?? '').replace(/\{(user|user_name|username|user_mention|server|member_count|input|target_user|target_mention)\}/g,
      (whole, key) => values[key] ?? whole);
    return { title: replace(rule.embedTitle), description: replace(rule.responseText) };
  }

  function buildPayload(rule, context) {
    const rendered = render(rule, context);
    if (rule.responseType === 'embed') {
      if (rendered.title.length > 256) throw expected('عنوان Embed بعد استبدال المتغيرات أطول من 256 حرفًا.');
      if (rendered.description.length > 4096) throw expected('وصف Embed بعد استبدال المتغيرات أطول من 4096 حرفًا.');
      const embed = new EmbedBuilder().setDescription(rendered.description).setColor(Number.parseInt(rule.embedColor.slice(1), 16));
      if (rendered.title) embed.setTitle(rendered.title);
      return { embeds: [embed], allowedMentions: { parse: [] } };
    }
    if (rendered.description.length > 2000) throw expected('نص الرد بعد استبدال المتغيرات أطول من حد Discord البالغ 2000 حرف.');
    return { content: rendered.description, allowedMentions: { parse: [] } };
  }

  function validateResponse(text, type) {
    if (!String(text ?? '').trim()) throw expected('نص الرد لا يمكن أن يكون فارغًا.');
    if (type === 'text' && String(text).length > 4000) throw expected('رد النص يتجاوز الحد المسموح به.');
    if (type === 'embed' && String(text).length > 4000) throw expected('وصف Embed يتجاوز 4000 حرف.');
  }

  async function runManagement(interaction) {
    const { guild, guildId, options } = interaction;
    requireOwner(interaction);
    store.ensureGuild(guildId);
    const sub = options.getSubcommand();
    const nameValue = options.getString('command');

    if (sub === 'create') {
      const name = validateName(options.getString('name', true));
      const description = options.getString('description', true).trim();
      const responseType = options.getString('type', true);
      const inputType = options.getString('input', true);
      const responseText = options.getString('response', true);
      const color = (options.getString('color') || '#5865F2').toUpperCase();
      const title = options.getString('title') || '';
      const cooldown = validateCooldown(options.getInteger('cooldown') ?? 0);
      if (store.getCommand(guildId, name)) throw expected('يوجد أمر مخصص بهذا الاسم بالفعل.');
      if (description.length < 1 || description.length > 100) throw expected('الوصف مطلوب ويجب ألا يتجاوز 100 حرف.');
      if (!['text', 'embed'].includes(responseType)) throw expected('صيغة الرد غير صالحة.');
      if (!['none', 'text', 'member'].includes(inputType)) throw expected('نوع المدخل غير صالح.');
      if (!HEX.test(color)) throw expected('لون Embed يجب أن يكون HEX مثل `#5865F2`.');
      if (title.length > 256) throw expected('عنوان Embed يجب ألا يتجاوز 256 حرفًا.');
      validateResponse(responseText, responseType);
      await registry.assertAvailable(guild, name, null);
      const rule = store.createCommand(guildId, {
        name, description, responseText, responseType, embedTitle: title,
        embedColor: color, inputType,
        adminOnly: options.getBoolean('admin_only') ?? false,
        cooldownSeconds: cooldown,
        enabled: false,
      }, clock());
      await logChange(guild, 'أُنشئ أمر مخصص', interaction.user.id, rule, 'الحالة: متوقف حتى اختباره وتشغيله.');
      return `أُنشئ الأمر **/${rule.name}** وهو متوقف افتراضيًا. اختبره عبر /custom test ثم شغّله عبر /custom toggle.`;
    }

    if (sub === 'list') {
      const rules = store.listCommands(guildId);
      if (!rules.length) return ['لا توجد أوامر مخصصة. أنشئ أول أمر عبر `/custom create`.'];
      return pages(rules.map((r) => `/${r.name} — ${r.enabled ? 'مفعّل' : 'متوقف'} — ${r.responseType} — مدخل: ${r.inputType} — ${r.adminOnly ? 'للإدارة' : 'متاح'} — مهلة: ${r.cooldownSeconds}ث`));
    }

    if (sub === 'prefix') {
      const action = options.getString('action', true);
      if (action === 'clear') {
        store.setPrefix(guildId, null);
        await logChange(guild, 'أُوقفت بادئة الأوامر المخصصة', interaction.user.id, null);
        return 'تم إيقاف بادئة الأوامر النصية؛ تظل أوامر Slash متاحة.';
      }
      const prefix = options.getString('value');
      if (!prefix || prefix.length > 5 || /\s|@/.test(prefix)) throw expected('أدخل بادئة من 1 إلى 5 رموز، دون مسافات أو @.');
      store.setPrefix(guildId, prefix);
      await logChange(guild, 'تم تغيير بادئة الأوامر المخصصة', interaction.user.id, null, `البادئة: ${prefix}`);
      return `تم ضبط البادئة النصية إلى ${prefix} (مثال: ${prefix}help).`;
    }

    if (sub === 'settings' && !nameValue) {
      const rules = store.listCommands(guildId);
      const prefix = store.getGuild(guildId).prefix;
      return [`عدد الأوامر: ${rules.length}`, `المفعّلة: ${rules.filter((r) => r.enabled).length}`, `البادئة النصية: ${prefix || 'غير مفعّلة'}`,
        'المتغيرات: `{user}` اسم العضو، `{user_mention}` منشن، `{server}` اسم السيرفر، `{member_count}` عدد الأعضاء، `{input}` النص، `{target_user}` اسم العضو المدخل، `{target_mention}` منشنه.',
        'الردود نصوص ثابتة مع استبدال المتغيرات فقط؛ لا تُنفذ أي أكواد أو تعبيرات برمجية.'].join('\n');
    }

    const name = validateName(nameValue);
    const rule = getCommand(guildId, name);

    if (sub === 'edit') {
      const fields = {};
      const newNameValue = options.getString('new_name');
      const description = options.getString('description');
      const responseText = options.getString('response');
      const responseType = options.getString('type');
      const inputType = options.getString('input');
      const adminOnly = options.getBoolean('admin_only');
      const cooldown = options.getInteger('cooldown');
      const title = options.getString('title');
      const color = options.getString('color');
      if (newNameValue !== null) {
        const newName = validateName(newNameValue);
        if (newName !== name && store.getCommand(guildId, newName)) throw expected('يوجد أمر مخصص بهذا الاسم بالفعل.');
        await registry.assertAvailable(guild, newName, rule.platformCommandId);
        if (newName !== name) fields.name = newName;
      }
      if (description !== null) {
        if (!description.trim() || description.length > 100) throw expected('الوصف يجب أن يكون من 1 إلى 100 حرف.');
        fields.description = description.trim();
      }
      if (responseText !== null) { validateResponse(responseText, responseType || rule.responseType); fields.responseText = responseText; }
      if (responseType !== null) {
        if (!['text', 'embed'].includes(responseType)) throw expected('صيغة الرد غير صالحة.');
        fields.responseType = responseType;
      }
      if (inputType !== null) {
        if (!['none', 'text', 'member'].includes(inputType)) throw expected('نوع المدخل غير صالح.');
        fields.inputType = inputType;
      }
      if (adminOnly !== null) fields.adminOnly = adminOnly;
      if (cooldown !== null) fields.cooldownSeconds = validateCooldown(cooldown);
      if (title !== null) {
        if (title.length > 256) throw expected('عنوان Embed يجب ألا يتجاوز 256 حرفًا.');
        fields.embedTitle = title;
      }
      if (color !== null) {
        if (!HEX.test(color)) throw expected('لون Embed يجب أن يكون HEX مثل `#5865F2`.');
        fields.embedColor = color.toUpperCase();
      }
      if (!Object.keys(fields).length) throw expected('حدّد إعدادًا واحدًا على الأقل لتعديله.');
      const updated = store.updateCommand(guildId, name, fields, clock());
      if (updated.enabled) await registry.sync(guild, updated);
      await logChange(guild, 'تم تعديل أمر مخصص', interaction.user.id, updated);
      return `تم تعديل الأمر **/${name}**${updated.name !== name ? ` إلى **/${updated.name}**` : ''}.`;
    }

    if (sub === 'delete') {
      if (rule.platformCommandId) await registry.remove(guild, rule);
      store.deleteCommand(guildId, name);
      await logChange(guild, 'حُذف أمر مخصص', interaction.user.id, rule);
      return `حُذف الأمر **/${rule.name}** وإعداداته من هذا السيرفر.`;
    }

    if (sub === 'toggle') {
      const enabled = options.getBoolean('enabled', true);
      if (enabled === rule.enabled) return enabled ? 'الأمر مفعّل بالفعل.' : 'الأمر متوقف بالفعل.';
      const updated = store.updateCommand(guildId, name, { enabled }, clock());
      try {
        if (enabled) await registry.sync(guild, updated);
        else if (rule.platformCommandId) await registry.remove(guild, rule);
      } catch (error) {
        store.updateCommand(guildId, name, { enabled: rule.enabled, platformCommandId: rule.platformCommandId }, clock());
        throw expected(`تعذر ${enabled ? 'تسجيل' : 'إزالة'} أمر Slash: ${error.message}`);
      }
      if (!enabled) store.setPlatformCommandId(guildId, name, null);
      const finalRule = store.getCommand(guildId, name);
      await logChange(guild, enabled ? 'تم تفعيل أمر مخصص' : 'تم تعطيل أمر مخصص', interaction.user.id, finalRule);
      return enabled ? `تم تفعيل **/${name}**؛ أصبح متاحًا كأمر Slash${store.getGuild(guildId).prefix ? ` وبالبادئة ${store.getGuild(guildId).prefix}` : ''}.`
        : `تم تعطيل **/${name}** وإزالته من قائمة Slash؛ الإعدادات محفوظة.`;
    }

    if (sub === 'permissions') {
      const role = options.getRole('role', true);
      if (role.id === guild.id) throw expected('لا يمكن استخدام @everyone كرتبة مسموح بها؛ اترك قائمة الرتب فارغة لإتاحة الأمر للجميع.');
      const roles = rule.allowedRoles;
      const action = options.getString('action', true);
      const next = action === 'add' ? [...new Set([...roles, role.id])] : roles.filter((id) => id !== role.id);
      if (action === 'remove' && next.length === roles.length) throw expected('هذه الرتبة ليست ضمن قائمة السماح.');
      const updated = store.updateCommand(guildId, name, { allowedRoles: next }, clock());
      await logChange(guild, 'تم تعديل صلاحيات رتبة لأمر مخصص', interaction.user.id, updated, `${action === 'add' ? 'السماح' : 'إزالة السماح'}: ${role.id}`);
      return action === 'add' ? `أُضيفت <@&${role.id}> إلى قائمة الرتب المسموح لها باستخدام **/${name}**.`
        : `أُزيلت <@&${role.id}> من قائمة السماح للأمر **/${name}**.`;
    }

    if (sub === 'channel') {
      const action = options.getString('action', true);
      const policy = options.getString('policy', true);
      const channel = options.getChannel('channel', true);
      if (![0, 5].includes(channel.type)) throw expected('اختر رومًا نصية أو إعلانات من هذا السيرفر.');
      const field = policy === 'include' ? 'includeChannels' : 'excludeChannels';
      const before = rule[field];
      const after = action === 'add' ? [...new Set([...before, channel.id])] : before.filter((id) => id !== channel.id);
      if (action === 'remove' && before.length === after.length) throw expected('هذا الروم غير موجود في هذه القائمة.');
      const updated = store.updateCommand(guildId, name, { [field]: after }, clock());
      const label = policy === 'include' ? 'الرومات المسموحة' : 'الرومات المستثناة';
      await logChange(guild, 'تم تعديل نطاق روم لأمر مخصص', interaction.user.id, updated, `${label}: ${channel.id}`);
      return `${action === 'add' ? 'أُضيف' : 'أُزيل'} <#${channel.id}> ${action === 'add' ? 'إلى' : 'من'} ${label} للأمر **/${name}**.`;
    }

    if (sub === 'test') {
      const text = options.getString('text') || '';
      let target = options.getMember?.('member') || null;
      const selected = options.getUser('member');
      if (!target && selected) target = await guild.members.fetch(selected.id).catch(() => null) || selected;
      if (rule.inputType === 'text' && !text) throw expected('أدخل نصًا تجريبيًا لهذا الأمر.');
      if (rule.inputType === 'member' && !target) throw expected('اختر عضوًا تجريبيًا لهذا الأمر.');
      const payload = buildPayload(rule, { member: interaction.member, targetMember: target, input: text, guild });
      const info = `معاينة خاصة للأمر **/${name}**؛ الحالة الحالية: ${rule.enabled ? 'مفعّل' : 'متوقف'}.`;
      await logChange(guild, 'تم اختبار أمر مخصص', interaction.user.id, rule);
      return payload.embeds
        ? { content: info, embeds: payload.embeds, allowedMentions: { parse: [] } }
        : { content: `${info}\n\n${payload.content}`.slice(0, 2000), allowedMentions: { parse: [] } };
    }

    if (sub === 'settings') {
      return [
        `الأمر: /${rule.name} — ${rule.enabled ? 'مفعّل' : 'متوقف'}`,
        `الوصف: ${rule.description}`,
        `الرد: ${rule.responseType}${rule.responseType === 'embed' ? ` — العنوان: ${rule.embedTitle || 'بلا عنوان'} — اللون: ${rule.embedColor}` : ''}`,
        `المدخل: ${rule.inputType} — للإدارة فقط: ${rule.adminOnly ? 'نعم' : 'لا'} — المهلة: ${rule.cooldownSeconds}ث`,
        `الرتب المسموحة: ${rule.allowedRoles.length ? rule.allowedRoles.map((id) => `<@&${id}>`).join('، ') : 'الجميع'}`,
        `الرومات المسموحة: ${rule.includeChannels.length ? rule.includeChannels.map((id) => `<#${id}>`).join('، ') : 'كل الرومات'}`,
        `الرومات المستثناة: ${rule.excludeChannels.length ? rule.excludeChannels.map((id) => `<#${id}>`).join('، ') : 'لا يوجد'}`,
        `البادئة النصية: ${store.getGuild(guildId).prefix || 'غير مفعّلة'}`,
      ].join('\n');
    }
    throw expected('الأمر غير معروف.');
  }

  async function onManagerInteraction(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const send = async (result) => {
      if (Array.isArray(result)) {
        await interaction.editReply({ content: result[0].slice(0, 2000), allowedMentions: { parse: [] } });
        for (const page of result.slice(1)) await interaction.followUp({ content: page.slice(0, 2000), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      } else if (typeof result === 'string') {
        await interaction.editReply({ content: result.slice(0, 2000), allowedMentions: { parse: [] } });
      } else await interaction.editReply(result);
    };
    if (!interaction.inGuild?.() || !interaction.guild) return send('هذا الأمر يعمل داخل السيرفر فقط.');
    if (interaction.user.id !== interaction.guild.ownerId) return send('إدارة الأوامر المخصصة متاحة لمالك السيرفر فقط.');
    try {
      await send(await runManagement(interaction));
    } catch (error) {
      if (!error.expected) console.error('[custom-commands management]', error);
      await send(error.expected ? `❌ ${error.message}` : '❌ تعذر تنفيذ الأمر؛ راجع سجل البوت.');
    }
  }

  async function resolveInput(rule, { interaction, message, rawInput }) {
    if (rule.inputType === 'none') {
      if (rawInput?.trim()) throw expected('هذا الأمر لا يستقبل مدخلات.');
      return { input: '', targetMember: null };
    }
    if (rule.inputType === 'text') {
      const input = interaction ? interaction.options.getString('custom_text', true) : String(rawInput ?? '').trim();
      if (!input) throw expected('أدخل النص المطلوب لهذا الأمر.');
      if (input.length > 1000) throw expected('النص المدخل يجب ألا يتجاوز 1000 حرف.');
      return { input, targetMember: null };
    }
    let targetMember = interaction?.options.getMember?.('custom_member') || null;
    if (!targetMember && interaction) {
      const user = interaction.options.getUser('custom_member');
      if (user) targetMember = await interaction.guild.members.fetch(user.id).catch(() => null);
    }
    if (!targetMember && message) {
      const match = String(rawInput ?? '').trim().match(/^(?:<@!?([0-9]{17,20})>|([0-9]{17,20}))$/);
      if (match) targetMember = await message.guild.members.fetch(match[1] || match[2]).catch(() => null);
    }
    if (!targetMember) throw expected('اختر عضوًا صالحًا من هذا السيرفر أو اذكره بعد اسم الأمر.');
    return { input: '', targetMember };
  }

  async function execute(rule, { guild, member, user, memberPermissions, interaction = null, message = null, rawInput = '' }) {
    if (!rule.enabled) throw expected('هذا الأمر متوقف حاليًا.');
    const owner = user?.id === guild.ownerId;
    if (rule.adminOnly && !owner && !isAdmin(member, memberPermissions)) throw expected('هذا الأمر متاح للإدارة فقط.');
    const roles = member?.roles?.cache;
    if (!owner && rule.allowedRoles.length && !rule.allowedRoles.some((id) => roles?.has?.(id))) {
      throw expected('ليست لديك رتبة مسموح لها باستخدام هذا الأمر.');
    }
    const channelId = interaction?.channelId || message?.channelId;
    if (rule.includeChannels.length && !rule.includeChannels.includes(channelId)) throw expected('هذا الأمر يعمل في رومات محددة فقط.');
    if (rule.excludeChannels.includes(channelId)) throw expected('هذا الأمر غير متاح في هذا الروم.');
    const resolved = await resolveInput(rule, { interaction, message, rawInput });
    const userId = user.id;
    const now = clock();
    if (!store.claimCooldown(guild.id, rule.name, userId, now, rule.cooldownSeconds)) {
      const remaining = store.cooldownRemaining(guild.id, rule.name, userId, now, rule.cooldownSeconds);
      throw expected(`انتظر ${remaining} ثانية قبل استخدام هذا الأمر مجددًا.`);
    }
    try {
      const payload = buildPayload(rule, { member, targetMember: resolved.targetMember, input: resolved.input, guild });
      return { payload, now, rule, userId };
    } catch (error) {
      store.clearCooldown(guild.id, rule.name, userId, now);
      throw error;
    }
  }

  async function recordUse(guild, user, rule, source) {
    await log(guild, 'server', 'استُخدم أمر مخصص', [
      ['العضو', `<@${user.id}>`, true], ['الأمر', `/${rule.name}`, true], ['طريقة الاستخدام', source, true],
    ]).catch(() => {});
  }

  async function onInteraction(interaction) {
    if (!interaction.isChatInputCommand?.() || !interaction.inGuild?.() || !interaction.guild) return false;
    if (interaction.commandName === command.name) {
      await onManagerInteraction(interaction);
      return true;
    }
    const rule = store.getCommand(interaction.guildId, interaction.commandName);
    if (!rule) return false;
    let result;
    try {
      result = await execute(rule, {
        guild: interaction.guild, member: interaction.member, user: interaction.user,
        memberPermissions: interaction.memberPermissions, interaction,
      });
      await interaction.reply(result.payload);
      await recordUse(interaction.guild, interaction.user, rule, 'Slash');
    } catch (error) {
      if (result) store.clearCooldown(interaction.guild.id, rule.name, interaction.user.id, result.now);
      if (!error.expected) console.error('[custom-commands slash]', error);
      const content = error.expected ? `❌ ${error.message}` : '❌ تعذر تنفيذ الأمر المخصص.';
      if (interaction.replied || interaction.deferred) await interaction.followUp({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    }
    return true;
  }

  async function onMessage(message) {
    if (!message?.guild || !message.author || message.author.bot || message.webhookId || !message.content) return false;
    const prefix = store.getGuild(message.guild.id).prefix;
    if (!prefix || !message.content.startsWith(prefix)) return false;
    const remainder = message.content.slice(prefix.length).trim();
    if (!remainder) return false;
    const match = remainder.match(/^([a-z0-9][a-z0-9_-]{0,31})(?:\s+([\s\S]*))?$/i);
    if (!match) return false;
    const rule = store.getCommand(message.guild.id, match[1].toLowerCase());
    if (!rule) return false;
    let result;
    try {
      result = await execute(rule, {
        guild: message.guild, member: message.member, user: message.author, message, rawInput: match[2] || '',
      });
      await message.channel.send(result.payload);
      await recordUse(message.guild, message.author, rule, 'بادئة نصية');
    } catch (error) {
      if (result) store.clearCooldown(message.guild.id, rule.name, message.author.id, result.now);
      if (!error.expected) console.error('[custom-commands prefix]', error);
      await message.channel.send({ content: error.expected ? `❌ ${error.message}` : '❌ تعذر تنفيذ الأمر المخصص.', allowedMentions: { parse: [] } }).catch(() => {});
    }
    return true;
  }

  return { onInteraction, onMessage, runManagement, execute, render, buildPayload, store };
}

function createRegistry(store) {
  async function assertAvailable(guild, name, excludeId) {
    if (!guild.commands?.fetch) return true;
    const current = await guild.commands.fetch();
    const collision = current.find((item) => item.name === name && item.id !== excludeId);
    if (collision) throw expected(`الاسم /${name} مستخدم بالفعل بأمر Slash آخر في هذا السيرفر.`);
    return true;
  }
  async function sync(guild, rule) {
    const manager = guild.commands;
    const current = await manager.fetch();
    let existing = rule.platformCommandId ? current.get(rule.platformCommandId) : null;
    if (existing) {
      const edited = await manager.edit(existing.id, commandJSON(rule));
      store.setPlatformCommandId(guild.id, rule.name, edited.id);
      return edited;
    }
    const collision = current.find((item) => item.name === rule.name);
    if (collision) throw expected(`الاسم /${rule.name} مستخدم بالفعل بأمر Slash آخر في هذا السيرفر.`);
    const created = await manager.create(commandJSON(rule));
    store.setPlatformCommandId(guild.id, rule.name, created.id);
    return created;
  }
  async function remove(guild, rule) {
    if (!rule.platformCommandId) return false;
    try {
      await guild.commands.delete(rule.platformCommandId);
    } catch (error) {
      if (error.code !== 10063 && error.status !== 404) throw error;
    }
    return true;
  }
  return { assertAvailable, sync, remove };
}

async function registerManagerCommand(guild) {
  const current = await guild.commands.fetch();
  const existing = current.find((item) => item.name === command.name);
  if (existing) {
    if (existing.description !== command.description) return false;
    await guild.commands.edit(existing.id, command.toJSON());
    return true;
  }
  await guild.commands.create(command.toJSON());
  return true;
}

function setupCustomCommands(client, store = createStore()) {
  const logsStore = createLogsStore();
  const log = createLogger(logsStore);
  const registry = createRegistry(store);
  const handlers = createCustomCommandHandlers(store, { log, registry });
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch((error) => console.warn('[custom-commands]', error.message));
  const register = safe(async (guild) => {
    store.ensureGuild(guild.id);
    const managerRegistered = await registerManagerCommand(guild);
    if (!managerRegistered) console.warn(`[custom-commands] ${guild.id}: /${command.name} مستخدم بأمر آخر؛ تعذر تسجيل إدارة الأوامر المخصصة.`);
    for (const rule of store.listCommands(guild.id)) {
      if (rule.enabled) await registry.sync(guild, rule);
      else if (rule.platformCommandId) {
        await registry.remove(guild, rule);
        store.setPlatformCommandId(guild.id, rule.name, null);
      }
    }
  });
  client.once(Events.ClientReady, () => client.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.InteractionCreate, safe(handlers.onInteraction));
  client.on(Events.MessageCreate, safe(handlers.onMessage));
  return { ...handlers, registry, close: () => { store.close(); logsStore.close(); } };
}

module.exports = { setupCustomCommands, createCustomCommandHandlers, createRegistry, registerManagerCommand, commandJSON, validateName };
