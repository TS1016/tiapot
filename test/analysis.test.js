// 以假資料跑一次完整的對局分析（不連 Riot）
process.env.DB_PATH = require('path').join(require('os').tmpdir(), `tiapot-test-${process.pid}.db`);
const test = require('node:test');
const assert = require('node:assert');
const riot = require('../src/riot');
const dd = require('../src/ddragon');
const store = require('../src/db');

const CH = [
  [266, 'Aatrox', ['Fighter', 'Tank']], [64, 'LeeSin', ['Fighter', 'Assassin']], [103, 'Ahri', ['Mage', 'Assassin']], [222, 'Jinx', ['Marksman']], [412, 'Thresh', ['Support', 'Fighter']],
  [54, 'Malphite', ['Tank', 'Fighter']], [121, 'Khazix', ['Assassin']], [1, 'Annie', ['Mage']], [51, 'Caitlyn', ['Marksman']], [89, 'Leona', ['Tank', 'Support']],
];
for (const [id, key, tags] of CH) {
  const c = { id, key, name: key, title: 't', tags, info: { attack: tags.includes('Mage') ? 2 : 8, magic: tags.includes('Mage') ? 9 : 2, defense: 5 } };
  dd.state.champs.set(id, c);
}
dd.state.version = 'test';
dd.state.loadedAt = Date.now();
dd.load = async () => dd.state;

riot.leagueByPuuid = async (p) => [{ queueType: 'RANKED_SOLO_5x5', tier: p.endsWith('0') ? 'DIAMOND' : 'GOLD', rank: 'II', leaguePoints: 50, wins: 60, losses: 40 }];
riot.masteryByChamp = async () => ({ championLevel: 7, championPoints: 80000 });
riot.matchIds = async () => [];

test('分析 10 人對局並產生訊息', async () => {
  const live = require('../src/lol/live');
  const game = {
    gameId: 123, gameQueueConfigId: 420, gameStartTime: Date.now(),
    participants: CH.map(([id], k) => ({ puuid: `puuid${k}`, riotId: `玩家${k}#TW2`, championId: id, teamId: k < 5 ? 100 : 200, spell1Id: k === 1 || k === 6 ? 11 : 4, spell2Id: 14 })),
  };
  game.participants[9].riotId = ''; // 隱藏名稱的玩家
  store.run('INSERT INTO chicken (guild_id, puuid, riot_id, added_by, reason, created, last_report) VALUES (?,?,?,?,?,?,?)', 'g1', 'puuid3', '玩家3#TW2', 'u', '送頭', Date.now(), Date.now());
  const r = await live.analyze(game, { guildId: 'g1', focusPuuid: 'puuid0' });
  assert.ok(r.blueWin >= 0.25 && r.blueWin <= 0.75);
  assert.strictEqual(r.blue.find((p) => p.championId === 64).role, 'JUNGLE');
  assert.strictEqual(r.red.find((p) => p.championId === 121).role, 'JUNGLE');
  assert.ok(r.infos[9].hidden);
  assert.ok(r.infos[3].chicken);
  assert.ok(r.threat && r.threat.teamId === 200);
  const embeds = live.buildEmbeds(r).map((e) => e.toJSON());
  const text = JSON.stringify(embeds);
  assert.ok(text.includes('菜雞警報'));
  assert.ok(text.includes('隱藏玩家'));
  for (const e of embeds) for (const f of e.fields || []) assert.ok(f.value.length <= 1024, f.name);
});

test('賽後資料寫入與統計', () => {
  const stats = require('../src/lol/stats');
  const mk = (n, win) => ({
    metadata: { matchId: `TW2_${n}` },
    info: { gameDuration: 1800, gameEndTimestamp: Date.now() - n * 1000, queueId: 420, participants: CH.map(([id, key], k) => ({
      puuid: `puuid${k}`, championId: id, championName: key, teamId: k < 5 ? 100 : 200, teamPosition: ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'][k % 5],
      win: (k < 5) === win, kills: 5, deaths: 3, assists: 7, totalMinionsKilled: 180, neutralMinionsKilled: 10, visionScore: 20, pentaKills: 0,
      item0: 3031, item1: 3006, item2: 0, item3: 0, item4: 0, item5: 0,
    })) },
  });
  for (let n = 1; n <= 6; n++) assert.ok(stats.ingest(mk(n, n % 2 === 0)));
  assert.ok(!stats.ingest(mk(1, true)));
  const s = stats.summarize(stats.rows('puuid0', 20));
  assert.strictEqual(s.games, 6);
  assert.strictEqual(s.wins, 3);
  const mw = stats.matchupWinrate(266, 54, 'TOP');
  assert.strictEqual(mw.games, 6);
});
