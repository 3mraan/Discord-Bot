const { PermissionFlagsBits: P, OverwriteType } = require('discord.js');
const { blockReason, dangerousBits } = require('../autorole/roles');
const { checkGates } = require('../gate');
const { fail } = require('./util');

// مفتاح الأمر ← صلاحية Discord التي تكفي وحدها لاستخدامه
const NATIVE = {
  warn: P.ModerateMembers, warnings: P.ModerateMembers, kick: P.KickMembers, ban: P.BanMembers,
  timeout: P.ModerateMembers, purge: P.ManageMessages, lock: P.ManageChannels, mute: P.ModerateMembers,
};
// الصلاحيات التي يغيرها القفل ومنع الكتابة
const TALK = ['SendMessages', 'SendMessagesInThreads', 'CreatePublicThreads', 'CreatePrivateThreads'];

const isOwner = (guild, userId) => userId === guild.ownerId;
const isAdmin = (i) => isOwner(i.guild, i.user.id) || i.member.permissions.has(P.Administrator);

function authorized(store, interaction, ...keys) {
  if (isAdmin(interaction)) return true;
  if (keys.some((k) => interaction.member.permissions.has(NATIVE[k]))) return true;
  return store.modRoles(interaction.guildId).some((r) =>
    (r.command === 'all' || keys.includes(r.command)) && interaction.member.roles.cache.has(r.role_id));
}

const fetchMember = (guild, id) => guild.members.fetch(id).catch((err) => {
  if (err.code === 10007 || err.code === 10013) return null; // ليس عضوًا
  throw err;
});

function needBot(guild, permission, name) {
  if (!guild.members.me.permissions.has(permission)) fail(`البوت لا يملك صلاحية **${name}**.`);
}

// الأعضاء المحميون من العقوبات: المالك، البوت نفسه، المنفذ، ومن رتبته مساوية أو أعلى
function checkTarget(guild, actor, userId, member, { botRank = true } = {}) {
  if (userId === guild.members.me.id) fail('لا يمكن تنفيذ الإجراء على البوت نفسه.');
  if (actor && userId === actor.id) fail('لا يمكنك تنفيذ الإجراء على نفسك.');
  if (isOwner(guild, userId)) fail('لا يمكن تنفيذ الإجراء على مالك السيرفر.');
  if (!member) return;
  if (botRank && guild.members.me.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
    fail('رتبة العضو مساوية لرتبة البوت أو أعلى منها.');
  }
  if (actor && !isOwner(guild, actor.id) && actor.roles.highest.comparePositionTo(member.roles.highest) <= 0) {
    fail('رتبة العضو مساوية لرتبتك أو أعلى منها.');
  }
}

// يرجع سبب منع البوت من التعامل مع الرتبة، أو null
function roleProblem(guild, roleId, { adding, member } = {}) {
  const role = guild.roles.cache.get(roleId);
  // عند الإزالة لا تهم خطورة صلاحيات الرتبة
  const reason = blockReason(guild, role, !adding && role ? dangerousBits(role) : 0n);
  if (reason) return reason;
  return adding && member ? checkGates(member, role) : null;
}

function channelCheck(guild, actor, channel, extra = []) {
  if (!channel.permissionOverwrites) fail('هذا النوع من الرومات غير مدعوم (اختر رومًا عاديًا وليس ثريدًا).');
  if (!channel.permissionsFor(actor)?.has(P.ViewChannel)) fail('لا تملك صلاحية رؤية هذا الروم.');
  const needed = [P.ViewChannel, P.ManageRoles, P.ManageChannels, ...extra];
  if (!channel.permissionsFor(guild.members.me)?.has(needed)) {
    fail('البوت يحتاج في هذا الروم: View Channel و Manage Channels و Manage Permissions و Send Messages وإنشاء الثريدات.');
  }
}

// يمنع الكتابة ويحفظ الحالة السابقة، حتى نعيدها كما كانت بالضبط
async function deny(channel, targetId, type, reason) {
  const current = channel.permissionOverwrites.cache.get(targetId);
  const previous = Object.fromEntries(TALK.map((name) =>
    [name, current?.allow.has(P[name]) ? true : current?.deny.has(P[name]) ? false : null]));
  await channel.permissionOverwrites.edit(targetId, Object.fromEntries(TALK.map((n) => [n, false])),
    { type: type === 'member' ? OverwriteType.Member : OverwriteType.Role, reason });
  return JSON.stringify(previous);
}

const restore = (channel, targetId, type, previous, reason) => channel.permissionOverwrites.edit(targetId,
  JSON.parse(previous), { type: type === 'member' ? OverwriteType.Member : OverwriteType.Role, reason });

module.exports = {
  NATIVE, TALK, isOwner, isAdmin, authorized, fetchMember, needBot, checkTarget, roleProblem, channelCheck, deny, restore,
};
