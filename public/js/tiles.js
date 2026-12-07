// 麻將牌的圖案（SVG）：萬子用字、筒子畫圓、條子畫竹子（一條是小鳥）、字牌與花牌用字、白板是藍框
import { h } from './util.js';

const M = window.MahjongRules;
const NUM = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
const BLUE = '#1f5fbf';
const GREEN = '#15804a';
const RED = '#c8202a';
const NAVY = '#1b2452';
const IVORY = '#fffdf4';
const FONT = "'Noto Serif TC','Songti TC','STSong','PMingLiU','MingLiU','Noto Sans TC',serif";

const text = (x, y, size, color, s) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-family="${FONT}" font-weight="700" text-anchor="middle">${s}</text>`;

function dot(x, y, r, color) {
  if (color === 'big') {
    // 一筒：大圓
    return `<circle cx="${x}" cy="${y}" r="${r}" fill="${GREEN}"/><circle cx="${x}" cy="${y}" r="${r * 0.78}" fill="${IVORY}"/>`
      + `<circle cx="${x}" cy="${y}" r="${r * 0.62}" fill="${BLUE}"/><circle cx="${x}" cy="${y}" r="${r * 0.42}" fill="${IVORY}"/>`
      + `<circle cx="${x}" cy="${y}" r="${r * 0.28}" fill="${RED}"/>`;
  }
  return `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/><circle cx="${x}" cy="${y}" r="${r * 0.64}" fill="${IVORY}"/>`
    + `<circle cx="${x}" cy="${y}" r="${r * 0.34}" fill="${color}"/>`;
}

// 筒子的排列（viewBox 60 x 80）
const DOTS = {
  1: { r: 17, d: [[30, 40, 'big']] },
  2: { r: 11, d: [[30, 22, GREEN], [30, 58, BLUE]] },
  3: { r: 9.5, d: [[15, 17, BLUE], [30, 40, RED], [45, 63, GREEN]] },
  4: { r: 10, d: [[18, 23, BLUE], [42, 23, GREEN], [18, 57, GREEN], [42, 57, BLUE]] },
  5: { r: 9, d: [[17, 19, BLUE], [43, 19, GREEN], [30, 40, RED], [17, 61, GREEN], [43, 61, BLUE]] },
  6: { r: 8.5, d: [[18, 15, GREEN], [42, 15, GREEN], [18, 41, RED], [42, 41, RED], [18, 65, RED], [42, 65, RED]] },
  7: { r: 7, d: [[13, 11, GREEN], [30, 19, GREEN], [47, 27, GREEN], [18, 48, RED], [42, 48, RED], [18, 67, RED], [42, 67, RED]] },
  8: { r: 7, d: [[18, 11, BLUE], [42, 11, BLUE], [18, 30, BLUE], [42, 30, BLUE], [18, 50, BLUE], [42, 50, BLUE], [18, 69, BLUE], [42, 69, BLUE]] },
  9: { r: 7.5, d: [[13, 15, BLUE], [30, 15, BLUE], [47, 15, BLUE], [13, 40, RED], [30, 40, RED], [47, 40, RED], [13, 65, GREEN], [30, 65, GREEN], [47, 65, GREEN]] },
};

function stick(x, y, len, color = GREEN, w = 6) {
  const top = y - len / 2;
  return `<rect x="${x - w / 2}" y="${top}" width="${w}" height="${len}" rx="${w / 2}" fill="${color}"/>`
    + `<rect x="${x - w / 2 - 0.6}" y="${y - 1}" width="${w + 1.2}" height="2" fill="${IVORY}" opacity=".85"/>`
    + `<rect x="${x - 0.8}" y="${top + 2}" width="1.6" height="${len - 4}" rx=".8" fill="${IVORY}" opacity=".35"/>`;
}

// 條子的排列：[x, y, 顏色]
const STICKS = {
  2: [[30, 22], [30, 58]],
  3: [[30, 22], [18, 58], [42, 58]],
  4: [[18, 22], [42, 22], [18, 58], [42, 58]],
  5: [[16, 22], [44, 22], [30, 40, RED], [16, 58], [44, 58]],
  6: [[14, 22], [30, 22], [46, 22], [14, 58], [30, 58], [46, 58]],
  7: [[30, 13, RED], [14, 40], [30, 40], [46, 40], [14, 66], [30, 66], [46, 66]],
  8: [[10, 22], [23, 22], [37, 22], [50, 22], [10, 58], [23, 58], [37, 58], [50, 58]],
  9: [[14, 14], [30, 14, RED], [46, 14], [14, 40], [30, 40, RED], [46, 40], [14, 66], [30, 66, RED], [46, 66]],
};

// 一條：小鳥
const BIRD = `<ellipse cx="30" cy="47" rx="13" ry="17" fill="${GREEN}"/><path d="M21 46 Q30 36 39 46 Q30 54 21 46Z" fill="#7fc79a" opacity=".7"/>`
  + `<circle cx="30" cy="22" r="8" fill="${RED}"/><path d="M30 14 L35 6 L25 7 Z" fill="${BLUE}"/>`
  + `<path d="M37 21 L44 23 L37 25 Z" fill="#e0a21b"/><circle cx="32.5" cy="20.5" r="1.7" fill="${IVORY}"/>`
  + `<path d="M23 61 L16 75 M30 63 L30 77 M37 61 L44 75" stroke="${BLUE}" stroke-width="3" stroke-linecap="round"/>`;

function face(code) {
  const suit = M.suitOf(code);
  if (suit === 'm') return text(30, 34, 30, NAVY, NUM[M.numOf(code)]) + text(30, 71, 31, RED, '萬');
  if (suit === 'p') {
    const L = DOTS[M.numOf(code)];
    return L.d.map(([x, y, c]) => dot(x, y, L.r, c)).join('');
  }
  if (suit === 's') {
    const n = M.numOf(code);
    if (n === 1) return BIRD;
    const len = n === 7 || n === 9 ? 18 : 24;
    return STICKS[n].map(([x, y, c]) => stick(x, y, len, c || GREEN, n === 8 ? 5.5 : 6)).join('');
  }
  if (code === 'C') return text(30, 54, 42, RED, '中');
  if (code === 'F') return text(30, 54, 42, GREEN, '發');
  if (code === 'B') {
    return `<rect x="12" y="14" width="36" height="52" rx="4" fill="none" stroke="${BLUE}" stroke-width="3.2"/>`
      + `<rect x="18" y="20" width="24" height="40" rx="2" fill="none" stroke="${BLUE}" stroke-width="1.6"/>`;
  }
  if (M.isHonor(code)) return text(30, 54, 42, NAVY, M.HONOR_NAMES[code]);
  if (M.isFlower(code)) {
    const no = M.flowerNo(code);
    const color = Number(code[1]) <= 4 ? GREEN : RED;
    return text(30, 56, 36, color, M.FLOWER_NAMES[code]) + text(50, 16, 13, BLUE, String(no))
      + `<circle cx="13" cy="14" r="4" fill="${color}" opacity=".85"/><circle cx="13" cy="14" r="1.6" fill="#f3c623"/>`;
  }
  return text(30, 52, 30, NAVY, '?');
}

const svgCache = new Map();
function svgOf(code) {
  let s = svgCache.get(code);
  if (!s) {
    s = `<svg viewBox="0 0 60 80" aria-hidden="true">${face(code)}</svg>`;
    svgCache.set(code, s);
  }
  return s;
}

// 一張牌（正面）；cls 例如 'hand'、'river'、'last'
export function tileEl(code, cls = '') {
  const el = h('div', { class: `mj-tile ${cls}`, title: M.nameOf(code), dataset: { tile: code } });
  el.innerHTML = svgOf(code);
  return el;
}

// 牌背
export function backEl(cls = '') {
  return h('div', { class: `mj-tile back ${cls}` });
}
