const {
  Events, PermissionFlagsBits: P, MessageFlags, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const { createStore } = require('./store');
const { command } = require('./commands');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');

const BOT_NEEDS = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory];
const expected = (message) => Object.assign(new Error(message), { expected: true });
const clip = (value, max) => String(value ?? '').slice(0, max);
const STATUS_LABELS = { pending: 'قيد الانتظار', review: 'قيد المراجعة', accepted: 'مقبول', rejected: 'مرفوض' };
const DEFAULT_SUBMISSION_MESSAGE = '💡 اقتراح جديد من {user}';
const submissionMessage = (template, proposal, member) => clip(String(template || DEFAULT_SUBMISSION_MESSAGE)
  .replace(/\{user\}/g, member?.displayName || member?.user?.username || 'عضو')
  .replace(/\{id\}/g, String(proposal.id)), 1900);

function createSuggestionHandlers(store = createStore(), { log = async () => false, clock = Date.now } = {}) {
  const sayLog = (guild, title, proposal, actorId, details = '—') => Promise.resolve(log(guild, 'server', title, [
    ['المقترح', `#${proposal.id} — ${clip(proposal.title, 150)}`, true],
    ['المنفذ', actorId ? `<@${actorId}>` : 'النظام', true],
    ['الروم', proposal.channel_id ? `<#${proposal.channel_id}>` : '—', true],
    ['التفاصيل', details],
  ])).catch(() => false);

  function embedFor(proposal, counts = store.voteCounts(proposal.guild_id, proposal.id)) {
    const deleted = proposal.deleted_at !== null && proposal.deleted_at !== undefined;
    const status = STATUS_LABELS[proposal.status] || proposal.status;
    const embed = new EmbedBuilder().setColor(deleted ? 0x747F8D : proposal.status === 'accepted' ? 0x57F287 : proposal.status === 'rejected' ? 0xED4245 : 0x5865F2)
      .setTitle(`💡 ${clip(proposal.title, 240) || 'مقترح'}`)
      .setDescription(clip(proposal.details, 3800) || '—')
      .addFields(
        { name: 'الحالة', value: deleted ? 'مخفي إداريًا' : status, inline: true },
        { name: 'صاحب المقترح', value: `<@${proposal.created_by}>`, inline: true },
        { name: 'التصويت', value: `👍 مؤيد: **${counts?.approve || 0}**\n👎 معارض: **${counts?.reject || 0}**`, inline: true },
      )
      .setFooter({ text: `المقترح #${proposal.id}${proposal.voting_closed ? ' • التصويت مغلق' : ' • صوّت مرة واحدة'}` })
      .setTimestamp(new Date(Number(proposal.created_at)));
    if (proposal.status_reason) embed.addFields({ name: 'ملاحظة المراجعة', value: clip(proposal.status_reason, 1024) });
    if (deleted && proposal.delete_reason) embed.addFields({ name: 'سبب الإخفاء', value: clip(proposal.delete_reason, 1024) });
    return embed;
  }

  function componentsFor(proposal) {
    const disabled = Boolean(proposal.deleted_at) || Boolean(proposal.voting_closed)
      || ['accepted', 'rejected'].includes(proposal.status);
    return [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`suggestion:vote:approve:${proposal.id}`).setLabel('مؤيد').setEmoji('👍')
        .setStyle(ButtonStyle.Success).setDisabled(disabled),
      new ButtonBuilder().setCustomId(`suggestion:vote:reject:${proposal.id}`).setLabel('معارض').setEmoji('👎')
        .setStyle(ButtonStyle.Danger).setDisabled(disabled),
    )];
  }

  async function fetchTextChannel(guild, channelId) {
    let channel = guild.channels?.cache?.get?.(channelId) || null;
    if (!channel && guild.channels?.fetch) channel = await guild.channels.fetch(channelId).catch(() => null);
    return channel;
  }

  async function validateChannel(guild, channel) {
    if (!channel?.isTextBased?.() || !channel.send || !channel.messages) throw expected('اختر رومًا نصية صالحة لنشر المقترحات.');
    if ((channel.guildId && channel.guildId !== guild.id) || (channel.guild?.id && channel.guild.id !== guild.id)) throw expected('يجب أن تكون الروم ضمن هذا السيرفر.');
    const bot = guild.members?.me || (guild.members?.fetchMe ? await guild.members.fetchMe().catch(() => null) : null);
    if (!bot || !channel.permissionsFor?.(bot)?.has(BOT_NEEDS)) throw expected('يحتاج البوت في روم المقترحات إلى View Channel وSend Messages وEmbed Links وRead Message History.');
    return channel;
  }

  async function syncMessage(guild, proposal) {
    try {
      const channel = await fetchTextChannel(guild, proposal.channel_id);
      if (!channel || !proposal.message_id) return false;
      const message = await channel.messages.fetch(proposal.message_id).catch(() => null);
      if (!message) return false;
      await message.edit({ embeds: [embedFor(proposal)], components: componentsFor(proposal), allowedMentions: { parse: [] } });
      return true;
    } catch (error) {
      console.warn(`[suggestions message #${proposal.id}]`, error.message);
      return false;
    }
  }

  async function notifyResult(guild, config, proposal, actorId) {
    if (!config.resultsChannelId) return false;
    try {
      const channel = await fetchTextChannel(guild, config.resultsChannelId);
      if (!channel) throw new Error('روم النتائج غير موجودة.');
      await validateChannel(guild, channel);
      const accepted = proposal.status === 'accepted';
      const embed = new EmbedBuilder().setColor(accepted ? 0x57F287 : 0xED4245)
        .setTitle(`نتيجة المقترح #${proposal.id}`)
        .setDescription(`**${clip(proposal.title, 200)}**\nالحالة: **${STATUS_LABELS[proposal.status]}**`)
        .addFields(
          { name: 'صاحب المقترح', value: `<@${proposal.created_by}>`, inline: true },
          { name: 'راجع المقترح', value: `<@${actorId}>`, inline: true },
          { name: 'التوضيح', value: clip(proposal.status_reason || '—', 1024) },
        )
        .setTimestamp(new Date(Number(proposal.reviewed_at || clock())));
      await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
      return true;
    } catch (error) {
      console.warn(`[suggestions result #${proposal.id}]`, error.message);
      return false;
    }
  }

  function isAdministrator(interaction) {
    return Boolean(interaction.memberPermissions?.has?.(P.Administrator) || interaction.member?.permissions?.has?.(P.Administrator));
  }

  async function isReviewer(interaction, roleId) {
    if (!roleId) return false;
    let member = interaction.member;
    if (!member?.roles?.cache) member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
    return Boolean(member?.roles?.cache?.has?.(roleId));
  }

  async function handleSubmit(interaction) {
    const { guild, user, options } = interaction;
    const config = store.getConfig(guild.id);
    if (!config.enabled) throw expected('نظام المقترحات غير مفعّل حاليًا.');
    if (!config.channelId) throw expected('لم تُعيّن روم للمقترحات؛ اطلب من الإدارة إعداد `/suggestion configure`.');
    const channel = await fetchTextChannel(guild, config.channelId);
    if (!channel) throw expected('روم المقترحات غير موجودة؛ اطلب من الإدارة تحديث الإعدادات.');
    await validateChannel(guild, channel);
    const title = options.getString('title', true).trim();
    const details = options.getString('details', true).trim();
    if (!title || !details) throw expected('اكتب عنوان المقترح وتفاصيله.');
    const draft = store.createProposal(guild.id, { channelId: channel.id, title, details, createdBy: user.id }, clock());
    let message;
    try {
      // لا ننشر أزرارًا فعالة إلا بعد حفظ معرّف الرسالة في SQLite.
      message = await channel.send({ content: submissionMessage(config.messageTemplate, draft, interaction.member),
        embeds: [embedFor(draft, { approve: 0, reject: 0 })], components: [], allowedMentions: { parse: [] } });
    } catch (error) {
      store.failPublish(guild.id, draft.id, error.message, clock());
      throw expected(`تعذر نشر المقترح في <#${channel.id}>.`);
    }
    const proposal = store.publishProposal(guild.id, draft.id, channel.id, message.id, clock());
    if (!proposal) {
      await message.edit({ components: componentsFor({ ...draft, deleted_at: clock() }) }).catch(() => {});
      throw expected('تعذر حفظ رسالة المقترح.');
    }
    await syncMessage(guild, proposal);
    await sayLog(guild, 'أُرسل مقترح', proposal, user.id, `العنوان: ${title}`);
    return `✅ تم إرسال مقترحك برقم **#${proposal.id}** في <#${channel.id}>.\nhttps://discord.com/channels/${guild.id}/${channel.id}/${message.id}`;
  }

  function formatList(rows) {
    return rows.map((row) => `• **#${row.id}** ${clip(row.title, 90)} — ${STATUS_LABELS[row.status]}${row.voting_closed ? ' — التصويت مغلق' : ''}`).join('\n');
  }

  async function handleCommand(interaction) {
    if (!interaction.inGuild?.() || !interaction.guild) {
      await interaction.reply({ content: 'أوامر المقترحات متاحة داخل السيرفر فقط.', flags: MessageFlags.Ephemeral });
      return;
    }
    const sub = interaction.options.getSubcommand();
    const adminOnly = ['configure', 'settings', 'reset', 'close', 'delete'].includes(sub);
    if (adminOnly && !isAdministrator(interaction)) {
      await interaction.reply({ content: '❌ هذا الإجراء يتطلب صلاحية Administrator.', flags: MessageFlags.Ephemeral });
      return;
    }
    if (['submit', 'review', 'close', 'delete'].includes(sub)) await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild, user, options } = interaction;
    try {
      let response;
      if (sub === 'submit') {
        response = await handleSubmit(interaction);
      } else if (sub === 'list') {
        const rows = store.list(guild.id, 20);
        response = rows.length ? `أحدث المقترحات:\n${formatList(rows)}` : 'لا توجد مقترحات حتى الآن.';
      } else if (sub === 'view') {
        const id = options.getInteger('id', true);
        const proposal = store.get(guild.id, id);
        if (!proposal) throw expected('المقترح غير موجود أو مخفي.');
        const counts = store.voteCounts(guild.id, id);
        const comments = store.comments(guild.id, id, 5).reverse();
        const commentText = comments.length ? comments.map((item) => `• <@${item.author_id}>: ${clip(item.body, 300)}`).join('\n') : 'لا توجد ردود إدارية.';
        response = `**#${proposal.id} — ${proposal.title}**\nالحالة: ${STATUS_LABELS[proposal.status]}${proposal.status_reason ? `\nملاحظة: ${proposal.status_reason}` : ''}\nالتصويت: 👍 ${counts.approve} | 👎 ${counts.reject}\nالروم: <#${proposal.channel_id}>${proposal.message_id ? `\nhttps://discord.com/channels/${guild.id}/${proposal.channel_id}/${proposal.message_id}` : ''}\nالردود الإدارية:\n${commentText}`;
      } else if (sub === 'settings') {
        const config = store.getConfig(guild.id);
        response = `إعدادات الاقتراحات:\nالحالة: ${config.enabled ? 'مفعّل' : 'متوقف'}\nروم الاستقبال: ${config.channelId ? `<#${config.channelId}>` : 'غير محددة'}\nروم النتائج: ${config.resultsChannelId ? `<#${config.resultsChannelId}>` : 'غير محددة'}\nرتبة المراجعين: ${config.reviewerRoleId ? `<@&${config.reviewerRoleId}>` : 'غير محددة'}\nرسالة المنشور: ${config.messageTemplate || DEFAULT_SUBMISSION_MESSAGE}`;
      } else if (sub === 'reset') {
        const config = store.saveConfig(guild.id, { enabled: false, channelId: null, reviewerRoleId: null,
          resultsChannelId: null, messageTemplate: null }, user.id, clock());
        response = `✅ أُعيدت إعدادات المقترحات الافتراضية لهذا السيرفر. النظام ${config.enabled ? 'مفعّل' : 'متوقف'} ولا توجد رومات أو رسالة مخصصة.`;
      } else if (sub === 'configure') {
        const prior = store.getConfig(guild.id);
        const channelOption = options.getChannel('channel');
        let channelId = prior.channelId;
        if (options.getBoolean('clear_channel')) {
          if (channelOption) throw expected('لا تجمع بين channel و clear_channel في الأمر نفسه.');
          channelId = null;
        }
        if (channelOption) {
          const channel = await validateChannel(guild, channelOption);
          channelId = channel.id;
        }
        const resultsChannelOption = options.getChannel('results_channel');
        let resultsChannelId = prior.resultsChannelId;
        if (options.getBoolean('clear_results_channel')) {
          if (resultsChannelOption) throw expected('لا تجمع بين results_channel و clear_results_channel في الأمر نفسه.');
          resultsChannelId = null;
        }
        if (resultsChannelOption) {
          const channel = await validateChannel(guild, resultsChannelOption);
          resultsChannelId = channel.id;
        }
        let reviewerRoleId = prior.reviewerRoleId;
        const role = options.getRole('reviewer_role');
        if (options.getBoolean('clear_reviewer_role')) {
          if (role) throw expected('لا تجمع بين reviewer_role و clear_reviewer_role في الأمر نفسه.');
          reviewerRoleId = null;
        }
        if (role) {
          if (role.id === guild.id) throw expected('لا يمكن استخدام @everyone كرتبة مراجعين.');
          let validRole = guild.roles?.cache?.get?.(role.id) || role;
          if (guild.roles?.fetch) validRole = await guild.roles.fetch(role.id).catch(() => null);
          if (!validRole) throw expected('رتبة المراجعين غير موجودة في هذا السيرفر.');
          reviewerRoleId = validRole.id;
        }
        const messageOption = options.getString('message');
        let messageTemplate = prior.messageTemplate;
        if (options.getBoolean('reset_message')) {
          if (messageOption !== null) throw expected('لا تجمع بين message و reset_message في الأمر نفسه.');
          messageTemplate = null;
        } else if (messageOption !== null) {
          messageTemplate = messageOption.trim();
          if (!messageTemplate) throw expected('نص المنشور لا يمكن أن يكون فارغًا؛ استخدم reset_message لإرجاع الافتراضي.');
        }
        const enabledOption = options.getBoolean('enabled');
        const enabled = enabledOption === null || enabledOption === undefined ? prior.enabled : enabledOption;
        if (enabled && !channelId) throw expected('عيّن روم المقترحات قبل تشغيل النظام.');
        if (enabled) {
          const target = channelOption || await fetchTextChannel(guild, channelId);
          if (!target) throw expected('روم المقترحات غير موجودة.');
          await validateChannel(guild, target);
        }
        const config = store.saveConfig(guild.id, { enabled, channelId, reviewerRoleId, resultsChannelId, messageTemplate }, user.id, clock());
        await Promise.resolve(log(guild, 'server', 'تغيّرت إعدادات المقترحات', [
          ['المنفذ', `<@${user.id}>`, true], ['الحالة', config.enabled ? 'مفعّل' : 'متوقف', true],
          ['الروم', config.channelId ? `<#${config.channelId}>` : '—', true],
          ['روم النتائج', config.resultsChannelId ? `<#${config.resultsChannelId}>` : '—', true],
          ['رتبة المراجعين', config.reviewerRoleId ? `<@&${config.reviewerRoleId}>` : '—', true],
        ])).catch(() => false);
        response = `✅ حُفظت الإعدادات. النظام ${config.enabled ? 'مفعّل' : 'متوقف'}؛ روم الاستقبال: ${config.channelId ? `<#${config.channelId}>` : 'غير محددة'}؛ روم النتائج: ${config.resultsChannelId ? `<#${config.resultsChannelId}>` : 'غير محددة'}؛ رتبة المراجعين: ${config.reviewerRoleId ? `<@&${config.reviewerRoleId}>` : 'غير محددة'}؛ الرسالة: ${config.messageTemplate || DEFAULT_SUBMISSION_MESSAGE}.`;
      } else if (sub === 'review') {
        const config = store.getConfig(guild.id);
        if (!isAdministrator(interaction) && !await isReviewer(interaction, config.reviewerRoleId)) throw expected('مراجعة المقترحات متاحة للإدارة أو لأصحاب رتبة المراجعين المحددة.');
        const id = options.getInteger('id', true);
        const status = options.getString('status', true);
        const before = store.get(guild.id, id);
        if (!before) throw expected('المقترح غير موجود أو مخفي.');
        const proposal = store.setStatus(guild.id, id, status, user.id, options.getString('reason') || '', clock());
        if (!proposal) throw expected('المقترح غير موجود أو مخفي.');
        await syncMessage(guild, proposal);
        if (['accepted', 'rejected'].includes(status) && before.status !== status) await notifyResult(guild, config, proposal, user.id);
        await sayLog(guild, 'تغيّرت حالة مقترح', proposal, user.id, `الحالة: ${STATUS_LABELS[status]} | السبب: ${proposal.status_reason || '—'}`);
        response = `✅ تم تحديث حالة المقترح #${id} إلى **${STATUS_LABELS[status]}**.`;
      } else if (sub === 'reply') {
        const config = store.getConfig(guild.id);
        if (!isAdministrator(interaction) && !await isReviewer(interaction, config.reviewerRoleId)) throw expected('إضافة الردود متاحة للإدارة أو لأصحاب رتبة المراجعين المحددة.');
        const id = options.getInteger('id', true);
        const proposal = store.get(guild.id, id);
        if (!proposal) throw expected('المقترح غير موجود أو مخفي.');
        const text = options.getString('text', true).trim();
        if (!text) throw expected('اكتب نص الرد الإداري.');
        const comment = store.addComment(guild.id, id, user.id, text, clock());
        if (!comment) throw expected('تعذر حفظ الرد؛ المقترح غير متاح.');
        let published = false;
        try {
          const channel = await fetchTextChannel(guild, proposal.channel_id);
          const message = channel && proposal.message_id ? await channel.messages.fetch(proposal.message_id).catch(() => null) : null;
          if (message?.reply) {
            await message.reply({ content: `🛡️ رد الإدارة على المقترح #${id}:\n${comment.body}`,
              allowedMentions: { parse: [] } });
            published = true;
          }
        } catch (error) {
          console.warn(`[suggestions reply #${id}]`, error.message);
        }
        await sayLog(guild, 'أُضيف رد إداري على مقترح', proposal, user.id, clip(text, 300));
        response = published ? `✅ حُفظ الرد الإداري ونُشر ردًا على المقترح #${id}.`
          : `✅ حُفظ الرد الإداري للمقترح #${id}، لكن تعذر نشره على الرسالة الأصلية؛ يظهر في /suggestion view.`;
      } else if (sub === 'close') {
        const id = options.getInteger('id', true);
        const proposal = store.closeVoting(guild.id, id, user.id, clock());
        if (!proposal) throw expected('المقترح غير موجود أو أن التصويت مغلق بالفعل.');
        await syncMessage(guild, proposal);
        await sayLog(guild, 'أُغلق التصويت على مقترح', proposal, user.id);
        response = `✅ أُغلق التصويت على المقترح #${id}.`;
      } else if (sub === 'delete') {
        const id = options.getInteger('id', true);
        const reason = options.getString('reason') || '';
        const proposal = store.softDelete(guild.id, id, user.id, reason, clock());
        if (!proposal) throw expected('المقترح غير موجود أو مخفي بالفعل.');
        await syncMessage(guild, proposal);
        await sayLog(guild, 'أُخفي مقترح', proposal, user.id, `السبب: ${proposal.delete_reason || '—'}`);
        response = `✅ تم إخفاء المقترح #${id}. بقي محفوظًا في السجل الداخلي.`;
      } else {
        throw expected('أمر غير معروف.');
      }
      return interaction.editReply({ content: clip(response, 1900), allowedMentions: { parse: [] } });
    } catch (error) {
      if (!error.expected) console.error('[suggestions]', error);
      const text = error.expected ? error.message : 'حدث خطأ غير متوقع أثناء تنفيذ الأمر.';
      return interaction.editReply({ content: `❌ ${text}`.slice(0, 2000), allowedMentions: { parse: [] } });
    }
  }

  async function handleButton(interaction) {
    const match = interaction.customId.match(/^suggestion:vote:(approve|reject):(\d+)$/);
    if (!match) return false;
    if (!interaction.inGuild?.() || !interaction.guild) {
      await interaction.reply({ content: 'التصويت متاح داخل السيرفر فقط.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const [, vote, rawId] = match;
    const id = Number(rawId);
    try {
      const proposal = store.get(interaction.guildId, id);
      if (!proposal || proposal.message_id !== interaction.message?.id || proposal.channel_id !== interaction.channelId) throw expected('هذا المقترح غير متاح للتصويت.');
      if (interaction.user.bot) throw expected('لا يمكن لحسابات البوت التصويت.');
      const result = store.recordVote(interaction.guildId, id, interaction.user.id, vote, clock());
      if (result.status === 'duplicate') throw expected('لقد صوّت بالفعل على هذا المقترح؛ لا يمكن تغيير صوتك.');
      if (result.status === 'closed') throw expected('أُغلق التصويت على هذا المقترح.');
      if (result.status !== 'voted') throw expected('هذا المقترح غير متاح للتصويت.');
      const latest = store.get(interaction.guildId, id);
      await syncMessage(interaction.guild, latest);
      await sayLog(interaction.guild, 'صوّت عضو على مقترح', latest, interaction.user.id, `التصويت: ${vote === 'approve' ? 'مؤيد' : 'معارض'}`);
      await interaction.editReply({ content: `✅ تم تسجيل تصويتك ${vote === 'approve' ? 'بالتأييد' : 'بالمعارضة'} للمقترح #${id}.`, allowedMentions: { parse: [] } });
    } catch (error) {
      if (!error.expected) console.error('[suggestion vote]', error);
      await interaction.editReply({ content: `❌ ${error.expected ? error.message : 'تعذر تسجيل التصويت.'}`, allowedMentions: { parse: [] } });
    }
    return true;
  }

  async function onInteraction(interaction) {
    if (interaction.isButton?.()) return handleButton(interaction);
    if (!interaction.isChatInputCommand?.() || interaction.commandName !== 'suggestion') return;
    return handleCommand(interaction);
  }

  return { onInteraction, handleCommand, handleButton, embedFor, componentsFor, syncMessage, store };
}

function setupSuggestions(client, store = createStore()) {
  const logsStore = createLogsStore();
  const log = createLogger(logsStore);
  const handlers = createSuggestionHandlers(store, { log });
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch((error) => console.warn('[suggestions]', error.message));
  const register = safe(async (guild) => {
    const current = await guild.commands.fetch();
    const existing = current.find((item) => item.name === command.name);
    if (existing) await existing.edit(command.toJSON());
    else await guild.commands.create(command.toJSON());
  });
  client.once(Events.ClientReady, (readyClient) => readyClient.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.InteractionCreate, safe(handlers.onInteraction));
  return { ...handlers, close: () => { store.close(); logsStore.close(); } };
}

module.exports = { setupSuggestions, createSuggestionHandlers, BOT_NEEDS };
