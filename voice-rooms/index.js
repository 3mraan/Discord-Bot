const {
  Events, ChannelType, PermissionFlagsBits: P, OverwriteType, MessageFlags,
  EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder,
  TextInputBuilder, TextInputStyle,
} = require('discord.js');
const { createStore } = require('./store');
const { command } = require('./commands');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');

const BOT_NEEDS = [P.ManageChannels, P.MoveMembers];
const expected = (message) => Object.assign(new Error(message), { expected: true });
const isMissing = (error) => Number(error?.code) === 10003 || error?.status === 404;
const fetchChannel = (guild, id) => id ? guild.channels.fetch(id).catch((error) => isMissing(error) ? null : Promise.reject(error)) : Promise.resolve(null);
const displayName = (member) => member?.displayName || member?.user?.globalName || member?.user?.username || 'عضو';

function createVoiceHandlers(store = createStore(), { log = async () => false, clock = Date.now } = {}) {
  const queues = new Map();
  const serial = (key, fn) => {
    const prior = queues.get(key) || Promise.resolve();
    const next = prior.then(fn, fn);
    const tail = next.catch(() => {});
    queues.set(key, tail);
    return next.finally(() => { if (queues.get(key) === tail) queues.delete(key); });
  };
  const isAdmin = (guild, member, memberPermissions = null) => {
    if (member?.id === guild.ownerId || memberPermissions?.has?.(P.Administrator) || member?.permissions?.has?.(P.Administrator)) return true;
    try { return (BigInt(member?.permissions ?? 0) & BigInt(P.Administrator)) !== 0n; } catch { return false; }
  };
  const hasRole = (member, roleId) => Boolean(member?.roles?.cache?.has?.(roleId) || member?.roles?.includes?.(roleId));
  const authorized = (guild, member, room, memberPermissions = null) => isAdmin(guild, member, memberPermissions)
    || member?.id === room.owner_id
    || store.getConfig(guild.id).staffRoles.some((id) => hasRole(member, id));
  async function resolveInteractionMember(interaction) {
    if (interaction.member?.roles?.cache && interaction.member?.voice) return interaction.member;
    return interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  }
  const requireOwner = (interaction) => {
    if (interaction.user.id !== interaction.guild.ownerId) throw expected('إعداد النظام متاح لمالك السيرفر فقط.');
  };
  const logAction = async (guild, title, actorId, room, details = '') => {
    await log(guild, 'server', title, [
      ['المنفذ', actorId ? `<@${actorId}>` : 'النظام', true],
      ...(room ? [['المالك', `<@${room.owner_id}>`, true], ['الروم', `<#${room.channel_id}>`, true]] : []),
      ...(details ? [['التفاصيل', details]] : []),
    ]).catch(() => {});
  };
  const requireBotPermissions = async (guild, required = BOT_NEEDS) => {
    const bot = guild.members.me || await guild.members.fetchMe();
    if (!bot.permissions.has(required)) {
      const names = [[P.ManageChannels, 'Manage Channels'], [P.MoveMembers, 'Move Members'], [P.MuteMembers, 'Mute Members']]
        .filter(([permission]) => required.includes(permission)).map(([, name]) => name);
      throw expected(`البوت يحتاج صلاحيات ${names.join(' و')}.`);
    }
    return bot;
  };
  const roomForChannel = (guildId, channelId) => {
    const room = store.getRoom(guildId, channelId);
    if (!room) throw expected('الروم الحالية ليست رومًا مؤقتة مسجلة.');
    return room;
  };
  async function currentRoom(interaction, member = null) {
    const actor = member || await resolveInteractionMember(interaction);
    const voice = actor?.voice;
    const channelId = voice?.channelId || voice?.channel?.id;
    if (!channelId) throw expected('ادخل رومك المؤقتة الصوتية أولًا.');
    const room = roomForChannel(interaction.guildId, channelId);
    const channel = await fetchChannel(interaction.guild, room.channel_id);
    if (!channel || channel.type !== ChannelType.GuildVoice) {
      store.removeRoom(interaction.guildId, room.channel_id);
      throw expected('الروم غير موجودة؛ نُظّفت بياناتها القديمة.');
    }
    return { room, channel };
  }
  function renderPanel(config, room, channel) {
    const occupants = channel.members?.size ?? 0;
    const text = String(config.panelMessage || '')
      .replaceAll('{owner}', `<@${room.owner_id}>`).replaceAll('{room}', `<#${room.channel_id}>`)
      .replaceAll('{members}', String(occupants));
    const embed = new EmbedBuilder().setColor(0x5865f2).setTitle(`لوحة التحكم — ${channel.name}`)
      .setDescription(text.slice(0, 4000))
      .addFields(
        { name: 'المالك', value: `<@${room.owner_id}>`, inline: true },
        { name: 'الموجودون', value: String(occupants), inline: true },
        { name: 'الحالة', value: `${room.is_private ? 'خاصة' : 'عامة'} · ${room.locked ? 'مقفلة' : 'مفتوحة'}`, inline: true },
      );
    const labels = config.buttonLabels;
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`voice:panel:${room.channel_id}:lock`).setLabel(labels.lock).setStyle(room.locked ? ButtonStyle.Danger : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`voice:panel:${room.channel_id}:visibility`).setLabel(labels.visibility).setStyle(room.is_private ? ButtonStyle.Primary : ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`voice:panel:${room.channel_id}:count`).setLabel(labels.count).setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`voice:panel:${room.channel_id}:rename`).setLabel(labels.rename).setStyle(ButtonStyle.Success),
    );
    return { embeds: [embed], components: [row], allowedMentions: { parse: [] } };
  }
  function roomName(template, member) {
    const value = String(template || 'غرفة {user}').replaceAll('{user}', displayName(member)).replace(/[\r\n]/g, ' ').trim();
    return (value || `غرفة-${member.user.username || member.id}`).slice(0, 100);
  }
  async function ensureCategory(guild, config) {
    let category = await fetchChannel(guild, config.categoryId);
    if (category?.type === ChannelType.GuildCategory) return category;
    if (!config.autoCategory) throw expected('Category النظام غير محددة أو لم تعد موجودة. استخدم `/voice setup category`.');
    const bot = await requireBotPermissions(guild, [P.ManageChannels]);
    category = await guild.channels.create({ name: 'الرومات المؤقتة', type: ChannelType.GuildCategory,
      permissionOverwrites: [{ id: bot.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.ManageChannels] }] });
    config.categoryId = category.id;
    store.saveConfig(guild.id, config);
    await logAction(guild, 'أُنشئت Category للرومات المؤقتة', bot.id, null, `<#${category.id}>`);
    return category;
  }
  async function configureEveryone(channel, room) {
    await channel.permissionOverwrites.edit(channel.guild.id, {
      ViewChannel: !room.is_private,
      Connect: !room.is_private && !room.locked,
    });
  }
  async function createRoom(guild, member) {
    return serial(`${guild.id}:${member.id}`, async () => {
      const config = store.ensureConfig(guild.id);
      if (!config.enabled) throw expected('نظام الرومات المؤقتة متوقف حاليًا.');
      if (!config.triggerChannelId) throw expected('لم يحدد مالك السيرفر روم الإنشاء عبر `/voice setup trigger`.');
      const existing = store.getRoomByOwner(guild.id, member.id);
      if (existing) {
        const channel = await fetchChannel(guild, existing.channel_id);
        if (channel?.type === ChannelType.GuildVoice) {
          if (member.voice?.channelId !== channel.id) await member.voice.setChannel(channel, 'إعادة استخدام روم العضو المؤقتة');
          return { room: existing, channel, reused: true };
        }
        store.removeRoom(guild.id, existing.channel_id);
      }
      const bot = await requireBotPermissions(guild);
      const category = await ensureCategory(guild, config);
      const maxBitrate = Number(guild.maximumBitrate) || 96000;
      const bitrate = Math.min(64000, maxBitrate);
      let channel;
      try {
        channel = await guild.channels.create({
          name: roomName(config.defaultName, member), type: ChannelType.GuildVoice,
          parent: category.id, bitrate, userLimit: 0, topic: `pmc-temp-voice:v1:${member.id}`,
          permissionOverwrites: [
            { id: guild.id, type: OverwriteType.Role, allow: [P.ViewChannel, P.Connect] },
            { id: bot.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.Connect, P.ManageChannels, P.MoveMembers] },
            { id: member.id, type: OverwriteType.Member, allow: [P.ViewChannel, P.Connect] },
          ],
        });
        const room = store.addRoom(guild.id, channel.id, member.id, { createdAt: clock() });
        await member.voice.setChannel(channel, 'إنشاء روم صوتية مؤقتة');
        await logAction(guild, 'أُنشئت روم صوتية مؤقتة', member.id, room, `Category: <#${category.id}>`);
        return { room, channel, reused: false };
      } catch (error) {
        if (channel) {
          store.removeRoom(guild.id, channel.id);
          await channel.delete('تنظيف روم فشل إعدادها').catch(() => {});
        }
        throw error;
      }
    });
  }
  async function deleteRoom(guild, room, reason, actorId = null) {
    const channel = await fetchChannel(guild, room.channel_id);
    if (channel) await channel.delete(reason).catch((error) => { if (!isMissing(error)) throw error; });
    store.removeRoom(guild.id, room.channel_id);
    await logAction(guild, actorId ? 'حُذفت روم صوتية مؤقتة' : 'حُذفت روم صوتية مؤقتة تلقائيًا', actorId, room, reason);
  }
  async function transferOwner(guild, channel, room, target, actorId, { automatic = false } = {}) {
    if (target.id === room.owner_id) return room;
    const alreadyOwns = store.getRoomByOwner(guild.id, target.id);
    if (alreadyOwns && alreadyOwns.channel_id !== room.channel_id) {
      if (!automatic) throw expected('العضو يملك روم مؤقتة أخرى بالفعل؛ لا يمكن منحه ملكية روم ثانية.');
      return room;
    }
    const previousOwner = room.owner_id;
    await channel.permissionOverwrites.delete(previousOwner).catch(() => {});
    await channel.permissionOverwrites.edit(target.id, { ViewChannel: true, Connect: true });
    store.setOwner(guild.id, room.channel_id, target.id);
    const updated = store.getRoom(guild.id, room.channel_id);
    await logAction(guild, automatic ? 'انتقلت ملكية روم بعد مغادرة مالكها' : 'نُقلت ملكية روم مؤقتة', actorId || target.id, updated,
      `المالك السابق: <@${previousOwner}> · المالك الجديد: <@${target.id}>`);
    return updated;
  }
  async function processVoiceState(oldState, newState) {
    const guild = newState.guild || oldState.guild;
    if (!guild) return;
    const member = newState.member || oldState.member;
    if (!member || member.user?.bot) return;
    const config = store.getConfig(guild.id);
    if (newState.channelId && config.enabled && newState.channelId === config.triggerChannelId) {
      await createRoom(guild, member).catch((error) => {
        if (!error.expected) console.warn('[voice-rooms create]', error);
        logAction(guild, 'تعذر إنشاء روم صوتية مؤقتة', member.id, null, error.message).catch(() => {});
      });
    }
    const oldChannelId = oldState.channelId;
    if (!oldChannelId || oldChannelId === newState.channelId) return;
    const room = store.getRoom(guild.id, oldChannelId);
    if (!room) return;
    const oldChannel = oldState.channel || await fetchChannel(guild, oldChannelId);
    if (!oldChannel) { store.removeRoom(guild.id, oldChannelId); return; }
    const remaining = [...(oldChannel.members?.values?.() || [])].filter((m) => m.id !== member.id);
    if (!remaining.length) {
      await deleteRoom(guild, room, 'حذف تلقائي لأن الروم أصبحت فارغة').catch((error) => console.warn('[voice-rooms cleanup]', error.message));
      return;
    }
    if (room.owner_id === member.id) {
      const candidate = remaining.find((m) => !m.user?.bot && !store.getRoomByOwner(guild.id, m.id));
      if (candidate) await transferOwner(guild, oldChannel, room, candidate, member.id, { automatic: true }).catch((error) => console.warn('[voice-rooms ownership]', error.message));
    }
  }
  async function recoverGuild(guild) {
    const rooms = store.listRooms(guild.id);
    for (const room of rooms) {
      const channel = await fetchChannel(guild, room.channel_id);
      if (!channel || channel.type !== ChannelType.GuildVoice) { store.removeRoom(guild.id, room.channel_id); continue; }
      const members = [...(channel.members?.values?.() || [])];
      if (!members.length) { await deleteRoom(guild, room, 'تنظيف روم فارغة بعد إعادة التشغيل').catch((error) => console.warn('[voice-rooms recovery]', error.message)); continue; }
      if (!members.some((m) => m.id === room.owner_id)) {
        const successor = members.find((m) => !m.user?.bot && !store.getRoomByOwner(guild.id, m.id));
        if (successor) await transferOwner(guild, channel, room, successor, successor.id, { automatic: true }).catch((error) => console.warn('[voice-rooms recovery]', error.message));
      }
    }
    const channels = await guild.channels.fetch().catch(() => guild.channels.cache) || guild.channels.cache;
    for (const channel of channels.values()) {
      if (!channel || channel.type !== ChannelType.GuildVoice || !channel.topic?.startsWith('pmc-temp-voice:v1:') || store.getRoom(guild.id, channel.id)) continue;
      const markedOwner = channel.topic.slice('pmc-temp-voice:v1:'.length);
      const occupants = [...(channel.members?.values?.() || [])];
      if (!occupants.length) {
        await channel.delete('تنظيف روم مؤقتة يتيمة بعد إعادة التشغيل').catch(() => {});
        await logAction(guild, 'حُذفت روم مؤقتة يتيمة فارغة أثناء الاستعادة', null, { owner_id: markedOwner, channel_id: channel.id }, 'لم يكن لها سجل محفوظ.');
        continue;
      }
      const owner = occupants.find((member) => member.id === markedOwner && !store.getRoomByOwner(guild.id, member.id))
        || occupants.find((member) => !member.user?.bot && !store.getRoomByOwner(guild.id, member.id));
      if (!owner) continue;
      const restored = store.addRoom(guild.id, channel.id, owner.id, { createdAt: channel.createdTimestamp || clock() });
      await logAction(guild, 'استُعيدت بيانات روم مؤقتة بعد انقطاع أثناء إنشائها', null, restored, `المالك المستعاد: <@${owner.id}>`);
    }
    return store.listRooms(guild.id).length;
  }
  async function cleanupGuild(guild, { deleteAll = false, reset = false, actorId = null } = {}) {
    let removed = 0;
    for (const room of store.listRooms(guild.id)) {
      const channel = await fetchChannel(guild, room.channel_id);
      if (!channel) { store.removeRoom(guild.id, room.channel_id); removed++; continue; }
      if (deleteAll || channel.members?.size === 0) {
        await deleteRoom(guild, room, deleteAll ? 'حذف إداري للرومات المؤقتة' : 'تنظيف روم فارغة', actorId);
        removed++;
      }
    }
    if (reset) store.resetGuild(guild.id);
    return removed;
  }
  async function requireRoomAdminOrOwner(interaction, room, member = null) {
    const actor = member || await resolveInteractionMember(interaction);
    if (!actor) throw expected('تعذر العثور على عضويتك في السيرفر.');
    if (!authorized(interaction.guild, actor, room, interaction.memberPermissions)) throw expected('يمكن لمالك الروم أو الإدارة المصرح لها التحكم فيها فقط.');
    return actor;
  }
  async function executeRoom(interaction, sub) {
    const { guild, options, user } = interaction;
    const actor = await resolveInteractionMember(interaction);
    if (!actor) throw expected('تعذر العثور على عضويتك في السيرفر.');
    const { room: initialRoom, channel } = await currentRoom(interaction, actor);
    await requireRoomAdminOrOwner(interaction, initialRoom, actor);
    const room = initialRoom;
    await requireBotPermissions(guild, [P.ManageChannels]);
    const member = options.getUser('member');
    if (sub === 'count') return `عدد الموجودين في <#${channel.id}>: **${channel.members?.size ?? 0}**.`;
    if (sub === 'panel') return renderPanel(store.getConfig(guild.id), room, channel);
    if (sub === 'rename') {
      const name = options.getString('name', true).trim();
      if (!name) throw expected('اسم الروم لا يمكن أن يكون فارغًا.');
      await channel.setName(name.slice(0, 100), 'تغيير اسم روم مؤقتة');
      await logAction(guild, 'تغير اسم روم مؤقتة', user.id, room, `الاسم: ${name.slice(0, 100)}`);
      return `تم تغيير اسم الروم إلى **${name.slice(0, 100)}**.`;
    }
    if (sub === 'limit') {
      const limit = options.getInteger('members', true);
      await channel.setUserLimit(limit, 'تغيير حد أعضاء روم مؤقتة');
      await logAction(guild, 'تغير حد أعضاء روم مؤقتة', user.id, room, limit ? `الحد: ${limit}` : 'بدون حد');
      return limit ? `تم تحديد الحد الأقصى إلى ${limit} عضوًا.` : 'أُلغي حد الأعضاء.';
    }
    if (sub === 'visibility') {
      const isPrivate = options.getString('mode', true) === 'private';
      const updated = store.setRoomFlags(guild.id, channel.id, { isPrivate });
      await configureEveryone(channel, updated);
      await logAction(guild, isPrivate ? 'جُعلت روم مؤقتة خاصة' : 'جُعلت روم مؤقتة عامة', user.id, updated);
      return isPrivate ? 'أصبحت الروم خاصة؛ الأعضاء المسموح لهم والمالك ما زالوا قادرين على الدخول.' : 'أصبحت الروم عامة.';
    }
    if (sub === 'lock') {
      const locked = options.getString('mode', true) === 'lock';
      const updated = store.setRoomFlags(guild.id, channel.id, { locked });
      await configureEveryone(channel, updated);
      await logAction(guild, locked ? 'قُفلت روم مؤقتة' : 'فُتحت روم مؤقتة', user.id, updated);
      return locked ? 'تم قفل الروم أمام الأعضاء الجدد.' : 'تم فتح الروم حسب إعداد العامة/الخاصة.';
    }
    if (['allow', 'deny'].includes(sub)) {
      const target = await guild.members.fetch(member.id).catch(() => null);
      if (!target) throw expected('العضو يجب أن يكون موجودًا في السيرفر.');
      if (target.id === room.owner_id) throw expected('المالك لديه وصول تلقائي.');
      if (sub === 'allow') {
        await channel.permissionOverwrites.edit(target.id, { ViewChannel: true, Connect: true });
      } else {
        await channel.permissionOverwrites.edit(target.id, { ViewChannel: false, Connect: false });
        if (target.voice?.channelId === channel.id) await target.voice.setChannel(null, 'منع عضو من روم مؤقتة');
      }
      await logAction(guild, sub === 'allow' ? 'سُمح لعضو بدخول روم مؤقتة' : 'مُنع عضو من دخول روم مؤقتة', user.id, room, `<@${target.id}>`);
      return sub === 'allow' ? `سُمح لـ <@${target.id}> بدخول الروم.` : `مُنع <@${target.id}> من دخول الروم.`;
    }
    if (sub === 'transfer') {
      const target = await guild.members.fetch(member.id).catch(() => null);
      if (!target || target.user.bot) throw expected('اختر عضوًا بشريًا موجودًا في السيرفر.');
      if (target.voice?.channelId !== channel.id) throw expected('يجب أن يكون العضو داخل الروم لنقل الملكية إليه.');
      const updated = await transferOwner(guild, channel, room, target, user.id);
      return `أصبحت ملكية الروم الآن لـ <@${updated.owner_id}>.`;
    }
    if (sub === 'mute' || sub === 'unmute' || sub === 'kick') {
      const target = await guild.members.fetch(member.id).catch(() => null);
      if (!target || (sub !== 'unmute' && target.voice?.channelId !== channel.id)) throw expected('العضو المحدد ليس داخل هذه الروم.');
      const permission = sub === 'kick' ? P.MoveMembers : P.ManageChannels;
      await requireBotPermissions(guild, [permission]);
      const bot = guild.members.me || await guild.members.fetchMe();
      if (target.id === guild.ownerId || bot.roles.highest.comparePositionTo(target.roles.highest) <= 0) {
        throw expected('رتبة البوت يجب أن تكون أعلى من رتبة العضو المستهدف، ولا يمكن تنفيذ الإجراء على مالك السيرفر.');
      }
      if (sub === 'mute' || sub === 'unmute') {
        await channel.permissionOverwrites.edit(target.id, { Speak: sub === 'mute' ? false : null }, `تعديل كتم العضو بواسطة ${user.tag || user.id}`);
        await logAction(guild, sub === 'mute' ? 'كُتم عضو في روم مؤقتة' : 'أُلغي كتم عضو في روم مؤقتة', user.id, room, `<@${target.id}>`);
        return sub === 'mute' ? `تم منع <@${target.id}> من التحدث في هذه الروم.` : `أُلغي كتم <@${target.id}> في هذه الروم.`;
      }
      await target.voice.setChannel(null, `إخراج بواسطة ${user.tag || user.id} من روم مؤقتة`);
      await logAction(guild, 'أُخرج عضو من روم مؤقتة', user.id, room, `<@${target.id}>`);
      return `تم إخراج <@${target.id}> من الروم.`;
    }
    if (sub === 'bitrate') {
      const kbps = options.getInteger('kbps', true);
      const maximum = Number(guild.maximumBitrate) || 96000;
      if (kbps * 1000 > maximum) throw expected(`حد السيرفر الحالي ${Math.floor(maximum / 1000)} kbps.`);
      await channel.setBitrate(kbps * 1000, 'تغيير معدل نقل روم مؤقتة');
      await logAction(guild, 'تغير معدل نقل روم مؤقتة', user.id, room, `${kbps} kbps`);
      return `تم ضبط معدل النقل إلى ${kbps} kbps.`;
    }
    throw expected('إجراء غير معروف.');
  }
  async function setupCommand(interaction, sub) {
    const { guild, options } = interaction;
    requireOwner(interaction);
    const config = store.ensureConfig(guild.id);
    if (sub === 'trigger') {
      const channel = options.getChannel('channel', true);
      config.triggerChannelId = channel.id;
      store.saveConfig(guild.id, config);
      await logAction(guild, 'تُحدد روم إنشاء الرومات المؤقتة', interaction.user.id, null, `<#${channel.id}>`);
      return `روم إنشاء الرومات المؤقتة: <#${channel.id}>.`;
    }
    if (sub === 'category') {
      const mode = options.getString('mode', true);
      if (mode === 'existing') {
        const category = options.getChannel('category');
        if (!category || category.type !== ChannelType.GuildCategory) throw expected('اختر Category موجودة عند استخدام وضع Category موجودة.');
        config.categoryId = category.id; config.autoCategory = false;
      } else {
        await requireBotPermissions(guild, [P.ManageChannels]);
        if (!config.autoCategory) config.categoryId = null;
        config.autoCategory = true;
        const category = await ensureCategory(guild, config);
        config.categoryId = category.id; config.autoCategory = true;
      }
      store.saveConfig(guild.id, config);
      await logAction(guild, 'تغيرت Category الرومات المؤقتة', interaction.user.id, null, `<#${config.categoryId}>`);
      return `تم ضبط Category الرومات المؤقتة: <#${config.categoryId}>.`;
    }
    if (sub === 'default-name') {
      config.defaultName = options.getString('name', true).trim();
      store.saveConfig(guild.id, config);
      await logAction(guild, 'تغير الاسم الافتراضي للرومات المؤقتة', interaction.user.id, null, config.defaultName);
      return `الاسم الافتراضي الجديد: **${config.defaultName}**.`;
    }
    if (sub === 'customize') {
      config.panelMessage = options.getString('message', true);
      const labels = { lock: 'lock-label', visibility: 'visibility-label', count: 'count-label', rename: 'rename-label' };
      for (const [key, option] of Object.entries(labels)) {
        const value = options.getString(option);
        if (value) config.buttonLabels[key] = value;
      }
      store.saveConfig(guild.id, config);
      await logAction(guild, 'تُخصصت لوحة الرومات المؤقتة', interaction.user.id, null, 'تم تحديث الرسالة أو تسميات الأزرار.');
      return 'تم حفظ رسالة لوحة التحكم وتسميات أزرارها.';
    }
    if (sub === 'staff-role') {
      const role = options.getRole('role', true);
      if (role.id === guild.id) throw expected('لا يمكن إضافة @everyone إلى رتب الإدارة المصرح لها.');
      const action = options.getString('action', true);
      config.staffRoles = action === 'add' ? [...new Set([...config.staffRoles, role.id])] : config.staffRoles.filter((id) => id !== role.id);
      store.saveConfig(guild.id, config);
      await logAction(guild, action === 'add' ? 'أُضيفت رتبة مسموح لها بإدارة الرومات المؤقتة' : 'أُزيلت رتبة إدارة الرومات المؤقتة', interaction.user.id, null, `<@&${role.id}>`);
      return action === 'add' ? `أُضيفت ${role} إلى الإدارة المصرح لها.` : `أُزيلت ${role} من الإدارة المصرح لها.`;
    }
    if (sub === 'enable') {
      if (!config.triggerChannelId) throw expected('حدد روم الإنشاء أولًا عبر `/voice setup trigger`.');
      if (!config.categoryId && !config.autoCategory) throw expected('حدد Category أو اختر الإنشاء التلقائي عبر `/voice setup category`.');
      await requireBotPermissions(guild);
      config.enabled = true; store.saveConfig(guild.id, config);
      await logAction(guild, 'شُغل نظام الرومات المؤقتة', interaction.user.id, null);
      return 'تم تشغيل النظام. ادخل روم الإنشاء لإنشاء رومك المؤقتة.';
    }
    if (sub === 'disable') {
      config.enabled = false; store.saveConfig(guild.id, config);
      await logAction(guild, 'أُوقف إنشاء الرومات المؤقتة', interaction.user.id, null);
      return 'توقف إنشاء رومات جديدة؛ الرومات النشطة ستظل موجودة حتى تفرغ أو تُحذف إداريًا.';
    }
    if (sub === 'status') {
      const rooms = store.listRooms(guild.id);
      return [`الحالة: ${config.enabled ? 'شغال' : 'متوقف'}`,
        `روم الإنشاء: ${config.triggerChannelId ? `<#${config.triggerChannelId}>` : 'غير محددة'}`,
        `Category: ${config.categoryId ? `<#${config.categoryId}>` : 'غير محددة'} — ${config.autoCategory ? 'إدارة تلقائية' : 'موجودة'}`,
        `الاسم الافتراضي: ${config.defaultName}`, `رتب الإدارة: ${config.staffRoles.map((id) => `<@&${id}>`).join(' ') || 'لا توجد'}`,
        `الرومات المسجلة: ${rooms.length}`, `الرسالة المخصصة: ${config.panelMessage}`].join('\n');
    }
    throw expected('إعداد غير معروف.');
  }
  async function systemCommand(interaction, sub) {
    const { guild } = interaction;
    const actor = await resolveInteractionMember(interaction);
    if (!actor) throw expected('تعذر العثور على عضويتك في السيرفر.');
    if (sub === 'list') {
      if (!authorized(guild, actor, { owner_id: '' }, interaction.memberPermissions)) throw expected('عرض الرومات متاح لمالك السيرفر أو الإدارة المصرح لها فقط.');
      const rooms = store.listRooms(guild.id);
      const details = [];
      for (const room of rooms.slice(0, 25)) {
        const channel = await fetchChannel(guild, room.channel_id);
        if (!channel) { store.removeRoom(guild.id, room.channel_id); continue; }
        details.push(`<#${room.channel_id}> — المالك <@${room.owner_id}> — ${channel.members?.size ?? 0} عضو — ${room.is_private ? 'خاصة' : 'عامة'}${room.locked ? ' · مقفلة' : ''}`);
      }
      return details.length ? details.join('\n') : 'لا توجد رومات مؤقتة مسجلة.';
    }
    if (sub === 'cleanup') {
      if (!authorized(guild, actor, { owner_id: '' }, interaction.memberPermissions)) throw expected('هذا الإجراء متاح لمالك السيرفر أو الإدارة المصرح لها فقط.');
      const removed = await cleanupGuild(guild);
      await logAction(guild, 'اكتمل تنظيف الرومات المؤقتة', interaction.user.id, null, `سجلات/رومات أزيلت: ${removed}`);
      return `اكتمل التنظيف؛ أزيلت ${removed} روم فارغة أو سجلًا قديمًا.`;
    }
    if (sub === 'delete-all') {
      if (!isAdmin(guild, actor, interaction.memberPermissions)) throw expected('حذف كل الرومات متاح لمالك السيرفر أو Administrator فقط.');
      const removed = await cleanupGuild(guild, { deleteAll: true, actorId: interaction.user.id });
      await logAction(guild, 'حُذفت جميع الرومات المؤقتة', interaction.user.id, null, `عدد المحذوف: ${removed}`);
      return `تم حذف ${removed} روم مؤقتة.`;
    }
    if (sub === 'reset') {
      requireOwner(interaction);
      const removed = await cleanupGuild(guild, { deleteAll: true, reset: true, actorId: interaction.user.id });
      await logAction(guild, 'أُعيد ضبط نظام الرومات المؤقتة', interaction.user.id, null, `رومات محذوفة: ${removed}`);
      return `حُذفت ${removed} روم مؤقتة وأُعيد ضبط إعدادات النظام. الأنظمة الأخرى لم تتأثر.`;
    }
    throw expected('إجراء إداري غير معروف.');
  }
  async function onButton(interaction) {
    const match = interaction.customId.match(/^voice:panel:(\d{17,20}):(lock|visibility|count|rename)$/);
    if (!match) return false;
    const [, channelId, action] = match;
    const room = store.getRoom(interaction.guildId, channelId);
    if (!room) { await interaction.reply({ content: 'هذه الروم لم تعد مسجلة.', flags: MessageFlags.Ephemeral }); return true; }
    try {
      await requireRoomAdminOrOwner(interaction, room);
      const channel = await fetchChannel(interaction.guild, channelId);
      if (!channel) { store.removeRoom(interaction.guildId, channelId); throw expected('الروم لم تعد موجودة.'); }
      if (action === 'rename') {
        const modal = new ModalBuilder().setCustomId(`voice:rename:${channelId}`).setTitle('تغيير اسم الروم');
        modal.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId('name').setLabel('الاسم الجديد').setStyle(TextInputStyle.Short).setMaxLength(100).setRequired(true).setValue(channel.name)));
        await interaction.showModal(modal);
        return true;
      }
      if (action === 'count') {
        await interaction.reply({ content: `عدد الموجودين في <#${channelId}>: **${channel.members?.size ?? 0}**.`, flags: MessageFlags.Ephemeral });
        return true;
      }
      await requireBotPermissions(interaction.guild, [P.ManageChannels]);
      let updated;
      if (action === 'lock') updated = store.setRoomFlags(interaction.guildId, channelId, { locked: !room.locked });
      else updated = store.setRoomFlags(interaction.guildId, channelId, { isPrivate: !room.is_private });
      await configureEveryone(channel, updated);
      await logAction(interaction.guild, action === 'lock' ? (updated.locked ? 'قُفلت روم مؤقتة' : 'فُتحت روم مؤقتة') : (updated.is_private ? 'جُعلت روم مؤقتة خاصة' : 'جُعلت روم مؤقتة عامة'), interaction.user.id, updated, 'لوحة التحكم');
      await interaction.update(renderPanel(store.getConfig(interaction.guildId), updated, channel));
    } catch (error) {
      if (!error.expected) console.error('[voice-rooms button]', error);
      const text = error.expected ? error.message : 'تعذر تنفيذ الإجراء؛ راجع سجل البوت.';
      if (interaction.deferred || interaction.replied) await interaction.followUp({ content: text, flags: MessageFlags.Ephemeral }).catch(() => {});
      else await interaction.reply({ content: text, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    return true;
  }
  async function onModal(interaction) {
    const match = interaction.customId.match(/^voice:rename:(\d{17,20})$/);
    if (!match) return false;
    try {
      const channelId = match[1];
      const room = store.getRoom(interaction.guildId, channelId);
      if (!room) throw expected('الروم لم تعد مسجلة.');
      await requireRoomAdminOrOwner(interaction, room);
      await requireBotPermissions(interaction.guild, [P.ManageChannels]);
      const channel = await fetchChannel(interaction.guild, channelId);
      if (!channel) throw expected('الروم لم تعد موجودة.');
      const name = interaction.fields.getTextInputValue('name').trim();
      if (!name) throw expected('اسم الروم لا يمكن أن يكون فارغًا.');
      await channel.setName(name.slice(0, 100), 'تغيير اسم روم مؤقتة من اللوحة');
      await logAction(interaction.guild, 'تغير اسم روم مؤقتة', interaction.user.id, room, name.slice(0, 100));
      await interaction.reply({ content: `تم تغيير اسم الروم إلى **${name.slice(0, 100)}**.`, flags: MessageFlags.Ephemeral });
    } catch (error) {
      if (!error.expected) console.error('[voice-rooms modal]', error);
      await interaction.reply({ content: error.expected ? error.message : 'تعذر تغيير الاسم؛ راجع سجل البوت.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    return true;
  }
  async function onInteraction(interaction) {
    if (interaction.isButton?.()) return onButton(interaction);
    if (interaction.isModalSubmit?.()) return onModal(interaction);
    if (!interaction.isChatInputCommand?.() || interaction.commandName !== command.name || !interaction.inGuild?.()) return false;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const group = interaction.options.getSubcommandGroup();
      const sub = interaction.options.getSubcommand();
      let result;
      if (group === 'setup') result = await setupCommand(interaction, sub);
      else if (group === 'room') result = await executeRoom(interaction, sub);
      else if (group === 'system') result = await systemCommand(interaction, sub);
      else throw expected('مجموعة أوامر غير معروفة.');
      if (typeof result === 'string') await interaction.editReply({ content: result.slice(0, 2000), allowedMentions: { parse: [] } });
      else await interaction.editReply(result);
    } catch (error) {
      if (!error.expected) console.error('[voice-rooms command]', error);
      await interaction.editReply({ content: error.expected ? `❌ ${error.message}` : '❌ تعذر تنفيذ الأمر؛ راجع سجل البوت.', allowedMentions: { parse: [] } }).catch(() => {});
    }
    return true;
  }
  return { onInteraction, processVoiceState, createRoom, recoverGuild, cleanupGuild, store, renderPanel };
}

function setupVoiceRooms(client, store = createStore()) {
  const logsStore = createLogsStore();
  const log = createLogger(logsStore);
  const handlers = createVoiceHandlers(store, { log });
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch((error) => console.warn('[voice-rooms]', error.message));
  const register = safe(async (guild) => {
    const current = await guild.commands.fetch();
    const existing = current.find((item) => item.name === command.name);
    if (existing) await guild.commands.edit(existing.id, command.toJSON());
    else await guild.commands.create(command.toJSON());
  });
  client.once(Events.ClientReady, (readyClient) => {
    readyClient.guilds.cache.forEach(register);
    readyClient.guilds.cache.forEach((guild) => safe(handlers.recoverGuild)(guild));
  });
  client.on(Events.GuildCreate, (guild) => { register(guild); safe(handlers.recoverGuild)(guild); });
  client.on(Events.InteractionCreate, safe(handlers.onInteraction));
  client.on(Events.VoiceStateUpdate, safe(handlers.processVoiceState));
  client.on(Events.ChannelDelete, (channel) => {
    if (channel.guild) store.removeRoom(channel.guild.id, channel.id);
  });
  return { ...handlers, close: () => { store.close(); logsStore.close(); } };
}

module.exports = { setupVoiceRooms, createVoiceHandlers, BOT_NEEDS };
