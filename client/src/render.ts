import { MINE_BLAST_RADIUS, TANK_RADIUS, Tile, type MineSnap, type ShellSnap, type TankSnap } from '@rr/shared';

export interface Particle {
  x: number; y: number; vx: number; vy: number; life: number; max: number;
  r: number; grow: number; color: string; kind: 'puff' | 'spark' | 'flash' | 'ring' | 'chunk';
}

export interface DrawTank extends TankSnap { alpha: number; me: boolean; name?: string }

const FLOOR = '#efe4c8';
const FLOOR_LINE = 'rgba(150,120,80,0.10)';
const WALL_TOP = '#5b6478';
const WALL_SIDE = '#3c4253';
const CRATE_TOP = '#d9a866';
const CRATE_SIDE = '#a9773d';

export class Renderer {
  ctx: CanvasRenderingContext2D;
  scale = 40;
  w = 22; h = 15;
  private staticLayer = document.createElement('canvas');
  private marks = document.createElement('canvas');
  particles: Particle[] = [];
  private shake = 0;

  constructor(public canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  /** Fit the board to the window. */
  resize(w: number, h: number, cover = false) {
    this.w = w; this.h = h;
    const availW = innerWidth - 24, availH = innerHeight - 70;
    this.scale = cover
      ? Math.ceil(Math.max(innerWidth / w, innerHeight / h))
      : Math.max(16, Math.floor(Math.min(availW / w, availH / h)));
    const dpr = Math.min(2, devicePixelRatio || 1);
    for (const c of [this.canvas, this.staticLayer, this.marks]) {
      c.width = w * this.scale * dpr; c.height = h * this.scale * dpr;
    }
    this.canvas.style.width = `${w * this.scale}px`;
    this.canvas.style.height = `${h * this.scale}px`;
    this.pxScale = this.scale * dpr;
  }
  pxScale = 40;

  clearMarks() {
    this.marks.getContext('2d')!.clearRect(0, 0, this.marks.width, this.marks.height);
    this.particles = [];
  }

  /** Redraw floor and blocks (call when tiles change). */
  drawStatic(tiles: Uint8Array) {
    const c = this.staticLayer.getContext('2d')!;
    const s = this.pxScale, w = this.w, h = this.h;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = FLOOR; c.fillRect(0, 0, this.staticLayer.width, this.staticLayer.height);
    // Paper grain + grid.
    c.strokeStyle = FLOOR_LINE; c.lineWidth = 1;
    for (let x = 0; x <= w; x++) { c.beginPath(); c.moveTo(x * s, 0); c.lineTo(x * s, h * s); c.stroke(); }
    for (let y = 0; y <= h; y++) { c.beginPath(); c.moveTo(0, y * s); c.lineTo(w * s, y * s); c.stroke(); }
    // Pits first (below everything).
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (tiles[y * w + x] !== Tile.Hole) continue;
      const g = c.createRadialGradient((x + 0.5) * s, (y + 0.45) * s, s * 0.05, (x + 0.5) * s, (y + 0.5) * s, s * 0.48);
      g.addColorStop(0, '#1b1712'); g.addColorStop(0.75, '#3a2f22'); g.addColorStop(1, '#8a7656');
      c.fillStyle = g;
      c.beginPath(); c.arc((x + 0.5) * s, (y + 0.5) * s, s * 0.46, 0, Math.PI * 2); c.fill();
    }
    // Block shadows.
    c.fillStyle = 'rgba(60,40,20,0.18)';
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const t = tiles[y * w + x];
      if (t === Tile.Wall || t === Tile.Crate) c.fillRect(x * s + s * 0.18, y * s + s * 0.22, s, s);
    }
    // Blocks: side face then top face (raised look).
    const lift = s * 0.18;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const t = tiles[y * w + x];
      if (t !== Tile.Wall && t !== Tile.Crate) continue;
      const wall = t === Tile.Wall;
      c.fillStyle = wall ? WALL_SIDE : CRATE_SIDE;
      c.fillRect(x * s, y * s, s, s);
      c.fillStyle = wall ? WALL_TOP : CRATE_TOP;
      c.fillRect(x * s, y * s - lift, s, s);
      if (wall) {
        c.fillStyle = 'rgba(255,255,255,0.08)';
        c.fillRect(x * s + 3, y * s - lift + 3, s - 6, s * 0.25);
      } else {
        c.strokeStyle = 'rgba(110,70,30,0.55)'; c.lineWidth = Math.max(1, s * 0.05);
        c.strokeRect(x * s + s * 0.1, y * s - lift + s * 0.1, s * 0.8, s * 0.8);
        c.beginPath(); c.moveTo(x * s + s * 0.1, y * s - lift + s * 0.1); c.lineTo(x * s + s * 0.9, y * s - lift + s * 0.9); c.stroke();
      }
    }
  }

  // ---------- Effects ----------
  /** Continuous twin tread strips from (x0,y0) to (x1,y1), with cleat ticks. They persist for the whole mission. */
  treadMark(x0: number, y0: number, x1: number, y1: number, hull: number) {
    const c = this.marks.getContext('2d')!, s = this.pxScale;
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy);
    if (len < 1e-3) return;
    const nx = -Math.sin(hull), ny = Math.cos(hull);
    const off = TANK_RADIUS * 0.8 * s, width = s * 0.15;
    c.save();
    c.lineCap = 'butt';
    for (const side of [-1, 1]) {
      const ox = nx * off * side, oy = ny * off * side;
      c.strokeStyle = 'rgba(95,72,44,0.20)'; c.lineWidth = width;
      c.beginPath(); c.moveTo(x0 * s + ox, y0 * s + oy); c.lineTo(x1 * s + ox, y1 * s + oy); c.stroke();
      // Cleat ticks across the strip.
      c.strokeStyle = 'rgba(70,52,30,0.22)'; c.lineWidth = Math.max(1, s * 0.03);
      const steps = Math.max(1, Math.round(len / 0.12));
      for (let i = 1; i <= steps; i++) {
        const px = (x0 + (dx * i) / steps) * s + ox, py = (y0 + (dy * i) / steps) * s + oy;
        c.beginPath(); c.moveTo(px - nx * width * 0.5, py - ny * width * 0.5); c.lineTo(px + nx * width * 0.5, py + ny * width * 0.5); c.stroke();
      }
    }
    c.restore();
  }

  scorch(x: number, y: number, color: string) {
    const c = this.marks.getContext('2d')!, s = this.pxScale;
    const g = c.createRadialGradient(x * s, y * s, 0, x * s, y * s, s * 0.6);
    g.addColorStop(0, 'rgba(40,30,20,0.55)'); g.addColorStop(1, 'rgba(40,30,20,0)');
    c.fillStyle = g; c.beginPath(); c.arc(x * s, y * s, s * 0.6, 0, Math.PI * 2); c.fill();
    c.fillStyle = color; c.globalAlpha = 0.35;
    for (let i = 0; i < 6; i++) {
      const a = Math.random() * Math.PI * 2, d = Math.random() * s * 0.5;
      c.fillRect(x * s + Math.cos(a) * d, y * s + Math.sin(a) * d, s * 0.08, s * 0.08);
    }
    c.globalAlpha = 1;
  }

  burst(x: number, y: number, big: boolean, color = '#ffb347') {
    const n = big ? 26 : 10;
    this.particles.push({ x, y, vx: 0, vy: 0, life: 0, max: big ? 0.25 : 0.12, r: big ? 0.9 : 0.35, grow: 1, color: '#fff6d0', kind: 'flash' });
    if (big) this.particles.push({ x, y, vx: 0, vy: 0, life: 0, max: 0.45, r: 0.2, grow: MINE_BLAST_RADIUS * 2.2, color: '#ffffff', kind: 'ring' });
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = (big ? 2.5 : 1.2) * (0.4 + Math.random());
      this.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 0.3 + Math.random() * 0.4,
        r: (big ? 0.22 : 0.1) * (0.6 + Math.random()), grow: 0.4, color: i % 3 ? color : '#ff6b3d', kind: 'spark' });
      this.particles.push({ x, y, vx: Math.cos(a) * sp * 0.4, vy: Math.sin(a) * sp * 0.4, life: 0, max: 0.8 + Math.random() * 0.6,
        r: (big ? 0.3 : 0.14) * (0.6 + Math.random()), grow: 0.8, color: 'rgba(80,72,64,', kind: 'puff' });
    }
    if (big) this.shake = Math.max(this.shake, 0.35);
  }

  puff(x: number, y: number, fast: boolean) {
    this.particles.push({ x, y, vx: (Math.random() - 0.5) * 0.2, vy: (Math.random() - 0.5) * 0.2, life: 0, max: fast ? 0.35 : 0.5,
      r: 0.06, grow: 0.25, color: fast ? 'rgba(255,140,60,' : 'rgba(150,140,130,', kind: 'puff' });
  }

  debris(tx: number, ty: number) {
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2, sp = 1 + Math.random() * 2;
      this.particles.push({ x: tx + 0.5, y: ty + 0.5, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 0.6,
        r: 0.08 + Math.random() * 0.08, grow: 0, color: i % 2 ? CRATE_TOP : CRATE_SIDE, kind: 'chunk' });
    }
  }

  // ---------- Frame ----------
  frame(dt: number, tanks: DrawTank[], shells: ShellSnap[], mines: (MineSnap & { blink: boolean })[], aim: { x: number; y: number; from: { x: number; y: number } } | null) {
    const c = this.ctx, s = this.pxScale;
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt);
      const m = this.shake * s * 0.25;
      c.translate((Math.random() - 0.5) * m, (Math.random() - 0.5) * m);
    }
    c.drawImage(this.staticLayer, 0, 0);
    c.drawImage(this.marks, 0, 0);

    // Mines.
    for (const m of mines) {
      c.fillStyle = 'rgba(40,30,20,0.25)';
      c.beginPath(); c.arc(m.x * s + 2, m.y * s + 3, s * 0.24, 0, Math.PI * 2); c.fill();
      c.fillStyle = '#d6b23a'; c.strokeStyle = '#7a6420'; c.lineWidth = s * 0.04;
      c.beginPath(); c.arc(m.x * s, m.y * s, s * 0.22, 0, Math.PI * 2); c.fill(); c.stroke();
      c.fillStyle = m.blink ? '#ff3b2f' : '#6b1d18';
      c.beginPath(); c.arc(m.x * s, m.y * s, s * 0.08, 0, Math.PI * 2); c.fill();
    }

    // Tank shadows, then tanks.
    for (const t of tanks) {
      if (!t.al || t.alpha <= 0.01) continue;
      c.globalAlpha = t.alpha * 0.25; c.fillStyle = '#3a2a1a';
      c.beginPath(); c.ellipse(t.x * s + s * 0.08, t.y * s + s * 0.12, s * 0.42, s * 0.38, 0, 0, Math.PI * 2); c.fill();
    }
    c.globalAlpha = 1;
    for (const t of tanks) if (t.al && t.alpha > 0.01) this.drawTank(t);

    // Shells.
    for (const sh of shells) {
      const a = Math.atan2(sh.vy, sh.vx);
      c.save(); c.translate(sh.x * s, sh.y * s); c.rotate(a);
      c.fillStyle = sh.f ? '#ff7a2f' : '#f4f1e8'; c.strokeStyle = '#2b2a33'; c.lineWidth = s * 0.03;
      c.beginPath(); c.ellipse(0, 0, s * 0.14, s * 0.075, 0, 0, Math.PI * 2); c.fill(); c.stroke();
      c.restore();
    }

    // Particles.
    this.particles = this.particles.filter((p) => (p.life += dt) < p.max);
    for (const p of this.particles) {
      const k = p.life / p.max;
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vx *= 1 - dt * 3; p.vy *= 1 - dt * 3;
      const r = (p.r + p.grow * k) * s;
      if (p.kind === 'puff') { c.fillStyle = `${p.color}${(0.5 * (1 - k)).toFixed(3)})`; }
      else if (p.kind === 'ring') {
        c.strokeStyle = `rgba(255,240,200,${(0.7 * (1 - k)).toFixed(3)})`; c.lineWidth = s * 0.08;
        c.beginPath(); c.arc(p.x * s, p.y * s, r / 2, 0, Math.PI * 2); c.stroke(); continue;
      } else { c.globalAlpha = 1 - k; c.fillStyle = p.color; }
      if (p.kind === 'chunk') c.fillRect(p.x * s - r, p.y * s - r, r * 2, r * 2);
      else { c.beginPath(); c.arc(p.x * s, p.y * s, Math.max(0.5, r), 0, Math.PI * 2); c.fill(); }
      c.globalAlpha = 1;
    }

    // Names above player tanks.
    c.font = `bold ${Math.round(s * 0.32)}px Trebuchet MS, sans-serif`;
    c.textAlign = 'center';
    for (const t of tanks) {
      if (!t.al || !t.name || t.alpha <= 0.01) continue;
      c.fillStyle = 'rgba(0,0,0,0.35)'; c.fillText(t.name, t.x * s + 1, t.y * s - s * 0.62 + 1);
      c.fillStyle = t.c; c.fillText(t.name, t.x * s, t.y * s - s * 0.62);
    }

    // Aim reticle.
    if (aim) {
      c.strokeStyle = 'rgba(43,42,51,0.35)'; c.setLineDash([s * 0.1, s * 0.15]); c.lineWidth = s * 0.04;
      c.beginPath(); c.moveTo(aim.from.x * s, aim.from.y * s); c.lineTo(aim.x * s, aim.y * s); c.stroke();
      c.setLineDash([]);
      c.strokeStyle = '#2b2a33'; c.lineWidth = s * 0.05;
      c.beginPath(); c.arc(aim.x * s, aim.y * s, s * 0.2, 0, Math.PI * 2); c.stroke();
      c.beginPath();
      c.moveTo(aim.x * s - s * 0.3, aim.y * s); c.lineTo(aim.x * s - s * 0.1, aim.y * s);
      c.moveTo(aim.x * s + s * 0.1, aim.y * s); c.lineTo(aim.x * s + s * 0.3, aim.y * s);
      c.moveTo(aim.x * s, aim.y * s - s * 0.3); c.lineTo(aim.x * s, aim.y * s - s * 0.1);
      c.moveTo(aim.x * s, aim.y * s + s * 0.1); c.lineTo(aim.x * s, aim.y * s + s * 0.3);
      c.stroke();
    }
  }

  private drawTank(t: DrawTank) {
    const c = this.ctx, s = this.pxScale;
    c.save();
    c.globalAlpha = t.alpha;
    c.translate(t.x * s, t.y * s);
    // Hull with treads.
    c.save(); c.rotate(t.h);
    const L = s * 0.82, W = s * 0.7;
    c.fillStyle = '#2e2b2a';
    roundRect(c, -L / 2, -W / 2, L, W * 0.26, s * 0.06); c.fill();
    roundRect(c, -L / 2, W / 2 - W * 0.26, L, W * 0.26, s * 0.06); c.fill();
    c.fillStyle = 'rgba(255,255,255,0.12)';
    for (let i = -3; i <= 3; i++) {
      c.fillRect(i * L * 0.13 - 1, -W / 2 + 2, 2, W * 0.26 - 4);
      c.fillRect(i * L * 0.13 - 1, W / 2 - W * 0.26 + 2, 2, W * 0.26 - 4);
    }
    c.fillStyle = t.c; c.strokeStyle = shade(t.c, -0.35); c.lineWidth = s * 0.04;
    roundRect(c, -L * 0.44, -W * 0.36, L * 0.88, W * 0.72, s * 0.1); c.fill(); c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.15)';
    roundRect(c, -L * 0.38, -W * 0.3, L * 0.76, W * 0.2, s * 0.06); c.fill();
    c.restore();
    // Turret.
    c.rotate(t.tu);
    c.fillStyle = shade(t.c, -0.18); c.strokeStyle = shade(t.c, -0.45); c.lineWidth = s * 0.04;
    roundRect(c, s * 0.05, -s * 0.07, s * 0.55, s * 0.14, s * 0.04); c.fill(); c.stroke();
    c.beginPath(); c.arc(0, 0, s * 0.2, 0, Math.PI * 2); c.fill(); c.stroke();
    c.fillStyle = 'rgba(255,255,255,0.25)';
    c.beginPath(); c.arc(-s * 0.05, -s * 0.05, s * 0.07, 0, Math.PI * 2); c.fill();
    c.restore();
    if (t.me) {
      c.strokeStyle = 'rgba(255,255,255,0.7)'; c.lineWidth = s * 0.03;
      c.beginPath(); c.arc(t.x * s, t.y * s, s * 0.55, 0, Math.PI * 2); c.stroke();
    }
  }
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath();
}

function shade(hex: string, amt: number) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt)));
  const r = f(n >> 16), g = f((n >> 8) & 255), b = f(n & 255);
  return `rgb(${r},${g},${b})`;
}
