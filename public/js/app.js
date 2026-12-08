// 主程式：登入、大廳、銀行、排行榜、規則、房間路由
import { h, $, fmt, fmtWan, fmtDuration, fmtTime, toast, modal, confirmBox, copyText, sound, clock } from './util.js';
import { socket, state, send, act, on } from './net.js';
import { HoldemView } from './holdem.js';
import { BigTwoView } from './bigtwo.js';
import { MahjongView } from './mahjong.js';
import { canDeleteRoom, deleteRoom } from './common.js';

const appEl = $('#app');
let shell = null; // { main, pills }
let currentView = null; // { update?, destroy? }
let currentRoute = null;
let offHello = null;

// 麻將還在調整中：伺服器沒開放時，大廳、建房間、練習、規則、排行榜都不顯示
const mahjongOn = () => !!(state.features && state.features.mahjong);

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
  const adminLink = navBtn('#/admin', '管理'); // 只有管理員看得到
  adminLink.hidden = true;
  const top = h('header', { class: 'topbar' },
    h('a', { class: 'logo', href: '#/lobby' }, '🎰', h('span', { class: 'logo-text' }, ' 室友賭場')),
    h('nav', {}, navBtn('#/lobby', '大廳'), navBtn('#/bank', '銀行'), navBtn('#/rank', '排行榜'), navBtn('#/rules', '規則'), adminLink),
    h('div', { class: 'wallet', onclick: () => { location.hash = '#/bank'; } }, pills.cash.el, pills.chips.el, pills.table.el, pills.debt.el),
    h('div', { class: 'user-box' }, muteBtn, userName,
      h('button', { class: 'btn small ghost', onclick: logout }, '登出')));
  const main = h('main', { class: 'main' });
  appEl.replaceChildren(top, main);
  shell = { main, pills, userName, top, adminLink };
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
  shell.adminLink.hidden = !me.isAdmin;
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
// 正在看的房間被刪除了：回到大廳
on('room:closed', (d) => {
  if (currentView && currentView.roomId === d.roomId) {
    toast(d.reason || '房間已經關閉', 'info', 4000);
    location.hash = '#/lobby';
  }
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
      const V = { bigtwo: BigTwoView, mahjong: MahjongView }[tbl.type] || HoldemView;
      currentView = new V(shell.main, roomId);
      currentView.update(tbl);
    });
    const r = await act('room:join', { roomId });
    if (!r) { off(); location.hash = '#/lobby'; }
  } else if (hash.startsWith('#/bank')) currentView = new BankView(shell.main);
  else if (hash.startsWith('#/admin')) currentView = new AdminView(shell.main);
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
          canDeleteRoom(r.id) ? h('button', {
            class: 'room-del-btn',
            title: '刪除這個房間',
            onclick: (e) => { e.preventDefault(); e.stopPropagation(); deleteRoom(r.id, r.name); },
          }, '🗑') : null,
          h('div', { class: 'room-name' }, { holdem: '♠ ', bigtwo: '♦ ', mahjong: '🀄 ' }[r.type], r.name),
          h('div', { class: 'room-meta' }, r.type === 'holdem' ? '盲注 ' : '', r.stakes),
          h('div', { class: 'room-meta muted' }, '買入 ', r.buyIn),
          h('div', { class: 'room-players' },
            h('span', { class: 'seat-count' }, `👥 ${r.seated.length}/${r.maxSeats}`),
            r.watchers ? h('span', { class: 'muted' }, ` 👀 ${r.watchers}`) : null,
            h('span', { class: 'room-status' }, r.status)),
          r.seated.length ? h('div', { class: 'room-names muted' }, r.seated.join('、')) : null)) : h('div', { class: 'muted' }, '目前沒有房間')));
    };
    this.roomsEl.replaceChildren(group('holdem', '德州撲克'), group('bigtwo', '大老二'), mahjongOn() ? group('mahjong', '麻將（台灣十六張）') : '');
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
    if (type === 'mahjong') {
      // 麻將一定 4 個人：固定 3 位電腦
      countSel.replaceChildren(h('option', { value: 3, selected: true }, '3 位電腦（麻將固定 4 人）'));
      countSel.disabled = true;
      return;
    }
    countSel.disabled = false;
    const max = type === 'holdem' ? 8 : 3;
    const def = 3;
    countSel.replaceChildren(...Array.from({ length: max }, (_, i) => h('option', { value: i + 1, selected: i + 1 === def }, `${i + 1} 位電腦`)));
  };
  const tH = h('button', { type: 'button', class: 'tab active' }, '♠ 德州撲克');
  const tB = h('button', { type: 'button', class: 'tab' }, '♦ 大老二');
  const tM = h('button', { type: 'button', class: 'tab' }, '🀄 麻將');
  const setType = (t) => {
    type = t;
    tH.classList.toggle('active', t === 'holdem');
    tB.classList.toggle('active', t === 'bigtwo');
    tM.classList.toggle('active', t === 'mahjong');
    fillCounts();
  };
  tH.onclick = () => setType('holdem');
  tB.onclick = () => setType('bigtwo');
  tM.onclick = () => setType('mahjong');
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
      h('div', { class: 'tabs' }, tH, tB, mahjongOn() ? tM : null),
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
  const mj = { base: num(300000, 1), perTai: num(100000, 1), minBuyIn: num(1500000, 1), maxBuyIn: num(30000000, 1), actionTime: num(20, 8) };
  const mjBots = h('input', { type: 'checkbox', checked: true });
  mj.base.addEventListener('input', () => {
    const b = Number(mj.base.value) || 0;
    mj.minBuyIn.value = b * 5;
    mj.maxBuyIn.value = b * 100;
  });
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
  const mahjongForm = h('div', { class: 'form-grid', hidden: true },
    field('底', mj.base, '胡牌的基本金額'), field('每台', mj.perTai, '每一台加多少'),
    field('最低買入', mj.minBuyIn), field('最高買入', mj.maxBuyIn), field('思考時間（秒）', mj.actionTime),
    h('label', { class: 'check' }, mjBots, ' 缺人時可以加入電腦補位'));
  const tH = h('button', { type: 'button', class: 'tab active' }, '♠ 德州撲克');
  const tB = h('button', { type: 'button', class: 'tab' }, '♦ 大老二');
  const tM = h('button', { type: 'button', class: 'tab' }, '🀄 麻將');
  const setType = (t) => {
    type = t;
    tH.classList.toggle('active', t === 'holdem');
    tB.classList.toggle('active', t === 'bigtwo');
    tM.classList.toggle('active', t === 'mahjong');
    holdemForm.hidden = t !== 'holdem';
    bigtwoForm.hidden = t !== 'bigtwo';
    mahjongForm.hidden = t !== 'mahjong';
    name.value = `${state.me.username} 的${{ holdem: '德州桌', bigtwo: '大老二桌', mahjong: '麻將桌' }[t]}`;
  };
  tH.onclick = () => setType('holdem');
  tB.onclick = () => setType('bigtwo');
  tM.onclick = () => setType('mahjong');
  const vals = (o) => Object.fromEntries(Object.entries(o).map(([k, el]) => [k, Number(el.value)]));
  modal({
    title: '建立房間',
    wide: true,
    body: h('div', {}, h('div', { class: 'tabs' }, tH, tB, mahjongOn() ? tM : null), field('房間名稱', name), holdemForm, bigtwoForm, mahjongForm),
    actions: [
      { label: '取消' },
      {
        label: '建立並進入',
        kind: 'primary',
        onClick: async () => {
          const settings = type === 'holdem' ? vals(hd)
            : type === 'bigtwo' ? { ...vals(b2), allowFlush: allowFlush.checked, bombs: bombs.checked }
              : { ...vals(mj), bots: mjBots.checked };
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
    // 兌換碼
    this.codeInput = h('input', { class: 'code-input', placeholder: '輸入兌換碼', maxlength: 40, autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' });
    this.codeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') this.redeem(); });
    this.redeemBtn = h('button', { class: 'btn primary', onclick: () => this.redeem() }, '兌換');
    const fromLink = location.hash.match(/[?&]code=([^&]+)/); // 從「兌換連結」進來：自動填好
    if (fromLink) this.codeInput.value = decodeURIComponent(fromLink[1]);
    const redeem = h('div', { class: `panel redeem-panel ${fromLink ? 'highlight' : ''}` },
      h('h3', {}, '🎁 兌換碼'),
      h('div', { class: 'row gap' }, this.codeInput, this.redeemBtn),
      h('p', { class: 'muted small' }, fromLink ? '已經幫你填好兌換碼，按「兌換」就能領取現金！' : '有兌換碼嗎？輸入後就能領取現金（大小寫、有沒有打「-」都可以）。'));
    this.loansEl = h('div', { class: 'loans' });
    this.txEl = h('div', { class: 'tx-list' });
    this.statsEl = h('div', { class: 'stats' });
    main.replaceChildren(h('div', { class: 'bank' },
      h('div', { class: 'bank-col' }, redeem, exchange, borrow),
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

  async redeem() {
    const code = this.codeInput.value.trim();
    if (!code) { toast('請輸入兌換碼', 'error'); this.codeInput.focus(); return; }
    this.redeemBtn.disabled = true;
    const r = await act('code:redeem', { code });
    this.redeemBtn.disabled = false;
    if (!r) return;
    this.codeInput.value = '';
    this.codeInput.closest('.redeem-panel').classList.remove('highlight');
    sound.win();
    toast(`🎁 兌換成功！獲得 ${fmt(r.amount)} 現金${r.note ? `（${r.note}）` : ''}`, 'success', 5000);
    if (location.hash.includes('code=')) history.replaceState(null, '', '#/bank');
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
      stat('德州勝率', winRate(s.holdemWins, s.holdemHands)),
      stat('德州輸贏', (s.holdemNet > 0 ? '+' : '') + fmt(s.holdemNet), s.holdemNet >= 0 ? 'good' : 'bad'),
      stat('最大底池', fmt(s.holdemBiggestPot)),
      stat('大老二局數', fmt(s.bigtwoGames)), stat('大老二勝場', fmt(s.bigtwoWins)),
      stat('大老二勝率', winRate(s.bigtwoWins, s.bigtwoGames)),
      stat('大老二輸贏', (s.bigtwoNet > 0 ? '+' : '') + fmt(s.bigtwoNet), s.bigtwoNet >= 0 ? 'good' : 'bad'),
      ...(mahjongOn() ? [
        stat('麻將局數', fmt(s.mahjongGames || 0)), stat('麻將胡牌', fmt(s.mahjongWins || 0)),
        stat('麻將勝率', winRate(s.mahjongWins || 0, s.mahjongGames || 0)),
        stat('麻將輸贏', ((s.mahjongNet || 0) > 0 ? '+' : '') + fmt(s.mahjongNet || 0), (s.mahjongNet || 0) >= 0 ? 'good' : 'bad'),
      ] : []));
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

// ---------------- 管理：兌換碼 ----------------
const CODE_STATUS = { active: ['可使用', 'good'], used: ['已用完', 'muted'], expired: ['已過期', 'muted'], disabled: ['已停用', 'bad'] };
const EXPIRY_OPTIONS = [['0', '永久有效'], ['1', '1 小時'], ['24', '24 小時'], ['72', '3 天'], ['168', '7 天'], ['720', '30 天']];
const redeemLink = (code) => `${location.origin}${location.pathname}#/bank?code=${encodeURIComponent(code)}`;
const fmtDate = (t) => new Date(t).toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

class AdminView {
  constructor(main) {
    this.main = main;
    this.offCodes = on('codes:changed', () => this.scheduleLoad());
    this.render();
  }

  render() {
    this.isAdmin = !!(state.me && state.me.isAdmin);
    if (!this.isAdmin) {
      this.main.replaceChildren(h('div', { class: 'admin-page' }, h('div', { class: 'panel' },
        h('h2', {}, '🔒 管理'),
        h('p', {}, '只有管理員可以產生兌換碼。'),
        h('p', { class: 'muted small' }, '設定方法：在伺服器加上環境變數 ADMIN_USERS=你的玩家名稱（多個用逗號隔開），伺服器重新啟動後就會看到這一頁。線上版在 Render 服務的 Environment 頁面設定。'))));
      return;
    }
    const num = (value, min) => h('input', { type: 'number', value, min, inputmode: 'numeric' });
    this.amount = num(100000, 1);
    this.count = num(1, 1);
    this.maxUses = num(1, 0);
    this.expiry = h('select', {}, EXPIRY_OPTIONS.map(([v, label]) => h('option', { value: v }, label)));
    this.custom = h('input', { placeholder: '留空＝自動產生，例如 K7PM-9QXA', maxlength: 30, autocomplete: 'off' });
    this.note = h('input', { placeholder: '例如：期中考加油', maxlength: 30 });
    this.preview = h('div', { class: 'muted small code-preview' });
    for (const el of [this.amount, this.count, this.maxUses, this.custom]) el.addEventListener('input', () => this.updatePreview());
    this.custom.addEventListener('input', () => { if (this.custom.value.trim()) this.count.value = 1; });
    const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', { class: 'muted' }, hint) : null);
    const quick = (label, v) => h('button', { class: 'btn small ghost', onclick: () => { this.amount.value = v; this.updatePreview(); } }, label);
    this.resultEl = h('div');
    this.listEl = h('div', { class: 'code-list' }, h('div', { class: 'muted' }, '讀取中…'));
    this.main.replaceChildren(h('div', { class: 'admin-page' },
      h('div', { class: 'panel' },
        h('h3', {}, '🎁 產生兌換碼'),
        h('p', { class: 'muted small' }, '玩家到「銀行」輸入兌換碼，現金就會直接入帳。同一個兌換碼，每個帳號只能兌換一次。'),
        h('div', { class: 'form-grid' },
          field('每個兌換碼送的現金', this.amount),
          field('要產生幾個', this.count, '1 ~ 100 個'),
          field('每個碼可以兌換幾次', this.maxUses, '1 = 一次性；0 = 不限次數'),
          field('有效期限', this.expiry),
          field('自訂兌換碼（選填）', this.custom, '3 ~ 20 個中英文或數字'),
          field('備註（選填）', this.note, '玩家兌換時會看到')),
        h('div', { class: 'row gap wrap' }, quick('10萬', 100000), quick('50萬', 500000), quick('100萬', 1000000), quick('500萬', 5000000), quick('1000萬', 10000000)),
        this.preview,
        h('div', { class: 'row gap' }, h('button', { class: 'btn primary', onclick: () => this.create() }, '產生兌換碼')),
        this.resultEl),
      h('div', { class: 'panel' },
        h('div', { class: 'section-head' }, h('h3', {}, '📋 兌換碼列表'),
          h('div', { class: 'row gap' },
            h('button', { class: 'btn small', onclick: () => this.load() }, '重新整理'),
            h('button', { class: 'btn small ghost', onclick: () => this.purge() }, '清除已用完、過期的'))),
        this.listEl)));
    this.updatePreview();
    this.load();
  }

  onMe() {
    if (!!(state.me && state.me.isAdmin) !== this.isAdmin) this.render();
  }

  updatePreview() {
    const amount = Number(this.amount.value) || 0;
    const count = this.custom.value.trim() ? 1 : Number(this.count.value) || 0;
    const uses = Number(this.maxUses.value);
    if (!(amount > 0 && count > 0)) { this.preview.textContent = ''; return; }
    const per = uses > 0 ? `每個碼最多 ${fmt(uses)} 人兌換` : '每個碼不限人數';
    const total = uses > 0 ? `，最多發出 ${fmt(amount * count * uses)} 現金` : '';
    this.preview.textContent = `將產生 ${count} 個兌換碼，每個 ${fmt(amount)}；${per}${total}。`;
  }

  async create() {
    const r = await act('admin:codes:create', {
      amount: this.amount.value,
      count: this.custom.value.trim() ? 1 : this.count.value,
      maxUses: this.maxUses.value,
      expiresInHours: Number(this.expiry.value),
      note: this.note.value,
      custom: this.custom.value,
    });
    if (!r) return;
    sound.chip();
    this.custom.value = '';
    this.showCreated(r.codes);
    this.load();
  }

  showCreated(codes) {
    const all = codes.map((c) => c.code).join('\n');
    this.resultEl.replaceChildren(h('div', { class: 'code-created' },
      h('div', { class: 'row gap wrap' },
        h('b', {}, `✅ 已產生 ${codes.length} 個兌換碼（每個 ${fmt(codes[0].amount)}）`),
        h('button', { class: 'btn small primary', onclick: () => copyText(all, codes.length > 1 ? '已複製全部兌換碼' : '已複製兌換碼') }, codes.length > 1 ? '全部複製' : '複製')),
      h('div', { class: 'muted small' }, '「複製連結」傳給朋友，點開登入後會自動填好兌換碼。'),
      h('div', { class: 'code-chips' }, codes.map((c) => h('div', { class: 'code-chip' },
        h('code', {}, c.code),
        h('button', { class: 'btn small ghost', onclick: () => copyText(c.code, '已複製兌換碼') }, '複製'),
        h('button', { class: 'btn small ghost', onclick: () => copyText(redeemLink(c.code), '已複製兌換連結') }, '複製連結'))))));
  }

  // 有人兌換時伺服器會通知，稍微合併一下再重新讀取
  scheduleLoad() {
    clearTimeout(this.loadTimer);
    this.loadTimer = setTimeout(() => this.load(), 300);
  }

  async load() {
    if (!this.isAdmin) return;
    const r = await act('admin:codes');
    if (r) this.renderList(r.codes);
  }

  renderList(codes) {
    if (!codes.length) {
      this.listEl.replaceChildren(h('div', { class: 'muted' }, '還沒有兌換碼，用上面的表單產生一個吧！'));
      return;
    }
    const now = clock.now();
    this.listEl.replaceChildren(...codes.map((c) => {
      const [label, cls] = CODE_STATUS[c.status] || ['', ''];
      const uses = c.maxUses > 0 ? `已兌換 ${c.uses}/${c.maxUses}` : `已兌換 ${c.uses} 次（不限次數）`;
      let expiry = '永久有效';
      const left = c.expiresAt ? c.expiresAt - now : 0;
      if (c.expiresAt) expiry = left <= 0 ? `${fmtDate(c.expiresAt)} 已過期` : left > 48 * 3600_000 ? `約 ${Math.round(left / 86400_000)} 天後到期` : `${fmtDuration(left)}後到期`;
      return h('div', { class: `code-item ${c.status}` },
        h('div', { class: 'code-top' },
          h('code', {}, c.code),
          h('b', { class: 'gold' }, `💵 ${fmt(c.amount)}`),
          h('span', { class: `code-status ${cls}` }, label)),
        h('div', { class: 'muted small' }, [uses, expiry, c.note ? `備註：${c.note}` : null, `${fmtDate(c.createdAt)} 由 ${c.createdBy || '?'} 建立`].filter(Boolean).join(' · ')),
        c.redeemed.length ? h('div', { class: 'small code-redeemers' }, '兌換者：', c.redeemed.map((x) => `${x.name}（${fmtDate(x.t)}）`).join('、')) : null,
        h('div', { class: 'row gap wrap code-actions' },
          h('button', { class: 'btn small ghost', onclick: () => copyText(c.code, '已複製兌換碼') }, '複製'),
          h('button', { class: 'btn small ghost', onclick: () => copyText(redeemLink(c.code), '已複製兌換連結') }, '複製連結'),
          h('button', { class: 'btn small', onclick: () => this.toggle(c) }, c.status === 'disabled' ? '重新啟用' : '停用'),
          h('button', { class: 'btn small danger', onclick: () => this.remove(c) }, '刪除')));
    }));
  }

  async toggle(c) {
    const r = await act('admin:codes:disable', { key: c.key, disabled: c.status !== 'disabled' });
    if (r) toast(c.status === 'disabled' ? `已重新啟用 ${c.code}` : `已停用 ${c.code}`, 'success');
  }

  async remove(c) {
    if (!(await confirmBox('刪除兌換碼', `確定要刪除 ${c.code} 嗎？刪除後就不能再兌換（已經兌換的人不受影響）。`, '刪除', 'danger'))) return;
    const r = await act('admin:codes:delete', { key: c.key });
    if (r) toast(`已刪除 ${c.code}`, 'success');
  }

  async purge() {
    if (!(await confirmBox('清除兌換碼', '要把「已用完」和「已過期」的兌換碼從列表刪掉嗎？（停用的會保留）', '清除', 'danger'))) return;
    const r = await act('admin:codes:purge');
    if (r) toast(r.removed ? `已清除 ${r.removed} 個兌換碼` : '沒有需要清除的兌換碼', 'success');
  }

  destroy() {
    this.offCodes();
    clearTimeout(this.loadTimer);
  }
}

// 勝率：贏的手數（局數）÷ 玩的手數（局數），還沒玩過顯示 -
const winRate = (wins, total) => (total > 0 ? `${Math.round((wins / total) * 1000) / 10}%` : '-');

// ---------------- 排行榜 ----------------
class RankView {
  constructor(main) {
    this.body = h('tbody');
    main.replaceChildren(h('div', { class: 'panel rank' },
      h('h2', {}, '🏆 富豪排行榜'),
      h('p', { class: 'muted small' }, '淨資產 = 現金 + 籌碼 + 桌上籌碼 − 貸款'),
      h('p', { class: 'muted small' }, `德州勝率 = 贏得底池（含平分）的手數 ÷ 參與的手數；大老二勝率 = 第一個出完的局數 ÷ 局數${mahjongOn() ? '；麻將勝率 = 胡牌的局數 ÷ 局數' : ''}`),
      h('div', { class: 'table-scroll' }, h('table', { class: 'rank-table' },
        h('thead', {}, h('tr', {}, (mahjongOn()
          ? ['#', '玩家', '淨資產', '負債', '德州輸贏', '大老二輸贏', '麻將輸贏', '德州勝率', '大老二勝率', '麻將勝率', '德州手數', '大老二局數', '麻將局數']
          : ['#', '玩家', '淨資產', '負債', '德州輸贏', '大老二輸贏', '德州勝率', '大老二勝率', '德州手數', '大老二局數']).map((x) => h('th', {}, x)))),
        this.body))));
    this.onLobby();
  }

  onLobby() {
    const L = state.lobby;
    if (!L) return;
    const sign = (n) => h('span', { class: n >= 0 ? 'good' : 'bad' }, (n > 0 ? '+' : '') + fmt(n));
    // 勝率後面附上「贏/總數」，樣本很少的 100% 一看就知道
    const rate = (wins = 0, total = 0) => (total > 0
      ? h('td', {}, h('b', {}, winRate(wins, total)), h('small', { class: 'muted rate-count' }, ` ${fmt(wins)}/${fmt(total)}`))
      : h('td', { class: 'muted' }, '-'));
    this.body.replaceChildren(...L.leaderboard.map((r, i) => h('tr', { class: r.username === state.me.username ? 'me' : '' },
      h('td', {}, ['🥇', '🥈', '🥉'][i] || i + 1),
      h('td', {}, r.username),
      h('td', {}, h('b', {}, fmt(r.netWorth))),
      h('td', { class: r.debt ? 'bad' : 'muted' }, r.debt ? fmt(r.debt) : '-'),
      h('td', {}, sign(r.holdemNet)),
      h('td', {}, sign(r.bigtwoNet)),
      mahjongOn() ? h('td', {}, sign(r.mahjongNet || 0)) : null,
      rate(r.holdemWins, r.hands),
      rate(r.bigtwoWins, r.games),
      mahjongOn() ? rate(r.mahjongWins, r.mahjongGames) : null,
      h('td', {}, fmt(r.hands)),
      h('td', {}, fmt(r.games)),
      mahjongOn() ? h('td', {}, fmt(r.mahjongGames || 0)) : null)));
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
      sec('🎁 兌換碼',
        '到「銀行」最上面的「兌換碼」輸入兌換碼，就能領取現金；大小寫、有沒有打「-」都可以。',
        '兌換碼由管理員產生，可能有使用次數或期限；同一個兌換碼，每個帳號只能兌換一次。'),
      sec('🤖 人機練習',
        `大廳的「人機練習」可以跟電腦對戰：德州撲克 1~8 位電腦、大老二 1~3 位電腦${mahjongOn() ? '、麻將 3 位電腦' : ''}，難度分簡單 / 普通 / 困難。`,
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
        '超時：首家自動出最小單張，否則自動過；連續兩次超時進入託管。'),
      !mahjongOn() ? null : sec('🀄 麻將（台灣十六張）',
        '4 人，每人 16 張，胡牌是 5 組（順子、刻子、槓）加 1 對，共 17 張。144 張牌含 8 張花，摸到花自動補牌。',
        '流程：莊家先打 → 依序摸牌、打牌。別人打的牌可以「胡」（任何人）、「碰」「槓」（任何人）、「吃」（只有下家）。優先順序：胡 > 碰、槓 > 吃；兩家同時胡由最近的下家截胡。',
        '槓：明槓、暗槓、加槓（碰過的牌再摸到第 4 張）。槓完從牌尾補一張；加槓的牌別人可以「搶槓」胡。',
        '牌牆留最後 16 張不摸，摸到這裡就流局；流局或莊家胡牌都是莊家連莊，閒家胡牌就換下家做莊，莊家輪一圈換圈風（東→南→西→北）。',
        '算錢：放槍的人付「底 + 台數 × 每台」；自摸三家都付。莊家胡牌或莊家付錢時多算「莊家 1 台」，連莊 n 次再加 2n 台（連 n 拉 n）。',
        '台數：自摸 1、門清 1、門清自摸 3、全求人 2、平胡 2、碰碰胡 4、三暗刻 2、四暗刻 5、五暗刻 8、混一色 4、清一色 8、字一色 16、三元牌刻子各 1、小三元 4、大三元 8、圈風 1、門風 1、小四喜 8、大四喜 16、獨聽 1、正花 1（每張）、花槓 2、八仙過海 8、海底撈月 1、河底撈魚 1、槓上開花 1、搶槓 1、天胡 24、地胡 16。0 台也可以胡（只拿底）。',
        '缺人時可以按空位的「＋ 電腦補位」，電腦的籌碼由賭場出；真人都離開後電腦也會離開。超時會自動出牌，連續兩次超時進入託管。')));
  }
}
