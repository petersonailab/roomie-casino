// 桌子共用元件：買入對話框、紀錄 / 聊天側欄
import { h, fmt, fmtTime, modal, toast } from './util.js';
import { state, act, on } from './net.js';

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
      h('div', { class: 'tabs' }, this.tabLog, this.tabChat),
      h('div', { class: 'pane log-pane' }, this.logList),
      h('div', { class: 'pane chat-pane', hidden: true }, this.chatList,
        h('div', { class: 'chat-input' }, this.chatInput, h('button', { class: 'btn small primary', onclick: sendChat }, '送出'))));
    this.lastLogId = 0;
    this.offChat = on('chat', (m) => { if (m.scope === 'room') this.addChat(m); });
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

  addChat(m) {
    this.chatList.append(h('div', { class: 'chat-line' }, h('span', { class: 'time' }, fmtTime(m.t)), h('b', {}, m.from + '：'), m.text));
    this.chatList.scrollTop = this.chatList.scrollHeight;
    if (this.tab !== 'chat') {
      this.unread++;
      this.tabChat.textContent = `聊天 (${this.unread})`;
    }
  }

  destroy() {
    this.offChat();
  }
}

// 計時條：依伺服器 deadline 更新寬度
export function timerPercent(deadline, totalSec, now) {
  if (!deadline) return 0;
  return Math.max(0, Math.min(100, ((deadline - now) / (totalSec * 1000)) * 100));
}
