const {
  AttachmentBuilder, Events, MessageFlags, PermissionFlagsBits, ChannelType,
} = require('discord.js');
const { createWelcomeCard } = require('../welcome');
const { createStore, DEFAULT_MESSAGE } = require('./store');
const { createGallery } = require('./gallery');
const { getTemplate } = require('../welcome-templates/registry');

const P = PermissionFlagsBits;
const REQUIRED_PERMISSIONS = [P.ViewChannel, P.SendMessages, P.AttachFiles];
const EXPECTED = (message) => Object.assign(new Error(message), { expected: true });

function formatMessage(template, member) {
  const values = {
    user: member.displayName || member.user?.username || 'عضو جديد',
    mention: `<@${member.id}>`,
    server: member.guild.name,
    memberCount: String(member.guild.memberCount ?? 0),
  };
  return String(template || DEFAULT_MESSAGE).replace(/\\n/g, '\n')
    .replace(/\{(user|mention|server|memberCount)\}/g, (_, key) => values[key]).slice(0, 2000);
}

async function fetchAvatar(member) {
  const url = member.displayAvatarURL({ extension: 'png', size: 1024, forceStatic: true });
  const response = await fetch(url);
  if (!response.ok) throw new Error(`فشل تحميل صورة العضو: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

const memberName = (member) => member.displayName || member.user?.username || 'New Member';

async function buildPayload(member, template, templateId) {
  const card = await createWelcomeCard({ avatar: await fetchAvatar(member), name: memberName(member), templateId });
  return {
    content: formatMessage(template, member),
    files: [new AttachmentBuilder(card, { name: 'welcome.jpg' })],
    allowedMentions: { parse: [], users: [member.id] },
  };
}

async function fetchChannel(guild, channelId) {
  if (!channelId) return null;
  return guild.channels.cache?.get(channelId) || await guild.channels.fetch(channelId).catch(() => null);
}

async function validateChannel(guild, channel) {
  if (!channel?.isTextBased?.() || !channel.send || (channel.type !== undefined
    && ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type))) {
    throw EXPECTED('اختر رومًا نصية أو روم إعلانات صالحة.');
  }
  if ((channel.guildId && channel.guildId !== guild.id) || (channel.guild?.id && channel.guild.id !== guild.id)) {
    throw EXPECTED('يجب أن تكون الروم ضمن هذا السيرفر.');
  }
  const bot = guild.members.me || (guild.members.fetchMe ? await guild.members.fetchMe().catch(() => null) : null);
  if (!bot || !channel.permissionsFor?.(bot)?.has(REQUIRED_PERMISSIONS)) {
    throw EXPECTED('يحتاج البوت في روم الترحيب إلى View Channel وSend Messages وAttach Files.');
  }
  return channel;
}

function createWelcomeHandlers(client, store = createStore()) {
  const gallery = createGallery({ store, fetchAvatar, memberName });

  async function sendWelcome(member, { force = false } = {}) {
    const settings = store.get(member.guild.id);
    if (!force && !settings.enabled) return false;
    if (!settings.channelId) {
      console.warn(`[welcome] لم تُحدد روم ترحيب للسيرفر ${member.guild.id}`);
      return false;
    }
    const channel = await fetchChannel(member.guild, settings.channelId);
    if (!channel) {
      console.warn(`[welcome] روم الترحيب غير موجودة في السيرفر ${member.guild.id}`);
      return false;
    }
    try {
      await validateChannel(member.guild, channel);
      await channel.send(await buildPayload(member, settings.message, settings.templateId));
      return true;
    } catch (error) {
      console.warn(`[welcome:${member.guild.id}] تعذر إرسال الترحيب:`, error.message);
      return false;
    }
  }

  async function handleCommand(interaction) {
    if (!interaction.inGuild?.() || !interaction.guild) {
      return interaction.reply({ content: 'أوامر الترحيب متاحة داخل السيرفر فقط.', flags: MessageFlags.Ephemeral });
    }
    if (!interaction.memberPermissions?.has?.(P.ManageGuild)) {
      return interaction.reply({ content: '❌ يتطلب إعداد الترحيب صلاحية Manage Server.', flags: MessageFlags.Ephemeral });
    }

    const { guild, guildId, options } = interaction;
    const sub = options.getSubcommand();
    const settings = store.get(guildId);
    const reply = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

    try {
      if (sub === 'setchannel') {
        const channel = await validateChannel(guild, options.getChannel('channel', true));
        store.set(guildId, { channelId: channel.id });
        return reply(`✅ روم الترحيب: <#${channel.id}>`);
      }
      if (sub === 'enable') {
        if (!settings.channelId) throw EXPECTED('حدد روم الترحيب أولًا باستخدام `/welcome setchannel`.');
        const channel = await fetchChannel(guild, settings.channelId);
        if (!channel) throw EXPECTED('روم الترحيب المحفوظة غير موجودة؛ حدّد رومًا جديدة.');
        await validateChannel(guild, channel);
        store.set(guildId, { enabled: true });
        return reply('✅ تم تشغيل نظام الترحيب.');
      }
      if (sub === 'disable') {
        store.set(guildId, { enabled: false });
        return reply('⏸️ تم إيقاف نظام الترحيب.');
      }
      if (sub === 'message') {
        const text = options.getString('text', true).trim();
        if (!text) throw EXPECTED('اكتب نصًا غير فارغ؛ استخدم `default` لإرجاع الرسالة الافتراضية.');
        store.set(guildId, { message: text.toLowerCase() === 'default' ? null : text });
        return reply('✅ حُفظ نص الترحيب. استخدم `/welcome preview` لمعاينته.');
      }
      if (sub === 'settings') {
        return reply([
          `الحالة: ${settings.enabled ? 'مفعّل' : 'متوقف'}`,
          `الروم: ${settings.channelId ? `<#${settings.channelId}>` : 'غير محددة'}`,
          `النص: ${settings.message || DEFAULT_MESSAGE}`,
          `القالب: ${getTemplate(settings.templateId).nameAr} (\`${getTemplate(settings.templateId).id}\`)`,
          'المتغيرات: `{user}` الاسم، `{mention}` المنشن، `{server}` اسم السيرفر، `{memberCount}` عدد الأعضاء.',
        ].join('\n').slice(0, 1900));
      }
      if (sub === 'reset') {
        store.reset(guildId);
        return reply('✅ أُعيدت إعدادات الترحيب الافتراضية: النظام متوقف، ولا توجد روم أو رسالة مخصصة، والقالب هو الافتراضي.');
      }
      if (sub === 'templates') return await gallery.open(interaction);
      if (sub === 'preview') {
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const payload = await buildPayload(interaction.member, settings.message, settings.templateId);
        return interaction.editReply({ ...payload, allowedMentions: { parse: [] } });
      }
      if (sub === 'test') {
        if (!settings.channelId) throw EXPECTED('حدد روم الترحيب أولًا باستخدام `/welcome setchannel`.');
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const channel = await fetchChannel(guild, settings.channelId);
        if (!channel) throw EXPECTED('روم الترحيب المحفوظة غير موجودة؛ حدّد رومًا جديدة.');
        await validateChannel(guild, channel);
        await channel.send(await buildPayload(interaction.member, settings.message, settings.templateId));
        return interaction.editReply({ content: `✅ أُرسلت رسالة التجربة إلى <#${channel.id}>.`, allowedMentions: { parse: [] } });
      }
      throw EXPECTED('أمر غير معروف.');
    } catch (error) {
      if (!error.expected) console.error(`[welcome:${guildId}] command error:`, error);
      const message = error.expected ? error.message : 'تعذر إنشاء الصورة أو إرسال الرسالة؛ تحقق من صلاحيات البوت وأصول الترحيب.';
      const payload = { content: `❌ ${message}`.slice(0, 2000), allowedMentions: { parse: [] } };
      if (interaction.deferred) return interaction.editReply(payload).catch(() => {});
      if (!interaction.replied) return reply(payload.content);
      return undefined;
    }
  }

  async function onInteraction(interaction) {
    if (interaction.isChatInputCommand?.() && interaction.commandName === 'welcome') return handleCommand(interaction);
    if (gallery.owns(interaction)) return gallery.onComponent(interaction);
  }

  return { sendWelcome, handleCommand, onInteraction, store };
}

function setupWelcomeSystem(client, store = createStore()) {
  const handlers = createWelcomeHandlers(client, store);
  const safe = (label, fn) => (...args) => Promise.resolve().then(() => fn(...args))
    .catch((error) => console.warn(`[welcome] ${label}:`, error.message));
  client.on(Events.GuildMemberAdd, (member) => handlers.sendWelcome(member).catch((error) => {
    console.warn(`[welcome:${member.guild.id}] member event:`, error.message);
  }));
  client.on(Events.InteractionCreate, safe('interaction failed', handlers.onInteraction));

  // الحفاظ على طريقة اختبار الرسالة القديمة مع توجيهها إلى إعدادات السيرفر الجديدة.
  client.on(Events.MessageCreate, (message) => {
    if (!message.inGuild?.() || message.author.bot || !client.user
      || !message.mentions.users.has(client.user.id) || !message.content.trim().toLowerCase().endsWith('test')
      || !message.member?.permissions?.has(P.Administrator)) return;
    handlers.sendWelcome(message.member, { force: true }).catch((error) => {
      console.warn(`[welcome:${message.guild.id}] legacy test:`, error.message);
    });
  });

  return { ...handlers, close: () => store.close() };
}

module.exports = { setupWelcomeSystem, createWelcomeHandlers, formatMessage, buildPayload, validateChannel };
