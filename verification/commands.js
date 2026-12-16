const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType } = require('discord.js');

const command = new SlashCommandBuilder()
  .setName('verify')
  .setDescription('نظام التحقق')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('setchannel').setDescription('روم التحقق')
    .addChannelOption((o) => o.setName('channel').setDescription('الروم').setRequired(true)
      .addChannelTypes(ChannelType.GuildText)))
  .addSubcommand((s) => s.setName('roles').setDescription('رتب التحقق')
    .addRoleOption((o) => o.setName('verified').setDescription('رتبة بعد التحقق').setRequired(true))
    .addRoleOption((o) => o.setName('unverified').setDescription('رتبة قبل التحقق (اختياري)')))
  .addSubcommand((s) => s.setName('customize').setDescription('تخصيص اللوحة')
    .addStringOption((o) => o.setName('title').setDescription('العنوان').setMaxLength(256))
    .addStringOption((o) => o.setName('description').setDescription('الوصف (\\n لسطر جديد)').setMaxLength(2000))
    .addStringOption((o) => o.setName('color').setDescription('مثال: #f48fb1'))
    .addStringOption((o) => o.setName('button').setDescription('نص الزر').setMaxLength(80))
    .addStringOption((o) => o.setName('success').setDescription('رسالة النجاح').setMaxLength(500)))
  .addSubcommand((s) => s.setName('send').setDescription('إرسال لوحة التحقق'))
  .addSubcommand((s) => s.setName('update').setDescription('تحديث اللوحة'))
  .addSubcommand((s) => s.setName('delete').setDescription('حذف اللوحة'))
  .addSubcommand((s) => s.setName('enable').setDescription('تشغيل'))
  .addSubcommand((s) => s.setName('disable').setDescription('إيقاف'))
  .addSubcommand((s) => s.setName('status').setDescription('عرض الإعدادات'))
  .addSubcommand((s) => s.setName('test').setDescription('فحص الإعدادات وعرض كابتشا تجريبية'));

module.exports = { command };
