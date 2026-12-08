'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io: connect } = require('socket.io-client');
const { HoldemTable } = require('../server/holdem');
const { BigTwoTable } = require('../server/bigtwo');
const { createApp } = require('../server/index');

const MIN = 60_000;

function fakeStore() {
  const chips = new Map();
  return {
    chips,
    takeChips(id, n) { chips.set(id, (chips.get(id) ?? 1e9) - n); },
    returnChips(id, n) { chips.set(id, (chips.get(id) ?? 1e9) + n); },
    logTable() {},
    recordHoldem() {},
    recordBigTwo() {},
  };
}

test('德州：暫離超過 5 分鐘自動離座、籌碼退回；有在玩的人不受影響', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = fakeStore();
  const table = new HoldemTable({ id: 'h1', name: '測試桌', store, settings: {} });
  const notices = [];
  table.onNotice = (uid, text) => notices.push([uid, text]);
  table.sit({ id: 'a', username: '阿華' }, 0, 100_000);
  table.sit({ id: 'b', username: '小明' }, 1, 100_000);
  table.setSitOut('b', true);
  table.cancel(table.startTimer);
  const now = Date.now();
  assert.strictEqual(table.kickIdle(now, 5 * MIN), false, '第一次只記下開始暫離的時間');
  assert.strictEqual(table.kickIdle(now + 4 * MIN, 5 * MIN), false, '還沒滿 5 分鐘');
  assert.strictEqual(table.kickIdle(now + 5 * MIN, 5 * MIN), true);
  assert.strictEqual(table.seats[1], null, '暫離的人被請離座');
  assert.ok(table.seats[0], '沒暫離的人還在');
  assert.strictEqual(store.chips.get('b'), 1e9, '籌碼全部退回');
  assert.match(notices[0][1], /暫離超過 5 分鐘/);
  // 回到座位就重新計時
  table.sit({ id: 'c', username: '小美' }, 2, 100_000);
  table.setSitOut('c', true);
  table.kickIdle(now + 6 * MIN, 5 * MIN);
  table.setSitOut('c', false);
  table.kickIdle(now + 9 * MIN, 5 * MIN);
  table.setSitOut('c', true);
  assert.strictEqual(table.kickIdle(now + 12 * MIN, 5 * MIN), false, '剛剛回來過，重新計時');
  assert.ok(table.seats[2]);
  table.destroy();
});

test('大老二：斷線超過 5 分鐘自動離座，在線上的人不受影響', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = fakeStore();
  const table = new BigTwoTable({ id: 'b1', name: '大老二', store, settings: {} });
  const online = new Set(['a']);
  table.isOnline = (uid) => online.has(uid);
  table.sit({ id: 'a', username: '阿華' }, 0, 100_000);
  table.sit({ id: 'b', username: '小明' }, 1, 100_000);
  const now = Date.now();
  table.kickIdle(now, 5 * MIN);
  table.kickIdle(now + 5 * MIN, 5 * MIN);
  assert.ok(table.seats[0]);
  assert.strictEqual(table.seats[1], null);
  assert.strictEqual(store.chips.get('b'), 1e9);
  table.destroy();
});

function client(port) {
  const s = connect(`http://localhost:${port}`, { transports: ['websocket'], forceNew: true });
  s.req = (ev, data = {}) => new Promise((resolve, reject) => {
    s.emit(ev, data, (r) => (r && r.ok ? resolve(r) : reject(new Error(r ? r.error : 'no reply'))));
  });
  s.next = (ev, pred = () => true, ms = 5000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { s.off(ev, fn); reject(new Error('timeout waiting ' + ev)); }, ms);
    const fn = (d) => { if (pred(d)) { clearTimeout(timer); s.off(ev, fn); resolve(d); } };
    s.on(ev, fn);
  });
  return s;
}

test('刪除房間：只有建立的人（或管理員）能刪，坐著的人籌碼退回、在看的人收到通知', async () => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'casino-')), 'db.json');
  const app = createApp({ dataFile, port: 0, quiet: true, adminUsers: ['boss'] });
  const port = await new Promise((r) => app.listen(r));
  const owner = client(port);
  const guest = client(port);
  const boss = client(port);
  try {
    await owner.req('auth:register', { username: 'Peterson', password: '1234' });
    await guest.req('auth:register', { username: 'Guest', password: '1234' });
    await boss.req('auth:register', { username: 'Boss', password: '1234' });
    const { roomId } = await owner.req('room:create', { type: 'holdem', name: '我的桌', settings: { sb: 1000, bb: 2000, minBuyIn: 40000, maxBuyIn: 400000 } });
    const lobby = await guest.next('lobby', (l) => l.rooms.some((r) => r.id === roomId));
    assert.ok(lobby.rooms.find((r) => r.id === roomId).createdBy, '大廳資料有建立者');

    // 客人坐下（沒有開打：只有一個人）
    await guest.req('bank:exchange', { dir: 'buy', amount: 100000 });
    await guest.req('room:join', { roomId });
    await guest.req('table:sit', { seat: 0, buyIn: 100000 });
    await assert.rejects(guest.req('room:delete', { roomId }), /只有建立房間的人/);
    await assert.rejects(owner.req('room:delete', { roomId: 'r1' }), /預設房間不能刪除/);

    const closed = guest.next('room:closed');
    const refunded = guest.next('me', (m) => m.chips === 100000 && m.atTable === 0);
    await owner.req('room:delete', { roomId });
    assert.match((await closed).reason, /我的桌/);
    await refunded;
    const after = await guest.next('lobby', (l) => !l.rooms.some((r) => r.id === roomId));
    assert.ok(after);
    await assert.rejects(guest.req('table:sit', { seat: 1, buyIn: 50000 }), /不在任何房間/);

    // 管理員可以刪任何玩家的房間
    const r2 = await owner.req('room:create', { type: 'bigtwo', name: '第二桌', settings: {} });
    await boss.req('room:delete', { roomId: r2.roomId });
    await assert.rejects(owner.req('room:join', { roomId: r2.roomId }), /房間不存在/);
  } finally {
    owner.disconnect();
    guest.disconnect();
    boss.disconnect();
    await new Promise((r) => app.close(r));
  }
});
