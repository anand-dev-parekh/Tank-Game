/** Keyboard, mouse and gamepad state, sampled once per simulation tick. */
export class Controls {
  private keys = new Set<string>();
  mouseX = 0; mouseY = 0; // canvas pixels
  private firePressed = false;
  private minePressed = false;
  usingPad = false;
  padAim: number | null = null;
  private padFireHeld = false;
  private padMineHeld = false;
  onEscape: () => void = () => {};
  onMute: () => void = () => {};

  constructor(private canvas: HTMLCanvasElement) {
    addEventListener('keydown', (e) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.code === 'Escape') { this.onEscape(); return; }
      if (e.code === 'KeyM') { this.onMute(); return; }
      if ((e.code === 'Space' || e.code === 'KeyE') && !e.repeat) this.minePressed = true;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      this.keys.add(e.code);
      this.usingPad = false;
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
    canvas.addEventListener('mousemove', (e) => {
      const r = canvas.getBoundingClientRect();
      this.mouseX = ((e.clientX - r.left) / r.width) * canvas.width;
      this.mouseY = ((e.clientY - r.top) / r.height) * canvas.height;
      this.usingPad = false;
    });
    canvas.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.firePressed = true;
      if (e.button === 2) this.minePressed = true;
    });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  move(): { mx: number; my: number } {
    let mx = 0, my = 0;
    const k = this.keys;
    if (k.has('KeyA') || k.has('ArrowLeft')) mx -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) mx += 1;
    if (k.has('KeyW') || k.has('ArrowUp')) my -= 1;
    if (k.has('KeyS') || k.has('ArrowDown')) my += 1;
    const pad = this.pad();
    if (pad) {
      const [lx, ly] = [pad.axes[0] ?? 0, pad.axes[1] ?? 0];
      if (Math.hypot(lx, ly) > 0.25) { mx = lx; my = ly; this.usingPad = true; }
    }
    return { mx, my };
  }

  /** Consume button presses since the last call. */
  buttons(): { fire: boolean; mine: boolean } {
    const pad = this.pad();
    if (pad) {
      const rx = pad.axes[2] ?? 0, ry = pad.axes[3] ?? 0;
      if (Math.hypot(rx, ry) > 0.35) { this.padAim = Math.atan2(ry, rx); this.usingPad = true; }
      const fire = !!(pad.buttons[7]?.pressed || pad.buttons[5]?.pressed);
      const mine = !!(pad.buttons[0]?.pressed || pad.buttons[4]?.pressed);
      if (fire && !this.padFireHeld) this.firePressed = true;
      if (mine && !this.padMineHeld) this.minePressed = true;
      this.padFireHeld = fire; this.padMineHeld = mine;
    }
    const out = { fire: this.firePressed, mine: this.minePressed };
    this.firePressed = this.minePressed = false;
    return out;
  }

  clearPresses() { this.firePressed = this.minePressed = false; }

  private pad(): Gamepad | null {
    for (const p of navigator.getGamepads?.() ?? []) if (p && p.connected) return p;
    return null;
  }
}
