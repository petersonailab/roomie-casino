// 大老二規則（伺服器與瀏覽器共用）
// 點數大小：3 < 4 < ... < K < A < 2
// 花色大小（台灣規則）：梅花 ♣ < 方塊 ♦ < 紅心 ♥ < 黑桃 ♠
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BigTwoRules = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var ORDER = '3456789TJQKA2';
  var SUITS = 'cdhs';
  var NAT = { 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 8, 9: 9, T: 10, J: 11, Q: 12, K: 13, A: 14 };
  var TYPE_NAMES = {
    single: '單張', pair: '對子', triple: '三條', straight: '順子', flush: '同花',
    fullhouse: '葫蘆', fourkind: '鐵支', straightflush: '同花順',
  };
  var CAT5 = { straight: 1, flush: 2, fullhouse: 3, fourkind: 4, straightflush: 5 };

  function rankIdx(c) { return ORDER.indexOf(c[0]); }
  function suitIdx(c) { return SUITS.indexOf(c[1]); }
  function value(c) { return rankIdx(c) * 4 + suitIdx(c); }
  function sortCards(cards) { return cards.slice().sort(function (a, b) { return value(a) - value(b); }); }
  function sortBySuit(cards) {
    return cards.slice().sort(function (a, b) { return suitIdx(a) - suitIdx(b) || rankIdx(a) - rankIdx(b); });
  }

  // 回傳 { tier, keyCard }；不是順子則回傳 null
  // 順子大小：3-4-5-6-7 最小 … 10-J-Q-K-A < A-2-3-4-5 < 2-3-4-5-6（最大）
  function straightInfo(cards) {
    var nat = cards.map(function (c) { return NAT[c[0]]; }).sort(function (a, b) { return a - b; });
    for (var i = 1; i < 5; i++) if (nat[i] === nat[i - 1]) return null;
    var two = cards.filter(function (c) { return c[0] === '2'; })[0];
    var key = nat.join(',');
    if (key === '2,3,4,5,14') return { tier: 15, keyCard: two };
    if (key === '2,3,4,5,6') return { tier: 16, keyCard: two };
    if (nat[0] >= 3 && nat[4] - nat[0] === 4) {
      var top = cards.filter(function (c) { return NAT[c[0]] === nat[4]; })[0];
      return { tier: nat[4], keyCard: top };
    }
    return null;
  }

  function classify(cards, opts) {
    opts = opts || {};
    var allowFlush = opts.allowFlush !== false;
    var n = cards.length;
    if (!n) return null;
    var sameRank = cards.every(function (c) { return c[0] === cards[0][0]; });
    var maxVal = Math.max.apply(null, cards.map(value));
    if (n === 1) return mk('single', 1, value(cards[0]));
    if (n === 2) return sameRank ? mk('pair', 2, maxVal) : null;
    if (n === 3) return sameRank ? mk('triple', 3, rankIdx(cards[0])) : null;
    if (n !== 5) return null;

    var flush = cards.every(function (c) { return c[1] === cards[0][1]; });
    var st = straightInfo(cards);
    if (st && flush) return mk('straightflush', 5, st.tier * 4 + suitIdx(st.keyCard));
    var counts = {};
    cards.forEach(function (c) { counts[c[0]] = (counts[c[0]] || 0) + 1; });
    var groups = Object.keys(counts).map(function (r) { return { r: r, n: counts[r] }; })
      .sort(function (a, b) { return b.n - a.n; });
    if (groups[0].n === 4) return mk('fourkind', 5, ORDER.indexOf(groups[0].r));
    if (groups[0].n === 3 && groups[1].n === 2) return mk('fullhouse', 5, ORDER.indexOf(groups[0].r));
    if (flush) {
      if (!allowFlush) return null;
      // 同花：先比花色，再比最大張
      var topRank = Math.max.apply(null, cards.map(rankIdx));
      return mk('flush', 5, suitIdx(cards[0]) * 13 + topRank);
    }
    if (st) return mk('straight', 5, st.tier * 4 + suitIdx(st.keyCard));
    return null;
  }

  function mk(type, size, key) {
    return { type: type, size: size, key: key, cat5: CAT5[type] || 0, name: TYPE_NAMES[type] };
  }

  function isBomb(combo) {
    return combo.type === 'fourkind' || combo.type === 'straightflush';
  }

  // a 能否壓過 b（b 為 null 表示自由出牌）
  function beats(a, b, opts) {
    opts = opts || {};
    if (!a) return false;
    if (!b) return true;
    if (a.size === 5 && b.size === 5) return a.cat5 > b.cat5 || (a.cat5 === b.cat5 && a.key > b.key);
    if (opts.bombs && isBomb(a) && b.size < 5) return true;
    if (a.type !== b.type) return false;
    return a.key > b.key;
  }

  function combinations(arr, k, cb) {
    var n = arr.length;
    if (k > n) return;
    var idx = [];
    for (var i = 0; i < k; i++) idx.push(i);
    while (true) {
      cb(idx.map(function (j) { return arr[j]; }));
      var p = k - 1;
      while (p >= 0 && idx[p] === n - k + p) p--;
      if (p < 0) return;
      idx[p]++;
      for (var q = p + 1; q < k; q++) idx[q] = idx[q - 1] + 1;
    }
  }

  // 列出所有可以出的牌（由小到大）
  function findPlays(hand, current, opts, mustInclude) {
    opts = opts || {};
    var sorted = sortCards(hand);
    var sizes = current ? [current.size] : [1, 2, 3, 5];
    if (current && opts.bombs && current.size < 5) sizes.push(5);
    var out = [];
    sizes.forEach(function (k) {
      combinations(sorted, k, function (cards) {
        if (mustInclude && cards.indexOf(mustInclude) < 0) return;
        var c = classify(cards, opts);
        if (c && beats(c, current, opts)) out.push({ cards: cards, combo: c });
      });
    });
    out.sort(function (a, b) {
      if (!current && a.combo.size !== b.combo.size) return a.combo.size - b.combo.size;
      if (a.combo.cat5 !== b.combo.cat5) return a.combo.cat5 - b.combo.cat5;
      return a.combo.key - b.combo.key;
    });
    return out;
  }

  // 剩餘張數的賠率倍數
  function penaltyMultiplier(left, dealt) {
    if (left === dealt) return 3; // 一張都沒出
    if (left >= 10) return 2;
    return 1;
  }

  return {
    ORDER: ORDER, SUITS: SUITS, TYPE_NAMES: TYPE_NAMES,
    value: value, rankIdx: rankIdx, suitIdx: suitIdx,
    sortCards: sortCards, sortBySuit: sortBySuit,
    classify: classify, beats: beats, findPlays: findPlays, isBomb: isBomb,
    penaltyMultiplier: penaltyMultiplier,
  };
});
