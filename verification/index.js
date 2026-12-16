const {
  Events, PermissionFlagsBits: P, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
  EmbedBuilder, ModalBuilder, TextInputBuilder, TextInputStyle, AttachmentBuilder,
} = require('discord.js');
const { createStore } = require('./store');
const { createEngine } = require('./engine');
const { renderCaptcha, randomCode } = require('./captcha');
const { command } = require('./commands');
const { blockReason, dangerousBits } = require('../autorole/roles');
const { addGate } = require('../gate');

const PANEL_PERMS = [P.ViewChannel, P.SendMessages, P.EmbedLinks];
const hidden = { flags: MessageFlags.Ephemeral };

const button = (id, label, style) =>
  new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style));

const panel = (c) => ({
  embeds: [new EmbedBuilder().setTitle(c.title).setDescription(c.description.replace(/\\n/g, '\n'))
    .setColor(Number.parseInt(c.color.slice(1), 16))],
  components: [button('vf:start', c.button, ButtonStyle.Success)],
  allowedMentions: { parse: [] },
});

function createHandlers(store, engine = createEngine(store)) {
  async function fetchChannel(guild, id) {
    return id ? guild.channels.fetch(id).catch(() => null) : null;
  }
  async function findPanel(guild, config) {
    const channel = await fetchChannel(guild, config.panelChannelId);
    return config.messageId ? channel?.messages.fetch(config.messageId).catch(() => null) : null;
  }

  async function diagnose(guild, c) {
    const problems = [];
    const channel = await fetchChannel(guild, c.channelId);
    if (!channel) problems.push('روم التحقق غير محدد أو مش موجود');
    else if (!channel.permissionsFor(guild.members.me)?.has(PANEL_PERMS)) problems.push('البوت محتاج View Channel و Send Messages و Embed Links في الروم');
    const verified = guild.roles.cache.get(c.verifiedRoleId);
    const unverified = guild.roles.cache.get(c.unverifiedRoleId);
    if (!c.verifiedRoleId) problems.push('رتبة العضو غير محددة');
    else {
      const reason = blockReason(guild, verified);
      if (reason) problems.push(`رتبة العضو: ${reason}`);
    }
    if (c.unverifiedRoleId) {
      const reason = blockReason(guild, unverified);
      if (reason) problems.push(`رتبة قبل التحقق: ${reason}`);
    }
    const viewer = unverified ?? guild.roles.cache.get(guild.id);
    if (channel && viewer && !channel.permissionsFor(viewer)?.has(P.ViewChannel)) {
      problems.push('الأعضاء الجداد مش شايفين روم التحقق');
    }
    return problems;
  }

  async function admin(interaction) {
    const { guild, guildId, options } = interaction;
    const c = store.get(guildId);
    const say = (content) => interaction.editReply({ content: content.slice(0, 2000), allowedMentions: { parse: [] } });

    switch (options.getSubcommand()) {
      case 'setchannel': {
        const channel = options.getChannel('channel', true);
        if (!channel.permissionsFor(guild.members.me)?.has(PANEL_PERMS)) return say('❌ البوت محتاج View Channel و Send Messages و Embed Links في الروم.');
        store.set(guildId, { channelId: channel.id });
        return say(`✅ روم التحقق: <#${channel.id}>\nابعت اللوحة بـ \`/verify send\``);
      }
      case 'roles': {
        const verified = options.getRole('verified', true);
        const unverified = options.getRole('unverified');
        if (verified.id === unverified?.id) return say('❌ لازم رتبتين مختلفتين.');
        for (const r of [verified, unverified].filter(Boolean)) {
          if (interaction.user.id !== guild.ownerId && interaction.member.roles.highest.comparePositionTo(r) <= 0) {
            return say('❌ الرتبة دي مش أقل من رتبتك.');
          }
          if (dangerousBits(r)) return say('❌ ممنوع رتبة فيها صلاحيات إدارية في التحقق.');
          const reason = blockReason(guild, r);
          if (reason) return say(`❌ <@&${r.id}>: ${reason}.`);
        }
        store.set(guildId, { verifiedRoleId: verified.id, unverifiedRoleId: unverified?.id ?? null });
        return say('✅ الرتب اتحفظت.');
      }
      case 'customize': {
        const patch = {};
        for (const name of ['title', 'description', 'color', 'button', 'success']) {
          const value = options.getString(name)?.trim();
          if (value) patch[name] = value;
        }
        if (!Object.keys(patch).length) return say('❌ اكتب حاجة واحدة على الأقل.');
        if (patch.color && !/^#[0-9a-f]{6}$/i.test(patch.color)) return say('❌ اللون لازم بالشكل `#f48fb1`.');
        store.set(guildId, patch);
        return say('✅ اتحفظ. لو اللوحة منشورة استخدم `/verify update`');
      }
      case 'send': {
        const problems = await diagnose(guild, c);
        if (problems.length) return say(`❌ ${problems.join('\n❌ ')}`);
        const channel = await fetchChannel(guild, c.channelId);
        const old = await findPanel(guild, c);
        const message = await channel.send(panel(c));
        store.set(guildId, { messageId: message.id, panelChannelId: channel.id });
        await old?.delete().catch(() => {});
        return say(`✅ اللوحة اتبعتت في <#${channel.id}>${c.enabled ? '' : '\nشغّل النظام: `/verify enable`'}`);
      }
      case 'update': {
        const message = await findPanel(guild, c);
        if (!message) return say('❌ مفيش لوحة منشورة. استخدم `/verify send`');
        await message.edit(panel(c));
        return say('✅ اللوحة اتحدثت.');
      }
      case 'delete': {
        const message = await findPanel(guild, c);
        await message?.delete();
        store.set(guildId, { messageId: null, panelChannelId: null });
        return say(message ? '🗑️ اللوحة اتحذفت.' : 'مفيش لوحة منشورة.');
      }
      case 'enable': {
        const problems = await diagnose(guild, c);
        if (problems.length) return say(`❌ ${problems.join('\n❌ ')}`);
        store.set(guildId, { enabled: true });
        return say(`✅ التحقق اشتغل.${c.messageId ? '' : ' ابعت اللوحة بـ `/verify send`'}`);
      }
      case 'disable':
        store.set(guildId, { enabled: false });
        return say('⏸️ التحقق اتقفل. (الرتب التلقائية رجعت تشتغل عادي، بما فيها رتبة العضو)');
      case 'status': {
        const problems = await diagnose(guild, c);
        return say([
          `الحالة: ${c.enabled ? 'شغال ✅' : 'متوقف ⏸️'}`,
          `الروم: ${c.channelId ? `<#${c.channelId}>` : 'غير محدد'}`,
          `رتبة العضو: ${c.verifiedRoleId ? `<@&${c.verifiedRoleId}>` : 'غير محددة'}`,
          `رتبة قبل التحقق: ${c.unverifiedRoleId ? `<@&${c.unverifiedRoleId}>` : 'لا يوجد'}`,
          `اللوحة: ${c.messageId ? `في <#${c.panelChannelId}>` : 'غير منشورة'}`,
          `العنوان: ${c.title} | اللون: ${c.color} | الزر: ${c.button}`,
          ...problems.map((p) => `⚠️ ${p}`),
        ].join('\n'));
      }
      case 'test': {
        const problems = await diagnose(guild, c);
        const image = await renderCaptcha(randomCode());
        return interaction.editReply({
          content: `${problems.length ? `⚠️ ${problems.join('\n⚠️ ')}` : '✅ الإعدادات سليمة.'}\nده شكل الكابتشا (تجربة، مفيش رتب بتتغير):`,
          files: [new AttachmentBuilder(image, { name: 'captcha.png' })],
        });
      }
      default:
        return say('❌ أمر غير معروف.');
    }
  }

  async function onInteraction(interaction) {
    const id = interaction.customId;
    const fetchMember = () => interaction.guild.members.fetch(interaction.user.id);

    if (interaction.isButton() && id === 'vf:start') {
      await interaction.deferReply(hidden);
      if (interaction.message.id !== store.get(interaction.guildId).messageId) {
        return interaction.editReply('اللوحة دي قديمة، استخدم اللوحة الجديدة.');
      }
      const { error, code } = await engine.start(await fetchMember());
      if (error) return interaction.editReply(error);
      return interaction.editReply({
        content: 'اكتب الحروف اللي في الصورة (صالح 5 دقايق):',
        files: [new AttachmentBuilder(await renderCaptcha(code), { name: 'captcha.png' })],
        components: [button('vf:answer', 'اكتب الكود', ButtonStyle.Primary)],
      });
    }
    if (interaction.isButton() && id === 'vf:answer') {
      const input = new TextInputBuilder().setCustomId('code').setLabel('الكود').setStyle(TextInputStyle.Short)
        .setRequired(true).setMinLength(5).setMaxLength(5);
      return interaction.showModal(new ModalBuilder().setCustomId('vf:modal').setTitle('التحقق')
        .addComponents(new ActionRowBuilder().addComponents(input)));
    }
    if (interaction.isModalSubmit() && id === 'vf:modal') {
      await interaction.deferReply(hidden);
      const result = await engine.submit(await fetchMember(), interaction.fields.getTextInputValue('code'));
      return interaction.editReply({ content: result, allowedMentions: { parse: [] } });
    }
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'verify') return;
    await interaction.deferReply(hidden);
    if (!interaction.inGuild() || !interaction.memberPermissions.has(P.Administrator)) {
      return interaction.editReply('❌ محتاج Administrator.');
    }
    return admin(interaction);
  }

  return { onInteraction };
}

function setupVerification(client, store = createStore()) {
  const engine = createEngine(store);
  const { onInteraction } = createHandlers(store, engine);
  addGate(engine.gate);
  const log = (err) => console.error('[verify]', err);
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch(log);
  const register = safe((guild) => guild.commands.create(command.toJSON()));

  client.once(Events.ClientReady, () => client.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.GuildMemberAdd, safe((m) => { store.onLeave(m.guild.id, m.id); return engine.giveUnverified(m); }));
  client.on(Events.GuildMemberUpdate, safe((old, m) => (old.pending && !m.pending ? engine.giveUnverified(m) : null)));
  client.on(Events.GuildMemberRemove, safe((m) => store.onLeave(m.guild.id, m.id)));
  client.on(Events.GuildRoleDelete, safe((role) => {
    const c = store.get(role.guild.id);
    if (c.verifiedRoleId === role.id) store.set(role.guild.id, { verifiedRoleId: null, enabled: false });
    if (c.unverifiedRoleId === role.id) store.set(role.guild.id, { unverifiedRoleId: null });
  }));
  client.on(Events.InteractionCreate, (interaction) => {
    onInteraction(interaction).catch(async (err) => {
      log(err);
      if (interaction.deferred) await interaction.editReply('❌ حصل خطأ، كلم الإدارة.').catch(() => {});
    });
  });
}

module.exports = { setupVerification, createHandlers };
