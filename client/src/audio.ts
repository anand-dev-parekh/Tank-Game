/**
 * All audio is synthesized with the Web Audio API: no sample files.
 * Music is an original 4-bar loop split into layers. Layer 0 plays whenever a
 * battle is on; layers 1–8 fade in while an enemy archetype that owns that
 * layer is alive (see `layer` in shared/src/archetypes.ts).
 */

const BPM = 116;
const STEP = 60 / BPM / 4; // 16th note
const BAR = 16;
const LOOP = BAR * 4;

// Chord roots per bar (MIDI): D, Bb, C, A — a minor-key loop.
const ROOTS = [50, 46, 48, 45];
const CHORDS = [[0, 3, 7], [0, 4, 7], [0, 4, 7], [0, 3, 7]]; // minor / major / major / minor

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);

type Voice = (ctx: AudioContext, out: AudioNode, t: number, step: number) => void;

export class Audio {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfxBus!: GainNode;
  private musicBus!: GainNode;
  private layers: GainNode[] = [];
  private noiseBuf!: AudioBuffer;
  private nextStepTime = 0;
  private step = 0;
  private scheduler: ReturnType<typeof setInterval> | null = null;
  private wantLayers = new Set<number>();
  muted = localStorage.getItem('rr-muted') === '1';
  private playing = false;

  /** Must be called from a user gesture. */
  unlock() {
    if (this.ctx) { void this.ctx.resume(); return; }
    const ctx = (this.ctx = new AudioContext());
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.8;
    this.master.connect(ctx.destination);
    const comp = ctx.createDynamicsCompressor();
    comp.connect(this.master);
    this.sfxBus = ctx.createGain(); this.sfxBus.gain.value = 0.7; this.sfxBus.connect(comp);
    this.musicBus = ctx.createGain(); this.musicBus.gain.value = 0.32; this.musicBus.connect(comp);
    for (let i = 0; i <= 8; i++) {
      const g = ctx.createGain(); g.gain.value = 0; g.connect(this.musicBus); this.layers.push(g);
    }
    const len = ctx.sampleRate;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  toggleMute() {
    this.muted = !this.muted;
    localStorage.setItem('rr-muted', this.muted ? '1' : '0');
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.8, this.ctx.currentTime, 0.05);
  }

  // ---------------- Music ----------------
  setMusic(playing: boolean, layers: number[]) {
    if (!this.ctx) return;
    this.wantLayers = new Set(layers);
    if (playing) this.wantLayers.add(0);
    const now = this.ctx.currentTime;
    this.layers.forEach((g, i) => g.gain.setTargetAtTime(this.wantLayers.has(i) && playing ? 1 : 0, now, 0.35));
    if (playing && !this.playing) {
      this.playing = true;
      this.step = 0;
      this.nextStepTime = now + 0.1;
      this.scheduler ??= setInterval(() => this.schedule(), 25);
    } else if (!playing && this.playing) {
      this.playing = false;
      setTimeout(() => { if (!this.playing && this.scheduler) { clearInterval(this.scheduler); this.scheduler = null; } }, 1200);
    }
  }

  private schedule() {
    const ctx = this.ctx!;
    while (this.nextStepTime < ctx.currentTime + 0.12) {
      const s = this.step % LOOP;
      VOICES.forEach((v, i) => v(ctx, this.layers[i], this.nextStepTime, s));
      this.nextStepTime += STEP;
      this.step++;
    }
  }

  /** Short original stingers for phase changes. */
  jingle(kind: 'start' | 'clear' | 'fail' | 'over' | 'win') {
    if (!this.ctx) return;
    const seqs: Record<string, [number, number][]> = {
      start: [[62, 0], [65, 0.12], [69, 0.24], [74, 0.36], [69, 0.6], [74, 0.72]],
      clear: [[67, 0], [71, 0.1], [74, 0.2], [79, 0.3], [78, 0.55], [79, 0.7], [83, 0.85]],
      fail: [[69, 0], [68, 0.18], [67, 0.36], [62, 0.6]],
      over: [[62, 0], [61, 0.25], [60, 0.5], [55, 0.8], [50, 1.1]],
      win: [[60, 0], [64, 0.12], [67, 0.24], [72, 0.36], [67, 0.55], [72, 0.67], [76, 0.79], [79, 1.0]],
    };
    const t0 = this.ctx.currentTime + 0.05;
    for (const [m, dt] of seqs[kind]) {
      tone(this.ctx, this.sfxBus, t0 + dt, mtof(m), 0.22, 'square', 0.12);
      tone(this.ctx, this.sfxBus, t0 + dt, mtof(m - 12), 0.22, 'triangle', 0.12);
    }
  }

  // ---------------- Sound effects ----------------
  private noise(t: number, dur: number, gain: number, filter: BiquadFilterType, freq: number, endFreq?: number) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource(); src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter(); f.type = filter; f.frequency.setValueAtTime(freq, t);
    if (endFreq) f.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    src.connect(f).connect(g).connect(this.sfxBus);
    src.start(t, Math.random() * 0.5); src.stop(t + dur + 0.05);
  }
  private sweep(t: number, f0: number, f1: number, dur: number, type: OscillatorType, gain: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.sfxBus); o.start(t); o.stop(t + dur + 0.02);
  }

  sfx(kind: 'shot' | 'fastShot' | 'bounce' | 'pop' | 'boom' | 'dead' | 'mine' | 'fizzle' | 'crate' | 'beep', vol = 1) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    switch (kind) {
      case 'shot': this.sweep(t, 420, 90, 0.09, 'square', 0.25 * vol); this.noise(t, 0.07, 0.25 * vol, 'lowpass', 2500); break;
      case 'fastShot': this.sweep(t, 900, 140, 0.12, 'sawtooth', 0.2 * vol); this.noise(t, 0.1, 0.3 * vol, 'highpass', 1200); break;
      case 'bounce': this.sweep(t, 1300, 700, 0.06, 'sine', 0.18 * vol); break;
      case 'pop': this.noise(t, 0.08, 0.25 * vol, 'bandpass', 1800); break;
      case 'fizzle': this.noise(t, 0.15, 0.2 * vol, 'highpass', 3000, 800); break;
      case 'mine': this.sweep(t, 300, 200, 0.05, 'square', 0.15 * vol); this.sweep(t + 0.06, 300, 200, 0.05, 'square', 0.12 * vol); break;
      case 'beep': this.sweep(t, 1500, 1500, 0.04, 'square', 0.06 * vol); break;
      case 'crate': this.noise(t, 0.25, 0.4 * vol, 'bandpass', 600, 200); break;
      case 'boom':
        this.noise(t, 0.9, 0.9 * vol, 'lowpass', 1800, 80);
        this.sweep(t, 120, 35, 0.5, 'sine', 0.8 * vol);
        break;
      case 'dead':
        this.noise(t, 0.6, 0.6 * vol, 'lowpass', 2400, 100);
        this.sweep(t, 200, 45, 0.45, 'triangle', 0.5 * vol);
        break;
    }
  }
}

// ---------------- Voices (one per music layer) ----------------

function tone(ctx: AudioContext, out: AudioNode, t: number, freq: number, dur: number, type: OscillatorType, gain: number, cutoff = 0) {
  const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(gain, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  let node: AudioNode = o;
  if (cutoff) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff; o.connect(f); node = f; }
  node.connect(g).connect(out);
  o.start(t); o.stop(t + dur + 0.02);
}

let noiseCache: AudioBuffer | null = null;
function hit(ctx: AudioContext, out: AudioNode, t: number, dur: number, gain: number, type: BiquadFilterType, freq: number) {
  if (!noiseCache || noiseCache.sampleRate !== ctx.sampleRate) {
    noiseCache = ctx.createBuffer(1, ctx.sampleRate / 2, ctx.sampleRate);
    const d = noiseCache.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  const s = ctx.createBufferSource(); s.buffer = noiseCache;
  const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq;
  const g = ctx.createGain(); g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  s.connect(f).connect(g).connect(out); s.start(t); s.stop(t + dur + 0.02);
}

const bar = (s: number) => Math.floor(s / BAR) % 4;
const chordNote = (s: number, idx: number, oct = 0) => {
  const b = bar(s), ch = CHORDS[b];
  return ROOTS[b] + ch[idx % 3] + 12 * (Math.floor(idx / 3) + oct);
};

const VOICES: Voice[] = [
  // 0: march pulse (kick + rim) — always on in battle
  (ctx, out, t, s) => {
    const i = s % BAR;
    if (i % 4 === 0) { tone(ctx, out, t, 70, 0.18, 'sine', 0.9); }
    if (i === 4 || i === 12) hit(ctx, out, t, 0.08, 0.35, 'bandpass', 2200);
    if (i === 14 && bar(s) === 3) hit(ctx, out, t, 0.08, 0.25, 'bandpass', 2200);
  },
  // 1: Sentry — ticking hats
  (ctx, out, t, s) => { if (s % 2 === 0) hit(ctx, out, t, 0.03, s % 4 === 2 ? 0.25 : 0.12, 'highpass', 7000); },
  // 2: Rover — walking bass
  (ctx, out, t, s) => {
    const i = s % BAR;
    const pat = [0, -1, 0, -1, 2, -1, 0, -1, 1, -1, 1, -1, 2, -1, 1, 2];
    const n = pat[i];
    if (n >= 0) tone(ctx, out, t, mtof(chordNote(s, n, -1)), STEP * 1.8, 'triangle', 0.5);
  },
  // 3: Lancer — distant bell
  (ctx, out, t, s) => {
    const i = s % BAR;
    if (i === 0 || i === 10) tone(ctx, out, t, mtof(chordNote(s, i === 0 ? 2 : 4, 1)), 0.9, 'sine', 0.18);
  },
  // 4: Hornet — fast arpeggio
  (ctx, out, t, s) => {
    const order = [0, 1, 2, 3, 2, 1];
    tone(ctx, out, t, mtof(chordNote(s, order[s % 6], 1)), STEP * 0.9, 'square', 0.06, 2600);
  },
  // 5: Sapper — low toms
  (ctx, out, t, s) => {
    const i = s % BAR;
    if (i === 6 || i === 7 || i === 15) tone(ctx, out, t, i === 15 ? 110 : 140, 0.2, 'sine', 0.45);
  },
  // 6: Banker — plucked counter-line
  (ctx, out, t, s) => {
    const i = s % BAR;
    const pat = [-1, -1, 2, -1, -1, 3, -1, 2, -1, -1, 4, -1, 3, -1, 2, -1];
    if (pat[i] >= 0) tone(ctx, out, t, mtof(chordNote(s, pat[i])), 0.22, 'sawtooth', 0.07, 1800);
  },
  // 7: Phantom — eerie pad, one chord per bar
  (ctx, out, t, s) => {
    if (s % BAR !== 0) return;
    for (let k = 0; k < 3; k++) {
      tone(ctx, out, t, mtof(chordNote(s, k, 0)) * 1.003, STEP * BAR * 0.95, 'sawtooth', 0.035, 900);
      tone(ctx, out, t, mtof(chordNote(s, k, 0)) * 0.997, STEP * BAR * 0.95, 'sawtooth', 0.035, 900);
    }
  },
  // 8: Warden — lead melody (original 4-bar phrase, scale degrees over each chord)
  (ctx, out, t, s) => {
    const i = s % LOOP;
    const mel: Record<number, number> = {
      0: 74, 3: 72, 6: 69, 8: 72, 12: 74,
      16: 77, 19: 74, 22: 70, 24: 72, 28: 74,
      32: 76, 35: 72, 38: 67, 40: 72, 44: 76,
      48: 76, 50: 73, 52: 69, 56: 73, 58: 76, 60: 81,
    };
    const m = mel[i];
    if (m) tone(ctx, out, t, mtof(m), STEP * 2.6, 'square', 0.09, 3200);
  },
];
