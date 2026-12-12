// Petits utilitaires partagés côté client
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export const AVATARS = ['🦊', '🐻', '🐼', '🐸', '🦁', '🐯', '🐨', '🐙', '🦉', '🐵', '🦄', '🐲', '🐧', '🦈', '🐺', '🐮', '🐷', '🐔', '🦖', '🐝'];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const nf = new Intl.NumberFormat('fr-FR');
export function fmt(n) { return nf.format(Math.round(n || 0)); }

const SUIT_SYM = { s: '♠', h: '♥', d: '♦', c: '♣' };
const RANK_TXT = { T: '10' };

export function cardHTML(c, extra = '') {
  if (!c) return `<div class="card back ${extra}"></div>`;
  const r = c[0], s = c[1];
  const red = s === 'h' || s === 'd';
  const rank = RANK_TXT[r] || r;
  return `<div class="card ${s} ${red ? 'red' : ''} ${extra}" data-card="${c}"><span class="cr">${rank}</span><span class="cs">${SUIT_SYM[s]}</span><span class="cbig">${SUIT_SYM[s]}</span></div>`;
}

export function miniCard(c) {
  const s = c[1];
  const red = s === 'h' || s === 'd';
  return `<span class="mini-card ${s} ${red ? 'red' : ''}">${RANK_TXT[c[0]] || c[0]}${SUIT_SYM[s]}</span>`;
}

/** Remplace les cartes "[As Kd]" d'une ligne de log par des mini-cartes. */
export function logLineHTML(line) {
  return esc(line).replace(/\[([2-9TJQKA][shdc](?: [2-9TJQKA][shdc])*)\]/g, (m, cards) => cards.split(' ').map(miniCard).join(''));
}

export function timeStr(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

export function mmss(ms) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function randomToken() {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return [...a].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ------------------------------------------------------------------ réglages

export const PRESETS = {
  classic: { mode: 'cash', variant: 'holdem', limit: 'nl', startingStack: 1000, smallBlind: 5, bigBlind: 10, ante: 0, turnTime: 30, allowRebuy: true, maxSeats: 9 },
  turbo: { mode: 'tournament', variant: 'holdem', limit: 'nl', startingStack: 1500, smallBlind: 10, bigBlind: 20, ante: 0, turnTime: 20, blindLevelMinutes: 5, lateRegLevels: 2, maxSeats: 9 },
  tournament: { mode: 'tournament', variant: 'holdem', limit: 'nl', startingStack: 5000, smallBlind: 25, bigBlind: 50, ante: 0, turnTime: 30, blindLevelMinutes: 12, lateRegLevels: 3, maxSeats: 9 },
};

function seg(name, value, options) {
  return `<div class="seg" data-seg="${name}">${options.map(([v, l]) =>
    `<button type="button" data-v="${v}" class="${String(value) === String(v) ? 'active' : ''}">${l}</button>`).join('')}</div>`;
}

export function settingsFormHTML(s, opts = {}) {
  const lockMode = opts.lockMode;
  return `
    <label class="field full"><span>Nom de la table</span><input name="name" maxlength="40" value="${esc(s.name || 'Table entre potes')}"></label>
    <div class="field full"><span>Format</span>${lockMode ? `<div class="muted">${s.mode === 'tournament' ? 'Tournoi' : 'Partie libre'} (modifiable entre deux parties)</div>` : seg('mode', s.mode, [['cash', 'Partie libre'], ['tournament', 'Tournoi']])}</div>
    <div class="field full"><span>Jeu</span>${seg('game', s.variant + '-' + s.limit, [['holdem-nl', "Texas Hold'em No-Limit"], ['holdem-pl', 'Hold\'em Pot-Limit'], ['omaha-pl', 'Omaha Pot-Limit']])}</div>
    <label class="field"><span>Tapis de départ</span><input name="startingStack" type="number" min="10" step="10" value="${s.startingStack}"></label>
    <label class="field"><span>Places à table</span>
      <select name="maxSeats">${[2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => `<option value="${n}" ${n === s.maxSeats ? 'selected' : ''}>${n} joueurs</option>`).join('')}</select>
    </label>
    <label class="field"><span>Petite blinde</span><input name="smallBlind" type="number" min="1" value="${s.smallBlind}"></label>
    <label class="field"><span>Grosse blinde</span><input name="bigBlind" type="number" min="2" value="${s.bigBlind}"></label>
    <label class="field"><span>Ante</span><input name="ante" type="number" min="0" value="${s.ante || 0}"></label>
    <label class="field"><span>Temps par coup</span>
      <select name="turnTime">${[[10, '10 s'], [15, '15 s'], [20, '20 s'], [30, '30 s'], [45, '45 s'], [60, '1 min'], [120, '2 min'], [0, 'Illimité']].map(([v, l]) => `<option value="${v}" ${v === s.turnTime ? 'selected' : ''}>${l}</option>`).join('')}</select>
    </label>
    <div class="cash-only full" style="display:contents">
      <label class="field check"><input type="checkbox" name="allowRebuy" ${s.allowRebuy !== false ? 'checked' : ''}><span>Recaves autorisées (quand un joueur n'a plus de jetons)</span></label>
    </div>
    <label class="field check"><input type="checkbox" name="runItTwice" ${s.runItTwice !== false ? 'checked' : ''}><span>Proposer de « courir deux fois » quand tout le monde est all-in (run it twice)</span></label>
    <div class="tourn-only" style="display:contents">
      <label class="field"><span>Durée des niveaux</span>
        <select name="blindLevelMinutes">${[3, 5, 8, 10, 12, 15, 20, 30].map(v => `<option value="${v}" ${v === (s.blindLevelMinutes || 10) ? 'selected' : ''}>${v} min</option>`).join('')}</select>
      </label>
      <label class="field"><span>Inscription tardive</span>
        <select name="lateRegLevels">${[[0, 'Non'], [1, 'Niveau 1'], [2, "Jusqu'au niv. 2"], [3, "Jusqu'au niv. 3"], [5, "Jusqu'au niv. 5"]].map(([v, l]) => `<option value="${v}" ${v === (s.lateRegLevels ?? 3) ? 'selected' : ''}>${l}</option>`).join('')}</select>
      </label>
      <p class="hint">Les blindes augmentent automatiquement à chaque niveau (×1,5 environ). Le dernier joueur avec des jetons gagne.</p>
    </div>
  `;
}

export function bindSettingsForm(form) {
  const update = () => {
    const mode = form.dataset.mode;
    form.querySelectorAll('.cash-only').forEach(e => { e.style.display = mode === 'tournament' ? 'none' : 'contents'; });
    form.querySelectorAll('.tourn-only').forEach(e => { e.style.display = mode === 'tournament' ? 'contents' : 'none'; });
  };
  form.querySelectorAll('.seg').forEach(sg => {
    const active = sg.querySelector('.active');
    if (active) form.dataset[sg.dataset.seg] = active.dataset.v;
    sg.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      sg.querySelectorAll('button').forEach(x => x.classList.toggle('active', x === b));
      form.dataset[sg.dataset.seg] = b.dataset.v;
      update();
    });
  });
  // la grosse blinde suit la petite blinde
  const sb = form.querySelector('[name=smallBlind]');
  const bb = form.querySelector('[name=bigBlind]');
  sb.addEventListener('input', () => { const v = Number(sb.value); if (v > 0) bb.value = v * 2; });
  update();
}

export function readSettingsForm(form, base = {}) {
  const fd = new FormData(form);
  const s = Object.assign({}, base);
  s.name = fd.get('name');
  if (form.dataset.mode) s.mode = form.dataset.mode;
  if (form.dataset.game) {
    const [variant, limit] = form.dataset.game.split('-');
    s.variant = variant; s.limit = limit;
  }
  for (const k of ['startingStack', 'maxSeats', 'smallBlind', 'bigBlind', 'ante', 'turnTime', 'blindLevelMinutes', 'lateRegLevels']) {
    if (fd.has(k)) s[k] = Number(fd.get(k));
  }
  s.allowRebuy = !!form.querySelector('[name=allowRebuy]')?.checked;
  s.runItTwice = !!form.querySelector('[name=runItTwice]')?.checked;
  return s;
}
