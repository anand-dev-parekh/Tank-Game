# Ricochet Rumble

A top-down tank game for the browser with online multiplayer: ricocheting shells, mines, destructible crates, pits and a roster of AI tanks with distinct personalities.

## Modes
- **Campaign**: co-op for 1–4 players through 20 missions. The team shares a pool of lives, with a bonus life every 5 missions.
- **Survival**: co-op waves on rotating arenas. Waves get bigger and unlock tougher tanks as you go.
- **Versus**: free-for-all or 2v2, best of N rounds. Optional bots fill empty slots.

## Controls
WASD / arrows move · mouse aims · click fires · Space or right-click lays a mine · M mutes · Esc opens the menu.
Gamepad: left stick moves · right stick aims · RT fires · A lays a mine.

## Run locally
```bash
npm install
npm run dev        # wrangler dev (game server, :8787) + Vite (client, :5173)
```
Open http://localhost:5173. **Play Solo** runs the game entirely in the browser. **Create Online Room** gives you a code and an invite link; open it in another tab or on another machine to join.
Add `?lag=150` to the URL to simulate network latency.

```bash
npm test           # simulation unit tests (vitest)
npm run typecheck
```

## Deploy (free, Cloudflare)
```bash
npx wrangler login
npm run deploy     # builds the client and deploys the Worker + Durable Objects
```
One Worker serves the static client and routes `/api/room/:code` WebSockets to one Durable Object per room. Both run on the Workers free plan.

## Layout
- `shared/`: the game itself, shared by server and client (`sim.ts`, `physics.ts`, `ai.ts`, `game.ts`, levels, tuning in `config.ts`, enemy roster in `archetypes.ts`).
- `server/`: Cloudflare Worker + `Room` Durable Object running the authoritative 30 Hz loop.
- `client/`: Vite + Canvas 2D renderer, client-side prediction and interpolation, and synthesized audio (`audio.ts`).
