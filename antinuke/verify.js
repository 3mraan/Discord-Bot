// التحقق من هوية المنفذ قبل أي عقوبة: المالك والبوت نفسه والمستثنون لا يُعاقبون أبدًا
const isTrusted = (config, moduleKey, { userId, roleIds = [], channelId }) => config.trusted.some((t) =>
  (t.module === 'all' || t.module === moduleKey) && (
    (t.kind === 'user' && t.id === userId)
    || (t.kind === 'role' && roleIds.includes(t.id))
    || (t.kind === 'channel' && channelId !== undefined && t.id === channelId)));

const skip = (reason) => ({ status: 'skip', reason });

// status: skip (لا إجراء) | unknown (لا نقدر نتأكد، لا عقوبة) | act (مسموح بالتنفيذ)
async function assess(guild, config, moduleKey, userId, known = null, channelId) {
  if (!userId) return { status: 'unknown', reason: 'تعذر تحديد المنفذ' };
  if (userId === guild.members.me?.id) return skip('self');
  if (userId === guild.ownerId) return skip('owner');
  let member = known;
  if (!member) {
    try {
      member = await guild.members.fetch(userId);
    } catch (err) {
      if (err.code === 10007 || err.code === 10013) member = null; // غادر السيرفر
      else return { status: 'unknown', reason: `تعذر جلب بيانات المنفذ: ${err.message}` };
    }
  }
  const roleIds = member ? [...member.roles.cache.keys()] : [];
  if (isTrusted(config, moduleKey, { userId, roleIds, channelId })) return skip('trusted');
  return { status: 'act', member };
}

module.exports = { assess, isTrusted };
