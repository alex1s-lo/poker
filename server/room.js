'use strict';
/**
 * Une "salle" = une table de poker partagée entre amis.
 * Gère : membres (joueurs + spectateurs), sièges, minuteurs, bots, tournoi,
 * recaves, statistiques, chat, historique des mains, diffusion de l'état.
 */
const crypto = require('crypto');
const { Table } = require('./game/table');
const { evaluateHand, evaluatePartial } = require('./game/cards');
const { handEquities } = require('./game/equity');
const bot = require('./game/bot');

const AVATARS = ['🦊', '🐻', '🐼', '🐸', '🦁', '🐯', '🐨', '🐙', '🦉', '🐵', '🦄', '🐲', '🐧', '🦈', '🐺', '🐮', '🐷', '🐔', '🦖', '🐝'];
const COLORS = ['#e74c3c', '#3498db', '#2ecc71', '#f39c12', '#9b59b6', '#1abc9c', '#e67e22', '#ff6b9d', '#00bcd4', '#cddc39'];

const DEFAULT_SETTINGS = {
  name: 'Table entre potes',
  mode: 'cash',            // 'cash' | 'tournament'
  variant: 'holdem',       // 'holdem' | 'omaha'
  limit: 'nl',             // 'nl' | 'pl'
  maxSeats: 9,
  startingStack: 1000,
  smallBlind: 5,
  bigBlind: 10,
  ante: 0,
  turnTime: 30,            // secondes, 0 = illimité
  allowRebuy: true,        // partie libre : recave autorisée
  blindLevelMinutes: 10,   // tournoi
  lateRegLevels: 3,        // tournoi : inscription tardive jusqu'au niveau N
  runItTwice: true,        // proposer de courir deux fois en cas d'all-in
};

// Structure des blindes de tournoi : multiplicateurs de la petite blinde initiale
const LEVEL_MULT = [1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 60, 80, 100, 120, 150, 200, 250, 300, 400, 500];

function niceRound(x) {
  if (x < 10) return Math.round(x);
  const mag = Math.pow(10, Math.floor(Math.log10(x)) - 1);
  const steps = [10, 12, 15, 20, 25, 30, 40, 50, 60, 75, 80, 100];
  const n = x / mag;
  let best = steps[0];
  for (const s of steps) if (Math.abs(s - n) < Math.abs(best - n)) best = s;
  return Math.round(best * mag);
}

function clampInt(v, min, max, def) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}

function sanitizeSettings(input, base) {
  const s = Object.assign({}, base || DEFAULT_SETTINGS);
  if (!input || typeof input !== 'object') return s;
  if (typeof input.name === 'string' && input.name.trim()) s.name = input.name.trim().slice(0, 40);
  if (['cash', 'tournament'].includes(input.mode)) s.mode = input.mode;
  if (['holdem', 'omaha'].includes(input.variant)) s.variant = input.variant;
  if (['nl', 'pl'].includes(input.limit)) s.limit = input.limit;
  if (input.maxSeats !== undefined) s.maxSeats = clampInt(input.maxSeats, 2, 10, s.maxSeats);
  if (input.startingStack !== undefined) s.startingStack = clampInt(input.startingStack, 10, 10000000, s.startingStack);
  if (input.smallBlind !== undefined) s.smallBlind = clampInt(input.smallBlind, 1, 1000000, s.smallBlind);
  if (input.bigBlind !== undefined) s.bigBlind = clampInt(input.bigBlind, 2, 2000000, s.bigBlind);
  if (s.bigBlind < s.smallBlind) s.bigBlind = s.smallBlind * 2;
  if (input.ante !== undefined) s.ante = clampInt(input.ante, 0, 1000000, s.ante);
  if (input.turnTime !== undefined) s.turnTime = clampInt(input.turnTime, 0, 300, s.turnTime);
  if (s.turnTime > 0 && s.turnTime < 5) s.turnTime = 5;
  if (input.allowRebuy !== undefined) s.allowRebuy = !!input.allowRebuy;
  if (input.blindLevelMinutes !== undefined) s.blindLevelMinutes = clampInt(input.blindLevelMinutes, 1, 120, s.blindLevelMinutes);
  if (input.lateRegLevels !== undefined) s.lateRegLevels = clampInt(input.lateRegLevels, 0, 20, s.lateRegLevels);
  if (input.runItTwice !== undefined) s.runItTwice = !!input.runItTwice;
  return s;
}

function newId(bytes = 8) { return crypto.randomBytes(bytes).toString('hex'); }

class Room {
  constructor(io, id, settings, opts = {}) {
    this.io = io;
    this.id = id;
    this.channel = 'room:' + id;
    this.settings = sanitizeSettings(settings);
    this.createdAt = Date.now();
    this.lastActivity = Date.now();
    this.members = new Map();     // token -> member
    this.membersById = new Map(); // id -> member
    this.banned = new Set();
    this.hostId = null;
    this.status = 'waiting';      // waiting | running | finished
    this.paused = false;
    this.chat = [];
    this.history = [];
    this.stats = new Map();
    this.equities = null;
    this.timers = {};
    this.turn = null;             // { seat, deadline, total }
    this.tournament = null;
    this.handFinalized = true;
    this.speed = opts.speed || 1; // facteur de vitesse (tests)
    this.onChange = opts.onChange || (() => {});
    this.createTable();
  }

  // ------------------------------------------------------------ table

  createTable() {
    const s = this.settings;
    const old = this.table;
    this.table = new Table({
      maxSeats: s.maxSeats,
      smallBlind: s.smallBlind,
      bigBlind: s.bigBlind,
      ante: s.ante,
      variant: s.variant,
      limit: s.limit,
    });
    if (old) {
      for (const p of old.players()) {
        if (p.seat < s.maxSeats) this.table.sit(p.seat, this.playerInit(p));
      }
      this.table.buttonSeat = old.buttonSeat < s.maxSeats ? old.buttonSeat : -1;
      this.table.handNumber = old.handNumber;
    }
    const t = this.table;
    t.on('action', e => this.fx({ kind: 'action', seat: e.seat, type: e.type, amount: e.amount, total: e.total }));
    t.on('street', e => this.fx({ kind: 'street', street: e.street, cards: e.cards }));
    t.on('handStart', e => this.fx({ kind: 'deal', handId: e.id }));
  }

  playerInit(p) {
    return { id: p.id, name: p.name, stack: p.stack, isBot: p.isBot, sittingOut: p.sittingOut };
  }

  // ------------------------------------------------------------ membres

  memberPublic(m) {
    return { id: m.id, name: m.name, avatar: m.avatar, color: m.color, isBot: m.isBot, connected: m.connected };
  }

  join(socket, { token, name, avatar }) {
    if (this.banned.has(token)) return { ok: false, error: "Tu as été exclu de cette table." };
    let m = this.members.get(token);
    const cleanName = String(name || '').trim().slice(0, 20) || 'Joueur';
    if (!m) {
      const humans = [...this.members.values()].filter(x => !x.isBot);
      if (humans.length >= 40) return { ok: false, error: 'Table pleine (40 membres max).' };
      m = {
        id: newId(6),
        token,
        name: this.uniqueName(cleanName),
        avatar: AVATARS.includes(avatar) ? avatar : AVATARS[Math.floor(Math.random() * AVATARS.length)],
        color: COLORS[this.members.size % COLORS.length],
        isBot: false,
        sockets: new Set(),
        connected: false,
        buyIns: 0,
        savedStack: 0,
        timeouts: 0,
        timeBank: 60,
        joinedAt: Date.now(),
        everSeated: false,
      };
      this.members.set(token, m);
      this.membersById.set(m.id, m);
      if (!this.hostId) this.hostId = m.id;
      this.system(`${m.name} a rejoint la table`);
    } else {
      if (avatar && AVATARS.includes(avatar)) m.avatar = avatar;
      if (cleanName && cleanName !== m.name && !this.seatOf(m)) m.name = this.uniqueName(cleanName, m);
    }
    m.sockets.add(socket.id);
    const wasConnected = m.connected;
    m.connected = true;
    m.lastSeen = Date.now();
    if (!wasConnected && this.seatOf(m)) {
      this.system(`${m.name} est de retour`);
    }
    if (m.id === this.hostId && this.timers['host']) { clearTimeout(this.timers['host']); this.timers['host'] = null; }
    // hôte absent (ex. après un redémarrage) : le rôle sera transmis s'il ne revient pas
    const host = this.membersById.get(this.hostId);
    if ((!host || !host.connected || !this.members.has(host.token)) && !this.timers['host']) this.scheduleHostTransfer(host ? 45000 : 0);
    socket.join(this.channel);
    this.touch();
    this.broadcast();
    return { ok: true, member: m };
  }

  uniqueName(name, self) {
    const taken = new Set([...this.members.values()].filter(m => m !== self).map(m => m.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; i < 100; i++) {
      const n = `${name} ${i}`;
      if (!taken.has(n.toLowerCase())) return n;
    }
    return name + ' ' + newId(2);
  }

  disconnect(socket, m) {
    m.sockets.delete(socket.id);
    if (m.sockets.size > 0) return;
    m.connected = false;
    m.lastSeen = Date.now();
    const p = this.seatOf(m);
    if (p) this.system(`${m.name} s'est déconnecté`);
    // transfert de l'hôte si absent trop longtemps
    if (m.id === this.hostId) this.scheduleHostTransfer(45000);
    // Si c'est son tour, on raccourcit le délai
    if (p && this.turn && this.turn.seat === p.seat) {
      const left = this.turn.deadline - Date.now();
      if (left > 10000 || !this.turn.deadline) this.setTurnDeadline(10000);
    }
    this.broadcast();
  }

  /** Le joueur assis correspondant à ce membre (null s'il est en train de partir). */
  scheduleHostTransfer(delay) {
    clearTimeout(this.timers['host']);
    this.timers['host'] = setTimeout(() => {
      this.timers['host'] = null;
      const host = this.membersById.get(this.hostId);
      if (host && host.connected && this.members.has(host.token)) return;
      const next = [...this.members.values()].filter(x => !x.isBot && x.connected).sort((a, b) => a.joinedAt - b.joinedAt)[0];
      if (next) {
        this.hostId = next.id;
        this.system(`${next.name} est maintenant l'hôte de la table`);
        this.broadcast();
      }
    }, delay);
  }

  seatOf(m) {
    const p = this.table.playerById(m.id);
    return p && !p.leaving ? p : null;
  }

  isHost(m) { return m && m.id === this.hostId; }

  connectedHumans() { return [...this.members.values()].filter(m => !m.isBot && m.connected); }

  // ------------------------------------------------------------ sièges

  takeSeat(m, seat) {
    const t = this.table;
    const existing = this.table.playerById(m.id);
    if (existing && existing.leaving) return { ok: false, error: 'Attends la fin de la main pour te rasseoir.' };
    if (existing) return { ok: false, error: 'Tu es déjà assis.' };
    seat = Number(seat);
    if (!Number.isInteger(seat) || seat < 0 || seat >= t.seats.length) return { ok: false, error: 'Siège invalide.' };
    if (t.seats[seat]) return { ok: false, error: 'Siège déjà occupé.' };
    const s = this.settings;
    let stack;
    if (s.mode === 'tournament') {
      if (m.eliminated && this.status === 'running') return { ok: false, error: 'Tu as été éliminé de ce tournoi.' };
      if (this.status === 'running' && this.tournament && this.tournament.level > s.lateRegLevels) {
        return { ok: false, error: "L'inscription tardive est terminée." };
      }
      if (m.tournamentEntered && this.status === 'running') return { ok: false, error: 'Déjà inscrit.' };
      stack = s.startingStack;
      m.tournamentEntered = this.status === 'running';
      if (!m.buyIns) m.buyIns = 1;
    } else {
      if (m.savedStack > 0) {
        stack = m.savedStack;
        m.savedStack = 0;
      } else {
        stack = s.startingStack;
        m.buyIns++;
      }
    }
    t.sit(seat, { id: m.id, name: m.name, stack, isBot: m.isBot });
    m.everSeated = true;
    m.timeouts = 0;
    this.ensureStats(m);
    if (!m.isBot) this.system(`${m.name} s'assoit avec ${stack} jetons`);
    this.touch();
    this.maybeStartHand();
    this.broadcast();
    return { ok: true };
  }

  standUp(m) {
    const p = this.seatOf(m);
    if (!p) return { ok: false, error: "Tu n'es pas assis." };
    const inHand = this.table.hand && this.table.hand.phase !== 'complete' && p.inHand;
    this.table.stand(m.id);
    // Le tapis est conservé pour un retour éventuel (partie libre)
    if (this.settings.mode === 'cash') m.savedStack = inHand ? 0 : p.stack;
    if (inHand) m.pendingSave = true; // récupéré en fin de main
    if (!m.isBot) this.system(`${m.name} quitte son siège`);
    this.afterChange();
    return { ok: true };
  }

  setSitOut(m, value) {
    const p = this.seatOf(m);
    if (!p) return { ok: false };
    p.sittingOut = !!value;
    if (!value) m.timeouts = 0;
    this.maybeStartHand();
    this.broadcast();
    return { ok: true };
  }

  rebuy(m) {
    const p = this.seatOf(m);
    const s = this.settings;
    if (!p) return { ok: false, error: "Tu n'es pas assis." };
    if (s.mode !== 'cash' || !s.allowRebuy) return { ok: false, error: 'Recave non autorisée.' };
    if (p.stack > 0) return { ok: false, error: 'Tu as encore des jetons.' };
    if (this.table.hand && this.table.hand.phase !== 'complete' && p.inHand) return { ok: false, error: 'Attends la fin de la main.' };
    p.stack = s.startingStack;
    p.sittingOut = false;
    m.buyIns++;
    if (!m.isBot) this.system(`${m.name} se recave (${s.startingStack})`);
    this.maybeStartHand();
    this.broadcast();
    return { ok: true };
  }

  // ------------------------------------------------------------ bots

  addBot() {
    const t = this.table;
    const free = this.bestFreeSeat();
    if (free < 0) return { ok: false, error: 'Plus de place à la table.' };
    const used = new Set([...this.members.values()].map(m => m.name));
    const names = bot.BOT_NAMES.filter(n => !used.has(n));
    const name = names.length ? names[Math.floor(Math.random() * names.length)] : this.uniqueName('Bot');
    const token = 'bot:' + newId(8);
    const m = {
      id: newId(6), token, name, isBot: true,
      avatar: '🤖', color: '#7f8c8d',
      personality: bot.pickPersonality(),
      sockets: new Set(), connected: true,
      buyIns: 0, savedStack: 0, timeouts: 0, timeBank: 0,
      joinedAt: Date.now(), everSeated: false,
    };
    this.members.set(token, m);
    this.membersById.set(m.id, m);
    this.system(`🤖 ${name} (${bot.PERSONALITIES[m.personality].label}) rejoint la partie`);
    return this.takeSeat(m, free);
  }

  /** Siège libre le plus éloigné des joueurs déjà assis (pour bien répartir la table). */
  bestFreeSeat() {
    const t = this.table;
    const n = t.seats.length;
    const occupied = t.seats.map((p, i) => (p ? i : -1)).filter(i => i >= 0);
    let best = -1, bestScore = -1;
    for (let i = 0; i < n; i++) {
      if (t.seats[i]) continue;
      if (!occupied.length) return i;
      const d = Math.min(...occupied.map(o => Math.min((i - o + n) % n, (o - i + n) % n)));
      const sum = occupied.reduce((acc, o) => acc + Math.min((i - o + n) % n, (o - i + n) % n), 0);
      const score = d * 100 + sum;
      if (score > bestScore) { bestScore = score; best = i; }
    }
    return best;
  }

  removeMember(m) {
    const p = this.seatOf(m);
    if (p) this.standUp(m);
    if (m.isBot) {
      this.members.delete(m.token);
      // conservé dans membersById pour l'historique des statistiques
    }
  }

  // ------------------------------------------------------------ partie

  start(m) {
    if (!this.isHost(m)) return { ok: false, error: "Seul l'hôte peut lancer la partie." };
    if (this.status === 'running') return { ok: false, error: 'La partie est déjà lancée.' };
    if (this.table.eligiblePlayers().length < 2) return { ok: false, error: 'Il faut au moins 2 joueurs assis.' };
    if (this.settings.mode === 'tournament') this.startTournament();
    this.status = 'running';
    this.paused = false;
    this.system(this.settings.mode === 'tournament' ? '🏆 Le tournoi commence ! Bonne chance à tous.' : '🃏 La partie commence !');
    this.maybeStartHand();
    this.broadcast();
    return { ok: true };
  }

  setPaused(m, value) {
    if (!this.isHost(m)) return { ok: false, error: "Réservé à l'hôte." };
    if (this.status !== 'running') return { ok: false };
    this.paused = !!value;
    if (this.tournament) {
      const tr = this.tournament;
      if (this.paused) { tr.remaining = Math.max(0, tr.levelEndsAt - Date.now()); tr.levelEndsAt = null; }
      else { tr.levelEndsAt = Date.now() + tr.remaining; }
    }
    if (this.paused) {
      this.clearTimer('turn');
      if (this.turn) this.turn.pausedLeft = this.turn.deadline ? this.turn.deadline - Date.now() : null;
      this.system('⏸ Partie en pause');
    } else {
      this.system('▶ Reprise de la partie');
      if (this.turn) {
        const left = this.turn.pausedLeft || this.turn.total;
        this.turn.pausedLeft = null;
        if (left) this.setTurnDeadline(Math.max(5000, left));
      }
      this.maybeStartHand();
    }
    this.afterChange();
    return { ok: true };
  }

  startTournament() {
    const s = this.settings;
    // tous les joueurs assis repartent avec le tapis de départ
    for (const p of this.table.players()) {
      p.stack = s.startingStack;
      p.sittingOut = false;
      const m = this.membersById.get(p.id);
      if (m) { m.buyIns = 1; m.eliminated = false; m.place = null; m.tournamentEntered = true; }
    }
    this.tournament = {
      level: 1,
      levelEndsAt: Date.now() + s.blindLevelMinutes * 60000 / this.speed,
      remaining: 0,
      eliminations: [],
      entrants: this.table.players().length,
      startedAt: Date.now(),
    };
    this.applyLevel();
  }

  levelBlinds(level) {
    const s = this.settings;
    const mult = LEVEL_MULT[Math.min(level - 1, LEVEL_MULT.length - 1)] * Math.pow(2, Math.max(0, level - LEVEL_MULT.length));
    const sb = level === 1 ? s.smallBlind : niceRound(s.smallBlind * mult);
    const bb = level === 1 ? s.bigBlind : niceRound(sb * (s.bigBlind / s.smallBlind));
    const ante = s.ante ? (level === 1 ? s.ante : niceRound(s.ante * mult)) : 0;
    return { sb, bb, ante };
  }

  applyLevel() {
    const { sb, bb, ante } = this.levelBlinds(this.tournament.level);
    Object.assign(this.table.config, { smallBlind: sb, bigBlind: bb, ante });
  }

  checkLevelUp() {
    const tr = this.tournament;
    if (!tr || this.paused || !tr.levelEndsAt) return;
    if (Date.now() >= tr.levelEndsAt) {
      tr.level++;
      tr.levelEndsAt = Date.now() + this.settings.blindLevelMinutes * 60000 / this.speed;
      this.applyLevel();
      const c = this.table.config;
      this.system(`⬆ Niveau ${tr.level} : blindes ${c.smallBlind}/${c.bigBlind}${c.ante ? ' ante ' + c.ante : ''}`);
      this.fx({ kind: 'level', level: tr.level });
    }
  }

  maybeStartHand() {
    const t = this.table;
    if (this.status !== 'running' || this.paused) return;
    if (t.hand && t.hand.phase !== 'complete') return;
    if (!this.handFinalized) return;
    if (this.timers['next']) return;
    if (!t.canStartHand()) return;
    this.timers['next'] = setTimeout(() => {
      this.timers['next'] = null;
      this.startHandNow();
    }, 600 / this.speed);
  }

  startHandNow() {
    const t = this.table;
    if (this.status !== 'running' || this.paused) return;
    if (t.hand && t.hand.phase !== 'complete') return;
    if (this.tournament) this.checkLevelUp();
    else Object.assign(t.config, { smallBlind: this.settings.smallBlind, bigBlind: this.settings.bigBlind, ante: this.settings.ante });
    Object.assign(t.config, {
      variant: this.settings.variant,
      limit: this.settings.limit,
      dealSittingOut: this.settings.mode === 'tournament',
      runItTwice: this.settings.runItTwice !== false,
    });
    if (!t.canStartHand()) { this.broadcast(); return; }
    this.equities = null;
    this.handFinalized = false;
    t.startHand();
    for (const p of t.players()) {
      if (!p.inHand) continue;
      const m = this.membersById.get(p.id);
      if (m && !m.isBot) m.timeBank = Math.min(60, m.timeBank + 2);
    }
    this.afterChange();
  }

  // ------------------------------------------------------------ actions

  action(m, type, amount) {
    const p = this.seatOf(m);
    if (!p) return { ok: false, error: "Tu n'es pas assis." };
    const h = this.table.hand;
    if (!h || h.phase !== 'betting' || h.toAct !== p.seat) return { ok: false, error: "Ce n'est pas ton tour." };
    const res = this.table.act(m.id, type, amount);
    if (res.ok) {
      m.timeouts = 0;
      if (p.sittingOut) p.sittingOut = false;
      this.touch();
      this.afterChange();
    }
    return res;
  }

  useTimeBank(m) {
    const p = this.seatOf(m);
    if (!p || !this.turn || this.turn.seat !== p.seat || !this.turn.deadline) return { ok: false };
    if (m.timeBank < 5) return { ok: false, error: 'Plus de temps disponible.' };
    const add = Math.min(30, m.timeBank);
    m.timeBank -= add;
    const left = Math.max(0, this.turn.deadline - Date.now());
    this.turn.total = left + add * 1000;
    this.setTurnDeadline(left + add * 1000, true);
    this.system(`⏳ ${m.name} prend ${add} s de réflexion`);
    this.broadcast();
    return { ok: true };
  }

  showCards(m) {
    if (this.table.showCards(m.id)) {
      this.fx({ kind: 'show', seat: this.table.playerById(m.id).seat });
      // mise à jour de l'historique de la dernière main
      const last = this.history[this.history.length - 1];
      const h = this.table.hand;
      if (last && h && last.id === h.id) last.log = h.log.slice();
      this.broadcast();
      return { ok: true };
    }
    return { ok: false };
  }

  ritVote(m, yes) {
    const p = this.table.playerById(m.id);
    if (!p) return { ok: false };
    if (!this.table.ritVote(m.id, yes)) return { ok: false, error: 'Vote impossible.' };
    if (!yes) this.system(`${m.name} préfère un seul tableau`);
    this.afterChange();
    return { ok: true };
  }

  rabbit(m) {
    const h = this.table.hand;
    if (!h || h.phase !== 'complete' || h.rabbit) return { ok: false };
    const cards = this.table.rabbitCards();
    if (!cards) return { ok: false };
    this.system(`🐇 ${m.name} veut voir la suite…`);
    const last = this.history[this.history.length - 1];
    if (last && last.id === h.id) last.log = h.log.slice();
    this.fx({ kind: 'rabbit' });
    this.broadcast();
    return { ok: true };
  }

  // ------------------------------------------------------------ minuteurs & flux

  clearTimer(name) {
    if (this.timers[name]) { clearTimeout(this.timers[name]); this.timers[name] = null; }
  }

  setTurnDeadline(ms, keepTotal) {
    if (!this.turn) return;
    this.clearTimer('turn');
    this.turn.deadline = Date.now() + ms;
    if (!keepTotal) this.turn.total = Math.max(this.turn.total || 0, ms);
    const handId = this.table.hand.id;
    const seat = this.turn.seat;
    this.timers['turn'] = setTimeout(() => this.onTurnTimeout(handId, seat), ms);
  }

  onTurnTimeout(handId, seat) {
    this.timers['turn'] = null;
    const h = this.table.hand;
    if (!h || h.id !== handId || h.phase !== 'betting' || h.toAct !== seat || this.paused) return;
    const p = this.table.seats[seat];
    if (!p) return;
    const m = this.membersById.get(p.id);
    const la = this.table.legalActions(seat);
    this.table.act(p.id, la.canCheck ? 'check' : 'fold');
    if (m) {
      m.timeouts++;
      if (m.timeouts >= 2 && !p.sittingOut) {
        p.sittingOut = true;
        this.system(`${m.name} est absent (passe son tour)`);
      }
    }
    this.afterChange();
  }

  /** Appelé après chaque modification de l'état de la main. */
  afterChange() {
    const t = this.table;
    const h = t.hand;
    if (!h) { this.broadcast(); return; }

    if (h.phase === 'betting') {
      const seat = h.toAct;
      if (!this.turn || this.turn.seat !== seat || this.turn.handId !== h.id || this.turn.street !== h.street || this.turn.actCount !== h.log.length) {
        this.clearTimer('turn');
        this.clearTimer('bot');
        this.turn = { seat, handId: h.id, street: h.street, actCount: h.log.length, deadline: null, total: 0 };
        const p = t.seats[seat];
        const m = p && this.membersById.get(p.id);
        const tt = this.settings.turnTime;
        if (m && m.isBot) {
          const delay = (700 + Math.random() * 1600) / this.speed;
          this.timers['bot'] = setTimeout(() => this.botAct(h.id, seat), delay);
        } else if (p && (p.sittingOut || (m && !m.connected))) {
          // joueur absent : action rapide
          this.turn.total = 3000 / this.speed;
          if (!this.paused) this.setTurnDeadline((m && !m.connected ? 8000 : 2500) / this.speed);
        } else if (tt > 0) {
          this.turn.total = tt * 1000;
          if (!this.paused) this.setTurnDeadline(tt * 1000 / this.speed);
        }
        this.fx({ kind: 'turn', seat });
      }
    } else {
      this.turn = null;
      this.clearTimer('turn');
      this.clearTimer('bot');
    }

    if (h.phase === 'rit') {
      if (!this.equities) this.computeEquities();
      if (!this.timers['rit']) {
        const handId = h.id;
        h.ritDeadline = Date.now() + 12000 / this.speed;
        this.timers['rit'] = setTimeout(() => {
          this.timers['rit'] = null;
          const hh = this.table.hand;
          if (!hh || hh.id !== handId || hh.phase !== 'rit') return;
          this.table.ritResolve(false);
          this.afterChange();
        }, 12000 / this.speed);
        // Les bots et les joueurs absents votent tout seuls
        for (const p of this.table.activePlayers()) {
          const m = this.membersById.get(p.id);
          if (!m || m.isBot || !m.connected || p.sittingOut) {
            const bot = m && m.isBot;
            setTimeout(() => {
              const hh = this.table.hand;
              if (!hh || hh.id !== handId || hh.phase !== 'rit') return;
              this.table.ritVote(p.id, bot ? Math.random() < 0.6 : false);
              this.afterChange();
            }, (bot ? 900 + Math.random() * 1500 : 300) / this.speed);
          }
        }
      }
    } else if (this.timers['rit']) {
      this.clearTimer('rit');
    }

    if (h.phase === 'street' || h.phase === 'showdown') {
      if (!this.timers['step']) {
        const delay = (h.runout ? 1700 : (h.phase === 'showdown' ? 700 : 650)) / this.speed;
        if (h.runout && !this.equities) this.computeEquities();
        const handId = h.id;
        this.timers['step'] = setTimeout(() => {
          this.timers['step'] = null;
          const hh = this.table.hand;
          if (!hh || hh.id !== handId) return;
          this.table.step();
          if (hh.runout && hh.phase !== 'complete') this.computeEquities();
          this.afterChange();
        }, delay);
      }
    } else if (h.phase === 'complete' && !this.handFinalized) {
      this.onHandComplete();
    }
    this.broadcast();
  }

  computeEquities() {
    const h = this.table.hand;
    if (!h) return;
    const active = this.table.activePlayers();
    if (active.length < 2) { this.equities = null; return; }
    try {
      const board = h.runTwice && h.board.length === 5 ? (h.board2 || h.board.slice(0, h.ritBase)) : h.board;
      const eq = handEquities(active.map(p => p.cards), board, { variant: this.settings.variant });
      this.equities = {};
      active.forEach((p, i) => { this.equities[p.seat] = Math.round(eq[i] * 1000) / 10; });
    } catch (e) {
      this.equities = null;
    }
  }

  botAct(handId, seat) {
    this.timers['bot'] = null;
    const h = this.table.hand;
    if (!h || h.id !== handId || h.phase !== 'betting' || h.toAct !== seat) return;
    const p = this.table.seats[seat];
    const m = p && this.membersById.get(p.id);
    let d = null;
    try { d = bot.decide(this.table, seat, m && m.personality); } catch (e) { console.error('bot', e); }
    if (!d) d = { type: this.table.legalActions(seat).canCheck ? 'check' : 'fold' };
    const res = this.table.act(p.id, d.type, d.amount);
    if (!res.ok) this.table.act(p.id, this.table.legalActions(seat).canCheck ? 'check' : 'fold');
    // petite réaction de temps en temps
    if (Math.random() < 0.04) {
      const emojis = ['😎', '🤔', '😏', '🙄', '😬'];
      this.fx({ kind: 'react', seat, emoji: emojis[Math.floor(Math.random() * emojis.length)] });
    }
    this.afterChange();
  }

  onHandComplete() {
    const t = this.table;
    const h = t.hand;
    this.handFinalized = true;
    this.equities = null;
    const r = h.results;

    // Statistiques
    for (const p of t.players()) {
      if (!p.inHand) continue;
      const m = this.membersById.get(p.id);
      if (!m) continue;
      const st = this.ensureStats(m);
      st.hands++;
      const hs = h.stats[p.id];
      if (hs && hs.vpip) st.vpip++;
      if (hs && hs.pfr) st.pfr++;
      if (!r.byFold && !p.folded) st.showdowns++;
    }
    for (const w of r.winners) {
      const m = this.membersById.get(w.id);
      if (!m) continue;
      const st = this.ensureStats(m);
      st.won++;
      if (!r.byFold) st.showdownsWon++;
      const potTotal = r.pots.reduce((s, x) => s + x.amount, 0);
      if (potTotal > st.biggestPot) { st.biggestPot = potTotal; st.biggestHand = w.description || null; }
      if (!r.byFold && w.description) {
        const cat = r.hands[w.seat] ? r.hands[w.seat].category : -1;
        if (cat > (st.bestCategory ?? -1)) { st.bestCategory = cat; st.bestHand = w.description; }
      }
    }

    // Historique
    this.history.push({
      id: h.id,
      at: Date.now(),
      holes: Object.fromEntries(t.players().filter(p => p.inHand).map(p => [p.id, p.cards.slice()])),
      log: h.log.slice(),
      snaps: h.snaps ? h.snaps.slice() : undefined,
      players: t.players().filter(p => p.inHand).map(p => {
        const mm = this.membersById.get(p.id);
        return { seat: p.seat, id: p.id, name: p.name, avatar: mm ? mm.avatar : (p.avatar || '🤖') };
      }),
      button: h.buttonSeat,
      maxSeats: t.seats.length,
      board: h.board.slice(),
      winners: r.winners.map(w => ({ name: w.name, amount: w.amount, description: w.description })),
      pot: r.pots.reduce((s, x) => s + x.amount, 0),
    });
    if (this.history.length > 60) this.history.shift();

    this.botBanter(r);

    // Annonce
    this.fx({
      kind: 'win',
      byFold: r.byFold,
      winners: r.winners.map(w => ({ seat: w.seat, amount: w.amount, description: w.description })),
      pots: r.pots.map(pt => ({ amount: pt.amount, winners: pt.winners.map(x => ({ seat: x.seat, amount: x.amount })) })),
    });

    // Joueurs partis en cours de main
    for (const p of t.players()) {
      const m = this.membersById.get(p.id);
      if (p.leaving && m) {
        if (this.settings.mode === 'cash' && m.pendingSave) m.savedStack = p.stack;
        m.pendingSave = false;
        if (this.settings.mode === 'tournament' && p.stack > 0 && this.tournament) {
          // quitter un tournoi = abandon
          m.eliminated = true;
        }
        t.seats[p.seat] = null;
      }
    }

    const multiPots = r.pots.length;
    let delay = r.byFold ? 2600 : 5200 + (multiPots - 1) * 1200;
    if (h.runout) delay += 800;
    delay /= this.speed;
    this.clearTimer('next');
    this.timers['next'] = setTimeout(() => {
      this.timers['next'] = null;
      this.betweenHands();
    }, delay);
  }

  betweenHands() {
    const t = this.table;
    const s = this.settings;
    // Joueurs à sec
    const busted = t.players().filter(p => p.stack === 0);
    if (s.mode === 'tournament' && this.tournament && this.status === 'running') {
      // éliminés dans la même main : le plus gros tapis de départ est mieux classé
      const remaining = t.players().filter(p => p.stack > 0).length;
      let place = remaining + busted.length;
      const order = busted.slice().sort((a, b) => (a.totalBet || 0) - (b.totalBet || 0));
      for (const p of order) {
        const m = this.membersById.get(p.id);
        if (m) {
          m.eliminated = true;
          m.place = place;
          this.tournament.eliminations.push({ id: m.id, name: m.name, place });
          this.system(`💀 ${m.name} est éliminé(e) — ${place}${place === 1 ? 'er' : 'e'}`);
          this.fx({ kind: 'bust', name: m.name, place });
        }
        t.seats[p.seat] = null;
        place--;
      }
      const alive = t.players().filter(p => p.stack > 0);
      if (alive.length === 1 && this.tournament.entrants > 1) {
        const w = alive[0];
        const m = this.membersById.get(w.id);
        if (m) {
          m.place = 1;
          this.tournament.eliminations.push({ id: m.id, name: m.name, place: 1 });
        }
        this.tournament.winner = { id: w.id, name: w.name };
        this.status = 'finished';
        this.system(`🏆 ${w.name} remporte le tournoi !`);
        this.fx({ kind: 'tournamentEnd', winner: w.name });
        this.broadcast();
        return;
      }
    } else {
      for (const p of busted) {
        const m = this.membersById.get(p.id);
        if (m && m.isBot && s.allowRebuy) {
          p.stack = s.startingStack;
          m.buyIns++;
        } else if (m && m.isBot) {
          t.seats[p.seat] = null;
          this.members.delete(m.token);
        } else if (!p.sittingOut) {
          p.sittingOut = true;
        }
      }
    }
    // Joueurs déconnectés depuis longtemps : mis en absence
    for (const p of t.players()) {
      const m = this.membersById.get(p.id);
      if (m && !m.isBot && !m.connected && Date.now() - (m.lastSeen || 0) > 60000) p.sittingOut = true;
    }
    if (!t.canStartHand() || this.paused) {
      // personne pour jouer : on nettoie la table (la dernière main reste dans l'historique)
      if (t.hand && t.hand.phase === 'complete') t.hand = null;
    }
    this.maybeStartHand();
    this.broadcast();
  }

  /** Les bots commentent parfois les grosses mains. */
  botBanter(r) {
    if (Math.random() > 0.35) return;
    const potTotal = r.pots.reduce((x, pt) => x + pt.amount, 0);
    const bb = this.table.hand ? this.table.hand.bigBlind : 10;
    if (potTotal < bb * 15) return;
    const say = (m, lines) => {
      const text = lines[Math.floor(Math.random() * lines.length)];
      setTimeout(() => {
        if (!this.members.has(m.token)) return;
        const p = this.seatOf(m);
        this.pushChat({ id: newId(4), from: { id: m.id, name: m.name, avatar: m.avatar, color: m.color }, seat: p ? p.seat : null, text, ts: Date.now() });
      }, (1200 + Math.random() * 1500) / this.speed);
    };
    const winnerIds = new Set(r.winners.map(w => w.id));
    const loserBots = this.table.players().filter(p => p.inHand && !winnerIds.has(p.id) && !p.folded && p.isBot);
    const winBots = r.winners.map(w => this.membersById.get(w.id)).filter(m => m && m.isBot);
    if (winBots.length && Math.random() < 0.6) {
      say(winBots[0], r.byFold
        ? ['Merci pour les jetons 😎', 'Trop facile.', 'Je prends, merci !', 'On ne me bluffe pas, moi.']
        : ['Les maths ne mentent jamais 🤖', 'Calculé.', 'Bien essayé !', 'Bip boup, je gagne.', 'Joli pot, merci la compagnie !']);
    } else if (loserBots.length) {
      const m = this.membersById.get(loserBots[0].id);
      if (m) say(m, ['Pfff… la river 😤', 'Bad beat !', 'Je me suis fait avoir.', 'Erreur 404 : chance introuvable', 'Je reviendrai…', 'Bien joué 👏']);
    }
  }

  // ------------------------------------------------------------ hôte

  updateSettings(m, input) {
    if (!this.isHost(m)) return { ok: false, error: "Réservé à l'hôte." };
    const before = this.settings;
    const next = sanitizeSettings(input, before);
    const handRunning = this.table.hand && this.table.hand.phase !== 'complete';
    if (next.mode !== before.mode && this.status === 'running') {
      return { ok: false, error: 'Impossible de changer de mode pendant la partie.' };
    }
    if (next.maxSeats !== before.maxSeats) {
      if (handRunning) return { ok: false, error: 'Attends la fin de la main pour changer le nombre de places.' };
      const beyond = this.table.players().some(p => p.seat >= next.maxSeats);
      if (beyond) return { ok: false, error: 'Des joueurs sont assis sur les places à supprimer.' };
    }
    this.settings = next;
    if (next.maxSeats !== before.maxSeats) this.createTable();
    if (!this.tournament || this.status !== 'running') {
      if (!handRunning) Object.assign(this.table.config, { smallBlind: next.smallBlind, bigBlind: next.bigBlind, ante: next.ante });
    }
    const changes = [];
    if (next.smallBlind !== before.smallBlind || next.bigBlind !== before.bigBlind) changes.push(`blindes ${next.smallBlind}/${next.bigBlind}`);
    if (next.ante !== before.ante) changes.push(`ante ${next.ante}`);
    if (next.variant !== before.variant || next.limit !== before.limit) changes.push(next.variant === 'omaha' ? 'Omaha' + (next.limit === 'pl' ? ' pot-limit' : '') : "Texas Hold'em" + (next.limit === 'pl' ? ' pot-limit' : ' no-limit'));
    if (next.turnTime !== before.turnTime) changes.push(next.turnTime ? `temps de jeu ${next.turnTime} s` : 'temps de jeu illimité');
    if (next.startingStack !== before.startingStack) changes.push(`tapis de départ ${next.startingStack}`);
    if (changes.length) this.system(`⚙ Réglages : ${changes.join(', ')}${handRunning ? ' (dès la prochaine main)' : ''}`);
    this.broadcast();
    return { ok: true };
  }

  kick(m, targetId) {
    if (!this.isHost(m)) return { ok: false, error: "Réservé à l'hôte." };
    const target = this.membersById.get(targetId);
    if (!target || target === m) return { ok: false };
    if (target.isBot) { this.removeMember(target); this.system(`🤖 ${target.name} quitte la table`); this.broadcast(); return { ok: true }; }
    this.removeMember(target);
    this.banned.add(target.token);
    this.members.delete(target.token);
    for (const sid of target.sockets) {
      const sock = this.io.sockets.sockets.get(sid);
      if (sock) { sock.emit('kicked'); sock.leave(this.channel); sock.data.roomId = null; }
    }
    this.system(`${target.name} a été exclu de la table`);
    this.broadcast();
    return { ok: true };
  }

  transferHost(m, targetId) {
    if (!this.isHost(m)) return { ok: false, error: "Réservé à l'hôte." };
    const target = this.membersById.get(targetId);
    if (!target || target.isBot || !this.members.has(target.token)) return { ok: false };
    this.hostId = target.id;
    this.system(`${target.name} est maintenant l'hôte de la table`);
    this.broadcast();
    return { ok: true };
  }

  adjustStack(m, targetId, amount) {
    if (!this.isHost(m)) return { ok: false, error: "Réservé à l'hôte." };
    const target = this.membersById.get(targetId);
    const p = target && this.seatOf(target);
    if (!p) return { ok: false, error: "Ce joueur n'est pas assis." };
    if (this.table.hand && this.table.hand.phase !== 'complete' && p.inHand) return { ok: false, error: 'Attends la fin de la main.' };
    const v = clampInt(amount, 0, 100000000, p.stack);
    const diff = v - p.stack;
    p.stack = v;
    if (this.settings.mode === 'cash') {
      // considéré comme une recave / un retrait pour le calcul des gains
      target.adjust = (target.adjust || 0) + diff;
    }
    this.system(`⚙ L'hôte ajuste le tapis de ${target.name} à ${v}`);
    this.maybeStartHand();
    this.broadcast();
    return { ok: true };
  }

  resetGame(m) {
    if (!this.isHost(m)) return { ok: false, error: "Réservé à l'hôte." };
    if (this.table.hand && this.table.hand.phase !== 'complete') return { ok: false, error: 'Attends la fin de la main.' };
    this.clearTimer('next');
    this.status = 'waiting';
    this.paused = false;
    this.tournament = null;
    this.stats = new Map();
    this.history = [];
    // On réinstalle les joueurs éliminés encore présents
    for (const mem of this.members.values()) {
      mem.buyIns = 0; mem.savedStack = 0; mem.adjust = 0; mem.eliminated = false; mem.place = null; mem.tournamentEntered = false;
    }
    for (const p of this.table.players()) {
      p.stack = this.settings.startingStack;
      p.sittingOut = false;
      const mem = this.membersById.get(p.id);
      if (mem) { mem.buyIns = 1; this.ensureStats(mem); }
    }
    for (const mem of this.members.values()) {
      if (!mem.isBot && mem.connected && mem.everSeated && !this.seatOf(mem)) {
        const free = this.bestFreeSeat();
        if (free >= 0) this.takeSeat(mem, free);
      }
    }
    for (const mem of this.members.values()) {
      if (this.seatOf(mem)) mem.buyIns = 1;
    }
    this.table.hand = null;
    Object.assign(this.table.config, { smallBlind: this.settings.smallBlind, bigBlind: this.settings.bigBlind, ante: this.settings.ante });
    this.system('🔄 Nouvelle partie ! Tapis remis à zéro.');
    this.broadcast();
    return { ok: true };
  }

  // ------------------------------------------------------------ chat

  system(text) {
    const msg = { id: newId(4), system: true, text, ts: Date.now() };
    this.pushChat(msg);
  }

  pushChat(msg) {
    this.chat.push(msg);
    if (this.chat.length > 100) this.chat.shift();
    this.io.to(this.channel).emit('chat', msg);
  }

  say(m, text) {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    if (!text) return { ok: false };
    const now = Date.now();
    if (m.lastChat && now - m.lastChat < 400) return { ok: false, error: 'Doucement !' };
    m.lastChat = now;
    const p = this.seatOf(m);
    this.pushChat({ id: newId(4), from: { id: m.id, name: m.name, avatar: m.avatar, color: m.color }, seat: p ? p.seat : null, text, ts: now });
    this.touch();
    return { ok: true };
  }

  react(m, emoji) {
    const allowed = ['👍', '😂', '😮', '😡', '😭', '🔥', '🤡', '👏', '🙏', '💩', '🎉', '🤑', '😎', '🤔', '🍀', '🐟'];
    if (!allowed.includes(emoji)) return { ok: false };
    const now = Date.now();
    if (m.lastReact && now - m.lastReact < 800) return { ok: false };
    m.lastReact = now;
    const p = this.seatOf(m);
    this.fx({ kind: 'react', seat: p ? p.seat : null, memberId: m.id, name: m.name, emoji });
    return { ok: true };
  }

  // ------------------------------------------------------------ stats

  ensureStats(m) {
    let st = this.stats.get(m.id);
    if (!st) {
      st = { hands: 0, won: 0, vpip: 0, pfr: 0, showdowns: 0, showdownsWon: 0, biggestPot: 0, biggestHand: null, bestHand: null, bestCategory: -1 };
      this.stats.set(m.id, st);
    }
    return st;
  }

  leaderboard() {
    const s = this.settings;
    const rows = [];
    for (const [id, st] of this.stats) {
      const m = this.membersById.get(id);
      if (!m) continue;
      const p = this.table.playerById(id);
      const stack = p ? p.stack + (this.table.hand && this.table.hand.phase !== 'complete' ? p.totalBet : 0) : (m.savedStack || 0);
      const invested = (m.buyIns || 0) * s.startingStack + (m.adjust || 0);
      rows.push({
        id, name: m.name, avatar: m.avatar, color: m.color, isBot: m.isBot,
        seated: !!p,
        stack,
        buyIns: m.buyIns || 0,
        net: s.mode === 'cash' ? stack - invested : null,
        place: m.place || null,
        eliminated: !!m.eliminated,
        ...st,
      });
    }
    if (s.mode === 'cash') rows.sort((a, b) => b.net - a.net);
    else rows.sort((a, b) => (a.place && b.place) ? a.place - b.place : (a.place ? 1 : b.place ? -1 : b.stack - a.stack));
    return rows;
  }

  // ------------------------------------------------------------ diffusion

  fx(e) {
    this.io.to(this.channel).emit('fx', e);
  }

  touch() {
    this.lastActivity = Date.now();
  }

  broadcast() {
    if (this.broadcastPending) return;
    this.broadcastPending = true;
    setImmediate(() => {
      this.broadcastPending = false;
      for (const m of this.members.values()) {
        if (m.isBot || !m.sockets.size) continue;
        const state = this.stateFor(m);
        for (const sid of m.sockets) {
          const sock = this.io.sockets.sockets.get(sid);
          if (sock) sock.emit('state', state);
        }
      }
      this.onChange(this);
    });
  }

  stateFor(m) {
    const t = this.table;
    const h = t.hand;
    const me = this.seatOf(m);
    const complete = !h || h.phase === 'complete';
    const seats = t.seats.map(p => {
      if (!p) return null;
      const mem = this.membersById.get(p.id) || {};
      const visible = h && p.inHand && p.cards.length && (p.id === m.id || p.showCards);
      return {
        seat: p.seat,
        id: p.id,
        name: p.name,
        avatar: mem.avatar,
        color: mem.color,
        isBot: !!p.isBot,
        connected: mem.isBot ? true : !!mem.connected,
        stack: p.stack,
        bet: p.bet,
        inHand: !!(h && p.inHand),
        folded: !!p.folded,
        allIn: !!(h && p.inHand && p.allIn && !complete),
        sittingOut: !!p.sittingOut,
        leaving: !!p.leaving,
        lastAction: h && !complete ? p.lastAction : null,
        cards: visible ? p.cards : null,
        cardCount: h && p.inHand && !p.folded && !visible ? p.cards.length : 0,
        shown: !!p.showCards && p.id !== m.id,
        isHost: p.id === this.hostId,
        busted: p.stack === 0 && complete,
      };
    });

    let tableState = {
      maxSeats: t.seats.length,
      seats,
      handNumber: t.handNumber,
      buttonSeat: h ? h.buttonSeat : t.buttonSeat,
      sbSeat: h ? h.sbSeat : null,
      bbSeat: h ? h.bbSeat : null,
      board: h ? h.board : [],
      street: h ? h.street : null,
      phase: h ? h.phase : null,
      handId: h ? h.id : null,
      toAct: h && h.phase === 'betting' ? h.toAct : null,
      pots: h && !complete ? t.computePots(true) : [],
      potTotal: h && !complete ? t.potTotal() : 0,
      currentBet: h ? h.currentBet : 0,
      blinds: { sb: t.config.smallBlind, bb: t.config.bigBlind, ante: t.config.ante },
      handBlinds: h ? { sb: h.smallBlind, bb: h.bigBlind, ante: h.ante } : null,
      equities: this.equities,
      runout: !!(h && h.runout && !complete),
      rabbit: h && complete && h.rabbit ? h.rabbit : null,
      board2: h && h.board2 ? h.board2 : (h && h.runTwice ? h.board.slice(0, h.ritBase) : null),
      runTwice: !!(h && h.runTwice),
      rit: h && h.phase === 'rit' ? {
        votes: Object.fromEntries(Object.entries(h.ritVotes).map(([id, v]) => [t.playerById(id) ? t.playerById(id).seat : -1, v])),
        remaining: h.ritDeadline ? Math.max(0, h.ritDeadline - Date.now()) * this.speed : null,
      } : null,
      canRabbit: !!(h && complete && h.results && !h.rabbit && h.board.length < 5),
      results: null,
      log: h ? h.log.slice(-40) : [],
    };
    if (h && complete && h.results) {
      const r = h.results;
      tableState.results = {
        byFold: r.byFold,
        winners: r.winners,
        pots: r.pots,
        hands: r.hands || {},
        hands2: r.hands2 || null,
        boards: r.boards || 1,
      };
    }
    if (this.turn && h && h.phase === 'betting') {
      tableState.turn = {
        seat: this.turn.seat,
        remaining: this.turn.deadline ? Math.max(0, this.turn.deadline - Date.now()) * this.speed : null,
        total: this.turn.total || null,
        paused: this.paused,
      };
    }

    let legal = null;
    let myHand = null;
    if (me && h) {
      if (h.phase === 'betting' && h.toAct === me.seat) legal = t.legalActions(me.seat);
      if (me.inHand && me.cards.length && !me.folded) {
        const e = h.board.length >= 3 ? evaluateHand(this.settings.variant, me.cards, h.board) : (this.settings.variant === 'omaha' ? null : evaluatePartial(me.cards));
        if (e) myHand = { description: e.description, cards: e.cards, category: e.category };
      }
    }

    const tr = this.tournament;
    return {
      room: {
        id: this.id,
        settings: this.settings,
        status: this.status,
        paused: this.paused,
        hostId: this.hostId,
        tournament: tr ? {
          level: tr.level,
          remaining: tr.levelEndsAt ? Math.max(0, tr.levelEndsAt - Date.now()) * this.speed : tr.remaining * this.speed,
          next: this.levelBlinds(tr.level + 1),
          entrants: tr.entrants,
          winner: tr.winner || null,
          eliminations: tr.eliminations,
          lateReg: tr.level <= this.settings.lateRegLevels,
        } : null,
      },
      you: {
        id: m.id,
        name: m.name,
        avatar: m.avatar,
        isHost: m.id === this.hostId,
        seat: me ? me.seat : null,
        timeBank: m.timeBank,
        eliminated: !!m.eliminated,
        canRebuy: !!(me && me.stack === 0 && this.settings.mode === 'cash' && this.settings.allowRebuy && (complete || !me.inHand)),
        savedStack: m.savedStack || 0,
      },
      table: tableState,
      legal,
      myHand,
      members: [...this.members.values()].map(x => ({ ...this.memberPublic(x), seated: !!this.seatOf(x), isHost: x.id === this.hostId })),
      leaderboard: this.leaderboard(),
    };
  }

  /** Historique vu par un membre : ses propres cartes sont ajoutées, celles des autres restent cachées. */
  publicHistory(m) {
    return this.history.slice().reverse().map(h => {
      const { holes, snaps, players, ...rest } = h;
      const mine = m && holes && holes[m.id];
      if (snaps) rest.replay = true;
      return mine ? { ...rest, mine } : rest;
    });
  }

  /** Données de replay d'une main (instantanés), vues par un membre. */
  replay(m, handId) {
    const h = this.history.find(x => x.id === Number(handId));
    if (!h || !h.snaps) return { ok: false, error: "Replay indisponible pour cette main." };
    const mine = m && h.holes && h.holes[m.id];
    return {
      ok: true,
      replay: {
        id: h.id, at: h.at, button: h.button, maxSeats: h.maxSeats, snaps: h.snaps, winners: h.winners,
        players: (h.players || []).map(({ id, ...p }) => (m && id === m.id ? { ...p, me: true, cards: mine || null } : p)),
      },
    };
  }

  destroy() {
    for (const k of Object.keys(this.timers)) this.clearTimer(k);
  }
}

module.exports = { Room, sanitizeSettings, DEFAULT_SETTINGS, AVATARS, niceRound };
