// 共用小工具：DOM、格式化、提示、對話框、撲克牌、音效
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

export const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');

export function fmtWan(n) {
  n = Math.round(Number(n) || 0);
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a >= 1e8) return sign + trim(a / 1e8) + '億';
  if (a >= 1e4) return sign + trim(a / 1e4) + '萬';
  return sign + a.toLocaleString('en-US');
}
function trim(x) {
  return (Math.round(x * 100) / 100).toString();
}

export function fmtDuration(ms) {
  const neg = ms < 0;
  ms = Math.abs(ms);
  const s = Math.floor(ms / 1000);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const str = hh > 0 ? `${hh}小時${String(mm).padStart(2, '0')}分` : `${mm}分${String(ss).padStart(2, '0')}秒`;
  return neg ? `逾期 ${str}` : str;
}

export function fmtTime(t) {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ---------- 提示訊息 ----------
export function toast(text, kind = 'info', ms = 3200) {
  let box = $('#toasts');
  if (!box) {
    box = h('div', { id: 'toasts' });
    document.body.append(box);
  }
  const el = h('div', { class: `toast ${kind}` }, text);
  box.append(el);
  setTimeout(() => el.classList.add('hide'), ms);
  setTimeout(() => el.remove(), ms + 400);
}

// 複製文字：https 用 Clipboard API；區域網路的 http 網址沒有這個 API，改用舊方法
export async function copyText(text, okMsg = '已複製') {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
    } else {
      const ta = h('textarea', { style: { position: 'fixed', top: '-1000px', opacity: '0' } }, text);
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) throw new Error('copy failed');
    }
    toast(okMsg, 'success');
  } catch {
    toast('無法自動複製，請手動選取文字複製', 'error');
  }
}

// ---------- 對話框 ----------
export function modal({ title, body, actions = [], onClose, wide = false }) {
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const footer = h('div', { class: 'modal-actions' },
    actions.map((a) => h('button', {
      class: `btn ${a.kind || ''}`,
      onclick: async () => {
        if (a.onClick) {
          const r = await a.onClick();
          if (r === false) return;
        }
        close();
      },
    }, a.label)));
  const box = h('div', { class: `modal ${wide ? 'wide' : ''}` },
    h('div', { class: 'modal-head' }, h('h3', {}, title), h('button', { class: 'icon-btn', onclick: close, title: '關閉' }, '✕')),
    h('div', { class: 'modal-body' }, body),
    actions.length ? footer : null);
  const overlay = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === overlay) close(); } }, box);
  document.body.append(overlay);
  document.addEventListener('keydown', onKey);
  const first = box.querySelector('input');
  if (first) setTimeout(() => first.focus(), 30);
  return { close, box };
}

export function confirmBox(title, text, okLabel = '確定', kind = 'primary') {
  return new Promise((resolve) => {
    let ok = false;
    modal({
      title,
      body: h('p', {}, text),
      actions: [
        { label: '取消' },
        { label: okLabel, kind, onClick: () => { ok = true; } },
      ],
      onClose: () => resolve(ok),
    });
  });
}

// ---------- 撲克牌 ----------
const SUIT = { c: '♣', d: '♦', h: '♥', s: '♠' };
export const rankLabel = (r) => (r === 'T' ? '10' : r);
export const cardText = (c) => rankLabel(c[0]) + SUIT[c[1]];

export function cardEl(code, extra = '') {
  if (!code) return h('div', { class: `card back ${extra}` });
  const red = code[1] === 'h' || code[1] === 'd';
  return h('div', { class: `card ${red ? 'red' : 'black'} ${extra}`, dataset: { card: code } },
    h('span', { class: 'c-rank' }, rankLabel(code[0])),
    h('span', { class: 'c-suit' }, SUIT[code[1]]),
    h('span', { class: 'c-big' }, SUIT[code[1]]));
}

// ---------- 翻牌動畫 ----------
// 每張牌第一次以正面出現時翻一次（牌背 → 正面）。記住開始時間，
// 畫面重繪時用負的 animation-delay 接續播放，不會重頭再翻或突然跳掉。
export const FLIP_MS = 520;
const flips = new Map(); // key -> 開始翻的時間
export function flipIn(el, key, delay = 0) {
  if (!el || !key) return el;
  const now = performance.now();
  let start = flips.get(key);
  if (start === undefined) {
    start = now + delay;
    flips.set(key, start);
    if (flips.size > 600) {
      for (const [k, t] of flips) if (now - t > 60_000) flips.delete(k);
    }
  }
  if (now - start >= FLIP_MS) return el; // 已經翻完
  el.classList.add('flip');
  el.style.setProperty('--fd', `${Math.round(start - now)}ms`);
  return el;
}

// ---------- 音效（Web Audio 合成，不需要音檔） ----------
let ctx = null;
export const sound = {
  muted: localStorage.getItem('muted') === '1',
  toggle() {
    this.muted = !this.muted;
    localStorage.setItem('muted', this.muted ? '1' : '0');
    return this.muted;
  },
  tone(freq, dur = 0.12, type = 'sine', vol = 0.12, delay = 0) {
    if (this.muted) return;
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      const t = ctx.currentTime + delay;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + dur + 0.02);
    } catch { /* 瀏覽器不支援就算了 */ }
  },
  turn() { this.tone(660, 0.12, 'triangle', 0.15); this.tone(880, 0.18, 'triangle', 0.15, 0.13); },
  chip(delay = 0) { this.tone(1800, 0.05, 'square', 0.04, delay); this.tone(2400, 0.04, 'square', 0.03, delay + 0.04); },
  card(delay = 0) { this.tone(320, 0.06, 'sawtooth', 0.03, delay); },
  flip(delay = 0) { this.tone(520, 0.05, 'triangle', 0.05, delay); this.tone(780, 0.05, 'triangle', 0.04, delay + 0.05); },
  win() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.2, 'triangle', 0.12, i * 0.1)); },
  fold() { this.tone(200, 0.12, 'sine', 0.08); },
  // All-in：低音轟一聲 + 往上衝的音階
  allin() {
    this.tone(70, 0.6, 'sine', 0.3);
    this.tone(110, 0.35, 'sawtooth', 0.08);
    [392, 523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.18, 'triangle', 0.1, 0.12 + i * 0.07));
  },
  pop() { this.tone(880, 0.07, 'sine', 0.1); this.tone(1320, 0.09, 'sine', 0.08, 0.06); },
  error() { this.tone(160, 0.2, 'square', 0.05); },
  // iPhone / Android 要在使用者第一次點擊時「解鎖」聲音，之後系統才讓網頁自己發聲
  unlock() {
    try {
      ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (ctx.state === 'suspended') ctx.resume();
      const b = ctx.createBuffer(1, 1, 22050);
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(ctx.destination);
      s.start(0);
    } catch { /* 不支援就算了 */ }
  },
};

// ---------- 手機專用：震動、螢幕不休眠 ----------
// 震動（Android 支援；iPhone 的 Safari 不支援，會自動略過）
export function buzz(pattern) {
  try { if (navigator.vibrate) navigator.vibrate(pattern); } catch { /* 略過 */ }
}

// 坐在桌上時讓螢幕保持亮著（iOS 16.4+、Android Chrome 支援）
let wakeLock = null;
let wantAwake = false;
export async function keepAwake(on) {
  wantAwake = on;
  try {
    if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { /* 省電模式等情況會被拒絕，沒關係 */ }
}
document.addEventListener('visibilitychange', () => {
  if (wantAwake && document.visibilityState === 'visible') keepAwake(true); // 切回來時重新要求
});

// 第一次觸控/點擊時解鎖聲音
const unlockOnce = () => {
  sound.unlock();
  window.removeEventListener('pointerdown', unlockOnce, true);
  window.removeEventListener('keydown', unlockOnce, true);
};
window.addEventListener('pointerdown', unlockOnce, true);
window.addEventListener('keydown', unlockOnce, true);

// ---------- 伺服器時間同步 ----------
export const clock = {
  offset: 0,
  sync(serverNow) { if (serverNow) this.offset = serverNow - Date.now(); },
  now() { return Date.now() + this.offset; },
};

// 分頁在背景時，輪到自己就讓標題閃爍提醒
const baseTitle = document.title;
let flashTimer = null;
export function notifyTurn() {
  if (!document.hidden || flashTimer) return;
  let on = false;
  flashTimer = setInterval(() => {
    on = !on;
    document.title = on ? '🔔 輪到你了！' : baseTitle;
  }, 900);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && flashTimer) {
    clearInterval(flashTimer);
    flashTimer = null;
    document.title = baseTitle;
  }
});
