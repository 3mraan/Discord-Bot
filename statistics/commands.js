const { SlashCommandBuilder, InteractionContextType, ChannelType, PermissionFlagsBits } = require('discord.js');
const { METRICS, METRIC_TYPES } = require('./metrics');

const typeChoices = METRIC_TYPES.map((value) => ({ name: METRICS[value].label, value }));
const formatChoices = [
  { name: 'أرقام عادية (1234)', value: 'raw' },
  { name: 'فواصل آلاف (_) (1_234)', value: 'commas' },
  { name: 'مختصر (1.2K)', value: 'compact' },
];
const metricIdOption = (option) => option.setName('metric_id').setDescription('معرّف الإحصائية من /stats settings').setRequired(true).setMaxLength(12);

const command = new SlashCommandBuilder()
  .setName('stats')
  .setDescription('إعداد وإدارة إحصائيات السيرفر')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .addSubcommand((s) => s.setName('setup').setDescription('إنشاء فئة الإحصائيات أو اختيار فئة موجودة')
    .addChannelOption((o) => o.setName('category').setDescription('فئة موجودة؛ اتركها فارغة لإنشاء فئة تلقائيًا').addChannelTypes(ChannelType.GuildCategory)))
  .addSubcommand((s) => s.setName('add').setDescription('إضافة إحصائية وروم صوتي لها')
    .addStringOption((o) => o.setName('type').setDescription('نوع الإحصائية').setRequired(true).addChoices(...typeChoices))
    .addStringOption((o) => o.setName('name').setDescription('قالب اسم الروم، استخدم {value} لعرض الرقم').setMaxLength(80))
    .addStringOption((o) => o.setName('number_format').setDescription('تنسيق الرقم').addChoices(...formatChoices))
    .addIntegerOption((o) => o.setName('period_days').setDescription('مدة إحصائية الأعضاء الجدد بالأيام').setMinValue(1).setMaxValue(3650)))
  .addSubcommand((s) => s.setName('remove').setDescription('حذف إحصائية ورومها الصوتي')
    .addStringOption(metricIdOption))
  .addSubcommand((s) => s.setName('edit').setDescription('تعديل نوع الإحصائية أو اسمها أو تنسيقها')
    .addStringOption(metricIdOption)
    .addStringOption((o) => o.setName('type').setDescription('نوع جديد').addChoices(...typeChoices))
    .addStringOption((o) => o.setName('name').setDescription('قالب اسم الروم، استخدم {value} لعرض الرقم').setMaxLength(80))
    .addStringOption((o) => o.setName('number_format').setDescription('تنسيق الرقم').addChoices(...formatChoices))
    .addIntegerOption((o) => o.setName('period_days').setDescription('مدة إحصائية الأعضاء الجدد بالأيام').setMinValue(1).setMaxValue(3650)))
  .addSubcommand((s) => s.setName('toggle').setDescription('تشغيل أو إيقاف التحديث التلقائي')
    .addBooleanOption((o) => o.setName('enabled').setDescription('تشغيل النظام؟').setRequired(true)))
  .addSubcommand((s) => s.setName('interval').setDescription('تحديد فترة التحديث التلقائي')
    .addIntegerOption((o) => o.setName('seconds').setDescription('من 60 ثانية إلى 24 ساعة').setRequired(true).setMinValue(60).setMaxValue(86400)))
  .addSubcommand((s) => s.setName('refresh').setDescription('تحديث أسماء الرومات يدويًا الآن'))
  .addSubcommand((s) => s.setName('settings').setDescription('عرض إعدادات الإحصائيات الحالية'))
  .addSubcommand((s) => s.setName('repair').setDescription('إعادة إنشاء الرومات الناقصة وإصلاح الفئة'));

module.exports = { command, typeChoices, formatChoices };
