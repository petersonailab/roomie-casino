// 連線與全域狀態
import { toast, sound, clock } from './util.js';

export const socket = io({ transports: ['websocket', 'polling'] });
// features：伺服器開放的功能（麻將還在調整中，預設關閉）
export const state = { me: null, lobby: null, table: null, startingCash: 5_000_000, features: { mahjong: false } };

const listeners = new Map();
export function on(evt, fn) {
  if (!listeners.has(evt)) listeners.set(evt, new Set());
  listeners.get(evt).add(fn);
  return () => listeners.get(evt).delete(fn);
}
export function fire(evt, data) {
  for (const fn of listeners.get(evt) || []) {
    try { fn(data); } catch (e) { console.error(e); }
  }
}

export function send(event, data = {}) {
  return new Promise((resolve, reject) => {
    if (!socket.connected) return reject(new Error('尚未連線到伺服器'));
    socket.timeout(10000).emit(event, data, (err, res) => {
      if (err) return reject(new Error('伺服器沒有回應'));
      if (res && res.ok) resolve(res);
      else reject(new Error((res && res.error) || '發生錯誤'));
    });
  });
}

// 送出動作，失敗時顯示錯誤訊息並回傳 null
export async function act(event, data) {
  try {
    return await send(event, data);
  } catch (e) {
    toast(e.message, 'error');
    sound.error();
    return null;
  }
}

socket.on('me', (me) => { clock.sync(me.serverNow); state.me = me; fire('me', me); });
socket.on('hello', (info) => {
  if (info && info.startingCash) state.startingCash = info.startingCash;
  if (info && info.quickMessages) state.quickMessages = info.quickMessages;
  if (info && info.features) state.features = info.features;
  fire('hello', info);
});
socket.on('lobby', (lobby) => {
  state.lobby = lobby;
  if (lobby.startingCash) state.startingCash = lobby.startingCash;
  if (lobby.features) state.features = lobby.features;
  fire('lobby', lobby);
});
socket.on('table', (t) => { state.table = t; fire('table', t); });
socket.on('chat', (m) => fire('chat', m));
socket.on('quick', (m) => fire('quick', m));
socket.on('codes:changed', () => fire('codes:changed'));
socket.on('room:closed', (d) => fire('room:closed', d));
socket.on('notice', (n) => toast(n.text, n.kind || 'warn', 5000));
