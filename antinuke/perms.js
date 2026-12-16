const { PermissionFlagsBits: P } = require('discord.js');

// الصلاحيات التي نعتبرها إدارية (نفس قائمة نظام الرتب التلقائية)
const DANGEROUS = [
  P.Administrator, P.ManageGuild, P.ManageRoles, P.ManageChannels, P.ManageWebhooks, P.BanMembers,
  P.KickMembers, P.ModerateMembers, P.ManageMessages, P.ManageThreads, P.ManageNicknames,
  P.MentionEveryone, P.ManageGuildExpressions, P.ViewAuditLog, P.MoveMembers, P.MuteMembers, P.DeafenMembers,
].reduce((all, bit) => all | bit, 0n);

const dangerousBits = (bitfield) => BigInt(bitfield ?? 0) & DANGEROUS;
const isAdminRole = (role) => Boolean(role) && dangerousBits(role.permissions?.bitfield) !== 0n;

module.exports = { DANGEROUS, dangerousBits, isAdminRole };
