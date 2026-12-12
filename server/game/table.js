'use strict';
/**
 * Moteur de table de poker (Texas Hold'em / Omaha), sans réseau ni minuteurs.
 *
 * Cycle d'une main :
 *   startHand()  -> phase 'betting' (préflop)
 *   act(...)     -> quand le tour d'enchères est terminé, phase 'street' (carte(s) à distribuer)
 *                   ou 'showdown' (abattage en attente) ou 'complete' (main terminée)
 *   step()       -> distribue la rue suivante / effectue l'abattage
 * La couche "salle" (room.js) appelle step() avec des délais pour les animations.
 */
const EventEmitter = require('events');
const { shuffledDeck, evaluateHand } = require('./cards');

const STREETS = ['preflop', 'flop', 'turn', 'river'];
const STREET_FR = { preflop: 'Préflop', flop: 'Flop', turn: 'Turn', river: 'River' };

class Table extends EventEmitter {
  /**
   * @param {object} config
   *   maxSeats, smallBlind, bigBlind, ante, variant ('holdem'|'omaha'), limit ('nl'|'pl')
   */
  constructor(config = {}) {
    super();
    this.config = Object.assign({
      maxSeats: 9,
      smallBlind: 10,
      bigBlind: 20,
      ante: 0,
      variant: 'holdem',
      limit: 'nl',
    }, config);
    this.seats = new Array(this.config.maxSeats).fill(null);
    this.buttonSeat = -1;
    this.handNumber = 0;
    this.hand = null;
    this.deckProvider = shuffledDeck; // remplaçable dans les tests
  }

  // ---------------------------------------------------------------- joueurs

  /** Place un joueur. player : { id, name, stack, isBot } */
  sit(seat, player) {
    if (seat < 0 || seat >= this.seats.length) throw new Error('Siège invalide');
    if (this.seats[seat]) throw new Error('Siège occupé');
    const p = Object.assign({
      stack: 0,
      sittingOut: false,
      isBot: false,
    }, player, {
      seat,
      inHand: false,
      cards: [],
      folded: false,
      allIn: false,
      bet: 0,
      totalBet: 0,
      hasActed: false,
      raiseBase: 0,
      lastAction: null,
      leaving: false,
    });
    this.seats[seat] = p;
    return p;
  }

  playerById(id) {
    return this.seats.find(p => p && p.id === id) || null;
  }

  players() { return this.seats.filter(Boolean); }

  /** Retire un joueur (si en cours de main : se couche puis part en fin de main). */
  stand(id) {
    const p = this.playerById(id);
    if (!p) return false;
    if (this.hand && this.hand.phase !== 'complete' && p.inHand && !p.folded) {
      p.leaving = true;
      this.forceFold(p);
      return true;
    }
    if (this.hand && this.hand.phase !== 'complete' && p.inHand) {
      p.leaving = true;
      return true;
    }
    this.seats[p.seat] = null;
    return true;
  }

  /** Couche un joueur hors de son tour (déconnexion / départ). */
  forceFold(p) {
    const h = this.hand;
    if (!h || h.phase === 'complete' || !p.inHand || p.folded) return;
    if (h.toAct === p.seat && h.phase === 'betting') {
      this.act(p.id, 'fold');
      return;
    }
    p.folded = true;
    p.lastAction = { type: 'fold' };
    this.log(`${p.name} se couche`);
    this.emit('action', { seat: p.seat, type: 'fold', amount: 0 });
    if (this.activePlayers().length === 1) {
      this.finishByFold();
    } else if (h.phase === 'betting' && h.toAct !== null) {
      // le tour peut s'être terminé si c'était le seul en attente
      const cur = this.seats[h.toAct];
      if (!cur || !this.needsToAct(cur)) this.afterAction(p.seat);
    }
  }

  /** Joueurs éligibles pour la prochaine main. */
  eligiblePlayers() {
    // En tournoi, les joueurs absents restent servis (ils paient les blindes et se couchent automatiquement)
    return this.players().filter(p => p.stack > 0 && (!p.sittingOut || this.config.dealSittingOut) && !p.leaving);
  }

  canStartHand() {
    return (!this.hand || this.hand.phase === 'complete') && this.eligiblePlayers().length >= 2;
  }

  // ---------------------------------------------------------------- utilitaires

  /** Sièges occupés dans l'ordre horaire à partir de (seat+1). */
  orderFrom(seat, filter) {
    const out = [];
    const n = this.seats.length;
    for (let i = 1; i <= n; i++) {
      const p = this.seats[(seat + i + n) % n];
      if (p && (!filter || filter(p))) out.push(p);
    }
    return out;
  }

  inHandPlayers() { return this.players().filter(p => p.inHand); }
  activePlayers() { return this.players().filter(p => p.inHand && !p.folded); }
  /** Joueurs pouvant encore miser (ni couchés, ni all-in). */
  actionablePlayers() { return this.players().filter(p => p.inHand && !p.folded && !p.allIn); }

  log(text) {
    const h = this.hand;
    if (!h) return;
    h.log.push(text);
    // Instantané compact pour le replay (cartes cachées sauf si montrées)
    if (h.snaps) {
      h.snaps.push({
        t: text,
        b: h.board.slice(),
        b2: h.board2 ? h.board2.slice() : undefined,
        p: this.players().filter(p => p.inHand).map(p => {
          const o = { s: p.seat, st: p.stack, bt: p.bet, tb: p.totalBet };
          if (p.folded) o.f = 1;
          if (p.allIn) o.a = 1;
          if (p.showCards) o.c = p.cards.slice();
          return o;
        }),
        w: h.awarded || 0,
      });
      if (h.snaps.length > 200) h.snaps.shift();
    }
  }

  holeCount() { return this.config.variant === 'omaha' ? 4 : 2; }

  // ---------------------------------------------------------------- main

  startHand() {
    if (!this.canStartHand()) throw new Error('Impossible de démarrer une main');

    // Nettoyage des joueurs partis
    for (const p of this.players()) {
      if (p.leaving) this.seats[p.seat] = null;
    }

    const eligible = this.eligiblePlayers();
    for (const p of this.players()) {
      p.inHand = false; p.cards = []; p.folded = false; p.allIn = false;
      p.bet = 0; p.totalBet = 0; p.hasActed = false; p.raiseBase = 0; p.lastAction = null;
      p.showCards = false;
    }
    for (const p of eligible) p.inHand = true;

    this.handNumber++;
    const { smallBlind, bigBlind, ante } = this.config;

    // Bouton : prochain joueur éligible après l'ancien bouton
    const isElig = p => p.inHand;
    const btn = this.buttonSeat < 0
      ? eligible[Math.floor(Math.random() * eligible.length)]
      : this.orderFrom(this.buttonSeat, isElig)[0];
    this.buttonSeat = btn.seat;

    let sb, bb;
    const order = this.orderFrom(btn.seat, isElig); // commence après le bouton, finit par le bouton
    if (eligible.length === 2) {
      sb = btn;                // en tête-à-tête, le bouton paie la petite blinde
      bb = order[0];
    } else {
      sb = order[0];
      bb = order[1];
    }

    this.hand = {
      id: this.handNumber,
      phase: 'betting',
      street: 'preflop',
      deck: this.deckProvider(),
      board: [],
      buttonSeat: btn.seat,
      sbSeat: sb.seat,
      bbSeat: bb.seat,
      currentBet: 0,
      minRaise: bigBlind,
      toAct: null,
      lastAggressor: null,
      runout: false,
      log: [],
      snaps: [],
      awarded: 0,
      results: null,
      startedAt: Date.now(),
      smallBlind, bigBlind, ante,
      stats: {}, // par id : { vpip, pfr }
    };
    const h = this.hand;
    for (const p of eligible) h.stats[p.id] = { vpip: false, pfr: false };

    this.log(`— Main n°${h.id} — Blindes ${smallBlind}/${bigBlind}${ante ? ' (ante ' + ante + ')' : ''}`);
    this.log(`Bouton : ${btn.name}`);

    // Antes
    if (ante > 0) {
      for (const p of eligible) {
        const a = Math.min(ante, p.stack);
        p.stack -= a; p.totalBet += a;
        if (p.stack === 0) p.allIn = true;
      }
      this.log(`Antes de ${ante} payées`);
    }

    // Blindes
    this.postBlind(sb, smallBlind, 'petite blinde');
    this.postBlind(bb, bigBlind, 'grosse blinde');
    // currentBet = la grosse blinde même si le joueur BB est all-in pour moins
    h.currentBet = bigBlind;
    h.minRaise = bigBlind;

    // Distribution
    const n = this.holeCount();
    const dealOrder = this.orderFrom(btn.seat, isElig);
    for (let r = 0; r < n; r++) {
      for (const p of dealOrder) p.cards.push(h.deck.pop());
    }

    this.emit('handStart', { id: h.id });

    // Premier à parler : après la grosse blinde
    const first = this.nextToAct(bb.seat);
    if (first) {
      h.toAct = first.seat;
      h.turnStartedAt = Date.now();
    } else {
      this.endBettingRound();
    }
    return h;
  }

  postBlind(p, amount, label) {
    const a = Math.min(amount, p.stack);
    p.stack -= a;
    p.bet += a;
    p.totalBet += a;
    if (p.stack === 0) p.allIn = true;
    p.lastAction = { type: label === 'petite blinde' ? 'sb' : 'bb', amount: a };
    this.log(`${p.name} paie la ${label} (${a})${p.allIn ? ' et est all-in' : ''}`);
  }

  needsToAct(p) {
    const h = this.hand;
    if (!p || !p.inHand || p.folded || p.allIn) return false;
    if (p.bet < h.currentBet) return true;
    if (!p.hasActed) {
      // Personne contre qui miser ? (tous les autres sont all-in ou couchés)
      const others = this.actionablePlayers().filter(o => o !== p);
      if (others.length === 0) return false;
      return true;
    }
    return false;
  }

  nextToAct(fromSeat) {
    return this.orderFrom(fromSeat, p => this.needsToAct(p))[0] || null;
  }

  /** Actions légales pour le joueur dont c'est le tour. */
  legalActions(seat) {
    const h = this.hand;
    if (!h || h.phase !== 'betting' || h.toAct !== seat) return null;
    const p = this.seats[seat];
    const toCall = Math.min(h.currentBet - p.bet, p.stack);
    const maxTotal = p.bet + p.stack;
    const others = this.actionablePlayers().filter(o => o !== p);
    const reopened = !p.hasActed || (h.currentBet - p.raiseBase >= h.minRaise);
    let canRaise = maxTotal > h.currentBet && others.length > 0 && reopened;
    let minRaiseTo = Math.min(h.currentBet + h.minRaise, maxTotal);
    let maxRaiseTo = maxTotal;
    if (this.config.limit === 'pl') {
      const potTotal = this.players().reduce((s, x) => s + x.totalBet, 0);
      const callAmt = h.currentBet - p.bet;
      maxRaiseTo = Math.min(maxTotal, h.currentBet + potTotal + callAmt);
      if (maxRaiseTo < minRaiseTo) minRaiseTo = maxRaiseTo;
    }
    if (!canRaise) { minRaiseTo = 0; maxRaiseTo = 0; }
    return {
      seat,
      canCheck: toCall === 0,
      toCall,
      canRaise,
      isBet: h.currentBet === 0,
      minRaiseTo,
      maxRaiseTo,
      currentBet: h.currentBet,
      bet: p.bet,
      stack: p.stack,
      pot: this.potTotal(),
    };
  }

  potTotal() {
    return this.players().reduce((s, p) => s + p.totalBet, 0);
  }

  /**
   * Action d'un joueur. type : fold | check | call | bet | raise | allin
   * amount : pour bet/raise, le montant TOTAL de la mise sur cette rue ("relancer à").
   */
  act(playerId, type, amount) {
    const h = this.hand;
    if (!h || h.phase !== 'betting') return { ok: false, error: "Pas d'action en cours" };
    const p = this.playerById(playerId);
    if (!p || h.toAct !== p.seat) return { ok: false, error: "Ce n'est pas ton tour" };
    const la = this.legalActions(p.seat);

    if (type === 'allin') {
      if (la.canRaise) { type = 'raise'; amount = la.maxRaiseTo; } // (en pot-limit : le max autorisé)
      else if (la.toCall > 0) type = 'call';
      else type = 'check';
    }
    if (type === 'bet') type = 'raise';
    if (type === 'check' && !la.canCheck) {
      return { ok: false, error: 'Impossible de checker' };
    }
    if (type === 'call' && la.toCall === 0) type = 'check';

    const name = p.name;
    let logText = '';
    let fxAmount = 0;
    const isPreflop = h.street === 'preflop';
    const st = h.stats[p.id];

    if (type === 'fold') {
      p.folded = true;
      p.lastAction = { type: 'fold' };
      logText = `${name} se couche`;
    } else if (type === 'check') {
      p.lastAction = { type: 'check' };
      logText = `${name} checke`;
    } else if (type === 'call') {
      const c = la.toCall;
      p.stack -= c; p.bet += c; p.totalBet += c;
      if (p.stack === 0) p.allIn = true;
      fxAmount = c;
      p.lastAction = { type: p.allIn ? 'allin' : 'call', amount: p.bet };
      logText = `${name} suit ${c}${p.allIn ? ' (all-in)' : ''}`;
      if (isPreflop && st) st.vpip = true;
    } else if (type === 'raise') {
      if (!la.canRaise) {
        return { ok: false, error: 'Relance impossible' };
      }
      let to = Math.floor(Number(amount));
      if (!Number.isFinite(to)) return { ok: false, error: 'Montant invalide' };
      if (to > la.maxRaiseTo) to = la.maxRaiseTo;
      if (to < la.minRaiseTo) to = la.minRaiseTo;
      const add = to - p.bet;
      const wasBet = h.currentBet === 0;
      p.stack -= add; p.bet = to; p.totalBet += add;
      if (p.stack === 0) p.allIn = true;
      const raiseSize = to - h.currentBet;
      if (raiseSize >= h.minRaise) {
        h.minRaise = raiseSize; // relance complète
      }
      h.currentBet = to;
      h.lastAggressor = p.seat;
      fxAmount = add;
      p.lastAction = { type: p.allIn ? 'allin' : (wasBet ? 'bet' : 'raise'), amount: to };
      logText = wasBet
        ? `${name} mise ${to}${p.allIn ? ' (all-in)' : ''}`
        : `${name} relance à ${to}${p.allIn ? ' (all-in)' : ''}`;
      if (isPreflop && st) { st.vpip = true; st.pfr = true; }
    } else {
      return { ok: false, error: 'Action inconnue' };
    }

    p.hasActed = true;
    p.raiseBase = h.currentBet;
    this.log(logText);
    this.emit('action', { seat: p.seat, type: p.lastAction.type, amount: fxAmount, total: p.bet });
    this.afterAction(p.seat);
    return { ok: true };
  }

  afterAction(seat) {
    const h = this.hand;
    if (this.activePlayers().length === 1) {
      this.finishByFold();
      return;
    }
    const next = this.nextToAct(seat);
    if (next) {
      h.toAct = next.seat;
      h.turnStartedAt = Date.now();
    } else {
      this.endBettingRound();
    }
  }

  /** Rend la partie non suivie d'une mise. */
  returnUncalled() {
    const inHand = this.inHandPlayers();
    if (!inHand.length) return;
    const sorted = inHand.slice().sort((a, b) => b.bet - a.bet);
    const top = sorted[0];
    const second = sorted[1] ? sorted[1].bet : 0;
    if (top.bet > second) {
      const diff = top.bet - second;
      top.bet -= diff; top.totalBet -= diff; top.stack += diff;
      if (top.stack > 0) top.allIn = false;
      if (diff > 0) this.log(`${diff} non suivis rendus à ${top.name}`);
    }
  }

  endBettingRound() {
    const h = this.hand;
    this.returnUncalled();
    for (const p of this.inHandPlayers()) {
      p.bet = 0; p.hasActed = false; p.raiseBase = 0;
    }
    h.currentBet = 0;
    h.minRaise = h.bigBlind;
    h.toAct = null;
    // Plus aucune enchère possible ? -> déroulé automatique jusqu'à la river
    if (this.actionablePlayers().length <= 1 && this.activePlayers().length > 1) {
      if (!h.runout) {
        h.runout = true;
        // Les mains sont dévoilées (abattage anticipé)
        for (const p of this.activePlayers()) p.showCards = true;
        this.emit('runout', {});
      }
    }
    h.phase = h.street === 'river' ? 'showdown' : 'street';
    // "Run it twice" : proposé quand tout le monde est all-in avant la river
    if (h.runout && h.phase === 'street' && this.config.runItTwice && !h.ritDecided && h.board.length < 5) {
      h.phase = 'rit';
      h.ritBase = h.board.length;
      h.ritVotes = {};
      for (const p of this.activePlayers()) h.ritVotes[p.id] = null;
      this.log('Tout le monde est all-in : vote pour courir deux fois…');
      this.emit('ritOffer', {});
    }
    this.emit('roundEnd', { street: h.street });
  }

  /** Vote d'un joueur pour courir deux fois. */
  ritVote(id, yes) {
    const h = this.hand;
    if (!h || h.phase !== 'rit' || !(id in h.ritVotes) || h.ritVotes[id] !== null) return false;
    h.ritVotes[id] = !!yes;
    if (!yes) this.ritResolve(false);
    else if (this.activePlayers().every(p => h.ritVotes[p.id] === true)) this.ritResolve(true);
    return true;
  }

  ritResolve(value) {
    const h = this.hand;
    if (!h || h.phase !== 'rit') return;
    h.runTwice = !!value;
    h.ritDecided = true;
    h.phase = 'street';
    this.log(value ? '🎲 On court deux fois !' : 'Un seul tableau.');
    this.emit('ritResult', { value: h.runTwice });
  }

  /** Avance d'une étape (rue suivante ou abattage). */
  step() {
    const h = this.hand;
    if (!h) return;
    if (h.phase === 'street') this.dealNextStreet();
    else if (h.phase === 'showdown') this.showdown();
  }

  dealNextStreet() {
    const h = this.hand;
    if (h.runTwice && h.board.length === 5) {
      // Deuxième tableau
      if (!h.board2) h.board2 = h.board.slice(0, h.ritBase);
      const len = h.board2.length;
      const street = len === 0 ? 'flop' : len === 3 ? 'turn' : 'river';
      h.deck.pop();
      const n = len === 0 ? 3 : 1;
      const cards = [];
      for (let i = 0; i < n; i++) cards.push(h.deck.pop());
      h.board2.push(...cards);
      this.log(`Tableau 2 — ${STREET_FR[street]} : [${h.board2.join(' ')}]`);
      this.emit('street', { street, cards, board: 2 });
      h.phase = h.board2.length === 5 ? 'showdown' : 'street';
      return;
    }
    const idx = STREETS.indexOf(h.street);
    const street = STREETS[idx + 1];
    h.street = street;
    h.lastAggressor = null;
    h.deck.pop(); // carte brûlée
    const n = street === 'flop' ? 3 : 1;
    const cards = [];
    for (let i = 0; i < n; i++) cards.push(h.deck.pop());
    h.board.push(...cards);
    for (const p of this.inHandPlayers()) if (!p.folded && !p.allIn) p.lastAction = null;
    this.log(`${h.runTwice ? 'Tableau 1 — ' : ''}${STREET_FR[street]} : [${h.board.join(' ')}]`);
    this.emit('street', { street, cards });

    if (h.runout) {
      h.phase = street === 'river' && !h.runTwice ? 'showdown' : 'street';
      return;
    }
    const first = this.nextToAct(h.buttonSeat);
    if (first) {
      h.phase = 'betting';
      h.toAct = first.seat;
      h.turnStartedAt = Date.now();
    } else {
      h.phase = street === 'river' ? 'showdown' : 'street';
    }
  }

  /**
   * Calcule les pots (principal + annexes) à partir des contributions.
   * @param {boolean} collectedOnly n'utiliser que les mises des rues précédentes
   */
  computePots(collectedOnly = false) {
    const contrib = this.inHandPlayers()
      .map(p => ({ p, rem: collectedOnly ? p.totalBet - p.bet : p.totalBet }))
      .filter(c => c.rem > 0);
    const pots = [];
    while (contrib.some(c => c.rem > 0)) {
      const live = contrib.filter(c => c.rem > 0 && !c.p.folded && c.p.inHand);
      if (!live.length) {
        // argent mort restant
        const dead = contrib.reduce((s, c) => s + c.rem, 0);
        if (pots.length) pots[pots.length - 1].amount += dead;
        else pots.push({ amount: dead, eligible: [] });
        contrib.forEach(c => { c.rem = 0; });
        break;
      }
      const cap = Math.min(...live.map(c => c.rem));
      let amount = 0;
      for (const c of contrib) {
        const take = Math.min(c.rem, cap);
        amount += take; c.rem -= take;
      }
      const eligible = live.map(c => c.p.seat).sort((a, b) => a - b);
      const prev = pots[pots.length - 1];
      if (prev && prev.eligible.join(',') === eligible.join(',')) prev.amount += amount;
      else pots.push({ amount, eligible });
    }
    return pots;
  }

  finishByFold() {
    const h = this.hand;
    this.returnUncalled();
    const winner = this.activePlayers()[0];
    const total = this.potTotal();
    for (const p of this.players()) { p.bet = 0; }
    winner.stack += total;
    h.awarded = total;
    h.toAct = null;
    h.phase = 'complete';
    h.results = {
      byFold: true,
      pots: [{ amount: total, winners: [{ seat: winner.seat, id: winner.id, amount: total }] }],
      winners: [{ seat: winner.seat, id: winner.id, name: winner.name, amount: total, description: null }],
    };
    this.log(`${winner.name} remporte ${total} (sans abattage)`);
    this.finalize();
  }

  showdown() {
    const h = this.hand;
    const active = this.activePlayers();
    const boards = h.board2 ? [h.board, h.board2] : [h.board];
    const evalsB = boards.map(board => {
      const ev = {};
      for (const p of active) ev[p.seat] = evaluateHand(this.config.variant, p.cards, board);
      return ev;
    });
    const evals = evalsB[0];
    for (const p of active) p.showCards = true;
    // Ordre d'abattage : dernier agresseur d'abord, sinon premier après le bouton
    const startSeat = h.lastAggressor !== null && this.seats[h.lastAggressor] && !this.seats[h.lastAggressor].folded
      ? h.lastAggressor : null;
    const showOrder = startSeat !== null
      ? [this.seats[startSeat], ...this.orderFrom(startSeat, p => p.inHand && !p.folded && p.seat !== startSeat)]
      : this.orderFrom(h.buttonSeat, p => p.inHand && !p.folded);
    for (const p of showOrder) {
      const d = boards.length === 2 ? `${evalsB[0][p.seat].description} / ${evalsB[1][p.seat].description}` : evals[p.seat].description;
      this.log(`${p.name} montre [${p.cards.join(' ')}] : ${d}`);
    }

    const pots = this.computePots(false);
    const resultPots = [];
    const winTotals = {};
    const winDesc = {};
    pots.forEach((pot, potIdx) => {
      const contenders = pot.eligible.map(s => this.seats[s]).filter(p => p && !p.folded);
      if (!contenders.length) return;
      const parts = boards.length === 2 ? [Math.ceil(pot.amount / 2), Math.floor(pot.amount / 2)] : [pot.amount];
      parts.forEach((amount, b) => {
        const ev = evalsB[b];
        let best = -1;
        for (const p of contenders) best = Math.max(best, ev[p.seat].score);
        const winners = contenders.filter(p => ev[p.seat].score === best);
        // Jeton impair : au premier gagnant à gauche du bouton
        const ordered = this.orderFrom(h.buttonSeat, p => winners.includes(p));
        const share = Math.floor(amount / winners.length);
        let rest = amount - share * winners.length;
        const potWinners = [];
        for (const w of ordered) {
          const amt = share + (rest > 0 ? 1 : 0);
          if (rest > 0) rest--;
          w.stack += amt;
          h.awarded = (h.awarded || 0) + amt;
          winTotals[w.seat] = (winTotals[w.seat] || 0) + amt;
          if (!winDesc[w.seat]) winDesc[w.seat] = ev[w.seat].description;
          potWinners.push({ seat: w.seat, id: w.id, amount: amt });
        }
        resultPots.push({ amount, winners: potWinners, description: ev[ordered[0].seat].description, board: b + 1, pot: potIdx });
        let label = potIdx === 0 ? 'le pot principal' : `le pot annexe n°${potIdx}`;
        if (boards.length === 2) label += ` (tableau ${b + 1})`;
        if (ordered.length > 1) {
          this.log(`${ordered.map(w => w.name).join(' et ')} se partagent ${label} (${amount})`);
        } else {
          this.log(`${ordered[0].name} remporte ${label} (${amount}) avec ${ev[ordered[0].seat].description}`);
        }
      });
    });
    for (const p of this.players()) p.bet = 0;

    const handInfo = ev => Object.fromEntries(active.map(p => [p.seat, {
      description: ev[p.seat].description,
      name: ev[p.seat].name,
      cards: ev[p.seat].cards,
      category: ev[p.seat].category,
    }]));
    h.toAct = null;
    h.phase = 'complete';
    h.results = {
      byFold: false,
      boards: boards.length,
      pots: resultPots,
      hands: handInfo(evalsB[0]),
      hands2: boards.length === 2 ? handInfo(evalsB[1]) : null,
      winners: Object.entries(winTotals).map(([seat, amount]) => {
        const p = this.seats[seat];
        return { seat: Number(seat), id: p.id, name: p.name, amount, description: winDesc[seat] };
      }),
    };
    this.finalize();
  }

  finalize() {
    const h = this.hand;
    h.endedAt = Date.now();
    for (const p of this.players()) {
      if (p.inHand && p.stack === 0) p.allIn = true;
    }
    this.emit('handEnd', h.results);
  }

  /** "Rabbit hunt" : les cartes qui seraient sorties si la main avait continué. */
  rabbitCards() {
    const h = this.hand;
    if (!h || h.phase !== 'complete' || h.board.length >= 5) return null;
    if (h.rabbit) return h.rabbit;
    const deck = h.deck.slice();
    const out = [];
    let n = h.board.length;
    while (n < 5) {
      deck.pop(); // carte brûlée
      const k = n === 0 ? 3 : 1;
      for (let i = 0; i < k; i++) out.push(deck.pop());
      n += k;
    }
    h.rabbit = out;
    this.log(`🐇 Rabbit hunt : [${out.join(' ')}]`);
    return out;
  }

  /** Un joueur choisit de montrer ses cartes après la main. */
  showCards(id) {
    const p = this.playerById(id);
    const h = this.hand;
    if (!p || !h || h.phase !== 'complete' || !p.inHand || !p.cards.length) return false;
    if (p.showCards) return false;
    p.showCards = true;
    this.log(`${p.name} montre [${p.cards.join(' ')}]`);
    return true;
  }
}

module.exports = { Table, STREETS, STREET_FR };
