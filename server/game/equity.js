'use strict';
/**
 * Calcul d'équité (probabilité de gain) par énumération exacte ou Monte-Carlo.
 */
const { fullDeck, evaluateHand, combinations } = require('./cards');

function randomSample(arr, k) {
  // tirage partiel de Fisher-Yates sur une copie
  const a = arr.slice();
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(Math.random() * (a.length - i));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a.slice(0, k);
}

/**
 * Équité de mains connues.
 * @param {string[][]} hands  cartes privées de chaque joueur
 * @param {string[]} board    cartes communes connues (0 à 5)
 * @param {object} opts       { variant, iterations, dead }
 * @returns {number[]} équités (0..1), les égalités sont partagées
 */
function handEquities(hands, board, opts = {}) {
  const variant = opts.variant || 'holdem';
  const used = new Set([...hands.flat(), ...board, ...(opts.dead || [])]);
  const remaining = fullDeck().filter(c => !used.has(c));
  const need = 5 - board.length;
  const wins = new Array(hands.length).fill(0);
  let total = 0;

  const score = (runout) => {
    const full = board.concat(runout);
    let best = -1; let winners = [];
    for (let i = 0; i < hands.length; i++) {
      const s = evaluateHand(variant, hands[i], full).score;
      if (s > best) { best = s; winners = [i]; } else if (s === best) winners.push(i);
    }
    for (const w of winners) wins[w] += 1 / winners.length;
    total++;
  };

  if (need === 0) {
    score([]);
  } else {
    // nombre de combinaisons
    let combos = 1;
    for (let i = 0; i < need; i++) combos = combos * (remaining.length - i) / (i + 1);
    const maxExact = opts.maxExact || (variant === 'omaha' ? 300 : 1500);
    if (combos <= maxExact) {
      for (const c of combinations(remaining, need)) score(c);
    } else {
      const it = opts.iterations || (variant === 'omaha' ? 600 : 2500);
      for (let k = 0; k < it; k++) score(randomSample(remaining, need));
    }
  }
  return wins.map(w => w / total);
}

/**
 * Équité d'une main contre N adversaires aux cartes inconnues (pour les bots).
 */
function equityVsRandom(hole, board, opponents, opts = {}) {
  const variant = opts.variant || 'holdem';
  const holeCount = variant === 'omaha' ? 4 : 2;
  const used = new Set([...hole, ...board]);
  const remaining = fullDeck().filter(c => !used.has(c));
  const need = 5 - board.length;
  const iterations = opts.iterations || 300;
  let wins = 0;
  for (let k = 0; k < iterations; k++) {
    const sample = randomSample(remaining, need + opponents * holeCount);
    const full = board.concat(sample.slice(0, need));
    const mine = evaluateHand(variant, hole, full).score;
    let best = 0; let ties = 0; let lost = false;
    for (let o = 0; o < opponents; o++) {
      const oh = sample.slice(need + o * holeCount, need + (o + 1) * holeCount);
      const s = evaluateHand(variant, oh, full).score;
      if (s > mine) { lost = true; break; }
      if (s === mine) ties++;
      if (s > best) best = s;
    }
    if (!lost) wins += 1 / (ties + 1);
  }
  return wins / iterations;
}

module.exports = { handEquities, equityVsRandom };
