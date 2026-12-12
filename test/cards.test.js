'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluate, evaluateOmaha, CATEGORY, shuffledDeck } = require('../server/game/cards');

const ev = s => evaluate(s.split(' '));

test('catégories de mains', () => {
  assert.equal(ev('As Ks Qs Js Ts 2d 3c').category, CATEGORY.STRAIGHT_FLUSH);
  assert.equal(ev('As Ks Qs Js Ts 2d 3c').description, 'Quinte flush royale');
  assert.equal(ev('9h 8h 7h 6h 5h Ah Kh').description, 'Quinte flush au Neuf');
  assert.equal(ev('Ah 2h 3h 4h 5h 9c 9d').description, 'Quinte flush au Cinq');
  assert.equal(ev('9h 9d 9s 9c 5h Ah Kh').description, 'Carré de Neuf');
  assert.equal(ev('9h 9d 9s Kc Kh 2h 3c').description, 'Full aux Neuf par les Rois');
  assert.equal(ev('Ah Ad As Kc Kh Kd 3c').description, 'Full aux As par les Rois');
  assert.equal(ev('2h 7h 9h Jh Kh Ac Ad').description, 'Couleur au Roi');
  assert.equal(ev('2h 7h 9h Jh Ah Ac Ad').description, "Couleur à l'As");
  assert.equal(ev('Ah 2c 3d 4s 5h Kc Qd').description, 'Suite au Cinq');
  assert.equal(ev('Th Jc Qd Ks Ah 2c 3d').description, "Suite à l'As");
  assert.equal(ev('7h 7c 7d Ks 2h 4c 9d').description, 'Brelan de Sept');
  assert.equal(ev('7h 7c Kd Ks 2h 4c 9d').description, 'Double paire, Rois et Sept');
  assert.equal(ev('Ah Ac Kd Qs 2h 4c 9d').description, "Paire d'As");
  assert.equal(ev('Qh Qc Kd 7s 2h 4c 9d').description, 'Paire de Dames');
  assert.equal(ev('Ah Jc Kd 7s 2h 4c 9d').description, 'Hauteur As');
});

test('comparaison et départages', () => {
  const cmp = (a, b) => Math.sign(ev(a).score - ev(b).score);
  assert.equal(cmp('As Ad Kc 7s 2h 4c 9d', 'As Ad Qc 7s 2h 4c 9d'), 1); // kicker
  assert.equal(cmp('Ah 2c 3d 4s 5h Kc Qd', '2c 3d 4s 5h 6h Kc Qd'), -1); // roue < suite au 6
  assert.equal(cmp('9h 9d 9s Kc Kh Qh Qc', '9h 9d 9s Kc Kh 2h 3c'), 0); // full identique
  assert.equal(cmp('7h 7c Kd Ks Ah 4c 9d', '7h 7c Kd Ks Qh 4c 9d'), 1); // kicker double paire
  // trois paires : on garde les deux meilleures + meilleur kicker
  const three = ev('Kh Kc Qd Qs 2h 2c 9d');
  assert.equal(three.description, 'Double paire, Rois et Dames');
  assert.deepEqual(three.cards.length, 5);
  // couleur : 5 meilleures cartes de la couleur
  assert.equal(cmp('Ah Kh 9h 7h 3h 2h 4c', 'Ah Kh 9h 7h 2h 3c 4c'), 1);
});

test('cartes utilisées', () => {
  const r = ev('As Ks Qs Js Ts 2d 3c');
  assert.deepEqual(r.cards.sort(), ['As', 'Js', 'Ks', 'Qs', 'Ts'].sort());
  const f = ev('9h 9d 9s Kc Kh 2h 3c');
  assert.equal(f.cards.length, 5);
  assert.ok(f.cards.includes('Kc') && f.cards.includes('Kh'));
});

test('Omaha : exactement 2 cartes privées', () => {
  // 4 coeurs au board + 1 coeur en main => pas de couleur en Omaha
  const r = evaluateOmaha(['Ah', 'Kc', 'Qd', 'Js'], ['2h', '5h', '8h', '9h', 'Tc']);
  assert.notEqual(r.category, CATEGORY.FLUSH);
  // brelan au board + paire en main => full possible uniquement avec 2 cartes en main
  const r2 = evaluateOmaha(['Ah', 'Ac', 'Qd', 'Js'], ['2h', '2c', '2d', '9h', 'Tc']);
  assert.equal(r2.category, CATEGORY.FULL_HOUSE);
});

test('paquet mélangé complet', () => {
  const d = shuffledDeck();
  assert.equal(d.length, 52);
  assert.equal(new Set(d).size, 52);
});

test('évaluateur exhaustif : distribution sur 7 cartes cohérente (échantillon)', () => {
  // Fréquences connues pour 7 cartes : paire ~43.8%, carte haute ~17.4%, double paire ~23.5%
  const counts = new Array(9).fill(0);
  const N = 20000;
  for (let i = 0; i < N; i++) {
    const d = shuffledDeck();
    counts[evaluate(d.slice(0, 7)).category]++;
  }
  const pct = c => counts[c] / N;
  assert.ok(Math.abs(pct(CATEGORY.PAIR) - 0.438) < 0.02, 'paire ' + pct(CATEGORY.PAIR));
  assert.ok(Math.abs(pct(CATEGORY.TWO_PAIR) - 0.235) < 0.02, 'double paire');
  assert.ok(Math.abs(pct(CATEGORY.HIGH_CARD) - 0.174) < 0.02, 'carte haute');
  assert.ok(Math.abs(pct(CATEGORY.STRAIGHT) - 0.046) < 0.01, 'suite');
  assert.ok(Math.abs(pct(CATEGORY.FLUSH) - 0.0303) < 0.01, 'couleur');
});
