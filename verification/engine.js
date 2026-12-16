const { blockReason } = require('../autorole/roles');
const { randomCode } = require('./captcha');

const EXPIRES = 5 * 60_000;
const THROTTLE = 10_000;
const LOCK = 10 * 60_000;
const MAX_FAILS = 3;

function createEngine(store, { clock = Date.now, newCode = randomCode } = {}) {
  const challenges = new Map(); // guild:user -> { code, expires, issued }
  const busy = new Set();
  const key = (member) => `${member.guild.id}:${member.id}`;
  const role = (member, id) => member.guild.roles.cache.get(id);

  // سبب رفض بدء التحقق، أو null
  async function refuse(member) {
    const config = store.get(member.guild.id);
    if (!config.enabled) return '⏸️ نظام التحقق متوقف حالياً.';
    if (member.user.bot) return 'البوتات ما بتتحققش.';
    if (member.pending) return 'وافق على قوانين السيرفر الأول.';
    if (member.roles.cache.has(config.verifiedRoleId)) {
      await removeUnverified(member, config);
      return 'انت متحقق بالفعل ✅';
    }
    const { locked_until: until } = store.member(member.guild.id, member.id);
    if (until > clock()) return `⛔ حاولت كتير. جرب تاني بعد ${Math.ceil((until - clock()) / 60_000)} دقيقة.`;
    const reason = blockReason(member.guild, role(member, config.verifiedRoleId));
    if (reason) return `❌ مشكلة في إعداد الرتبة (${reason})، كلم الإدارة.`;
    return null;
  }

  async function start(member) {
    const error = await refuse(member);
    if (error) return { error };
    const current = challenges.get(key(member));
    if (current && clock() - current.issued < THROTTLE) return { error: '⏳ استنى ثواني قبل ما تطلب كود جديد.' };
    const code = newCode();
    challenges.set(key(member), { code, issued: clock(), expires: clock() + EXPIRES });
    return { code };
  }

  async function removeUnverified(member, config) {
    const id = config.unverifiedRoleId;
    if (!id || !member.roles.cache.has(id) || blockReason(member.guild, role(member, id))) return;
    await member.roles.remove(id, 'Verification').catch((e) => console.warn('[verify]', e.message));
  }

  async function submit(member, answer) {
    const id = key(member);
    if (busy.has(id)) return '⏳ طلبك لسه بيتنفذ.';
    busy.add(id);
    try {
      const error = await refuse(member);
      if (error) return error;
      const challenge = challenges.get(id);
      if (!challenge || challenge.expires < clock()) return '⌛ الكود انتهى، اضغط زر التحقق تاني.';
      const guildId = member.guild.id;
      if (String(answer).trim().toUpperCase() !== challenge.code) {
        const fails = store.member(guildId, member.id).fails + 1;
        if (fails >= MAX_FAILS) {
          store.save(guildId, member.id, { fails: 0, locked_until: clock() + LOCK });
          challenges.delete(id);
          return '⛔ 3 محاولات غلط. جرب تاني بعد 10 دقايق.';
        }
        store.save(guildId, member.id, { fails });
        return `❌ الكود غلط. فاضلك ${MAX_FAILS - fails} محاولة.`;
      }
      const config = store.get(guildId);
      try {
        await member.roles.add(config.verifiedRoleId, 'Verification');
      } catch (err) {
        console.error('[verify]', err.message);
        return '❌ مقدرتش أديك الرتبة، كلم الإدارة.';
      }
      challenges.delete(id);
      store.save(guildId, member.id, { verified: 1, fails: 0, locked_until: 0 });
      await removeUnverified(member, config);
      return config.success;
    } finally {
      busy.delete(id);
    }
  }

  async function giveUnverified(member) {
    const config = store.get(member.guild.id);
    const id = config.unverifiedRoleId;
    // إضافة رتبة لعضو لسه ما وافقش على القوانين بتعدّيه من الـ Screening
    if (!config.enabled || !id || member.user.bot || member.pending) return;
    if (member.roles.cache.has(id) || member.roles.cache.has(config.verifiedRoleId)) return;
    const reason = blockReason(member.guild, role(member, id));
    if (reason) return console.warn(`[verify] ${member.guild.id}: ${reason}`);
    await member.roles.add(id, 'Verification');
  }

  // البوابة اللي بتمنع Auto Role و triggers من إعطاء رتبة العضو قبل التحقق
  function gate(member, target) {
    const config = store.get(member.guild.id);
    if (!config.enabled || !target || target.id !== config.verifiedRoleId) return null;
    return store.member(member.guild.id, member.id).verified ? null : 'العضو لسه ما عداش التحقق';
  }

  return { start, submit, giveUnverified, gate };
}

module.exports = { createEngine };
