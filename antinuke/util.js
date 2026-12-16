const UNITS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const MAX_TIMEOUT = 28 * UNITS.d;

class UserError extends Error {}
const fail = (message) => { throw new UserError(message); };

// 30m أو 2h أو 7d أو مركبة مثل 1d12h (ويقبل الأرقام العربية)
function parseDuration(input, max = MAX_TIMEOUT) {
  const text = String(input ?? '').trim().toLowerCase().replace(/[٠-٩]/g, (d) => d.charCodeAt(0) - 0x660).replace(/\s+/g, '');
  if (!/^(\d+[smhdw])+$/.test(text)) fail('صيغة المدة غير صحيحة. أمثلة: `30m` دقيقة، `2h` ساعة، `7d` يوم.');
  const ms = [...text.matchAll(/(\d+)([smhdw])/g)].reduce((sum, [, n, u]) => sum + Number(n) * UNITS[u], 0);
  if (ms < 10_000) fail('أقل مدة مسموحة 10 ثوانٍ.');
  if (ms > max) fail(`أقصى مدة مسموحة ${max / UNITS.d} يومًا.`);
  return ms;
}

function formatDuration(ms) {
  let left = Math.round(ms / 1000);
  const parts = [];
  for (const [size, label] of [[86400, 'يوم'], [3600, 'ساعة'], [60, 'دقيقة'], [1, 'ثانية']]) {
    const n = Math.floor(left / size);
    if (n) parts.push(`${n} ${label}`);
    left %= size;
  }
  return parts.join(' و ') || '0 ثانية';
}

module.exports = { parseDuration, formatDuration, UserError, fail, MAX_TIMEOUT };
