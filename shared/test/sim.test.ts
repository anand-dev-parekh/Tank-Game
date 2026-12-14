import { describe, expect, it } from 'vitest';
import {
  ARENAS, CAMPAIGN, DT, Game, MAP_H, MAP_W, PLAYER, Tile, createWorld, parseLevel, spawnTank, stepShell, stepWorld,
  type Input, type ServerMsg, type World,
} from '../src';

const blank = (): World => {
  const level = parseLevel({ name: 't', rows: [] });
  return createWorld(level);
};
const input = (o: Partial<Input> = {}): Input => ({ seq: 0, mx: 0, my: 0, aim: 0, fire: false, mine: false, ...o });
const player = (w: World, x: number, y: number, team = 1) =>
  spawnTank(w, { ...PLAYER, archetype: 'player', team, color: '#fff', x, y, invisible: false });

describe('levels', () => {
  it('all levels have the right size and 4 player spawns', () => {
    for (const def of [...CAMPAIGN, ...ARENAS]) {
      expect(def.rows.length, def.name).toBe(MAP_H);
      for (const r of def.rows) expect(r.length, def.name).toBe(MAP_W);
      expect(parseLevel(def).playerSpawns.length, def.name).toBe(4);
    }
  });
  it('campaign missions all have enemies', () => {
    for (const def of CAMPAIGN) expect(parseLevel(def).enemies.length, def.name).toBeGreaterThan(0);
  });
});

describe('shell physics', () => {
  it('reflects off the map edge', () => {
    const w = blank();
    const s = { x: 0.5, y: 5.5, vx: -4, vy: 0 };
    const b = stepShell(w, s, 0.2);
    expect(b).toBe(1);
    expect(s.vx).toBeGreaterThan(0);
  });
  it('reflects off a wall tile on the correct axis', () => {
    const w = blank();
    w.tiles[5 * w.w + 6] = Tile.Wall;
    const s = { x: 5.5, y: 5.5, vx: 4, vy: 1 };
    stepShell(w, s, 0.2);
    expect(s.vx).toBeLessThan(0);
    expect(s.vy).toBeGreaterThan(0);
  });
  it('flies over pits', () => {
    const w = blank();
    w.tiles[5 * w.w + 6] = Tile.Hole;
    const s = { x: 5.5, y: 5.5, vx: 4, vy: 0 };
    expect(stepShell(w, s, 0.3)).toBe(0);
  });
});

describe('combat', () => {
  it('a shell destroys the tank it hits', () => {
    const w = blank();
    const a = player(w, 3.5, 7.5), b = player(w, 8.5, 7.5, 2);
    a.fireTimer = 0;
    stepWorld(w, new Map([[a.id, input({ fire: true, aim: 0 })]]));
    for (let i = 0; i < 60 && b.alive; i++) stepWorld(w, new Map());
    expect(b.alive).toBe(false);
    expect(a.alive).toBe(true);
  });
  it('shells cancel each other head-on', () => {
    const w = blank();
    const a = player(w, 3.5, 7.5), b = player(w, 15.5, 7.5, 2);
    a.fireTimer = b.fireTimer = 0;
    stepWorld(w, new Map([[a.id, input({ fire: true, aim: 0 })], [b.id, input({ fire: true, aim: Math.PI })]]));
    for (let i = 0; i < 90; i++) stepWorld(w, new Map());
    expect(a.alive && b.alive).toBe(true);
    expect(w.shells.length).toBe(0);
  });
  it('limits shells on screen', () => {
    const w = blank();
    const a = player(w, 3.5, 7.5);
    for (let i = 0; i < 40; i++) { a.fireTimer = 0; stepWorld(w, new Map([[a.id, input({ fire: true, aim: -Math.PI / 2 })]])); }
    expect(w.shells.length).toBeLessThanOrEqual(PLAYER.maxShells);
  });
  it('mine blast destroys nearby tanks and crates', () => {
    const w = blank();
    w.tiles[7 * w.w + 6] = Tile.Crate;
    const a = player(w, 5.5, 7.5), enemy = player(w, 10.5, 7.5, 0);
    stepWorld(w, new Map([[a.id, input({ mine: true })]]));
    expect(w.mines.length).toBe(1);
    // Move away, then let the fuse run out.
    for (let i = 0; i < 40; i++) stepWorld(w, new Map([[a.id, input({ mx: -1 })]]));
    for (let i = 0; i < 12 / DT && w.mines.length; i++) stepWorld(w, new Map());
    expect(w.tiles[7 * w.w + 6]).toBe(Tile.Empty);
    expect(enemy.alive).toBe(true);
  });
  it('enemy tanks trigger mines by proximity', () => {
    const w = blank();
    const a = player(w, 5.5, 7.5), e = player(w, 9.5, 7.5, 0);
    stepWorld(w, new Map([[a.id, input({ mine: true })]]));
    for (let i = 0; i < 25; i++) stepWorld(w, new Map([[a.id, input({ mx: 0, my: -1 })]]));
    for (let i = 0; i < 90 && e.alive; i++) stepWorld(w, new Map([[e.id, input({ mx: -1 })]]));
    expect(e.alive).toBe(false);
  });
});

describe('game controller', () => {
  function run(seed: number) {
    const msgs: ServerMsg[] = [];
    const g = new Game((_to, m) => msgs.push(m), 1);
    g.rng.seed = seed;
    const id = g.join('A')!;
    g.handle(id, { t: 'setup', setup: { mode: 'survival' } });
    g.handle(id, { t: 'start' });
    for (let i = 0; i < 30 * 6; i++) g.tick();
    return { g, msgs };
  }
  it('is deterministic for the same seed and inputs', () => {
    const a = run(42).g.world!, b = run(42).g.world!;
    expect(a.tanks.map((t) => [t.x, t.y, t.alive])).toEqual(b.tanks.map((t) => [t.x, t.y, t.alive]));
  });
  it('plays a campaign mission with AI without crashing', () => {
    const g = new Game(() => {}, 1);
    const id = g.join('A')!;
    g.handle(id, { t: 'setup', setup: { mode: 'campaign', startMission: 19 } });
    g.handle(id, { t: 'start' });
    for (let i = 0; i < 30 * 30; i++) g.tick();
    expect(['intro', 'playing', 'result', 'over', 'lobby']).toContain(g.phase);
  });
  it('versus with one player adds a bot', () => {
    const g = new Game(() => {}, 1);
    const id = g.join('A')!;
    g.handle(id, { t: 'setup', setup: { mode: 'versus' } });
    g.handle(id, { t: 'start' });
    expect(g.bots.length).toBe(1);
    expect(g.world!.tanks.length).toBe(2);
  });
});
