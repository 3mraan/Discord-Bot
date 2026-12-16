const { ChannelType } = require('discord.js');

const METRICS = Object.freeze({
  members_total: { label: 'إجمالي الأعضاء', name: '👥-members-{value}' },
  members_online: { label: 'الأعضاء المتصلون', name: '🟢-online-{value}' },
  humans: { label: 'الأعضاء البشر', name: '🧑-humans-{value}' },
  bots: { label: 'البوتات', name: '🤖-bots-{value}' },
  voice_members: { label: 'الأعضاء في الرومات الصوتية', name: '🎙️-in-voice-{value}' },
  text_channels: { label: 'الرومات النصية', name: '💬-text-channels-{value}' },
  voice_channels: { label: 'الرومات الصوتية', name: '🔊-voice-channels-{value}' },
  roles: { label: 'الرتب', name: '🏷️-roles-{value}' },
  boosts: { label: 'التعزيزات', name: '🚀-boosts-{value}' },
  new_members: { label: 'الأعضاء الجدد خلال الفترة', name: '✨-new-members-{value}' },
});

const METRIC_TYPES = Object.freeze(Object.keys(METRICS));
const TEXT_CHANNEL_TYPES = new Set([
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
  ...(Number.isInteger(ChannelType.GuildMedia) ? [ChannelType.GuildMedia] : []),
]);
const VOICE_CHANNEL_TYPES = new Set([ChannelType.GuildVoice, ChannelType.GuildStageVoice]);

function collectionValues(collection) {
  if (!collection) return [];
  if (typeof collection.values === 'function') return [...collection.values()];
  if (Array.isArray(collection)) return collection;
  return [];
}

function countFrom(collection, predicate) {
  if (collection && typeof collection.filter === 'function') return collection.filter(predicate).size;
  return collectionValues(collection).filter(predicate).length;
}

function getMetricValue(guild, metric, store, now = Date.now(), presenceEnabled = false) {
  switch (metric.type) {
    case 'members_total':
      return Number.isSafeInteger(guild.memberCount) ? guild.memberCount : guild.members?.cache?.size ?? 0;
    case 'members_online':
      if (!presenceEnabled || !guild.presences?.cache) return null;
      return countFrom(guild.presences.cache, (presence) => ['online', 'idle', 'dnd'].includes(presence.status));
    case 'humans':
      return countFrom(guild.members?.cache, (member) => member.user?.bot === false);
    case 'bots':
      return countFrom(guild.members?.cache, (member) => member.user?.bot === true);
    case 'voice_members':
      return countFrom(guild.voiceStates?.cache, (state) => Boolean(state.channelId));
    case 'text_channels':
      return countFrom(guild.channels?.cache, (channel) => TEXT_CHANNEL_TYPES.has(channel.type));
    case 'voice_channels':
      return countFrom(guild.channels?.cache, (channel) => VOICE_CHANNEL_TYPES.has(channel.type));
    case 'roles':
      return Math.max(0, (guild.roles?.cache?.size ?? 0) - 1);
    case 'boosts':
      return Number.isSafeInteger(guild.premiumSubscriptionCount) ? guild.premiumSubscriptionCount : 0;
    case 'new_members':
      return store.countJoins(guild.id, now - metric.periodDays * 86_400_000, now);
    default:
      return null;
  }
}

function formatNumber(value, format = 'raw') {
  if (value === null || value === undefined) return 'unavailable';
  const number = Number(value);
  if (!Number.isFinite(number)) return 'unavailable';
  if (format === 'commas') return new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 }).format(number).replaceAll(',', '_');
  if (format === 'compact') return new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(number);
  return String(Math.trunc(number));
}

function renderChannelName(metric, value) {
  const formatted = formatNumber(value, metric.numberFormat);
  const template = String(metric.nameTemplate || METRICS[metric.type]?.name || '{value}');
  let name = template.replaceAll('{value}', formatted)
    .replaceAll('{id}', metric.id)
    .replaceAll('{period}', String(metric.periodDays));
  name = name.normalize('NFC')
    .replace(/[^\p{L}\p{N}\p{Extended_Pictographic}_-]+/gu, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 100)
    .replace(/-+$/g, '');
  return name || `${metric.id}-${formatted}`.slice(0, 100);
}

module.exports = {
  METRICS, METRIC_TYPES, TEXT_CHANNEL_TYPES, VOICE_CHANNEL_TYPES,
  getMetricValue, formatNumber, renderChannelName,
};
