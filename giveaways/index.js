const {
  Events, PermissionFlagsBits: P, MessageFlags, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const { createStore } = require('./store');
const { command } = require('./commands');
const { drawWinners, parseDuration } = require('./draw');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');

const BOT_NEEDS = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ReadMessageHistory];
const expected = (message) => Object.assign(new Error(message), { expected: true });
const formatTime = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;
const formatDuration = (ms) => {
  const minutes = Math.floor(Number(ms) / 60_000);
  if (minutes % 1440 === 0) return `${minutes / 1440} يوم`;
  if (minutes % 60 === 0) return `${minutes / 60} ساعة`;
  return `${minutes} دقيقة`;
};
const safeColor = (value) => /^#[\da-f]{6}$/i.test(value || '') ? value.toUpperCase() : '#5865F2';
const parsed = (row) => ({ ...row, bonus_roles: JSON.parse(row.bonus_roles_json || '[]'), latest_winners: JSON.parse(row.latest_winners_json || '[]') });

function createGiveawayHandlers(store = createStore(), { log = async () => false, clock = Date.now, randomInt } = {}) {
  const queues = new Map();
  const serial = (key, fn) => {
    const prior = queues.get(key) || Promise.resolve();
    const next = prior.then(fn, fn);
    const tail = next.catch(() => {});
    queues.set(key, tail);
    return next.finally(() => { if (queues.get(key) === tail) queues.delete(key); });
  };
  const sayLog = (guild, title, giveaway, actorId, details = '—') => Promise.resolve(log(guild, 'server', title, [
    ['السحب', `#${giveaway.id} — ${giveaway.prize}`, true],
    ['المنفذ', actorId ? `<@${actorId}>` : 'النظام', true],
    ['الروم', giveaway.channel_id ? `<#${giveaway.channel_id}>` : '—', true],
    ['التفاصيل', details],
  ])).catch(() => false);

  function embedFor(giveaway, count) {
    const g = parsed(giveaway);
    const endsAt = Number(g.ends_at);
    const embed = new EmbedBuilder().setColor(Number.parseInt(safeColor(g.color).slice(1), 16))
      .setTitle(g.title || '🎉 سحب جديد')
      .setDescription([g.description, `**الجائزة:** ${g.prize}`, g.required_role_id ? `**الرتبة المطلوبة:** <@&${g.required_role_id}>` : null]
        .filter(Boolean).join('\n\n'))
      .addFields(
        { name: 'المدة', value: formatDuration(g.duration_ms), inline: true },
        { name: 'الفائزون', value: String(g.winner_count), inline: true },
        { name: 'المشاركون', value: String(count), inline: true },
        { name: g.status === 'active' ? 'ينتهي' : 'انتهى', value: `${formatTime(endsAt)}\n<t:${Math.floor(endsAt / 1000)}:F>`, inline: true },
      )
      .setFooter({ text: `السحب #${g.id} • ${g.status === 'active' ? 'اضغط الزر للمشاركة' : g.status === 'cancelled' ? 'أُلغي السحب' : 'انتهى السحب'}` })
      .setTimestamp(new Date(Number(g.created_at)));
    if (g.bonus_roles.length) {
      const bonusText = g.bonus_roles.map((item) => `<@&${item.roleId}>: +${item.entries} فرصة`).join('\n');
      embed.addFields({ name: 'فرص إضافية حسب الرتبة', value: bonusText.slice(0, 1024) });
    }
    if (g.status === 'ended') {
      const winnerText = g.latest_winners.length ? g.latest_winners.map((id) => `<@${id}>`).join('، ') : 'لم يوجد مشاركون مؤهلون.';
      embed.addFields({ name: 'الفائزون الحاليون', value: winnerText.slice(0, 1024) });
    } else if (g.status === 'cancelled') {
      embed.addFields({ name: 'الحالة', value: `أُلغي السحب${g.cancel_reason ? `: ${g.cancel_reason}` : ''}`.slice(0, 1024) });
    }
    return embed;
  }

  function componentsFor(giveaway) {
    const active = giveaway.status === 'active';
    return [new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`giveaway:join:${giveaway.id}`)
      .setLabel(active ? 'شارك في السحب' : giveaway.status === 'cancelled' ? 'تم إلغاء السحب' : 'انتهى السحب')
      .setEmoji(active ? '🎉' : '🔒')
      .setStyle(active ? ButtonStyle.Success : ButtonStyle.Secondary)
      .setDisabled(!active))];
  }

  const winnerContent = (giveaway) => {
    const winners = parsed(giveaway).latest_winners;
    if (giveaway.status !== 'ended') return '';
    return winners.length ? `🎉 **الفائزون في السحب #${giveaway.id}:** ${winners.map((id) => `<@${id}>`).join('، ')}` : `انتهى السحب #${giveaway.id} دون مشاركين مؤهلين.`;
  };

  async function editMessage(guild, giveaway) {
    try {
      const channel = await guild.channels.fetch(giveaway.channel_id).catch(() => null);
      if (!channel?.isTextBased?.() || !giveaway.message_id) return false;
      const message = await channel.messages.fetch(giveaway.message_id).catch(() => null);
      if (!message) return false;
      const winnerIds = giveaway.status === 'ended' ? parsed(giveaway).latest_winners : [];
      await message.edit({ content: winnerContent(giveaway), embeds: [embedFor(giveaway, store.participantCount(giveaway.id))],
        components: componentsFor(giveaway), allowedMentions: { users: winnerIds } });
      return true;
    } catch (error) {
      console.warn(`[giveaway message #${giveaway.id}]`, error.message);
      return false;
    }
  }

  function choose(giveaway, reroll = false) {
    const entries = store.eligibleParticipants(giveaway.id);
    let candidates = entries;
    if (reroll) {
      const previousWinners = new Set(store.listDraws(giveaway.id).flatMap((draw) => JSON.parse(draw.winners_json || '[]')));
      candidates = entries.filter((entry) => !previousWinners.has(entry.user_id));
    }
    if (reroll && !candidates.length) throw expected('لا يوجد مشاركون جدد لم يفوزوا سابقًا؛ لا يمكن إجراء إعادة سحب جديدة.');
    return drawWinners(candidates, giveaway.winner_count, randomInt);
  }

  async function finishUnlocked(guild, giveawayId, actorId = null) {
    const giveaway = store.get(guild.id, giveawayId);
    if (!giveaway || giveaway.status !== 'active') return null;
    const winners = choose(giveaway, false);
    const updated = store.recordDraw(guild.id, giveaway.id, winners, actorId || 'system', clock());
    if (!updated) return null;
    await editMessage(guild, updated);
    await sayLog(guild, 'انتهى السحب', updated, actorId, winners.length ? `الفائزون: ${winners.map((id) => `<@${id}>`).join('، ')}` : 'لم يوجد مشاركون مؤهلون.');
    return updated;
  }

  async function finish(guild, giveawayId, actorId = null) {
    return serial(`${guild.id}:${giveawayId}`, () => finishUnlocked(guild, giveawayId, actorId));
  }

  async function recoverGuild(guild) {
    for (const stale of store.listPending().filter((row) => row.guild_id === guild.id)) {
      store.failPending(guild.id, stale.id, 'أُعيد تشغيل البوت قبل اكتمال نشر السحب', clock());
    }
    for (const giveaway of store.listActive(guild.id)) {
      if (giveaway.ends_at <= clock()) await finish(guild, giveaway.id, null);
      else await editMessage(guild, giveaway);
    }
  }

  async function handleCreate(interaction) {
    const { guild, options, user } = interaction;
    const channel = options.getChannel('channel', true);
    const prize = options.getString('prize', true).trim();
    if (!prize) throw expected('اكتب وصف الجائزة.');
    let durationMs;
    try { durationMs = parseDuration(options.getString('duration', true)); }
    catch (error) { throw expected(error.message); }
    const winnerCount = options.getInteger('winners', true);
    const requiredRole = options.getRole('required_role');
    if (requiredRole?.id === guild.id) throw expected('اختر رتبة محددة؛ @everyone ليست رتبة مشاركة مطلوبة.');
    if (!channel?.isTextBased?.() || !channel.messages || !channel.send) throw expected('اختر رومًا نصية أو إعلانات صالحة.');
    const bot = guild.members.me || await guild.members.fetchMe();
    if (!channel.permissionsFor(bot)?.has(BOT_NEEDS)) throw expected('البوت يحتاج View Channel وSend Messages وEmbed Links وRead Message History في روم السحب.');

    const bonusRoles = [];
    const uniqueRoles = new Set();
    for (let slot = 1; slot <= 4; slot += 1) {
      const role = options.getRole(`bonus_role_${slot}`);
      const entries = options.getInteger(`bonus_entries_${slot}`);
      if (role && role.id === guild.id) throw expected('لا تستخدم @everyone كرتبة فرص إضافية.');
      if (Boolean(role) !== (entries !== null)) throw expected(`حدد الرتبة وعدد الفرص معًا في مجموعة الرتب الإضافية رقم ${slot}.`);
      if (!role) continue;
      if (uniqueRoles.has(role.id)) throw expected('لا تكرر الرتبة نفسها في مجموعات الفرص الإضافية.');
      uniqueRoles.add(role.id);
      bonusRoles.push({ roleId: role.id, entries });
    }
    let color = options.getString('color') || '#5865F2';
    if (!/^#[\da-f]{6}$/i.test(color)) throw expected('اللون يجب أن يكون HEX سداسيًا مثل #5865F2.');
    color = color.toUpperCase();
    const now = clock();
    const pending = store.createGiveaway(guild.id, {
      channelId: channel.id, prize, title: options.getString('title') || '🎉 سحب جديد',
      description: options.getString('description') || 'اضغط الزر أدناه للدخول في السحب.', color,
      durationMs, winnerCount, requiredRoleId: requiredRole?.id,
      bonusRoles, createdBy: user.id,
    }, now);
    const draft = { ...pending, status: 'active' };
    let message;
    try {
      // Publish without an active button first; the button is added only after SQLite stores the message ID.
      message = await channel.send({ embeds: [embedFor(draft, 0)], allowedMentions: { parse: [] } });
    } catch (error) {
      store.failPending(guild.id, pending.id, error.message, clock());
      throw expected(`تعذر نشر رسالة السحب في <#${channel.id}>: ${error.message}`);
    }
    const giveaway = store.activateGiveaway(guild.id, pending.id, channel.id, message.id);
    if (!giveaway) {
      await message.edit({ components: componentsFor({ ...draft, status: 'cancelled' }) }).catch(() => {});
      throw expected('تعذر حفظ حالة السحب بعد نشر الرسالة.');
    }
    await editMessage(guild, giveaway);
    const bonusText = bonusRoles.map((item) => `<@&${item.roleId}>: +${item.entries}`).join('، ') || 'لا توجد';
    await sayLog(guild, 'أُنشئ سحب', giveaway, user.id, `الجائزة: ${prize} | المدة: ${options.getString('duration')} | عدد الفائزين: ${winnerCount} | فرص إضافية: ${bonusText}`);
    return `✅ بدأ السحب **#${giveaway.id}** في <#${channel.id}>. ينتهي ${formatTime(giveaway.ends_at)}.\nhttps://discord.com/channels/${guild.id}/${channel.id}/${message.id}`;
  }

  async function handleSlash(interaction) {
    if (!interaction.inGuild()) return;
    if (!interaction.memberPermissions?.has(P.Administrator)) {
      await interaction.reply({ content: '❌ أوامر إدارة السحوبات متاحة لأصحاب Administrator فقط.', flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const { guild, user, options } = interaction;
    const sub = options.getSubcommand();
    try {
      let response;
      if (sub === 'create') response = await handleCreate(interaction);
      else if (sub === 'end') {
        const id = options.getInteger('giveaway_id', true);
        const giveaway = await finish(guild, id, user.id);
        if (!giveaway) throw expected('السحب غير موجود أو ليس نشطًا.');
        response = `✅ انتهى السحب #${id}${giveaway.latest_winners_json === '[]' ? ' دون مشاركين مؤهلين.' : `؛ الفائزون: ${parsed(giveaway).latest_winners.map((id) => `<@${id}>`).join('، ')}`}`;
      } else if (sub === 'cancel') {
        const id = options.getInteger('giveaway_id', true);
        const giveaway = store.cancel(guild.id, id, user.id, options.getString('reason') || 'إلغاء إداري', clock());
        if (!giveaway) throw expected('السحب غير موجود أو ليس نشطًا.');
        await editMessage(guild, giveaway);
        await sayLog(guild, 'أُلغي سحب', giveaway, user.id, `السبب: ${giveaway.cancel_reason || 'إلغاء إداري'}`);
        response = `✅ أُلغي السحب #${id}.`;
      } else if (sub === 'reroll') {
        const id = options.getInteger('giveaway_id', true);
        const giveaway = store.get(guild.id, id);
        if (!giveaway || giveaway.status !== 'ended') throw expected('إعادة السحب متاحة للسحوبات المنتهية فقط.');
        const winners = choose(giveaway, true);
        const updated = store.recordDraw(guild.id, id, winners, user.id, clock(), { reroll: true });
        if (!updated) throw expected('تعذر تسجيل الفائزين الجدد.');
        await editMessage(guild, updated);
        await sayLog(guild, 'أُعيد سحب الفائزين', updated, user.id, `الفائزون الجدد: ${winners.map((id) => `<@${id}>`).join('، ')}`);
        response = `✅ الفائزون الجدد في السحب #${id}: ${winners.map((id) => `<@${id}>`).join('، ')}`;
      } else if (sub === 'participants') {
        const id = options.getInteger('giveaway_id', true);
        const giveaway = store.get(guild.id, id);
        if (!giveaway) throw expected('السحب غير موجود.');
        const page = options.getInteger('page') || 1;
        const rows = store.listParticipants(id, 25, (page - 1) * 25);
        const lines = rows.map((row) => `• <@${row.user_id}> — ${row.tickets} فرصة${row.excluded_at ? ' — مستبعد' : ''}`);
        const count = store.participantCount(id);
        response = `المشاركون في السحب #${id} — الصفحة ${page} — المؤهلون: ${count}\n${lines.join('\n') || 'لا توجد أسماء في هذه الصفحة.'}`;
      } else if (sub === 'exclude') {
        const id = options.getInteger('giveaway_id', true);
        const memberUser = options.getUser('member', true);
        const member = await guild.members.fetch(memberUser.id).catch(() => null);
        if (!member) throw expected('العضو غير موجود في السيرفر.');
        const result = store.exclude(guild.id, id, memberUser.id, user.id, options.getString('reason') || '', clock());
        if (result.status !== 'excluded') throw expected('السحب غير موجود أو ليس نشطًا.');
        const giveaway = store.get(guild.id, id);
        await editMessage(guild, giveaway);
        await sayLog(guild, 'استُبعد عضو من سحب', giveaway, user.id, `العضو: <@${memberUser.id}> | السبب: ${options.getString('reason') || '—'}`);
        response = `✅ استُبعد <@${memberUser.id}> من السحب #${id}${result.wasParticipant ? '، وأُزيل من عدد المشاركين المؤهلين.' : '، ولن يتمكن من التسجيل لاحقًا.'}`;
      } else if (sub === 'active') {
        const rows = store.listActive(guild.id).slice(0, 20);
        response = rows.length ? `السحوبات النشطة (${rows.length}${rows.length === 20 ? '+' : ''}):\n${rows.map((g) => `• **#${g.id}** ${g.prize.slice(0, 60)} — <#${g.channel_id}> — ${formatTime(g.ends_at)} — ${store.participantCount(g.id)} مشارك`).join('\n')}` : 'لا توجد سحوبات نشطة.';
      } else if (sub === 'history') {
        const page = options.getInteger('page') || 1;
        const rows = store.listHistory(guild.id, 20, (page - 1) * 20);
        response = rows.length ? `سجل السحوبات — الصفحة ${page}:\n${rows.map((g) => `• **#${g.id}** ${g.prize.slice(0, 60)} — ${g.status === 'ended' ? 'منتهٍ' : 'ملغى'} — المشاركون: ${store.participantCount(g.id)} — الفائزون: ${parsed(g).latest_winners.map((id) => `<@${id}>`).join('، ') || '—'}`).join('\n')}` : `لا توجد سجلات في الصفحة ${page}.`;
      } else throw expected('أمر غير معروف.');
      return interaction.editReply({ content: response.slice(0, 1900), allowedMentions: { parse: [] } });
    } catch (error) {
      if (!error.expected) console.error('[giveaways]', error);
      const message = error.expected ? error.message : `تعذر تنفيذ الأمر: ${error.message}`;
      return interaction.editReply({ content: `❌ ${message}`.slice(0, 2000), allowedMentions: { parse: [] } });
    }
  }

  async function handleButton(interaction) {
    const match = interaction.customId.match(/^giveaway:join:(\d+)$/);
    if (!match) return false;
    if (!interaction.inGuild()) {
      await interaction.reply({ content: 'المشاركة متاحة من داخل السيرفر فقط.', flags: MessageFlags.Ephemeral });
      return true;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const result = await serial(`${interaction.guildId}:${match[1]}`, async () => {
        const giveaway = store.get(interaction.guildId, Number(match[1]));
        if (!giveaway || giveaway.status !== 'active' || giveaway.message_id !== interaction.message?.id || giveaway.channel_id !== interaction.channelId) {
          throw expected('هذا السحب غير متاح أو انتهى.');
        }
        if (giveaway.ends_at <= clock()) {
          await finishUnlocked(interaction.guild, giveaway.id, null);
          throw expected('انتهى وقت السحب؛ تم إغلاق المشاركة.');
        }
        if (interaction.user.bot) throw expected('حسابات البوتات لا تشارك في السحوبات.');
        const member = interaction.member?.roles?.cache ? interaction.member : await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
        if (!member) throw expected('تعذر التحقق من عضويتك في السيرفر.');
        if (giveaway.required_role_id && !member.roles.cache.has(giveaway.required_role_id)) throw expected(`تحتاج رتبة <@&${giveaway.required_role_id}> للمشاركة.`);
        const bonusRoles = JSON.parse(giveaway.bonus_roles_json || '[]');
        const earnedRoles = bonusRoles.filter((item) => member.roles.cache.has(item.roleId));
        const tickets = 1 + earnedRoles.reduce((sum, item) => sum + item.entries, 0);
        const joined = store.recordJoin(interaction.guildId, giveaway.id, interaction.user.id, tickets,
          earnedRoles.map((item) => item.roleId), clock());
        if (joined.status === 'expired') {
          await finishUnlocked(interaction.guild, giveaway.id, null);
          throw expected('انتهى وقت السحب؛ تم إغلاق المشاركة.');
        }
        if (joined.status === 'unavailable') throw expected('هذا السحب غير متاح.');
        if (joined.status === 'excluded') throw expected('تم استبعادك من هذا السحب.');
        if (joined.status === 'duplicate') throw expected('أنت مسجل بالفعل؛ لا يمكن المشاركة أكثر من مرة.');
        const latest = store.get(interaction.guildId, giveaway.id);
        await editMessage(interaction.guild, latest);
        await sayLog(interaction.guild, 'شارك عضو في سحب', latest, interaction.user.id, `العضو: <@${interaction.user.id}> | عدد الفرص: ${tickets}`);
        return `✅ تم تسجيل مشاركتك في السحب #${giveaway.id}${tickets > 1 ? ` مع ${tickets} فرص` : ''}.`;
      });
      await interaction.editReply({ content: result, allowedMentions: { parse: [] } });
    } catch (error) {
      if (!error.expected) console.error('[giveaway button]', error);
      await interaction.editReply({ content: `❌ ${error.expected ? error.message : 'تعذر تسجيل المشاركة.'}`, allowedMentions: { parse: [] } });
    }
    return true;
  }

  async function onInteraction(interaction) {
    if (interaction.isButton()) return handleButton(interaction);
    if (!interaction.isChatInputCommand() || interaction.commandName !== 'giveaway') return;
    return handleSlash(interaction);
  }

  return { onInteraction, recoverGuild, finish, editMessage, embedFor, componentsFor, store };
}

function setupGiveaways(client, store = createStore()) {
  const logsStore = createLogsStore();
  const log = createLogger(logsStore);
  const handlers = createGiveawayHandlers(store, { log });
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch((error) => console.warn('[giveaways]', error.message));
  const register = safe(async (guild) => {
    const current = await guild.commands.fetch();
    const existing = current.find((item) => item.name === command.name);
    if (existing) await existing.edit(command.toJSON());
    else await guild.commands.create(command.toJSON());
  });
  client.once(Events.ClientReady, (readyClient) => {
    readyClient.guilds.cache.forEach((guild) => {
      register(guild);
      safe(handlers.recoverGuild)(guild);
    });
  });
  client.on(Events.GuildCreate, (guild) => { register(guild); safe(handlers.recoverGuild)(guild); });
  client.on(Events.InteractionCreate, safe(handlers.onInteraction));
  const timer = setInterval(() => {
    for (const giveaway of store.listActive()) {
      if (giveaway.ends_at > Date.now()) continue;
      const guild = client.guilds.cache.get(giveaway.guild_id);
      if (guild) safe(() => handlers.finish(guild, giveaway.id, null))();
    }
  }, 5000);
  timer.unref?.();
  return { ...handlers, close: () => { clearInterval(timer); store.close(); logsStore.close(); } };
}

module.exports = { setupGiveaways, createGiveawayHandlers, BOT_NEEDS };
