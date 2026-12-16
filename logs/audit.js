const { PermissionFlagsBits: P } = require('discord.js');

const WINDOW = 15_000;

// Discord بيبعت "مين عمل إيه" في حدث منفصل، فبنخزنه ونربطه بالحدث الأصلي
function createAudit({ delay = 1500, clock = Date.now } = {}) {
  const recent = new Map();
  function record(entry, guild) {
    const list = (recent.get(guild.id) ?? []).filter((e) => clock() - e.at < WINDOW).slice(-200);
    list.push({
      action: entry.action, targetId: entry.targetId, executorId: entry.executorId,
      reason: entry.reason, channelId: entry.extra?.channel?.id, at: clock(),
    });
    recent.set(guild.id, list);
  }
  async function find(guild, actions, targetId, channelId) {
    if (!guild.members.me?.permissions.has(P.ViewAuditLog)) return null;
    const since = clock() - WINDOW;
    if (delay) await new Promise((ok) => setTimeout(ok, delay));
    return (recent.get(guild.id) ?? []).findLast((e) => actions.includes(e.action) && e.targetId === targetId
      && e.at >= since && (!channelId || e.channelId === channelId)) ?? null;
  }
  return { record, find };
}

module.exports = { createAudit };
