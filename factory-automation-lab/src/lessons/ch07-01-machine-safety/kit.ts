/** Drawings and small helpers shared by the wiring scenes of this lesson. */
import { ContactSwitch, Contactor, Device, DoModule, EStop } from '@/sim/electrical';
import { el, svgEl } from '@/ui';
import type { LabDraw, LabVisual } from '@/ui/wiringLab';
import type { MotorFeed } from './safetyCircuit';
import type { SafetyRelay } from './safetyRelay';

export interface Timers { later(ms: number, fn: () => void): void; clear(): void }

/** Timeouts that are cancelled as a group: a demo must not outlive a reset or the next demo. */
export function timers(): Timers {
  const ids = new Set<number>();
  return {
    later(ms, fn) {
      const id = window.setTimeout(() => { ids.delete(id); fn(); }, ms);
      ids.add(id);
    },
    clear() { ids.forEach((id) => window.clearTimeout(id)); ids.clear(); },
  };
}

export type Tone = 'info' | 'ok' | 'warn';
const TONES: Record<Tone, readonly [string, string]> = {
  info: ['var(--accent)', 'var(--accent-soft)'],
  ok: ['var(--ok)', 'var(--ok-soft)'],
  warn: ['var(--warn)', 'var(--warn-soft)'],
};

/** One block of feedback: what the scene noticed, or what a demo is doing and why. */
export function messageLine(parent: HTMLElement): (text: string, tone?: Tone) => void {
  const box = el('div', {
    role: 'status', 'aria-live': 'polite',
    style: {
      fontSize: '0.84rem', lineHeight: '1.5', padding: '0.4rem 0.65rem', borderRadius: 'var(--radius-sm)',
      borderLeft: '3px solid', color: 'var(--fg)', minHeight: '3.3em',
    },
  });
  parent.appendChild(box);
  return (text, tone = 'info') => {
    if (box.textContent !== text) box.textContent = text;
    box.style.borderLeftColor = TONES[tone][0];
    box.style.background = TONES[tone][1];
  };
}

/** The main contacts and the 24 V control circuit are separate circuits; refuse to join them. */
const isPower = (ref: string): boolean => /^(M1\.|Q\d\.[12]$)/.test(ref);
export function keepCircuitsApart(a: string, b: string): true | string {
  return isPower(a) === isPower(b) || '主回路（馬達電源）和 24 V 控制回路不能接在一起。';
}

/**
 * Desktop panels (about 480 px at a 1280 px window) show the whole board, motor included; phones
 * keep the larger scale and scroll sideways.
 */
export const labMinWidth = (host: HTMLElement, phone: number): number => (host.clientWidth > 440 ? 440 : phone);

// ---- drawings (cast once here: LabVisual hands every device over as `Device`)

const draw = <T extends Device>(v: Omit<LabVisual, 'render'> & { render(c: LabDraw, d: T): void }): LabVisual => v as unknown as LabVisual;
const rowsAt = (ids: readonly string[], side: 'left' | 'right', w: number) =>
  ids.map((id, i) => ({ id, x: side === 'left' ? 0 : w, y: 56 + 28 * i, side }));

/** Contact in a vertical line at x, between y1 and y2; closed contacts use the accent colour. */
function vContact(c: LabDraw, x: number, y1: number, y2: number, closed: boolean, heavy = false): void {
  const m = (y1 + y2) / 2;
  const lines = [c.line(x, y1, x, m - 9), c.line(x, m + 9, x, y2), closed ? c.line(x, m - 9, x, m + 9, 'd-line d-accent') : c.line(x, m + 9, x - 11, m - 8)];
  if (heavy) for (const l of lines) l.setAttribute('style', 'stroke-width:2.8');
}

export const estopVisual: LabVisual = draw<EStop>({
  w: 130, h: 160, terminals: rowsAt(['11', '12', '21', '22'], 'right', 130),
  render(c, d) {
    const x = 36, y = 98;
    c.circle(x, y, 25, 'd-cap').style.fill = '#facc15';
    c.circle(x, y, d.pressed ? 14 : 18, 'd-cap').style.fill = d.pressed ? '#991b1b' : '#dc2626';
    c.text(x, y + 44, d.pressed ? '已按下' : '未按下', d.pressed ? 'd-s d-warn' : 'd-s', 'middle');
    for (const [y0, closed] of [[56, d.ch1Closed], [112, d.ch2Closed]] as const) {
      c.line(84, y0, 102, y0);
      c.line(84, y0 + 28, 102, y0 + 28);
      vContact(c, 84, y0, y0 + 28, closed);
    }
    c.line(x + 25, y, 82, y, 'd-dash');
    c.zone(x - 28, y - 28, 56, 56, { key: 'act', label: `${c.title}：按下或拉起`, onClick: () => { d.pressed = !d.pressed; } });
  },
});

export const plcVisual: LabVisual = draw<DoModule>({
  w: 122, h: 106,
  terminals: [...rowsAt(['L+', 'M'], 'right', 122), { id: 'Q0', x: 66, y: 106, side: 'bottom' }],
  render(c, d) {
    c.led(20, 58, 'green', d.output(0));
    c.text(30, 62, '運轉命令', 'd-s');
  },
});

export const contactorVisual: LabVisual = draw<Contactor>({
  w: 108, h: 160,
  terminals: [
    ...rowsAt(['A1', 'A2', '21', '22'], 'left', 108),
    { id: '1', x: 84, y: 0, side: 'top', lx: 12, ly: 18, anchor: 'middle' },
    { id: '2', x: 84, y: 160, side: 'bottom', lx: 12, ly: -10, anchor: 'middle' },
  ],
  render(c, d) {
    c.path('M34,56 H52 V62 M52,78 V84 H34');
    c.rect(39, 62, 26, 16, d.energized ? 'd-plate d-on' : 'd-plate', 2);
    c.path('M34,112 H52 M52,140 H34');
    vContact(c, 52, 112, 140, !d.mainsClosed);
    c.line(65, 70, 74, 70, 'd-dash');
    vContact(c, 84, 8, 152, d.mainsClosed, true);
    if (d.welded) {
      c.circle(84, 80, 15, 'd-line d-danger');
      c.text(77, 104, '熔接', 'd-t d-warn', 'end');
    }
  },
});

export const relayVisual: LabVisual = draw<SafetyRelay>({
  w: 150, h: 194,
  terminals: [
    ...rowsAt(['S11', 'S12', 'S21', 'S22'], 'left', 150),
    ...rowsAt(['A1', 'A2', '14', '24'], 'right', 150),
    { id: '13', x: 104, y: 0, side: 'top', lx: 0, ly: 20, anchor: 'middle' },
    { id: '23', x: 132, y: 0, side: 'top', lx: 0, ly: 20, anchor: 'middle' },
    { id: 'S33', x: 34, y: 194, side: 'bottom' },
    { id: 'S34', x: 116, y: 194, side: 'bottom' },
  ],
  render(c, d) {
    const leds = [['通道 1', 'green', d.ch1Closed], ['通道 2', 'green', d.ch2Closed], ['輸出', 'green', d.enabled], ['故障', 'red', d.fault !== null]] as const;
    leds.forEach(([name, color, on], i) => {
      c.led(48, 58 + 22 * i, color, on);
      c.text(59, 62 + 22 * i, name, 'd-s');
    });
    const text = !d.powered ? '沒有電源' : d.fault ? '鎖定' : d.enabled ? '輸出接通' : d.ch1Closed && d.ch2Closed ? '等待復歸' : '輸入斷開';
    c.text(75, 158, text, d.fault ? 'd-t d-warn' : d.enabled ? 'd-t d-ok' : 'd-t', 'middle');
  },
});

export const motorVisual: LabVisual = draw<MotorFeed>({
  w: 84, h: 160,
  terminals: [{ id: 'L1', x: 68, y: 0, side: 'top', lx: 0, ly: 34, anchor: 'middle' }, { id: 'U', x: 42, y: 160, side: 'bottom' }],
  render(c, d) {
    c.circle(42, 84, 27, d.running ? 'd-plate d-on' : 'd-plate');
    const fan = c.el('g', { class: 'fan' });
    fan.appendChild(svgEl('path', { d: 'M42,84 L42,62 M42,84 L61,95 M42,84 L23,95', class: 'd-line', style: 'stroke-width:4' }));
    if (d.running) {
      fan.appendChild(svgEl('animateTransform', {
        attributeName: 'transform', type: 'rotate', from: '0 42 84', to: '360 42 84', dur: '1.2s', repeatCount: 'indefinite',
      }));
    }
    c.text(42, 128, d.running ? '運轉中' : '停止', d.running ? 'd-t d-ok' : 'd-t', 'middle');
  },
});

/** Demo helper: press a push-button at `at` ms and release it a moment later. */
export function pressFor(t: Timers, at: number, s: ContactSwitch, update: () => void): void {
  t.later(at, () => { s.actuated = true; update(); });
  t.later(at + 450, () => { s.actuated = false; update(); });
}
