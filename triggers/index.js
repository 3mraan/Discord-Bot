const {
  Events, PermissionFlagsBits: P, MessageFlags, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const { createStore } = require('./store');
const { createEngine, normalize } = require('./engine');
const { blockReason, dangerousBits } = require('../autorole/roles');
const { command, TYPES } = require('./commands');

const MAX_RULES = 50;
const LINK = /channels\/(\d+)\/(\d+)\/(\d+)/;

const details = (r) => ({
  message: () => `"${r.text.slice(0, 40)}"${r.channelId ? ` في <#${r.channelId}>` : ''}`,
  button: () => `في <#${r.channelId}>`,
  reaction: () => `رسالة في <#${r.channelId}>`,
  count: () => `${r.amount} رسالة`,
  voice: () => `${r.amount} دقيقة`,
  boost: () => '',
  hasrole: () => `لما ياخد <@&${r.sourceId}>`,
  invite: () => `رابط ${r.code}`,
}[r.type]());

function createHandlers(store, engine = createEngine(store)) {
  async function addRule(interaction, sub) {
    const { guild, guildId, options } = interaction;
    const role = options.getRole('role', true);
    const isOwner = interaction.user.id === guild.ownerId;
    if (!isOwner && interaction.member.roles.highest.comparePositionTo(role) <= 0) return '❌ الرتبة دي مش أقل من رتبتك.';
    if (dangerousBits(role)) return '❌ ممنوع رتبة فيها صلاحيات إدارية هنا، لأن أي عضو يقدر ياخدها.';
    const reason = blockReason(guild, role);
    if (reason) return `❌ ${reason}.`;
    if (store.all(guildId).length >= MAX_RULES) return `❌ الحد الأقصى ${MAX_RULES} قاعدة.`;

    const data = {};
    let panel;
    if (sub === 'message') {
      data.text = normalize(options.getString('text', true));
      if (!data.text) return '❌ الرسالة فاضية.';
      data.match = options.getString('match') ?? 'exact';
      data.channelId = options.getChannel('channel')?.id ?? null;
    } else if (sub === 'count' || sub === 'voice') {
      data.amount = options.getInteger(sub === 'count' ? 'amount' : 'minutes', true);
    } else if (sub === 'hasrole') {
      data.sourceId = options.getRole('source', true).id;
      if (data.sourceId === role.id) return '❌ لازم رتبتين مختلفتين.';
    } else if (sub === 'button') {
      panel = options.getChannel('channel', true);
      if (!panel.permissionsFor(guild.members.me)?.has([P.ViewChannel, P.SendMessages])) return '❌ البوت مش بيقدر يبعت في الروم.';
      data.channelId = panel.id;
      data.removable = options.getBoolean('removable') ?? false;
    } else if (sub === 'reaction') {
      const [, linkGuild, channelId, messageId] = options.getString('message_link', true).match(LINK) ?? [];
      if (linkGuild !== guildId) return '❌ رابط الرسالة غلط أو من سيرفر تاني.';
      const channel = await guild.channels.fetch(channelId).catch(() => null);
      const message = await channel?.messages.fetch(messageId).catch(() => null);
      if (!message) return '❌ مش لاقي الرسالة.';
      const reacted = await message.react(options.getString('emoji', true).trim()).catch(() => null);
      if (!reacted) return '❌ مقدرتش أحط الإيموجي (تأكد منه ومن صلاحية Add Reactions).';
      Object.assign(data, {
        channelId, messageId, emoji: reacted.emoji.id ?? reacted.emoji.name,
        removable: options.getBoolean('removable') ?? false,
      });
    } else if (sub === 'invite') {
      if (!guild.members.me.permissions.has(P.ManageGuild)) return '❌ البوت محتاج Manage Server عشان يتابع الدعوات.';
      data.code = options.getString('code', true).trim().replace(/\/+$/, '').split('/').pop();
      const list = await guild.invites.fetch();
      if (![...list.values()].some((i) => i.code === data.code)) return '❌ الرابط ده مش موجود في السيرفر.';
    }

    const id = store.add(guildId, sub, role.id, data);
    if (sub === 'invite') await engine.cacheInvites(guild);
    if (panel) {
      const button = new ButtonBuilder().setCustomId(`rt:${id}`).setStyle(ButtonStyle.Primary)
        .setLabel(options.getString('label') ?? 'خد الرتبة');
      try {
        await panel.send({
          content: options.getString('text', true),
          components: [new ActionRowBuilder().addComponents(button)],
          allowedMentions: { parse: [] },
        });
      } catch (err) {
        store.remove(guildId, id);
        throw err;
      }
    }
    const off = store.enabled(guildId, sub) ? '' : '\n⏸️ النوع ده متوقف، شغّله بـ `/roletrigger toggle`.';
    return `✅ اتضافت القاعدة رقم ${id} للرتبة <@&${role.id}>${off}`;
  }

  async function onInteraction(interaction) {
    const private_ = { flags: MessageFlags.Ephemeral };
    if (interaction.isButton() && interaction.customId.startsWith('rt:')) {
      await interaction.deferReply(private_);
      return interaction.editReply(await engine.onButton(interaction));
    }
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'roletrigger') return;
    await interaction.deferReply(private_);
    const send = (content) => interaction.editReply({ content: content.slice(0, 2000), allowedMentions: { parse: [] } });
    if (!interaction.inGuild() || !interaction.memberPermissions.has(P.Administrator)) return send('❌ محتاج Administrator.');
    const { guildId, options } = interaction;
    const sub = options.getSubcommand();
    if (sub === 'list') {
      const lines = store.all(guildId).map((r) =>
        `\`${r.id}\` ${store.enabled(guildId, r.type) ? '✅' : '⏸️'} ${TYPES.find((t) => t.value === r.type).name} ${details(r)} ← <@&${r.roleId}>`);
      return send(lines.join('\n') || 'مفيش قواعد.');
    }
    if (sub === 'remove') {
      return send(store.remove(guildId, options.getInteger('id', true)) ? '🗑️ اتحذفت.' : '❌ مفيش قاعدة بالرقم ده.');
    }
    if (sub === 'toggle') {
      const on = options.getBoolean('enabled', true);
      store.toggle(guildId, options.getString('type', true), on);
      return send(on ? '✅ اشتغل.' : '⏸️ اتقفل.');
    }
    return send(await addRule(interaction, sub));
  }

  return { onInteraction };
}

function setupRoleTriggers(client, store = createStore()) {
  const engine = createEngine(store);
  const { onInteraction } = createHandlers(store, engine);
  const log = (err) => console.error('[triggers]', err);
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch(log);
  const register = safe(async (guild) => {
    await guild.commands.create(command.toJSON());
    await engine.cacheInvites(guild);
  });

  let running = false;
  client.once(Events.ClientReady, () => {
    client.guilds.cache.forEach(register);
    setInterval(async () => {
      if (running) return;
      running = true;
      try { await engine.voiceTick(client); } catch (err) { log(err); } finally { running = false; }
    }, 60_000);
  });
  client.on(Events.GuildCreate, register);
  client.on(Events.MessageCreate, safe(engine.onMessage));
  client.on(Events.MessageReactionAdd, safe((r, u) => engine.onReaction(r, u, true)));
  client.on(Events.MessageReactionRemove, safe((r, u) => engine.onReaction(r, u, false)));
  client.on(Events.GuildMemberAdd, safe(engine.onJoin));
  client.on(Events.GuildMemberUpdate, safe(engine.onUpdate));
  client.on(Events.GuildMemberRemove, safe((m) => store.forget(m.guild.id, m.id)));
  client.on(Events.GuildRoleDelete, safe((role) => store.removeRole(role.guild.id, role.id)));
  client.on(Events.InviteCreate, safe((i) => engine.cacheInvites(i.guild)));
  client.on(Events.InteractionCreate, (interaction) => {
    onInteraction(interaction).catch(async (err) => {
      log(err);
      if (interaction.deferred) await interaction.editReply('❌ حصل خطأ، راجع الـ console.').catch(() => {});
    });
  });
}

module.exports = { setupRoleTriggers, createHandlers };
