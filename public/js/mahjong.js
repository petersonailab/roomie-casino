// 麻將桌面（台灣十六張）
import { h, fmt, fmtWan, sound, clock, confirmBox, toast, notifyTurn, buzz, keepAwake } from './util.js';
import { state, act } from './net.js';
import { chipsDialog, deleteRoomButton, SidePanel, QuickChat, ChipFx, chipCount, timerPercent } from './common.js';
import { tileEl, backEl } from './tiles.js';

const M = window.MahjongRules;
const WIND = { E: '東', S: '南', W: '西', N: '北' };
const POS = ['bottom', 'right', 'top', 'left']; // 自己、下家、對家、上家
const ACTION_NAME = { win: '胡', pung: '碰', kong: '槓', chow: '吃', pass: '過' };
const wan = (n) => (n >= 10_000 && n % 10_000 === 0 ? `${(n / 10_000).toLocaleString('en-US')}萬` : fmt(n));

export class MahjongView {
  constructor(container, roomId) {
    this.container = container;
    this.roomId = roomId;
    this.side = new SidePanel();
    this.selected = -1; // 選中的手牌（排好的順序裡第幾張）
    this.autoReady = localStorage.getItem('mjautoready') === '1';
    this.prevGameId = null;
    this.prevDiscardKey = null;
    this.prevTurnKey = null;
    this.prevClaimKey = null;
    this.prevResultId = null;
    this.mount();
    this.timer = setInterval(() => this.tick(), 100);
    keepAwake(true); // 打牌時螢幕不要自動關掉
  }

  mount() {
    this.delBtn = deleteRoomButton(this.roomId, () => (this.t ? this.t.name : '這個房間'));
    this.title = h('div', { class: 'table-title' });
    this.areas = {};
    for (const pos of POS) this.areas[pos] = h('div', { class: `mj-area mj-${pos}` });
    this.centerEl = h('div', { class: 'mj-center' });
    this.felt = h('div', { class: 'felt mahjong-felt' },
      this.areas.top, this.areas.left, this.centerEl, this.areas.right, this.areas.bottom);
    this.fx = new ChipFx(this.felt);
    this.quick = new QuickChat(this.felt);
    this.handArea = h('div', { class: 'mj-hand-area' });
    this.el = h('div', { class: 'table-page mahjong-page' },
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
        ? '牌局進行中！離開會改為託管，並在這一局結束後離座結算。確定嗎？'
        : '離開房間會離座，桌上籌碼會退回你的籌碼帳戶。確定嗎？';
      if (!(await confirmBox('離開房間', msg, '離座並離開', 'danger'))) return;
      await act('table:stand');
    }
    await act('room:leave');
    location.hash = '#/lobby';
  }

  destroy() {
    clearInterval(this.timer);
    clearTimeout(this.autoReadyTimer);
    this.side.destroy();
    this.quick.destroy();
    keepAwake(false);
  }

  nameOf(seat) {
    const p = this.t && this.t.seats[seat];
    return p ? p.name : '?';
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
      h('span', { class: 'muted' }, ` 底 ${wan(s.base)} / 台 ${wan(s.perTai)} · 買入 ${wan(s.minBuyIn)}~${wan(s.maxBuyIn)}`),
    ].filter(Boolean));

    // 音效
    if (g && g.id !== this.prevGameId) {
      this.selected = -1;
      if (t.me && t.me.inGame) { sound.card(); for (let k = 0; k < 4; k++) sound.flip(0.1 + k * 0.12); }
    }
    const discardKey = g && g.lastDiscard ? `${g.id}:${g.lastDiscard.seat}:${t.seats[g.lastDiscard.seat]?.discards.length}` : null;
    if (discardKey && discardKey !== this.prevDiscardKey) sound.flip();
    const turnKey = g && g.phase === 'turn' ? `${g.id}:${g.turn}:${t.seats[g.turn]?.handCount}` : null;
    if (t.me && t.me.myTurn && turnKey !== this.prevTurnKey) {
      this.selected = -1;
      if (!this.prevTurnKey || !this.prevTurnKey.startsWith(`${g.id}:${g.turn}:`)) { sound.turn(); buzz([90, 60, 90]); notifyTurn(); }
    }
    const claimKey = t.me && t.me.claim && !t.me.claim.responded ? `${g.id}:${t.me.claim.from}:${t.me.claim.tile}:${t.seats[t.me.claim.from]?.discards.length}` : null;
    if (claimKey && claimKey !== this.prevClaimKey) { sound.turn(); buzz([60, 40, 60]); }
    let justEnded = false;
    if (t.results && t.results.gameId !== this.prevResultId) {
      if (this.prevResultId !== null || this.prevGameId === t.results.gameId) {
        justEnded = this.prevGameId === t.results.gameId;
        if (t.results.kind === 'win' && t.me && t.results.winner.seat === t.me.seat) sound.win();
        this.scheduleAutoReady();
      }
      this.prevResultId = t.results.gameId;
    }
    this.felt.classList.toggle('ended', !g && !!t.results);
    this.renderSeats(t);
    this.renderCenter(t);
    this.renderHand(t);
    this.side.updateLog(t.log);

    // 結算：付錢的人的籌碼飛向贏家
    if (justEnded && t.results.kind === 'win') {
      const r = t.results;
      const plate = (i) => this.fx.pointOf(this.felt.querySelector(`.mj-area[data-seat="${i}"] .mj-plate`));
      r.payments.forEach((p, k) => {
        if (p.pay > 0) this.fx.fly(plate(p.seat), plate(r.winner.seat), { count: chipCount(p.pay, s.base), delay: 300 + k * 180, duration: 700 });
      });
      [0.3, 0.45, 0.6].forEach((d) => sound.chip(d));
    }

    this.prevGameId = g ? g.id : null;
    this.prevDiscardKey = discardKey;
    this.prevTurnKey = turnKey;
    this.prevClaimKey = claimKey;
  }

  scheduleAutoReady() {
    clearTimeout(this.autoReadyTimer);
    if (!this.autoReady) return;
    this.autoReadyTimer = setTimeout(() => {
      const t = this.t;
      if (this.autoReady && t && t.me && !t.game && !t.me.ready && t.me.canReady) act('mahjong:ready', { value: true });
    }, 3500);
  }

  // ---------------- 四個座位 ----------------
  renderSeats(t) {
    const anchor = t.me ? t.me.seat : 0;
    for (let rel = 0; rel < 4; rel++) {
      const i = (anchor + rel) % 4;
      this.renderArea(POS[rel], i, t);
    }
  }

  renderArea(pos, i, t) {
    const area = this.areas[pos];
    area.dataset.seat = i;
    const p = t.seats[i];
    const g = t.game;
    if (!p) {
      let content;
      if (!t.me) content = h('button', { class: 'btn sit-btn', onclick: () => this.sitDialog(i) }, `坐下 #${i + 1}`);
      else if (!g && (t.practice || t.settings.bots)) {
        content = h('button', { class: 'btn small mj-addbot', onclick: () => act('mahjong:addBot', { seat: i }) }, '＋ 電腦補位');
      } else content = h('div', { class: 'seat-empty' }, '空位');
      area.className = `mj-area mj-${pos} empty`;
      area.replaceChildren(h('div', { class: 'mj-empty' }, content));
      return;
    }
    const isMe = t.me && t.me.seat === i;
    // 這局結束：攤牌（換人坐了就不顯示）
    const last = !g && t.results && t.results.table ? t.results.table[i] : null;
    const fin = last && last.name === p.name ? last : null;
    const wind = g ? p.wind : fin ? fin.wind : null;
    const dealer = g ? g.dealer === i : t.next && t.next.dealer === i;
    const active = g && ((g.phase === 'turn' && g.turn === i) || (g.phase === 'claim' && g.claimKind === 'robkong' && g.turn === i));
    area.className = `mj-area mj-${pos} ${active ? 'active' : ''} ${isMe ? 'me' : ''}`;

    // 名牌
    const tags = [];
    if (g && p.lastAction) tags.push(h('span', { class: 'seat-status' }, p.lastAction));
    if (!g && fin) {
      const d = fin.delta;
      if (d) tags.push(h('span', { class: `seat-status ${d > 0 ? 'won' : ''}` }, `${d > 0 ? '+' : ''}${fmt(d)}`));
    }
    if (!g) tags.push(h('span', { class: `seat-status ${p.ready ? 'ready-tag' : 'pass'}` }, p.ready ? '✔ 準備' : '未準備'));
    if (p.auto) tags.push(h('span', { class: 'seat-status auto' }, '託管'));
    if (p.leaving) tags.push(h('span', { class: 'seat-status' }, '離座中'));
    const kick = !g && t.me && p.bot && !t.practice
      ? h('button', { class: 'icon-btn mj-kick', title: '請電腦離開', onclick: () => act('mahjong:removeBot', { seat: i }) }, '✕') : null;
    const plate = h('div', { class: 'mj-plate' },
      wind ? h('span', { class: `mj-wind ${dealer ? 'dealer' : ''}` }, WIND[wind]) : null,
      h('div', { class: 'mj-pinfo' },
        h('div', { class: 'mj-pname' }, p.bot && !p.name.startsWith('🤖') ? '🤖 ' : '', p.name, p.online === false ? h('span', { class: 'offline' }, ' 斷線') : null),
        h('div', { class: 'mj-pstack', title: fmt(p.stack) }, fmtWan(p.stack),
          dealer ? h('span', { class: 'mj-dealer' }, g && g.streak ? `莊 連${g.streak}` : '莊') : null)),
      kick,
      h('div', { class: 'timer-bar' }, h('i')));

    // 吃碰槓、花、牌背、河
    const melds = (fin ? fin.melds : p.melds).map((m) => this.meldEl(m, isMe || !!fin));
    const flowers = (fin ? fin.flowers : p.flowers).map((f) => tileEl(f, 'sm'));
    let hidden = null;
    if (fin) hidden = h('div', { class: 'mj-reveal' }, M.sortTiles(fin.hand).map((x) => tileEl(x, 'sm')));
    else if (g && p.inGame && !isMe) {
      hidden = h('div', { class: 'mj-hidden' },
        h('div', { class: 'mj-backs' }, Array.from({ length: Math.min(p.handCount, 17) }, () => backEl('xs'))),
        h('span', { class: 'mj-count' }, `${p.handCount}`));
    }
    const discards = fin ? fin.discards : p.discards;
    const lastHere = g && g.lastDiscard && g.lastDiscard.seat === i;
    const river = h('div', { class: 'mj-river' }, discards.map((x, k) =>
      tileEl(x, `river ${lastHere && k === discards.length - 1 ? 'last' : ''}`)));
    const extras = h('div', { class: 'mj-extras' },
      melds.length ? h('div', { class: 'mj-melds' }, melds) : null,
      flowers.length ? h('div', { class: 'mj-flowers' }, flowers) : null,
      hidden);
    area.replaceChildren(h('div', { class: 'mj-head' }, plate,
      tags.length ? h('div', { class: 'seat-tags mj-tags' }, tags) : null, extras), river);
  }

  meldEl(m, open) {
    let tiles;
    if (m.concealed && (!open || !m.tiles)) tiles = [backEl('sm'), backEl('sm'), backEl('sm'), backEl('sm')];
    else if (m.concealed) tiles = [backEl('sm'), tileEl(m.tiles[1], 'sm'), tileEl(m.tiles[2], 'sm'), backEl('sm')];
    else {
      // 吃碰來的那張橫著放一點，看得出是誰打的
      let marked = false;
      tiles = m.tiles.map((x) => {
        const cls = !marked && m.claimed === x ? 'sm claimed' : 'sm';
        if (cls.includes('claimed')) marked = true;
        return tileEl(x, cls);
      });
    }
    return h('div', { class: `mj-meld ${m.type}` }, tiles);
  }

  // ---------------- 中間：牌局資訊、剛打出的牌、結算 ----------------
  renderCenter(t) {
    const g = t.game;
    if (g) {
      const info = h('div', { class: 'mj-info' },
        h('span', {}, `${WIND[g.roundWind]}風圈`),
        h('span', {}, `莊 ${this.nameOf(g.dealer)}${g.streak ? ` 連${g.streak}` : ''}`),
        h('span', { class: g.wallCount <= 8 ? 'warn' : '' }, `剩 ${g.wallCount} 張`));
      let main;
      if (g.phase === 'claim' && g.claimKind === 'robkong') {
        main = h('div', { class: 'mj-last' }, tileEl(g.claimTile, 'big'),
          h('div', { class: 'mj-last-label' }, `${this.nameOf(g.claimFrom)} 加槓，等待搶槓…`));
      } else if (g.lastDiscard) {
        main = h('div', { class: 'mj-last' }, tileEl(g.lastDiscard.tile, 'big'),
          h('div', { class: 'mj-last-label' }, h('b', {}, this.nameOf(g.lastDiscard.seat)), ' 打出'));
      } else main = h('div', { class: 'mj-last empty' });
      let status;
      if (g.phase === 'claim') status = t.me && t.me.claim && !t.me.claim.responded ? '輪到你決定：吃、碰、胡還是過？' : '等待其他玩家決定吃碰胡…';
      else status = t.me && t.me.myTurn ? '輪到你了！' : `輪到 ${this.nameOf(g.turn)}`;
      this.centerEl.replaceChildren(info, main, h('div', { class: 'mj-status' }, status));
      return;
    }
    // 等待開局的狀態（有結算的話放在結算面板最下面）
    const seated = t.seats.filter(Boolean);
    const ready = seated.filter((p) => p.ready).length;
    let wait;
    if (t.startAt) {
      const left = Math.max(0, Math.ceil((t.startAt - clock.now()) / 1000));
      wait = h('div', { class: 'mj-wait' }, '即將開局…', h('span', { class: 'start-count' }, ` ${left}s`));
    } else if (seated.length < 4) {
      wait = h('div', { class: 'mj-wait' }, `等待玩家入座（${seated.length}/4）`,
        h('div', { class: 'muted small' }, t.me ? '麻將要 4 個人：可以等朋友，或在空位按「＋ 電腦補位」' : '點空位「坐下」加入'));
    } else {
      const next = t.next;
      wait = h('div', { class: 'mj-wait' }, `已準備 ${ready} / 4`,
        next && next.dealer >= 0 ? h('span', { class: 'muted small' }, ` · 下一局 ${WIND[next.roundWind]}風圈，莊家 ${this.nameOf(next.dealer)}${next.streak ? ` 連${next.streak}` : ''}`) : null);
    }
    const r = t.results;
    if (r && r.kind === 'win') {
      const who = r.selfDrawn ? '自摸' : r.robKong ? `搶 ${r.fromName} 的槓` : `胡 ${r.fromName}`;
      // 胡的那手牌：手牌（胡的那張放最後、亮起來）+ 吃碰槓
      const w = r.table && r.table[r.winner.seat];
      let handRow = null;
      if (w) {
        const hand = M.sortTiles(w.hand);
        if (r.selfDrawn && hand.includes(r.winTile)) hand.splice(hand.lastIndexOf(r.winTile), 1);
        handRow = h('div', { class: 'mj-res-hand' },
          hand.map((x) => tileEl(x, 'sm')), tileEl(r.winTile, 'sm win'),
          w.melds.map((m) => this.meldEl(m, true)));
      }
      this.centerEl.replaceChildren(h('div', { class: 'mj-result' },
        h('div', { class: 'res-title' }, '🀄 ', h('b', {}, r.winner.name), ` ${who}！ `, h('span', { class: 'gold' }, `+${fmt(r.winner.gain)}`)),
        handRow,
        h('div', { class: 'mj-tai' },
          r.items.length ? r.items.map((x) => h('span', { class: 'mj-tai-item' }, `${x.name} ${x.tai}`)) : h('span', { class: 'mj-tai-item' }, '屁胡（0 台）'),
          h('b', { class: 'mj-tai-total' }, `共 ${r.tai} 台`)),
        h('div', { class: 'mj-pays' }, r.payments.map((p) => h('div', { class: 'res-row' },
          h('span', { class: 'res-name' }, p.name),
          h('span', { class: 'muted' }, `底 + ${p.tai} 台${p.dealerTai ? `（含莊 ${p.dealerTai}）` : ''}`),
          h('span', { class: 'neg' }, `-${fmt(p.pay)}${p.pay < p.owe ? '（不足）' : ''}`)))),
        wait));
    } else if (r && r.kind === 'draw') {
      this.centerEl.replaceChildren(h('div', { class: 'mj-result' }, h('div', { class: 'res-title' }, '流局！'),
        h('div', { class: 'muted' }, `牌摸完了，${this.nameOf(r.dealer)} 連莊`), wait));
    } else {
      this.centerEl.replaceChildren(wait);
    }
  }

  // ---------------- 自己的手牌與按鈕 ----------------
  myMelds(t) {
    return t.me ? t.seats[t.me.seat].melds : [];
  }

  // 手牌排好，剛摸的那張放最後面（分開一點）
  handOrder(me) {
    const hand = M.sortTiles(me.hand);
    if (me.drawn && hand.includes(me.drawn)) {
      hand.splice(hand.lastIndexOf(me.drawn), 1);
      hand.push(me.drawn);
      return { tiles: hand, drawnIdx: hand.length - 1 };
    }
    return { tiles: hand, drawnIdx: -1 };
  }

  renderHand(t) {
    const me = t.me;
    if (!me) {
      this.handArea.replaceChildren(h('div', { class: 'action-hint' },
        t.practice ? '🤖 點空位「坐下」繼續練習（練習籌碼免費）' : '👀 觀戰中 — 點空位「坐下」加入牌局。',
        t.practice ? null : h('span', { class: 'muted' }, ` 你的籌碼：${fmt(state.me ? state.me.chips : 0)}`)));
      return;
    }
    const g = t.game;
    const utils = h('div', { class: 'util-btns' },
      g && me.inGame ? h('button', { class: `btn small ${me.auto ? 'primary' : 'ghost'}`, onclick: () => act('mahjong:auto', { value: !me.auto }) }, me.auto ? '取消託管' : '託管') : null,
      !(g && me.inGame) ? h('button', { class: 'btn small ghost', onclick: () => this.topUpDialog() }, '補充籌碼') : null,
      h('button', { class: 'btn small ghost danger-text', onclick: () => this.stand() }, '離座'));

    if (!g || !me.inGame) {
      const readyBtn = h('button', {
        class: `btn ${me.ready ? '' : 'primary'} big`,
        disabled: !!g || (!me.ready && !me.canReady),
        onclick: () => act('mahjong:ready', { value: !me.ready }),
      }, g ? '牌局進行中…' : (me.ready ? '取消準備' : '準備'));
      const autoChk = h('label', { class: 'pre' }, h('input', {
        type: 'checkbox',
        checked: this.autoReady,
        onchange: (e) => {
          this.autoReady = e.target.checked;
          localStorage.setItem('mjautoready', this.autoReady ? '1' : '0');
          if (this.autoReady) this.scheduleAutoReady();
        },
      }), '每局結束自動準備');
      this.handArea.replaceChildren(h('div', { class: 'mj-bottom-bar' },
        h('div', { class: 'my-info' }, '桌上籌碼 ', h('b', { class: 'gold' }, fmt(me.stack)),
          me.stack < t.minToPlay ? h('div', { class: 'bad small' }, `至少 ${fmt(t.minToPlay)} 才能開局`) : null),
        h('div', { class: 'b2-ready' }, readyBtn, autoChk),
        utils));
      return;
    }

    const { tiles, drawnIdx } = this.handOrder(me);
    if (this.selected >= tiles.length) this.selected = -1;
    const canDiscard = me.myTurn && !me.auto;
    const handEl = h('div', { class: `mj-hand ${me.myTurn ? 'my-turn' : ''}` }, tiles.map((x, k) => {
      const el = tileEl(x, `hand ${k === drawnIdx ? 'drawn' : ''} ${k === this.selected ? 'selected' : ''}`);
      el.addEventListener('click', () => {
        if (!canDiscard) return;
        if (this.selected === k) this.discard(x);
        else { this.selected = k; this.renderHand(this.t); }
      });
      return el;
    }));
    handEl.style.setProperty('--n', tiles.length + (drawnIdx >= 0 ? 0.6 : 0));

    // 按鈕
    this.countdownEl = h('div', { class: 'countdown' });
    const buttons = [];
    let info = '';
    const melds = this.myMelds(t);
    if (me.claim && !me.claim.responded) {
      const c = me.claim;
      buttons.push(this.countdownEl);
      if (c.win) buttons.push(h('button', { class: 'btn primary mj-act win', onclick: () => this.claim('win') }, '胡！'));
      if (c.kong) buttons.push(h('button', { class: 'btn mj-act', onclick: () => this.claim('kong') }, '槓'));
      if (c.pung) buttons.push(h('button', { class: 'btn mj-act', onclick: () => this.claim('pung') }, '碰'));
      for (const pair of c.chows) {
        const set = M.sortTiles([...pair, c.tile]);
        buttons.push(h('button', { class: 'btn mj-act chow', onclick: () => this.claim('chow', pair) }, '吃',
          h('span', { class: 'mj-mini' }, set.map((x) => tileEl(x, 'xs')))));
      }
      buttons.push(h('button', { class: 'btn ghost mj-act', onclick: () => this.claim('pass') }, '過'));
      info = c.kind === 'robkong' ? `${this.nameOf(c.from)} 要加槓 ${M.nameOf(c.tile)}，你可以搶槓胡！` : `${this.nameOf(c.from)} 打出 ${M.nameOf(c.tile)}`;
    } else if (me.claim && me.claim.responded) {
      info = `你選了「${ACTION_NAME[me.claim.responded]}」，等待其他玩家…`;
    } else if (me.myTurn) {
      buttons.push(this.countdownEl);
      if (me.turn && me.turn.canTsumo) buttons.push(h('button', { class: 'btn primary mj-act win', onclick: () => this.tsumo() }, '自摸！'));
      for (const k of (me.turn && me.turn.kongs) || []) {
        buttons.push(h('button', { class: 'btn mj-act', onclick: () => this.kong(k.tile) }, k.kind === 'add' ? '加槓 ' : '暗槓 ', tileEl(k.tile, 'xs')));
      }
      const sel = this.selected >= 0 ? tiles[this.selected] : null;
      buttons.push(h('button', { class: 'btn primary mj-act', disabled: !sel, onclick: () => sel && this.discard(sel) }, sel ? `打出 ${M.nameOf(sel)}` : '打出'));
      if (sel) {
        const rest = M.removeTiles(me.hand, [sel]);
        const waits = rest ? M.waitsOf(rest, melds.length) : [];
        info = waits.length ? `打這張聽：${waits.map(M.nameOf).join('、')}` : '打這張還沒聽牌（再點一次打出）';
      } else info = me.auto ? '託管中，電腦幫你出牌' : '輪到你了：點一張牌選起來，再點一次打出';
    } else {
      const waits = M.waitsOf(me.hand, melds.length);
      info = waits.length ? `聽牌中：${waits.map(M.nameOf).join('、')}` : g.phase === 'claim' ? '等待其他玩家決定…' : `等待 ${this.nameOf(g.turn)} 出牌…`;
    }
    this.handArea.replaceChildren(
      handEl,
      h('div', { class: 'mj-bottom-bar' },
        h('div', { class: 'my-info' }, h('span', { class: 'mj-mystack' }, '桌上籌碼 ', h('b', { class: 'gold' }, fmt(me.stack))), h('div', { class: 'mj-hint' }, info)),
        h('div', { class: 'mj-controls' }, buttons),
        utils));
  }

  async discard(tile) {
    this.selected = -1;
    await act('mahjong:discard', { tile });
  }

  async tsumo() {
    await act('mahjong:tsumo');
  }

  async kong(tile) {
    await act('mahjong:kong', { tile });
  }

  async claim(action, tiles) {
    await act('mahjong:claim', { action, tiles });
  }

  sitDialog(seat) {
    const s = this.t.settings;
    if (this.t.practice) {
      act('table:sit', { seat, buyIn: s.maxBuyIn });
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
    const msg = me.inGame ? '牌局進行中！離座會改為託管，並在這一局結束後結算離座。確定嗎？'
      : this.t.practice ? '確定要離座嗎？（練習籌碼不會保留，想再玩點空位就能免費坐下）'
        : `確定要離座嗎？桌上 ${fmt(me.stack)} 籌碼會退回你的籌碼帳戶。`;
    if (await confirmBox('離座', msg, '離座', 'danger')) act('table:stand');
  }

  tick() {
    const t = this.t;
    if (!t) return;
    const g = t.game;
    if (g) {
      const total = g.phase === 'claim' ? Math.min(t.settings.actionTime, 12) : t.settings.actionTime;
      const pct = timerPercent(g.deadline, total, clock.now());
      const bar = this.felt.querySelector('.mj-area.active .timer-bar i');
      if (bar) {
        bar.style.width = pct + '%';
        bar.style.background = pct < 25 ? '#ff5252' : pct < 50 ? '#ffb300' : '#4caf50';
      }
      if (this.countdownEl && this.countdownEl.isConnected) {
        const sec = Math.max(0, Math.ceil((g.deadline - clock.now()) / 1000));
        this.countdownEl.textContent = `${sec}s`;
        this.countdownEl.classList.toggle('urgent', sec <= 5);
      }
    } else if (t.startAt) {
      const el = this.centerEl.querySelector('.start-count');
      if (el) el.textContent = ` ${Math.max(0, Math.ceil((t.startAt - clock.now()) / 1000))}s`;
    }
  }
}
