'use strict';
/**
 * IA des bots : estimation d'équité (Monte-Carlo) + cotes du pot + personnalité.
 * Pas imbattables, mais crédibles : ils relancent leurs bonnes mains, suivent
 * avec les tirages, bluffent de temps en temps.
 */
const { equityVsRandom } = require('./equity');
const { rankOf, suitOf } = require('./cards');

const PERSONALITIES = {
  rock:    { label: 'Prudent',   tight: 0.10, aggr: 0.35, bluff: 0.03 },
  tag:     { label: 'Solide',    tight: 0.04, aggr: 0.65, bluff: 0.08 },
  lag:     { label: 'Agressif',  tight: -0.04, aggr: 0.85, bluff: 0.16 },
  station: { label: 'Curieux',   tight: -0.08, aggr: 0.25, bluff: 0.04 },
};

const BOT_NAMES = [
  'Robot Raymond', 'Bernard Bluff', 'Ginette Jetons', 'Le Comte de Flush', 'Huguette Hold\'em',
  'Marcel Tapis', 'Yvette River', 'Gaston Brelan', 'Odette All-in', 'Lucien Kicker',
  'Paulette Paire', 'Firmin Full', 'Simone Suite', 'Roger Relance', 'Colette Couleur',
];

function pickPersonality() {
  const keys = Object.keys(PERSONALITIES);
  return keys[Math.floor(Math.random() * keys.length)];
}

/** Force préflop rapide (0..1) pour Hold'em, inspirée de la formule de Chen. */
function preflopStrength(cards) {
  const [a, b] = cards.map(rankOf).sort((x, y) => y - x);
  const suited = suitOf(cards[0]) === suitOf(cards[1]);
  const base = { 14: 10, 13: 8, 12: 7, 11: 6 };
  let s = base[a] || a / 2;
  if (a === b) s = Math.max(5, s * 2);
  if (suited) s += 2;
  const gap = a - b - 1;
  if (a !== b) {
    if (gap === 1) s -= 1; else if (gap === 2) s -= 2; else if (gap === 3) s -= 4; else if (gap >= 4) s -= 5;
    if (gap <= 1 && a < 12) s += 1;
  }
  return Math.max(0, Math.min(20, s)) / 20;
}

function roundTo(x, unit) {
  return Math.max(unit, Math.round(x / unit) * unit);
}

/**
 * Décide d'une action.
 * @param {Table} table
 * @param {number} seat
 * @param {string} personalityKey
 */
function decide(table, seat, personalityKey) {
  const pers = PERSONALITIES[personalityKey] || PERSONALITIES.tag;
  const h = table.hand;
  const p = table.seats[seat];
  const la = table.legalActions(seat);
  if (!la) return null;
  const bb = h.bigBlind;
  const opponents = table.activePlayers().length - 1;
  const pot = table.potTotal();
  const toCall = la.toCall;
  const potOdds = toCall > 0 ? toCall / (pot + toCall) : 0;
  const variant = table.config.variant;
  const rnd = Math.random();

  let equity;
  if (h.street === 'preflop' && variant === 'holdem') {
    const s = preflopStrength(p.cards);
    // conversion approximative force -> équité contre N adversaires
    const eq1 = 0.3 + s * 0.55;
    equity = Math.pow(eq1, Math.max(1, Math.sqrt(opponents) * 1.1));
    equity = Math.max(equity, equityVsRandom(p.cards, [], Math.min(opponents, 4), { iterations: 120 }) * 0.9);
  } else {
    equity = equityVsRandom(p.cards, h.board, Math.min(opponents, 5), { variant, iterations: variant === 'omaha' ? 150 : 350 });
  }
  // un peu de bruit et la personnalité
  equity += (Math.random() - 0.5) * 0.06 - pers.tight;

  const fairShare = 1 / (opponents + 1);
  const strong = equity > Math.max(0.55, fairShare * 1.9);
  const decent = equity > fairShare * 1.25;

  const raiseTo = (target) => {
    let to = Math.round(target);
    to = Math.max(la.minRaiseTo, Math.min(la.maxRaiseTo, to));
    if (la.maxRaiseTo - to < bb) to = la.maxRaiseTo; // autant faire tapis
    return { type: 'raise', amount: to };
  };

  // Tapis court : on pousse ou on se couche
  const effStack = p.stack + p.bet;
  if (effStack <= bb * 10 && h.street === 'preflop') {
    if (equity > fairShare * 1.3 || (toCall === 0 && rnd < 0.3)) {
      return la.canRaise ? { type: 'allin' } : { type: toCall ? 'call' : 'check' };
    }
    return toCall ? { type: 'fold' } : { type: 'check' };
  }

  if (h.street === 'preflop') {
    const facingRaise = h.currentBet > bb;
    if (strong && la.canRaise && rnd < pers.aggr + 0.2) {
      const size = facingRaise ? h.currentBet * (2.6 + Math.random() * 0.8) : bb * (2.5 + Math.random()) + (pot - bb * 1.5) * 0.5;
      return raiseTo(roundTo(size, h.smallBlind));
    }
    if (decent || equity > potOdds + 0.08) {
      if (toCall === 0) {
        if (la.canRaise && rnd < pers.aggr * 0.35) return raiseTo(roundTo(bb * 3, h.smallBlind));
        return { type: 'check' };
      }
      if (toCall <= bb * 4 || equity > 0.5 || toCall < p.stack * 0.08) return { type: 'call' };
    }
    if (toCall === 0) return { type: 'check' };
    if (la.canRaise && rnd < pers.bluff * 0.5 && toCall <= bb * 3) return raiseTo(h.currentBet * 3);
    return toCall <= bb && rnd < 0.3 ? { type: 'call' } : { type: 'fold' };
  }

  // Postflop
  if (strong && la.canRaise && rnd < pers.aggr + 0.15) {
    // parfois on joue lentement
    if (toCall === 0 && rnd < 0.12) return { type: 'check' };
    const frac = 0.5 + Math.random() * 0.5;
    const target = toCall === 0 ? pot * frac : h.currentBet + (pot + toCall) * frac;
    return raiseTo(roundTo(target, h.smallBlind));
  }
  if (toCall === 0) {
    if (la.canRaise && (decent && rnd < pers.aggr * 0.6 || rnd < pers.bluff)) {
      return raiseTo(roundTo(pot * (0.4 + Math.random() * 0.4), h.smallBlind));
    }
    return { type: 'check' };
  }
  if (equity > potOdds + 0.03 || (decent && toCall < pot * 0.4)) {
    return { type: 'call' };
  }
  if (la.canRaise && rnd < pers.bluff * 0.4) return raiseTo(roundTo(h.currentBet * 2.5, h.smallBlind));
  return { type: 'fold' };
}

module.exports = { decide, PERSONALITIES, BOT_NAMES, pickPersonality, preflopStrength };
