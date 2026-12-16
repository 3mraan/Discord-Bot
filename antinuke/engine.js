const { PermissionFlagsBits: P } = require('discord.js');
const { MODULES, ACTIONS } = require('./defaults');
const { createTracker } = require('./tracker');
const { classify } = require('./detect');
const { assess, isTrusted } = require('./verify');
const { createPunisher } = require('./punish');
const { findLinks, allowedHost } = require('./links');
const { formatDuration } = require('./util');

const SEEN_MAX = 500;
const HANDLED_MS = 60_000;
const UNKNOWN_LOG_MS = 60_000;
const INVITE_TTL = 600_000;
const who = (id) => `<@${id}>\n\`${id}\``;

const actionText = (mod) => (mod.action === 'timeout' ? `${ACTIONS.timeout} ${formatDuration(mod.timeout)}` : ACTIONS[mod.action]);

function createEngine({ store, log, clock = Date.now, punisher = createPunisher() }) {
  const tracker = createTracker(clock);
  const seen = new Set();
  const handled = new Map(); // guild:user ← وقت انتهاء "تم حظره"
  const unknownLogged = new Map();
  const invites = new Map();
  const queues = new Map();

  // عمليات نفس المنفذ تتنفذ بالترتيب حتى لا تتداخل عقوبتان عليه
  const serial = (key, fn) => {
    const next = (queues.get(key) ?? Promise.resolve()).then(fn);
    const tail = next.catch(() => {}).finally(() => { if (queues.get(key) === tail) queues.delete(key); });
    queues.set(key, tail);
    return next;
  };

  const quietMs = (mod) => Math.max(mod.window * 1000, 10_000);

  async function record(guild, entry, titleFields) {
    store.addIncident({ ...entry, guildId: guild.id, at: clock() });
    if (titleFields) await log(guild, 'moderation', titleFields.title, titleFields.fields);
  }

  // القرار النهائي بعد تجاوز الحد: تحقق من المنفذ، ثم مراقبة أو تنفيذ، ثم سجل
  async function resolve(guild, key, userId, ctx) {
    const config = store.view(guild.id);
    const mod = config.modules[key];
    if (!config.enabled || !mod.enabled) return null;
    const verdict = await assess(guild, config, key, userId, ctx.member, ctx.channel?.id);
    if (verdict.status === 'skip') return null;

    const label = MODULES[key].label;
    const member = verdict.member;
    const profile = member
      ? `${member.permissions.has(P.Administrator) ? 'Administrator' : 'صلاحيات عادية'} | أعلى رتبة: ${member.roles.highest?.id && member.roles.highest.id !== guild.id ? `<@&${member.roles.highest.id}>` : '—'}${member.user?.bot ? ' | بوت' : ''}`
      : 'خارج السيرفر';
    const head = [
      ['الحماية', label, true], ['المنفذ', who(userId), true],
      ['العدد', ctx.summary, true], ['صلاحيات المنفذ', profile],
    ];
    const base = { module: key, userId, count: ctx.count, details: ctx.details };

    if (verdict.status === 'unknown') {
      await record(guild, { ...base, action: 'none', ok: false, error: verdict.reason }, {
        title: `❓ ${label}: تعذر التحقق من المنفذ`,
        fields: [...head, ['النتيجة', `لم تُنفذ أي عقوبة. ${verdict.reason}`], ['تفاصيل', ctx.details]],
      });
      return { status: 'unknown' };
    }

    if (config.monitorOnly) {
      await record(guild, { ...base, action: mod.action, monitor: true }, {
        title: `🔍 مراقبة: ${label}`,
        fields: [...head, ['الوضع', '🔍 مراقبة فقط', true], ['الإجراء', `كان سيُنفذ: ${actionText(mod)}`, true], ['تفاصيل', ctx.details]],
      });
      return { status: 'monitor' };
    }

    const handledKey = `${guild.id}:${userId}`;
    if ((handled.get(handledKey) ?? 0) > clock()) return { status: 'handled' };

    const result = await punisher.execute(guild, {
      action: mod.action, userId, member, timeout: mod.timeout, channel: ctx.channel, notice: ctx.notice,
      reason: `Anti-Nuke: ${label} (${ctx.summary})`.slice(0, 500),
    });
    if (result.ok && mod.action === 'ban') handled.set(handledKey, clock() + HANDLED_MS);
    await record(guild, { ...base, action: mod.action, ok: result.ok, error: result.error }, {
      title: result.ok ? `🛡️ ${label}: ${ACTIONS[mod.action]}` : `❌ ${label}: تعذر تنفيذ العقوبة`,
      fields: [...head, ['الوضع', '⚔️ تنفيذ', true], ['الإجراء', actionText(mod), true],
        ['النتيجة', result.ok ? `✅ ${result.details}` : `❌ ${result.error}`], ['تفاصيل', ctx.details]],
    });
    return { status: result.ok ? 'done' : 'failed', result };
  }

  async function logUnknown(guild, ev, entry) {
    const stamp = `${guild.id}:${ev.module}`;
    if ((unknownLogged.get(stamp) ?? 0) > clock()) return;
    unknownLogged.set(stamp, clock() + UNKNOWN_LOG_MS);
    await record(guild, { module: ev.module, action: 'none', ok: false, error: 'تعذر تحديد المنفذ', details: ev.details }, {
      title: `❓ ${MODULES[ev.module].label}: منفذ غير معروف`,
      fields: [['الحماية', MODULES[ev.module].label, true], ['النتيجة', 'لم تُنفذ أي عقوبة لأن Discord لم يحدد المنفذ.'],
        ['تفاصيل', ev.details], ['رقم الحدث', entry.id ? `\`${entry.id}\`` : null]],
    });
  }

  // ───────────── الحمايات المعتمدة على Audit Log ─────────────
  async function onAudit(entry, guild) {
    if (!guild) return;
    const config = store.view(guild.id);
    if (!config.enabled) return;
    if (entry.id) {
      if (seen.has(entry.id)) return;
      seen.add(entry.id);
      if (seen.size > SEEN_MAX) seen.delete(seen.values().next().value);
    }
    const events = classify(entry, guild);
    if (!events.length) return;
    const executorId = entry.executorId ?? entry.executor?.id ?? null;
    const selfId = guild.members.me?.id;

    for (const ev of events) {
      const mod = config.modules[ev.module];
      if (!mod.enabled) continue;
      if (!executorId) { await logUnknown(guild, ev, entry); continue; }
      if (executorId === selfId || executorId === guild.ownerId) continue;
      if (isTrusted(config, ev.module, { userId: executorId })) continue; // استثناء مباشر بالـ ID بدون أي طلب API

      const key = `${guild.id}:${ev.module}:${executorId}`;
      if (tracker.isQuiet(key)) continue;
      const hit = tracker.hit(key, mod.window * 1000, ev.weight, ev.details);
      if (hit.count < mod.limit) continue;
      tracker.reset(key);
      tracker.quietFor(key, quietMs(mod));
      const recent = hit.items.slice(-5);
      await serial(`${guild.id}:${executorId}`, () => resolve(guild, ev.module, executorId, {
        count: hit.count, summary: `${hit.count} / ${mod.limit} خلال ${mod.window} ث`,
        details: recent.join('\n'),
      }));
    }
  }

  // ───────────── الحمايات المعتمدة على الرسائل ─────────────
  async function isOwnInvite(guild, code) {
    if (guild.vanityURLCode && guild.vanityURLCode.toLowerCase() === code.toLowerCase()) return true;
    const key = `${guild.id}:${code}`;
    const cached = invites.get(key);
    if (cached && clock() - cached.at < INVITE_TTL) return cached.own;
    let own = false;
    try {
      const invite = await guild.client.fetchInvite(code);
      own = invite.guild?.id === guild.id;
    } catch { /* دعوة منتهية أو غير صالحة: تُعامل كدعوة خارجية */ }
    invites.set(key, { own, at: clock() });
    if (invites.size > 500) invites.delete(invites.keys().next().value);
    return own;
  }

  async function linkViolations(message, cfg) {
    const { hosts, codes } = findLinks(message.content);
    const bad = [];
    if (cfg.link.links) bad.push(...hosts.filter((h) => !allowedHost(h, cfg.link.domains)));
    if (cfg.link.invites !== 'allow_all') {
      for (const code of codes) {
        if (cfg.link.invites === 'block_all' || !(await isOwnInvite(message.guild, code))) bad.push(`discord.gg/${code}`);
      }
    }
    return bad;
  }

  async function removeMessages(guild, items) {
    let removed = 0;
    const byChannel = new Map();
    for (const { id, channelId } of items) byChannel.set(channelId, [...(byChannel.get(channelId) ?? []), id]);
    for (const [channelId, ids] of byChannel) {
      const channel = guild.channels.cache.get(channelId);
      if (!channel?.bulkDelete || !channel.permissionsFor(guild.members.me)?.has(P.ManageMessages)) continue;
      try { removed += (await channel.bulkDelete([...new Set(ids)], true)).size ?? 0; } catch { /* نكمل */ }
    }
    return removed;
  }

  async function onMessage(message, { linksOnly = false } = {}) {
    const guild = message.guild;
    if (!guild || !message.author || message.author.bot || message.webhookId || message.system) return;
    const config = store.view(guild.id);
    if (!config.enabled) return;
    const userId = message.author.id;
    if (userId === guild.ownerId) return;
    const member = message.member ?? guild.members.cache?.get(userId) ?? null;
    const roleIds = member ? [...member.roles.cache.keys()] : [];
    const trusted = (key) => isTrusted(config, key, { userId, roleIds, channelId: message.channelId });
    const enforce = !config.monitorOnly;
    const item = { id: message.id, channelId: message.channelId };

    if (config.modules.link.enabled && !trusted('link') && message.content) {
      const mod = config.modules.link;
      const bad = await linkViolations(message, config);
      if (bad.length) {
        const key = `${guild.id}:link:${userId}`;
        if (enforce) await removeMessages(guild, [item]);
        if (!tracker.isQuiet(key)) {
          const hit = tracker.hit(key, mod.window * 1000);
          if (hit.count >= mod.limit) {
            tracker.reset(key);
            tracker.quietFor(key, quietMs(mod));
            await serial(`${guild.id}:${userId}`, () => resolve(guild, 'link', userId, {
              member, channel: message.channel, count: hit.count, notice: 'ممنوع نشر الروابط أو الدعوات هنا.',
              summary: `${hit.count} / ${mod.limit} خلال ${mod.window} ث`,
              details: `<#${message.channelId}>: ${bad.slice(0, 5).join('، ')}`,
            }));
          }
        }
      }
    }
    if (linksOnly) return;

    if (config.modules.spam.enabled && !trusted('spam')) {
      const mod = config.modules.spam;
      const key = `${guild.id}:spam:${userId}`;
      if (tracker.isQuiet(key)) { // استمرار السبام بعد العقوبة: نحذف فقط
        if (enforce) await removeMessages(guild, [item]);
        return;
      }
      const mentions = (message.mentions?.users?.size ?? 0) + (message.mentions?.roles?.size ?? 0) + (message.mentions?.everyone ? 1 : 0);
      const tooMany = config.spam.mentions > 0 && mentions >= config.spam.mentions;
      const hit = tracker.hit(key, mod.window * 1000, 1, item);
      const flood = hit.count >= mod.limit;
      if (!tooMany && !flood) return;
      tracker.reset(key);
      tracker.quietFor(key, quietMs(mod));
      const deleted = enforce ? await removeMessages(guild, flood ? hit.items : [item]) : 0;
      await serial(`${guild.id}:${userId}`, () => resolve(guild, 'spam', userId, {
        member, channel: message.channel, count: tooMany ? mentions : hit.count, notice: 'ممنوع السبام.',
        summary: tooMany ? `${mentions} منشن في رسالة واحدة (الحد ${config.spam.mentions})` : `${hit.count} / ${mod.limit} رسائل خلال ${mod.window} ث`,
        details: `<#${message.channelId}>${enforce ? ` — حُذفت ${deleted} رسالة` : ''}`,
      }));
    }
  }

  async function onMessageUpdate(before, after) {
    if (after.partial) after = await after.fetch().catch(() => null);
    if (!after || (!before.partial && before.content === after.content)) return;
    return onMessage(after, { linksOnly: true });
  }

  return { onAudit, onMessage, onMessageUpdate, sweep: () => tracker.sweep(), tracker };
}

module.exports = { createEngine, actionText };
