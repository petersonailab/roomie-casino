'use strict';
const path = require('path');
const http = require('http');
const os = require('os');
const express = require('express');
const { Server } = require('socket.io');
const config = require('./config');
const { Store } = require('./store');
const { HoldemTable } = require('./holdem');
const { BigTwoTable } = require('./bigtwo');
const { MahjongTable } = require('./mahjong');
const { BOT_NAMES, LEVELS: BOT_LEVELS } = require('./bots');

function createApp({
  dataFile = config.DATA_FILE,
  databaseUrl = process.env.DATABASE_URL,
  port = config.PORT,
  quiet = false,
  adminUsers = config.ADMIN_USERS,
  mahjong = config.MAHJONG_ENABLED, // 麻將還在調整中：預設關閉
  idleKickMs = config.IDLE_KICK_MS,
} = {}) {
  const features = { mahjong: !!mahjong };
  const app = express();
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use('/shared', express.static(path.join(__dirname, '..', 'shared')));
  app.get('/healthz', (req, res) => res.json({ ok: true }));

  const server = http.createServer(app);
  const io = new Server(server, { pingTimeout: 20000 });
  const store = new Store({ file: dataFile, databaseUrl });
  // 在 Render 免費方案上沒有設定資料庫：每次休眠 / 重新部署都會清空存檔
  const ephemeral = !!process.env.RENDER && store.backend.kind === 'file';
  const rooms = new Map();
  const userSockets = new Map(); // userId -> Set<socket>
  const lastQuick = new Map(); // userId -> 上次快發訊息的時間
  const redeemFails = new Map(); // userId -> 最近輸錯兌換碼的時間
  const admins = new Set(adminUsers.map((n) => String(n).trim().toLowerCase()));
  const isAdmin = (userId) => {
    const u = store.get(userId);
    return !!u && admins.has(u.username.toLowerCase());
  };
  let roomSeq = 0;

  store.tableStackProvider = () => {
    const total = new Map();
    for (const t of rooms.values()) {
      for (const [uid, amt] of t.committedStacks()) total.set(uid, (total.get(uid) || 0) + amt);
    }
    return total;
  };

  // ---------- 推送 ----------
  const pendingMe = new Set();
  function pushMe(userId) {
    if (!userSockets.has(userId)) return;
    if (pendingMe.has(userId)) return;
    pendingMe.add(userId);
    setImmediate(() => {
      pendingMe.delete(userId);
      const socks = userSockets.get(userId);
      if (!socks || !store.get(userId)) return;
      const me = store.summary(userId);
      me.isAdmin = isAdmin(userId);
      me.seats = [];
      me.practice = null;
      for (const t of rooms.values()) {
        if (t.practice) {
          if (t.ownerId === userId) me.practice = { roomId: t.id, name: t.name, type: t.type };
        } else if (t.seatOf(userId) >= 0) {
          me.seats.push({ roomId: t.id, name: t.name, type: t.type });
        }
      }
      for (const s of socks) s.emit('me', me);
    });
  }

  function notice(userId, text, kind = 'warn') {
    const socks = userSockets.get(userId);
    if (socks) for (const s of socks) s.emit('notice', { text, kind });
  }

  // 兌換碼有變動（有人兌換、新增、停用…）：通知線上的管理員更新列表
  function notifyAdmins() {
    for (const [uid, socks] of userSockets) {
      if (isAdmin(uid)) for (const s of socks) s.emit('codes:changed');
    }
  }

  store.on('user', pushMe);
  store.on('notice', (uid, text) => notice(uid, text));

  let lobbyTimer = null;
  function lobbyPayload() {
    return {
      // 人機練習房是私人的，不列在大廳
      rooms: [...rooms.values()].filter((t) => !t.practice)
        .map((t) => ({ ...t.info(), watchers: io.sockets.adapter.rooms.get('room:' + t.id)?.size || 0 })),
      online: [...userSockets.keys()].map((id) => store.get(id)?.username).filter(Boolean),
      leaderboard: store.leaderboard().slice(0, 20),
      bank: { plans: config.BANK.PLANS, penaltyMultiplier: config.BANK.PENALTY_MULTIPLIER, creditLimit: config.BANK.CREDIT_LIMIT, minLoan: config.BANK.MIN_LOAN },
      server: { storage: store.backend.kind, ephemeral },
      startingCash: config.STARTING_CASH,
      features,
    };
  }
  function pushLobby() {
    if (lobbyTimer) return;
    lobbyTimer = setTimeout(() => {
      lobbyTimer = null;
      io.to('lobby').emit('lobby', lobbyPayload());
    }, 300);
  }

  function broadcastTable(t) {
    if (t._pendingEmit) return;
    t._pendingEmit = true;
    setImmediate(() => {
      t._pendingEmit = false;
      const members = io.sockets.adapter.rooms.get('room:' + t.id);
      if (members) {
        for (const sid of members) {
          const s = io.sockets.sockets.get(sid);
          if (s) s.emit('table', t.stateFor(s.data.userId));
        }
      }
      if (t.practice) return; // 練習籌碼不影響任何人的資產，也不在大廳
      // 籌碼變動 → 更新每位入座玩家的資產
      for (const p of t.seats) if (p) pushMe(p.userId);
      pushLobby();
    });
  }

  const watcherCount = (t) => io.sockets.adapter.rooms.get('room:' + t.id)?.size || 0;

  function createRoom({ type, name, settings, permanent = false, createdBy = null, practice = null }) {
    const id = 'r' + (++roomSeq);
    const Cls = { holdem: HoldemTable, bigtwo: BigTwoTable, mahjong: MahjongTable }[type] || null;
    if (!Cls) throw new Error('未知的遊戲類型');
    if (type === 'mahjong' && !features.mahjong) throw new Error('麻將還在調整中，暫時關閉');
    const t = new Cls({ id, name, settings, store, permanent, createdBy, practice });
    t.onChange = () => broadcastTable(t);
    t.onNotice = (uid, text) => notice(uid, text, 'info');
    t.isOnline = (uid) => userSockets.has(uid);
    if (practice) {
      t.shouldPause = () => watcherCount(t) === 0;
      t.onQuick = (p, text) => io.to('room:' + t.id).emit('quick', {
        from: p.name, seat: t.seats.indexOf(p), text, t: Date.now(), bot: true,
      });
    }
    t.emptySince = Date.now();
    rooms.set(id, t);
    pushLobby();
    return t;
  }

  function destroyRoom(t) {
    t.destroy();
    rooms.delete(t.id);
    if (t.practice) pushMe(t.ownerId);
    else pushLobby();
  }

  // 刪除房間：坐著的人全部離座（籌碼退回），在看的人回到大廳
  function closeRoom(t, reason) {
    t.seats.forEach((p, i) => { if (p && t.seats[i]) t.removeSeat(i); });
    io.to('room:' + t.id).emit('room:closed', { roomId: t.id, reason });
    for (const sid of [...(io.sockets.adapter.rooms.get('room:' + t.id) || [])]) {
      const s = io.sockets.sockets.get(sid);
      if (!s) continue;
      s.leave('room:' + t.id);
      if (s.data.roomId === t.id) s.data.roomId = null;
    }
    destroyRoom(t);
  }

  for (const r of config.DEFAULT_ROOMS) createRoom({ ...r, permanent: true });
  if (features.mahjong) for (const r of config.MAHJONG_ROOMS) createRoom({ ...r, permanent: true });

  // 清除沒人的自建房間；長時間暫離、斷線的玩家自動離座
  const gcTimer = setInterval(() => {
    const now = Date.now();
    for (const t of rooms.values()) {
      if (!t.practice && idleKickMs > 0) t.kickIdle(now, idleKickMs);
      if (t.permanent) continue;
      const watchers = watcherCount(t);
      if (t.practice) {
        // 練習房：房主離開一段時間就關掉（電腦一直坐著，所以只看有沒有人在看）
        if (watchers > 0) t.emptySince = now;
        else if (now - t.emptySince > config.PRACTICE.IDLE_TTL_MS) destroyRoom(t);
        continue;
      }
      if (t.seatedCount() > 0 || watchers > 0) { t.emptySince = now; continue; }
      if (now - t.emptySince > config.EMPTY_ROOM_TTL_MS) destroyRoom(t);
    }
  }, 30_000);

  const collectTimer = setInterval(() => store.collectOverdue(), config.BANK.COLLECT_INTERVAL_MS);
  const saveTimer = setInterval(() => store.periodicSave(), 30_000);
  let resaveTimer = null;

  // ---------- Socket 事件 ----------
  io.on('connection', (socket) => {
    socket.emit('hello', { startingCash: config.STARTING_CASH, quickMessages: config.QUICK_MESSAGES, features });
    const on = (event, handler, needAuth = true) => {
      socket.on(event, (data, ack) => {
        try {
          if (needAuth && !socket.data.userId) throw new Error('請先登入');
          const res = handler(data || {}) || {};
          if (typeof ack === 'function') ack({ ok: true, ...res });
        } catch (e) {
          if (!quiet && !(e instanceof Error && /[一-鿿]/.test(e.message))) console.error(event, e);
          if (typeof ack === 'function') ack({ ok: false, error: e.message || String(e) });
        }
      });
    };

    const user = () => store.get(socket.data.userId);
    const currentTable = () => {
      const t = rooms.get(socket.data.roomId);
      if (!t) throw new Error('你不在任何房間');
      return t;
    };

    function bind(u, token) {
      if (socket.data.userId) unbind();
      socket.data.userId = u.id;
      socket.data.token = token;
      if (!userSockets.has(u.id)) userSockets.set(u.id, new Set());
      userSockets.get(u.id).add(socket);
      socket.join('lobby');
      pushMe(u.id);
      socket.emit('lobby', lobbyPayload());
      pushLobby();
      for (const t of rooms.values()) if (t.seatOf(u.id) >= 0) broadcastTable(t);
      return { token, user: { ...store.summary(u.id), isAdmin: isAdmin(u.id) } };
    }

    function unbind() {
      const uid = socket.data.userId;
      if (!uid) return;
      const set = userSockets.get(uid);
      if (set) {
        set.delete(socket);
        if (!set.size) userSockets.delete(uid);
      }
      socket.data.userId = null;
      leaveRoom();
      for (const t of rooms.values()) if (t.seatOf(uid) >= 0) broadcastTable(t);
      pushLobby();
    }

    function leaveRoom() {
      if (socket.data.roomId) {
        socket.leave('room:' + socket.data.roomId);
        const t = rooms.get(socket.data.roomId);
        socket.data.roomId = null;
        if (t) pushLobby();
      }
    }

    on('auth:register', ({ username, password }) => {
      const { user: u, token } = store.register(username, password);
      store.saveNow();
      return bind(u, token);
    }, false);

    on('auth:login', ({ username, password }) => {
      const { user: u, token } = store.login(username, password);
      return bind(u, token);
    }, false);

    on('auth:token', ({ token }) => {
      const u = store.byToken(token);
      if (!u) throw new Error('登入已過期，請重新登入');
      return bind(u, token);
    }, false);

    on('auth:logout', () => {
      store.logout(socket.data.token);
      unbind();
    });

    // 銀行
    on('bank:exchange', ({ dir, amount }) => { store.exchange(socket.data.userId, dir, amount); });
    on('bank:borrow', ({ planId, amount }) => { store.borrow(socket.data.userId, planId, amount); pushLobby(); });
    on('bank:repay', ({ loanId, amount }) => { store.repay(socket.data.userId, loanId, amount); pushLobby(); });

    // 兌換碼：玩家兌換（每分鐘輸錯太多次就暫停，避免亂猜）
    on('code:redeem', ({ code }) => {
      const uid = socket.data.userId;
      const now = Date.now();
      const fails = (redeemFails.get(uid) || []).filter((t) => now - t < 60_000);
      if (fails.length >= config.CODES.FAIL_LIMIT) throw new Error('輸錯太多次了，請 1 分鐘後再試');
      try {
        const r = store.redeemCode(uid, code);
        redeemFails.delete(uid);
        pushLobby(); // 排行榜的淨資產變了
        notifyAdmins();
        return r;
      } catch (e) {
        fails.push(now);
        redeemFails.set(uid, fails);
        throw e;
      }
    });

    // 兌換碼管理（只有管理員）
    const requireAdmin = () => {
      if (!isAdmin(socket.data.userId)) throw new Error('只有管理員可以管理兌換碼');
    };
    on('admin:codes', () => {
      requireAdmin();
      return { codes: store.listCodes() };
    });
    on('admin:codes:create', (opts) => {
      requireAdmin();
      const created = store.createCodes(opts, socket.data.userId);
      notifyAdmins();
      return { codes: created.map((c) => ({ key: c.key, code: c.code, amount: c.amount, maxUses: c.maxUses, expiresAt: c.expiresAt, note: c.note })) };
    });
    on('admin:codes:disable', ({ key, disabled }) => {
      requireAdmin();
      store.setCodeDisabled(key, disabled);
      notifyAdmins();
    });
    on('admin:codes:delete', ({ key }) => {
      requireAdmin();
      store.deleteCode(key);
      notifyAdmins();
    });
    on('admin:codes:purge', () => {
      requireAdmin();
      const removed = store.purgeCodes();
      notifyAdmins();
      return { removed };
    });

    // 房間
    on('room:create', ({ type, name, settings }) => {
      name = String(name || '').trim().slice(0, 20);
      if (!name) throw new Error('請輸入房間名稱');
      if (rooms.size >= 40) throw new Error('房間太多了，請先使用現有房間');
      const t = createRoom({ type, name, settings: settings || {}, createdBy: socket.data.userId });
      return { roomId: t.id };
    });

    on('room:join', ({ roomId }) => {
      const t = rooms.get(roomId);
      if (!t) throw new Error('房間不存在（練習房離開一段時間後會自動關閉）');
      if (t.practice && t.ownerId !== socket.data.userId) throw new Error('這是別人的人機練習房');
      leaveRoom();
      socket.data.roomId = t.id;
      socket.join('room:' + t.id);
      socket.emit('table', t.stateFor(socket.data.userId));
      if (t.practice) {
        t.emptySince = Date.now();
        t.wake(); // 有人回來了，繼續開局
      }
      pushLobby();
      return {};
    });

    on('room:leave', () => { leaveRoom(); });

    // 刪除自己建立的房間（管理員可以刪除任何玩家建立的房間）；牌局進行中不能刪
    on('room:delete', ({ roomId }) => {
      const t = rooms.get(roomId);
      if (!t || t.practice) throw new Error('房間不存在');
      if (t.permanent) throw new Error('預設房間不能刪除');
      if (t.createdBy !== socket.data.userId && !isAdmin(socket.data.userId)) throw new Error('只有建立房間的人可以刪除');
      if (t.busy()) throw new Error('牌局進行中，等這一手（局）結束再刪除');
      closeRoom(t, `「${t.name}」已經被刪除`);
    });

    // ---------- 人機練習：練習籌碼、私人房間、不影響真實資金 ----------
    on('practice:start', ({ type, bots: botCount, level }) => {
      const u = user();
      if (!['holdem', 'bigtwo', 'mahjong'].includes(type)) throw new Error('未知的遊戲類型');
      if (type === 'mahjong' && !features.mahjong) throw new Error('麻將還在調整中，暫時關閉');
      const maxBots = type === 'holdem' ? 8 : 3;
      // 麻將一定要 4 個人：固定 3 位電腦
      const n = type === 'mahjong' ? 3 : Math.min(maxBots, Math.max(1, Math.floor(Number(botCount)) || 1));
      const lv = BOT_LEVELS.includes(level) ? level : 'normal';
      // 一個人同時只有一間練習房：開新的就把舊的關掉
      for (const old of [...rooms.values()]) if (old.practice && old.ownerId === u.id) destroyRoom(old);
      const settings = type === 'holdem'
        ? { ...config.PRACTICE.HOLDEM, maxSeats: n + 1 }
        : type === 'bigtwo' ? { ...config.PRACTICE.BIGTWO, maxSeats: n + 1 } : { ...config.PRACTICE.MAHJONG };
      const t = createRoom({ type, name: `🤖 ${u.username} 的人機練習`, settings, practice: { ownerId: u.id, level: lv } });
      t.sit(u, 0, t.settings.maxBuyIn); // 練習籌碼：不會從你的籌碼扣
      if (type !== 'holdem') t.seats[0].ready = true;
      const names = [...BOT_NAMES].sort(() => Math.random() - 0.5);
      for (let k = 1; k <= n; k++) t.addBot(k, names[k - 1]);
      t.addLog(`🤖 人機練習開始（${n} 位電腦，難度：${{ easy: '簡單', normal: '普通', hard: '困難' }[lv]}）。使用練習籌碼，不影響真實資金。`, 'hand');
      pushMe(u.id);
      return { roomId: t.id };
    });

    on('practice:end', () => {
      const uid = socket.data.userId;
      for (const t of [...rooms.values()]) {
        if (!t.practice || t.ownerId !== uid) continue;
        if (socket.data.roomId === t.id) leaveRoom();
        destroyRoom(t);
      }
    });

    on('table:sit', ({ seat, buyIn }) => { currentTable().sit(user(), seat, buyIn); });
    on('table:stand', () => { currentTable().stand(socket.data.userId); });
    on('table:topup', ({ amount }) => { currentTable().topUp(socket.data.userId, amount); });

    on('holdem:action', ({ type, amount }) => {
      const t = currentTable();
      if (t.type !== 'holdem') throw new Error('這不是德州撲克桌');
      t.act(socket.data.userId, String(type), amount);
    });
    on('holdem:sitout', ({ value }) => {
      const t = currentTable();
      if (t.type !== 'holdem') throw new Error('這不是德州撲克桌');
      t.setSitOut(socket.data.userId, !!value);
    });
    on('holdem:show', () => {
      const t = currentTable();
      if (t.type !== 'holdem') throw new Error('這不是德州撲克桌');
      t.showCards(socket.data.userId);
    });

    on('bigtwo:ready', ({ value }) => {
      const t = currentTable();
      if (t.type !== 'bigtwo') throw new Error('這不是大老二桌');
      t.setReady(socket.data.userId, !!value);
    });
    on('bigtwo:play', ({ cards }) => {
      const t = currentTable();
      if (t.type !== 'bigtwo') throw new Error('這不是大老二桌');
      t.play(socket.data.userId, cards);
    });
    on('bigtwo:pass', () => {
      const t = currentTable();
      if (t.type !== 'bigtwo') throw new Error('這不是大老二桌');
      t.pass(socket.data.userId);
    });
    on('bigtwo:auto', ({ value }) => {
      const t = currentTable();
      if (t.type !== 'bigtwo') throw new Error('這不是大老二桌');
      t.setAuto(socket.data.userId, !!value);
    });

    // 麻將
    const mahjongTable = () => {
      const t = currentTable();
      if (t.type !== 'mahjong') throw new Error('這不是麻將桌');
      return t;
    };
    on('mahjong:discard', ({ tile }) => { mahjongTable().discard(socket.data.userId, tile); });
    on('mahjong:tsumo', () => { mahjongTable().tsumo(socket.data.userId); });
    on('mahjong:kong', ({ tile }) => { mahjongTable().kong(socket.data.userId, tile); });
    on('mahjong:claim', ({ action, tiles }) => { mahjongTable().claim(socket.data.userId, action, tiles); });
    on('mahjong:ready', ({ value }) => { mahjongTable().setReady(socket.data.userId, !!value); });
    on('mahjong:auto', ({ value }) => { mahjongTable().setAuto(socket.data.userId, !!value); });
    // 缺人時：坐在桌上的玩家可以請電腦補位，或請電腦離開
    on('mahjong:addBot', ({ seat }) => {
      const t = mahjongTable();
      if (t.seatOf(socket.data.userId) < 0) throw new Error('要先坐下才能加入電腦');
      t.addBot(seat);
    });
    on('mahjong:removeBot', ({ seat }) => {
      const t = mahjongTable();
      if (t.seatOf(socket.data.userId) < 0) throw new Error('要先坐下才能請電腦離開');
      t.removeBot(seat);
    });

    on('chat', ({ text }) => {
      text = String(text || '').trim().slice(0, 200);
      if (!text) return;
      const msg = { from: user().username, text, t: Date.now() };
      if (socket.data.roomId) io.to('room:' + socket.data.roomId).emit('chat', { ...msg, scope: 'room' });
      else io.to('lobby').emit('chat', { ...msg, scope: 'lobby' });
    });

    // 快發訊息：只能送預設的句子，每人有冷卻時間
    on('quick', ({ idx }) => {
      const t = currentTable();
      const text = config.QUICK_MESSAGES[Number(idx)];
      if (!Number.isInteger(Number(idx)) || !text) throw new Error('沒有這句話');
      const now = Date.now();
      const u = user();
      if (now - (lastQuick.get(u.id) || 0) < config.QUICK_COOLDOWN_MS) throw new Error('講太快了，等一下再說 😅');
      lastQuick.set(u.id, now);
      io.to('room:' + t.id).emit('quick', { from: u.username, seat: t.seatOf(u.id), text, t: now });
    });

    socket.on('disconnect', () => unbind());
  });

  // 存檔讀取完成後才開始接受連線
  async function listen(cb) {
    await store.ready;
    const actual = await new Promise((resolve) => {
      server.listen(port, '0.0.0.0', () => resolve(server.address().port));
    });
    if (!quiet) {
      console.log('\n🎰 室友賭場已啟動！');
      console.log(`   存檔位置：  ${store.backend.describe()}`);
      if (process.env.RENDER_EXTERNAL_URL) {
        console.log(`   公開網址：  ${process.env.RENDER_EXTERNAL_URL}   ← 傳給朋友`);
      } else {
        console.log(`   本機：      http://localhost:${actual}`);
        for (const list of Object.values(os.networkInterfaces())) {
          for (const a of list || []) {
            if (a.family === 'IPv4' && !a.internal) console.log(`   區域網路：  http://${a.address}:${actual}   ← 室友連這個`);
          }
        }
        console.log('   按 Ctrl+C 關閉伺服器（資料會自動存檔）');
      }
      console.log(admins.size
        ? `   管理員：    ${adminUsers.join('、')}（可以產生兌換碼）`
        : '   管理員：    未設定（要產生兌換碼，請設定環境變數 ADMIN_USERS=你的名稱）');
      if (ephemeral) console.log('   ⚠️ 沒有設定 DATABASE_URL：伺服器休眠或重新部署後，所有帳號都會重置！');
      console.log('');
    }
    // 雲端重新部署時，舊伺服器關閉前會再存一次檔，可能蓋掉新伺服器剛存的資料；
    // 等舊伺服器確定關掉後，把新伺服器目前的狀態再存一次。
    resaveTimer = setTimeout(() => store.markDirty(), 90_000);
    resaveTimer.unref();
    if (cb) cb(actual);
    return actual;
  }

  async function shutdown() {
    clearInterval(gcTimer);
    clearInterval(collectTimer);
    clearInterval(saveTimer);
    clearTimeout(resaveTimer);
    for (const t of rooms.values()) t.destroy();
    try {
      await store.close();
    } catch (e) {
      console.error('存檔失敗：', e.message);
    }
    io.close();
    await new Promise((r) => server.close(() => r()));
  }

  function close(cb) {
    shutdown().then(() => cb && cb());
  }

  return { app, server, io, store, rooms, listen, close, createRoom };
}

if (require.main === module) {
  const instance = createApp();
  instance.listen().catch((e) => {
    console.error('❌ 無法啟動伺服器：', e.message);
    process.exit(1);
  });
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    console.log('\n正在存檔並關閉…');
    setTimeout(() => process.exit(0), 10_000).unref(); // 最多等 10 秒
    try { await instance.store.flush(); } catch (e) { console.error(e); }
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

module.exports = { createApp };
