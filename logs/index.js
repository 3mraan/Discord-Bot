const { Events, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const { createStore } = require('./store');
const { createLogger } = require('./logger');
const { createAudit } = require('./audit');
const { createEvents } = require('./events');
const { build, fetchChannel, isPublic, BOT_NEEDS } = require('./setup');
const { command } = require('./commands');
const { TYPES } = require('./types');

const EVENT_KEYS = {
  messageDelete: 'MessageDelete', messageDeleteBulk: 'MessageBulkDelete', messageUpdate: 'MessageUpdate',
  guildMemberAdd: 'GuildMemberAdd', guildMemberRemove: 'GuildMemberRemove', guildMemberUpdate: 'GuildMemberUpdate',
  guildBanAdd: 'GuildBanAdd', guildBanRemove: 'GuildBanRemove', userUpdate: 'UserUpdate',
  roleCreate: 'GuildRoleCreate', roleDelete: 'GuildRoleDelete', roleUpdate: 'GuildRoleUpdate',
  channelCreate: 'ChannelCreate', channelDelete: 'ChannelDelete', channelUpdate: 'ChannelUpdate',
  voiceStateUpdate: 'VoiceStateUpdate', guildUpdate: 'GuildUpdate',
  emojiCreate: 'GuildEmojiCreate', emojiDelete: 'GuildEmojiDelete',
};

function createHandlers(store, log = createLogger(store)) {
  async function run(interaction) {
    const { guild, guildId, options } = interaction;
    const sub = options.getSubcommand();
    const config = store.get(guildId);
    const ready = Boolean(config.categoryId);
    const report = (r) => `اتعمل: ${r.created} | اتظبطت صلاحياته: ${r.fixed}`;

    if (sub === 'setup' || sub === 'viewers') {
      const role = options.getRole(sub === 'setup' ? 'viewer_role' : 'role');
      const person = options.getUser(sub === 'setup' ? 'viewer_user' : 'user');
      const add = sub === 'setup' || options.getString('action') === 'add';
      if (sub === 'viewers') {
        if (!ready) return '❌ شغّل `/logs setup` الأول.';
        if (!role && !person) return '❌ اختار رتبة أو شخص.';
      }
      if (role?.id === guild.id) return '❌ ما ينفعش @everyone.';
      // تحديد مين يشوف اللوجات للمالك أو لمن رتبته أعلى
      if (role && interaction.user.id !== guild.ownerId && interaction.member.roles.highest.comparePositionTo(role) < 0) {
        return '❌ الرتبة دي أعلى من رتبتك.';
      }
      const update = (list, id) => (add ? [...new Set([...list, id])] : list.filter((x) => x !== id));
      if (role) config.roles = update(config.roles, role.id);
      if (person) config.users = update(config.users, person.id);
      if (sub === 'setup') config.enabled = true;
      store.save(guildId, config);
      const result = await build(guild, store);
      return `✅ تم. ${report(result)}`;
    }
    if (!ready) return '❌ شغّل `/logs setup` الأول.';

    switch (sub) {
      case 'repair':
        return `🔧 تم الإصلاح. ${report(await build(guild, store))}`;
      case 'enable':
      case 'disable':
        config.enabled = sub === 'enable';
        store.save(guildId, config);
        return config.enabled ? '✅ اللوجات اشتغلت.' : '⏸️ اللوجات وقفت (الرومات فاضلة زي ما هي).';
      case 'toggle': {
        const type = options.getString('type', true);
        const on = options.getBoolean('enabled', true);
        config.types[type] = { managed: true, channelId: null, ...config.types[type], enabled: on };
        store.save(guildId, config);
        return `${on ? '✅ اشتغل' : '⏸️ اتعطل'}: ${TYPES[type].label}`;
      }
      case 'channel': {
        const type = options.getString('type', true);
        const channel = options.getChannel('channel', true);
        if (isPublic(guild, channel)) return '❌ الروم ده ظاهر لـ @everyone. اقفله الأول.';
        if (!channel.permissionsFor(guild.members.me)?.has(BOT_NEEDS)) return '❌ البوت مش عنده صلاحية يبعت هناك.';
        config.types[type] = { enabled: true, ...config.types[type], channelId: channel.id, managed: false };
        store.save(guildId, config);
        return `✅ ${TYPES[type].label} ← <#${channel.id}>\nصلاحيات الروم ده مسؤوليتك، البوت مش هيغيرها.`;
      }
      case 'status': {
        const lines = await Promise.all(Object.entries(TYPES).map(async ([type, info]) => {
          const entry = config.types[type];
          const channel = await fetchChannel(guild, entry?.channelId);
          const problem = !channel ? '⚠️ الروم ناقص' : isPublic(guild, channel) ? '⚠️ ظاهر للكل'
            : !channel.permissionsFor(guild.members.me)?.has(BOT_NEEDS) ? '⚠️ البوت مش قادر يبعت' : '';
          return `${entry?.enabled ? '✅' : '⏸️'} ${info.label}: ${channel ? `<#${channel.id}>` : '—'} ${problem}`;
        }));
        return [
          `النظام: ${config.enabled ? 'شغال ✅' : 'متوقف ⏸️'}`, ...lines,
          `يشوفها: الإدارة ${config.roles.map((id) => `<@&${id}>`).join(' ')} ${config.users.map((id) => `<@${id}>`).join(' ')}`,
          guild.members.me.permissions.has(P.ViewAuditLog) ? '' : '⚠️ من غير View Audit Log مش هيظهر اسم المنفذ ولا الطرد.',
        ].join('\n');
      }
      case 'test': {
        const results = [];
        for (const [type, info] of Object.entries(TYPES)) {
          if (!config.types[type]?.enabled) continue;
          const ok = await log(guild, type, '🧪 رسالة تجربة', [['النوع', info.label]]);
          results.push(`${ok ? '✅' : '❌'} ${info.label}`);
        }
        return config.enabled ? results.join('\n') || 'كل الأنواع متعطلة.' : '⏸️ النظام متوقف.';
      }
      default:
        return '❌ أمر غير معروف.';
    }
  }

  async function onInteraction(interaction) {
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'logs') return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const send = (content) => interaction.editReply({ content: content.slice(0, 2000), allowedMentions: { parse: [] } });
    if (!interaction.inGuild() || !interaction.memberPermissions.has(P.Administrator)) return send('❌ محتاج Administrator.');
    try {
      return await send(await run(interaction));
    } catch (err) {
      if (!err.expected) console.error('[logs]', err);
      return send(err.expected ? `❌ ${err.message}` : `❌ حصل خطأ: ${err.message}`);
    }
  }

  return { onInteraction };
}

function setupLogging(client, store = createStore()) {
  const log = createLogger(store);
  const audit = createAudit();
  const events = createEvents(store, log, audit);
  const { onInteraction } = createHandlers(store, log);
  const fail = (err) => console.warn('[logs]', err.message);
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch(fail);
  const register = safe((guild) => guild.commands.create(command.toJSON()));

  client.once(Events.ClientReady, () => client.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.InteractionCreate, safe(onInteraction));
  client.on(Events.GuildAuditLogEntryCreate, safe(audit.record));
  // أسماء الأحداث في events.js هي نفس أسماء discord.js
  for (const [name, handler] of Object.entries(events)) {
    client.on(Events[EVENT_KEYS[name]], safe(handler));
  }
}

module.exports = { setupLogging, createHandlers, EVENT_KEYS };
