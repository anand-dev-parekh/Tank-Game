import {
  DT, HULL_TURN_SPEED, MINE_ARM_TIME, PLAYER, moveTank, wrapAngle,
  type Input, type Phase, type ServerMsg, type Setup,
} from '@rr/shared';
import { Audio } from './audio';
import { Controls } from './input';
import { connectLocal, connectOnline, randomCode, type Connection } from './net';
import { Renderer, type DrawTank } from './render';
import { TitleBackdrop } from './title';

type Snap = Extract<ServerMsg, { t: 'snap' }>;
type Lobby = Extract<ServerMsg, { t: 'lobby' }>;

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const screens = { menu: $('menu'), lobby: $('lobby'), game: $('game') };
const backdrop = new TitleBackdrop($<HTMLCanvasElement>('backdrop'));
function show(name: keyof typeof screens) {
  for (const [k, el] of Object.entries(screens)) el.classList.toggle('hidden', k !== name);
  if (name === 'menu') { backdrop.start(); openMenu('main'); } else backdrop.stop();
}

const canvas = $<HTMLCanvasElement>('canvas');
const renderer = new Renderer(canvas);
const controls = new Controls(canvas);
const audio = new Audio();

// ---------------- Client state ----------------
let conn: Connection | null = null;
let myId: string | null = null;
let lobby: Lobby | null = null;
let grid: { w: number; h: number; tiles: Uint8Array } | null = null;
let gen = -1;
let snaps: Snap[] = [];
let phase: Phase = 'lobby';
let clockOffset: number | null = null;
let snapInterval = 2;
let events: Snap['events'] = [];
let paused = false;

// Prediction for our own tank.
type Pred = { x: number; y: number; hull: number; vx: number; vy: number; speed: number };
let pred: Pred | null = null;
let prevPred: Pred | null = null;
let smooth = { x: 0, y: 0 };
let pending: Input[] = [];
let seq = 0;
let acc = 0;

// Visual bookkeeping.
const lastMark = new Map<number, { x: number; y: number }>();
const revealUntil = new Map<number, number>();

// ---------------- Title menu ----------------
const nameInput = $<HTMLInputElement>('name');
const codeInput = $<HTMLInputElement>('code');
const setName = $<HTMLInputElement>('set-name');
const setMute = $<HTMLInputElement>('set-mute');
const menuItems = [...document.querySelectorAll<HTMLLIElement>('#main-menu li')];
let menuSel = 0;
let subMode: 'host' | 'join' = 'host';
const savedName = () => localStorage.getItem('rr-name') ?? '';

function paintMenu() { menuItems.forEach((li, i) => li.classList.toggle('sel', i === menuSel)); }
function openMenu(which: 'main' | 'host' | 'join' | 'settings') {
  $('main-menu').classList.toggle('hidden', which !== 'main');
  $('sub-online').classList.toggle('hidden', which !== 'host' && which !== 'join');
  $('sub-settings').classList.toggle('hidden', which !== 'settings');
  if (which === 'host' || which === 'join') {
    subMode = which;
    $('sub-title').textContent = which === 'host' ? 'Host Online' : 'Join Room';
    $('sub-go').textContent = which === 'host' ? 'Create room' : 'Join';
    $('code-row').classList.toggle('hidden', which === 'host');
    codeInput.required = which === 'join';
    nameInput.value = savedName();
    (nameInput.value && which === 'join' ? codeInput : nameInput).focus();
    if (which === 'join' && nameInput.value && codeInput.value) $('sub-go').focus();
  } else if (which === 'settings') {
    setName.value = savedName();
    setMute.checked = audio.muted;
  } else paintMenu();
}

function menuAction(act: string) {
  audio.unlock();
  menuError('');
  if (act === 'solo') startConnection(connectLocal(savedName() || 'Player'));
  else if (act === 'host' || act === 'join' || act === 'settings') openMenu(act);
}

menuItems.forEach((li, i) => {
  li.onmouseenter = () => { menuSel = i; paintMenu(); };
  li.onclick = () => menuAction(li.dataset.act!);
});
addEventListener('keydown', (e) => {
  if (screens.menu.classList.contains('hidden')) return;
  const onMain = !$('main-menu').classList.contains('hidden');
  if (e.key === 'Escape') { openMenu('main'); return; }
  if (!onMain) return;
  if (e.key === 'ArrowDown' || e.key === 's') { menuSel = (menuSel + 1) % menuItems.length; paintMenu(); e.preventDefault(); }
  else if (e.key === 'ArrowUp' || e.key === 'w') { menuSel = (menuSel + menuItems.length - 1) % menuItems.length; paintMenu(); e.preventDefault(); }
  else if (e.key === 'Enter' || e.key === ' ') { menuAction(menuItems[menuSel].dataset.act!); e.preventDefault(); }
});

$('sub-online').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = nameInput.value.trim().slice(0, 16);
  if (!name) { menuError('Enter a name so other players know who you are.'); return; }
  localStorage.setItem('rr-name', name);
  if (subMode === 'host') { startConnection(connectOnline(randomCode(), name)); return; }
  const code = codeInput.value.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,8}$/.test(code)) { menuError('Enter a 4–8 character room code.'); return; }
  startConnection(connectOnline(code, name));
});
$('sub-back').onclick = () => openMenu('main');
$('set-back').onclick = () => openMenu('main');
setName.onchange = () => { const n = setName.value.trim().slice(0, 16); if (n) localStorage.setItem('rr-name', n); };
setMute.onchange = () => { if (setMute.checked !== audio.muted) audio.toggleMute(); };

function menuError(msg: string) { $('menu-error').textContent = msg; }

function startConnection(c: Connection) {
  audio.unlock();
  conn?.close();
  conn = c;
  myId = null; lobby = null; gen = -1; phase = 'lobby';
  c.onMessage = onMessage;
  c.onClose = (reason) => { conn = null; show('menu'); menuError(reason); setMusic(); };
  menuError('');
  $('lobby-title').textContent = c.online ? `Room ${c.code}` : 'Solo';
  $('copy-link').classList.toggle('hidden', !c.online);
  show('lobby');
}

// ---------------- Lobby ----------------
const missionSelect = $<HTMLSelectElement>('opt-mission');
const isHost = () => !!lobby?.players.find((p) => p.id === myId)?.host;
const sendSetup = (s: Partial<Setup>) => conn?.send({ t: 'setup', setup: s });

document.querySelectorAll<HTMLButtonElement>('#modes button').forEach((b) => {
  b.onclick = () => sendSetup({ mode: b.dataset.mode as Setup['mode'] });
});
missionSelect.onchange = () => sendSetup({ startMission: +missionSelect.value });
$<HTMLSelectElement>('opt-rounds').onchange = (e) => sendSetup({ rounds: +(e.target as HTMLSelectElement).value });
$<HTMLSelectElement>('opt-bots').onchange = (e) => sendSetup({ bots: +(e.target as HTMLSelectElement).value });
$<HTMLInputElement>('opt-teams').onchange = (e) => sendSetup({ teams: (e.target as HTMLInputElement).checked });
$('start').onclick = () => { audio.unlock(); conn?.send({ t: 'start' }); };
$('leave').onclick = leave;
$('copy-link').onclick = async () => {
  const url = `${location.origin}${location.pathname}?room=${conn?.code}`;
  try { await navigator.clipboard.writeText(url); $('copy-link').textContent = 'Copied!'; } catch { prompt('Invite link', url); }
  setTimeout(() => ($('copy-link').textContent = 'Copy invite link'), 1500);
};

function leave() {
  conn?.close(); conn = null; paused = false;
  $('pause').classList.add('hidden');
  setMusic();
  show('menu');
}

function renderLobby() {
  if (!lobby) return;
  const host = isHost();
  const ul = $('players');
  ul.innerHTML = '';
  for (const p of lobby.players) {
    const li = document.createElement('li');
    li.style.borderColor = p.color;
    li.textContent = p.name;
    if (p.host || p.id === myId) {
      const sm = document.createElement('small');
      sm.textContent = ` ${[p.id === myId ? 'you' : '', p.host ? 'host' : ''].filter(Boolean).join(', ')}`;
      li.append(sm);
    }
    ul.append(li);
  }
  const s = lobby.setup;
  document.querySelectorAll<HTMLButtonElement>('#modes button').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === s.mode);
    b.disabled = !host;
  });
  if (missionSelect.options.length !== lobby.missions.length) {
    missionSelect.innerHTML = lobby.missions.map((m, i) => `<option value="${i}">${i + 1}. ${escapeHtml(m)}</option>`).join('');
  }
  missionSelect.value = String(s.startMission);
  $<HTMLSelectElement>('opt-rounds').value = String(s.rounds);
  $<HTMLSelectElement>('opt-bots').value = String(s.bots);
  $<HTMLInputElement>('opt-teams').checked = s.teams;
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.opts select, .opts input')) el.disabled = !host;
  $('opts-campaign').classList.toggle('hidden', s.mode !== 'campaign');
  $('opts-versus').classList.toggle('hidden', s.mode !== 'versus');
  $('start').classList.toggle('hidden', !host);
  $('waiting').classList.toggle('hidden', host);
  $('to-lobby').classList.toggle('hidden', !host);
}

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

// ---------------- Pause ----------------
controls.onEscape = () => {
  if (screens.game.classList.contains('hidden')) return;
  paused = !paused;
  $('pause').classList.toggle('hidden', !paused);
};
controls.onMute = () => audio.toggleMute();
$('resume').onclick = () => controls.onEscape();
$('quit').onclick = leave;
$('to-lobby').onclick = () => { conn?.send({ t: 'toLobby' }); paused = false; $('pause').classList.add('hidden'); };

// ---------------- Messages ----------------
function onMessage(msg: ServerMsg) {
  switch (msg.t) {
    case 'welcome': myId = msg.id; break;
    case 'error': menuError(msg.msg); break;
    case 'lobby':
      lobby = msg;
      renderLobby();
      if (!msg.inGame) {
        phase = 'lobby'; grid = null; snaps = []; pred = null;
        setMusic();
        if (!screens.game.classList.contains('hidden')) { paused = false; $('pause').classList.add('hidden'); show('lobby'); }
      }
      break;
    case 'world':
      grid = { w: msg.w, h: msg.h, tiles: new Uint8Array(msg.tiles) };
      gen = msg.gen;
      snaps = []; events = []; pred = null; prevPred = null; pending = []; clockOffset = null;
      lastMark.clear(); revealUntil.clear();
      renderer.resize(grid.w, grid.h);
      renderer.drawStatic(grid.tiles);
      renderer.clearMarks();
      show('game');
      break;
    case 'snap':
      if (msg.gen !== gen || !grid) return;
      onSnap(msg);
      break;
  }
}

function onSnap(s: Snap) {
  const last = snaps[snaps.length - 1];
  if (last && s.tick > last.tick) snapInterval = snapInterval * 0.8 + (s.tick - last.tick) * 0.2;
  snaps.push(s);
  if (snaps.length > 40) snaps.shift();

  const nowTicks = performance.now() / (DT * 1000);
  const sample = s.tick - nowTicks;
  if (clockOffset === null || sample > clockOffset) clockOffset = sample;
  else clockOffset += (sample - clockOffset) * 0.02;

  events.push(...s.events);

  if (s.phase !== phase) onPhaseChange(phase, s);
  phase = s.phase;
  if (phase === 'playing') audio.setMusic(true, s.layers);

  updateHud(s);
  reconcile(s);
}

function onPhaseChange(prev: Phase, s: Snap) {
  const banner = $('banner');
  if (s.banner) {
    $('banner-title').textContent = s.banner.title;
    $('banner-sub').textContent = s.banner.sub ?? '';
    banner.classList.remove('hidden');
    // Restart the pop animation.
    const t = $('banner-title'); t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
  } else banner.classList.add('hidden');

  if (s.phase === 'intro') {
    audio.setMusic(false, []);
    audio.jingle('start');
    const now = performance.now();
    for (const t of s.tanks) if (t.inv) revealUntil.set(t.id, now + 2500);
  } else if (s.phase === 'result') {
    audio.setMusic(false, []);
    const me = s.tanks.find((t) => t.p === myId);
    const won = s.hud.mode === 'versus' ? !!me?.al : s.hud.enemiesLeft === 0;
    audio.jingle(won ? 'clear' : 'fail');
  } else if (s.phase === 'over') {
    audio.setMusic(false, []);
    const title = s.banner?.title ?? '';
    const myName = lobby?.players.find((p) => p.id === myId)?.name ?? '\u0000';
    audio.jingle(title.includes('Complete') || title.includes(myName) ? 'win' : 'over');
  }
  void prev;
}

function setMusic() { audio.setMusic(false, []); }

function updateHud(s: Snap) {
  const h = s.hud;
  $('hud-title').textContent = h.title;
  const info: string[] = [];
  if (h.lives !== undefined) info.push(`Lives ${'♥'.repeat(Math.max(0, Math.min(h.lives, 12)))}`);
  if (h.enemiesLeft !== undefined) info.push(`Enemies ${h.enemiesLeft}`);
  $('hud-info').textContent = info.join('  ·  ');
  const sc = $('hud-scores');
  sc.innerHTML = '';
  for (const p of h.scores) {
    const el = document.createElement('span');
    el.className = `chip${p.alive ? '' : ' dead'}`;
    el.style.borderColor = p.color;
    el.textContent = `${p.name}: ${p.value}${h.mode === 'versus' ? ' wins' : ' kills'}`;
    sc.append(el);
  }
}

// ---------------- Prediction ----------------
function reconcile(s: Snap) {
  const me = s.tanks.find((t) => t.p === myId);
  if (!me || !me.al || s.phase !== 'playing' || !grid) { pred = null; prevPred = null; pending = []; return; }
  pending = pending.filter((i) => i.seq > s.ack);
  const np: Pred = { x: me.x, y: me.y, hull: me.h, vx: 0, vy: 0, speed: PLAYER.speed };
  for (const i of pending) moveTank(grid, np, i.mx, i.my, DT, HULL_TURN_SPEED);
  if (pred && prevPred) {
    const dx = np.x - pred.x, dy = np.y - pred.y;
    if (Math.hypot(dx, dy) > 1.5) { smooth = { x: 0, y: 0 }; prevPred = { ...np }; }
    else { smooth.x -= dx; smooth.y -= dy; prevPred.x += dx; prevPred.y += dy; prevPred.hull = np.hull; }
  } else prevPred = { ...np };
  pred = np;
}

function myPos() {
  if (pred && prevPred) {
    const a = Math.min(1, acc / DT);
    return { x: prevPred.x + (pred.x - prevPred.x) * a + smooth.x, y: prevPred.y + (pred.y - prevPred.y) * a + smooth.y, hull: pred.hull };
  }
  const last = snaps[snaps.length - 1];
  const me = last?.tanks.find((t) => t.p === myId);
  return me ? { x: me.x, y: me.y, hull: me.h } : null;
}

function aimAngle(from: { x: number; y: number }) {
  if (controls.usingPad && controls.padAim !== null) return controls.padAim;
  return Math.atan2(controls.mouseY / renderer.pxScale - from.y, controls.mouseX / renderer.pxScale - from.x);
}

function clientTick() {
  if (!conn || !grid || (phase !== 'playing' && phase !== 'intro')) { controls.clearPresses(); return; }
  const last = snaps[snaps.length - 1];
  const me = last?.tanks.find((t) => t.p === myId);
  if (!me?.al || paused) { controls.clearPresses(); return; }
  const { mx, my } = controls.move();
  const { fire, mine } = controls.buttons();
  const pos = myPos() ?? me;
  const input: Input = { seq: ++seq, mx, my, aim: aimAngle(pos), fire, mine };
  conn.send({ t: 'input', i: input });
  if (pred && phase === 'playing') {
    prevPred = { ...pred };
    moveTank(grid, pred, mx, my, DT, HULL_TURN_SPEED);
    pending.push(input);
    if (fire) audio.sfx('shot'); // instant feedback; the server's shot event is skipped for our tank
  }
}

// ---------------- Render loop ----------------
function lerpAngle(a: number, b: number, t: number) { return a + wrapAngle(b - a) * t; }

function processEvents(renderTick: number) {
  if (!grid) return;
  const due = phase === 'playing' ? events.filter((e) => e.t <= renderTick + 0.5) : events;
  if (!due.length) return;
  events = events.filter((e) => !due.includes(e));
  let tilesDirty = false;
  const myTank = snaps[snaps.length - 1]?.tanks.find((t) => t.p === myId);
  for (const e of due) {
    switch (e.k) {
      case 'shot':
        renderer.puff(e.x, e.y, e.fast); renderer.puff(e.x, e.y, e.fast);
        if (e.tank !== myTank?.id || !pred) audio.sfx(e.fast ? 'fastShot' : 'shot', 0.7);
        revealUntil.set(e.tank, Math.max(revealUntil.get(e.tank) ?? 0, performance.now() + 350));
        break;
      case 'fizzle': renderer.puff(e.x, e.y, false); audio.sfx('fizzle'); break;
      case 'bounce': audio.sfx('bounce', 0.6); break;
      case 'shellPop': renderer.burst(e.x, e.y, false, '#fff0c0'); audio.sfx('pop'); break;
      case 'mineLaid': audio.sfx('mine'); break;
      case 'boom': renderer.burst(e.x, e.y, true); audio.sfx('boom'); break;
      case 'tankDead': renderer.burst(e.x, e.y, true, e.color); renderer.scorch(e.x, e.y, e.color); audio.sfx('dead'); break;
      case 'crate':
        grid.tiles[e.ty * grid.w + e.tx] = 0; tilesDirty = true;
        renderer.debris(e.tx, e.ty); audio.sfx('crate');
        break;
    }
  }
  if (tilesDirty) renderer.drawStatic(grid.tiles);
}

let lastFrame = performance.now();
function frame(now: number) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;

  acc += dt;
  while (acc >= DT) { acc -= DT; clientTick(); }
  smooth.x *= Math.pow(0.001, dt); smooth.y *= Math.pow(0.001, dt);

  if (!grid || !snaps.length || screens.game.classList.contains('hidden')) return;

  const nowTicks = now / (DT * 1000);
  const delay = snapInterval * 1.5 + (conn?.online ? 1.5 : 0.3);
  const latest = snaps[snaps.length - 1];
  let renderTick = clockOffset === null ? latest.tick : nowTicks + clockOffset - delay;
  renderTick = Math.min(renderTick, latest.tick);
  processEvents(renderTick);

  // Find the two snapshots around renderTick.
  let s0 = snaps[0], s1 = latest;
  for (let i = snaps.length - 1; i > 0; i--) {
    if (snaps[i - 1].tick <= renderTick) { s0 = snaps[i - 1]; s1 = snaps[i]; break; }
  }
  const span = s1.tick - s0.tick;
  const a = span > 0 ? Math.max(0, Math.min(1, (renderTick - s0.tick) / span)) : 1;

  const names = new Map(lobby?.players.map((p) => [p.id, p.name]) ?? []);
  const tanks: DrawTank[] = s1.tanks.map((t) => {
    const o = s0.tanks.find((q) => q.id === t.id) ?? t;
    const d: DrawTank = {
      ...t, x: o.x + (t.x - o.x) * a, y: o.y + (t.y - o.y) * a, h: lerpAngle(o.h, t.h, a), tu: lerpAngle(o.tu, t.tu, a),
      alpha: 1, me: t.p === myId, name: t.p ? names.get(t.p) : undefined,
    };
    if (t.inv) {
      const until = revealUntil.get(t.id) ?? 0;
      d.alpha = Math.max(0, Math.min(1, (until - now) / 350));
    }
    return d;
  });

  let aim: { x: number; y: number; from: { x: number; y: number } } | null = null;
  const mine = tanks.find((t) => t.me);
  if (mine && mine.al) {
    const p = myPos();
    if (p && pred) { mine.x = p.x; mine.y = p.y; mine.h = p.hull; }
    if (!paused) {
      mine.tu = aimAngle(mine);
      aim = controls.usingPad
        ? { x: mine.x + Math.cos(mine.tu) * 3, y: mine.y + Math.sin(mine.tu) * 3, from: mine }
        : { x: controls.mouseX / renderer.pxScale, y: controls.mouseY / renderer.pxScale, from: mine };
    }
  }

  // Tread marks for every moving tank (invisible ones too: that is how you track them).
  for (const t of tanks) {
    if (!t.al) continue;
    const lm = lastMark.get(t.id);
    if (!lm) { lastMark.set(t.id, { x: t.x, y: t.y }); continue; }
    const d = Math.hypot(t.x - lm.x, t.y - lm.y);
    if (d > 0.12) {
      if (d < 1) renderer.treadMark(lm.x, lm.y, t.x, t.y, t.h); // skip big jumps (respawn / correction)
      lastMark.set(t.id, { x: t.x, y: t.y });
    }
  }

  const shells = s1.shells.map((sh) => {
    const o = s0.shells.find((q) => q.id === sh.id);
    if (!o) return sh;
    return { ...sh, x: o.x + (sh.x - o.x) * a, y: o.y + (sh.y - o.y) * a };
  });
  for (const sh of shells) if (Math.random() < (sh.f ? 0.9 : 0.5)) renderer.puff(sh.x, sh.y, sh.f);

  const mines = s1.mines.map((m) => {
    const left = m.fuse - m.age;
    const rate = left < 2 ? 10 : m.age < MINE_ARM_TIME ? 0 : 2;
    return { ...m, blink: rate > 0 && Math.floor((now / 1000) * rate) % 2 === 0 };
  });

  renderer.frame(dt, tanks, shells, mines, aim);
}
requestAnimationFrame(frame);

show('menu');
const urlRoom = new URLSearchParams(location.search).get('room');
if (urlRoom) { codeInput.value = urlRoom.toUpperCase().slice(0, 8); openMenu('join'); }

addEventListener('resize', () => {
  if (!grid) return;
  renderer.resize(grid.w, grid.h);
  renderer.drawStatic(grid.tiles);
});
addEventListener('pointerdown', () => audio.unlock(), { once: true });
