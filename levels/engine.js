const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Events, PermissionFlagsBits: P, MessageFlags, AttachmentBuilder } = require('discord.js');
const { createStore } = require('./store');
const { command } = require('./commands');
const { buildRankCard } = require('./card');
const { blockReason } = require('../autorole/roles');
const { checkGates } = require('../gate');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');

const MAX_LEVEL = 1000;
const DEFAULT_THRESHOLD = (level) => 50 * level * (level + 1);
const requiredXp = (level, config) => level <= 0 ? 0 : (config.thresholds[String(level)] ?? DEFAULT_THRESHOLD(level));
function getLevel(xp, config) {
  let level = 0;
  while (level < MAX_LEVEL && xp >= requiredXp(level + 1, config)) level++;
  return level;
}
function levelProgress(xp, level, config) {
  const start = requiredXp(level, config);
  const next = requiredXp(level + 1, config);
  return { progressXp: Math.max(0, xp - start), neededXp: Math.max(1, next - start), progress: Math.max(0, Math.min(100, (xp - start) / Math.max(1, next - start) * 100)) };
}
function normalizedMessage(text) {
  return String(text || '').normalize('NFKC').toLocaleLowerCase()
    .replace(/<@!?\d+>|<@&\d+>|<#\d+>/g, ' ')
    .replace(/<a?:[a-z0-9_]+:\d+>/g, ' ')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\s+/g, ' ').trim();
}
function validColor(color) { return /^#[0-9a-fA-F]{6}$/.test(color || ''); }

function createEngine(store = createStore(), { log = async () => false, clock = Date.now, random = Math.random, fetcher = globalThis.fetch } = {}) {
  const recentTexts = new Map();
  const recordId = (guildId, userId) => `${guildId}:${userId}`;
  const reportError = (err) => console.error('[levels]', err?.message || err);
  const logServer = (guild, title, fields = []) => Promise.resolve(log(guild, 'server', title, fields)).catch(reportError);

  async function grantRewards(member, previousLevel, nextLevel, actorId = 'system') {
    if (nextLevel <= previousLevel) return { added: [], removed: [], skipped: [] };
    const guild = member.guild;
    const config = store.getConfig(guild.id);
    const rewards = store.rewards(guild.id).filter((r) => r.level > previousLevel && r.level <= nextLevel);
    const result = { added: [], removed: [], skipped: [] };
    for (const level of [...new Set(rewards.map((r) => r.level))].sort((a, b) => a - b)) {
      if (config.removePreviousRoles) {
        const prior = store.rewards(guild.id).filter((r) => r.level < level && member.roles.cache.has(r.role_id));
        for (const entry of prior) {
          const oldRole = guild.roles.cache.get(entry.role_id);
          const reason = blockReason(guild, oldRole, 0n);
          if (reason) { result.skipped.push({ roleId: entry.role_id, reason }); continue; }
          try {
            await member.roles.remove(entry.role_id, `Level reward at level ${level}; actor ${actorId}`);
            result.removed.push(entry.role_id);
          } catch (err) { result.skipped.push({ roleId: entry.role_id, reason: err.message }); }
        }
      }
      for (const entry of rewards.filter((r) => r.level === level)) {
        const role = guild.roles.cache.get(entry.role_id);
        const reason = checkGates(member, role) ?? blockReason(guild, role, 0n);
        if (reason) { result.skipped.push({ roleId: entry.role_id, reason }); continue; }
        if (member.roles.cache.has(role.id)) continue;
        try {
          await member.roles.add(role.id, `Level ${level} reward; actor ${actorId}`);
          result.added.push(role.id);
        } catch (err) { result.skipped.push({ roleId: role.id, reason: err.message }); }
      }
    }
    for (const roleId of result.removed) {
      await logServer(guild, 'أزيلت رتبة مستوى سابقة', [['العضو', `<@${member.id}>`], ['الرتبة', `<@&${roleId}>`], ['المنفذ', actorId === 'system' ? 'النظام' : `<@${actorId}>`]]);
    }
    for (const roleId of result.added) {
      await logServer(guild, 'مُنحت رتبة مكافأة مستوى', [['العضو', `<@${member.id}>`], ['الرتبة', `<@&${roleId}>`], ['المستوى', String(nextLevel)], ['المنفذ', actorId === 'system' ? 'النظام' : `<@${actorId}>`]]);
    }
    for (const skipped of result.skipped) console.warn(`[levels] ${guild.id} role ${skipped.roleId}: ${skipped.reason}`);
    return result;
  }

  async function applyDelta(guild, member, delta, { actorId = 'system', reason = 'message XP', earnedAt = null } = {}) {
    const before = store.getMember(guild.id, member.id);
    const oldLevel = getLevel(before.xp, store.getConfig(guild.id));
    const after = store.applyXp(guild.id, member.id, delta, clock(), earnedAt);
    const newLevel = getLevel(after.xp, store.getConfig(guild.id));
    if (newLevel > oldLevel) {
      const crossed = newLevel - oldLevel;
      await grantRewards(member, oldLevel, newLevel, actorId);
      await logServer(guild, 'ارتفع مستوى عضو', [
        ['العضو', `<@${member.id}>`], ['المستوى', `${oldLevel} ← ${newLevel}`],
        ['XP', `${before.xp.toLocaleString('en-US')} ← ${after.xp.toLocaleString('en-US')}`], ['مستويات مكتسبة', String(crossed)],
      ]);
    }
    return { before, after, oldLevel, newLevel, reason };
  }

  async function onMessage(message) {
    if (!message?.guild || !message.author || message.author.bot || message.webhookId) return null;
    const guildId = message.guild.id;
    const config = store.getConfig(guildId);
    if (!config.enabled || config.excludedChannels.includes(message.channelId)) return null;
    const member = message.member;
    if (!member) return null;
    const roleIds = [...(member.roles?.cache?.keys?.() || [])].map(String);
    if (config.excludedRoles.some((id) => roleIds.includes(id))) return null;
    const content = normalizedMessage(message.content);
    if (Array.from(content).filter((c) => /[\p{L}\p{N}]/u.test(c)).length < config.minLength) return null;
    const now = clock();
    const recentKey = recordId(guildId, message.author.id);
    const repeatWindow = config.repeatMinutes * 60_000;
    if (repeatWindow > 0) {
      const list = (recentTexts.get(recentKey) || []).filter((item) => now - item.at <= repeatWindow);
      const fingerprint = crypto.createHash('sha256').update(content).digest('hex');
      if (list.some((item) => item.fingerprint === fingerprint)) {
        recentTexts.set(recentKey, list);
        return null;
      }
      list.push({ fingerprint, at: now });
      recentTexts.set(recentKey, list.slice(-8));
      if (recentTexts.size > 20_000) recentTexts.delete(recentTexts.keys().next().value);
    }
    const current = store.getMember(guildId, message.author.id);
    if (config.cooldownSeconds > 0 && current.last_xp_at > 0 && now - current.last_xp_at < config.cooldownSeconds * 1000) return null;
    const min = Math.min(config.minXp, config.maxXp);
    const max = Math.max(config.minXp, config.maxXp);
    const base = min + Math.floor(Math.max(0, Math.min(0.999999999, random())) * (max - min + 1));
    const bonus = roleIds.reduce((sum, roleId) => sum + (config.roleBonuses[roleId] || 0), 0);
    const gained = base + Math.min(100_000, bonus);
    const result = await applyDelta(message.guild, member, gained, { earnedAt: now });
    return { ...result, gained };
  }

  async function handleInteraction(interaction) {
    if (!interaction.isChatInputCommand?.() || interaction.commandName !== 'levels') return false;
    if (!interaction.inGuild?.() || !interaction.guild) return true;
    const { guild, guildId, options } = interaction;
    const sub = options.getSubcommand();
    const ephemeral = (content) => interaction.reply({ content: String(content).slice(0, 2000), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    const isOwner = interaction.user.id === guild.ownerId;
    const isAdmin = isOwner || Boolean(interaction.memberPermissions?.has(P.Administrator));
    const adminOnly = ['toggle', 'settings', 'threshold', 'xp', 'channel', 'role', 'reward', 'card', 'stats'];
    if (adminOnly.includes(sub) && !isAdmin) return ephemeral('❌ هذا الأمر متاح لمالك السيرفر أو لمن لديه صلاحية Administrator.');
    let config = store.getConfig(guildId);
    const roleOutranksActor = (role) => isOwner || interaction.member?.roles?.highest?.comparePositionTo(role) > 0;

    if (sub === 'rank') {
      const user = options.getUser('member') || interaction.user;
      await interaction.deferReply();
      try {
        const member = await guild.members.fetch(user.id).catch(() => null);
        const data = store.getMember(guildId, user.id);
        const level = getLevel(data.xp, config);
        const progress = levelProgress(data.xp, level, config);
        const avatarUrl = user.displayAvatarURL({ extension: 'png', size: 256, forceStatic: true });
        const response = await fetcher(avatarUrl, { signal: AbortSignal.timeout(10_000) });
        if (!response.ok) throw new Error(`Avatar returned ${response.status}`);
        const avatar = Buffer.from(await response.arrayBuffer());
        const card = await buildRankCard({ avatar, name: member?.displayName || user.globalName || user.username, level, xp: data.xp, ...progress, config: config.card });
        await interaction.editReply({ files: [new AttachmentBuilder(card, { name: 'rank.png' })] });
      } catch (err) {
        reportError(err);
        await interaction.editReply({ content: 'تعذر إنشاء بطاقة الرتبة الآن. تأكد من توفر صورة العضو وحاول مرة أخرى.' });
      }
      return true;
    }
    if (sub === 'leaderboard') {
      const page = options.getInteger('page') || 1;
      const rows = store.leaderboard(guildId, 10, (page - 1) * 10);
      if (!rows.length) return ephemeral('لا توجد بيانات XP في هذه الصفحة بعد.');
      const lines = rows.map((row, index) => `**${(page - 1) * 10 + index + 1}.** <@${row.user_id}> — المستوى **${getLevel(row.xp, config)}** · **${row.xp.toLocaleString('en-US')} XP**`);
      return interaction.reply({ content: `🏆 **ترتيب الأعضاء — صفحة ${page}**\n${lines.join('\n')}`, allowedMentions: { parse: [] } });
    }
    if (sub === 'toggle') {
      config.enabled = options.getBoolean('enabled', true);
      store.saveConfig(guildId, config);
      await logServer(guild, config.enabled ? 'شُغّل نظام المستويات' : 'أُوقف نظام المستويات', [['المنفذ', `<@${interaction.user.id}>`]]);
      return ephemeral(config.enabled ? '✅ تم تشغيل احتساب XP.' : '⏸️ تم إيقاف احتساب XP؛ البيانات والمكافآت محفوظة.');
    }
    if (sub === 'settings') {
      const values = [
        ['minXp', 'min_xp'], ['maxXp', 'max_xp'], ['cooldownSeconds', 'cooldown'],
        ['minLength', 'min_length'], ['repeatMinutes', 'repeat_minutes'], ['removePreviousRoles', 'remove_previous'],
      ];
      const changes = [];
      for (const [key, option] of values) {
        const value = key === 'removePreviousRoles' ? options.getBoolean(option) : options.getInteger(option);
        if (value !== null && value !== undefined) { config[key] = value; changes.push(`${option}=${value}`); }
      }
      if (!changes.length) return ephemeral(`⚙️ XP: ${config.minXp}–${config.maxXp} عشوائيًا | المهلة: ${config.cooldownSeconds}ث | الحد الأدنى: ${config.minLength} أحرف | منع التكرار: ${config.repeatMinutes}د | إزالة الرتبة السابقة: ${config.removePreviousRoles ? 'نعم' : 'لا'}`);
      if (config.minXp > config.maxXp) return ephemeral('❌ يجب أن يكون min_xp أقل من أو يساوي max_xp.');
      store.saveConfig(guildId, config);
      await logServer(guild, 'عُدلت إعدادات نظام المستويات', [['المنفذ', `<@${interaction.user.id}>`], ['التغييرات', changes.join('، ')]]);
      return ephemeral(`✅ تم حفظ الإعدادات: ${changes.join(' · ')}`);
    }
    if (sub === 'threshold') {
      const action = options.getString('action', true);
      const level = options.getInteger('level');
      if (action === 'list') {
        const custom = Object.entries(config.thresholds).sort(([a], [b]) => Number(a) - Number(b));
        return ephemeral(custom.length ? `إجمالي XP المخصص للوصول إلى كل مستوى:\n${custom.map(([n, xp]) => `• المستوى ${n}: ${xp.toLocaleString('en-US')} XP`).join('\n')}` : 'لا توجد مستويات مخصصة. الافتراضي: إجمالي XP للمستوى L هو 50 × L × (L + 1).');
      }
      if (!level) return ephemeral('❌ اختر المستوى.');
      if (action === 'remove') {
        delete config.thresholds[String(level)];
        store.saveConfig(guildId, config);
        await logServer(guild, 'أُعيد متطلب مستوى إلى الافتراضي', [['المنفذ', `<@${interaction.user.id}>`], ['المستوى', String(level)]]);
        return ephemeral(`✅ عاد متطلب المستوى ${level} إلى القيمة الافتراضية.`);
      }
      const xp = options.getInteger('xp');
      if (!xp) return ephemeral('❌ اختر إجمالي XP المطلوب للوصول للمستوى.');
      const previous = requiredXp(level - 1, config);
      const next = requiredXp(level + 1, config);
      if (xp <= previous || xp >= next) return ephemeral(`❌ يجب أن يكون متطلب المستوى ${level} أكبر من ${previous} وأقل من ${next} XP حتى تبقى المتطلبات متزايدة.`);
      config.thresholds[String(level)] = xp;
      store.saveConfig(guildId, config);
      await logServer(guild, 'عُدّل متطلب XP لمستوى', [['المنفذ', `<@${interaction.user.id}>`], ['المستوى', String(level)], ['المتطلب الإجمالي', `${xp} XP`]]);
      return ephemeral(`✅ الوصول للمستوى ${level} يتطلب الآن إجمالي ${xp.toLocaleString('en-US')} XP.`);
    }
    if (sub === 'xp') {
      const action = options.getString('action', true);
      const user = options.getUser('member', true);
      const amount = options.getInteger('amount', true);
      const target = await guild.members.fetch(user.id).catch(() => null);
      if (!target) return ephemeral('❌ العضو غير موجود في السيرفر.');
      const delta = action === 'add' ? amount : -amount;
      const result = await applyDelta(guild, target, delta, { actorId: interaction.user.id, reason: 'manual adjustment' });
      const actualAmount = Math.abs(result.after.xp - result.before.xp);
      const reason = options.getString('reason');
      await logServer(guild, action === 'add' ? 'مُنح XP يدويًا' : 'سُحب XP يدويًا', [
        ['المنفذ', `<@${interaction.user.id}>`], ['العضو', `<@${target.id}>`], ['المقدار', `${action === 'add' ? '+' : '−'}${actualAmount} XP`],
        ['الإجمالي الجديد', `${result.after.xp} XP · المستوى ${result.newLevel}`], ['السبب', reason || '—'],
      ]);
      return ephemeral(`✅ ${action === 'add' ? 'مُنح' : 'سُحب'} ${actualAmount} XP من ${target}. رصيده الآن ${result.after.xp.toLocaleString('en-US')} XP (المستوى ${result.newLevel}).`);
    }
    if (sub === 'channel') {
      const action = options.getString('action', true);
      const channel = options.getChannel('channel');
      if (action === 'list') return ephemeral(config.excludedChannels.length ? `الرومات المستثناة:\n${config.excludedChannels.map((id) => `• <#${id}>`).join('\n')}` : 'لا توجد رومات مستثناة.');
      if (!channel) return ephemeral('❌ اختر رومًا.');
      if (action === 'add') config.excludedChannels = [...new Set([...config.excludedChannels, channel.id])];
      else config.excludedChannels = config.excludedChannels.filter((id) => id !== channel.id);
      store.saveConfig(guildId, config);
      await logServer(guild, action === 'add' ? 'استُثني روم من XP' : 'أُزيل استثناء روم XP', [['المنفذ', `<@${interaction.user.id}>`], ['الروم', `<#${channel.id}>`]]);
      return ephemeral(action === 'add' ? `✅ تم استثناء ${channel} من احتساب XP.` : `✅ أُزيل استثناء ${channel}.`);
    }
    if (sub === 'role') {
      const action = options.getString('action', true);
      if (action === 'list') {
        const bonuses = Object.entries(config.roleBonuses).map(([id, value]) => `• <@&${id}>: +${value} XP`);
        const excludes = config.excludedRoles.map((id) => `• <@&${id}>: مستثناة`);
        return ephemeral([...bonuses, ...excludes].join('\n') || 'لا توجد إعدادات XP للرتب.');
      }
      const role = options.getRole('role');
      if (!role) return ephemeral('❌ اختر رتبة.');
      if (!roleOutranksActor(role) && action !== 'clear') return ephemeral('❌ لا يمكنك إدارة رتبة مساوية لرتبتك أو أعلى منها.');
      if (action === 'bonus') {
        const bonus = options.getInteger('bonus');
        if (bonus === null) return ephemeral('❌ حدد مقدار XP الإضافي (يمكن أن يكون صفرًا).');
        config.roleBonuses[role.id] = bonus;
        config.excludedRoles = config.excludedRoles.filter((id) => id !== role.id);
      } else if (action === 'exclude') {
        config.excludedRoles = [...new Set([...config.excludedRoles, role.id])];
      } else {
        delete config.roleBonuses[role.id];
        config.excludedRoles = config.excludedRoles.filter((id) => id !== role.id);
      }
      store.saveConfig(guildId, config);
      await logServer(guild, 'تغيّر إعداد XP لرتبة', [['المنفذ', `<@${interaction.user.id}>`], ['الرتبة', `<@&${role.id}>`], ['الإجراء', action], ['XP الإضافي', String(config.roleBonuses[role.id] ?? 0)]]);
      return ephemeral(`✅ تم تحديث إعداد XP للرتبة ${role}.`);
    }
    if (sub === 'reward') {
      const action = options.getString('action', true);
      if (action === 'list') {
        const rows = store.rewards(guildId);
        return ephemeral(rows.length ? rows.map((r) => `• المستوى ${r.level}: <@&${r.role_id}>`).join('\n') : 'لا توجد مكافآت رتب محددة.');
      }
      const level = options.getInteger('level');
      const role = options.getRole('role');
      if (!level || !role) return ephemeral('❌ حدد المستوى والرتبة.');
      if (!roleOutranksActor(role)) return ephemeral('❌ الرتبة مساوية لرتبتك أو أعلى منها.');
      if (action === 'add') {
        const reason = blockReason(guild, role, 0n);
        if (reason) return ephemeral(`❌ لا يمكن استخدام هذه الرتبة كمكافأة: ${reason}.`);
        if (!store.addReward(guildId, level, role.id)) return ephemeral('هذه الرتبة مسجلة بالفعل كمكافأة لهذا المستوى.');
      } else if (!store.removeReward(guildId, level, role.id)) return ephemeral('لم أجد هذه المكافأة.');
      await logServer(guild, action === 'add' ? 'أُضيفت مكافأة مستوى' : 'أُزيلت مكافأة مستوى', [['المنفذ', `<@${interaction.user.id}>`], ['المستوى', String(level)], ['الرتبة', `<@&${role.id}>`]]);
      return ephemeral(action === 'add' ? `✅ ستُمنح ${role} عند الوصول للمستوى ${level}.` : `✅ أُزيلت مكافأة ${role} من المستوى ${level}.`);
    }
    if (sub === 'card') {
      const action = options.getString('action', true);
      if (action === 'primary' || action === 'secondary') {
        const color = options.getString('color');
        if (!validColor(color)) return ephemeral('❌ أدخل لون HEX صحيحًا مثل `#8B5CF6`.');
        config.card[action] = color;
      } else if (action === 'font') {
        const font = options.getString('font');
        if (!['dejavu', 'greatvibes'].includes(font)) return ephemeral('❌ اختر خطًا من القائمة.');
        config.card.font = font;
      } else if (action === 'background') {
        const attachment = options.getAttachment('image');
        if (!attachment) return ephemeral('❌ ارفع صورة خلفية.');
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(attachment.contentType) || attachment.size > 8 * 1024 * 1024) return ephemeral('❌ ارفع صورة PNG أو JPG أو WebP لا تتجاوز 8MB.');
        try {
          const response = await fetcher(attachment.url, { signal: AbortSignal.timeout(10_000) });
          if (!response.ok) throw new Error(`download failed ${response.status}`);
          const input = Buffer.from(await response.arrayBuffer());
          if (input.length > 8 * 1024 * 1024) throw new Error('image exceeds 8 MB');
          const backgrounds = path.join(__dirname, '..', 'data', 'levels', 'backgrounds');
          fs.mkdirSync(backgrounds, { recursive: true });
          const outputFile = path.join(backgrounds, `${guildId}.png`);
          await require('sharp')(input).rotate().resize(1000, 320, { fit: 'cover' }).png().toFile(outputFile);
          config.card.backgroundFile = path.relative(path.join(__dirname, '..'), outputFile).split(path.sep).join('/');
        } catch (err) {
          reportError(err);
          return ephemeral('❌ تعذر حفظ الصورة. تحقق من أنها صورة PNG أو JPG أو WebP صالحة.');
        }
      } else if (action === 'clear_background') {
        const old = config.card.backgroundFile;
        const backgrounds = path.resolve(__dirname, '..', 'data', 'levels', 'backgrounds') + path.sep;
        const oldFile = old ? (path.isAbsolute(old) ? path.resolve(old) : path.resolve(__dirname, '..', old)) : null;
        if (oldFile && oldFile.startsWith(backgrounds)) fs.rmSync(oldFile, { force: true });
        config.card.backgroundFile = null;
      }
      store.saveConfig(guildId, config);
      await logServer(guild, 'عُدّلت بطاقة الرتبة', [['المنفذ', `<@${interaction.user.id}>`], ['الإجراء', action]]);
      return ephemeral('✅ تم حفظ تخصيص بطاقة الرتبة.');
    }
    if (sub === 'stats') {
      const stats = store.stats(guildId);
      const rewards = store.rewards(guildId).length;
      return ephemeral(`📊 **إحصائيات نظام المستويات**\nالحالة: ${config.enabled ? 'مُشغّل' : 'متوقف'}\nأعضاء لديهم سجل XP: ${stats.members}\nإجمالي XP الممنوح: ${stats.totalXp.toLocaleString('en-US')}\nأعلى رصيد: ${stats.topXp.toLocaleString('en-US')} XP\nمكافآت الرتب: ${rewards}\nالرومات المستثناة: ${config.excludedChannels.length}`);
    }
    return ephemeral('❌ أمر غير معروف.');
  }

  return { onMessage, handleInteraction, getLevel: (xp, guildId) => getLevel(xp, store.getConfig(guildId)), grantRewards, applyDelta };
}

function setupLevels(client, store = createStore()) {
  const logsStore = createLogsStore();
  const log = createLogger(logsStore);
  const engine = createEngine(store, { log });
  const logError = (err) => console.error('[levels]', err?.stack || err);
  const register = (guild) => guild.commands.create(command.toJSON()).catch(logError);
  client.once(Events.ClientReady, () => client.guilds.cache.forEach(register));
  client.on(Events.GuildCreate, register);
  client.on(Events.MessageCreate, (message) => engine.onMessage(message).catch(logError));
  client.on(Events.InteractionCreate, (interaction) => engine.handleInteraction(interaction).catch(async (err) => {
    logError(err);
    const content = '❌ تعذر تنفيذ الأمر. راجع سجل البوت.';
    if (interaction.deferred) await interaction.editReply({ content }).catch(() => {});
    else if (!interaction.replied) await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(() => {});
  }));
  client.on(Events.GuildRoleDelete, (role) => {
    try { store.removeRole(role.guild.id, role.id); } catch (err) { logError(err); }
  });
  return { ...engine, store, close: () => { store.close(); logsStore.close(); } };
}

module.exports = { setupLevels, createEngine, getLevel, levelProgress, requiredXp, normalizedMessage, MAX_LEVEL };
