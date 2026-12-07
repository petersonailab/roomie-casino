'use strict';
const test = require('node:test');
const assert = require('node:assert');
const R = require('../shared/mahjong-rules');

const h = (s) => s.trim().split(/\s+/);
const names = (r) => (r ? r.items.map((x) => x.name) : null);
const score = (o) => R.scoreWin({ melds: [], flowers: [], seatWind: 'S', roundWind: 'E', selfDrawn: false, ...o });

test('麻將：一副牌 144 張、排序、名稱', () => {
  const all = R.fullSet();
  assert.strictEqual(all.length, 144);
  assert.strictEqual(all.filter(R.isFlower).length, 8);
  assert.deepStrictEqual(R.sortTiles(h('E 9s 1m f1 C 5p')), h('1m 5p 9s E C f1'));
  assert.deepStrictEqual(h('1m 5p 9s E C B f1 f8').map(R.nameOf), ['一萬', '五筒', '九條', '東', '中', '白', '春', '竹']);
});

test('麻將：胡牌判斷、吃碰槓後的張數', () => {
  assert.ok(R.isWinning(h('1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 1p 1p 5s 6s 7s E E'), 0));
  assert.ok(!R.isWinning(h('1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 1p 1p 5s 6s 7s E S'), 0));
  assert.ok(!R.isWinning(h('1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 1p 1p 5s 6s E E'), 0), '張數不對');
  // 字牌不能組順子、8 9 1 不能連
  assert.ok(!R.isWinning(h('E S W 1m 2m 3m 4m 5m 6m 7m 8m 9m 2p 2p 2p 5s 5s'), 0));
  assert.ok(!R.isWinning(h('8m 9m 1p 2m 3m 4m 5m 6m 7m 2p 2p 2p 3s 4s 5s 5s 5s'), 0));
  // 吃碰了兩組：手上剩 11 張
  assert.ok(R.isWinning(h('2m 3m 4m 6p 7p 8p C C C 9s 9s'), 2));
  assert.ok(!R.isWinning(h('2m 3m 4m 6p 7p 8p C C C 9s 9s'), 1));
  // 全求人：只剩一對
  assert.ok(R.isWinning(h('W W'), 5));
});

test('麻將：聽牌（兩面、邊張、中洞、單吊、多面）與吃牌選項', () => {
  const base = '1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 1p 1p';
  assert.deepStrictEqual(R.waitsOf(h(`${base} 6s 7s E E`), 0), ['5s', '8s']);
  assert.deepStrictEqual(R.waitsOf(h(`${base} 1s 2s E E`), 0), ['3s']);
  assert.deepStrictEqual(R.waitsOf(h(`${base} 4s 6s E E`), 0), ['5s']);
  assert.deepStrictEqual(R.waitsOf(h(`${base} 5s 6s 7s E`), 0), ['E']);
  assert.deepStrictEqual(R.waitsOf(h('2p 3p 4p 5p 6p 7p 8p'), 3), ['2p', '5p', '8p']);
  assert.deepStrictEqual(R.waitsOf(h(`${base} 6s 7s E S`), 0), []);
  assert.deepStrictEqual(R.chowOptions(h('2m 3m 5m 6m'), '4m'), [['2m', '3m'], ['3m', '5m'], ['5m', '6m']]);
  assert.deepStrictEqual(R.chowOptions(h('8s 9s'), '7s'), [['8s', '9s']]);
  assert.deepStrictEqual(R.chowOptions(h('E S'), 'W'), []);
  assert.deepStrictEqual(R.chowOptions(h('1p 2p'), '3m'), []);
});

test('麻將：向聽數', () => {
  assert.strictEqual(R.shanten(h('1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 1p 1p 5s 6s 7s E E'), 0), -1);
  assert.strictEqual(R.shanten(h('1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 1p 1p 5s 6s 7s E'), 0), 0);
  assert.strictEqual(R.shanten(h('1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 1p 1p 5s 6s E S'), 0), 1);
  assert.ok(R.shanten(h('1m 4m 7m 2p 5p 8p 3s 6s 9s E S W N C F B 1m'), 0) >= 7);
  assert.strictEqual(R.shanten(h('W W'), 5), -1);
});

test('麻將台數：門清、自摸、平胡、獨聽、正花、花槓', () => {
  const hand = h('1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 1p 1p 5s 6s 7s E E');
  // 東風位自摸單吊東：門清自摸 3 + 獨聽 1 + 正花（春是東位的花）1
  assert.deepStrictEqual(names(score({ concealed: hand, winTile: 'E', selfDrawn: true, seatWind: 'E', flowers: ['f1'] })), ['門清自摸', '獨聽', '正花']);
  assert.strictEqual(score({ concealed: hand, winTile: 'E', selfDrawn: true, seatWind: 'E', flowers: ['f1'] }).tai, 5);
  // 平胡：五組順子、沒有字和花、胡別人的、兩面聽
  const ping = h('2m 3m 4m 5p 6p 7p 3s 4s 5s 6s 7s 8s 2p 3p 4p 9m 9m');
  assert.deepStrictEqual(names(score({ concealed: ping, winTile: '4m' })), ['門清', '平胡']);
  assert.ok(!names(score({ concealed: ping, winTile: '4m', flowers: ['f2'] })).includes('平胡'), '有花不算平胡');
  assert.ok(!names(score({ concealed: ping, winTile: '4m', selfDrawn: true })).includes('平胡'), '自摸不算平胡');
  // 3 條胡 1-2-3 是邊張：不算平胡，算獨聽
  const edge = h('1s 2s 3s 5p 6p 7p 4s 5s 6s 6m 7m 8m 2p 3p 4p 9m 9m');
  assert.deepStrictEqual(names(score({ concealed: edge, winTile: '3s' })), ['門清', '獨聽']);
  // 花槓 + 八仙過海
  assert.ok(names(score({ concealed: hand, winTile: 'E', flowers: ['f1', 'f2', 'f3', 'f4'] })).includes('花槓（春夏秋冬）'));
  assert.deepStrictEqual(score({ concealed: hand, winTile: 'E', flowers: R.FLOWERS }).items.slice(-1)[0], { name: '八仙過海', tai: 8 });
});

test('麻將台數：碰碰胡、清一色、混一色、字一色、三元、四喜、暗刻、全求人', () => {
  const ex = (s) => ({ type: 'pung', tiles: h(s) });
  // 碰碰胡 + 混一色 + 小三元 + 圈風 + 門風（東風圈、東風位）+ 獨聽
  const r = score({ concealed: h('C C C F F F B B'), melds: [ex('E E E'), ex('9s 9s 9s'), ex('1s 1s 1s')], winTile: 'B', seatWind: 'E' });
  assert.deepStrictEqual(names(r), ['碰碰胡', '混一色', '小三元', '圈風（東）', '門風（東）', '獨聽']);
  assert.strictEqual(r.tai, 15);
  // 大三元
  assert.ok(names(score({ concealed: h('C C C F F F B B B 2m 3m 4m 5p 5p'), melds: [ex('7s 7s 7s')], winTile: '4m' })).includes('大三元'));
  // 清一色
  const qing = h('1m 1m 1m 2m 3m 4m 5m 6m 7m 7m 8m 9m 9m 9m 2m 3m 4m');
  assert.ok(names(score({ concealed: qing, winTile: '4m', selfDrawn: true })).includes('清一色'));
  // 字一色（不再另算碰碰胡）
  const zi = score({ concealed: h('E E E S S S W W W N N N C C C F F'), winTile: 'F', selfDrawn: true, seatWind: 'N', roundWind: 'S' });
  assert.ok(names(zi).includes('字一色') && names(zi).includes('大四喜') && !names(zi).includes('碰碰胡'));
  // 小四喜
  assert.ok(names(score({ concealed: h('E E E S S S W W W N N 2m 3m 4m 7p 7p 7p'), winTile: '4m' })).includes('小四喜'));
  // 三暗刻：自摸算，胡別人打的牌湊成的刻子不算
  const three = h('2m 2m 2m 5p 5p 5p 8s 8s 8s 1m 2m 3m 4p 5p 6p 9s 9s');
  assert.ok(names(score({ concealed: three, winTile: '8s', selfDrawn: true })).includes('三暗刻'));
  assert.ok(!names(score({ concealed: three, winTile: '8s' })).includes('三暗刻'));
  // 胡的那張也能算進順子：刻子還是暗的
  assert.ok(names(score({ concealed: three, winTile: '2m' })).includes('三暗刻'));
  // 暗槓算暗刻、也算門清
  const kong = { type: 'kong', tiles: h('7m 7m 7m 7m'), concealed: true };
  const withKong = score({ concealed: h('2m 2m 2m 5p 5p 5p 1m 2m 3m 4p 5p 6p 9s 9s'), melds: [kong], winTile: '9s', selfDrawn: true });
  assert.ok(names(withKong).includes('門清自摸') && names(withKong).includes('三暗刻'));
  // 全求人：五組都吃碰出去、胡別人打的單吊
  const all = [ex('1m 1m 1m'), { type: 'chow', tiles: h('2p 3p 4p') }, ex('5s 5s 5s'), { type: 'chow', tiles: h('6m 7m 8m') }, ex('C C C')];
  const quan = score({ concealed: h('W W'), melds: all, winTile: 'W' });
  assert.ok(names(quan).includes('全求人') && !names(quan).includes('獨聽'));
});

test('麻將台數：海底、槓上開花、搶槓、天胡、地胡、屁胡', () => {
  const hand = h('1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 1p 1p 5s 6s 7s E E');
  assert.ok(names(score({ concealed: hand, winTile: 'E', selfDrawn: true, lastTile: true })).includes('海底撈月'));
  assert.ok(names(score({ concealed: hand, winTile: 'E', lastDiscard: true })).includes('河底撈魚'));
  assert.ok(names(score({ concealed: hand, winTile: 'E', selfDrawn: true, kongDraw: true })).includes('槓上開花'));
  assert.ok(names(score({ concealed: hand, winTile: 'E', robKong: true })).includes('搶槓'));
  assert.strictEqual(score({ concealed: hand, winTile: 'E', selfDrawn: true, heavenly: true }).tai, 24);
  assert.strictEqual(score({ concealed: hand, winTile: 'E', selfDrawn: true, earthly: true }).tai, 16);
  // 屁胡：有吃碰、胡別人的兩面聽，0 台也可以胡（只拿底）
  const pi = score({ concealed: h('2m 3m 4m 6p 7p 8p 3s 4s 5s 9m 9m'), melds: [{ type: 'chow', tiles: h('1s 2s 3s') }, { type: 'pung', tiles: h('5m 5m 5m') }], winTile: '2m' });
  assert.deepStrictEqual(pi, { tai: 0, items: [] });
  assert.strictEqual(score({ concealed: h('1m 2m 3m'), winTile: '3m' }), null);
  assert.strictEqual(R.dealerTai(0), 1);
  assert.strictEqual(R.dealerTai(2), 5);
});
