// 桌子共用元件：買入對話框、紀錄 / 聊天側欄、快發訊息、籌碼飛行動畫、刪除房間
import { h, fmt, fmtTime, modal, toast, sound, buzz, confirmBox } from './util.js';
import { state, act, on } from './net.js';

// ---------------- 刪除房間 ----------------
// 自己建立的房間可以刪除（管理員可以刪除任何玩家建立的房間）；預設房間不行
export function canDeleteRoom(roomId) {
  const room = state.lobby && state.lobby.rooms.find((r) => r.id === roomId);
  if (!room || room.permanent || !state.me) return false;
  return room.createdBy === state.me.id || !!state.me.isAdmin;
}

export async function deleteRoom(roomId, name) {
  const ok = await confirmBox('刪除房間', `確定要刪除「${name}」嗎？坐在桌上的玩家會直接離座，桌上籌碼退回各自的籌碼帳戶。`, '刪除房間', 'danger');
  if (!ok) return false;
  const r = await act('room:delete', { roomId });
  if (r) toast('房間已刪除', 'success');
  return !!r;
}

// 牌桌上方的「刪除房間」按鈕：只有能刪的人看得到（refresh() 依目前資料更新）
export function deleteRoomButton(roomId, getName) {
  const btn = h('button', { class: 'btn ghost small room-del', title: '刪除這個房間', hidden: true, onclick: () => deleteRoom(roomId, getName()) },
    '🗑', h('span', { class: 'room-del-label' }, ' 刪除房間'));
  btn.refresh = () => { btn.hidden = !canDeleteRoom(roomId); };
  return btn;
}

// 買入 / 補充籌碼對話框（籌碼不足時可直接從現金兌換）
export function chipsDialog({ title, min, max, confirmLabel, onConfirm }) {
  const input = h('input', { type: 'number', min, step: 1, inputmode: 'numeric' });
  const range = h('input', { type: 'range', min, step: 1 });
  const held = h('b');
  const hint = h('div', { class: 'hint' });
  const exInput = h('input', { type: 'number', min: 1, inputmode: 'numeric' });
  const exBox = h('div', { class: 'inline-exchange' },
    h('div', { class: 'muted' }, '從現金兌換籌碼：'),
    h('div', { class: 'row' }, exInput,
      h('button', {
        class: 'btn success',
        onclick: async () => {
          const r = await act('bank:exchange', { dir: 'buy', amount: exInput.value });
          if (r) toast('兌換成功', 'success');
        },
      }, '兌換')));

  const refresh = () => {
    const chips = state.me ? state.me.chips : 0;
    const top = Math.min(max, chips);
    held.textContent = fmt(chips);
    range.max = Math.max(min, top);
    input.max = Math.max(min, top);
    if (!input.value || Number(input.value) > top) input.value = Math.max(min, Math.min(top, Number(input.value) || Math.min(top, max)));
    range.value = input.value;
    const need = Math.max(0, min - chips);
    hint.textContent = chips < min ? `籌碼不足！至少需要 ${fmt(min)}，還差 ${fmt(need)}` : `可帶入 ${fmt(min)} ~ ${fmt(top)}`;
    hint.className = chips < min ? 'hint bad' : 'hint';
    if (!exInput.value) exInput.value = Math.max(need, Math.min(max, state.me ? state.me.cash : 0));
  };
  input.addEventListener('input', () => { range.value = input.value; });
  range.addEventListener('input', () => { input.value = range.value; });
  const off = on('me', refresh);

  const quick = (label, fn) => h('button', { class: 'btn small ghost', onclick: () => { input.value = fn(); range.value = input.value; } }, label);
  const body = h('div', { class: 'chips-dialog' },
    h('div', { class: 'kv' }, '持有籌碼：', held),
    h('div', { class: 'row' }, input),
    range,
    h('div', { class: 'row gap' },
      quick('最低', () => min),
      quick('一半', () => Math.max(min, Math.floor(Math.min(max, state.me.chips) / 2))),
      quick('最高', () => Math.max(min, Math.min(max, state.me.chips)))),
    hint,
    exBox);
  refresh();
  modal({
    title,
    body,
    onClose: off,
    actions: [
      { label: '取消' },
      { label: confirmLabel, kind: 'primary', onClick: async () => (await onConfirm(Number(input.value))) ? true : false },
    ],
  });
}

// 右側欄：牌局紀錄 + 聊天
export class SidePanel {
  constructor() {
    this.tab = 'log';
    this.unread = 0;
    this.logList = h('div', { class: 'log-list' });
    this.chatList = h('div', { class: 'chat-list' });
    this.chatInput = h('input', { placeholder: '說點什麼…', maxlength: 200 });
    const sendChat = async () => {
      const text = this.chatInput.value.trim();
      if (!text) return;
      this.chatInput.value = '';
      await act('chat', { text });
    };
    this.chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); });
    this.tabLog = h('button', { class: 'tab active', onclick: () => this.show('log') }, '牌局紀錄');
    this.tabChat = h('button', { class: 'tab', onclick: () => this.show('chat') }, '聊天');
    this.el = h('aside', { class: 'side-panel' },
      h('div', { class: 'tabs' }, this.tabLog, this.tabChat,
        h('button', { class: 'icon-btn side-close', title: '收起', onclick: () => this.hide() }, '✕')),
      h('div', { class: 'pane log-pane' }, this.logList),
      h('div', { class: 'pane chat-pane', hidden: true }, this.chatList,
        h('div', { class: 'chat-input' }, this.chatInput, h('button', { class: 'btn small primary', onclick: sendChat }, '送出'))));
    // 📜 按鈕：手機上打開抽屜；平板 / 電腦上收起或展開右側欄
    this.badge = h('span', { class: 'side-badge', hidden: true });
    this.toggleBtn = h('button', { class: 'btn ghost small side-toggle', title: '牌局紀錄 / 聊天（收起 / 展開）', onclick: () => this.toggle() },
      '📜', h('span', { class: 'side-toggle-label' }, '紀錄'), this.badge);
    this.backdrop = h('div', { class: 'side-backdrop', onclick: () => this.setOpen(false) });
    this.open = false;
    this.collapsed = localStorage.getItem('sideCollapsed') === '1';
    document.body.classList.toggle('side-collapsed', this.collapsed);
    this.lastLogId = 0;
    this.offChat = on('chat', (m) => { if (m.scope === 'room') this.addChat(m); });
    this.offQuick = on('quick', (m) => this.addChat({ ...m, text: `「${m.text}」` }, 'quick'));
  }

  // 手機（直式或橫式）用抽屜；其他用可收起的側欄
  isDrawer() {
    return matchMedia('(max-width: 700px), (max-height: 500px)').matches;
  }

  visible() {
    return this.isDrawer() ? this.open : !this.collapsed;
  }

  toggle() {
    if (this.isDrawer()) this.setOpen(!this.open);
    else this.setCollapsed(!this.collapsed);
  }

  hide() {
    if (this.isDrawer()) this.setOpen(false);
    else this.setCollapsed(true);
  }

  setOpen(open) {
    this.open = open;
    document.body.classList.toggle('side-open', open);
    if (open && !this.backdrop.isConnected) document.body.append(this.backdrop);
    if (open && this.tab === 'chat') this.show('chat'); // 清除未讀
    this.updateBadge();
  }

  setCollapsed(collapsed) {
    this.collapsed = collapsed;
    localStorage.setItem('sideCollapsed', collapsed ? '1' : '0');
    document.body.classList.toggle('side-collapsed', collapsed);
    if (!collapsed && this.tab === 'chat') this.show('chat');
    this.updateBadge();
    window.dispatchEvent(new Event('resize')); // 桌子變寬了，重新排座位
  }

  updateBadge() {
    const n = this.visible() && this.tab === 'chat' ? 0 : this.unread;
    this.badge.hidden = !n;
    this.badge.textContent = n > 9 ? '9+' : String(n);
    this.toggleBtn.classList.toggle('on', this.visible());
  }

  show(tab) {
    this.tab = tab;
    this.tabLog.classList.toggle('active', tab === 'log');
    this.tabChat.classList.toggle('active', tab === 'chat');
    this.el.querySelector('.log-pane').hidden = tab !== 'log';
    this.el.querySelector('.chat-pane').hidden = tab !== 'chat';
    if (tab === 'chat') {
      this.unread = 0;
      this.tabChat.textContent = '聊天';
      this.chatList.scrollTop = this.chatList.scrollHeight;
    }
    this.updateBadge();
  }

  updateLog(log) {
    const atBottom = this.logList.scrollHeight - this.logList.scrollTop - this.logList.clientHeight < 40;
    for (const entry of log) {
      if (entry.id <= this.lastLogId) continue;
      this.lastLogId = entry.id;
      this.logList.append(h('div', { class: `log-line ${entry.kind}` }, h('span', { class: 'time' }, fmtTime(entry.t)), entry.text));
    }
    while (this.logList.children.length > 150) this.logList.firstChild.remove();
    if (atBottom) this.logList.scrollTop = this.logList.scrollHeight;
  }

  addChat(m, kind = '') {
    this.chatList.append(h('div', { class: `chat-line ${kind}` }, h('span', { class: 'time' }, fmtTime(m.t)), h('b', {}, m.from + '：'), m.text));
    this.chatList.scrollTop = this.chatList.scrollHeight;
    if (this.tab !== 'chat' || !this.visible()) {
      this.unread++;
      if (this.tab !== 'chat') this.tabChat.textContent = `聊天 (${this.unread})`;
    }
    this.updateBadge();
  }

  destroy() {
    this.offChat();
    this.offQuick();
    this.setOpen(false);
    this.backdrop.remove();
    document.body.classList.remove('side-collapsed'); // 只在牌桌上有作用
  }
}

// ---------- 快發訊息：按鈕 + 選單，收到時在桌子中央跳出大字 ----------
export class QuickChat {
  constructor(felt) {
    this.layer = h('div', { class: 'quick-layer' });
    felt.append(this.layer);
    this.menu = h('div', { class: 'quick-menu', hidden: true });
    this.btn = h('button', { class: 'btn quick-btn', onclick: (e) => { e.stopPropagation(); this.toggle(); } }, '💬 快發');
    this.el = h('div', { class: 'quick-wrap' }, this.btn, this.menu);
    this.onDocClick = (e) => { if (!this.el.contains(e.target)) this.close(); };
    document.addEventListener('click', this.onDocClick);
    this.offQuick = on('quick', (m) => this.show(m));
  }

  toggle() {
    if (!this.menu.hidden) return this.close();
    const msgs = state.quickMessages || [];
    this.menu.replaceChildren(...msgs.map((text, idx) => h('button', { class: 'quick-item', onclick: () => this.send(idx) }, text)));
    this.menu.hidden = false;
  }

  close() {
    this.menu.hidden = true;
  }

  async send(idx) {
    this.close();
    await act('quick', { idx });
  }

  show(m) {
    const el = h('div', { class: 'quick-msg' },
      h('div', { class: 'quick-from' }, m.from),
      h('div', { class: 'quick-text' }, m.text));
    this.layer.append(el);
    while (this.layer.children.length > 3) this.layer.firstChild.remove();
    sound.pop();
    setTimeout(() => el.remove(), 3200);
  }

  destroy() {
    document.removeEventListener('click', this.onDocClick);
    this.offQuick();
  }
}

// ---------- 籌碼飛行動畫 ----------
// 在桌面（felt）上加一層，籌碼從一個位置飛到另一個位置；座標以 felt 左上角為原點（px）
export class ChipFx {
  constructor(felt) {
    this.felt = felt;
    this.layer = h('div', { class: 'fx-layer' });
    felt.append(this.layer);
  }

  // 元素中心點（相對 felt 的內框；felt 有木頭邊框，要扣掉邊框寬度）
  pointOf(el) {
    if (!el) return null;
    const f = this.felt.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return {
      x: r.left - f.left - this.felt.clientLeft + r.width / 2,
      y: r.top - f.top - this.felt.clientTop + r.height / 2,
    };
  }

  fly(from, to, { count = 3, delay = 0, duration = 420 } = {}) {
    if (!from || !to || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (let k = 0; k < count; k++) {
      const chip = h('span', { class: 'chip-icon flying' });
      this.layer.append(chip);
      const jx = (Math.random() - 0.5) * 14;
      const jy = (Math.random() - 0.5) * 10;
      const at = (p, dx = 0, dy = 0) => `translate(${p.x + dx}px, ${p.y + dy}px) translate(-50%, -50%)`;
      const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 - 24 }; // 稍微拋起來
      const anim = chip.animate([
        { transform: at(from, jx, jy) + ' scale(.8)', opacity: 0 },
        { transform: at(mid, jx, jy) + ' scale(1.15)', opacity: 1, offset: 0.45 },
        { transform: at(to, jx / 2, jy / 2) + ' scale(1)', opacity: 1, offset: 0.9 },
        { transform: at(to, jx / 2, jy / 2) + ' scale(.9)', opacity: 0 },
      ], { duration, delay: delay + k * 60, easing: 'ease-out', fill: 'both' });
      anim.onfinish = () => chip.remove();
      anim.oncancel = () => chip.remove();
    }
  }
}

// ---------- All-in 全螢幕公告 ----------
// 蓋在整個畫面上，但不擋點擊（pointer-events: none），2.6 秒後自動消失
let allInEl = null;
export function showAllIn({ line, amount = 0, felt = null }) {
  if (allInEl) allInEl.remove();
  const el = h('div', { class: 'allin-overlay', role: 'status', 'aria-live': 'assertive' },
    h('div', { class: 'allin-flash' }),
    h('div', { class: 'allin-box' },
      h('div', { class: 'allin-fire' }, '🔥🔥🔥'),
      h('div', { class: 'allin-title' }, 'ALL IN'),
      h('div', { class: 'allin-name' }, line),
      amount > 0 ? h('div', { class: 'allin-amount' }, h('span', { class: 'chip-icon' }), fmt(amount)) : null));
  document.body.append(el);
  allInEl = el;
  sound.allin();
  buzz([60, 40, 200]);
  if (felt && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    felt.classList.remove('shake');
    void felt.offsetWidth; // 重新觸發動畫
    felt.classList.add('shake');
    setTimeout(() => felt.classList.remove('shake'), 600);
  }
  setTimeout(() => {
    el.remove();
    if (allInEl === el) allInEl = null;
  }, 2600);
}

// 依金額決定飛幾顆籌碼（越多錢越多顆）
export function chipCount(amount, unit) {
  const ratio = Math.max(1, amount / Math.max(1, unit));
  return Math.min(7, 2 + Math.floor(Math.log2(ratio)));
}

// 計時條：依伺服器 deadline 更新寬度
export function timerPercent(deadline, totalSec, now) {
  if (!deadline) return 0;
  return Math.max(0, Math.min(100, ((deadline - now) / (totalSec * 1000)) * 100));
}
