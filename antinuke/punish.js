const { PermissionFlagsBits: P } = require('discord.js');
const { isAdminRole } = require('./perms');
const { MAX_TIMEOUT, formatDuration } = require('./util');

const stop = (message) => { throw Object.assign(new Error(message), { expected: true }); };
const needBot = (guild, bit, name) => {
  if (!guild.members.me.permissions.has(bit)) stop(`البوت لا يملك صلاحية ${name}.`);
};
// نتحقق من الهرمية بأنفسنا قبل الاتصال بـ Discord حتى لا نرسل طلبات محكوم عليها بالفشل
const outranked = (guild, member) => guild.members.me.roles.highest.comparePositionTo(member.roles.highest) <= 0;
const needMember = (guild, member) => {
  if (!member) stop('المنفذ ليس في السيرفر حاليًا، فلا يمكن تنفيذ هذا الإجراء عليه.');
  if (outranked(guild, member)) stop('رتبة المنفذ مساوية لرتبة البوت أو أعلى منها.');
};

function friendly(err) {
  if (err.expected) return err.message;
  if (err.code === 50013) return 'رفض Discord العملية: صلاحيات البوت أو ترتيب رتبته غير كافٍ.';
  if (err.code === 10007) return 'المنفذ ليس في السيرفر.';
  return err.message;
}

function createPunisher() {
  const actions = {
    async warn(guild, { userId, member, reason, channel, notice }) {
      const user = member?.user ?? await guild.client.users.fetch(userId).catch(() => null);
      const dm = user ? await user.send({ content: `⚠️ تحذير أمني من سيرفر **${guild.name}**\n${reason}` }).then(() => true, () => false) : false;
      if (channel?.send && notice) {
        const sent = await channel.send({ content: `<@${userId}> ${notice}`, allowedMentions: { users: [userId] } }).catch(() => null);
        if (sent?.delete) setTimeout(() => sent.delete().catch(() => {}), 8000).unref?.();
      }
      return dm ? 'أُرسل تحذير خاص للعضو' : 'تعذر إرسال تحذير خاص (الرسائل الخاصة مغلقة)';
    },

    async ban(guild, { userId, member, reason }) {
      needBot(guild, P.BanMembers, 'Ban Members');
      if (member && outranked(guild, member)) stop('رتبة المنفذ مساوية لرتبة البوت أو أعلى منها.');
      await guild.bans.create(userId, { reason, deleteMessageSeconds: 0 });
      return 'تم حظر المنفذ';
    },

    async timeout(guild, { member, reason, timeout }) {
      needBot(guild, P.ModerateMembers, 'Moderate Members');
      needMember(guild, member);
      if (member.permissions.has(P.Administrator)) stop('لا يمكن عمل Timeout لمن يملك Administrator (قيد من Discord). استخدم إزالة الرتب الإدارية أو الحظر.');
      const ms = Math.min(timeout, MAX_TIMEOUT);
      await member.timeout(ms, reason);
      return `Timeout لمدة ${formatDuration(ms)}`;
    },

    // يزيل كل الرتب الإدارية القابلة للإزالة ويترك باقي رتب العضو كما هي
    async strip(guild, { member, reason }) {
      needBot(guild, P.ManageRoles, 'Manage Roles');
      needMember(guild, member);
      const admin = [...member.roles.cache.values()].filter((r) => r.id !== guild.id && isAdminRole(r));
      if (!admin.length) return 'لا يملك رتبًا إدارية (لا شيء لإزالته)';
      const me = guild.members.me.roles.highest;
      const removable = admin.filter((r) => !r.managed && me.comparePositionTo(r) > 0);
      const stuck = admin.filter((r) => !removable.includes(r));
      if (!removable.length) stop(`لا يمكن إزالة أي رتبة إدارية (تابعة لبوت أو أعلى من رتبة البوت): ${stuck.map((r) => r.name ?? r.id).join('، ')}`);
      await member.roles.remove(removable.map((r) => r.id), reason);
      const done = `أُزيلت: ${removable.map((r) => r.name ?? r.id).join('، ')}`;
      return stuck.length ? `${done}\nتعذرت إزالة: ${stuck.map((r) => r.name ?? r.id).join('، ')}` : done;
    },
  };

  // لا يرمي أخطاء: النتيجة دائمًا { ok, action, details | error }
  async function execute(guild, params) {
    try {
      const details = await actions[params.action](guild, params);
      return { ok: true, action: params.action, details };
    } catch (err) {
      if (!err.expected) console.warn(`[antinuke] ${params.action}: ${err.message}`);
      return { ok: false, action: params.action, error: friendly(err) };
    }
  }

  return { execute };
}

module.exports = { createPunisher };
