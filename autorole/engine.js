const { blockReason } = require('./roles');
const { checkGates } = require('../gate');

const DAY = 86_400_000;
const RETRY = 5 * 60_000;
const MAX_ATTEMPTS = 24;
const UNKNOWN_MEMBER = 10007;

function matches(rule, member, now) {
  if (rule.type === 'join') return !member.user.bot;
  const age = now - member.user.createdTimestamp;
  switch (rule.condition) {
    case 'bots': return member.user.bot;
    case 'humans': return !member.user.bot;
    case 'older': return !member.user.bot && age >= rule.value * DAY;
    case 'newer': return !member.user.bot && age < rule.value * DAY;
    default: return false;
  }
}

function createEngine(store, clock = Date.now) {
  // رتبة رتبة (مش edit كامل) عشان ما نمسحش رتب ضافها حد تاني
  async function grant(member, rules) {
    const result = { added: [], skipped: [] };
    for (const rule of rules) {
      const role = member.guild.roles.cache.get(rule.role_id);
      const reason = checkGates(member, role) ?? blockReason(member.guild, role, rule.approved);
      if (reason) { result.skipped.push({ roleId: rule.role_id, reason }); continue; }
      if (member.roles.cache.has(role.id)) continue;
      try {
        await member.roles.add(role.id, 'Auto Role');
        result.added.push(role.id);
      } catch (err) {
        result.skipped.push({ roleId: role.id, reason: err.message });
      }
    }
    return result;
  }

  const immediate = (member) => store.rules(member.guild.id).filter((r) =>
    r.type !== 'delay' && store.enabled(member.guild.id, r.type) && matches(r, member, clock()));

  async function applyNow(member) {
    const result = await grant(member, immediate(member));
    for (const s of result.skipped) console.warn(`[autorole] ${member.guild.id} ${s.roleId}: ${s.reason}`);
    return result;
  }

  async function onJoin(member) {
    const guildId = member.guild.id;
    store.forget(guildId, member.id);
    if (!member.user.bot && store.enabled(guildId, 'delay')) {
      for (const r of store.rules(guildId).filter((x) => x.type === 'delay')) {
        store.schedule(guildId, member.id, r.id, (member.joinedTimestamp ?? clock()) + r.value * 60_000);
      }
    }
    // إضافة رتبة لعضو لسه ما وافقش على القوانين بتعدّيه من الـ Screening
    if (member.pending) return store.setScreening(guildId, member.id);
    await applyNow(member);
  }

  async function onUpdate(member) {
    if (member.pending === false && store.takeScreening(member.guild.id, member.id)) await applyNow(member);
  }

  async function tick(client) {
    for (const row of store.due(clock())) {
      const retry = () => (row.attempts + 1 >= MAX_ATTEMPTS
        ? store.done(row)
        : store.postpone(row, clock() + RETRY, row.attempts + 1));
      try {
        const guild = client.guilds.cache.get(row.guild_id);
        const rule = store.rule(row.rule_id);
        if (!rule) { store.done(row); continue; }
        if (!guild) { retry(); continue; }
        const member = await guild.members.fetch(row.user_id);
        if (member.pending) { store.postpone(row, clock() + RETRY, row.attempts); continue; }
        const { skipped } = await grant(member, [rule]);
        if (skipped.length) {
          console.warn(`[autorole] ${row.guild_id} ${rule.role_id}: ${skipped[0].reason}`);
          retry();
        } else store.done(row);
      } catch (err) {
        if (err.code === UNKNOWN_MEMBER) store.done(row);
        else { console.error('[autorole] tick:', err.message); retry(); }
      }
    }
  }

  return { onJoin, onUpdate, tick, grant, immediate };
}

module.exports = { createEngine, matches };
