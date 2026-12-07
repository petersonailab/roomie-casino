'use strict';
// 人機練習的電腦玩家：德州撲克與大老二的決策（純函式，方便測試）
const { newDeck } = require('./cards');
const { evaluate } = require('./holdem-eval');
const R = require('../shared/bigtwo-rules');
const M = require('../shared/mahjong-rules');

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

// ---------------- 麻將 ----------------
// 想法：向聽數（還差幾張聽牌）越小越好；一樣的話，看能讓手牌變好的牌還剩幾張（進張）。
// visible：桌上大家看得到的牌（河裡、吃碰出去的）各幾張，用來算剩幾張和哪些牌比較安全。
const MJ_SKILL = {
  easy: { mistake: 0.35, claimSkip: 0.3 },
  normal: { mistake: 0.08, claimSkip: 0.05 },
  hard: { mistake: 0, claimSkip: 0 },
};

// 3n+1 張的手牌：向聽數與進張數
function mjEval(hand, meldCount, visible) {
  const s = M.shanten(hand, meldCount);
  if (s < 0) return { s, uke: 0 };
  const mine = M.counts(hand);
  let uke = 0;
  for (let i = 0; i < 34; i++) {
    const left = 4 - mine[i] - (visible ? visible[i] : 0);
    if (left <= 0) continue;
    if (M.shanten([...hand, M.TILES[i]], meldCount) < s) uke += left;
  }
  return { s, uke };
}

// 要打哪一張：回傳 { tile, s, uke }
function mjBestDiscard(hand, meldCount, visible, level = 'normal') {
  const skill = MJ_SKILL[level] || MJ_SKILL.normal;
  const options = [];
  for (const t of new Set(hand)) {
    const rest = M.removeTiles(hand, [t]);
    const e = mjEval(rest, meldCount, visible);
    // 一樣好的時候：先丟字牌、么九；困難的電腦還會挑別人打過的牌（比較安全）
    let tie = 0;
    if (M.isHonor(t)) tie += 2;
    else if (M.numOf(t) === 1 || M.numOf(t) === 9) tie += 1;
    if (level === 'hard' && visible) tie += visible[M.INDEX[t]] * 0.6;
    options.push({ tile: t, s: e.s, uke: e.uke, tie });
  }
  options.sort((a, b) => a.s - b.s || b.uke - a.uke || b.tie - a.tie);
  if (Math.random() < skill.mistake && options.length > 1) {
    // 偶爾打錯：從還不算太差的選項裡隨便挑
    const ok = options.filter((o) => o.s <= options[0].s + 1);
    return ok[Math.floor(Math.random() * ok.length)];
  }
  return options[0];
}

// 輪到自己：{ action: 'tsumo' } | { action: 'kong', tile } | { action: 'discard', tile }
// s：hand（含剛摸的牌）, melds, options（turnOptions：canTsumo, kongs）, visible, level
function mahjongTurn(s) {
  if (s.options && s.options.canTsumo) return { action: 'tsumo' };
  const meldCount = s.melds.length;
  const level = s.level || 'normal';
  const now = mjBestDiscard(s.hand, meldCount, s.visible, level);
  // 槓：槓完手牌不會變差就槓（多摸一張、多一個暗刻）
  for (const k of (s.options && s.options.kongs) || []) {
    const rest = M.removeTiles(s.hand, k.kind === 'concealed' ? [k.tile, k.tile, k.tile, k.tile] : [k.tile]);
    if (!rest) continue;
    const after = M.shanten(rest, k.kind === 'concealed' ? meldCount + 1 : meldCount);
    if (after <= now.s && !(level === 'easy' && Math.random() < 0.5)) return { action: 'kong', tile: k.tile };
  }
  return { action: 'discard', tile: now.tile };
}

// 別人打牌時：{ action: 'win'|'pung'|'kong'|'chow'|'pass', tiles? }
// s：hand（3n+1 張）, melds, tile, options（win, pung, kong, chows）, visible, level
function mahjongClaim(s) {
  const o = s.options || {};
  if (o.win) return { action: 'win' };
  const level = s.level || 'normal';
  const skill = MJ_SKILL[level] || MJ_SKILL.normal;
  const meldCount = s.melds.length;
  const before = mjEval(s.hand, meldCount, s.visible);
  if (Math.random() < skill.claimSkip) return { action: 'pass' };
  // 明槓：槓完不會變差就槓
  if (o.kong) {
    const rest = M.removeTiles(s.hand, [s.tile, s.tile, s.tile]);
    if (rest && M.shanten(rest, meldCount + 1) <= before.s) return { action: 'kong' };
  }
  // 吃、碰：吃碰完再打一張，要比現在好（向聽數變少）才做；字牌的刻子（有台）不變差也碰
  let best = null;
  const tryMeld = (action, used, tiles) => {
    const rest = M.removeTiles(s.hand, used);
    if (!rest || !rest.length) return;
    const d = mjBestDiscard(rest, meldCount + 1, s.visible, 'hard');
    const valuable = action === 'pung' && M.isHonor(s.tile);
    const gain = before.s - d.s;
    if (gain > 0 || (valuable && gain >= 0)) {
      const score = gain * 100 + d.uke + (valuable ? 50 : 0) + (action === 'pung' ? 1 : 0);
      if (!best || score > best.score) best = { score, action, tiles };
    }
  };
  if (o.pung) tryMeld('pung', [s.tile, s.tile]);
  for (const pair of o.chows || []) tryMeld('chow', pair, pair);
  if (best) return { action: best.action, tiles: best.tiles };
  return { action: 'pass' };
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

module.exports = {
  BOT_NAMES, LEVELS, estimateEquity, holdemDecision, bigtwoDecision, chatter,
  mahjongTurn, mahjongClaim, mjBestDiscard,
};
