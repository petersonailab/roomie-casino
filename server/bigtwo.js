'use strict';
// 大老二桌：2~4 人，準備 → 發牌 → 梅花 3 先出 → 先出完者勝，其餘玩家依剩餘張數賠錢。
const { BaseTable, fmtCards, fmt, clampInt } = require('./base-table');
const { shuffledDeck } = require('./cards');
const R = require('../shared/bigtwo-rules');
const bots = require('./bots');

const AUTO_START_MS = 15_000; // 有人沒準備時，至少兩人準備後倒數開局

class BigTwoTable extends BaseTable {
  static normalize(s = {}) {
    const stake = clampInt(s.stake, 1, 1e9, 1000);
    const minBuyIn = clampInt(s.minBuyIn, stake * 13, 1e12, stake * 39);
    const maxBuyIn = clampInt(s.maxBuyIn, minBuyIn, 1e12, Math.max(minBuyIn, stake * 500));
    return {
      stake, minBuyIn, maxBuyIn,
      maxSeats: clampInt(s.maxSeats, 2, 4, 4),
      actionTime: clampInt(s.actionTime, 10, 120, 30),
      allowFlush: s.allowFlush !== false && s.allowFlush !== 'false',
      bombs: s.bombs === true || s.bombs === 'true',
    };
  }

  constructor(opts) {
    const settings = BigTwoTable.normalize(opts.settings);
    super({ ...opts, type: 'bigtwo', maxSeats: settings.maxSeats });
    this.settings = settings;
    this.game = null; // 進行中的牌局
    this.results = null; // 上一局結算
    this.gameNo = 0;
    this.turnTimer = null;
    this.startTimer = null;
    this.startAt = 0;
  }

  get ruleOpts() {
    return { allowFlush: this.settings.allowFlush, bombs: this.settings.bombs };
  }

  minToPlay() {
    return this.settings.stake * 13;
  }

  // ---------------- 座位 ----------------
  sit(user, seat, buyIn) {
    seat = this.checkSeat(seat, user.id);
    buyIn = Math.floor(Number(buyIn));
    const { minBuyIn, maxBuyIn } = this.settings;
    if (!(buyIn >= minBuyIn && buyIn <= maxBuyIn)) throw new Error(`買入金額需介於 ${fmt(minBuyIn)} ~ ${fmt(maxBuyIn)}`);
    this.store.takeChips(user.id, buyIn);
    this.store.logTable(user.id, 'buyin', buyIn, `入座「${this.name}」買入`);
    this.seats[seat] = {
      userId: user.id, name: user.username, stack: buyIn, ready: false,
      inGame: false, hand: [], dealt: 0, timeouts: 0, auto: false, leaveAfterGame: false,
      lastAction: null, startStack: 0,
    };
    this.addLog(`${user.username} 入座 #${seat + 1}，買入 ${fmt(buyIn)}`);
    this.emit();
  }

  // 人機練習：加入一位電腦玩家（永遠是準備好的）
  addBot(seat, name) {
    this.sit({ id: this.botId(seat), username: name }, seat, this.settings.maxBuyIn);
    const p = this.seats[seat];
    p.bot = true;
    p.ready = true;
    this.checkStart();
  }

  // 練習房有人回來看時，繼續檢查能不能開局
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
      if (this.game.turn === i) this.scheduleTurn();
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
    this.store.returnChips(p.userId, p.stack, `離開「${this.name}」，籌碼 ${fmt(p.stack)} 退回`);
    this.addLog(`${p.name} 離座，帶走 ${fmt(p.stack)}`);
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
    this.emit();
  }

  setReady(userId, value) {
    const p = this.playerOf(userId);
    if (!p) throw new Error('你沒有坐在這桌');
    if (this.game) throw new Error('牌局進行中');
    if (value && p.stack < this.minToPlay()) {
      throw new Error(`桌上籌碼至少要 ${fmt(this.minToPlay())} 才能開局，請補充籌碼`);
    }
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
    if (this.game && this.game.turn === i) this.scheduleTurn();
    this.emit();
  }

  busy() {
    return !!this.game;
  }

  // ---------------- 開局 ----------------
  checkStart() {
    if (this.game) return;
    const seated = this.seats.filter(Boolean);
    const ready = seated.filter((p) => p.ready);
    this.cancel(this.startTimer);
    this.startTimer = null;
    this.startAt = 0;
    if (ready.length < 2) return;
    // 練習房：等真人按準備才開局（電腦不會自己開打），沒人在看時也先不開
    if (this.practice && (seated.some((p) => !p.bot && !p.ready) || this.shouldPause())) return;
    const delay = ready.length === seated.length ? 1500 : AUTO_START_MS;
    this.startAt = Date.now() + delay;
    this.startTimer = this.later(() => {
      this.startTimer = null;
      this.startAt = 0;
      this.startGame();
    }, delay);
  }

  startGame() {
    const players = [];
    this.seats.forEach((p, i) => {
      if (p && p.ready && p.stack >= this.minToPlay()) players.push(i);
    });
    if (players.length < 2) { this.emit(); return; }
    this.gameNo++;
    const deck = shuffledDeck();
    const perHand = players.length === 3 ? 17 : 13;
    for (const i of players) {
      const p = this.seats[i];
      p.hand = deck.splice(0, perHand);
      p.inGame = true;
      p.lastAction = null;
      p.startStack = p.stack;
      p.timeouts = 0;
    }
    if (players.length === 3) {
      // 三人局：剩下的一張給拿到梅花 3 的人
      // （若剩下的那張正好是梅花 3，就隨機給一位玩家）
      const holder = players.find((i) => this.seats[i].hand.includes('3c'))
        ?? players[Math.floor(Math.random() * players.length)];
      this.seats[holder].hand.push(deck.pop());
    }
    // 拿到最小牌的人先出，且第一手必須包含這張牌
    let lowest = null;
    let starter = -1;
    for (const i of players) {
      for (const c of this.seats[i].hand) {
        if (lowest === null || R.value(c) < R.value(lowest)) { lowest = c; starter = i; }
      }
    }
    for (const i of players) {
      const p = this.seats[i];
      p.hand = R.sortCards(p.hand);
      p.dealt = p.hand.length;
    }
    this.results = null;
    this.game = {
      id: this.gameNo,
      players,
      turn: starter,
      lastPlay: null,
      mustInclude: lowest,
      trick: [],
      deadline: 0,
      playedCount: 0,
    };
    for (const p of this.seats) if (p) p.ready = false;
    this.addLog(`━━ 第 ${this.gameNo} 局 ━━ ${players.map((i) => this.seats[i].name).join('、')}`, 'hand');
    this.addLog(`${this.seats[starter].name} 拿到 ${fmtCards([lowest])}，由他先出`);
    this.scheduleTurn();
    this.emit();
  }

  nextInGame(from) {
    const g = this.game;
    const idx = g.players.indexOf(from);
    return g.players[(idx + 1) % g.players.length];
  }

  scheduleTurn() {
    const g = this.game;
    this.cancel(this.turnTimer);
    const p = this.seats[g.turn];
    const ms = this.settings.actionTime * 1000;
    g.deadline = Date.now() + ms;
    if (p.bot) {
      const think = 1500 + Math.random() * 1300; // 慢一點，讓大家看清楚上一手
      g.deadline = Date.now() + think;
      this.turnTimer = this.later(() => this.botMove(), think);
    } else if (p.auto) {
      this.turnTimer = this.later(() => this.autoMove(), 1200);
    } else {
      this.turnTimer = this.later(() => {
        p.timeouts++;
        this.addLog(`${p.name} 出牌超時`);
        if (p.timeouts >= 2 && !p.auto) {
          p.auto = true;
          this.addLog(`${p.name} 連續超時，自動託管`);
        }
        this.autoMove();
      }, ms + 300);
    }
  }

  autoMove() {
    const g = this.game;
    if (!g) return;
    const p = this.seats[g.turn];
    if (g.lastPlay) {
      this.doPass(g.turn);
    } else {
      const plays = R.findPlays(p.hand, null, this.ruleOpts, g.mustInclude);
      // 自動出牌：出最小的單張（第一手必須包含最小牌）
      const play = plays.find((x) => x.combo.size === 1) || plays[0];
      this.doPlay(g.turn, play.cards);
    }
    this.emit();
  }

  // 電腦玩家出牌；萬一決策有問題就退回託管的出法
  botMove() {
    const g = this.game;
    if (!g) return;
    const i = g.turn;
    const p = this.seats[i];
    const others = g.players.filter((s) => s !== i).map((s) => this.seats[s].hand.length);
    try {
      const d = bots.bigtwoDecision({
        hand: p.hand,
        current: g.lastPlay ? g.lastPlay.combo : null,
        mustInclude: g.mustInclude,
        opts: this.ruleOpts,
        minOppCards: Math.min(...others),
        level: this.botLevel,
      });
      if (d.pass && g.lastPlay) this.doPass(i);
      else this.doPlay(i, d.cards);
      this.emit();
    } catch (e) {
      this.autoMove();
    }
  }

  // ---------------- 出牌 ----------------
  play(userId, cards) {
    const g = this.game;
    const i = this.seatOf(userId);
    if (!g || g.turn !== i) throw new Error('還沒輪到你');
    if (!Array.isArray(cards) || !cards.length) throw new Error('請選擇要出的牌');
    this.doPlay(i, cards.map(String));
    this.seats[i].timeouts = 0;
    this.emit();
  }

  pass(userId) {
    const g = this.game;
    const i = this.seatOf(userId);
    if (!g || g.turn !== i) throw new Error('還沒輪到你');
    this.doPass(i);
    this.seats[i].timeouts = 0;
    this.emit();
  }

  doPlay(i, cards) {
    const g = this.game;
    const p = this.seats[i];
    if (new Set(cards).size !== cards.length || !cards.every((c) => p.hand.includes(c))) throw new Error('你沒有這些牌');
    const combo = R.classify(cards, this.ruleOpts);
    if (!combo) throw new Error('這不是合法的牌型');
    if (g.mustInclude && !cards.includes(g.mustInclude)) throw new Error(`第一手必須包含 ${fmtCards([g.mustInclude])}`);
    if (g.lastPlay && !R.beats(combo, g.lastPlay.combo, this.ruleOpts)) {
      throw new Error(g.lastPlay.combo.size !== combo.size ? `要出 ${g.lastPlay.combo.size} 張的牌型` : '你的牌壓不過上家');
    }
    this.cancel(this.turnTimer);
    const sorted = R.sortCards(cards);
    p.hand = p.hand.filter((c) => !cards.includes(c));
    p.lastAction = combo.name;
    g.mustInclude = null;
    g.prevPlay = null;
    g.lastPlay = { seat: i, cards: sorted, combo };
    g.trick.push({ seat: i, cards: sorted, name: combo.name });
    g.playedCount++;
    this.addLog(`${p.name} 出 ${combo.name}：${fmtCards(sorted)}`);
    if (p.hand.length === 0) return this.endGame(i);
    g.turn = this.nextInGame(i);
    this.scheduleTurn();
  }

  doPass(i) {
    const g = this.game;
    if (!g.lastPlay) throw new Error('你是首家，必須出牌');
    this.cancel(this.turnTimer);
    const p = this.seats[i];
    p.lastAction = '過';
    g.trick.push({ seat: i, pass: true });
    const next = this.nextInGame(i);
    if (next === g.lastPlay.seat) {
      const leader = this.seats[next];
      this.addLog(`${p.name} 過。其他人都過，${leader.name} 取得出牌權`);
      g.prevPlay = { seat: g.lastPlay.seat, cards: g.lastPlay.cards, name: g.lastPlay.combo.name };
      g.lastPlay = null;
      g.trick = [];
      for (const s of g.players) this.seats[s].lastAction = null;
    } else {
      this.addLog(`${p.name} 過`);
    }
    g.turn = next;
    this.scheduleTurn();
  }

  endGame(winnerSeat) {
    const g = this.game;
    this.cancel(this.turnTimer);
    const winner = this.seats[winnerSeat];
    const { stake } = this.settings;
    let total = 0;
    const rows = [];
    for (const i of g.players) {
      if (i === winnerSeat) continue;
      const p = this.seats[i];
      const left = p.hand.length;
      const mult = R.penaltyMultiplier(left, p.dealt);
      const owe = left * stake * mult;
      const pay = Math.min(owe, p.stack);
      p.stack -= pay;
      total += pay;
      rows.push({ seat: i, name: p.name, left, mult, owe, pay, hand: p.hand.slice() });
    }
    winner.stack += total;
    this.results = {
      gameId: g.id,
      winner: { seat: winnerSeat, name: winner.name, gain: total },
      losers: rows,
      lastPlay: g.lastPlay,
    };
    this.addLog(`🏆 ${winner.name} 出完所有牌，贏得 ${fmt(total)}`, 'win');
    for (const r of rows) {
      this.addLog(`${r.name} 剩 ${r.left} 張${r.mult > 1 ? `（×${r.mult}）` : ''}，付出 ${fmt(r.pay)}${r.pay < r.owe ? '（籌碼不足）' : ''}`);
    }
    for (const i of g.players) {
      const p = this.seats[i];
      this.store.recordBigTwo(p.userId, p.stack - p.startStack, i === winnerSeat);
      p.inGame = false;
      p.hand = [];
      p.lastAction = null;
    }
    this.game = null;
    this.seats.forEach((p, i) => {
      if (p && p.leaveAfterGame) {
        this.removeSeat(i);
      } else if (p && p.bot) {
        // 電腦：籌碼不夠就免費重新買入，稍等一下再準備好
        if (p.stack < this.minToPlay()) {
          p.stack = this.settings.maxBuyIn;
          this.addLog(`${p.name} 重新買入 ${fmt(p.stack)}（練習籌碼）`);
        }
        p.ready = false;
      } else if (p) {
        p.ready = false;
        if (p.stack < this.minToPlay()) this.onNotice(p.userId, '桌上籌碼不足，請補充籌碼才能繼續');
      }
    });
    if (winner.bot) this.botSay(winner, bots.chatter('bigWin', 0.5));
    for (const r of rows) if (r.mult > 1) this.botSay(this.seats[r.seat], bots.chatter('bigLoss', 0.5));
    if (this.practice) {
      this.later(() => {
        if (this.game) return;
        for (const p of this.seats) if (p && p.bot) p.ready = true;
        this.checkStart();
        this.emit();
      }, 1500);
    }
    this.emit();
  }

  // ---------------- 對外狀態 ----------------
  committedStacks() {
    const m = new Map();
    if (this.practice) return m; // 練習籌碼不算資產
    for (const p of this.seats) if (p) m.set(p.userId, (m.get(p.userId) || 0) + p.stack);
    return m;
  }

  info() {
    const s = this.settings;
    return {
      ...this.baseInfo(),
      stakes: `每張 ${fmt(s.stake)}`,
      buyIn: `${fmt(s.minBuyIn)} ~ ${fmt(s.maxBuyIn)}`,
      status: this.game ? `第 ${this.game.id} 局進行中` : '等待準備',
    };
  }

  stateFor(viewerId) {
    const g = this.game;
    const mySeat = this.seatOf(viewerId);
    const seats = this.seats.map((p, i) => p && {
      seat: i,
      userId: p.userId,
      name: p.name,
      bot: !!p.bot,
      online: p.bot ? true : this.isOnline(p.userId),
      stack: p.stack,
      ready: p.ready,
      inGame: p.inGame,
      cardCount: p.hand.length,
      auto: p.auto,
      leaving: p.leaveAfterGame,
      lastAction: p.lastAction,
    });
    let me = null;
    if (mySeat >= 0) {
      const p = this.seats[mySeat];
      me = {
        seat: mySeat,
        hand: p.hand,
        ready: p.ready,
        auto: p.auto,
        inGame: p.inGame,
        stack: p.stack,
        myTurn: !!(g && g.turn === mySeat),
        leading: !!(g && g.turn === mySeat && !g.lastPlay),
        mustInclude: g && g.turn === mySeat ? g.mustInclude : null,
        canReady: !g && p.stack >= this.minToPlay(),
      };
    }
    return {
      id: this.id,
      name: this.name,
      type: 'bigtwo',
      practice: this.practice,
      settings: this.settings,
      minToPlay: this.minToPlay(),
      seats,
      me,
      game: g ? {
        id: g.id,
        turn: g.turn,
        deadline: g.deadline,
        players: g.players,
        lastPlay: g.lastPlay && { seat: g.lastPlay.seat, cards: g.lastPlay.cards, name: g.lastPlay.combo.name, combo: g.lastPlay.combo },
        trick: g.trick,
        prevPlay: g.prevPlay || null,
        mustInclude: g.mustInclude,
      } : null,
      startAt: this.startAt,
      results: this.results,
      log: this.log.slice(-60),
      serverNow: Date.now(),
    };
  }
}

module.exports = { BigTwoTable };
