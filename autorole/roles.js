const { PermissionFlagsBits: P } = require('discord.js');

const DANGEROUS = [
  P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.ManageWebhooks, P.BanMembers,
  P.KickMembers, P.ModerateMembers, P.ManageMessages, P.ManageThreads, P.ManageNicknames,
  P.MentionEveryone, P.ManageGuildExpressions, P.ViewAuditLog, P.MoveMembers, P.MuteMembers, P.DeafenMembers,
].reduce((all, bit) => all | bit, 0n);

const dangerousBits = (role) => role.permissions.bitfield & DANGEROUS;

// يرجّع سبب المنع، أو null لو البوت يقدر يدي الرتبة
function blockReason(guild, role, approved = 0n) {
  if (!role) return 'الرتبة اتمسحت';
  if (role.id === guild.id) return 'رتبة @everyone';
  if (role.managed) return 'رتبة تابعة لبوت أو Integration';
  const me = guild.members.me;
  if (!me.permissions.has(P.ManageRoles)) return 'البوت معندوش Manage Roles';
  if (me.roles.highest.comparePositionTo(role) <= 0) return 'رتبة البوت لازم تكون أعلى منها';
  if ((dangerousBits(role) & ~BigInt(approved)) !== 0n) return 'فيها صلاحيات إدارية المالك ما وافقش عليها';
  return null;
}

module.exports = { blockReason, dangerousBits };
