const {
  Events, ChannelType, PermissionFlagsBits: P, OverwriteType, MessageFlags,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, AttachmentBuilder,
} = require('discord.js');
const { createStore } = require('./store');
const { command } = require('./commands');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');

const BOT_PERMS = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory, P.ManageChannels];
const TEXT_NEEDS = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory];
const esc = (text) => String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeName = (text) => String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'member';
const isHex = (text) => /^#[0-9a-fA-F]{6}$/.test(text || '');
const fetchChannel = (guild, id) => id ? guild.channels.fetch(id).catch(() => null) : Promise.resolve(null);
const expected = (message) => Object.assign(new Error(message), { expected: true });

function createTicketHandlers(store = createStore(), { log = null, clock = Date.now } = {}) {
  const logger = log || createLogger(createLogsStore());
  const queues = new Map();
  const serial = (key, fn) => {
    const prior = queues.get(key) || Promise.resolve();
    const next = prior.then(fn, fn);
    const tail = next.catch(() => {});
    queues.set(key, tail);
    return next.finally(() => { if (queues.get(key) === tail) queues.delete(key); });
  };
  const sayLog = (guild, title, ticket, actorId, details = '') => logger(guild, 'server', title, [
    ['رقم التذكرة', `#${ticket.id}`, true], ['العضو', `<@${ticket.user_id}>`, true],
    ['النوع', ticket.type_label, true], ['المنفذ', `<@${actorId}>`, true],
    ['الروم', ticket.channel_id ? `<#${ticket.channel_id}>` : 'محذوفة', true], ['تفاصيل', details || '—'],
  ]);
  const requireOwner = (interaction) => {
    if (interaction.user.id !== interaction.guild.ownerId) throw expected('هذا الإعداد متاح لمالك السيرفر فقط.');
  };
  const getMember = async (guild, userId) => guild.members.fetch(userId).catch(() => null);
  const isAdmin = (guild, member) => Boolean(member?.permissions?.has(P.Administrator));
  async function isStaff(guild, member, ticket, config = store.getConfig(guild.id)) {
    if (!member) return false;
    if (member.id === guild.ownerId || isAdmin(guild, member)) return true;
    const type = store.getType(guild.id, ticket.type_key);
    return config.staffRoles.some((id) => member.roles.cache.has(id)) || Boolean(type?.support_role_id && member.roles.cache.has(type.support_role_id));
  }
  function embedForPanel(panel, guildId) {
    const color = Number.parseInt(panel.color.slice(1), 16);
    return new EmbedBuilder().setTitle(panel.title).setDescription(panel.description).setColor(color)
      .setFooter({ text: 'اختر نوع التذكرة من الأزرار لبدء محادثة خاصة مع فريق الدعم.' });
  }
  function componentsForPanel(panel, guildId) {
    const types = panel.typeKeys.map((key) => store.getType(guildId, key)).filter(Boolean);
    if (!types.length) throw expected('أضف نوع تذكرة إلى اللوحة قبل إرسالها.');
    if (types.length > 25) throw expected('اللوحة تتجاوز الحد الأقصى البالغ 25 زرًا.');
    const rows = [];
    for (let i = 0; i < types.length; i += 5) {
      const row = new ActionRowBuilder().addComponents(...types.slice(i, i + 5).map((t) => new ButtonBuilder()
        .setCustomId(`tickets:open:${panel.id}:${t.type_key}`).setLabel(t.button_label || t.label).setStyle(ButtonStyle.Primary)));
      rows.push(row);
    }
    return rows;
  }
  function controlRows(ticket) {
    const row = new ActionRowBuilder();
    if (ticket.status === 'closed') {
      row.addComponents(
        new ButtonBuilder().setCustomId(`tickets:action:${ticket.id}:reopen`).setLabel('إعادة فتح').setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId(`tickets:action:${ticket.id}:transcript`).setLabel('حفظ نسخة').setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`tickets:action:${ticket.id}:delete`).setLabel('حذف التذكرة').setStyle(ButtonStyle.Danger),
      );
    } else {
      row.addComponents(
        new ButtonBuilder().setCustomId(`tickets:action:${ticket.id}:close`).setLabel('إغلاق').setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`tickets:action:${ticket.id}:claim`).setLabel(ticket.claimed_by ? 'إلغاء الاستلام' : 'استلام').setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`tickets:action:${ticket.id}:transcript`).setLabel('حفظ نسخة').setStyle(ButtonStyle.Secondary),
      );
    }
    return [row];
  }
  async function refreshControls(guild, ticket) {
    const channel = await fetchChannel(guild, ticket.channel_id);
    if (!channel?.isTextBased()) return;
    const messages = await channel.messages.fetch({ limit: 50 }).catch(() => null);
    const control = messages?.find((message) => message.author.id === guild.members.me.id
      && message.components.some((r) => r.components.some((c) => c.customId?.startsWith(`tickets:action:${ticket.id}:`))));
    if (control) await control.edit({ components: controlRows(ticket) }).catch(() => {});
  }
  async function fetchTicketMessages(channel, limit = 2500) {
    const collected = [];
    let before;
    while (collected.length < limit) {
      const batch = await channel.messages.fetch({ limit: Math.min(100, limit - collected.length), ...(before ? { before } : {}) });
      if (!batch.size) break;
      const ordered = [...batch.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
      collected.push(...ordered);
      before = batch.last().id;
      if (batch.size < 100) break;
    }
    return collected.slice(0, limit).sort((a, b) => a.createdTimestamp - b.createdTimestamp);
  }
  async function transcriptBuffer(ticket, channel) {
    const messages = await fetchTicketMessages(channel);
    const rows = messages.map((m) => {
      const attachments = [...m.attachments.values()].map((a) => `<li><a href="${esc(a.url)}">${esc(a.name || 'مرفق')}</a></li>`).join('');
      const body = esc(m.content).replace(/\n/g, '<br>') || '<em>لا يوجد نص</em>';
      const image = m.author?.displayAvatarURL?.({ extension: 'png', size: 64 }) || '';
      return `<article><header>${image ? `<img src="${esc(image)}" alt="">` : ''}<b>${esc(m.member?.displayName || m.author?.username || 'مستخدم')}</b> <time>${new Date(m.createdTimestamp).toISOString()}</time></header><div>${body}</div>${attachments ? `<ul>${attachments}</ul>` : ''}</article>`;
    }).join('\n');
    const html = `<!doctype html><html lang="ar"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Transcript #${ticket.id}</title><style>body{font:15px system-ui,sans-serif;background:#f4f5f7;color:#202225;max-width:900px;margin:2rem auto;padding:1rem}h1{border-bottom:1px solid #ddd;padding-bottom:1rem}article{background:white;border-radius:8px;margin:12px 0;padding:14px;overflow-wrap:anywhere}header{display:flex;align-items:center;gap:10px;color:#555;margin-bottom:8px}header img{width:28px;height:28px;border-radius:50%}time{font-size:12px;color:#888}a{color:#5865f2}</style><h1>نسخة التذكرة #${ticket.id} — ${esc(ticket.type_label)}</h1><p>صاحب التذكرة: ${esc(ticket.user_id)} · الحالة: ${esc(ticket.status)} · الرسائل: ${messages.length}</p>${rows}</html>`;
    return { buffer: Buffer.from(html, 'utf8'), count: messages.length };
  }
  async function deliverTranscript(guild, ticket, actorId, { mark = true } = {}) {
    const channel = await fetchChannel(guild, ticket.channel_id);
    if (!channel?.isTextBased()) throw expected('روم التذكرة غير موجودة؛ لا يمكن إنشاء النسخة.');
    const { buffer, count } = await transcriptBuffer(ticket, channel);
    const attachment = new AttachmentBuilder(buffer, { name: `ticket-${ticket.id}-transcript.html` });
    const config = store.getConfig(guild.id);
    let saved = false;
    const archive = await fetchChannel(guild, config.transcriptChannelId);
    if (archive?.isTextBased() && archive.permissionsFor(guild.members.me)?.has(TEXT_NEEDS)) {
      try {
        await archive.send({ content: `نسخة التذكرة #${ticket.id} — <@${ticket.user_id}>`, files: [attachment], allowedMentions: { parse: [] } });
        saved = true;
      } catch (error) { console.warn('[tickets transcript archive]', error.message); }
    }
    const owner = await guild.client.users.fetch(ticket.user_id).catch(() => null);
    if (owner) {
      try {
        await owner.send({ content: `نسخة محادثة التذكرة #${ticket.id} في **${guild.name}**.`, files: [new AttachmentBuilder(buffer, { name: `ticket-${ticket.id}-transcript.html` })] });
        saved = true;
      } catch { /* الأرشيف الخاص قد يكون كافيًا */ }
    }
    if (!saved) {
      await channel.send({ content: `نسخة محادثة التذكرة #${ticket.id} (تعذر إرسالها للخاص أو روم الأرشيف).`, files: [attachment], allowedMentions: { parse: [] } });
      saved = true;
    }
    if (mark) store.setTranscriptAt(ticket.id, clock());
    await sayLog(guild, 'حُفظت نسخة محادثة تذكرة', ticket, actorId, `عدد الرسائل: ${count}`).catch(() => {});
    return { count, saved };
  }
  async function setClosedPermissions(guild, ticket, closed) {
    const channel = await fetchChannel(guild, ticket.channel_id);
    if (!channel) return null;
    const userIds = new Set([ticket.user_id, ...store.ticketMembers(ticket.id).map((r) => r.user_id)]);
    for (const userId of userIds) {
      await channel.permissionOverwrites.edit(userId, { SendMessages: !closed, AddReactions: !closed }).catch(() => {});
    }
    return channel;
  }
  async function createTicket(guild, user, type, panel) {
    return serial(`${guild.id}:${user.id}`, async () => {
      const config = store.ensureConfig(guild.id);
      if (!config.enabled) throw expected('نظام التذاكر متوقف حاليًا.');
      if (!type) throw expected('نوع التذكرة غير موجود أو حُذف.');
      if (!panel?.active || !panel.typeKeys.includes(type.type_key)) throw expected('هذا الزر لا يرتبط بنوع تذكرة صالح.');
      for (const status of ['creating', 'open']) {
        for (const oldTicket of store.listTickets(guild.id, status, user.id, 1000)) {
          if (!oldTicket.channel_id) { store.markDeleted(oldTicket.id); continue; }
          try {
            const channel = await guild.channels.fetch(oldTicket.channel_id);
            if (!channel) store.markDeleted(oldTicket.id);
          } catch (error) {
            if (Number(error.code) === 10003) store.markDeleted(oldTicket.id);
            else throw expected('تعذر التحقق من روم تذكرتك السابقة. حاول مرة أخرى بعد قليل.');
          }
        }
      }
      if (store.countOpen(guild.id, user.id) >= config.maxOpenPerUser) throw expected(`وصلت للحد الأقصى: ${config.maxOpenPerUser} تذكرة مفتوحة لكل عضو.`);
      const bot = guild.members.me || await guild.members.fetchMe();
      if (!bot.permissions.has(BOT_PERMS)) throw expected('البوت يحتاج Manage Channels وView Channel وSend Messages وEmbed Links وRead Message History.');
      const opener = await getMember(guild, user.id);
      if (!opener) throw expected('تعذر العثور على عضويتك في السيرفر.');
      let parentId = config.ticketCategoryId;
      if (!parentId && config.mode === 'channel') {
        const board = await fetchChannel(guild, panel.channel_id || config.panelChannelId);
        parentId = board?.parentId || null;
      }
      if (parentId) {
        const parent = await fetchChannel(guild, parentId);
        if (!parent || parent.type !== ChannelType.GuildCategory) {
          if (config.mode === 'category') throw expected('Category المحددة لم تعد موجودة. حدّد Category أخرى من `/tickets setup category`.');
          parentId = null;
          config.ticketCategoryId = null;
          store.saveConfig(guild.id, config);
        }
      } else if (config.mode === 'category') throw expected('لم تُحدّد Category للتذاكر. استخدم `/tickets setup category`.');
      const ticket = store.reserveTicket(guild.id, user.id, type);
      const supportIds = new Set([...config.staffRoles, type.support_role_id].filter((id) => id && guild.roles.cache.has(id)));
      const overwrites = [
        { id: guild.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
        { id: bot.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.EmbedLinks,
          P.AttachFiles, P.ManageChannels, P.ManageMessages] },
        { id: user.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks] },
        ...[...supportIds].map((id) => ({ id, type: OverwriteType.Role, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory, P.AttachFiles, P.EmbedLinks] })),
      ];
      let createdChannel = null;
      try {
        const channel = await guild.channels.create({ name: `ticket-${safeName(type.type_key)}-${safeName(opener.user.username)}-${ticket.id}`.slice(0, 100),
          type: ChannelType.GuildText, ...(parentId ? { parent: parentId } : {}),
          topic: `تذكرة #${ticket.id} | owner:${user.id} | type:${type.type_key}`, permissionOverwrites: overwrites });
        createdChannel = channel;
        const updated = store.setTicketChannel(ticket.id, channel.id);
        const greeting = new EmbedBuilder().setColor(0x5865f2).setTitle(`تذكرة ${type.label}`)
          .setDescription(`${user}، ${type.description || 'أرسل تفاصيل طلبك وسيقوم فريق الدعم بمساعدتك.'}\n\nرقم التذكرة: **#${ticket.id}**`)
          .setTimestamp(new Date(clock()));
        await channel.send({ content: `${user}`, embeds: [greeting], components: controlRows(updated), allowedMentions: { users: [user.id] } });
        await sayLog(guild, 'فُتحت تذكرة', updated, user.id).catch(() => {});
        return updated;
      } catch (error) {
        if (createdChannel) {
          const removed = await createdChannel.delete('تنظيف قناة فشل إعداد التذكرة').then(() => true).catch(() => false);
          if (removed) store.rollbackTicket(ticket.id, error.message);
          else if (!store.getTicketById(ticket.id)?.channel_id) store.setTicketChannel(ticket.id, createdChannel.id);
        } else store.rollbackTicket(ticket.id, error.message);
        throw error;
      }
    });
  }
  async function ensureAutoResources(guild, config) {
    const bot = guild.members.me || await guild.members.fetchMe();
    if (!bot.permissions.has([P.ManageChannels, ...TEXT_NEEDS])) throw expected('الإنشاء التلقائي يحتاج Manage Channels وView Channel وSend Messages وEmbed Links وRead Message History.');
    let category = await fetchChannel(guild, config.autoCategoryId);
    if (!category || category.type !== ChannelType.GuildCategory) {
      category = await guild.channels.create({ name: 'التذاكر', type: ChannelType.GuildCategory,
        permissionOverwrites: [
          { id: guild.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
          { id: bot.id, type: OverwriteType.Member, allow: [...TEXT_NEEDS, P.ManageChannels, P.ManageMessages] },
          ...config.staffRoles.filter((id) => guild.roles.cache.has(id)).map((id) => ({ id, type: OverwriteType.Role,
            allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory] })),
        ] });
      config.autoCategoryId = category.id;
    }
    let board = await fetchChannel(guild, config.autoPanelChannelId);
    if (!board || board.type !== ChannelType.GuildText) {
      board = await guild.channels.create({ name: 'لوحة-التذاكر', type: ChannelType.GuildText,
        permissionOverwrites: [
          { id: guild.id, type: OverwriteType.Role, allow: [P.ViewChannel, P.ReadMessageHistory], deny: [P.SendMessages] },
          { id: bot.id, type: OverwriteType.Member, allow: TEXT_NEEDS },
        ] });
      config.autoPanelChannelId = board.id;
    }
    config.mode = 'auto';
    config.ticketCategoryId = category.id;
    config.panelChannelId = board.id;
    store.saveConfig(guild.id, config);
    return { category, board };
  }
  async function sendPanel(guild, panel, channelOverride = null) {
    const config = store.ensureConfig(guild.id);
    const channel = channelOverride || await fetchChannel(guild, panel.channel_id || config.panelChannelId);
    if (!channel || channel.type !== ChannelType.GuildText) throw expected('حدّد رومًا نصية موجودة للوحة باستخدام `/tickets setup panel-channel` أو خيار روم الإرسال.');
    const permissions = channel.permissionsFor(guild.members.me);
    if (!permissions?.has(TEXT_NEEDS)) throw expected('البوت يحتاج View Channel وSend Messages وEmbed Links وRead Message History في روم اللوحة.');
    const message = await channel.send({ embeds: [embedForPanel(panel, guild.id)], components: componentsForPanel(panel, guild.id), allowedMentions: { parse: [] } });
    return store.setPanelMessage(guild.id, panel.id, channel.id, message.id);
  }
  async function editPanelMessage(guild, panel) {
    if (!panel.channel_id || !panel.message_id) throw expected('اللوحة لم تُرسل بعد؛ استخدم `/tickets panels send`.');
    const channel = await fetchChannel(guild, panel.channel_id);
    if (!channel?.isTextBased()) throw expected('روم اللوحة غير موجودة؛ أرسل اللوحة إلى روم أخرى.');
    const message = await channel.messages.fetch(panel.message_id).catch(() => null);
    if (!message) throw expected('رسالة اللوحة غير موجودة؛ أرسل اللوحة مرة أخرى باستخدام `/tickets panels send`.');
    await message.edit({ embeds: [embedForPanel(panel, guild.id)], components: componentsForPanel(panel, guild.id), allowedMentions: { parse: [] } });
    return panel;
  }
  async function ticketForInteraction(interaction) {
    const ticket = store.getTicket(interaction.guildId, interaction.channelId);
    if (!ticket) throw expected('هذا الأمر يعمل داخل روم تذكرة مسجلة فقط.');
    return ticket;
  }
  async function assertTicketAccess(interaction, ticket, action) {
    const member = interaction.member?.roles?.cache ? interaction.member : await getMember(interaction.guild, interaction.user.id);
    const staff = await isStaff(interaction.guild, member, ticket);
    const owner = ticket.user_id === interaction.user.id;
    if (action === 'close' || action === 'reopen' || action === 'transcript') {
      if (!owner && !staff) throw expected('يمكن لصاحب التذكرة أو فريق الدعم تنفيذ هذا الإجراء فقط.');
    } else if (!staff) throw expected('هذا الإجراء متاح لفريق الدعم فقط.');
    return { member, staff, owner };
  }
  async function doTicketAction(interaction, ticket, action, { fromButton = false } = {}) {
    const { guild, user, channel } = interaction;
    if (!ticket) throw expected('التذكرة غير موجودة أو لم تعد مسجلة.');
    if (action === 'claim') {
      const { staff } = await assertTicketAccess(interaction, ticket, 'staff');
      if (!staff) throw expected('فريق الدعم فقط يمكنه استلام التذكرة.');
      if (!store.claimTicket(ticket.id, user.id)) throw expected(ticket.claimed_by ? `تم استلامها بالفعل بواسطة <@${ticket.claimed_by}>.` : 'التذكرة مغلقة أو غير متاحة للاستلام.');
      const updated = store.getTicketById(ticket.id);
      await refreshControls(guild, updated);
      await channel.send({ content: `📌 استلم <@${user.id}> التذكرة #${ticket.id}.`, allowedMentions: { users: [user.id] } });
      await sayLog(guild, 'استُلمت تذكرة', updated, user.id).catch(() => {});
      return 'تم استلام التذكرة.';
    }
    if (action === 'unclaim') {
      const { staff } = await assertTicketAccess(interaction, ticket, 'staff');
      if (!staff) throw expected('فريق الدعم فقط يمكنه إلغاء الاستلام.');
      if (!store.unclaimTicket(ticket.id, user.id, user.id === guild.ownerId || isAdmin(guild, interaction.member))) throw expected('التذكرة غير مستلمة منك أو مغلقة.');
      const updated = store.getTicketById(ticket.id);
      await refreshControls(guild, updated);
      await channel.send({ content: `تم إلغاء استلام التذكرة #${ticket.id} بواسطة <@${user.id}>.`, allowedMentions: { users: [user.id] } });
      await sayLog(guild, 'أُلغي استلام تذكرة', updated, user.id).catch(() => {});
      return 'تم إلغاء استلام التذكرة.';
    }
    if (action === 'close') {
      const { owner, staff } = await assertTicketAccess(interaction, ticket, 'close');
      if (ticket.status !== 'open') throw expected('التذكرة مغلقة بالفعل.');
      if (!store.closeTicket(ticket.id, user.id, clock())) throw expected('تم إغلاق التذكرة بالفعل.');
      const updated = store.getTicketById(ticket.id);
      await setClosedPermissions(guild, updated, true);
      await refreshControls(guild, updated);
      let transcriptNote = '';
      try { const result = await deliverTranscript(guild, updated, user.id); transcriptNote = ` نسخة المحادثة أُرسلت (${result.count} رسالة).`; }
      catch (error) { transcriptNote = ` تعذر حفظ النسخة: ${error.message}`; }
      await channel.send({ content: `🔒 أُغلقت التذكرة بواسطة <@${user.id}>.${transcriptNote}`, allowedMentions: { users: [user.id] } }).catch(() => {});
      await sayLog(guild, 'أُغلقت تذكرة', updated, user.id, owner && !staff ? 'أغلقها صاحبها' : 'أغلقها فريق الدعم').catch(() => {});
      return `أُغلقت التذكرة.${transcriptNote}`;
    }
    if (action === 'reopen') {
      await assertTicketAccess(interaction, ticket, 'reopen');
      if (!store.reopenTicket(ticket.id)) throw expected('التذكرة مفتوحة بالفعل أو لم تعد موجودة.');
      const updated = store.getTicketById(ticket.id);
      await setClosedPermissions(guild, updated, false);
      await refreshControls(guild, updated);
      await channel.send({ content: `🔓 أعاد <@${user.id}> فتح التذكرة #${ticket.id}.`, allowedMentions: { users: [user.id] } });
      await sayLog(guild, 'أُعيد فتح تذكرة', updated, user.id).catch(() => {});
      return 'أُعيد فتح التذكرة.';
    }
    if (action === 'transcript') {
      await assertTicketAccess(interaction, ticket, 'transcript');
      const result = await deliverTranscript(guild, ticket, user.id);
      return `حُفظت نسخة HTML للمحادثة (${result.count} رسالة).`;
    }
    if (action === 'delete') {
      await assertTicketAccess(interaction, ticket, 'staff');
      if (ticket.transcript_at == null) {
        try { await deliverTranscript(guild, ticket, user.id); } catch (error) { throw expected(`تعذر حفظ نسخة قبل الحذف: ${error.message}`); }
      }
      await sayLog(guild, 'حُذفت قناة تذكرة', ticket, user.id).catch(() => {});
      await channel.delete(`حذف التذكرة #${ticket.id} بواسطة ${user.tag}`);
      store.markDeleted(ticket.id);
      return 'حُذفت قناة التذكرة مع الاحتفاظ بسجلها في قاعدة البيانات.';
    }
    throw expected('إجراء غير معروف.');
  }
  async function ticketData(interaction, group) {
    const { guild, options, user } = interaction;
    const sub = options.getSubcommand();
    const config = store.ensureConfig(guild.id);
    if (group === 'setup') {
      requireOwner(interaction);
      if (sub === 'status') {
        return [`الحالة: ${config.enabled ? 'شغال' : 'متوقف'}`, `طريقة الإعداد: ${config.mode}`,
          `روم اللوحة: ${config.panelChannelId ? `<#${config.panelChannelId}>` : 'غير محددة'}`,
          `Category التذاكر: ${config.ticketCategoryId ? `<#${config.ticketCategoryId}>` : 'بدون Category'}`,
          `نسخ المحادثات: ${config.transcriptChannelId ? `<#${config.transcriptChannelId}>` : 'خاص العضو/داخل التذكرة'}`,
          `الحد لكل عضو: ${config.maxOpenPerUser}`, `رتب الدعم: ${config.staffRoles.map((id) => `<@&${id}>`).join(' ') || 'لا توجد'}`].join('\n');
      }
      if (sub === 'mode') {
        const mode = options.getString('mode', true);
        const selectedChannel = options.getChannel('channel');
        const selectedCategory = options.getChannel('category');
        if (mode === 'channel') {
          if (!selectedChannel) throw expected('اختر روم لوحة موجودة من خيار `channel`.');
          config.mode = 'channel'; config.panelChannelId = selectedChannel.id;
          config.ticketCategoryId = selectedCategory?.id ?? selectedChannel.parentId ?? null;
        } else if (mode === 'category') {
          if (!selectedCategory) throw expected('اختر Category موجودة من خيار `category`.');
          config.mode = 'category'; config.ticketCategoryId = selectedCategory.id;
          if (selectedChannel) config.panelChannelId = selectedChannel.id;
        } else {
          const resources = ensureAutoResources(guild, config);
          return resources.then(({ category, board }) => `تم تفعيل الإنشاء التلقائي. Category: <#${category.id}>، روم اللوحة: <#${board.id}>. بيانات التذاكر الحالية محفوظة.`);
        }
        store.saveConfig(guild.id, config);
        return `تم ضبط طريقة الإعداد: ${mode === 'channel' ? 'روم موجودة' : 'Category موجودة'}. لم تُحذف أي تذكرة أو بيانات سابقة.`;
      }
      if (sub === 'panel-channel') {
        const ch = options.getChannel('channel', true);
        config.panelChannelId = ch.id; if (config.mode === 'auto') config.mode = 'channel';
        store.saveConfig(guild.id, config); return `تم تحديد روم اللوحة: <#${ch.id}>.`;
      }
      if (sub === 'category') {
        const ch = options.getChannel('category', true);
        config.ticketCategoryId = ch.id; config.mode = 'category';
        store.saveConfig(guild.id, config); return `تم تحديد Category التذاكر: <#${ch.id}>.`;
      }
      if (sub === 'support-role') {
        const role = options.getRole('role', true);
        if (role.id === guild.id) throw expected('لا يمكن استخدام @everyone كرتبة دعم.');
        const action = options.getString('action', true);
        config.staffRoles = action === 'add' ? [...new Set([...config.staffRoles, role.id])] : config.staffRoles.filter((id) => id !== role.id);
        store.saveConfig(guild.id, config); return action === 'add' ? `أُضيفت ${role} لفريق الدعم.` : `أُزيلت ${role} من فريق الدعم.`;
      }
      if (sub === 'transcript-channel') {
        const ch = options.getChannel('channel', true);
        if (!ch.permissionsFor(guild.members.me)?.has(TEXT_NEEDS)) throw expected('البوت يحتاج View Channel وSend Messages وEmbed Links وRead Message History في روم النسخ.');
        config.transcriptChannelId = ch.id; store.saveConfig(guild.id, config); return `تم تحديد روم حفظ النسخ: <#${ch.id}>.`;
      }
      if (sub === 'limit') {
        config.maxOpenPerUser = options.getInteger('maximum', true); store.saveConfig(guild.id, config);
        return `الحد الأقصى الآن ${config.maxOpenPerUser} تذكرة مفتوحة لكل عضو.`;
      }
      if (sub === 'enable' || sub === 'disable') {
        config.enabled = sub === 'enable'; store.saveConfig(guild.id, config);
        return config.enabled ? 'تم تشغيل نظام فتح التذاكر.' : 'تم إيقاف فتح التذاكر الجديدة؛ التذاكر الحالية تظل محفوظة وقابلة للإدارة.';
      }
    }
    if (group === 'types') {
      requireOwner(interaction);
      if (sub === 'list') {
        const types = store.listTypes(guild.id);
        return types.length ? types.map((t) => `\`${t.type_key}\` — **${t.label}** | زر: ${t.button_label} | دعم: ${t.support_role_id ? `<@&${t.support_role_id}>` : 'رتب الفريق العامة'}`).join('\n') : 'لا توجد أنواع. أنشئ نوعًا عبر `/tickets types add`.';
      }
      if (sub === 'add') {
        const key = options.getString('key', true).toLowerCase();
        if (!/^[a-z0-9_-]{1,32}$/.test(key)) throw expected('المفتاح يجب أن يحتوي أحرفًا إنجليزية صغيرة أو أرقامًا أو - أو _، بطول 1–32.');
        if (store.getType(guild.id, key)) throw expected('يوجد نوع بهذا المفتاح بالفعل.');
        if (store.listTypes(guild.id).length >= 25) throw expected('الحد الأقصى 25 نوعًا لكل سيرفر.');
        const role = options.getRole('support_role');
        const type = store.addType(guild.id, { key, label: options.getString('label', true), description: options.getString('description') || '',
          buttonLabel: options.getString('button_label') || options.getString('label', true), supportRoleId: role?.id });
        return `أُنشئ نوع **${type.label}** بالمفتاح \`${key}\`. أضفه إلى لوحة عبر الأمر /tickets panels types ثم حدّثها.`;
      }
      const key = options.getString('type_key', true).toLowerCase();
      const current = store.getType(guild.id, key);
      if (!current) throw expected('نوع التذكرة غير موجود.');
      if (sub === 'remove') return store.removeType(guild.id, key) ? `حُذف النوع \`${key}\` من الإعدادات واللوحات. سجل التذاكر التاريخي محفوظ.` : 'لا يمكن حذف النوع أثناء وجود تذاكر مفتوحة بهذا النوع.';
      const role = options.getRole('support_role');
      const supportRoleId = options.getBoolean('clear_role') ? null : role?.id;
      const updated = store.updateType(guild.id, key, { label: options.getString('label'), description: options.getString('description'),
        buttonLabel: options.getString('button_label'), ...(options.getBoolean('clear_role') || role ? { supportRoleId } : {}) });
      return `تم تحديث نوع **${updated.label}**.`;
    }
    if (group === 'panels') {
      requireOwner(interaction);
      if (sub === 'list') {
        const panels = store.listPanels(guild.id);
        return panels.length ? panels.map((p) => `لوحة **#${p.id}** ${p.message_id ? `في <#${p.channel_id}>` : 'غير مرسلة'} — ${p.title} — الأنواع: ${p.typeKeys.join(', ') || 'لا توجد'}`).join('\n') : 'لا توجد لوحات.';
      }
      if (sub === 'create') {
        const color = (options.getString('color') || '#5865F2').toUpperCase();
        if (!isHex(color)) throw expected('اللون يجب أن يكون HEX سداسيًا مثل `#5865F2`.');
        if (!store.listTypes(guild.id).length) throw expected('أنشئ نوع تذكرة أولًا عبر `/tickets types add`.');
        const channel = options.getChannel('channel');
        return `أُنشئت اللوحة **#${store.createPanel(guild.id, { title: options.getString('title', true), description: options.getString('description', true), color, channelId: channel?.id }).id}**. أرسلها عبر /tickets panels send.`;
      }
      const id = options.getInteger('panel_id', true);
      const panel = store.getPanel(guild.id, id);
      if (!panel) throw expected('اللوحة غير موجودة.');
      if (sub === 'edit') {
        const color = options.getString('color');
        if (color && !isHex(color)) throw expected('اللون يجب أن يكون HEX سداسيًا مثل `#5865F2`.');
        const updated = store.updatePanel(guild.id, id, { title: options.getString('title'), description: options.getString('description'), color: color?.toUpperCase() });
        if (updated.message_id) await editPanelMessage(guild, updated);
        return `تم تحديث اللوحة #${id}${updated.message_id ? ' والرسالة المنشورة' : ''}.`;
      }
      if (sub === 'types') {
        const key = options.getString('type_key', true).toLowerCase();
        if (!store.getType(guild.id, key)) throw expected('نوع التذكرة غير موجود.');
        const action = options.getString('action', true);
        store.setPanelTypes(guild.id, id, action, key);
        const updated = store.getPanel(guild.id, id);
        if (updated.message_id) await editPanelMessage(guild, updated);
        return `${action === 'add' ? 'أُضيف' : 'أُزيل'} النوع \`${key}\` من اللوحة #${id}.`;
      }
      if (sub === 'send') {
        const selected = options.getChannel('channel');
        const sent = await sendPanel(guild, panel, selected);
        return `أُرسلت اللوحة #${id} إلى <#${sent.channel_id}>.`;
      }
      if (sub === 'update') { await editPanelMessage(guild, panel); return `تم تحديث اللوحة #${id}.`; }
      if (sub === 'delete') {
        const channel = await fetchChannel(guild, panel.channel_id);
        if (channel && panel.message_id) {
          const message = await channel.messages.fetch(panel.message_id).catch(() => null);
          if (message) await message.delete().catch(() => {});
        }
        store.deletePanel(guild.id, id); return `حُذفت اللوحة #${id}. التذاكر الحالية وبياناتها لم تتأثر.`;
      }
    }
    if (group === 'ticket') {
      if (sub === 'list') {
        const actor = interaction.member?.roles?.cache ? interaction.member : await getMember(guild, user.id);
        const canList = user.id === guild.ownerId || isAdmin(guild, actor)
          || config.staffRoles.some((id) => actor?.roles?.cache?.has(id));
        if (!canList) throw expected('قائمة التذاكر متاحة لمالك السيرفر أو الإدارة أو فريق الدعم العام فقط.');
        const status = options.getString('status') || 'all';
        const member = options.getUser('member');
        const rows = store.listTickets(guild.id, status, member?.id || null, 30);
        return rows.length ? rows.map((t) => `#${t.id} **${t.type_label}** — ${t.status === 'open' ? 'مفتوحة' : t.status === 'closed' ? 'مغلقة' : 'محذوفة/غير مكتملة'} — <@${t.user_id}> — ${t.channel_id ? `<#${t.channel_id}>` : 'لا توجد قناة'}${t.claimed_by ? ` — مستلم: <@${t.claimed_by}>` : ''}`).join('\n') : 'لا توجد تذاكر مطابقة.';
      }
      const ticket = await ticketForInteraction(interaction);
      if (sub === 'close' || sub === 'reopen' || sub === 'delete' || sub === 'claim' || sub === 'unclaim' || sub === 'transcript')
        return doTicketAction(interaction, ticket, sub);
      if (sub === 'add-member' || sub === 'remove-member') {
        await assertTicketAccess(interaction, ticket, 'staff');
        const user = options.getUser('member', true);
        if (user.bot) throw expected('لا يمكن إضافة بوت كعضو للتذكرة.');
        if (user.id === ticket.user_id) throw expected('صاحب التذكرة لديه صلاحية وصول تلقائيًا.');
        const member = await getMember(guild, user.id);
        if (!member) throw expected('يجب أن يكون العضو في السيرفر.');
        const channel = await fetchChannel(guild, ticket.channel_id);
        if (!channel) throw expected('قناة التذكرة لم تعد موجودة.');
        if (sub === 'add-member') {
          if (store.ticketMembers(ticket.id).some((row) => row.user_id === user.id)) throw expected('العضو مضاف بالفعل.');
          await channel.permissionOverwrites.edit(user.id, { ViewChannel: true, ReadMessageHistory: true, SendMessages: ticket.status === 'open', AttachFiles: true, EmbedLinks: true });
          store.addMember(ticket.id, user.id, interaction.user.id, clock());
        } else {
          if (!store.ticketMembers(ticket.id).some((row) => row.user_id === user.id)) throw expected('هذا العضو غير مضاف لهذه التذكرة.');
          await channel.permissionOverwrites.delete(user.id);
          store.removeMember(ticket.id, user.id);
        }
        await channel.send({ content: sub === 'add-member' ? `أضاف <@${user.id}> إلى التذكرة.` : `أزال <@${user.id}> من التذكرة.`, allowedMentions: { users: [user.id] } });
        return sub === 'add-member' ? `أُضيف ${user} للتذكرة.` : `أُزيل ${user} من التذكرة.`;
      }
      await assertTicketAccess(interaction, ticket, 'staff');
      if (sub === 'move') {
        const key = options.getString('type_key', true).toLowerCase();
        const type = store.getType(guild.id, key);
        if (!type) throw expected('نوع التذكرة غير موجود.');
        const previous = store.getType(guild.id, ticket.type_key);
        const config = store.getConfig(guild.id);
        const oldRole = previous?.support_role_id;
        const channel = await fetchChannel(guild, ticket.channel_id);
        if (!channel) throw expected('قناة التذكرة لم تعد موجودة.');
        if (oldRole && oldRole !== type.support_role_id && !config.staffRoles.includes(oldRole)) await channel.permissionOverwrites.delete(oldRole).catch(() => {});
        if (type.support_role_id) await channel.permissionOverwrites.edit(type.support_role_id, { ViewChannel: true, ReadMessageHistory: true, SendMessages: ticket.status === 'open' });
        const updated = store.moveTicket(ticket.id, type);
        await channel.send({ content: `نُقلت التذكرة إلى نوع **${type.label}** بواسطة <@${user.id}>.`, allowedMentions: { users: [user.id] } });
        await sayLog(guild, 'نُقلت تذكرة إلى نوع آخر', updated, user.id, `${previous?.label || ticket.type_key} ← ${type.label}`).catch(() => {});
        return `تم نقل التذكرة إلى **${type.label}**.`;
      }
      if (sub === 'rename') {
        const name = safeName(options.getString('name', true));
        if (name.length < 2) throw expected('اسم القناة غير صالح.');
        await interaction.channel.setName(name, `تغيير اسم التذكرة #${ticket.id} بواسطة ${user.tag}`);
        await sayLog(guild, 'تغير اسم قناة تذكرة', ticket, user.id, `الاسم الجديد: ${name}`).catch(() => {});
        return `تغير اسم قناة التذكرة إلى \`${name}\`.`;
      }
    }
    throw expected('أمر غير معروف.');
  }
  async function onAutocomplete(interaction) {
    if (interaction.commandName !== 'tickets') return;
    const group = interaction.options.getSubcommandGroup(false);
    const sub = interaction.options.getSubcommand(false);
    if (!['types', 'panels', 'ticket'].includes(group)) return interaction.respond([]);
    const focused = interaction.options.getFocused(true);
    if (focused.name !== 'type_key') return interaction.respond([]);
    const query = focused.value.toLowerCase();
    const results = store.listTypes(interaction.guildId).filter((t) => `${t.type_key} ${t.label}`.toLowerCase().includes(query)).slice(0, 25)
      .map((t) => ({ name: `${t.label} (${t.type_key})`.slice(0, 100), value: t.type_key }));
    return interaction.respond(results);
  }
  async function onButton(interaction) {
    const open = interaction.customId.match(/^tickets:open:(\d+):([a-z0-9_-]{1,32})$/);
    const action = interaction.customId.match(/^tickets:action:(\d+):(close|reopen|delete|claim|unclaim|transcript)$/);
    if (!open && !action) return false;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      let result;
      if (open) {
        const config = store.ensureConfig(interaction.guildId);
        if (!config.enabled) throw expected('نظام التذاكر متوقف حاليًا.');
        const panel = store.getPanel(interaction.guildId, Number(open[1]));
        const type = store.getType(interaction.guildId, open[2]);
        const ticket = await createTicket(interaction.guild, interaction.user, type, panel);
        result = `تم فتح تذكرتك: <#${ticket.channel_id}> (رقم #${ticket.id}).`;
      } else {
        const ticket = store.getTicketByIdForGuild(interaction.guildId, Number(action[1]));
        if (!ticket) throw expected('التذكرة لم تعد موجودة.');
        result = await doTicketAction(interaction, ticket, action[2], { fromButton: true });
      }
      await interaction.editReply({ content: result, allowedMentions: { parse: [] } });
    } catch (error) {
      if (!error.expected) console.error('[tickets button]', error);
      await interaction.editReply({ content: error.expected ? `❌ ${error.message}` : '❌ حصل خطأ أثناء تنفيذ العملية.', allowedMentions: { parse: [] } });
    }
    return true;
  }
  async function onInteraction(interaction) {
    if (interaction.isAutocomplete()) return onAutocomplete(interaction);
    if (interaction.isButton()) return onButton(interaction);
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'tickets') return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const group = interaction.options.getSubcommandGroup();
      const result = await ticketData(interaction, group);
      const content = typeof result === 'string' ? result : await result;
      return interaction.editReply({ content: String(content).slice(0, 2000), allowedMentions: { parse: [] } });
    } catch (error) {
      if (!error.expected) console.error('[tickets]', error);
      return interaction.editReply({ content: error.expected ? `❌ ${error.message}` : `❌ تعذر تنفيذ الأمر: ${error.message}`.slice(0, 2000), allowedMentions: { parse: [] } });
    }
  }
  return { onInteraction, createTicket, createPanelComponents: componentsForPanel, transcriptBuffer, doTicketAction };
}

function setupTickets(client, store = createStore()) {
  const loggerStore = createLogsStore();
  const log = createLogger(loggerStore);
  const handlers = createTicketHandlers(store, { log });
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch((error) => console.warn('[tickets]', error.message));
  const register = safe(async (guild) => {
    const current = await guild.commands.fetch();
    const existing = current.find((item) => item.name === command.name);
    if (existing) await existing.edit(command.toJSON());
    else await guild.commands.create(command.toJSON());
  });
  client.once(Events.ClientReady, () => client.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.InteractionCreate, safe(handlers.onInteraction));
  return { ...handlers, store, close: () => { store.close(); loggerStore.close(); } };
}
module.exports = { setupTickets, createTicketHandlers, safeName, BOT_PERMS };
