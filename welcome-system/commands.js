const { SlashCommandBuilder, PermissionFlagsBits, InteractionContextType, ChannelType } = require('discord.js');

const command = new SlashCommandBuilder()
  .setName('welcome')
  .setDescription('إعداد وإدارة رسائل الترحيب')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) => sub.setName('setchannel').setDescription('تحديد روم الترحيب')
    .addChannelOption((option) => option.setName('channel').setDescription('الروم التي تُرسل إليها رسائل الترحيب').setRequired(true)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
  .addSubcommand((sub) => sub.setName('enable').setDescription('تشغيل نظام الترحيب'))
  .addSubcommand((sub) => sub.setName('disable').setDescription('إيقاف نظام الترحيب'))
  .addSubcommand((sub) => sub.setName('message').setDescription('تعديل نص الترحيب')
    .addStringOption((option) => option.setName('text').setDescription('المتغيرات: {user} {mention} {server} {memberCount}؛ اكتب default للأصلية')
      .setRequired(true).setMaxLength(1500)))
  .addSubcommand((sub) => sub.setName('preview').setDescription('معاينة خاصة لرسالة الترحيب وصورتها'))
  .addSubcommand((sub) => sub.setName('test').setDescription('إرسال رسالة تجريبية إلى روم الترحيب'))
  .addSubcommand((sub) => sub.setName('settings').setDescription('عرض إعدادات الترحيب الحالية'))
  .addSubcommand((sub) => sub.setName('reset').setDescription('إعادة إعدادات الترحيب الافتراضية'))
  .addSubcommand((sub) => sub.setName('templates').setDescription('عرض قوالب صورة الترحيب ومعاينتها واختيار واحد')
    .addStringOption((option) => option.setName('category').setDescription('فئة القوالب')
      .addChoices({ name: 'General', value: 'general' }, { name: 'Minecraft', value: 'minecraft' })));

module.exports = { command };
