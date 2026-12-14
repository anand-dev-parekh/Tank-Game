import {
  DT, FAST_SHELL_SPEED, FRIENDLY_FIRE, HULL_TURN_SPEED, MINE_ARM_TIME, MINE_BLAST_RADIUS, MINE_CHAIN_DELAY,
  MINE_FUSE, MINE_RADIUS, MINE_TRIGGER_DIST, MUZZLE_DIST, SHELL_RADIUS, SHELL_SPEED, TANK_RADIUS,
} from './config';
import type { ParsedLevel } from './level';
import { blocksShell, circleBlocked, moveTank, resolveCircle, stepShell } from './physics';
import { Tile, type GameEvent, type Input, type Tank, type World } from './types';

export function createWorld(level: ParsedLevel): World {
  return {
    w: level.w, h: level.h, tiles: new Uint8Array(level.tiles),
    tanks: [], shells: [], mines: [], tick: 0, nextId: 1, events: [],
  };
}

export type TankSpec = Pick<Tank, 'archetype' | 'team' | 'color' | 'x' | 'y' | 'speed' | 'maxShells' | 'maxMines' |
  'bounces' | 'fastShell' | 'fireCooldown' | 'invisible'> & { playerId?: string; mineCooldown?: number; facing?: number };

export function spawnTank(world: World, s: TankSpec): Tank {
  const t: Tank = {
    id: world.nextId++, archetype: s.archetype, playerId: s.playerId, team: s.team, color: s.color,
    x: s.x, y: s.y, vx: 0, vy: 0, hull: s.facing ?? 0, turret: s.facing ?? 0, alive: true,
    speed: s.speed, maxShells: s.maxShells, maxMines: s.maxMines, bounces: s.bounces, fastShell: s.fastShell,
    fireCooldown: s.fireCooldown, mineCooldown: s.mineCooldown ?? 0.5, fireTimer: 0.4, mineTimer: 0,
    invisible: s.invisible,
  };
  world.tanks.push(t);
  return t;
}

function emit(world: World, e: GameEvent) { world.events.push({ ...e, t: world.tick }); }

function killTank(world: World, t: Tank, by: number) {
  if (!t.alive) return;
  t.alive = false;
  emit(world, { k: 'tankDead', x: t.x, y: t.y, tank: t.id, color: t.color, by });
}

export function countShells(world: World, tankId: number) {
  let n = 0;
  for (const s of world.shells) if (s.owner === tankId) n++;
  return n;
}
export function countMines(world: World, tankId: number) {
  let n = 0;
  for (const m of world.mines) if (m.owner === tankId) n++;
  return n;
}

function tryFire(world: World, t: Tank) {
  if (t.fireTimer > 0 || countShells(world, t.id) >= t.maxShells) return;
  t.fireTimer = t.fireCooldown;
  const dx = Math.cos(t.turret), dy = Math.sin(t.turret);
  const x = t.x + dx * MUZZLE_DIST, y = t.y + dy * MUZZLE_DIST;
  // Barrel poking into a wall: the shell fizzles.
  if (circleBlocked(world, x, y, SHELL_RADIUS, blocksShell)) {
    emit(world, { k: 'fizzle', x, y });
    return;
  }
  const sp = t.fastShell ? FAST_SHELL_SPEED : SHELL_SPEED;
  world.shells.push({ id: world.nextId++, owner: t.id, x, y, vx: dx * sp, vy: dy * sp, bouncesLeft: t.bounces, fast: t.fastShell });
  emit(world, { k: 'shot', x, y, tank: t.id, fast: t.fastShell });
}

function tryMine(world: World, t: Tank) {
  if (t.mineTimer > 0 || countMines(world, t.id) >= t.maxMines) return;
  t.mineTimer = t.mineCooldown;
  world.mines.push({ id: world.nextId++, owner: t.id, team: t.team, x: t.x, y: t.y, age: 0, fuse: MINE_FUSE });
  emit(world, { k: 'mineLaid', x: t.x, y: t.y });
}

function explode(world: World, mx: number, my: number, by: number) {
  emit(world, { k: 'boom', x: mx, y: my });
  const r = MINE_BLAST_RADIUS;
  for (const t of world.tanks) {
    if (t.alive && Math.hypot(t.x - mx, t.y - my) < r + TANK_RADIUS * 0.5) killTank(world, t, by);
  }
  const x0 = Math.floor(mx - r), x1 = Math.floor(mx + r), y0 = Math.floor(my - r), y1 = Math.floor(my + r);
  for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++) {
    if (tx < 0 || ty < 0 || tx >= world.w || ty >= world.h) continue;
    const i = ty * world.w + tx;
    if (world.tiles[i] === Tile.Crate && Math.hypot(tx + 0.5 - mx, ty + 0.5 - my) < r + 0.35) {
      world.tiles[i] = Tile.Empty;
      emit(world, { k: 'crate', tx, ty });
    }
  }
  world.shells = world.shells.filter((s) => {
    if (Math.hypot(s.x - mx, s.y - my) < r) { emit(world, { k: 'shellPop', x: s.x, y: s.y }); return false; }
    return true;
  });
  for (const m of world.mines) {
    if (Math.hypot(m.x - mx, m.y - my) < r) m.fuse = Math.min(m.fuse, m.age + MINE_CHAIN_DELAY);
  }
}

/**
 * Advance the world one fixed tick. `inputs` maps tank id → input for that tick.
 * For AI tanks `aim` is the turret angle the AI has already chosen.
 */
export function stepWorld(world: World, inputs: Map<number, Input>) {
  world.tick++;
  const tankById = new Map(world.tanks.map((t) => [t.id, t]));

  // 1. Tanks: move, aim, fire, lay mines.
  for (const t of world.tanks) {
    if (!t.alive) continue;
    t.fireTimer -= DT; t.mineTimer -= DT;
    const inp = inputs.get(t.id);
    if (!inp) { t.vx = t.vy = 0; continue; }
    moveTank(world, t, inp.mx, inp.my, DT, HULL_TURN_SPEED);
    t.turret = inp.aim;
    if (inp.mine) tryMine(world, t);
    if (inp.fire) tryFire(world, t);
  }

  // 2. Tank–tank separation.
  const alive = world.tanks.filter((t) => t.alive);
  for (let i = 0; i < alive.length; i++) for (let j = i + 1; j < alive.length; j++) {
    const a = alive[i], b = alive[j];
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy), min = TANK_RADIUS * 2;
    if (d < min && d > 1e-6) {
      const push = (min - d) / 2, nx = dx / d, ny = dy / d;
      const aw = a.speed > 0 ? 1 : 0, bw = b.speed > 0 ? 1 : 0, tot = aw + bw || 1;
      a.x -= nx * push * 2 * (aw / tot); a.y -= ny * push * 2 * (aw / tot);
      b.x += nx * push * 2 * (bw / tot); b.y += ny * push * 2 * (bw / tot);
      resolveCircle(world, a, TANK_RADIUS); resolveCircle(world, b, TANK_RADIUS);
    }
  }

  // 3. Shells: move with ricochets.
  const dead = new Set<number>();
  for (const s of world.shells) {
    const b = stepShell(world, s, DT, (x, y) => { if (s.bouncesLeft > 0) emit(world, { k: 'bounce', x, y }); });
    s.bouncesLeft -= b;
    if (s.bouncesLeft < 0) { dead.add(s.id); emit(world, { k: 'shellPop', x: s.x, y: s.y }); }
  }

  // 4. Shell collisions: shell vs shell, shell vs mine, shell vs tank.
  const shells = world.shells.filter((s) => !dead.has(s.id));
  for (let i = 0; i < shells.length; i++) for (let j = i + 1; j < shells.length; j++) {
    const a = shells[i], b = shells[j];
    if (dead.has(a.id) || dead.has(b.id)) continue;
    if (Math.hypot(a.x - b.x, a.y - b.y) < SHELL_RADIUS * 2.5) {
      dead.add(a.id); dead.add(b.id);
      emit(world, { k: 'shellPop', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    }
  }
  for (const s of shells) {
    if (dead.has(s.id)) continue;
    for (const m of world.mines) {
      if (Math.hypot(s.x - m.x, s.y - m.y) < SHELL_RADIUS + MINE_RADIUS) {
        dead.add(s.id); m.fuse = Math.min(m.fuse, m.age); break;
      }
    }
    if (dead.has(s.id)) continue;
    for (const t of world.tanks) {
      if (!t.alive) continue;
      if (Math.hypot(s.x - t.x, s.y - t.y) < SHELL_RADIUS + TANK_RADIUS) {
        const owner = tankById.get(s.owner);
        dead.add(s.id);
        if (FRIENDLY_FIRE || !owner || owner.team !== t.team || owner === t) killTank(world, t, s.owner);
        else emit(world, { k: 'shellPop', x: s.x, y: s.y });
        break;
      }
    }
  }
  world.shells = world.shells.filter((s) => !dead.has(s.id));

  // 5. Mines: arm, proximity trigger, fuse.
  const boom: { x: number; y: number; owner: number }[] = [];
  world.mines = world.mines.filter((m) => {
    m.age += DT;
    if (m.age >= MINE_ARM_TIME && m.fuse - m.age > MINE_CHAIN_DELAY) {
      for (const t of world.tanks) {
        if (t.alive && t.team !== m.team && Math.hypot(t.x - m.x, t.y - m.y) < MINE_TRIGGER_DIST) {
          m.fuse = m.age; break;
        }
      }
    }
    if (m.age >= m.fuse) { boom.push(m); return false; }
    return true;
  });
  for (const b of boom) explode(world, b.x, b.y, b.owner);
}

/** Copy of the parts of a world the client needs to reconstruct tiles. */
export function tilesArray(world: World) { return Array.from(world.tiles); }
