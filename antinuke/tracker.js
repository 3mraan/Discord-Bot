// عدّاد نافذة زمنية منزلقة في الذاكرة (العمليات اللحظية لا تحتاج قاعدة بيانات)
function createTracker(clock = Date.now) {
  const hits = new Map();
  const quiet = new Map();
  return {
    // يسجل حدثًا ويرجع المجموع الحالي داخل النافذة مع بيانات الأحداث
    hit(key, windowMs, weight = 1, data = null) {
      const now = clock();
      const list = (hits.get(key) ?? []).filter((h) => now - h.at < windowMs);
      list.push({ at: now, weight, data });
      hits.set(key, list);
      return { count: list.reduce((sum, h) => sum + h.weight, 0), items: list.map((h) => h.data).filter((d) => d !== null) };
    },
    reset: (key) => hits.delete(key),
    // بعد المعاقبة نتجاهل بقية الأحداث المتأخرة حتى لا تتكرر العقوبة
    quietFor: (key, ms) => quiet.set(key, clock() + ms),
    isQuiet: (key) => (quiet.get(key) ?? 0) > clock(),
    sweep(maxAge = 3_600_000) {
      const now = clock();
      for (const [key, list] of hits) if (!list.length || now - list[list.length - 1].at > maxAge) hits.delete(key);
      for (const [key, until] of quiet) if (until <= now) quiet.delete(key);
    },
    size: () => hits.size,
  };
}

module.exports = { createTracker };
