'use strict';
/**
 * Sauvegarde / restauration des tables sur disque, pour survivre à un redémarrage du serveur.
 * Une main en cours au moment de l'arrêt est annulée : chaque joueur récupère ses mises.
 */
const fs = require('fs');
const path = require('path');
const { Room } = require('./room');

const MEMBER_FIELDS = ['id', 'token', 'name', 'avatar', 'color', 'isBot', 'personality', 'buyIns', 'savedStack',
  'timeBank', 'joinedAt', 'everSeated', 'eliminated', 'place', 'tournamentEntered', 'adjust'];

function serializeRoom(room) {
  const t = room.table;
  const h = t.hand;
  const handRunning = h && h.phase !== 'complete';
  const members = [...room.members.values()].map(m => {
    const o = {};
    for (const k of MEMBER_FIELDS) if (m[k] !== undefined) o[k] = m[k];
    return o;
  });
  const extraSaved = {};
  const seats = [];
  for (const p of t.players()) {
    const stack = p.stack + (handRunning && p.inHand ? p.totalBet : 0);
    if (p.leaving) { extraSaved[p.id] = stack; continue; }
    seats.push({ seat: p.seat, id: p.id, name: p.name, stack, sittingOut: !!p.sittingOut, isBot: !!p.isBot });
  }
  for (const m of members) {
    if (extraSaved[m.id] !== undefined && room.settings.mode === 'cash') m.savedStack = extraSaved[m.id];
  }
  let tournament = null;
  if (room.tournament) {
    const tr = room.tournament;
    tournament = Object.assign({}, tr, {
      remaining: tr.levelEndsAt ? Math.max(0, tr.levelEndsAt - Date.now()) : tr.remaining,
      levelEndsAt: null,
    });
  }
  return {
    v: 1,
    id: room.id,
    settings: room.settings,
    createdAt: room.createdAt,
    lastActivity: room.lastActivity,
    hostId: room.hostId,
    status: room.status,
    paused: room.paused,
    banned: [...room.banned],
    chat: room.chat.slice(-50),
    history: room.history.slice(-30),
    stats: [...room.stats.entries()],
    tournament,
    members,
    // anciens membres (bots partis…) gardés pour les statistiques
    ghosts: [...room.membersById.values()].filter(m => !room.members.has(m.token)).map(m => ({ id: m.id, name: m.name, avatar: m.avatar, color: m.color, isBot: m.isBot, buyIns: m.buyIns, place: m.place, eliminated: m.eliminated })),
    table: { buttonSeat: t.buttonSeat, handNumber: t.handNumber, seats },
  };
}

function restoreRoom(io, data, opts = {}) {
  const room = new Room(io, data.id, data.settings, opts);
  room.createdAt = data.createdAt || Date.now();
  room.lastActivity = Date.now();
  room.hostId = data.hostId;
  room.status = data.status;
  room.paused = data.status === 'running' ? true : !!data.paused;
  room.banned = new Set(data.banned || []);
  room.chat = data.chat || [];
  room.history = data.history || [];
  room.stats = new Map(data.stats || []);
  room.tournament = data.tournament || null;
  for (const md of data.members || []) {
    const m = Object.assign({ sockets: new Set(), connected: !!md.isBot, timeouts: 0, lastSeen: Date.now() }, md);
    room.members.set(m.token, m);
    room.membersById.set(m.id, m);
  }
  for (const g of data.ghosts || []) {
    if (!room.membersById.has(g.id)) room.membersById.set(g.id, Object.assign({ sockets: new Set(), connected: false }, g));
  }
  const t = room.table;
  for (const s of data.table.seats || []) {
    if (s.seat < t.seats.length && !t.seats[s.seat] && room.membersById.has(s.id)) {
      t.sit(s.seat, { id: s.id, name: s.name, stack: s.stack, isBot: s.isBot, sittingOut: s.sittingOut });
    }
  }
  t.buttonSeat = data.table.buttonSeat;
  t.handNumber = data.table.handNumber || 0;
  if (room.tournament) room.applyLevel();
  if (data.status === 'running') {
    room.system('♻ Le serveur a redémarré. La main en cours a été annulée (mises rendues). La partie est en pause : l\'hôte peut la relancer.');
  }
  return room;
}

function saveAll(rooms, file) {
  const out = [];
  for (const room of rooms.values()) {
    try {
      const anyHuman = [...room.members.values()].some(m => !m.isBot);
      if (anyHuman) out.push(serializeRoom(room));
    } catch (e) {
      console.error('Sauvegarde impossible pour la table', room.id, e);
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), rooms: out }));
  fs.renameSync(tmp, file);
  return out.length;
}

function loadAll(io, file, opts = {}) {
  const rooms = new Map();
  if (!fs.existsSync(file)) return rooms;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const maxAge = opts.maxAgeMs || 1000 * 60 * 60 * 24;
    for (const rd of data.rooms || []) {
      if (Date.now() - (rd.lastActivity || 0) > maxAge) continue;
      try {
        rooms.set(rd.id, restoreRoom(io, rd, opts));
      } catch (e) {
        console.error('Restauration impossible pour la table', rd.id, e);
      }
    }
  } catch (e) {
    console.error('Fichier de sauvegarde illisible :', e.message);
  }
  return rooms;
}

module.exports = { serializeRoom, restoreRoom, saveAll, loadAll };
