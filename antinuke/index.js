const { Events, PermissionFlagsBits: P, MessageFlags } = require('discord.js');
const { createStore: createLogsStore } = require('../logs/store');
const { createLogger } = require('../logs/logger');
const { createStore } = require('./store');
const { createEngine, actionText } = require('./engine');
const { command } = require('./commands');
const { MODULES, ACTIONS, INVITE_MODES, MAX_TRUSTED, MAX_DOMAINS, DEFAULT_TIMEOUT } = require('./defaults');
const { parseDuration, formatDuration, fail, UserError } = require('./util');
const { cleanDomain } = require('./links');

const time = (ms) => `<t:${Math.floor(ms / 1000)}:R>`;
const NEEDS = { ban: [P.BanMembers, 'Ban Members'], timeout: [P.ModerateMembers, 'Moderate Members'], strip: [P.ManageRoles, 'Manage Roles'] };

// تحذيرات جاهزية البوت: ما الذي لن يعمل بسبب نقص صلاحية
function readiness(guild, config, logsStore) {
  const me = guild.members.me;
  const lines = [];
  if (!me.permissions.has(P.ViewAuditLog)) {
    lines.push('⚠️ ينقص البوت **View Audit Log**: حمايات الرومات والرتب والطرد والصلاحيات لن تعمل (لا يمكن تحديد المنفذ).');
  }
  const missing = new Set();
  for (const [key, mod] of Object.entries(config.modules)) {
    if (!mod.enabled) continue;
    if (NEEDS[mod.action] && !me.permissions.has(NEEDS[mod.action][0])) missing.add(`${NEEDS[mod.action][1]} (${MODULES[key].label})`);
    if (MODULES[key].kind === 'message' && !me.permissions.has(P.ManageMessages)) missing.add(`Manage Messages (${MODULES[key].label})`);
  }
  if (missing.size) lines.push(`⚠️ صلاحيات ناقصة للبوت: ${[...missing].join('، ')}`);
  const logs = logsStore?.get(guild.id);
  if (logsStore && (!logs.enabled || !logs.types.moderation?.enabled)) {
    lines.push('⚠️ نظام اللوجات متوقف أو نوع «الحظر والطرد» معطل: الحوادث تُحفظ في قاعدة البيانات فقط. فعّل `/logs setup`.');
  }
  return lines;
}

const describeTrusted = (t) => {
  const target = t.kind === 'user' ? `<@${t.id}>` : t.kind === 'role' ? `<@&${t.id}>` : `<#${t.id}>`;
  return `• ${target} — ${t.module === 'all' ? 'كل الحمايات' : MODULES[t.module].label}`;
};

function createHandlers(store, { log, logsStore, clock = Date.now } = {}) {
  const audit = (guild, i, title, text) => log(guild, 'server', `🛡️ ${title}`, [['بواسطة', `<@${i.user.id}>`, true], ['التغيير', text]]);

  function status(guild) {
    const config = store.get(guild.id);
    const lines = Object.entries(MODULES).map(([key, info]) => {
      const mod = config.modules[key];
      return `${mod.enabled ? '✅' : '⏸️'} ${info.label} — ${mod.limit} خلال ${mod.window}ث → ${actionText(mod)}`;
    });
    const count = (kind) => config.trusted.filter((t) => t.kind === kind).length;
    return [
      `🛡️ نظام الحماية: ${config.enabled ? '✅ شغال' : '⏸️ متوقف'} | الوضع: ${config.monitorOnly ? '🔍 مراقبة فقط' : '⚔️ تنفيذ العقوبات'}`,
      ...lines,
      `الروابط العادية: ${config.link.links ? 'ممنوعة' : 'مسموحة'} | الدعوات: ${INVITE_MODES[config.link.invites]} | نطاقات مسموحة: ${config.link.domains.length}`,
      `حد المنشن في الرسالة: ${config.spam.mentions || 'معطل'}`,
      `المستثنون: ${count('user')} عضو، ${count('role')} رتبة، ${count('channel')} روم (\`/antinuke exempt list\`)`,
      ...readiness(guild, config, logsStore),
    ].join('\n');
  }

  function exempt(i, config) {
    const { guild, options } = i;
    const sub = options.getSubcommand();
    if (sub === 'list') {
      return config.trusted.length ? `**المستثنون من الحماية:**\n${config.trusted.map(describeTrusted).join('\n')}` : 'لا يوجد مستثنون. المالك فقط محمي من العقوبات دائمًا.';
    }
    const picked = [['user', options.getUser('user')], ['role', options.getRole('role')], ['channel', options.getChannel('channel')]]
      .filter(([, v]) => v);
    if (picked.length !== 1) fail('اختر واحدًا فقط: عضو أو رتبة أو روم.');
    const [kind, target] = picked[0];
    const module = options.getString('protection') ?? 'all';
    if (kind === 'role' && target.id === guild.id) fail('لا يمكن استثناء @everyone.');
    if (kind === 'user' && target.id === guild.members.me.id) fail('البوت نفسه مستثنى تلقائيًا.');
    if (kind === 'channel' && module !== 'all' && MODULES[module].kind !== 'message') fail('استثناء الرومات يخص السبام والروابط فقط.');
    const same = (t) => t.kind === kind && t.id === target.id && t.module === module;
    const entry = { kind, id: target.id, module };
    if (sub === 'add') {
      if (config.trusted.some(same)) return 'هذا الاستثناء موجود بالفعل.';
      if (config.trusted.length >= MAX_TRUSTED) fail(`الحد الأقصى ${MAX_TRUSTED} استثناء.`);
      config.trusted.push(entry);
      store.save(guild.id, config);
      audit(guild, i, 'إضافة استثناء', describeTrusted(entry));
      return `✅ أُضيف الاستثناء:\n${describeTrusted(entry)}`;
    }
    if (!config.trusted.some(same)) return 'لا يوجد استثناء بهذه المواصفات.';
    config.trusted = config.trusted.filter((t) => !same(t));
    store.save(guild.id, config);
    audit(guild, i, 'إزالة استثناء', describeTrusted(entry));
    return `🗑️ أُزيل الاستثناء:\n${describeTrusted(entry)}`;
  }

  async function run(i) {
    const { guild, guildId, options } = i;
    const sub = options.getSubcommandGroup?.(false) === 'exempt' ? 'exempt' : options.getSubcommand();
    const readOnly = ['status', 'history', 'test'].includes(sub)
      || (['exempt', 'domain'].includes(sub) && (options.getSubcommand() === 'list' || options.getString('action') === 'list'));

    if (!readOnly && i.user.id !== guild.ownerId) fail('تعديل إعدادات الحماية لمالك السيرفر فقط.');
    const config = store.get(guildId);
    const save = (title, text) => { store.save(guildId, config); audit(guild, i, title, text); };

    switch (sub) {
      case 'enable': {
        config.enabled = true;
        save('تشغيل نظام الحماية', config.monitorOnly ? 'الوضع: مراقبة فقط' : 'الوضع: تنفيذ العقوبات');
        const notes = readiness(guild, config, logsStore);
        return `✅ نظام الحماية شغال (${config.monitorOnly ? '🔍 مراقبة فقط — استخدم `/antinuke mode` لتفعيل العقوبات' : '⚔️ تنفيذ العقوبات'}).${notes.length ? `\n${notes.join('\n')}` : ''}`;
      }
      case 'disable':
        config.enabled = false;
        save('إيقاف نظام الحماية', 'تم الإيقاف الكامل');
        return '⏸️ نظام الحماية متوقف.';
      case 'mode': {
        config.monitorOnly = options.getString('mode', true) === 'monitor';
        save('تغيير وضع الحماية', config.monitorOnly ? 'مراقبة فقط' : 'تنفيذ العقوبات');
        const notes = config.monitorOnly ? [] : readiness(guild, config, logsStore);
        return config.monitorOnly ? '🔍 وضع المراقبة: تُسجل المخالفات بدون عقوبات.'
          : `⚔️ وضع التنفيذ: ستُطبق العقوبات تلقائيًا.${config.enabled ? '' : '\nتنبيه: النظام متوقف، شغّله بـ `/antinuke enable`.'}${notes.length ? `\n${notes.join('\n')}` : ''}`;
      }
      case 'toggle': {
        const key = options.getString('protection', true);
        config.modules[key].enabled = options.getBoolean('enabled', true);
        save('تعديل حماية', `${MODULES[key].label}: ${config.modules[key].enabled ? 'مفعلة' : 'معطلة'}`);
        return `${config.modules[key].enabled ? '✅ فُعّلت' : '⏸️ عُطّلت'} حماية: ${MODULES[key].label}`;
      }
      case 'limit': {
        const key = options.getString('protection', true);
        const mod = config.modules[key];
        mod.limit = options.getInteger('count', true);
        mod.window = options.getInteger('window') ?? mod.window;
        save('تعديل حد الحماية', `${MODULES[key].label}: ${mod.limit} خلال ${mod.window} ث`);
        return `✅ ${MODULES[key].label}: العقوبة عند ${mod.limit} عمليات خلال ${mod.window} ثانية.`;
      }
      case 'action': {
        const key = options.getString('protection', true);
        const mod = config.modules[key];
        mod.action = options.getString('action', true);
        const raw = options.getString('duration');
        if (raw && mod.action !== 'timeout') fail('المدة تخص Timeout فقط.');
        mod.timeout = raw ? parseDuration(raw) : (mod.timeout || DEFAULT_TIMEOUT);
        save('تعديل عقوبة حماية', `${MODULES[key].label}: ${actionText(mod)}`);
        const note = mod.action === 'timeout' && MODULES[key].kind === 'audit'
          ? '\nملاحظة: Discord لا يسمح بعمل Timeout لمن يملك Administrator، فلن تنجح هذه العقوبة عليهم.' : '';
        return `✅ ${MODULES[key].label}: ${actionText(mod)}${note}`;
      }
      case 'exempt':
        return exempt(i, config);
      case 'domain': {
        const act = options.getString('action', true);
        if (act === 'list') return config.link.domains.length ? `**النطاقات المسموحة:**\n${config.link.domains.map((d) => `• ${d}`).join('\n')}` : 'لا توجد نطاقات مسموحة.';
        const domain = cleanDomain(options.getString('domain'));
        if (!domain) fail('أدخل نطاقًا صحيحًا مثل `youtube.com`.');
        if (act === 'add') {
          if (config.link.domains.includes(domain)) return 'النطاق مضاف بالفعل.';
          if (config.link.domains.length >= MAX_DOMAINS) fail(`الحد الأقصى ${MAX_DOMAINS} نطاق.`);
          config.link.domains.push(domain);
        } else {
          if (!config.link.domains.includes(domain)) return 'النطاق غير موجود في القائمة.';
          config.link.domains = config.link.domains.filter((d) => d !== domain);
        }
        save('تعديل النطاقات المسموحة', `${act === 'add' ? 'إضافة' : 'إزالة'} ${domain}`);
        return `✅ ${act === 'add' ? 'أُضيف' : 'أُزيل'}: ${domain}`;
      }
      case 'link': {
        const links = options.getBoolean('links');
        const invites = options.getString('invites');
        if (links === null && !invites) fail('حدد خيارًا واحدًا على الأقل.');
        if (links !== null) config.link.links = links;
        if (invites) config.link.invites = invites;
        save('تعديل حماية الروابط', `الروابط العادية: ${config.link.links ? 'ممنوعة' : 'مسموحة'} | الدعوات: ${INVITE_MODES[config.link.invites]}`);
        return `✅ الروابط العادية: ${config.link.links ? 'ممنوعة' : 'مسموحة'} | الدعوات: ${INVITE_MODES[config.link.invites]}`;
      }
      case 'spam': {
        config.spam.mentions = options.getInteger('mentions', true);
        save('تعديل حماية السبام', `حد المنشن: ${config.spam.mentions || 'معطل'}`);
        return config.spam.mentions ? `✅ حد المنشن: ${config.spam.mentions} في الرسالة.` : '⏸️ حماية المنشن معطلة.';
      }
      case 'status':
        return status(guild);
      case 'history': {
        const user = options.getUser('member');
        const rows = store.incidents(guildId, user?.id);
        if (!rows.length) return 'لا توجد حوادث مسجلة.';
        return ['**آخر الحوادث:**', ...rows.map((r) => {
          const mark = r.monitor ? '🔍' : r.ok ? '✅' : '❌';
          const act = r.action === 'none' ? 'بدون إجراء' : ACTIONS[r.action];
          return `${mark} ${time(r.created_at)} ${MODULES[r.module]?.label ?? r.module}${r.user_id ? ` — <@${r.user_id}>` : ''} — ${act}${r.error ? ` (${r.error.slice(0, 60)})` : ''}`;
        })].join('\n');
      }
      case 'test': {
        const notes = readiness(guild, config, logsStore);
        const sent = await log(guild, 'moderation', '🧪 فحص نظام الحماية', [['بواسطة', `<@${i.user.id}>`, true], ['الحالة', config.enabled ? 'شغال' : 'متوقف', true]]);
        return [sent ? '✅ أُرسل لوج تجريبي في روم «الحظر والطرد».' : '❌ تعذر إرسال اللوج: تأكد من `/logs status`.', ...(notes.length ? notes : ['✅ صلاحيات البوت كافية للإعدادات الحالية.'])].join('\n');
      }
      default:
        return '❌ أمر غير معروف.';
    }
  }

  async function onInteraction(i) {
    if (!i.isChatInputCommand() || i.commandName !== 'antinuke') return;
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    const send = (content) => i.editReply({ content: content.slice(0, 2000), allowedMentions: { parse: [] } });
    if (!i.inGuild()) return send('❌ الأمر يعمل داخل السيرفر فقط.');
    if (i.user.id !== i.guild.ownerId && !i.memberPermissions?.has(P.Administrator)) return send('❌ محتاج Administrator.');
    try {
      return await send(await run(i));
    } catch (err) {
      if (err instanceof UserError) return send(`❌ ${err.message}`);
      console.error('[antinuke]', err);
      return send(`❌ حدث خطأ غير متوقع: ${err.message}`);
    }
  }

  return { onInteraction, status, clock };
}

function setupAntiNuke(client, store = createStore(), logsStore = createLogsStore(), log = createLogger(logsStore)) {
  const engine = createEngine({ store, log });
  const { onInteraction } = createHandlers(store, { log, logsStore });
  const warn = (err) => console.warn('[antinuke]', err.message);
  const safe = (fn) => (...args) => Promise.resolve().then(() => fn(...args)).catch(warn);
  const register = safe((guild) => guild.commands.create(command.toJSON()));

  client.once(Events.ClientReady, () => {
    client.guilds.cache.forEach(register);
    setInterval(safe(engine.sweep), 300_000).unref();
  });
  client.on(Events.GuildCreate, register);
  client.on(Events.InteractionCreate, safe(onInteraction));
  client.on(Events.GuildAuditLogEntryCreate, safe(engine.onAudit));
  client.on(Events.MessageCreate, safe((message) => engine.onMessage(message)));
  client.on(Events.MessageUpdate, safe(engine.onMessageUpdate));
}

module.exports = { setupAntiNuke, createHandlers, readiness };
