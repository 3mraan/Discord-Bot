const { AttachmentBuilder, Events, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { createStore, DEFAULT_MESSAGE } = require('./store');
const { createLeaveCard } = require('./card');
const { command } = require('./commands');

const NEEDED = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles];

const escapeMarkdown = (s) => s.replace(/([\\*_~`|>\[\]()#-])/g, '\\$1');

function formatMessage(template, member) {
  const values = {
    user: `<@${member.id}>`,
    username: escapeMarkdown(member.displayName),
    server: member.guild.name,
    count: String(member.guild.memberCount),
  };
  return (template || DEFAULT_MESSAGE)
    .replace(/\\n/g, '\n')
    .replace(/\{(user|username|server|count)\}/g, (_, key) => values[key])
    .slice(0, 2000);
}

async function buildPayload(member, template) {
  const url = member.displayAvatarURL({ extension: 'png', size: 1024, forceStatic: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`فشل تحميل صورة العضو: ${res.status}`);
  const card = await createLeaveCard({
    avatar: Buffer.from(await res.arrayBuffer()),
    name: member.displayName,
    memberCount: member.guild.memberCount,
  });
  return {
    content: formatMessage(template, member),
    files: [new AttachmentBuilder(card, { name: 'leave.jpg' })],
    // يمنع @everyone ومنشن الرتب من رسالة الأدمن
    allowedMentions: { parse: [], users: [member.id] },
  };
}

const canSend = (channel, guild) => Boolean(channel?.permissionsFor(guild.members.me)?.has(NEEDED));

async function getChannel(guild, channelId) {
  if (!channelId) return null;
  const channel = await guild.channels.fetch(channelId).catch(() => null);
  return canSend(channel, guild) ? channel : null;
}

function createHandlers(store) {
  async function onMemberRemove(member) {
    if (member.id === member.client.user.id) return;
    const settings = store.get(member.guild.id);
    if (!settings.enabled) return;
    const channel = await getChannel(member.guild, settings.channelId);
    if (!channel) {
      console.warn(`[leave] الروم غير متاح في ${member.guild.id}`);
      return;
    }
    await channel.send(await buildPayload(member, settings.message));
  }

  async function onInteraction(interaction) {
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'leave') return;
    const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    if (!interaction.inGuild() || !interaction.memberPermissions.has(PermissionFlagsBits.ManageGuild)) {
      return reply('❌ محتاج صلاحية Manage Server.');
    }
    const { guild, guildId } = interaction;
    const settings = store.get(guildId);

    switch (interaction.options.getSubcommand()) {
      case 'setchannel': {
        const channel = interaction.options.getChannel('channel', true);
        if (!canSend(channel, guild)) return reply('❌ البوت محتاج View Channel و Send Messages و Attach Files في الروم ده.');
        store.set(guildId, { channelId: channel.id });
        return reply(`✅ روم المغادرة: <#${channel.id}>`);
      }
      case 'enable':
        if (!settings.channelId) return reply('❌ حدد الروم الأول: `/leave setchannel`');
        store.set(guildId, { enabled: true });
        return reply('✅ نظام المغادرة اشتغل.');
      case 'disable':
        store.set(guildId, { enabled: false });
        return reply('⏸️ نظام المغادرة اتقفل.');
      case 'message': {
        const text = interaction.options.getString('text', true).trim();
        if (!text) return reply('❌ الرسالة فاضية.');
        store.set(guildId, { message: text.toLowerCase() === 'default' ? null : text });
        return reply('✅ الرسالة اتحفظت. جرب `/leave preview`');
      }
      case 'status':
        return reply([
          `الحالة: ${settings.enabled ? 'شغال ✅' : 'متوقف ⏸️'}`,
          `الروم: ${settings.channelId ? `<#${settings.channelId}>` : 'غير محدد'}`,
          `الرسالة: ${settings.message || DEFAULT_MESSAGE}`,
        ].join('\n').slice(0, 2000));
      case 'preview': {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const payload = await buildPayload(interaction.member, settings.message);
        return interaction.editReply({ ...payload, allowedMentions: { parse: [] } });
      }
      case 'test': {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const channel = await getChannel(guild, settings.channelId);
        if (!channel) return interaction.editReply('❌ الروم غير محدد أو البوت ملوش صلاحية فيه.');
        await channel.send(await buildPayload(interaction.member, settings.message));
        return interaction.editReply(`✅ اتبعتت التجربة في <#${channel.id}>`);
      }
      default:
        return reply('❌ أمر غير معروف.');
    }
  }

  return { onMemberRemove, onInteraction };
}

function setupLeaveSystem(client, store = createStore()) {
  const { onMemberRemove, onInteraction } = createHandlers(store);
  // create بيضيف أو يحدّث /leave بس، من غير ما يمسح أوامر تانية
  const register = (guild) => guild.commands.create(command.toJSON())
    .catch((err) => console.error(`[leave] فشل تسجيل الأمر في ${guild.id}:`, err));

  client.once(Events.ClientReady, () => client.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.GuildMemberRemove, (member) => {
    onMemberRemove(member).catch((err) => console.error('[leave] error:', err));
  });
  client.on(Events.InteractionCreate, (interaction) => {
    onInteraction(interaction).catch(async (err) => {
      console.error('[leave] command error:', err);
      const content = '❌ حصل خطأ، راجع الـ console.';
      if (interaction.deferred) await interaction.editReply(content).catch(() => {});
      else if (!interaction.replied) await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    });
  });
}

module.exports = { setupLeaveSystem, createHandlers, formatMessage };
