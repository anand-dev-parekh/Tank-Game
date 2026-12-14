import {
  ARCHETYPES, ARENAS, PLAYER_COLORS, Rng, createAI, createWorld, parseLevel, spawnTank, stepWorld, thinkAI,
  type AIState, type Input, type World,
} from '@rr/shared';
import { Renderer, type DrawTank } from './render';

/**
 * The title-screen backdrop: a real, silent bot match running on the shared
 * simulation, drawn with the game's own renderer.
 */
export class TitleBackdrop {
  private renderer: Renderer;
  private world!: World;
  private ai = new Map<number, AIState>();
  private rng = new Rng(Date.now() & 0xffffffff);
  private running = false;
  private raf = 0;
  private acc = 0;
  private last = 0;
  private endTimer = 0;
  private prevPos = new Map<number, { x: number; y: number }>();
  private arena = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new Renderer(canvas);
    addEventListener('resize', () => { if (this.running) this.layout(); });
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.newMatch();
    this.last = performance.now();
    this.raf = requestAnimationFrame((t) => this.frame(t));
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  private layout() {
    this.renderer.resize(this.world.w, this.world.h, true);
    this.renderer.drawStatic(this.world.tiles);
  }

  private newMatch() {
    const def = ARENAS[this.arena++ % ARENAS.length];
    const level = parseLevel(def);
    this.world = createWorld(level);
    this.ai.clear();
    this.prevPos.clear();
    const a = ARCHETYPES.duelist;
    level.playerSpawns.forEach((sp, i) => {
      const t = spawnTank(this.world, {
        ...a, archetype: 'duelist', team: 10 + i, color: PLAYER_COLORS[i], x: sp.x, y: sp.y,
        facing: sp.x < level.w / 2 ? 0 : Math.PI, invisible: false,
      });
      // Slightly sloppier than a real bot so matches last longer.
      this.ai.set(t.id, createAI({ ...a, aimError: 0.18, fireCooldown: 0.9, mineChance: 0.05 }, this.rng));
    });
    this.endTimer = 0;
    this.layout();
    this.renderer.clearMarks();
  }

  private frame(now: number) {
    if (!this.running) return;
    this.raf = requestAnimationFrame((t) => this.frame(t));
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const w = this.world;
    const step = 1 / 30;
    this.acc += dt;
    while (this.acc >= step) {
      this.acc -= step;
      for (const t of w.tanks) this.prevPos.set(t.id, { x: t.x, y: t.y });
      const inputs = new Map<number, Input>();
      for (const t of w.tanks) {
        const st = this.ai.get(t.id);
        if (st && t.alive) inputs.set(t.id, thinkAI(w, t, st, this.rng, 0));
      }
      stepWorld(w, inputs);
      for (const e of w.events) {
        if (e.k === 'tankDead') { this.renderer.burst(e.x, e.y, true, e.color); this.renderer.scorch(e.x, e.y, e.color); }
        else if (e.k === 'boom') this.renderer.burst(e.x, e.y, true);
        else if (e.k === 'shellPop') this.renderer.burst(e.x, e.y, false, '#fff0c0');
        else if (e.k === 'shot') this.renderer.puff(e.x, e.y, e.fast);
        else if (e.k === 'crate') { this.renderer.debris(e.tx, e.ty); this.renderer.drawStatic(w.tiles); }
      }
      w.events = [];
      for (const t of w.tanks) {
        const p = this.prevPos.get(t.id);
        if (t.alive && p) this.renderer.treadMark(p.x, p.y, t.x, t.y, t.hull);
      }
      if (w.tanks.filter((t) => t.alive).length <= 1) this.endTimer += step;
      if (this.endTimer > 2.5) { this.newMatch(); return; }
    }
    const tanks: DrawTank[] = w.tanks.map((t) => ({
      id: t.id, a: t.archetype, c: t.color, x: t.x, y: t.y, h: t.hull, tu: t.turret, al: t.alive, tm: t.team, alpha: 1, me: false,
    }));
    for (const s of w.shells) if (Math.random() < 0.5) this.renderer.puff(s.x, s.y, s.fast);
    this.renderer.frame(dt, tanks,
      w.shells.map((s) => ({ id: s.id, x: s.x, y: s.y, vx: s.vx, vy: s.vy, f: s.fast })),
      w.mines.map((m) => ({ id: m.id, x: m.x, y: m.y, age: m.age, fuse: m.fuse, blink: m.fuse - m.age < 2 && Math.floor(now / 100) % 2 === 0 })),
      null);
  }
}
