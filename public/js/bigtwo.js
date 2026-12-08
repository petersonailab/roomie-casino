// 大老二桌面
import { h, fmt, cardEl, flipIn, cardText, sound, clock, confirmBox, toast, notifyTurn, buzz, keepAwake } from './util.js';
import { state, act } from './net.js';
import { chipsDialog, deleteRoomButton, SidePanel, QuickChat, ChipFx, chipCount, timerPercent } from './common.js';

const R = window.BigTwoRules;
const POSITIONS = { 2: ['bottom', 'top'], 3: ['bottom', 'right', 'left'], 4: ['bottom', 'right', 'top', 'left'] };
const FINALE_MS = 2200; // 一局結束後，最後一手牌留在桌上多久才顯示結算
// 手機（直式或橫式）：左右兩家出的牌放在名牌下方，跟 CSS 的同一組 media query
const COMPACT_MQ = window.matchMedia('(max-width: 700px), (max-height: 500px)');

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
    // 桌子大小一變（轉向、視窗縮放、下方手牌區變高變矮），就重新決定直式/橫式和出牌區的大小
    this.ro = new ResizeObserver(() => this.layoutFelt());
    this.ro.observe(this.felt);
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
    this.ro.disconnect();
    clearInterval(this.timer);
    clearTimeout(this.autoReadyTimer);
    clearTimeout(this.finaleTimer);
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

    // 剛看完一局結束：最後一手牌先在桌上留一下，接著才換成結算、輸家的籌碼飛向贏家
    const justEnded = !g && t.results && this.prevGameId === t.results.gameId;
    if (g) this.endFinale();
    else if (justEnded) this.startFinale(t);

    this.renderSeats(t);
    this.renderCenter(t);
    this.renderHand(t);
    this.side.updateLog(t.log);

    this.prevGame = g;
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
    }, FINALE_MS + 3000); // 先看完最後一手和結算
  }

  // 一局結束：贏家最後出的那手牌跟這一輪其他人的牌一起留在桌上 FINALE_MS，再換成結算畫面
  startFinale(t) {
    const r = t.results;
    const prev = this.prevGame;
    const lp = r.lastPlay;
    this.endFinale();
    if (!prev || prev.id !== r.gameId || !lp || !lp.cards) {
      this.flyResultChips(t, 300);
      return;
    }
    const last = { seat: lp.seat, cards: lp.cards, name: lp.combo ? lp.combo.name : '', combo: lp.combo };
    this.finale = {
      gameId: r.gameId,
      game: { ...prev, finale: true, turn: -1, mustInclude: null, prevPlay: null, lastPlay: last, trick: [...prev.trick, last] },
    };
    lp.cards.forEach((c, k) => sound.flip(k * 0.09));
    this.finaleTimer = setTimeout(() => {
      this.finale = null;
      const now = this.t;
      if (!now || now.game || !now.results || now.results.gameId !== r.gameId) return;
      this.renderSeats(now);
      this.renderCenter(now);
      this.flyResultChips(now, 150);
    }, FINALE_MS);
  }

  endFinale() {
    clearTimeout(this.finaleTimer);
    this.finale = null;
  }

  // 結算：輸家的籌碼飛向贏家
  flyResultChips(t, delay) {
    const box = (i) => this.fx.pointOf(this.seatsEl.querySelector(`.b2-seat[data-seat="${i}"] .seat-box`));
    const r = t.results;
    r.losers.forEach((l, k) => {
      if (l.pay > 0) this.fx.fly(box(l.seat), box(r.winner.seat), { count: chipCount(l.pay, t.settings.stake * 3), delay: delay + k * 200, duration: 700 });
    });
    [0, 0.15, 0.3].forEach((d) => sound.chip(delay / 1000 + d));
  }

  // 畫面上的牌局：一局剛結束時，最後一手牌在桌上多留一下（finale），之後才換成結算
  viewGame(t) {
    if (t.game) return t.game;
    const f = this.finale;
    return f && t.results && f.gameId === t.results.gameId ? f.game : null;
  }

  renderSeats(t) {
    const n = t.seats.length;
    const anchor = t.me ? t.me.seat : 0;
    const g = this.viewGame(t);
    const positions = POSITIONS[n] || POSITIONS[4];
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
      // 牌局中出的牌、「過」都放在每個人面前（zone），標籤只在牌局外顯示準備狀態和輸贏
      let status = '';
      if (!g) status = p.ready ? '✔ 已準備' : '未準備';
      if (!g && !p.inGame && t.results) {
        if (t.results.winner.seat === i) status = `🏆 +${fmt(t.results.winner.gain)}`;
        const l = t.results.losers.find((x) => x.seat === i);
        if (l) status = `-${fmt(l.pay)}` + (p.ready ? ' ✔' : '');
      }
      out.push(h('div', { class: `b2-seat pos-${pos} ${isTurn ? 'active' : ''} ${isMe ? 'me' : ''} ${p.ready && !g ? 'ready' : ''}`, dataset: { seat: i, pos } },
        h('div', { class: 'seat-box' },
          h('div', { class: `avatar ${p.bot ? 'bot' : ''}` }, p.bot ? '🤖' : p.name.slice(0, 1).toUpperCase()),
          h('div', { class: 'seat-info' },
            h('div', { class: 'seat-name' }, p.name, p.online === false ? h('span', { class: 'offline' }, ' 斷線') : null),
            h('div', { class: 'seat-stack' }, fmt(p.stack))),
          p.inGame ? h('div', { class: `card-count ${p.cardCount <= 3 ? 'low' : ''}` }, `${p.cardCount} 張`) : null,
          h('div', { class: 'timer-bar' }, h('i'))),
        h('div', { class: 'seat-tags' },
          status ? h('span', { class: 'seat-status' }, status) : null,
          p.auto ? h('span', { class: 'seat-status auto' }, '託管') : null,
          p.leaving ? h('span', { class: 'seat-status' }, '離座中') : null),
        this.zoneFor(g, i, pos, isMe)));
    });
    this.seatsEl.replaceChildren(...out);
    this.layoutFelt();
  }

  layoutFelt() {
    if (!this.t) return;
    this.felt.classList.toggle('portrait', this.felt.clientHeight > this.felt.clientWidth);
    this.fitZones();
  }

  // 出牌區的牌要多大、放哪裡：照現在的桌面大小和名牌位置，假設每個人都出 5 張（最寬最高的情況），
  // 找出彼此不重疊、不壓到別人名牌、也不超出桌面的最大尺寸，設成 --zw 給 CSS 用。
  // 放法（felt 上的 class，CSS 照著擺）：
  //   一般：上下家的牌在名牌前面（往桌子中間），左右家的牌在名牌旁邊
  //   narrow（手機、直式）：左右家的牌改放在名牌下方
  //   beside（矮又寬的螢幕）：上下家的牌改放在名牌右邊，不用上下搶中間那一條
  fitZones() {
    const felt = this.felt;
    const narrow = felt.classList.contains('portrait') || COMPACT_MQ.matches;
    if (!felt.clientWidth) return;
    const cs = getComputedStyle(felt);
    const num = (k, d) => { const v = parseFloat(cs.getPropertyValue(k)); return Number.isFinite(v) ? v : d; };
    const gap = num('--zgap', 8); // 名牌和出牌區的距離（上下）
    const side = num('--zside', 10); // 名牌和出牌區的距離（左右）
    const lab = num('--zlab', 20); // 牌型標籤佔的高度
    const labk = num('--zlabk', 0); // 標籤往上蓋住牌的比例（乘上牌寬）
    const labW = num('--zlabw', 64); // 標籤放在牌右邊時大約的寬度
    const maxW = num('--zmax', 72);
    const minW = 22;
    const f = felt.getBoundingClientRect();
    const ox = f.left + felt.clientLeft;
    const oy = f.top + felt.clientTop;
    const W = felt.clientWidth;
    const H = felt.clientHeight;
    const seats = [...this.seatsEl.querySelectorAll('.b2-seat')].map((el) => {
      const r = el.getBoundingClientRect();
      return { pos: el.dataset.pos, empty: el.classList.contains('empty'), s: { l: r.left - ox, t: r.top - oy, r: r.right - ox, b: r.bottom - oy } };
    });
    // 跟 CSS 的 .b2-zone.pos-* 規則一樣的位置
    const zoneAt = (mode, { pos, s }, w) => {
      const zw = 3 * w; // 5 張牌、每張疊一半
      const zh = 1.4 * w + lab - labk * w;
      const cx = (s.l + s.r) / 2;
      const cy = (s.t + s.b) / 2;
      if (mode === 'beside' && (pos === 'top' || pos === 'bottom')) {
        const bw = zw + 6 + labW;
        return { l: s.r + side, r: s.r + side + bw, t: cy - 0.7 * w, b: cy + 0.7 * w };
      }
      if (pos === 'top') return { l: cx - zw / 2, r: cx + zw / 2, t: s.b + gap, b: s.b + gap + zh };
      if (pos === 'bottom') return { l: cx - zw / 2, r: cx + zw / 2, t: s.t - gap - zh, b: s.t - gap };
      if (mode === 'narrow') {
        return pos === 'left' ? { l: s.l, r: s.l + zw, t: s.b + gap, b: s.b + gap + zh }
          : { l: s.r - zw, r: s.r, t: s.b + gap, b: s.b + gap + zh };
      }
      return pos === 'left' ? { l: s.r + side, r: s.r + side + zw, t: cy - zh / 2, b: cy + zh / 2 }
        : { l: s.l - side - zw, r: s.l - side, t: cy - zh / 2, b: cy + zh / 2 };
    };
    const hit = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
    const fits = (mode, w) => {
      const zones = seats.filter((x) => !x.empty).map((x) => ({ x, z: zoneAt(mode, x, w) }));
      return zones.every(({ x, z }) => z.l >= 0 && z.t >= 0 && z.r <= W && z.b <= H
        && zones.every((o) => o.x === x || !hit(z, o.z))
        && seats.every((o) => o === x || !hit(z, o.s)));
    };
    const best = (mode) => {
      if (fits(mode, maxW)) return maxW;
      let lo = minW;
      let hi = maxW;
      for (let k = 0; k < 8; k++) { const mid = (lo + hi) / 2; if (fits(mode, mid)) lo = mid; else hi = mid; }
      return lo;
    };
    let mode = narrow ? 'narrow' : 'wide';
    let w = best(mode);
    if (!narrow && w < 40) {
      const b = best('beside');
      if (b > w + 4) { mode = 'beside'; w = b; }
    }
    felt.classList.toggle('narrow', mode === 'narrow');
    felt.classList.toggle('beside', mode === 'beside');
    felt.style.setProperty('--zw', `${Math.floor(w)}px`);
  }

  // 每個人面前：這一輪最後出的牌（目前最大的那手會亮起來，被壓過的淡一點）或「過」，
  // 一直留到這一輪結束；大家都過之後，最後那手牌淡淡留著，直到下一手出牌
  zoneFor(g, i, pos, isMe) {
    if (!g || !g.players.includes(i)) return null;
    let entry = null;
    for (let k = g.trick.length - 1; k >= 0; k--) if (g.trick[k].seat === i) { entry = g.trick[k]; break; }
    const cls = `b2-zone pos-${pos} ${isMe ? 'mine' : ''}`;
    // 一張牌一局只會出一次：用「局數 + 牌」當動畫的 key，重畫、變淡都不會再翻一次
    const cards = (list) => h('div', { class: 'b2-cards' }, list.map((c, k) => flipIn(cardEl(c, 'zone'), `z${g.id}:${c}`, k * 70)));
    if (entry && entry.pass) {
      // 這一輪第一手的牌一局只會出現一次，拿來分辨是哪一輪的「過」
      const trickKey = `${g.trick[0].cards ? g.trick[0].cards.join('') : ''}:${g.trick.indexOf(entry)}`;
      return h('div', { class: `${cls} pass` }, flipIn(h('div', { class: 'b2-pass' }, '過'), `zp${g.id}:${trickKey}`));
    }
    if (entry) {
      const top = g.lastPlay && g.lastPlay.seat === i && g.lastPlay.cards.join() === entry.cards.join();
      return h('div', { class: `${cls} ${top ? 'top' : 'beaten'}` },
        cards(entry.cards),
        h('div', { class: 'b2-zone-label' }, top && g.finale ? `🏆 ${entry.name}・出完了` : entry.name));
    }
    if (!g.lastPlay && g.prevPlay && g.prevPlay.seat === i) {
      return h('div', { class: `${cls} prev` },
        cards(g.prevPlay.cards),
        h('div', { class: 'b2-zone-label' }, `${g.prevPlay.name}・沒人要`));
    }
    return null;
  }

  renderCenter(t) {
    // 牌局中（和一局剛結束、最後一手還留在桌上時）桌子中間保持空的：
    // 出的牌都在每個人面前，輪到誰看發光的名牌，自己的提示在手牌區
    if (this.viewGame(t)) {
      this.centerEl.replaceChildren();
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
        : me.myTurn ? (me.leading ? (g.mustInclude ? `輪到你先出！要包含 ${cardText(g.mustInclude)}` : '輪到你自由出牌！') : '輪到你了！出牌或過')
          : `${t.seats[g.turn] ? t.seats[g.turn].name : '其他玩家'} ${g.mustInclude ? '先出' : g.lastPlay ? '出牌中' : '自由出牌'}…`);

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

  // 牌型快選：七種牌型固定排好（位置不會跳），手上沒有的（或輪到你但壓不過的）反灰
  comboBar(t) {
    const groups = this.comboGroups(t);
    const order = ['pair', 'triple', 'straight', 'flush', 'fullhouse', 'fourkind', 'straightflush']
      .filter((type) => this.opts.allowFlush || (type !== 'flush' && type !== 'straightflush'));
    const selKey = [...this.selected].sort().join();
    const btns = order.map((type) => {
      const list = groups.get(type) || [];
      const active = list.some((p) => [...p.cards].sort().join() === selKey);
      return h('button', {
        class: `btn small combo-btn ${active ? 'active' : ''}`,
        disabled: !list.length,
        title: list.length ? `幫你選好${R.TYPE_NAMES[type]}，再按一次換下一組` : `沒有能出的${R.TYPE_NAMES[type]}`,
        onclick: () => this.pickCombo(type),
      }, R.TYPE_NAMES[type], list.length > 1 ? h('span', { class: 'combo-count' }, list.length) : null);
    });
    const g = t.game;
    const single = t.me.myTurn && g.lastPlay && g.lastPlay.cards.length === 1;
    return h('div', { class: 'b2-combos' }, h('span', { class: 'combo-label' }, single ? '單張直接點牌' : '快選'), btns);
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
