// Effets sonores synthétisés (Web Audio) : aucun fichier à télécharger.
let ctx = null;
let master = null;
let enabled = localStorage.getItem('poker.sound') !== 'off';

function ac() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = 0.55;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

// Débloque l'audio au premier geste de l'utilisateur
['pointerdown', 'keydown'].forEach(ev => window.addEventListener(ev, () => ac(), { once: true, passive: true }));

function noiseBuffer(c, dur) {
  const len = Math.floor(c.sampleRate * dur);
  const b = c.createBuffer(1, len, c.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

function noise({ dur = 0.08, freq = 2000, q = 1, type = 'bandpass', gain = 0.5, delay = 0, attack = 0.002 }) {
  const c = ac(); if (!c) return;
  const t = c.currentTime + delay;
  const src = c.createBufferSource();
  src.buffer = noiseBuffer(c, dur + 0.05);
  const f = c.createBiquadFilter();
  f.type = type; f.frequency.value = freq; f.Q.value = q;
  const g = c.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(f); f.connect(g); g.connect(master);
  src.start(t); src.stop(t + dur + 0.05);
}

function tone({ freq = 440, dur = 0.15, type = 'sine', gain = 0.3, delay = 0, attack = 0.005, slide = 0 }) {
  const c = ac(); if (!c) return;
  const t = c.currentTime + delay;
  const o = c.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(freq, t);
  if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t + dur);
  const g = c.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + attack);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(master);
  o.start(t); o.stop(t + dur + 0.02);
}

function chipClick(delay = 0, pitch = 1) {
  tone({ freq: 3200 * pitch, dur: 0.035, type: 'triangle', gain: 0.12, delay });
  noise({ dur: 0.04, freq: 5000 * pitch, q: 3, gain: 0.25, delay });
}

const SOUNDS = {
  deal() { noise({ dur: 0.09, freq: 1800, q: 0.7, gain: 0.35, type: 'bandpass' }); },
  card() { noise({ dur: 0.12, freq: 2400, q: 0.6, gain: 0.3 }); noise({ dur: 0.05, freq: 900, q: 1, gain: 0.2, delay: 0.05 }); },
  check() {
    noise({ dur: 0.06, freq: 350, q: 2, type: 'lowpass', gain: 0.9 });
    noise({ dur: 0.06, freq: 350, q: 2, type: 'lowpass', gain: 0.9, delay: 0.12 });
  },
  fold() { noise({ dur: 0.25, freq: 1200, q: 0.5, gain: 0.25, attack: 0.05 }); },
  call() { for (let i = 0; i < 3; i++) chipClick(i * 0.055, 1 - i * 0.05); },
  bet() { for (let i = 0; i < 5; i++) chipClick(i * 0.045, 1.05 - i * 0.04); },
  allin() {
    for (let i = 0; i < 10; i++) chipClick(i * 0.035, 1.1 - i * 0.03);
    tone({ freq: 110, dur: 0.6, type: 'sawtooth', gain: 0.08, delay: 0.05, slide: 0.7 });
  },
  turn() {
    tone({ freq: 880, dur: 0.18, gain: 0.18 });
    tone({ freq: 1318.5, dur: 0.3, gain: 0.16, delay: 0.12 });
  },
  tick() { tone({ freq: 1500, dur: 0.04, type: 'square', gain: 0.05 }); },
  win() {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => tone({ freq: f, dur: 0.35, type: 'triangle', gain: 0.16, delay: i * 0.09 }));
    for (let i = 0; i < 8; i++) chipClick(0.35 + i * 0.04, 0.9 + Math.random() * 0.2);
  },
  bigwin() {
    const notes = [392, 523.25, 659.25, 783.99, 1046.5, 1318.5];
    notes.forEach((f, i) => tone({ freq: f, dur: 0.5, type: 'triangle', gain: 0.17, delay: i * 0.1 }));
    for (let i = 0; i < 16; i++) chipClick(0.5 + i * 0.035, 0.85 + Math.random() * 0.3);
  },
  lose() { tone({ freq: 300, dur: 0.4, type: 'triangle', gain: 0.12, slide: 0.6 }); },
  chat() { tone({ freq: 1200, dur: 0.06, gain: 0.07 }); tone({ freq: 1600, dur: 0.08, gain: 0.06, delay: 0.06 }); },
  pop() { tone({ freq: 600, dur: 0.08, gain: 0.12, slide: 1.8 }); },
  level() { [659, 784, 988].forEach((f, i) => tone({ freq: f, dur: 0.2, type: 'square', gain: 0.06, delay: i * 0.12 })); },
};

export function play(name) {
  if (!enabled) return;
  try { const fn = SOUNDS[name]; if (fn) fn(); } catch (e) { /* audio indisponible */ }
}

export function setEnabled(v) {
  enabled = v;
  localStorage.setItem('poker.sound', v ? 'on' : 'off');
  if (v) ac();
}
export function isEnabled() { return enabled; }
