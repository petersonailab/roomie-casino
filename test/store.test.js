'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Store } = require('../server/store');
const config = require('../server/config');

const HOUR = 3600_000;
const START = config.STARTING_CASH;
const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'casino-')), 'db.json');

test('註冊、登入、初始資金與兌換', () => {
  const s = new Store(tmpFile());
  const { user, token } = s.register('小明', 'pass1');
  assert.strictEqual(user.cash, config.STARTING_CASH);
  assert.strictEqual(s.byToken(token).id, user.id);
  assert.throws(() => s.register('小明', 'xxxx'), /已經有人用/);
  assert.throws(() => s.login('小明', 'wrong'), /錯誤/);
  assert.ok(s.login('小明', 'pass1').token);
  s.exchange(user.id, 'buy', 300000);
  assert.strictEqual(user.cash, START - 300000);
  assert.strictEqual(user.chips, 300000);
  assert.throws(() => s.exchange(user.id, 'buy', START), /現金不足/);
  s.exchange(user.id, 'sell', 100000);
  assert.strictEqual(user.chips, 200000);
  assert.strictEqual(user.cash, START - 200000);
  assert.throws(() => s.takeChips(user.id, 500000), /籌碼不足/);
});

test('貸款利息、還款與信用額度', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const s = new Store(tmpFile());
  const { user } = s.register('阿華', 'pass1');
  const loan = s.borrow(user.id, 'mid', 1_000_000); // 每小時 1.5%
  assert.strictEqual(user.cash, START + 1_000_000);
  t.mock.timers.tick(2 * HOUR);
  const expected = Math.ceil(1_000_000 * Math.pow(1.015, 2));
  assert.strictEqual(s.owed(loan), expected);
  assert.strictEqual(s.summary(user.id).debt, expected);
  assert.throws(() => s.borrow(user.id, 'mid', 4_500_000), /信用額度/);
  s.repay(user.id, loan.id, 30_000);
  assert.strictEqual(s.owed(loan), expected - 30_000);
  s.repay(user.id, loan.id, 'all');
  assert.strictEqual(loan.balance, 0);
  assert.strictEqual(user.cash, START + 1_000_000 - expected);
  assert.strictEqual(s.summary(user.id).debt, 0);
});

test('逾期：罰息、凍結、強制扣款', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 5_000_000 });
  const s = new Store(tmpFile());
  const notices = [];
  s.on('notice', (id, msg) => notices.push(msg));
  const { user } = s.register('阿德', 'pass1');
  const loan = s.borrow(user.id, 'short', 500_000); // 1 小時，3%/時
  s.exchange(user.id, 'buy', 1_400_000);
  user.cash = 0; // 把現金花光，只剩籌碼
  t.mock.timers.tick(2 * HOUR); // 逾期 1 小時
  const penalty = 0.03 * config.BANK.PENALTY_MULTIPLIER;
  const expected = Math.ceil(500_000 * 1.03 * (1 + penalty));
  assert.strictEqual(s.owed(loan), expected);
  assert.ok(s.hasOverdue(user));
  assert.throws(() => s.takeChips(user.id, 1000), /逾期/);
  assert.throws(() => s.exchange(user.id, 'buy', 1), /逾期/);
  assert.throws(() => s.borrow(user.id, 'short', 10_000), /逾期/);
  s.collectOverdue();
  assert.strictEqual(loan.balance, 0);
  assert.strictEqual(user.chips, 1_400_000 - expected);
  assert.ok(notices.length === 1);
  assert.ok(!s.hasOverdue(user));
});

test('存檔與重啟時退回桌上籌碼', () => {
  const file = tmpFile();
  const s = new Store(file);
  const { user, token } = s.register('阿美', 'pass1');
  s.exchange(user.id, 'buy', 200_000);
  s.takeChips(user.id, 150_000); // 坐上桌
  s.tableStackProvider = () => new Map([[user.id, 180_000]]); // 桌上贏到 180,000
  s.saveNow();
  const s2 = new Store(file);
  const u2 = s2.byToken(token);
  assert.ok(u2, 'token survives restart');
  assert.strictEqual(u2.chips, 50_000 + 180_000);
  assert.strictEqual(u2.atTable, 0);
  assert.strictEqual(u2.cash, START - 200_000);
});

test('開戶金調高：舊帳號補發一次差額', () => {
  const file = tmpFile();
  // 舊版存檔：沒有 startGrant 欄位，當初拿到 1,000,000
  const old = {
    id: 'u_old', username: '老玩家', salt: 'x', pass: 'y', cash: 1_200_000, chips: 50_000,
    atTable: 0, loans: [], txs: [], stats: {}, tokens: [],
  };
  fs.writeFileSync(file, JSON.stringify({ version: 1, users: [old] }));
  const s = new Store(file);
  const u = s.get('u_old');
  assert.strictEqual(u.cash, 1_200_000 + START - 1_000_000);
  assert.strictEqual(u.startGrant, START);
  assert.strictEqual(u.txs[0].type, 'bonus');
  assert.strictEqual(u.chips, 50_000);
  s.saveNow();
  // 再重啟一次：不會重複補發
  const s2 = new Store(file);
  assert.strictEqual(s2.get('u_old').cash, 1_200_000 + START - 1_000_000);
  // 新帳號直接拿到新的開戶金，也不會被補發
  const { user } = s2.register('新玩家', 'pass1');
  s2.saveNow();
  const s3 = new Store(file);
  assert.strictEqual(s3.get(user.id).cash, START);
});

test('排行榜附上勝場數（算勝率用）', () => {
  const s = new Store(tmpFile());
  const { user } = s.register('勝率王', 'pass1');
  s.register('新手', 'pass1');
  s.recordHoldem(user.id, 3000, 5000); // 贏到底池
  s.recordHoldem(user.id, -1000, 0);
  s.recordHoldem(user.id, -1000, 0);
  s.recordHoldem(user.id, 200, 1200); // 平分也算贏
  s.recordBigTwo(user.id, 6000, true);
  s.recordBigTwo(user.id, -3000, false);
  const rows = s.leaderboard();
  const me = rows.find((r) => r.username === '勝率王');
  assert.deepStrictEqual([me.holdemWins, me.hands, me.bigtwoWins, me.games], [2, 4, 1, 2]);
  const fresh = rows.find((r) => r.username === '新手');
  assert.deepStrictEqual([fresh.holdemWins, fresh.hands, fresh.bigtwoWins, fresh.games], [0, 0, 0, 0]);
});
