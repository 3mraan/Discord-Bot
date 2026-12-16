const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType } = require('discord.js');
const { MODULES, ACTIONS, INVITE_MODES } = require('./defaults');

const PROTECTIONS = Object.entries(MODULES).map(([value, m]) => ({ name: m.label, value }));
const protection = (o) => o.setName('protection').setDescription('الحماية').setRequired(true).addChoices(...PROTECTIONS);
const scope = (o) => o.setName('protection').setDescription('تطبيق الاستثناء على أي حماية (الافتراضي: الكل)')
  .addChoices({ name: 'كل الحمايات', value: 'all' }, ...PROTECTIONS);
const trustTarget = (s) => s
  .addUserOption((o) => o.setName('user').setDescription('عضو أو بوت'))
  .addRoleOption((o) => o.setName('role').setDescription('رتبة'))
  .addChannelOption((o) => o.setName('channel').setDescription('روم (للسبام والروابط فقط)')
    .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildForum))
  .addStringOption(scope);

const command = new SlashCommandBuilder()
  .setName('antinuke')
  .setDescription('نظام الحماية ومنع التخريب (للمالك)')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('enable').setDescription('تشغيل نظام الحماية'))
  .addSubcommand((s) => s.setName('disable').setDescription('إيقاف نظام الحماية بالكامل'))
  .addSubcommand((s) => s.setName('mode').setDescription('تنفيذ العقوبات أو المراقبة فقط')
    .addStringOption((o) => o.setName('mode').setDescription('الوضع').setRequired(true)
      .addChoices({ name: 'تنفيذ العقوبات', value: 'enforce' }, { name: 'مراقبة فقط (تسجيل بدون عقوبات)', value: 'monitor' })))
  .addSubcommand((s) => s.setName('toggle').setDescription('تشغيل أو إيقاف حماية معينة').addStringOption(protection)
    .addBooleanOption((o) => o.setName('enabled').setDescription('تشغيل؟').setRequired(true)))
  .addSubcommand((s) => s.setName('limit').setDescription('عدد العمليات المسموح بها خلال مدة').addStringOption(protection)
    .addIntegerOption((o) => o.setName('count').setDescription('عدد العمليات التي عند الوصول إليها تُنفذ العقوبة').setRequired(true).setMinValue(1).setMaxValue(100))
    .addIntegerOption((o) => o.setName('window').setDescription('المدة بالثواني').setMinValue(1).setMaxValue(3600)))
  .addSubcommand((s) => s.setName('action').setDescription('العقوبة عند تجاوز الحد').addStringOption(protection)
    .addStringOption((o) => o.setName('action').setDescription('العقوبة').setRequired(true)
      .addChoices(...Object.entries(ACTIONS).map(([value, name]) => ({ name, value }))))
    .addStringOption((o) => o.setName('duration').setDescription('مدة Timeout مثل 10m أو 2h (الافتراضي 10m)')))
  .addSubcommandGroup((g) => g.setName('exempt').setDescription('المستثنون من الحماية')
    .addSubcommand((s) => trustTarget(s.setName('add').setDescription('إضافة استثناء')))
    .addSubcommand((s) => trustTarget(s.setName('remove').setDescription('إزالة استثناء')))
    .addSubcommand((s) => s.setName('list').setDescription('عرض المستثنين')))
  .addSubcommand((s) => s.setName('domain').setDescription('النطاقات المسموحة في الروابط')
    .addStringOption((o) => o.setName('action').setDescription('العملية').setRequired(true)
      .addChoices({ name: 'إضافة', value: 'add' }, { name: 'إزالة', value: 'remove' }, { name: 'عرض', value: 'list' }))
    .addStringOption((o) => o.setName('domain').setDescription('النطاق مثل youtube.com')))
  .addSubcommand((s) => s.setName('link').setDescription('إعدادات حماية الروابط والدعوات')
    .addBooleanOption((o) => o.setName('links').setDescription('منع الروابط العادية (غير المسموحة)؟'))
    .addStringOption((o) => o.setName('invites').setDescription('سياسة دعوات ديسكورد')
      .addChoices(...Object.entries(INVITE_MODES).map(([value, name]) => ({ name, value })))))
  .addSubcommand((s) => s.setName('spam').setDescription('إعدادات السبام الإضافية')
    .addIntegerOption((o) => o.setName('mentions').setDescription('أقصى منشن في رسالة واحدة (0 = معطل)').setRequired(true).setMinValue(0).setMaxValue(50)))
  .addSubcommand((s) => s.setName('status').setDescription('عرض الإعدادات الحالية'))
  .addSubcommand((s) => s.setName('history').setDescription('آخر حوادث الحماية')
    .addUserOption((o) => o.setName('member').setDescription('عضو معين')))
  .addSubcommand((s) => s.setName('test').setDescription('فحص جاهزية البوت وإرسال لوج تجريبي'));

module.exports = { command, PROTECTIONS };
