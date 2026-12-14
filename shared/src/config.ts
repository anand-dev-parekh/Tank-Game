// All gameplay tuning lives here. Units: 1 = one tile; time in seconds.
export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;
export const SNAPSHOT_EVERY = 2; // ticks between network snapshots (15 Hz)

export const MAP_W = 22;
export const MAP_H = 15;

export const TANK_RADIUS = 0.36;
export const MUZZLE_DIST = 0.6;
export const HULL_TURN_SPEED = 9; // rad/s

export const SHELL_RADIUS = 0.1;
export const SHELL_SPEED = 4.6;
export const FAST_SHELL_SPEED = 8.5;
export const SHELL_STEP = 0.05; // max physics sub-step distance

export const MINE_RADIUS = 0.22;
export const MINE_ARM_TIME = 0.6;
export const MINE_FUSE = 10;
export const MINE_TRIGGER_DIST = 0.85;
export const MINE_BLAST_RADIUS = 1.55;
export const MINE_CHAIN_DELAY = 0.15;

export const PLAYER = {
  speed: 2.0,
  maxShells: 5,
  maxMines: 2,
  bounces: 1,
  fireCooldown: 0.12,
  mineCooldown: 0.5,
  fastShell: false,
};

export const FRIENDLY_FIRE = true;

export const CAMPAIGN_START_LIVES = 3;
export const BONUS_LIFE_EVERY = 5;

export const INTRO_TIME = 2.5;
export const RESULT_TIME = 3;
export const MAX_PLAYERS = 4;
export const PLAYER_COLORS = ['#2f6fe0', '#e5483a', '#2fb36a', '#f2b632'];
