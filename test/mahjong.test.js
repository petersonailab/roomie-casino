'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { MahjongTable, RESERVE } = require('../server/mahjong');
const R = require('../shared/mahjong-rules');
const bots = require('../server/bots');

function fakeStore(chipsEach = 1e12) {
  const chips = new Map();
  const stats = new Map();
  return {
    chips,
    stats,
    takeChips(id, n) {
      const have = chips.has(id) ? chips.get(id) : chipsEach;
      if (have < n) throw new Error('籌碼不足');
      chips.set(id, have - n);
    },
    returnChips(id, n) { chips.set(id, (chips.has(id) ? chips.get(id) : chipsEach) + n); },
    logTable() {},
    recordMahjong(id, delta, won) {
      const s = stats.get(id) || { games: 0, wins: 0, net: 0 };
      s.games++; s.net += delta; if (won) s.wins++;
      stats.set(id, s);
    },
  };
}

const users = ['A', 'B', 'C', 'D'].map((n) => ({ id: 'id' + n, username: n }));
const h = (s) => s.trim().split(/\s+/);

function advance(t, ms) {
  for (let i = 0; i < ms; i += 100) t.mock.timers.tick(100);
}

// 一局進行中：每個人手上 16 張（輪到的人 17 張；加槓等別人決定搶不搶槓時也是 17 張），全部的牌加起來 144 張
function checkInvariants(table, { total: checkTotal = true } = {}) {
  const g = table.game;
  if (!g) return;
  let total = g.wall.length;
  for (let i = 0; i < 4; i++) {
    const p = table.seats[i];
    const size = p.hand.length + 3 * p.melds.length;
    const holding = g.phase === 'turn' || (g.phase === 'claim' && g.claim.kind === 'robkong');
    const expect = holding && g.turn === i ? 17 : 16;
    assert.strictEqual(size, expect, `座位 ${i} 牌數 ${size}（phase ${g.phase}, turn ${g.turn}）`);
    assert.ok(!p.hand.some(R.isFlower), '花一定會補掉');
    total += p.hand.length + p.discards.length + p.flowers.length;
    for (const m of p.melds) total += m.tiles.length;
  }
  if (checkTotal) assert.strictEqual(total, 144, '總張數');
}

function newTable(store, extra = {}) {
  return new MahjongTable({
    id: 'm1', name: '測試麻將', store,
    settings: { base: 300_000, perTai: 100_000, minBuyIn: 1_500_000, maxBuyIn: 1e10, actionTime: 20, ...extra },
  });
}

test('麻將：四人託管連打 40 局，籌碼守恆、牌數正確、流程不會卡住', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = fakeStore();
  const table = newTable(store);
  const buyIn = 1e9;
  users.forEach((u, i) => table.sit(u, i, buyIn));
  for (const u of users) { table.setAuto(u.id, true); table.setReady(u.id, true); }
  const seen = { win: 0, draw: 0, self: 0, claims: 0 };
  let lastGame = 0;
  let guard = 0;
  while (table.gameNo < 40 || table.game) {
    advance(t, 500);
    checkInvariants(table);
    if (table.results && table.results.gameId !== lastGame) {
      lastGame = table.results.gameId;
      const r = table.results;
      if (r.kind === 'win') {
        seen.win++;
        if (r.selfDrawn) seen.self++;
        const paid = r.payments.reduce((s, p) => s + p.pay, 0);
        assert.strictEqual(paid, r.winner.gain, '付的錢 = 贏家拿到的');
        assert.ok(r.tai >= 0);
        for (const p of r.payments) assert.strictEqual(p.owe, 300_000 + p.tai * 100_000);
        assert.strictEqual(r.payments.length, r.selfDrawn ? 3 : 1);
      } else seen.draw++;
      // 下一局：託管的真人也要按準備（模擬勾選自動準備）
      for (const u of users) if (!table.game) table.setReady(u.id, true);
    }
    const total = table.seats.reduce((s, p) => s + p.stack, 0);
    assert.strictEqual(total, 4 * buyIn, '桌上籌碼總和不變');
    if (++guard > 20000) assert.fail('打太久了，可能卡住了');
  }
  assert.ok(seen.win > 10, `應該有人胡牌（胡 ${seen.win}、流局 ${seen.draw}）`);
  assert.ok(seen.self > 0, '應該有自摸');
  // 戰績有記錄
  const games = [...store.stats.values()].map((s) => s.games);
  assert.deepStrictEqual(games, [40, 40, 40, 40]);
  const net = [...store.stats.values()].reduce((s, x) => s + x.net, 0);
  assert.strictEqual(net, 0);
  table.destroy();
});

// 開一局，然後把手牌換成指定的牌，方便測試吃碰胡的順序
function rigged(t, hands, { dealer = 0 } = {}) {
  const store = fakeStore();
  const table = newTable(store);
  users.forEach((u, i) => table.sit(u, i, 1e8));
  table.dealer = dealer;
  for (const u of users) table.setReady(u.id, true);
  advance(t, 1600);
  const g = table.game;
  assert.ok(g, '開局了');
  table.cancel(table.turnTimer);
  for (let i = 0; i < 4; i++) {
    const p = table.seats[i];
    p.hand = R.sortTiles(h(hands[i]));
    p.melds = [];
    p.flowers = [];
    p.discards = [];
  }
  g.wall = R.sortTiles(R.fullSet().filter((x) => !R.isFlower(x))).slice(0, 60);
  g.phase = 'turn';
  g.turn = dealer;
  g.drawn = null;
  g.discards = 5; // 不是第一輪（避免天胡、地胡）
  g.calls = 1;
  return { table, store, g };
}

const JUNK = '1p 3p 5p 7p 9p 2s 4s 6s 8s E S W N';

test('麻將：別人打牌時 胡 > 碰 > 吃，同時兩家胡由最近的下家截胡', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  // 座位 0 打 5 萬：座位 1 可以吃（3 4 萬）、座位 2 可以碰（5 5 萬）、座位 3 胡單吊 5 萬
  const win = '1m 2m 3m 4m 6m 7m 8m 9m 9m 9m 1p 1p 1p 5s 6s 7s'; // 16 張：缺 5 萬
  {
    const { table, g } = rigged(t, [`5m ${JUNK} C C B`, `3m 4m ${JUNK} C`, `5m 5m ${JUNK} C`, win]);
    table.discard('idA', '5m');
    assert.strictEqual(g.phase, 'claim');
    const me1 = table.stateFor('idB').me.claim;
    assert.deepStrictEqual(me1.chows, [['3m', '4m']]);
    assert.ok(table.stateFor('idC').me.claim.pung);
    assert.ok(table.stateFor('idD').me.claim.win);
    assert.strictEqual(table.stateFor('idA').me.claim, null, '自己打的牌沒有選項');
    table.claim('idB', 'chow', ['3m', '4m']);
    table.claim('idC', 'pung');
    table.claim('idD', 'win');
    assert.strictEqual(table.game, null, '胡牌結束這局');
    assert.strictEqual(table.results.winner.seat, 3);
    assert.strictEqual(table.results.payments.length, 1);
    assert.strictEqual(table.results.payments[0].seat, 0, '放槍的人付錢');
    // 莊家放槍：多付 1 台
    assert.strictEqual(table.results.payments[0].dealerTai, 1);
    table.destroy();
  }
  {
    // 碰比吃優先
    const { table, g } = rigged(t, [`5m ${JUNK} C C B`, `3m 4m ${JUNK} C`, `5m 5m ${JUNK} C`, `${JUNK} F F B`]);
    table.discard('idA', '5m');
    table.claim('idB', 'chow', ['3m', '4m']);
    table.claim('idC', 'pung');
    assert.strictEqual(g.phase, 'turn');
    assert.strictEqual(g.turn, 2, '碰的人接著出牌');
    assert.deepStrictEqual(table.seats[2].melds[0].tiles, ['5m', '5m', '5m']);
    assert.deepStrictEqual(table.seats[0].discards, [], '被碰走的牌離開河');
    checkInvariants(table, { total: false });
    table.destroy();
  }
  {
    // 截胡：座位 1、3 都胡 5 萬，座位 1 比較近
    const { table } = rigged(t, [`5m ${JUNK} C C B`, win, `${JUNK} C F F`, win]);
    table.discard('idA', '5m');
    table.claim('idD', 'win');
    table.claim('idB', 'win');
    assert.strictEqual(table.results.winner.seat, 1);
    table.destroy();
  }
  {
    // 沒人要 → 下家摸牌
    const { table, g } = rigged(t, [`5m ${JUNK} C C B`, `${JUNK} C F F`, `${JUNK} C F F`, `${JUNK} C F F`]);
    table.discard('idA', '5m');
    assert.strictEqual(g.phase, 'turn');
    assert.strictEqual(g.turn, 1);
    checkInvariants(table, { total: false });
    table.destroy();
  }
});

test('麻將：自摸三家付、莊家連莊、換莊與流局', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const win17 = '1m 2m 3m 4m 5m 6m 7m 8m 9m 1p 1p 1p 5s 6s 7s E E';
  {
    // 莊家（座位 0）自摸：三家都付，每家含莊家 1 台
    const { table } = rigged(t, [win17, `${JUNK} C F F`, `${JUNK} C F F`, `${JUNK} C F F`]);
    table.game.drawn = 'E';
    table.tsumo('idA');
    const r = table.results;
    assert.ok(r.selfDrawn);
    assert.strictEqual(r.payments.length, 3);
    for (const p of r.payments) assert.strictEqual(p.dealerTai, 1);
    // 門清自摸 3 + 獨聽 1 = 4 台，加莊家 1 台
    assert.strictEqual(r.tai, 4);
    assert.strictEqual(r.payments[0].owe, 300_000 + 5 * 100_000);
    assert.strictEqual(table.dealer, 0, '莊家胡牌：連莊');
    assert.strictEqual(table.streak, 1);
    table.destroy();
  }
  {
    // 閒家（座位 2）自摸：莊家多付 1 台、換莊
    const { table } = rigged(t, [`${JUNK} C F F C`, `${JUNK} C F F`, win17, `${JUNK} C F F`]);
    table.game.turn = 2;
    table.game.drawn = 'E';
    table.seats[0].hand.pop(); // 莊家不是輪到的人：16 張
    table.seats[2].hand = R.sortTiles(h(win17));
    table.tsumo('idC');
    const r = table.results;
    const byDealer = r.payments.find((p) => p.seat === 0);
    const other = r.payments.find((p) => p.seat === 1);
    assert.strictEqual(byDealer.dealerTai, 1);
    assert.strictEqual(other.dealerTai, 0);
    assert.strictEqual(byDealer.owe - other.owe, 100_000);
    assert.strictEqual(table.dealer, 1, '換下家做莊');
    assert.strictEqual(table.streak, 0);
    table.destroy();
  }
  {
    // 牌摸完：流局，莊家連莊
    const { table, g } = rigged(t, [`5m ${JUNK} C C B`, `${JUNK} C F F`, `${JUNK} C F F`, `${JUNK} C F F`]);
    g.wall = g.wall.slice(0, RESERVE); // 只剩保留的牌
    table.discard('idA', '5m');
    assert.strictEqual(table.results.kind, 'draw');
    assert.strictEqual(table.dealer, 0);
    assert.strictEqual(table.streak, 1);
    table.destroy();
  }
});

test('麻將：暗槓別人看不到、加槓可以被搶槓', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  {
    const { table, g } = rigged(t, [`9s 9s 9s 9s ${JUNK}`, `${JUNK} C F F`, `${JUNK} C F F`, `${JUNK} C F F`]);
    assert.deepStrictEqual(table.stateFor('idA').me.turn.kongs, [{ tile: '9s', kind: 'concealed' }]);
    table.kong('idA', '9s');
    assert.strictEqual(g.turn, 0, '槓完補一張繼續');
    assert.strictEqual(table.seats[0].melds[0].concealed, true);
    assert.strictEqual(table.stateFor('idB').seats[0].melds[0].tiles, null, '別人看不到暗槓');
    assert.deepStrictEqual(table.stateFor('idA').seats[0].melds[0].tiles, ['9s', '9s', '9s', '9s']);
    checkInvariants(table, { total: false });
    table.destroy();
  }
  {
    // 座位 0 碰過 5 萬又摸到第 4 張要加槓，座位 2 單吊 5 萬：搶槓
    const win = '1m 2m 3m 4m 6m 7m 8m 9m 9m 9m 1p 1p 1p 5s 6s 7s';
    const { table, g } = rigged(t, [`5m ${JUNK} C`, `${JUNK} C F F`, win, `${JUNK} C F F`]);
    table.seats[0].melds = [{ type: 'pung', tiles: ['5m', '5m', '5m'], from: 3 }];
    assert.deepStrictEqual(table.stateFor('idA').me.turn.kongs, [{ tile: '5m', kind: 'add' }]);
    table.kong('idA', '5m');
    assert.strictEqual(g.phase, 'claim');
    assert.ok(table.stateFor('idC').me.claim.win);
    table.claim('idC', 'win');
    const r = table.results;
    assert.strictEqual(r.winner.seat, 2);
    assert.ok(r.robKong);
    assert.ok(r.items.some((x) => x.name === '搶槓'));
    assert.strictEqual(r.payments[0].seat, 0);
    table.destroy();
  }
});

test('麻將：電腦補位、真人準備才開局、真人都走了電腦也離開', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = fakeStore(1e10);
  const table = newTable(store, { maxBuyIn: 3e7 });
  table.sit(users[0], 0, 5e6);
  table.addBot(1);
  table.addBot(2);
  assert.throws(() => table.addBot(2), /已經有人/);
  table.addBot(3);
  assert.ok(table.seats[1].name.startsWith('🤖'));
  advance(t, 3000);
  assert.strictEqual(table.game, null, '真人還沒準備');
  table.setReady('idA', true);
  advance(t, 1600);
  assert.ok(table.game, '開局');
  // 電腦的籌碼不是任何人的資產
  assert.deepStrictEqual([...table.committedStacks().keys()], ['idA']);
  table.stand('idA'); // 牌局中：託管，結束後離座
  assert.ok(table.seats[0].auto && table.seats[0].leaving !== false);
  let guard = 0;
  while (table.game && guard++ < 2000) advance(t, 500);
  assert.strictEqual(table.game, null);
  assert.ok(table.seats.every((p) => p === null), '真人走了，電腦也離開');
  assert.strictEqual(store.chips.get('idA') > 0, true, '籌碼退回');
  table.destroy();
});

test('麻將電腦：能胡一定胡、打出去的牌一定在手上、吃碰的牌合法', () => {
  for (let k = 0; k < 200; k++) {
    const all = R.fullSet().filter((x) => !R.isFlower(x)).sort(() => Math.random() - 0.5);
    const hand = R.sortTiles(all.slice(0, 17));
    for (const level of bots.LEVELS) {
      const d = bots.mahjongTurn({ hand, melds: [], options: { canTsumo: R.isWinning(hand, 0), kongs: [] }, level });
      if (R.isWinning(hand, 0)) assert.strictEqual(d.action, 'tsumo');
      else assert.ok(d.action === 'discard' && hand.includes(d.tile));
      const tile = all[20];
      const h16 = hand.slice(0, 16);
      const options = {
        win: R.isWinning(R.sortTiles([...h16, tile]), 0),
        pung: R.countOf(h16, tile) >= 2,
        chows: R.chowOptions(h16, tile),
      };
      const c = bots.mahjongClaim({ hand: h16, melds: [], tile, options, level });
      if (options.win) assert.strictEqual(c.action, 'win');
      if (c.action === 'pung') assert.ok(options.pung);
      if (c.action === 'chow') assert.ok(options.chows.some((x) => x[0] === c.tiles[0] && x[1] === c.tiles[1]));
    }
  }
});

// ---------------- 麻將還在調整中：預設關閉 ----------------
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io: connect } = require('socket.io-client');
const { createApp } = require('../server/index');

function client(port) {
  const s = connect(`http://localhost:${port}`, { transports: ['websocket'], forceNew: true });
  s.req = (ev, data = {}) => new Promise((resolve, reject) => {
    s.emit(ev, data, (r) => (r && r.ok ? resolve(r) : reject(new Error(r ? r.error : 'no reply'))));
  });
  s.next = (ev, ms = 5000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting ' + ev)), ms);
    s.once(ev, (d) => { clearTimeout(timer); resolve(d); });
  });
  return s;
}

test('麻將預設關閉：大廳沒有麻將房、不能建立、不能練習；打開開關後才有', async () => {
  const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'casino-')), 'db.json');
  for (const enabled of [false, true]) {
    const app = createApp({ dataFile: tmp(), port: 0, quiet: true, ...(enabled ? { mahjong: true } : {}) });
    const port = await new Promise((r) => app.listen(r));
    const s = client(port);
    try {
      const hello = await s.next('hello');
      assert.strictEqual(hello.features.mahjong, enabled);
      const lobbyP = s.next('lobby');
      await s.req('auth:register', { username: `MJ${enabled ? 'on' : 'off'}`, password: '1234' });
      const lobby = await lobbyP;
      const mjRooms = lobby.rooms.filter((r) => r.type === 'mahjong');
      assert.strictEqual(mjRooms.length, enabled ? 2 : 0);
      assert.strictEqual(lobby.features.mahjong, enabled);
      if (!enabled) {
        await assert.rejects(s.req('room:create', { type: 'mahjong', name: '偷開', settings: {} }), /暫時關閉/);
        await assert.rejects(s.req('practice:start', { type: 'mahjong', level: 'normal' }), /暫時關閉/);
        // 其他遊戲照常
        await s.req('practice:start', { type: 'bigtwo', bots: 1, level: 'easy' });
      } else {
        const r = await s.req('practice:start', { type: 'mahjong', level: 'normal' });
        assert.ok(r.roomId);
      }
    } finally {
      s.disconnect();
      await new Promise((r) => app.close(r));
    }
  }
});
