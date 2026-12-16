const { PermissionFlagsBits: P } = require('discord.js');
const { cut } = require('../logs/logger');
const { fetchMember, needBot, checkTarget, roleProblem } = require('./checks');
const { formatDuration, fail, UserError, MAX_TIMEOUT } = require('./util');

const LABELS = {
  warn: '⚠️ تحذير', unwarn: '🗑️ حذف تحذير', clearwarns: '🧽 مسح التحذيرات', kick: '👢 طرد', ban: '🔨 حظر',
  unban: '🕊️ فك حظر', timeout: '🔇 إسكات مؤقت', untimeout: '🔊 إلغاء الإسكات', purge: '🧹 حذف رسائل',
  lock: '🔒 قفل روم', unlock: '🔓 فتح روم', mute: '🤐 منع الكتابة', unmute: '💬 إتاحة الكتابة',
  add_role: '➕ إضافة رتبة', remove_role: '➖ إزالة رتبة', swap_role: '🔁 استبدال رتبة', replace_top: '🔁 تغيير الرتبة الحالية',
};

function createRecorder(store, log, clock = Date.now) {
  // يحفظ الإجراء في قاعدة البيانات ثم يرسله لنظام اللوجات
  return async function record(guild, a) {
    store.record({ ...a, guildId: guild.id, at: clock() });
    const mention = (id) => (id ? `<@${id}>\n\`${id}\`` : null);
    await log(guild, 'moderation', `${a.error ? '❌ فشل: ' : ''}${LABELS[a.action]}${a.auto ? ' (تلقائي)' : ''}`, [
      ['العضو', mention(a.userId), true],
      ['المنفذ', a.auto ? 'النظام التلقائي' : mention(a.moderatorId), true],
      ['المدة', a.duration !== undefined ? formatDuration(a.duration) : null, true],
      ['الروم', a.channelId ? `<#${a.channelId}>` : null, true],
      ['السبب', cut(a.reason)],
      ['تفاصيل', a.details],
      ['الخطأ', a.error],
    ]);
  };
}

// العقوبات على الأعضاء، يستخدمها الأمر اليدوي والقواعد التلقائية معًا
function createPunisher(store, clock = Date.now) {
  return {
    async kick(guild, actor, userId, reason) {
      needBot(guild, P.KickMembers, 'Kick Members');
      const member = await fetchMember(guild, userId);
      if (!member) fail('هذا المستخدم ليس عضوًا في السيرفر.');
      checkTarget(guild, actor, userId, member);
      await member.kick(reason);
    },
    async ban(guild, actor, userId, reason, duration, deleteDays = 0) {
      needBot(guild, P.BanMembers, 'Ban Members');
      checkTarget(guild, actor, userId, await fetchMember(guild, userId));
      await guild.bans.create(userId, { reason, deleteMessageSeconds: deleteDays * 86_400 });
      if (duration) store.tempBan(guild.id, userId, clock() + duration);
      else store.dropTempBan(guild.id, userId);
    },
    async timeout(guild, actor, userId, reason, duration) {
      needBot(guild, P.ModerateMembers, 'Moderate Members');
      if (!duration || duration > MAX_TIMEOUT) fail('مدة الإسكات مطلوبة ولا تتجاوز 28 يومًا.');
      const member = await fetchMember(guild, userId);
      if (!member) fail('هذا المستخدم ليس عضوًا في السيرفر.');
      checkTarget(guild, actor, userId, member);
      if (member.permissions.has(P.Administrator)) fail('لا يمكن إسكات عضو يملك صلاحية Administrator.');
      await member.timeout(duration, reason);
    },
    // add_role | remove_role | swap_role | replace_top
    async roles(guild, actor, userId, rule, reason) {
      needBot(guild, P.ManageRoles, 'Manage Roles');
      const member = await fetchMember(guild, userId);
      if (!member) fail('هذا المستخدم ليس عضوًا في السيرفر.');
      checkTarget(guild, actor, userId, member);
      let remove = ['remove_role', 'swap_role'].includes(rule.action) ? rule.role_id : null;
      const add = { add_role: rule.role_id, swap_role: rule.new_role_id, replace_top: rule.new_role_id }[rule.action];
      if (rule.action === 'replace_top') {
        const top = [...member.roles.cache.values()]
          .filter((r) => r.id !== guild.id && !r.managed && r.id !== add)
          .sort((a, b) => b.comparePositionTo(a))[0];
        remove = top?.id ?? null;
      }
      // نتحقق من الرتبتين قبل أي تغيير حتى لا يُنفذ نصف الإجراء
      for (const [id, adding] of [[add, true], [remove, false]]) {
        const problem = id && roleProblem(guild, id, { adding, member });
        if (problem) throw new UserError(`لا يمكن التعامل مع الرتبة <@&${id}>: ${problem}.`);
      }
      const added = add && !member.roles.cache.has(add);
      if (added) await member.roles.add(add, reason);
      const removed = remove && member.roles.cache.has(remove);
      if (removed) {
        try {
          await member.roles.remove(remove, reason);
        } catch (err) {
          if (added) await member.roles.remove(add, reason).catch(() => {});
          throw err;
        }
      }
      return [added && `➕ <@&${add}>`, removed && `➖ <@&${remove}>`].filter(Boolean).join(' ') || 'لا تغيير في الرتب';
    },
  };
}

// تشغيل القاعدة المطابقة لعدد التحذيرات الحالي (تُستدعى عند إضافة تحذير جديد فقط)
function createAuto(store, punisher, record) {
  return async function auto(guild, userId) {
    if (!store.autoEnabled(guild.id)) return null;
    const count = store.countWarnings(guild.id, userId);
    const rule = store.ruleAt(guild.id, count);
    if (!rule || !store.claim(guild.id, userId, rule.id)) return null;
    const reason = `عقوبة تلقائية: وصل إلى ${count} تحذيرات`;
    const duration = ['timeout', 'ban'].includes(rule.action) ? rule.duration : undefined;
    const base = { userId, action: rule.action, reason, duration, auto: true };
    try {
      let details;
      if (rule.action === 'kick') await punisher.kick(guild, null, userId, reason);
      else if (rule.action === 'ban') await punisher.ban(guild, null, userId, reason, rule.duration);
      else if (rule.action === 'timeout') await punisher.timeout(guild, null, userId, reason, rule.duration);
      else details = await punisher.roles(guild, null, userId, rule, reason);
      await record(guild, { ...base, details });
      return { ok: true, text: `🤖 نُفذت القاعدة #${rule.id}: ${LABELS[rule.action]}` };
    } catch (err) {
      store.release(guild.id, userId, rule.id); // لم يُنفذ شيء، فلا نعتبر القاعدة مستهلكة
      if (!(err instanceof UserError)) console.warn(`[moderation] rule ${rule.id}: ${err.message}`);
      await record(guild, { ...base, error: err.message });
      return { ok: false, text: `⚠️ تعذر تنفيذ القاعدة #${rule.id}: ${err.message}` };
    }
  };
}

module.exports = { LABELS, createRecorder, createPunisher, createAuto };
