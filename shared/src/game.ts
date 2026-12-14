import { createAI, thinkAI, type AIState } from './ai';
import { ARCHETYPES } from './archetypes';
import {
  BONUS_LIFE_EVERY, CAMPAIGN_START_LIVES, DT, INTRO_TIME, MAX_PLAYERS, PLAYER, PLAYER_COLORS, RESULT_TIME, SNAPSHOT_EVERY,
} from './config';
import { parseLevel, type LevelDef, type ParsedLevel } from './level';
import { ARENAS } from './levels/arenas';
import { CAMPAIGN } from './levels/campaign';
import { blocksTank, tileAt } from './physics';
import {
  DEFAULT_SETUP, type ClientMsg, type Hud, type LobbyPlayer, type Phase, type ServerMsg, type Setup,
} from './protocol';
import { Rng } from './rng';
import { createWorld, spawnTank, stepWorld } from './sim';
import type { Input, Tank, World } from './types';

interface Player {
  id: string; name: string; slot: number;
  queue: Input[]; last: Input; ack: number;
  tankId: number | null;
  score: number; // kills (co-op) or round wins (versus)
}

interface Bot { key: string; name: string; slot: number; tankId: number | null; score: number }

const r2 = (n: number) => Math.round(n * 100) / 100;
const emptyInput = (): Input => ({ seq: 0, mx: 0, my: 0, aim: 0, fire: false, mine: false });

export type SendFn = (to: string | null, msg: ServerMsg) => void;

/**
 * Authoritative game controller: owns players, the lobby, the current mode and
 * the world. Runs identically in a Cloudflare Durable Object and in the browser
 * for offline play.
 */
export class Game {
  players = new Map<string, Player>();
  bots: Bot[] = [];
  hostId: string | null = null;
  setup: Setup = { ...DEFAULT_SETUP };
  phase: Phase = 'lobby';
  phaseTimer = 0;
  world: World | null = null;
  gen = 0;
  ai = new Map<number, AIState>();
  rng = new Rng(Date.now() & 0xffffffff);
  banner: { title: string; sub?: string } | undefined;
  title = '';

  // Mode state
  mission = 0;
  lives = 0;
  wave = 0;
  round = 0;
  private nextAfterResult: (() => void) | null = null;
  private idCounter = 0;
  private ticks = 0;

  constructor(private send: SendFn, private snapshotEvery = SNAPSHOT_EVERY) {}

  // ---------- Connections ----------
  join(name: string): string | null {
    if (this.players.size >= MAX_PLAYERS) return null;
    const used = new Set([...this.players.values()].map((p) => p.slot));
    let slot = 0;
    while (used.has(slot)) slot++;
    const id = `p${++this.idCounter}`;
    this.players.set(id, {
      id, name: name.slice(0, 16) || `Player ${slot + 1}`, slot, queue: [], last: emptyInput(), ack: 0, tankId: null, score: 0,
    });
    if (!this.hostId) this.hostId = id;
    this.send(id, { t: 'welcome', id });
    this.broadcastLobby();
    if (this.world) this.sendWorld(id);
    return id;
  }

  leave(id: string) {
    const p = this.players.get(id);
    if (!p) return;
    if (p.tankId !== null && this.world) {
      const t = this.world.tanks.find((t) => t.id === p.tankId);
      if (t) t.alive = false;
    }
    this.players.delete(id);
    if (this.hostId === id) this.hostId = this.players.keys().next().value ?? null;
    if (this.players.size === 0) this.toLobby();
    this.broadcastLobby();
  }

  get empty() { return this.players.size === 0; }
  get running() { return this.phase !== 'lobby'; }

  handle(id: string, msg: ClientMsg) {
    const p = this.players.get(id);
    if (!p) return;
    switch (msg.t) {
      case 'input': {
        const i = msg.i;
        if (typeof i?.seq !== 'number') return;
        p.queue.push({ seq: i.seq, mx: clamp(i.mx), my: clamp(i.my), aim: +i.aim || 0, fire: !!i.fire, mine: !!i.mine });
        // Bound latency: collapse old inputs but keep their button presses.
        while (p.queue.length > 4) {
          const old = p.queue.shift()!;
          p.queue[0].fire ||= old.fire; p.queue[0].mine ||= old.mine;
        }
        break;
      }
      case 'setup':
        if (id !== this.hostId || this.phase !== 'lobby') return;
        this.setup = sanitizeSetup({ ...this.setup, ...msg.setup });
        this.broadcastLobby();
        break;
      case 'start':
        if (id === this.hostId && this.phase === 'lobby') this.start();
        break;
      case 'toLobby':
        if (id === this.hostId) this.toLobby();
        break;
    }
  }

  // ---------- Lobby ----------
  lobbyPlayers(): LobbyPlayer[] {
    return [...this.players.values()].sort((a, b) => a.slot - b.slot)
      .map((p) => ({ id: p.id, name: p.name, color: PLAYER_COLORS[p.slot], host: p.id === this.hostId }));
  }
  broadcastLobby() {
    this.send(null, { t: 'lobby', players: this.lobbyPlayers(), setup: this.setup, inGame: this.running, missions: CAMPAIGN.map((m) => m.name) });
  }

  toLobby() {
    this.phase = 'lobby';
    this.world = null;
    this.banner = undefined;
    this.broadcastLobby();
  }

  start() {
    for (const p of this.players.values()) p.score = 0;
    this.bots = [];
    const s = this.setup;
    if (s.mode === 'campaign') {
      this.mission = s.startMission;
      this.lives = CAMPAIGN_START_LIVES + Math.max(0, this.players.size - 1);
      this.loadMission();
    } else if (s.mode === 'survival') {
      this.wave = 1;
      this.loadWave();
    } else {
      const used = new Set([...this.players.values()].map((p) => p.slot));
      let bots = s.bots;
      if (this.players.size + bots < 2) bots = 1;
      for (let slot = 0; slot < MAX_PLAYERS && this.bots.length < bots; slot++) {
        if (!used.has(slot)) this.bots.push({ key: `bot${slot}`, name: `Bot ${this.bots.length + 1}`, slot, tankId: null, score: 0 });
      }
      this.round = 1;
      this.loadRound();
    }
    this.broadcastLobby();
  }

  // ---------- World setup helpers ----------
  private beginLevel(level: ParsedLevel, title: string, bannerTitle: string, sub?: string) {
    this.world = createWorld(level);
    this.ai.clear();
    this.gen++;
    this.title = title;
    this.banner = { title: bannerTitle, sub };
    this.phase = 'intro';
    this.phaseTimer = INTRO_TIME;
    for (const p of this.players.values()) { p.queue = []; p.tankId = null; }
    this.sendWorld(null);
  }

  private spawnPlayer(p: { slot: number; tankId: number | null }, at: { x: number; y: number }, team: number, playerId?: string, botArch?: string) {
    const w = this.world!;
    const facing = at.x < w.w / 2 ? 0 : Math.PI;
    if (botArch) {
      const a = ARCHETYPES[botArch];
      const t = spawnTank(w, { ...a, archetype: botArch, team, color: PLAYER_COLORS[p.slot], x: at.x, y: at.y, facing, invisible: false });
      this.ai.set(t.id, createAI(a, this.rng));
      p.tankId = t.id;
      return t;
    }
    const t = spawnTank(w, { ...PLAYER, archetype: 'player', playerId, team, color: PLAYER_COLORS[p.slot], x: at.x, y: at.y, facing, invisible: false });
    p.tankId = t.id;
    return t;
  }

  private spawnEnemy(type: string, x: number, y: number) {
    const a = ARCHETYPES[type];
    const t = spawnTank(this.world!, { ...a, archetype: type, team: 0, color: a.color, x, y, facing: Math.PI });
    this.ai.set(t.id, createAI(a, this.rng));
  }

  private spawnSpot(level: ParsedLevel, slot: number) {
    return level.playerSpawns[slot] ?? level.playerSpawns[0];
  }

  // ---------- Campaign ----------
  private loadMission() {
    const def = CAMPAIGN[this.mission];
    const level = parseLevel(def);
    const n = this.mission + 1;
    this.beginLevel(level, `Mission ${n}: ${def.name}`, `Mission ${n}`, `${def.name} · ${level.enemies.length} enemy tank${level.enemies.length === 1 ? '' : 's'}`);
    for (const p of this.players.values()) this.spawnPlayer(p, this.spawnSpot(level, p.slot), 1, p.id);
    for (const e of level.enemies) this.spawnEnemy(e.type, e.x, e.y);
  }

  // ---------- Survival ----------
  private loadWave() {
    const def = ARENAS[(this.wave - 1) % ARENAS.length];
    const level = parseLevel(def);
    this.beginLevel(level, `Wave ${this.wave} · ${def.name}`, `Wave ${this.wave}`, def.name);
    const players: Tank[] = [];
    for (const p of this.players.values()) players.push(this.spawnPlayer(p, this.spawnSpot(level, p.slot), 1, p.id));
    // Spend a budget on unlocked archetypes, favouring tougher ones as waves rise.
    let budget = Math.round(2 + this.wave * 1.6);
    const pool = Object.values(ARCHETYPES).filter((a) => a.unlockWave <= this.wave);
    const roster: string[] = [];
    while (budget > 0 && roster.length < 12) {
      const affordable = pool.filter((a) => a.cost <= budget);
      if (!affordable.length) break;
      affordable.sort((a, b) => b.cost - a.cost);
      const pick = this.rng.next() < 0.5 ? affordable[0] : this.rng.pick(affordable);
      roster.push(pick.id);
      budget -= pick.cost;
    }
    const spots = this.freeSpots(this.world!, players, 6);
    for (const type of roster) {
      const s = spots.splice(this.rng.int(spots.length), 1)[0];
      if (s) this.spawnEnemy(type, s.x, s.y);
    }
  }

  private freeSpots(w: World, avoid: Tank[], minDist: number) {
    const out: { x: number; y: number }[] = [];
    for (let y = 0; y < w.h; y++) for (let x = 0; x < w.w; x++) {
      if (blocksTank(tileAt(w, x, y))) continue;
      const cx = x + 0.5, cy = y + 0.5;
      if (avoid.every((t) => Math.hypot(t.x - cx, t.y - cy) >= minDist)) out.push({ x: cx, y: cy });
    }
    return out;
  }

  // ---------- Versus ----------
  private versusTeam(slot: number) { return this.setup.teams ? (slot % 2) + 1 : 10 + slot; }

  private loadRound() {
    const def: LevelDef = ARENAS[this.rng.int(ARENAS.length)];
    const level = parseLevel(def);
    this.beginLevel(level, `Round ${this.round} · ${def.name}`, `Round ${this.round}`, `${def.name} · first to ${this.setup.rounds}`);
    for (const p of this.players.values()) this.spawnPlayer(p, this.spawnSpot(level, p.slot), this.versusTeam(p.slot), p.id);
    for (const b of this.bots) this.spawnPlayer(b, this.spawnSpot(level, b.slot), this.versusTeam(b.slot), undefined, 'duelist');
  }

  // ---------- Tick ----------
  tick() {
    if (this.phase === 'lobby' || !this.world) return;
    const w = this.world;
    this.phaseTimer -= DT;
    const inputs = new Map<number, Input>();

    for (const p of this.players.values()) {
      const next = p.queue.shift();
      if (next) { p.ack = next.seq; p.last = next; }
      const inp = next ?? { ...p.last, fire: false, mine: false };
      if (this.phase === 'playing' && p.tankId !== null) inputs.set(p.tankId, inp);
    }

    if (this.phase === 'intro' && this.phaseTimer <= 0) { this.phase = 'playing'; this.banner = undefined; }

    if (this.phase === 'playing') {
      for (const t of w.tanks) {
        const st = this.ai.get(t.id);
        if (st && t.alive) inputs.set(t.id, thinkAI(w, t, st, this.rng, 0));
      }
      const before = new Set(w.tanks.filter((t) => t.alive).map((t) => t.id));
      stepWorld(w, inputs);
      this.creditKills(before);
      this.checkOutcome();
    } else if (this.phase === 'result' || this.phase === 'over') {
      if (this.phaseTimer <= 0) {
        const next = this.nextAfterResult;
        this.nextAfterResult = null;
        if (this.phase === 'over' || !next) this.toLobby(); else next();
      }
    }

    if (++this.ticks % this.snapshotEvery === 0) this.snapshot();
  }

  private creditKills(before: Set<number>) {
    const w = this.world!;
    if (this.setup.mode === 'versus') return;
    for (const e of w.events) {
      if (e.k !== 'tankDead' || !before.has(e.tank)) continue;
      const victim = w.tanks.find((t) => t.id === e.tank);
      if (!victim || victim.team !== 0) continue;
      for (const p of this.players.values()) if (p.tankId === e.by) p.score++;
    }
  }

  private livePlayers() {
    const w = this.world!;
    return w.tanks.filter((t) => t.alive && (t.playerId || this.bots.some((b) => b.tankId === t.id)));
  }

  private endWith(title: string, sub: string | undefined, next: (() => void) | null, over = false) {
    this.phase = over ? 'over' : 'result';
    this.phaseTimer = over ? RESULT_TIME * 2 : RESULT_TIME;
    this.banner = { title, sub };
    this.nextAfterResult = next;
  }

  private checkOutcome() {
    const w = this.world!;
    const mode = this.setup.mode;
    if (mode === 'campaign' || mode === 'survival') {
      const enemies = w.tanks.filter((t) => t.alive && t.team === 0).length;
      const players = w.tanks.filter((t) => t.alive && t.team === 1).length;
      if (players === 0 && this.players.size > 0) {
        if (mode === 'survival') {
          this.endWith('Overrun!', `You survived ${this.wave - 1} wave${this.wave === 2 ? '' : 's'}`, null, true);
        } else {
          this.lives--;
          if (this.lives <= 0) this.endWith('Game Over', `Reached mission ${this.mission + 1}`, null, true);
          else this.endWith('Mission Failed', `${this.lives} ${this.lives === 1 ? 'life' : 'lives'} left`, () => this.loadMission());
        }
      } else if (enemies === 0) {
        if (mode === 'survival') {
          this.endWith(`Wave ${this.wave} cleared!`, 'Fallen tanks rejoin next wave', () => { this.wave++; this.loadWave(); });
        } else if (this.mission + 1 >= CAMPAIGN.length) {
          this.endWith('Campaign Complete!', 'Every mission cleared. Well fought!', null, true);
        } else {
          const bonus = (this.mission + 1) % BONUS_LIFE_EVERY === 0;
          if (bonus) this.lives++;
          this.endWith('Mission Cleared!', bonus ? 'Bonus life earned!' : undefined, () => { this.mission++; this.loadMission(); });
        }
      }
    } else {
      const alive = this.livePlayers();
      const teams = new Set(alive.map((t) => t.team));
      if (teams.size <= 1) {
        let title = 'Draw!';
        if (teams.size === 1) {
          const team = [...teams][0];
          const winners = [...this.players.values()].filter((p) => this.versusTeam(p.slot) === team);
          const botWinners = this.bots.filter((b) => this.versusTeam(b.slot) === team);
          for (const x of [...winners, ...botWinners]) x.score++;
          const names = [...winners.map((p) => p.name), ...botWinners.map((b) => b.name)];
          title = `${names.join(' & ')} win${names.length === 1 ? 's' : ''} the round!`;
        }
        const top = Math.max(0, ...[...this.players.values()].map((p) => p.score), ...this.bots.map((b) => b.score));
        if (top >= this.setup.rounds) {
          const champs = [...[...this.players.values()].filter((p) => p.score === top).map((p) => p.name), ...this.bots.filter((b) => b.score === top).map((b) => b.name)];
          this.endWith(`${champs.join(' & ')} win${champs.length === 1 ? 's' : ''} the match!`, undefined, null, true);
        } else this.endWith(title, undefined, () => { this.round++; this.loadRound(); });
      }
    }
  }

  // ---------- Networking ----------
  private sendWorld(to: string | null) {
    const w = this.world!;
    this.send(to, { t: 'world', w: w.w, h: w.h, tiles: Array.from(w.tiles), gen: this.gen });
  }

  private hud(): Hud {
    const w = this.world!;
    const mode = this.setup.mode;
    const alive = new Set(w.tanks.filter((t) => t.alive).map((t) => t.id));
    const scores = [
      ...[...this.players.values()].map((p) => ({ name: p.name, color: PLAYER_COLORS[p.slot], value: p.score, alive: p.tankId !== null && alive.has(p.tankId), slot: p.slot })),
      ...this.bots.map((b) => ({ name: b.name, color: PLAYER_COLORS[b.slot], value: b.score, alive: b.tankId !== null && alive.has(b.tankId), slot: b.slot })),
    ].sort((a, b) => a.slot - b.slot).map(({ slot: _s, ...rest }) => rest);
    return {
      mode, title: this.title, scores,
      lives: mode === 'campaign' ? this.lives : undefined,
      enemiesLeft: mode === 'versus' ? undefined : w.tanks.filter((t) => t.alive && t.team === 0).length,
      scoreLabel: mode === 'versus' ? 'wins' : '',
    };
  }

  private snapshot() {
    const w = this.world;
    if (!w) return;
    const layers = new Set<number>();
    for (const t of w.tanks) if (t.alive && t.team === 0) layers.add(ARCHETYPES[t.archetype]?.layer ?? 0);
    if (this.setup.mode === 'versus') for (const t of w.tanks) if (t.alive) layers.add(4);
    const base = {
      t: 'snap' as const, tick: w.tick, gen: this.gen, phase: this.phase, banner: this.banner, hud: this.hud(),
      tanks: w.tanks.map((t) => ({
        id: t.id, a: t.archetype, c: t.color, x: r2(t.x), y: r2(t.y), h: r2(t.hull), tu: r2(t.turret), al: t.alive,
        p: t.playerId, inv: t.invisible || undefined, tm: t.team,
      })),
      shells: w.shells.map((s) => ({ id: s.id, x: r2(s.x), y: r2(s.y), vx: r2(s.vx), vy: r2(s.vy), f: s.fast })),
      mines: w.mines.map((m) => ({ id: m.id, x: r2(m.x), y: r2(m.y), age: r2(m.age), fuse: r2(m.fuse) })),
      events: w.events,
      layers: [...layers],
    };
    for (const p of this.players.values()) this.send(p.id, { ...base, ack: p.ack });
    w.events = [];
  }
}

function clamp(n: number) { n = +n || 0; return Math.max(-1, Math.min(1, n)); }

function sanitizeSetup(s: Setup): Setup {
  return {
    mode: (['campaign', 'survival', 'versus'] as const).includes(s.mode) ? s.mode : 'campaign',
    teams: !!s.teams,
    bots: Math.max(0, Math.min(3, Math.floor(+s.bots || 0))),
    rounds: Math.max(1, Math.min(9, Math.floor(+s.rounds || 3))),
    startMission: Math.max(0, Math.min(CAMPAIGN.length - 1, Math.floor(+s.startMission || 0))),
  };
}
