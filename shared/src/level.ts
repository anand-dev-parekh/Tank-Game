import { ENEMY_LETTERS } from './archetypes';
import { MAP_H, MAP_W } from './config';
import { Tile } from './types';

/**
 * Level text format (MAP_W x MAP_H):
 *   .  floor        #  wall        x  crate (destroyed by mines)
 *   o  pit (blocks tanks, shells fly over)
 *   1-4  player spawns     a-h  enemy spawns (see ENEMY_LETTERS)
 */
export interface LevelDef { name: string; rows: string[] }

export interface ParsedLevel {
  name: string;
  w: number; h: number;
  tiles: Uint8Array;
  playerSpawns: { x: number; y: number }[];
  enemies: { type: string; x: number; y: number }[];
}

export function parseLevel(def: LevelDef): ParsedLevel {
  const w = MAP_W, h = MAP_H;
  const tiles = new Uint8Array(w * h);
  const spawns: ({ x: number; y: number } | undefined)[] = [];
  const enemies: ParsedLevel['enemies'] = [];
  for (let y = 0; y < h; y++) {
    const row = def.rows[y] ?? '';
    for (let x = 0; x < w; x++) {
      const c = row[x] ?? '.';
      let t = Tile.Empty;
      if (c === '#') t = Tile.Wall;
      else if (c === 'x') t = Tile.Crate;
      else if (c === 'o') t = Tile.Hole;
      else if (c >= '1' && c <= '4') spawns[+c - 1] = { x: x + 0.5, y: y + 0.5 };
      else if (ENEMY_LETTERS[c]) enemies.push({ type: ENEMY_LETTERS[c], x: x + 0.5, y: y + 0.5 });
      tiles[y * w + x] = t;
    }
  }
  return { name: def.name, w, h, tiles, playerSpawns: spawns.filter(Boolean) as { x: number; y: number }[], enemies };
}
