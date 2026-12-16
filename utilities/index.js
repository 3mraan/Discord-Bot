const {
  EmbedBuilder,
  Events,
  MessageFlags,
  PermissionFlagsBits: P,
  PermissionsBitField,
  Status,
  ChannelType,
} = require('discord.js');
const { command, adminCommand } = require('./commands');

const COLOR = 0xf6c9d8;
const MAX_TEXT = 3900;
const dateFormatter = new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', {
  dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC',
});
const GATEWAY_STATES = {
  Ready: 'متصل وجاهز', Connecting: 'جارٍ الاتصال', Reconnecting: 'يعيد الاتصال',
  Idle: 'خامل', Nearly: 'قارب إعادة الاتصال', Disconnected: 'غير متصل',
  WaitingForGuilds: 'ينتظر تحميل السيرفرات', Identifying: 'جارٍ التحقق من الهوية', Resuming: 'يستعيد الجلسة',
};
const PERMISSION_LABELS = {
  Administrator: 'مسؤول', ManageGuild: 'إدارة السيرفر', ManageChannels: 'إدارة القنوات',
  ManageRoles: 'إدارة الرتب', ManageMessages: 'إدارة الرسائل', ManageWebhooks: 'إدارة Webhooks',
  ViewAuditLog: 'عرض سجل التدقيق', KickMembers: 'طرد الأعضاء', BanMembers: 'حظر الأعضاء',
  ModerateMembers: 'إدارة الأعضاء', CreateInstantInvite: 'إنشاء دعوات', ViewChannel: 'عرض القنوات',
  SendMessages: 'إرسال الرسائل', SendMessagesInThreads: 'إرسال الرسائل في المواضيع',
  EmbedLinks: 'إرفاق روابط', AttachFiles: 'إرفاق ملفات', ReadMessageHistory: 'قراءة سجل الرسائل',
  AddReactions: 'إضافة تفاعلات', UseExternalEmojis: 'استخدام إيموجي خارجي',
  Connect: 'الاتصال صوتيًا', Speak: 'التحدث', Stream: 'البث', MuteMembers: 'كتم الأعضاء',
  DeafenMembers: 'إسكات الأعضاء', MoveMembers: 'نقل الأعضاء', UseVAD: 'اكتشاف النشاط الصوتي',
  ViewGuildInsights: 'عرض إحصائيات السيرفر', ManageEvents: 'إدارة الفعاليات',
  CreateEvents: 'إنشاء فعاليات', UseApplicationCommands: 'استخدام أوامر التطبيقات',
  ChangeNickname: 'تغيير الاسم المستعار', ManageNicknames: 'إدارة الأسماء المستعارة',
  MentionEveryone: 'منشن الجميع', UseExternalStickers: 'استخدام ملصقات خارجية',
  UseExternalSounds: 'استخدام أصوات خارجية', ManageThreads: 'إدارة المواضيع',
};
const CHANNEL_LABELS = {
  [ChannelType.GuildText]: 'نصية', [ChannelType.GuildVoice]: 'صوتية',
  [ChannelType.GuildCategory]: 'فئة', [ChannelType.GuildAnnouncement]: 'إعلانات',
  [ChannelType.AnnouncementThread]: 'موضوع إعلانات', [ChannelType.PublicThread]: 'موضوع عام',
  [ChannelType.PrivateThread]: 'موضوع خاص', [ChannelType.GuildStageVoice]: 'منصة صوتية',
  [ChannelType.GuildForum]: 'منتدى', [ChannelType.GuildMedia]: 'وسائط',
};

let cachedDiscordStatus = { fetchedAt: 0, value: null };

function embed(title, description) {
  const result = new EmbedBuilder().setColor(COLOR).setTitle(String(title).slice(0, 256)).setTimestamp();
  if (description) result.setDescription(String(description).slice(0, 4096));
  result.setFooter({ text: 'PMC • أدوات السيرفر' });
  return result;
}
function safeText(value, fallback = 'غير متاح') {
  if (value === null || value === undefined || value === '') return fallback;
  return String(value);
}
function formatDate(value) {
  if (!value) return 'غير متاح';
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? 'غير متاح' : `${dateFormatter.format(date)} UTC`;
}
function durationText(from, now = Date.now()) {
  if (!from) return 'غير متاح';
  const start = from instanceof Date ? from.getTime() : new Date(from).getTime();
  const elapsed = now - start;
  if (!Number.isFinite(start) || elapsed < 0) return 'غير متاح';
  const totalDays = Math.floor(elapsed / 86_400_000);
  const years = Math.floor(totalDays / 365.2425);
  const months = Math.floor((totalDays - years * 365.2425) / 30.436875);
  const days = Math.floor(totalDays - years * 365.2425 - months * 30.436875);
  const parts = [];
  if (years) parts.push(`${years} ${years === 1 ? 'سنة' : 'سنوات'}`);
  if (months) parts.push(`${months} ${months === 1 ? 'شهر' : 'أشهر'}`);
  if (days || !parts.length) parts.push(`${days} ${days === 1 ? 'يوم' : 'أيام'}`);
  return `${parts.join(' و ')} (إجمالي ${totalDays} يوم)`;
}
function avatarUrl(user) {
  try { return user?.displayAvatarURL?.({ extension: 'png', size: 4096, forceStatic: true }) || null; }
  catch { return null; }
}
function values(cache) {
  if (!cache) return [];
  if (typeof cache.values === 'function') return [...cache.values()];
  if (Array.isArray(cache)) return cache;
  return [];
}
function rolesOf(member, guild) {
  return values(member?.roles?.cache)
    .filter((role) => role && role.id !== guild?.id && !role.managed)
    .sort((a, b) => (b.position || 0) - (a.position || 0));
}
function addField(target, name, value, inline = false) {
  target.addFields({ name: String(name).slice(0, 256), value: String(value || 'غير متاح').slice(0, 1024), inline });
}
function namesList(items, render, total, label) {
  if (!items.length) return `لا توجد ${label}.`;
  let lines = items.map(render);
  let text = lines.join('\n');
  if (text.length > MAX_TEXT) {
    while (lines.length > 1 && lines.join('\n').length > MAX_TEXT - 80) lines.pop();
    text = `${lines.join('\n')}\n… وباقي العناصر مخفية بسبب حد Discord.`;
  }
  if (total > items.length) text += `\n… و${total - items.length} أخرى.`;
  return text.slice(0, 4096);
}
function getActorPermissions(interaction) {
  return interaction.memberPermissions || interaction.member?.permissions || null;
}
function canManage(interaction) {
  const permissions = getActorPermissions(interaction);
  return Boolean(permissions?.has?.(P.Administrator) || permissions?.has?.(P.ManageGuild));
}
function hasPermission(permissions, permission) {
  try { return Boolean(permissions?.has?.(permission)); } catch { return false; }
}
function localPermission(name) {
  return PERMISSION_LABELS[name] || name.replace(/([a-z])([A-Z])/g, '$1 $2');
}
function permissionLines(permissions) {
  let list = [];
  try {
    if (permissions?.toArray) list = permissions.toArray();
    else if (typeof permissions === 'bigint' || typeof permissions === 'number' || typeof permissions === 'string') {
      list = new PermissionsBitField(BigInt(permissions)).toArray();
    }
  } catch { /* قد تكون الصلاحيات غير محمّلة أو بصيغة غير متاحة */ }
  return list.map(localPermission);
}
function channelType(channel) {
  return CHANNEL_LABELS[channel?.type] || safeText(channel?.type, 'غير متاح');
}
function formatRoles(member, guild, limit = 20) {
  const roles = rolesOf(member, guild);
  if (!roles.length) return 'لا توجد رتب إضافية.';
  const listed = roles.slice(0, limit).map((role) => `<@&${role.id}>`).join('، ');
  return roles.length > limit ? `${listed}، و${roles.length - limit} أخرى` : listed;
}
function memberEmbed(member, user, guild, now, detailed = false) {
  const name = member?.displayName || user?.globalName || user?.username || 'عضو';
  const result = embed(detailed ? `تفاصيل العضو: ${name}` : `ملف العضو: ${name}`);
  const avatar = avatarUrl(user);
  if (avatar) result.setThumbnail(avatar);
  addField(result, 'الاسم', safeText(user?.tag || user?.username));
  addField(result, 'الاسم الظاهر', safeText(name));
  addField(result, 'معرّف الحساب', safeText(user?.id), true);
  addField(result, 'تاريخ إنشاء الحساب', formatDate(user?.createdAt), true);
  if (member) {
    addField(result, 'تاريخ الانضمام', formatDate(member.joinedAt), true);
    addField(result, 'مدة العضوية', durationText(member.joinedAt, now));
    addField(result, 'الرتب', formatRoles(member, guild, detailed ? 30 : 20));
    if (detailed) {
      addField(result, 'أعلى رتبة', safeText(member.roles?.highest?.name));
      addField(result, 'حالة الحساب', user?.bot ? 'بوت' : 'عضو');
      addField(result, 'الروم الصوتية', member.voice?.channel ? `<#${member.voice.channel.id}>` : 'ليس في روم صوتية');
      addField(result, 'تعزيز السيرفر منذ', formatDate(member.premiumSince));
      const perms = permissionLines(member.permissions);
      addField(result, 'الصلاحيات العامة', perms.length ? perms.slice(0, 20).join('، ') : 'لا توجد صلاحيات محمّلة');
      if (perms.length > 20) addField(result, 'المزيد من الصلاحيات', `و${perms.length - 20} صلاحية أخرى`);
    }
  } else {
    addField(result, 'حالة العضوية', 'هذا الحساب غير موجود ضمن أعضاء السيرفر الحالي.');
  }
  if (avatarUrl(user)) addField(result, 'الصورة الشخصية', `[فتح الصورة الأصلية](${avatarUrl(user)})`);
  return result;
}
function serverEmbed(guild) {
  const result = embed(`معلومات السيرفر: ${guild.name}`);
  const icon = guild.iconURL?.({ extension: 'png', size: 4096, forceStatic: true });
  if (icon) result.setThumbnail(icon);
  addField(result, 'معرّف السيرفر', guild.id, true);
  addField(result, 'تاريخ الإنشاء', formatDate(guild.createdAt), true);
  addField(result, 'عدد الأعضاء', safeText(guild.memberCount), true);
  addField(result, 'عدد القنوات', safeText(guild.channels?.cache?.size), true);
  addField(result, 'عدد الرتب', safeText(guild.roles?.cache?.size), true);
  addField(result, 'عدد التعزيزات', safeText(guild.premiumSubscriptionCount));
  addField(result, 'مستوى التعزيز', safeText(guild.premiumTier));
  if (icon) addField(result, 'الأيقونة', `[فتح الأيقونة الأصلية](${icon})`);
  return result;
}
function roleEmbed(role, guild) {
  const result = embed(`معلومات الرتبة: ${role.name}`);
  if (role.color) result.setColor(role.color);
  addField(result, 'المعرّف', role.id, true);
  addField(result, 'اللون', role.hexColor || '#000000', true);
  addField(result, 'الترتيب', safeText(role.position), true);
  addField(result, 'الأعضاء', safeText(role.members?.size ?? values(guild.members?.cache).filter((m) => m.roles?.cache?.has?.(role.id)).length), true);
  addField(result, 'تاريخ الإنشاء', formatDate(role.createdAt), true);
  addField(result, 'تظهر منفصلة', role.hoist ? 'نعم' : 'لا', true);
  addField(result, 'يمكن منشنها', role.mentionable ? 'نعم' : 'لا', true);
  addField(result, 'رتبة مُدارة من تطبيق', role.managed ? 'نعم' : 'لا', true);
  const perms = permissionLines(role.permissions);
  addField(result, 'الصلاحيات', perms.length ? perms.slice(0, 35).join('، ') : 'لا توجد صلاحيات أو غير متاحة');
  return result;
}
function channelEmbed(channel) {
  const result = embed(`معلومات الروم: #${channel.name || 'بدون اسم'}`);
  addField(result, 'المعرّف', safeText(channel.id), true);
  addField(result, 'النوع', channelType(channel), true);
  addField(result, 'تاريخ الإنشاء', formatDate(channel.createdAt), true);
  addField(result, 'الفئة', channel.parent ? channel.parent.name : 'بدون فئة', true);
  if (channel.topic) addField(result, 'الوصف', channel.topic);
  if (Number.isFinite(channel.rateLimitPerUser) && channel.rateLimitPerUser > 0) addField(result, 'وضع الإبطاء', `${channel.rateLimitPerUser} ثانية`, true);
  if (typeof channel.nsfw === 'boolean') addField(result, 'محتوى مقيّد', channel.nsfw ? 'نعم' : 'لا', true);
  if ([ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)) {
    addField(result, 'الموجودون الآن', safeText(channel.members?.size ?? 0), true);
    if (channel.bitrate) addField(result, 'معدل الصوت', `${Math.round(channel.bitrate / 1000)} kbps`, true);
    if (channel.userLimit !== undefined) addField(result, 'حد الأعضاء', channel.userLimit || 'بلا حد', true);
  }
  return result;
}
async function fetchGuildMember(guild, user) {
  if (!user || !guild?.members) return null;
  const cached = guild.members.cache?.get?.(user.id);
  if (cached) return cached;
  try { return await guild.members.fetch(user.id); } catch { return null; }
}
async function fetchDiscordStatus(now = Date.now()) {
  if (cachedDiscordStatus.fetchedAt && now - cachedDiscordStatus.fetchedAt < 60_000) return cachedDiscordStatus.value;
  try {
    const response = await fetch('https://discordstatus.com/api/v2/status.json', { signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new Error(`Discord status HTTP ${response.status}`);
    const body = await response.json();
    const result = {
      description: body?.status?.description || null,
      indicator: body?.status?.indicator || null,
    };
    cachedDiscordStatus = { fetchedAt: now, value: result };
    return result;
  } catch {
    cachedDiscordStatus = { fetchedAt: now, value: null };
    return null;
  }
}
function serviceStatusLabel(indicator) {
  return ({ none: 'كل الأنظمة تعمل', minor: 'توجد مشكلات طفيفة', major: 'توجد مشكلات كبيرة', critical: 'انقطاع حرج' })[indicator] || 'غير متاح';
}
function makeHandlers({ clock = () => Date.now(), fetchStatus = fetchDiscordStatus } = {}) {
  async function runPublic(interaction, subcommand) {
    const guild = interaction.guild;
    const now = clock();
    const selectedUser = interaction.options.getUser('العضو') || interaction.user;
    switch (subcommand) {
      case 'عضو': {
        const member = await fetchGuildMember(guild, selectedUser);
        return { embeds: [memberEmbed(member, selectedUser, guild, now)] };
      }
      case 'صورة_العضو': {
        const url = avatarUrl(selectedUser);
        const result = embed(`الصورة الشخصية: ${selectedUser.tag || selectedUser.username || selectedUser.id}`, url ? `[فتح الصورة بالحجم الكامل](${url})` : 'الصورة غير متاحة.');
        if (url) result.setImage(url);
        return { embeds: [result] };
      }
      case 'غلاف_العضو': {
        let user = selectedUser;
        try { user = await interaction.client.users.fetch(selectedUser.id, { force: true }); } catch { /* نستخدم بيانات العضو المتاحة */ }
        const banner = user?.bannerURL?.({ extension: 'png', size: 4096 });
        const result = embed(`غلاف الحساب: ${user.tag || user.username || user.id}`, banner ? `[فتح الغلاف الأصلي](${banner})` : 'لا يوجد غلاف متاح لهذا الحساب.');
        if (banner) result.setImage(banner);
        return { embeds: [result] };
      }
      case 'معرف_العضو':
        return { embeds: [embed('معرّف العضو', `**${selectedUser.tag || selectedUser.username || 'الحساب'}**\n\`${selectedUser.id}\``)] };
      case 'تاريخ_الحساب':
        return { embeds: [embed('تاريخ إنشاء الحساب', `**${selectedUser.tag || selectedUser.username || 'الحساب'}**\n${formatDate(selectedUser.createdAt)}\n\`${selectedUser.id}\``)] };
      case 'مدة_العضوية': {
        const member = await fetchGuildMember(guild, selectedUser);
        return { embeds: [embed('مدة العضوية', member?.joinedAt
          ? `**${member.displayName || selectedUser.username}** عضو منذ **${durationText(member.joinedAt, now)}**.\nتاريخ الانضمام: ${formatDate(member.joinedAt)}`
          : 'هذا الحساب ليس عضوًا في السيرفر أو أن تاريخ الانضمام غير متاح.')] };
      }
      case 'السيرفر':
        return { embeds: [serverEmbed(guild)] };
      case 'صورة_السيرفر': {
        const icon = guild.iconURL?.({ extension: 'png', size: 4096, forceStatic: true });
        const banner = guild.bannerURL?.({ extension: 'png', size: 4096 });
        const result = embed(`صور السيرفر: ${guild.name}`, [icon ? `[فتح الأيقونة الأصلية](${icon})` : 'لا توجد أيقونة متاحة.', banner ? `[فتح غلاف السيرفر الأصلي](${banner})` : 'لا يوجد غلاف متاح.'].join('\n'));
        if (icon) result.setThumbnail(icon);
        if (banner) result.setImage(banner);
        return { embeds: [result] };
      }
      case 'معرف_السيرفر':
        return { embeds: [embed('معرّف السيرفر', `**${guild.name}**\n\`${guild.id}\``)] };
      case 'دعوة': {
        const channel = interaction.channel;
        if (!channel?.createInvite) return { embeds: [embed('إنشاء دعوة', 'لا يمكن إنشاء دعوة من هذه الروم.')] };
        if (interaction.appPermissions && !hasPermission(interaction.appPermissions, P.CreateInstantInvite)) {
          return { embeds: [embed('إنشاء دعوة', 'يحتاج البوت صلاحية **إنشاء دعوة فورية** في الروم الحالية.')] };
        }
        try {
          const invite = await channel.createInvite({ maxAge: 0, maxUses: 0, unique: true, reason: 'طلب رابط دعوة عبر أمر معلومات' });
          return { embeds: [embed('رابط دعوة السيرفر', `[انضم إلى ${guild.name}](${invite.url})\n${invite.url}\nرابط دائم وغير محدود الاستخدام.`)] };
        } catch (error) {
          if (error?.code === 50013 || error?.code === 'Missing Permissions') return { embeds: [embed('إنشاء دعوة', 'لا يملك البوت صلاحية إنشاء دعوة في الروم الحالية.')] };
          throw error;
        }
      }
      case 'القنوات': {
        const channels = values(guild.channels?.cache).sort((a, b) => (a.position || 0) - (b.position || 0));
        const body = namesList(channels.slice(0, 80), (ch) => `• <#${ch.id}> — ${channelType(ch)}`, channels.length, 'قنوات');
        return { embeds: [embed(`قنوات السيرفر (${channels.length})`, body)] };
      }
      case 'الرتب': {
        const roles = values(guild.roles?.cache).filter((role) => role.id !== guild.id).sort((a, b) => (b.position || 0) - (a.position || 0));
        const body = namesList(roles.slice(0, 80), (role) => `• <@&${role.id}> — ${role.members?.size ?? 0} عضو`, roles.length, 'رتب');
        return { embeds: [embed(`رتب السيرفر (${roles.length})`, body)] };
      }
      case 'الرتبة':
        return { embeds: [roleEmbed(interaction.options.getRole('الرتبة'), guild)] };
      case 'الروم':
        return { embeds: [channelEmbed(interaction.options.getChannel('الروم'))] };
      case 'البوت': {
        const bot = interaction.client.user;
        const result = embed(`معلومات البوت: ${bot?.tag || bot?.username || 'البوت'}`);
        const botAvatar = avatarUrl(bot);
        if (botAvatar) result.setThumbnail(botAvatar);
        addField(result, 'المعرّف', safeText(bot?.id), true);
        addField(result, 'تاريخ إنشاء الحساب', formatDate(bot?.createdAt), true);
        addField(result, 'مدة التشغيل', interaction.client.uptime == null ? 'غير متاح' : durationText(now - interaction.client.uptime, now));
        addField(result, 'عدد السيرفرات', safeText(interaction.client.guilds?.cache?.size));
        addField(result, 'حالة الجاهزية', interaction.client.isReady?.() ? 'جاهز' : 'غير جاهز');
        return { embeds: [result] };
      }
      case 'الاتصال': {
        const status = await fetchStatus(now);
        const wsState = Status[interaction.client.ws?.status];
        const result = embed('حالة Discord والاتصال');
        addField(result, 'حالة خدمات Discord', status ? `${serviceStatusLabel(status.indicator)}${status.description ? ` — ${status.description}` : ''}` : 'تعذر جلب صفحة الحالة الآن.');
        addField(result, 'اتصال البوت بالبوابة', GATEWAY_STATES[wsState] || (interaction.client.isReady?.() ? 'متصل وجاهز' : 'غير متاح'), true);
        const ping = interaction.client.ws?.ping;
        addField(result, 'زمن استجابة البوابة', Number.isFinite(ping) && ping >= 0 ? `${Math.round(ping)} ms` : 'غير متاح', true);
        addField(result, 'البوت جاهز', interaction.client.isReady?.() ? 'نعم' : 'لا', true);
        return { embeds: [result] };
      }
      default:
        return { embeds: [embed('الأمر غير معروف', 'اختر أحد الأوامر المتاحة من قائمة Discord.')] };
    }
  }

  async function runAdmin(interaction, subcommand) {
    const guild = interaction.guild;
    switch (subcommand) {
      case 'عضو': {
        const user = interaction.options.getUser('العضو');
        const member = await fetchGuildMember(guild, user);
        return { embeds: [memberEmbed(member, user, guild, clock(), true)] };
      }
      case 'رتب_مشتركة': {
        const firstUser = interaction.options.getUser('العضو_الأول');
        const secondUser = interaction.options.getUser('العضو_الثاني');
        const first = await fetchGuildMember(guild, firstUser);
        const second = await fetchGuildMember(guild, secondUser);
        if (!first || !second) return { embeds: [embed('الرتب المشتركة', 'يجب أن يكون العضوان ضمن السيرفر حتى يمكن مقارنة رتبهم.')] };
        const secondIds = new Set(rolesOf(second, guild).map((role) => role.id));
        const shared = rolesOf(first, guild).filter((role) => secondIds.has(role.id));
        return { embeds: [embed('الرتب المشتركة', shared.length
          ? `${first.displayName} و${second.displayName} لديهما ${shared.length} رتبة مشتركة:\n${shared.map((role) => `• <@&${role.id}>`).join('\n')}`
          : 'لا توجد رتب مشتركة بين العضوين (باستثناء @everyone).')] };
      }
      case 'بحث_عضو': {
        const query = interaction.options.getString('الاسم').trim();
        let matches = [];
        try {
          if (guild.members.search) matches = values(await guild.members.search({ query, limit: 25 }));
        } catch { /* نكمل بالبحث في ذاكرة الأعضاء المتاحة */ }
        if (!matches.length) {
          const normalized = query.toLocaleLowerCase();
          matches = values(guild.members.cache).filter((member) => [member.displayName, member.user?.username, member.user?.globalName, member.id]
            .some((value) => String(value || '').toLocaleLowerCase().includes(normalized))).slice(0, 25);
        }
        const result = embed(`نتائج البحث عن: ${query}`);
        result.setDescription(matches.length
          ? matches.map((member) => `• ${member} — **${member.displayName || 'عضو'}** (@${member.user?.username || 'غير متاح'}) (\`${member.id}\`)`).join('\n').slice(0, 4096)
          : 'لم يُعثر على أعضاء مطابقين في نتائج Discord أو ذاكرة البوت.');
        return { embeds: [result] };
      }
      case 'أعضاء_الصوت': {
        const channel = interaction.options.getChannel('الروم');
        const members = values(channel.members);
        const body = members.length
          ? members.slice(0, 80).map((member) => `• ${member} — ${member.displayName || member.user?.username || 'عضو'}`).join('\n').slice(0, 3900)
          : 'لا يوجد أعضاء في هذه الروم الصوتية الآن.';
        return { embeds: [embed(`أعضاء ${channel.name} (${members.length})`, body)] };
      }
      case 'صلاحيات_عضو': {
        const user = interaction.options.getUser('العضو');
        const member = await fetchGuildMember(guild, user);
        if (!member) return { embeds: [embed('فحص صلاحيات عضو', 'العضو غير موجود في السيرفر أو تعذّر جلب بياناته.')] };
        const channel = interaction.options.getChannel('الروم');
        const permissions = channel?.permissionsFor?.(member) || member.permissions;
        const list = permissionLines(permissions);
        const result = embed(`صلاحيات العضو: ${member.displayName || user.username}`);
        addField(result, 'النطاق', channel ? `داخل <#${channel.id}>` : 'صلاحيات السيرفر العامة');
        addField(result, 'الصلاحيات', list.length ? list.slice(0, 45).join('، ') : 'تعذر تحميل الصلاحيات.');
        if (list.length > 45) addField(result, 'المزيد', `و${list.length - 45} صلاحية أخرى`);
        return { embeds: [result] };
      }
      case 'صلاحيات_رتبة': {
        const role = interaction.options.getRole('الرتبة');
        const channel = interaction.options.getChannel('الروم');
        const permissions = channel?.permissionsFor?.(role) || role.permissions;
        const list = permissionLines(permissions);
        const result = embed(`صلاحيات الرتبة: ${role.name}`);
        addField(result, 'النطاق', channel ? `داخل <#${channel.id}>` : 'صلاحيات السيرفر العامة');
        addField(result, 'الصلاحيات', list.length ? list.slice(0, 45).join('، ') : 'لا توجد صلاحيات أو تعذر تحميلها.');
        if (list.length > 45) addField(result, 'المزيد', `و${list.length - 45} صلاحية أخرى`);
        return { embeds: [result] };
      }
      case 'معلومات_روم':
        return { embeds: [channelEmbed(interaction.options.getChannel('الروم'))] };
      default:
        return { embeds: [embed('الأمر غير معروف', 'اختر أحد أوامر الإدارة المتاحة.')] };
    }
  }

  async function onInteraction(interaction) {
    if (!interaction.isChatInputCommand?.()) return false;
    const isAdminCommand = interaction.commandName === adminCommand.name;
    if (interaction.commandName !== command.name && !isAdminCommand) return false;
    if (!interaction.inGuild?.() || !interaction.guild) {
      const payload = { content: 'هذه الأوامر متاحة داخل السيرفر فقط.', flags: MessageFlags.Ephemeral };
      if (interaction.replied || interaction.deferred) await interaction.followUp(payload).catch(() => {});
      else await interaction.reply(payload).catch(() => {});
      return true;
    }
    if (isAdminCommand && !canManage(interaction)) {
      const payload = { content: 'هذا الأمر متاح لأصحاب صلاحية إدارة السيرفر أو Administrator فقط.', flags: MessageFlags.Ephemeral };
      if (interaction.replied || interaction.deferred) await interaction.followUp(payload).catch(() => {});
      else await interaction.reply(payload).catch(() => {});
      return true;
    }
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const subcommand = interaction.options.getSubcommand();
      const result = isAdminCommand ? await runAdmin(interaction, subcommand) : await runPublic(interaction, subcommand);
      await interaction.editReply({ ...result, allowedMentions: { parse: [] } });
    } catch (error) {
      console.warn('[utilities]', error?.message || 'تعذر تنفيذ الأمر');
      const response = { content: 'تعذر إكمال الطلب بسبب بيانات غير متاحة أو مشكلة مؤقتة. حاول مرة أخرى بعد قليل.', embeds: [], allowedMentions: { parse: [] } };
      if (interaction.deferred || interaction.replied) await interaction.editReply(response).catch(() => {});
      else await interaction.reply({ ...response, flags: MessageFlags.Ephemeral }).catch(() => {});
    }
    return true;
  }

  return { onInteraction, runPublic, runAdmin };
}

function setupUtilities(client) {
  const handlers = makeHandlers();
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch((error) => console.warn('[utilities]', error?.message || error));
  const registerOne = safe(async (guild, definition) => {
    const current = await guild.commands.fetch();
    const existing = current.find((item) => item.name === definition.name);
    if (existing) await guild.commands.edit(existing.id, definition.toJSON());
    else await guild.commands.create(definition.toJSON());
  });
  const register = (guild) => {
    registerOne(guild, command);
    registerOne(guild, adminCommand);
  };
  client.once(Events.ClientReady, (readyClient) => readyClient.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.InteractionCreate, safe(handlers.onInteraction));
  return handlers;
}

module.exports = {
  setupUtilities,
  makeHandlers,
  durationText,
  formatDate,
  memberEmbed,
  serverEmbed,
  roleEmbed,
  channelEmbed,
  fetchDiscordStatus,
  resetDiscordStatusCache: () => { cachedDiscordStatus = { fetchedAt: 0, value: null }; },
};
