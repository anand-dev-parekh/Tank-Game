export const enum Tile { Empty = 0, Wall = 1, Crate = 2, Hole = 3 }

export interface Input {
  seq: number;
  mx: number; // -1..1
  my: number; // -1..1
  aim: number; // turret angle (radians)
  fire: boolean; // pressed since last input
  mine: boolean;
}

export interface Tank {
  id: number;
  archetype: string; // 'player' or an enemy archetype id
  playerId?: string;
  team: number;
  color: string;
  x: number; y: number;
  vx: number; vy: number;
  hull: number; turret: number;
  alive: boolean;
  speed: number;
  maxShells: number; maxMines: number;
  bounces: number; fastShell: boolean;
  fireCooldown: number; mineCooldown: number;
  fireTimer: number; mineTimer: number;
  invisible: boolean;
}

export interface Shell {
  id: number; owner: number;
  x: number; y: number; vx: number; vy: number;
  bouncesLeft: number; fast: boolean;
}

export interface Mine {
  id: number; owner: number; team: number;
  x: number; y: number;
  age: number; fuse: number;
}

export type GameEvent =
  | { k: 'shot'; x: number; y: number; tank: number; fast: boolean }
  | { k: 'fizzle'; x: number; y: number }
  | { k: 'bounce'; x: number; y: number }
  | { k: 'shellPop'; x: number; y: number }
  | { k: 'tankDead'; x: number; y: number; tank: number; color: string; by: number }
  | { k: 'mineLaid'; x: number; y: number }
  | { k: 'boom'; x: number; y: number }
  | { k: 'crate'; tx: number; ty: number };

export interface World {
  w: number; h: number;
  tiles: Uint8Array;
  tanks: Tank[];
  shells: Shell[];
  mines: Mine[];
  tick: number;
  nextId: number;
  events: (GameEvent & { t: number })[];
}
