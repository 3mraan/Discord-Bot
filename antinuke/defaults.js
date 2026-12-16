// الإعدادات الافتراضية وتعريف الحمايات. كل الأرقام قابلة للتعديل من /antinuke
const MODULES = {
  channelDelete: { label: 'حذف الرومات', kind: 'audit', limit: 3, window: 10, action: 'ban' },
  roleDelete: { label: 'حذف الرتب', kind: 'audit', limit: 3, window: 10, action: 'ban' },
  channelCreate: { label: 'إنشاء رومات بكثرة', kind: 'audit', limit: 5, window: 10, action: 'ban' },
  roleCreate: { label: 'إنشاء رتب بكثرة', kind: 'audit', limit: 5, window: 10, action: 'ban' },
  permissions: { label: 'تعديل الصلاحيات جماعيًا', kind: 'audit', limit: 5, window: 10, action: 'strip' },
  memberKick: { label: 'طرد الأعضاء', kind: 'audit', limit: 3, window: 10, action: 'ban' },
  memberBan: { label: 'حظر الأعضاء', kind: 'audit', limit: 3, window: 10, action: 'ban' },
  adminChanges: { label: 'تغييرات إدارية غير مصرح بها', kind: 'audit', limit: 1, window: 60, action: 'strip' },
  spam: { label: 'السبام', kind: 'message', limit: 6, window: 5, action: 'timeout' },
  link: { label: 'الروابط والدعوات', kind: 'message', limit: 1, window: 60, action: 'warn' },
};

const ACTIONS = {
  warn: '⚠️ تحذير',
  strip: '🛡️ إزالة الرتب الإدارية',
  timeout: '🔇 Timeout',
  ban: '🔨 حظر',
};

const INVITE_MODES = {
  allow_own: 'السماح بدعوات هذا السيرفر فقط',
  block_all: 'منع كل الدعوات',
  allow_all: 'السماح بكل الدعوات',
};

const MAX_TRUSTED = 50;
const MAX_DOMAINS = 50;
const DEFAULT_TIMEOUT = 10 * 60_000;

const defaults = () => ({
  enabled: false,
  monitorOnly: true, // أمان: أول تشغيل يسجل فقط حتى يراجع المالك الإعدادات
  trusted: [], // [{ kind: 'user' | 'role' | 'channel', id, module: 'all' | اسم الحماية }]
  modules: Object.fromEntries(Object.entries(MODULES).map(([key, m]) => [key,
    { enabled: true, limit: m.limit, window: m.window, action: m.action, timeout: DEFAULT_TIMEOUT }])),
  spam: { mentions: 6 }, // أقصى عدد منشن في رسالة واحدة (0 = معطل)
  link: { links: true, invites: 'allow_own', domains: [] },
});

const int = (v, min, max, fallback) => (Number.isInteger(v) && v >= min && v <= max ? v : fallback);

// يضمن شكل الإعدادات حتى لو الـ JSON المحفوظ قديم أو ناقص أو تالف
function normalize(raw) {
  const out = defaults();
  if (!raw || typeof raw !== 'object') return out;
  out.enabled = raw.enabled === true;
  out.monitorOnly = raw.monitorOnly !== false;
  if (Array.isArray(raw.trusted)) {
    out.trusted = raw.trusted
      .filter((t) => t && ['user', 'role', 'channel'].includes(t.kind) && typeof t.id === 'string'
        && (t.module === 'all' || t.module in MODULES))
      .map(({ kind, id, module }) => ({ kind, id, module }))
      .slice(0, MAX_TRUSTED);
  }
  for (const [key, mod] of Object.entries(out.modules)) {
    const saved = raw.modules?.[key];
    if (!saved || typeof saved !== 'object') continue;
    mod.enabled = saved.enabled !== false;
    mod.limit = int(saved.limit, 1, 100, mod.limit);
    mod.window = int(saved.window, 1, 3600, mod.window);
    mod.action = saved.action in ACTIONS ? saved.action : mod.action;
    mod.timeout = int(saved.timeout, 10_000, 28 * 86_400_000, mod.timeout);
  }
  out.spam.mentions = int(raw.spam?.mentions, 0, 50, out.spam.mentions);
  out.link.links = raw.link?.links !== false;
  out.link.invites = raw.link?.invites in INVITE_MODES ? raw.link.invites : out.link.invites;
  if (Array.isArray(raw.link?.domains)) {
    out.link.domains = [...new Set(raw.link.domains.filter((d) => typeof d === 'string' && d))].slice(0, MAX_DOMAINS);
  }
  return out;
}

module.exports = { MODULES, ACTIONS, INVITE_MODES, MAX_TRUSTED, MAX_DOMAINS, DEFAULT_TIMEOUT, defaults, normalize };
