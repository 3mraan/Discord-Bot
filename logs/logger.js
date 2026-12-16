const { TYPES } = require('./types');
const { fetchChannel, isPublic, overwrites, BOT_NEEDS } = require('./setup');

const cut = (value, max = 1024) => {
  const s = String(value ?? '').trim() || '—';
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

function createLogger(store) {
  // لا يرمي أي خطأ: أسوأ حالة إن اللوج ما يتبعتش
  return async function log(guild, type, title, fields, extra = {}) {
    try {
      const config = store.get(guild.id);
      const entry = config.types[type];
      if (!config.enabled || !entry?.enabled) return false;
      const channel = await fetchChannel(guild, entry.channelId);
      if (!channel) {
        console.warn(`[logs] ${guild.id}: روم ${type} مش موجود، استخدم /logs repair`);
        return false;
      }
      // ما نبعتش سجلات في روم الكل شايفه
      if (isPublic(guild, channel)) {
        if (!entry.managed) return false;
        await channel.permissionOverwrites.set(overwrites(guild, config));
      }
      if (!channel.permissionsFor(guild.members.me)?.has(BOT_NEEDS)) return false;
      await channel.send({
        embeds: [{
          title: cut(title, 256),
          color: TYPES[type].color,
          fields: fields.filter(([, v]) => v !== undefined && v !== null)
            .map(([name, value, inline = false]) => ({ name, value: cut(value), inline })),
          timestamp: new Date().toISOString(),
          ...extra,
        }],
        allowedMentions: { parse: [] },
      });
      return true;
    } catch (err) {
      console.warn(`[logs] ${guild.id} ${type}: ${err.message}`);
      return false;
    }
  };
}

module.exports = { createLogger, cut };
