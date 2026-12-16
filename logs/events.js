const { AuditLogEvent: A, PermissionsBitField } = require('discord.js');

const user = (id, tag) => (id ? `<@${id}>${tag ? ` (${tag})` : ''}\n\`${id}\`` : 'غير معروف');
const who = (u) => user(u?.id, u?.tag ?? u?.username);
const by = (entry) => [['المنفذ', entry ? user(entry.executorId) : 'غير معروف', true], ['السبب', entry?.reason]];
const thing = (x) => `${x.name}\n\`${x.id}\``;
const change = (a, b) => `${a ?? '—'} ← ${b ?? '—'}`.replace(/^(.*) ← (.*)$/s, 'قبل: $1\nبعد: $2');
const names = (bits) => new PermissionsBitField(bits).toArray().join(', ');
const diff = (before, after, keys) => keys.filter(([k]) => before[k] !== after[k])
  .map(([k, label]) => [label, change(before[k], after[k])]);

function permissionDiff(before, after) {
  const added = after & ~before;
  const removed = before & ~after;
  return [added ? `➕ ${names(added)}` : null, removed ? `➖ ${names(removed)}` : null].filter(Boolean).join('\n');
}

function overwriteDiff(before, after) {
  const a = before.permissionOverwrites?.cache ?? new Map();
  const b = after.permissionOverwrites?.cache ?? new Map();
  const lines = [];
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const x = a.get(id);
    const y = b.get(id);
    const [xa, xd] = [x?.allow.bitfield ?? 0n, x?.deny.bitfield ?? 0n];
    const [ya, yd] = [y?.allow.bitfield ?? 0n, y?.deny.bitfield ?? 0n];
    if (x && y && xa === ya && xd === yd) continue;
    const target = (y ?? x).type === 0 ? `<@&${id}>` : `<@${id}>`;
    lines.push([
      `${target} ${!x ? '(أضيف)' : !y ? '(اتشال)' : '(اتعدل)'}`,
      permissionDiff(xa, ya) && `السماح:\n${permissionDiff(xa, ya)}`,
      permissionDiff(xd, yd) && `المنع:\n${permissionDiff(xd, yd)}`,
    ].filter(Boolean).join('\n'));
  }
  return lines.join('\n\n');
}

function createEvents(store, log, audit) {
  const isLogChannel = (guildId, channelId) =>
    Object.values(store.get(guildId).types).some((t) => t.channelId === channelId);
  const active = (guild) => Boolean(guild) && store.get(guild.id).enabled;
  // رسائل البوت نفسه، أو رسالة قديمة مش معروف صاحبها في روم لوجات
  const ignore = (m) => !active(m.guild) || m.author?.id === m.client.user.id
    || (!m.author && isLogChannel(m.guild.id, m.channelId));
  const content = (m) => (m.partial || m.content === null ? 'غير متاح (رسالة قديمة)' : m.content);
  const files = (m) => [...(m.attachments?.values() ?? [])].map((f) => f.url).join('\n') || null;

  return {
    async messageDelete(m) {
      if (ignore(m)) return;
      const entry = m.author ? await audit.find(m.guild, [A.MessageDelete], m.author.id, m.channelId) : null;
      await log(m.guild, 'messages', '🗑️ رسالة اتحذفت', [
        ['الكاتب', who(m.author), true], ['الروم', `<#${m.channelId}>`, true],
        ['حذفها', entry ? user(entry.executorId) : 'صاحبها أو غير معروف', true],
        ['المحتوى', content(m)], ['المرفقات', files(m)], ['Message ID', `\`${m.id}\``],
      ]);
    },
    async messageDeleteBulk(messages, channel) {
      if (!active(channel.guild)) return;
      const entry = await audit.find(channel.guild, [A.MessageBulkDelete], channel.id);
      await log(channel.guild, 'messages', '🧹 حذف جماعي للرسائل', [
        ['الروم', `<#${channel.id}>`, true], ['العدد', messages.size, true], ...by(entry),
      ]);
    },
    async messageUpdate(before, after) {
      if (after.partial) after = await after.fetch().catch(() => null);
      if (!after || ignore(after) || !after.editedTimestamp) return;
      if (!before.partial && before.content === after.content) return; // معاينة رابط مش تعديل
      await log(after.guild, 'messages', '✏️ رسالة اتعدلت', [
        ['الكاتب', who(after.author), true], ['الروم', `<#${after.channelId}>`, true],
        ['الرابط', after.url, true], ['قبل', content(before)], ['بعد', after.content],
      ]);
    },

    async guildMemberAdd(m) {
      await log(m.guild, 'members', '📥 عضو دخل', [
        ['العضو', who(m.user), true], ['تاريخ إنشاء الحساب', `<t:${Math.floor(m.user.createdTimestamp / 1000)}:F>`, true],
        ['عدد الأعضاء', m.guild.memberCount, true],
      ]);
    },
    async guildMemberRemove(m) {
      if (!active(m.guild)) return;
      const kick = await audit.find(m.guild, [A.MemberKick], m.id);
      await log(m.guild, 'members', '📤 عضو خرج', [
        ['العضو', who(m.user), true], ['عدد الأعضاء', m.guild.memberCount, true],
        ['رتبه', m.partial ? null : [...m.roles.cache.keys()].filter((id) => id !== m.guild.id).map((id) => `<@&${id}>`).join(' ') || '—'],
      ]);
      if (kick) await log(m.guild, 'moderation', '👢 طرد عضو', [['العضو', who(m.user), true], ...by(kick)]);
    },
    async guildBanAdd(ban) {
      if (!active(ban.guild)) return;
      const entry = await audit.find(ban.guild, [A.MemberBanAdd], ban.user.id);
      await log(ban.guild, 'moderation', '🔨 حظر عضو', [['العضو', who(ban.user), true], ...by(entry)]);
    },
    async guildBanRemove(ban) {
      if (!active(ban.guild)) return;
      const entry = await audit.find(ban.guild, [A.MemberBanRemove], ban.user.id);
      await log(ban.guild, 'moderation', '🕊️ فك حظر', [['العضو', who(ban.user), true], ...by(entry)]);
    },

    async guildMemberUpdate(before, after) {
      if (before.partial || !active(after.guild)) return;
      const { guild } = after;
      const added = [...after.roles.cache.keys()].filter((id) => !before.roles.cache.has(id));
      const removed = [...before.roles.cache.keys()].filter((id) => !after.roles.cache.has(id));
      const nick = before.nickname !== after.nickname;
      const avatar = before.avatar !== after.avatar;
      const timeout = before.communicationDisabledUntilTimestamp !== after.communicationDisabledUntilTimestamp;
      if (!added.length && !removed.length && !nick && !avatar && !timeout) return;
      const entry = await audit.find(guild, [A.MemberRoleUpdate, A.MemberUpdate], after.id);
      const member = ['العضو', who(after.user), true];
      if (added.length || removed.length) {
        await log(guild, 'permissions', '🔐 رتب عضو اتغيرت', [member, ...by(entry),
          ['اتضافت', added.length ? added.map((id) => `<@&${id}>`).join(' ') : null],
          ['اتشالت', removed.length ? removed.map((id) => `<@&${id}>`).join(' ') : null]]);
      }
      if (nick) await log(guild, 'profiles', '🪪 تغيير الاسم في السيرفر', [member, ...by(entry), ['الاسم', change(before.nickname, after.nickname)]]);
      if (avatar) await log(guild, 'profiles', '🖼️ تغيير صورة السيرفر', [member], { thumbnail: { url: after.displayAvatarURL() } });
      if (timeout) {
        const until = after.communicationDisabledUntilTimestamp;
        await log(guild, 'moderation', until ? '🔇 إسكات مؤقت (Timeout)' : '🔊 فك الإسكات', [member, ...by(entry),
          ['لحد', until ? `<t:${Math.floor(until / 1000)}:F>` : null]]);
      }
    },
    async userUpdate(before, after) {
      if (before.partial) return;
      const changes = diff(before, after, [['username', 'اليوزر'], ['globalName', 'الاسم الظاهر']]);
      const avatar = before.avatar !== after.avatar;
      if (!changes.length && !avatar) return;
      for (const guild of after.client.guilds.cache.values()) {
        if (!guild.members.cache.has(after.id)) continue;
        await log(guild, 'profiles', avatar ? '🖼️ تغيير الملف الشخصي' : '🪪 تغيير الاسم',
          [['العضو', who(after), true], ...changes, ['الصورة', avatar ? 'اتغيرت' : null]],
          avatar ? { thumbnail: { url: after.displayAvatarURL() } } : {});
      }
    },

    async roleCreate(role) {
      if (!active(role.guild)) return;
      const entry = await audit.find(role.guild, [A.RoleCreate], role.id);
      await log(role.guild, 'roles', '➕ رتبة جديدة', [['الرتبة', thing(role), true], ...by(entry)]);
    },
    async roleDelete(role) {
      if (!active(role.guild)) return;
      const entry = await audit.find(role.guild, [A.RoleDelete], role.id);
      await log(role.guild, 'roles', '➖ رتبة اتحذفت', [['الرتبة', thing(role), true], ...by(entry)]);
    },
    async roleUpdate(before, after) {
      if (!active(after.guild)) return;
      const changes = diff(before, after, [['name', 'الاسم'], ['hexColor', 'اللون'], ['hoist', 'ظاهرة منفصلة'], ['mentionable', 'قابلة للمنشن']]);
      const perms = permissionDiff(before.permissions.bitfield, after.permissions.bitfield);
      if (!changes.length && !perms) return;
      const entry = await audit.find(after.guild, [A.RoleUpdate], after.id);
      const head = [['الرتبة', thing(after), true], ...by(entry)];
      if (changes.length) await log(after.guild, 'roles', '✏️ رتبة اتعدلت', [...head, ...changes]);
      if (perms) await log(after.guild, 'permissions', '🔐 صلاحيات رتبة اتغيرت', [...head, ['التغيير', perms]]);
    },

    async channelCreate(channel) {
      if (!active(channel.guild)) return;
      const entry = await audit.find(channel.guild, [A.ChannelCreate], channel.id);
      await log(channel.guild, 'channels', '➕ روم جديد', [['الروم', thing(channel), true], ...by(entry)]);
    },
    async channelDelete(channel) {
      if (!active(channel.guild)) return;
      const lost = isLogChannel(channel.guild.id, channel.id);
      const entry = await audit.find(channel.guild, [A.ChannelDelete], channel.id);
      const fields = [['الروم', thing(channel), true], ...by(entry)];
      await log(channel.guild, 'channels', '➖ روم اتحذف', fields);
      if (lost) await log(channel.guild, 'server', '⚠️ روم لوجات اتحذف، استخدم /logs repair', fields);
    },
    async channelUpdate(before, after) {
      if (!active(after.guild)) return;
      const changes = diff(before, after, [['name', 'الاسم'], ['topic', 'الوصف'], ['parentId', 'الكاتيجوري'],
        ['nsfw', 'NSFW'], ['rateLimitPerUser', 'السلومود'], ['bitrate', 'الجودة'], ['userLimit', 'حد الأعضاء']]);
      const perms = overwriteDiff(before, after);
      if (!changes.length && !perms) return;
      const entry = await audit.find(after.guild, [A.ChannelUpdate, A.ChannelOverwriteCreate,
        A.ChannelOverwriteUpdate, A.ChannelOverwriteDelete], after.id);
      const head = [['الروم', thing(after), true], ...by(entry)];
      if (changes.length) await log(after.guild, 'channels', '✏️ روم اتعدل', [...head, ...changes]);
      if (perms) await log(after.guild, 'permissions', '🔐 صلاحيات روم اتغيرت', [...head, ['التغيير', perms]]);
    },

    async voiceStateUpdate(before, after) {
      if (before.channelId === after.channelId) return; // ميوت/ديفن مش دخول أو خروج
      const member = after.member ?? before.member;
      const title = !before.channelId ? '🔊 دخل روم صوتي' : !after.channelId ? '🔈 خرج من روم صوتي' : '🔀 اتنقل بين الرومات';
      await log(after.guild, 'voice', title, [['العضو', member ? who(member.user) : user(after.id), true],
        ['من', before.channelId ? `<#${before.channelId}>` : null, true],
        ['إلى', after.channelId ? `<#${after.channelId}>` : null, true]]);
    },

    async guildUpdate(before, after) {
      if (!active(after)) return;
      const changes = diff(before, after, [['name', 'الاسم'], ['icon', 'الأيقونة'], ['banner', 'البانر'],
        ['ownerId', 'المالك'], ['verificationLevel', 'مستوى التحقق'], ['afkChannelId', 'روم AFK'],
        ['systemChannelId', 'روم النظام'], ['vanityURLCode', 'رابط السيرفر المخصص'], ['mfaLevel', '2FA للإدارة'],
        ['explicitContentFilter', 'فلتر المحتوى']]);
      if (!changes.length) return;
      const entry = await audit.find(after, [A.GuildUpdate], after.id);
      await log(after, 'server', '⚙️ إعدادات السيرفر اتغيرت', [...by(entry), ...changes]);
    },
    async emojiCreate(e) {
      await log(e.guild, 'server', '😀 إيموجي جديد', [['الإيموجي', thing(e)]]);
    },
    async emojiDelete(e) {
      await log(e.guild, 'server', '🗑️ إيموجي اتحذف', [['الإيموجي', thing(e)]]);
    },
  };
}

module.exports = { createEvents, permissionDiff, overwriteDiff };
