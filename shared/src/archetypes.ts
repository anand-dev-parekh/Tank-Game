// Original enemy roster. Each archetype is pure data consumed by the sim and AI.
export interface Archetype {
  id: string;
  name: string;
  color: string;
  speed: number; // tiles/s, 0 = stationary
  maxShells: number;
  bounces: number;
  fastShell: boolean;
  fireCooldown: number;
  maxMines: number;
  mineChance: number; // chance per second to lay a mine while moving
  turretSpeed: number; // rad/s
  aimError: number; // radians of random spread
  scanInterval: number; // seconds between shot searches
  bankShots: boolean; // searches ricochet angles, not just direct line
  lead: boolean; // leads moving targets
  dodge: number; // 0..1 chance of reacting to incoming shells
  aggression: number; // 0 = wanders, 1 = hunts the target
  invisible: boolean;
  /** Survival-mode cost and the wave it unlocks on. */
  cost: number;
  unlockWave: number;
  /** Music layer this tank adds while alive. */
  layer: number;
}

const base: Omit<Archetype, 'id' | 'name' | 'color' | 'cost' | 'unlockWave' | 'layer'> = {
  speed: 0, maxShells: 1, bounces: 1, fastShell: false, fireCooldown: 2,
  maxMines: 0, mineChance: 0, turretSpeed: 1.6, aimError: 0.12, scanInterval: 0.5,
  bankShots: false, lead: false, dodge: 0, aggression: 0, invisible: false,
};

export const ARCHETYPES: Record<string, Archetype> = {
  sentry: { ...base, id: 'sentry', name: 'Sentry', color: '#7d8796', cost: 1, unlockWave: 1, layer: 1,
    fireCooldown: 2.6, aimError: 0.2, turretSpeed: 1.2 },
  rover: { ...base, id: 'rover', name: 'Rover', color: '#9a8f5a', cost: 1, unlockWave: 1, layer: 2,
    speed: 1.0, fireCooldown: 2.2, aimError: 0.15, aggression: 0.2, dodge: 0.2 },
  lancer: { ...base, id: 'lancer', name: 'Lancer', color: '#3c8f8a', cost: 2, unlockWave: 3, layer: 3,
    speed: 0.6, bounces: 0, fastShell: true, fireCooldown: 1.8, aimError: 0.03, turretSpeed: 2.4,
    scanInterval: 0.3, lead: true, dodge: 0.3 },
  hornet: { ...base, id: 'hornet', name: 'Hornet', color: '#d9792b', cost: 2, unlockWave: 4, layer: 4,
    speed: 2.3, maxShells: 3, bounces: 0, fireCooldown: 0.5, aimError: 0.1, turretSpeed: 3.5,
    scanInterval: 0.25, dodge: 0.6, aggression: 0.9 },
  sapper: { ...base, id: 'sapper', name: 'Sapper', color: '#a0523d', cost: 2, unlockWave: 5, layer: 5,
    speed: 1.8, maxShells: 1, fireCooldown: 1.6, maxMines: 4, mineChance: 0.35, dodge: 0.5, aggression: 0.4 },
  banker: { ...base, id: 'banker', name: 'Banker', color: '#7a59c9', cost: 3, unlockWave: 6, layer: 6,
    speed: 1.1, maxShells: 2, bounces: 2, fireCooldown: 1.2, aimError: 0.04, turretSpeed: 2.2,
    scanInterval: 0.35, bankShots: true, dodge: 0.5, aggression: 0.3 },
  phantom: { ...base, id: 'phantom', name: 'Phantom', color: '#3a3f4a', cost: 4, unlockWave: 8, layer: 7,
    speed: 1.6, maxShells: 2, fireCooldown: 1.1, aimError: 0.06, turretSpeed: 2.6, maxMines: 2, mineChance: 0.15,
    bankShots: true, dodge: 0.7, aggression: 0.5, invisible: true },
  warden: { ...base, id: 'warden', name: 'Warden', color: '#c4a52c', cost: 5, unlockWave: 10, layer: 8,
    speed: 2.2, maxShells: 4, bounces: 1, fastShell: true, fireCooldown: 0.45, aimError: 0.03, turretSpeed: 3.8,
    scanInterval: 0.2, maxMines: 2, mineChance: 0.2, bankShots: true, lead: true, dodge: 0.9, aggression: 0.7 },
  // Versus bot: a well-rounded opponent with player-like stats.
  duelist: { ...base, id: 'duelist', name: 'Bot', color: '#555', cost: 99, unlockWave: 999, layer: 4,
    speed: 2.0, maxShells: 5, bounces: 1, fireCooldown: 0.35, aimError: 0.06, turretSpeed: 3.2,
    scanInterval: 0.3, maxMines: 2, mineChance: 0.1, bankShots: true, lead: true, dodge: 0.7, aggression: 0.6 },
};

/** Level-file letter → archetype id. */
export const ENEMY_LETTERS: Record<string, string> = {
  a: 'sentry', b: 'rover', c: 'lancer', d: 'hornet', e: 'sapper', f: 'banker', g: 'phantom', h: 'warden',
};
