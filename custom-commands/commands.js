const { SlashCommandBuilder, InteractionContextType, ChannelType } = require('discord.js');

const nameOption = (required = true) => (o) => o.setName('name').setDescription('اسم الأمر المخصص بالإنجليزية').setRequired(required).setMinLength(1).setMaxLength(32);
const commandName = (required = true) => (o) => o.setName('command').setDescription('اسم الأمر المخصص').setRequired(required).setMinLength(1).setMaxLength(32);
const command = new SlashCommandBuilder()
  .setName('custom')
  .setDescription('إنشاء وإدارة أوامر السيرفر المخصصة')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('create').setDescription('إنشاء أمر مخصص جديد')
    .addStringOption(nameOption())
    .addStringOption((o) => o.setName('description').setDescription('وصف الأمر في قائمة Slash').setRequired(true).setMaxLength(100))
    .addStringOption((o) => o.setName('response').setDescription('نص الرد أو وصف الـ Embed').setRequired(true).setMaxLength(4000))
    .addStringOption((o) => o.setName('type').setDescription('صيغة الرد').setRequired(true).addChoices(
      { name: 'نص', value: 'text' }, { name: 'Embed', value: 'embed' }))
    .addStringOption((o) => o.setName('input').setDescription('المدخل المطلوب عند تشغيل الأمر').setRequired(true).addChoices(
      { name: 'بدون مدخل', value: 'none' }, { name: 'نص', value: 'text' }, { name: 'عضو', value: 'member' }))
    .addBooleanOption((o) => o.setName('admin_only').setDescription('السماح للإدارة فقط'))
    .addIntegerOption((o) => o.setName('cooldown').setDescription('مهلة الاستخدام بالثواني (0 إلى 86400)').setMinValue(0).setMaxValue(86400))
    .addStringOption((o) => o.setName('title').setDescription('عنوان Embed اختياري').setMaxLength(256))
    .addStringOption((o) => o.setName('color').setDescription('لون HEX مثل #5865F2').setMaxLength(7)))
  .addSubcommand((s) => s.setName('edit').setDescription('تعديل إعدادات أمر مخصص')
    .addStringOption(commandName())
    .addStringOption((o) => o.setName('new_name').setDescription('اسم جديد للأمر').setMinLength(1).setMaxLength(32))
    .addStringOption((o) => o.setName('description').setDescription('الوصف الجديد').setMaxLength(100))
    .addStringOption((o) => o.setName('response').setDescription('الرد الجديد أو وصف Embed').setMaxLength(4000))
    .addStringOption((o) => o.setName('type').setDescription('صيغة الرد').addChoices(
      { name: 'نص', value: 'text' }, { name: 'Embed', value: 'embed' }))
    .addStringOption((o) => o.setName('input').setDescription('نوع المدخل').addChoices(
      { name: 'بدون مدخل', value: 'none' }, { name: 'نص', value: 'text' }, { name: 'عضو', value: 'member' }))
    .addBooleanOption((o) => o.setName('admin_only').setDescription('الإدارة فقط'))
    .addIntegerOption((o) => o.setName('cooldown').setDescription('المهلة بالثواني (0 إلى 86400)').setMinValue(0).setMaxValue(86400))
    .addStringOption((o) => o.setName('title').setDescription('عنوان Embed').setMaxLength(256))
    .addStringOption((o) => o.setName('color').setDescription('لون HEX مثل #5865F2').setMaxLength(7)))
  .addSubcommand((s) => s.setName('delete').setDescription('حذف أمر مخصص')
    .addStringOption(commandName()))
  .addSubcommand((s) => s.setName('list').setDescription('عرض الأوامر المخصصة'))
  .addSubcommand((s) => s.setName('permissions').setDescription('إضافة أو إزالة رتبة مسموح لها باستخدام الأمر')
    .addStringOption(commandName())
    .addStringOption((o) => o.setName('action').setDescription('العملية').setRequired(true).addChoices(
      { name: 'إضافة سماح', value: 'add' }, { name: 'إزالة سماح', value: 'remove' }))
    .addRoleOption((o) => o.setName('role').setDescription('الرتبة المسموح لها').setRequired(true)))
  .addSubcommand((s) => s.setName('channel').setDescription('تحديد الرومات المسموحة أو المستثناة')
    .addStringOption(commandName())
    .addStringOption((o) => o.setName('action').setDescription('العملية').setRequired(true).addChoices(
      { name: 'إضافة', value: 'add' }, { name: 'إزالة', value: 'remove' }))
    .addStringOption((o) => o.setName('policy').setDescription('نوع قيد الروم').setRequired(true).addChoices(
      { name: 'يعمل فقط في هذه الرومات', value: 'include' }, { name: 'استثناء هذه الرومات', value: 'exclude' }))
    .addChannelOption((o) => o.setName('channel').setDescription('الروم').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
  .addSubcommand((s) => s.setName('test').setDescription('معاينة رد الأمر بشكل خاص قبل تشغيله')
    .addStringOption(commandName())
    .addStringOption((o) => o.setName('text').setDescription('نص تجريبي إذا كان الأمر يستقبل نصًا').setMaxLength(1000))
    .addUserOption((o) => o.setName('member').setDescription('عضو تجريبي إذا كان الأمر يستقبل عضوًا')))
  .addSubcommand((s) => s.setName('toggle').setDescription('تشغيل أمر أو تعطيله')
    .addStringOption(commandName())
    .addBooleanOption((o) => o.setName('enabled').setDescription('تشغيل الأمر').setRequired(true)))
  .addSubcommand((s) => s.setName('settings').setDescription('عرض إعدادات أمر أو ملخص النظام')
    .addStringOption(commandName(false)))
  .addSubcommand((s) => s.setName('prefix').setDescription('ضبط البادئة الاختيارية للأوامر النصية')
    .addStringOption((o) => o.setName('action').setDescription('تعيين البادئة أو إيقافها').setRequired(true).addChoices(
      { name: 'تعيين', value: 'set' }, { name: 'إيقاف', value: 'clear' }))
    .addStringOption((o) => o.setName('value').setDescription('بادئة من 1 إلى 5 رموز مثل ! أو ?').setMaxLength(5)));

module.exports = { command };
