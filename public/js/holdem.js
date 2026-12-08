// 德州撲克桌面
import { h, fmt, cardEl, flipIn, sound, clock, confirmBox, toast, notifyTurn, buzz, keepAwake } from './util.js';
import { state, act } from './net.js';
import { chipsDialog, deleteRoomButton, SidePanel, QuickChat, ChipFx, chipCount, showAllIn, timerPercent } from './common.js';

// 手機版面（直式或橫式）：跟 CSS 的 @media 條件一樣
const COMPACT = '(max-width: 700px), (max-height: 500px)';

export class HoldemView {
  constructor(container, roomId) {
    this.container = container;
    this.roomId = roomId;
    this.side = new SidePanel();
    this.pre = { checkFold: false, check: false, callAny: false };
    this.prevHandId = null;
    this.prevBoardLen = 0;
    this.prevToAct = null;
    this.prevBet = null;
    this.decisionKey = null;
    this.warned = false;
    this.mount();
    this.timer = setInterval(() => this.tick(), 100);
    this.onResize = () => { if (this.t) { this.renderSeats(this.t); this.placeBets(); } };
    window.addEventListener('resize', this.onResize);
    // 桌子大小改變（按鈕列變高、展開加注選項…）：座位用百分比會自己跟著動，下注籌碼要重新找位置
    this.feltObserver = new ResizeObserver(() => this.placeBets());
    this.feltObserver.observe(this.felt);
    keepAwake(true); // 打牌時螢幕不要自動關掉
  }

  mount() {
    this.delBtn = deleteRoomButton(this.roomId, () => (this.t ? this.t.name : '這個房間'));
    this.title = h('div', { class: 'table-title' });
    this.seatsEl = h('div', { class: 'seats' });
    this.boardEl = h('div', { class: 'board' });
    this.potEl = h('div', { class: 'pot' });
    this.stageEl = h('div', { class: 'stage' });
    this.resultEl = h('div', { class: 'results' });
    this.actionBar = h('div', { class: 'action-bar' });
    this.felt = h('div', { class: 'felt holdem-felt' },
      h('div', { class: 'felt-logo' }, '室友賭場'),
      h('div', { class: 'center' }, this.stageEl, this.boardEl, this.potEl, this.resultEl),
      this.seatsEl);
    this.fx = new ChipFx(this.felt);
    this.quick = new QuickChat(this.felt);
    this.el = h('div', { class: 'table-page' },
      h('div', { class: 'table-main' },
        h('div', { class: 'table-header' },
          h('button', { class: 'btn ghost small', onclick: () => this.leave() }, '← 大廳'),
          this.title,
          this.quick.el,
          this.delBtn,
          this.side.toggleBtn),
        h('div', { class: 'felt-wrap' }, this.felt),
        this.actionBar),
      this.side.el);
    this.container.replaceChildren(this.el);
  }

  async leave() {
    const t = state.table;
    if (t && t.practice) {
      if (!(await confirmBox('結束人機練習', '要結束這場練習嗎？練習籌碼不會保留，也不影響你的真實資金。', '結束練習', 'danger'))) return;
      await act('practice:end');
      location.hash = '#/lobby';
      return;
    }
    const seated = t && t.me;
    if (seated) {
      const ok = await confirmBox('離開房間', '離開房間會離座，桌上籌碼會退回你的籌碼帳戶（如果正在牌局中，會在本手結束後離座）。確定嗎？', '離座並離開', 'danger');
      if (!ok) return;
      await act('table:stand');
    }
    await act('room:leave');
    location.hash = '#/lobby';
  }

  destroy() {
    window.removeEventListener('resize', this.onResize);
    this.feltObserver.disconnect();
    clearInterval(this.timer);
    this.side.destroy();
    this.quick.destroy();
    keepAwake(false);
  }

  // ---------------- 更新 ----------------
  // 大廳資料更新（例如剛建好房間）：重新判斷能不能刪除房間
  onLobby() {
    this.delBtn.refresh();
  }

  update(t) {
    this.t = t;
    this.delBtn.refresh();
    clock.sync(t.serverNow);
    const hd = t.hand;
    const s = t.settings;
    this.title.replaceChildren(...[
      t.practice ? h('span', { class: 'practice-badge', title: '使用練習籌碼，輸贏不影響真實資金' }, '🤖 練習模式・不影響真實資金') : null,
      h('b', {}, t.name),
      h('span', { class: 'muted' }, ` 盲注 ${fmt(s.sb)}/${fmt(s.bb)}${s.ante ? ` 前注 ${fmt(s.ante)}` : ''} · 買入 ${fmt(s.minBuyIn)}~${fmt(s.maxBuyIn)}`),
    ].filter(Boolean));

    // 音效與預先動作重設
    if (hd && hd.id !== this.prevHandId) {
      this.pre = { checkFold: false, check: false, callAny: false };
      if (t.me && t.seats[t.me.seat]?.inHand) {
        sound.card();
        sound.flip(0.25);
        sound.flip(0.41);
      }
      this.prevBoardLen = 0;
      this.prevRevealed = 0;
    }
    if (hd && hd.board.length > this.prevBoardLen && hd.id === this.prevHandId) {
      for (let k = 0; k < hd.board.length - this.prevBoardLen; k++) sound.flip(k * 0.18);
    }
    const revealed = t.seats.filter((p) => p && p.revealed).length;
    if (hd && revealed > (this.prevRevealed || 0)) sound.flip();
    this.prevRevealed = revealed;
    if (hd && this.prevBet !== null && hd.currentBet !== this.prevBet && hd.id === this.prevHandId) {
      sound.chip();
      this.pre.check = false; // 有人下注後取消「自動過牌」
    }
    const myTurn = !!(t.me && t.me.myTurn);
    if (myTurn && this.prevToAct !== hd.toAct) {
      sound.turn();
      buzz([90, 60, 90]); // Android 手機震一下提醒
      notifyTurn();
      this.warned = false;
    }
    if (hd && hd.results && !this.hadResults && t.me) {
      const won = hd.results.pots.some((p) => p.winners.some((w) => w.seat === t.me.seat));
      if (won) sound.win();
    }
    // 籌碼動畫需要「上一次」的狀態與桌上下注的位置（重繪前先記下來）
    const prev = this.snap;
    const oldBets = new Map();
    for (const el of this.seatsEl.querySelectorAll('.bet-chip')) oldBets.set(Number(el.dataset.seat), this.fx.pointOf(el));
    const sameStreet = prev && hd && prev.handId === hd.id && prev.stage === hd.stage;
    this.newBets = new Set();
    if (prev && hd) {
      t.seats.forEach((p, i) => {
        if (p && p.bet > (sameStreet ? prev.bets[i] || 0 : 0)) this.newBets.add(i);
      });
    }

    this.renderCenter(t);
    this.renderSeats(t);
    this.renderActions(t);
    this.placeBets(); // 按鈕列排好、桌子大小確定之後，再擺下注籌碼
    this.side.updateLog(t.log);
    this.animateChips(t, prev, oldBets);
    this.announceAllIns(t, prev);
    this.newBets = new Set(); // 只播一次（視窗縮放重繪時不重播）
    this.hadResults = !!(hd && hd.results);
    this.snap = {
      handId: hd ? hd.id : null,
      stage: hd ? hd.stage : null,
      bets: t.seats.map((p) => (p ? p.bet : 0)),
      allIn: t.seats.map((p) => !!(p && p.inHand && p.allIn)),
    };

    this.prevHandId = hd ? hd.id : null;
    this.prevBoardLen = hd ? hd.board.length : 0;
    this.prevToAct = hd ? hd.toAct : null;
    this.prevBet = hd ? hd.currentBet : null;

    // 預先動作
    if (myTurn) this.runPreAction(t);
  }

  runPreAction(t) {
    const me = t.me;
    let action = null;
    if (this.pre.checkFold) action = me.canCheck ? 'check' : 'fold';
    else if (this.pre.check && me.canCheck) action = 'check';
    else if (this.pre.callAny) action = me.canCheck ? 'check' : 'call';
    if (!action) return;
    this.pre = { checkFold: false, check: false, callAny: false };
    setTimeout(() => act('holdem:action', { type: action }), 350);
  }

  // 有人剛 All-in：全螢幕公告（全桌、觀戰的人都看得到）
  announceAllIns(t, prev) {
    const hd = t.hand;
    if (!prev || !hd) return;
    const sameHand = prev.handId === hd.id;
    const who = [];
    t.seats.forEach((p, i) => {
      if (p && p.inHand && p.allIn && !(sameHand && prev.allIn && prev.allIn[i])) who.push({ p, i });
    });
    if (!who.length) return;
    const meSeat = t.me ? t.me.seat : -1;
    const names = who.map(({ p, i }) => (i === meSeat ? '你' : p.name)).join('、');
    const amount = who.length === 1 ? who[0].p.bet : 0;
    showAllIn({ line: `${names} 押上全部籌碼！`, amount, felt: this.felt });
  }

  // 推籌碼動畫：下注時從座位推到桌上；一輪結束收進底池；結算時底池飛向贏家
  animateChips(t, prev, oldBets) {
    const hd = t.hand;
    if (!prev || !hd) return;
    const unit = t.settings.bb;
    const seatBox = (i) => this.fx.pointOf(this.seatsEl.querySelector(`.seat[data-seat="${i}"] .seat-box`));
    const pot = this.fx.pointOf(this.potEl);
    // 1. 下注 / 跟注 / 盲注
    for (const i of this.newBets) {
      const p = t.seats[i];
      const before = prev.handId === hd.id && prev.stage === hd.stage ? prev.bets[i] || 0 : 0;
      const to = this.fx.pointOf(this.seatsEl.querySelector(`.bet-chip[data-seat="${i}"]`));
      this.fx.fly(seatBox(i), to, { count: chipCount(p.bet - before, unit) });
    }
    // 2. 一輪下注結束（換街、全下發牌、結算）時，桌上的注收進底池
    const collected = prev.handId === hd.id && oldBets.size > 0 && t.seats.every((p) => !p || p.bet === 0);
    if (collected) {
      for (const [i, from] of oldBets) this.fx.fly(from, pot, { count: chipCount(prev.bets[i] || unit, unit), duration: 380 });
      sound.chip();
    }
    // 3. 結算：底池的籌碼飛向贏家
    if (hd.results && !this.hadResults) {
      const delay = collected ? 450 : 150;
      for (const potInfo of hd.results.pots) {
        for (const w of potInfo.winners) {
          this.fx.fly(pot, seatBox(w.seat), { count: chipCount(w.amount, unit) + 2, delay, duration: 650 });
        }
      }
      [0, 0.12, 0.24].forEach((d) => sound.chip(delay / 1000 + d));
    }
  }

  seatPos(rel, n, rx, ry) {
    const ang = (Math.PI / 2) + rel * (2 * Math.PI / n);
    return { x: 50 + rx * Math.cos(ang), y: 50 + ry * Math.sin(ang) };
  }

  renderSeats(t) {
    const n = t.seats.length;
    const anchor = t.me ? t.me.seat : 0;
    const hd = t.hand;
    const winners = new Map();
    if (hd && hd.results) {
      for (const pot of hd.results.pots) for (const w of pot.winners) winners.set(w.seat, (winners.get(w.seat) || 0) + w.amount);
    }
    const bestCards = new Set(hd && hd.results && !hd.results.byFold ? hd.results.pots.flatMap((p) => p.best || []) : []);
    const newHand = hd && hd.id !== this.prevHandId;
    // 手機直式：桌子變成直的橢圓，座位半徑跟著調整
    const portrait = this.felt.clientHeight > this.felt.clientWidth;
    this.felt.classList.toggle('portrait', portrait);
    const [rx, ry] = portrait ? [40, 44] : [44, 41];
    // 手機（直式或橫式）：對手還沒亮的牌縮成名牌角落的小圖示
    const compact = matchMedia(COMPACT).matches;
    const frag = [];
    t.seats.forEach((p, i) => {
      const rel = (i - anchor + n) % n;
      const pos = this.seatPos(rel, n, rx, ry);
      // 正上方的座位：牌放在名牌下方（朝桌子中央），下注籌碼要再往中央一點
      const top = pos.y < 25;
      let betPos;
      if (portrait) {
        // 直式手機：公牌在 35%~51% 的高度，兩側座位避開這一段，下注籌碼放在座位與桌子中心之間
        if (pos.y > 30 && pos.y < 56) pos.y = pos.y < 43 ? 29 : 57;
        betPos = { x: pos.x + (50 - pos.x) * 0.4, y: pos.y + (43 - pos.y) * 0.4 };
      } else {
        // 上方座位：電腦版牌在名牌下方，籌碼要再往中央；手機牌是小圖示，籌碼貼近名牌，不要壓到公牌
        const [bx, by] = [33, top ? (compact ? 30 : 19) : 24];
        betPos = this.seatPos(rel, n, bx, by);
      }
      const style = { left: pos.x + '%', top: pos.y + '%' };
      if (!p) {
        frag.push(h('div', { class: 'seat empty', style },
          t.me ? h('div', { class: 'seat-empty' }, '空位')
            : h('button', { class: 'btn sit-btn', onclick: () => this.sitDialog(i) }, `坐下 #${i + 1}`)));
        return;
      }
      const isMe = t.me && t.me.seat === i;
      const active = hd && hd.toAct === i;
      const won = winners.get(i);
      const cls = ['seat', isMe && 'me', active && 'active', p.folded && 'folded', p.allIn && 'allin',
        (p.sittingOut || p.busted) && 'away', won && 'winner', rel === 0 && 'bottom', top && 'top',
        pos.x > 50.5 && 'right-side'].filter(Boolean).join(' ');
      let status = p.lastAction || '';
      if (p.busted) status = '籌碼用完';
      else if (p.sittingOut) status = '暫離';
      if (p.leaving) status = '離座中';
      if (won) status = `+${fmt(won)}`;
      const online = p.online !== false;
      const size = isMe ? 'md' : 'sm';
      // 全是牌背（對手還沒亮牌）：手機上縮成名牌角落的小圖示，不佔位置
      const miniHole = compact && !isMe && p.cards.length > 0 && p.cards.every((c) => !c);
      const cards = miniHole ? null : h('div', { class: 'seat-cards' },
        p.cards.map((c, k) => {
          if (!c) return cardEl(null, `${size} ${newHand ? 'deal' : ''}`); // 對手的牌背：發牌滑入
          const el = cardEl(c, size);
          // 自己的底牌發完後依序翻開；對手的牌在攤牌時翻開
          flipIn(el, `h${hd ? hd.id : 0}:${i}:${c}`, (isMe ? 250 : 0) + k * 160);
          if (bestCards.has(c)) el.classList.add('best');
          return el;
        }));
      frag.push(h('div', { class: cls, style, dataset: { seat: i } },
        cards,
        h('div', { class: 'seat-box' },
          h('div', { class: `avatar ${p.bot ? 'bot' : ''}` }, p.bot ? '🤖' : p.name.slice(0, 1).toUpperCase()),
          h('div', { class: 'seat-info' },
            h('div', { class: 'seat-name' }, p.name, online ? null : h('span', { class: 'offline' }, ' 斷線')),
            h('div', { class: 'seat-stack' }, fmt(p.stack))),
          p.isButton ? h('div', { class: 'dealer-btn' }, 'D') : null,
          miniHole ? h('div', { class: 'mini-hole' }, p.cards.map(() => h('div', { class: 'card back' }))) : null,
          h('div', { class: 'timer-bar' }, h('i'))),
        status ? h('div', { class: `seat-status ${won ? 'won' : ''}` }, status) : null,
        p.revealed && p.handDesc && hd && hd.stage === 'showdown' ? h('div', { class: 'seat-hand' }, p.handDesc) : null));
      if (p.bet > 0) {
        // 新下的注：等飛過去的籌碼落地後才顯示金額
        const late = this.newBets && this.newBets.has(i) ? 'late' : '';
        frag.push(h('div', { class: `bet-chip ${late} ${rel === 0 ? 'bottom-bet' : ''}`, style: { left: betPos.x + '%', top: betPos.y + '%' }, dataset: { seat: i, x: betPos.x, y: betPos.y } },
          h('span', { class: 'chip-icon' }), fmt(p.bet),
          p.isSB && hd && hd.stage === 'preflop' ? h('small', {}, ' SB') : null,
          p.isBB && hd && hd.stage === 'preflop' ? h('small', {}, ' BB') : null));
      }
    });
    this.seatsEl.replaceChildren(...frag);
  }

  // 擺下注籌碼：先放回預設位置（座位和桌子中央之間），自己的放在手牌右邊，再避開重疊
  placeBets() {
    this.keepCardsClear(); // 先把擋到手牌的座位推開，籌碼再避開座位
    const chips = [...this.seatsEl.querySelectorAll('.bet-chip')];
    if (!chips.length) return;
    for (const chip of chips) {
      chip.style.left = `${chip.dataset.x}%`;
      chip.style.top = `${chip.dataset.y}%`;
    }
    this.placeBottomBet();
    this.avoidBetOverlaps(chips);
  }

  // 人多的桌子（手機上特別擠）：旁邊座位的名牌、標籤、D 鈕如果壓到自己的手牌，就把那個座位往外推開
  keepCardsClear() {
    const mine = this.seatsEl.querySelector('.seat.me .seat-cards');
    if (!mine || !mine.children.length) return;
    const c = mine.getBoundingClientRect();
    const fr = this.felt.getBoundingClientRect();
    const W = this.felt.clientWidth;
    const midX = (c.left + c.right) / 2;
    const gap = 4;
    for (const seat of this.seatsEl.querySelectorAll('.seat:not(.me):not(.empty)')) {
      const parts = [...seat.querySelectorAll('.seat-box, .seat-status, .seat-hand, .dealer-btn, .mini-hole, .seat-cards')]
        .map((el) => el.getBoundingClientRect()).filter((r) => r.width > 0);
      if (!parts.length) continue;
      const left = Math.min(...parts.map((r) => r.left));
      const right = Math.max(...parts.map((r) => r.right));
      const top = Math.min(...parts.map((r) => r.top));
      const bottom = Math.max(...parts.map((r) => r.bottom));
      const ox = Math.min(right, c.right + gap) - Math.max(left, c.left - gap);
      const oy = Math.min(bottom, c.bottom) - Math.max(top, c.top);
      if (ox <= 0 || oy <= 0) continue;
      // 往外推（左邊的往左、右邊的往右），但不要推出桌子
      const onLeft = (left + right) / 2 < midX;
      const shift = onLeft ? Math.max(-ox, fr.left - left) : Math.min(ox, fr.right - right);
      if (Math.abs(shift) < 1) continue;
      const cur = (parseFloat(seat.style.left) / 100) * W;
      seat.style.left = `${((cur + shift) / W) * 100}%`;
    }
  }

  // 下注籌碼如果壓到名牌、手牌、狀態、公牌或別人的籌碼（手機、平板、人多的時候很常見），
  // 就在自己名牌四周找一個不重疊、又盡量朝向桌子中央的位置
  avoidBetOverlaps(chips) {
    const fr = this.felt.getBoundingClientRect();
    const ox = fr.left + this.felt.clientLeft;
    const oy = fr.top + this.felt.clientTop;
    const W = this.felt.clientWidth;
    const H = this.felt.clientHeight;
    const rectOf = (r, pad) => ({ l: r.left - ox - pad, t: r.top - oy - pad, r: r.right - ox + pad, b: r.bottom - oy + pad });
    const overlap = (a, b) => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));
    // 桌子是兩頭圓的長條形：籌碼（圓角的長條）超出桌面多少（稍微壓到木框沒關係，超出越多扣越多）
    const rad = Math.min(W, H) / 2;
    const outside = (x, y) => {
      const cx = W >= H ? Math.min(Math.max(x, rad), W - rad) : W / 2;
      const cy = W >= H ? H / 2 : Math.min(Math.max(y, rad), H - rad);
      return Math.max(0, Math.hypot(x - cx, y - cy) - rad - 6);
    };
    // 要避開的東西（手牌用整排的外框：翻牌動畫進行中也量得準）；
    // 「第幾手 · 哪一條街」那行小字蓋到一點沒關係，算輕一點
    const obstacles = [...this.felt.querySelectorAll('.seat-box, .seat-status, .seat-hand, .seat-cards, .mini-hole, .dealer-btn, .board, .pot, .stage')]
      .filter((el) => el.offsetParent !== null && !(el.classList.contains('seat-cards') && !el.children.length))
      .map((el) => ({ ...rectOf(el.getBoundingClientRect(), 3), wgt: el.classList.contains('stage') ? 0.1 : 1 }));
    const cost = (x, y, w, hgt) => {
      const rc = { l: x - w / 2, t: y - hgt / 2, r: x + w / 2, b: y + hgt / 2 };
      let c = 0;
      for (const o of obstacles) c += overlap(rc, o) * o.wgt;
      c *= 1000;
      const k = hgt * 0.3; // 圓角：角落往內縮一點再檢查
      for (const [px, py] of [[rc.l + k, rc.t + k], [rc.r - k, rc.t + k], [rc.l + k, rc.b - k], [rc.r - k, rc.b - k]]) c += outside(px, py) ** 2 * 2000;
      return { c, rc };
    };
    const px = (v, size) => (v.endsWith('%') ? (parseFloat(v) / 100) * size : parseFloat(v));
    for (const chip of chips) {
      const w = chip.offsetWidth;
      const hgt = chip.offsetHeight;
      const x0 = px(chip.style.left, W);
      const y0 = px(chip.style.top, H);
      let best = cost(x0, y0, w, hgt);
      const seatEl = this.seatsEl.querySelector(`.seat[data-seat="${chip.dataset.seat}"]`);
      const boxEl = seatEl && seatEl.querySelector('.seat-box');
      if (best.c > 0 && boxEl) {
        // 以「名牌 + 手牌」整塊為準，往外找位置（例如自己的籌碼可以放在手牌正上方）
        const b = rectOf(boxEl.getBoundingClientRect(), 0);
        const cardsEl = seatEl.querySelector('.seat-cards');
        if (cardsEl && cardsEl.children.length) {
          const c = rectOf(cardsEl.getBoundingClientRect(), 0);
          b.l = Math.min(b.l, c.l); b.t = Math.min(b.t, c.t); b.r = Math.max(b.r, c.r); b.b = Math.max(b.b, c.b);
        }
        const cx = (b.l + b.r) / 2;
        const cy = (b.t + b.b) / 2;
        const reachX = (b.r - b.l) / 2 + w / 2 + 5;
        const reachY = (b.b - b.t) / 2 + hgt / 2 + 5;
        const toward = Math.atan2(H * 0.45 - cy, W / 2 - cx);
        let bestScore = best.c + 180;
        let pick = null;
        for (let k = 0; k < 24; k++) {
          const ang = (k / 24) * 2 * Math.PI;
          const ux = Math.cos(ang);
          const uy = Math.sin(ang);
          // 剛好貼著名牌外面的距離
          const reach = Math.min(Math.abs(ux) > 1e-6 ? reachX / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-6 ? reachY / Math.abs(uy) : Infinity);
          for (const extra of [0, 10]) {
            const x = cx + ux * (reach + extra);
            const y = cy + uy * (reach + extra);
            const r = cost(x, y, w, hgt);
            let diff = Math.abs(ang - toward) % (2 * Math.PI);
            if (diff > Math.PI) diff = 2 * Math.PI - diff;
            const score = r.c + (diff * 180) / Math.PI + extra / 2;
            if (score < bestScore) { bestScore = score; best = r; pick = [x, y]; }
          }
        }
        if (pick) {
          // 用百分比：桌子之後再縮放也會跟著走
          chip.style.left = `${(pick[0] / W) * 100}%`;
          chip.style.top = `${(pick[1] / H) * 100}%`;
        }
      }
      obstacles.push({ l: best.rc.l - 3, t: best.rc.t - 3, r: best.rc.r + 3, b: best.rc.b + 3, wgt: 1 });
    }
  }

  // 正下方座位的下注籌碼放在自己手牌的右邊（放大後的手牌會擋住原本的位置）
  placeBottomBet() {
    const chip = this.seatsEl.querySelector('.bet-chip.bottom-bet');
    const cards = this.seatsEl.querySelector('.seat.bottom .seat-cards');
    if (!chip || !cards || !cards.children.length) return;
    const f = this.felt.getBoundingClientRect();
    const c = cards.getBoundingClientRect();
    const x = c.right - f.left - this.felt.clientLeft + 14 + chip.offsetWidth / 2;
    const y = c.top - f.top - this.felt.clientTop + c.height * 0.4;
    chip.style.left = `${(x / this.felt.clientWidth) * 100}%`;
    chip.style.top = `${(y / this.felt.clientHeight) * 100}%`;
  }

  renderCenter(t) {
    const hd = t.hand;
    const slots = [];
    const bestCards = new Set(hd && hd.results && !hd.results.byFold ? hd.results.pots.flatMap((p) => p.best || []) : []);
    for (let i = 0; i < 5; i++) {
      const c = hd && hd.board[i];
      if (c) {
        const el = cardEl(c, 'lg');
        // 新發的公牌依序翻開（翻牌圈三張間隔 0.18 秒）
        flipIn(el, `b${hd.id}:${c}`, Math.max(0, i - this.prevBoardLen) * 180);
        if (bestCards.has(c)) el.classList.add('best');
        slots.push(el);
      } else slots.push(h('div', { class: 'card slot lg' }));
    }
    this.boardEl.replaceChildren(...slots);
    if (hd) {
      this.stageEl.textContent = `第 ${hd.id} 手 · ${hd.stageName}`;
      this.potEl.replaceChildren(...[h('span', { class: 'chip-icon' }), `底池 ${fmt(hd.pot)}`,
        hd.totalPot !== hd.pot ? h('small', {}, `（含下注 ${fmt(hd.totalPot)}）`) : null].filter(Boolean));
      this.potEl.hidden = false;
    } else {
      const seated = t.seats.filter(Boolean);
      const ready = seated.filter((p) => p.stack > 0 && !p.sittingOut);
      this.stageEl.textContent = ready.length >= 2 ? '下一手即將開始…' : '等待玩家入座（至少 2 人）';
      this.potEl.hidden = true;
    }
    if (hd && hd.results) {
      this.resultEl.replaceChildren(...hd.results.pots.map((pot) => h('div', { class: 'result-line' },
        h('b', {}, pot.winners.map((w) => w.name).join('、')),
        ` ${pot.winners.length > 1 ? '平分' : '贏得'}${pot.name ? ' ' + pot.name : ''} `,
        h('span', { class: 'gold' }, fmt(pot.amount)),
        pot.desc ? h('span', { class: 'muted' }, ` · ${pot.desc}`) : null)));
      this.resultEl.hidden = false;
    } else {
      this.resultEl.hidden = true;
    }
  }

  // ---------------- 操作列 ----------------
  renderActions(t) {
    const me = t.me;
    const hd = t.hand;
    if (!me) {
      this.decisionKey = null;
      const chips = state.me ? state.me.chips : 0;
      this.actionBar.replaceChildren(h('div', { class: 'action-hint' },
        t.practice ? '🤖 點空位「坐下」繼續練習（練習籌碼免費）' : '👀 觀戰中 — 點選空位「坐下」加入牌局。',
        t.practice ? null : h('span', { class: 'muted' }, ` 你的籌碼：${fmt(chips)}`)));
      return;
    }
    const mine = t.seats[me.seat];
    const info = h('div', { class: 'my-info' },
      h('div', {}, '桌上籌碼 ', h('b', { class: 'gold' }, fmt(mine.stack)),
        mine.pendingTopUp ? h('span', { class: 'muted' }, ` (+${fmt(mine.pendingTopUp)})`) : null),
      mine.handDesc ? h('div', { class: 'hand-desc' }, '牌型：', h('b', {}, mine.handDesc)) : null);

    const utils = h('div', { class: 'util-btns' },
      hd && hd.settled && mine.cards.length && !mine.revealed
        ? h('button', { class: 'btn small', onclick: () => act('holdem:show') }, '亮牌') : null,
      h('button', { class: 'btn small ghost', onclick: () => this.topUpDialog() }, '補充籌碼'),
      h('button', {
        class: 'btn small ghost',
        onclick: () => act('holdem:sitout', { value: !mine.sittingOut }),
      }, mine.sittingOut ? (mine.busted ? '暫離中' : '回到座位') : '暫離'),
      h('button', { class: 'btn small ghost danger-text', onclick: () => this.stand() }, mine.leaving ? '離座中…' : '離座'));

    let middle;
    if (me.myTurn) {
      const key = `${hd.id}-${hd.toAct}-${hd.currentBet}-${hd.stage}`;
      if (key === this.decisionKey && this.decisionEl) {
        middle = this.decisionEl;
      } else {
        this.decisionKey = key;
        middle = this.decisionEl = this.buildDecision(t);
      }
    } else {
      this.decisionKey = null;
      this.decisionEl = null;
      const canPre = hd && !hd.settled && mine.inHand && !mine.folded && !mine.allIn;
      if (canPre) {
        const chk = (k, label) => h('label', { class: 'pre' },
          h('input', {
            type: 'checkbox',
            checked: this.pre[k],
            onchange: (e) => {
              this.pre = { checkFold: false, check: false, callAny: false };
              this.pre[k] = e.target.checked;
              this.renderActions(this.t);
            },
          }), label);
        middle = h('div', { class: 'pre-actions' },
          chk('checkFold', '過牌/棄牌'), chk('check', '自動過牌'), chk('callAny', '跟任何注'));
      } else if (mine.busted) {
        middle = h('div', { class: 'action-hint' }, '籌碼用完了，請「補充籌碼」或離座');
      } else if (mine.sittingOut) {
        middle = h('div', { class: 'action-hint' }, '你目前暫離，按「回到座位」參加下一手');
      } else {
        middle = h('div', { class: 'action-hint muted' }, hd ? (mine.folded ? '已棄牌，等待下一手' : '等待中…') : '等待下一手開始');
      }
    }
    this.actionBar.replaceChildren(info, middle, utils);
  }

  buildDecision(t) {
    const me = t.me;
    const hd = t.hand;
    const bb = t.settings.bb;
    const countdown = h('div', { class: 'countdown' });
    this.countdownEl = countdown;
    const btns = [];
    btns.push(h('button', { class: 'btn danger', onclick: () => act('holdem:action', { type: 'fold' }) }, '棄牌'));
    if (me.canCheck) btns.push(h('button', { class: 'btn', onclick: () => act('holdem:action', { type: 'check' }) }, '過牌'));
    else {
      const allInCall = me.toCall >= me.stack;
      btns.push(h('button', { class: 'btn success', onclick: () => act('holdem:action', { type: 'call' }) },
        allInCall ? `All-in 跟注 ${fmt(me.toCall)}` : `跟注 ${fmt(me.toCall)}`));
    }
    let raiseBox = null;
    if (me.canRaise) {
      const min = me.minRaiseTo;
      const max = me.maxRaiseTo;
      const isBet = hd.currentBet === 0;
      const input = h('input', { type: 'number', min, max, step: 1, value: min, inputmode: 'numeric', class: 'raise-input' });
      const range = h('input', { type: 'range', class: 'raise-range', min, max, step: Math.max(1, Math.floor(bb / 10)), value: min });
      const raiseBtn = h('button', { class: 'btn primary' });
      const label = () => {
        const v = Number(input.value);
        raiseBtn.textContent = v >= max ? `All-in ${fmt(max)}` : `${isBet ? '下注' : '加注到'} ${fmt(v)}`;
      };
      const set = (v) => {
        v = Math.round(Math.max(min, Math.min(max, v)));
        input.value = v;
        range.value = v;
        label();
      };
      input.addEventListener('input', () => { range.value = input.value; label(); });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') raiseBtn.click(); });
      range.addEventListener('input', () => { input.value = range.value; label(); });
      raiseBtn.addEventListener('click', () => {
        const v = Math.round(Number(input.value));
        if (v >= max) act('holdem:action', { type: 'allin' });
        else act('holdem:action', { type: isBet ? 'bet' : 'raise', amount: v });
      });
      label();
      const potAfterCall = hd.totalPot + me.toCall;
      const preset = (txt, frac) => h('button', { class: 'btn ghost preset', onclick: () => set(hd.currentBet + potAfterCall * frac) }, txt);
      raiseBox = h('div', { class: 'raise-box' },
        h('div', { class: 'presets' },
          h('button', { class: 'btn ghost preset', onclick: () => set(min) }, '最小'),
          preset('½池', 0.5), preset('¾池', 0.75), preset('1池', 1),
          isBet || hd.stage !== 'preflop' ? null : h('button', { class: 'btn ghost preset', onclick: () => set(bb * 3) }, '3BB'),
          h('button', { class: 'btn ghost preset', onclick: () => set(max) }, 'All-in')),
        h('div', { class: 'raise-row' }, range, input, raiseBtn));
    } else if (me.toCall < me.stack && !me.canCheck) {
      raiseBox = h('div', { class: 'muted small' }, '（不足額加注，不能再加注）');
    }
    const decision = h('div', { class: 'decision' });
    // 手機：加注的選項先收起來，按「加注」才展開（電腦版一直展開，這顆按鈕會隱藏）
    if (me.canRaise) {
      btns.push(h('button', {
        class: 'btn primary raise-toggle',
        onclick: () => decision.classList.toggle('raise-open'),
      }, hd.currentBet === 0 ? '下注 ▾' : '加注 ▾'));
    }
    decision.append(h('div', { class: 'decision-btns' }, countdown, ...btns));
    if (raiseBox) decision.append(raiseBox);
    return decision;
  }

  // ---------------- 對話框 ----------------
  sitDialog(seat) {
    const s = this.t.settings;
    if (this.t.practice) {
      act('table:sit', { seat, buyIn: s.maxBuyIn }); // 練習籌碼：直接坐下
      return;
    }
    chipsDialog({
      title: `坐下 #${seat + 1}・買入籌碼`,
      min: s.minBuyIn,
      max: s.maxBuyIn,
      confirmLabel: '買入並坐下',
      onConfirm: (amount) => act('table:sit', { seat, buyIn: amount }),
    });
  }

  topUpDialog() {
    const t = this.t;
    const mine = t.seats[t.me.seat];
    const room = t.settings.maxBuyIn - mine.stack - mine.pendingTopUp;
    if (room <= 0) { toast('已達桌上籌碼上限', 'info'); return; }
    if (t.practice) {
      act('table:topup', { amount: room }).then((r) => r && toast('練習籌碼已補滿', 'success'));
      return;
    }
    chipsDialog({
      title: '補充籌碼',
      min: 1,
      max: room,
      confirmLabel: '補充',
      onConfirm: (amount) => act('table:topup', { amount }),
    });
  }

  async stand() {
    const t = this.t;
    const mine = t.seats[t.me.seat];
    const inHand = t.hand && mine.inHand && !mine.folded && !t.hand.settled;
    const msg = t.practice
      ? '確定要離座嗎？（練習籌碼不會保留，想再玩點空位就能免費坐下）'
      : inHand ? '你正在牌局中，離座會直接棄牌，並在本手結束後退回籌碼。確定嗎？' : `確定要離座嗎？桌上 ${fmt(mine.stack)} 籌碼會退回你的籌碼帳戶。`;
    const ok = await confirmBox('離座', msg, '離座', 'danger');
    if (ok) act('table:stand');
  }

  tick() {
    const t = this.t;
    if (!t || !t.hand || t.hand.toAct < 0) return;
    const pct = timerPercent(t.hand.deadline, t.settings.actionTime, clock.now());
    const bar = this.seatsEl.querySelector('.seat.active .timer-bar i');
    if (bar) {
      bar.style.width = pct + '%';
      bar.style.background = pct < 25 ? '#ff5252' : pct < 50 ? '#ffb300' : '#4caf50';
    }
    if (t.me && t.me.myTurn && this.countdownEl) {
      const sec = Math.max(0, Math.ceil((t.hand.deadline - clock.now()) / 1000));
      this.countdownEl.textContent = `${sec}s`;
      this.countdownEl.classList.toggle('urgent', sec <= 5);
      if (sec <= 5 && !this.warned) {
        this.warned = true;
        sound.tone(440, 0.15, 'square', 0.06);
      }
    }
  }
}
