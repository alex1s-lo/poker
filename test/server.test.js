'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { io: ioc } = require('socket.io-client');
const { createServer } = require('../server/index');

function start(speed = 25) {
  return new Promise(resolve => {
    const s = createServer({ speed, dev: true });
    s.server.listen(0, () => resolve({ ...s, url: 'http://localhost:' + s.server.address().port }));
  });
}

function client(url) {
  const c = ioc(url, { transports: ['websocket'], forceNew: true });
  c.state = null;
  c.on('state', st => { c.state = st; });
  c.emitP = (ev, data) => new Promise(res => c.emit(ev, data, res));
  return c;
}

const wait = ms => new Promise(r => setTimeout(r, ms));
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await wait(20); }
  throw new Error('timeout');
}

test('partie complète : 2 humains + 2 bots, actions aléatoires, conservation des jetons', async () => {
  const s = await start(30);
  const a = client(s.url), b = client(s.url);
  try {
    const cr = await a.emitP('room:create', { settings: { name: 'Test', startingStack: 500, turnTime: 20 } });
    assert.ok(cr.ok);
    const ja = await a.emitP('room:join', { roomId: cr.roomId, token: 'tokenA'.padEnd(20, 'x'), name: 'Alice' });
    assert.ok(ja.ok);
    const jb = await b.emitP('room:join', { roomId: cr.roomId.toLowerCase(), token: 'tokenB'.padEnd(20, 'x'), name: 'Bob' });
    assert.ok(jb.ok);
    assert.ok((await a.emitP('seat:take', { seat: 0 })).ok);
    assert.ok((await b.emitP('seat:take', { seat: 3 })).ok);
    assert.equal((await b.emitP('seat:take', { seat: 4 })).ok, false);
    assert.equal((await b.emitP('host:start')).ok, false); // pas hôte
    assert.ok((await a.emitP('host:addBot')).ok);
    assert.ok((await a.emitP('host:addBot')).ok);
    assert.ok((await a.emitP('host:start')).ok);

    // joue aléatoirement
    const play = (c) => c.on('state', st => {
      if (st.legal && !c.busy) {
        c.busy = true;
        const la = st.legal;
        const r = Math.random();
        let act;
        if (r < 0.2) act = { type: 'fold' };
        else if (r < 0.7) act = { type: la.canCheck ? 'check' : 'call' };
        else if (la.canRaise) act = { type: 'raise', amount: la.minRaiseTo };
        else act = { type: 'call' };
        setTimeout(() => c.emit('action', act, () => { c.busy = false; }), 5);
      }
      if (st.you.canRebuy) c.emit('rebuy', {}, () => {});
    });
    play(a); play(b);
    await until(() => a.state && a.state.table.handNumber >= 12, 60000);
    const st = a.state;
    // conservation : somme des tapis + mises = somme des recaves
    const lb = st.leaderboard;
    const sumNet = lb.reduce((x, r) => x + r.net, 0);
    // les jetons en jeu sont comptés dans "stack" (tapis + mise en cours) => somme des gains nulle
    assert.equal(sumNet, 0, JSON.stringify(lb));
    // les cartes des adversaires ne fuient pas
    for (const seat of st.table.seats) {
      if (seat && seat.id !== st.you.id && seat.cards && !seat.shown) assert.fail('cartes adverses visibles');
    }
    // chat + historique
    assert.ok((await b.emitP('chat', { text: 'salut <b>' })).ok);
    const hist = await a.emitP('history');
    assert.ok(hist.history.length >= 10);
  } finally {
    a.close(); b.close();
    for (const r of s.rooms.values()) r.destroy();
    s.io.close(); s.server.close();
  }
});

test('tournoi : se termine avec un vainqueur', async () => {
  const s = await start(60);
  const a = client(s.url);
  try {
    const cr = await a.emitP('room:create', { settings: { mode: 'tournament', startingStack: 300, smallBlind: 10, bigBlind: 20, blindLevelMinutes: 1 } });
    await a.emitP('room:join', { roomId: cr.roomId, token: 'tokenT'.padEnd(20, 'x'), name: 'Toto' });
    await a.emitP('seat:take', { seat: 0 });
    for (let i = 0; i < 3; i++) assert.ok((await a.emitP('host:addBot')).ok);
    assert.ok((await a.emitP('host:start')).ok);
    a.on('state', st => {
      if (st.legal && !a.busy) {
        a.busy = true;
        setTimeout(() => a.emit('action', { type: 'allin' }, () => { a.busy = false; }), 5);
      }
    });
    await until(() => a.state && a.state.room.status === 'finished', 120000);
    assert.ok(a.state.room.tournament.winner);
    const places = a.state.leaderboard.map(r => r.place).sort();
    assert.deepEqual(places, [1, 2, 3, 4]);
  } finally {
    a.close();
    for (const r of s.rooms.values()) r.destroy();
    s.io.close(); s.server.close();
  }
});
