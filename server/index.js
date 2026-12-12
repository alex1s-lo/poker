'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const { Room, sanitizeSettings, AVATARS } = require('./room');
const persist = require('./persist');

const PORT = Number(process.env.PORT) || 3000;
const ROOM_IDLE_MS = 1000 * 60 * 60 * 6; // salle supprimée après 6 h sans personne

function createServer(opts = {}) {
  const app = express();
  const server = http.createServer(app);
  const io = new Server(server, {
    pingInterval: 10000,
    pingTimeout: 20000,
    maxHttpBufferSize: 1e5,
    connectionStateRecovery: {},
  });
  const rooms = opts.persistFile ? persist.loadAll(io, opts.persistFile, { speed: opts.speed }) : new Map();
  if (rooms.size) console.log(`♻ ${rooms.size} table(s) restaurée(s) depuis la sauvegarde`);

  app.disable('x-powered-by');
  app.use(express.json({ limit: '20kb' }));
  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'], maxAge: opts.dev ? 0 : '1h' }));

  app.get('/health', (req, res) => res.json({ ok: true, rooms: rooms.size, uptime: process.uptime() }));
  app.get('/api/rooms/:id', (req, res) => {
    const r = rooms.get(String(req.params.id).toUpperCase());
    if (!r) return res.status(404).json({ ok: false });
    res.json({
      ok: true,
      id: r.id,
      name: r.settings.name,
      mode: r.settings.mode,
      variant: r.settings.variant,
      blinds: `${r.table.config.smallBlind}/${r.table.config.bigBlind}`,
      players: r.table.players().length,
      maxSeats: r.table.seats.length,
      status: r.status,
    });
  });
  // Lien d'invitation : /t/CODE
  app.get('/t/:id', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));

  const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  function newRoomId() {
    for (;;) {
      let id = '';
      for (let i = 0; i < 5; i++) id += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
      if (!rooms.has(id)) return id;
    }
  }

  function getRoom(socket) {
    const id = socket.data.roomId;
    return id ? rooms.get(id) : null;
  }

  // limite simple du nombre d'événements par socket
  function rateLimited(socket) {
    const now = Date.now();
    const d = socket.data;
    if (!d.rl || now - d.rl.start > 5000) d.rl = { start: now, n: 0 };
    d.rl.n++;
    return d.rl.n > 60;
  }

  io.on('connection', socket => {
    const reply = (cb, v) => { if (typeof cb === 'function') cb(v); };

    socket.on('room:create', (payload, cb) => {
      if (rateLimited(socket)) return reply(cb, { ok: false, error: 'Trop de requêtes' });
      if (rooms.size > 500) return reply(cb, { ok: false, error: 'Serveur plein, réessaie plus tard.' });
      const id = newRoomId();
      const room = new Room(io, id, sanitizeSettings(payload && payload.settings), { speed: opts.speed });
      rooms.set(id, room);
      reply(cb, { ok: true, roomId: id });
    });

    socket.on('room:join', (payload, cb) => {
      if (rateLimited(socket)) return reply(cb, { ok: false, error: 'Trop de requêtes' });
      payload = payload || {};
      const room = rooms.get(String(payload.roomId || '').toUpperCase());
      if (!room) return reply(cb, { ok: false, error: "Cette table n'existe pas (ou plus)." });
      const token = String(payload.token || '');
      if (token.length < 16 || token.length > 64 || token.startsWith('bot:')) return reply(cb, { ok: false, error: 'Jeton invalide' });
      // quitte une éventuelle salle précédente
      const prev = getRoom(socket);
      if (prev && prev !== room && socket.data.member) prev.disconnect(socket, socket.data.member);
      const res = room.join(socket, { token, name: payload.name, avatar: payload.avatar });
      if (!res.ok) return reply(cb, res);
      socket.data.roomId = room.id;
      socket.data.member = res.member;
      reply(cb, { ok: true, memberId: res.member.id, chat: room.chat.slice(-60) });
    });

    const withMember = (fn) => (payload, cb) => {
      if (rateLimited(socket)) return reply(cb, { ok: false, error: 'Trop de requêtes, doucement !' });
      const room = getRoom(socket);
      const m = socket.data.member;
      if (!room || !m || !room.members.has(m.token)) return reply(cb, { ok: false, error: 'Rejoins une table d\'abord.' });
      try {
        const res = fn(room, m, payload || {});
        reply(cb, res || { ok: true });
      } catch (e) {
        console.error(e);
        reply(cb, { ok: false, error: 'Erreur serveur' });
      }
    };

    socket.on('seat:take', withMember((r, m, p) => r.takeSeat(m, p.seat)));
    socket.on('seat:leave', withMember((r, m) => r.standUp(m)));
    socket.on('sitout', withMember((r, m, p) => r.setSitOut(m, p.value)));
    socket.on('rebuy', withMember((r, m) => r.rebuy(m)));
    socket.on('action', withMember((r, m, p) => r.action(m, String(p.type), p.amount)));
    socket.on('timebank', withMember((r, m) => r.useTimeBank(m)));
    socket.on('show', withMember((r, m) => r.showCards(m)));
    socket.on('rabbit', withMember((r, m) => r.rabbit(m)));
    socket.on('rit', withMember((r, m, p) => r.ritVote(m, !!p.yes)));
    socket.on('chat', withMember((r, m, p) => r.say(m, p.text)));
    socket.on('react', withMember((r, m, p) => r.react(m, p.emoji)));
    socket.on('history', withMember((r, m) => ({ ok: true, history: r.publicHistory(m) })));
    socket.on('replay', withMember((r, m, p) => r.replay(m, p.id)));
    socket.on('host:start', withMember((r, m) => r.start(m)));
    socket.on('host:pause', withMember((r, m, p) => r.setPaused(m, p.value)));
    socket.on('host:settings', withMember((r, m, p) => r.updateSettings(m, p.settings)));
    socket.on('host:kick', withMember((r, m, p) => r.kick(m, p.id)));
    socket.on('host:transfer', withMember((r, m, p) => r.transferHost(m, p.id)));
    socket.on('host:stack', withMember((r, m, p) => r.adjustStack(m, p.id, p.amount)));
    socket.on('host:reset', withMember((r, m) => r.resetGame(m)));
    socket.on('host:addBot', withMember((r, m) => {
      if (!r.isHost(m)) return { ok: false, error: "Réservé à l'hôte." };
      return r.addBot();
    }));
    socket.on('profile', withMember((r, m, p) => {
      if (AVATARS.includes(p.avatar)) m.avatar = p.avatar;
      r.broadcast();
      return { ok: true };
    }));

    socket.on('disconnect', () => {
      const room = getRoom(socket);
      const m = socket.data.member;
      if (room && m) room.disconnect(socket, m);
    });
  });

  // Ménage des salles abandonnées
  const cleaner = setInterval(() => {
    const now = Date.now();
    for (const [id, room] of rooms) {
      const anyone = [...room.members.values()].some(m => !m.isBot && m.connected);
      if (anyone) room.touch();
      else if (now - room.lastActivity > ROOM_IDLE_MS) {
        room.destroy();
        rooms.delete(id);
      }
    }
  }, 60000);
  cleaner.unref();

  // Sauvegarde périodique + à l'arrêt
  let save = () => 0;
  if (opts.persistFile) {
    save = () => {
      try { return persist.saveAll(rooms, opts.persistFile); } catch (e) { console.error('Sauvegarde échouée :', e.message); return 0; }
    };
    const saver = setInterval(save, 20000);
    saver.unref();
  }

  return { app, server, io, rooms, save };
}

if (require.main === module) {
  const persistFile = process.env.PERSIST === '0' ? null
    : path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'rooms.json');
  const { server, save } = createServer({ speed: Number(process.env.SPEED) || 1, persistFile });
  server.listen(PORT, () => {
    console.log(`♠ Poker entre potes lancé sur http://localhost:${PORT}`);
  });
  const shutdown = () => {
    const n = save();
    if (n) console.log(`💾 ${n} table(s) sauvegardée(s)`);
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  // Filet de sécurité : une erreur inattendue ne doit pas faire tomber toutes les tables
  process.on('uncaughtException', e => console.error('Erreur inattendue :', e));
  process.on('unhandledRejection', e => console.error('Promesse rejetée :', e));
}

module.exports = { createServer };
