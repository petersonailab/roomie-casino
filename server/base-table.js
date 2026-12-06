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

class BaseTable {
  constructor({ id, name, type, store, permanent = false, createdBy = null, maxSeats }) {
    this.id = id;
    this.name = name;
    this.type = type;
    this.store = store;
    this.permanent = permanent;
    this.createdBy = createdBy;
    this.seats = new Array(maxSeats).fill(null);
    this.log = [];
    this.logSeq = 0;
    this.onChange = () => {};
    this.onNotice = () => {};
    this.isOnline = () => true;
    this.destroyed = false;
    this.timers = new Set();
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
      seated: this.seats.filter(Boolean).map((p) => p.name),
      maxSeats: this.seats.length,
    };
  }
}

module.exports = { BaseTable, fmtCard, fmtCards, fmt, clampInt };
