const { SlashCommandBuilder, InteractionContextType, ChannelType } = require('discord.js');

const voiceChannel = (name, description, required = true) => (option) =>
  option.setName(name).setDescription(description).setRequired(required).addChannelTypes(ChannelType.GuildVoice);
const categoryChannel = (name, description, required = true) => (option) =>
  option.setName(name).setDescription(description).setRequired(required).addChannelTypes(ChannelType.GuildCategory);
const member = (name = 'member', description = 'العضو المستهدف') => (option) =>
  option.setName(name).setDescription(description).setRequired(true);

const command = new SlashCommandBuilder()
  .setName('voice')
  .setDescription('إعداد وإدارة الرومات الصوتية المؤقتة')
  .setContexts(InteractionContextType.Guild)
  .addSubcommandGroup((group) => group.setName('setup').setDescription('إعداد النظام'))
  .addSubcommandGroup((group) => group.setName('room').setDescription('التحكم في رومك المؤقتة')
    .addSubcommand((sub) => sub.setName('rename').setDescription('تغيير اسم الروم').addStringOption((o) => o.setName('name').setDescription('الاسم الجديد').setRequired(true).setMaxLength(100)))
    .addSubcommand((sub) => sub.setName('limit').setDescription('تحديد الحد الأقصى (0 لإلغاء الحد)').addIntegerOption((o) => o.setName('members').setDescription('من 0 إلى 99').setRequired(true).setMinValue(0).setMaxValue(99)))
    .addSubcommand((sub) => sub.setName('visibility').setDescription('جعل الروم عامة أو خاصة').addStringOption((o) => o.setName('mode').setDescription('الظهور').setRequired(true).addChoices({ name: 'عامة', value: 'public' }, { name: 'خاصة', value: 'private' })))
    .addSubcommand((sub) => sub.setName('lock').setDescription('قفل الروم أو فتحها').addStringOption((o) => o.setName('mode').setDescription('الحالة').setRequired(true).addChoices({ name: 'قفل', value: 'lock' }, { name: 'فتح', value: 'unlock' })))
    .addSubcommand((sub) => sub.setName('allow').setDescription('السماح لعضو بدخول الروم').addUserOption(member()))
    .addSubcommand((sub) => sub.setName('deny').setDescription('منع عضو من دخول الروم').addUserOption(member()))
    .addSubcommand((sub) => sub.setName('transfer').setDescription('نقل ملكية الروم').addUserOption(member()))
    .addSubcommand((sub) => sub.setName('mute').setDescription('كتم عضو في الروم').addUserOption(member()))
    .addSubcommand((sub) => sub.setName('unmute').setDescription('إلغاء كتم عضو في الروم').addUserOption(member()))
    .addSubcommand((sub) => sub.setName('kick').setDescription('إخراج عضو من الروم').addUserOption(member()))
    .addSubcommand((sub) => sub.setName('bitrate').setDescription('تحديد معدل نقل الصوت بالكيلوبت').addIntegerOption((o) => o.setName('kbps').setDescription('من 8 وحتى حد السيرفر').setRequired(true).setMinValue(8).setMaxValue(384)))
    .addSubcommand((sub) => sub.setName('count').setDescription('عرض عدد الموجودين في الروم'))
    .addSubcommand((sub) => sub.setName('panel').setDescription('عرض لوحة الأزرار الخاصة برومك')))
  .addSubcommandGroup((group) => group.setName('system').setDescription('إدارة النظام والرومات المؤقتة')
    .addSubcommand((sub) => sub.setName('list').setDescription('عرض الرومات المؤقتة النشطة'))
    .addSubcommand((sub) => sub.setName('cleanup').setDescription('تنظيف الرومات الفارغة والبيانات القديمة'))
    .addSubcommand((sub) => sub.setName('delete-all').setDescription('حذف جميع الرومات المؤقتة النشطة'))
    .addSubcommand((sub) => sub.setName('reset').setDescription('حذف الرومات وإعادة ضبط إعدادات النظام')));

const setup = command.options.find((option) => option.name === 'setup');
setup
  .addSubcommand((sub) => sub.setName('trigger').setDescription('تحديد روم الدخول لإنشاء روم مؤقتة').addChannelOption(voiceChannel('channel', 'روم صوتية مخصصة لإنشاء الرومات')))
  .addSubcommand((sub) => sub.setName('category').setDescription('تحديد Category موجودة أو الإنشاء التلقائي')
    .addStringOption((o) => o.setName('mode').setDescription('طريقة اختيار Category').setRequired(true).addChoices({ name: 'Category موجودة', value: 'existing' }, { name: 'إنشاء تلقائي', value: 'auto' }))
    .addChannelOption(categoryChannel('category', 'Category الموجودة (للوضع الموجود)', false)))
  .addSubcommand((sub) => sub.setName('default-name').setDescription('تحديد الاسم الافتراضي للرومات').addStringOption((o) => o.setName('name').setDescription('استخدم {user} لإضافة اسم العضو').setRequired(true).setMaxLength(90)))
  .addSubcommand((sub) => sub.setName('customize').setDescription('تخصيص رسالة لوحة التحكم وأزرارها')
    .addStringOption((o) => o.setName('message').setDescription('رسالة اللوحة؛ {owner} و{room} و{members} متاحة').setRequired(true).setMaxLength(1500))
    .addStringOption((o) => o.setName('lock-label').setDescription('اسم زر القفل/الفتح').setMaxLength(80))
    .addStringOption((o) => o.setName('visibility-label').setDescription('اسم زر العام/الخاص').setMaxLength(80))
    .addStringOption((o) => o.setName('count-label').setDescription('اسم زر عدد الأعضاء').setMaxLength(80))
    .addStringOption((o) => o.setName('rename-label').setDescription('اسم زر تغيير الاسم').setMaxLength(80)))
  .addSubcommand((sub) => sub.setName('staff-role').setDescription('السماح أو إزالة رتبة إدارية للنظام')
    .addStringOption((o) => o.setName('action').setDescription('العملية').setRequired(true).addChoices({ name: 'إضافة', value: 'add' }, { name: 'إزالة', value: 'remove' }))
    .addRoleOption((o) => o.setName('role').setDescription('الرتبة').setRequired(true)))
  .addSubcommand((sub) => sub.setName('enable').setDescription('تشغيل النظام بعد اكتمال الإعداد'))
  .addSubcommand((sub) => sub.setName('disable').setDescription('إيقاف إنشاء رومات جديدة'))
  .addSubcommand((sub) => sub.setName('status').setDescription('عرض حالة الإعدادات'));

module.exports = { command };
