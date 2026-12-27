/**
 * The conveyor picture shared by the motor, interlock and Set/Reset scenes: belt, three boxes
 * that wrap around, motor M1 and a status tag. The scene tells it how fast the belt moves.
 */
import { ProcessScene, drawConveyor, drawMotor, drawTag } from '@/ui/processGraphics';

export interface BeltState {
  /** Belt speed in m/s; negative runs backwards. */
  velocity: number;
  /** Text and tone of the tag above the belt. */
  tag: string;
  tone?: 'neutral' | 'ok' | 'warn' | 'danger';
  /** Draw the motor as faulted. */
  fault?: boolean;
}

const BELT_M = 2, BELT_W = 0.3, BOX_M = 0.24, PITCH_M = 0.75;
/** Boxes leave at one end and come back at the other after this much belt travel. */
const LOOP_M = 3 * PITCH_M;

export function beltView(host: HTMLElement, o: { onFrame(dt: number): void; state(): BeltState }): { destroy(): void } {
  let travel = 0, angle = 0;
  // Belt in metres, margins in pixels: the same code fits a 360 px phone and a 600 px pane.
  const SPAN = BELT_M + 0.45 * BELT_W;
  const LEFT = 46, RIGHT = 14, BELOW = 44;
  const pxPerM = Math.max(40, ((host.clientWidth || 560) - LEFT - RIGHT) / SPAN);
  const above = 0.3 * pxPerM + 40;
  const scene = new ProcessScene(host, {
    height: Math.round(above + BELOW),
    world: { xmin: -LEFT / pxPerM, xmax: SPAN + RIGHT / pxPerM, ymin: -BELOW / pxPerM, ymax: above / pxPerM },
    onFrame(dt) {
      o.onFrame(dt);
      const v = o.state().velocity;
      travel += v * dt;
      angle += v * dt * 14;
    },
    draw(cv) {
      const s = o.state(), u = 1 / cv.scale;
      const items: { x: number; lengthM: number }[] = [];
      for (let k = 0; k < 3; k++) {
        const x = (((travel + k * PITCH_M) % LOOP_M) + LOOP_M) % LOOP_M - BOX_M;
        if (x >= 0 && x <= BELT_M - BOX_M) items.push({ x, lengthM: BOX_M });
      }
      const moving = Math.abs(s.velocity) > 1e-6;
      drawConveyor(cv, { x: 0, y: 0, length: BELT_M, width: BELT_W, beltPhase: travel, items, running: moving });
      drawMotor(cv, { x: -24 * u, y: -7 * u, running: moving, angle, fault: !!s.fault, shaft: 'right', label: 'M1' });
      drawTag(cv, { x: BELT_M / 2, y: (above - 16) * u, text: s.tag, tone: s.tone ?? 'neutral' });
    },
  });
  return { destroy: () => scene.destroy() };
}
