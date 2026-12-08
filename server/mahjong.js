'use strict';
// 台灣十六張麻將桌：4 人、底／台計分、吃碰槓胡、補花、搶槓、莊家連莊、流局。
// 座位 0→1→2→3 是出牌順序（下家 = 座位 +1）。
const crypto = require('crypto');
const { BaseTable, fmt, clampInt } = require('./base-table');
const { shuffle } = require('./cards');
const R = require('../shared/mahjong-rules');
const bots = require('./bots');

const RESERVE = 16; // 牌牆最後 16 張（8 墩）不摸，摸到這裡就流局
const START_DELAY_MS = 1500;
const BOT_NAMES = bots.BOT_NAMES;
const VERB = { chow: '吃', pung: '碰', kong: '槓' };

const tn = (t) => R.nameOf(t);
// 30 萬、10 萬這種整數萬就寫「萬」
function wan(n) {
  return n >= 10_000 && n % 10_000 === 0 ? `${(n / 10_000).toLocaleString('en-US')}萬` : fmt(n);
}

class MahjongTable extends BaseTable {
  static normalize(s = {}) {
    const base = clampInt(s.base, 1, 1e10, 300_000);
    const perTai = clampInt(s.perTai, 1, 1e10, 100_000);
    const minBuyIn = clampInt(s.minBuyIn, base * 2, 1e13, base * 5);
    const maxBuyIn = clampInt(s.maxBuyIn, minBuyIn, 1e13, Math.max(minBuyIn, base * 100));
    return {
      base, perTai, minBuyIn, maxBuyIn,
      maxSeats: 4,
      actionTime: clampInt(s.actionTime, 8, 120, 20),
      bots: s.bots !== false && s.bots !== 'false', // 缺人時可以加入電腦補位
    };
  }

  constructor(opts) {
    const settings = MahjongTable.normalize(opts.settings);
    super({ ...opts, type: 'mahjong', maxSeats: 4 });
    this.settings = settings;
    this.game = null;
    this.results = null;
    this.gameNo = 0;
    this.dealer = -1; // 莊家座位（第一局擲骰決定）
    this.streak = 0; // 連莊次數
    this.windIdx = 0; // 圈風：0 東、1 南、2 西、3 北
    this.dealerMoves = 0; // 換莊次數，每 4 次換一圈
    this.turnTimer = null;
    this.claimTimer = null;
    this.startTimer = null;
    this.startAt = 0;
  }

  minToPlay() {
    return this.settings.base * 2;
  }

  claimMs() {
    return Math.min(this.settings.actionTime, 12) * 1000;
  }

  // ---------------- 座位 ----------------
  sit(user, seat, buyIn, bot = false) {
    seat = this.checkSeat(seat, user.id);
    buyIn = Math.floor(Number(buyIn));
    const { minBuyIn, maxBuyIn } = this.settings;
    if (!(buyIn >= minBuyIn && buyIn <= maxBuyIn)) throw new Error(`買入金額需介於 ${fmt(minBuyIn)} ~ ${fmt(maxBuyIn)}`);
    if (!bot) {
      this.store.takeChips(user.id, buyIn);
      this.store.logTable(user.id, 'buyin', buyIn, `入座「${this.name}」買入`);
    }
    this.seats[seat] = {
      userId: user.id, name: user.username, stack: buyIn, bot, ready: false,
      inGame: false, hand: [], melds: [], flowers: [], discards: [],
      timeouts: 0, auto: false, leaveAfterGame: false, startStack: 0, lastAction: null,
    };
    this.addLog(`${user.username} 入座 #${seat + 1}${bot ? '（電腦）' : `，買入 ${fmt(buyIn)}`}`);
    this.emit();
  }

  // 電腦玩家：練習房用練習籌碼；一般房間缺人時補位，籌碼由賭場出
  addBot(seat, name) {
    if (this.game) throw new Error('牌局進行中，等這局結束再加');
    if (!this.practice && !this.settings.bots) throw new Error('這桌沒有開放電腦補位');
    seat = Number(seat);
    if (!Number.isInteger(seat) || seat < 0 || seat > 3 || this.seats[seat]) throw new Error('這個座位已經有人了');
    if (!name) {
      const used = new Set(this.seats.filter(Boolean).map((p) => p.name.replace(/^🤖/, '')));
      const pool = BOT_NAMES.filter((n) => !used.has(n));
      name = pool[crypto.randomInt(pool.length)] || '電腦';
      if (!this.practice) name = `🤖${name}`;
    }
    this.sit({ id: this.botId(seat), username: name }, seat, this.settings.maxBuyIn, true);
    this.seats[seat].ready = true;
    this.checkStart();
    this.emit();
  }

  removeBot(seat) {
    seat = Number(seat);
    const p = this.seats[seat];
    if (!p || !p.bot) throw new Error('這個座位不是電腦');
    if (this.game) throw new Error('牌局進行中，等這局結束再請電腦離開');
    this.removeSeat(seat);
    this.checkStart();
    this.emit();
  }

  wake() {
    this.checkStart();
  }

  stand(userId) {
    const i = this.seatOf(userId);
    if (i < 0) return;
    const p = this.seats[i];
    if (this.game && p.inGame) {
      p.leaveAfterGame = true;
      p.auto = true;
      this.addLog(`${p.name} 將在本局結束後離座（託管中）`);
      this.kickAuto(i);
      this.emit();
      return;
    }
    this.removeSeat(i);
    this.checkStart();
    this.emit();
  }

  removeSeat(i) {
    const p = this.seats[i];
    if (!p) return;
    this.seats[i] = null;
    if (p.bot) {
      this.addLog(`${p.name} 離開了`);
    } else {
      this.store.returnChips(p.userId, p.stack, `離開「${this.name}」，籌碼 ${fmt(p.stack)} 退回`);
      this.addLog(`${p.name} 離座，帶走 ${fmt(p.stack)}`);
      this.dropLonelyBots();
    }
  }

  // 一般房間：真人都走了，補位的電腦也跟著離開（籌碼是賭場的，直接收回）
  dropLonelyBots() {
    if (this.game || this.practice || this.seats.some((x) => x && !x.bot)) return;
    this.seats.forEach((x, k) => {
      if (x && x.bot) {
        this.seats[k] = null;
        this.addLog(`${x.name} 離開了`);
      }
    });
  }

  topUp(userId, amount) {
    const p = this.playerOf(userId);
    if (!p) throw new Error('你沒有坐在這桌');
    if (this.game && p.inGame) throw new Error('牌局進行中，結束後再補充籌碼');
    amount = Math.floor(Number(amount));
    if (!(amount > 0)) throw new Error('請輸入正確的金額');
    if (p.stack + amount > this.settings.maxBuyIn) {
      throw new Error(`桌上籌碼最多 ${fmt(this.settings.maxBuyIn)}，最多還能補 ${fmt(Math.max(0, this.settings.maxBuyIn - p.stack))}`);
    }
    this.store.takeChips(userId, amount);
    this.store.logTable(userId, 'buyin', amount, `「${this.name}」補充籌碼`);
    p.stack += amount;
    this.addLog(`${p.name} 補充籌碼 ${fmt(amount)}`);
    this.checkStart();
    this.emit();
  }

  setReady(userId, value) {
    const p = this.playerOf(userId);
    if (!p) throw new Error('你沒有坐在這桌');
    if (this.game) throw new Error('牌局進行中');
    if (value && p.stack < this.minToPlay()) throw new Error(`桌上籌碼至少要 ${fmt(this.minToPlay())} 才能開局，請補充籌碼`);
    p.ready = !!value;
    this.checkStart();
    this.emit();
  }

  setAuto(userId, value) {
    const i = this.seatOf(userId);
    if (i < 0) throw new Error('你沒有坐在這桌');
    const p = this.seats[i];
    p.auto = !!value;
    p.timeouts = 0;
    this.addLog(value ? `${p.name} 開啟託管` : `${p.name} 取消託管`);
    this.kickAuto(i);
    this.emit();
  }

  // 託管狀態改變：輪到他的話重新計時；託管中又有吃碰胡的選擇，馬上交給電腦處理
  kickAuto(i) {
    const g = this.game;
    if (!g) return;
    if (g.phase === 'turn' && g.turn === i) this.scheduleTurn();
    if (this.seats[i].auto && g.phase === 'claim' && g.claim.options.has(i) && !g.claim.responses.has(i)) {
      const id = g.claim.id;
      this.later(() => this.botClaim(i, id), 600);
    }
  }

  busy() {
    return !!this.game;
  }

  // ---------------- 開局 ----------------
  checkStart() {
    if (this.game || this.destroyed) return;
    this.cancel(this.startTimer);
    this.startTimer = null;
    this.startAt = 0;
    const seated = this.seats.filter(Boolean);
    if (seated.length < 4) return;
    if (!seated.every((p) => p.ready && p.stack >= this.minToPlay())) return;
    if (!seated.some((p) => !p.bot)) return; // 至少要有一位真人
    if (this.practice && this.shouldPause()) return;
    this.startAt = Date.now() + START_DELAY_MS;
    this.startTimer = this.later(() => {
      this.startTimer = null;
      this.startAt = 0;
      this.startGame();
    }, START_DELAY_MS);
  }

  startGame() {
    if (this.game) return;
    if (this.seats.some((p) => !p || !p.ready || p.stack < this.minToPlay())) { this.emit(); return; }
    this.gameNo++;
    if (this.dealer < 0) {
      this.dealer = crypto.randomInt(4); // 第一局擲骰決定莊家
      this.streak = 0;
    }
    const dealer = this.dealer;
    const order = [0, 1, 2, 3].map((k) => (dealer + k) % 4);
    const winds = {};
    order.forEach((s, k) => { winds[s] = R.WINDS[k]; });
    const wall = shuffle(R.fullSet());
    for (const s of order) {
      const p = this.seats[s];
      Object.assign(p, {
        hand: wall.splice(0, 16), melds: [], flowers: [], discards: [],
        inGame: true, lastAction: null, startStack: p.stack, timeouts: 0, ready: false,
      });
    }
    this.results = null;
    this.game = {
      id: this.gameNo, dealer, streak: this.streak, roundWind: R.WINDS[this.windIdx], winds, wall,
      phase: 'turn', turn: dealer, turnSeq: 0, drawn: null, kongDraw: false,
      lastDiscard: null, claim: null, claimSeq: 0, deadline: 0,
      discards: 0, calls: 0, turns: {},
    };
    this.addLog(`━━ 第 ${this.gameNo} 局 ━━ ${R.HONOR_NAMES[this.game.roundWind]}風圈，莊家 ${this.seats[dealer].name}${this.streak ? `（連 ${this.streak} 拉 ${this.streak}）` : ''}`, 'hand');
    for (const s of order) this.replaceFlowers(s);
    // 莊家摸第 17 張開始
    if (!this.drawTile(dealer)) return this.drawGame();
    this.beginTurn(dealer);
    this.emit();
  }

  // 開局補花：手上的花亮出來，從牌尾補
  replaceFlowers(s) {
    const g = this.game;
    const p = this.seats[s];
    const got = [];
    for (;;) {
      const flowers = p.hand.filter(R.isFlower);
      if (!flowers.length) break;
      for (const f of flowers) {
        p.hand.splice(p.hand.indexOf(f), 1);
        p.flowers.push(f);
        got.push(f);
        p.hand.push(g.wall.pop());
      }
    }
    p.hand = R.sortTiles(p.hand);
    if (got.length) this.addLog(`${p.name} 補花：${got.map(tn).join(' ')}`);
  }

  // 摸牌（fromBack = 槓或補花從牌尾補）；摸到花自動補；沒得摸回傳 null
  drawTile(s, fromBack = false) {
    const g = this.game;
    const p = this.seats[s];
    if (!fromBack && g.wall.length <= RESERVE) return null;
    if (!g.wall.length) return null;
    let t = fromBack ? g.wall.pop() : g.wall.shift();
    const flowers = [];
    while (R.isFlower(t)) {
      p.flowers.push(t);
      flowers.push(t);
      if (!g.wall.length) return null;
      t = g.wall.pop();
    }
    if (flowers.length) this.addLog(`${p.name} 補花：${flowers.map(tn).join(' ')}`);
    p.hand = R.sortTiles([...p.hand, t]);
    g.drawn = t;
    g.lastTile = g.wall.length <= RESERVE; // 海底：摸完這張就沒牌了
    return t;
  }

  beginTurn(s) {
    const g = this.game;
    g.phase = 'turn';
    g.turn = s;
    g.turns[s] = (g.turns[s] || 0) + 1;
    g.turnSeq++;
    this.seats[s].lastAction = null;
    this.scheduleTurn();
  }

  scheduleTurn() {
    const g = this.game;
    this.cancel(this.turnTimer);
    const s = g.turn;
    const p = this.seats[s];
    const seq = g.turnSeq;
    const ms = this.settings.actionTime * 1000;
    g.deadline = Date.now() + ms;
    if (p.bot) {
      const think = 500 + Math.random() * 900;
      g.deadline = Date.now() + think;
      this.turnTimer = this.later(() => this.botTurn(s, seq), think);
    } else if (p.auto) {
      this.turnTimer = this.later(() => this.botTurn(s, seq), 900);
    } else {
      this.turnTimer = this.later(() => {
        p.timeouts++;
        this.addLog(`${p.name} 超時，自動出牌`);
        if (p.timeouts >= 2 && !p.auto) {
          p.auto = true;
          this.addLog(`${p.name} 連續超時，自動託管`);
        }
        this.botTurn(s, seq);
      }, ms + 300);
    }
  }

  // 輪到自己時可以做的事：自摸、暗槓、加槓
  turnOptions(s) {
    const g = this.game;
    const p = this.seats[s];
    const kongs = [];
    if (g.wall.length > 0) {
      for (const t of new Set(p.hand)) {
        if (R.countOf(p.hand, t) === 4) kongs.push({ tile: t, kind: 'concealed' });
        else if (p.melds.some((m) => m.type === 'pung' && m.tiles[0] === t)) kongs.push({ tile: t, kind: 'add' });
      }
    }
    return { canTsumo: R.isWinning(p.hand, p.melds.length), kongs };
  }

  // 桌上大家都看得到的牌（電腦算進張、判斷安全牌用）
  visibleCounts() {
    const c = new Array(34).fill(0);
    for (const p of this.seats) {
      if (!p) continue;
      for (const t of p.discards) c[R.INDEX[t]]++;
      for (const m of p.melds) if (!m.concealed) for (const t of m.tiles) c[R.INDEX[t]]++;
    }
    return c;
  }

  botTurn(s, seq) {
    const g = this.game;
    if (!g || g.phase !== 'turn' || g.turn !== s || g.turnSeq !== seq) return;
    const p = this.seats[s];
    try {
      const d = bots.mahjongTurn({
        hand: p.hand, melds: p.melds, drawn: g.drawn, options: this.turnOptions(s),
        visible: this.visibleCounts(), level: p.bot ? this.botLevel : 'normal',
      });
      if (d.action === 'tsumo') this.doTsumo(s);
      else if (d.action === 'kong') this.doKong(s, d.tile);
      else this.doDiscard(s, d.tile);
    } catch (e) {
      // 萬一決策出錯：打剛摸的那張
      const tile = g.drawn && p.hand.includes(g.drawn) ? g.drawn : p.hand[p.hand.length - 1];
      this.doDiscard(s, tile);
    }
    this.emit();
  }

  // ---------------- 玩家動作 ----------------
  mySeatInTurn(userId) {
    const g = this.game;
    const s = this.seatOf(userId);
    if (!g || s < 0 || !this.seats[s].inGame) throw new Error('你沒有在這局裡');
    if (g.phase !== 'turn' || g.turn !== s) throw new Error('還沒輪到你');
    this.seats[s].timeouts = 0;
    return s;
  }

  discard(userId, tile) {
    const s = this.mySeatInTurn(userId);
    this.doDiscard(s, String(tile));
    this.emit();
  }

  tsumo(userId) {
    const s = this.mySeatInTurn(userId);
    this.doTsumo(s);
    this.emit();
  }

  kong(userId, tile) {
    const s = this.mySeatInTurn(userId);
    this.doKong(s, String(tile));
    this.emit();
  }

  claim(userId, action, tiles) {
    const g = this.game;
    const q = this.seatOf(userId);
    if (!g || g.phase !== 'claim' || !g.claim.options.has(q)) throw new Error('現在不能吃、碰、胡');
    if (g.claim.responses.has(q)) throw new Error('你已經選好了');
    this.seats[q].timeouts = 0;
    this.respond(q, String(action), Array.isArray(tiles) ? tiles.map(String) : null);
    this.emit();
  }

  doDiscard(s, tile) {
    const g = this.game;
    const p = this.seats[s];
    const i = p.hand.indexOf(tile);
    if (i < 0 || R.isFlower(tile)) throw new Error('你沒有這張牌');
    this.cancel(this.turnTimer);
    p.hand.splice(i, 1);
    p.discards.push(tile);
    g.discards++;
    g.lastDiscard = { seat: s, tile };
    g.drawn = null;
    g.kongDraw = false;
    this.openClaims(s, tile);
  }

  doTsumo(s) {
    const g = this.game;
    const p = this.seats[s];
    if (!R.isWinning(p.hand, p.melds.length)) throw new Error('還不能胡');
    this.settleWin(s, { selfDrawn: true, winTile: g.drawn && p.hand.includes(g.drawn) ? g.drawn : p.hand[p.hand.length - 1] });
  }

  doKong(s, tile) {
    const g = this.game;
    const p = this.seats[s];
    if (!g.wall.length) throw new Error('沒有牌可以補了，不能槓');
    if (R.countOf(p.hand, tile) === 4) {
      this.cancel(this.turnTimer);
      p.hand = R.removeTiles(p.hand, [tile, tile, tile, tile]);
      p.melds.push({ type: 'kong', tiles: [tile, tile, tile, tile], concealed: true });
      p.lastAction = '暗槓';
      g.calls++;
      this.addLog(`${p.name} 暗槓`);
      return this.afterKong(s);
    }
    const meld = p.melds.find((m) => m.type === 'pung' && m.tiles[0] === tile);
    if (!meld || !p.hand.includes(tile)) throw new Error('不能槓這張');
    this.cancel(this.turnTimer);
    // 加槓：別人如果剛好胡這張，可以搶槓
    const options = new Map();
    for (let k = 1; k <= 3; k++) {
      const q = (s + k) % 4;
      const Q = this.seats[q];
      if (R.isWinning(R.sortTiles([...Q.hand, tile]), Q.melds.length)) options.set(q, { win: true });
    }
    if (options.size) return this.startClaim({ kind: 'robkong', from: s, tile, options });
    return this.completeAddKong(s, tile);
  }

  completeAddKong(s, tile) {
    const g = this.game;
    const p = this.seats[s];
    const meld = p.melds.find((m) => m.type === 'pung' && m.tiles[0] === tile);
    p.hand = R.removeTiles(p.hand, [tile]);
    meld.type = 'kong';
    meld.tiles.push(tile);
    p.lastAction = '加槓';
    g.calls++;
    this.addLog(`${p.name} 加槓 ${tn(tile)}`);
    this.afterKong(s);
  }

  afterKong(s) {
    const g = this.game;
    if (!this.drawTile(s, true)) return this.drawGame();
    g.kongDraw = true;
    this.beginTurn(s);
  }

  // ---------------- 吃、碰、槓、胡別人打的牌 ----------------
  openClaims(from, tile) {
    const g = this.game;
    const last = g.wall.length <= RESERVE; // 最後一張打出來：只能胡（河底撈魚）
    const options = new Map();
    for (let k = 1; k <= 3; k++) {
      const q = (from + k) % 4;
      const Q = this.seats[q];
      const o = {};
      if (R.isWinning(R.sortTiles([...Q.hand, tile]), Q.melds.length)) o.win = true;
      if (!last) {
        const n = R.countOf(Q.hand, tile);
        if (n >= 2) o.pung = true;
        if (n >= 3) o.kong = true;
        if (k === 1) {
          const chows = R.chowOptions(Q.hand, tile);
          if (chows.length) o.chows = chows;
        }
      }
      if (o.win || o.pung || o.kong || o.chows) options.set(q, o);
    }
    if (!options.size) return this.advance(from);
    this.startClaim({ kind: 'discard', from, tile, options, last });
  }

  startClaim({ kind, from, tile, options, last = false }) {
    const g = this.game;
    g.phase = 'claim';
    const id = ++g.claimSeq;
    g.claim = { id, kind, from, tile, options, last, responses: new Map() };
    const ms = this.claimMs();
    g.deadline = Date.now() + ms;
    for (const q of options.keys()) {
      const Q = this.seats[q];
      if (Q.bot) this.later(() => this.botClaim(q, id), 400 + Math.random() * 700);
      else if (Q.auto) this.later(() => this.botClaim(q, id), 600);
    }
    this.cancel(this.claimTimer);
    this.claimTimer = this.later(() => this.claimTimeout(id), ms + 300);
  }

  botClaim(q, id) {
    const g = this.game;
    if (!g || g.phase !== 'claim' || g.claim.id !== id || g.claim.responses.has(q)) return;
    const c = g.claim;
    const Q = this.seats[q];
    let d;
    try {
      d = bots.mahjongClaim({
        hand: Q.hand, melds: Q.melds, tile: c.tile, options: c.options.get(q),
        visible: this.visibleCounts(), level: Q.bot ? this.botLevel : 'normal',
      });
    } catch (e) {
      d = { action: c.options.get(q).win ? 'win' : 'pass' };
    }
    this.respond(q, d.action, d.tiles || null);
    this.emit();
  }

  // 時間到：還沒回覆的人能胡就幫他胡，不然就過
  claimTimeout(id) {
    const g = this.game;
    if (!g || g.phase !== 'claim' || g.claim.id !== id) return;
    const c = g.claim;
    for (const [q, o] of c.options) {
      if (c.responses.has(q)) continue;
      const Q = this.seats[q];
      if (!Q.bot && !Q.auto) {
        Q.timeouts++;
        if (Q.timeouts >= 2) {
          Q.auto = true;
          this.addLog(`${Q.name} 連續超時，自動託管`);
        }
      }
      c.responses.set(q, { action: o.win ? 'win' : 'pass' });
    }
    this.resolveClaims();
    this.emit();
  }

  respond(q, action, tiles) {
    const c = this.game.claim;
    const o = c.options.get(q);
    let r = null;
    if (action === 'win' && o.win) r = { action };
    else if (action === 'pung' && o.pung) r = { action };
    else if (action === 'kong' && o.kong) r = { action };
    else if (action === 'chow' && o.chows) {
      const pick = tiles
        ? o.chows.find((x) => x[0] === tiles[0] && x[1] === tiles[1])
        : o.chows.length === 1 ? o.chows[0] : null;
      if (!pick) throw new Error('請選擇要怎麼吃');
      r = { action, tiles: pick };
    } else if (action === 'pass') r = { action };
    if (!r) throw new Error('不能這樣做');
    c.responses.set(q, r);
    if (c.responses.size === c.options.size) this.resolveClaims();
  }

  resolveClaims() {
    const g = this.game;
    const c = g.claim;
    if (!c) return;
    this.cancel(this.claimTimer);
    g.claim = null;
    // 順序：胡（截胡：最靠近打牌者的下家優先）> 碰、槓 > 吃
    const order = [1, 2, 3].map((k) => (c.from + k) % 4).filter((q) => c.responses.has(q));
    const pick = (fn) => order.find((q) => fn(c.responses.get(q).action));
    const winner = pick((a) => a === 'win');
    if (winner !== undefined) {
      return this.settleWin(winner, {
        from: c.from, winTile: c.tile, robKong: c.kind === 'robkong', lastDiscard: c.kind === 'discard' && c.last,
      });
    }
    if (c.kind === 'robkong') return this.completeAddKong(c.from, c.tile);
    const pk = pick((a) => a === 'pung' || a === 'kong');
    if (pk !== undefined) return this.takeDiscard(pk, c.responses.get(pk), c);
    const ch = pick((a) => a === 'chow');
    if (ch !== undefined) return this.takeDiscard(ch, c.responses.get(ch), c);
    this.advance(c.from);
  }

  takeDiscard(q, resp, c) {
    const g = this.game;
    const Q = this.seats[q];
    const D = this.seats[c.from];
    D.discards.pop(); // 被吃碰槓走的牌從河裡拿走
    g.calls++;
    g.lastDiscard = null;
    const t = c.tile;
    let meld;
    if (resp.action === 'chow') {
      Q.hand = R.removeTiles(Q.hand, resp.tiles);
      meld = { type: 'chow', tiles: R.sortTiles([...resp.tiles, t]), from: c.from, claimed: t };
    } else if (resp.action === 'pung') {
      Q.hand = R.removeTiles(Q.hand, [t, t]);
      meld = { type: 'pung', tiles: [t, t, t], from: c.from, claimed: t };
    } else {
      Q.hand = R.removeTiles(Q.hand, [t, t, t]);
      meld = { type: 'kong', tiles: [t, t, t, t], from: c.from, claimed: t, concealed: false };
    }
    Q.melds.push(meld);
    this.addLog(`${Q.name} ${VERB[resp.action]} ${D.name} 的 ${tn(t)}`);
    if (resp.action === 'kong') {
      Q.lastAction = '槓';
      if (!this.drawTile(q, true)) return this.drawGame();
      g.kongDraw = true;
    } else {
      g.drawn = null;
      g.kongDraw = false;
    }
    this.beginTurn(q);
    Q.lastAction = VERB[resp.action];
  }

  // 沒人要：下家摸牌，牌摸完就流局
  advance(from) {
    const g = this.game;
    const next = (from + 1) % 4;
    if (!this.drawTile(next)) return this.drawGame();
    g.kongDraw = false;
    this.beginTurn(next);
  }

  // ---------------- 結算 ----------------
  settleWin(w, { from = null, winTile, selfDrawn = false, robKong = false, lastDiscard = false }) {
    const g = this.game;
    const W = this.seats[w];
    this.cancel(this.turnTimer);
    this.cancel(this.claimTimer);
    const concealed = selfDrawn ? W.hand.slice() : R.sortTiles([...W.hand, winTile]);
    const heavenly = selfDrawn && w === g.dealer && g.discards === 0 && g.calls === 0;
    const earthly = selfDrawn && !heavenly && w !== g.dealer && g.calls === 0 && g.turns[w] === 1;
    const score = R.scoreWin({
      concealed, melds: W.melds, flowers: W.flowers, winTile, selfDrawn,
      seatWind: g.winds[w], roundWind: g.roundWind,
      kongDraw: selfDrawn && g.kongDraw, lastTile: selfDrawn && g.lastTile && !g.kongDraw,
      lastDiscard, robKong, heavenly, earthly,
    });
    if (!score) throw new Error('還不能胡');
    if (!selfDrawn) {
      const D = this.seats[from];
      if (robKong) D.hand = R.removeTiles(D.hand, [winTile]) || D.hand;
      else if (D.discards[D.discards.length - 1] === winTile) D.discards.pop();
    }
    const { base, perTai } = this.settings;
    const dTai = R.dealerTai(g.streak);
    const payers = selfDrawn ? [1, 2, 3].map((k) => (w + k) % 4) : [from];
    const payments = [];
    let total = 0;
    for (const q of payers) {
      const Q = this.seats[q];
      const extra = w === g.dealer || q === g.dealer ? dTai : 0;
      const tai = score.tai + extra;
      const owe = base + tai * perTai;
      const pay = Math.min(owe, Q.stack);
      Q.stack -= pay;
      total += pay;
      payments.push({ seat: q, name: Q.name, tai, dealerTai: extra, owe, pay });
    }
    W.stack += total;
    W.lastAction = selfDrawn ? '自摸' : '胡';
    const how = selfDrawn ? '自摸' : robKong ? `搶 ${this.seats[from].name} 的槓` : `胡 ${this.seats[from].name}`;
    this.addLog(`🀄 ${W.name} ${how} ${tn(winTile)}，${score.tai} 台${score.items.length ? `（${score.items.map((x) => `${x.name} ${x.tai}`).join('、')}）` : '（屁胡）'}`, 'win');
    for (const r of payments) {
      this.addLog(`${r.name} 付 ${fmt(r.pay)}（底 ${wan(base)} + ${r.tai} 台${r.dealerTai ? `，含莊家 ${r.dealerTai} 台` : ''}）${r.pay < r.owe ? '・籌碼不足' : ''}`);
    }
    this.results = {
      gameId: g.id, kind: 'win', selfDrawn, robKong,
      winner: { seat: w, name: W.name, gain: total },
      from, fromName: from !== null ? this.seats[from].name : null,
      winTile, tai: score.tai, items: score.items, dealerTai: dTai, dealer: g.dealer, streak: g.streak,
      payments,
    };
    if (w === g.dealer) this.streak++;
    else this.passDeal();
    if (W.bot) this.botSay(W, bots.chatter('bigWin', score.tai >= 5 ? 0.6 : 0.3));
    this.finishGame(w);
  }

  // 流局：莊家連莊
  drawGame() {
    const g = this.game;
    this.cancel(this.turnTimer);
    this.cancel(this.claimTimer);
    this.results = { gameId: g.id, kind: 'draw', dealer: g.dealer, streak: g.streak };
    this.addLog(`流局！牌摸完了，${this.seats[g.dealer].name} 連莊`, 'hand');
    this.streak++;
    this.finishGame(null);
  }

  passDeal() {
    this.dealer = (this.dealer + 1) % 4;
    this.streak = 0;
    this.dealerMoves++;
    if (this.dealerMoves % 4 === 0) this.windIdx = (this.windIdx + 1) % 4;
  }

  finishGame(winnerSeat) {
    const g = this.game;
    // 攤牌：結算畫面顯示每個人最後的牌
    this.results.table = this.seats.map((p, i) => p && {
      seat: i, name: p.name, hand: p.hand.slice(), melds: p.melds.map((m) => ({ ...m, tiles: m.tiles.slice() })),
      flowers: p.flowers.slice(), discards: p.discards.slice(), wind: g.winds[i],
      delta: p.stack - p.startStack,
    });
    this.results.roundWind = g.roundWind;
    for (const p of this.seats) {
      if (!p) continue;
      if (!p.bot) this.store.recordMahjong(p.userId, p.stack - p.startStack, this.seats.indexOf(p) === winnerSeat);
      p.inGame = false;
      p.hand = [];
      p.lastAction = null;
      p.ready = false;
    }
    this.game = null;
    this.seats.forEach((p, i) => {
      if (!p) return;
      if (p.leaveAfterGame) this.removeSeat(i);
      else if (p.bot) {
        // 電腦輸光了就重新買入（練習籌碼 / 賭場出錢）
        if (p.stack < this.minToPlay()) {
          p.stack = this.settings.maxBuyIn;
          this.addLog(`${p.name} 重新買入 ${fmt(p.stack)}`);
        }
      } else if (p.stack < this.minToPlay()) {
        this.onNotice(p.userId, '桌上籌碼不足，請補充籌碼才能繼續');
      }
    });
    this.dropLonelyBots();
    // 電腦稍等一下再準備好
    this.later(() => {
      if (this.game) return;
      for (const p of this.seats) if (p && p.bot) p.ready = true;
      this.checkStart();
      this.emit();
    }, 1500);
    this.emit();
  }

  // ---------------- 對外狀態 ----------------
  committedStacks() {
    const m = new Map();
    if (this.practice) return m; // 練習籌碼不算資產
    for (const p of this.seats) if (p && !p.bot) m.set(p.userId, (m.get(p.userId) || 0) + p.stack);
    return m;
  }

  info() {
    const s = this.settings;
    const n = this.seatedCount();
    return {
      ...this.baseInfo(),
      stakes: `底 ${wan(s.base)} / 台 ${wan(s.perTai)}`,
      buyIn: `${wan(s.minBuyIn)} ~ ${wan(s.maxBuyIn)}`,
      status: this.game ? `第 ${this.game.id} 局進行中` : n < 4 ? `等待玩家（${n}/4）` : '等待準備',
    };
  }

  stateFor(viewerId) {
    const g = this.game;
    const mySeat = this.seatOf(viewerId);
    const seats = this.seats.map((p, i) => p && {
      seat: i,
      name: p.name,
      bot: !!p.bot,
      online: p.bot ? true : this.isOnline(p.userId),
      stack: p.stack,
      ready: p.ready,
      inGame: p.inGame,
      handCount: p.hand.length,
      // 暗槓：別人只看得到牌背
      melds: p.melds.map((m) => (m.concealed && i !== mySeat
        ? { type: 'kong', concealed: true, tiles: null }
        : { type: m.type, tiles: m.tiles, concealed: !!m.concealed, from: m.from, claimed: m.claimed })),
      flowers: p.flowers,
      discards: p.discards,
      auto: p.auto,
      leaving: p.leaveAfterGame,
      lastAction: p.lastAction,
      wind: g ? g.winds[i] : null,
    });
    let me = null;
    if (mySeat >= 0) {
      const p = this.seats[mySeat];
      const myTurn = !!(g && p.inGame && g.phase === 'turn' && g.turn === mySeat);
      const c = g && g.phase === 'claim' ? g.claim : null;
      const o = c && c.options.get(mySeat);
      me = {
        seat: mySeat,
        hand: p.hand,
        drawn: myTurn ? g.drawn : null,
        ready: p.ready,
        auto: p.auto,
        inGame: p.inGame,
        stack: p.stack,
        canReady: !g && p.stack >= this.minToPlay(),
        myTurn,
        turn: myTurn ? this.turnOptions(mySeat) : null,
        claim: o ? {
          kind: c.kind, tile: c.tile, from: c.from,
          win: !!o.win, pung: !!o.pung, kong: !!o.kong, chows: o.chows || [],
          responded: c.responses.has(mySeat) ? c.responses.get(mySeat).action : null,
        } : null,
      };
    }
    return {
      id: this.id,
      name: this.name,
      type: 'mahjong',
      practice: this.practice,
      settings: this.settings,
      minToPlay: this.minToPlay(),
      seats,
      me,
      game: g ? {
        id: g.id,
        phase: g.phase,
        turn: g.turn,
        dealer: g.dealer,
        streak: g.streak,
        roundWind: g.roundWind,
        wallCount: Math.max(0, g.wall.length - RESERVE),
        lastDiscard: g.lastDiscard,
        deadline: g.deadline,
        claimFrom: g.phase === 'claim' ? g.claim.from : null,
        claimKind: g.phase === 'claim' ? g.claim.kind : null,
        claimTile: g.phase === 'claim' && g.claim.kind === 'robkong' ? g.claim.tile : null,
      } : null,
      next: { dealer: this.dealer, streak: this.streak, roundWind: R.WINDS[this.windIdx] },
      startAt: this.startAt,
      results: this.results,
      log: this.log.slice(-60),
      serverNow: Date.now(),
    };
  }
}

module.exports = { MahjongTable, RESERVE };
