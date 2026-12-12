'use strict';
/**
 * Cartes, paquet et évaluateur de mains.
 * Une carte est une chaîne de 2 caractères : rang + couleur, ex. "As", "Td", "9h".
 *   rangs   : 2 3 4 5 6 7 8 9 T J Q K A
 *   couleurs: s (pique) h (coeur) d (carreau) c (trèfle)
 */
const crypto = require('crypto');

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';

const RANK_VALUE = {};
for (let i = 0; i < RANKS.length; i++) RANK_VALUE[RANKS[i]] = i + 2;

// Noms français des rangs (singulier / pluriel)
const RANK_NAME = {
  2: 'Deux', 3: 'Trois', 4: 'Quatre', 5: 'Cinq', 6: 'Six', 7: 'Sept', 8: 'Huit',
  9: 'Neuf', 10: 'Dix', 11: 'Valet', 12: 'Dame', 13: 'Roi', 14: 'As',
};
const RANK_PLURAL = {
  2: 'Deux', 3: 'Trois', 4: 'Quatre', 5: 'Cinq', 6: 'Six', 7: 'Sept', 8: 'Huit',
  9: 'Neuf', 10: 'Dix', 11: 'Valets', 12: 'Dames', 13: 'Rois', 14: 'As',
};

const CATEGORY = {
  HIGH_CARD: 0,
  PAIR: 1,
  TWO_PAIR: 2,
  TRIPS: 3,
  STRAIGHT: 4,
  FLUSH: 5,
  FULL_HOUSE: 6,
  QUADS: 7,
  STRAIGHT_FLUSH: 8,
};

const CATEGORY_NAME = [
  'Carte haute', 'Paire', 'Double paire', 'Brelan', 'Suite',
  'Couleur', 'Full', 'Carré', 'Quinte flush',
];

function fullDeck() {
  const d = [];
  for (const s of SUITS) for (const r of RANKS) d.push(r + s);
  return d;
}

/** Mélange cryptographiquement sûr (Fisher-Yates + crypto.randomInt). */
function shuffledDeck() {
  const d = fullDeck();
  for (let i = d.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const t = d[i]; d[i] = d[j]; d[j] = t;
  }
  return d;
}

function rankOf(card) { return RANK_VALUE[card[0]]; }
function suitOf(card) { return card[1]; }

// "de" / "d'" devant un rang
function de(v, plural) {
  const n = plural ? RANK_PLURAL[v] : RANK_NAME[v];
  return v === 14 ? "d'" + n : 'de ' + n;
}
function au(v) {
  // "au Roi", "à l'As", "au Dix"
  if (v === 14) return "à l'As";
  return 'au ' + RANK_NAME[v];
}
function aux(v) {
  if (v === 14) return 'aux As';
  return 'aux ' + RANK_PLURAL[v];
}

/** Score comparable : catégorie puis jusqu'à 5 départages. */
function makeScore(cat, vals) {
  let s = cat;
  for (let i = 0; i < 5; i++) s = s * 16 + (vals[i] || 0);
  return s;
}

/**
 * Trouve la plus haute suite dans un ensemble de valeurs (Set de nombres).
 * Retourne la carte haute de la suite (5 pour la "roue" A-2-3-4-5) ou 0.
 */
function highestStraight(valueSet) {
  for (let top = 14; top >= 5; top--) {
    let ok = true;
    for (let k = 0; k < 5; k++) {
      let v = top - k;
      if (v === 1) v = 14;
      if (!valueSet.has(v)) { ok = false; break; }
    }
    if (ok) return top;
  }
  return 0;
}

function straightValues(top) {
  const out = [];
  for (let k = 0; k < 5; k++) { let v = top - k; if (v === 1) v = 14; out.push(v); }
  return out;
}

/** Choisit des cartes concrètes correspondant à une liste de valeurs. */
function pickCards(cards, values, suit) {
  const used = new Set();
  const out = [];
  for (const v of values) {
    for (let i = 0; i < cards.length; i++) {
      if (used.has(i)) continue;
      const c = cards[i];
      if (rankOf(c) === v && (!suit || suitOf(c) === suit)) {
        used.add(i); out.push(c); break;
      }
    }
  }
  return out;
}

/**
 * Évalue la meilleure main de 5 cartes parmi 5 à 7 cartes.
 * Retourne { category, score, name, description, cards } où cards = les 5 cartes utilisées.
 */
function evaluate(cards) {
  if (!cards || cards.length < 5) {
    return evaluatePartial(cards || []);
  }
  const bySuit = { s: [], h: [], d: [], c: [] };
  const counts = new Map();
  const values = new Set();
  for (const c of cards) {
    const v = rankOf(c);
    bySuit[suitOf(c)].push(v);
    counts.set(v, (counts.get(v) || 0) + 1);
    values.add(v);
  }

  // Couleur / quinte flush
  let flushSuit = null;
  for (const s of SUITS) if (bySuit[s].length >= 5) flushSuit = s;

  if (flushSuit) {
    const fv = new Set(bySuit[flushSuit]);
    const top = highestStraight(fv);
    if (top) {
      const vals = straightValues(top);
      const royal = top === 14;
      return {
        category: CATEGORY.STRAIGHT_FLUSH,
        score: makeScore(CATEGORY.STRAIGHT_FLUSH, [top]),
        name: royal ? 'Quinte flush royale' : 'Quinte flush',
        description: royal ? 'Quinte flush royale' : 'Quinte flush ' + au(top),
        cards: pickCards(cards, vals, flushSuit),
      };
    }
  }

  // Groupes par nombre d'occurrences, triés par valeur décroissante
  const quads = [], trips = [], pairs = [], singles = [];
  const sortedVals = [...counts.keys()].sort((a, b) => b - a);
  for (const v of sortedVals) {
    const n = counts.get(v);
    if (n === 4) quads.push(v);
    else if (n === 3) trips.push(v);
    else if (n === 2) pairs.push(v);
    else singles.push(v);
  }

  if (quads.length) {
    const q = quads[0];
    const kicker = sortedVals.find(v => v !== q);
    return {
      category: CATEGORY.QUADS,
      score: makeScore(CATEGORY.QUADS, [q, kicker]),
      name: 'Carré',
      description: 'Carré ' + de(q, true),
      cards: pickCards(cards, [q, q, q, q, kicker]),
    };
  }

  if (trips.length && (trips.length >= 2 || pairs.length)) {
    const t = trips[0];
    const p = Math.max(trips[1] || 0, pairs[0] || 0);
    return {
      category: CATEGORY.FULL_HOUSE,
      score: makeScore(CATEGORY.FULL_HOUSE, [t, p]),
      name: 'Full',
      description: 'Full ' + aux(t) + ' par les ' + RANK_PLURAL[p],
      cards: pickCards(cards, [t, t, t, p, p]),
    };
  }

  if (flushSuit) {
    const fv = bySuit[flushSuit].slice().sort((a, b) => b - a).slice(0, 5);
    return {
      category: CATEGORY.FLUSH,
      score: makeScore(CATEGORY.FLUSH, fv),
      name: 'Couleur',
      description: 'Couleur ' + au(fv[0]),
      cards: pickCards(cards, fv, flushSuit),
    };
  }

  const top = highestStraight(values);
  if (top) {
    return {
      category: CATEGORY.STRAIGHT,
      score: makeScore(CATEGORY.STRAIGHT, [top]),
      name: 'Suite',
      description: 'Suite ' + au(top),
      cards: pickCards(cards, straightValues(top)),
    };
  }

  if (trips.length) {
    const t = trips[0];
    const k = sortedVals.filter(v => v !== t).slice(0, 2);
    return {
      category: CATEGORY.TRIPS,
      score: makeScore(CATEGORY.TRIPS, [t, ...k]),
      name: 'Brelan',
      description: 'Brelan ' + de(t, true),
      cards: pickCards(cards, [t, t, t, ...k]),
    };
  }

  if (pairs.length >= 2) {
    const [p1, p2] = pairs;
    const k = sortedVals.find(v => v !== p1 && v !== p2);
    return {
      category: CATEGORY.TWO_PAIR,
      score: makeScore(CATEGORY.TWO_PAIR, [p1, p2, k]),
      name: 'Double paire',
      description: 'Double paire, ' + RANK_PLURAL[p1] + ' et ' + RANK_PLURAL[p2],
      cards: pickCards(cards, [p1, p1, p2, p2, k]),
    };
  }

  if (pairs.length === 1) {
    const p = pairs[0];
    const k = sortedVals.filter(v => v !== p).slice(0, 3);
    return {
      category: CATEGORY.PAIR,
      score: makeScore(CATEGORY.PAIR, [p, ...k]),
      name: 'Paire',
      description: 'Paire ' + de(p, true),
      cards: pickCards(cards, [p, p, ...k]),
    };
  }

  const hi = sortedVals.slice(0, 5);
  return {
    category: CATEGORY.HIGH_CARD,
    score: makeScore(CATEGORY.HIGH_CARD, hi),
    name: 'Carte haute',
    description: 'Hauteur ' + RANK_NAME[hi[0]],
    cards: pickCards(cards, hi),
  };
}

/** Description d'une main incomplète (moins de 5 cartes, ex. préflop). */
function evaluatePartial(cards) {
  if (!cards.length) return null;
  const vals = cards.map(rankOf).sort((a, b) => b - a);
  const counts = new Map();
  for (const v of vals) counts.set(v, (counts.get(v) || 0) + 1);
  let best = null;
  for (const [v, n] of counts) {
    if (n >= 2 && (!best || n > best.n || (n === best.n && v > best.v))) best = { v, n };
  }
  if (best && best.n === 4) return { category: CATEGORY.QUADS, score: 0, name: 'Carré', description: 'Carré ' + de(best.v, true), cards: [] };
  if (best && best.n === 3) return { category: CATEGORY.TRIPS, score: 0, name: 'Brelan', description: 'Brelan ' + de(best.v, true), cards: [] };
  if (best) {
    const pairsCount = [...counts.values()].filter(n => n === 2).length;
    if (pairsCount >= 2) {
      const ps = [...counts.entries()].filter(e => e[1] === 2).map(e => e[0]).sort((a, b) => b - a);
      return { category: CATEGORY.TWO_PAIR, score: 0, name: 'Double paire', description: 'Double paire, ' + RANK_PLURAL[ps[0]] + ' et ' + RANK_PLURAL[ps[1]], cards: [] };
    }
    return { category: CATEGORY.PAIR, score: 0, name: 'Paire', description: 'Paire ' + de(best.v, true), cards: [] };
  }
  return { category: CATEGORY.HIGH_CARD, score: 0, name: 'Carte haute', description: 'Hauteur ' + RANK_NAME[vals[0]], cards: [] };
}

/** Combinaisons de k éléments. */
function combinations(arr, k) {
  const out = [];
  const cur = [];
  (function rec(start) {
    if (cur.length === k) { out.push(cur.slice()); return; }
    for (let i = start; i <= arr.length - (k - cur.length); i++) {
      cur.push(arr[i]); rec(i + 1); cur.pop();
    }
  })(0);
  return out;
}

/**
 * Omaha : exactement 2 cartes privées + 3 cartes du board.
 */
function evaluateOmaha(hole, board) {
  if (board.length < 3) return evaluatePartial(hole);
  let best = null;
  for (const h of combinations(hole, 2)) {
    for (const b of combinations(board, 3)) {
      const e = evaluate([...h, ...b]);
      if (!best || e.score > best.score) best = e;
    }
  }
  return best;
}

/** Évalue la main d'un joueur selon la variante. */
function evaluateHand(variant, hole, board) {
  if (variant === 'omaha') return evaluateOmaha(hole, board);
  return evaluate([...hole, ...board]);
}

module.exports = {
  RANKS, SUITS, CATEGORY, CATEGORY_NAME, RANK_NAME, RANK_PLURAL,
  fullDeck, shuffledDeck, rankOf, suitOf, evaluate, evaluateOmaha, evaluateHand,
  evaluatePartial, combinations,
};
