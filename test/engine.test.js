'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { HoldemTable } = require('../server/holdem');
const { BigTwoTable } = require('../server/bigtwo');
const R = require('../shared/bigtwo-rules');

function fakeStore(chipsEach = 1e9) {
  const chips = new Map();
  return {
    chips,
    takeChips(id, n) {
      const have = chips.has(id) ? chips.get(id) : chipsEach;
      if (have < n) throw new Error('籌碼不足');
      chips.set(id, have - n);
    },
    returnChips(id, n) { chips.set(id, (chips.has(id) ? chips.get(id) : chipsEach) + n); },
    logTable() {},
    recordHoldem() {},
    recordBigTwo() {},
    total() { return [...chips.values()].reduce((a, b) => a + b, 0); },
  };
}

const users = ['A', 'B', 'C', 'D', 'E', 'F'].map((n) => ({ id: 'id' + n, username: n }));

function advance(t, ms) {
  for (let i = 0; i < ms; i += 100) t.mock.timers.tick(100);
}

function holdemTotal(t, store) {
  let sum = store.total();
  for (const p of t.seats) {
    if (!p) continue;
    sum += p.stack + p.pendingTopUp + (t.hand && !t.hand.settled ? p.totalBet : 0);
  }
  return sum;
}

test('德州：邊池分配正確', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = fakeStore(0);
  for (const u of users) store.chips.set(u.id, 100000);
  const table = new HoldemTable({ id: 't', name: 'T', store, settings: { sb: 50, bb: 100, minBuyIn: 100, maxBuyIn: 10000 } });
  table.sit(users[0], 0, 1000);
  table.sit(users[1], 1, 3000);
  table.sit(users[2], 2, 5000);
  t.mock.timers.tick(2000);
  const h = table.hand;
  assert.ok(h, 'hand started');
  // 指定手牌：A 最大、B 第二、C 最小
  table.seats[0].cards = ['As', 'Ah'];
  table.seats[1].cards = ['Ks', 'Kh'];
  table.seats[2].cards = ['2c', '7d'];
  h.deck = ['3d', '4d', 'Jc', '9c', '5s', '8h', 'Qd', '6c'].reverse(); // burn, flop×3, burn, turn, burn, river
  const before = holdemTotal(table, store);
  while (table.hand && table.hand.toAct >= 0) {
    const p = table.seats[table.hand.toAct];
    table.act(p.userId, 'allin');
  }
  advance(t, 15000);
  assert.strictEqual(holdemTotal(table, store), before);
  // A 贏主池 3000，B 贏邊池 4000，C 拿回多出的 2000
  assert.strictEqual(table.seats[0].stack, 3000);
  assert.strictEqual(table.seats[1].stack, 4000);
  assert.strictEqual(table.seats[2].stack, 2000);
});

test('德州：不足額 all-in 不重新開放加注', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = fakeStore();
  const table = new HoldemTable({ id: 't', name: 'T', store, settings: { sb: 50, bb: 100, minBuyIn: 100, maxBuyIn: 100000 } });
  table.sit(users[0], 0, 10000);
  table.sit(users[1], 1, 1150);
  table.sit(users[2], 2, 10000);
  table.button = 2; // 下一手莊家 = 0，SB = 1，BB = 2
  t.mock.timers.tick(2000);
  const h = table.hand;
  assert.strictEqual(h.toAct, 0);
  table.act('idA', 'raise', 1000); // A 加注到 1000（加注幅度 900）
  table.act('idB', 'allin'); // B all-in 1150（只多 150，不足額）
  assert.strictEqual(h.currentBet, 1150);
  table.act('idC', 'call');
  // 回到 A：只能跟注或棄牌
  assert.strictEqual(h.toAct, 0);
  const st = table.stateFor('idA');
  assert.strictEqual(st.me.canRaise, false);
  assert.throws(() => table.act('idA', 'raise', 5000));
  table.act('idA', 'call');
  assert.strictEqual(h.stage, 'flop');
});

test('德州：所有人棄牌，大盲拿回未跟注', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = fakeStore();
  const table = new HoldemTable({ id: 't', name: 'T', store, settings: { sb: 50, bb: 100 } });
  table.sit(users[0], 0, 10000);
  table.sit(users[1], 1, 10000);
  table.sit(users[2], 2, 10000);
  table.button = 2;
  t.mock.timers.tick(2000);
  table.act('idA', 'fold'); // A 是莊家，先行動
  table.act('idB', 'fold'); // SB 棄牌
  assert.strictEqual(table.seats[2].stack, 10050);
  assert.strictEqual(table.seats[1].stack, 9950);
});

test('德州：隨機模擬 1500 手，籌碼守恆且不卡住', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = fakeStore();
  const table = new HoldemTable({ id: 't', name: 'T', store, settings: { sb: 5, bb: 10, ante: 1, minBuyIn: 50, maxBuyIn: 2000, maxSeats: 6 } });
  users.forEach((u, i) => table.sit(u, i, 50 + Math.floor(Math.random() * 1950)));
  const initial = holdemTotal(table, store);
  let rnd = 1;
  const rand = () => ((rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648);
  let idle = 0;
  while (table.handNo < 1500) {
    const h = table.hand;
    if (h && h.toAct >= 0) {
      idle = 0;
      const p = table.seats[h.toAct];
      const st = table.stateFor(p.userId).me;
      const r = rand();
      if (r < 0.15 && !st.canCheck) table.act(p.userId, 'fold');
      else if (r < 0.55) table.act(p.userId, st.canCheck ? 'check' : 'call');
      else if (r < 0.85 && st.canRaise) table.act(p.userId, 'raise', st.minRaiseTo + Math.floor(rand() * 3) * 10);
      else if (r < 0.92 && (st.canRaise || st.toCall >= p.stack)) table.act(p.userId, 'allin');
      else table.act(p.userId, st.canCheck ? 'check' : 'fold');
    } else {
      advance(t, 1500);
      if (table.eligibleSeats().length >= 2) idle++;
      else idle = 0;
    }
    // 隨機事件：離座、補碼、暫離
    if (rand() < 0.01) {
      const u = users[Math.floor(rand() * users.length)];
      const i = table.seatOf(u.id);
      if (i >= 0) {
        const p = table.seats[i];
        if (p.busted || rand() < 0.3) table.stand(u.id);
        else if (p.stack + p.pendingTopUp < 2000) table.topUp(u.id, 2000 - p.stack - p.pendingTopUp);
      } else {
        const free = table.seats.findIndex((s) => !s);
        if (free >= 0) table.sit(u, free, 500);
      }
    }
    for (const p of table.seats) {
      if (p && p.busted && rand() < 0.2) table.topUp(p.userId, 500);
      if (p && p.sittingOut && !p.busted) table.setSitOut(p.userId, false);
    }
    assert.strictEqual(holdemTotal(table, store), initial, `hand ${table.handNo}`);
    assert.ok(idle < 50, 'table stuck');
    for (const p of table.seats) if (p) assert.ok(p.stack >= 0);
  }
});

test('大老二：隨機模擬 300 局，籌碼守恆', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  for (const n of [2, 3, 4]) {
    const store = fakeStore();
    const table = new BigTwoTable({ id: 'b', name: 'B', store, settings: { stake: 10, maxSeats: 4, bombs: n === 3 } });
    for (let i = 0; i < n; i++) table.sit(users[i], i, 5000);
    const total = () => store.total() + table.seats.reduce((s, p) => s + (p ? p.stack : 0), 0);
    const initial = total();
    let guard = 0;
    while (table.gameNo < 100 && guard++ < 200000) {
      const g = table.game;
      if (!g) {
        for (const p of table.seats) {
          if (!p) continue;
          if (p.stack < table.minToPlay()) table.topUp(p.userId, 2000);
          if (!p.ready) table.setReady(p.userId, true);
        }
        advance(t, 2000);
        continue;
      }
      const p = table.seats[g.turn];
      const plays = R.findPlays(p.hand, g.lastPlay && g.lastPlay.combo, table.ruleOpts, g.mustInclude);
      if (g.lastPlay && (Math.random() < 0.3 || !plays.length)) table.pass(p.userId);
      else {
        assert.ok(plays.length, 'leader must always have a play');
        const pick = plays[Math.floor(Math.random() * Math.min(plays.length, 6))];
        table.play(p.userId, pick.cards);
      }
      assert.strictEqual(total(), initial);
    }
    assert.ok(table.gameNo >= 100, `${n}p games played: ${table.gameNo}`);
  }
});

test('大老二：第一手必須包含梅花 3，且不能壓不過', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = fakeStore();
  const table = new BigTwoTable({ id: 'b', name: 'B', store, settings: { stake: 10 } });
  for (let i = 0; i < 4; i++) table.sit(users[i], i, 5000);
  for (let i = 0; i < 4; i++) table.setReady(users[i].id, true);
  t.mock.timers.tick(2000);
  const g = table.game;
  const p = table.seats[g.turn];
  assert.ok(p.hand.includes('3c'));
  const other = p.hand.find((c) => c !== '3c');
  assert.throws(() => table.play(p.userId, [other]), /梅花|♣/);
  assert.throws(() => table.pass(p.userId), /首家/);
  table.play(p.userId, ['3c']);
  const q = table.seats[g.turn];
  assert.throws(() => table.play(q.userId, q.hand.slice(0, 2).length === 2 && R.classify(q.hand.slice(0, 2)) ? q.hand.slice(0, 2) : ['xx']));
  // 超時自動過
  advance(t, 31_000);
  assert.notStrictEqual(table.game.turn, table.seats.indexOf(q));
});

test('大老二：這一輪每個人出的牌都在狀態裡，大家都過之後留著「沒人要」的那手', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = fakeStore();
  const table = new BigTwoTable({ id: 'b', name: 'B', store, settings: { stake: 10 } });
  for (let i = 0; i < 4; i++) table.sit(users[i], i, 5000);
  for (let i = 0; i < 4; i++) table.setReady(users[i].id, true);
  t.mock.timers.tick(2000);
  const first = table.game.turn;
  const p = table.seats[first];
  table.play(p.userId, ['3c']);
  const lead = { seat: first, cards: ['3c'], name: '單張' };
  for (let k = 0; k < 2; k++) {
    const q = table.seats[table.game.turn];
    table.pass(q.userId);
    const s = table.stateFor(q.userId).game;
    assert.strictEqual(s.trick.length, k + 2); // 首家的牌 + 到目前為止的「過」
    assert.deepStrictEqual(s.trick[0], lead);
    assert.strictEqual(s.prevPlay, null);
  }
  // 第三家也過：這一輪結束，出牌權回到首家，剛剛那手變成「沒人要」
  table.pass(table.seats[table.game.turn].userId);
  let s = table.stateFor(p.userId).game;
  assert.strictEqual(s.turn, first);
  assert.strictEqual(s.lastPlay, null);
  assert.deepStrictEqual(s.trick, []);
  assert.deepStrictEqual(s.prevPlay, lead);
  // 下一手出牌後就清掉
  table.play(p.userId, R.findPlays(p.hand, null, table.ruleOpts, null)[0].cards);
  s = table.stateFor(p.userId).game;
  assert.strictEqual(s.prevPlay, null);
  assert.strictEqual(s.trick.length, 1);
});
