'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { io: connect } = require('socket.io-client');
const { Store } = require('../server/store');
const { createApp } = require('../server/index');
const config = require('../server/config');

const HOUR = 3600_000;
const START = config.STARTING_CASH;
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'casino-')), 'db.json');

test('兌換碼：產生、兌換、每人一次、次數上限、不限次數', () => {
  const s = new Store(tmpFile());
  const boss = s.register('Boss', '1234').user;
  const a = s.register('小明', '1234').user;
  const b = s.register('阿華', '1234').user;
  const c = s.register('小美', '1234').user;

  const codes = s.createCodes({ amount: 100000, count: 3, maxUses: 1, note: '期中考加油' }, boss.id);
  assert.strictEqual(codes.length, 3);
  assert.strictEqual(new Set(codes.map((x) => x.key)).size, 3, '不會重複');
  for (const x of codes) assert.match(x.code, /^[A-HJ-KM-NP-Z2-9]{4}-[A-HJ-KM-NP-Z2-9]{4}$/, '沒有容易看錯的 0 O 1 I L');

  // 小寫、空白、沒打連字號、全形字都可以
  const fullWidth = codes[0].code.replace('-', '').split('').map((ch) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)).join('');
  const r = s.redeemCode(a.id, ` ${fullWidth.toLowerCase()} `);
  assert.deepStrictEqual(r, { amount: 100000, code: codes[0].code, note: '期中考加油' });
  assert.strictEqual(a.cash, START + 100000);
  assert.strictEqual(a.txs[0].type, 'redeem');
  assert.match(a.txs[0].note, /期中考加油/);
  assert.throws(() => s.redeemCode(a.id, codes[0].code), /已經兌換過/);
  assert.throws(() => s.redeemCode(b.id, codes[0].code), /兌換完/);
  assert.strictEqual(b.cash, START);
  assert.throws(() => s.redeemCode(b.id, 'ZZZZ-ZZZZ'), /不存在/);
  assert.throws(() => s.redeemCode(b.id, '   '), /請輸入/);

  // 一個碼兩個人
  const [two] = s.createCodes({ amount: 5000, maxUses: 2 }, boss.id);
  s.redeemCode(a.id, two.code);
  s.redeemCode(b.id, two.code);
  assert.throws(() => s.redeemCode(c.id, two.code), /兌換完/);

  // 不限次數（每人還是只能一次）
  const [open] = s.createCodes({ amount: 7000, maxUses: 0 }, boss.id);
  for (const u of [a, b, c]) s.redeemCode(u.id, open.code);
  assert.throws(() => s.redeemCode(c.id, open.code), /已經兌換過/);

  const list = s.listCodes();
  const row = list.find((x) => x.key === open.key);
  assert.strictEqual(row.uses, 3);
  assert.strictEqual(row.status, 'active');
  assert.deepStrictEqual(row.redeemed.map((x) => x.name), ['小明', '阿華', '小美']);
  assert.strictEqual(list.find((x) => x.key === codes[0].key).status, 'used');
  assert.strictEqual(row.createdBy, 'Boss');
});

test('兌換碼：自訂、過期、停用、刪除、清除、參數檢查', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 5_000_000 });
  const s = new Store(tmpFile());
  const boss = s.register('Boss', '1234').user;
  const a = s.register('小明', '1234').user;

  const [custom] = s.createCodes({ amount: 88888, custom: '新年 快樂', maxUses: 0 }, boss.id);
  assert.strictEqual(custom.key, '新年快樂');
  s.redeemCode(a.id, '新年快樂');
  assert.throws(() => s.createCodes({ amount: 1, custom: '新年-快樂' }, boss.id), /已經存在/);
  assert.throws(() => s.createCodes({ amount: 1, custom: 'ab' }, boss.id), /3 ~ 20/);
  assert.throws(() => s.createCodes({ amount: 1, custom: 'hi!!🎉' }, boss.id), /3 ~ 20/);
  assert.throws(() => s.createCodes({ amount: 1, custom: 'HAPPY', count: 2 }, boss.id), /只能產生 1 個/);
  assert.throws(() => s.createCodes({ amount: 0 }, boss.id), /金額/);
  assert.throws(() => s.createCodes({ amount: -5 }, boss.id), /金額/);
  assert.throws(() => s.createCodes({ amount: config.CODES.MAX_AMOUNT + 1 }, boss.id), /金額/);
  assert.throws(() => s.createCodes({ amount: 'abc' }, boss.id), /金額/);
  assert.throws(() => s.createCodes({ amount: 100, count: 0 }, boss.id), /1 ~ 100/);
  assert.throws(() => s.createCodes({ amount: 100, count: config.CODES.MAX_BATCH + 1 }, boss.id), /1 ~ 100/);
  assert.throws(() => s.createCodes({ amount: 100, maxUses: -1 }, boss.id), /次數/);

  // 24 小時後過期
  const [soon] = s.createCodes({ amount: 1000, expiresInHours: 24 }, boss.id);
  t.mock.timers.tick(25 * HOUR);
  assert.throws(() => s.redeemCode(a.id, soon.code), /過期/);
  assert.strictEqual(s.listCodes().find((x) => x.key === soon.key).status, 'expired');

  // 停用 → 不能兌換；重新啟用 → 可以
  const [x] = s.createCodes({ amount: 2000 }, boss.id);
  s.setCodeDisabled(x.key, true);
  assert.throws(() => s.redeemCode(a.id, x.code), /停用/);
  s.setCodeDisabled(x.key, false);
  s.redeemCode(a.id, x.code);

  // 刪除
  const [y] = s.createCodes({ amount: 3000 }, boss.id);
  s.deleteCode(y.key);
  assert.throws(() => s.redeemCode(a.id, y.code), /不存在/);
  assert.throws(() => s.deleteCode(y.key), /找不到/);

  // 清除：已用完（x）和已過期（soon）會被刪掉；可使用的、停用的保留
  const [z] = s.createCodes({ amount: 4000 }, boss.id);
  s.setCodeDisabled(z.key, true);
  const [w] = s.createCodes({ amount: 4000 }, boss.id);
  assert.strictEqual(s.purgeCodes(), 2);
  assert.deepStrictEqual(s.listCodes().map((c) => c.key).sort(), [custom.key, z.key, w.key].sort());
  assert.strictEqual(a.cash, START + 88888 + 2000);
});

test('兌換碼：存檔後重新讀取，兌換紀錄還在', async () => {
  const file = tmpFile();
  const s = new Store(file);
  const boss = s.register('Boss', '1234').user;
  const a = s.register('小明', '1234').user;
  const [code] = s.createCodes({ amount: 50000, maxUses: 2, expiresInHours: 72, note: '測試' }, boss.id);
  s.redeemCode(a.id, code.code);
  await s.flush();

  const s2 = new Store(file);
  const a2 = s2.get(a.id);
  assert.strictEqual(a2.cash, START + 50000);
  assert.throws(() => s2.redeemCode(a2.id, code.code), /已經兌換過/);
  const row = s2.listCodes()[0];
  assert.strictEqual(row.uses, 1);
  assert.strictEqual(row.maxUses, 2);
  assert.strictEqual(row.note, '測試');
  assert.ok(row.expiresAt > Date.now());
  const b = s2.register('阿華', '1234').user;
  s2.redeemCode(b.id, code.code);
  assert.strictEqual(s2.listCodes()[0].status, 'used');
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

test('連線：只有管理員能產生兌換碼，玩家兌換後即時入帳，輸錯太多次會暫停', async () => {
  const app = createApp({ dataFile: tmpFile(), port: 0, quiet: true, adminUsers: ['boss'] });
  const port = await new Promise((r) => app.listen(r));
  const boss = client(port);
  const p = client(port);
  const q = client(port);
  try {
    const rb = await boss.req('auth:register', { username: 'Boss', password: '1234' });
    assert.strictEqual(rb.user.isAdmin, true, '名稱不分大小寫');
    const rp = await p.req('auth:register', { username: 'Player', password: '1234' });
    assert.strictEqual(rp.user.isAdmin, false);
    await q.req('auth:register', { username: 'Guesser', password: '1234' });

    // 一般玩家不能管理兌換碼
    await assert.rejects(p.req('admin:codes:create', { amount: 1e9 }), /只有管理員/);
    await assert.rejects(p.req('admin:codes'), /只有管理員/);
    await assert.rejects(p.req('admin:codes:purge'), /只有管理員/);

    const made = await boss.req('admin:codes:create', { amount: 300000, count: 2, maxUses: 1 });
    assert.strictEqual(made.codes.length, 2);

    // 兌換：回應金額、me 推送現金增加、管理員收到更新通知
    const meUpdate = p.next('me', (m) => m.cash === START + 300000);
    const adminPing = boss.next('codes:changed');
    const r = await p.req('code:redeem', { code: made.codes[0].code });
    assert.strictEqual(r.amount, 300000);
    await meUpdate;
    await adminPing;
    const list = (await boss.req('admin:codes')).codes;
    assert.deepStrictEqual(list.find((c) => c.code === made.codes[0].code).redeemed.map((x) => x.name), ['Player']);
    await assert.rejects(p.req('code:redeem', { code: made.codes[0].code }), /已經兌換過/);

    // 每分鐘輸錯 5 次就暫停（連正確的碼也要等）
    for (let i = 0; i < config.CODES.FAIL_LIMIT; i++) {
      await assert.rejects(q.req('code:redeem', { code: `WRONG${i}` }), /不存在/);
    }
    await assert.rejects(q.req('code:redeem', { code: made.codes[1].code }), /太多次/);

    // 管理員可以停用、刪除
    await boss.req('admin:codes:disable', { key: list[0].key, disabled: true });
    await boss.req('admin:codes:delete', { key: list[0].key });
    assert.strictEqual((await boss.req('admin:codes')).codes.length, 1);
  } finally {
    boss.disconnect();
    p.disconnect();
    q.disconnect();
    await new Promise((r) => app.close(r));
  }
});
