'use strict';
// 人機練習的電腦玩家：德州撲克與大老二的決策（純函式，方便測試）
const { newDeck } = require('./cards');
const { evaluate } = require('./holdem-eval');
const R = require('../shared/bigtwo-rules');

const BOT_NAMES = ['小美', '阿明', '老王', '阿嬤', '菜鳥', '老司機', '阿呆', '小胖', '阿珠', '大頭'];
const LEVELS = ['easy', 'normal', 'hard'];

// 不同難度：判斷誤差、詐唬頻率、模擬次數、跟注門檻
const SKILL = {
  easy: { noise: 0.16, bluff: 0.10, iters: 160, callLoose: 0.65 },
  normal: { noise: 0.07, bluff: 0.07, iters: 280, callLoose: 0.9 },
  hard: { noise: 0.03, bluff: 0.05, iters: 450, callLoose: 1.0 },
};

const FULL_DECK = newDeck();

// 蒙地卡羅估算勝率：隨機發完公牌與對手手牌，看自己贏的比例（平手按人數分）
function estimateEquity(hole, board, opponents, iters) {
  const known = new Set([...hole, ...board]);
  const deck = FULL_DECK.filter((c) => !known.has(c));
  const needBoard = 5 - board.length;
  const need = opponents * 2 + needBoard;
  let total = 0;
  for (let it = 0; it < iters; it++) {
    for (let k = 0; k < need; k++) {
      const j = k + Math.floor(Math.random() * (deck.length - k));
      const tmp = deck[k];
      deck[k] = deck[j];
      deck[j] = tmp;
    }
    const fullBoard = needBoard ? board.concat(deck.slice(opponents * 2, need)) : board;
    const mine = evaluate(hole.concat(fullBoard)).score;
    let lost = false;
    let ties = 0;
    for (let o = 0; o < opponents; o++) {
      const s = evaluate([deck[o * 2], deck[o * 2 + 1], ...fullBoard]).score;
      if (s > mine) { lost = true; break; }
      if (s === mine) ties++;
    }
    if (!lost) total += 1 / (ties + 1);
  }
  return total / iters;
}

// 德州撲克：回傳 { type: 'fold'|'check'|'call'|'bet'|'raise'|'allin', amount? }
// s：cards, board, toCall, pot（含桌上下注）, currentBet, canCheck, canRaise,
//    minRaiseTo, maxRaiseTo, stack, bb, opponents, level
function holdemDecision(s) {
  const skill = SKILL[s.level] || SKILL.normal;
  const opponents = Math.max(1, s.opponents);
  let eq = estimateEquity(s.cards, s.board, opponents, Math.round(skill.iters / Math.sqrt(opponents)));
  eq = Math.min(1, Math.max(0, eq + (Math.random() * 2 - 1) * skill.noise));
  const fair = 1 / (opponents + 1); // 平均每人該有的勝率
  const strength = eq / fair; // > 1 代表比平均好
  const potOdds = s.toCall > 0 ? s.toCall / (s.pot + s.toCall) : 0;
  const r = Math.random();

  const raiseTo = (fraction) => {
    const size = (s.pot + s.toCall) * fraction;
    const to = Math.round((s.currentBet + Math.max(size, s.bb)) / s.bb) * s.bb;
    return Math.min(s.maxRaiseTo, Math.max(s.minRaiseTo, to));
  };

  if (s.canRaise) {
    const monster = strength > 2.6 || eq > 0.85;
    const strong = strength > 1.8 || eq > 0.7;
    const good = strength > 1.35;
    const bluff = s.canCheck && r < skill.bluff;
    if (monster || (strong && r < 0.75) || (good && r < 0.3) || bluff) {
      // 很強而且籌碼不多時直接 All-in
      if (monster && (s.stack <= s.pot * 1.2 || r < 0.15)) return { type: 'allin' };
      const fraction = monster ? 0.8 + Math.random() * 0.5 : strong ? 0.6 + Math.random() * 0.4 : 0.45 + Math.random() * 0.3;
      const to = raiseTo(fraction);
      if (to >= s.maxRaiseTo) return { type: 'allin' };
      return { type: s.currentBet === 0 ? 'bet' : 'raise', amount: to };
    }
  }
  if (s.canCheck) return { type: 'check' };
  // 跟注：勝率夠支付底池賠率就跟；只差一點（例如補小盲）就跟
  if (eq >= potOdds * skill.callLoose + 0.03) return { type: 'call' };
  if (s.toCall <= s.bb / 2 && eq > fair * 0.6) return { type: 'call' };
  return { type: 'fold' };
}

// ---------------- 大老二 ----------------
const rankOf = (c) => R.ORDER.indexOf(c[0]); // 0 = 3 … 12 = 2

function countRanks(hand) {
  const m = new Map();
  for (const c of hand) m.set(c[0], (m.get(c[0]) || 0) + 1);
  return m;
}

// 這手牌會不會拆掉手上的對子 / 三條 / 鐵支
function breaksGroup(cards, counts) {
  const used = countRanks(cards);
  for (const [rank, n] of used) if ((counts.get(rank) || 0) > n) return true;
  return false;
}

const hasTwo = (cards) => cards.some((c) => c[0] === '2');

// 大老二：回傳 { pass: true } 或 { cards: [...] }
// s：hand, current（上家牌型，null = 自由出牌）, mustInclude, opts, minOppCards, level
function bigtwoDecision(s) {
  const plays = R.findPlays(s.hand, s.current, s.opts, s.mustInclude);
  if (!plays.length) return { pass: true };
  // 一次出完就贏
  const finisher = plays.find((p) => p.cards.length === s.hand.length);
  if (finisher) return { cards: finisher.cards };

  const level = s.level || 'normal';
  const counts = countRanks(s.hand);
  const danger = s.minOppCards <= 3; // 有人快出完了：要積極擋
  const endgame = s.hand.length <= 6;

  if (!s.current) {
    // 自由出牌：優先把小牌出掉，牌數多的牌型優先；早期不出 2 與炸彈
    let best = null;
    let bestScore = -Infinity;
    for (const p of plays) {
      if (!endgame && (hasTwo(p.cards) || R.isBomb(p.combo))) continue;
      const maxRank = Math.max(...p.cards.map(rankOf));
      let score = p.cards.length * 2.2 - maxRank;
      if (breaksGroup(p.cards, counts)) score -= 3;
      if (danger && p.cards.length === 1) score -= 4; // 對手快出完時不要出單張
      if (level === 'easy') score += Math.random() * 4;
      if (score > bestScore) { bestScore = score; best = p; }
    }
    return { cards: (best || plays[0]).cards };
  }

  // 跟牌：用最小、不拆組的牌壓
  if (level === 'easy' && !danger && Math.random() < 0.2) return { pass: true };
  const candidates = danger ? plays : plays.filter((p) => !breaksGroup(p.cards, counts));
  const choice = candidates[0] || plays[0];
  // 前期留著 2 與炸彈
  const precious = hasTwo(choice.cards) || R.isBomb(choice.combo);
  if (precious && !danger && !endgame && Math.random() < (level === 'hard' ? 0.75 : 0.55)) return { pass: true };
  return { cards: choice.cards };
}

// 電腦偶爾會用快發訊息嗆聲
const CHATTER = {
  bigWin: ['不好意思贏太多 🤑', '哎呀運氣好而已 🍀', '穩了穩了 😎'],
  allIn: ['賭你不敢跟 😏', '穩了穩了 😎'],
  bigLoss: ['我要哭了 😭', '再來一把！🔥'],
};
function chatter(kind, chance) {
  const list = CHATTER[kind];
  if (!list || Math.random() >= chance) return null;
  return list[Math.floor(Math.random() * list.length)];
}

module.exports = { BOT_NAMES, LEVELS, estimateEquity, holdemDecision, bigtwoDecision, chatter };
