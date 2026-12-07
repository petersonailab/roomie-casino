// 台灣十六張麻將規則（伺服器與瀏覽器共用）
// 牌的代號：1m~9m 萬、1p~9p 筒、1s~9s 條、E S W N 東南西北、C F B 中發白、f1~f8 春夏秋冬梅蘭菊竹
// 胡牌：5 組（順子 / 刻子 / 槓）+ 1 對，共 17 張
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MahjongRules = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SUITS = ['m', 'p', 's'];
  const SUIT_NAMES = { m: '萬', p: '筒', s: '條' };
  const NUMS = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const WINDS = ['E', 'S', 'W', 'N'];
  const DRAGONS = ['C', 'F', 'B'];
  const HONORS = WINDS.concat(DRAGONS);
  const HONOR_NAMES = { E: '東', S: '南', W: '西', N: '北', C: '中', F: '發', B: '白' };
  const FLOWERS = ['f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'];
  const FLOWER_NAMES = { f1: '春', f2: '夏', f3: '秋', f4: '冬', f5: '梅', f6: '蘭', f7: '菊', f8: '竹' };
  const MELDS_TO_WIN = 5;

  const TILES = []; // 34 種牌（不含花）
  SUITS.forEach((s) => { for (let n = 1; n <= 9; n++) TILES.push(n + s); });
  HONORS.forEach((t) => TILES.push(t));
  const INDEX = {};
  TILES.forEach((t, i) => { INDEX[t] = i; });
  FLOWERS.forEach((t, i) => { INDEX[t] = 34 + i; });

  const isFlower = (t) => t[0] === 'f';
  const isHonor = (t) => HONOR_NAMES[t] !== undefined;
  const suitOf = (t) => (t.length === 2 && SUIT_NAMES[t[1]] ? t[1] : null);
  const numOf = (t) => (suitOf(t) ? Number(t[0]) : 0);
  const flowerNo = (t) => ((Number(t[1]) - 1) % 4) + 1; // 春梅 1、夏蘭 2、秋菊 3、冬竹 4

  function nameOf(t) {
    if (isFlower(t)) return FLOWER_NAMES[t];
    if (isHonor(t)) return HONOR_NAMES[t];
    return NUMS[numOf(t)] + SUIT_NAMES[suitOf(t)];
  }

  function sortTiles(tiles) {
    return tiles.slice().sort((a, b) => INDEX[a] - INDEX[b]);
  }

  // 一副牌：34 種各 4 張 + 8 張花，共 144 張
  function fullSet() {
    const out = [];
    TILES.forEach((t) => { for (let k = 0; k < 4; k++) out.push(t); });
    return out.concat(FLOWERS);
  }

  function counts(tiles) {
    const c = new Array(34).fill(0);
    for (const t of tiles) if (INDEX[t] < 34) c[INDEX[t]]++;
    return c;
  }

  function countOf(tiles, t) {
    let n = 0;
    for (const x of tiles) if (x === t) n++;
    return n;
  }

  // 從手牌拿掉指定的牌（每張拿一次），手上沒有就回傳 null
  function removeTiles(hand, list) {
    const h = hand.slice();
    for (const t of list) {
      const i = h.indexOf(t);
      if (i < 0) return null;
      h.splice(i, 1);
    }
    return h;
  }

  const canChowAt = (i) => i < 27 && i % 9 <= 6;

  // 能不能拆成 need 組 + 1 對（c 會被暫時修改，最後還原）
  function hasDecomposition(c, need) {
    let pairUsed = false;
    let melds = 0;
    function rec(i) {
      while (i < 34 && c[i] === 0) i++;
      if (i === 34) return pairUsed && melds === need;
      if (!pairUsed && c[i] >= 2) {
        c[i] -= 2; pairUsed = true;
        const ok = rec(i);
        c[i] += 2; pairUsed = false;
        if (ok) return true;
      }
      if (melds < need && c[i] >= 3) {
        c[i] -= 3; melds++;
        const ok = rec(i);
        c[i] += 3; melds--;
        if (ok) return true;
      }
      if (melds < need && canChowAt(i) && c[i + 1] > 0 && c[i + 2] > 0) {
        c[i]--; c[i + 1]--; c[i + 2]--; melds++;
        const ok = rec(i);
        c[i]++; c[i + 1]++; c[i + 2]++; melds--;
        if (ok) return true;
      }
      return false;
    }
    return rec(0);
  }

  // 所有拆法：[{ pair: index, melds: [{ type: 'pung'|'chow', i }] }]
  function decompose(c, need) {
    c = c.slice();
    const out = [];
    const melds = [];
    let pair = -1;
    (function rec(i) {
      while (i < 34 && c[i] === 0) i++;
      if (i === 34) {
        if (pair >= 0 && melds.length === need) out.push({ pair, melds: melds.slice() });
        return;
      }
      if (pair < 0 && c[i] >= 2) {
        c[i] -= 2; pair = i;
        rec(i);
        c[i] += 2; pair = -1;
      }
      if (melds.length < need && c[i] >= 3) {
        c[i] -= 3; melds.push({ type: 'pung', i });
        rec(i);
        c[i] += 3; melds.pop();
      }
      if (melds.length < need && canChowAt(i) && c[i + 1] > 0 && c[i + 2] > 0) {
        c[i]--; c[i + 1]--; c[i + 2]--; melds.push({ type: 'chow', i });
        rec(i);
        c[i]++; c[i + 1]++; c[i + 2]++; melds.pop();
      }
    })(0);
    return out;
  }

  // concealed：手上的牌（含要胡的那張），meldCount：已經吃碰槓出去幾組
  function isWinning(concealed, meldCount) {
    const need = MELDS_TO_WIN - meldCount;
    if (concealed.length !== need * 3 + 2) return false;
    if (concealed.some(isFlower)) return false;
    return hasDecomposition(counts(concealed), need);
  }

  // 聽哪些牌（手上 3n+1 張）
  function waitsOf(concealed, meldCount) {
    const need = MELDS_TO_WIN - meldCount;
    if (concealed.length !== need * 3 + 1 || concealed.some(isFlower)) return [];
    const c = counts(concealed);
    const out = [];
    for (let i = 0; i < 34; i++) {
      if (c[i] >= 4) continue;
      c[i]++;
      if (hasDecomposition(c, need)) out.push(TILES[i]);
      c[i]--;
    }
    return out;
  }

  // 吃：用手上哪兩張配這張牌（只有下家可以吃）
  function chowOptions(hand, tile) {
    const s = suitOf(tile);
    if (!s) return [];
    const n = numOf(tile);
    const has = (k) => k >= 1 && k <= 9 && hand.includes(k + s);
    const out = [];
    if (has(n - 2) && has(n - 1)) out.push([(n - 2) + s, (n - 1) + s]);
    if (has(n - 1) && has(n + 1)) out.push([(n - 1) + s, (n + 1) + s]);
    if (has(n + 1) && has(n + 2)) out.push([(n + 1) + s, (n + 2) + s]);
    return out;
  }

  // ---------------- 向聽數（電腦玩家用）：還差幾張聽牌，-1 = 已經胡了 ----------------
  const groupMemo = new Map();
  // 一個花色（或字牌）能湊出的 (組, 搭子, 有沒有用掉雀頭) 組合，只留下比較好的
  function groupOptions(arr, honor) {
    const key = (honor ? 'h' : 's') + arr.join('');
    const hit = groupMemo.get(key);
    if (hit) return hit;
    const a = arr.slice();
    const n = a.length;
    const seen = new Map();
    (function rec(i, m, t, p) {
      while (i < n && a[i] === 0) i++;
      if (i === n) { seen.set(`${m},${t},${p}`, { m, t, p }); return; }
      if (a[i] >= 3) { a[i] -= 3; rec(i, m + 1, t, p); a[i] += 3; }
      if (!honor && i <= 6 && a[i + 1] && a[i + 2]) { a[i]--; a[i + 1]--; a[i + 2]--; rec(i, m + 1, t, p); a[i]++; a[i + 1]++; a[i + 2]++; }
      if (a[i] >= 2) {
        a[i] -= 2;
        if (!p) rec(i, m, t, 1);
        rec(i, m, t + 1, p);
        a[i] += 2;
      }
      if (!honor && i <= 7 && a[i + 1]) { a[i]--; a[i + 1]--; rec(i, m, t + 1, p); a[i]++; a[i + 1]++; }
      if (!honor && i <= 6 && a[i + 2]) { a[i]--; a[i + 2]--; rec(i, m, t + 1, p); a[i]++; a[i + 2]++; }
      a[i]--; rec(i, m, t, p); a[i]++;
    })(0, 0, 0, 0);
    // 只留下不被其他組合完全比下去的
    const list = [...seen.values()];
    const kept = list.filter((x) => !list.some((y) => y !== x && y.p === x.p && y.m >= x.m && y.t >= x.t && (y.m > x.m || y.t > x.t)));
    if (groupMemo.size > 50000) groupMemo.clear();
    groupMemo.set(key, kept);
    return kept;
  }

  function shanten(concealed, meldCount) {
    const need = MELDS_TO_WIN - meldCount;
    const c = counts(concealed);
    const groups = [groupOptions(c.slice(0, 9), false), groupOptions(c.slice(9, 18), false),
      groupOptions(c.slice(18, 27), false), groupOptions(c.slice(27, 34), true)];
    let best = 2 * need;
    (function rec(k, m, t, p) {
      if (k === 4) {
        const mm = Math.min(m, need);
        const tt = Math.min(t, need - mm);
        best = Math.min(best, 2 * need - 2 * mm - tt - p);
        return;
      }
      for (const o of groups[k]) {
        if (p && o.p) continue;
        rec(k + 1, m + o.m, t + o.t, p || o.p);
      }
    })(0, 0, 0, 0);
    return best;
  }

  // ---------------- 台數 ----------------
  // ctx：{ concealed（含胡的那張）, melds: [{ type: 'chow'|'pung'|'kong', tiles, concealed }], flowers,
  //        winTile, selfDrawn, seatWind, roundWind,
  //        lastTile 海底撈月, lastDiscard 河底撈魚, kongDraw 槓上開花, robKong 搶槓, heavenly 天胡, earthly 地胡 }
  // 回傳 { tai, items: [{ name, tai }] }（莊家、連莊在付錢時另外算）；不能胡回傳 null
  function scoreWin(ctx) {
    const melds = ctx.melds || [];
    const flowers = ctx.flowers || [];
    const need = MELDS_TO_WIN - melds.length;
    if (ctx.concealed.length !== need * 3 + 2) return null;
    const decs = decompose(counts(ctx.concealed), need);
    if (!decs.length) return null;

    const flowerItems = [];
    if (flowers.length === 8) flowerItems.push(['八仙過海', 8]);
    else {
      const seatNo = WINDS.indexOf(ctx.seatWind) + 1;
      const own = flowers.filter((f) => flowerNo(f) === seatNo).length;
      if (own) flowerItems.push([own > 1 ? `正花 ×${own}` : '正花', own]);
      if (['f1', 'f2', 'f3', 'f4'].every((f) => flowers.includes(f))) flowerItems.push(['花槓（春夏秋冬）', 2]);
      if (['f5', 'f6', 'f7', 'f8'].every((f) => flowers.includes(f))) flowerItems.push(['花槓（梅蘭菊竹）', 2]);
    }
    const finish = (items) => {
      const list = items.map(([name, tai]) => ({ name, tai }));
      return { tai: list.reduce((s, x) => s + x.tai, 0), items: list };
    };
    if (ctx.heavenly) return finish([['天胡', 24], ...flowerItems]);
    if (ctx.earthly) return finish([['地胡', 16], ...flowerItems]);

    const wt = ctx.winTile;
    const menqing = melds.every((m) => m.type === 'kong' && m.concealed);
    const allExposed = melds.length === MELDS_TO_WIN && melds.every((m) => !m.concealed);
    const waits = waitsOf(removeTiles(ctx.concealed, [wt]) || [], melds.length);
    const allTiles = ctx.concealed.concat(...melds.map((m) => m.tiles));
    const suits = new Set(allTiles.map(suitOf).filter(Boolean));
    const hasHonor = allTiles.some(isHonor);

    let best = null;
    for (const d of decs) {
      const items = [];
      const groups = melds.map((m) => ({ type: m.type === 'chow' ? 'chow' : 'pung', t: m.tiles[0], exposed: !m.concealed }))
        .concat(d.melds.map((m) => ({ type: m.type, t: TILES[m.i], exposed: false })));
      const pair = TILES[d.pair];
      // 暗刻：手上的刻子 + 暗槓；胡別人打的牌湊成的刻子不算暗刻（除非那張也能算在對子或順子裡）
      let ankou = groups.filter((g) => g.type === 'pung' && !g.exposed).length;
      if (!ctx.selfDrawn) {
        const inPung = d.melds.some((m) => m.type === 'pung' && TILES[m.i] === wt);
        const inOther = pair === wt || d.melds.some((m) => m.type === 'chow' && [0, 1, 2].some((k) => TILES[m.i + k] === wt));
        if (inPung && !inOther) ankou--;
      }
      // 兩面聽：胡的牌在順子的一端，而且另一端也能胡
      const ws = suitOf(wt);
      const twoSided = !!ws && d.melds.some((m) => m.type === 'chow' && TILES[m.i][1] === ws
        && ((TILES[m.i] === wt && numOf(wt) <= 6) || (TILES[m.i + 2] === wt && numOf(wt) >= 4)));

      if (menqing) items.push(ctx.selfDrawn ? ['門清自摸', 3] : ['門清', 1]);
      else if (ctx.selfDrawn) items.push(['自摸', 1]);
      if (allExposed && !ctx.selfDrawn) items.push(['全求人', 2]);
      const allPung = groups.every((g) => g.type === 'pung');
      const allChow = groups.every((g) => g.type === 'chow');
      const allHonor = !suits.size;
      if (allPung && !allHonor) items.push(['碰碰胡', 4]);
      if (allChow && !isHonor(pair) && !flowers.length && !ctx.selfDrawn && twoSided) items.push(['平胡', 2]);
      if (ankou >= 5) items.push(['五暗刻', 8]);
      else if (ankou === 4) items.push(['四暗刻', 5]);
      else if (ankou === 3) items.push(['三暗刻', 2]);
      if (allHonor) items.push(['字一色', 16]);
      else if (suits.size === 1 && !hasHonor) items.push(['清一色', 8]);
      else if (suits.size === 1) items.push(['混一色', 4]);
      const dragonPungs = groups.filter((g) => g.type === 'pung' && DRAGONS.includes(g.t)).map((g) => g.t);
      if (dragonPungs.length === 3) items.push(['大三元', 8]);
      else if (dragonPungs.length === 2 && DRAGONS.includes(pair)) items.push(['小三元', 4]);
      else dragonPungs.forEach((t) => items.push([`三元牌（${HONOR_NAMES[t]}）`, 1]));
      const windPungs = groups.filter((g) => g.type === 'pung' && WINDS.includes(g.t)).map((g) => g.t);
      if (windPungs.length === 4) items.push(['大四喜', 16]);
      else if (windPungs.length === 3 && WINDS.includes(pair)) items.push(['小四喜', 8]);
      else {
        if (windPungs.includes(ctx.roundWind)) items.push([`圈風（${HONOR_NAMES[ctx.roundWind]}）`, 1]);
        if (windPungs.includes(ctx.seatWind)) items.push([`門風（${HONOR_NAMES[ctx.seatWind]}）`, 1]);
      }
      if (waits.length === 1 && !(allExposed && !ctx.selfDrawn)) items.push(['獨聽', 1]);
      if (ctx.lastTile) items.push(['海底撈月', 1]);
      if (ctx.lastDiscard) items.push(['河底撈魚', 1]);
      if (ctx.kongDraw) items.push(['槓上開花', 1]);
      if (ctx.robKong) items.push(['搶槓', 1]);
      const r = finish(items.concat(flowerItems));
      if (!best || r.tai > best.tai) best = r;
    }
    return best;
  }

  // 莊家台：莊家胡牌或莊家付錢時加 1 台，連莊 n 次再加 2n 台（連 n 拉 n）
  function dealerTai(streak) {
    return 1 + 2 * (streak || 0);
  }

  return {
    TILES, FLOWERS, WINDS, DRAGONS, HONORS, INDEX, HONOR_NAMES, FLOWER_NAMES, SUIT_NAMES, MELDS_TO_WIN,
    isFlower, isHonor, suitOf, numOf, flowerNo, nameOf, sortTiles, fullSet, counts, countOf, removeTiles,
    decompose, isWinning, waitsOf, chowOptions, shanten, scoreWin, dealerTai,
  };
});
