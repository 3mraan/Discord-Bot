const { AuditLogEvent: A, PermissionsBitField } = require('discord.js');
const { DANGEROUS, isAdminRole } = require('./perms');

const change = (entry, key) => entry.changes?.find((c) => c.key === key);
const big = (v) => { try { return BigInt(v ?? 0); } catch { return 0n; } };
const GUILD_KEYS = ['name', 'vanity_url_code', 'verification_level', 'explicit_content_filter', 'mfa_level'];

const nameOf = (entry) => entry.target?.name ?? change(entry, 'name')?.old ?? change(entry, 'name')?.new ?? entry.targetId ?? '؟';

// يحول مدخل Audit Log إلى أحداث حماية: [{ module, weight, details }]
// الأحداث التي لا تخص أي حماية ترجع قائمة فاضية
function classify(entry, guild) {
  const out = [];
  const add = (module, details, weight = 1) => out.push({ module, details, weight });
  switch (entry.action) {
    case A.ChannelDelete: add('channelDelete', `حذف روم: ${nameOf(entry)}`); break;
    case A.RoleDelete: add('roleDelete', `حذف رتبة: ${nameOf(entry)}`); break;
    case A.ChannelCreate: add('channelCreate', `إنشاء روم: ${nameOf(entry)}`); break;
    case A.RoleCreate: add('roleCreate', `إنشاء رتبة: ${nameOf(entry)}`); break;
    case A.ChannelOverwriteCreate:
    case A.ChannelOverwriteUpdate:
    case A.ChannelOverwriteDelete:
      add('permissions', `تعديل صلاحيات روم <#${entry.targetId}>`);
      break;
    case A.RoleUpdate: {
      const perms = change(entry, 'permissions');
      if (!perms) break;
      add('permissions', `تعديل صلاحيات رتبة: ${nameOf(entry)}`);
      const gained = big(perms.new) & ~big(perms.old) & DANGEROUS;
      if (gained) {
        add('adminChanges', `منح صلاحيات إدارية لرتبة ${nameOf(entry)}: ${new PermissionsBitField(gained).toArray().join(', ')}`);
      }
      break;
    }
    case A.MemberKick: add('memberKick', `طرد <@${entry.targetId}>`); break;
    case A.MemberPrune: add('memberKick', `تنظيف أعضاء (Prune): ${Number(entry.extra?.removed ?? 1)}`, Math.max(1, Number(entry.extra?.removed ?? 1))); break;
    case A.MemberBanAdd: add('memberBan', `حظر <@${entry.targetId}>`); break;
    case A.MemberRoleUpdate: {
      const risky = (change(entry, '$add')?.new ?? []).filter((r) => isAdminRole(guild.roles.cache.get(r.id)));
      if (risky.length) {
        add('adminChanges', `منح رتب إدارية لـ <@${entry.targetId}>: ${risky.map((r) => r.name ?? r.id).join('، ')}`);
      }
      break;
    }
    case A.BotAdd: add('adminChanges', `إضافة بوت <@${entry.targetId}>`); break;
    case A.GuildUpdate: {
      const keys = (entry.changes ?? []).map((c) => c.key).filter((k) => GUILD_KEYS.includes(k));
      if (keys.length) add('adminChanges', `تعديل إعدادات السيرفر: ${keys.join(', ')}`);
      break;
    }
    default:
  }
  return out;
}

module.exports = { classify };
