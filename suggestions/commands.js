const {
  SlashCommandBuilder, InteractionContextType, ChannelType,
} = require('discord.js');

const suggestionId = (option) => option.setName('id').setDescription('رقم المقترح').setRequired(true).setMinValue(1);

const command = new SlashCommandBuilder()
  .setName('suggestion')
  .setDescription('إرسال المقترحات ومراجعتها والتصويت عليها')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) => sub.setName('submit').setDescription('إرسال مقترح جديد')
    .addStringOption((option) => option.setName('title').setDescription('عنوان المقترح').setRequired(true).setMaxLength(180))
    .addStringOption((option) => option.setName('details').setDescription('اشرح المقترح بالتفصيل').setRequired(true).setMaxLength(3000)))
  .addSubcommand((sub) => sub.setName('list').setDescription('عرض أحدث المقترحات'))
  .addSubcommand((sub) => sub.setName('view').setDescription('عرض تفاصيل مقترح')
    .addIntegerOption(suggestionId))
  .addSubcommand((sub) => sub.setName('configure').setDescription('إعداد النظام (Administrator فقط)')
    .addBooleanOption((option) => option.setName('enabled').setDescription('تشغيل أو إيقاف استقبال المقترحات'))
    .addChannelOption((option) => option.setName('channel').setDescription('روم استقبال الاقتراحات').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addBooleanOption((option) => option.setName('clear_channel').setDescription('إزالة روم استقبال الاقتراحات'))
    .addChannelOption((option) => option.setName('results_channel').setDescription('روم اختيارية لإعلانات قرارات الاقتراحات').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addBooleanOption((option) => option.setName('clear_results_channel').setDescription('إزالة روم النتائج الحالية'))
    .addRoleOption((option) => option.setName('reviewer_role').setDescription('رتبة مراجعي المقترحات'))
    .addBooleanOption((option) => option.setName('clear_reviewer_role').setDescription('إزالة رتبة المراجعين الحالية'))
    .addStringOption((option) => option.setName('message').setDescription('نص مرفق بمنشور الاقتراح؛ المتغيرات: {user} و{id}').setMaxLength(1500))
    .addBooleanOption((option) => option.setName('reset_message').setDescription('إرجاع نص المنشور إلى الافتراضي')))
  .addSubcommand((sub) => sub.setName('settings').setDescription('عرض إعدادات الاقتراحات الحالية'))
  .addSubcommand((sub) => sub.setName('reset').setDescription('إعادة إعدادات الاقتراحات الافتراضية'))
  .addSubcommand((sub) => sub.setName('review').setDescription('تغيير حالة مقترح (الإدارة أو المراجعون)')
    .addIntegerOption(suggestionId)
    .addStringOption((option) => option.setName('status').setDescription('الحالة الجديدة').setRequired(true)
      .addChoices(
        { name: 'قيد الانتظار', value: 'pending' },
        { name: 'قيد المراجعة', value: 'review' },
        { name: 'مقبول', value: 'accepted' },
        { name: 'مرفوض', value: 'rejected' },
      ))
    .addStringOption((option) => option.setName('reason').setDescription('سبب أو توضيح اختياري').setMaxLength(500)))
  .addSubcommand((sub) => sub.setName('reply').setDescription('إضافة رد إداري إلى المقترح')
    .addIntegerOption(suggestionId)
    .addStringOption((option) => option.setName('text').setDescription('نص الرد أو التوضيح').setRequired(true).setMaxLength(1500)))
  .addSubcommand((sub) => sub.setName('close').setDescription('إغلاق التصويت على مقترح (Administrator فقط)')
    .addIntegerOption(suggestionId))
  .addSubcommand((sub) => sub.setName('delete').setDescription('إخفاء مقترح دون حذفه نهائيًا (Administrator فقط)')
    .addIntegerOption(suggestionId)
    .addStringOption((option) => option.setName('reason').setDescription('سبب الإخفاء').setMaxLength(300)));

module.exports = { command };
