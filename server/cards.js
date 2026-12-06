'use strict';
const crypto = require('crypto');

// 牌以兩字元字串表示：點數 + 花色，例如 'As'、'Td'、'2c'
// 花色：c=梅花 d=方塊 h=紅心 s=黑桃
const RANKS = '23456789TJQKA';
const SUITS = 'cdhs';

function newDeck() {
  const deck = [];
  for (const r of RANKS) for (const s of SUITS) deck.push(r + s);
  return deck;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function shuffledDeck() {
  return shuffle(newDeck());
}

module.exports = { RANKS, SUITS, newDeck, shuffle, shuffledDeck };
