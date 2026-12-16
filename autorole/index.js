const { Events, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { createStore } = require('./store');
const { createEngine } = require('./engine');
const { blockReason, dangerousBits } = require('./roles');
const { command, TYPE_CHOICES } = require('./commands');

const MAX_RULES = 50;
const MINUTES = { m: 1, h: 60, d: 1440 };
const typeName = (t) => TYPE_CHOICES.find((c) => c.value === t).name;

function describe(rule) {
  if (rule.type === 'join') return '';
  if (rule.type === 'delay') {
    const v = rule.value;
    return v % 1440 === 0 ? ` — بعد ${v / 1440} يوم` : v % 60 === 0 ? ` — بعد ${v / 60} ساعة` : ` — بعد ${v} دقيقة`;
  }
  return {
    bots: ' — للبوتات',
    humans: ' — للأعضاء',
    older: ` — عمر الحساب ${rule.value} يوم أو أكتر`,
    newer: ` — عمر الحساب أقل من ${rule.value} يوم`,
  }[rule.condition];
}

function createHandlers(store, engine = createEngine(store)) {
  async function onInteraction(interaction) {
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'autorole') return;
    const reply = (content) => interaction.reply({
      content: content.slice(0, 2000), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] },
    });
    if (!interaction.inGuild() || !interaction.memberPermissions.has(PermissionFlagsBits.Administrator)) {
      return reply('❌ محتاج صلاحية Administrator.');
    }
    const { guild, guildId, options } = interaction;
    const isOwner = interaction.user.id === guild.ownerId;
    // غير المالك ما يتحكمش في رتبة أعلى من رتبته
    const outranks = (role) => isOwner || interaction.member.roles.highest.comparePositionTo(role) > 0;
    const sub = options.getSubcommand();

    if (sub.startsWith('add')) {
      const role = options.getRole('role', true);
      const danger = dangerousBits(role);
      if (!outranks(role)) return reply('❌ الرتبة دي مش أقل من رتبتك.');
      if (danger && !isOwner) return reply('❌ الرتبة فيها صلاحيات إدارية، مالك السيرفر بس اللي يضيفها.');
      if (danger && !options.getBoolean('allow_admin')) {
        return reply('⚠️ الرتبة فيها صلاحيات إدارية. لو متأكد، نفذ الأمر تاني مع `allow_admin: True`.');
      }
      const reason = blockReason(guild, role, danger);
      if (reason) return reply(`❌ ${reason}.`);

      const rule = { guildId, roleId: role.id, type: 'join', approved: danger };
      if (sub === 'add-condition') {
        rule.type = 'condition';
        rule.condition = options.getString('condition', true);
        if (rule.condition === 'older' || rule.condition === 'newer') {
          rule.value = options.getInteger('days');
          if (!rule.value) return reply('❌ الشرط ده محتاج `days`.');
        }
      } else if (sub === 'add-delay') {
        rule.type = 'delay';
        rule.value = options.getInteger('amount', true) * MINUTES[options.getString('unit', true)];
      }
      if (store.rules(guildId).length >= MAX_RULES) return reply(`❌ الحد الأقصى ${MAX_RULES} قاعدة.`);
      store.addRule(rule);
      const hint = store.enabled(guildId, rule.type) ? ''
        : `\n⏸️ النوع ده متوقف، شغّله بـ \`/autorole toggle\` (${typeName(rule.type)}).`;
      return reply(`✅ اتضافت <@&${role.id}>${hint}`);
    }

    switch (sub) {
      case 'remove': {
        const role = options.getRole('role', true);
        const n = store.removeRole(guildId, role.id, options.getString('type'));
        return reply(n ? `🗑️ اتشالت <@&${role.id}> (${n})` : '❌ الرتبة مش في القائمة.');
      }
      case 'toggle': {
        const type = options.getString('type', true);
        const on = options.getBoolean('enabled', true);
        store.toggle(guildId, type, on);
        return reply(`${on ? '✅ اشتغل' : '⏸️ اتقفل'}: ${typeName(type)}`);
      }
      case 'list': {
        const rules = store.rules(guildId);
        const lines = TYPE_CHOICES.flatMap(({ value, name }) => {
          const own = rules.filter((r) => r.type === value);
          return [
            `**${name}** ${store.enabled(guildId, value) ? '✅' : '⏸️'}`,
            ...(own.length ? own.map((r) => {
              const reason = blockReason(guild, guild.roles.cache.get(r.role_id), r.approved);
              return `• <@&${r.role_id}>${describe(r)}${reason ? ` ⚠️ ${reason}` : ''}`;
            }) : ['• لا يوجد']),
          ];
        });
        return reply(lines.join('\n'));
      }
      case 'test': {
        const target = options.getMember('member') ?? interaction.member;
        const apply = options.getBoolean('apply') ?? false;
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        let rules = engine.immediate(target);
        const lines = [];
        if (apply && target.pending) {
          return interaction.editReply('❌ العضو لسه ما وافقش على قوانين السيرفر.');
        }
        if (apply) {
          // التجربة ما تبقاش طريقة إن أدمن يدي لنفسه رتبة أعلى منه
          rules = rules.filter((r) => {
            const role = guild.roles.cache.get(r.role_id);
            const ok = isOwner || !role || (outranks(role) && !dangerousBits(role));
            if (!ok) lines.push(`⚠️ <@&${r.role_id}>: المالك بس يقدر يديها يدوياً`);
            return ok;
          });
          const { added, skipped } = await engine.grant(target, rules);
          lines.push(...added.map((id) => `✅ اتضافت <@&${id}>`));
          lines.push(...skipped.map((s) => `⚠️ <@&${s.roleId}>: ${s.reason}`));
        } else {
          lines.push(...rules.map((r) => {
            const reason = blockReason(guild, guild.roles.cache.get(r.role_id), r.approved);
            return reason ? `⚠️ <@&${r.role_id}>: ${reason}` : `🔹 هياخد <@&${r.role_id}>`;
          }));
        }
        if (store.enabled(guildId, 'delay') && !target.user.bot) {
          lines.push(...store.rules(guildId).filter((r) => r.type === 'delay')
            .map((r) => `⏳ <@&${r.role_id}>${describe(r)}`));
        }
        return interaction.editReply({
          content: (lines.join('\n') || 'مفيش رتب تنطبق دلوقتي. راجع `/autorole list`.').slice(0, 2000),
          allowedMentions: { parse: [] },
        });
      }
      default:
        return reply('❌ أمر غير معروف.');
    }
  }

  return { onInteraction };
}

function setupAutoRole(client, store = createStore()) {
  const engine = createEngine(store);
  const { onInteraction } = createHandlers(store, engine);
  const log = (err) => console.error('[autorole]', err);
  const register = (guild) => guild.commands.create(command.toJSON()).catch(log);

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await engine.tick(client); } catch (err) { log(err); } finally { running = false; }
  };

  client.once(Events.ClientReady, () => {
    client.guilds.cache.forEach(register);
    tick();
    setInterval(tick, 30_000);
  });
  client.on(Events.GuildCreate, register);
  client.on(Events.GuildMemberAdd, (m) => engine.onJoin(m).catch(log));
  client.on(Events.GuildMemberUpdate, (_, m) => engine.onUpdate(m).catch(log));
  client.on(Events.GuildMemberRemove, (m) => {
    try { store.forget(m.guild.id, m.id); } catch (err) { log(err); }
  });
  client.on(Events.GuildRoleDelete, (role) => {
    try { store.removeRole(role.guild.id, role.id); } catch (err) { log(err); }
  });
  client.on(Events.InteractionCreate, (interaction) => {
    onInteraction(interaction).catch(async (err) => {
      log(err);
      const content = '❌ حصل خطأ، راجع الـ console.';
      if (interaction.deferred) await interaction.editReply(content).catch(() => {});
      else if (!interaction.replied) await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
    });
  });
}

module.exports = { setupAutoRole, createHandlers };
