const test = require('node:test');
const assert = require('node:assert');
const u = require('../src/util');

test('段位分數遞增', () => {
  assert.ok(u.tierScore('GOLD', 'I') > u.tierScore('GOLD', 'IV'));
  assert.ok(u.tierScore('PLATINUM', 'IV') > u.tierScore('GOLD', 'I'));
  assert.ok(u.tierScore('MASTER', 'I', 100) > u.tierScore('DIAMOND', 'I'));
  assert.strictEqual(u.tierScore('IRON', 'IV'), 1);
});

test('時間長度解析', () => {
  assert.strictEqual(u.parseDuration('30m'), 30 * 60e3);
  assert.strictEqual(u.parseDuration('2h'), 2 * 3600e3);
  assert.strictEqual(u.parseDuration('90'), 90 * 60e3);
  assert.strictEqual(u.parseDuration('abc'), null);
});

test('時間點解析（台北時間）', () => {
  const t = u.parseWhen('明天 20:30');
  const d = new Date(t + 8 * 3600e3);
  assert.strictEqual(d.getUTCHours(), 20);
  assert.strictEqual(d.getUTCMinutes(), 30);
  assert.ok(t > Date.now());
  assert.ok(u.parseWhen('21:00') > Date.now() - 60e3);
  assert.ok(Math.abs(u.parseWhen('30m') - (Date.now() + 30 * 60e3)) < 1000);
  const x = new Date(u.parseWhen('2030-12-25 20:00') + 8 * 3600e3);
  assert.strictEqual(x.getUTCMonth(), 11);
  assert.strictEqual(x.getUTCDate(), 25);
});

test('每日運勢固定', () => {
  const a = u.seededRandom('x:2026-12-20')();
  const b = u.seededRandom('x:2026-12-20')();
  assert.strictEqual(a, b);
});
