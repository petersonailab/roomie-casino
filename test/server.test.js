'use strict';
const test = require('node:test');
const assert = require('node:assert');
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
  s.next = (ev, pred = () => true, ms = 5000) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { s.off(ev, fn); reject(new Error('timeout waiting ' + ev)); }, ms);
    const fn = (d) => { if (pred(d)) { clearTimeout(timer); s.off(ev, fn); resolve(d); } };
    s.on(ev, fn);
  });
  return s;
}

test('連線：註冊、入座、手牌保密、斷線重連、資金守恆', async () => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'casino-')), 'db.json');
  const app = createApp({ dataFile, port: 0, quiet: true });
  const port = await new Promise((r) => app.listen(r));
  const a = client(port);
  const b = client(port);
  try {
    const ra = await a.req('auth:register', { username: 'Alice', password: '1234' });
    await b.req('auth:register', { username: 'Bob', password: '1234' });
    await a.req('bank:exchange', { dir: 'buy', amount: 200000 });
    await b.req('bank:exchange', { dir: 'buy', amount: 200000 });

    // ---- 德州：手牌只有自己看得到 ----
    await a.req('room:join', { roomId: 'r1' });
    await b.req('room:join', { roomId: 'r1' });
    const waitA = a.next('table', (t) => t.hand && t.seats[0].cards.length === 2);
    const waitB = b.next('table', (t) => t.hand && t.seats[1].cards.length === 2);
    await a.req('table:sit', { seat: 0, buyIn: 100000 });
    await b.req('table:sit', { seat: 1, buyIn: 100000 });
    const sa = await waitA;
    assert.ok(sa.seats[0].cards.every((c) => typeof c === 'string'), 'own cards visible');
    assert.ok(sa.seats[1].cards.every((c) => c === null), 'opponent cards hidden');
    const sb = await waitB;
    assert.ok(sb.seats[0].cards.every((c) => c === null));
    assert.notDeepStrictEqual(sb.seats[1].cards, sa.seats[0].cards);
    // 整份送給 Alice 的資料裡完全找不到 Bob 的底牌
    for (const c of sb.seats[1].cards) assert.ok(!JSON.stringify(sa).includes(`"${c}"`), `leaked ${c}`);

    // Bob 斷線，用 token 重新連線後仍然在座位上
    const tokenB = (await b.req('auth:login', { username: 'Bob', password: '1234' })).token;
    b.disconnect();
    const b2 = client(port);
    const relog = await b2.req('auth:token', { token: tokenB });
    assert.strictEqual(relog.user.username, 'Bob');
    const waitB2 = b2.next('table', (t) => !!t.me);
    await b2.req('room:join', { roomId: 'r1' });
    const sb2 = await waitB2;
    assert.strictEqual(sb2.me.seat, 1);

    // 兩人離座 → 資金回到帳戶
    await a.req('table:stand');
    await b2.req('table:stand');
    await new Promise((r) => setTimeout(r, 7000)); // 等本手結算
    const total = [...app.store.users.values()].reduce((s, u) => s + u.cash + u.chips, 0);
    const seated = app.rooms.get('r1').seatedCount();
    assert.strictEqual(seated, 0);
    assert.strictEqual(total, 2 * require('../server/config').STARTING_CASH);

    // ---- 大老二：別人的手牌看不到 ----
    await a.req('room:join', { roomId: 'r3' });
    await b2.req('room:join', { roomId: 'r3' });
    await a.req('table:sit', { seat: 0, buyIn: 50000 });
    await b2.req('table:sit', { seat: 1, buyIn: 50000 });
    const waitG = a.next('table', (t) => t.game, 6000);
    const waitGB = b2.next('table', (t) => t.game, 6000);
    await a.req('bigtwo:ready', { value: true });
    await b2.req('bigtwo:ready', { value: true });
    const g = await waitG;
    const gB = await waitGB;
    const json = JSON.stringify(g);
    for (const c of gB.me.hand) {
      if (c !== g.game.mustInclude) assert.ok(!json.includes(`"${c}"`), `leaked ${c}`);
    }
    assert.strictEqual(g.me.hand.length, 13);
    assert.strictEqual(g.seats[1].cardCount, 13);
    assert.ok(!('hand' in g.seats[1]), 'no opponent hand in seat state');
    assert.strictEqual(ra.user.username, 'Alice');
    b2.disconnect();
  } finally {
    a.disconnect();
    b.disconnect();
    await new Promise((r) => app.close(r));
  }
});

test('快發訊息：同房間的人都收到、只能用預設句子、有冷卻時間', async () => {
  const dataFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'casino-')), 'db.json');
  const app = createApp({ dataFile, port: 0, quiet: true });
  const port = await new Promise((r) => app.listen(r));
  const config = require('../server/config');
  const a = client(port);
  const b = client(port);
  const c = client(port); // 在另一個房間，不應該收到
  try {
    const hello = await a.next('hello');
    assert.deepStrictEqual(hello.quickMessages, config.QUICK_MESSAGES);
    await a.req('auth:register', { username: 'Amy', password: '1234' });
    await b.req('auth:register', { username: 'Ben', password: '1234' });
    await c.req('auth:register', { username: 'Cat', password: '1234' });
    await a.req('room:join', { roomId: 'r1' });
    await b.req('room:join', { roomId: 'r1' });
    await c.req('room:join', { roomId: 'r3' });
    let leaked = false;
    c.on('quick', () => { leaked = true; });
    const got = b.next('quick');
    const mine = a.next('quick');
    await a.req('quick', { idx: 0 });
    const m = await got;
    assert.strictEqual(m.from, 'Amy');
    assert.strictEqual(m.text, config.QUICK_MESSAGES[0]);
    assert.strictEqual((await mine).text, config.QUICK_MESSAGES[0], '自己也看得到');
    await assert.rejects(a.req('quick', { idx: 1 }), /太快/);
    await assert.rejects(b.req('quick', { idx: 999 }), /沒有這句話/);
    await assert.rejects(b.req('quick', { idx: '<b>hi</b>' }), /沒有這句話/);
    await new Promise((r) => setTimeout(r, config.QUICK_COOLDOWN_MS + 100));
    await a.req('quick', { idx: 2 });
    await new Promise((r) => setTimeout(r, 200));
    assert.strictEqual(leaked, false, '其他房間收不到');
  } finally {
    a.disconnect();
    b.disconnect();
    c.disconnect();
    await new Promise((r) => app.close(r));
  }
});
