// 賽後處理：戰報、五殺公告、段位變化、成就、群組寵物、預測結算
const riot = require('../riot');
const store = require('../db');
const dd = require('../ddragon');
const stats = require('./stats');
const { embed, COLORS, kda, rankText, soloEntry, tierScore, TIER_ZH, pick, riotIdText } = require('../util');

const ACHIEVEMENTS = [
  { code: 'PENTA', name: '五殺達成', check: (r) => r.some((x) => x.penta > 0) },
  { code: 'STREAK5', name: '排位五連勝', check: (r) => r.filter((x) => [420, 440].includes(x.queue)).slice(0, 5).length === 5 && r.filter((x) => [420, 440].includes(x.queue)).slice(0, 5).every((x) => x.win) },
  { code: 'WEEK50', name: '一週打 50 場（肝帝）', check: (r) => r.filter((x) => x.ts > Date.now() - 7 * 86400e3).length >= 50 },
  { code: 'TEN_CHAMPS', name: '用 10 隻不同英雄獲勝', check: (r) => new Set(r.filter((x) => x.win).map((x) => x.champ_id)).size >= 10 },
  { code: 'DEATHLESS', name: '零死亡且 10 次以上擊殺參與', check: (r) => r.some((x) => x.deaths === 0 && x.kills + x.assists >= 10) },
  { code: 'CS10', name: '每分鐘補兵 10 隻', check: (r) => r.some((x) => x.duration > 900 && x.cs / (x.duration / 60) >= 10) },
  { code: 'VISION80', name: '單場視野分 80', check: (r) => r.some((x) => x.vision >= 80) },
  { code: 'TILT5', name: '心態爆炸：五連敗', check: (r) => r.slice(0, 5).length === 5 && r.slice(0, 5).every((x) => !x.win) },
];

function playerScore(p, totalKills) {
  const kp = totalKills ? (p.kills + p.assists) / totalKills : 0;
  return (p.kills + p.assists) / Math.max(1, p.deaths) + kp * 5 + (p.totalDamageDealtToChampions || 0) / 10000 + (p.visionScore || 0) / 40;
}

// members: [{ userId, puuid }] 這場裡的本群成員
async function process(client, guild, match, members, channel) {
  stats.ingest(match);
  const info = match.info;
  const ps = info.participants;
  const teamKills = { 100: 0, 200: 0 };
  for (const p of ps) teamKills[p.teamId] += p.kills;
  const scored = ps.map((p) => ({ p, s: playerScore(p, teamKills[p.teamId]) })).sort((a, b) => b.s - a.s);
  const mvp = scored[0].p;
  const worst = scored[scored.length - 1].p;
  const winTeam = ps.find((p) => p.win)?.teamId;
  const minutes = Math.round(info.gameDuration / 60);

  const lines = [];
  for (const m of members) {
    const p = ps.find((x) => x.puuid === m.puuid);
    if (!p) continue;
    lines.push(`<@${m.userId}> ${p.win ? '✅ 勝' : '❌ 敗'} · ${dd.champName(p.championId)} · ${p.kills}/${p.deaths}/${p.assists}（KDA ${kda(p.kills, p.deaths, p.assists)}）· 補兵 ${(p.totalMinionsKilled || 0) + (p.neutralMinionsKilled || 0)} · 視野 ${p.visionScore}`);
  }
  const anyWin = members.some((m) => ps.find((x) => x.puuid === m.puuid)?.win);
  const e = embed(`賽後戰報 · ${anyWin ? '勝利' : '敗北'}（${minutes} 分鐘）`, anyWin ? COLORS.good : COLORS.bad)
    .setDescription(lines.join('\n') || '—')
    .addFields(
      { name: '🏆 全場 MVP', value: `${dd.champName(mvp.championId)}（${mvp.riotIdGameName || '玩家'}）${mvp.kills}/${mvp.deaths}/${mvp.assists}`, inline: true },
      { name: '🕳️ 最需要加油', value: `${dd.champName(worst.championId)}（${worst.riotIdGameName || '玩家'}）${worst.kills}/${worst.deaths}/${worst.assists}`, inline: true },
    );
  // 毒舌評語：只針對有加入整人名單的本群成員
  const worstMember = members.find((m) => m.puuid === worst.puuid);
  if (worstMember && store.optedIn(guild.id, worstMember.userId)) {
    e.addFields({ name: '毒舌評語', value: `<@${worstMember.userId}> ${pick(['這場你是在幫對面上分嗎？', '建議下一場先去打人機暖身。', `${worst.deaths} 次陣亡，泉水都認識你了。`, '你的裝備很新，因為沒什麼機會用到。'])}` });
  }
  await channel.send({ embeds: [e] }).catch(() => {});

  // 五殺
  for (const m of members) {
    const p = ps.find((x) => x.puuid === m.puuid);
    if (p?.pentaKills > 0) await channel.send(`🎆🎆🎆 **五殺！** <@${m.userId}> 用 ${dd.champName(p.championId)} 拿下五殺！已記入名人堂。`).catch(() => {});
  }

  // 段位變化、成就、目標
  for (const m of members) {
    await rankCheck(guild, m, channel, [420, 440].includes(info.queueId)).catch(() => {});
    await achievementCheck(m, channel);
  }

  // 群組寵物
  petUpdate(guild.id, members.map((m) => ps.find((x) => x.puuid === m.puuid)).filter(Boolean), channel);
  return { winTeam };
}

async function rankCheck(guild, m, channel, ranked) {
  if (!ranked) return;
  const entries = await riot.leagueByPuuid(m.puuid, 0); // ttl 0 = 強制重新抓
  const solo = soloEntry(entries);
  if (!solo) return;
  const prev = store.get('SELECT * FROM rank_state WHERE puuid = ?', m.puuid);
  store.run(`INSERT INTO rank_state (puuid, tier, rank, lp, wins, losses, updated) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(puuid) DO UPDATE SET tier=excluded.tier, rank=excluded.rank, lp=excluded.lp, wins=excluded.wins, losses=excluded.losses, updated=excluded.updated`,
  m.puuid, solo.tier, solo.rank, solo.leaguePoints, solo.wins, solo.losses, Date.now());
  store.run('INSERT INTO lp_history (puuid, ts, tier, rank, lp) VALUES (?,?,?,?,?)', m.puuid, Date.now(), solo.tier, solo.rank, solo.leaguePoints);
  if (prev && (prev.tier !== solo.tier || prev.rank !== solo.rank)) {
    const up = tierScore(solo.tier, solo.rank) > tierScore(prev.tier, prev.rank);
    await channel.send(up ? `🎉 恭喜 <@${m.userId}> 升上 **${rankText(solo)}**！` : `📉 <@${m.userId}> 掉到 **${rankText(solo)}**，抱抱。`).catch(() => {});
  }
  const goal = store.get('SELECT * FROM goals WHERE guild_id = ? AND user_id = ? AND achieved = 0', guild.id, m.userId);
  if (goal && tierScore(solo.tier, solo.rank) >= tierScore(goal.tier, 'IV')) {
    store.run('UPDATE goals SET achieved = 1 WHERE guild_id = ? AND user_id = ?', guild.id, m.userId);
    await channel.send(`🏁 <@${m.userId}> 達成目標：**${TIER_ZH[goal.tier]}**！`).catch(() => {});
  }
}

async function achievementCheck(m, channel) {
  const rows = stats.rows(m.puuid, 100);
  for (const a of ACHIEVEMENTS) {
    if (store.get('SELECT 1 FROM achievements WHERE puuid = ? AND code = ?', m.puuid, a.code)) continue;
    if (a.check(rows)) {
      store.run('INSERT INTO achievements (puuid, code, ts) VALUES (?,?,?)', m.puuid, a.code, Date.now());
      await channel.send(`🏅 <@${m.userId}> 解鎖成就：**${a.name}**`).catch(() => {});
    }
  }
}

function petUpdate(guildId, participants, channel) {
  const pet = store.get('SELECT * FROM pet WHERE guild_id = ?', guildId);
  if (!pet) return;
  let { xp, level, sick, loss_streak: ls } = pet;
  for (const p of participants) {
    if (p.win) { xp += 10; ls = 0; } else ls += 1;
  }
  let msg = null;
  while (xp >= level * 100) { xp -= level * 100; level++; msg = `🐣 群組寵物 **${pet.name}** 升到 ${level} 級了！`; }
  if (ls >= 3 && !sick) { sick = 1; msg = `🤒 大家連輸 ${ls} 場，**${pet.name}** 生病了… 用 /pet feed 餵牠。`; }
  store.run('UPDATE pet SET xp = ?, level = ?, sick = ?, loss_streak = ? WHERE guild_id = ?', xp, level, sick, ls, guildId);
  if (msg) channel.send(msg).catch(() => {});
}

module.exports = { process, ACHIEVEMENTS, achievementCheck, riotIdText };
