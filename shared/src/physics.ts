import { SHELL_RADIUS, SHELL_STEP, TANK_RADIUS } from './config';
import { Tile, type Tank, type World } from './types';

export interface Grid { w: number; h: number; tiles: Uint8Array }

export function tileAt(g: Grid, tx: number, ty: number): Tile {
  if (tx < 0 || ty < 0 || tx >= g.w || ty >= g.h) return Tile.Wall;
  return g.tiles[ty * g.w + tx] as Tile;
}

/** Walls and crates stop shells; holes do not. */
export function blocksShell(t: Tile) { return t === Tile.Wall || t === Tile.Crate; }
/** Tanks are stopped by everything except empty floor. */
export function blocksTank(t: Tile) { return t !== Tile.Empty; }

function circleHitsTile(cx: number, cy: number, r: number, tx: number, ty: number) {
  const nx = Math.max(tx, Math.min(cx, tx + 1));
  const ny = Math.max(ty, Math.min(cy, ty + 1));
  const dx = cx - nx, dy = cy - ny;
  return dx * dx + dy * dy < r * r;
}

export function circleBlocked(g: Grid, x: number, y: number, r: number, blocks: (t: Tile) => boolean) {
  const x0 = Math.floor(x - r), x1 = Math.floor(x + r);
  const y0 = Math.floor(y - r), y1 = Math.floor(y + r);
  for (let ty = y0; ty <= y1; ty++)
    for (let tx = x0; tx <= x1; tx++)
      if (blocks(tileAt(g, tx, ty)) && circleHitsTile(x, y, r, tx, ty)) return true;
  return false;
}

/** Push a circle out of any solid tiles it overlaps (minimum-translation per tile). */
export function resolveCircle(g: Grid, p: { x: number; y: number }, r: number) {
  for (let iter = 0; iter < 3; iter++) {
    let moved = false;
    const x0 = Math.floor(p.x - r), x1 = Math.floor(p.x + r);
    const y0 = Math.floor(p.y - r), y1 = Math.floor(p.y + r);
    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        if (!blocksTank(tileAt(g, tx, ty))) continue;
        const nx = Math.max(tx, Math.min(p.x, tx + 1));
        const ny = Math.max(ty, Math.min(p.y, ty + 1));
        let dx = p.x - nx, dy = p.y - ny;
        const d2 = dx * dx + dy * dy;
        if (d2 >= r * r) continue;
        const d = Math.sqrt(d2);
        if (d < 1e-6) { // centre inside tile: push out along the shortest axis
          const left = p.x - tx, right = tx + 1 - p.x, up = p.y - ty, down = ty + 1 - p.y;
          const m = Math.min(left, right, up, down);
          if (m === left) p.x = tx - r; else if (m === right) p.x = tx + 1 + r;
          else if (m === up) p.y = ty - r; else p.y = ty + 1 + r;
        } else {
          dx /= d; dy /= d;
          p.x = nx + dx * r; p.y = ny + dy * r;
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
}

/**
 * Shared tank movement used by both the server and client-side prediction.
 * The hull turns toward the input direction (either end can lead), and the
 * tank only drives when the hull is roughly aligned.
 */
export function moveTank(g: Grid, t: Pick<Tank, 'x' | 'y' | 'hull' | 'speed'> & { vx: number; vy: number }, mx: number, my: number, dt: number, turnSpeed: number) {
  const len = Math.hypot(mx, my);
  if (len < 0.01 || t.speed <= 0) { t.vx = 0; t.vy = 0; return; }
  mx /= len; my /= len;
  const target = Math.atan2(my, mx);
  let diff = angleDiff(t.hull, target);
  // Treat the hull as symmetric so the tank can reverse without turning around.
  if (Math.abs(diff) > Math.PI / 2) diff = angleDiff(t.hull, target + Math.PI);
  const step = Math.sign(diff) * Math.min(Math.abs(diff), turnSpeed * dt);
  t.hull = wrapAngle(t.hull + step);
  const remaining = Math.abs(diff - step);
  const factor = Math.max(0, Math.cos(Math.min(remaining * 2, Math.PI / 2)));
  const sp = t.speed * factor;
  t.vx = mx * sp; t.vy = my * sp;
  t.x += t.vx * dt;
  t.y += t.vy * dt;
  resolveCircle(g, t, TANK_RADIUS);
}

export function wrapAngle(a: number) {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
export function angleDiff(from: number, to: number) { return wrapAngle(to - from); }

/**
 * Advance a moving point by (dx, dy), reflecting off shell-blocking tiles.
 * Returns the number of bounces that happened.
 */
export function stepShell(g: Grid, s: { x: number; y: number; vx: number; vy: number }, dt: number, onBounce?: (x: number, y: number) => void) {
  const dist = Math.hypot(s.vx, s.vy) * dt;
  const n = Math.max(1, Math.ceil(dist / SHELL_STEP));
  const sdt = dt / n;
  let bounces = 0;
  for (let i = 0; i < n; i++) {
    const nx = s.x + s.vx * sdt;
    if (circleBlocked(g, nx, s.y, SHELL_RADIUS, blocksShell)) {
      s.vx = -s.vx; bounces++; onBounce?.(s.x, s.y);
    } else s.x = nx;
    const ny = s.y + s.vy * sdt;
    if (circleBlocked(g, s.x, ny, SHELL_RADIUS, blocksShell)) {
      s.vy = -s.vy; bounces++; onBounce?.(s.x, s.y);
    } else s.y = ny;
  }
  return bounces;
}

export interface TraceResult { hit: Tank | null; length: number; points: { x: number; y: number }[] }

/**
 * Simulate a shell path (ignoring other shells) for AI aiming.
 * Returns the first tank the shell would reach.
 */
export function traceShot(world: World, shooter: Tank, x: number, y: number, angle: number, bounces: number, maxLen = 26): TraceResult {
  const s = { x, y, vx: Math.cos(angle), vy: Math.sin(angle) };
  const points = [{ x, y }];
  const step = 0.2;
  let len = 0, left = bounces;
  if (circleBlocked(world, x, y, SHELL_RADIUS, blocksShell)) return { hit: null, length: 0, points };
  while (len < maxLen) {
    const b = stepShell(world, s, step);
    len += step;
    if (b > 0) {
      points.push({ x: s.x, y: s.y });
      left -= b;
      if (left < 0) return { hit: null, length: len, points };
    }
    for (const t of world.tanks) {
      if (!t.alive) continue;
      if (t === shooter && len < 1) continue;
      const dx = t.x - s.x, dy = t.y - s.y;
      if (dx * dx + dy * dy < (TANK_RADIUS + SHELL_RADIUS + 0.05) ** 2) {
        points.push({ x: s.x, y: s.y });
        return { hit: t, length: len, points };
      }
    }
  }
  points.push({ x: s.x, y: s.y });
  return { hit: null, length: len, points };
}

/** Straight-line clear check between two points for tanks (used by AI). */
export function lineClear(g: Grid, x0: number, y0: number, x1: number, y1: number, blocks: (t: Tile) => boolean) {
  const d = Math.hypot(x1 - x0, y1 - y0);
  const n = Math.ceil(d / 0.2);
  for (let i = 1; i < n; i++) {
    const x = x0 + ((x1 - x0) * i) / n, y = y0 + ((y1 - y0) * i) / n;
    if (blocks(tileAt(g, Math.floor(x), Math.floor(y)))) return false;
  }
  return true;
}
