const {
  SlashCommandBuilder,
  InteractionContextType,
  PermissionFlagsBits,
  ChannelType,
} = require('discord.js');

const command = new SlashCommandBuilder()
  .setName('معلومات')
  .setDescription('معلومات الأعضاء والسيرفر وأدوات العرض العامة')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('عضو').setDescription('ملف العضو: الانضمام والحساب والرتب والصورة')
    .addUserOption((o) => o.setName('العضو').setDescription('اتركه فارغًا لعرض ملفك')))
  .addSubcommand((s) => s.setName('صورة_العضو').setDescription('عرض الصورة الشخصية الأصلية بحجم كبير')
    .addUserOption((o) => o.setName('العضو').setDescription('العضو المطلوب')))
  .addSubcommand((s) => s.setName('غلاف_العضو').setDescription('عرض غلاف الحساب إذا كان متاحًا')
    .addUserOption((o) => o.setName('العضو').setDescription('العضو المطلوب')))
  .addSubcommand((s) => s.setName('معرف_العضو').setDescription('عرض معرّف حساب عضو')
    .addUserOption((o) => o.setName('العضو').setDescription('اتركه فارغًا لعرض معرّفك')))
  .addSubcommand((s) => s.setName('تاريخ_الحساب').setDescription('عرض تاريخ إنشاء حساب عضو')
    .addUserOption((o) => o.setName('العضو').setDescription('اتركه فارغًا لعرض حسابك')))
  .addSubcommand((s) => s.setName('مدة_العضوية').setDescription('حساب مدة بقاء عضو في هذا السيرفر')
    .addUserOption((o) => o.setName('العضو').setDescription('اتركه فارغًا لعرض مدتك')))
  .addSubcommand((s) => s.setName('السيرفر').setDescription('معلومات السيرفر وأعداده وتاريخ إنشائه'))
  .addSubcommand((s) => s.setName('صورة_السيرفر').setDescription('عرض أيقونة السيرفر وغلافه إن وُجد'))
  .addSubcommand((s) => s.setName('معرف_السيرفر').setDescription('عرض معرّف هذا السيرفر'))
  .addSubcommand((s) => s.setName('دعوة').setDescription('إنشاء رابط دعوة دائم من الروم الحالية'))
  .addSubcommand((s) => s.setName('القنوات').setDescription('عرض قائمة قنوات السيرفر'))
  .addSubcommand((s) => s.setName('الرتب').setDescription('عرض قائمة رتب السيرفر'))
  .addSubcommand((s) => s.setName('الرتبة').setDescription('معلومات رتبة محددة')
    .addRoleOption((o) => o.setName('الرتبة').setDescription('اختر الرتبة').setRequired(true)))
  .addSubcommand((s) => s.setName('الروم').setDescription('معلومات روم محددة')
    .addChannelOption((o) => o.setName('الروم').setDescription('اختر الروم').setRequired(true)))
  .addSubcommand((s) => s.setName('البوت').setDescription('معلومات البوت ومدة تشغيله'))
  .addSubcommand((s) => s.setName('الاتصال').setDescription('حالة خدمات Discord واتصال البوت'));

const adminCommand = new SlashCommandBuilder()
  .setName('إدارة')
  .setDescription('أدوات معلومات الأعضاء والصلاحيات للإدارة')
  .setContexts(InteractionContextType.Guild)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addSubcommand((s) => s.setName('عضو').setDescription('عرض تفاصيل عضو كاملة للإدارة')
    .addUserOption((o) => o.setName('العضو').setDescription('اختر العضو').setRequired(true)))
  .addSubcommand((s) => s.setName('رتب_مشتركة').setDescription('عرض الرتب المشتركة بين عضوين')
    .addUserOption((o) => o.setName('العضو_الأول').setDescription('العضو الأول').setRequired(true))
    .addUserOption((o) => o.setName('العضو_الثاني').setDescription('العضو الثاني').setRequired(true)))
  .addSubcommand((s) => s.setName('بحث_عضو').setDescription('البحث عن عضو بالاسم أو المعرّف')
    .addStringOption((o) => o.setName('الاسم').setDescription('جزء من الاسم أو معرّف Discord').setRequired(true).setMinLength(1).setMaxLength(100)))
  .addSubcommand((s) => s.setName('أعضاء_الصوت').setDescription('عرض الأعضاء الموجودين في روم صوتية')
    .addChannelOption((o) => o.setName('الروم').setDescription('اختر رومًا صوتية').setRequired(true)
      .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)))
  .addSubcommand((s) => s.setName('صلاحيات_عضو').setDescription('فحص صلاحيات عضو عامة أو في روم محددة')
    .addUserOption((o) => o.setName('العضو').setDescription('اختر العضو').setRequired(true))
    .addChannelOption((o) => o.setName('الروم').setDescription('اختياري: فحص صلاحياته داخل هذه الروم')))
  .addSubcommand((s) => s.setName('صلاحيات_رتبة').setDescription('فحص صلاحيات رتبة عامة أو في روم محددة')
    .addRoleOption((o) => o.setName('الرتبة').setDescription('اختر الرتبة').setRequired(true))
    .addChannelOption((o) => o.setName('الروم').setDescription('اختياري: فحص صلاحياتها داخل هذه الروم')))
  .addSubcommand((s) => s.setName('معلومات_روم').setDescription('عرض تفاصيل روم محددة للإدارة')
    .addChannelOption((o) => o.setName('الروم').setDescription('اختر الروم').setRequired(true)));

module.exports = { command, adminCommand };
