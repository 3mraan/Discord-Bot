const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, InteractionContextType } = require('discord.js');

const command = new SlashCommandBuilder()
  .setName('leave')
  .setDescription('إعدادات نظام المغادرة')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('setchannel').setDescription('تحديد روم المغادرة')
    .addChannelOption((o) => o.setName('channel').setDescription('الروم').setRequired(true)
      .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)))
  .addSubcommand((s) => s.setName('enable').setDescription('تشغيل النظام'))
  .addSubcommand((s) => s.setName('disable').setDescription('إيقاف النظام'))
  .addSubcommand((s) => s.setName('message').setDescription('تعديل رسالة المغادرة')
    .addStringOption((o) => o.setName('text').setRequired(true).setMaxLength(1000)
      .setDescription('المتغيرات: {user} {username} {server} {count} — اكتب default للأصلية')))
  .addSubcommand((s) => s.setName('preview').setDescription('معاينة خاصة بيك فقط'))
  .addSubcommand((s) => s.setName('test').setDescription('إرسال تجربة في روم المغادرة'))
  .addSubcommand((s) => s.setName('status').setDescription('عرض الإعدادات الحالية'));

module.exports = { command };
