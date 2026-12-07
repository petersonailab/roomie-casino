'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HoldemTable } = require('../server/holdem');
const { BigTwoTable } = require('../server/bigtwo');
const bots = require('../server/bots');
const R = require('../shared/bigtwo-rules');
const { shuffledDeck } = require('../server/cards');

function advance(t, ms) {
  for (let i = 0; i < ms; i += 100) t.mock.timers.tick(100);
}

// 真實帳戶的「間諜」：練習房絕對不能呼叫到它
function spyStore() {
  const calls = [];
  const handler = { get: (_, name) => (...args) => { calls.push(name); } };
  return { store: new Proxy({}, handler), calls };
}

const human = { id: 'u_me', username: '我' };

test('大老二電腦：自由出牌時一定出牌，而且出的都是合法牌', () => {
  for (let k = 0; k < 300; k++) {
    const deck = shuffledDeck();
    const hand = R.sortCards(deck.slice(0, 13));
    const lowest = hand[0];
    for (const level of bots.LEVELS) {
      const lead = bots.bigtwoDecision({ hand, current: null, mustInclude: lowest, opts: {}, minOppCards: 13, level });
      assert.ok(!lead.pass && lead.cards.includes(lowest), '第一手要包含最小牌');
      assert.ok(R.classify(lead.cards), 'legal combo');
      const current = R.classify([deck[20]]);
      const follow = bots.bigtwoDecision({ hand, current, mustInclude: null, opts: {}, minOppCards: 2, level });
      if (!follow.pass) assert.ok(R.beats(R.classify(follow.cards), current), 'must beat');
    }
  }
});

test('德州人機練習：電腦會自己打、輸光會重新買入、完全不碰真實帳戶', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const spy = spyStore();
  const table = new HoldemTable({
    id: 'p1', name: 'P', store: spy.store, settings: { sb: 500, bb: 1000, maxSeats: 6 },
    practice: { ownerId: human.id, level: 'normal' },
  });
  table.sit(human, 0, 200_000);
  for (let k = 1; k <= 5; k++) table.addBot(k, `電腦${k}`);
  let guard = 0;
  while (table.handNo < 150 && guard++ < 100_000) {
    const h = table.hand;
    if (h && h.toAct === 0) {
      const me = table.stateFor(human.id).me;
      const r = Math.random();
      if (r < 0.3 && !me.canCheck) table.act(human.id, 'fold');
      else if (r < 0.8) table.act(human.id, me.canCheck ? 'check' : 'call');
      else if (me.canRaise) table.act(human.id, 'raise', me.minRaiseTo);
      else table.act(human.id, me.canCheck ? 'check' : 'call');
    } else {
      advance(t, 500);
    }
    const mine = table.seats[0];
    if (mine.busted) table.topUp(human.id, 200_000); // 練習籌碼補充也是免費的
    if (mine.sittingOut && !mine.busted) table.setSitOut(human.id, false);
    assert.strictEqual(table.committedStacks().size, 0, '練習籌碼不能算進資產');
  }
  assert.ok(table.handNo >= 150, `hands played: ${table.handNo}`);
  assert.deepStrictEqual(spy.calls, [], `真實帳戶被呼叫了：${spy.calls.join(',')}`);
  for (let k = 1; k <= 5; k++) assert.ok(table.seats[k].stack >= 0 && table.seats[k].bot);
});

test('大老二人機練習：電腦自動準備與出牌、等真人準備才開局', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const spy = spyStore();
  const table = new BigTwoTable({
    id: 'p2', name: 'P', store: spy.store, settings: { stake: 1000, maxSeats: 4 },
    practice: { ownerId: human.id, level: 'hard' },
  });
  table.sit(human, 0, 500_000);
  for (let k = 1; k <= 3; k++) table.addBot(k, `電腦${k}`);
  advance(t, 5000);
  assert.strictEqual(table.game, null, '真人還沒準備，不能開局');
  let guard = 0;
  while (table.gameNo < 25 && guard++ < 200_000) {
    const g = table.game;
    const me = table.seats[0];
    if (!g) {
      if (me.stack < table.minToPlay()) table.topUp(human.id, 400_000);
      if (!me.ready) table.setReady(human.id, true);
      advance(t, 2000);
      continue;
    }
    if (g.turn === 0) {
      const plays = R.findPlays(me.hand, g.lastPlay && g.lastPlay.combo, table.ruleOpts, g.mustInclude);
      if (g.lastPlay && (!plays.length || Math.random() < 0.3)) table.pass(human.id);
      else table.play(human.id, plays[0].cards);
    } else {
      advance(t, 500);
    }
    assert.strictEqual(table.committedStacks().size, 0);
  }
  assert.ok(table.gameNo >= 25, `games: ${table.gameNo}`);
  assert.deepStrictEqual(spy.calls, []);
});

// ---------- 透過真正的伺服器測試：開練習房、別人進不來、真實資金完全不變 ----------
const { io: connect } = require('socket.io-client');
const { createApp } = require('../server/index');

function client(port) {
  const s = connect(`http://localhost:${port}`, { transports: ['websocket'], forceNew: true });
  s.req = (ev, data = {}) => new Promise((resolve, reject) => {
    s.emit(ev, data, (r) => (r && r.ok ? resolve(r) : reject(new Error(r ? r.error : 'no reply'))));
  });
  s.next = (ev, pred = () => true, ms = 8000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { s.off(ev, fn); reject(new Error('timeout waiting ' + ev)); }, ms);
    const fn = (d) => { if (pred(d)) { clearTimeout(timer); s.off(ev, fn); resolve(d); } };
    s.on(ev, fn);
  });
  return s;
}

test('人機練習（伺服器）：私人房間、大廳看不到、真實資金不變', async () => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'casino-')), 'db.json');
  const app = createApp({ dataFile, port: 0, quiet: true });
  const port = await new Promise((r) => app.listen(r));
  const a = client(port);
  const b = client(port);
  try {
    const reg = await a.req('auth:register', { username: 'Pat', password: '1234' });
    await b.req('auth:register', { username: 'Ken', password: '1234' });
    const before = { cash: reg.user.cash, chips: reg.user.chips };
    const { roomId } = await a.req('practice:start', { type: 'holdem', bots: 3, level: 'easy' });
    const firstHand = a.next('table', (t) => t.hand && t.hand.toAct >= 0, 10000);
    await a.req('room:join', { roomId });
    const st = await firstHand;
    assert.strictEqual(st.practice, true);
    assert.strictEqual(st.seats.filter((s) => s && s.bot).length, 3);
    // 別人進不來、大廳看不到
    await assert.rejects(b.req('room:join', { roomId }), /別人的人機練習房/);
    const lobbyWait = b.next('lobby');
    await b.req('room:join', { roomId: 'r1' }); // 觸發大廳更新
    const lobby = await lobbyWait;
    assert.ok(!lobby.rooms.some((r) => r.id === roomId), '大廳不能列出練習房');
    // 玩幾手：輪到我就跟注或過牌
    const done = new Promise((resolve) => {
      a.on('table', (t) => {
        if (t.me && t.me.myTurn) a.emit('holdem:action', { type: t.me.canCheck ? 'check' : 'call' }, () => {});
        if (t.hand && t.hand.id >= 3) resolve();
      });
    });
    await Promise.race([done, new Promise((r) => setTimeout(r, 40000))]);
    const u = app.store.get(reg.user.id);
    assert.strictEqual(u.cash, before.cash, '現金不變');
    assert.strictEqual(u.chips, before.chips, '籌碼不變');
    assert.strictEqual(app.store.summary(u.id).atTable, 0, '練習籌碼不算桌上資產');
    assert.strictEqual(u.stats.holdemHands, 0, '不記戰績');
    // 結束練習：房間關掉
    await a.req('practice:end');
    assert.ok(!app.rooms.has(roomId));
    assert.strictEqual(app.store.get(reg.user.id).cash, before.cash);
  } finally {
    a.disconnect();
    b.disconnect();
    await new Promise((r) => app.close(r));
  }
});
