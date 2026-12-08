'use strict';
// 兩種遊戲共用的桌子基礎：座位、日誌、對外資訊。

const SUIT_SYMBOL = { c: '♣', d: '♦', h: '♥', s: '♠' };
function fmtCard(c) {
  return (c[0] === 'T' ? '10' : c[0]) + SUIT_SYMBOL[c[1]];
}
function fmtCards(cards) {
  return cards.map(fmtCard).join(' ');
}
function fmt(n) {
  return Math.round(n).toLocaleString('en-US');
}
function clampInt(v, min, max, dflt) {
  v = Math.floor(Number(v));
  if (!Number.isFinite(v)) v = dflt;
  return Math.min(max, Math.max(min, v));
}

// 人機練習房用的「假銀行」：買入、補碼、離座、戰績全部不碰真實帳戶
const PRACTICE_STORE = Object.freeze({
  takeChips() {},
  returnChips() {},
  logTable() {},
  recordHoldem() {},
  recordBigTwo() {},
  recordMahjong() {},
});

class BaseTable {
  constructor({ id, name, type, store, permanent = false, createdBy = null, maxSeats, practice = null }) {
    this.id = id;
    this.name = name;
    this.type = type;
    // practice = { ownerId, level }：人機練習房，只有房主能進，籌碼是練習用的
    this.practice = !!practice;
    this.ownerId = practice ? practice.ownerId : null;
    this.botLevel = practice ? practice.level || 'normal' : 'normal';
    this.store = practice ? PRACTICE_STORE : store;
    this.permanent = permanent;
    this.createdBy = createdBy;
    this.seats = new Array(maxSeats).fill(null);
    this.log = [];
    this.logSeq = 0;
    this.botSeq = 0;
    this.onChange = () => {};
    this.onNotice = () => {};
    this.onQuick = () => {}; // 電腦玩家的快發訊息
    this.isOnline = () => true;
    this.shouldPause = () => false; // 練習房沒人在看時暫停開新局
    this.destroyed = false;
    this.timers = new Set();
  }

  botId(seat) {
    return `bot:${this.id}:${seat}:${++this.botSeq}`;
  }

  // 電腦偶爾嗆一句（只在練習房）
  botSay(p, text) {
    if (text && p && p.bot) this.later(() => this.onQuick(p, text), 400 + Math.random() * 600);
  }

  later(fn, ms) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.destroyed) {
        try { fn(); } catch (e) { console.error(`[${this.id}]`, e); }
      }
    }, ms);
    this.timers.add(t);
    return t;
  }

  cancel(t) {
    if (t) { clearTimeout(t); this.timers.delete(t); }
  }

  destroy() {
    this.destroyed = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  addLog(text, kind = 'info') {
    this.log.push({ id: ++this.logSeq, t: Date.now(), text, kind });
    if (this.log.length > 80) this.log.shift();
  }

  seatOf(userId) {
    return this.seats.findIndex((p) => p && p.userId === userId);
  }

  playerOf(userId) {
    const i = this.seatOf(userId);
    return i >= 0 ? this.seats[i] : null;
  }

  seatedCount() {
    return this.seats.filter(Boolean).length;
  }

  emit() {
    if (!this.destroyed) this.onChange();
  }

  // 牌局進行中（不能刪除房間）：各遊戲自己判斷
  busy() {
    return false;
  }

  // 這位玩家現在算不算「閒置」：回傳原因（'offline' 斷線、'sitout' 暫離）或 false
  isIdle(p) {
    if (p.leaveAfterHand || p.leaveAfterGame) return false; // 已經要離座了
    return this.isOnline(p.userId) ? false : 'offline';
  }

  // 長時間閒置（暫離、斷線）的真人：自動離座，籌碼退回（伺服器每 30 秒檢查一次）
  kickIdle(now, ms) {
    let kicked = false;
    this.seats.forEach((p) => {
      if (!p || p.bot) return;
      const why = this.isIdle(p);
      if (!why) { p.idleSince = null; return; }
      if (p.idleSince == null) { p.idleSince = now; return; }
      if (now - p.idleSince < ms) return;
      p.idleSince = null;
      const label = why === 'offline' ? '斷線' : '暫離';
      const mins = Math.round(ms / 60_000);
      this.addLog(`${p.name} ${label}超過 ${mins} 分鐘，自動離座`);
      this.onNotice(p.userId, `你${label}超過 ${mins} 分鐘，已經自動離開「${this.name}」，桌上籌碼退回你的籌碼帳戶`);
      this.stand(p.userId);
      kicked = true;
    });
    if (kicked) this.emit();
    return kicked;
  }

  checkSeat(seat, userId) {
    seat = Number(seat);
    if (!Number.isInteger(seat) || seat < 0 || seat >= this.seats.length) throw new Error('座位不存在');
    if (this.seats[seat]) throw new Error('這個座位已經有人了');
    if (this.seatOf(userId) >= 0) throw new Error('你已經坐在這桌了');
    return seat;
  }

  baseInfo() {
    return {
      id: this.id,
      name: this.name,
      type: this.type,
      permanent: this.permanent,
      createdBy: this.createdBy, // 建立房間的人可以刪除房間
      seated: this.seats.filter(Boolean).map((p) => p.name),
      maxSeats: this.seats.length,
    };
  }
}

module.exports = { BaseTable, fmtCard, fmtCards, fmt, clampInt };
