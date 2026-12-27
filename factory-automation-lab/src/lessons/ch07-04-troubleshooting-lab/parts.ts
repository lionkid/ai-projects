/** Building blocks shared by the six cases: work order, message line, check log, belt picture, demo runner. */
import './lesson.css';
import { el, logConsole, simTitle, type LogConsoleHandle, type LogLevel } from '@/ui';
import { ProcessScene, drawConveyor, drawMotor, drawStackLight, drawTag } from '@/ui/processGraphics';
import type { Conveyor } from '@/sim/process';
import type { WiringLab } from '@/ui/wiringLab';
import { LOGS } from './logic';

/** Title plus the operator's own words. */
export function workOrder(host: HTMLElement, title: string, badge: string, words: string, known: string): void {
  simTitle(host, title, badge);
  host.append(el('div', { class: 'l74-order' }, el('b', {}, '報修：'), `「${words}」`, el('span', {}, known)));
}

export type Tone = '' | 'ok' | 'warn' | 'danger' | 'accent';
export interface Message { set(text: string, tone?: Tone): void }
export function message(host: HTMLElement): Message {
  const box = el('div', { class: 'l74-msg', role: 'status' });
  host.append(box);
  return {
    set(text, tone = '') {
      if (box.textContent !== text) box.textContent = text;
      const c = `l74-msg ${tone}`.trim();
      if (box.className !== c) box.className = c;
    },
  };
}

export interface CheckLog { add(text: string, level?: LogLevel): void; el: HTMLElement }
/** Everything the learner measured or changed, in order: the raw material of a work log. */
export function checkLog(host: HTMLElement): CheckLog {
  const h: LogConsoleHandle = logConsole(host, { title: '檢查紀錄', height: 104, placeholder: '你量到的、改過的，都會依序記在這裡。' });
  let n = 0;
  return { el: h.el, add(text, level = 'info') { h.log(text, { level, t: `${++n}.` }); } };
}

/** The finished work log of a case, shown once the repair is proven. */
export function logCard(host: HTMLElement): { show(caseNo: number): void; hide(): void } {
  const box = el('div', { class: 'l74-log', hidden: true });
  host.append(box);
  return {
    show(caseNo) {
      if (!box.hidden) return;
      fillLog(box, caseNo);
      box.hidden = false;
    },
    hide() { box.hidden = true; },
  };
}
export function fillLog(box: HTMLElement, caseNo: number): void {
  const l = LOGS[caseNo - 1];
  const rows: [string, string][] = [['現象', l.symptom], ['量到什麼', l.evidence], ['原因', l.cause], ['修正', l.fix], ['驗證', l.verify], ['預防再發', l.prevent]];
  box.replaceChildren(el('div', { class: 'l74-log-head' }, `工作日誌・案例${'一二三四五六'[caseNo - 1]} ${l.title}`), el('dl', {}, rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])));
}

/** Log a voltage or current reading once per new pair of probe positions (the live value keeps changing). */
export function logMeter(lab: WiringLab, log: CheckLog, onVolts?: (a: string, b: string, v: number) => void): void {
  let last = '';
  lab.onMeasure = (m) => {
    if (m.value === null) return;
    if (m.mode === 'volts' && m.a && m.b) {
      onVolts?.(m.a, m.b, m.value);
      const key = `${m.a}|${m.b}|${Math.round(m.value / 3)}`;
      if (key !== last) log.add(`電表：${m.a} 對 ${m.b} = ${(Math.abs(m.value) < 0.05 ? 0 : m.value).toFixed(1)} V`, 'rx');
      last = key;
    }
  };
}

export interface BeltState { moving: boolean; tag: string; tone?: 'neutral' | 'ok' | 'warn' | 'danger'; motor?: 'M1'; light?: { red?: boolean; amber?: boolean; green?: boolean } }
export interface BeltView { scene: ProcessScene; destroy(): void }

/** The conveyor of Line 1 with whatever sensors and pushers the model has. */
export function beltView(host: HTMLElement, line: Conveyor, onFrame: (dt: number) => void, state: () => BeltState): BeltView {
  const W = 0.4, SPAN = line.lengthM + 0.45 * W, LEFT = 48, RIGHT = 40, BELOW = 62;
  const scaleX = Math.max(40, ((host.clientWidth || 640) - LEFT - RIGHT) / SPAN);
  const above = Math.min(0.3 * scaleX + 48, 98);
  let angle = 0, travel = line.travel;
  const scene = new ProcessScene(host, {
    height: Math.round(above + BELOW),
    world: { xmin: -LEFT / scaleX, xmax: SPAN + RIGHT / scaleX, ymin: -BELOW / scaleX, ymax: above / scaleX },
    onFrame(dt) { onFrame(dt); angle += (line.travel - travel) * 12; travel = line.travel; },
    draw(cv) {
      const s = state(), u = 1 / cv.scale;
      drawConveyor(cv, {
        x: 0, y: 0, length: line.lengthM, width: W, beltPhase: line.travel, items: line.items, running: s.moving, kindColors: { reject: '--danger' },
        sensors: line.sensors.map((q) => ({ id: q.id, x: q.x, blocked: q.blocked })), pusher: line.pushers,
      });
      if (s.motor) drawMotor(cv, { x: -22 * u, y: -7 * u, running: s.moving, angle, fault: s.tone === 'danger', shaft: 'right', label: s.motor });
      drawTag(cv, { x: -44 * u, y: (above - 12) * u, align: 'left', text: s.tag, tone: s.tone ?? 'neutral' });
      if (s.light) drawStackLight(cv, { x: SPAN + 18 * u, y: -28 * u, red: s.light.red ? 'blink' : false, amber: !!s.light.amber, green: !!s.light.green });
    },
  });
  return { scene, destroy: () => scene.destroy() };
}

/** Timed steps of 「看解答」 and faster-than-real-time runs; everything stops with `cancel()`. */
export class Demo {
  private ids: number[] = [];
  private gen = 0;
  cancel(): void { this.gen++; this.ids.forEach((t) => { window.clearTimeout(t); window.clearInterval(t); }); this.ids = []; }
  /** Resolves `true` after `ms`, never when cancelled (the demonstration simply ends there). */
  wait(ms: number): Promise<void> {
    const g = this.gen;
    return new Promise((res) => { this.ids.push(window.setTimeout(() => { if (g === this.gen) res(); }, ms)); });
  }
  /** Advance a model about nine times faster than real time until `done()`. */
  fast(advance: (dt: number) => void, done: () => boolean, maxSimS = 60): Promise<void> {
    const g = this.gen;
    return new Promise((res) => {
      let t = 0;
      const id = window.setInterval(() => {
        for (let k = 0; k < 14 && !done(); k++) { advance(0.025); t += 0.025; }
        if (done() || t > maxSimS) { window.clearInterval(id); if (g === this.gen) res(); }
      }, 40);
      this.ids.push(id);
    });
  }
}
