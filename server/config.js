'use strict';
// 所有可調整的遊戲參數都集中在這裡。

module.exports = {
  PORT: Number(process.env.PORT) || 3000,
  DATA_FILE: process.env.DATA_FILE || require('path').join(__dirname, '..', 'data', 'db.json'),

  // 經濟系統
  // 每位玩家初始資金。調高時，已註冊的帳號會在伺服器啟動時自動補發差額（每個帳號只補一次）
  STARTING_CASH: 5_000_000,
  CHIP_RATE: 1, // 1 元現金 = 1 籌碼

  // 銀行貸款
  BANK: {
    CREDIT_LIMIT: 5_000_000, // 未償還貸款總額上限（本金＋利息）
    MIN_LOAN: 10_000,
    PENALTY_MULTIPLIER: 3, // 逾期後利率倍數
    COLLECT_INTERVAL_MS: 60_000, // 逾期催收頻率
    PLANS: [
      { id: 'short', name: '短期週轉', hours: 1, ratePerHour: 0.03, desc: '1 小時內還清，每小時 3% 複利' },
      { id: 'mid', name: '標準貸款', hours: 6, ratePerHour: 0.015, desc: '6 小時內還清，每小時 1.5% 複利' },
      { id: 'long', name: '長期貸款', hours: 24, ratePerHour: 0.008, desc: '24 小時內還清，每小時 0.8% 複利' },
    ],
  },

  // 預設房間（伺服器啟動時建立，永不刪除）
  DEFAULT_ROOMS: [
    { type: 'holdem', name: '德州撲克・小額桌', settings: { sb: 500, bb: 1000, ante: 0, maxSeats: 9, actionTime: 30 } },
    { type: 'holdem', name: '德州撲克・高額桌', settings: { sb: 40_000, bb: 80_000, ante: 8_000, maxSeats: 6, actionTime: 30 } },
    { type: 'bigtwo', name: '大老二・每張 1,000', settings: { stake: 1000, maxSeats: 4, actionTime: 30, allowFlush: true, bombs: false } },
  ],

  // 麻將（台灣十六張）：還在調整中，先關閉（大廳、建房間、人機練習都看不到）。
  // 要在自己電腦上測試：用 MAHJONG_ENABLED=1 npm start 啟動
  MAHJONG_ENABLED: process.env.MAHJONG_ENABLED === '1',
  // 開放麻將時才會建立的預設房間：底 30 萬 / 台 10 萬、底 50 萬 / 台 20 萬；缺人可以加入電腦補位
  MAHJONG_ROOMS: [
    { type: 'mahjong', name: '麻將・30/10', settings: { base: 300_000, perTai: 100_000, actionTime: 20 } },
    { type: 'mahjong', name: '麻將・50/20', settings: { base: 500_000, perTai: 200_000, actionTime: 20 } },
  ],

  EMPTY_ROOM_TTL_MS: 5 * 60_000, // 玩家自建房間無人後多久刪除
  IDLE_KICK_MS: 5 * 60_000, // 暫離（德州）或斷線超過這麼久，自動離座、籌碼退回

  // 管理員（可以產生兌換碼）：玩家名稱，多個用逗號隔開。
  // 線上版在 Render 的 Environment 加上 ADMIN_USERS；自己電腦開伺服器也可以直接改下面這行，例如 'ADMIN_USERS || "小明,阿華"'
  ADMIN_USERS: (process.env.ADMIN_USERS || '').split(',').map((s) => s.trim()).filter(Boolean),

  // 兌換碼
  CODES: {
    MAX_AMOUNT: 1_000_000_000, // 每個兌換碼最多送多少現金
    MAX_BATCH: 100, // 一次最多產生幾個
    MAX_USES: 10_000, // 每個碼最多可以被兌換幾次（0 = 不限）
    FAIL_LIMIT: 5, // 每分鐘最多輸錯幾次（防止亂猜）
  },

  // 快發訊息（在桌子中央跳出大字），想加想改直接編輯這裡
  QUICK_MESSAGES: [
    '賭你不敢跟 😏',
    '俗辣 🐔',
    '愛你 ❤️',
    '讓你一把',
    '不好意思贏太多 🤑',
    '哎呀運氣好而已 🍀',
    '快點啦 ⏰',
    '你在唬爛吧？🤨',
    '穩了穩了 😎',
    '我要哭了 😭',
    '好牌！👍',
    '再來一把！🔥',
  ],
  QUICK_COOLDOWN_MS: 2000, // 每個人快發訊息的間隔

  // 人機練習：用練習籌碼，不影響現金、籌碼、排行榜與戰績
  PRACTICE: {
    HOLDEM: { sb: 500, bb: 1000, ante: 0, minBuyIn: 20_000, maxBuyIn: 200_000, actionTime: 30 },
    BIGTWO: { stake: 1000, minBuyIn: 39_000, maxBuyIn: 500_000, actionTime: 30, allowFlush: true, bombs: false },
    MAHJONG: { base: 300_000, perTai: 100_000, minBuyIn: 1_500_000, maxBuyIn: 30_000_000, actionTime: 20 },
    IDLE_TTL_MS: 2 * 60_000, // 離開練習房多久後自動關閉
  },
};
