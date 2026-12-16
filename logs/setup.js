const { ChannelType, OverwriteType, PermissionFlagsBits: P } = require('discord.js');
const { TYPES } = require('./types');

const CATEGORY = '📁 سجلات السيرفر';
const BOT_NEEDS = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory];
const running = new Set();

function overwrites(guild, config) {
  const view = [P.ViewChannel, P.ReadMessageHistory];
  return [
    { id: guild.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
    { id: guild.members.me.id, type: OverwriteType.Member, allow: BOT_NEEDS },
    ...config.roles.filter((id) => guild.roles.cache.has(id))
      .map((id) => ({ id, type: OverwriteType.Role, allow: view, deny: [P.SendMessages] })),
    ...config.users.map((id) => ({ id, type: OverwriteType.Member, allow: view, deny: [P.SendMessages] })),
  ];
}

const fetchChannel = (guild, id) => (id ? guild.channels.fetch(id).catch(() => null) : null);
const isPublic = (guild, channel) =>
  Boolean(channel.permissionsFor(guild.roles.cache.get(guild.id))?.has(P.ViewChannel));

// ينشئ الناقص ويظبط صلاحيات الرومات اللي البوت عملها. آمن لو اتنفذ أكتر من مرة
async function build(guild, store) {
  if (!guild.members.me.permissions.has([P.ManageChannels, P.ManageRoles, ...BOT_NEEDS])) {
    throw Object.assign(new Error('البوت محتاج Manage Channels و Manage Roles و View Channel و Send Messages و Embed Links و Read Message History'), { expected: true });
  }
  if (running.has(guild.id)) throw Object.assign(new Error('الإعداد شغال بالفعل، استنى'), { expected: true });
  running.add(guild.id);
  try {
    const config = store.get(guild.id);
    const perms = overwrites(guild, config);
    const report = { created: 0, fixed: 0 };

    let category = await fetchChannel(guild, config.categoryId);
    if (!category) {
      category = await guild.channels.create({ name: CATEGORY, type: ChannelType.GuildCategory, permissionOverwrites: perms });
      report.created++;
    } else await category.permissionOverwrites.set(perms);
    config.categoryId = category.id;
    store.save(guild.id, config);

    for (const [type, info] of Object.entries(TYPES)) {
      const entry = config.types[type] ?? { enabled: true, managed: true, channelId: null };
      let channel = await fetchChannel(guild, entry.channelId);
      if (!channel) {
        channel = await guild.channels.create({
          name: info.channel, type: ChannelType.GuildText, parent: category.id, permissionOverwrites: perms,
        });
        Object.assign(entry, { channelId: channel.id, managed: true });
        report.created++;
      } else if (entry.managed) {
        await channel.permissionOverwrites.set(perms);
        report.fixed++;
      }
      config.types[type] = entry;
      store.save(guild.id, config); // نحفظ أول بأول عشان لو فشل في النص ما يتكررش
    }
    return report;
  } finally {
    running.delete(guild.id);
  }
}

module.exports = { build, overwrites, fetchChannel, isPublic, BOT_NEEDS };
