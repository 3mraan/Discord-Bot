const {
  Events, PermissionFlagsBits: P, MessageFlags, EmbedBuilder, ActionRowBuilder,
  ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
} = require('discord.js');
const { createStore } = require('./store');
const { command } = require('./commands');
const { dangerousBits } = require('../autorole/roles');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');

const TEXT_NEEDS = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory];
const isHex = (value) => /^#[0-9a-fA-F]{6}$/.test(value || '');
const expected = (message) => Object.assign(new Error(message), { expected: true });
const safeText = (value, length) => String(value ?? '').slice(0, length);

function emojiValue(value) {
  if (!value) return null;
  const custom = String(value).match(/^<a?:([A-Za-z0-9_]{2,32}):(\d{17,20})>$/);
  return custom ? { id: custom[2], name: custom[1], animated: String(value).startsWith('<a:') } : value;
}

function createReactionRoleHandlers(store = createStore(), { log = async () => false, clock = Date.now } = {}) {
  const queues = new Map();
  const serial = (key, fn) => {
    const prior = queues.get(key) || Promise.resolve();
    const next = prior.then(fn, fn);
    const tail = next.catch(() => {});
    queues.set(key, tail);
    return next.finally(() => { if (queues.get(key) === tail) queues.delete(key); });
  };
  const requireOwner = (interaction) => {
    if (interaction.user.id !== interaction.guild.ownerId) throw expected('إدارة لوحات الرتب متاحة لمالك السيرفر فقط.');
  };
  const getPanel = (guildId, id) => {
    const panel = store.getPanel(guildId, id);
    if (!panel) throw expected('لوحة الرتب غير موجودة في هذا السيرفر.');
    return panel;
  };
  const getRole = async (guild, roleId) => guild.roles.cache.get(roleId) || guild.roles.fetch(roleId).catch(() => null);

  async function roleSafety(guild, role, { granting, approved = false } = {}) {
    if (!role) return 'الرتبة لم تعد موجودة.';
    if (role.id === guild.id) return 'لا يمكن منح أو إزالة @everyone.';
    if (role.managed) return 'هذه رتبة تابعة لبوت أو Integration ولا يمكن للنظام إدارتها.';
    const bot = guild.members.me || await guild.members.fetchMe().catch(() => null);
    if (!bot?.permissions?.has(P.ManageRoles)) return 'البوت يحتاج صلاحية Manage Roles.';
    if (!bot.roles?.highest || bot.roles.highest.comparePositionTo(role) <= 0) return 'رتبة البوت يجب أن تكون أعلى من الرتبة المختارة.';
    if (granting && dangerousBits(role) !== 0n && !approved) return 'هذه رتبة بصلاحيات إدارية؛ يلزم اختيار موافقة المالك الصريحة عند إضافتها للوحة.';
    return null;
  }

  function embedForPanel(panel) {
    const title = panel.title || panel.name;
    let description = panel.description || '';
    if (panel.roles.length) {
      const header = '\n\n**الرتب المتاحة**\n';
      const available = Math.max(0, 3900 - description.length - header.length);
      let summary = '';
      for (const entry of panel.roles) {
        const line = `• **${safeText(entry.name, 80)}**${entry.description ? ` — ${safeText(entry.description, 100)}` : ''}\n`;
        if (summary.length + line.length > available) break;
        summary += line;
      }
      if (summary) description += `${header}${summary.trimEnd()}`;
      if (summary.length < panel.roles.reduce((n, entry) => n + entry.name.length + entry.description.length + 8, 0)) {
        description += '\n… وتظهر بقية الرتب في أزرار/قائمة اللوحة.';
      }
    }
    return new EmbedBuilder().setTitle(title).setDescription(description || 'اختر الرتبة المناسبة من مكونات اللوحة أدناه.')
      .setColor(Number.parseInt(panel.color.slice(1), 16))
      .setFooter({ text: panel.mode === 'select' ? `اختر حتى ${panel.max_roles} رتبة؛ أعد اختيار الرتبة لإزالتها.` : `اضغط الزر لمنح الرتبة أو إزالتها. الحد الأقصى: ${panel.max_roles}.` });
  }

  function componentsForPanel(panel) {
    if (panel.roles.length > 25) throw expected('الحد الأقصى 25 رتبة في اللوحة الواحدة.');
    if (!panel.roles.length) return [];
    if (panel.mode === 'select') {
      const menu = new StringSelectMenuBuilder().setCustomId(`rr:select:${panel.id}`)
        .setPlaceholder('اختر رتبة أو أكثر')
        .setMinValues(1).setMaxValues(Math.max(1, Math.min(panel.max_roles, panel.roles.length)))
        .addOptions(panel.roles.map((entry) => ({
          label: safeText(entry.label, 100),
          value: entry.role_id,
          ...(entry.description ? { description: safeText(entry.description, 100) } : {}),
          ...(entry.emoji ? { emoji: emojiValue(entry.emoji) } : {}),
        })));
      return [new ActionRowBuilder().addComponents(menu)];
    }
    const rows = [];
    for (let i = 0; i < panel.roles.length; i += 5) {
      const row = new ActionRowBuilder().addComponents(...panel.roles.slice(i, i + 5).map((entry) => {
        const button = new ButtonBuilder().setCustomId(`rr:button:${panel.id}:${entry.role_id}`)
          .setLabel(safeText(entry.label, 80)).setStyle(ButtonStyle.Primary);
        if (entry.emoji) button.setEmoji(emojiValue(entry.emoji));
        return button;
      }));
      rows.push(row);
    }
    return rows;
  }

  async function fetchChannel(guild, channelId) {
    return channelId ? guild.channels.fetch(channelId).catch(() => null) : null;
  }
  async function refreshPanel(guild, panelOrId) {
    const panel = typeof panelOrId === 'number' ? store.getPanel(guild.id, panelOrId) : store.getPanel(guild.id, panelOrId.id);
    if (!panel?.channel_id || !panel.message_id) return false;
    const channel = await fetchChannel(guild, panel.channel_id);
    if (!channel?.isTextBased?.()) return false;
    const message = await channel.messages.fetch(panel.message_id).catch(() => null);
    if (!message) return false;
    await message.edit({ embeds: [embedForPanel(panel)], components: componentsForPanel(panel), allowedMentions: { parse: [] } });
    return true;
  }
  async function sendPanel(guild, panel, channelOverride = null) {
    if (!panel.roles.length) throw expected('أضف رتبة واحدة على الأقل إلى اللوحة قبل إرسالها.');
    const channel = channelOverride || await fetchChannel(guild, panel.channel_id);
    if (!channel || ![0, 5].includes(channel.type)) throw expected('اختر رومًا نصية موجودة لإرسال اللوحة.');
    if (!channel.permissionsFor(guild.members.me)?.has(TEXT_NEEDS)) throw expected('البوت يحتاج View Channel وSend Messages وEmbed Links وRead Message History في روم اللوحة.');
    const message = await channel.send({ embeds: [embedForPanel(panel)], components: componentsForPanel(panel), allowedMentions: { parse: [] } });
    return store.setPanelMessage(guild.id, panel.id, channel.id, message.id, clock());
  }
  async function logChange(guild, title, actorId, fields = []) {
    await log(guild, 'server', title, [['المنفذ', `<@${actorId}>`, true], ...fields]).catch(() => {});
  }
  function chunks(lines, limit = 1850) {
    const output = [];
    let current = '';
    for (const line of lines) {
      const next = current ? `${current}\n${line}` : line;
      if (next.length > limit && current) { output.push(current); current = line; }
      else current = next;
    }
    if (current) output.push(current);
    return output.length ? output : ['لا توجد بيانات.'];
  }

  async function runCommand(interaction) {
    const { guild, guildId, options } = interaction;
    requireOwner(interaction);
    const group = options.getSubcommandGroup();
    const sub = options.getSubcommand();
    store.ensureGuild(guildId);

    if (group === 'system') {
      if (sub === 'enable' || sub === 'disable') {
        const enabled = sub === 'enable';
        store.setEnabled(guildId, enabled, clock());
        await logChange(guild, enabled ? 'تم تشغيل نظام الرتب التفاعلية' : 'تم إيقاف نظام الرتب التفاعلية', interaction.user.id);
        return enabled ? 'تم تشغيل نظام الرتب التفاعلية.' : 'تم إيقاف النظام؛ إعدادات اللوحات والرتب محفوظة كما هي.';
      }
      const config = store.getConfig(guildId);
      const panels = store.listPanels(guildId);
      const lines = [`النظام: ${config.enabled ? 'شغال' : 'متوقف'}`, `عدد اللوحات: ${panels.length}`,
        ...panels.map((p) => `• #${p.id} **${p.name}** — ${p.mode === 'select' ? 'قائمة اختيار' : 'أزرار'} — ${p.roles.length} رتبة — ${p.message_id ? `<#${p.channel_id}>` : 'غير مرسلة'}`)];
      return chunks(lines);
    }

    if (group === 'panels') {
      if (sub === 'list') {
        const panels = store.listPanels(guildId);
        if (!panels.length) return 'لا توجد لوحات رتب. أنشئ لوحة عبر `/reactionroles panels create`.';
        const lines = panels.flatMap((p) => [
          `لوحة #${p.id} — **${p.name}** | ${p.mode === 'select' ? 'قائمة' : 'أزرار'} | الحد ${p.max_roles} | ${p.message_id ? `<#${p.channel_id}>` : 'غير مرسلة'}`,
          ...(p.roles.length ? p.roles.map((r) => `  • <@&${r.role_id}> ${r.name}${r.exclusive_group ? ` [حصري: ${r.exclusive_group}]` : ''}`) : ['  • لا توجد رتب']),
        ]);
        return chunks(lines);
      }
      if (sub === 'create') {
        const color = (options.getString('color') || '#5865F2').toUpperCase();
        if (!isHex(color)) throw expected('اللون يجب أن يكون HEX سداسيًا مثل `#5865F2`.');
        const mode = options.getString('mode') || 'buttons';
        const maxRoles = options.getInteger('max_roles') || 1;
        const panel = store.createPanel(guildId, { name: options.getString('name', true), title: options.getString('title', true),
          description: options.getString('description', true), color, mode, maxRoles }, clock());
        await logChange(guild, 'أُنشئت لوحة رتب تفاعلية', interaction.user.id, [['اللوحة', `#${panel.id} ${panel.name}`]]);
        return `أُنشئت اللوحة **#${panel.id} — ${panel.name}**. أضف الرتب عبر "/reactionroles roles add" ثم أرسلها.`;
      }
      const id = options.getInteger('panel_id', true);
      const panel = getPanel(guildId, id);
      if (sub === 'edit') {
        const colorValue = options.getString('color');
        if (colorValue && !isHex(colorValue)) throw expected('اللون يجب أن يكون HEX سداسيًا مثل `#5865F2`.');
        const fields = {
          name: options.getString('name'), title: options.getString('title'), description: options.getString('description'),
          color: colorValue?.toUpperCase(), mode: options.getString('mode'), maxRoles: options.getInteger('max_roles'),
        };
        if (Object.values(fields).every((v) => v === null || v === undefined)) throw expected('حدّد إعدادًا واحدًا على الأقل لتعديله.');
        const updated = store.updatePanel(guildId, id, fields, clock());
        const refreshed = updated.message_id ? await refreshPanel(guild, updated) : false;
        await logChange(guild, 'تم تعديل لوحة رتب', interaction.user.id, [['اللوحة', `#${id} ${updated.name}`]]);
        return `تم تعديل اللوحة #${id}${refreshed ? ' وتحديث رسالتها' : updated.message_id ? '؛ أعد إرسالها أو حدّثها يدويًا لتعذر الوصول لرسالتها' : ''}.`;
      }
      if (sub === 'send') {
        const selected = options.getChannel('channel');
        const sent = await sendPanel(guild, panel, selected);
        await logChange(guild, 'أُرسلت لوحة رتب', interaction.user.id, [['اللوحة', `#${id}`], ['الروم', `<#${sent.channel_id}>`]]);
        return `أُرسلت اللوحة #${id} إلى <#${sent.channel_id}>.`;
      }
      if (sub === 'update') {
        if (!panel.message_id) throw expected('اللوحة لم تُرسل بعد؛ استخدم `/reactionroles panels send`.');
        const refreshed = await refreshPanel(guild, panel);
        if (!refreshed) throw expected('تعذر العثور على رسالة اللوحة؛ أرسلها إلى روم جديدة باستخدام `/reactionroles panels send`.');
        await logChange(guild, 'تم تحديث لوحة رتب منشورة', interaction.user.id, [['اللوحة', `#${id}`]]);
        return `تم تحديث اللوحة #${id}.`;
      }
      if (sub === 'delete') {
        const channel = await fetchChannel(guild, panel.channel_id);
        if (channel && panel.message_id) {
          const message = await channel.messages.fetch(panel.message_id).catch(() => null);
          if (message) await message.delete().catch(() => {});
        }
        store.deletePanel(guildId, id);
        await logChange(guild, 'حُذفت لوحة رتب', interaction.user.id, [['اللوحة', `#${id} ${panel.name}`]]);
        return `حُذفت اللوحة #${id} ورسالتها إن كانت موجودة. لم تتأثر إعدادات الأنظمة الأخرى.`;
      }
    }

    if (group === 'roles') {
      const id = options.getInteger('panel_id', true);
      const panel = getPanel(guildId, id);
      if (sub === 'list') {
        const roles = panel.roles;
        if (!roles.length) return `لا توجد رتب في اللوحة #${id}.`;
        const lines = roles.map((r) => `• <@&${r.role_id}> — **${r.name}** | النص: ${r.label}${r.description ? ` | ${r.description}` : ''}${r.exclusive_group ? ` | مجموعة حصرية: ${r.exclusive_group}` : ''}${r.admin_approved ? ' | موافقة المالك على الرتب الإدارية' : ''}`);
        return chunks([`رتب اللوحة #${id}:`, ...lines]);
      }
      if (sub === 'add') {
        if (panel.roles.length >= 25) throw expected('الحد الأقصى 25 رتبة في اللوحة الواحدة.');
        const role = options.getRole('role', true);
        if (store.getRole(guildId, id, role.id)) throw expected('هذه الرتبة مضافة إلى اللوحة بالفعل.');
        const approved = options.getBoolean('allow_admin') === true;
        if (approved && interaction.user.id !== guild.ownerId) throw expected('الموافقة على الرتب الإدارية متاحة للمالك فقط.');
        const reason = await roleSafety(guild, role, { granting: true, approved });
        if (reason) throw expected(reason);
        const entry = store.addRole(guildId, id, { roleId: role.id,
          name: options.getString('name', true), label: options.getString('label', true),
          description: options.getString('description') || '', emoji: options.getString('emoji'),
          exclusiveGroup: options.getString('exclusive_group')?.trim() || null, adminApproved: approved }, clock());
        const refreshed = panel.message_id ? await refreshPanel(guild, panel) : false;
        await logChange(guild, 'أُضيفت رتبة إلى لوحة تفاعلية', interaction.user.id,
          [['اللوحة', `#${id} ${panel.name}`], ['الرتبة', `<@&${role.id}> (${entry.name})`]]);
        return `أُضيفت <@&${role.id}> إلى اللوحة #${id}${refreshed ? ' وتم تحديث رسالتها' : panel.message_id ? '؛ تعذر تحديث الرسالة، استخدم أمر update' : ''}.`;
      }
      if (sub === 'remove') {
        const role = options.getRole('role', true);
        if (!store.removeRole(guildId, id, role.id, clock())) throw expected('الرتبة غير موجودة في هذه اللوحة.');
        const refreshed = panel.message_id ? await refreshPanel(guild, panel) : false;
        await logChange(guild, 'أُزيلت رتبة من لوحة تفاعلية', interaction.user.id,
          [['اللوحة', `#${id} ${panel.name}`], ['الرتبة', `<@&${role.id}>`]]);
        return `أُزيلت <@&${role.id}> من اللوحة #${id}${refreshed ? ' وتم تحديث رسالتها' : panel.message_id ? '؛ استخدم أمر update لتحديث الرسالة' : ''}.`;
      }
    }
    throw expected('الأمر غير معروف.');
  }

  async function applySelection(interaction, panelId, selectedRoleIds) {
    const guild = interaction.guild;
    return serial(`${guild.id}:${interaction.user.id}`, async () => {
      const config = store.getConfig(guild.id);
      if (!config.enabled) throw expected('نظام الرتب التفاعلية متوقف حاليًا.');
      const panel = store.getPanel(guild.id, panelId);
      if (!panel) throw expected('هذه اللوحة لم تعد موجودة.');
      const selected = [...new Set(selectedRoleIds)];
      if (!selected.length) throw expected('اختر رتبة واحدة على الأقل.');
      if (selected.length > panel.max_roles) throw expected(`يمكن اختيار ${panel.max_roles} رتبة كحد أقصى من هذه اللوحة.`);
      const entries = new Map(panel.roles.map((entry) => [entry.role_id, entry]));
      if (selected.some((id) => !entries.has(id))) throw expected('إحدى الرتب المختارة لا تتبع هذه اللوحة. حدّث الرسالة وحاول مجددًا.');
      const member = await guild.members.fetch(interaction.user.id).catch(() => null);
      if (!member) throw expected('تعذر العثور على عضويتك في السيرفر.');
      const original = new Set(panel.roles.filter((entry) => member.roles.cache.has(entry.role_id)).map((entry) => entry.role_id));
      const finalRoles = new Set(original);
      for (const id of selected) {
        if (finalRoles.has(id)) finalRoles.delete(id);
        else finalRoles.add(id);
      }
      for (const id of selected) {
        const entry = entries.get(id);
        if (!finalRoles.has(id) || !entry.exclusive_group) continue;
        const conflict = panel.roles.find((other) => other.role_id !== id && other.exclusive_group === entry.exclusive_group && finalRoles.has(other.role_id));
        if (conflict) throw expected(`لا يمكن الجمع بين هذه الرتبة و**${conflict.name}**؛ كلاهما ضمن المجموعة الحصرية «${entry.exclusive_group}».`);
      }
      if (finalRoles.size > panel.max_roles) throw expected(`لديك بالفعل الحد الأقصى (${panel.max_roles}) من رتب هذه اللوحة. أزل رتبة أولًا.`);
      const changes = selected.map((id) => ({ id, granting: finalRoles.has(id), entry: entries.get(id) }));
      const roleObjects = new Map();
      for (const change of changes) {
        const role = await getRole(guild, change.id);
        const reason = await roleSafety(guild, role, { granting: change.granting, approved: Boolean(change.entry.admin_approved) });
        if (reason) throw expected(`تعذر ${change.granting ? 'منح' : 'إزالة'} ${change.entry.name}: ${reason}`);
        roleObjects.set(change.id, role);
      }
      const applied = [];
      for (const change of changes) {
        try {
          if (change.granting) await member.roles.add(roleObjects.get(change.id), 'اختيار رتبة من لوحة تفاعلية');
          else await member.roles.remove(roleObjects.get(change.id), 'إزالة رتبة من لوحة تفاعلية');
          applied.push(change);
        } catch (error) {
          console.error('[reaction-roles apply]', error);
          throw expected(`تعذر ${change.granting ? 'منح' : 'إزالة'} ${change.entry.name}. تحقق من صلاحية Manage Roles وترتيب الرتب.`);
        }
      }
      for (const change of applied) {
        await logChange(guild, change.granting ? 'مُنحت رتبة عبر لوحة تفاعلية' : 'أُزيلت رتبة عبر لوحة تفاعلية', interaction.user.id,
          [['الرتبة', `<@&${change.id}> (${change.entry.name})`], ['اللوحة', `#${panel.id} ${panel.name}`]]);
      }
      return applied.map((c) => `${c.granting ? 'أُضيفت' : 'أُزيلت'} **${c.entry.name}**`).join('، ');
    });
  }

  async function onComponent(interaction) {
    const button = interaction.customId?.match(/^rr:button:(\d+):(\d{17,20})$/);
    const select = interaction.customId?.match(/^rr:select:(\d+)$/);
    if (!button && !select) return false;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const result = await applySelection(interaction, Number((button || select)[1]), button ? [button[2]] : interaction.values);
      await interaction.editReply({ content: result, allowedMentions: { parse: [] } });
    } catch (error) {
      if (!error.expected) console.error('[reaction-roles interaction]', error);
      await interaction.editReply({ content: error.expected ? `❌ ${error.message}` : '❌ حدث خطأ أثناء تطبيق اختيار الرتبة.', allowedMentions: { parse: [] } });
    }
    return true;
  }

  async function onInteraction(interaction) {
    if (interaction.isButton?.() || interaction.isStringSelectMenu?.()) return onComponent(interaction);
    if (!interaction.isChatInputCommand?.() || interaction.commandName !== 'reactionroles') return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const result = await runCommand(interaction);
      const pages = Array.isArray(result) ? result : [String(result)];
      await interaction.editReply({ content: pages[0].slice(0, 2000), allowedMentions: { parse: [] } });
      for (const page of pages.slice(1)) await interaction.followUp({ content: page.slice(0, 2000), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    } catch (error) {
      if (!error.expected) console.error('[reaction-roles]', error);
      await interaction.editReply({ content: error.expected ? `❌ ${error.message}` : '❌ تعذر تنفيذ الأمر؛ راجع سجل البوت.', allowedMentions: { parse: [] } });
    }
  }

  async function onRoleDelete(role) {
    const removed = store.removeRoleFromGuild(role.guild.id, role.id);
    if (!removed) return;
    for (const panel of store.listPanels(role.guild.id)) await refreshPanel(role.guild, panel).catch(() => {});
    await logChange(role.guild, 'حُذفت رتبة من لوحات الرتب التفاعلية', 'system', [['الرتبة', role.name || role.id], ['عدد اللوحات المتأثرة', String(removed)]]);
  }

  return { onInteraction, onComponent, onRoleDelete, runCommand, applySelection, componentsForPanel, embedForPanel };
}

function setupReactionRoles(client, store = createStore()) {
  const logsStore = createLogsStore();
  const log = createLogger(logsStore);
  const handlers = createReactionRoleHandlers(store, { log });
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch((error) => console.warn('[reaction-roles]', error.message));
  const register = safe(async (guild) => {
    const current = await guild.commands.fetch();
    const existing = current.find((item) => item.name === command.name);
    if (existing) await existing.edit(command.toJSON());
    else await guild.commands.create(command.toJSON());
  });
  client.once(Events.ClientReady, () => client.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.InteractionCreate, safe(handlers.onInteraction));
  client.on(Events.GuildRoleDelete, safe(handlers.onRoleDelete));
  return { ...handlers, store, close: () => { store.close(); logsStore.close(); } };
}

module.exports = { setupReactionRoles, createReactionRoleHandlers };
