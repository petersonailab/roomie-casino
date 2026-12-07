'use strict';
// 帳號、錢包、籌碼兌換、銀行貸款與存檔。
const crypto = require('crypto');
const EventEmitter = require('events');
const config = require('./config');
const { createBackend } = require('./storage');

const HOUR = 3600_000;

function int(n) {
  n = Number(n);
  return Number.isFinite(n) ? Math.floor(n) : NaN;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stackSig = (stacks) => JSON.stringify([...stacks.entries()].sort());

// 兌換碼比對時統一格式：全形轉半形、去掉空白與連字號、英文轉大寫（輸入時怎麼打都可以）
function normCode(s) {
  return String(s || '').normalize('NFKC').replace(/[\s\-_]/g, '').toUpperCase();
}
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 去掉容易看錯的 0、O、1、I、L

class Store extends EventEmitter {
  // opts：存檔路徑字串，或 { file, databaseUrl }
  constructor(opts = config.DATA_FILE) {
    super();
    const o = typeof opts === 'string' ? { file: opts } : opts;
    this.backend = createBackend({ file: o.file || config.DATA_FILE, databaseUrl: o.databaseUrl });
    this.users = new Map(); // id -> user
    this.byName = new Map(); // lowercase username -> id
    this.tokens = new Map(); // token -> id
    this.codes = new Map(); // 兌換碼（比對用的 key）-> 兌換碼資料
    this.tableStackProvider = () => new Map();
    this.saveTimer = null;
    this.loaded = false;
    this.dirty = false;
    this.lastStackSig = '[]';
    this.queued = null;
    this.saving = null;
    if (this.backend.sync) {
      this.loadData(this.backend.loadSync());
      this.ready = Promise.resolve();
    } else {
      this.ready = this.loadAsync();
    }
  }

  // ---------- 存檔 ----------
  async loadAsync() {
    let lastErr;
    for (let i = 1; i <= 5; i++) {
      try {
        this.loadData(await this.backend.load());
        return;
      } catch (e) {
        lastErr = e;
        console.error(`[資料庫] 讀取失敗（第 ${i} 次）：${e.message}`);
        if (i < 5) await sleep(2000 * i);
      }
    }
    throw lastErr;
  }

  loadData(raw) {
    let changed = false;
    for (const u of (raw && raw.users) || []) {
      u.loans = u.loans || [];
      u.txs = u.txs || [];
      u.stats = Object.assign(this.blankStats(), u.stats || {});
      // 伺服器重啟時，把桌上籌碼退回玩家的籌碼帳戶
      if (u.atTable > 0) {
        u.chips += u.atTable;
        this.addTx(u, 'refund', u.atTable, '伺服器重啟，桌上籌碼退回');
        changed = true;
      }
      u.atTable = 0;
      // 初始資金調高時補發差額（舊帳號沒有 startGrant 欄位，當初拿到的是 1,000,000）
      const granted = u.startGrant ?? 1_000_000;
      if (granted < config.STARTING_CASH) {
        const diff = config.STARTING_CASH - granted;
        u.cash += diff;
        u.startGrant = config.STARTING_CASH;
        this.addTx(u, 'bonus', diff, `開戶金調高為 ${config.STARTING_CASH.toLocaleString()}，補發差額`);
        changed = true;
      }
      this.users.set(u.id, u);
      this.byName.set(u.username.toLowerCase(), u.id);
      for (const t of u.tokens || []) this.tokens.set(t, u.id);
    }
    for (const c of (raw && raw.codes) || []) {
      c.redeemed = c.redeemed || [];
      this.codes.set(c.key, c);
    }
    this.loaded = true;
    if (changed) this.markDirty();
  }

  markDirty() {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; this.saveNow(); }, this.backend.sync ? 1000 : 2000);
  }

  // 定期檢查：有變動（含桌上籌碼）才存
  periodicSave() {
    if (this.dirty || stackSig(this.tableStackProvider()) !== this.lastStackSig) this.saveNow();
  }

  saveNow() {
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    if (!this.loaded) return Promise.resolve(); // 還沒讀取成功前絕不覆寫存檔
    const stacks = this.tableStackProvider();
    for (const u of this.users.values()) u.atTable = stacks.get(u.id) || 0;
    this.lastStackSig = stackSig(stacks);
    this.dirty = false;
    const json = JSON.stringify({ version: 1, savedAt: Date.now(), users: [...this.users.values()], codes: [...this.codes.values()] });
    if (this.backend.sync) {
      this.backend.save(json);
      return Promise.resolve();
    }
    this.queued = json;
    if (!this.saving) this.saving = this.drain();
    return this.saving;
  }

  // 非同步後端：一次只寫一筆，期間的新資料只保留最新的一份
  async drain() {
    try {
      while (this.queued) {
        const next = this.queued;
        this.queued = null;
        try {
          await this.backend.save(next);
        } catch (e) {
          console.error('[資料庫] 存檔失敗，稍後重試：', e.message);
          this.dirty = true;
        }
      }
    } finally {
      this.saving = null;
    }
  }

  async flush() {
    await this.saveNow();
    if (this.saving) await this.saving;
  }

  async close() {
    await this.flush();
    await this.backend.close();
  }

  // ---------- 帳號 ----------
  blankStats() {
    return {
      holdemHands: 0, holdemWins: 0, holdemNet: 0, holdemBiggestPot: 0,
      bigtwoGames: 0, bigtwoWins: 0, bigtwoNet: 0,
      mahjongGames: 0, mahjongWins: 0, mahjongNet: 0,
    };
  }

  hash(password, salt) {
    return crypto.scryptSync(String(password), salt, 32).toString('hex');
  }

  issueToken(u) {
    const token = crypto.randomBytes(24).toString('hex');
    u.tokens = [token, ...(u.tokens || [])].slice(0, 10);
    this.tokens.clear();
    for (const x of this.users.values()) for (const t of x.tokens || []) this.tokens.set(t, x.id);
    this.markDirty();
    return token;
  }

  register(username, password) {
    username = String(username || '').trim();
    if (!/^[\p{L}\p{N}_\-. ]{1,16}$/u.test(username)) throw new Error('名稱需為 1~16 個字（中英文、數字、底線）');
    if (String(password || '').length < 4) throw new Error('密碼至少 4 個字元');
    if (this.byName.has(username.toLowerCase())) throw new Error('這個名稱已經有人用了');
    const salt = crypto.randomBytes(16).toString('hex');
    const u = {
      id: 'u_' + crypto.randomBytes(6).toString('hex'),
      username,
      salt,
      pass: this.hash(password, salt),
      cash: config.STARTING_CASH,
      startGrant: config.STARTING_CASH,
      chips: 0,
      atTable: 0,
      loans: [],
      txs: [],
      stats: this.blankStats(),
      createdAt: Date.now(),
      tokens: [],
    };
    this.addTx(u, 'init', config.STARTING_CASH, '開戶贈送初始資金');
    this.users.set(u.id, u);
    this.byName.set(username.toLowerCase(), u.id);
    return { user: u, token: this.issueToken(u) };
  }

  login(username, password) {
    const id = this.byName.get(String(username || '').trim().toLowerCase());
    const u = id && this.users.get(id);
    if (!u || this.hash(password, u.salt) !== u.pass) throw new Error('帳號或密碼錯誤');
    return { user: u, token: this.issueToken(u) };
  }

  byToken(token) {
    const id = this.tokens.get(String(token || ''));
    return id ? this.users.get(id) : null;
  }

  logout(token) {
    const id = this.tokens.get(token);
    if (!id) return;
    const u = this.users.get(id);
    u.tokens = (u.tokens || []).filter((t) => t !== token);
    this.tokens.delete(token);
    this.markDirty();
  }

  get(id) {
    return this.users.get(id);
  }

  addTx(u, type, amount, note) {
    u.txs = u.txs || [];
    u.txs.unshift({ t: Date.now(), type, amount: Math.round(amount), note });
    if (u.txs.length > 100) u.txs.length = 100;
  }

  // ---------- 籌碼兌換 ----------
  exchange(userId, dir, amount) {
    const u = this.get(userId);
    amount = int(amount);
    if (!(amount > 0)) throw new Error('請輸入正確的金額');
    if (dir === 'buy') {
      if (this.hasOverdue(u)) throw new Error('你有逾期貸款，請先還款才能兌換籌碼');
      if (u.cash < amount) throw new Error('現金不足');
      u.cash -= amount;
      u.chips += amount * config.CHIP_RATE;
      this.addTx(u, 'buy', amount, `現金兌換籌碼 ${amount.toLocaleString()}`);
    } else if (dir === 'sell') {
      if (u.chips < amount) throw new Error('籌碼不足');
      u.chips -= amount;
      u.cash += Math.floor(amount / config.CHIP_RATE);
      this.addTx(u, 'sell', amount, `籌碼兌回現金 ${amount.toLocaleString()}`);
    } else throw new Error('未知的操作');
    this.changed(u);
  }

  // 入座：從籌碼帳戶拿出籌碼
  takeChips(userId, amount) {
    const u = this.get(userId);
    amount = int(amount);
    if (!(amount > 0)) throw new Error('請輸入正確的金額');
    if (this.hasOverdue(u)) throw new Error('你有逾期貸款，銀行已凍結入座資格，請先還款');
    if (u.chips < amount) throw new Error(`籌碼不足（持有 ${u.chips.toLocaleString()}），請先到銀行兌換`);
    u.chips -= amount;
    this.changed(u);
  }

  // 離座：籌碼退回籌碼帳戶
  returnChips(userId, amount, note) {
    const u = this.get(userId);
    if (!u || !(amount > 0)) return;
    u.chips += Math.floor(amount);
    if (note) this.addTx(u, 'cashout', amount, note);
    this.changed(u);
  }

  logTable(userId, type, amount, note) {
    const u = this.get(userId);
    if (!u) return;
    this.addTx(u, type, amount, note);
    this.changed(u);
  }

  // ---------- 銀行 ----------
  accrue(loan, now = Date.now()) {
    if (loan.balance <= 0 || now <= loan.accruedAt) return;
    let t = loan.accruedAt;
    if (t < loan.dueAt) {
      const end = Math.min(now, loan.dueAt);
      loan.balance *= Math.pow(1 + loan.ratePerHour, (end - t) / HOUR);
      t = end;
    }
    if (now > t) {
      const penalty = loan.ratePerHour * config.BANK.PENALTY_MULTIPLIER;
      loan.balance *= Math.pow(1 + penalty, (now - t) / HOUR);
    }
    loan.accruedAt = now;
  }

  owed(loan) {
    this.accrue(loan);
    return Math.ceil(loan.balance - 1e-9);
  }

  activeLoans(u) {
    return u.loans.filter((l) => l.balance > 0);
  }

  totalDebt(u) {
    return this.activeLoans(u).reduce((s, l) => s + this.owed(l), 0);
  }

  hasOverdue(u) {
    const now = Date.now();
    return this.activeLoans(u).some((l) => now > l.dueAt);
  }

  borrow(userId, planId, amount) {
    const u = this.get(userId);
    const plan = config.BANK.PLANS.find((p) => p.id === planId);
    amount = int(amount);
    if (!plan) throw new Error('沒有這個貸款方案');
    if (!(amount >= config.BANK.MIN_LOAN)) throw new Error(`最低借款金額為 ${config.BANK.MIN_LOAN.toLocaleString()}`);
    if (this.hasOverdue(u)) throw new Error('你有逾期貸款，銀行拒絕再借款');
    const debt = this.totalDebt(u);
    if (debt + amount > config.BANK.CREDIT_LIMIT) {
      throw new Error(`超過信用額度，最多還能借 ${Math.max(0, config.BANK.CREDIT_LIMIT - debt).toLocaleString()}`);
    }
    const now = Date.now();
    const loan = {
      id: 'L' + crypto.randomBytes(4).toString('hex'),
      planId: plan.id,
      planName: plan.name,
      principal: amount,
      balance: amount,
      ratePerHour: plan.ratePerHour,
      createdAt: now,
      accruedAt: now,
      dueAt: now + plan.hours * HOUR,
      repaid: 0,
    };
    u.loans.push(loan);
    u.cash += amount;
    this.addTx(u, 'loan', amount, `向銀行借款（${plan.name}）`);
    this.changed(u);
    return loan;
  }

  repay(userId, loanId, amount) {
    const u = this.get(userId);
    const loan = u.loans.find((l) => l.id === loanId && l.balance > 0);
    if (!loan) throw new Error('找不到這筆貸款');
    const owed = this.owed(loan);
    amount = amount === 'all' ? owed : int(amount);
    if (!(amount > 0)) throw new Error('請輸入正確的金額');
    amount = Math.min(amount, owed);
    if (u.cash < amount) throw new Error(`現金不足（需要 ${amount.toLocaleString()}），可先把籌碼兌回現金`);
    u.cash -= amount;
    this.applyPayment(loan, amount, owed);
    this.addTx(u, 'repay', amount, loan.balance > 0 ? '償還部分貸款' : '貸款已全部還清 🎉');
    this.cleanupLoans(u);
    this.changed(u);
  }

  applyPayment(loan, amount, owed) {
    loan.repaid += amount;
    if (amount >= owed) {
      loan.balance = 0;
      loan.closedAt = Date.now();
    } else loan.balance -= amount;
  }

  cleanupLoans(u) {
    // 只保留未還清的貸款與最近 5 筆已結清的紀錄
    const closed = u.loans.filter((l) => l.balance <= 0).slice(-5);
    u.loans = [...u.loans.filter((l) => l.balance > 0), ...closed];
  }

  // 逾期催收：從現金、再從籌碼帳戶自動扣款
  collectOverdue() {
    const now = Date.now();
    for (const u of this.users.values()) {
      const overdue = this.activeLoans(u).filter((l) => now > l.dueAt);
      if (!overdue.length) continue;
      let seized = 0;
      for (const loan of overdue) {
        const owed = this.owed(loan);
        let pay = Math.min(owed, u.cash);
        u.cash -= pay;
        const fromChips = Math.min(owed - pay, u.chips);
        u.chips -= fromChips;
        pay += fromChips;
        if (pay > 0) {
          this.applyPayment(loan, pay, owed);
          seized += pay;
        }
      }
      if (seized > 0) {
        this.addTx(u, 'seize', seized, '貸款逾期，銀行強制扣款');
        this.cleanupLoans(u);
        this.changed(u);
        this.emit('notice', u.id, `⚠️ 你的貸款已逾期，銀行強制扣款 ${seized.toLocaleString()}`);
      }
    }
  }

  // ---------- 兌換碼 ----------
  // 管理員產生兌換碼：每個碼送多少現金、產生幾個、每個碼可以被兌換幾次（0 = 不限）、幾小時後過期（0 = 永久）
  createCodes(opts, createdBy) {
    const C = config.CODES;
    const amount = int(opts.amount);
    const count = opts.count === undefined || opts.count === '' ? 1 : int(opts.count);
    const maxUses = opts.maxUses === undefined || opts.maxUses === '' ? 1 : int(opts.maxUses);
    const hours = Number(opts.expiresInHours) || 0;
    const note = String(opts.note || '').trim().slice(0, 30);
    const custom = String(opts.custom || '').trim().slice(0, 30);
    if (!(amount >= 1 && amount <= C.MAX_AMOUNT)) throw new Error(`金額要在 1 ~ ${C.MAX_AMOUNT.toLocaleString()} 之間`);
    if (!(count >= 1 && count <= C.MAX_BATCH)) throw new Error(`一次可以產生 1 ~ ${C.MAX_BATCH} 個`);
    if (!(maxUses >= 0 && maxUses <= C.MAX_USES)) throw new Error(`可兌換次數要在 0 ~ ${C.MAX_USES.toLocaleString()} 之間（0 = 不限）`);
    if (!(hours >= 0 && hours <= 24 * 366)) throw new Error('有效期限不正確');
    if (custom && count !== 1) throw new Error('自訂兌換碼一次只能產生 1 個');
    const now = Date.now();
    const make = (key, code) => {
      const c = {
        key, code, amount, maxUses, uses: 0, redeemed: [],
        expiresAt: hours > 0 ? now + hours * HOUR : null,
        note, createdAt: now, createdBy, disabled: false,
      };
      this.codes.set(key, c);
      return c;
    };
    const out = [];
    if (custom) {
      const key = normCode(custom);
      if (!/^[\p{L}\p{N}]{3,20}$/u.test(key)) throw new Error('自訂兌換碼要 3 ~ 20 個字（中英文、數字）');
      if (this.codes.has(key)) throw new Error('這個兌換碼已經存在');
      out.push(make(key, custom));
    } else {
      for (let i = 0; i < count; i++) {
        let key;
        do {
          key = '';
          for (let k = 0; k < 8; k++) key += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
        } while (this.codes.has(key));
        out.push(make(key, `${key.slice(0, 4)}-${key.slice(4)}`));
      }
    }
    this.markDirty();
    return out;
  }

  codeStatus(c, now = Date.now()) {
    if (c.disabled) return 'disabled';
    if (c.expiresAt && now > c.expiresAt) return 'expired';
    if (c.maxUses > 0 && c.uses >= c.maxUses) return 'used';
    return 'active';
  }

  // 玩家兌換：現金直接入帳；同一個碼每個帳號只能兌換一次
  redeemCode(userId, input) {
    const u = this.get(userId);
    const key = normCode(input);
    if (!key) throw new Error('請輸入兌換碼');
    const c = this.codes.get(key);
    if (!c) throw new Error('兌換碼不存在，請確認有沒有打錯');
    if (c.redeemed.some((r) => r.userId === u.id)) throw new Error('你已經兌換過這個兌換碼了');
    const status = this.codeStatus(c);
    if (status === 'disabled') throw new Error('這個兌換碼已經停用');
    if (status === 'expired') throw new Error('這個兌換碼已經過期');
    if (status === 'used') throw new Error('這個兌換碼已經被兌換完了');
    c.uses++;
    c.redeemed.push({ userId: u.id, t: Date.now() });
    u.cash += c.amount;
    this.addTx(u, 'redeem', c.amount, `兌換碼 ${c.code}${c.note ? `（${c.note}）` : ''}`);
    this.changed(u);
    return { amount: c.amount, code: c.code, note: c.note };
  }

  listCodes() {
    const now = Date.now();
    const name = (id) => (this.get(id) ? this.get(id).username : '（已刪除的帳號）');
    return [...this.codes.values()].sort((a, b) => b.createdAt - a.createdAt).map((c) => ({
      key: c.key,
      code: c.code,
      amount: c.amount,
      maxUses: c.maxUses,
      uses: c.uses,
      expiresAt: c.expiresAt,
      note: c.note,
      createdAt: c.createdAt,
      createdBy: c.createdBy ? name(c.createdBy) : '',
      status: this.codeStatus(c, now),
      redeemed: c.redeemed.slice(-50).map((r) => ({ name: name(r.userId), t: r.t })),
    }));
  }

  setCodeDisabled(key, disabled) {
    const c = this.codes.get(normCode(key));
    if (!c) throw new Error('找不到這個兌換碼');
    c.disabled = !!disabled;
    this.markDirty();
  }

  deleteCode(key) {
    if (!this.codes.delete(normCode(key))) throw new Error('找不到這個兌換碼');
    this.markDirty();
  }

  // 清掉已經用完、過期的兌換碼（停用的保留，可以再啟用）
  purgeCodes() {
    const now = Date.now();
    let n = 0;
    for (const [key, c] of this.codes) {
      const s = this.codeStatus(c, now);
      if (s === 'used' || s === 'expired') { this.codes.delete(key); n++; }
    }
    if (n) this.markDirty();
    return n;
  }

  // ---------- 統計 ----------
  recordHoldem(userId, delta, wonPot) {
    const u = this.get(userId);
    if (!u) return;
    u.stats.holdemHands++;
    u.stats.holdemNet += delta;
    if (wonPot > 0) {
      u.stats.holdemWins++;
      u.stats.holdemBiggestPot = Math.max(u.stats.holdemBiggestPot, wonPot);
    }
    this.markDirty();
  }

  recordBigTwo(userId, delta, won) {
    const u = this.get(userId);
    if (!u) return;
    u.stats.bigtwoGames++;
    u.stats.bigtwoNet += delta;
    if (won) u.stats.bigtwoWins++;
    this.markDirty();
  }

  recordMahjong(userId, delta, won) {
    const u = this.get(userId);
    if (!u) return;
    u.stats.mahjongGames++;
    u.stats.mahjongNet += delta;
    if (won) u.stats.mahjongWins++;
    this.markDirty();
  }

  // ---------- 對外資料 ----------
  changed(u) {
    this.markDirty();
    this.emit('user', u.id);
  }

  summary(userId) {
    const u = this.get(userId);
    const stacks = this.tableStackProvider();
    const atTable = stacks.get(u.id) || 0;
    const now = Date.now();
    const loans = u.loans.map((l) => ({
      id: l.id,
      planName: l.planName,
      principal: l.principal,
      owed: l.balance > 0 ? this.owed(l) : 0,
      balance: l.balance,
      ratePerHour: l.ratePerHour,
      penaltyRate: l.ratePerHour * config.BANK.PENALTY_MULTIPLIER,
      createdAt: l.createdAt,
      dueAt: l.dueAt,
      accruedAt: l.accruedAt,
      repaid: l.repaid,
      closed: l.balance <= 0,
      overdue: l.balance > 0 && now > l.dueAt,
    }));
    const debt = loans.reduce((s, l) => s + l.owed, 0);
    return {
      id: u.id,
      username: u.username,
      cash: u.cash,
      chips: u.chips,
      atTable,
      debt,
      netWorth: u.cash + u.chips + atTable - debt,
      creditLimit: config.BANK.CREDIT_LIMIT,
      creditAvailable: Math.max(0, config.BANK.CREDIT_LIMIT - debt),
      overdue: loans.some((l) => l.overdue),
      loans,
      txs: u.txs.slice(0, 40),
      stats: u.stats,
      serverNow: Date.now(),
    };
  }

  leaderboard() {
    const stacks = this.tableStackProvider();
    return [...this.users.values()].map((u) => {
      const atTable = stacks.get(u.id) || 0;
      const debt = this.totalDebt(u);
      return {
        username: u.username,
        netWorth: u.cash + u.chips + atTable - debt,
        debt,
        holdemNet: u.stats.holdemNet,
        bigtwoNet: u.stats.bigtwoNet,
        hands: u.stats.holdemHands,
        games: u.stats.bigtwoGames,
        holdemWins: u.stats.holdemWins, // 贏得底池（含平分）的手數
        bigtwoWins: u.stats.bigtwoWins, // 第一個出完的局數
        mahjongNet: u.stats.mahjongNet,
        mahjongGames: u.stats.mahjongGames,
        mahjongWins: u.stats.mahjongWins, // 胡牌的局數
      };
    }).sort((a, b) => b.netWorth - a.netWorth);
  }
}

module.exports = { Store, normCode };
