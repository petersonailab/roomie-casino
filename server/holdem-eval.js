'use strict';
// 德州撲克牌力評估：從 1~7 張牌中找出最佳的 5 張組合。

const RANK_VAL = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, T: 10, J: 11, Q: 12, K: 13, A: 14 };
const RANK_LABEL = { 1: 'A', 2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9', 10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A' };
const CATEGORY_NAMES = ['高牌', '一對', '兩對', '三條', '順子', '同花', '葫蘆', '四條', '同花順', '皇家同花順'];

function findStraight(sortedDesc) {
  const uniq = [];
  const seen = new Set();
  for (const p of sortedDesc) {
    if (!seen.has(p.r)) { seen.add(p.r); uniq.push(p); }
  }
  if (uniq.length && uniq[0].r === 14) uniq.push({ c: uniq[0].c, r: 1, s: uniq[0].s });
  for (let i = 0; i + 4 < uniq.length; i++) {
    if (uniq[i].r - uniq[i + 4].r === 4) return uniq.slice(i, i + 5);
  }
  return null;
}

function encode(cat, tb) {
  let score = cat;
  for (let i = 0; i < 5; i++) score = score * 15 + (tb[i] || 0);
  return score;
}

const L = (r) => RANK_LABEL[r];

function evaluate(cards) {
  const parsed = cards.map((c) => ({ c, r: RANK_VAL[c[0]], s: c[1] })).sort((a, b) => b.r - a.r);
  const bySuit = { c: [], d: [], h: [], s: [] };
  const byRank = new Map();
  for (const p of parsed) {
    bySuit[p.s].push(p);
    if (!byRank.has(p.r)) byRank.set(p.r, []);
    byRank.get(p.r).push(p);
  }
  const groups = [...byRank.entries()].map(([r, list]) => ({ r, list, n: list.length }))
    .sort((a, b) => b.n - a.n || b.r - a.r);
  const kickers = (exclude, count) => parsed.filter((p) => !exclude.includes(p.r)).slice(0, count);
  const make = (cat, tb, five, desc) => ({
    score: encode(cat, tb), cat, name: CATEGORY_NAMES[cat === 8 && tb[0] === 14 ? 9 : cat],
    desc, cards: five.map((p) => p.c),
  });

  // 同花順
  let bestSF = null;
  for (const s of 'cdhs') {
    if (bySuit[s].length >= 5) {
      const sf = findStraight(bySuit[s]);
      if (sf && (!bestSF || sf[0].r > bestSF[0].r)) bestSF = sf;
    }
  }
  if (bestSF) {
    const top = bestSF[0].r;
    return make(8, [top], bestSF, top === 14 ? '皇家同花順' : `同花順 ${L(bestSF[4].r)}～${L(top)}`);
  }
  // 四條
  if (groups[0] && groups[0].n === 4) {
    const q = groups[0];
    const k = kickers([q.r], 1);
    return make(7, [q.r, ...k.map((p) => p.r)], [...q.list, ...k], `四條 ${L(q.r)}`);
  }
  // 葫蘆
  if (groups[0] && groups[0].n === 3) {
    const t = groups[0];
    const pair = groups.slice(1).find((g) => g.n >= 2);
    if (pair) {
      return make(6, [t.r, pair.r], [...t.list, ...pair.list.slice(0, 2)], `葫蘆 ${L(t.r)} 帶 ${L(pair.r)}`);
    }
  }
  // 同花
  for (const s of 'cdhs') {
    if (bySuit[s].length >= 5) {
      const five = bySuit[s].slice(0, 5);
      return make(5, five.map((p) => p.r), five, `同花 ${L(five[0].r)} 高`);
    }
  }
  // 順子
  const st = findStraight(parsed);
  if (st) return make(4, [st[0].r], st, `順子 ${L(st[4].r)}～${L(st[0].r)}`);
  // 三條
  if (groups[0] && groups[0].n === 3) {
    const t = groups[0];
    const k = kickers([t.r], 2);
    return make(3, [t.r, ...k.map((p) => p.r)], [...t.list, ...k], `三條 ${L(t.r)}`);
  }
  // 兩對 / 一對
  if (groups[0] && groups[0].n === 2) {
    if (groups[1] && groups[1].n === 2) {
      const [a, b] = [groups[0], groups[1]];
      const k = kickers([a.r, b.r], 1);
      return make(2, [a.r, b.r, ...k.map((p) => p.r)], [...a.list, ...b.list, ...k], `兩對 ${L(a.r)} 與 ${L(b.r)}`);
    }
    const p = groups[0];
    const k = kickers([p.r], 3);
    return make(1, [p.r, ...k.map((x) => x.r)], [...p.list, ...k], `一對 ${L(p.r)}`);
  }
  const five = parsed.slice(0, 5);
  return make(0, five.map((p) => p.r), five, five.length ? `高牌 ${L(five[0].r)}` : '');
}

module.exports = { evaluate, CATEGORY_NAMES };
