/** Pieces shared by the scenes: simulation clock with time lapse, and the drawing of tank T1. */
import { button, el, legend, type Canvas2D } from '@/ui';
import { ProcessScene, drawPipe, drawTag, drawTank, drawValve } from '@/ui/processGraphics';
import type { LevelLoop } from './logic';

export interface ClockOptions {
  /** Fixed step of the model, s. */
  h: number;
  step: () => void;
  /** Called after each batch of steps (once per frame). */
  after: () => void;
  height: number;
  world: { xmin: number; xmax: number; ymin: number; ymax: number };
  draw: (cv: Canvas2D) => void;
  speed: number;
}

/** Runs a model at 1×, 4× or 16× real time; can hold the picture and can skip ahead. */
export class Clock {
  readonly scene: ProcessScene;
  private acc = 0;
  private timer = 0;
  private held = false;
  private playBtn: HTMLButtonElement | null = null;
  private skipBtn: HTMLButtonElement | null = null;

  constructor(host: HTMLElement, private readonly o: ClockOptions) {
    this.scene = new ProcessScene(host, {
      height: o.height, world: o.world, autoStart: false,
      onFrame: (dt) => { if (!this.held && !this.timer) this.run(dt); },
      draw: o.draw,
    });
    this.scene.speed = o.speed;
  }

  /** Start once the whole scene is built (the step callback may touch other widgets). */
  start(): void { this.scene.start(); }

  get paused(): boolean { return this.held; }
  set paused(p: boolean) {
    this.held = p;
    if (this.playBtn) this.playBtn.textContent = p ? '▶ 繼續' : '⏸ 暫停';
  }

  private run(dt: number): void {
    this.acc += dt;
    while (this.acc >= this.o.h - 1e-9) {
      this.acc -= this.o.h;
      this.o.step();
      if (this.held) { this.acc = 0; break; }       // a finished test holds the picture at once
    }
    this.o.after();
  }

  /** Skip ahead visibly (about 1–2 s of real time) until `done()` or `maxS` simulated seconds have passed. */
  skip(done: () => boolean, maxS: number, chunkS = 8): Promise<void> {
    window.clearTimeout(this.timer);
    this.paused = false;
    return new Promise((resolve) => {
      let left = maxS;
      const tick = (): void => {
        this.run(Math.min(chunkS, left));
        left -= chunkS;
        if (done() || left <= 0) { this.timer = 0; resolve(); } else this.timer = window.setTimeout(tick, 40);
      };
      this.timer = window.setTimeout(tick, 40);
    });
  }

  /** Pause, speed and skip buttons. `onSkip` is offered only while `setSkippable(true)`. */
  controls(host: HTMLElement, onSkip: () => void): void {
    const bar = el('div', { class: 'fa-inline' });
    host.appendChild(bar);
    this.playBtn = button(bar, { label: '⏸ 暫停', small: true, onClick: () => { this.paused = !this.paused; } });
    this.playBtn.style.minWidth = '5.5em';
    const speeds = [1, 4, 16].map((s) => ({
      s, b: button(bar, { label: `${s}×`, small: true, title: '模擬速度', onClick: () => { this.scene.speed = s; paint(); } }),
    }));
    const paint = (): void => speeds.forEach(({ s, b }) => {
      b.classList.toggle('primary', s === this.scene.speed);
      b.setAttribute('aria-pressed', String(s === this.scene.speed));
    });
    paint();
    this.skipBtn = button(bar, { label: '⏩ 跳到測試結果', small: true, onClick: onSkip });
    this.skipBtn.disabled = true;
  }

  setSkippable(on: boolean): void { if (this.skipBtn) this.skipBtn.disabled = !on; }

  destroy(): void {
    window.clearTimeout(this.timer);
    this.scene.destroy();
  }
}

/** Legend below the level trend: inside the plot it would cover the output curve at 100 %. */
export function trendLegend(host: HTMLElement): void {
  legend(host, [
    { color: 'var(--fg-muted)', label: 'SP（虛線）' }, { color: 'var(--series-6)', label: 'PV' },
    { color: 'var(--series-4)', label: '輸出' }, { color: 'var(--series-5)', label: '上次測試的 PV' },
  ]);
}

/** Fixed decimals without a "-0.0". */
export function dec(v: number, digits = 1): string {
  const s = v.toFixed(digits);
  return Number(s) === 0 ? (0).toFixed(digits) : s;
}

export const TANK_WORLD = { xmin: 0, xmax: 100, ymin: 0, ymax: 57 };

/** Tank T1 with inlet valve V1, level transmitter LT1 and the controller that connects them. */
export function drawLevelLoop(cv: Canvas2D, loop: LevelLoop, phase: { in: number; out: number }, wrongAction = false): void {
  const mode = loop.mode === 'pid' ? 'PID 自動' : loop.mode === 'onoff' ? 'ON-OFF' : '手動';
  // The signal line passes beside the two tags so that it does not cross their labels.
  const dash = { color: '--fg-muted', width: 1.2, dash: [4, 3] };
  cv.polyline([[56, 24], [97.5, 24], [97.5, 42]], dash);
  cv.polyline([[97.5, 42], [60, 42], [60, 54], [16, 54], [16, 50]], dash);
  drawPipe(cv, [[3, 45], [43, 45], [43, 38.5]], { flowing: loop.tank.inflow > 1e-5, phase: phase.in });
  drawPipe(cv, [[56, 9], [97, 9]], { flowing: loop.tank.outflow > 1e-5, phase: phase.out });
  drawValve(cv, { x: 16, y: 45, open: loop.out / 100, actuator: 'pneumatic', label: `V1 ${loop.out.toFixed(0)} %` });
  drawValve(cv, { x: 78, y: 9, open: loop.outlet, actuator: 'hand', label: `出水閥 ${(loop.outlet * 100).toFixed(0)} %` });
  drawTank(cv, { x: 30, y: 5, w: 26, h: 32, level: loop.tank.fill, setpoint: loop.sp / 100, alarm: loop.tank.overflow });
  cv.text([43, 9], 'T1', { color: '--fg' });
  if (loop.supply < 1) drawTag(cv, { x: 3, y: 30, align: 'left', text: '停水中', tone: 'danger' });
  drawTag(cv, { x: 80, y: 25, label: 'LT1', text: `${loop.pv.toFixed(1)} %`, tone: loop.tank.overflow ? 'danger' : 'neutral' });
  drawTag(cv, { x: 80, y: 42, label: mode, text: `輸出 ${loop.out.toFixed(0)} %`, tone: wrongAction ? 'danger' : 'accent' });
}

export function advancePhase(loop: LevelLoop, phase: { in: number; out: number }, dt: number): void {
  phase.in += dt * loop.tank.inflow * 120;
  phase.out += dt * loop.tank.outflow * 120;
}

/** Height that keeps the tank drawing readable on a phone and compact on a desktop. */
export const stageHeight = (host: HTMLElement): number => Math.round(Math.max(190, Math.min(250, (host.clientWidth || 640) / 1.75)));
