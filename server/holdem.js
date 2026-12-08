'use strict';
// 德州撲克桌（無限注）：盲注、前注、跟注/加注/All-in、邊池、攤牌、超時、補碼、暫離。
const { BaseTable, fmtCard, fmtCards, fmt, clampInt } = require('./base-table');
const { shuffledDeck } = require('./cards');
const { evaluate } = require('./holdem-eval');
const bots = require('./bots');

const STAGE_NAMES = { preflop: '翻牌前', flop: '翻牌', turn: '轉牌', river: '河牌', showdown: '攤牌' };

class HoldemTable extends BaseTable {
  static normalize(s = {}) {
    const sb = clampInt(s.sb, 1, 1e9, 500);
    const bb = clampInt(s.bb, sb, 1e9, sb * 2);
    const ante = clampInt(s.ante, 0, bb, 0);
    const minBuyIn = clampInt(s.minBuyIn, bb, 1e12, bb * 20);
    const maxBuyIn = clampInt(s.maxBuyIn, minBuyIn, 1e12, Math.max(minBuyIn, bb * 200));
    return {
      sb, bb, ante, minBuyIn, maxBuyIn,
      maxSeats: clampInt(s.maxSeats, 2, 9, 9),
      actionTime: clampInt(s.actionTime, 10, 120, 30),
    };
  }

  constructor(opts) {
    const settings = HoldemTable.normalize(opts.settings);
    super({ ...opts, type: 'holdem', maxSeats: settings.maxSeats });
    this.settings = settings;
    this.hand = null;
    this.handNo = 0;
    this.button = -1;
    this.actionTimer = null;
    this.startTimer = null;
  }

  // ---------------- 座位管理 ----------------
  sit(user, seat, buyIn) {
    seat = this.checkSeat(seat, user.id);
    buyIn = Math.floor(Number(buyIn));
    const { minBuyIn, maxBuyIn } = this.settings;
    if (!(buyIn >= minBuyIn && buyIn <= maxBuyIn)) {
      throw new Error(`買入金額需介於 ${fmt(minBuyIn)} ~ ${fmt(maxBuyIn)}`);
    }
    this.store.takeChips(user.id, buyIn);
    this.store.logTable(user.id, 'buyin', buyIn, `入座「${this.name}」買入`);
    this.seats[seat] = {
      userId: user.id, name: user.username, stack: buyIn,
      cards: [], inHand: false, folded: false, allIn: false,
      bet: 0, totalBet: 0, hasActed: false, raiseSeen: -1,
      sittingOut: false, busted: false, timeouts: 0, leaveAfterHand: false,
      pendingTopUp: 0, lastAction: null, handStartStack: 0, won: 0,
    };
    this.addLog(`${user.username} 入座 #${seat + 1}，買入 ${fmt(buyIn)}`);
    this.scheduleStart(1500);
    this.emit();
  }

  // 人機練習：加入一位電腦玩家
  addBot(seat, name) {
    this.sit({ id: this.botId(seat), username: name }, seat, this.settings.maxBuyIn);
    this.seats[seat].bot = true;
  }

  stand(userId) {
    const i = this.seatOf(userId);
    if (i < 0) return;
    const p = this.seats[i];
    const h = this.hand;
    if (h && p.inHand && !h.settled) {
      p.leaveAfterHand = true;
      // 發完公牌階段（沒有人能再下注）時離座，手牌仍然有效，不棄牌
      if (!p.folded && !p.allIn && !h.runout) {
        if (h.toAct === i) {
          this.applyAction(p, 'fold');
          this.afterAction();
        } else {
          p.folded = true;
          p.lastAction = '棄牌';
          this.addLog(`${p.name} 棄牌（離座）`);
          if (this.isRoundComplete()) {
            this.cancel(this.actionTimer);
            this.endRound();
          }
        }
      }
      this.addLog(`${p.name} 將在本手結束後離座`);
      this.emit();
      return;
    }
    this.removeSeat(i);
    this.emit();
  }

  removeSeat(i) {
    const p = this.seats[i];
    if (!p) return;
    const amount = p.stack + p.pendingTopUp;
    this.seats[i] = null;
    this.store.returnChips(p.userId, amount, `離開「${this.name}」，籌碼 ${fmt(amount)} 退回`);
    this.addLog(`${p.name} 離座，帶走 ${fmt(amount)}`);
  }

  topUp(userId, amount) {
    const p = this.playerOf(userId);
    if (!p) throw new Error('你沒有坐在這桌');
    amount = Math.floor(Number(amount));
    if (!(amount > 0)) throw new Error('請輸入正確的金額');
    const total = p.stack + p.pendingTopUp + amount;
    if (total > this.settings.maxBuyIn) {
      throw new Error(`桌上籌碼最多 ${fmt(this.settings.maxBuyIn)}，最多還能補 ${fmt(Math.max(0, this.settings.maxBuyIn - p.stack - p.pendingTopUp))}`);
    }
    this.store.takeChips(userId, amount);
    this.store.logTable(userId, 'buyin', amount, `「${this.name}」補充籌碼`);
    if (this.hand && p.inHand && !this.hand.settled) {
      p.pendingTopUp += amount;
      this.addLog(`${p.name} 補充籌碼 ${fmt(amount)}（下一手生效）`);
    } else {
      p.stack += amount;
      if (p.busted) { p.busted = false; p.sittingOut = false; }
      this.addLog(`${p.name} 補充籌碼 ${fmt(amount)}`);
    }
    this.scheduleStart(1500);
    this.emit();
  }

  busy() {
    return !!(this.hand && !this.hand.settled);
  }

  // 暫離、籌碼用完沒補，或斷線：都算閒置
  isIdle(p) {
    if (p.leaveAfterHand) return false;
    if (p.sittingOut || p.busted) return 'sitout';
    return super.isIdle(p);
  }

  setSitOut(userId, value) {
    const i = this.seatOf(userId);
    if (i < 0) throw new Error('你沒有坐在這桌');
    const p = this.seats[i];
    if (!value && p.busted) throw new Error('你的籌碼用完了，請先補充籌碼');
    p.sittingOut = !!value;
    p.timeouts = 0;
    this.addLog(value ? `${p.name} 暫時離開` : `${p.name} 回到座位`);
    if (value && this.hand && this.hand.toAct === i) this.autoAct(p);
    if (!value) this.scheduleStart(1500);
    this.emit();
  }

  // ---------------- 牌局流程 ----------------
  eligibleSeats() {
    const out = [];
    this.seats.forEach((p, i) => {
      if (p && p.stack > 0 && !p.sittingOut && !p.leaveAfterHand) out.push(i);
    });
    return out;
  }

  nextSeat(from, pred) {
    const n = this.seats.length;
    for (let k = 1; k <= n; k++) {
      const i = (from + k + n) % n;
      if (this.seats[i] && pred(this.seats[i], i)) return i;
    }
    return -1;
  }

  scheduleStart(delay) {
    if (this.hand || this.startTimer) return;
    if (this.eligibleSeats().length < 2 || this.shouldPause()) return;
    this.startTimer = this.later(() => {
      this.startTimer = null;
      this.startHand();
    }, delay);
  }

  // 練習房有人回來看時，繼續開局
  wake() {
    this.scheduleStart(1200);
  }

  startHand() {
    if (this.hand) return;
    const elig = this.eligibleSeats();
    if (elig.length < 2) { this.emit(); return; }
    const { sb, bb, ante } = this.settings;
    this.handNo++;

    // 移動莊家按鈕
    const inElig = (p, i) => elig.includes(i);
    this.button = this.button < 0 ? elig[Math.floor(Math.random() * elig.length)] : this.nextSeat(this.button, inElig);

    for (const p of this.seats) {
      if (!p) continue;
      Object.assign(p, {
        cards: [], inHand: false, folded: false, allIn: false, bet: 0, totalBet: 0,
        hasActed: false, raiseSeen: -1, lastAction: null, won: 0,
      });
    }
    for (const i of elig) {
      const p = this.seats[i];
      p.inHand = true;
      p.handStartStack = p.stack;
    }

    const headsUp = elig.length === 2;
    const sbSeat = headsUp ? this.button : this.nextSeat(this.button, inElig);
    const bbSeat = this.nextSeat(sbSeat, inElig);

    const h = this.hand = {
      id: this.handNo,
      deck: shuffledDeck(),
      board: [],
      stage: 'preflop',
      currentBet: 0,
      minRaise: bb,
      fullRaiseCount: 0,
      toAct: -1,
      deadline: 0,
      sbSeat, bbSeat,
      results: null,
      settled: false,
      revealed: new Set(),
      runout: false,
    };

    this.addLog(`━━ 第 ${h.id} 手 ━━ 莊家：${this.seats[this.button].name}`, 'hand');

    if (ante > 0) {
      for (const i of elig) {
        const p = this.seats[i];
        const a = Math.min(ante, p.stack);
        p.stack -= a;
        p.totalBet += a;
        if (p.stack === 0) p.allIn = true;
      }
      this.addLog(`所有人下前注 ${fmt(ante)}`);
    }
    this.postBlind(this.seats[sbSeat], sb, '小盲');
    this.postBlind(this.seats[bbSeat], bb, '大盲');
    h.currentBet = bb;

    // 發牌：每人兩張
    for (let r = 0; r < 2; r++) {
      for (let k = 0; k < elig.length; k++) {
        const i = elig[(elig.indexOf(sbSeat) + k) % elig.length];
        this.seats[i].cards.push(h.deck.pop());
      }
    }

    this.beginBetting(bbSeat);
    this.emit();
  }

  postBlind(p, amount, label) {
    if (p.allIn) return; // 前注已經 all-in
    this.put(p, amount);
    p.lastAction = `${label} ${fmt(p.bet)}`;
    this.addLog(`${p.name} 下${label} ${fmt(p.bet)}${p.allIn ? '（All-in）' : ''}`);
  }

  put(p, amount) {
    amount = Math.min(amount, p.stack);
    p.stack -= amount;
    p.bet += amount;
    p.totalBet += amount;
    if (p.stack === 0) p.allIn = true;
    return amount;
  }

  inHandPlayers() {
    return this.seats.filter((p) => p && p.inHand);
  }

  activePlayers() {
    return this.seats.filter((p) => p && p.inHand && !p.folded && !p.allIn);
  }

  notFolded() {
    return this.seats.filter((p) => p && p.inHand && !p.folded);
  }

  needsToAct(p) {
    return p.inHand && !p.folded && !p.allIn && (!p.hasActed || p.bet < this.hand.currentBet);
  }

  isRoundComplete() {
    const h = this.hand;
    if (this.notFolded().length <= 1) return true;
    const active = this.activePlayers();
    if (active.length === 0) return true;
    if (active.length === 1 && active[0].bet >= h.currentBet) return true;
    return active.every((p) => p.hasActed && p.bet === h.currentBet);
  }

  // 從 fromSeat 的下一位開始找需要行動的玩家
  beginBetting(fromSeat) {
    const h = this.hand;
    if (this.isRoundComplete()) {
      h.toAct = -1;
      this.endRound();
      return;
    }
    h.toAct = this.nextSeat(fromSeat, (p) => this.needsToAct(p));
    this.startActionTimer();
  }

  startActionTimer() {
    const h = this.hand;
    this.cancel(this.actionTimer);
    const p = this.seats[h.toAct];
    const ms = this.settings.actionTime * 1000;
    h.deadline = Date.now() + ms;
    if (p.bot) {
      // 電腦想一下再出手（0.7 ~ 2 秒）
      const think = 700 + Math.random() * 1300;
      h.deadline = Date.now() + think;
      this.actionTimer = this.later(() => this.botAct(p), think);
    } else if (p.sittingOut || p.leaveAfterHand) {
      this.actionTimer = this.later(() => this.autoAct(p), 700);
    } else {
      this.actionTimer = this.later(() => {
        p.timeouts++;
        this.addLog(`${p.name} 行動超時`);
        if (p.timeouts >= 2 && !p.sittingOut) {
          p.sittingOut = true;
          this.addLog(`${p.name} 連續超時，自動設為暫離`);
        }
        this.autoAct(p);
      }, ms + 300);
    }
  }

  autoAct(p) {
    const h = this.hand;
    if (!h || this.seats[h.toAct] !== p) return;
    const toCall = h.currentBet - p.bet;
    this.applyAction(p, toCall > 0 ? 'fold' : 'check');
    this.afterAction();
    this.emit();
  }

  // 電腦玩家行動：估算勝率後決定；萬一決策不合法就退回過牌/棄牌
  botAct(p) {
    const h = this.hand;
    if (!h || this.seats[h.toAct] !== p) return;
    const toCall = Math.max(0, h.currentBet - p.bet);
    const canCheck = toCall === 0;
    let d;
    try {
      d = bots.holdemDecision({
        cards: p.cards,
        board: h.board,
        toCall: Math.min(toCall, p.stack),
        pot: this.inHandPlayers().reduce((s, x) => s + x.totalBet, 0),
        currentBet: h.currentBet,
        canCheck,
        canRaise: this.canRaise(p),
        minRaiseTo: Math.min(this.minRaiseTo(), p.bet + p.stack),
        maxRaiseTo: p.bet + p.stack,
        stack: p.stack,
        bb: this.settings.bb,
        opponents: this.notFolded().length - 1,
        level: this.botLevel,
      });
    } catch (e) {
      d = { type: canCheck ? 'check' : 'fold' };
    }
    try {
      this.applyAction(p, d.type, d.amount);
    } catch (e) {
      this.applyAction(p, canCheck ? 'check' : 'fold');
    }
    if (p.allIn && (d.type === 'allin' || d.type === 'raise' || d.type === 'bet')) this.botSay(p, bots.chatter('allIn', 0.3));
    this.afterAction();
    this.emit();
  }

  canRaise(p) {
    const h = this.hand;
    const toCall = Math.max(0, h.currentBet - p.bet);
    return p.stack > toCall && (!p.hasActed || p.raiseSeen < h.fullRaiseCount);
  }

  minRaiseTo() {
    const h = this.hand;
    return h.currentBet === 0 ? this.settings.bb : h.currentBet + h.minRaise;
  }

  act(userId, type, amount) {
    const h = this.hand;
    const i = this.seatOf(userId);
    if (!h || h.toAct < 0 || h.toAct !== i) throw new Error('還沒輪到你');
    const p = this.seats[i];
    this.applyAction(p, type, amount);
    p.timeouts = 0;
    this.afterAction();
    this.emit();
  }

  applyAction(p, type, amount) {
    const h = this.hand;
    const toCall = Math.max(0, h.currentBet - p.bet);
    switch (type) {
      case 'fold':
        p.folded = true;
        p.lastAction = '棄牌';
        this.addLog(`${p.name} 棄牌`);
        break;
      case 'check':
        if (toCall > 0) throw new Error(`需要跟注 ${fmt(toCall)}，不能過牌`);
        p.lastAction = '過牌';
        this.addLog(`${p.name} 過牌`);
        break;
      case 'call': {
        if (toCall === 0) return this.applyAction(p, 'check');
        const paid = this.put(p, toCall);
        p.lastAction = p.allIn ? 'All-in' : `跟注 ${fmt(paid)}`;
        this.addLog(`${p.name} 跟注 ${fmt(paid)}${p.allIn ? '（All-in）' : ''}`);
        break;
      }
      case 'bet':
      case 'raise': {
        let to = Math.floor(Number(amount));
        if (!Number.isFinite(to)) throw new Error('請輸入加注金額');
        const maxTo = p.bet + p.stack;
        if (!this.canRaise(p)) throw new Error('目前只能跟注或棄牌');
        if (to >= maxTo) return this.applyAction(p, 'allin');
        const minTo = this.minRaiseTo();
        if (to < minTo) throw new Error(`最少要${h.currentBet === 0 ? '下注' : '加注到'} ${fmt(minTo)}`);
        this.doRaise(p, to);
        break;
      }
      case 'allin': {
        const to = p.bet + p.stack;
        if (to <= h.currentBet) return this.applyAction(p, 'call');
        if (!this.canRaise(p)) throw new Error('目前只能跟注或棄牌');
        this.doRaise(p, to);
        break;
      }
      default:
        throw new Error('未知的動作');
    }
    p.hasActed = true;
    p.raiseSeen = h.fullRaiseCount;
  }

  doRaise(p, to) {
    const h = this.hand;
    const wasBet = h.currentBet === 0;
    const size = to - h.currentBet;
    this.put(p, to - p.bet);
    if (size >= h.minRaise) {
      h.minRaise = size;
      h.fullRaiseCount++;
    }
    h.currentBet = to;
    const verb = wasBet ? '下注' : '加注到';
    p.lastAction = p.allIn ? `All-in ${fmt(to)}` : `${wasBet ? '下注' : '加注'} ${fmt(to)}`;
    this.addLog(`${p.name} ${p.allIn ? 'All-in' : verb} ${fmt(to)}`);
  }

  afterAction() {
    const h = this.hand;
    this.cancel(this.actionTimer);
    if (this.isRoundComplete()) {
      h.toAct = -1;
      this.endRound();
    } else {
      h.toAct = this.nextSeat(h.toAct, (p) => this.needsToAct(p));
      this.startActionTimer();
    }
  }

  // 退回沒人跟的下注，並清空本輪下注
  returnUncalled() {
    const players = this.inHandPlayers().sort((a, b) => b.bet - a.bet);
    if (!players.length) return;
    const top = players[0];
    const second = players[1] ? players[1].bet : 0;
    if (top.bet > second) {
      const diff = top.bet - second;
      top.bet -= diff;
      top.totalBet -= diff;
      top.stack += diff;
      if (top.stack > 0) top.allIn = false;
      this.addLog(`退回 ${top.name} 未被跟注的 ${fmt(diff)}`);
    }
  }

  endRound() {
    const h = this.hand;
    this.cancel(this.actionTimer);
    h.toAct = -1;
    this.returnUncalled();
    for (const p of this.inHandPlayers()) p.bet = 0;

    const alive = this.notFolded();
    if (alive.length === 1) return this.winByFold(alive[0]);
    if (h.stage === 'river') return this.showdown();

    const canBet = this.activePlayers().length >= 2;
    if (!canBet && !h.runout) {
      h.runout = true;
      for (const p of alive) h.revealed.add(this.seats.indexOf(p));
      this.addLog('所有人 All-in，直接發完公牌');
    }
    if (h.runout) {
      this.emit();
      this.later(() => { if (this.hand === h && !h.settled) this.nextStreet(); }, 1400);
    } else {
      this.nextStreet();
    }
  }

  nextStreet() {
    const h = this.hand;
    h.deck.pop(); // 燒牌
    if (h.stage === 'preflop') {
      h.board.push(h.deck.pop(), h.deck.pop(), h.deck.pop());
      h.stage = 'flop';
    } else if (h.stage === 'flop') {
      h.board.push(h.deck.pop());
      h.stage = 'turn';
    } else {
      h.board.push(h.deck.pop());
      h.stage = 'river';
    }
    this.addLog(`${STAGE_NAMES[h.stage]}：${fmtCards(h.board)}`, 'board');
    h.currentBet = 0;
    h.minRaise = this.settings.bb;
    h.fullRaiseCount = 0;
    for (const p of this.inHandPlayers()) {
      p.hasActed = false;
      p.raiseSeen = -1;
      if (!p.folded && !p.allIn) p.lastAction = null;
    }
    if (h.runout) {
      const step = h.stage === 'river' ? () => this.showdown() : () => this.nextStreet();
      this.later(() => { if (this.hand === h && !h.settled) step(); }, 1400);
      this.emit();
      return;
    }
    this.beginBetting(this.button);
    this.emit();
  }

  winByFold(p) {
    const h = this.hand;
    if (h.settled) return;
    const pot = this.inHandPlayers().reduce((s, x) => s + x.totalBet, 0);
    p.stack += pot;
    p.won = pot;
    h.settled = true;
    h.results = {
      byFold: true,
      pots: [{ amount: pot, winners: [{ seat: this.seats.indexOf(p), name: p.name, amount: pot }], desc: '其他人棄牌' }],
    };
    this.addLog(`${p.name} 贏得 ${fmt(pot)}（其他人棄牌）`, 'win');
    this.finishLater(3500);
    this.emit();
  }

  computePots() {
    const players = this.inHandPlayers();
    const levels = [...new Set(players.filter((p) => !p.folded && p.totalBet > 0).map((p) => p.totalBet))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    for (const level of levels) {
      let amount = 0;
      for (const p of players) amount += Math.max(0, Math.min(p.totalBet, level) - Math.min(p.totalBet, prev));
      const eligible = players.filter((p) => !p.folded && p.totalBet >= level);
      const last = pots[pots.length - 1];
      if (last && last.eligible.length === eligible.length) last.amount += amount;
      else pots.push({ amount, eligible });
      prev = level;
    }
    // 理論上不會發生：棄牌者投入超過最高存活者
    const leftover = players.reduce((s, p) => s + Math.max(0, p.totalBet - prev), 0);
    if (leftover > 0 && pots.length) pots[pots.length - 1].amount += leftover;
    return pots;
  }

  showdown() {
    const h = this.hand;
    if (!h || h.settled) return;
    h.stage = 'showdown';
    h.toAct = -1;
    const alive = this.notFolded();
    const evals = new Map();
    for (const p of alive) {
      const seat = this.seats.indexOf(p);
      h.revealed.add(seat);
      evals.set(p, evaluate([...p.cards, ...h.board]));
      this.addLog(`${p.name} 亮牌 ${fmtCards(p.cards)} → ${evals.get(p).desc}`);
    }
    const pots = this.computePots();
    const n = this.seats.length;
    const orderFromButton = (p) => (this.seats.indexOf(p) - this.button - 1 + n) % n;
    const resultPots = [];
    pots.forEach((pot, idx) => {
      const best = Math.max(...pot.eligible.map((p) => evals.get(p).score));
      const winners = pot.eligible.filter((p) => evals.get(p).score === best).sort((a, b) => orderFromButton(a) - orderFromButton(b));
      const share = Math.floor(pot.amount / winners.length);
      let rem = pot.amount - share * winners.length;
      const ws = winners.map((p) => {
        const amt = share + (rem-- > 0 ? 1 : 0);
        p.stack += amt;
        p.won += amt;
        return { seat: this.seats.indexOf(p), name: p.name, amount: amt };
      });
      const desc = evals.get(winners[0]).desc;
      const potName = pots.length > 1 ? (idx === 0 ? '主池' : `邊池 ${idx}`) : '底池';
      resultPots.push({ amount: pot.amount, winners: ws, desc, name: potName, best: evals.get(winners[0]).cards });
      this.addLog(`${ws.map((w) => w.name).join('、')} ${winners.length > 1 ? '平分' : '贏得'}${potName} ${fmt(pot.amount)}（${desc}）`, 'win');
    });
    h.settled = true;
    h.results = {
      byFold: false,
      pots: resultPots,
      hands: Object.fromEntries([...evals].map(([p, e]) => [this.seats.indexOf(p), { desc: e.desc, best: e.cards }])),
    };
    this.finishLater(6000 + 1500 * Math.max(0, resultPots.length - 1));
    this.emit();
  }

  finishLater(ms) {
    this.cancel(this.actionTimer);
    const h = this.hand;
    // 電腦贏了一大把會得意一下
    for (const p of this.seats) {
      if (p && p.bot && p.won - p.totalBet >= this.settings.bb * 10) this.botSay(p, bots.chatter('bigWin', 0.4));
    }
    this.later(() => { if (this.hand === h) this.endHand(); }, ms);
  }

  showCards(userId) {
    const h = this.hand;
    const i = this.seatOf(userId);
    if (!h || i < 0 || !this.seats[i].cards.length) throw new Error('現在無法亮牌');
    if (!h.settled && !this.seats[i].folded) throw new Error('牌局進行中不能亮牌');
    if (!h.revealed.has(i)) {
      h.revealed.add(i);
      this.addLog(`${this.seats[i].name} 亮牌 ${fmtCards(this.seats[i].cards)}`);
      this.emit();
    }
  }

  endHand() {
    const h = this.hand;
    if (!h) return;
    for (const p of this.seats) {
      if (p && p.inHand) {
        this.store.recordHoldem(p.userId, p.stack - p.handStartStack, p.won);
      }
    }
    this.hand = null;
    this.seats.forEach((p, i) => {
      if (!p) return;
      p.inHand = false;
      p.cards = [];
      p.bet = 0;
      p.totalBet = 0;
      p.folded = false;
      p.allIn = false;
      p.lastAction = null;
      if (p.pendingTopUp) {
        p.stack += p.pendingTopUp;
        p.pendingTopUp = 0;
      }
      if (p.leaveAfterHand) {
        this.removeSeat(i);
        return;
      }
      if (p.stack === 0 && p.bot) {
        // 電腦輸光了就免費重新買入，練習不中斷
        p.stack = this.settings.maxBuyIn;
        this.addLog(`${p.name} 重新買入 ${fmt(p.stack)}（練習籌碼）`);
      } else if (p.stack === 0) {
        p.busted = true;
        p.sittingOut = true;
        this.onNotice(p.userId, '你的桌上籌碼用完了，可以補充籌碼或離座');
      } else if (p.busted) {
        p.busted = false;
        p.sittingOut = false;
      }
    });
    this.scheduleStart(2500);
    this.emit();
  }

  // ---------------- 對外狀態 ----------------
  committedStacks() {
    // 供存檔使用：若伺服器中途關閉，退回「目前籌碼 + 本手已投入」
    // 練習房的籌碼是假的，絕對不能算進玩家資產（否則重啟時會被「退回」成真籌碼）
    const m = new Map();
    if (this.practice) return m;
    for (const p of this.seats) {
      if (!p) continue;
      const committed = this.hand && !this.hand.settled ? p.totalBet : 0;
      m.set(p.userId, (m.get(p.userId) || 0) + p.stack + p.pendingTopUp + committed);
    }
    return m;
  }

  info() {
    const s = this.settings;
    return {
      ...this.baseInfo(),
      stakes: `${fmt(s.sb)} / ${fmt(s.bb)}${s.ante ? `（前注 ${fmt(s.ante)}）` : ''}`,
      buyIn: `${fmt(s.minBuyIn)} ~ ${fmt(s.maxBuyIn)}`,
      status: this.hand ? `第 ${this.hand.id} 手進行中` : (this.seatedCount() >= 2 ? '準備中' : '等待玩家'),
    };
  }

  stateFor(viewerId) {
    const h = this.hand;
    const mySeat = this.seatOf(viewerId);
    const pot = h ? this.inHandPlayers().reduce((s, p) => s + p.totalBet - p.bet, 0) : 0;
    const seats = this.seats.map((p, i) => {
      if (!p) return null;
      const visible = i === mySeat || (h && h.revealed.has(i));
      return {
        seat: i,
        userId: p.userId,
        name: p.name,
        bot: !!p.bot,
        online: p.bot ? true : this.isOnline(p.userId),
        stack: p.stack,
        bet: p.bet,
        inHand: p.inHand,
        folded: p.folded,
        allIn: p.allIn,
        sittingOut: p.sittingOut,
        busted: p.busted,
        leaving: p.leaveAfterHand,
        pendingTopUp: p.pendingTopUp,
        lastAction: p.lastAction,
        cards: p.inHand && p.cards.length ? (visible ? p.cards : p.cards.map(() => null)) : [],
        revealed: !!(h && h.revealed.has(i)),
        won: p.won,
        isButton: i === this.button,
        isSB: !!(h && h.sbSeat === i),
        isBB: !!(h && h.bbSeat === i),
        handDesc: visible && p.inHand && p.cards.length ? evaluate([...p.cards, ...(h ? h.board : [])]).desc : null,
      };
    });
    let me = null;
    if (mySeat >= 0) {
      const p = this.seats[mySeat];
      me = { seat: mySeat, stack: p.stack, sittingOut: p.sittingOut, busted: p.busted, leaving: p.leaveAfterHand };
      if (h && h.toAct === mySeat) {
        const toCall = Math.max(0, h.currentBet - p.bet);
        Object.assign(me, {
          myTurn: true,
          toCall: Math.min(toCall, p.stack),
          canCheck: toCall === 0,
          canRaise: this.canRaise(p),
          minRaiseTo: Math.min(this.minRaiseTo(), p.bet + p.stack),
          maxRaiseTo: p.bet + p.stack,
          myBet: p.bet,
        });
      }
    }
    return {
      id: this.id,
      name: this.name,
      type: 'holdem',
      practice: this.practice,
      settings: this.settings,
      seats,
      me,
      hand: h ? {
        id: h.id,
        stage: h.stage,
        stageName: STAGE_NAMES[h.stage],
        board: h.board,
        pot,
        totalPot: pot + this.inHandPlayers().reduce((s, p) => s + p.bet, 0),
        currentBet: h.currentBet,
        toAct: h.toAct,
        deadline: h.deadline,
        results: h.results,
        settled: h.settled,
      } : null,
      log: this.log.slice(-60),
      serverNow: Date.now(),
    };
  }
}

module.exports = { HoldemTable, fmtCard };
