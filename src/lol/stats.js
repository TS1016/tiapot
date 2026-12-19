// 比賽資料同步與統計：抓比賽 → 存進資料庫 → 算出玩家戰績摘要
const riot = require('../riot');
const store = require('../db');

const RANKED = new Set([420, 440]);

// 把一場比賽寫入資料庫（全部 10 人：戰績、對線、出裝），回傳是否為新資料
function ingest(m) {
  if (!m?.info?.participants) return false;
  const id = m.metadata.matchId;
  if (store.get('SELECT 1 FROM matchups WHERE match_id = ? LIMIT 1', id)) return false;
  const ps = m.info.participants;
  const dur = m.info.gameDuration || 0;
  const ts = m.info.gameEndTimestamp || m.info.gameCreation;
  const tx = store.db.transaction(() => {
    for (const p of ps) {
      const role = p.teamPosition || '';
      const opp = role ? ps.find((o) => o.teamId !== p.teamId && o.teamPosition === role) : null;
      const items = [p.item0, p.item1, p.item2, p.item3, p.item4, p.item5].filter((x) => x);
      store.run(`INSERT OR IGNORE INTO user_matches (puuid, match_id, champ_id, champ, role, win, kills, deaths, assists, cs, vision, duration, penta, queue, ts, team_id, opp_champ_id, items)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      p.puuid, id, p.championId, p.championName, role, p.win ? 1 : 0, p.kills, p.deaths, p.assists,
      (p.totalMinionsKilled || 0) + (p.neutralMinionsKilled || 0), p.visionScore || 0, dur, p.pentaKills || 0,
      m.info.queueId, ts, p.teamId, opp?.championId ?? null, JSON.stringify(items));
      store.run('INSERT OR IGNORE INTO matchups (match_id, champ_id, role, opp_champ_id, win) VALUES (?,?,?,?,?)',
        id, p.championId, role, opp?.championId ?? null, p.win ? 1 : 0);
      if (dur > 900) store.run('INSERT OR IGNORE INTO builds (match_id, champ_id, role, items, win) VALUES (?,?,?,?,?)',
        id, p.championId, role, JSON.stringify(items), p.win ? 1 : 0);
    }
  });
  tx();
  return true;
}

// 同步某玩家最近 count 場，回傳新抓到的比賽 id
async function syncMatches(puuid, count = 10, queue) {
  const ids = (await riot.matchIds(puuid, { count, queue })) || [];
  const fresh = [];
  for (const id of ids) {
    if (store.get('SELECT 1 FROM user_matches WHERE puuid = ? AND match_id = ?', puuid, id)) continue;
    const m = await riot.match(id);
    if (m) {
      ingest(m);
      fresh.push(id);
    }
  }
  return fresh;
}

function rows(puuid, n = 20, { rankedOnly = false, sinceTs = 0 } = {}) {
  const q = rankedOnly ? 'AND queue IN (420, 440)' : '';
  return store.all(`SELECT * FROM user_matches WHERE puuid = ? AND ts >= ? ${q} ORDER BY ts DESC LIMIT ?`, puuid, sinceTs, n);
}

// 戰績摘要
function summarize(list) {
  const n = list.length;
  if (!n) return null;
  const sum = (f) => list.reduce((s, r) => s + f(r), 0);
  const wins = sum((r) => r.win);
  const mins = sum((r) => r.duration) / 60 || 1;
  const roles = {};
  const champs = {};
  for (const r of list) {
    roles[r.role || ''] = (roles[r.role || ''] || 0) + 1;
    const c = (champs[r.champ_id] ||= { champ_id: r.champ_id, games: 0, wins: 0, k: 0, d: 0, a: 0 });
    c.games++; c.wins += r.win; c.k += r.kills; c.d += r.deaths; c.a += r.assists;
  }
  const earlyDeaths = list.filter((r) => r.deaths >= 7 && r.duration < 1500).length;
  return {
    games: n, wins, winrate: wins / n,
    k: sum((r) => r.kills) / n, d: sum((r) => r.deaths) / n, a: sum((r) => r.assists) / n,
    csPerMin: sum((r) => r.cs) / mins, vision: sum((r) => r.vision) / n,
    streak: list.slice(0, 10).map((r) => (r.win ? 'W' : 'L')).join(''),
    roles: Object.entries(roles).sort((a, b) => b[1] - a[1]),
    champs: Object.values(champs).sort((a, b) => b.games - a.games),
    pentas: sum((r) => r.penta), earlyDeaths,
  };
}

function styleTags(s) {
  if (!s) return [];
  const tags = [];
  if (s.k + s.a > 14 && s.d < 5) tags.push('前期侵略型');
  if (s.csPerMin >= 7.5) tags.push('發育型');
  if (s.vision / 1 < 15) tags.push('視野很差');
  if (s.d >= 7) tags.push('常陣亡');
  if (s.earlyDeaths >= 3) tags.push('常死於 25 分鐘前');
  if (/^W{3,}/.test(s.streak)) tags.push('連勝中');
  if (/^L{3,}/.test(s.streak)) tags.push('連敗中');
  if (s.champs[0] && s.champs[0].games / s.games >= 0.5) tags.push('絕活哥');
  return tags;
}

// 某英雄在資料庫裡的對位勝率
function matchupWinrate(champId, oppChampId, role) {
  const r = store.get(`SELECT COUNT(*) n, SUM(win) w FROM matchups WHERE champ_id = ? AND opp_champ_id = ? ${role ? 'AND role = ?' : ''}`,
    ...(role ? [champId, oppChampId, role] : [champId, oppChampId]));
  return r?.n ? { games: r.n, winrate: r.w / r.n } : null;
}

// 英雄最常出現的位置分布（從累積資料）
function champRoleCounts(champId) {
  const out = {};
  for (const r of store.all("SELECT role, COUNT(*) n FROM matchups WHERE champ_id = ? AND role != '' GROUP BY role", champId)) out[r.role] = r.n;
  return out;
}

module.exports = { ingest, syncMatches, rows, summarize, styleTags, matchupWinrate, champRoleCounts, RANKED };
