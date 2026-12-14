import type { Archetype } from './archetypes';
import { DT, FAST_SHELL_SPEED, SHELL_SPEED } from './config';
import { angleDiff, blocksShell, blocksTank, lineClear, tileAt, traceShot, wrapAngle } from './physics';
import type { Rng } from './rng';
import type { Input, Tank, World } from './types';

export interface AIState {
  arch: Archetype;
  scanTimer: number;
  desired: number; // turret angle we want
  haveShot: boolean;
  path: { x: number; y: number }[];
  pathTimer: number;
  dodgeX: number; dodgeY: number; dodgeTimer: number;
  seenShells: Set<number>;
  lastX: number; lastY: number; stuckTimer: number;
  idleSweep: number;
}

export function createAI(arch: Archetype, rng: Rng): AIState {
  return {
    arch, scanTimer: rng.range(0.2, 1), desired: 0, haveShot: false, path: [], pathTimer: 0,
    dodgeX: 0, dodgeY: 0, dodgeTimer: 0, seenShells: new Set(), lastX: 0, lastY: 0, stuckTimer: 0,
    idleSweep: rng.range(-1, 1),
  };
}

function opponents(world: World, me: Tank) {
  return world.tanks.filter((t) => t.alive && t.team !== me.team);
}

function nearest(me: Tank, list: Tank[]) {
  let best: Tank | null = null, bd = Infinity;
  for (const t of list) {
    const d = Math.hypot(t.x - me.x, t.y - me.y);
    if (d < bd) { bd = d; best = t; }
  }
  return best;
}

/** Returns the angle of a good shot at an opponent, or null. */
function findShot(world: World, me: Tank, st: AIState, target: Tank, rng: Rng): number | null {
  const a = st.arch;
  const isOpp = (t: Tank | null) => !!t && t.team !== me.team;
  // Direct shot, optionally leading the target.
  let tx = target.x, ty = target.y;
  if (a.lead) {
    const sp = a.fastShell ? FAST_SHELL_SPEED : SHELL_SPEED;
    const tt = Math.hypot(tx - me.x, ty - me.y) / sp;
    tx += target.vx * tt; ty += target.vy * tt;
  }
  const direct = Math.atan2(ty - me.y, tx - me.x);
  if (isOpp(traceShot(world, me, me.x, me.y, direct, a.bounces).hit)) return direct;
  if (!a.bankShots || a.bounces === 0) return null;
  // Ricochet search: sample angles and keep the shortest path that lands on an opponent.
  let best: number | null = null, bestLen = Infinity;
  const n = 40, off = rng.next() * ((Math.PI * 2) / n);
  for (let i = 0; i < n; i++) {
    const ang = off + (i * Math.PI * 2) / n;
    const r = traceShot(world, me, me.x, me.y, ang, a.bounces);
    if (isOpp(r.hit) && r.length < bestLen) { bestLen = r.length; best = ang; }
  }
  return best;
}

// ---- Pathfinding (A* on the tile grid) ----
function findPath(world: World, sx: number, sy: number, gx: number, gy: number): { x: number; y: number }[] {
  const w = world.w, h = world.h;
  const start = Math.floor(sy) * w + Math.floor(sx), goal = Math.floor(gy) * w + Math.floor(gx);
  if (start === goal) return [];
  const g = new Float32Array(w * h).fill(Infinity);
  const came = new Int32Array(w * h).fill(-1);
  const open: number[] = [start];
  const f = new Float32Array(w * h).fill(Infinity);
  g[start] = 0;
  const hfn = (i: number) => Math.hypot((i % w) - (goal % w), Math.floor(i / w) - Math.floor(goal / w));
  f[start] = hfn(start);
  const free = (x: number, y: number) => !blocksTank(tileAt(world, x, y));
  let iter = 0;
  while (open.length && iter++ < 2000) {
    let bi = 0;
    for (let i = 1; i < open.length; i++) if (f[open[i]] < f[open[bi]]) bi = i;
    const cur = open.splice(bi, 1)[0];
    if (cur === goal) break;
    const cx = cur % w, cy = Math.floor(cur / w);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const nx = cx + dx, ny = cy + dy;
      if (!free(nx, ny)) continue;
      if (dx && dy && (!free(cx + dx, cy) || !free(cx, cy + dy))) continue; // no corner cutting
      const ni = ny * w + nx, cost = g[cur] + (dx && dy ? 1.414 : 1);
      if (cost < g[ni]) {
        g[ni] = cost; f[ni] = cost + hfn(ni); came[ni] = cur;
        if (!open.includes(ni)) open.push(ni);
      }
    }
  }
  if (came[goal] === -1) return [];
  const out: { x: number; y: number }[] = [];
  for (let c = goal; c !== start; c = came[c]) out.push({ x: (c % w) + 0.5, y: Math.floor(c / w) + 0.5 });
  return out.reverse();
}

function randomFloorNear(world: World, x: number, y: number, r: number, rng: Rng) {
  for (let i = 0; i < 20; i++) {
    const tx = Math.floor(x + rng.range(-r, r)), ty = Math.floor(y + rng.range(-r, r));
    if (tx >= 0 && ty >= 0 && tx < world.w && ty < world.h && !blocksTank(tileAt(world, tx, ty))) return { x: tx + 0.5, y: ty + 0.5 };
  }
  return null;
}

/** Decide this tick's input for an AI tank. */
export function thinkAI(world: World, me: Tank, st: AIState, rng: Rng, seq: number): Input {
  const a = st.arch;
  const opps = opponents(world, me);
  const target = nearest(me, opps);
  let fire = false, mine = false, mx = 0, my = 0;

  // --- Aiming ---
  st.scanTimer -= DT;
  if (target && st.scanTimer <= 0) {
    st.scanTimer = a.scanInterval * rng.range(0.8, 1.2);
    const shot = findShot(world, me, st, target, rng);
    if (shot !== null) {
      st.haveShot = true;
      st.desired = shot + rng.range(-a.aimError, a.aimError);
    } else {
      st.haveShot = false;
      st.idleSweep = rng.range(-0.8, 0.8);
      st.desired = Math.atan2(target.y - me.y, target.x - me.x) + st.idleSweep;
    }
  }
  const diff = angleDiff(me.turret, st.desired);
  const turn = Math.sign(diff) * Math.min(Math.abs(diff), a.turretSpeed * DT);
  const aim = wrapAngle(me.turret + turn);
  if (st.haveShot && Math.abs(angleDiff(aim, st.desired)) < 0.05 && me.fireTimer <= 0) {
    // Final safety check along the actual barrel: never shoot a teammate first.
    const r = traceShot(world, me, me.x, me.y, aim, a.bounces);
    if (!r.hit || r.hit.team !== me.team) { fire = true; st.haveShot = false; st.scanTimer = Math.min(st.scanTimer, 0.15); }
  }

  // --- Movement ---
  if (a.speed > 0) {
    // Dodge incoming shells.
    st.dodgeTimer -= DT;
    for (const s of world.shells) {
      if (st.seenShells.has(s.id)) continue;
      const rx = me.x - s.x, ry = me.y - s.y;
      const v2 = s.vx * s.vx + s.vy * s.vy;
      const tca = (rx * s.vx + ry * s.vy) / v2;
      if (tca < 0 || tca > 0.9) continue;
      const cx = s.x + s.vx * tca - me.x, cy = s.y + s.vy * tca - me.y;
      if (Math.hypot(cx, cy) > 0.9) continue;
      st.seenShells.add(s.id);
      if (rng.next() < a.dodge) {
        const v = Math.sqrt(v2);
        let px = -s.vy / v, py = s.vx / v;
        if (px * -cx + py * -cy < 0) { px = -px; py = -py; }
        st.dodgeX = px; st.dodgeY = py; st.dodgeTimer = 0.4;
      }
    }
    if (st.seenShells.size > 64) st.seenShells.clear();

    // Flee nearby mines.
    let fleeX = 0, fleeY = 0;
    for (const m of world.mines) {
      const dx = me.x - m.x, dy = me.y - m.y, d = Math.hypot(dx, dy);
      if (d < 2.2 && d > 0.01) { fleeX += dx / d; fleeY += dy / d; }
    }

    if (fleeX || fleeY) { mx = fleeX; my = fleeY; st.path = []; }
    else if (st.dodgeTimer > 0) { mx = st.dodgeX; my = st.dodgeY; }
    else {
      st.pathTimer -= DT;
      if (st.pathTimer <= 0 || st.path.length === 0) {
        st.pathTimer = rng.range(1, 2);
        let goal: { x: number; y: number } | null = null;
        if (target && rng.next() < a.aggression) {
          const seen = lineClear(world, me.x, me.y, target.x, target.y, blocksShell);
          goal = seen && Math.hypot(target.x - me.x, target.y - me.y) < 5
            ? randomFloorNear(world, me.x, me.y, 3, rng)
            : { x: target.x, y: target.y };
        } else goal = randomFloorNear(world, me.x, me.y, 5, rng);
        st.path = goal ? findPath(world, me.x, me.y, goal.x, goal.y).slice(0, 8) : [];
      }
      const wp = st.path[0];
      if (wp) {
        const dx = wp.x - me.x, dy = wp.y - me.y;
        if (Math.hypot(dx, dy) < 0.2) st.path.shift();
        else { mx = dx; my = dy; }
      }
    }

    // Stuck detection.
    st.stuckTimer += DT;
    if (st.stuckTimer > 1) {
      if (Math.hypot(me.x - st.lastX, me.y - st.lastY) < 0.1 && (mx || my)) st.path = [];
      st.lastX = me.x; st.lastY = me.y; st.stuckTimer = 0;
    }

    // Mine laying: only away from teammates.
    if (a.maxMines > 0 && rng.next() < a.mineChance * DT) {
      const friendsNear = world.tanks.some((t) => t !== me && t.alive && t.team === me.team && Math.hypot(t.x - me.x, t.y - me.y) < 2.5);
      if (!friendsNear) { mine = true; st.path = []; }
    }
  }

  return { seq, mx, my, aim, fire, mine };
}
