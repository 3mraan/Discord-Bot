const { randomInt: cryptoRandomInt } = require('node:crypto');

function drawWinners(entries, winnerCount, randomInt = cryptoRandomInt) {
  const seen = new Set();
  const pool = entries.map((entry) => ({ user_id: String(entry.user_id), tickets: Math.max(1, Number(entry.tickets) || 1) }))
    .filter((entry) => { if (seen.has(entry.user_id)) return false; seen.add(entry.user_id); return true; });
  const winners = [];
  while (winners.length < winnerCount && pool.length) {
    const totalWeight = pool.reduce((sum, entry) => sum + entry.tickets, 0);
    if (!Number.isSafeInteger(totalWeight) || totalWeight <= 0 || totalWeight >= 2 ** 48) {
      throw new RangeError('وزن المشاركات يتجاوز الحد الآمن للسحب.');
    }
    const roll = randomInt(totalWeight);
    if (!Number.isInteger(roll) || roll < 0 || roll >= totalWeight) throw new RangeError('مولد العشوائية أعاد قيمة غير صالحة.');
    let cursor = roll;
    const index = pool.findIndex((entry) => (cursor -= entry.tickets) < 0);
    const [winner] = pool.splice(index, 1);
    winners.push(winner.user_id);
  }
  return winners;
}

function parseDuration(value) {
  const match = String(value || '').trim().match(/^(\d{1,6})\s*([mhd])$/i);
  if (!match) throw new Error('صيغة المدة غير صالحة. استخدم مثلًا 30m أو 6h أو 7d.');
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000;
  const durationMs = amount * multiplier;
  if (amount < 1 || durationMs > 30 * 86_400_000) throw new Error('المدة يجب أن تكون بين دقيقة واحدة و30 يومًا.');
  return durationMs;
}

module.exports = { drawWinners, parseDuration };
