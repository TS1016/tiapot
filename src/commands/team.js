// 自訂分隊：/team start|add|remove|split|result|setscore|elo
const {
  SlashCommandBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
} = require('discord.js');
const riot = require('../riot');
const store = require('../db');
const music = require('../music');
const activities = require('../activities');
const split = require('../lol/teamsplit');
const { embed, COLORS, tierScore, soloEntry, flexEntry, ROLE_ZH, replyError, isAdmin } = require('../util');

const sessions = new Map(); // guildId -> session
const MODES = { balanced: '平衡模式', roles: '位置模式', captain: '隊長模式', random: '純隨機' };

async function scoreOf(guildId, userId) {
  const manual = store.get('SELECT score FROM manual_score WHERE guild_id = ? AND user_id = ?', guildId, userId)?.score;
  const elo = store.get('SELECT rating FROM elo WHERE guild_id = ? AND user_id = ?', guildId, userId)?.rating ?? 1000;
  const eloScaled = Math.max(1, Math.min(11, 5 + (elo - 1000) / 100));
  let tier = manual ?? null;
  if (tier == null) {
    const l = store.link(userId);
    if (l) {
      const entries = await riot.leagueByPuuid(l.puuid).catch(() => null);
      const e = soloEntry(entries) || flexEntry(entries);
      tier = e ? tierScore(e.tier, e.rank, e.leaguePoints) : null;
    }
  }
  if (tier == null) tier = 4; // 不知道實力的人當作中間值
  return Math.round((tier * 0.6 + eloScaled * 0.4) * 100) / 100;
}

function panel(s) {
  const lines = [...s.players.entries()].map(([id, p], n) => `${n + 1}. <@${id}>${p.roles.length ? `（${p.roles.map((r) => ROLE_ZH[r]).join('、')}）` : ''}`);
  const e = embed(`自訂報名（${s.players.size}/10）· ${MODES[s.mode]}`, COLORS.main)
    .setDescription(lines.join('\n') || '還沒有人報名，按「加入」！')
    .setFooter({ text: '可選偏好位置（最多 2 個）· 滿 10 人按「分隊」· /stop team 可結束' });
  if (s.result) {
    const fmt = (team, roles) => team.map((p) => `<@${p.id}>${roles ? ` · ${ROLE_ZH[roles[p.id]]}` : ''}（${p.score}）`).join('\n');
    e.addFields(
      { name: `🟦 藍隊（總分 ${s.result.blueSum.toFixed(1)}）`, value: fmt(s.result.blue, s.result.blueRoles), inline: true },
      { name: `🟥 紅隊（總分 ${s.result.redSum.toFixed(1)}）`, value: fmt(s.result.red, s.result.redRoles), inline: true },
      { name: '分差', value: `${s.result.diff.toFixed(2)}${s.result.rolesFailed ? '（位置偏好湊不齊，改用平衡分隊）' : ''}` },
    );
  }
  const rows = [];
  if (s.phase === 'signup' || s.phase === 'split') {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('team:join').setLabel('加入').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('team:leave').setLabel('退出').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId('team:split').setLabel('分隊').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('team:reroll').setLabel('重抽').setStyle(ButtonStyle.Secondary).setDisabled(!s.result),
      new ButtonBuilder().setCustomId('team:go').setLabel('開打').setStyle(ButtonStyle.Danger).setDisabled(!s.result),
    ));
    rows.push(new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder().setCustomId('team:roles').setPlaceholder('選擇偏好位置（最多 2 個）').setMinValues(0).setMaxValues(2)
        .addOptions(split.ROLES.map((r) => ({ label: ROLE_ZH[r], value: r }))),
    ));
  } else if (s.phase === 'playing') {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('team:win:blue').setLabel('藍隊贏').setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId('team:win:red').setLabel('紅隊贏').setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId('team:end').setLabel('結束（拉回大廳）').setStyle(ButtonStyle.Secondary),
    ));
  } else if (s.phase === 'captain') {
    const left = [...s.players.keys()].filter((id) => !s.cap.blue.includes(id) && !s.cap.red.includes(id));
    const turn = s.cap.order[s.cap.step];
    const capId = turn === 'blue' ? s.cap.blue[0] : s.cap.red[0];
    e.addFields(
      { name: '🟦 藍隊', value: s.cap.blue.map((id) => `<@${id}>`).join('\n'), inline: true },
      { name: '🟥 紅隊', value: s.cap.red.map((id) => `<@${id}>`).join('\n'), inline: true },
      { name: '輪到', value: `<@${capId}>（${turn === 'blue' ? '藍隊' : '紅隊'}隊長）選人` },
    );
    if (left.length) {
      rows.push(new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder().setCustomId('team:cap').setPlaceholder('隊長選一個人')
          .addOptions(left.map((id) => ({ label: s.names.get(id) || id, value: id }))),
      ));
    }
  }
  return { embeds: [e], components: rows };
}

async function refresh(s, i) {
  const payload = panel(s);
  if (i?.isMessageComponent?.()) return i.update(payload);
  const ch = await i?.client.channels.fetch(s.channelId).catch(() => null);
  const msg = await ch?.messages.fetch(s.messageId).catch(() => null);
  if (msg) await msg.edit(payload);
}

async function doSplit(guild, s, reroll = false) {
  const players = [];
  for (const [id, p] of s.players) players.push({ id, roles: p.roles, score: await scoreOf(guild.id, id) });
  if (s.mode === 'roles') s.result = split.roles(players, { reroll });
  else if (s.mode === 'random') s.result = split.random(players);
  else s.result = split.balanced(players, { reroll });
  s.phase = 'split';
}

async function moveMembers(guild, ids, channelId) {
  if (!channelId) return;
  for (const id of ids) {
    const m = await guild.members.fetch(id).catch(() => null);
    if (m?.voice?.channelId) await m.voice.setChannel(channelId).catch(() => {});
  }
}

async function finish(guild, s, reason) {
  sessions.delete(guild.id);
  activities.unregister(guild.id, `team-${s.id}`);
  const set = store.settings(guild.id);
  if (s.phase === 'playing' && set.voice_lobby) await moveMembers(guild, [...s.players.keys()], set.voice_lobby);
  s.phase = 'done';
  const ch = await guild.client.channels.fetch(s.channelId).catch(() => null);
  const msg = await ch?.messages.fetch(s.messageId).catch(() => null);
  if (msg) await msg.edit({ components: [], content: reason === 'stopped' ? '（分隊已被停止）' : '（分隊已結束）' }).catch(() => {});
}

function recordResult(guildId, s, winner) {
  const blueIds = s.result.blue.map((p) => p.id);
  const redIds = s.result.red.map((p) => p.id);
  const rating = (id) => store.get('SELECT rating FROM elo WHERE guild_id = ? AND user_id = ?', guildId, id)?.rating ?? 1000;
  const d = split.eloUpdate(blueIds.map(rating), redIds.map(rating), winner === 'blue');
  const upd = (id, delta, won) => store.run(`INSERT INTO elo (guild_id, user_id, rating, games, wins) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(guild_id, user_id) DO UPDATE SET rating = rating + ?, games = games + 1, wins = wins + ?`, guildId, id, 1000 + delta, won, delta, won);
  blueIds.forEach((id) => upd(id, d.blue, winner === 'blue' ? 1 : 0));
  redIds.forEach((id) => upd(id, d.red, winner === 'red' ? 1 : 0));
  store.run('INSERT INTO custom_games (guild_id, blue, red, winner, ts) VALUES (?,?,?,?,?)', guildId, JSON.stringify(blueIds), JSON.stringify(redIds), winner, Date.now());
  return Math.abs(d.blue).toFixed(1);
}

module.exports = {
  name: 'team',
  commands: [{
    data: new SlashCommandBuilder().setName('team').setDescription('自訂分隊系統')
      .addSubcommand((c) => c.setName('start').setDescription('開一個報名面板')
        .addStringOption((o) => o.setName('mode').setDescription('分隊模式').addChoices(...Object.entries(MODES).map(([value, name]) => ({ name, value })))))
      .addSubcommand((c) => c.setName('add').setDescription('幫成員報名').addUserOption((o) => o.setName('member').setDescription('成員').setRequired(true)))
      .addSubcommand((c) => c.setName('remove').setDescription('把成員移出報名').addUserOption((o) => o.setName('member').setDescription('成員').setRequired(true)))
      .addSubcommand((c) => c.setName('split').setDescription('立即分隊（可換模式）')
        .addStringOption((o) => o.setName('mode').setDescription('分隊模式').addChoices(...Object.entries(MODES).map(([value, name]) => ({ name, value })))))
      .addSubcommand((c) => c.setName('result').setDescription('記錄勝方（更新群內 Elo）')
        .addStringOption((o) => o.setName('winner').setDescription('勝方').setRequired(true).addChoices({ name: '藍隊', value: 'blue' }, { name: '紅隊', value: 'red' })))
      .addSubcommand((c) => c.setName('setscore').setDescription('手動設定成員實力分（1～10，沒綁帳號時用）')
        .addUserOption((o) => o.setName('member').setDescription('成員').setRequired(true))
        .addNumberOption((o) => o.setName('score').setDescription('1 = 鐵牌、5 = 白金、10 = 菁英').setRequired(true).setMinValue(1).setMaxValue(11)))
      .addSubcommand((c) => c.setName('elo').setDescription('群內自訂 Elo 排名')),
    async execute(i) {
      const sub = i.options.getSubcommand();
      const g = i.guild;
      let s = sessions.get(g.id);
      if (sub === 'start') {
        if (s) return replyError(i, '已經有一個分隊在進行中，先 /stop team 再開新的。');
        s = { id: Date.now().toString(36), guildId: g.id, channelId: i.channelId, ownerId: i.user.id, mode: i.options.getString('mode') || 'balanced', players: new Map(), names: new Map(), phase: 'signup', result: null };
        s.players.set(i.user.id, { roles: [] });
        s.names.set(i.user.id, i.member.displayName);
        await i.reply(panel(s));
        s.messageId = (await i.fetchReply()).id;
        sessions.set(g.id, s);
        activities.register(g.id, { id: `team-${s.id}`, type: 'team', label: '自訂分隊面板', ownerId: i.user.id, channelId: i.channelId, stop: (r) => finish(g, s, r) });
        return;
      }
      if (sub === 'setscore') {
        if (!isAdmin(i.member)) return replyError(i, '只有管理員可以設定實力分。');
        const m = i.options.getUser('member');
        store.run('INSERT INTO manual_score (guild_id, user_id, score) VALUES (?,?,?) ON CONFLICT(guild_id, user_id) DO UPDATE SET score = excluded.score', g.id, m.id, i.options.getNumber('score'));
        return i.reply({ content: `已把 <@${m.id}> 的實力分設為 ${i.options.getNumber('score')}。`, allowedMentions: { parse: [] } });
      }
      if (sub === 'elo') {
        const rows = store.all('SELECT * FROM elo WHERE guild_id = ? ORDER BY rating DESC LIMIT 20', g.id);
        return i.reply({ embeds: [embed('群內自訂 Elo 排名').setDescription(rows.map((r, n) => `${n + 1}. <@${r.user_id}> ${Math.round(r.rating)}（${r.wins}勝/${r.games}場）`).join('\n') || '還沒有記錄')] });
      }
      if (!s) return replyError(i, '目前沒有分隊，先用 /team start。');
      if (sub === 'add' || sub === 'remove') {
        const m = i.options.getMember('member');
        if (sub === 'add') {
          if (s.players.size >= 10) return replyError(i, '已經滿 10 人了。');
          s.players.set(m.id, { roles: [] });
          s.names.set(m.id, m.displayName);
        } else s.players.delete(m.id);
        s.result = null;
        s.phase = 'signup';
        await refresh(s, i);
        return i.reply({ content: '已更新報名名單。', ephemeral: true });
      }
      if (sub === 'split') {
        if (i.options.getString('mode')) s.mode = i.options.getString('mode');
        await i.deferReply({ ephemeral: true });
        await startSplit(i, g, s);
        await refresh(s, i);
        return i.editReply('已分隊。');
      }
      if (sub === 'result') {
        if (!s.result) return replyError(i, '還沒分隊。');
        const pts = recordResult(g.id, s, i.options.getString('winner'));
        await i.reply(`已記錄：${i.options.getString('winner') === 'blue' ? '藍隊' : '紅隊'}勝，Elo 變動 ±${pts}。`);
        return finish(g, s, 'done');
      }
    },
  }],
  async onComponent(i, [action, arg]) {
    const g = i.guild;
    const s = sessions.get(g.id);
    if (!s) return i.reply({ content: '這個分隊已經結束了。', ephemeral: true });
    const host = i.user.id === s.ownerId || isAdmin(i.member);
    if (action === 'join') {
      if (s.players.size >= 10 && !s.players.has(i.user.id)) return i.reply({ content: '已經滿 10 人。', ephemeral: true });
      s.players.set(i.user.id, s.players.get(i.user.id) || { roles: [] });
      s.names.set(i.user.id, i.member.displayName);
      s.result = null; s.phase = 'signup';
      return refresh(s, i);
    }
    if (action === 'leave') {
      s.players.delete(i.user.id);
      s.result = null; s.phase = 'signup';
      return refresh(s, i);
    }
    if (action === 'roles') {
      if (!s.players.has(i.user.id)) return i.reply({ content: '先按「加入」再選位置。', ephemeral: true });
      s.players.get(i.user.id).roles = i.values;
      return refresh(s, i);
    }
    if (action === 'split' || action === 'reroll') {
      if (!host) return i.reply({ content: '只有開團的人或管理員可以分隊。', ephemeral: true });
      if (s.players.size < 2) return i.reply({ content: '至少要 2 個人。', ephemeral: true });
      await i.deferUpdate();
      await startSplit(i, g, s, action === 'reroll');
      return i.editReply(panel(s));
    }
    if (action === 'cap') {
      const turn = s.cap.order[s.cap.step];
      const capId = turn === 'blue' ? s.cap.blue[0] : s.cap.red[0];
      if (i.user.id !== capId) return i.reply({ content: '還沒輪到你選。', ephemeral: true });
      s.cap[turn].push(i.values[0]);
      s.cap.step++;
      const left = [...s.players.keys()].filter((id) => !s.cap.blue.includes(id) && !s.cap.red.includes(id));
      if (!left.length || s.cap.step >= s.cap.order.length) {
        for (const id of left) (s.cap.blue.length <= s.cap.red.length ? s.cap.blue : s.cap.red).push(id);
        const toP = async (id) => ({ id, roles: s.players.get(id).roles, score: await scoreOf(g.id, id) });
        const blue = await Promise.all(s.cap.blue.map(toP));
        const red = await Promise.all(s.cap.red.map(toP));
        const sum = (t) => t.reduce((x, p) => x + p.score, 0);
        s.result = { blue, red, blueSum: sum(blue), redSum: sum(red), diff: Math.abs(sum(blue) - sum(red)) };
        s.phase = 'split';
      }
      return refresh(s, i);
    }
    if (action === 'go') {
      if (!host) return i.reply({ content: '只有開團的人或管理員可以開打。', ephemeral: true });
      const set = store.settings(g.id);
      s.phase = 'playing';
      await i.update(panel(s));
      await moveMembers(g, s.result.blue.map((p) => p.id), set.voice_blue);
      await moveMembers(g, s.result.red.map((p) => p.id), set.voice_red);
      const opening = store.get("SELECT tracks FROM playlists WHERE guild_id = ? AND name = '開打'", g.id);
      if (opening && set.voice_blue) {
        for (const q of JSON.parse(opening.tracks).slice(0, 20)) await music.add(g, set.voice_blue, i.channelId, q, i.user.id).catch(() => {});
      }
      if (!set.voice_blue || !set.voice_red) await i.followUp({ content: '提示：管理員用 /setup 設定藍隊、紅隊語音頻道後，按開打會自動把大家移過去。', ephemeral: true });
      return;
    }
    if (action === 'win') {
      if (!host) return i.reply({ content: '只有開團的人或管理員可以記錄結果。', ephemeral: true });
      const pts = recordResult(g.id, s, arg);
      await i.reply(`🏆 ${arg === 'blue' ? '藍隊' : '紅隊'}勝！Elo 變動 ±${pts}。`);
      return finish(g, s, 'done');
    }
    if (action === 'end') {
      if (!host) return i.reply({ content: '只有開團的人或管理員可以結束。', ephemeral: true });
      await i.deferUpdate();
      return activities.stop(g.id, `team-${s.id}`, 'done');
    }
  },
};

async function startSplit(i, g, s, reroll = false) {
  if (s.mode === 'captain' && !reroll) {
    const ids = [...s.players.keys()];
    const shuffled = ids.sort(() => Math.random() - 0.5);
    s.cap = { blue: [shuffled[0]], red: [shuffled[1]], order: split.captainOrder(Math.max(0, ids.length - 2)), step: 0 };
    s.phase = 'captain';
    s.result = null;
    return;
  }
  await doSplit(g, s, reroll);
}
