'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { evaluate } = require('../server/holdem-eval');
const R = require('../shared/bigtwo-rules');

test('德州撲克牌型判斷', () => {
  const cases = [
    [['As', 'Ks', 'Qs', 'Js', 'Ts', '2c', '3d'], '皇家同花順'],
    [['9h', '8h', '7h', '6h', '5h', 'Ah', 'Ad'], '同花順'],
    [['5d', '4d', '3d', '2d', 'Ad', 'Kc', 'Kh'], '同花順'],
    [['Ac', 'Ad', 'Ah', 'As', 'Kd', 'Kc', '2h'], '四條'],
    [['Kc', 'Kd', 'Kh', '2s', '2d', '2c', '9h'], '葫蘆'],
    [['2h', '7h', '9h', 'Jh', 'Kh', 'Ah', 'Qc'], '同花'],
    [['Ac', '2d', '3h', '4s', '5c', 'Kd', 'Qh'], '順子'],
    [['7c', '7d', '7h', 'As', '2c', '9d', 'Jh'], '三條'],
    [['7c', '7d', '9h', '9s', '2c', 'Kd', 'Jh'], '兩對'],
    [['7c', '7d', '9h', 'Qs', '2c', 'Kd', 'Jh'], '一對'],
    [['7c', '3d', '9h', 'Qs', '2c', 'Kd', 'Jh'], '高牌'],
  ];
  for (const [cards, name] of cases) assert.strictEqual(evaluate(cards).name, name, cards.join(' '));
  // 葫蘆描述：較大的三條帶較大的對子
  assert.strictEqual(evaluate(['Kc', 'Kd', 'Kh', '2s', '2d', '2c', '9h']).desc, '葫蘆 K 帶 2');
  assert.strictEqual(evaluate(['Ac', '2d', '3h', '4s', '5c', 'Kd', 'Qh']).desc, '順子 A～5');
});

test('德州撲克牌力比較', () => {
  const s = (c) => evaluate(c).score;
  // 踢腳比較
  assert.ok(s(['Ac', 'Ad', 'Kc', '7d', '5h']) > s(['Ah', 'As', 'Qc', 'Jd', '9h']));
  // 輪子順子 < 6 高順子
  assert.ok(s(['Ac', '2d', '3h', '4s', '5c']) < s(['2c', '3d', '4h', '5s', '6c']));
  // 同點平手
  assert.strictEqual(s(['Ac', 'Kd', 'Qh', 'Js', '9c']), s(['Ad', 'Kh', 'Qs', 'Jc', '9d']));
  // 兩對比第二對
  assert.ok(s(['Ac', 'Ad', '9h', '9s', '2c']) > s(['Ah', 'As', '8h', '8s', 'Kc']));
  // 公牌組成的葫蘆，比較最佳五張
  assert.strictEqual(s(['Kc', 'Kd', 'Kh', 'Qs', 'Qd', 'Ac', '2h']), s(['Kc', 'Kd', 'Kh', 'Qs', 'Qd', 'Jc', '2h']));
});

test('大老二牌型', () => {
  const t = (cards) => R.classify(cards)?.type || null;
  assert.strictEqual(t(['3c']), 'single');
  assert.strictEqual(t(['3c', '3d']), 'pair');
  assert.strictEqual(t(['3c', '4d']), null);
  assert.strictEqual(t(['9c', '9d', '9h']), 'triple');
  assert.strictEqual(t(['3c', '4d', '5h', '6s', '7c']), 'straight');
  assert.strictEqual(t(['Tc', 'Jd', 'Qh', 'Ks', 'Ac']), 'straight');
  assert.strictEqual(t(['Ac', '2d', '3h', '4s', '5c']), 'straight');
  assert.strictEqual(t(['2c', '3d', '4h', '5s', '6c']), 'straight');
  assert.strictEqual(t(['Jc', 'Qd', 'Kh', 'As', '2c']), null);
  assert.strictEqual(t(['3c', '7c', '9c', 'Jc', 'Kc']), 'flush');
  assert.strictEqual(R.classify(['3c', '7c', '9c', 'Jc', 'Kc'], { allowFlush: false }), null);
  assert.strictEqual(t(['3c', '3d', '3h', '9s', '9c']), 'fullhouse');
  assert.strictEqual(t(['3c', '3d', '3h', '3s', '9c']), 'fourkind');
  assert.strictEqual(t(['3h', '4h', '5h', '6h', '7h']), 'straightflush');
  assert.strictEqual(t(['3h', '4h', '5h', '6h']), null);
});

test('大老二比大小', () => {
  const c = (x) => R.classify(x);
  assert.ok(R.beats(c(['2c']), c(['As'])));
  assert.ok(R.beats(c(['2s']), c(['2h'])));
  assert.ok(!R.beats(c(['3s']), c(['4c'])));
  assert.ok(R.beats(c(['5c', '5s']), c(['5d', '5h'])));
  assert.ok(!R.beats(c(['5c', '5s']), c(['3c'])));
  // 五張牌型階級
  assert.ok(R.beats(c(['3c', '3d', '3h', '9s', '9c']), c(['3h', '7h', '9h', 'Jh', 'Kh'])));
  assert.ok(R.beats(c(['3h', '7h', '9h', 'Jh', 'Kh']), c(['Tc', 'Jd', 'Qh', 'Ks', 'Ac'])));
  assert.ok(R.beats(c(['3c', '3d', '3h', '3s', '9c']), c(['Ac', 'Ad', 'Ah', 'Ks', 'Kc'])));
  assert.ok(R.beats(c(['3h', '4h', '5h', '6h', '7h']), c(['2c', '2d', '2h', '2s', '9c'])));
  // 順子：23456 > A2345 > 10JQKA
  assert.ok(R.beats(c(['2c', '3d', '4h', '5s', '6c']), c(['Ac', '2d', '3h', '4s', '5c'])));
  assert.ok(R.beats(c(['Ac', '2d', '3h', '4s', '5c']), c(['Tc', 'Jd', 'Qh', 'Ks', 'As'])));
  assert.ok(R.beats(c(['Tc', 'Jd', 'Qh', 'Ks', 'As']), c(['Td', 'Jc', 'Qc', 'Kc', 'Ah'])));
  // 同花：先比花色
  assert.ok(R.beats(c(['3s', '5s', '7s', '9s', 'Js']), c(['4h', '6h', '8h', 'Th', '2h'])));
  // 炸彈規則
  assert.ok(!R.beats(c(['3c', '3d', '3h', '3s', '9c']), c(['2s'])));
  assert.ok(R.beats(c(['3c', '3d', '3h', '3s', '9c']), c(['2s']), { bombs: true }));
});

test('大老二提示', () => {
  const hand = ['3c', '3d', '5h', '6s', '7c', '8d', '9h', 'Kc', 'Kd', 'Ks', '2s'];
  const lead = R.findPlays(hand, null, {}, '3c');
  assert.ok(lead.length > 0 && lead.every((p) => p.cards.includes('3c')));
  assert.deepStrictEqual(lead[0].cards, ['3c']);
  const onPair = R.findPlays(hand, R.classify(['Qh', 'Qs']));
  assert.ok(onPair.length && onPair.every((p) => p.combo.type === 'pair'));
  assert.ok(onPair[0].cards.every((c) => c[0] === 'K'));
  const onStraight = R.findPlays(hand, R.classify(['4c', '5d', '6h', '7s', '8c']));
  assert.ok(onStraight.some((p) => p.combo.type === 'straight'));
  assert.ok(onStraight.some((p) => p.combo.type === 'fullhouse'));
});
