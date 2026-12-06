'use strict';
// Postgres 存檔測試：只有設定 TEST_DATABASE_URL 時才會執行，例如
//   TEST_DATABASE_URL="postgresql://user@localhost:5432/test?sslmode=require" npm test
const test = require('node:test');
const assert = require('node:assert');
const { Store } = require('../server/store');
const { createApp } = require('../server/index');
const { io: connect } = require('socket.io-client');
const START = require('../server/config').STARTING_CASH;

const URL_ = process.env.TEST_DATABASE_URL;
const opts = { skip: !URL_ && '沒有設定 TEST_DATABASE_URL' };

async function resetDb() {
  const s = new Store({ databaseUrl: URL_ });
  await s.ready; // 也會建立資料表
  await s.backend.pool.query('DELETE FROM casino_state');
  await s.backend.close();
}

test('Postgres：存檔、重新讀取、桌上籌碼退回', opts, async () => {
  await resetDb();
  const s1 = new Store({ databaseUrl: URL_ });
  await s1.ready;
  assert.strictEqual(s1.backend.kind, 'postgres');
  const { user, token } = s1.register('阿明', 'pass1');
  s1.exchange(user.id, 'buy', 300_000);
  const loan = s1.borrow(user.id, 'mid', 200_000);
  s1.takeChips(user.id, 100_000); // 坐上桌
  s1.tableStackProvider = () => new Map([[user.id, 130_000]]);
  await s1.close();

  const s2 = new Store({ databaseUrl: URL_ });
  await s2.ready;
  const u = s2.byToken(token);
  assert.ok(u, '登入 token 在重啟後仍有效');
  assert.strictEqual(u.cash, START - 300_000 + 200_000);
  assert.strictEqual(u.chips, 200_000 + 130_000, '桌上籌碼退回');
  assert.strictEqual(u.loans[0].id, loan.id);
  assert.strictEqual(u.loans[0].principal, 200_000);
  assert.ok(s2.owed(u.loans[0]) >= 200_000);
  assert.ok(s2.login('阿明', 'pass1').token);
  await s2.close();
});

test('Postgres：連續快速存檔只保留最新資料', opts, async () => {
  await resetDb();
  const s = new Store({ databaseUrl: URL_ });
  await s.ready;
  const { user } = s.register('小華', 'pass1');
  for (let i = 0; i < 50; i++) {
    s.exchange(user.id, 'buy', 1000);
    s.saveNow();
  }
  await s.close();
  const s2 = new Store({ databaseUrl: URL_ });
  await s2.ready;
  const u = [...s2.users.values()][0];
  assert.strictEqual(u.chips, 50_000);
  assert.strictEqual(u.cash, START - 50_000);
  await s2.close();
});

test('Postgres：整個伺服器重啟後帳號還在', opts, async () => {
  await resetDb();
  const req = (sock, ev, data = {}) => new Promise((resolve, reject) => {
    sock.emit(ev, data, (r) => (r && r.ok ? resolve(r) : reject(new Error(r ? r.error : 'no reply'))));
  });
  const app1 = createApp({ databaseUrl: URL_, port: 0, quiet: true });
  const port1 = await app1.listen();
  const c1 = connect(`http://localhost:${port1}`, { transports: ['websocket'], forceNew: true });
  const reg = await req(c1, 'auth:register', { username: 'Carol', password: '1234' });
  await req(c1, 'bank:exchange', { dir: 'buy', amount: 250_000 });
  c1.disconnect();
  await new Promise((r) => app1.close(r));

  const app2 = createApp({ databaseUrl: URL_, port: 0, quiet: true });
  const port2 = await app2.listen();
  const c2 = connect(`http://localhost:${port2}`, { transports: ['websocket'], forceNew: true });
  try {
    const again = await req(c2, 'auth:token', { token: reg.token });
    assert.strictEqual(again.user.username, 'Carol');
    assert.strictEqual(again.user.chips, 250_000);
    assert.strictEqual(again.user.cash, START - 250_000);
  } finally {
    c2.disconnect();
    await new Promise((r) => app2.close(r));
  }
});
