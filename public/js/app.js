import * as sound from './sound.js';
import {
  $, $$, AVATARS, esc, fmt, cardHTML, logLineHTML, timeStr, mmss, randomToken,
  PRESETS, settingsFormHTML, bindSettingsForm, readSettingsForm,
} from './util.js';

// =====================================================================
// Identité & préférences
// =====================================================================
const LS = {
  get: (k, d) => { try { const v = localStorage.getItem('poker.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('poker.' + k, JSON.stringify(v)); } catch { /* */ } },
};
let token = LS.get('token', null);
if (!token || typeof token !== 'string' || token.length < 16) { token = randomToken(); LS.set('token', token); }
const profile = {
  name: LS.get('name', ''),
  avatar: LS.get('avatar', AVATARS[Math.floor(Math.random() * AVATARS.length)]),
};
const prefs = Object.assign({ fourColor: false, showBB: false, felt: 'green', back: 'red', odds: true }, LS.get('prefs', {}));
function applyTheme() {
  const b = document.body;
  b.classList.toggle('four-color', !!prefs.fourColor);
  [...b.classList].filter(c => c.startsWith('felt-') || c.startsWith('back-')).forEach(c => b.classList.remove(c));
  if (prefs.felt && prefs.felt !== 'green') b.classList.add('felt-' + prefs.felt);
  if (prefs.back && prefs.back !== 'red') b.classList.add('back-' + prefs.back);
}
applyTheme();

const FELTS = [['green', '#17784a'], ['blue', '#1c5d93'], ['red', '#8c2523'], ['purple', '#5a2f8c'], ['black', '#24282c']];
const BACKS = [['red', '#b8323f'], ['blue', '#2f6fd1'], ['green', '#2a9d5c'], ['black', '#333'], ['gold', '#d8b45a']];

// =====================================================================
// État client
// =====================================================================
let socket = null;
let roomId = null;
let state = null;
let prevState = null;
let stateAt = 0;
let preAction = null; // { type, amount, handId, street }
let actionsKey = '';
let unread = 0;
let historyCache = [];
let lastTurnAlert = null;
let tickSecond = null;
let layoutInfo = null;
let dealAnim = null;
const bubbles = new Map(); // seat -> { text, until }

// =====================================================================
// Connexion
// =====================================================================
function connect() {
  socket = io({ transports: ['websocket', 'polling'] });
  socket.on('connect', () => {
    $('#conn-banner').classList.add('hidden');
    if (roomId) joinRoom(roomId, !!state);
  });
  socket.on('disconnect', () => {
    if (roomId) $('#conn-banner').classList.remove('hidden');
  });
  socket.on('state', onState);
  socket.on('fx', onFx);
  socket.on('chat', msg => addChat(msg, true));
  socket.on('kicked', () => {
    toast("Tu as été exclu de la table par l'hôte.", true);
    leaveRoom();
  });
}

function emit(ev, data) {
  return new Promise(res => {
    if (!socket || !socket.connected) { res({ ok: false, error: 'Pas de connexion au serveur.' }); return; }
    socket.timeout(8000).emit(ev, data || {}, (err, r) => res(err ? { ok: false, error: 'Le serveur ne répond pas.' } : (r || { ok: true })));
  });
}

async function act(ev, data, okMsg) {
  const r = await emit(ev, data);
  if (!r.ok && r.error) toast(r.error, true);
  else if (r.ok && okMsg) toast(okMsg);
  return r;
}

// =====================================================================
// Navigation
// =====================================================================
function routeFromUrl() {
  const m = location.pathname.match(/^\/t\/([A-Za-z0-9]{4,8})/);
  return m ? m[1].toUpperCase() : null;
}

function showScreen(name) {
  $('#home').classList.toggle('hidden', name !== 'home');
  $('#game').classList.toggle('hidden', name !== 'game');
}

async function joinRoom(id, silent) {
  const r = await emit('room:join', { roomId: id, token, name: profile.name, avatar: profile.avatar });
  if (!r.ok) {
    if (!silent || r.error) toast(r.error || 'Impossible de rejoindre la table', true);
    if (!silent) { roomId = null; history.replaceState(null, '', '/'); showScreen('home'); }
    return false;
  }
  roomId = id;
  if (location.pathname !== '/t/' + id) history.pushState(null, '', '/t/' + id);
  showScreen('game');
  if (!silent) {
    $('#chat-log').innerHTML = '';
    (r.chat || []).forEach(m => addChat(m, false));
    unread = 0; updateBadge();
  }
  return true;
}

function leaveRoom() {
  roomId = null; state = null; prevState = null;
  history.pushState(null, '', '/');
  showScreen('home');
  renderRecent();
  if (socket) { socket.disconnect(); socket.connect(); }
}

window.addEventListener('popstate', () => {
  const id = routeFromUrl();
  if (id && id !== roomId) ensureProfileThen(() => joinRoom(id));
  else if (!id && roomId) leaveRoom();
});

function rememberRoom(st) {
  const rec = LS.get('recent', []).filter(r => r.id !== st.room.id);
  rec.unshift({ id: st.room.id, name: st.room.settings.name, at: Date.now() });
  LS.set('recent', rec.slice(0, 5));
}

// =====================================================================
// Accueil
// =====================================================================
let createSettings = Object.assign({ name: 'Table entre potes' }, PRESETS.classic);

function initHome() {
  const nameInput = $('#profile-name');
  nameInput.value = profile.name;
  nameInput.addEventListener('input', () => { profile.name = nameInput.value.trim(); LS.set('name', profile.name); });
  renderAvatarPicker($('#avatar-picker'), profile.avatar, a => { profile.avatar = a; LS.set('avatar', a); });

  renderCreateForm();
  $$('#presets .preset').forEach(b => b.addEventListener('click', () => {
    $$('#presets .preset').forEach(x => x.classList.toggle('active', x === b));
    const form = $('#create-form');
    const cur = readSettingsForm(form, createSettings);
    createSettings = Object.assign({}, PRESETS[b.dataset.preset], { name: cur.name });
    renderCreateForm();
  }));

  $('#btn-create').addEventListener('click', async () => {
    if (!requireName()) return;
    const settings = readSettingsForm($('#create-form'), createSettings);
    const btn = $('#btn-create');
    btn.disabled = true;
    const r = await emit('room:create', { settings });
    btn.disabled = false;
    if (!r.ok) return toast(r.error || 'Erreur', true);
    if (await joinRoom(r.roomId)) setTimeout(() => openInvite(true), 400);
  });

  $('#btn-practice').addEventListener('click', async () => {
    if (!requireName()) return;
    const btn = $('#btn-practice');
    btn.disabled = true;
    try {
      const settings = Object.assign({}, PRESETS.classic, { name: `Entraînement de ${profile.name}`, maxSeats: 6 });
      const r = await emit('room:create', { settings });
      if (!r.ok) return toast(r.error || 'Erreur', true);
      if (!(await joinRoom(r.roomId))) return;
      await emit('seat:take', { seat: 0 });
      for (let i = 0; i < 5; i++) await emit('host:addBot');
      await emit('host:start');
    } finally { btn.disabled = false; }
  });

  const code = $('#join-code');
  code.addEventListener('input', () => { code.value = code.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
  code.addEventListener('keydown', e => { if (e.key === 'Enter') $('#btn-join').click(); });
  $('#btn-join').addEventListener('click', () => {
    const id = code.value.trim().toUpperCase();
    if (id.length < 4) return toast('Entre un code de table valide.', true);
    if (!requireName()) return;
    joinRoom(id);
  });
  renderRecent();
  $('#btn-home-rules').addEventListener('click', openRankings);
}

function renderCreateForm() {
  const form = $('#create-form');
  form.innerHTML = settingsFormHTML(createSettings);
  delete form.dataset.mode; delete form.dataset.game;
  bindSettingsForm(form);
}

function renderAvatarPicker(el, current, onPick) {
  el.innerHTML = AVATARS.map(a => `<button type="button" class="${a === current ? 'active' : ''}" data-a="${a}">${a}</button>`).join('');
  el.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    $$('button', el).forEach(x => x.classList.toggle('active', x === b));
    onPick(b.dataset.a);
  };
}

function renderRecent() {
  const rec = LS.get('recent', []);
  const el = $('#recent');
  if (!rec.length) { el.innerHTML = ''; return; }
  el.innerHTML = '<div class="muted" style="font-size:.8rem">Tables récentes</div>' + rec.map(r =>
    `<button data-id="${esc(r.id)}"><span>${esc(r.name)}</span><b>${esc(r.id)}</b></button>`).join('');
  el.onclick = e => {
    const b = e.target.closest('button'); if (!b) return;
    if (requireName()) joinRoom(b.dataset.id);
  };
}

function requireName() {
  if (profile.name && profile.name.length >= 1) return true;
  toast("Choisis d'abord un pseudo 🙂", true);
  const i = $('#profile-name');
  i.focus();
  i.scrollIntoView({ behavior: 'smooth', block: 'center' });
  return false;
}

function ensureProfileThen(fn) {
  if (profile.name) return fn();
  openModal(`
    <h2>Bienvenue à la table ! 🃏</h2>
    <p class="muted">Choisis un pseudo et un avatar pour rejoindre tes amis.</p>
    <label class="field"><span>Pseudo</span><input id="m-name" maxlength="20" placeholder="Ton pseudo" autocomplete="nickname"></label>
    <div class="field"><span>Avatar</span><div class="avatar-picker" id="m-avatars"></div></div>
    <div class="modal-actions"><button class="btn btn-primary btn-big" id="m-go">Rejoindre la table</button></div>
  `, box => {
    const input = $('#m-name', box);
    let av = profile.avatar;
    renderAvatarPicker($('#m-avatars', box), av, a => { av = a; });
    setTimeout(() => input.focus(), 50);
    const go = () => {
      const n = input.value.trim();
      if (!n) { input.focus(); return; }
      profile.name = n; profile.avatar = av;
      LS.set('name', n); LS.set('avatar', av);
      $('#profile-name').value = n;
      renderAvatarPicker($('#avatar-picker'), av, a => { profile.avatar = a; LS.set('avatar', a); });
      closeModal();
      fn();
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
    $('#m-go', box).onclick = go;
  }, { noClose: true });
}

// =====================================================================
// Réception de l'état
// =====================================================================
function onState(st) {
  const first = !state || state.room.id !== st.room.id;
  prevState = first ? null : state;
  state = st;
  stateAt = performance.now();
  if (first) { rememberRoom(st); actionsKey = ''; }
  render();
}

function amountsInBB() { return prefs.showBB && state; }
function chips(n) {
  if (amountsInBB()) {
    const bb = (state.table.handBlinds || state.table.blinds).bb || 1;
    const v = n / bb;
    return (Math.round(v * 10) / 10).toLocaleString('fr-FR') + ' BB';
  }
  return fmt(n);
}

// =====================================================================
// Rendu principal
// =====================================================================
function render() {
  if (!state) return;
  renderTopbar();
  layout();
  renderSeats();
  renderBoard();
  renderPots();
  renderDealer();
  renderCenterOverlay();
  renderHandMsg();
  renderMyHand();
  renderActions();
  renderSidebar();
  handleTurnAlert();
  animateCollect();
}

function renderTopbar() {
  const r = state.room;
  const s = r.settings;
  $('#room-name').textContent = s.name;
  const game = s.variant === 'omaha' ? 'Omaha PL' : ("Hold'em " + (s.limit === 'pl' ? 'PL' : 'NL'));
  const b = state.table.blinds;
  $('#room-sub').textContent = `${game} · ${fmt(b.sb)}/${fmt(b.bb)}${b.ante ? ' ante ' + fmt(b.ante) : ''} · ${s.mode === 'tournament' ? 'Tournoi' : 'Partie libre'}`;
  $('#room-code').textContent = r.id;
  document.body.classList.toggle('is-host', state.you.isHost);
  $$('.host-only').forEach(e => e.classList.toggle('hidden', !state.you.isHost));
  const pb = $('#btn-pause');
  pb.textContent = r.paused ? '▶️' : '⏸️';
  pb.title = r.paused ? 'Reprendre' : 'Pause';
  pb.classList.toggle('on', r.paused);
  pb.classList.toggle('hidden', !state.you.isHost || r.status !== 'running');
  $('#btn-sound').textContent = sound.isEnabled() ? '🔊' : '🔇';
  renderLevelBox();
}

function renderLevelBox() {
  const tr = state.room.tournament;
  const box = $('#level-box');
  if (!tr || state.room.status === 'waiting') { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  const b = state.table.blinds;
  const left = tr.remaining - (performance.now() - stateAt) * (state.room.paused ? 0 : 1);
  box.innerHTML = `Niv. <b>${tr.level}</b> · ${fmt(b.sb)}/${fmt(b.bb)} · ⏱ <b>${mmss(left)}</b> <span class="muted lvl-next">→ ${fmt(tr.next.sb)}/${fmt(tr.next.bb)}</span>`;
}

// ------------------------------------------------------------ placement
function layout() {
  const stage = $('#table-stage');
  const wrap = $('#table-wrap');
  const W = stage.clientWidth, H = stage.clientHeight;
  if (!W || !H) return;
  const portrait = W / H < 0.95;
  let w, h, em;
  if (portrait) {
    w = W; h = Math.min(H, W * 1.9);
    em = Math.min(w / 40, h / 74);
  } else if (H < 480) {
    // téléphone en paysage : on profite de la largeur
    h = H; w = Math.min(W, h * 2.5);
    em = Math.min(w / 80, h / 40);
  } else {
    h = Math.min(H, W / 1.45);
    w = Math.min(W, h * 1.9);
    em = Math.min(w / 96, h / 54, 16);
  }
  wrap.style.width = w + 'px';
  wrap.style.height = h + 'px';
  wrap.style.fontSize = em + 'px';
  const rail = $('.rail', wrap);
  rail.style.inset = portrait ? '11% 9%' : '8.5% 6.5%';
  wrap.classList.toggle('portrait', portrait);
  layoutInfo = { w, h, em, portrait };
}

function seatCount() { return state.table.maxSeats; }
function baseSeat() { return state.you.seat ?? 0; }

/** Position (en %) d'un siège visuel, de sa mise et du bouton dealer. */
function seatPos(seat) {
  const n = seatCount();
  const v = (seat - baseSeat() + n) % n;
  const ang = Math.PI / 2 + (v / n) * Math.PI * 2;
  const L = layoutInfo || { w: 1000, h: 600, em: 10, portrait: false };
  const portrait = L.portrait;
  const rx = portrait ? 41 : 44;
  const ry = portrait ? 41 : 41;
  const cx = 50, cy = portrait ? 49 : 48.5;
  let x = cx + rx * Math.cos(ang);
  let y = cy + ry * Math.sin(ang);
  // le siège doit rester entièrement visible
  const halfW = (portrait ? 5.9 : 7.2) * L.em / L.w * 100;
  const halfH = (v === 0 ? 6.3 : 5.2) * L.em / L.h * 100;
  x = Math.max(halfW, Math.min(100 - halfW, x));
  y = Math.max(halfH + 2, Math.min(100 - halfH, y));
  // mise : entre le siège et le centre
  const k = v === 0 ? 0.56 : 0.66;
  const bx = cx + (x - cx) * (portrait ? 0.62 : k);
  const by = cy + (y - cy) * (v === 0 ? 0.5 : 0.66);
  // bouton dealer : légèrement décalé dans le sens horaire
  const dAng = ang + (portrait ? 0.3 : 0.2);
  const dx = cx + rx * 0.7 * Math.cos(dAng);
  const dy = cy + ry * 0.68 * Math.sin(dAng) * (v === 0 ? 0.9 : 1);
  return { x, y, bx, by, dx, dy, v, ang };
}

// ------------------------------------------------------------ sièges
function ensureSeatEls() {
  const cont = $('#seats');
  const n = seatCount();
  if (cont.children.length !== n * 2) {
    cont.innerHTML = '';
    for (let i = 0; i < n; i++) {
      const s = document.createElement('div');
      s.className = 'seat'; s.dataset.seat = i;
      cont.appendChild(s);
      const b = document.createElement('div');
      b.className = 'bet hidden'; b.dataset.bet = i;
      cont.appendChild(b);
    }
  }
}

function renderSeats() {
  ensureSeatEls();
  const t = state.table;
  const n = seatCount();
  const res = t.results;
  const winners = new Set((res && res.winners || []).map(w => w.seat));
  // Animation de distribution : on la poursuit même si l'état est rafraîchi pendant qu'elle se joue
  if (t.handId && (!dealAnim || dealAnim.handId !== t.handId)) {
    dealAnim = { handId: t.handId, start: performance.now(), fresh: !!prevState && prevState.table.handId !== t.handId };
  }
  const dealElapsed = dealAnim && dealAnim.fresh ? performance.now() - dealAnim.start : Infinity;
  const newHand = dealElapsed < 1600;
  const winCards = winningCardSet();
  const meSeated = state.you.seat !== null;

  for (let i = 0; i < n; i++) {
    const el = $(`.seat[data-seat="${i}"]`);
    const betEl = $(`.bet[data-bet="${i}"]`);
    const pos = seatPos(i);
    el.style.left = pos.x + '%';
    el.style.top = pos.y + '%';
    const p = t.seats[i];

    if (!p) {
      const key = 'empty:' + (meSeated ? 0 : 1) + state.room.status + canSitNow();
      el.className = 'seat empty';
      if (el.dataset.key !== key) {
        el.dataset.key = key;
        el.innerHTML = meSeated || !canSitNow()
          ? ''
          : `<button class="sit-btn" data-sit="${i}">S'asseoir</button>`;
      }
      betEl.classList.add('hidden');
      continue;
    }

    const isMe = p.id === state.you.id;
    const acting = t.toAct === i;
    const cls = ['seat'];
    if (isMe) cls.push('me');
    if (acting) cls.push('acting');
    if (p.folded) cls.push('folded');
    if (p.sittingOut || p.busted) cls.push('out');
    if (!p.connected) cls.push('disconnected');
    if (winners.has(i) && res) cls.push('winner');
    el.className = cls.join(' ');

    // Cartes
    let cardsHTML = '';
    const cards = p.cards || (p.cardCount ? new Array(p.cardCount).fill(null) : []);
    if (cards.length && p.inHand) {
      const showdown = res && !res.byFold;
      cardsHTML = `<div class="seat-cards n${cards.length}">` + cards.map((c, k) => {
        let extra = '';
        if (newHand) extra += ' deal-in';
        if (c && winCards && showdown) extra += winCards.has(c) && winners.has(i) ? ' win' : (winners.has(i) ? '' : ' dim');
        const delay = newHand ? `style="animation-delay:${Math.round((k * n + ((i - t.buttonSeat - 1 + n) % n)) * 55 - dealElapsed)}ms"` : '';
        return cardHTML(c, extra).replace('<div ', `<div ${delay} `);
      }).join('') + '</div>';
    } else {
      cardsHTML = '<div class="seat-cards"></div>';
    }

    const tags = [];
    if (p.isHost && !isMe) tags.push('<span class="tag host">Hôte</span>');
    if (p.isBot) tags.push('<span class="tag bot">Bot</span>');
    if (!p.connected) tags.push('<span class="tag away">Déco</span>');
    else if (p.sittingOut && !p.busted) tags.push('<span class="tag off">Absent</span>');
    if (p.busted) tags.push(`<span class="tag off">${state.room.settings.mode === 'tournament' ? 'Éliminé' : 'À sec'}</span>`);

    let actionHTML = '';
    if (p.lastAction && !res) {
      const a = p.lastAction;
      const labels = { fold: 'Couché', check: 'Check', call: 'Suit', bet: 'Mise', raise: 'Relance', allin: 'All-in', sb: 'PB', bb: 'GB' };
      const amt = (a.type === 'bet' || a.type === 'raise') ? ' ' + chips(a.amount) : '';
      actionHTML = `<div class="seat-action ${a.type}">${labels[a.type] || a.type}${amt}</div>`;
    } else if (p.allIn && !res) {
      actionHTML = '<div class="seat-action allin">All-in</div>';
    }

    let resultHTML = '';
    if (res && winners.has(i)) {
      const w = res.winners.find(x => x.seat === i);
      resultHTML = `<div class="seat-result">+${chips(w.amount)}${w.description ? `<small>${esc(w.description)}</small>` : ''}</div>`;
    }
    const resultInBet = resultHTML;
    resultHTML = '';
    let handName = '';
    if (res && !res.byFold && res.hands && res.hands[i] && !winners.has(i) && p.cards && !isMe) {
      handName = `<div class="seat-handname">${esc(res.hands[i].description)}${res.hands2 && res.hands2[i] ? ' / ' + esc(res.hands2[i].description) : ''}</div>`;
    }
    let eqHTML = '';
    if (t.equities && t.equities[i] !== undefined && !res) {
      eqHTML = `<div class="seat-equity ${pos.x > 50 ? 'left' : 'right'}">${String(t.equities[i]).replace('.', ',')}%</div>`;
    }
    const b = bubbles.get(i);
    const bubbleHTML = b && b.until > Date.now() ? `<div class="bubble">${esc(b.text)}</div>` : '';

    const key = [p.id, p.name, p.avatar, p.stack, cardsHTML, tags.join(''), actionHTML, resultHTML, handName, eqHTML, bubbleHTML, chipsMode()].join('|');
    if (el.dataset.key !== key) {
      el.dataset.key = key;
      el.innerHTML = `
        ${cardsHTML}
        <div class="seat-plate">
          <div class="avatar" style="--c:${esc(p.color || '#555')}"><div class="ring"></div><span>${esc(p.avatar || '🙂')}</span></div>
          <div class="seat-info">
            <div class="seat-name">${esc(p.name)}</div>
            <div class="seat-stack ${p.stack === 0 ? 'zero' : ''}">${p.stack === 0 && p.allIn ? 'All-in' : chips(p.stack)}</div>
          </div>
          <div class="seat-tags">${tags.join('')}</div>
          ${actionHTML}
        </div>
        ${resultHTML}${handName}${eqHTML}${bubbleHTML}`;
    }

    // Mise devant le joueur (ou gain en fin de main)
    if (resultInBet) {
      betEl.classList.remove('hidden');
      betEl.classList.add('is-result');
      betEl.style.left = pos.bx + '%';
      betEl.style.top = pos.by + '%';
      if (betEl.dataset.key !== resultInBet) { betEl.dataset.key = resultInBet; betEl.innerHTML = resultInBet; }
    } else if (p.bet > 0 && !res) {
      betEl.classList.remove('is-result');
      betEl.classList.remove('hidden');
      betEl.style.left = pos.bx + '%';
      betEl.style.top = pos.by + '%';
      const bk = p.bet + chipsMode();
      if (betEl.dataset.key !== bk) {
        betEl.dataset.key = bk;
        betEl.innerHTML = chipStackHTML(p.bet) + `<span>${chips(p.bet)}</span>`;
      }
    } else {
      betEl.classList.add('hidden');
      betEl.dataset.key = '';
    }
  }
}

function canSitNow() {
  const r = state.room;
  if (r.settings.mode !== 'tournament' || r.status !== 'running') return true;
  return !state.you.eliminated && !!(r.tournament && r.tournament.lateReg);
}

function chipsMode() { return prefs.showBB ? 'bb' : 'c'; }

const CHIP_COLORS = ['#ecf0f1', '#e74c3c', '#2980b9', '#27ae60', '#222', '#8e44ad', '#f39c12'];
function chipStackHTML(amount) {
  const bb = (state.table.handBlinds || state.table.blinds).bb || 10;
  const ratio = amount / bb;
  const nChips = Math.max(1, Math.min(5, Math.ceil(Math.log2(ratio + 1))));
  const color = CHIP_COLORS[Math.min(CHIP_COLORS.length - 1, Math.floor(Math.log10(ratio * 2 + 1) * 2.2))];
  let h = '<div class="chip-stack">';
  for (let i = 0; i < nChips; i++) h += `<div class="chip" style="--cc:${color};bottom:${i * 0.18}em"></div>`;
  return h + '</div>';
}

/** Cartes gagnantes (toutes planches confondues, ou d'un tableau précis : 1 ou 2). */
function winningCardSet(board) {
  const res = state.table.results;
  if (!res || res.byFold || !res.hands) return null;
  const set = new Set();
  for (const pot of res.pots) {
    const b = pot.board || 1;
    if (board && b !== board) continue;
    const hands = b === 2 ? res.hands2 : res.hands;
    for (const w of pot.winners) {
      const h = hands && hands[w.seat];
      if (h) h.cards.forEach(c => set.add(c));
    }
  }
  return set;
}

// ------------------------------------------------------------ board & pots
function renderBoard() {
  renderBoard2();
  const t = state.table;
  const el = $('#board');
  const prevBoard = prevState && prevState.table.handId === t.handId ? prevState.table.board : [];
  const winCards = winningCardSet(1);
  const key = t.board.join(',') + '|' + (winCards ? [...winCards].join(',') : '') + '|' + t.handId + '|' + (t.rabbit || []).join(',');
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  let html = '';
  let newIdx = 0;
  const rabbit = t.rabbit || [];
  for (let i = 0; i < 5; i++) {
    const c = t.board[i];
    if (!c) {
      const rc = rabbit[i - t.board.length];
      if (rc) {
        html += cardHTML(rc, 'rabbit flip-in').replace('<div ', `<div style="animation-delay:${(i - t.board.length) * 150}ms" `);
      } else html += '<div class="slot"></div>';
      continue;
    }
    let extra = '';
    if (!prevBoard.includes(c) && el.dataset.rendered !== t.handId + ':' + c) {
      extra = 'flip-in';
    }
    if (winCards) extra += winCards.has(c) ? ' win' : ' dim';
    const delay = extra.includes('flip-in') ? ` style="animation-delay:${(newIdx++) * 120}ms"` : '';
    html += cardHTML(c, extra).replace('<div ', `<div${delay} `);
  }
  el.innerHTML = html;
  if (newIdx > 0) {
    for (let k = 0; k < newIdx; k++) setTimeout(() => sound.play('card'), k * 120);
  }
}

function renderBoard2() {
  const t = state.table;
  const el = $('#board2');
  if (!t.board2) { el.classList.add('hidden'); el.dataset.key = ''; return; }
  el.classList.remove('hidden');
  const prev = prevState && prevState.table.handId === t.handId && prevState.table.board2 ? prevState.table.board2 : [];
  const winCards = winningCardSet(2);
  const key = t.board2.join(',') + '|' + (winCards ? [...winCards].join(',') : '');
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  let html = '<span class="board-tag">2</span>';
  let k = 0;
  for (let i = 0; i < 5; i++) {
    const c = t.board2[i];
    if (!c) { html += '<div class="slot"></div>'; continue; }
    let extra = prev.includes(c) ? '' : 'flip-in';
    if (winCards) extra += winCards.has(c) ? ' win' : ' dim';
    html += cardHTML(c, extra).replace('<div ', `<div style="animation-delay:${(extra.includes('flip') ? k++ : 0) * 120}ms" `);
  }
  el.innerHTML = html;
  if (k) sound.play('card');
}

function renderPots() {
  const t = state.table;
  const el = $('#pots');
  let html = '';
  if (t.pots && t.pots.length) {
    t.pots.forEach((p, i) => {
      html += `<div class="pot ${i ? 'side' : ''}">${chipStackHTML(p.amount)}<span>${i ? '<small>Annexe </small>' : ''}${chips(p.amount)}</span></div>`;
    });
  }
  if (t.potTotal && (!t.pots.length || t.potTotal !== t.pots.reduce((s, p) => s + p.amount, 0))) {
    html += `<div class="pot side"><small>Total</small> ${chips(t.potTotal)}</div>`;
  }
  if (el.dataset.key !== html) { el.dataset.key = html; el.innerHTML = html; }
}

function renderDealer() {
  const t = state.table;
  const d = $('#dealer-btn');
  if (t.buttonSeat === null || t.buttonSeat < 0 || !t.seats[t.buttonSeat] && !t.handId) { d.classList.add('hidden'); return; }
  const pos = seatPos(t.buttonSeat);
  d.classList.remove('hidden');
  d.style.left = pos.dx + '%';
  d.style.top = pos.dy + '%';
}

function renderHandMsg() {
  const t = state.table;
  const el = $('#hand-msg');
  let msg = '';
  if (t.results && t.results.boards === 2) {
    const name = seat => esc(t.seats[seat] ? t.seats[seat].name : '?');
    const per = [1, 2].map(b => {
      const pots = t.results.pots.filter(p => p.board === b);
      const names = [...new Set(pots.flatMap(p => p.winners.map(w => w.seat)))].map(name);
      return `Tableau ${b} : ${names.join(' & ')}`;
    });
    msg = per.join(' · ');
  } else if (t.results) {
    const ws = t.results.winners;
    if (ws.length === 1) {
      const w = ws[0];
      const p = t.seats[w.seat];
      msg = `${p ? esc(p.name) : '?'} remporte ${chips(w.amount)}${w.description ? ' — ' + esc(w.description) : ''}`;
    } else if (ws.length > 1) {
      msg = 'Pot partagé : ' + ws.map(w => `${esc(t.seats[w.seat] ? t.seats[w.seat].name : '?')} (${chips(w.amount)})`).join(', ');
    }
  } else if (t.rit) {
    const votes = Object.entries(t.rit.votes).map(([seat, v]) => `${esc(t.seats[seat] ? t.seats[seat].name : '?')} ${v === true ? '✅' : v === false ? '❌' : '⏳'}`);
    msg = `🎲 Courir deux fois ? <small style="font-weight:500">${votes.join(' · ')}</small>`;
  } else if (t.runout) {
    msg = t.runTwice ? '🎲 On court deux fois !' : '🔥 All-in !';
  }
  if (el.dataset.key !== msg) {
    el.dataset.key = msg;
    el.innerHTML = msg;
    el.classList.remove('pop'); void el.offsetWidth; if (msg) el.classList.add('pop');
  }
}

// ------------------------------------------------------------ overlay central
function renderCenterOverlay() {
  const el = $('#center-overlay');
  const r = state.room;
  const t = state.table;
  const seated = t.seats.filter(Boolean);
  const host = state.members.find(m => m.isHost);
  let html = '';
  const handRunning = t.phase && t.phase !== 'complete';

  if (r.status === 'finished' && r.tournament && r.tournament.winner) {
    const lb = state.leaderboard;
    const byPlace = p => lb.find(x => x.place === p);
    const step = (p) => { const x = byPlace(p); return x ? `<div class="step p${p}"><div class="av">${esc(x.avatar)}</div><b>${esc(x.name)}</b><div class="block">${p}</div></div>` : ''; };
    html = `<h3>🏆 ${esc(r.tournament.winner.name)} remporte le tournoi !</h3>
      <div class="podium">${step(2)}${step(1)}${step(3)}</div>
      ${state.you.isHost ? '<div class="row"><button class="btn btn-gold" data-cmd="reset">Nouvelle partie</button></div>' : `<p>${host ? esc(host.name) : "L'hôte"} peut relancer une partie.</p>`}`;
  } else if (r.status === 'waiting') {
    const enough = seated.length >= 2;
    const mode = r.settings.mode === 'tournament' ? 'le tournoi' : 'la partie';
    html = `<h3>${seated.length ? `${seated.length} joueur${seated.length > 1 ? 's' : ''} à table` : 'Table ouverte !'}</h3>`;
    if (state.you.isHost) {
      html += `<p>${enough ? `Tout le monde est là ? Lance ${mode} !` : "Invite tes amis ou ajoute des bots (2 joueurs minimum)."}</p>
        <div class="row">
          <button class="btn btn-primary" data-cmd="start" ${enough ? '' : 'disabled'}>▶ Lancer ${mode}</button>
          <button class="btn" data-cmd="invite">🔗 Inviter</button>
          <button class="btn" data-cmd="addbot">🤖 Ajouter un bot</button>
        </div>`;
    } else {
      html += `<p>${state.you.seat === null ? 'Clique sur « S\'asseoir » pour prendre une place.' : 'Tu es assis.'} ${host ? esc(host.name) : "L'hôte"} lancera ${mode}.</p>`;
    }
  } else if (r.paused && !handRunning) {
    html = `<h3>⏸ Partie en pause</h3>${state.you.isHost ? '<div class="row"><button class="btn btn-primary" data-cmd="resume">▶ Reprendre</button></div>' : `<p>${host ? esc(host.name) : "L'hôte"} relancera la partie.</p>`}`;
  } else if (r.status === 'running' && !handRunning && !t.results) {
    const active = seated.filter(p => p.stack > 0 && !p.sittingOut);
    if (active.length < 2) {
      html = `<h3>En attente de joueurs…</h3><p>Il faut au moins 2 joueurs actifs.</p>
        ${state.you.isHost ? '<div class="row"><button class="btn" data-cmd="invite">🔗 Inviter</button><button class="btn" data-cmd="addbot">🤖 Ajouter un bot</button></div>' : ''}`;
    }
  }
  if (el.dataset.key !== html) {
    el.dataset.key = html;
    el.innerHTML = html;
  }
  el.classList.toggle('hidden', !html);
}

// ------------------------------------------------------------ ma main
function renderMyHand() {
  const el = $('#my-hand');
  const me = state.you.seat !== null ? state.table.seats[state.you.seat] : null;
  let html = '';
  if (!me) {
    html = state.you.eliminated
      ? '<span class="lbl">Spectateur</span><span class="val">Éliminé(e) 💀</span>'
      : '<span class="lbl">Spectateur</span><span class="sub">Choisis une place libre</span>';
  } else if (state.myHand) {
    const eq = state.table.equities && state.table.equities[me.seat] !== undefined ? ` · ${String(state.table.equities[me.seat]).replace('.', ',')}%` : '';
    html = `<span class="lbl">Ta main</span><span class="val">${esc(state.myHand.description)}${eq}</span>`;
  } else {
    html = `<span class="lbl">Tapis</span><span class="val">${chips(me.stack)}</span>`;
  }
  if (me) {
    const bb = state.table.blinds.bb;
    const la = state.legal;
    if (prefs.odds && la && !la.canCheck && la.toCall > 0) {
      // cote du pot : part du pot final qu'il faut payer pour suivre
      const call = Math.min(la.toCall, la.stack);
      const pct = Math.round(call / (la.pot + call) * 100);
      html += `<span class="sub odds" title="Tu paies ${chips(call)} pour un pot de ${chips(la.pot + call)} : suivre est rentable si tu gagnes plus de ${pct} % du temps">Cote du pot : <b>${pct} %</b></span>`;
    } else {
      html += `<span class="sub">${fmt(me.stack)} jetons · ${(me.stack / bb).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} BB</span>`;
    }
  }
  if (el.dataset.key !== html) { el.dataset.key = html; el.innerHTML = html; }
}

// ------------------------------------------------------------ actions
function renderActions() {
  const el = $('#actions');
  const t = state.table;
  const meSeat = state.you.seat;
  const me = meSeat !== null ? t.seats[meSeat] : null;
  const legal = state.legal;
  const zone = $('#action-zone');

  // Pré-actions invalidées par un changement de rue / de main
  if (preAction && (preAction.handId !== t.handId || preAction.street !== t.street)) preAction = null;
  if (preAction && preAction.type === 'call' && me && t.currentBet - me.bet !== preAction.amount && !legal) preAction = null;

  // Exécution automatique d'une pré-action
  if (legal && preAction) {
    const pa = preAction; preAction = null;
    let cmd = null;
    if (pa.type === 'checkfold') cmd = legal.canCheck ? { type: 'check' } : { type: 'fold' };
    else if (pa.type === 'check' && legal.canCheck) cmd = { type: 'check' };
    else if (pa.type === 'call' && (legal.toCall === pa.amount || legal.canCheck)) cmd = { type: legal.canCheck ? 'check' : 'call' };
    else if (pa.type === 'callany') cmd = { type: legal.canCheck ? 'check' : 'call' };
    if (cmd) { sendAction(cmd); return; }
  }

  let key, html;
  const myVote = t.rit && meSeat !== null && t.rit.votes[meSeat] !== undefined ? t.rit.votes[meSeat] : undefined;
  if (myVote === null) {
    key = 'rit' + t.handId;
    html = `<span class="info-line" style="color:var(--gold);font-weight:700">🎲 Tout le monde est all-in. Courir deux fois ?</span>
      <button class="btn btn-primary act-btn" data-cmd="rit-yes">Oui, 2 tableaux<small>chaque tableau = ½ pot</small></button>
      <button class="btn act-btn" data-cmd="rit-no">Non, 1 seul</button>`;
  } else if (!me) {
    key = 'spect' + state.room.status + state.you.eliminated;
    const canSit = canSitNow();
    html = `<span class="info-line">${state.room.status === 'running' ? (canSit ? 'Tu regardes la partie. Assieds-toi sur une place libre pour jouer.' : 'Tu regardes la fin du tournoi. Encourage les survivants dans le chat !') : ''}</span>`;
  } else if (legal) {
    key = 'legal' + JSON.stringify(legal) + t.handId + t.street + chipsMode();
    html = legalActionsHTML(legal, me);
  } else {
    const parts = [];
    const handRunning = t.phase && t.phase !== 'complete';
    if (state.you.canRebuy) {
      parts.push(`<button class="btn btn-gold act-btn" data-cmd="rebuy">Se recaver<small>${fmt(state.room.settings.startingStack)} jetons</small></button>`);
    }
    if (handRunning && me.inHand && !me.folded && !me.allIn) {
      const toCall = Math.min(t.currentBet - me.bet, me.stack);
      const opts = [['checkfold', toCall > 0 ? 'Se coucher' : 'Check / Coucher']];
      if (toCall === 0) opts.push(['check', 'Check']);
      if (toCall > 0) opts.push(['call', `Suivre ${chips(toCall)}`]);
      opts.push(['callany', 'Suivre tout']);
      parts.push('<div class="pre-actions">' + opts.map(([v, l]) => {
        const on = preAction && preAction.type === v;
        return `<label class="${on ? 'on' : ''}"><input type="checkbox" data-pre="${v}" data-amt="${toCall}" ${on ? 'checked' : ''}>${l}</label>`;
      }).join('') + '</div>');
    }
    if (t.canRabbit && t.results && t.results.byFold) {
      parts.push('<button class="btn btn-small" data-cmd="rabbit" title="Voir les cartes qui seraient sorties">🐇 Et si…</button>');
    }
    if (t.results && me.inHand && me.cards && !t.seats[meSeat].shown && (t.results.byFold || me.folded)) {
      parts.push('<button class="btn btn-small" data-cmd="show">👀 Montrer mes cartes</button>');
    }
    if (me.sittingOut && me.stack > 0) {
      parts.push('<button class="btn btn-primary act-btn" data-cmd="back">Je reviens !</button>');
    } else if (!me.sittingOut && !handRunning && me.stack > 0 && state.room.status === 'running') {
      parts.push('<span class="info-line">Prochaine main dans un instant…</span>');
    }
    parts.push(`<div style="display:flex;gap:6px;margin-left:8px">
      ${!me.sittingOut && me.stack > 0 ? '<button class="btn btn-small btn-ghost" data-cmd="sitout" title="Ne plus recevoir de cartes">☕ Pause</button>' : ''}
      <button class="btn btn-small btn-ghost" data-cmd="stand" title="Quitter ta place">🚪 Se lever</button>
    </div>`);
    html = parts.join('');
    key = 'idle' + html;
  }
  if (actionsKey !== key) {
    actionsKey = key;
    el.classList.remove('raise-open');
    el.innerHTML = html;
    if (legal) bindRaise(legal);
  }
  zone.classList.toggle('my-turn', !!legal);
}

function legalActionsHTML(la, me) {
  const t = state.table;
  const bb = (t.handBlinds || t.blinds).bb;
  let h = '';
  h += `<button class="btn btn-danger act-btn" data-act="fold">Se coucher<span class="k">F</span></button>`;
  if (la.canCheck) h += `<button class="btn btn-blue act-btn" data-act="check">Check<span class="k">C</span></button>`;
  else h += `<button class="btn btn-primary act-btn" data-act="call">${la.toCall >= la.stack ? 'Tapis' : 'Suivre'}<small>${chips(la.toCall)}</small><span class="k">C</span></button>`;
  if (la.canRaise) {
    const verb = la.isBet ? 'Miser' : 'Relancer';
    const onlyAllIn = la.minRaiseTo >= la.maxRaiseTo;
    if (onlyAllIn) {
      h += `<button class="btn btn-gold act-btn" data-act="raise" data-amount="${la.maxRaiseTo}">Tapis<small>${chips(la.maxRaiseTo)}</small><span class="k">R</span></button>`;
    } else {
      const presets = [];
      const potAfterCall = la.pot + la.toCall;
      const add = (label, v) => {
        v = Math.round(v);
        if (v < la.minRaiseTo || v > la.maxRaiseTo) return;
        if (presets.some(p => p[1] === v)) return;
        presets.push([label, v]);
      };
      if (t.street === 'preflop' && la.currentBet === bb) {
        add('2,5 BB', bb * 2.5); add('3 BB', bb * 3); add('4 BB', bb * 4);
      } else {
        add('Min', la.minRaiseTo);
      }
      add('½ Pot', la.currentBet + potAfterCall * 0.5);
      add('¾ Pot', la.currentBet + potAfterCall * 0.75);
      add('Pot', la.currentBet + potAfterCall);
      presets.push(['Tapis', la.maxRaiseTo]);
      const step = Math.max(1, Math.round((t.handBlinds || t.blinds).sb));
      h += `<div class="raise-box">
        <div class="raise-presets">${presets.map(([l, v]) => `<button type="button" data-preset="${v}">${l}</button>`).join('')}</div>
        <div class="raise-row">
          <input type="range" id="raise-range" min="${la.minRaiseTo}" max="${la.maxRaiseTo}" step="${step}" value="${la.minRaiseTo}">
          <input type="number" id="raise-input" min="${la.minRaiseTo}" max="${la.maxRaiseTo}" value="${la.minRaiseTo}">
        </div>
      </div>
      <button class="btn btn-gold act-btn" data-act="raise" id="raise-btn">${verb}<small id="raise-lbl">${chips(la.minRaiseTo)}</small><span class="k">R</span></button>`;
    }
  }
  if (state.you.timeBank >= 5 && state.table.turn && state.table.turn.remaining !== null) {
    h += `<button class="btn btn-small btn-ghost" data-cmd="timebank" title="Temps de réflexion supplémentaire">⏳ +${Math.min(30, state.you.timeBank)} s</button>`;
  }
  void me;
  return h;
}

function bindRaise(la) {
  const range = $('#raise-range');
  const input = $('#raise-input');
  const lbl = $('#raise-lbl');
  const btn = $('#raise-btn');
  if (!range) return;
  const setV = (v, from) => {
    v = Math.max(la.minRaiseTo, Math.min(la.maxRaiseTo, Math.round(Number(v) || 0)));
    if (from !== 'range') range.value = v;
    if (from !== 'input') input.value = v;
    lbl.textContent = chips(v);
    btn.dataset.amount = v;
    btn.firstChild.textContent = v >= la.maxRaiseTo ? 'Tapis' : (la.isBet ? 'Miser' : 'Relancer');
  };
  range.addEventListener('input', () => setV(range.value, 'range'));
  input.addEventListener('input', () => {
    const v = Number(input.value);
    if (v >= la.minRaiseTo && v <= la.maxRaiseTo) setV(v, 'input');
  });
  input.addEventListener('change', () => setV(input.value));
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); setV(input.value); btn.click(); } });
  $$('.raise-presets button').forEach(b => b.addEventListener('click', () => setV(b.dataset.preset)));
  setV(la.minRaiseTo);
}

function isNarrow() { return window.matchMedia('(max-width: 760px), (max-height: 480px) and (orientation: landscape)').matches; }

function sendAction(cmd) {
  const la = state && state.legal;
  if (!la) return;
  if (cmd.type === 'fold' && la.canCheck && !cmd.force) {
    // éviter de se coucher alors qu'on peut checker
    confirmFold();
    return;
  }
  actionsKey = '';
  $('#actions').innerHTML = '<span class="info-line">…</span>';
  emit('action', { type: cmd.type, amount: cmd.amount }).then(r => {
    if (!r.ok) { toast(r.error || 'Action refusée', true); actionsKey = ''; render(); }
  });
}

function confirmFold() {
  openModal(`<h2>Se coucher ?</h2><p>Tu peux checker gratuitement. Tu veux vraiment te coucher ?</p>
    <div class="modal-actions"><button class="btn" id="cf-check">Checker</button><button class="btn btn-danger" id="cf-fold">Me coucher</button></div>`, box => {
    $('#cf-check', box).onclick = () => { closeModal(); sendAction({ type: 'check' }); };
    $('#cf-fold', box).onclick = () => { closeModal(); sendAction({ type: 'fold', force: true }); };
  });
}

// Délégation des clics
document.addEventListener('click', e => {
  const sit = e.target.closest('[data-sit]');
  if (sit) { act('seat:take', { seat: Number(sit.dataset.sit) }); return; }
  const a = e.target.closest('[data-act]');
  if (a) {
    // Sur mobile : le 1er appui sur « Relancer » ouvre le panneau de mise
    const acts = $('#actions');
    if (a.dataset.act === 'raise' && $('.raise-box', acts) && isNarrow() && !acts.classList.contains('raise-open')) {
      acts.classList.add('raise-open');
      return;
    }
    sound.play('pop');
    sendAction({ type: a.dataset.act, amount: a.dataset.amount ? Number(a.dataset.amount) : undefined });
    return;
  }
  const c = e.target.closest('[data-cmd]');
  if (c) { runCmd(c.dataset.cmd, c.dataset); return; }
});

document.addEventListener('change', e => {
  const pre = e.target.closest('[data-pre]');
  if (pre) {
    const t = state.table;
    preAction = pre.checked ? { type: pre.dataset.pre, amount: Number(pre.dataset.amt), handId: t.handId, street: t.street } : null;
    actionsKey = '';
    renderActions();
  }
});

async function runCmd(cmd, data) {
  switch (cmd) {
    case 'start': return act('host:start');
    case 'resume': return act('host:pause', { value: false });
    case 'invite': return openInvite();
    case 'addbot': return act('host:addBot');
    case 'share-summary': return shareSummary();
    case 'reset': return act('host:reset');
    case 'rebuy': return act('rebuy');
    case 'show': return act('show');
    case 'rabbit': return act('rabbit');
    case 'rit-yes': return act('rit', { yes: true });
    case 'rit-no': return act('rit', { yes: false });
    case 'back': return act('sitout', { value: false });
    case 'sitout': return act('sitout', { value: true }, 'Tu passes les prochaines mains. Clique « Je reviens » pour rejouer.');
    case 'stand': return act('seat:leave');
    case 'timebank': return act('timebank');
    case 'kick': {
      const m = state.members.find(x => x.id === data.id);
      if (m && confirm(`Exclure ${m.name} de la table ?`)) act('host:kick', { id: data.id });
      return;
    }
    case 'host': {
      const m = state.members.find(x => x.id === data.id);
      if (m && confirm(`Donner le rôle d'hôte à ${m.name} ?`)) act('host:transfer', { id: data.id });
      return;
    }
    case 'stack': {
      const row = state.leaderboard.find(x => x.id === data.id);
      const v = prompt(`Nouveau tapis pour ${row ? row.name : 'ce joueur'} :`, row ? row.stack : '');
      if (v !== null && v !== '') act('host:stack', { id: data.id, amount: Number(v) });
      return;
    }
    case 'settings': return openHostSettings();
    case 'prefs': return openPrefs();
    case 'rankings': return openRankings();
    case 'pause': return act('host:pause', { value: !state.room.paused });
    default:
  }
}

// =====================================================================
// Raccourcis clavier
// =====================================================================
document.addEventListener('keydown', e => {
  if (!state || $('#game').classList.contains('hidden')) return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
  if (!$('#modal').classList.contains('hidden')) return;
  const la = state.legal;
  const k = e.key.toLowerCase();
  if (k === 'enter' && !la) { $('#chat-input').focus(); e.preventDefault(); return; }
  if (!la) return;
  if (k === 'f') sendAction({ type: 'fold' });
  else if (k === 'c' || k === ' ') { e.preventDefault(); sendAction({ type: la.canCheck ? 'check' : 'call' }); }
  else if (k === 'r') {
    const btn = $('#raise-btn') || $('[data-act=raise]');
    if (btn) btn.click();
  } else if (k === 'arrowup' || k === 'arrowdown') {
    const r = $('#raise-range');
    if (r) {
      e.preventDefault();
      r.value = Number(r.value) + (k === 'arrowup' ? 1 : -1) * Number(r.step) * (e.shiftKey ? 10 : 1);
      r.dispatchEvent(new Event('input'));
    }
  }
});

// =====================================================================
// Effets (sons, animations)
// =====================================================================
function onFx(e) {
  if (!state) return;
  switch (e.kind) {
    case 'deal': {
      const n = state.table.seats.filter(Boolean).length;
      for (let i = 0; i < Math.min(n * 2, 14); i++) setTimeout(() => sound.play('deal'), i * 60);
      break;
    }
    case 'action': {
      const map = { fold: 'fold', check: 'check', call: 'call', bet: 'bet', raise: 'bet', allin: 'allin' };
      sound.play(map[e.type] || 'call');
      if (e.type === 'allin') {
        const p = state.table.seats[e.seat];
        if (p && e.amount > 0) flyChipsFromSeat(e.seat, 6);
      } else if (e.amount > 0) flyChipsFromSeat(e.seat, e.type === 'call' ? 2 : 4);
      break;
    }
    case 'street': break;
    case 'turn': break;
    case 'win': onWinFx(e); break;
    case 'react': showReaction(e); break;
    case 'level': sound.play('level'); toast(`⬆ Les blindes augmentent ! Niveau ${e.level}`); break;
    case 'bust': toast(`💀 ${e.name} est éliminé(e) (${e.place}e)`); break;
    case 'tournamentEnd': setTimeout(() => { sound.play('bigwin'); confetti(); banner('🏆 ' + e.winner); }, 600); break;
    case 'show': sound.play('card'); break;
    case 'rabbit': sound.play('pop'); break;
    default:
  }
}

function onWinFx(e) {
  const mine = e.winners.some(w => state.table.seats[w.seat] && state.table.seats[w.seat].id === state.you.id);
  const big = e.winners.some(w => /Quinte flush|Carré/.test(w.description || ''));
  setTimeout(() => {
    sound.play(big ? 'bigwin' : (mine ? 'win' : 'call'));
    for (const w of e.winners) flyChipsToSeat(w.seat, Math.min(12, 4 + Math.floor(Math.log2(w.amount + 1))));
    if (big) {
      const d = e.winners.find(w => /Quinte flush|Carré/.test(w.description || '')).description;
      banner(d + ' !');
      confetti();
    } else if (mine && !e.byFold) {
      confetti(40);
    }
  }, 350);
}

function elCenter(el) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}

function potCenter() {
  const pots = $('#pots');
  if (pots && pots.children.length) return elCenter(pots);
  return elCenter($('#board'));
}

function flyChip(from, to, delay = 0) {
  const c = document.createElement('div');
  c.className = 'fly-chip';
  c.style.left = (from.x - 8) + 'px';
  c.style.top = (from.y - 8) + 'px';
  $('#fx-layer').appendChild(c);
  const dx = to.x - from.x + (Math.random() - 0.5) * 16;
  const dy = to.y - from.y + (Math.random() - 0.5) * 10;
  const anim = c.animate([
    { transform: 'translate(0,0) scale(1)', opacity: 1 },
    { transform: `translate(${dx}px, ${dy}px) scale(.9)`, opacity: 0.9 },
  ], { duration: 420, delay, easing: 'cubic-bezier(.3,.7,.4,1)', fill: 'forwards' });
  anim.onfinish = () => c.remove();
}

function flyChipsFromSeat(seat, n) {
  const seatEl = $(`.seat[data-seat="${seat}"] .seat-plate`);
  const betEl = $(`.bet[data-bet="${seat}"]`);
  if (!seatEl) return;
  const from = elCenter(seatEl);
  // la mise sera affichée après le rendu : on vise sa position
  requestAnimationFrame(() => {
    const to = betEl && !betEl.classList.contains('hidden') ? elCenter(betEl) : potCenter();
    for (let i = 0; i < n; i++) flyChip(from, to, i * 35);
  });
}

function flyChipsToSeat(seat, n) {
  const seatEl = $(`.seat[data-seat="${seat}"] .seat-plate`);
  if (!seatEl) return;
  const from = elCenter($('#board'));
  const to = elCenter(seatEl);
  for (let i = 0; i < n; i++) flyChip(from, to, i * 45);
}

/** Les mises rejoignent le pot quand une rue se termine. */
function animateCollect() {
  if (!prevState || !state) return;
  const a = prevState.table, b = state.table;
  if (a.handId !== b.handId) return;
  if (a.street === b.street && !(b.results && !a.results)) return;
  for (const p of a.seats) {
    if (!p || !p.bet) continue;
    const betEl = $(`.bet[data-bet="${p.seat}"]`);
    if (!betEl) continue;
    const pos = seatPos(p.seat);
    const wrap = $('#table-wrap').getBoundingClientRect();
    const from = { x: wrap.left + wrap.width * pos.bx / 100, y: wrap.top + wrap.height * pos.by / 100 };
    const to = potCenter();
    for (let i = 0; i < 3; i++) flyChip(from, to, i * 40);
  }
}

function showReaction(e) {
  let anchor = null;
  if (e.seat !== null && e.seat !== undefined) anchor = $(`.seat[data-seat="${e.seat}"] .avatar`);
  const pt = anchor ? elCenter(anchor) : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
  const el = document.createElement('div');
  el.className = 'float-emoji';
  el.textContent = e.emoji;
  el.style.left = pt.x + 'px';
  el.style.top = (pt.y - 20) + 'px';
  $('#fx-layer').appendChild(el);
  setTimeout(() => el.remove(), 2300);
  if (e.seat === null && e.name) addChat({ system: true, text: `${e.name} ${e.emoji}`, ts: Date.now() }, false);
}

function banner(text) {
  const el = document.createElement('div');
  el.className = 'big-banner';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 2300);
}

function confetti(n = 90) {
  const colors = ['#e8c66a', '#2ecc71', '#e74c3c', '#3498db', '#fff', '#9b59b6'];
  for (let i = 0; i < n; i++) {
    const c = document.createElement('div');
    c.className = 'confetti';
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = (1.8 + Math.random() * 1.8) + 's';
    c.style.animationDelay = (Math.random() * 0.5) + 's';
    c.style.transform = `rotate(${Math.random() * 360}deg)`;
    $('#fx-layer').appendChild(c);
    setTimeout(() => c.remove(), 4200);
  }
}

// ------------------------------------------------------------ c'est ton tour
function handleTurnAlert() {
  const t = state.table;
  const myTurn = !!state.legal;
  const key = myTurn ? `${t.handId}:${t.street}:${t.log.length}` : null;
  if (myTurn && key !== lastTurnAlert) {
    lastTurnAlert = key;
    sound.play('turn');
    const zone = $('#action-zone');
    zone.classList.remove('your-turn-flash'); void zone.offsetWidth; zone.classList.add('your-turn-flash');
    if (document.hidden) {
      document.title = '🔔 À toi de jouer !';
      if (navigator.vibrate) navigator.vibrate(200);
    }
  }
  if (!myTurn) lastTurnAlert = null;
  if (!document.hidden || !myTurn) document.title = state.room.settings.name + ' · Poker entre potes ♠';
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && state) document.title = state.room.settings.name + ' · Poker entre potes ♠'; });

// ------------------------------------------------------------ boucle d'animation (minuteur)
function frame() {
  requestAnimationFrame(frame);
  if (!state || $('#game').classList.contains('hidden')) return;
  const turn = state.table.turn;
  $$('.seat .avatar .ring').forEach(r => { if (!r.closest('.acting')) r.style.removeProperty('--p'); });
  if (turn && turn.remaining !== null && turn.total) {
    const elapsed = turn.paused ? 0 : performance.now() - stateAt;
    const left = Math.max(0, turn.remaining - elapsed);
    const p = Math.max(0, Math.min(1, left / turn.total));
    const ring = $(`.seat[data-seat="${turn.seat}"] .ring`);
    if (ring) {
      ring.style.setProperty('--p', p.toFixed(4));
      ring.style.setProperty('--rc', p > 0.5 ? '#2ecc71' : p > 0.25 ? '#f1c40f' : '#e74c3c');
    }
    if (state.legal) {
      const s = Math.ceil(left / 1000);
      if (s <= 5 && s > 0 && s !== tickSecond) { tickSecond = s; sound.play('tick'); }
    }
  } else if (turn && turn.remaining === null) {
    const ring = $(`.seat[data-seat="${turn.seat}"] .ring`);
    if (ring) { ring.style.setProperty('--p', 1); ring.style.setProperty('--rc', '#e8c66a'); }
  }
  // minuteur de niveau (tournoi) : rafraîchi une fois par seconde
  const now = Math.floor(performance.now() / 1000);
  if (now !== frame.lastSec) { frame.lastSec = now; if (state.room.tournament) renderLevelBox(); }
}

// =====================================================================
// Barre latérale : chat, mains, classement, joueurs
// =====================================================================
function initSidebar() {
  $$('.tabs button[data-tab]').forEach(b => b.addEventListener('click', () => selectTab(b.dataset.tab)));
  $('#btn-sidebar').addEventListener('click', () => {
    $('#sidebar').classList.toggle('open');
    if ($('#sidebar').classList.contains('open')) { unread = 0; updateBadge(); }
  });
  $('#sidebar-close').addEventListener('click', () => $('#sidebar').classList.remove('open'));
  $('#chat-form').addEventListener('submit', e => {
    e.preventDefault();
    const i = $('#chat-input');
    const text = i.value.trim();
    if (!text) return;
    i.value = '';
    act('chat', { text });
  });
  const emojis = ['👍', '😂', '😮', '😡', '😭', '🔥', '🤡', '👏', '🙏', '💩', '🎉', '🤑', '😎', '🤔', '🍀', '🐟'];
  $('#reactions').innerHTML = emojis.map(e => `<button data-emoji="${e}" title="Réaction">${e}</button>`).join('');
  $('#reactions').addEventListener('click', e => {
    const b = e.target.closest('[data-emoji]');
    if (b) emit('react', { emoji: b.dataset.emoji });
  });
  $('#btn-history-refresh').addEventListener('click', loadHistory);
  $('#history').addEventListener('click', e => {
    const b = e.target.closest('[data-replay]');
    if (!b) return;
    e.preventDefault(); e.stopPropagation();
    openReplay(Number(b.dataset.replay));
  });
  $('#btn-history-dl').addEventListener('click', downloadHistory);
}

function selectTab(tab) {
  $$('.tabs button[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  $$('.tab-panel').forEach(p => p.classList.toggle('active', p.dataset.panel === tab));
  if (tab === 'hands') loadHistory();
  if (tab === 'chat') { unread = 0; updateBadge(); scrollChat(); }
  renderSidebar();
}
function activeTab() { const b = $('.tabs button.active'); return b ? b.dataset.tab : 'chat'; }

function addChat(msg, live) {
  const log = $('#chat-log');
  const div = document.createElement('div');
  if (msg.system) {
    div.className = 'msg sys';
    div.textContent = msg.text;
  } else {
    div.className = 'msg';
    div.innerHTML = `<span class="who" style="color:${esc(msg.from.color || '#fff')}">${esc(msg.from.avatar || '')} ${esc(msg.from.name)}</span>${esc(msg.text)}<span class="t">${timeStr(msg.ts)}</span>`;
    if (live) {
      if (msg.seat !== null && msg.seat !== undefined) {
        bubbles.set(msg.seat, { text: msg.text, until: Date.now() + 4500 });
        if (state) renderSeats();
        setTimeout(() => { if (state) renderSeats(); }, 4600);
      }
      if (state && msg.from.id !== state.you.id) sound.play('chat');
    }
  }
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  log.appendChild(div);
  while (log.children.length > 200) log.firstChild.remove();
  if (atBottom || !live) scrollChat();
  const sidebarVisible = window.innerWidth > 1100 || $('#sidebar').classList.contains('open');
  if (live && !msg.system && (!sidebarVisible || activeTab() !== 'chat')) { unread++; updateBadge(); }
}
function scrollChat() { const log = $('#chat-log'); log.scrollTop = log.scrollHeight; }
function updateBadge() {
  const b = $('#chat-badge');
  b.textContent = unread > 9 ? '9+' : unread;
  b.classList.toggle('hidden', !unread);
}

function renderSidebar() {
  const tab = activeTab();
  if (tab === 'ranking') renderRanking();
  if (tab === 'players') renderPlayers();
  if (tab === 'hands') renderCurrentLog();
  // historique rafraîchi en fin de main
  if (tab === 'hands' && state.table.results && (!prevState || !prevState.table.results)) setTimeout(loadHistory, 300);
}

function renderCurrentLog() {
  const el = $('#current-log');
  const log = state.table.log || [];
  const html = log.length ? `<div class="log-title">Main en cours</div><div class="log-block"><div class="lines" style="padding-top:8px">${log.map(l => `<div>${logLineHTML(l)}</div>`).join('')}</div></div>` : '';
  if (el.dataset.key !== html) { el.dataset.key = html; el.innerHTML = html; }
}

async function loadHistory() {
  const r = await emit('history');
  if (!r.ok) return;
  historyCache = r.history || [];
  const el = $('#history');
  if (!historyCache.length) { el.innerHTML = '<p class="muted">Aucune main jouée pour le moment.</p>'; return; }
  el.innerHTML = '<div class="log-title">Mains précédentes</div>' + historyCache.map((h, i) => {
    const w = h.winners.map(x => `${esc(x.name)} +${fmt(x.amount)}`).join(', ');
    return `<details class="log-block" ${i === 0 ? '' : ''}>
      <summary><span><b>#${h.id}</b> ${w}</span><span class="muted">${h.replay ? `<button class="replay-btn" data-replay="${h.id}" title="Revoir la main">▶ Revoir</button>` : ''}${timeStr(h.at)}</span></summary>
      <div class="lines">${h.mine ? `<div class="mine-line">Tes cartes : ${logLineHTML('[' + h.mine.join(' ') + ']')}</div>` : ''}${h.log.map(l => `<div>${logLineHTML(l)}</div>`).join('')}</div>
    </details>`;
  }).join('');
}

// ------------------------------------------------------------ replay
let replayTimer = null;

async function openReplay(id) {
  const r = await emit('replay', { id });
  if (!r.ok) return toast(r.error || 'Replay indisponible', true);
  const rp = r.replay;
  const snaps = rp.snaps || [];
  if (!snaps.length) return toast('Replay indisponible', true);
  const n = rp.maxSeats || 9;
  const bySeat = new Map(rp.players.map(p => [p.seat, p]));
  const meP = rp.players.find(p => p.me);
  const anchor = meP ? meP.seat : 0;
  let idx = 0;
  // étape de départ : après la distribution (dernière blinde payée)
  const firstAct = snaps.findIndex(x => / paie la grosse blinde/.test(x.t));
  if (firstAct >= 0) idx = firstAct;

  const posOf = seat => {
    const k = ((seat - anchor) % n + n) % n;
    const a = Math.PI / 2 + (k / n) * Math.PI * 2;
    return { x: 50 + Math.cos(a) * 42, y: 50 + Math.sin(a) * 40 };
  };
  const betPosOf = seat => {
    const k = ((seat - anchor) % n + n) % n;
    const a = Math.PI / 2 + (k / n) * Math.PI * 2;
    return { x: 50 + Math.cos(a) * 25, y: 50 + Math.sin(a) * 22 };
  };

  const draw = box => {
    const sn = snaps[idx];
    const pot = sn.p.reduce((s, x) => s + x.tb - x.bt, 0) - (sn.w || 0);
    const seatsHTML = sn.p.map(x => {
      const info = bySeat.get(x.s) || { name: '?', avatar: '🙂' };
      const pos = posOf(x.s);
      const cards = x.c || (info.me && info.cards) || null;
      const hole = cards ? cards.map(c => cardHTML(c)).join('') : cardHTML(null) + cardHTML(null);
      const btn = x.s === rp.button ? '<span class="rp-dealer">D</span>' : '';
      const betHTML = x.bt > 0 ? (() => { const b = betPosOf(x.s); return `<div class="rp-bet" style="left:${b.x}%;top:${b.y}%">${fmt(x.bt)}</div>`; })() : '';
      const won = sn.w > 0 && (rp.winners || []).some(w => w.name === info.name);
      return `<div class="rp-seat ${x.f ? 'folded' : ''} ${info.me ? 'me' : ''} ${won ? 'won' : ''}" style="left:${pos.x}%;top:${pos.y}%">
          <div class="rp-cards">${hole}</div>
          <div class="rp-plate">${btn}<span class="rp-av">${esc(info.avatar || '🙂')}</span><span class="rp-name">${esc(info.name)}</span><span class="rp-stack">${x.a && x.st === 0 ? 'Tapis' : fmt(x.st)}</span></div>
        </div>${betHTML}`;
    }).join('');
    const board = (sn.b || []).map(c => cardHTML(c)).join('');
    const board2 = sn.b2 && sn.b2.length ? `<div class="rp-board two">${sn.b2.map(c => cardHTML(c)).join('')}</div>` : '';
    $('#rp-table', box).innerHTML = `<div class="rp-center">
        <div class="rp-board">${board}</div>${board2}
        ${pot > 0 ? `<div class="rp-pot">Pot : ${fmt(pot)}</div>` : ''}
      </div>${seatsHTML}`;
    $('#rp-line', box).innerHTML = logLineHTML(sn.t);
    $('#rp-step', box).textContent = `${idx + 1} / ${snaps.length}`;
    $('#rp-progress', box).style.width = `${((idx + 1) / snaps.length) * 100}%`;
    $('#rp-play', box).textContent = replayTimer ? '⏸' : '▶';
  };

  openModal(`<h2>🎬 Replay — main n°${rp.id}</h2>
    <div class="rp-table" id="rp-table"></div>
    <div class="rp-line" id="rp-line"></div>
    <div class="rp-bar"><div id="rp-progress"></div></div>
    <div class="rp-controls">
      <button class="btn btn-small" data-rp="first" title="Début">⏮</button>
      <button class="btn btn-small" data-rp="prev" title="Précédent (←)">◀</button>
      <button class="btn btn-small btn-gold" data-rp="play" id="rp-play" title="Lecture / pause (Espace)">▶</button>
      <button class="btn btn-small" data-rp="next" title="Suivant (→)">▶▶</button>
      <button class="btn btn-small" data-rp="last" title="Fin">⏭</button>
      <span class="muted" id="rp-step"></span>
    </div>`, box => {
    const stop = () => { if (replayTimer) { clearInterval(replayTimer); replayTimer = null; } };
    const go = (v, keep) => { if (!keep) stop(); idx = Math.max(0, Math.min(snaps.length - 1, v)); draw(box); };
    const play = () => {
      if (replayTimer) { stop(); draw(box); return; }
      if (idx >= snaps.length - 1) idx = 0;
      replayTimer = setInterval(() => {
        if (idx >= snaps.length - 1) { stop(); draw(box); return; }
        go(idx + 1, true);
      }, 1100);
      draw(box);
    };
    box.addEventListener('click', e => {
      const b = e.target.closest('[data-rp]'); if (!b) return;
      const a = b.dataset.rp;
      if (a === 'first') go(0); else if (a === 'prev') go(idx - 1); else if (a === 'next') go(idx + 1);
      else if (a === 'last') go(snaps.length - 1); else if (a === 'play') play();
    });
    box.tabIndex = -1;
    box.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft') { go(idx - 1); e.preventDefault(); }
      else if (e.key === 'ArrowRight') { go(idx + 1); e.preventDefault(); }
      else if (e.key === ' ') { play(); e.preventDefault(); }
      if (e.key !== 'Escape') e.stopPropagation();
    });
    draw(box);
    box.focus();
    play();
  }, { wide: true });
}

function downloadHistory() {
  if (!historyCache.length) return toast('Rien à télécharger pour le moment.');
  const txt = historyCache.slice().reverse().map(h => (h.mine ? [`(Tes cartes : ${h.mine.join(' ')})`] : []).concat(h.log).join('\n')).join('\n\n');
  const blob = new Blob([txt], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `poker-${state.room.id}-mains.txt`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function renderRanking() {
  const el = $('#ranking');
  const lb = state.leaderboard;
  const cash = state.room.settings.mode === 'cash';
  if (!lb.length) { el.innerHTML = '<p class="muted">Le classement apparaîtra dès que des joueurs seront assis.</p>'; return; }
  let html = `<table class="rank-table"><thead><tr><th>#</th><th>Joueur</th><th class="num">Tapis</th>${cash ? '<th class="num">+/-</th><th class="num">Cav.</th>' : ''}<th class="num">Mains</th></tr></thead><tbody>`;
  lb.forEach((r, i) => {
    const pos = cash ? i + 1 : (r.place || i + 1);
    html += `<tr>
      <td>${pos === 1 ? '🥇' : pos === 2 ? '🥈' : pos === 3 ? '🥉' : pos}</td>
      <td><span class="rank-name">${esc(r.avatar || '')} ${esc(r.name)}${r.eliminated ? ' 💀' : ''}</span></td>
      <td class="num">${fmt(r.stack)}</td>
      ${cash ? `<td class="num ${r.net > 0 ? 'pos' : r.net < 0 ? 'neg' : ''}">${r.net > 0 ? '+' : ''}${fmt(r.net)}</td><td class="num">${r.buyIns}</td>` : ''}
      <td class="num">${r.hands}</td>
    </tr>`;
  });
  html += '</tbody></table>';
  // faits marquants
  const withHands = lb.filter(r => r.hands >= 5);
  const facts = [];
  const big = lb.slice().sort((a, b) => b.biggestPot - a.biggestPot)[0];
  if (big && big.biggestPot) facts.push(['Plus gros pot', `${esc(big.name)} · ${fmt(big.biggestPot)}`]);
  const best = lb.filter(r => r.bestCategory >= 0).sort((a, b) => b.bestCategory - a.bestCategory)[0];
  if (best) facts.push(['Meilleure main', `${esc(best.name)} · ${esc(best.bestHand)}`]);
  if (withHands.length) {
    const loose = withHands.slice().sort((a, b) => b.vpip / b.hands - a.vpip / a.hands)[0];
    facts.push(['Le plus joueur', `${esc(loose.name)} · ${Math.round(loose.vpip / loose.hands * 100)}% VPIP`]);
    const aggro = withHands.slice().sort((a, b) => b.pfr / b.hands - a.pfr / a.hands)[0];
    facts.push(['Le plus agressif', `${esc(aggro.name)} · ${Math.round(aggro.pfr / aggro.hands * 100)}% relance`]);
    const rock = withHands.slice().sort((a, b) => a.vpip / a.hands - b.vpip / b.hands)[0];
    facts.push(['Le plus serré', `${esc(rock.name)} · ${Math.round(rock.vpip / rock.hands * 100)}% VPIP`]);
    const winner = withHands.slice().sort((a, b) => b.won - a.won)[0];
    facts.push(['Le plus de pots', `${esc(winner.name)} · ${winner.won}`]);
  }
  if (facts.length) html += '<div class="stat-cards">' + facts.map(([k, v]) => `<div class="stat-card">${k}<b>${v}</b></div>`).join('') + '</div>';
  html += `<div class="row" style="margin-top:12px"><button class="btn btn-small" data-cmd="share-summary">📋 Partager le bilan</button></div>`;
  html += `<p class="muted" style="font-size:.75rem;margin-top:12px">VPIP : % de mains où le joueur a mis de l'argent volontairement préflop.</p>`;
  if (el.dataset.key !== html) { el.dataset.key = html; el.innerHTML = html; }
}

function summaryText() {
  const lb = state.leaderboard;
  const cash = state.room.settings.mode === 'cash';
  const date = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const lines = [`♠♥ Poker entre potes — ${state.room.settings.name} (${date}) ♦♣`, ''];
  lb.filter(r => r.hands > 0 || r.seated).forEach((r, i) => {
    const pos = cash ? i + 1 : (r.place || i + 1);
    const medal = pos === 1 ? '🥇' : pos === 2 ? '🥈' : pos === 3 ? '🥉' : `${pos}.`;
    const val = cash ? `${r.net > 0 ? '+' : ''}${fmt(r.net)}` : (r.eliminated ? `éliminé(e) ${r.place ? '(' + r.place + 'e)' : ''}` : `${fmt(r.stack)} jetons`);
    lines.push(`${medal} ${r.name}${r.isBot ? ' 🤖' : ''} : ${val}`);
  });
  const big = lb.slice().sort((a, b) => b.biggestPot - a.biggestPot)[0];
  const best = lb.filter(r => r.bestCategory >= 0).sort((a, b) => b.bestCategory - a.bestCategory)[0];
  if (big && big.biggestPot) { lines.push(''); lines.push(`💰 Plus gros pot : ${big.name} (${fmt(big.biggestPot)})`); }
  if (best) lines.push(`🃏 Meilleure main : ${best.name} — ${best.bestHand}`);
  const hands = state.table.handNumber || Math.max(0, ...lb.map(r => r.hands));
  if (hands) lines.push(`🔁 ${hands} main${hands > 1 ? 's jouées' : ' jouée'}`);
  return lines.join('\n');
}

async function shareSummary() {
  const text = summaryText();
  if (navigator.share && matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ text }); return; } catch { /* annulé */ }
  }
  try { await navigator.clipboard.writeText(text); toast('Bilan copié : colle-le dans ton groupe ! 📋'); }
  catch {
    openModal(`<h2>📋 Bilan de la partie</h2><textarea readonly style="width:100%;height:220px">${esc(text)}</textarea>`);
  }
}

function renderPlayers() {
  const el = $('#players');
  const isHost = state.you.isHost;
  let html = '';
  if (isHost) {
    const r = state.room;
    html += `<div class="host-box"><b>👑 Tu es l'hôte</b>
      <div class="row">
        ${r.status !== 'running' ? `<button class="btn btn-small btn-primary" data-cmd="start">▶ Lancer</button>` : `<button class="btn btn-small" data-cmd="pause">${r.paused ? '▶ Reprendre' : '⏸ Pause'}</button>`}
        <button class="btn btn-small" data-cmd="addbot">🤖 + Bot</button>
        <button class="btn btn-small" data-cmd="settings">⚙ Réglages</button>
        <button class="btn btn-small" data-cmd="invite">🔗 Inviter</button>
        <button class="btn btn-small btn-ghost" data-cmd="reset" title="Remet tous les tapis à zéro">🔄 Nouvelle partie</button>
      </div></div>`;
  }
  const seated = state.members.filter(m => m.seated);
  const others = state.members.filter(m => !m.seated);
  const row = m => {
    const seat = state.table.seats.find(s => s && s.id === m.id);
    const sub = m.seated ? `${fmt(seat ? seat.stack : 0)} jetons${seat && seat.sittingOut ? ' · absent' : ''}` : 'Spectateur';
    let actions = '';
    if (isHost && m.id !== state.you.id) {
      if (m.seated) actions += `<button class="btn btn-small btn-ghost" data-cmd="stack" data-id="${m.id}" title="Modifier le tapis">💰</button>`;
      if (!m.isBot) actions += `<button class="btn btn-small btn-ghost" data-cmd="host" data-id="${m.id}" title="Donner le rôle d'hôte">👑</button>`;
      actions += `<button class="btn btn-small btn-ghost" data-cmd="kick" data-id="${m.id}" title="${m.isBot ? 'Retirer' : 'Exclure'}">✕</button>`;
    } else if (isHost && m.seated) {
      actions += `<button class="btn btn-small btn-ghost" data-cmd="stack" data-id="${m.id}" title="Modifier le tapis">💰</button>`;
    }
    return `<div class="player-row"><span class="pav">${esc(m.avatar)}</span>
      <span class="pname"><span class="dot ${m.connected ? 'on' : ''}"></span> ${esc(m.name)}${m.isHost ? ' 👑' : ''}${m.isBot ? ' 🤖' : ''}${m.id === state.you.id ? ' <span class="muted">(toi)</span>' : ''}<small>${sub}</small></span>
      <span class="pact">${actions}</span></div>`;
  };
  html += `<div class="section-title">À table (${seated.length}/${state.table.maxSeats})</div>` + seated.map(row).join('');
  if (others.length) html += `<div class="section-title">Spectateurs (${others.length})</div>` + others.map(row).join('');
  html += `<div class="row" style="margin-top:10px;display:flex;gap:6px;flex-wrap:wrap"><button class="btn btn-small" data-cmd="prefs">🎨 Mes préférences</button><button class="btn btn-small" data-cmd="rankings">🃏 Classement des mains</button><button class="btn btn-small" data-cmd="invite">🔗 Lien d'invitation</button></div>`;
  html += `<div class="section-title">Raccourcis clavier</div>
    <div class="help-keys"><kbd>F</kbd> se coucher · <kbd>C</kbd>/<kbd>Espace</kbd> check/suivre · <kbd>R</kbd> miser/relancer · <kbd>↑</kbd><kbd>↓</kbd> ajuster la mise · <kbd>Entrée</kbd> chat</div>`;
  if (el.dataset.key !== html) { el.dataset.key = html; el.innerHTML = html; }
}

// =====================================================================
// Modales
// =====================================================================
function openModal(html, onMount, opts = {}) {
  const m = $('#modal');
  $('#modal-content').innerHTML = html;
  m.classList.remove('hidden');
  $('.modal-box', m).classList.toggle('wide', !!opts.wide);
  $('#modal-close').classList.toggle('hidden', !!opts.noClose);
  m.dataset.noclose = opts.noClose ? '1' : '';
  if (onMount) onMount($('#modal-content'));
}
function closeModal() {
  if (replayTimer) { clearInterval(replayTimer); replayTimer = null; }
  $('#modal').classList.add('hidden'); $('#modal-content').innerHTML = '';
}
$('#modal-close').addEventListener('click', closeModal);
$('#modal').addEventListener('click', e => { if (e.target.id === 'modal' && !$('#modal').dataset.noclose) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').classList.contains('hidden') && !$('#modal').dataset.noclose) closeModal(); });

function inviteUrl() { return `${location.origin}/t/${state ? state.room.id : roomId}`; }

function openInvite(justCreated) {
  const url = inviteUrl();
  openModal(`
    <h2>${justCreated ? 'Table créée ! 🎉' : 'Inviter des amis'}</h2>
    <p>Envoie ce lien à tes amis : ils arriveront directement à ta table.</p>
    <div class="invite-link"><input id="inv-url" readonly value="${esc(url)}"><button class="btn btn-gold" id="inv-copy">Copier</button></div>
    <p class="muted">Ou donne-leur simplement le code : <b style="font-family:monospace;font-size:1.3rem;color:var(--gold);letter-spacing:.15em">${esc(state ? state.room.id : roomId)}</b></p>
    <div class="modal-actions">
      ${navigator.share ? '<button class="btn" id="inv-share">📤 Partager…</button>' : ''}
      <button class="btn btn-primary" id="inv-ok">${justCreated ? "C'est parti !" : 'OK'}</button>
    </div>
    ${justCreated ? '<p class="muted" style="font-size:.85rem;margin-top:14px">💡 Clique sur « S\'asseoir » pour prendre une place, ajoute des bots si vous êtes peu nombreux, puis lance la partie.</p>' : ''}
  `, box => {
    $('#inv-copy', box).onclick = () => copy(url);
    $('#inv-ok', box).onclick = closeModal;
    const sh = $('#inv-share', box);
    if (sh) sh.onclick = () => navigator.share({ title: 'Viens jouer au poker !', text: 'Rejoins ma table de poker :', url }).catch(() => {});
    $('#inv-url', box).addEventListener('focus', e => e.target.select());
  });
}

function copy(text) {
  const done = () => toast('Lien copié ! 📋');
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
  else fallbackCopy(text, done);
}
function fallbackCopy(text, done) {
  const ta = document.createElement('textarea');
  ta.value = text; document.body.appendChild(ta); ta.select();
  try { document.execCommand('copy'); done(); } catch { toast('Copie impossible, sélectionne le lien à la main.', true); }
  ta.remove();
}

function openHostSettings() {
  const s = state.room.settings;
  openModal(`<h2>⚙ Réglages de la table</h2>
    <form class="settings-form" id="hs-form">${settingsFormHTML(s, { lockMode: state.room.status === 'running' })}</form>
    <p class="muted" style="font-size:.85rem">Les changements de blindes et de jeu s'appliquent à la prochaine main.${state.room.tournament ? ' En tournoi, les blindes suivent la structure des niveaux.' : ''}</p>
    <div class="modal-actions"><button class="btn" id="hs-cancel">Annuler</button><button class="btn btn-primary" id="hs-save">Enregistrer</button></div>`, box => {
    const form = $('#hs-form', box);
    bindSettingsForm(form);
    if (state.room.status === 'running') form.dataset.mode = s.mode;
    $('#hs-cancel', box).onclick = closeModal;
    $('#hs-save', box).onclick = async () => {
      const ns = readSettingsForm(form, s);
      const r = await act('host:settings', { settings: ns });
      if (r.ok) { closeModal(); toast('Réglages enregistrés ✔'); }
    };
  });
}

function openPrefs() {
  openModal(`<h2>🎛 Préférences</h2>
    <label class="field check" style="flex-direction:row;align-items:center;gap:10px"><input type="checkbox" id="pf-sound" ${sound.isEnabled() ? 'checked' : ''}><span>Effets sonores</span></label>
    <label class="field check" style="flex-direction:row;align-items:center;gap:10px"><input type="checkbox" id="pf-4c" ${prefs.fourColor ? 'checked' : ''}><span>Jeu 4 couleurs (♦ bleu, ♣ vert)</span></label>
    <label class="field check" style="flex-direction:row;align-items:center;gap:10px"><input type="checkbox" id="pf-bb" ${prefs.showBB ? 'checked' : ''}><span>Afficher les montants en grosses blindes (BB)</span></label>
    <label class="field check" style="flex-direction:row;align-items:center;gap:10px"><input type="checkbox" id="pf-odds" ${prefs.odds ? 'checked' : ''}><span>Afficher la cote du pot quand je dois suivre</span></label>
    <div class="field"><span>Couleur du tapis</span><div class="swatches" id="pf-felt">${FELTS.map(([k, c]) => `<div class="swatch ${prefs.felt === k ? 'active' : ''}" data-v="${k}" style="background:${c}"></div>`).join('')}</div></div>
    <div class="field"><span>Dos des cartes</span><div class="swatches" id="pf-back">${BACKS.map(([k, c]) => `<div class="swatch ${prefs.back === k ? 'active' : ''}" data-v="${k}" style="background:repeating-linear-gradient(45deg, rgba(255,255,255,.15) 0 4px, transparent 4px 8px), ${c}"></div>`).join('')}</div></div>
    <div class="field"><span>Mon avatar</span><div class="avatar-picker" id="pf-av"></div></div>
    <div class="section-title">Raccourcis clavier</div>
    <div class="help-keys"><kbd>F</kbd> se coucher · <kbd>C</kbd> ou <kbd>Espace</kbd> check/suivre · <kbd>R</kbd> miser/relancer · <kbd>↑</kbd><kbd>↓</kbd> ajuster la mise (<kbd>Maj</kbd> = ×10) · <kbd>Entrée</kbd> écrire dans le chat</div>
    <div class="modal-actions"><button class="btn btn-primary" id="pf-ok">OK</button></div>`, box => {
    $('#pf-sound', box).onchange = e => { sound.setEnabled(e.target.checked); renderTopbar(); };
    $('#pf-4c', box).onchange = e => { prefs.fourColor = e.target.checked; LS.set('prefs', prefs); applyTheme(); };
    const bindSw = (id, key) => $(id, box).addEventListener('click', e => {
      const sw = e.target.closest('.swatch'); if (!sw) return;
      prefs[key] = sw.dataset.v; LS.set('prefs', prefs); applyTheme();
      $$('.swatch', $(id, box)).forEach(x => x.classList.toggle('active', x === sw));
    });
    bindSw('#pf-felt', 'felt'); bindSw('#pf-back', 'back');
    $('#pf-odds', box).onchange = e => { prefs.odds = e.target.checked; LS.set('prefs', prefs); render(); };
    $('#pf-bb', box).onchange = e => { prefs.showBB = e.target.checked; LS.set('prefs', prefs); actionsKey = ''; render(); };
    renderAvatarPicker($('#pf-av', box), profile.avatar, a => {
      profile.avatar = a; LS.set('avatar', a);
      emit('profile', { avatar: a });
    });
    $('#pf-ok', box).onclick = closeModal;
  });
}

function openRankings() {
  const H = [
    ['Quinte flush royale', 'As, Roi, Dame, Valet, 10 de la même couleur', ['As', 'Ks', 'Qs', 'Js', 'Ts']],
    ['Quinte flush', '5 cartes qui se suivent, de la même couleur', ['9h', '8h', '7h', '6h', '5h']],
    ['Carré', '4 cartes de même valeur', ['Qc', 'Qd', 'Qh', 'Qs', '7d'], 4],
    ['Full', 'Un brelan + une paire', ['Kh', 'Kd', 'Ks', '4c', '4h']],
    ['Couleur', '5 cartes de la même couleur', ['Ad', 'Jd', '8d', '6d', '2d']],
    ['Suite (quinte)', '5 cartes qui se suivent (l\'As peut être en bas : A-2-3-4-5)', ['Tc', '9d', '8s', '7h', '6c']],
    ['Brelan', '3 cartes de même valeur', ['7s', '7h', '7d', 'Kc', '2s'], 3],
    ['Double paire', 'Deux paires différentes', ['Jh', 'Js', '4d', '4c', 'Ah'], 4],
    ['Paire', '2 cartes de même valeur', ['Ah', 'Ad', 'Ks', '9c', '3h'], 2],
    ['Carte haute', 'Rien de tout ça : la plus haute carte compte', ['Ac', 'Jd', '8h', '5s', '3c'], 1],
  ];
  openModal(`<h2>🃏 Classement des mains</h2>
    <p class="muted" style="margin-top:-6px">De la plus forte à la plus faible. On joue la meilleure combinaison de 5 cartes parmi tes 2 cartes et les 5 du tableau.</p>
    <div class="rankings">${H.map(([name, desc, cards, used], i) => `
      <div class="rk"><span class="n">${i + 1}</span><div class="cards">${cards.map((c, k) => cardHTML(c, used && k >= used ? 'dim' : '')).join('')}</div>
      <div><b>${name}</b><small>${desc}</small></div></div>`).join('')}
    </div>
    <p class="muted" style="font-size:.85rem">À égalité de combinaison, ce sont les cartes restantes (les « kickers ») qui départagent. Si tout est identique, le pot est partagé.</p>
    <div class="modal-actions"><button class="btn btn-primary" id="rk-ok">Compris !</button></div>`, box => {
    $('#rk-ok', box).onclick = closeModal;
  });
}

// =====================================================================
// Toasts
// =====================================================================
function toast(text, err) {
  const el = document.createElement('div');
  el.className = 'toast' + (err ? ' err' : '');
  el.textContent = text;
  $('#toasts').appendChild(el);
  setTimeout(() => el.remove(), 3100);
}

// =====================================================================
// Démarrage
// =====================================================================
function initGameUi() {
  $('#btn-home').addEventListener('click', () => {
    if (state && state.you.seat !== null && state.table.phase && state.table.phase !== 'complete' && !confirm('Quitter la table ? Ta place sera conservée un moment.')) return;
    leaveRoom();
  });
  $('#room-code-box').addEventListener('click', () => openInvite());
  $('#btn-sound').addEventListener('click', () => { sound.setEnabled(!sound.isEnabled()); renderTopbar(); });
  $('#btn-prefs').addEventListener('click', openPrefs);
  $('#btn-help').addEventListener('click', openRankings);
  $('#btn-settings').addEventListener('click', openHostSettings);
  $('#btn-pause').addEventListener('click', () => runCmd('pause'));
  window.addEventListener('resize', () => { if (state) { layout(); renderSeats(); renderDealer(); } });
  initSidebar();
  requestAnimationFrame(frame);
}

initHome();
initGameUi();
connect();
const initialRoom = routeFromUrl();
if (initialRoom) {
  showScreen('game');
  ensureProfileThen(() => {
    roomId = initialRoom;
    if (socket.connected) joinRoom(initialRoom);
    // sinon : rejoint automatiquement à la connexion
  });
} else {
  showScreen('home');
}
