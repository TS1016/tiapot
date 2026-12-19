// Riot API 客戶端：自動排隊避免超過流量上限、遇到 429 會等待重試、比賽資料會快取
const config = require('./config');
const store = require('./db');

class RiotError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---- 流量控制：滑動視窗，同時遵守多個上限（例如每秒 20、每兩分鐘 100）----
const stamps = [];
let queue = Promise.resolve();
let pausedUntil = 0;

function waitTurn() {
  const job = queue.then(async () => {
    for (;;) {
      const now = Date.now();
      if (now < pausedUntil) {
        await sleep(pausedUntil - now);
        continue;
      }
      let wait = 0;
      for (const { count, ms } of config.riotRate) {
        const inWindow = stamps.filter((t) => now - t < ms);
        if (inWindow.length >= count) wait = Math.max(wait, ms - (now - inWindow[0]) + 25);
      }
      if (wait === 0) break;
      await sleep(wait);
    }
    stamps.push(Date.now());
    const maxMs = Math.max(...config.riotRate.map((r) => r.ms));
    while (stamps.length && Date.now() - stamps[0] > maxMs) stamps.shift();
  });
  queue = job.catch(() => {});
  return job;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function request(host, path, { retries = 3 } = {}) {
  if (!config.riotKey) throw new RiotError(0, '尚未設定 RIOT_API_KEY');
  for (let attempt = 0; ; attempt++) {
    await waitTurn();
    const res = await fetch(`https://${host}.api.riotgames.com${path}`, {
      headers: { 'X-Riot-Token': config.riotKey },
      signal: AbortSignal.timeout(15000),
    }).catch((e) => ({ ok: false, status: 0, _err: e }));
    if (res.ok) return res.json();
    if (res.status === 404) return null;
    if (res.status === 429 && attempt < retries) {
      const after = Number(res.headers.get('retry-after') || 5);
      pausedUntil = Date.now() + after * 1000;
      continue;
    }
    if ((res.status >= 500 || res.status === 0) && attempt < retries) {
      await sleep(1000 * (attempt + 1));
      continue;
    }
    if (res.status === 401 || res.status === 403) {
      throw new RiotError(res.status, 'Riot API 金鑰無效或已過期（開發金鑰每 24 小時失效）');
    }
    throw new RiotError(res.status, `Riot API 錯誤 ${res.status || res._err?.message}`);
  }
}

const P = () => config.platform;
const R = () => config.region;
const A = () => config.accountRegion;
const enc = encodeURIComponent;

// ---- 簡單記憶體快取 ----
const memo = new Map();
async function cached(key, ttlMs, fn) {
  const hit = memo.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = await fn();
  memo.set(key, { t: Date.now(), v });
  if (memo.size > 5000) memo.delete(memo.keys().next().value);
  return v;
}

function parseRiotId(input) {
  const s = String(input || '').trim();
  const i = s.lastIndexOf('#');
  if (i <= 0) return { gameName: s, tagLine: config.defaultTag };
  return { gameName: s.slice(0, i).trim(), tagLine: s.slice(i + 1).trim() };
}

const riot = {
  RiotError,
  parseRiotId,
  accountByRiotId: (gameName, tagLine) =>
    cached(`acc:${gameName}#${tagLine}`.toLowerCase(), 3600e3, () =>
      request(A(), `/riot/account/v1/accounts/by-riot-id/${enc(gameName)}/${enc(tagLine)}`)),
  accountByPuuid: (puuid) =>
    cached(`accp:${puuid}`, 3600e3, () => request(A(), `/riot/account/v1/accounts/by-puuid/${puuid}`)),
  summonerByPuuid: (puuid, fresh = false) =>
    fresh ? request(P(), `/lol/summoner/v4/summoners/by-puuid/${puuid}`)
      : cached(`sum:${puuid}`, 600e3, () => request(P(), `/lol/summoner/v4/summoners/by-puuid/${puuid}`)),
  leagueByPuuid: (puuid, ttl = 300e3) =>
    cached(`lea:${puuid}`, ttl, () => request(P(), `/lol/league/v4/entries/by-puuid/${puuid}`)),
  masteryByChamp: (puuid, champId) =>
    cached(`mas:${puuid}:${champId}`, 3600e3, () =>
      request(P(), `/lol/champion-mastery/v4/champion-masteries/by-puuid/${puuid}/by-champion/${champId}`)),
  topMasteries: (puuid, count = 5) =>
    cached(`mtop:${puuid}`, 3600e3, () => request(P(), `/lol/champion-mastery/v4/champion-masteries/by-puuid/${puuid}/top?count=${count}`)),
  activeGame: (puuid) => request(P(), `/lol/spectator/v5/active-games/by-summoner/${puuid}`),
  rotation: () => cached('rot', 3600e3, () => request(P(), '/lol/platform/v3/champion-rotations')),
  status: () => cached('status', 60e3, () => request(P(), '/lol/status/v4/platform-data')),
  matchIds: (puuid, { count = 20, queue, start = 0 } = {}) =>
    cached(`mids:${puuid}:${count}:${queue}:${start}`, 120e3, () =>
      request(R(), `/lol/match/v5/matches/by-puuid/${puuid}/ids?start=${start}&count=${count}${queue ? `&queue=${queue}` : ''}`)),
  async match(matchId) {
    const row = store.get('SELECT json FROM matches_cache WHERE match_id = ?', matchId);
    if (row) return JSON.parse(row.json);
    const m = await request(R(), `/lol/match/v5/matches/${matchId}`);
    if (m) store.run('INSERT OR REPLACE INTO matches_cache (match_id, json, ts) VALUES (?, ?, ?)', matchId, JSON.stringify(m), Date.now());
    return m;
  },
  // 依 Riot ID 字串（名字#TAG）找帳號；找不到回傳 null
  async resolve(input) {
    const { gameName, tagLine } = parseRiotId(input);
    if (!gameName) return null;
    return riot.accountByRiotId(gameName, tagLine);
  },
};

module.exports = riot;
