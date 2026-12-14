import type { GameEvent, Input } from './types';

export type Mode = 'campaign' | 'survival' | 'versus';

export interface Setup {
  mode: Mode;
  teams: boolean; // versus: 2v2 instead of free-for-all
  bots: number; // versus: AI opponents to add
  rounds: number; // versus: round wins needed
  startMission: number; // campaign: mission index to begin at
}

export const DEFAULT_SETUP: Setup = { mode: 'campaign', teams: false, bots: 0, rounds: 3, startMission: 0 };

export type ClientMsg =
  | { t: 'hello'; name: string }
  | { t: 'input'; i: Input }
  | { t: 'setup'; setup: Partial<Setup> }
  | { t: 'start' }
  | { t: 'toLobby' };

export interface LobbyPlayer { id: string; name: string; color: string; host: boolean }

export interface TankSnap {
  id: number; a: string; c: string; x: number; y: number; h: number; tu: number;
  al: boolean; p?: string; inv?: boolean; tm: number;
}
export interface ShellSnap { id: number; x: number; y: number; vx: number; vy: number; f: boolean }
export interface MineSnap { id: number; x: number; y: number; age: number; fuse: number }

export type Phase = 'lobby' | 'intro' | 'playing' | 'result' | 'over';

export interface Hud {
  mode: Mode;
  title: string; // e.g. "Mission 4: Long Sight"
  lives?: number;
  enemiesLeft?: number;
  scores: { name: string; color: string; value: number; alive: boolean }[];
  scoreLabel: string;
}

export type ServerMsg =
  | { t: 'welcome'; id: string }
  | { t: 'lobby'; players: LobbyPlayer[]; setup: Setup; inGame: boolean; missions: string[] }
  | { t: 'world'; w: number; h: number; tiles: number[]; gen: number }
  | {
      t: 'snap'; tick: number; ack: number; gen: number; phase: Phase;
      banner?: { title: string; sub?: string };
      hud: Hud;
      tanks: TankSnap[]; shells: ShellSnap[]; mines: MineSnap[];
      events: (GameEvent & { t: number })[];
      layers: number[]; // music layers active (archetype layers alive)
    }
  | { t: 'error'; msg: string };
