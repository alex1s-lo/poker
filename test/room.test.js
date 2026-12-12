'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Room } = require('../server/room');

// Faux Socket.IO : on capture les événements émis
function fakeIo() {
  const sent = [];
  return {
    sent,
    to: () => ({ emit: (ev, data) => sent.push({ ev, data }) }),
    sockets: { sockets: new Map() },
  };
}
let sid = 0;
function fakeSocket(io) {
  const s = { id: 's' + (++sid), emitted: [], join() {}, leave() {}, emit(ev, d) { this.emitted.push({ ev, d }); }, data: {} };
  io.sockets.sockets.set(s.id, s);
  return s;
}
const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return; await wait(5); }
  throw new Error('timeout');
}

function setup(settings = {}, speed = 50) {
  const io = fakeIo();
  const room = new Room(io, 'TEST1', Object.assign({ startingStack: 1000, turnTime: 30 }, settings), { speed });
  const join = (name) => {
    const sock = fakeSocket(io);
    const r = room.join(sock, { token: ('tok-' + name).padEnd(20, '_'), name });
    return { m: r.member, sock };
  };
  return { io, room, join };
}

test("l'hôte est le premier arrivé, noms uniques", () => {
  const { room, join } = setup();
  const a = join('Alice');
  const b = join('alice');
  assert.equal(room.hostId, a.m.id);
  assert.equal(b.m.name, 'alice 2');
  room.destroy();
});

test('seul l\'hôte peut lancer, il faut 2 joueurs', () => {
  const { room, join } = setup();
  const a = join('A'); const b = join('B');
  room.takeSeat(a.m, 0);
  assert.equal(room.start(a.m).ok, false); // 1 seul joueur
  room.takeSeat(b.m, 1);
  assert.equal(room.start(b.m).ok, false); // pas hôte
  assert.equal(room.start(a.m).ok, true);
  room.destroy();
});

test('temps écoulé : check/fold automatique puis mise en absence', async () => {
  const { room, join } = setup({ turnTime: 5 }, 100); // 5 s / 100 = 50 ms
  const a = join('A'); const b = join('B');
  room.takeSeat(a.m, 0); room.takeSeat(b.m, 1);
  room.start(a.m);
  await until(() => room.table.hand && room.table.hand.phase === 'betting');
  // personne ne joue : au bout de 2 dépassements, le joueur est mis en absence
  await until(() => room.table.players().some(p => p.sittingOut), 8000);
  room.destroy();
});

test('se lever en pleine main : tapis conservé et retrouvé en se rasseyant', async () => {
  const { room, join } = setup({}, 100);
  const a = join('A'); const b = join('B'); const c = join('C');
  room.takeSeat(a.m, 0); room.takeSeat(b.m, 3); room.takeSeat(c.m, 6);
  room.start(a.m);
  await until(() => room.table.hand && room.table.hand.phase === 'betting');
  const pb = room.table.playerById(b.m.id);
  room.standUp(b.m);
  assert.equal(room.seatOf(b.m), null);
  // ne peut pas se rasseoir avant la fin de la main
  assert.equal(room.takeSeat(b.m, 4).ok, false);
  // on termine la main : tout le monde se couche
  await until(() => {
    const h = room.table.hand;
    if (h && h.phase === 'betting') {
      const p = room.table.seats[h.toAct];
      room.table.act(p.id, 'fold'); room.afterChange();
    }
    return room.handFinalized && room.table.seats[3] === null;
  });
  const saved = b.m.savedStack;
  assert.equal(saved, pb.stack);
  assert.ok(room.takeSeat(b.m, 4).ok);
  assert.equal(room.table.playerById(b.m.id).stack, saved);
  assert.equal(b.m.buyIns, 1); // pas de nouvelle recave
  room.destroy();
});

test('recave autorisée seulement à sec, comptée dans le classement', () => {
  const { room, join } = setup();
  const a = join('A');
  room.takeSeat(a.m, 0);
  assert.equal(room.rebuy(a.m).ok, false);
  room.table.playerById(a.m.id).stack = 0;
  assert.equal(room.rebuy(a.m).ok, true);
  assert.equal(a.m.buyIns, 2);
  const row = room.leaderboard().find(r => r.id === a.m.id);
  assert.equal(row.net, -1000);
  room.destroy();
});

test('exclusion : le joueur est banni et retiré', () => {
  const { room, join } = setup();
  const a = join('A'); const b = join('B');
  room.takeSeat(b.m, 2);
  assert.equal(room.kick(b.m, a.m.id).ok, false); // pas hôte
  assert.ok(room.kick(a.m, b.m.id).ok);
  assert.equal(room.table.seats[2], null);
  assert.ok(b.sock.emitted.some(e => e.ev === 'kicked'));
  const again = room.join(fakeSocket(room.io), { token: b.m.token, name: 'B' });
  assert.equal(again.ok, false);
  room.destroy();
});

test('réglages : nombre de places, blindes, validation', () => {
  const { room, join } = setup();
  const a = join('A'); const b = join('B');
  room.takeSeat(a.m, 0); room.takeSeat(b.m, 8);
  assert.equal(room.updateSettings(a.m, { maxSeats: 6 }).ok, false); // siège 8 occupé
  room.standUp(b.m);
  assert.ok(room.updateSettings(a.m, { maxSeats: 6, smallBlind: 25, bigBlind: 50, name: '<b>x</b>' }).ok);
  assert.equal(room.table.seats.length, 6);
  assert.equal(room.table.config.bigBlind, 50);
  assert.ok(room.table.playerById(a.m.id));
  assert.equal(room.updateSettings(b.m, { smallBlind: 1 }).ok, false);
  // valeurs absurdes bornées
  room.updateSettings(a.m, { turnTime: -5, maxSeats: 99, bigBlind: 1 });
  assert.equal(room.settings.maxSeats, 10); // borné à 10
  assert.equal(room.settings.turnTime, 0); // borné à 0 (illimité)
  assert.ok(room.settings.bigBlind >= room.settings.smallBlind);
  room.destroy();
});

test('bots : répartis autour de la table, jouent seuls', async () => {
  const { room, join } = setup({}, 200);
  const a = join('A');
  room.takeSeat(a.m, 0);
  room.addBot(); room.addBot();
  const seats = room.table.players().map(p => p.seat).sort((x, y) => x - y);
  assert.equal(seats.length, 3);
  for (let i = 0; i < 3; i++) {
    const gap = (seats[(i + 1) % 3] - seats[i] + 9) % 9;
    assert.ok(gap >= 2, 'sièges bien répartis ' + seats);
  }
  room.start(a.m);
  // l'humain se couche à chaque fois : les bots jouent entre eux
  await until(() => {
    const h = room.table.hand;
    if (h && h.phase === 'betting' && h.toAct === 0) { room.action(a.m, 'fold'); }
    return room.table.handNumber >= 4;
  }, 10000);
  room.destroy();
});

test('pause : aucune nouvelle main ne démarre', async () => {
  const { room, join } = setup({}, 200);
  const a = join('A'); const b = join('B');
  room.takeSeat(a.m, 0); room.takeSeat(b.m, 1);
  room.start(a.m);
  await until(() => room.table.hand && room.table.hand.phase === 'betting');
  room.setPaused(a.m, true);
  const n = room.table.handNumber;
  const h = room.table.hand;
  room.action(h.toAct === 0 ? a.m : b.m, 'fold');
  await wait(200);
  assert.equal(room.table.handNumber, n);
  room.setPaused(a.m, false);
  await until(() => room.table.handNumber === n + 1);
  room.destroy();
});

test('tournoi : inscription tardive fermée après le niveau limite', () => {
  const { room, join } = setup({ mode: 'tournament', lateRegLevels: 1 });
  const a = join('A'); const b = join('B'); const c = join('C');
  room.takeSeat(a.m, 0); room.takeSeat(b.m, 1);
  room.start(a.m);
  assert.ok(room.tournament);
  room.tournament.level = 2;
  assert.equal(room.takeSeat(c.m, 2).ok, false);
  room.destroy();
});

test('niveaux de blindes croissants et arrondis', () => {
  const { room } = setup({ mode: 'tournament', smallBlind: 25, bigBlind: 50 });
  room.tournament = { level: 1 };
  const lv = [1, 2, 3, 4, 5, 8, 12].map(l => room.levelBlinds(l));
  for (let i = 1; i < lv.length; i++) assert.ok(lv[i].bb > lv[i - 1].bb, JSON.stringify(lv));
  for (const l of lv) assert.equal(l.bb, l.sb * 2);
  room.destroy();
});

test("l'état envoyé ne contient jamais les cartes des autres", async () => {
  const { room, join } = setup({}, 200);
  const a = join('A'); const b = join('B');
  room.takeSeat(a.m, 0); room.takeSeat(b.m, 1);
  room.start(a.m);
  await until(() => room.table.hand && room.table.hand.phase === 'betting');
  const st = room.stateFor(a.m);
  const mine = st.table.seats[0];
  const other = st.table.seats[1];
  assert.equal(mine.cards.length, 2);
  assert.equal(other.cards, null);
  assert.equal(other.cardCount, 2);
  // aucune trace des cartes adverses dans l'état sérialisé
  const theirs = room.table.seats[1].cards;
  const json = JSON.stringify(st);
  for (const c of theirs) assert.ok(!json.includes('"' + c + '"'), 'carte adverse ' + c + ' trouvée');
  assert.equal(st.table.deck, undefined);
  room.destroy();
});

test('replay : instantanés sans fuite des cartes cachées', async () => {
  const { room, join } = setup({}, 50);
  const a = join('A'); const b = join('B');
  room.takeSeat(a.m, 0); room.takeSeat(b.m, 1);
  room.start(a.m);
  await until(() => room.table.hand && room.table.hand.phase === 'betting');
  // celui qui doit parler se couche : main gagnée sans abattage
  const toAct = room.table.seats[room.table.hand.toAct];
  const folder = toAct.id === a.m.id ? a : b;
  const other = folder === a ? b : a;
  assert.equal(room.action(folder.m, 'fold').ok, true);
  await until(() => room.history.length >= 1);
  const id = room.history[0].id;
  const r = room.replay(folder.m, id);
  assert.equal(r.ok, true);
  assert.ok(r.replay.snaps.length >= 4);
  const json = JSON.stringify(r.replay);
  const otherCards = room.history[0].holes[other.m.id];
  for (const c of otherCards) assert.ok(!json.includes(`"${c}"`), 'carte adverse exposée');
  const me = r.replay.players.find(p => p.me);
  assert.deepEqual(me.cards, room.history[0].holes[folder.m.id]);
  assert.ok(!r.replay.players.some(p => 'id' in p));
  // la liste de l'historique reste légère
  const list = room.publicHistory(folder.m);
  assert.equal(list[0].replay, true);
  assert.ok(!('snaps' in list[0]) && !('holes' in list[0]));
  assert.equal(room.replay(folder.m, 9999).ok, false);
  room.destroy();
});
