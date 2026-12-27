/**
 * Process graphics: HMI-style line-art symbols for `Canvas2D` (tank, pipe, valve, pump, motor,
 * conveyor, cylinder, lamps, gauge …) and `ProcessScene`, a canvas with an animation loop.
 *
 * Conventions
 *  - Positions and sizes are world units of the canvas (y up). Where a size is optional, its
 *    default is fixed in screen pixels, so the symbols look right at any zoom.
 *  - Anchors: valve, pump, motor, lamp, gauge and tag are placed by their centre; a tank by its
 *    bottom-left corner; a conveyor by the near-left corner of the belt surface; a cylinder by
 *    the rear end of its barrel; a stack light by the foot of its pole.
 *  - Colour carries state only: running / open / on = `--ok`, fault = `--danger`, liquid =
 *    `--series-6`. Everything else is grey line-art from the `--dev-*` tokens. Colours are
 *    resolved at draw time and cached per theme; after a theme switch a redraw is enough (and
 *    `Canvas2D` triggers that redraw itself).
 *  - All functions are stateless and cheap enough to call every frame. Animation is driven by
 *    the caller through the `angle` / `phase` / `beltPhase` arguments.
 *  - Layout: symbols, tags and labels keep their pixel size, so on a narrow canvas they take a
 *    larger share of the world. Leave room around them, check the scene at 360 px width, and
 *    where something must sit a fixed number of pixels from a scaled object (a tag under a
 *    conveyor), convert with the scale: `const px = 1 / cv.scale; drawTag(cv, { y: -60 * px, … })`.
 *
 * ```ts
 * const scene = new ProcessScene(host, {
 *   height: 260, world: { xmin: 0, xmax: 10, ymin: 0, ymax: 6 },
 *   onFrame(dt) { tank.step(dt); phase += dt * 2; },
 *   draw(cv) {
 *     drawPipe(cv, [[0, 5], [3, 5], [3, 4.2]], { flowing: tank.inflow > 0, phase });
 *     drawValve(cv, { x: 1.5, y: 5, open: tank.inlet('V1').opening, label: 'V1' });
 *     drawTank(cv, { x: 2, y: 1, w: 3, h: 3.2, level: tank.fill, label: 'T-101' });
 *   },
 * });
 * // later: scene.destroy();
 * ```
 */
import { Canvas2D, type Canvas2DOptions, type Pt } from './canvas2d';
import { createLoop, type Loop } from './loop';
import { cssVar, themeColor } from './dom';

// ------------------------------------------------------------------ palette

interface Palette {
  fg: string; muted: string; line: string; body: string; body2: string; bg: string; elev: string; sunken: string;
  border: string; ok: string; warn: string; danger: string; accent: string; liquid: string; carton: string;
  ledGreen: string; ledRed: string; ledAmber: string; ledBlue: string; ledOff: string; font: string; mono: string;
}

let cached: Palette | null = null;
let cachedTheme: string | undefined;
let listening = false;
const varCache = new Map<string, string>();

/** Theme colours, read from the CSS custom properties once per theme. */
function palette(): Palette {
  const theme = document.documentElement.dataset.theme;
  if (cached && theme === cachedTheme) return cached;
  if (!listening) { listening = true; window.addEventListener('fa-theme', () => { cached = null; }); }
  varCache.clear();
  const p: Palette = {
    fg: cssVar('--fg', '#1b1f27'), muted: cssVar('--fg-muted', '#5d6676'), line: cssVar('--dev-stroke', '#8a94a6'),
    body: cssVar('--dev-body', '#eef1f6'), body2: cssVar('--dev-body-2', '#dfe4ec'), bg: cssVar('--sim-bg', '#ffffff'),
    elev: cssVar('--bg-elev', '#ffffff'), sunken: cssVar('--bg-sunken', '#eaedf2'), border: cssVar('--border', '#d8dde6'),
    ok: cssVar('--ok', '#15803d'), warn: cssVar('--warn', '#b45309'), danger: cssVar('--danger', '#b91c1c'),
    accent: cssVar('--accent', '#2563eb'), liquid: cssVar('--series-6', '#0891b2'), carton: cssVar('--warn-soft', '#fef3c7'),
    ledGreen: cssVar('--led-green', '#22c55e'), ledRed: cssVar('--led-red', '#ef4444'), ledAmber: cssVar('--led-amber', '#f59e0b'),
    ledBlue: cssVar('--led-blue', '#3b82f6'), ledOff: cssVar('--led-off', '#c9d0db'),
    font: cssVar('--font', 'sans-serif'), mono: cssVar('--mono', 'monospace'),
  };
  // Do not cache before the stylesheet is there (every value would be a fallback).
  if (cssVar('--fg')) { cached = p; cachedTheme = theme; }
  return p;
}

/** Resolve a caller-supplied colour: a CSS colour, or a custom property such as '--series-2' / 'var(--ok)'. */
function color(c: string | undefined, fallback: string): string {
  if (!c) return fallback;
  if (!c.startsWith('--') && !c.startsWith('var(')) return c;
  let r = varCache.get(c);
  if (r === undefined) { r = themeColor(c, fallback); varCache.set(c, r); }
  return r;
}

const clamp01 = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0);
const wrap01 = (x: number): number => { const r = x % 1; return r < 0 ? r + 1 : r; };

interface TextOpts {
  align?: CanvasTextAlign; baseline?: CanvasTextBaseline; color?: string; size?: number; mono?: boolean; bold?: boolean;
  /** Background pill for text that may sit on top of other graphics. */
  bg?: boolean;
}

/** Text at screen position (x, y); sizes below 11 px are not used anywhere in this module. */
function text(c: CanvasRenderingContext2D, p: Palette, str: string, x: number, y: number, o: TextOpts = {}): void {
  const size = o.size ?? 11;
  c.font = `${o.bold ? '600 ' : ''}${size}px ${o.mono ? p.mono : p.font}`;
  c.textAlign = o.align ?? 'center';
  c.textBaseline = o.baseline ?? 'middle';
  if (o.bg) {
    const w = c.measureText(str).width + 8, h = size + 5;
    const bx = c.textAlign === 'left' ? x - 4 : c.textAlign === 'right' ? x - w + 4 : x - w / 2;
    const by = c.textBaseline === 'top' ? y - 2 : c.textBaseline === 'bottom' ? y - h + 2 : y - h / 2;
    c.globalAlpha = 0.82; c.fillStyle = p.bg;
    c.beginPath(); c.roundRect(bx, by, w, h, 4); c.fill();
    c.globalAlpha = 1;
  }
  c.fillStyle = o.color ?? p.muted;
  c.fillText(str, x, y);
}

/** On/off state of a lamp; `'blink'` follows the `flash` phase. */
export type Lit = boolean | 'blink';

function isLit(state: Lit, flash: boolean | undefined): boolean {
  if (state !== 'blink') return state;
  return flash ?? Math.floor(performance.now() / 500) % 2 === 0;
}

// ------------------------------------------------------------------ tank, pipe, valve

export interface TankGraphic {
  /** Bottom-left corner. */
  x: number;
  y: number;
  /** Outer width and height. */
  w: number;
  h: number;
  /** Fill level 0…1 (fraction of the height), e.g. `tank.fill`. */
  level: number;
  /** Tag of the tank, e.g. 'T-101'. */
  label?: string;
  /** Where the tag goes: above the top-left corner (default) or below the bottom-left corner. */
  labelPos?: 'top' | 'bottom';
  /** Liquid colour: CSS colour or custom property. Default `--series-6`. */
  liquid?: string;
  /** Level switches on the right wall; `at` is 0…1 up the wall. A switch that is on shows green. */
  switches?: { at: number; on: boolean; label?: string }[];
  /** Top-entry agitator; let `angle` (rad) grow while it runs. */
  agitator?: { on: boolean; angle: number };
  /** Setpoint marker on the left wall, 0…1. */
  setpoint?: number;
  /** Draw the wall in the alarm colour (overflow, high-high …). */
  alarm?: boolean;
}

/** Vertical tank in elevation with liquid, level scale (25 / 50 / 75 %), switches and agitator. */
export function drawTank(cv: Canvas2D, o: TankGraphic): void {
  const p = palette(), c = cv.ctx, s = cv.scale;
  const [x0, yb] = cv.toScreen([o.x, o.y]);
  const w = o.w * s, h = o.h * s, yt = yb - h;
  const r = Math.max(0, Math.min(7, w * 0.1, h * 0.1));
  const level = clamp01(o.level);
  const liquid = color(o.liquid, p.liquid);
  c.save();
  c.lineJoin = 'round'; c.lineCap = 'butt'; c.setLineDash([]);

  c.beginPath(); c.roundRect(x0, yt, w, h, r);
  c.fillStyle = p.sunken; c.fill();
  if (level > 0) {
    c.save(); c.clip();
    const yl = yb - level * h;
    c.globalAlpha = 0.62; c.fillStyle = liquid; c.fillRect(x0, yl, w, yb - yl);
    c.globalAlpha = 1; c.strokeStyle = liquid; c.lineWidth = 1.5;
    c.beginPath(); c.moveTo(x0, yl); c.lineTo(x0 + w, yl); c.stroke();
    c.restore();
  }
  // Level scale
  c.strokeStyle = p.line; c.lineWidth = 1; c.globalAlpha = 0.75;
  c.beginPath();
  for (const f of [0.25, 0.5, 0.75]) { const y = Math.round(yb - f * h) + 0.5; c.moveTo(x0, y); c.lineTo(x0 + (f === 0.5 ? 9 : 5), y); }
  c.stroke(); c.globalAlpha = 1;

  if (o.agitator) {
    const cx = x0 + w / 2, yi = yb - 0.16 * h;
    const half = 0.26 * w * Math.max(0.18, Math.abs(Math.cos(o.agitator.angle)));
    c.strokeStyle = p.line; c.lineWidth = 2;
    c.beginPath(); c.moveTo(cx, yt); c.lineTo(cx, yi);
    c.moveTo(cx - half, yi); c.lineTo(cx + half, yi);
    c.moveTo(cx - half, yi - 5); c.lineTo(cx - half, yi + 5);
    c.moveTo(cx + half, yi - 5); c.lineTo(cx + half, yi + 5);
    c.stroke();
  }

  c.beginPath(); c.roundRect(x0, yt, w, h, r);
  c.strokeStyle = o.alarm ? p.danger : p.line; c.lineWidth = o.alarm ? 2.25 : 1.75; c.stroke();

  if (o.agitator) {       // drive unit on the roof
    c.fillStyle = o.agitator.on ? p.ok : p.body; c.strokeStyle = p.line; c.lineWidth = 1.25;
    c.beginPath(); c.roundRect(x0 + w / 2 - 9, yt - 12, 18, 12, 2); c.fill(); c.stroke();
  }
  if (o.setpoint !== undefined && Number.isFinite(o.setpoint)) {
    const y = yb - clamp01(o.setpoint) * h;
    c.strokeStyle = p.accent; c.fillStyle = p.accent; c.lineWidth = 1.25; c.globalAlpha = 0.8;
    c.setLineDash([4, 4]); c.beginPath(); c.moveTo(x0, y); c.lineTo(x0 + w, y); c.stroke(); c.setLineDash([]);
    c.globalAlpha = 1;
    c.beginPath(); c.moveTo(x0 - 1, y); c.lineTo(x0 - 9, y - 5); c.lineTo(x0 - 9, y + 5); c.closePath(); c.fill();
    text(c, p, 'SP', x0 - 12, y, { align: 'right', color: p.accent });
  }
  for (const sw of o.switches ?? []) {
    const y = yb - clamp01(sw.at) * h;
    c.strokeStyle = p.line; c.lineWidth = 2;
    c.beginPath(); c.moveTo(x0 + w - 7, y); c.lineTo(x0 + w + 4, y); c.stroke();
    c.fillStyle = sw.on ? p.ledGreen : p.ledOff; c.lineWidth = 1;
    c.beginPath(); c.roundRect(x0 + w + 4, y - 4.5, 9, 9, 2); c.fill(); c.stroke();
    if (sw.label) text(c, p, sw.label, x0 + w + 17, y, { align: 'left', color: sw.on ? p.fg : p.muted });
  }
  if (o.label) {
    if (o.labelPos === 'bottom') text(c, p, o.label, x0 + 1, yb + 6, { align: 'left', baseline: 'top', size: 12, color: p.fg });
    else text(c, p, o.label, x0 + 1, yt - 5, { align: 'left', baseline: 'bottom', size: 12, color: p.fg });
  }
  c.restore();
}

export interface PipeStyle {
  /** Liquid is moving: the pipe is filled and light dashes run from the first point to the last. */
  flowing?: boolean;
  /** Animation phase: any steadily growing number, one dash period per unit (e.g. `phase += 2 * dt`). */
  phase?: number;
  /** Pipe diameter in world units. Default 6 px. */
  width?: number;
  /** Liquid colour. Default `--series-6`. */
  color?: string;
  /** Filled with standing liquid. Default: same as `flowing`. */
  filled?: boolean;
}

/** Pipe along a polyline (usually right-angled). */
export function drawPipe(cv: Canvas2D, points: ArrayLike<Pt>, o: PipeStyle = {}): void {
  if (points.length < 2) return;
  const p = palette(), c = cv.ctx;
  const wpx = o.width !== undefined ? Math.max(2, o.width * cv.scale) : 6;
  c.save();
  c.lineJoin = 'round'; c.lineCap = 'butt'; c.setLineDash([]);
  c.beginPath();
  for (let i = 0; i < points.length; i++) { const [x, y] = cv.toScreen(points[i]); if (i) c.lineTo(x, y); else c.moveTo(x, y); }
  c.strokeStyle = p.line; c.lineWidth = wpx + 2.5; c.stroke();
  c.strokeStyle = p.bg; c.lineWidth = wpx; c.stroke();
  if (o.filled ?? o.flowing) { c.globalAlpha = 0.72; c.strokeStyle = color(o.color, p.liquid); c.stroke(); c.globalAlpha = 1; }
  if (o.flowing) {
    c.strokeStyle = p.bg; c.globalAlpha = 0.8; c.lineWidth = Math.max(1.5, wpx * 0.4); c.lineCap = 'round';
    c.setLineDash([5, 9]); c.lineDashOffset = -wrap01(o.phase ?? 0) * 14;
    c.stroke();
  }
  c.restore();
}

export interface ValveGraphic {
  /** Centre of the valve body (on the pipe axis). */
  x: number;
  y: number;
  /** Open (true) / closed (false), or the opening 0…1 of a control valve. Open shows in the "on" colour. */
  open: boolean | number;
  label?: string;
  /** Length along the pipe in world units. Default 24 px. */
  size?: number;
  /** The pipe runs vertically (the actuator then points right, the label goes left). */
  vertical?: boolean;
  fault?: boolean;
  /** Default: `'solenoid'` for a boolean `open`, `'pneumatic'` (diaphragm actuator) for a number. */
  actuator?: 'solenoid' | 'pneumatic' | 'hand' | 'none';
}

/** Two-way valve (bow-tie symbol) with actuator. */
export function drawValve(cv: Canvas2D, o: ValveGraphic): void {
  const p = palette(), c = cv.ctx;
  const [x, y] = cv.toScreen([o.x, o.y]);
  const sz = o.size !== undefined ? o.size * cv.scale : 24;
  const a = sz / 2, b = sz * 0.3;
  const opening = typeof o.open === 'number' ? clamp01(o.open) : o.open ? 1 : 0;
  const act = o.actuator ?? (typeof o.open === 'number' ? 'pneumatic' : 'solenoid');
  c.save();
  c.translate(x, y);
  if (o.vertical) c.rotate(Math.PI / 2);
  c.lineJoin = 'round'; c.lineCap = 'butt'; c.setLineDash([]);
  c.strokeStyle = o.fault ? p.danger : p.line; c.lineWidth = 1.5;
  const top = -sz * 0.62;
  if (act !== 'none') {
    c.beginPath(); c.moveTo(0, 0); c.lineTo(0, top); c.stroke();
    c.fillStyle = p.body;
    c.beginPath();
    if (act === 'solenoid') c.rect(-sz * 0.27, top - sz * 0.36, sz * 0.54, sz * 0.36);
    else if (act === 'pneumatic') { c.arc(0, top, sz * 0.32, Math.PI, 0); c.closePath(); }
    else { c.moveTo(-sz * 0.3, top); c.lineTo(sz * 0.3, top); }
    c.fill(); c.stroke();
    if (act === 'solenoid') { c.beginPath(); c.moveTo(-sz * 0.27, top); c.lineTo(sz * 0.27, top - sz * 0.36); c.stroke(); }
  }
  c.beginPath(); c.moveTo(-a, -b); c.lineTo(-a, b); c.lineTo(a, -b); c.lineTo(a, b); c.closePath();
  c.fillStyle = p.bg; c.fill();
  if (o.fault) { c.fillStyle = p.danger; c.fill(); }
  else if (opening > 0.02) { c.globalAlpha = 0.3 + 0.7 * opening; c.fillStyle = p.ok; c.fill(); c.globalAlpha = 1; }
  c.stroke();
  c.restore();
  if (o.label) {
    if (o.vertical) text(c, p, o.label, x - b - 6, y, { align: 'right' });
    else text(c, p, o.label, x, y + b + 4, { baseline: 'top' });
  }
}

// ------------------------------------------------------------------ pump, motor

export interface PumpGraphic {
  /** Centre of the casing. */
  x: number;
  y: number;
  running: boolean;
  /** Impeller angle in rad; let it grow while the pump runs. */
  angle?: number;
  fault?: boolean;
  label?: string;
  /** Casing diameter in world units. Default 30 px. */
  size?: number;
  /** Side on which the discharge nozzle leaves (at the top of the casing). Default `'right'`. */
  outlet?: 'right' | 'left';
}

/** Centrifugal pump: casing with discharge nozzle, pedestal and rotating impeller. Green while running. */
export function drawPump(cv: Canvas2D, o: PumpGraphic): void {
  const p = palette(), c = cv.ctx;
  const [x, y] = cv.toScreen([o.x, o.y]);
  const R = (o.size !== undefined ? o.size * cv.scale : 30) / 2;
  const dir = o.outlet === 'left' ? -1 : 1;
  const state = o.fault ? p.danger : o.running ? p.ok : null;
  c.save();
  c.translate(x, y);
  c.lineJoin = 'round'; c.lineCap = 'round'; c.setLineDash([]);
  c.strokeStyle = p.line; c.lineWidth = 1.5; c.fillStyle = p.body;
  c.beginPath(); c.rect(dir > 0 ? 0 : -(R + 5), -R, R + 5, R * 0.55); c.fill(); c.stroke();          // discharge nozzle
  c.beginPath(); c.moveTo(-R * 0.45, R * 0.75); c.lineTo(-R * 0.8, R + 4); c.lineTo(R * 0.8, R + 4); c.lineTo(R * 0.45, R * 0.75);
  c.closePath(); c.fill(); c.stroke();                                                               // pedestal
  c.beginPath(); c.arc(0, 0, R, 0, Math.PI * 2);
  c.fillStyle = state ?? p.body; c.fill(); c.stroke();
  // Impeller: three swept vanes
  const ang = o.angle ?? 0;
  c.strokeStyle = state ? p.bg : p.line; c.lineWidth = 1.75;
  c.beginPath();
  for (let k = 0; k < 3; k++) {
    const t = ang + (k * 2 * Math.PI) / 3;
    c.moveTo(Math.cos(t) * R * 0.2, Math.sin(t) * R * 0.2);
    c.quadraticCurveTo(Math.cos(t + 0.5) * R * 0.55, Math.sin(t + 0.5) * R * 0.55, Math.cos(t + 1.1) * R * 0.74, Math.sin(t + 1.1) * R * 0.74);
  }
  c.stroke();
  c.fillStyle = state ? p.bg : p.line;
  c.beginPath(); c.arc(0, 0, Math.max(1.5, R * 0.16), 0, Math.PI * 2); c.fill();
  c.restore();
  if (o.label) text(c, p, o.label, x, y + R + 8, { baseline: 'top' });
}

export interface MotorGraphic {
  /** Centre. */
  x: number;
  y: number;
  running: boolean;
  /** Shaft angle in rad; two marks circle the symbol with it. Omit for no rotation marks. */
  angle?: number;
  fault?: boolean;
  label?: string;
  /** Diameter in world units. Default 30 px. */
  size?: number;
  /** Side of the shaft stub. Default `'right'`. */
  shaft?: 'left' | 'right' | 'none';
}

/** Electric motor: the circle-M symbol of circuit diagrams. Green while running, red on a fault. */
export function drawMotor(cv: Canvas2D, o: MotorGraphic): void {
  const p = palette(), c = cv.ctx;
  const [x, y] = cv.toScreen([o.x, o.y]);
  const R = (o.size !== undefined ? o.size * cv.scale : 30) / 2;
  const state = o.fault ? p.danger : o.running ? p.ok : null;
  c.save();
  c.lineJoin = 'round'; c.lineCap = 'butt'; c.setLineDash([]);
  c.strokeStyle = p.line;
  const shaft = o.shaft ?? 'right';
  if (shaft !== 'none') {
    const d = shaft === 'left' ? -1 : 1;
    c.lineWidth = Math.max(3, R * 0.28);
    c.beginPath(); c.moveTo(x + d * R, y); c.lineTo(x + d * (R + Math.max(5, R * 0.45)), y); c.stroke();
  }
  c.lineWidth = 1.5;
  c.beginPath(); c.arc(x, y, R, 0, Math.PI * 2);
  c.fillStyle = state ?? p.body; c.fill(); c.stroke();
  if (o.angle !== undefined) {
    c.strokeStyle = state ?? p.line; c.lineWidth = 2; c.lineCap = 'round';
    for (let k = 0; k < 2; k++) {
      const t = o.angle + k * Math.PI;
      c.beginPath(); c.arc(x, y, R + 3.5, t, t + 1.1); c.stroke();
    }
  }
  const big = R >= 20;
  text(c, p, 'M', x, y - (big ? R * 0.16 : 0) + 0.5, { size: Math.max(11, Math.round(R * 0.95)), bold: true, color: state ? p.bg : p.fg });
  if (big) text(c, p, '3~', x, y + R * 0.5, { size: Math.max(11, Math.round(R * 0.5)), color: state ? p.bg : p.muted });
  c.restore();
  if (o.label) text(c, p, o.label, x, y + R + 7, { baseline: 'top' });
}

// ------------------------------------------------------------------ cylinder

export interface CylinderGraphic {
  /** Centre of the rear end cap. */
  x: number;
  y: number;
  /** Barrel length in world units. The rod tip travels from 1.1 × to 1.9 × `length` away from the anchor. */
  length: number;
  /** Piston position 0 (retracted) … 1 (extended), e.g. `cylinder.position`. */
  position: number;
  label?: string;
  /** Barrel diameter in world units. Default 16 px. */
  thickness?: number;
  /** Direction in which the rod extends. Default `'right'`. */
  direction?: 'right' | 'left' | 'up' | 'down';
  /**
   * End-position reed switches on the barrel, lit while active. `true` (default) derives them from
   * `position`; pass the real switch states to show e.g. a failed switch; `false` hides them.
   */
  switches?: boolean | { retracted: boolean; extended: boolean };
  fault?: boolean;
}

/** Pneumatic cylinder in side view with piston, rod and end-position switches. */
export function drawCylinder(cv: Canvas2D, o: CylinderGraphic): void {
  const p = palette(), c = cv.ctx;
  const [x, y] = cv.toScreen([o.x, o.y]);
  const L = o.length * cv.scale;
  const T = o.thickness !== undefined ? Math.max(6, o.thickness * cv.scale) : 16;
  const pos = clamp01(o.position);
  const dir = o.direction ?? 'right';
  const rot = dir === 'right' ? 0 : dir === 'down' ? Math.PI / 2 : dir === 'left' ? Math.PI : -Math.PI / 2;
  const piston = L * (0.1 + 0.8 * pos), tip = L * (1.1 + 0.8 * pos);
  c.save();
  c.translate(x, y); c.rotate(rot);
  c.lineJoin = 'round'; c.lineCap = 'butt'; c.setLineDash([]);
  c.strokeStyle = o.fault ? p.danger : p.line; c.lineWidth = 1.5;
  c.fillStyle = p.body2;
  c.beginPath(); c.rect(piston, -T * 0.14, tip - piston, T * 0.28); c.fill(); c.stroke();          // rod
  c.fillStyle = p.body;
  c.beginPath(); c.rect(0, -T / 2, L, T); c.fill(); c.stroke();                                    // barrel
  c.fillStyle = p.body2;
  c.beginPath(); c.rect(piston, -T * 0.14, L - piston, T * 0.28); c.fill();                        // rod inside the barrel
  c.fillStyle = o.fault ? p.danger : p.line;
  c.fillRect(piston - 3, -T / 2 + 1.5, 6, T - 3);                                                  // piston
  c.fillRect(-1.5, -T / 2 - 1.5, 3, T + 3); c.fillRect(L - 1.5, -T / 2 - 1.5, 3, T + 3);           // end caps
  c.fillRect(tip - 1, -T * 0.42, 3.5, T * 0.84);                                                   // rod end plate
  if (o.switches !== false) {
    const sw = typeof o.switches === 'object' ? o.switches : { retracted: pos <= 0.02, extended: pos >= 0.98 };
    c.lineWidth = 1; c.strokeStyle = p.line;
    for (const [at, on] of [[0.1, sw.retracted], [0.9, sw.extended]] as [number, boolean][]) {
      c.fillStyle = on ? p.ledAmber : p.ledOff;
      c.beginPath(); c.roundRect(L * at - 5, -T / 2 - 8, 10, 6.5, 1.5); c.fill(); c.stroke();
    }
  }
  c.restore();
  if (o.label) {
    const horizontal = dir === 'right' || dir === 'left';
    const mid = (dir === 'right' || dir === 'down' ? 1 : -1) * (L / 2);
    if (horizontal) text(c, p, o.label, x + mid, y + T / 2 + 5, { baseline: 'top' });
    else text(c, p, o.label, x + T / 2 + 12, y + mid, { align: 'left' });
  }
}

// ------------------------------------------------------------------ lamps

const LAMP_COLORS = { green: 'ledGreen', red: 'ledRed', amber: 'ledAmber', blue: 'ledBlue' } as const;

function lens(c: CanvasRenderingContext2D, p: Palette, col: string, lit: boolean, path: () => void): void {
  path(); c.fillStyle = p.sunken; c.fill();
  path(); c.globalAlpha = lit ? 1 : 0.22; c.fillStyle = col; c.fill(); c.globalAlpha = 1;
  path(); c.strokeStyle = p.line; c.lineWidth = 1.25; c.stroke();
}

export interface StackLightGraphic {
  /** Foot of the pole. */
  x: number;
  y: number;
  /** IEC 60073 order, top to bottom: red (danger / fault), amber (warning), green (normal operation). */
  red: Lit;
  amber: Lit;
  green: Lit;
  /** Blink phase for segments set to `'blink'`. Default: a 1 Hz phase from the wall clock. */
  flash?: boolean;
  /** Width of a segment in world units. Default 16 px. */
  size?: number;
  label?: string;
}

/** Signal tower (stack light) with three segments. */
export function drawStackLight(cv: Canvas2D, o: StackLightGraphic): void {
  const p = palette(), c = cv.ctx;
  const [x, y] = cv.toScreen([o.x, o.y]);
  const w = o.size !== undefined ? Math.max(8, o.size * cv.scale) : 16;
  const seg = w * 0.8, pole = w * 1.1;
  c.save();
  c.lineJoin = 'round'; c.setLineDash([]);
  c.fillStyle = p.body2; c.strokeStyle = p.line; c.lineWidth = 1.25;
  c.beginPath(); c.rect(x - w * 0.14, y - pole, w * 0.28, pole); c.fill(); c.stroke();
  c.beginPath(); c.rect(x - w * 0.45, y - 3, w * 0.9, 3); c.fill(); c.stroke();
  const states: [string, Lit][] = [[p.ledGreen, o.green], [p.ledAmber, o.amber], [p.ledRed, o.red]];
  states.forEach(([col, st], k) => {
    const top = y - pole - (k + 1) * seg;
    const lit = isLit(st, o.flash);
    if (lit) { c.globalAlpha = 0.22; c.fillStyle = col; c.beginPath(); c.roundRect(x - w / 2 - 4, top - 3, w + 8, seg + 6, 5); c.fill(); c.globalAlpha = 1; }
    lens(c, p, col, lit, () => { c.beginPath(); c.rect(x - w / 2, top, w, seg); });
  });
  const capTop = y - pole - 3 * seg;
  c.fillStyle = p.body2; c.strokeStyle = p.line;
  c.beginPath(); c.roundRect(x - w / 2, capTop - 4, w, 4, [3, 3, 0, 0]); c.fill(); c.stroke();
  c.restore();
  if (o.label) text(c, p, o.label, x, y + 4, { baseline: 'top' });
}

export interface LampGraphic {
  /** Centre. */
  x: number;
  y: number;
  on: Lit;
  /** `'green'` (default), `'red'`, `'amber'`, `'blue'`, or any CSS colour / custom property. */
  color?: string;
  label?: string;
  /** Radius in world units. Default 7 px. */
  r?: number;
  /** Where the label goes. Default `'right'`. */
  labelPos?: 'right' | 'below' | 'left' | 'above';
  /** Blink phase when `on` is `'blink'`. Default: 1 Hz from the wall clock. */
  flash?: boolean;
}

/** Pilot lamp / indicator. */
export function drawLamp(cv: Canvas2D, o: LampGraphic): void {
  const p = palette(), c = cv.ctx;
  const [x, y] = cv.toScreen([o.x, o.y]);
  const r = o.r !== undefined ? Math.max(3, o.r * cv.scale) : 7;
  const key = LAMP_COLORS[(o.color ?? 'green') as keyof typeof LAMP_COLORS];
  const col = key ? p[key] : color(o.color, p.ledGreen);
  const lit = isLit(o.on, o.flash);
  c.save();
  c.setLineDash([]);
  if (lit) { c.globalAlpha = 0.25; c.fillStyle = col; c.beginPath(); c.arc(x, y, r + 4, 0, Math.PI * 2); c.fill(); c.globalAlpha = 1; }
  lens(c, p, col, lit, () => { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); });
  c.restore();
  if (!o.label) return;
  const tc = lit ? p.fg : p.muted;
  const pos = o.labelPos ?? 'right';
  if (pos === 'right') text(c, p, o.label, x + r + 6, y, { align: 'left', color: tc });
  else if (pos === 'left') text(c, p, o.label, x - r - 6, y, { align: 'right', color: tc });
  else if (pos === 'below') text(c, p, o.label, x, y + r + 5, { baseline: 'top', color: tc });
  else text(c, p, o.label, x, y - r - 5, { baseline: 'bottom', color: tc });
}

// ------------------------------------------------------------------ heater, gauge, beam, tag

export interface HeaterGraphic {
  /** Left end of the element, on its centre line. */
  x: number;
  y: number;
  /** Length in world units. */
  w: number;
  /** Heating power 0…1: the element glows accordingly. */
  duty: number;
  label?: string;
  /** Height of the zig-zag in world units. Default 12 px. */
  height?: number;
}

/** Electric heating element (zig-zag) that glows with the duty. */
export function drawHeater(cv: Canvas2D, o: HeaterGraphic): void {
  const p = palette(), c = cv.ctx;
  const [x, y] = cv.toScreen([o.x, o.y]);
  const w = o.w * cv.scale, amp = (o.height !== undefined ? o.height * cv.scale : 12) / 2;
  const duty = clamp01(o.duty);
  const lead = Math.min(8, w * 0.1), n = Math.max(3, Math.round((w - 2 * lead) / 12));
  const dx = (w - 2 * lead) / n;
  const trace = () => {
    c.beginPath(); c.moveTo(x, y); c.lineTo(x + lead, y);
    for (let k = 0; k < n; k++) { c.lineTo(x + lead + (k + 0.25) * dx, y - amp); c.lineTo(x + lead + (k + 0.75) * dx, y + amp); c.lineTo(x + lead + (k + 1) * dx, y); }
    c.lineTo(x + w, y);
  };
  c.save();
  c.lineJoin = 'round'; c.lineCap = 'round'; c.setLineDash([]);
  if (duty > 0) { trace(); c.globalAlpha = 0.28 * duty; c.strokeStyle = p.ledRed; c.lineWidth = 7; c.stroke(); c.globalAlpha = 1; }
  trace(); c.strokeStyle = p.line; c.lineWidth = 2; c.stroke();
  if (duty > 0) { c.globalAlpha = 0.25 + 0.75 * duty; c.strokeStyle = p.ledRed; c.stroke(); c.globalAlpha = 1; }
  c.restore();
  if (o.label) text(c, p, o.label, x + w / 2, y + amp + 5, { baseline: 'top' });
}

export interface GaugeGraphic {
  /** Centre of the dial. */
  x: number;
  y: number;
  /** Radius in world units. */
  r: number;
  value: number;
  min: number;
  max: number;
  /** Unit, shown under the value (in the caption on dials smaller than about 76 px). */
  /** Unit, shown under the value (in the caption on dials smaller than about 76 px across). */
  unit?: string;
  /** Caption under the dial. */
  label?: string;
  /** Coloured bands on the scale, e.g. `{ from: 80, to: 100, color: '--danger' }`. */
  zones?: { from: number; to: number; color: string }[];
  /** Decimals of the value shown. Default 1. */
  digits?: number;
}

/** Round dial gauge with a 270° scale; the needle stops at the scale ends. */
export function drawGauge(cv: Canvas2D, o: GaugeGraphic): void {
  const p = palette(), c = cv.ctx;
  const [x, y] = cv.toScreen([o.x, o.y]);
  const R = Math.max(12, o.r * cv.scale);
  const span = o.max - o.min || 1;
  const A0 = Math.PI * 0.75, SWEEP = Math.PI * 1.5;            // canvas angles (clockwise from +x)
  const ang = (v: number) => A0 + clamp01((v - o.min) / span) * SWEEP;
  const band = Math.max(3, R * 0.11), rt = R * 0.8;
  c.save();
  c.setLineDash([]); c.lineCap = 'butt';
  c.beginPath(); c.arc(x, y, R, 0, Math.PI * 2);
  c.fillStyle = p.elev; c.fill(); c.strokeStyle = p.line; c.lineWidth = 1.5; c.stroke();
  c.lineWidth = band;
  c.beginPath(); c.arc(x, y, rt, A0, A0 + SWEEP); c.strokeStyle = p.border; c.stroke();
  for (const z of o.zones ?? []) {
    c.beginPath(); c.arc(x, y, rt, ang(Math.min(z.from, z.to)), ang(Math.max(z.from, z.to)));
    c.strokeStyle = color(z.color, p.warn); c.stroke();
  }
  c.strokeStyle = p.muted; c.lineWidth = 1.25;
  c.beginPath();
  for (let k = 0; k <= 4; k++) {
    const t = A0 + (k / 4) * SWEEP, r0 = rt - band / 2 - 1, r1 = rt + band / 2 + 1;
    c.moveTo(x + Math.cos(t) * r0, y + Math.sin(t) * r0); c.lineTo(x + Math.cos(t) * r1, y + Math.sin(t) * r1);
  }
  c.stroke();
  // Value under the hub (the needle is drawn over it). The unit sits below the value on dials that
  // have the room, and moves into the caption on small ones; tiny dials show everything in the caption.
  const shown = Number.isFinite(o.value) ? o.value.toFixed(o.digits ?? 1) : '–';
  const inside = R >= 20, unitInside = R >= 38;
  if (inside) text(c, p, shown, x, y + R * 0.42, { mono: true, bold: true, size: unitInside ? 12 : 11, color: p.fg });
  if (unitInside && o.unit) text(c, p, o.unit, x, y + R * 0.42 + 12.5);
  const t = Number.isFinite(o.value) ? ang(o.value) : A0;
  c.strokeStyle = p.fg; c.lineWidth = 2; c.lineCap = 'round';
  c.beginPath(); c.moveTo(x - Math.cos(t) * R * 0.12, y - Math.sin(t) * R * 0.12); c.lineTo(x + Math.cos(t) * R * 0.66, y + Math.sin(t) * R * 0.66); c.stroke();
  c.fillStyle = p.fg; c.beginPath(); c.arc(x, y, Math.max(2, R * 0.07), 0, Math.PI * 2); c.fill();
  c.restore();
  if (R >= 30) {                       // scale ends, outside the dial so that nothing overlaps
    const lx = R * 0.72 + 5, ly = R * 0.72 + 7;
    text(c, p, String(o.min), x - lx, y + ly, { align: 'right' });
    text(c, p, String(o.max), x + lx, y + ly, { align: 'left' });
  }
  const caption = unitInside ? o.label
    : inside ? (o.unit ? (o.label ? `${o.label} (${o.unit})` : o.unit) : o.label)
      : [o.label, o.unit ? `${shown} ${o.unit}` : shown].filter(Boolean).join(' ');
  if (caption) text(c, p, caption, x, y + R + 6, { baseline: 'top' });
}

export interface SensorBeamGraphic {
  /** Sensor head (emitter). */
  from: Pt;
  /** Reflector or receiver. */
  to: Pt;
  /** Something is in the beam: the beam ends at `blockedAt` and the output LED on the head lights. */
  blocked: boolean;
  /** Where along the way (0…1) the beam is interrupted. Default 0.5. */
  blockedAt?: number;
  label?: string;
}

/** Photo-electric sensor with its light beam (any direction). */
export function drawSensorBeam(cv: Canvas2D, o: SensorBeamGraphic): void {
  const p = palette(), c = cv.ctx;
  const [ax, ay] = cv.toScreen(o.from), [bx, by] = cv.toScreen(o.to);
  const len = Math.hypot(bx - ax, by - ay) || 1;
  const ux = (bx - ax) / len, uy = (by - ay) / len;
  const f = o.blocked ? clamp01(o.blockedAt ?? 0.5) : 1;
  c.save();
  c.setLineDash([]); c.lineCap = 'round';
  c.strokeStyle = p.ledRed; c.lineWidth = 1.5; c.globalAlpha = 0.9;
  c.beginPath(); c.moveTo(ax, ay); c.lineTo(ax + (bx - ax) * f, ay + (by - ay) * f); c.stroke();
  c.globalAlpha = 1;
  c.translate(ax, ay); c.rotate(Math.atan2(uy, ux));
  c.fillStyle = p.body; c.strokeStyle = p.line; c.lineWidth = 1.25;
  c.beginPath(); c.roundRect(-12, -5, 12, 10, 2); c.fill(); c.stroke();                  // head, behind the lens
  c.fillStyle = o.blocked ? p.ledAmber : p.ledOff;
  c.beginPath(); c.arc(-7, 0, 2.5, 0, Math.PI * 2); c.fill();
  c.fillStyle = p.body2;
  c.beginPath(); c.rect(len, -6, 3, 12); c.fill(); c.stroke();                           // reflector
  c.restore();
  if (o.label) {
    const lx = ax - ux * 17, ly = ay - uy * 17;
    if (Math.abs(ux) >= Math.abs(uy)) text(c, p, o.label, lx, ly, { align: ux > 0 ? 'right' : 'left' });
    else text(c, p, o.label, lx, ly, { baseline: uy > 0 ? 'bottom' : 'top' });
  }
}

export interface TagGraphic {
  /** Anchor of the value box (see `align`). */
  x: number;
  y: number;
  /** The value, e.g. '1.24 m'; drawn in the mono font. */
  text: string;
  /** Small caption above the box, e.g. 'LT-101'. */
  label?: string;
  tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'accent';
  /** Which part of the box sits on (x, y). Default `'center'`. */
  align?: 'left' | 'center' | 'right';
}

/** Value box as on an HMI faceplate (instrument tag + live value). */
export function drawTag(cv: Canvas2D, o: TagGraphic): void {
  const p = palette(), c = cv.ctx;
  const [x, y] = cv.toScreen([o.x, o.y]);
  const tone = o.tone && o.tone !== 'neutral' ? p[o.tone] : null;
  c.save();
  c.setLineDash([]);
  c.font = `600 12px ${p.mono}`;
  const w = Math.max(c.measureText(o.text).width + 12, 30), h = 20;
  const left = o.align === 'left' ? x : o.align === 'right' ? x - w : x - w / 2;
  c.beginPath(); c.roundRect(left, y - h / 2, w, h, 4);
  c.fillStyle = p.elev; c.fill();
  c.strokeStyle = tone ?? p.border; c.lineWidth = tone ? 1.5 : 1; c.stroke();
  text(c, p, o.text, left + w / 2, y + 0.5, { mono: true, bold: true, size: 12, color: tone ?? p.fg });
  if (o.label) text(c, p, o.label, left + 1, y - h / 2 - 3, { align: 'left', baseline: 'bottom' });
  c.restore();
}

// ------------------------------------------------------------------ conveyor

export interface ConveyorItemGraphic {
  /** Rear (upstream) edge, measured from the infeed end. */
  x: number;
  /** Length along the belt. Default 0.2. */
  lengthM?: number;
  /** Twice as high as a normal item (reaches a `'height'` sensor). */
  tall?: boolean;
  kind?: string;
  /** Fill colour; overrides `kindColors`. */
  color?: string;
}

export interface ConveyorSensorGraphic {
  /** Position of the beam, measured from the infeed end. */
  x: number;
  blocked: boolean;
  /** Text next to the reflector; falls back to `id`. */
  label?: string;
  id?: string;
  /** `'height'` sensors are mounted high: only tall items reach their beam. Default `'photo'`. */
  type?: 'photo' | 'height';
}

export interface ConveyorPusherGraphic {
  /** Centre of the push plate, measured from the infeed end. */
  x: number;
  /** 0 = retracted … 1 = fully across the belt. */
  extension: number;
  /** Width of the plate along the belt. Default 0.2. */
  widthM?: number;
}

export interface ConveyorGraphic {
  /** Near-left corner of the belt surface (the infeed end, on the side facing the viewer). */
  x: number;
  y: number;
  /** Belt length. Items, sensors, pushers and stoppers are positioned along it in the same world units. */
  length: number;
  /** Belt travel so far (e.g. `conveyor.travel`): moves the belt marks and turns the drums. */
  beltPhase: number;
  /** Belt width (drawn receding up and to the right). Default 13 % of the length. */
  width?: number;
  /** Depth of the frame below the belt. Default 14 px. */
  height?: number;
  /** `Conveyor.items` can be passed as it is. */
  items: readonly ConveyorItemGraphic[];
  /** `Conveyor.sensors` can be passed as it is. */
  sensors?: readonly ConveyorSensorGraphic[];
  /** `Conveyor.pushers` (or one pusher). Mounted behind the belt, pushing items off the near edge into a bin. */
  pusher?: ConveyorPusherGraphic | readonly ConveyorPusherGraphic[];
  /** `Conveyor.stoppers` (or one stopper gate). */
  stopper?: { x: number; closed: boolean } | readonly { x: number; closed: boolean }[];
  /** Fill colour per item kind, e.g. `{ metal: '--series-8' }`. */
  kindColors?: Record<string, string>;
  /** Colours the drums green. */
  running?: boolean;
  /** Draw legs under the frame. Default true. */
  legs?: boolean;
  /** Caption under the infeed end. */
  label?: string;
}

// Oblique projection: one belt width back = 0.45 × width to the right and 0.40 × width up.
const DEPTH_X = 0.45, DEPTH_Y = 0.4;
// Items occupy the middle 60 % of the belt width.
const ITEM_NEAR = 0.2, ITEM_FAR = 0.8;

function asList<T>(v: T | readonly T[] | undefined): readonly T[] {
  return v === undefined ? [] : Array.isArray(v) ? (v as readonly T[]) : [v as T];
}

/**
 * Belt conveyor in an oblique view, so that boxes, cross-belt photo-eyes and a pusher are all
 * visible. The belt runs to the right. A normal item is 0.45 × belt width high, a tall one twice
 * that; photo-eye beams cross at 0.2 × and height-sensor beams at 0.7 × belt width above the belt.
 *
 * ```ts
 * drawConveyor(cv, { x: 0, y: 0, length: line.lengthM, beltPhase: line.travel,
 *   items: line.items, sensors: line.sensors, pusher: line.pushers });
 * ```
 */
export function drawConveyor(cv: Canvas2D, o: ConveyorGraphic): void {
  const p = palette(), c = cv.ctx, s = cv.scale;
  const [X0, Y0] = cv.toScreen([o.x, o.y]);
  const L = o.length * s;
  if (!(L > 0)) return;
  const Wm = o.width ?? o.length * 0.13;                 // belt width, world units
  const W = Wm * s;
  const Dx = DEPTH_X * W, Dy = DEPTH_Y * W;
  const fh = o.height !== undefined ? Math.max(6, o.height * s) : 14;
  const k = Math.max(0.6, Math.min(1.25, W / 70));       // size factor for small parts
  /** Screen position of a point `u` px along the belt, `d` belt widths back and `z` px above it. */
  const px = (u: number, d: number): number => X0 + u + d * Dx;
  const py = (d: number, z: number): number => Y0 - d * Dy - z;
  const quad = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number, x4: number, y4: number) => {
    c.beginPath(); c.moveTo(x1, y1); c.lineTo(x2, y2); c.lineTo(x3, y3); c.lineTo(x4, y4); c.closePath();
  };
  const pushers = asList(o.pusher), stoppers = asList(o.stopper), sensors = o.sensors ?? [];
  const hItem = 0.45 * W, hTall = 0.9 * W;
  const plateDepth = (ext: number): number => 1.05 - 0.95 * clamp01(ext);

  c.save();
  c.lineJoin = 'round'; c.lineCap = 'butt'; c.setLineDash([]);
  c.strokeStyle = p.line; c.lineWidth = 1.25;

  // Legs and frame (near side panel, right end face).
  if (o.legs !== false) {
    c.fillStyle = p.body2;
    for (const f of [0.1, 0.9]) {
      const lx = X0 + f * L;
      c.beginPath(); c.rect(lx - 2.5, Y0 + fh, 5, 16 * k); c.fill(); c.stroke();
      c.beginPath(); c.rect(lx - 7, Y0 + fh + 16 * k, 14, 3); c.fill(); c.stroke();
    }
  }
  c.fillStyle = p.body2;
  quad(X0 + L, Y0, X0 + L + Dx, Y0 - Dy, X0 + L + Dx, Y0 - Dy + fh, X0 + L, Y0 + fh); c.fill(); c.stroke();
  c.fillStyle = p.body;
  c.beginPath(); c.rect(X0, Y0, L, fh); c.fill(); c.stroke();
  const rd = Math.max(2, fh / 2 - 2.5), spin = (o.beltPhase * s) / rd;
  for (const cx of [X0 + rd + 3.5, X0 + L - rd - 3.5]) {
    c.beginPath(); c.arc(cx, Y0 + fh / 2, rd, 0, Math.PI * 2);
    c.fillStyle = o.running ? p.ok : p.body2; c.fill(); c.stroke();
    c.save(); c.strokeStyle = o.running ? p.bg : p.line;
    c.beginPath(); c.moveTo(cx - Math.cos(spin) * rd, Y0 + fh / 2 - Math.sin(spin) * rd); c.lineTo(cx + Math.cos(spin) * rd, Y0 + fh / 2 + Math.sin(spin) * rd); c.stroke();
    c.restore();
  }

  // Reject bins in front of the frame, one per pusher.
  for (const pu of pushers) {
    const bw = (pu.widthM ?? 0.2) * s + 10 * k, bx = X0 + pu.x * s - bw / 2 - 0.45 * Dx, top = Y0 + fh * 0.45, bh = fh * 0.55 + 15 * k;
    c.fillStyle = p.sunken;
    c.beginPath(); c.moveTo(bx - 2, top); c.lineTo(bx + 2, top + bh); c.lineTo(bx + bw - 2, top + bh); c.lineTo(bx + bw + 2, top); c.closePath();
    c.fill(); c.stroke();
  }

  // Far side: reflectors of the sensors (items pass in front of them).
  c.fillStyle = p.body2;
  for (const se of sensors) {
    const u = se.x * s, hz = (se.type === 'height' ? 0.7 : 0.2) * W;
    c.beginPath(); c.moveTo(px(u, 1), py(1, 0)); c.lineTo(px(u, 1), py(1, hz)); c.stroke();
    c.beginPath(); c.rect(px(u, 1) - 2 * k, py(1, hz) - 5 * k, 4 * k, 10 * k); c.fill(); c.stroke();
  }

  // Belt surface with travelling marks.
  quad(px(0, 0), py(0, 0), px(L, 0), py(0, 0), px(L, 1), py(1, 0), px(0, 1), py(1, 0));
  c.fillStyle = p.body2; c.fill(); c.stroke();
  const pitch = Math.max(W * 0.5, L / 40);
  c.save(); c.globalAlpha = 0.5; c.lineWidth = 1;
  c.beginPath();
  for (let m = wrap01((o.beltPhase * s) / pitch) * pitch; m < L; m += pitch) { c.moveTo(px(m, 0), py(0, 0)); c.lineTo(px(m, 1), py(1, 0)); }
  c.stroke(); c.restore();

  // Pusher cylinders stand behind the belt: nothing on the belt can be hidden by them.
  for (const pu of pushers) {
    const u = pu.x * s, zc = hItem * 0.5;
    c.save();
    c.lineCap = 'butt'; c.strokeStyle = p.line; c.lineWidth = 11 * k;
    c.beginPath(); c.moveTo(px(u, 1.3), py(1.3, zc)); c.lineTo(px(u, 2.05), py(2.05, zc)); c.stroke();
    c.strokeStyle = p.body; c.lineWidth = 11 * k - 2.5;
    c.beginPath(); c.moveTo(px(u, 1.33), py(1.33, zc)); c.lineTo(px(u, 2.02), py(2.02, zc)); c.stroke();
    c.restore();
  }

  // Everything standing on the belt, painted from the infeed end towards the discharge end: depth
  // is drawn towards the upper right, so of two things at the same depth the right one is in front.
  // A retracted pusher plate is behind the whole belt and is therefore painted first.
  type Entry = { key: number; kind: 0 | 1 | 2 | 3; i: number };       // 0 beam, 1 stopper, 2 pusher, 3 item
  const list: Entry[] = [];
  sensors.forEach((se, i) => { if (!se.blocked) list.push({ key: se.x, kind: 0, i }); });
  stoppers.forEach((st, i) => list.push({ key: st.x, kind: 1, i }));
  pushers.forEach((pu, i) => list.push({ key: plateDepth(pu.extension) >= ITEM_FAR ? -Infinity : pu.x - (pu.widthM ?? 0.2) / 2, kind: 2, i }));
  o.items.forEach((it, i) => list.push({ key: it.x + (it.lengthM ?? 0.2) / 2, kind: 3, i }));
  list.sort((a, b) => a.key - b.key || a.kind - b.kind);

  /** How far (in belt widths) the pusher plates have shoved an item towards the viewer. */
  const shoveOf = (it: ConveyorItemGraphic): number => {
    const mid = it.x + (it.lengthM ?? 0.2) / 2;
    let sh = 0;
    for (const pu of pushers) {
      const half = (pu.widthM ?? 0.2) / 2;
      if (mid >= pu.x - half && mid <= pu.x + half) sh = Math.max(sh, ITEM_FAR - plateDepth(pu.extension));
    }
    return Math.max(0, sh);
  };

  for (const e of list) {
    if (e.kind === 0) {
      const se = sensors[e.i], u = se.x * s, hz = (se.type === 'height' ? 0.7 : 0.2) * W;
      c.save(); c.strokeStyle = p.ledRed; c.lineWidth = 1.5; c.globalAlpha = 0.9;
      c.beginPath(); c.moveTo(px(u, ITEM_NEAR), py(ITEM_NEAR, hz)); c.lineTo(px(u, 1), py(1, hz)); c.stroke();
      c.restore();
    } else if (e.kind === 1) {
      const st = stoppers[e.i], u = st.x * s, hs = st.closed ? 0.32 * W : 0;
      if (st.closed) {
        quad(px(u, 0.08), py(0.08, 0), px(u, 0.92), py(0.92, 0), px(u, 0.92), py(0.92, hs), px(u, 0.08), py(0.08, hs));
        c.save(); c.fillStyle = p.warn; c.globalAlpha = 0.85; c.fill(); c.restore(); c.stroke();
      } else {
        c.save(); c.lineWidth = 2.5; c.beginPath(); c.moveTo(px(u, 0.08), py(0.08, 0)); c.lineTo(px(u, 0.92), py(0.92, 0)); c.stroke(); c.restore();
      }
    } else if (e.kind === 2) {
      const pu = pushers[e.i], u = pu.x * s, half = ((pu.widthM ?? 0.2) * s) / 2;
      const pd = plateDepth(pu.extension), zc = hItem * 0.5, out = pu.extension > 0.02;
      c.save();
      c.lineCap = 'butt';
      c.strokeStyle = p.line; c.lineWidth = 3 * k;                                                // rod
      c.beginPath(); c.moveTo(px(u, 1.3), py(1.3, zc)); c.lineTo(px(u, pd), py(pd, zc)); c.stroke();
      c.restore();
      quad(px(u - half, pd), py(pd, 0), px(u + half, pd), py(pd, 0), px(u + half, pd), py(pd, hItem), px(u - half, pd), py(pd, hItem));
      c.fillStyle = p.body; c.fill();
      if (out) { c.save(); c.fillStyle = p.ok; c.globalAlpha = 0.75; c.fill(); c.restore(); }
      c.stroke();
    } else {
      const it = o.items[e.i], u = it.x * s, len = (it.lengthM ?? 0.2) * s, h = it.tall ? hTall : hItem;
      const sh = shoveOf(it), dn = ITEM_NEAR - sh, df = ITEM_FAR - sh;
      const fill = color(it.color ?? (it.kind !== undefined ? o.kindColors?.[it.kind] : undefined), p.carton);
      const x1 = px(u, dn), x2 = px(u + len, dn), yb = py(dn, 0), yt = py(dn, h);
      const ox = (df - dn) * Dx, oy = (df - dn) * Dy;
      c.fillStyle = fill;
      quad(x2, yb, x2 + ox, yb - oy, x2 + ox, yt - oy, x2, yt); c.fill();                          // right face
      c.save(); c.fillStyle = '#000'; c.globalAlpha = 0.14; c.fill(); c.restore(); c.stroke();
      quad(x1, yt, x2, yt, x2 + ox, yt - oy, x1 + ox, yt - oy); c.fill();                          // top face
      c.save(); c.fillStyle = '#fff'; c.globalAlpha = 0.22; c.fill(); c.restore(); c.stroke();
      c.beginPath(); c.rect(x1, yt, len, h); c.fill(); c.stroke();                                 // front face
    }
  }

  // Near side: the first stretch of every beam and the sensor heads (in front of the items).
  for (const se of sensors) {
    const u = se.x * s, hz = (se.type === 'height' ? 0.7 : 0.2) * W;
    let stop = ITEM_NEAR;
    if (se.blocked) {
      for (const it of o.items) {
        if (it.x < se.x && se.x <= it.x + (it.lengthM ?? 0.2) && (se.type !== 'height' || it.tall)) { stop = Math.max(0.02, ITEM_NEAR - shoveOf(it)); break; }
      }
    }
    c.save(); c.strokeStyle = p.ledRed; c.lineWidth = 1.5; c.globalAlpha = 0.9;
    c.beginPath(); c.moveTo(px(u, 0), py(0, hz)); c.lineTo(px(u, stop), py(stop, hz)); c.stroke();
    c.restore();
    c.beginPath(); c.moveTo(px(u, 0), py(0, 0)); c.lineTo(px(u, 0), py(0, hz)); c.stroke();
    c.fillStyle = p.body;
    c.beginPath(); c.roundRect(px(u, 0) - 6 * k, py(0, hz) - 5 * k, 12 * k, 10 * k, 2); c.fill(); c.stroke();
    c.fillStyle = se.blocked ? p.ledAmber : p.ledOff;
    c.beginPath(); c.arc(px(u, 0), py(0, hz), 2.6 * k, 0, Math.PI * 2); c.fill();
  }
  c.restore();

  for (const se of sensors) {
    const lab = se.label ?? se.id;
    if (!lab) continue;
    const hz = (se.type === 'height' ? 0.7 : 0.2) * W;
    text(c, p, lab, px(se.x * s, 1), py(1, hz) - 5 * k - 4, { baseline: 'bottom', color: se.blocked ? p.fg : p.muted, bg: true });
  }
  if (o.label) text(c, p, o.label, X0 + 2, Y0 + fh + (o.legs !== false ? 16 * k + 8 : 5), { align: 'left', baseline: 'top' });
}

// ------------------------------------------------------------------ scene

export interface ProcessSceneOptions extends Canvas2DOptions {
  /**
   * Advance the simulation by `dt` seconds (already limited to `maxDt` and scaled by `speed`).
   * Called once per animation frame while the scene runs — also while it is scrolled out of view.
   */
  onFrame?(dt: number, time: number): void;
  /** Paint the scene. Called after every frame and whenever the canvas needs repainting (resize, theme). */
  draw(cv: Canvas2D): void;
  /** Start at once. Default true. */
  autoStart?: boolean;
  /** Largest `dt` handed to `onFrame`, s (before `speed`). Default 0.05. */
  maxDt?: number;
}

/**
 * A `Canvas2D` plus an animation loop: the usual frame of a process animation.
 * Painting is skipped while the canvas is off-screen; `onFrame` keeps running so the plant does
 * not freeze when the learner scrolls.
 */
export class ProcessScene {
  readonly cv: Canvas2D;
  readonly loop: Loop;
  private io: IntersectionObserver | null = null;
  private visible = true;

  constructor(parent: HTMLElement, o: ProcessSceneOptions) {
    this.cv = new Canvas2D(parent, { height: o.height, aspect: o.aspect, world: o.world, margin: o.margin, overlay: o.overlay });
    this.cv.draw = (cv) => o.draw(cv);
    this.loop = createLoop((dt, t) => {
      o.onFrame?.(dt, t);
      if (this.visible) this.cv.requestRender();
    }, { maxDt: o.maxDt });
    if (typeof IntersectionObserver !== 'undefined') {
      this.io = new IntersectionObserver((entries) => {
        this.visible = entries[entries.length - 1].isIntersecting;
        if (this.visible) this.cv.requestRender();
      });
      this.io.observe(this.cv.el);
    }
    if (o.autoStart !== false) this.loop.start();
  }

  get running(): boolean { return this.loop.running; }
  /** Simulated time handed out so far, s. */
  get time(): number { return this.loop.time; }
  /** Time acceleration (1 = real time). */
  get speed(): number { return this.loop.speed; }
  set speed(v: number) { this.loop.speed = v; }
  start(): void { this.loop.start(); }
  stop(): void { this.loop.stop(); }
  /** Repaint once (e.g. after changing something while stopped). */
  redraw(): void { this.cv.requestRender(); }
  /** Stop the loop and remove the canvas. */
  destroy(): void {
    this.loop.stop();
    this.io?.disconnect();
    this.cv.destroy();
  }
}
