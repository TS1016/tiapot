// 分隊演算法（純函式，可單獨測試）
const ROLES = ['TOP', 'JUNGLE', 'MIDDLE', 'BOTTOM', 'UTILITY'];

function combinations(n, k) {
  const out = [];
  const rec = (start, acc) => {
    if (acc.length === k) return out.push([...acc]);
    for (let i = start; i < n; i++) { acc.push(i); rec(i + 1, acc); acc.pop(); }
  };
  rec(0, []);
  return out;
}

function permutations(arr) {
  if (arr.length <= 1) return [arr];
  return arr.flatMap((x, i) => permutations([...arr.slice(0, i), ...arr.slice(i + 1)]).map((p) => [x, ...p]));
}
const ROLE_PERMS = permutations(ROLES);

// 所有不重複的分法（10 人 = 126 種；固定第 0 人在藍隊避免鏡像重複）
function allSplits(players) {
  const n = players.length;
  const half = Math.floor(n / 2);
  const idx = [...Array(n).keys()];
  return combinations(n, half)
    .filter((c) => c.includes(0) || n % 2 === 1)
    .map((c) => {
      const blue = c.map((i) => players[i]);
      const red = idx.filter((i) => !c.includes(i)).map((i) => players[i]);
      const sum = (t) => t.reduce((s, p) => s + p.score, 0);
      return { blue, red, diff: Math.abs(sum(blue) - sum(red)), blueSum: sum(blue), redSum: sum(red) };
    });
}

// 找一隊人能不能各自分到偏好位置（沒填偏好 = 都可以）
function assignRoles(team) {
  if (team.length !== 5) return null;
  for (const perm of ROLE_PERMS) {
    if (team.every((p, i) => !p.roles?.length || p.roles.includes(perm[i]))) {
      return Object.fromEntries(team.map((p, i) => [p.id, perm[i]]));
    }
  }
  return null;
}

// 平衡模式：差距最小；reroll 時在「接近最小差距」的分法中隨機換一組
function balanced(players, { reroll = false, tolerance = 0.6, rng = Math.random } = {}) {
  const splits = allSplits(players).sort((a, b) => a.diff - b.diff);
  if (!reroll) return splits[0];
  const near = splits.filter((s) => s.diff <= splits[0].diff + tolerance);
  return near[Math.floor(rng() * near.length)];
}

// 位置模式：兩隊都能湊齊五個位置的前提下求平衡
function roles(players, { reroll = false, tolerance = 0.6, rng = Math.random } = {}) {
  const feasible = allSplits(players)
    .map((s) => ({ ...s, blueRoles: assignRoles(s.blue), redRoles: assignRoles(s.red) }))
    .filter((s) => s.blueRoles && s.redRoles)
    .sort((a, b) => a.diff - b.diff);
  if (!feasible.length) return { ...balanced(players, { reroll, rng }), rolesFailed: true };
  if (!reroll) return feasible[0];
  const near = feasible.filter((s) => s.diff <= feasible[0].diff + tolerance);
  return near[Math.floor(rng() * near.length)];
}

function random(players, rng = Math.random) {
  const a = [...players];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  const half = Math.ceil(a.length / 2);
  const blue = a.slice(0, half);
  const red = a.slice(half);
  const sum = (t) => t.reduce((s, p) => s + p.score, 0);
  return { blue, red, diff: Math.abs(sum(blue) - sum(red)), blueSum: sum(blue), redSum: sum(red) };
}

// 隊長選人順序 1-2-2-2-2-1（10 人時共 8 次選擇：藍 紅 紅 藍 藍 紅 紅 藍）
function captainOrder(picks = 8) {
  const pattern = ['blue', 'red', 'red', 'blue', 'blue', 'red', 'red', 'blue'];
  return Array.from({ length: picks }, (_, i) => pattern[i % pattern.length]);
}

// Elo 更新：兩隊平均分數，K = 32
function eloUpdate(blueRatings, redRatings, blueWon, k = 32) {
  const avg = (a) => a.reduce((s, x) => s + x, 0) / a.length;
  const eb = 1 / (1 + 10 ** ((avg(redRatings) - avg(blueRatings)) / 400));
  const delta = k * ((blueWon ? 1 : 0) - eb);
  return { blue: delta, red: -delta };
}

module.exports = { ROLES, allSplits, assignRoles, balanced, roles, random, captainOrder, eloUpdate };
