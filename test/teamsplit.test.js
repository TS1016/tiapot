const test = require('node:test');
const assert = require('node:assert');
const split = require('../src/lol/teamsplit');

const players = [9, 8, 7, 6, 5, 5, 4, 3, 2, 1].map((s, k) => ({ id: `p${k}`, score: s, roles: [] }));

test('10 人有 126 種不重複分法', () => {
  assert.strictEqual(split.allSplits(players).length, 126);
});

test('平衡模式找到差距最小的分法', () => {
  const r = split.balanced(players);
  const brute = Math.min(...split.allSplits(players).map((s) => s.diff));
  assert.strictEqual(r.diff, brute);
  assert.strictEqual(r.blue.length, 5);
  assert.strictEqual(r.red.length, 5);
  const ids = new Set([...r.blue, ...r.red].map((p) => p.id));
  assert.strictEqual(ids.size, 10);
});

test('重抽仍在容許差距內', () => {
  const best = split.balanced(players).diff;
  for (let k = 0; k < 20; k++) assert.ok(split.balanced(players, { reroll: true }).diff <= best + 0.6 + 1e-9);
});

test('位置模式讓兩隊都湊齊五個位置', () => {
  const roles = ['TOP', 'TOP', 'JUNGLE', 'JUNGLE', 'MIDDLE', 'MIDDLE', 'BOTTOM', 'BOTTOM', 'UTILITY', 'UTILITY'];
  const ps = players.map((p, k) => ({ ...p, roles: [roles[k]] }));
  const r = split.roles(ps);
  assert.ok(!r.rolesFailed);
  for (const [team, map] of [[r.blue, r.blueRoles], [r.red, r.redRoles]]) {
    assert.deepStrictEqual(new Set(Object.values(map)).size, 5);
    for (const p of team) assert.ok(p.roles.includes(map[p.id]));
  }
});

test('位置湊不齊時退回平衡模式', () => {
  const ps = players.map((p) => ({ ...p, roles: ['TOP'] }));
  assert.ok(split.roles(ps).rolesFailed);
});

test('奇數人數也能分', () => {
  const r = split.balanced(players.slice(0, 7));
  assert.strictEqual(r.blue.length + r.red.length, 7);
});

test('隊長選人順序', () => {
  assert.deepStrictEqual(split.captainOrder(8), ['blue', 'red', 'red', 'blue', 'blue', 'red', 'red', 'blue']);
});

test('Elo：弱隊贏球加分較多', () => {
  const upset = split.eloUpdate([900, 900], [1100, 1100], true);
  const expected = split.eloUpdate([1100, 1100], [900, 900], true);
  assert.ok(upset.blue > expected.blue);
  assert.strictEqual(upset.blue, -upset.red);
});
