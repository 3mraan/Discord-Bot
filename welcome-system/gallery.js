// معرض القوالب: عرض منظم حسب الفئة، معاينة، ثم اعتماد. الحالة كلها في customId فتشتغل حتى بعد إعادة التشغيل
const {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags,
  PermissionFlagsBits, StringSelectMenuBuilder,
} = require('discord.js');
const { createWelcomeCard } = require('../welcome');
const { CATEGORIES, findTemplate, getTemplate, listTemplates } = require('../welcome-templates/registry');
const { categoryOverview } = require('../welcome-templates/overview');

const PREFIX = 'welcome-tpl:';
const COLOR = 0x5865F2;

function categoryRow(active) {
  return new ActionRowBuilder().addComponents(CATEGORIES.map((category) => {
    const count = listTemplates(category.id).length;
    return new ButtonBuilder().setCustomId(`${PREFIX}cat:${category.id}`)
      .setLabel(`${category.label} (${count})`)
      .setStyle(category.id === active ? ButtonStyle.Primary : ButtonStyle.Secondary)
      .setDisabled(count === 0);
  }));
}

// Discord يسمح بـ 25 خيار في القائمة الواحدة
function selectRows(category, selected) {
  const items = listTemplates(category);
  const rows = [];
  for (let start = 0; start < items.length && rows.length < 3; start += 25) {
    const chunk = items.slice(start, start + 25);
    rows.push(new ActionRowBuilder().addComponents(new StringSelectMenuBuilder()
      .setCustomId(`${PREFIX}pick:${category}:${rows.length}`)
      .setPlaceholder('اختر قالبًا لمعاينته')
      .addOptions(chunk.map((t, i) => ({
        label: `${start + i + 1}. ${t.nameAr}`, description: t.name, value: t.id, default: t.id === selected,
      })))));
  }
  return rows;
}

function createGallery({ store, fetchAvatar, memberName }) {
  async function listView(guildId, category) {
    const current = getTemplate(store.get(guildId).templateId);
    const items = listTemplates(category);
    const label = CATEGORIES.find((c) => c.id === category).label;
    const embed = new EmbedBuilder().setColor(COLOR)
      .setTitle(`قوالب الترحيب — ${label}`)
      .setDescription(items.length
        ? `القالب الحالي: **${current.nameAr}**\nاختر من القائمة لمعاينته بصورتك قبل اعتماده.`
        : 'لا توجد قوالب في هذه الفئة حاليًا.');
    const files = [];
    const overview = await categoryOverview(category);
    if (overview) {
      files.push(new AttachmentBuilder(overview, { name: 'templates.jpg' }));
      embed.setImage('attachment://templates.jpg');
    }
    return { content: '', embeds: [embed], files, attachments: [], components: [categoryRow(category), ...selectRows(category)] };
  }

  async function previewView(interaction, template) {
    const card = await createWelcomeCard({
      avatar: await fetchAvatar(interaction.member), name: memberName(interaction.member), templateId: template.id,
    });
    const active = getTemplate(store.get(interaction.guildId).templateId).id === template.id;
    const embed = new EmbedBuilder().setColor(COLOR)
      .setTitle(`معاينة: ${template.nameAr}`)
      .setDescription(active ? '✅ هذا هو القالب المعتمد حاليًا.' : 'اضغط «اعتماد» لاستخدامه في الترحيب.')
      .setImage('attachment://preview.jpg');
    const apply = new ActionRowBuilder().addComponents(new ButtonBuilder()
      .setCustomId(`${PREFIX}apply:${template.id}`).setLabel('اعتماد هذا القالب')
      .setStyle(ButtonStyle.Success).setDisabled(active));
    return {
      content: '',
      embeds: [embed],
      files: [new AttachmentBuilder(card, { name: 'preview.jpg' })],
      attachments: [],
      components: [categoryRow(template.category), ...selectRows(template.category, template.id), apply],
    };
  }

  async function open(interaction) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const category = interaction.options.getString('category')
      || getTemplate(store.get(interaction.guildId).templateId).category;
    return interaction.editReply(await listView(interaction.guildId, category));
  }

  const owns = (interaction) => Boolean((interaction.isButton?.() || interaction.isStringSelectMenu?.())
    && interaction.customId?.startsWith(PREFIX));

  async function onComponent(interaction) {
    const deny = (content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });
    if (!interaction.inGuild?.() || !interaction.memberPermissions?.has?.(PermissionFlagsBits.ManageGuild)) {
      return deny('❌ يتطلب إعداد الترحيب صلاحية Manage Server.');
    }
    const [action, arg] = interaction.customId.slice(PREFIX.length).split(':');
    const template = action === 'pick' ? findTemplate(interaction.values?.[0]) : findTemplate(arg);
    const category = action === 'cat' && CATEGORIES.some((c) => c.id === arg) ? arg : null;
    if (!category && !(template && (action === 'pick' || action === 'apply'))) return deny('❌ هذا القالب غير متاح.');
    try {
      await interaction.deferUpdate();
      if (category) return await interaction.editReply(await listView(interaction.guildId, category));
      if (action === 'apply') store.set(interaction.guildId, { templateId: template.id });
      return await interaction.editReply(await previewView(interaction, template));
    } catch (error) {
      console.error(`[welcome:${interaction.guildId}] gallery error:`, error);
      return interaction.followUp({ content: '❌ تعذر عرض القالب الآن؛ حاول مرة أخرى.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  }

  return { open, owns, onComponent };
}

module.exports = { createGallery, PREFIX };
