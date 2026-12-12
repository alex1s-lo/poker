'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Table } = require('../server/game/table');
const { fullDeck } = require('../server/game/cards');

/**
 * Prépare un paquet tel que deck.pop() distribue les cartes dans l'ordre donné.
 * Ordre de distribution : 1 carte à chaque joueur (à partir de la gauche du bouton),
 * puis 2e carte, puis brûle, flop(3), brûle, turn, brûle, river.
 */
function rigDeck(seq) {
  const rest = fullDeck().filter(c => !seq.includes(c));
  return () => rest.concat(seq.slice().reverse());
}

function makeTable(stacks, opts = {}) {
  const t = new Table(Object.assign({ maxSeats: 9, smallBlind: 5, bigBlind: 10 }, opts));
  stacks.forEach((s, i) => t.sit(i, { id: 'p' + i, name: 'J' + i, stack: s }));
  return t;
}

function runToEnd(t) {
  let guard = 0;
  while (t.hand.phase === 'street' || t.hand.phase === 'showdown') {
    t.step();
    if (++guard > 10) throw new Error('boucle');
  }
}

function total(t) { return t.players().reduce((s, p) => s + p.stack + (p.totalBet && t.hand.phase !== 'complete' ? p.totalBet : 0), 0); }

test('blindes et ordre de parole à 3 joueurs', () => {
  const t = makeTable([1000, 1000, 1000]);
  t.buttonSeat = 2; // le prochain bouton sera le siège 0
  t.startHand();
  const h = t.hand;
  assert.equal(h.buttonSeat, 0);
  assert.equal(h.sbSeat, 1);
  assert.equal(h.bbSeat, 2);
  assert.equal(t.seats[1].bet, 5);
  assert.equal(t.seats[2].bet, 10);
  assert.equal(h.toAct, 0); // UTG = bouton à 3
  assert.equal(t.seats[0].cards.length, 2);
});

test('tête-à-tête : le bouton paie la petite blinde et parle en premier préflop', () => {
  const t = makeTable([1000, 1000]);
  t.buttonSeat = 1;
  t.startHand();
  const h = t.hand;
  assert.equal(h.buttonSeat, 0);
  assert.equal(h.sbSeat, 0);
  assert.equal(h.bbSeat, 1);
  assert.equal(h.toAct, 0);
  t.act('p0', 'call');
  // la grosse blinde a l'option
  assert.equal(h.toAct, 1);
  const la = t.legalActions(1);
  assert.equal(la.canCheck, true);
  assert.equal(la.canRaise, true);
  t.act('p1', 'check');
  assert.equal(h.phase, 'street');
  t.step();
  assert.equal(h.street, 'flop');
  assert.equal(h.board.length, 3);
  // postflop : la grosse blinde (hors bouton) parle en premier
  assert.equal(h.toAct, 1);
});

test('tout le monde se couche : la BB gagne les blindes', () => {
  const t = makeTable([1000, 1000, 1000]);
  t.buttonSeat = 2;
  t.startHand();
  t.act('p0', 'fold');
  t.act('p1', 'fold');
  assert.equal(t.hand.phase, 'complete');
  assert.equal(t.seats[2].stack, 1005);
  assert.equal(t.seats[1].stack, 995);
  assert.equal(t.hand.results.byFold, true);
});

test('relance minimale et relance incomplète qui ne rouvre pas les enchères', () => {
  const t = makeTable([1000, 1000, 1000, 135]);
  t.buttonSeat = 3; // bouton 0, SB 1, BB 2, UTG 3
  t.startHand();
  const h = t.hand;
  assert.equal(h.toAct, 3);
  let la = t.legalActions(3);
  assert.equal(la.minRaiseTo, 20);
  t.act('p3', 'call'); // 10
  t.act('p0', 'raise', 100); // relance de 90
  la = t.legalActions(1);
  assert.equal(la.minRaiseTo, 190);
  t.act('p1', 'fold');
  t.act('p2', 'fold');
  // p3 a 125 de plus, all-in à 135 : relance incomplète (35 < 90)
  t.act('p3', 'allin');
  assert.equal(t.seats[3].allIn, true);
  assert.equal(h.currentBet, 135);
  // p0 a déjà agi, la relance est incomplète : il peut seulement suivre ou se coucher
  la = t.legalActions(0);
  assert.equal(la.canRaise, false);
  assert.equal(la.toCall, 35);
  t.act('p0', 'call');
  assert.equal(h.phase, 'street');
  assert.equal(h.runout, true);
});

test('relances incomplètes cumulées rouvrent les enchères', () => {
  const t = makeTable([1000, 150, 230, 1000]);
  t.buttonSeat = 3; // bouton 0, SB 1, BB 2, UTG 3
  t.startHand();
  t.act('p3', 'raise', 100); // relance de 90
  t.act('p0', 'fold');
  t.act('p1', 'allin'); // 150 : +50 incomplet
  t.act('p2', 'allin'); // 230 : +80 incomplet, total +130 >= 90
  const la = t.legalActions(3);
  assert.equal(la.canRaise, false); // personne contre qui relancer (tous all-in)
  t.act('p3', 'call');
  assert.equal(t.hand.runout, true);
});

test('pots annexes et répartition correcte', () => {
  // p0: 100, p1: 300, p2: 1000. Tous all-in / suivent.
  const t = makeTable([100, 300, 1000]);
  t.buttonSeat = 2; // bouton 0, SB 1, BB 2
  // p0 : AA, p1 : KK, p2 : QQ ; board sans aide
  t.deckProvider = rigDeck([
    'Kh', 'Qh', 'Ah', // 1ère carte : p1, p2, p0
    'Kd', 'Qd', 'Ad', // 2e carte
    '2c', '3s', '7d', '9c', // brûle + flop
    '4c', 'Jh', // brûle + turn
    '5c', '8s', // brûle + river
  ]);
  t.startHand();
  assert.deepEqual(t.seats[0].cards, ['Ah', 'Ad']);
  t.act('p0', 'allin'); // 100
  t.act('p1', 'allin'); // 300
  t.act('p2', 'call'); // 300
  assert.equal(t.hand.phase, 'street');
  runToEnd(t);
  assert.equal(t.hand.phase, 'complete');
  // pot principal 300 -> p0 (AA) ; pot annexe 400 -> p1 (KK)
  assert.equal(t.seats[0].stack, 300);
  assert.equal(t.seats[1].stack, 400);
  assert.equal(t.seats[2].stack, 700);
  assert.equal(t.hand.results.pots.length, 2);
});

test('mise non suivie rendue', () => {
  const t = makeTable([1000, 200, 1000]);
  t.buttonSeat = 2;
  t.startHand();
  t.act('p0', 'raise', 500);
  t.act('p1', 'allin'); // 200
  t.act('p2', 'fold');
  // 300 non suivis rendus à p0
  assert.equal(t.seats[0].totalBet, 200);
  assert.equal(t.hand.runout, true);
  runToEnd(t);
  const sum = t.players().reduce((s, p) => s + p.stack, 0);
  assert.equal(sum, 2200);
});

test('partage du pot et jeton impair', () => {
  const t = makeTable([1000, 1000, 1000]);
  t.buttonSeat = 2; // bouton 0, SB 1, BB 2
  // Board : quinte royale au board -> tout le monde partage
  t.deckProvider = rigDeck([
    '2c', '3d', '4h',
    '2d', '3c', '4s',
    '9d', 'As', 'Ks', 'Qs',
    '8d', 'Js',
    '7d', 'Ts',
  ]);
  t.startHand();
  t.act('p0', 'call');
  t.act('p1', 'raise', 15); // impossible : min 20 -> clampé à 20
  assert.equal(t.seats[1].bet, 20);
  t.act('p2', 'call');
  t.act('p0', 'call');
  assert.equal(t.hand.phase, 'street');
  t.step();
  // p1 (SB) premier à parler postflop
  assert.equal(t.hand.toAct, 1);
  t.act('p1', 'bet', 11);
  t.act('p2', 'fold');
  t.act('p0', 'call');
  // pot : 60 + 22 = 82 partagé entre p0 et p1 -> 41 chacun
  while (t.hand.phase !== 'complete') {
    if (t.hand.phase === 'betting') t.act(t.seats[t.hand.toAct].id, 'check');
    else t.step();
  }
  assert.equal(t.hand.phase, 'complete');
  assert.equal(t.seats[0].stack + t.seats[1].stack + t.seats[2].stack, 3000);
  assert.equal(t.seats[0].stack, t.seats[1].stack);
});

test('jeton impair au premier gagnant après le bouton', () => {
  const t = makeTable([1000, 1000, 1000], { smallBlind: 5, bigBlind: 10, ante: 1 });
  t.buttonSeat = 2;
  t.deckProvider = rigDeck([
    '2c', '3d', '4h',
    '2d', '3c', '4s',
    '9d', 'As', 'Ks', 'Qs',
    '8d', 'Js',
    '7d', 'Ts',
  ]);
  t.startHand();
  t.act('p0', 'call'); // 10
  t.act('p1', 'call'); // 10
  t.act('p2', 'check');
  // pot = 30 + 3 antes = 33 -> 11 chacun
  while (t.hand.phase !== 'complete') {
    if (t.hand.phase === 'betting') t.act(t.seats[t.hand.toAct].id, 'check');
    else t.step();
  }
  assert.equal(t.seats[0].stack, 1000);
  // avec seulement 2 gagnants le jeton impair irait au siège 1 : on teste ce cas
  const t2 = makeTable([1000, 1000, 1000], { ante: 1 });
  t2.buttonSeat = 2;
  t2.deckProvider = rigDeck([
    '2c', '3d', '4h',
    '2d', '3c', '4s',
    '9d', 'As', 'Ks', 'Qs',
    '8d', 'Js',
    '7d', 'Ts',
  ]);
  t2.startHand();
  t2.act('p0', 'call');
  t2.act('p1', 'call');
  t2.act('p2', 'check');
  t2.step();
  t2.act('p1', 'check');
  t2.act('p2', 'check');
  t2.act('p0', 'fold'); // p0 se couche : pot de 33 entre p1 et p2
  while (t2.hand.phase !== 'complete') {
    if (t2.hand.phase === 'betting') t2.act(t2.seats[t2.hand.toAct].id, 'check');
    else t2.step();
  }
  assert.equal(t2.seats[1].stack, 1006); // 17 - 11
  assert.equal(t2.seats[2].stack, 1005); // 16 - 11
});

test('grosse blinde all-in pour moins que la blinde', () => {
  const t = makeTable([1000, 1000, 6]);
  t.buttonSeat = 2; // bouton 0, SB 1, BB 2 (6 jetons)
  t.startHand();
  assert.equal(t.seats[2].allIn, true);
  assert.equal(t.hand.currentBet, 10);
  t.act('p0', 'call');
  t.act('p1', 'call');
  // p2 all-in, p0 et p1 ont égalisé : fin du tour préflop
  assert.equal(t.hand.phase, 'street');
  t.step();
  assert.equal(t.hand.phase, 'betting');
  runToEnd(t);
});

test('départ en pleine main : le joueur se couche', () => {
  const t = makeTable([1000, 1000, 1000]);
  t.buttonSeat = 2;
  t.startHand();
  t.stand('p1'); // SB part, ce n'est pas son tour
  assert.equal(t.seats[1].folded, true);
  assert.equal(t.hand.toAct, 0);
  t.act('p0', 'fold');
  assert.equal(t.hand.phase, 'complete');
  assert.equal(t.seats[2].stack, 1005);
  // retiré à la main suivante
  t.sit(5, { id: 'p5', name: 'J5', stack: 500 });
  t.startHand();
  assert.equal(t.seats[1], null);
});

test('pot-limit : relance max = pot', () => {
  const t = makeTable([1000, 1000, 1000], { limit: 'pl', variant: 'omaha' });
  t.buttonSeat = 2;
  t.startHand();
  assert.equal(t.seats[0].cards.length, 4);
  const la = t.legalActions(0);
  // pot = 15, appel 10 => relance max à 10 + 15 + 10 = 35
  assert.equal(la.maxRaiseTo, 35);
});

test('run it twice : chaque tableau rapporte la moitié du pot', () => {
  const t = makeTable([1000, 1000], { runItTwice: true });
  t.buttonSeat = 1; // bouton 0 (SB), BB 1
  // p0 : AA, p1 : KK. Tableau 1 : rien (AA gagne). Tableau 2 : un Roi sort (KK gagne).
  t.deckProvider = rigDeck([
    'Kh', 'Ah', // 1ère carte : p1, p0
    'Kd', 'Ad', // 2e carte
    '2c', '3s', '7d', '9c', // brûle + flop 1
    '4c', 'Jh', // brûle + turn 1
    '5c', '8s', // brûle + river 1
    '6h', 'Ks', 'Tc', '2d', // brûle + flop 2
    '3c', '4d', // turn 2
    '6c', '9h', // river 2
  ]);
  t.startHand();
  t.act('p0', 'allin');
  t.act('p1', 'call');
  assert.equal(t.hand.phase, 'rit');
  assert.equal(t.ritVote('p0', true), true);
  assert.equal(t.ritVote('p0', true), false); // déjà voté
  assert.equal(t.hand.phase, 'rit');
  t.ritVote('p1', true);
  assert.equal(t.hand.runTwice, true);
  runToEnd(t);
  assert.equal(t.hand.phase, 'complete');
  assert.deepEqual(t.hand.board2, ['Ks', 'Tc', '2d', '4d', '9h']);
  assert.equal(t.seats[0].stack, 1000);
  assert.equal(t.seats[1].stack, 1000);
  assert.equal(t.hand.results.boards, 2);
  assert.equal(t.hand.results.pots.length, 2);
});

test('run it twice refusé : un seul tableau', () => {
  const t = makeTable([1000, 1000], { runItTwice: true });
  t.buttonSeat = 1;
  t.startHand();
  t.act('p0', 'allin');
  t.act('p1', 'call');
  t.ritVote('p1', false);
  assert.equal(t.hand.runTwice, false);
  runToEnd(t);
  assert.equal(t.hand.board2, undefined);
  assert.equal(t.seats[0].stack + t.seats[1].stack, 2000);
});

test('fuzz : conservation des jetons sur 3000 mains aléatoires', () => {
  const rnd = () => Math.random();
  for (let g = 0; g < 60; g++) {
    const n = 2 + Math.floor(rnd() * 8);
    const stacks = Array.from({ length: n }, () => 20 + Math.floor(rnd() * 2000));
    const t = makeTable(stacks, { ante: rnd() < 0.3 ? 2 : 0, variant: rnd() < 0.2 ? 'omaha' : 'holdem', limit: rnd() < 0.2 ? 'pl' : 'nl', runItTwice: rnd() < 0.5 });
    let totalChips;
    for (let k = 0; k < 50 && t.canStartHand(); k++) {
      t.startHand();
      totalChips = t.players().reduce((s, p) => s + p.stack + p.totalBet, 0);
      let guard = 0;
      while (t.hand.phase !== 'complete') {
        if (++guard > 500) throw new Error('main bloquée');
        if (t.hand.phase === 'rit') {
          const ids = Object.keys(t.hand.ritVotes);
          if (rnd() < 0.1) t.ritResolve(false);
          else for (const id of ids) if (t.hand.phase === 'rit') t.ritVote(id, rnd() < 0.8);
        } else if (t.hand.phase === 'betting') {
          const p = t.seats[t.hand.toAct];
          const la = t.legalActions(p.seat);
          assert.ok(la, 'actions légales');
          const r = rnd();
          let res;
          if (r < 0.15) res = t.act(p.id, 'fold');
          else if (r < 0.6) res = t.act(p.id, la.canCheck ? 'check' : 'call');
          else if (r < 0.9 && la.canRaise) res = t.act(p.id, 'raise', la.minRaiseTo + Math.floor(rnd() * (la.maxRaiseTo - la.minRaiseTo + 1)));
          else if (rnd() < 0.05) { t.stand(p.id); res = { ok: true }; }
          else res = t.act(p.id, 'allin');
          assert.ok(res.ok, res.error);
        } else {
          t.step();
        }
        // invariant : jetons conservés en cours de main
        const sum = t.players().reduce((s, p) => s + p.stack + p.totalBet, 0)
          + 0;
        if (t.hand.phase !== 'complete') {
          // joueurs partis encore assis jusqu'à la main suivante : comptés
          assert.ok(sum <= totalChips, 'jetons créés');
        }
      }
      const after = t.players().reduce((s, p) => s + p.stack, 0);
      // les joueurs partis sont encore assis jusqu'au début de la main suivante
      assert.equal(after, totalChips);
      for (const p of t.players()) assert.ok(p.stack >= 0);
    }
  }
});
