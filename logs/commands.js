const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType } = require('discord.js');
const { TYPES } = require('./types');

const choices = Object.entries(TYPES).map(([value, t]) => ({ name: t.label, value }));
const type = (o) => o.setName('type').setDescription('نوع اللوج').setRequired(true).addChoices(...choices);

const command = new SlashCommandBuilder()
  .setName('logs')
  .setDescription('نظام اللوجات')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('setup').setDescription('إنشاء الكاتيجوري والرومات وتشغيل النظام')
    .addRoleOption((o) => o.setName('viewer_role').setDescription('رتبة تشوف اللوجات'))
    .addUserOption((o) => o.setName('viewer_user').setDescription('شخص يشوف اللوجات')))
  .addSubcommand((s) => s.setName('repair').setDescription('إعادة إنشاء الناقص وإصلاح الصلاحيات'))
  .addSubcommand((s) => s.setName('viewers').setDescription('مين يشوف اللوجات')
    .addStringOption((o) => o.setName('action').setDescription('العملية').setRequired(true)
      .addChoices({ name: 'إضافة', value: 'add' }, { name: 'إزالة', value: 'remove' }))
    .addRoleOption((o) => o.setName('role').setDescription('رتبة'))
    .addUserOption((o) => o.setName('user').setDescription('شخص')))
  .addSubcommand((s) => s.setName('channel').setDescription('تغيير روم نوع معين').addStringOption(type)
    .addChannelOption((o) => o.setName('channel').setDescription('الروم الخاص').setRequired(true)
      .addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('toggle').setDescription('تشغيل أو تعطيل نوع').addStringOption(type)
    .addBooleanOption((o) => o.setName('enabled').setDescription('تشغيل؟').setRequired(true)))
  .addSubcommand((s) => s.setName('enable').setDescription('تشغيل النظام'))
  .addSubcommand((s) => s.setName('disable').setDescription('إيقاف النظام'))
  .addSubcommand((s) => s.setName('status').setDescription('عرض الإعدادات'))
  .addSubcommand((s) => s.setName('test').setDescription('إرسال رسالة تجربة لكل الرومات الشغالة'));

module.exports = { command };
