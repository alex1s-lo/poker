'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Room } = require('../server/room');
const { saveAll, loadAll } = require('../server/persist');

function fakeIo() {
  return { to: () => ({ emit() {} }), sockets: { sockets: new Map() } };
}
let n = 0;
const sock = io => { const s = { id: 'x' + (++n), join() {}, leave() {}, emit() {}, data: {} }; io.sockets.sockets.set(s.id, s); return s; };

test('sauvegarde en pleine main puis restauration : mises rendues, places retrouvées', async () => {
  const io = fakeIo();
  const room = new Room(io, 'SAVE1', { startingStack: 500 }, { speed: 100 });
  const a = room.join(sock(io), { token: 'tokenA'.padEnd(20, '-'), name: 'Alice' }).member;
  const b = room.join(sock(io), { token: 'tokenB'.padEnd(20, '-'), name: 'Bob' }).member;
  room.takeSeat(a, 0); room.takeSeat(b, 5);
  room.addBot();
  room.start(a);
  await new Promise(r => setTimeout(r, 50));
  const h = room.table.hand;
  assert.ok(h && h.phase === 'betting');
  // quelqu'un mise
  const p = room.table.seats[h.toAct];
  const la = room.table.legalActions(p.seat);
  room.table.act(p.id, 'raise', la.minRaiseTo);
  room.say(a, 'coucou');

  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'poker-')), 'rooms.json');
  assert.equal(saveAll(new Map([['SAVE1', room]]), file), 1);
  room.destroy();

  const io2 = fakeIo();
  const rooms = loadAll(io2, file, { speed: 100 });
  const r2 = rooms.get('SAVE1');
  assert.ok(r2);
  assert.equal(r2.status, 'running');
  assert.equal(r2.paused, true);
  assert.equal(r2.table.hand, null);
  const total = r2.table.players().reduce((s, x) => s + x.stack, 0);
  assert.equal(total, 1500); // toutes les mises rendues
  assert.ok(r2.chat.some(c => c.text === 'coucou'));
  // Alice revient avec son jeton : même membre, même place, toujours hôte
  const back = r2.join(sock(io2), { token: 'tokenA'.padEnd(20, '-'), name: 'Alice' });
  assert.equal(back.member.id, a.id);
  assert.equal(r2.seatOf(back.member).seat, 0);
  assert.equal(r2.hostId, a.id);
  assert.ok(r2.setPaused(back.member, false).ok);
  r2.destroy();
});
