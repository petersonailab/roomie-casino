// 主程式：登入、大廳、銀行、排行榜、規則、房間路由
import { h, $, fmt, fmtWan, fmtDuration, fmtTime, toast, modal, sound, clock } from './util.js';
import { socket, state, send, act, on } from './net.js';
import { HoldemView } from './holdem.js';
import { BigTwoView } from './bigtwo.js';

const appEl = $('#app');
let shell = null; // { main, pills }
let currentView = null; // { update?, destroy? }
let currentRoute = null;
let offHello = null;

// ---------------- 連線 / 登入 ----------------
socket.on('connect', async () => {
  $('#conn-banner').hidden = true;
  const token = localStorage.getItem('token');
  if (!token) return renderAuth();
  try {
    const res = await send('auth:token', { token });
    // 直接用回應裡的帳號資料；伺服器的 'me' 推送會晚一點才到，等它的話重新整理會卡在「載入中…」
    state.me = res.user;
    route(true);
  } catch {
    localStorage.removeItem('token');
    renderAuth();
  }
});
socket.on('disconnect', () => { $('#conn-banner').hidden = false; });

function renderAuth() {
  destroyView();
  shell = null;
  currentRoute = null;
  let mode = 'login';
  const user = h('input', { placeholder: '名稱（1~16 字）', autocomplete: 'username', maxlength: 16 });
  const pass = h('input', { type: 'password', placeholder: '密碼（至少 4 字元）', autocomplete: 'current-password' });
  const submit = h('button', { class: 'btn primary big', type: 'submit' }, '登入');
  const tabLogin = h('button', { type: 'button', class: 'tab active' }, '登入');
  const tabReg = h('button', { type: 'button', class: 'tab' }, '註冊新帳號');
  const note = h('p', { class: 'muted small' });
  const setMode = (m) => {
    mode = m;
    const cash = fmt(state.startingCash);
    note.textContent = `還沒有帳號？切到「註冊新帳號」，每人開戶送 ${cash} 元！`;
    tabLogin.classList.toggle('active', m === 'login');
    tabReg.classList.toggle('active', m === 'register');
    submit.textContent = m === 'login' ? '登入' : `註冊並領取 ${cash}`;
    pass.autocomplete = m === 'login' ? 'current-password' : 'new-password';
  };
  setMode('login');
  if (offHello) offHello();
  offHello = on('hello', () => setMode(mode)); // 伺服器告知實際的開戶金額
  tabLogin.onclick = () => setMode('login');
  tabReg.onclick = () => setMode('register');
  const form = h('form', {
    class: 'auth-card',
    onsubmit: async (e) => {
      e.preventDefault();
      submit.disabled = true;
      try {
        const res = await send(mode === 'login' ? 'auth:login' : 'auth:register', { username: user.value, password: pass.value });
        localStorage.setItem('token', res.token);
        state.me = res.user;
        if (mode === 'register') toast(`開戶成功！已獲得 ${fmt(state.startingCash)} 元`, 'success');
        if (!location.hash || location.hash === '#/') location.hash = '#/lobby';
        route(true);
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        submit.disabled = false;
      }
    },
  },
  h('div', { class: 'logo big' }, '🎰 室友賭場'),
  h('div', { class: 'subtitle' }, '德州撲克 · 大老二 · 即時連線'),
  h('div', { class: 'tabs' }, tabLogin, tabReg),
  user, pass, submit, note);
  appEl.replaceChildren(h('div', { class: 'auth-page' }, form));
}

// ---------------- 外框 ----------------
function buildShell() {
  const pill = (cls, label) => {
    const v = h('b');
    const el = h('div', { class: `pill ${cls}` }, h('span', {}, label), v);
    return { el, v };
  };
  const pills = { cash: pill('cash', '💵 現金'), chips: pill('chips', '🪙 籌碼'), table: pill('table', '🎲 桌上'), debt: pill('debt', '🏦 負債') };
  const navBtn = (hash, label) => h('a', { href: hash, class: 'nav-link', dataset: { hash } }, label);
  const muteBtn = h('button', {
    class: 'icon-btn',
    title: '音效',
    onclick: () => { muteBtn.textContent = sound.toggle() ? '🔇' : '🔊'; },
  }, sound.muted ? '🔇' : '🔊');
  const userName = h('span', { class: 'user-name' });
  const top = h('header', { class: 'topbar' },
    h('a', { class: 'logo', href: '#/lobby' }, '🎰', h('span', { class: 'logo-text' }, ' 室友賭場')),
    h('nav', {}, navBtn('#/lobby', '大廳'), navBtn('#/bank', '銀行'), navBtn('#/rank', '排行榜'), navBtn('#/rules', '規則')),
    h('div', { class: 'wallet', onclick: () => { location.hash = '#/bank'; } }, pills.cash.el, pills.chips.el, pills.table.el, pills.debt.el),
    h('div', { class: 'user-box' }, muteBtn, userName,
      h('button', { class: 'btn small ghost', onclick: logout }, '登出')));
  const main = h('main', { class: 'main' });
  appEl.replaceChildren(top, main);
  shell = { main, pills, userName, top };
  updateShell();
}

function updateShell() {
  if (!shell || !state.me) return;
  const me = state.me;
  shell.pills.cash.v.textContent = fmtWan(me.cash);
  shell.pills.chips.v.textContent = fmtWan(me.chips);
  shell.pills.table.v.textContent = fmtWan(me.atTable);
  shell.pills.table.el.hidden = !me.atTable;
  shell.pills.debt.v.textContent = fmtWan(me.debt);
  shell.pills.debt.el.hidden = !me.debt;
  shell.pills.debt.el.classList.toggle('overdue', me.overdue);
  shell.userName.textContent = me.username;
  for (const a of shell.top.querySelectorAll('.nav-link')) {
    a.classList.toggle('active', location.hash.startsWith(a.dataset.hash));
  }
}

async function logout() {
  await act('auth:logout');
  localStorage.removeItem('token');
  state.me = null;
  location.hash = '';
  renderAuth();
}

on('me', () => {
  updateShell();
  if (currentView && currentView.onMe) currentView.onMe();
});
on('lobby', () => { if (currentView && currentView.onLobby) currentView.onLobby(); });
on('table', (t) => {
  if (currentView && currentView.roomId === t.id && currentView.update) currentView.update(t);
});

// ---------------- 路由 ----------------
function destroyView() {
  if (currentView && currentView.destroy) currentView.destroy();
  currentView = null;
}

window.addEventListener('hashchange', () => route());

async function route(force = false) {
  if (!state.me) return;
  const hash = location.hash || '#/lobby';
  if (hash === currentRoute && !force) return;
  const prevRoute = currentRoute;
  currentRoute = hash;
  if (!shell) buildShell();
  const roomMatch = hash.match(/^#\/room\/(\w+)/);
  // 離開房間頁時，告訴伺服器不再觀看
  if (prevRoute && prevRoute.startsWith('#/room/') && !roomMatch) send('room:leave').catch(() => {});
  destroyView();
  shell.main.className = 'main';
  document.body.classList.toggle('in-table', !!roomMatch);
  if (roomMatch) {
    const roomId = roomMatch[1];
    shell.main.className = 'main table-mode';
    shell.main.replaceChildren(h('div', { class: 'boot' }, '進入房間中…'));
    // 伺服器會在加入後立刻送來桌面狀態，用它決定要顯示哪一種桌子
    const off = on('table', (tbl) => {
      if (tbl.id !== roomId || currentRoute !== hash) return;
      off();
      destroyView();
      const V = tbl.type === 'bigtwo' ? BigTwoView : HoldemView;
      currentView = new V(shell.main, roomId);
      currentView.update(tbl);
    });
    const r = await act('room:join', { roomId });
    if (!r) { off(); location.hash = '#/lobby'; }
  } else if (hash.startsWith('#/bank')) currentView = new BankView(shell.main);
  else if (hash.startsWith('#/rank')) currentView = new RankView(shell.main);
  else if (hash.startsWith('#/rules')) currentView = new RulesView(shell.main);
  else currentView = new LobbyView(shell.main);
  updateShell();
}

// ---------------- 大廳 ----------------
class LobbyView {
  constructor(main) {
    this.roomsEl = h('div', { class: 'rooms' });
    this.onlineEl = h('div', { class: 'online-list' });
    this.seatsEl = h('div', { class: 'my-seats' });
    this.serverNote = h('div', { class: 'notice-bar bad', hidden: true },
      '⚠️ 這個伺服器沒有設定資料庫（DATABASE_URL），伺服器休眠或重新部署後所有帳號都會重置。設定方法請看 README。');
    this.chatList = h('div', { class: 'chat-list' });
    const input = h('input', { placeholder: '在大廳聊天…', maxlength: 200 });
    const sendChat = async () => {
      if (!input.value.trim()) return;
      const text = input.value;
      input.value = '';
      await act('chat', { text });
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
    this.offChat = on('chat', (m) => {
      if (m.scope !== 'lobby') return;
      this.chatList.append(h('div', { class: 'chat-line' }, h('span', { class: 'time' }, fmtTime(m.t)), h('b', {}, m.from + '：'), m.text));
      this.chatList.scrollTop = this.chatList.scrollHeight;
    });
    this.practiceEl = h('div', { class: 'practice-card' });
    main.replaceChildren(h('div', { class: 'lobby' },
      h('section', { class: 'lobby-main' },
        this.serverNote,
        this.seatsEl,
        this.practiceEl,
        h('div', { class: 'section-head' }, h('h2', {}, '遊戲房間'),
          h('button', { class: 'btn primary', onclick: () => createRoomDialog() }, '＋ 建立房間')),
        this.roomsEl),
      h('aside', { class: 'lobby-side' },
        h('div', { class: 'panel' }, h('h3', {}, '線上玩家'), this.onlineEl),
        h('div', { class: 'panel chat-panel' }, h('h3', {}, '大廳聊天'), this.chatList,
          h('div', { class: 'chat-input' }, input, h('button', { class: 'btn small primary', onclick: sendChat }, '送出'))))));
    this.onLobby();
    this.onMe();
  }

  onMe() {
    const me = state.me;
    if (!me) return;
    const parts = [];
    if (me.seats && me.seats.length) {
      parts.push(h('div', { class: 'notice-bar' }, '你目前坐在：',
        me.seats.map((s) => h('a', { class: 'btn small primary', href: `#/room/${s.roomId}` }, `${s.name} →`))));
    }
    if (me.overdue) parts.push(h('div', { class: 'notice-bar bad' }, '⚠️ 你有逾期貸款！銀行會定期強制扣款，且凍結兌換籌碼與入座資格。', h('a', { class: 'btn small danger', href: '#/bank' }, '去還款')));
    if (me.cash + me.chips + me.atTable === 0 && !me.debt) parts.push(h('div', { class: 'notice-bar' }, '你破產了… 可以到銀行借錢東山再起。', h('a', { class: 'btn small primary', href: '#/bank' }, '去銀行')));
    this.seatsEl.replaceChildren(...parts);
    // 人機練習
    this.practiceEl.replaceChildren(
      h('div', { class: 'practice-icon' }, '🤖'),
      h('div', { class: 'practice-text' },
        h('div', { class: 'practice-title' }, '人機練習'),
        h('div', { class: 'muted small' }, '跟電腦對戰、測試各種功能。使用練習籌碼，輸贏不影響你的現金、籌碼、排行榜與戰績。')),
      h('div', { class: 'practice-actions' },
        me.practice ? h('a', { class: 'btn', href: `#/room/${me.practice.roomId}` }, '繼續練習 →') : null,
        h('button', { class: 'btn primary', onclick: () => practiceDialog() }, me.practice ? '重新開一局' : '開始練習')));
  }

  onLobby() {
    const L = state.lobby;
    if (!L) return;
    this.serverNote.hidden = !(L.server && L.server.ephemeral);
    const group = (type, title) => {
      const rooms = L.rooms.filter((r) => r.type === type);
      return h('div', { class: 'room-group' },
        h('h3', {}, title),
        h('div', { class: 'room-grid' }, rooms.length ? rooms.map((r) => h('a', { class: `room-card ${r.type}`, href: `#/room/${r.id}` },
          h('div', { class: 'room-name' }, r.type === 'holdem' ? '♠ ' : '♦ ', r.name),
          h('div', { class: 'room-meta' }, r.type === 'holdem' ? '盲注 ' : '', r.stakes),
          h('div', { class: 'room-meta muted' }, '買入 ', r.buyIn),
          h('div', { class: 'room-players' },
            h('span', { class: 'seat-count' }, `👥 ${r.seated.length}/${r.maxSeats}`),
            r.watchers ? h('span', { class: 'muted' }, ` 👀 ${r.watchers}`) : null,
            h('span', { class: 'room-status' }, r.status)),
          r.seated.length ? h('div', { class: 'room-names muted' }, r.seated.join('、')) : null)) : h('div', { class: 'muted' }, '目前沒有房間')));
    };
    this.roomsEl.replaceChildren(group('holdem', '德州撲克'), group('bigtwo', '大老二'));
    this.onlineEl.replaceChildren(...L.online.map((n) => h('span', { class: 'online-name' }, '● ', n)));
  }

  destroy() {
    this.offChat();
  }
}

// 人機練習設定：遊戲、電腦人數、難度
function practiceDialog() {
  let type = 'holdem';
  let level = 'normal';
  const countSel = h('select', { class: 'practice-select' });
  const fillCounts = () => {
    const max = type === 'holdem' ? 8 : 3;
    const def = type === 'holdem' ? 3 : 3;
    countSel.replaceChildren(...Array.from({ length: max }, (_, i) => h('option', { value: i + 1, selected: i + 1 === def }, `${i + 1} 位電腦`)));
  };
  const tH = h('button', { type: 'button', class: 'tab active' }, '♠ 德州撲克');
  const tB = h('button', { type: 'button', class: 'tab' }, '♦ 大老二');
  const setType = (t) => {
    type = t;
    tH.classList.toggle('active', t === 'holdem');
    tB.classList.toggle('active', t === 'bigtwo');
    fillCounts();
  };
  tH.onclick = () => setType('holdem');
  tB.onclick = () => setType('bigtwo');
  const levels = [['easy', '簡單', '電腦常常亂跟、亂出'], ['normal', '普通', '會算機率，偶爾詐唬'], ['hard', '困難', '算得比較準，比較會留大牌']];
  const levelBtns = levels.map(([v, label, desc]) => {
    const b = h('button', {
      type: 'button',
      class: `plan ${v === level ? 'active' : ''}`,
      onclick: () => { level = v; levelBtns.forEach((x) => x.classList.toggle('active', x === b)); },
    }, h('div', { class: 'plan-name' }, label), h('div', { class: 'muted small' }, desc));
    return b;
  });
  fillCounts();
  modal({
    title: '🤖 人機練習',
    body: h('div', { class: 'practice-dialog' },
      h('div', { class: 'tabs' }, tH, tB),
      h('label', { class: 'field' }, h('span', {}, '電腦人數'), countSel),
      h('div', { class: 'field' }, h('span', {}, '難度')),
      h('div', { class: 'plans' }, levelBtns),
      h('p', { class: 'muted small' }, '✅ 練習籌碼免費、可以無限補充。✅ 輸贏不影響現金、籌碼、排行榜、戰績。✅ 房間只有你能進，離開 2 分鐘後自動關閉。')),
    actions: [
      { label: '取消' },
      {
        label: '開始',
        kind: 'primary',
        onClick: async () => {
          const r = await act('practice:start', { type, bots: Number(countSel.value), level });
          if (!r) return false;
          location.hash = `#/room/${r.roomId}`;
          return true;
        },
      },
    ],
  });
}

function createRoomDialog() {
  let type = 'holdem';
  const name = h('input', { placeholder: '房間名稱', maxlength: 20, value: `${state.me.username} 的德州桌` });
  const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', { class: 'muted' }, hint) : null);
  const num = (v, min = 0) => h('input', { type: 'number', value: v, min, inputmode: 'numeric' });
  const hd = { sb: num(1000, 1), bb: num(2000, 1), ante: num(0), minBuyIn: num(40000, 1), maxBuyIn: num(400000, 1), maxSeats: num(9, 2), actionTime: num(30, 10) };
  const b2 = { stake: num(1000, 1), minBuyIn: num(39000, 1), maxBuyIn: num(500000, 1), maxSeats: num(4, 2), actionTime: num(30, 10) };
  const allowFlush = h('input', { type: 'checkbox', checked: true });
  const bombs = h('input', { type: 'checkbox' });
  hd.sb.addEventListener('input', () => {
    const sb = Number(hd.sb.value) || 0;
    hd.bb.value = sb * 2;
    hd.minBuyIn.value = sb * 40;
    hd.maxBuyIn.value = sb * 400;
  });
  b2.stake.addEventListener('input', () => {
    const s = Number(b2.stake.value) || 0;
    b2.minBuyIn.value = s * 39;
    b2.maxBuyIn.value = s * 500;
  });
  const holdemForm = h('div', { class: 'form-grid' },
    field('小盲', hd.sb), field('大盲', hd.bb), field('前注', hd.ante, '0 = 不收'),
    field('最低買入', hd.minBuyIn), field('最高買入', hd.maxBuyIn),
    field('座位數', hd.maxSeats, '2 ~ 9'), field('思考時間（秒）', hd.actionTime));
  const bigtwoForm = h('div', { class: 'form-grid', hidden: true },
    field('每張金額', b2.stake, '輸家剩幾張就賠幾張'), field('最低買入', b2.minBuyIn), field('最高買入', b2.maxBuyIn),
    field('座位數', b2.maxSeats, '2 ~ 4'), field('思考時間（秒）', b2.actionTime),
    h('label', { class: 'check' }, allowFlush, ' 允許同花'),
    h('label', { class: 'check' }, bombs, ' 鐵支/同花順可以壓單張與對子'));
  const tH = h('button', { type: 'button', class: 'tab active' }, '♠ 德州撲克');
  const tB = h('button', { type: 'button', class: 'tab' }, '♦ 大老二');
  const setType = (t) => {
    type = t;
    tH.classList.toggle('active', t === 'holdem');
    tB.classList.toggle('active', t === 'bigtwo');
    holdemForm.hidden = t !== 'holdem';
    bigtwoForm.hidden = t !== 'bigtwo';
    name.value = `${state.me.username} 的${t === 'holdem' ? '德州桌' : '大老二桌'}`;
  };
  tH.onclick = () => setType('holdem');
  tB.onclick = () => setType('bigtwo');
  const vals = (o) => Object.fromEntries(Object.entries(o).map(([k, el]) => [k, Number(el.value)]));
  modal({
    title: '建立房間',
    wide: true,
    body: h('div', {}, h('div', { class: 'tabs' }, tH, tB), field('房間名稱', name), holdemForm, bigtwoForm),
    actions: [
      { label: '取消' },
      {
        label: '建立並進入',
        kind: 'primary',
        onClick: async () => {
          const settings = type === 'holdem' ? vals(hd) : { ...vals(b2), allowFlush: allowFlush.checked, bombs: bombs.checked };
          const r = await act('room:create', { type, name: name.value, settings });
          if (!r) return false;
          location.hash = `#/room/${r.roomId}`;
          return true;
        },
      },
    ],
  });
}

// ---------------- 銀行 ----------------
class BankView {
  constructor(main) {
    const L = state.lobby;
    this.plans = L ? L.bank.plans : [];
    this.penalty = L ? L.bank.penaltyMultiplier : 3;
    // 兌換
    this.exAmount = h('input', { type: 'number', min: 1, placeholder: '金額', inputmode: 'numeric' });
    const quick = (label, fn) => h('button', { class: 'btn small ghost', onclick: () => { this.exAmount.value = fn(); } }, label);
    this.exSummary = h('div', { class: 'ex-summary' });
    const exchange = h('div', { class: 'panel' },
      h('h3', {}, '🪙 籌碼兌換處'),
      h('p', { class: 'muted small' }, '現金和籌碼 1:1 兌換。入座時從「籌碼」帶入，離座時退回「籌碼」。'),
      this.exSummary,
      h('div', { class: 'row' }, this.exAmount),
      h('div', { class: 'row gap wrap' },
        quick('50萬', () => 500000), quick('100萬', () => 1000000), quick('500萬', () => 5000000),
        quick('全部現金', () => state.me.cash), quick('全部籌碼', () => state.me.chips)),
      h('div', { class: 'row gap' },
        h('button', { class: 'btn success', onclick: () => this.exchange('buy') }, '現金 → 籌碼'),
        h('button', { class: 'btn', onclick: () => this.exchange('sell') }, '籌碼 → 現金')));
    // 借款
    this.planSel = this.plans[0] ? this.plans[0].id : null;
    this.planEls = h('div', { class: 'plans' });
    this.loanAmount = h('input', { type: 'number', min: L ? L.bank.minLoan : 10000, placeholder: '借款金額', inputmode: 'numeric', value: 500000 });
    this.loanPreview = h('div', { class: 'muted small' });
    this.loanAmount.addEventListener('input', () => this.renderPlans());
    this.creditEl = h('div', { class: 'credit' });
    const borrow = h('div', { class: 'panel' },
      h('h3', {}, '🏦 銀行貸款'),
      this.creditEl,
      this.planEls,
      h('div', { class: 'row gap' }, this.loanAmount, h('button', { class: 'btn primary', onclick: () => this.borrow() }, '借款')),
      this.loanPreview,
      h('p', { class: 'muted small' }, `⚠️ 逾期後利率變為 ${this.penalty} 倍，銀行每分鐘會從你的現金與籌碼強制扣款，並禁止兌換籌碼、入座與再借款。`));
    this.loansEl = h('div', { class: 'loans' });
    this.txEl = h('div', { class: 'tx-list' });
    this.statsEl = h('div', { class: 'stats' });
    main.replaceChildren(h('div', { class: 'bank' },
      h('div', { class: 'bank-col' }, exchange, borrow),
      h('div', { class: 'bank-col' },
        h('div', { class: 'panel' }, h('h3', {}, '📄 我的貸款'), this.loansEl),
        h('div', { class: 'panel' }, h('h3', {}, '📊 我的戰績'), this.statsEl),
        h('div', { class: 'panel' }, h('h3', {}, '🧾 交易紀錄'), this.txEl))));
    this.onMe();
    this.timer = setInterval(() => this.tickLoans(), 1000);
  }

  async exchange(dir) {
    const r = await act('bank:exchange', { dir, amount: this.exAmount.value });
    if (r) { toast(dir === 'buy' ? '兌換籌碼成功' : '已兌回現金', 'success'); sound.chip(); }
  }

  async borrow() {
    const r = await act('bank:borrow', { planId: this.planSel, amount: this.loanAmount.value });
    if (r) { toast('借款成功，現金已入帳', 'success'); sound.chip(); }
  }

  renderPlans() {
    this.planEls.replaceChildren(...this.plans.map((p) => h('button', {
      class: `plan ${p.id === this.planSel ? 'active' : ''}`,
      onclick: () => { this.planSel = p.id; this.renderPlans(); },
    },
    h('div', { class: 'plan-name' }, p.name),
    h('div', { class: 'plan-rate' }, `每小時 ${(p.ratePerHour * 100).toFixed(1)}%`),
    h('div', { class: 'muted small' }, `${p.hours} 小時內還清`))));
    const p = this.plans.find((x) => x.id === this.planSel);
    const amt = Number(this.loanAmount.value) || 0;
    if (p && amt > 0) {
      const due = amt * Math.pow(1 + p.ratePerHour, p.hours);
      this.loanPreview.textContent = `若到期才還，需還 ${fmt(Math.ceil(due))}（利息 ${fmt(Math.ceil(due - amt))}）`;
    }
  }

  onMe() {
    const me = state.me;
    if (!me) return;
    this.renderPlans();
    this.exSummary.replaceChildren(
      h('div', {}, '現金 ', h('b', {}, fmt(me.cash))),
      h('div', {}, '籌碼 ', h('b', { class: 'gold' }, fmt(me.chips))),
      h('div', {}, '桌上 ', h('b', {}, fmt(me.atTable))),
      h('div', {}, '淨資產 ', h('b', { class: me.netWorth < 0 ? 'bad' : 'good' }, fmt(me.netWorth))));
    this.creditEl.replaceChildren(h('span', {}, '信用額度 '), h('b', {}, fmt(me.creditLimit)), h('span', {}, ' · 可借 '), h('b', { class: 'good' }, fmt(me.creditAvailable)));
    const active = me.loans.filter((l) => !l.closed);
    const closed = me.loans.filter((l) => l.closed);
    this.loanRows = [];
    this.loansEl.replaceChildren(...[
      active.length ? null : h('div', { class: 'muted' }, '沒有未還清的貸款 👍'),
      ...active.map((l) => {
        const owedEl = h('b', { class: 'owed' });
        const dueEl = h('span');
        const input = h('input', { type: 'number', placeholder: '還款金額', min: 1, inputmode: 'numeric' });
        this.loanRows.push({ l, owedEl, dueEl });
        return h('div', { class: `loan ${l.overdue ? 'overdue' : ''}` },
          h('div', { class: 'loan-head' }, h('b', {}, l.planName), h('span', { class: 'muted' }, ` 本金 ${fmt(l.principal)} · 時利率 ${(l.ratePerHour * 100).toFixed(1)}%`)),
          h('div', { class: 'loan-body' }, '目前應還 ', owedEl, h('span', { class: 'muted' }, ' · '), dueEl),
          h('div', { class: 'row gap' }, input,
            h('button', { class: 'btn small', onclick: () => this.repay(l.id, input.value) }, '還款'),
            h('button', { class: 'btn small primary', onclick: () => this.repay(l.id, 'all') }, '全部還清')));
      }),
      closed.length ? h('div', { class: 'muted small closed-loans' }, `已結清：${closed.map((l) => `${l.planName} ${fmt(l.principal)}`).join('、')}`) : null,
    ].filter(Boolean));
    this.tickLoans();
    const s = me.stats;
    const stat = (label, v, cls = '') => h('div', { class: 'stat' }, h('div', { class: 'muted small' }, label), h('b', { class: cls }, v));
    this.statsEl.replaceChildren(
      stat('德州手數', fmt(s.holdemHands)), stat('德州贏的手數', fmt(s.holdemWins)),
      stat('德州輸贏', (s.holdemNet > 0 ? '+' : '') + fmt(s.holdemNet), s.holdemNet >= 0 ? 'good' : 'bad'),
      stat('最大底池', fmt(s.holdemBiggestPot)),
      stat('大老二局數', fmt(s.bigtwoGames)), stat('大老二勝場', fmt(s.bigtwoWins)),
      stat('大老二輸贏', (s.bigtwoNet > 0 ? '+' : '') + fmt(s.bigtwoNet), s.bigtwoNet >= 0 ? 'good' : 'bad'));
    this.txEl.replaceChildren(...me.txs.map((t) => h('div', { class: `tx tx-${t.type}` },
      h('span', { class: 'time' }, new Date(t.t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })),
      h('span', { class: 'tx-note' }, t.note),
      h('b', {}, fmt(t.amount)))));
  }

  // 在畫面上即時計算利息（伺服器的金額以每次更新為準）
  tickLoans() {
    const now = clock.now();
    for (const row of this.loanRows || []) {
      const { l } = row;
      let bal = l.balance;
      let t = l.accruedAt;
      if (t < l.dueAt) {
        const end = Math.min(now, l.dueAt);
        if (end > t) { bal *= Math.pow(1 + l.ratePerHour, (end - t) / 3600000); t = end; }
      }
      if (now > t) bal *= Math.pow(1 + l.penaltyRate, (now - t) / 3600000);
      row.owedEl.textContent = fmt(Math.ceil(bal));
      const left = l.dueAt - now;
      row.dueEl.textContent = left >= 0 ? `剩 ${fmtDuration(left)} 到期` : fmtDuration(left);
      row.dueEl.className = left < 0 ? 'bad' : left < 600000 ? 'warn' : 'muted';
    }
  }

  async repay(loanId, amount) {
    const r = await act('bank:repay', { loanId, amount });
    if (r) { toast('還款成功', 'success'); sound.chip(); }
  }

  destroy() {
    clearInterval(this.timer);
  }
}

// ---------------- 排行榜 ----------------
class RankView {
  constructor(main) {
    this.body = h('tbody');
    main.replaceChildren(h('div', { class: 'panel rank' },
      h('h2', {}, '🏆 富豪排行榜'),
      h('p', { class: 'muted small' }, '淨資產 = 現金 + 籌碼 + 桌上籌碼 − 貸款'),
      h('div', { class: 'table-scroll' }, h('table', { class: 'rank-table' },
        h('thead', {}, h('tr', {}, ['#', '玩家', '淨資產', '負債', '德州輸贏', '大老二輸贏', '德州手數', '大老二局數'].map((x) => h('th', {}, x)))),
        this.body))));
    this.onLobby();
  }

  onLobby() {
    const L = state.lobby;
    if (!L) return;
    const sign = (n) => h('span', { class: n >= 0 ? 'good' : 'bad' }, (n > 0 ? '+' : '') + fmt(n));
    this.body.replaceChildren(...L.leaderboard.map((r, i) => h('tr', { class: r.username === state.me.username ? 'me' : '' },
      h('td', {}, ['🥇', '🥈', '🥉'][i] || i + 1),
      h('td', {}, r.username),
      h('td', {}, h('b', {}, fmt(r.netWorth))),
      h('td', { class: r.debt ? 'bad' : 'muted' }, r.debt ? fmt(r.debt) : '-'),
      h('td', {}, sign(r.holdemNet)),
      h('td', {}, sign(r.bigtwoNet)),
      h('td', {}, fmt(r.hands)),
      h('td', {}, fmt(r.games)))));
  }
}

// ---------------- 規則 ----------------
class RulesView {
  constructor(main) {
    const L = state.lobby;
    const plans = L ? L.bank.plans : [];
    const sec = (title, ...items) => h('div', { class: 'panel rules' }, h('h3', {}, title), h('ul', {}, items.map((x) => h('li', {}, x))));
    main.replaceChildren(h('div', { class: 'rules-page' },
      sec('💰 經濟系統',
        `每位玩家註冊時獲得 ${fmt(state.startingCash)} 元現金。`,
        '到「銀行」把現金兌換成籌碼（1:1），入座時從籌碼帶入「買入金額」。',
        '離座時桌上籌碼會退回你的籌碼帳戶，可以再兌回現金。',
        '若伺服器關閉，桌上籌碼會在下次啟動時自動退回，不會消失。',
        '淨資產 = 現金 + 籌碼 + 桌上籌碼 − 貸款，排行榜依淨資產排名。'),
      sec('🏦 銀行貸款',
        ...plans.map((p) => `${p.name}：${p.hours} 小時內還清，每小時 ${(p.ratePerHour * 100).toFixed(1)}% 複利。`),
        `信用額度 ${fmt(L ? L.bank.creditLimit : 0)}（包含利息）。可隨時部分還款或全部還清。`,
        `逾期後利率變成 ${L ? L.bank.penaltyMultiplier : 3} 倍，銀行每分鐘從你的現金、籌碼強制扣款，且禁止兌換籌碼、入座與再借款。`),
      sec('🤖 人機練習',
        '大廳的「人機練習」可以跟電腦對戰：德州撲克 1~8 位電腦、大老二 1~3 位電腦，難度分簡單 / 普通 / 困難。',
        '使用練習籌碼，免費而且可以無限補充；輸贏完全不影響現金、籌碼、排行榜、戰績與交易紀錄。',
        '練習房只有自己能進，大廳看不到；離開 2 分鐘後自動關閉，按「← 大廳」可以直接結束練習。'),
      sec('♠ 德州撲克（無限注）',
        '每人兩張底牌，配合五張公牌組成最大的五張牌。',
        '流程：翻牌前 → 翻牌（3 張）→ 轉牌 → 河牌 → 攤牌。莊家按鈕每手輪轉，兩人時莊家下小盲。',
        '動作：棄牌、過牌、跟注、下注/加注（最小加注 = 上一次加注幅度，至少一個大盲）、All-in。',
        '不足額的 All-in 加注不會重新開放已行動玩家的加注權。',
        '多人 All-in 時自動計算主池與邊池；沒人跟的下注會退回。平手平分，零頭給莊家左手邊最近的贏家。',
        '所有人 All-in 時自動發完公牌並亮牌。贏家可在棄牌獲勝後選擇亮牌。',
        '超時自動過牌/棄牌，連續兩次超時會被設為暫離。可預選「過牌/棄牌」「自動過牌」「跟任何注」。',
        '牌型大小：皇家同花順 > 同花順 > 四條 > 葫蘆 > 同花 > 順子 > 三條 > 兩對 > 一對 > 高牌。'),
      sec('♦ 大老二',
        '2~4 人。4 人每人 13 張；3 人每人 17 張，多的一張給拿梅花 3 的人；2 人每人 13 張。',
        '點數：3 < 4 < … < K < A < 2；花色：梅花 ♣ < 方塊 ♦ < 紅心 ♥ < 黑桃 ♠。',
        '拿到梅花 3（或場上最小牌）的人先出，第一手必須包含這張牌。',
        '牌型：單張、對子、三條，以及五張牌型：順子 < 同花 < 葫蘆 < 鐵支（四條+1）< 同花順。',
        '順子大小：3-4-5-6-7 最小 … 10-J-Q-K-A < A-2-3-4-5 < 2-3-4-5-6（最大）；J-Q-K-A-2 不算順子。',
        '同點數順子比最大那張的花色；同花先比花色再比最大張；葫蘆、鐵支比三條/四條的點數。',
        '跟牌必須出同樣張數且更大的牌，或選擇「過」。其他人都過時，最後出牌的人取得自由出牌權。',
        '房間可設定：是否允許同花；鐵支/同花順是否可以壓單張與對子。',
        '結算：先出完的人獲勝，其他人每剩一張賠「每張金額」；剩 10 張以上 ×2，一張都沒出 ×3。',
        '超時：首家自動出最小單張，否則自動過；連續兩次超時進入託管。')));
  }
}
