const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType } = require('discord.js');

const KEYS = [['كل أوامر الإشراف', 'all'], ['التحذير', 'warn'], ['إدارة التحذيرات', 'warnings'], ['الطرد', 'kick'],
  ['الحظر وفكه', 'ban'], ['الإسكات المؤقت', 'timeout'], ['حذف الرسائل', 'purge'], ['قفل الرومات', 'lock'], ['منع الكتابة', 'mute']]
  .map(([name, value]) => ({ name, value }));
const RULE_ACTIONS = [['Timeout', 'timeout'], ['طرد', 'kick'], ['حظر', 'ban'], ['إضافة رتبة', 'add_role'],
  ['إزالة رتبة', 'remove_role'], ['استبدال رتبة محددة بأخرى', 'swap_role'], ['إزالة أعلى رتبة وإعطاء أخرى', 'replace_top']]
  .map(([name, value]) => ({ name, value }));

const base = (name, description) => new SlashCommandBuilder().setName(name).setDescription(description)
  .setContexts(InteractionContextType.Guild);
const member = (required = true) => (o) => o.setName('member').setDescription('العضو').setRequired(required);
const reason = (o) => o.setName('reason').setDescription('السبب').setMaxLength(400);
const duration = (required = false) => (o) => o.setName('duration').setDescription('المدة مثل 30m أو 2h أو 7d').setRequired(required);
const channel = (o) => o.setName('channel').setDescription('الروم (الافتراضي: الحالي)')
  .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildForum);
const id = (o) => o.setName('id').setDescription('الرقم').setRequired(true).setMinValue(1);

// خيارات القاعدة (مشتركة بين add و edit)
const ruleOptions = (s, required) => s
  .addIntegerOption((o) => o.setName('count').setDescription('عدد التحذيرات').setRequired(required).setMinValue(1).setMaxValue(100))
  .addStringOption((o) => o.setName('action').setDescription('الإجراء').setRequired(required).addChoices(...RULE_ACTIONS))
  .addStringOption(duration())
  .addRoleOption((o) => o.setName('role').setDescription('الرتبة المضافة أو المزالة (أو القديمة عند الاستبدال)'))
  .addRoleOption((o) => o.setName('new_role').setDescription('الرتبة الجديدة عند الاستبدال'));

const commands = [
  base('warn', 'تحذير عضو').addUserOption(member()).addStringOption(reason),
  base('warnings', 'إدارة التحذيرات')
    .addSubcommand((s) => s.setName('list').setDescription('تحذيرات عضو').addUserOption(member())
      .addIntegerOption((o) => o.setName('page').setDescription('الصفحة').setMinValue(1)))
    .addSubcommand((s) => s.setName('remove').setDescription('حذف تحذير برقمه').addIntegerOption(id))
    .addSubcommand((s) => s.setName('clear').setDescription('مسح كل تحذيرات عضو').addUserOption(member()).addStringOption(reason)),
  base('kick', 'طرد عضو').addUserOption(member()).addStringOption(reason),
  base('ban', 'حظر عضو').addUserOption(member()).addStringOption(reason).addStringOption(duration())
    .addIntegerOption((o) => o.setName('delete_days').setDescription('حذف رسائل آخر كم يوم').setMinValue(0).setMaxValue(7)),
  base('unban', 'فك الحظر').addStringOption((o) => o.setName('user_id').setDescription('ID المستخدم').setRequired(true))
    .addStringOption(reason),
  base('timeout', 'إسكات عضو مؤقتًا').addUserOption(member()).addStringOption(duration(true)).addStringOption(reason),
  base('untimeout', 'إلغاء الإسكات المؤقت').addUserOption(member()).addStringOption(reason),
  base('purge', 'حذف عدد من الرسائل')
    .addIntegerOption((o) => o.setName('amount').setDescription('العدد').setRequired(true).setMinValue(1).setMaxValue(100))
    .addUserOption(member(false)).addStringOption(reason),
  base('lock', 'قفل الروم').addChannelOption(channel).addStringOption(duration()).addStringOption(reason),
  base('unlock', 'فتح الروم').addChannelOption(channel).addStringOption(reason),
  base('mute', 'منع عضو من الكتابة في روم').addUserOption(member()).addChannelOption(channel)
    .addStringOption(duration()).addStringOption(reason),
  base('unmute', 'إتاحة الكتابة لعضو').addUserOption(member()).addChannelOption(channel).addStringOption(reason),
  base('modhistory', 'سجل العقوبات والإجراءات').addUserOption(member(false)),
  base('modperms', 'الرتب المسموح لها بالإشراف').setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) => s.setName('add').setDescription('السماح لرتبة')
      .addRoleOption((o) => o.setName('role').setDescription('الرتبة').setRequired(true))
      .addStringOption((o) => o.setName('command').setDescription('الأمر').setRequired(true).addChoices(...KEYS)))
    .addSubcommand((s) => s.setName('remove').setDescription('سحب السماح')
      .addRoleOption((o) => o.setName('role').setDescription('الرتبة').setRequired(true))
      .addStringOption((o) => o.setName('command').setDescription('الأمر').setRequired(true).addChoices(...KEYS)))
    .addSubcommand((s) => s.setName('list').setDescription('عرض الرتب المسموحة')),
  base('warnrules', 'العقوبات التلقائية (للمالك)').setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) => ruleOptions(s.setName('add').setDescription('إنشاء قاعدة'), true))
    .addSubcommand((s) => ruleOptions(s.setName('edit').setDescription('تعديل قاعدة').addIntegerOption(id), false))
    .addSubcommand((s) => s.setName('remove').setDescription('حذف قاعدة').addIntegerOption(id))
    .addSubcommand((s) => s.setName('list').setDescription('عرض القواعد'))
    .addSubcommand((s) => s.setName('toggle').setDescription('تشغيل أو تعطيل العقوبات التلقائية')
      .addBooleanOption((o) => o.setName('enabled').setDescription('تشغيل؟').setRequired(true))),
];

module.exports = { commands, KEYS, RULE_ACTIONS };
