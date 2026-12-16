const { SlashCommandBuilder, InteractionContextType, ChannelType } = require('discord.js');
const ACTIONS = [
  { name: 'إضافة', value: 'add' },
  { name: 'إزالة', value: 'remove' },
  { name: 'عرض', value: 'list' },
];
const command = new SlashCommandBuilder()
  .setName('levels')
  .setDescription('المستويات والخبرة وبطاقة الرتبة')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('rank').setDescription('عرض بطاقة مستواك أو مستوى عضو')
    .addUserOption((o) => o.setName('member').setDescription('العضو (الافتراضي: أنت)')))
  .addSubcommand((s) => s.setName('leaderboard').setDescription('ترتيب أعلى الأعضاء حسب XP')
    .addIntegerOption((o) => o.setName('page').setDescription('رقم الصفحة').setMinValue(1).setMaxValue(100)))
  .addSubcommand((s) => s.setName('toggle').setDescription('تشغيل أو إيقاف احتساب الخبرة')
    .addBooleanOption((o) => o.setName('enabled').setDescription('تشغيل النظام؟').setRequired(true)))
  .addSubcommand((s) => s.setName('settings').setDescription('ضبط إعدادات اكتساب XP')
    .addIntegerOption((o) => o.setName('min_xp').setDescription('أقل XP عشوائيًا لكل رسالة').setMinValue(1).setMaxValue(10000))
    .addIntegerOption((o) => o.setName('max_xp').setDescription('أعلى XP عشوائيًا لكل رسالة').setMinValue(1).setMaxValue(10000))
    .addIntegerOption((o) => o.setName('cooldown').setDescription('فترة الانتظار بالثواني').setMinValue(0).setMaxValue(86400))
    .addIntegerOption((o) => o.setName('min_length').setDescription('أقل عدد أحرف مفيدة').setMinValue(1).setMaxValue(500))
    .addIntegerOption((o) => o.setName('repeat_minutes').setDescription('منع تكرار النص خلال دقائق (0 لتعطيله)').setMinValue(0).setMaxValue(1440))
    .addBooleanOption((o) => o.setName('remove_previous').setDescription('إزالة مكافآت المستوى الأقل عند منح الجديدة')))
  .addSubcommand((s) => s.setName('threshold').setDescription('تخصيص إجمالي XP المطلوب لكل مستوى')
    .addStringOption((o) => o.setName('action').setDescription('العملية').setRequired(true).addChoices(...[
      { name: 'تحديد', value: 'set' }, { name: 'إرجاع الافتراضي', value: 'remove' }, { name: 'عرض', value: 'list' },
    ]))
    .addIntegerOption((o) => o.setName('level').setDescription('المستوى من 1 إلى 1000').setMinValue(1).setMaxValue(1000))
    .addIntegerOption((o) => o.setName('xp').setDescription('إجمالي XP اللازم للوصول لهذا المستوى').setMinValue(1).setMaxValue(1000000000)))
  .addSubcommand((s) => s.setName('xp').setDescription('منح أو سحب XP يدويًا من عضو')
    .addStringOption((o) => o.setName('action').setDescription('العملية').setRequired(true).addChoices(
      { name: 'منح', value: 'add' }, { name: 'سحب', value: 'remove' },
    ))
    .addUserOption((o) => o.setName('member').setDescription('العضو').setRequired(true))
    .addIntegerOption((o) => o.setName('amount').setDescription('مقدار XP').setRequired(true).setMinValue(1).setMaxValue(1000000))
    .addStringOption((o) => o.setName('reason').setDescription('سبب العملية').setMaxLength(200)))
  .addSubcommand((s) => s.setName('channel').setDescription('إدارة الرومات المستثناة')
    .addStringOption((o) => o.setName('action').setDescription('العملية').setRequired(true).addChoices(...ACTIONS))
    .addChannelOption((o) => o.setName('channel').setDescription('الروم').addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
  .addSubcommand((s) => s.setName('role').setDescription('إعداد XP الإضافي أو استثناء الرتب')
    .addStringOption((o) => o.setName('action').setDescription('العملية').setRequired(true).addChoices(
      { name: 'تعيين XP إضافي', value: 'bonus' }, { name: 'استثناء', value: 'exclude' },
      { name: 'مسح إعداد الرتبة', value: 'clear' }, { name: 'عرض الإعدادات', value: 'list' },
    ))
    .addRoleOption((o) => o.setName('role').setDescription('الرتبة'))
    .addIntegerOption((o) => o.setName('bonus').setDescription('XP إضافي ثابت لكل رسالة').setMinValue(0).setMaxValue(10000)))
  .addSubcommand((s) => s.setName('reward').setDescription('إدارة رتب مكافآت المستويات')
    .addStringOption((o) => o.setName('action').setDescription('العملية').setRequired(true).addChoices(...ACTIONS))
    .addIntegerOption((o) => o.setName('level').setDescription('المستوى').setMinValue(1).setMaxValue(1000))
    .addRoleOption((o) => o.setName('role').setDescription('رتبة المكافأة')))
  .addSubcommand((s) => s.setName('card').setDescription('تخصيص بطاقة الرتبة')
    .addStringOption((o) => o.setName('action').setDescription('ما تريد تخصيصه').setRequired(true).addChoices(
      { name: 'اللون الأساسي', value: 'primary' }, { name: 'اللون الثانوي', value: 'secondary' },
      { name: 'الخط', value: 'font' }, { name: 'الخلفية', value: 'background' }, { name: 'مسح الخلفية', value: 'clear_background' },
    ))
    .addStringOption((o) => o.setName('color').setDescription('لون HEX مثل #8B5CF6').setMaxLength(7))
    .addStringOption((o) => o.setName('font').setDescription('الخط').addChoices(
      { name: 'DejaVu Sans', value: 'dejavu' }, { name: 'Great Vibes', value: 'greatvibes' },
    ))
    .addAttachmentOption((o) => o.setName('image').setDescription('ارفع صورة للخلفية (PNG/JPG/WebP، حتى 8MB)')))
  .addSubcommand((s) => s.setName('stats').setDescription('عرض إحصائيات نظام المستويات'));

module.exports = { command, ACTIONS };
