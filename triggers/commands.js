const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType } = require('discord.js');

const TYPES = [
  { name: 'رسالة معينة', value: 'message' },
  { name: 'زرار', value: 'button' },
  { name: 'رياكشن', value: 'reaction' },
  { name: 'عدد رسايل', value: 'count' },
  { name: 'وقت في الفويس', value: 'voice' },
  { name: 'Boost', value: 'boost' },
  { name: 'رتبة تانية', value: 'hasrole' },
  { name: 'رابط دعوة', value: 'invite' },
];

const role = (o) => o.setName('role').setDescription('الرتبة اللي هياخدها').setRequired(true);
const channel = (o) => o.setName('channel').setDescription('الروم')
  .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement);
const removable = (o) => o.setName('removable').setDescription('يقدر يشيلها عن نفسه؟');

const command = new SlashCommandBuilder()
  .setName('roletrigger')
  .setDescription('رتب تلقائية حسب تصرف العضو')
  .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('message').setDescription('رتبة لما يكتب رسالة معينة')
    .addRoleOption(role)
    .addStringOption((o) => o.setName('text').setDescription('الرسالة').setRequired(true).setMaxLength(200))
    .addStringOption((o) => o.setName('match').setDescription('الافتراضي: مطابقة تامة')
      .addChoices({ name: 'مطابقة تامة', value: 'exact' }, { name: 'تحتوي عليها', value: 'contains' }))
    .addChannelOption(channel))
  .addSubcommand((s) => s.setName('button').setDescription('ينشر رسالة فيها زرار')
    .addRoleOption(role)
    .addChannelOption((o) => channel(o).setRequired(true))
    .addStringOption((o) => o.setName('text').setDescription('نص الرسالة').setRequired(true).setMaxLength(1500))
    .addStringOption((o) => o.setName('label').setDescription('اسم الزرار').setMaxLength(80))
    .addBooleanOption(removable))
  .addSubcommand((s) => s.setName('reaction').setDescription('رتبة لما يعمل رياكشن على رسالة')
    .addRoleOption(role)
    .addStringOption((o) => o.setName('message_link').setDescription('Copy Message Link').setRequired(true))
    .addStringOption((o) => o.setName('emoji').setDescription('الإيموجي').setRequired(true))
    .addBooleanOption(removable))
  .addSubcommand((s) => s.setName('count').setDescription('رتبة بعد عدد رسايل').addRoleOption(role)
    .addIntegerOption((o) => o.setName('amount').setDescription('عدد الرسايل').setRequired(true).setMinValue(1)))
  .addSubcommand((s) => s.setName('voice').setDescription('رتبة بعد وقت في الفويس').addRoleOption(role)
    .addIntegerOption((o) => o.setName('minutes').setDescription('الدقايق').setRequired(true).setMinValue(1)))
  .addSubcommand((s) => s.setName('boost').setDescription('رتبة لمن يعمل Boost').addRoleOption(role))
  .addSubcommand((s) => s.setName('hasrole').setDescription('لما ياخد رتبة ياخد معاها رتبة')
    .addRoleOption(role)
    .addRoleOption((o) => o.setName('source').setDescription('الرتبة المطلوبة').setRequired(true)))
  .addSubcommand((s) => s.setName('invite').setDescription('رتبة حسب رابط الدعوة').addRoleOption(role)
    .addStringOption((o) => o.setName('code').setDescription('الرابط أو الكود').setRequired(true)))
  .addSubcommand((s) => s.setName('list').setDescription('عرض القواعد'))
  .addSubcommand((s) => s.setName('remove').setDescription('حذف قاعدة')
    .addIntegerOption((o) => o.setName('id').setDescription('الرقم من list').setRequired(true)))
  .addSubcommand((s) => s.setName('toggle').setDescription('تشغيل أو إيقاف نوع')
    .addStringOption((o) => o.setName('type').setDescription('النوع').setRequired(true).addChoices(...TYPES))
    .addBooleanOption((o) => o.setName('enabled').setDescription('تشغيل؟').setRequired(true)));

module.exports = { command, TYPES };
