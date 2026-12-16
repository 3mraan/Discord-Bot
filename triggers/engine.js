const { blockReason } = require('../autorole/roles');
const { checkGates } = require('../gate');

const normalize = (s) => s.toLowerCase().replace(/[ً-ٟـ]/g, '').replace(/[أإآ]/g, 'ا')
  .replace(/\s+/g, ' ').trim();

function createEngine(store, clock = Date.now) {
  const invites = new Map(); // guildId -> Map(code -> uses)

  // الرتب هنا العضو بياخدها بنفسه، فممنوع أي صلاحيات إدارية نهائياً (approved = 0)
  async function give(member, roleId) {
    if (member.user.bot || member.pending) return false;
    if (member.roles.cache.has(roleId)) return false;
    const role = member.guild.roles.cache.get(roleId);
    const reason = checkGates(member, role) ?? blockReason(member.guild, role);
    if (reason) { console.warn(`[triggers] ${member.guild.id} ${roleId}: ${reason}`); return false; }
    await member.roles.add(roleId, 'Role Trigger');
    return true;
  }

  async function take(member, roleId) {
    if (!member.roles.cache.has(roleId) || blockReason(member.guild, member.guild.roles.cache.get(roleId))) return false;
    await member.roles.remove(roleId, 'Role Trigger');
    return true;
  }

  async function onMessage(msg) {
    if (!msg.guild || msg.author.bot || msg.webhookId || !msg.member) return;
    const { id: guildId } = msg.guild;
    const text = normalize(msg.content ?? '');
    let given = false;
    for (const r of store.active(guildId, 'message')) {
      if (r.channelId && r.channelId !== msg.channelId) continue;
      if (r.match === 'contains' ? text.includes(r.text) : text === r.text) {
        given = (await give(msg.member, r.roleId)) || given;
      }
    }
    if (given) await msg.react('✅').catch(() => {});
    const counting = store.active(guildId, 'count');
    if (counting.length) {
      const total = store.countMessage(guildId, msg.author.id, clock());
      for (const r of counting) if (total >= r.amount) await give(msg.member, r.roleId);
    }
  }

  async function onReaction(reaction, user, added) {
    if (user.bot) return;
    if (reaction.partial) await reaction.fetch();
    const { message, emoji } = reaction;
    if (!message.guildId) return;
    const rules = store.active(message.guildId, 'reaction')
      .filter((r) => r.messageId === message.id && r.emoji === (emoji.id ?? emoji.name));
    if (!rules.length) return;
    const guild = message.guild ?? reaction.client.guilds.cache.get(message.guildId);
    const member = await guild.members.fetch(user.id);
    for (const r of rules) {
      if (added) await give(member, r.roleId);
      else if (r.removable) await take(member, r.roleId);
    }
  }

  async function onButton(interaction) {
    const rule = store.get(Number(interaction.customId.split(':')[1]));
    if (!rule || rule.guildId !== interaction.guildId || !store.enabled(rule.guildId, 'button')) {
      return 'الزرار ده متوقف.';
    }
    const member = await interaction.guild.members.fetch(interaction.user.id);
    if (member.pending) return 'وافق على قوانين السيرفر الأول.';
    if (member.roles.cache.has(rule.roleId)) {
      if (!rule.removable) return 'الرتبة معاك بالفعل ✅';
      return (await take(member, rule.roleId)) ? 'اتشالت منك الرتبة.' : 'مقدرتش أشيل الرتبة، كلم الإدارة.';
    }
    return (await give(member, rule.roleId)) ? 'أخدت الرتبة ✅' : 'مقدرتش أديك الرتبة، كلم الإدارة.';
  }

  async function onUpdate(old, member) {
    if (member.pending) return;
    const { id: guildId } = member.guild;

    for (const roleId of store.grants(guildId, member.id, 'invite')) {
      await give(member, roleId);
      store.dropGrant(guildId, member.id, roleId, 'invite');
    }

    if (member.premiumSince) {
      for (const r of store.active(guildId, 'boost')) {
        if (await give(member, r.roleId)) store.addGrant(guildId, member.id, r.roleId, 'boost');
      }
    } else {
      // بنشيل بس الرتب اللي البوت نفسه اداها بسبب الـ Boost
      for (const roleId of store.grants(guildId, member.id, 'boost')) {
        await take(member, roleId);
        store.dropGrant(guildId, member.id, roleId, 'boost');
      }
    }

    if (old.partial) return;
    for (const r of store.active(guildId, 'hasrole')) {
      if (member.roles.cache.has(r.sourceId) && !old.roles.cache.has(r.sourceId)) await give(member, r.roleId);
    }
  }

  // بتتنادى كل دقيقة
  async function voiceTick(client) {
    for (const guild of client.guilds.cache.values()) {
      const rules = store.active(guild.id, 'voice');
      if (!rules.length) continue;
      for (const state of guild.voiceStates.cache.values()) {
        if (!state.channelId || state.channelId === guild.afkChannelId || state.deaf) continue;
        const member = state.member ?? await guild.members.fetch(state.id).catch(() => null);
        if (!member || member.user.bot) continue;
        const minutes = store.countVoice(guild.id, member.id);
        for (const r of rules) {
          if (minutes >= r.amount) await give(member, r.roleId).catch((e) => console.error('[triggers]', e.message));
        }
      }
    }
  }

  async function cacheInvites(guild) {
    if (!store.all(guild.id).some((r) => r.type === 'invite')) return;
    const list = await guild.invites.fetch().catch(() => null);
    if (list) invites.set(guild.id, new Map([...list.values()].map((i) => [i.code, i.uses])));
  }

  async function onJoin(member) {
    const { guild } = member;
    store.forget(guild.id, member.id);
    const before = invites.get(guild.id);
    if (!before) return cacheInvites(guild);
    await cacheInvites(guild);
    const used = [...invites.get(guild.id)].filter(([code, uses]) => uses > (before.get(code) ?? 0));
    if (used.length !== 1) return; // مش متأكدين دخل بأنهي رابط
    for (const r of store.active(guild.id, 'invite').filter((x) => x.code === used[0][0])) {
      if (member.pending) store.addGrant(guild.id, member.id, r.roleId, 'invite');
      else await give(member, r.roleId);
    }
  }

  return { onMessage, onReaction, onButton, onUpdate, onJoin, voiceTick, cacheInvites };
}

module.exports = { createEngine, normalize };
