// 對局分析：10 人戰績、陣容勝率預估、威脅玩家與針對建議、時間軸提醒
const riot = require('../riot');
const dd = require('../ddragon');
const store = require('../db');
const stats = require('./stats');
const { tierScore, rankText, soloEntry, flexEntry, winrate, pct, ROLE_ZH, QUEUE_ZH } = require('../util');

const ROLES = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];
const SMITE = 11;

function permutations(arr) {
  if (arr.length <= 1) return [arr];
  return arr.flatMap((x, i) => permutations([...arr.slice(0, i), ...arr.slice(i + 1)]).map((p) => [x, ...p]));
}
const ROLE_PERMS = permutations(ROLES);

// 依資料庫累積的英雄位置分布＋懲戒推測每人位置（粗估）
function guessRoles(players) {
  const tagPrior = (c, role) => {
    const t = dd.champ(c).tags;
    return ({
      TOP: t.includes('Fighter') || t.includes('Tank') ? 2 : 0,
      JUNGLE: t.includes('Assassin') || t.includes('Fighter') ? 1 : 0,
      MIDDLE: t.includes('Mage') || t.includes('Assassin') ? 2 : 0,
      BOTTOM: t.includes('Marksman') ? 3 : 0,
      UTILITY: t.includes('Support') ? 3 : 0,
    })[role];
  };
  const counts = players.map((p) => stats.champRoleCounts(p.championId));
  let best = null;
  let bestScore = -Infinity;
  for (const perm of ROLE_PERMS) {
    let s = 0;
    perm.forEach((role, i) => {
      const p = players[i];
      const total = Object.values(counts[i]).reduce((a, b) => a + b, 0);
      s += total ? ((counts[i][role] || 0) / total) * 5 : tagPrior(p.championId, role);
      const hasSmite = p.spell1Id === SMITE || p.spell2Id === SMITE;
      if (hasSmite && role === 'JUNGLE') s += 10;
      if (hasSmite && role !== 'JUNGLE') s -= 5;
    });
    if (s > bestScore) { bestScore = s; best = perm; }
  }
  return best;
}

async function playerInfo(p, guildId, deep) {
  const info = {
    puuid: p.puuid, riotId: p.riotId || null, championId: p.championId, teamId: p.teamId,
    spell1Id: p.spell1Id, spell2Id: p.spell2Id, hidden: !p.puuid || !p.riotId,
    solo: null, flex: null, mastery: null, recent: null, champStats: null, chicken: null,
  };
  if (info.hidden) return info; // 開了隱藏名稱：不查、不還原身分（Riot 政策）
  const [entries, mastery] = await Promise.all([
    riot.leagueByPuuid(p.puuid).catch(() => null),
    riot.masteryByChamp(p.puuid, p.championId).catch(() => null),
  ]);
  info.solo = soloEntry(entries);
  info.flex = flexEntry(entries);
  info.mastery = mastery;
  if (guildId) {
    const ck = store.get('SELECT * FROM chicken WHERE guild_id = ? AND puuid = ?', guildId, p.puuid);
    if (ck) {
      const votes = store.all('SELECT reason FROM chicken_votes WHERE guild_id = ? AND puuid = ?', guildId, p.puuid);
      info.chicken = { ...ck, count: 1 + votes.length, reasons: [ck.reason, ...votes.map((v) => v.reason).filter(Boolean)] };
    }
  }
  if (deep) {
    await stats.syncMatches(p.puuid, 10).catch(() => null);
    const recent = stats.rows(p.puuid, 10);
    info.recent = stats.summarize(recent);
    const champRows = store.all('SELECT win, kills, deaths, assists FROM user_matches WHERE puuid = ? AND champ_id = ? ORDER BY ts DESC LIMIT 20', p.puuid, p.championId);
    if (champRows.length) {
      const w = champRows.filter((r) => r.win).length;
      info.champStats = {
        games: champRows.length, winrate: w / champRows.length,
        kda: champRows.reduce((s, r) => s + r.kills + r.assists, 0) / Math.max(1, champRows.reduce((s, r) => s + r.deaths, 0)),
      };
    }
  }
  return info;
}

// 個人實力分（約 1～11）
function powerOf(pi) {
  const e = pi.solo || pi.flex;
  let s = e ? tierScore(e.tier, e.rank, e.leaguePoints) : 3.5; // 未定級視為銀牌附近
  if (e) {
    const games = e.wins + e.losses;
    s += Math.max(-1, Math.min(1, (winrate(e.wins, e.losses) - 0.5) * 4 * Math.min(1, games / 30)));
  }
  const ml = pi.mastery?.championLevel || 0;
  s += Math.min(1, ml / 10);
  if (pi.champStats?.games >= 5) s += Math.max(-1, Math.min(1, (pi.champStats.winrate - 0.5) * 3));
  if (pi.recent?.games >= 5) s += Math.max(-0.5, Math.min(0.5, (pi.recent.winrate - 0.5) * 2));
  if (pi.mastery && pi.mastery.championPoints < 5000) s -= 0.5; // 首次玩這隻
  return s;
}

function compProfile(team) {
  let ad = 0, ap = 0, tanks = 0, early = 0, late = 0, engage = 0;
  for (const p of team) {
    const c = dd.champ(p.championId);
    ad += c.info.attack; ap += c.info.magic;
    if (c.tags.includes('Tank')) { tanks++; engage++; }
    if (c.tags.includes('Assassin') || c.tags.includes('Fighter')) early++;
    if (c.tags.includes('Marksman') || (c.tags.includes('Mage') && !c.tags.includes('Assassin'))) late++;
    if (c.tags.includes('Support') && c.tags.includes('Tank')) engage++;
  }
  const apShare = ap / Math.max(1, ad + ap);
  let score = 0;
  score -= Math.abs(apShare - 0.45) * 2; // 物魔太偏扣分
  score += tanks === 0 ? -0.6 : tanks >= 3 ? 0.2 : 0.3;
  score += engage ? 0.2 : -0.2;
  return { apShare, tanks, early, late, engage, score };
}

const TAG_TIPS = {
  Assassin: ['他是刺客：脆皮位保持視野、跟隊友一起行動', '提早做防禦裝（例如中婭、守護天使）', '6 級前趁他不在時壓線換血'],
  Marksman: ['他是射手：前期 gank 下路壓制最有效', '團戰繞後切他，或派刺客/坦克盯防', '別讓他無傷吃到中後期'],
  Mage: ['他是法師：近身與突進可以克制他', '考慮提早做魔抗', '他交技能後是換血窗口'],
  Tank: ['他是坦克：考慮百分比傷害裝', '別在他開團時站成一堆', '拉扯他，打他身後的輸出'],
  Fighter: ['他是戰士：保持距離風箏，不要跟他硬拚久戰', '集火控制他再輸出', '重傷裝可以壓他的回復'],
  Support: ['他是輔助：打野入侵時要留意他的視野布置', '抓他落單時的視野據點', '開團先手可以壓制他'],
};

function threatTips(threat) {
  const c = dd.champ(threat.championId);
  const tips = [];
  for (const t of c.tags) tips.push(...(TAG_TIPS[t] || []).slice(0, 2));
  return [...new Set(tips)].slice(0, 3);
}

async function analyze(game, { guildId, focusPuuid, deep = true } = {}) {
  await dd.load();
  const infos = await Promise.all(game.participants.map((p) => playerInfo(p, guildId, deep)));
  const blue = infos.filter((p) => p.teamId === 100);
  const red = infos.filter((p) => p.teamId === 200);
  const br = guessRoles(blue);
  const rr = guessRoles(red);
  blue.forEach((p, i) => { p.role = br[i]; });
  red.forEach((p, i) => { p.role = rr[i]; });
  for (const p of infos) p.power = powerOf(p);

  const avg = (t) => t.reduce((s, p) => s + p.power, 0) / t.length;
  const playerDiff = avg(blue) - avg(red);
  const bc = compProfile(blue);
  const rc = compProfile(red);
  const compDiff = bc.score - rc.score;
  let laneDiff = 0;
  for (const role of ROLES) {
    const b = blue.find((p) => p.role === role);
    const r = red.find((p) => p.role === role);
    if (!b || !r) continue;
    const mw = stats.matchupWinrate(b.championId, r.championId, role);
    if (mw && mw.games >= 3) laneDiff += (mw.winrate - 0.5) * Math.min(1, mw.games / 10);
  }
  // 加權：個人 50%、陣容 30%、對線 20%
  const z = 0.5 * playerDiff * 1.1 + 0.3 * compDiff * 1.5 + 0.2 * laneDiff * 4;
  let blueWin = 1 / (1 + Math.exp(-z));
  blueWin = Math.max(0.25, Math.min(0.75, blueWin)); // 誠實一點：單局預估不可能太篤定

  const focus = infos.find((p) => p.puuid && p.puuid === focusPuuid);
  const myTeam = focus?.teamId || 100;
  const enemies = infos.filter((p) => p.teamId !== myTeam && !p.hidden);
  const threat = enemies.sort((a, b) => b.power + (b.champStats?.games || 0) / 20 - (a.power + (a.champStats?.games || 0) / 20))[0] || null;

  const timeline = buildTimeline(myTeam === 100 ? bc : rc, myTeam === 100 ? rc : bc, myTeam === 100 ? blue : red, myTeam === 100 ? red : blue);

  return { game, infos, blue, red, blueWin, playerDiff, compDiff, laneDiff, bc, rc, threat, threatTips: threat ? threatTips(threat) : [], myTeam, timeline };
}

function buildTimeline(mine, theirs, myPlayers, theirPlayers) {
  const theirJg = theirPlayers.find((p) => p.role === 'JUNGLE');
  const jgEarly = theirJg && dd.champ(theirJg.championId).tags.some((t) => t === 'Assassin' || t === 'Fighter');
  const out = [];
  out.push({ min: 3, text: jgEarly ? `對方打野（${dd.champName(theirJg.championId)}）偏前期，注意 3 分鐘左右第一輪 gank 或入侵，可考慮插河道眼。` : '第一輪打野路線快到了，河道視野先做好。' });
  out.push({ min: 8, text: mine.early > theirs.early ? '我方前期較強：可以考慮集合打小龍或先鋒，壓節奏。' : '對方前期較強：可以考慮先保住線上，等裝備成形再打資源。' });
  out.push({ min: 14, text: '中期了：可以考慮把優勢路的推線換成塔皮，或集合在下一條龍前布視野。' });
  out.push({ min: 20, text: mine.late >= theirs.late ? '我方後期不差：別亂接團，可以等對方犯錯。' : '對方後期較強：可以考慮趁現在逼團或拿大龍/巴龍。' });
  if (theirs.tanks >= 3) out[3].text += ' 對方坦克多，記得補百分比傷害。';
  if (theirs.apShare > 0.65) out[2].text += ' 對方魔傷偏高，前排可以考慮魔抗。';
  if (theirs.apShare < 0.3) out[2].text += ' 對方物傷偏高，前排可以考慮護甲。';
  return out;
}

function playerLine(p) {
  const name = dd.champName(p.championId);
  if (p.hidden) return `**${name}** · 隱藏玩家`;
  const parts = [`**${name}**`, p.riotId];
  const e = p.solo || p.flex;
  parts.push(e ? `${rankText(e)}（${pct(winrate(e.wins, e.losses))}，${e.wins + e.losses} 場）` : '未定級');
  if (p.champStats) parts.push(`本英雄 ${p.champStats.games} 場 ${pct(p.champStats.winrate)} KDA ${p.champStats.kda.toFixed(1)}`);
  if (p.mastery) parts.push(`熟練 Lv${p.mastery.championLevel}`);
  if (p.recent) parts.push(`近況 ${p.recent.streak}`);
  const tags = [];
  if (p.mastery && p.mastery.championPoints < 5000) tags.push('首次玩此英雄');
  if (p.recent) tags.push(...stats.styleTags(p.recent).filter((t) => ['絕活哥', '連勝中', '連敗中'].includes(t)));
  if (p.chicken) tags.push(`🐔菜雞名單（${p.chicken.count}人回報）`);
  if (tags.length) parts.push(`〔${tags.join('、')}〕`);
  return parts.join(' · ');
}

function queueName(id) {
  return QUEUE_ZH[id] || `模式 ${id}`;
}

module.exports = { analyze, playerLine, queueName, guessRoles, compProfile, powerOf, ROLE_ZH };
