const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType } = require('discord.js');

const TYPE_CHOICES = [
  { name: 'عند الدخول', value: 'join' },
  { name: 'بشروط', value: 'condition' },
  { name: 'بعد مدة', value: 'delay' },
];

const roleOption = (o) => o.setName('role').setDescription('الرتبة').setRequired(true);
const adminOption = (o) => o.setName('allow_admin').setDescription('للمالك فقط: موافقة على رتبة فيها صلاحيات إدارية');

const command = new SlashCommandBuilder()
  .setName('autorole')
  .setDescription('نظام الرتب التلقائية')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('add').setDescription('رتبة عند الدخول')
    .addRoleOption(roleOption).addBooleanOption(adminOption))
  .addSubcommand((s) => s.setName('add-condition').setDescription('رتبة حسب شرط')
    .addRoleOption(roleOption)
    .addStringOption((o) => o.setName('condition').setDescription('الشرط').setRequired(true).addChoices(
      { name: 'البوتات', value: 'bots' },
      { name: 'الأعضاء (مش بوتات)', value: 'humans' },
      { name: 'عمر الحساب على الأقل X يوم', value: 'older' },
      { name: 'عمر الحساب أقل من X يوم', value: 'newer' },
    ))
    .addIntegerOption((o) => o.setName('days').setDescription('عدد الأيام (لشروط عمر الحساب)').setMinValue(1).setMaxValue(3650))
    .addBooleanOption(adminOption))
  .addSubcommand((s) => s.setName('add-delay').setDescription('رتبة بعد مدة من الدخول')
    .addRoleOption(roleOption)
    .addIntegerOption((o) => o.setName('amount').setDescription('المدة').setRequired(true).setMinValue(1).setMaxValue(10000))
    .addStringOption((o) => o.setName('unit').setDescription('الوحدة').setRequired(true).addChoices(
      { name: 'دقيقة', value: 'm' }, { name: 'ساعة', value: 'h' }, { name: 'يوم', value: 'd' },
    ))
    .addBooleanOption(adminOption))
  .addSubcommand((s) => s.setName('remove').setDescription('إزالة رتبة من القائمة')
    .addRoleOption(roleOption)
    .addStringOption((o) => o.setName('type').setDescription('سيبها فاضية للإزالة من الكل').addChoices(...TYPE_CHOICES)))
  .addSubcommand((s) => s.setName('toggle').setDescription('تشغيل أو إيقاف نوع')
    .addStringOption((o) => o.setName('type').setDescription('النوع').setRequired(true).addChoices(...TYPE_CHOICES))
    .addBooleanOption((o) => o.setName('enabled').setDescription('True تشغيل / False إيقاف').setRequired(true)))
  .addSubcommand((s) => s.setName('list').setDescription('عرض الإعدادات والرتب'))
  .addSubcommand((s) => s.setName('test').setDescription('اختبار القواعد على عضو')
    .addUserOption((o) => o.setName('member').setDescription('العضو (الافتراضي: أنت)'))
    .addBooleanOption((o) => o.setName('apply').setDescription('True: ادي الرتب فعلاً')));

module.exports = { command, TYPE_CHOICES };
