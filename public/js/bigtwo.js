// 大老二桌面
import { h, fmt, cardEl, flipIn, cardText, sound, clock, confirmBox, toast, notifyTurn, buzz, keepAwake } from './util.js';
import { state, act } from './net.js';
import { chipsDialog, deleteRoomButton, SidePanel, QuickChat, ChipFx, chipCount, timerPercent } from './common.js';

const R = window.BigTwoRules;
const POSITIONS = { 2: ['bottom', 'top'], 3: ['bottom', 'right', 'left'], 4: ['bottom', 'right', 'top', 'left'] };

export class BigTwoView {
  constructor(container, roomId) {
    this.container = container;
    this.roomId = roomId;
    this.side = new SidePanel();
    this.selected = new Set();
    this.sortMode = localStorage.getItem('b2sort') || 'rank';
    this.hintIdx = -1;
    this.hintKey = null;
    this.autoReady = localStorage.getItem('b2autoready') === '1';
    this.prevGameId = null;
    this.prevTurn = null;
    this.prevTrickLen = 0;
    this.prevResults = null;
    this.mount();
    this.timer = setInterval(() => this.tick(), 100);
    this.onResize = () => { if (this.t) this.renderSeats(this.t); };
    window.addEventListener('resize', this.onResize);
    keepAwake(true); // 打牌時螢幕不要自動關掉
  }

  mount() {
    this.delBtn = deleteRoomButton(this.roomId, () => (this.t ? this.t.name : '這個房間'));
    this.title = h('div', { class: 'table-title' });
    this.seatsEl = h('div', { class: 'b2-seats' });
    this.centerEl = h('div', { class: 'b2-center' });
    this.handArea = h('div', { class: 'b2-hand-area' });
    this.felt = h('div', { class: 'felt bigtwo-felt' },
      h('div', { class: 'felt-logo' }, '大老二'),
      this.centerEl, this.seatsEl);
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
        this.handArea),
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
    if (t && t.me) {
      const msg = t.me.inGame
        ? '牌局進行中！離開會改為託管，並在本局結束後離座結算。確定嗎？'
        : '離開房間會離座，桌上籌碼會退回你的籌碼帳戶。確定嗎？';
      if (!(await confirmBox('離開房間', msg, '離座並離開', 'danger'))) return;
      await act('table:stand');
    }
    await act('room:leave');
    location.hash = '#/lobby';
  }

  destroy() {
    window.removeEventListener('resize', this.onResize);
    clearInterval(this.timer);
    clearTimeout(this.autoReadyTimer);
    this.side.destroy();
    this.quick.destroy();
    keepAwake(false);
  }

  get opts() {
    return { allowFlush: this.t.settings.allowFlush, bombs: this.t.settings.bombs };
  }

  // 大廳資料更新（例如剛建好房間）：重新判斷能不能刪除房間
  onLobby() {
    this.delBtn.refresh();
  }

  update(t) {
    this.t = t;
    this.delBtn.refresh();
    clock.sync(t.serverNow);
    const g = t.game;
    const s = t.settings;
    this.title.replaceChildren(...[
      t.practice ? h('span', { class: 'practice-badge', title: '使用練習籌碼，輸贏不影響真實資金' }, '🤖 練習模式・不影響真實資金') : null,
      h('b', {}, t.name),
      h('span', { class: 'muted' }, ` 每張 ${fmt(s.stake)} · 買入 ${fmt(s.minBuyIn)}~${fmt(s.maxBuyIn)}${s.allowFlush ? '' : ' · 無同花'}${s.bombs ? ' · 鐵支可炸' : ''}`),
    ].filter(Boolean));

    // 音效 / 狀態轉換
    if (g && g.id !== this.prevGameId) {
      this.selected.clear();
      this.hintIdx = -1;
      if (t.me && t.me.inGame) {
        sound.card();
        for (let k = 0; k < 5; k++) sound.flip(0.1 + k * 0.12);
      }
    }
    if (g && g.trick.length !== this.prevTrickLen && g.trick.length && g.id === this.prevGameId) {
      const last = g.trick[g.trick.length - 1];
      if (!last.pass) last.cards.forEach((c, k) => sound.flip(k * 0.09));
    }
    if (t.me && t.me.myTurn && (this.prevTurn !== g.turn || this.prevTrickLen !== g.trick.length)) {
      if (this.prevTurn !== g.turn) { sound.turn(); buzz([90, 60, 90]); notifyTurn(); }
    }
    if (t.results && t.results !== this.prevResults && this.prevResults !== undefined && t.results.gameId !== this.prevResultId) {
      this.prevResultId = t.results.gameId;
      if (t.me && t.results.winner.seat === t.me.seat) sound.win();
      this.scheduleAutoReady();
    }
    const hintKey = g ? `${g.id}-${g.lastPlay ? g.lastPlay.cards.join() : 'lead'}-${g.turn}` : null;
    if (hintKey !== this.hintKey) { this.hintKey = hintKey; this.hintIdx = -1; }

    if (t.me) {
      const hand = new Set(t.me.hand);
      for (const c of [...this.selected]) if (!hand.has(c)) this.selected.delete(c);
    } else this.selected.clear();

    // 剛看完一局結束：輸家的籌碼飛向贏家
    const justEnded = !g && t.results && this.prevGameId === t.results.gameId;

    this.renderSeats(t);
    this.renderCenter(t);
    this.renderHand(t);
    this.side.updateLog(t.log);

    if (justEnded) {
      const box = (i) => this.fx.pointOf(this.seatsEl.querySelector(`.b2-seat[data-seat="${i}"] .seat-box`));
      const r = t.results;
      r.losers.forEach((l, k) => {
        if (l.pay > 0) this.fx.fly(box(l.seat), box(r.winner.seat), { count: chipCount(l.pay, t.settings.stake * 3), delay: 300 + k * 200, duration: 700 });
      });
      [0.3, 0.45, 0.6].forEach((d) => sound.chip(d));
    }

    this.prevGameId = g ? g.id : null;
    this.prevTurn = g ? g.turn : null;
    this.prevTrickLen = g ? g.trick.length : 0;
    this.prevResults = t.results;
  }

  scheduleAutoReady() {
    clearTimeout(this.autoReadyTimer);
    if (!this.autoReady) return;
    this.autoReadyTimer = setTimeout(() => {
      const t = this.t;
      if (this.autoReady && t && t.me && !t.game && !t.me.ready && t.me.canReady) act('bigtwo:ready', { value: true });
    }, 3000);
  }

  renderSeats(t) {
    const n = t.seats.length;
    const anchor = t.me ? t.me.seat : 0;
    const g = t.game;
    const positions = POSITIONS[n] || POSITIONS[4];
    this.felt.classList.toggle('portrait', this.felt.clientHeight > this.felt.clientWidth);
    const out = [];
    t.seats.forEach((p, i) => {
      const rel = (i - anchor + n) % n;
      const pos = positions[rel];
      if (!p) {
        out.push(h('div', { class: `b2-seat pos-${pos} empty` },
          t.me ? h('div', { class: 'seat-empty' }, '空位')
            : h('button', { class: 'btn sit-btn', onclick: () => this.sitDialog(i) }, `坐下 #${i + 1}`)));
        return;
      }
      const isTurn = g && g.turn === i;
      const isMe = t.me && t.me.seat === i;
      let status = '';
      if (g && p.inGame) status = p.lastAction || '';
      else if (!g) status = p.ready ? '✔ 已準備' : '未準備';
      if (!g && !p.inGame && t.results) {
        if (t.results.winner.seat === i) status = `🏆 +${fmt(t.results.winner.gain)}`;
        const l = t.results.losers.find((x) => x.seat === i);
        if (l) status = `-${fmt(l.pay)}` + (p.ready ? ' ✔' : '');
      }
      const backs = [];
      if (!isMe && p.inGame) {
        for (let k = 0; k < Math.min(p.cardCount, 13); k++) backs.push(h('div', { class: 'card back xs' }));
      }
      out.push(h('div', { class: `b2-seat pos-${pos} ${isTurn ? 'active' : ''} ${isMe ? 'me' : ''} ${p.ready && !g ? 'ready' : ''}`, dataset: { seat: i } },
        h('div', { class: 'seat-box' },
          h('div', { class: `avatar ${p.bot ? 'bot' : ''}` }, p.bot ? '🤖' : p.name.slice(0, 1).toUpperCase()),
          h('div', { class: 'seat-info' },
            h('div', { class: 'seat-name' }, p.name, p.online === false ? h('span', { class: 'offline' }, ' 斷線') : null),
            h('div', { class: 'seat-stack' }, fmt(p.stack))),
          p.inGame ? h('div', { class: `card-count ${p.cardCount <= 3 ? 'low' : ''}` }, `${p.cardCount} 張`) : null,
          h('div', { class: 'timer-bar' }, h('i'))),
        backs.length ? h('div', { class: 'mini-backs' }, backs) : null,
        h('div', { class: 'seat-tags' },
          status ? h('span', { class: `seat-status ${status === '過' ? 'pass' : ''}` }, status) : null,
          p.auto ? h('span', { class: 'seat-status auto' }, '託管') : null,
          p.leaving ? h('span', { class: 'seat-status' }, '離座中') : null)));
    });
    this.seatsEl.replaceChildren(...out);
  }

  renderCenter(t) {
    const g = t.game;
    const nameOf = (seat) => (t.seats[seat] ? t.seats[seat].name : '?');
    if (g) {
      const parts = [];
      if (g.lastPlay) {
        parts.push(h('div', { class: 'b2-last' },
          h('div', { class: 'b2-cards' }, g.lastPlay.cards.map((c, k) => flipIn(cardEl(c, 'lg'), `p${g.id}:${c}`, k * 90))),
          h('div', { class: 'b2-label' }, h('b', {}, nameOf(g.lastPlay.seat)), ` 出 ${g.lastPlay.name}`)));
      } else {
        parts.push(h('div', { class: 'b2-free' }, `${nameOf(g.turn)} 自由出牌`,
          g.mustInclude ? h('div', { class: 'muted' }, `第一手必須包含 ${cardText(g.mustInclude)}`) : null));
      }
      const recent = g.trick.slice(-6).map((x) => h('span', { class: 'trick-item' },
        nameOf(x.seat), x.pass ? '：過' : `：${x.name}`));
      if (recent.length) parts.push(h('div', { class: 'trick-log' }, recent));
      this.centerEl.replaceChildren(...parts);
      return;
    }
    const parts = [];
    if (t.results) {
      const r = t.results;
      parts.push(h('div', { class: 'b2-results' },
        h('div', { class: 'res-title' }, '🏆 ', h('b', {}, r.winner.name), ' 獲勝！ ', h('span', { class: 'gold' }, `+${fmt(r.winner.gain)}`)),
        r.losers.map((l) => h('div', { class: 'res-row' },
          h('span', { class: 'res-name' }, l.name),
          h('span', {}, `剩 ${l.left} 張${l.mult > 1 ? ` ×${l.mult}` : ''}`),
          h('span', { class: 'neg' }, `-${fmt(l.pay)}`),
          h('div', { class: 'res-cards' }, l.hand.map((c, k) => flipIn(cardEl(c, 'sm'), `r${r.gameId}:${c}`, k * 50)))))));
    }
    const seated = t.seats.filter(Boolean);
    const ready = seated.filter((p) => p.ready).length;
    let msg;
    if (t.startAt) {
      const left = Math.max(0, Math.ceil((t.startAt - clock.now()) / 1000));
      msg = h('div', { class: 'b2-wait' }, `即將開局…`, h('span', { class: 'start-count' }, ` ${left}s`),
        ready < seated.length ? h('div', { class: 'muted small' }, '未準備的玩家將不參加這一局') : null);
    } else if (seated.length < 2) msg = h('div', { class: 'b2-wait' }, '等待玩家入座（2~4 人）');
    else msg = h('div', { class: 'b2-wait' }, `已準備 ${ready} / ${seated.length}`, h('div', { class: 'muted small' }, '所有人準備後開局；至少 2 人準備 15 秒後也會開局'));
    parts.push(msg);
    this.centerEl.replaceChildren(...parts);
  }

  sortedHand(hand) {
    return this.sortMode === 'suit' ? R.sortBySuit(hand) : R.sortCards(hand);
  }

  renderHand(t) {
    const me = t.me;
    if (!me) {
      this.handArea.replaceChildren(h('div', { class: 'action-hint' },
        t.practice ? '🤖 點空位「坐下」繼續練習（練習籌碼免費）' : '👀 觀戰中 — 點選空位「坐下」加入牌局。',
        t.practice ? null : h('span', { class: 'muted' }, ` 你的籌碼：${fmt(state.me ? state.me.chips : 0)}`)));
      return;
    }
    const g = t.game;
    const utils = h('div', { class: 'util-btns' },
      g && me.inGame ? h('button', { class: `btn small ${me.auto ? 'primary' : 'ghost'}`, onclick: () => act('bigtwo:auto', { value: !me.auto }) }, me.auto ? '取消託管' : '託管') : null,
      !(g && me.inGame) ? h('button', { class: 'btn small ghost', onclick: () => this.topUpDialog() }, '補充籌碼') : null,
      h('button', { class: 'btn small ghost danger-text', onclick: () => this.stand() }, '離座'));

    if (!g || !me.inGame) {
      const readyBtn = h('button', {
        class: `btn ${me.ready ? '' : 'primary'} big`,
        disabled: !!g || (!me.ready && !me.canReady),
        onclick: () => act('bigtwo:ready', { value: !me.ready }),
      }, g ? '牌局進行中…' : (me.ready ? '取消準備' : '準備'));
      const autoChk = h('label', { class: 'pre' }, h('input', {
        type: 'checkbox',
        checked: this.autoReady,
        onchange: (e) => {
          this.autoReady = e.target.checked;
          localStorage.setItem('b2autoready', this.autoReady ? '1' : '0');
          if (this.autoReady) this.scheduleAutoReady();
        },
      }), '每局結束自動準備');
      this.handArea.replaceChildren(h('div', { class: 'b2-bottom' },
        h('div', { class: 'my-info' }, '桌上籌碼 ', h('b', { class: 'gold' }, fmt(me.stack)),
          me.stack < t.minToPlay ? h('div', { class: 'bad small' }, `至少 ${fmt(t.minToPlay)} 才能開局`) : null),
        h('div', { class: 'b2-ready' }, readyBtn, autoChk),
        utils));
      return;
    }

    // 手牌（點一下選/取消；手機上可以用手指滑過多張牌一次選起來）
    const cards = this.sortedHand(me.hand).map((c, k) => {
      const el = cardEl(c, `hand ${this.selected.has(c) ? 'selected' : ''} ${g.mustInclude === c && me.myTurn ? 'must' : ''}`);
      flipIn(el, `d${g.id}:${c}`, 150 + k * 45); // 發牌時由左到右依序翻開
      return el;
    });

    const sel = [...this.selected];
    const combo = sel.length ? R.classify(sel, this.opts) : null;
    let verdict = '';
    let canPlay = false;
    if (sel.length) {
      if (!combo) verdict = '✘ 不是合法牌型';
      else if (g.mustInclude && !sel.includes(g.mustInclude)) verdict = `✘ 必須包含 ${cardText(g.mustInclude)}`;
      else if (g.lastPlay && !R.beats(combo, g.lastPlay.combo, this.opts)) verdict = '✘ 壓不過';
      else { verdict = '✔ 可以出'; canPlay = me.myTurn; }
    }
    const selInfo = h('div', { class: 'sel-info' },
      sel.length ? [`已選 ${sel.length} 張`, combo ? `：${combo.name} ` : ' ', h('span', { class: canPlay || verdict.startsWith('✔') ? 'good' : 'bad' }, verdict)]
        : (me.myTurn ? (me.leading ? '輪到你自由出牌！' : '輪到你了！出牌或過') : '等待其他玩家…'));

    this.countdownEl = h('div', { class: 'countdown' });
    const controls = h('div', { class: 'b2-controls' },
      me.myTurn ? this.countdownEl : null,
      h('button', { class: 'btn primary', disabled: !canPlay, onclick: () => this.play() }, '出牌'),
      h('button', { class: 'btn', disabled: !me.myTurn || me.leading, onclick: () => this.pass() }, '過'),
      h('button', { class: 'btn ghost', disabled: !me.myTurn, onclick: () => this.hint() }, '提示'),
      h('button', { class: 'btn ghost', onclick: () => { this.selected.clear(); this.renderHand(this.t); } }, '重選'),
      h('button', {
        class: 'btn ghost',
        onclick: () => {
          this.sortMode = this.sortMode === 'rank' ? 'suit' : 'rank';
          localStorage.setItem('b2sort', this.sortMode);
          this.renderHand(this.t);
        },
      }, this.sortMode === 'rank' ? '依花色排' : '依點數排'));

    const handEl = h('div', { class: `b2-hand ${me.myTurn ? 'my-turn' : ''}` }, cards);
    handEl.style.setProperty('--n', cards.length);
    this.bindHandGestures(handEl);
    this.handArea.replaceChildren(
      handEl,
      h('div', { class: 'b2-bottom' },
        h('div', { class: 'my-info' }, '桌上籌碼 ', h('b', { class: 'gold' }, fmt(me.stack)), selInfo),
        this.comboBar(t),
        controls, utils));
  }

  // ---------------- 牌型快捷鍵 ----------------
  // 算出手上有哪些牌型（輪到你時只算「壓得過、而且合規定」的），結果快取起來
  comboGroups(t) {
    const g = t.game;
    const me = t.me;
    const current = me.myTurn && g.lastPlay ? g.lastPlay.combo : null;
    const must = me.myTurn ? g.mustInclude : null;
    const key = [me.hand.join(), current ? `${current.type}:${current.key}` : 'lead', must || '', this.opts.allowFlush, this.opts.bombs].join('|');
    if (this.comboCache && this.comboCache.key === key) return this.comboCache.groups;
    const groups = new Map();
    for (const p of R.findPlays(me.hand, current, this.opts, must)) {
      if (p.combo.type === 'single') continue; // 單張直接點牌就好
      if (!groups.has(p.combo.type)) groups.set(p.combo.type, []);
      groups.get(p.combo.type).push(p); // 已經由小到大排好
    }
    this.comboCache = { key, groups };
    return groups;
  }

  comboBar(t) {
    const groups = this.comboGroups(t);
    const order = ['pair', 'triple', 'straight', 'flush', 'fullhouse', 'fourkind', 'straightflush'];
    const selKey = [...this.selected].sort().join();
    const btns = order.filter((type) => groups.has(type)).map((type) => {
      const list = groups.get(type);
      const active = list.some((p) => [...p.cards].sort().join() === selKey);
      return h('button', {
        class: `btn small combo-btn ${active ? 'active' : ''}`,
        title: `幫你選好${R.TYPE_NAMES[type]}，再按一次換下一組`,
        onclick: () => this.pickCombo(type),
      }, R.TYPE_NAMES[type], list.length > 1 ? h('span', { class: 'combo-count' }, list.length) : null);
    });
    if (!btns.length) {
      const g = t.game;
      const following = t.me.myTurn && g.lastPlay;
      return h('div', { class: 'b2-combos empty' }, following ? '沒有能壓過的牌型（單張可以直接點牌或按提示）' : '');
    }
    return h('div', { class: 'b2-combos' }, h('span', { class: 'combo-label' }, '快選'), btns);
  }

  // 按一次選最小的一組，再按一次換下一組（由小到大輪流）
  pickCombo(type) {
    const list = this.comboCache && this.comboCache.groups.get(type);
    if (!list || !list.length) return;
    const selKey = [...this.selected].sort().join();
    const cur = list.findIndex((p) => [...p.cards].sort().join() === selKey);
    this.selected = new Set(list[(cur + 1) % list.length].cards);
    this.renderHand(this.t);
  }

  // 選牌手勢：按下的那張決定「選」或「取消」，手指滑過的其他牌都跟著套用
  bindHandGestures(handEl) {
    const cardAt = (x, y) => {
      const el = document.elementFromPoint(x, y);
      const card = el && el.closest ? el.closest('.card') : null;
      return card && card.parentElement === handEl ? card : null;
    };
    const apply = (cardDiv, on) => {
      const code = cardDiv.dataset.card;
      if (on) this.selected.add(code);
      else this.selected.delete(code);
      cardDiv.classList.toggle('selected', on);
    };
    handEl.addEventListener('pointerdown', (e) => {
      const card = e.target.closest && e.target.closest('.card');
      if (!card || card.parentElement !== handEl) return;
      e.preventDefault();
      const on = !this.selected.has(card.dataset.card);
      this.drag = { on, touched: new Set([card.dataset.card]) };
      apply(card, on);
      try { handEl.setPointerCapture(e.pointerId); } catch { /* 略過 */ }
    });
    handEl.addEventListener('pointermove', (e) => {
      if (!this.drag) return;
      const card = cardAt(e.clientX, e.clientY);
      if (!card || this.drag.touched.has(card.dataset.card)) return;
      this.drag.touched.add(card.dataset.card);
      apply(card, this.drag.on);
    });
    const end = () => {
      if (!this.drag) return;
      this.drag = null;
      this.renderHand(this.t); // 更新牌型判斷與按鈕
    };
    handEl.addEventListener('pointerup', end);
    handEl.addEventListener('pointercancel', end);
  }

  async play() {
    const cards = [...this.selected];
    const r = await act('bigtwo:play', { cards });
    if (r) this.selected.clear();
  }

  async pass() {
    const r = await act('bigtwo:pass');
    if (r) this.selected.clear();
  }

  hint() {
    const t = this.t;
    const g = t.game;
    const plays = R.findPlays(t.me.hand, g.lastPlay ? g.lastPlay.combo : null, this.opts, t.me.mustInclude);
    if (!plays.length) {
      toast('沒有可以壓過的牌，只能過', 'info');
      return;
    }
    this.hintIdx = (this.hintIdx + 1) % plays.length;
    this.selected = new Set(plays[this.hintIdx].cards);
    this.renderHand(t);
  }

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
    const room = t.settings.maxBuyIn - t.me.stack;
    if (room <= 0) { toast('已達桌上籌碼上限', 'info'); return; }
    if (t.practice) {
      act('table:topup', { amount: room }).then((r) => r && toast('練習籌碼已補滿', 'success'));
      return;
    }
    chipsDialog({ title: '補充籌碼', min: 1, max: room, confirmLabel: '補充', onConfirm: (amount) => act('table:topup', { amount }) });
  }

  async stand() {
    const me = this.t.me;
    const msg = me.inGame ? '牌局進行中！離座會改為託管，並在本局結束後結算離座。確定嗎？'
      : this.t.practice ? '確定要離座嗎？（練習籌碼不會保留，想再玩點空位就能免費坐下）'
        : `確定要離座嗎？桌上 ${fmt(me.stack)} 籌碼會退回你的籌碼帳戶。`;
    if (await confirmBox('離座', msg, '離座', 'danger')) act('table:stand');
  }

  tick() {
    const t = this.t;
    if (!t) return;
    if (t.game) {
      const pct = timerPercent(t.game.deadline, t.settings.actionTime, clock.now());
      const bar = this.seatsEl.querySelector('.b2-seat.active .timer-bar i');
      if (bar) {
        bar.style.width = pct + '%';
        bar.style.background = pct < 25 ? '#ff5252' : pct < 50 ? '#ffb300' : '#4caf50';
      }
      if (t.me && t.me.myTurn && this.countdownEl) {
        const sec = Math.max(0, Math.ceil((t.game.deadline - clock.now()) / 1000));
        this.countdownEl.textContent = `${sec}s`;
        this.countdownEl.classList.toggle('urgent', sec <= 5);
      }
    } else if (t.startAt) {
      const el = this.centerEl.querySelector('.start-count');
      if (el) el.textContent = ` ${Math.max(0, Math.ceil((t.startAt - clock.now()) / 1000))}s`;
    }
  }
}
