const { SlashCommandBuilder, InteractionContextType, ChannelType } = require('discord.js');

const ruleId = (o) => o.setName('rule_id').setDescription('رقم الرد التلقائي').setRequired(true).setMinValue(1);
const command = new SlashCommandBuilder()
  .setName('autoreply')
  .setDescription('إدارة الردود التلقائية للكلمات والعبارات')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('create').setDescription('إضافة رد تلقائي جديد')
    .addStringOption((o) => o.setName('name').setDescription('اسم فريد بالإنجليزية مثل welcome').setRequired(true).setMinLength(1).setMaxLength(32))
    .addStringOption((o) => o.setName('triggers').setDescription('الكلمات مفصولة بفواصل، بحد أقصى 20').setRequired(true).setMaxLength(1000))
    .addStringOption((o) => o.setName('match').setDescription('طريقة مطابقة الرسالة').setRequired(true).addChoices(
      { name: 'تطابق كامل', value: 'exact' }, { name: 'احتواء نصي', value: 'contains' }, { name: 'عبارة كاملة ضمن النص', value: 'phrase' }))
    .addStringOption((o) => o.setName('type').setDescription('نص عادي أو Embed').setRequired(true).addChoices(
      { name: 'نص', value: 'text' }, { name: 'Embed', value: 'embed' }))
    .addStringOption((o) => o.setName('response').setDescription('نص الرد أو وصف الـ Embed').setRequired(true).setMaxLength(4000))
    .addStringOption((o) => o.setName('title').setDescription('عنوان الـ Embed (اختياري)').setMaxLength(256))
    .addStringOption((o) => o.setName('color').setDescription('لون Embed مثل #5865F2').setMaxLength(7))
    .addIntegerOption((o) => o.setName('cooldown').setDescription('مهلة للشخص نفسه بالثواني (0 إلى 86400)').setMinValue(0).setMaxValue(86400)))
  .addSubcommand((s) => s.setName('edit').setDescription('تعديل رد تلقائي موجود')
    .addIntegerOption(ruleId)
    .addStringOption((o) => o.setName('triggers').setDescription('الكلمات مفصولة بفواصل').setMaxLength(1000))
    .addStringOption((o) => o.setName('match').setDescription('طريقة المطابقة').addChoices(
      { name: 'تطابق كامل', value: 'exact' }, { name: 'احتواء نصي', value: 'contains' }, { name: 'عبارة كاملة ضمن النص', value: 'phrase' }))
    .addStringOption((o) => o.setName('type').setDescription('نوع الرد').addChoices({ name: 'نص', value: 'text' }, { name: 'Embed', value: 'embed' }))
    .addStringOption((o) => o.setName('response').setDescription('النص أو وصف الـ Embed').setMaxLength(4000))
    .addStringOption((o) => o.setName('title').setDescription('عنوان الـ Embed').setMaxLength(256))
    .addStringOption((o) => o.setName('color').setDescription('لون Embed مثل #5865F2').setMaxLength(7))
    .addIntegerOption((o) => o.setName('cooldown').setDescription('المهلة بالثواني (0 إلى 86400)').setMinValue(0).setMaxValue(86400)))
  .addSubcommand((s) => s.setName('delete').setDescription('حذف رد تلقائي')
    .addIntegerOption(ruleId))
  .addSubcommand((s) => s.setName('list').setDescription('عرض جميع الردود التلقائية'))
  .addSubcommand((s) => s.setName('toggle').setDescription('تشغيل أو تعطيل رد معين')
    .addIntegerOption(ruleId)
    .addBooleanOption((o) => o.setName('enabled').setDescription('تشغيل الرد').setRequired(true)))
  .addSubcommand((s) => s.setName('channel').setDescription('تحديد رومات السماح أو الاستثناء')
    .addIntegerOption(ruleId)
    .addStringOption((o) => o.setName('action').setDescription('إضافة أو إزالة القيد').setRequired(true).addChoices(
      { name: 'إضافة', value: 'add' }, { name: 'إزالة', value: 'remove' }))
    .addStringOption((o) => o.setName('policy').setDescription('الروم المسموح أو المستثنى').setRequired(true).addChoices(
      { name: 'يعمل فقط في هذه الرومات', value: 'include' }, { name: 'استثناء هذه الرومات', value: 'exclude' }))
    .addChannelOption((o) => o.setName('channel').setDescription('الروم').setRequired(true).addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
  .addSubcommand((s) => s.setName('role').setDescription('تحديد الرتب المسموحة أو المستثناة')
    .addIntegerOption(ruleId)
    .addStringOption((o) => o.setName('action').setDescription('إضافة أو إزالة القيد').setRequired(true).addChoices(
      { name: 'إضافة', value: 'add' }, { name: 'إزالة', value: 'remove' }))
    .addStringOption((o) => o.setName('policy').setDescription('الرتبة المسموحة أو المستثناة').setRequired(true).addChoices(
      { name: 'السماح لهذه الرتبة (قائمة سماح)', value: 'allow' }, { name: 'استثناء هذه الرتبة', value: 'exclude' }))
    .addRoleOption((o) => o.setName('role').setDescription('الرتبة').setRequired(true)))
  .addSubcommand((s) => s.setName('test').setDescription('معاينة رد قبل تشغيله (خاصة بك فقط)')
    .addIntegerOption(ruleId)
    .addStringOption((o) => o.setName('message').setDescription('رسالة تجريبية لاختبار المطابقة').setRequired(true).setMaxLength(2000)))
  .addSubcommand((s) => s.setName('system').setDescription('تشغيل أو إيقاف النظام بالكامل')
    .addBooleanOption((o) => o.setName('enabled').setDescription('حالة النظام').setRequired(true)))
  .addSubcommand((s) => s.setName('settings').setDescription('عرض إعدادات النظام وعدد القواعد'));

module.exports = { command };
