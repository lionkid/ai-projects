/** Building blocks shared by the scenes of this lesson. */
import { beltMetersPerMotorRev, constantTorqueLoad, Conveyor, VFD_PARAMS, type Vfd, type VfdParamDef } from '@/sim/process';
import { el, statusPill, readout, tabs } from '@/ui';
import { drawConveyor, drawMotor, drawStackLight, drawTag, ProcessScene } from '@/ui/processGraphics';
import './lesson.css';

/** Line 1 conveyor seen from the motor shaft: large inertia, little friction. */
export const conveyorLoad = () => constantTorqueLoad(0.6, 0.03);

export type MsgTone = '' | 'ok' | 'warn' | 'danger';
export interface Message { set(text: string, tone?: MsgTone): void }

export function messageBox(parent: HTMLElement): Message {
  const box = el('div', { class: 'mv-msg', role: 'status' });
  parent.appendChild(box);
  return {
    set(text, tone = '') {
      if (box.textContent !== text) box.textContent = text;
      const c = `mv-msg ${tone}`.trim();
      if (box.className !== c) box.className = c;
    },
  };
}

export interface BeltView { scene: ProcessScene; step(dt: number): void; destroy(): void }

/** Animated conveyor driven by `vfd`; `onFrame` advances the model and calls `step(dt)`. */
export function beltView(host: HTMLElement, vfd: Vfd, onFrame: (dt: number) => void): BeltView {
  const line = new Conveyor({
    lengthM: 3, metersPerRev: beltMetersPerMotorRev(0.1, 20), seed: 5,
    spawn: { type: 'random', minGapM: 0.35, maxGapM: 0.7, item: { lengthM: 0.16 } },
  });
  line.setMotorRpm(1700);
  for (let k = 0; k < 400; k++) line.step(0.02);                // bottles already on the belt
  let angle = 0;
  const BELT_W = 0.4, SPAN = line.lengthM + 0.45 * BELT_W, LEFT = 52, RIGHT = 40, BELOW = 74;
  const pxPerM = Math.max(40, ((host.clientWidth || 640) - LEFT - RIGHT) / SPAN);
  const above = Math.min(0.3 * pxPerM + 16, 76);
  const scene = new ProcessScene(host, {
    height: Math.round(above + BELOW),
    world: { xmin: -LEFT / pxPerM, xmax: SPAN + RIGHT / pxPerM, ymin: -BELOW / pxPerM, ymax: above / pxPerM },
    onFrame,
    draw(cv) {
      const s = vfd.state, u = 1 / cv.scale, moving = Math.abs(s.motorRpm) > 1;
      cv.line([-24 * u, -7 * u], [-24 * u, -56 * u], { color: '--dev-stroke', width: 1.5 });
      drawConveyor(cv, { x: 0, y: 0, length: line.lengthM, width: BELT_W, beltPhase: line.travel, items: line.items, running: moving });
      drawMotor(cv, { x: -24 * u, y: -7 * u, running: moving, angle, fault: !!s.fault, shaft: 'right' });
      drawTag(cv, { x: -46 * u, y: -58 * u, align: 'left', text: s.fault ? `VFD1 ${s.fault}` : `VFD1 ${s.outputHz.toFixed(1)} Hz`, tone: s.fault ? 'danger' : s.status === 'running' ? 'ok' : 'neutral' });
      drawTag(cv, { x: 82 * u, y: -58 * u, align: 'left', text: `輸送帶 ${(line.speed * 60).toFixed(1)} m/min` });
      drawStackLight(cv, { x: SPAN + 20 * u, y: -37 * u, red: s.fault ? 'blink' : false, amber: s.status === 'accelerating' || s.status === 'decelerating', green: s.status === 'running' });
    },
  });
  return {
    scene,
    step(dt) {
      line.setMotorRpm(vfd.state.motorRpm);
      const before = line.travel;
      line.step(dt);
      angle += ((line.travel - before) / 0.05) * 0.6;
    },
    destroy() { scene.destroy(); },
  };
}

const STATUS = { ready: '停止', accelerating: '加速中', running: '已到頻率', decelerating: '減速中', fault: '跳脫' } as const;

/** One line with the drive's state and its monitor values. */
export function driveStatus(host: HTMLElement, vfd: Vfd): () => void {
  const line = el('div', { class: 'fa-inline mv-status' });
  host.appendChild(line);
  const pill = statusPill(line, { text: '停止' });
  const hz = readout(line, { label: '輸出頻率', unit: 'Hz', minWidth: '7ch' });
  const volts = readout(line, { label: '輸出電壓', unit: 'V', minWidth: '5ch' });
  const amps = readout(line, { label: '電流', unit: 'A', minWidth: '6ch' });
  const rpm = readout(line, { label: '馬達轉速', unit: 'rpm', minWidth: '8ch' });
  return () => {
    const s = vfd.state;
    pill.set(s.fault ? `跳脫 ${s.fault}` : STATUS[s.status], s.fault ? 'danger' : s.status === 'running' ? 'ok' : s.status === 'ready' ? 'muted' : 'warn');
    hz.set(s.outputHz.toFixed(1)); volts.set(s.outputVolts.toFixed(0)); amps.set(s.amps.toFixed(2)); rpm.set(s.motorRpm.toFixed(0));
  };
}

type ParamTab = 'motor' | 'frequency' | 'command' | 'other';
const TAB_OF: Record<string, ParamTab> = { motor: 'motor', frequency: 'frequency', command: 'command', preset: 'other', protection: 'other' };

export interface ParamTable { refresh(): void; show(code: string): void }

/** The drive's parameter list as an editable table; every write goes through `vfd.setParam`. */
export function paramTable(host: HTMLElement, vfd: Vfd, o: { active: ParamTab; highlight?: string[]; onChange?: () => void }): ParamTable {
  const t = tabs<ParamTab>(host, [
    { id: 'motor', label: '馬達' }, { id: 'frequency', label: '頻率與時間' }, { id: 'command', label: '指令來源' }, { id: 'other', label: '多段速與保護' },
  ], { active: o.active });
  const help = el('div', { class: 'mv-help' }, '點一列參數，這裡會顯示說明。標有「停」的參數只能在馬達停止時修改。');
  host.appendChild(help);
  t.panels.motor.appendChild(el('div', { class: 'mv-plate' }, 'M1 銘牌：三相感應馬達　0.75 kW　220 V　3.4 A　60 Hz　4 P　1720 rpm'));

  const rows = new Map<string, { tr: HTMLTableRowElement; input: HTMLInputElement | HTMLSelectElement }>();
  const explain = (d: VfdParamDef, error?: string) => {
    help.className = error ? 'mv-help bad' : 'mv-help';
    help.textContent = error ? `${d.code} 沒有寫入：${error}` : `${d.code} ${d.name}：${d.help}`;
    for (const [code, r] of rows) r.tr.classList.toggle('hl', code === d.code || !!o.highlight?.includes(code));
  };
  const bodies = {} as Record<ParamTab, HTMLElement>;
  for (const id of ['motor', 'frequency', 'command', 'other'] as const) {
    bodies[id] = el('tbody');
    t.panels[id].appendChild(el('div', { class: 'fa-table-wrap' }, el('table', { class: 'fa-table compact mv-param' }, bodies[id])));
  }
  for (const d of VFD_PARAMS) {
    const now = String(vfd.getParam(d.code));
    const input = d.options
      ? el('select', { 'aria-label': `${d.code} ${d.name}` }, d.options.map((op) => el('option', { value: String(op.value) }, `${op.value}：${op.label}`)))
      : el('input', { type: 'number', min: d.min, max: d.max, step: d.step, 'aria-label': `${d.code} ${d.name}` });
    input.value = now;
    const tr = el('tr', { onClick: () => explain(d) },
      el('td', {}, d.code), el('td', {}, d.name, d.stopOnly ? el('span', { class: 'mv-lock', title: '只能在停止時修改' }, '停') : null),
      el('td', {}, el('div', { class: 'mv-cell' }, input, d.unit && !d.options ? el('span', { class: 'mv-unit' }, d.unit) : null)));
    input.addEventListener('focus', () => explain(d));
    input.addEventListener('change', () => {
      const r = input.value.trim() === '' ? { ok: false as const, error: 'out-of-range' as const } : vfd.setParam(d.code, Number(input.value));
      if (r.ok) explain(d);
      else {
        input.value = String(vfd.getParam(d.code));
        explain(d, r.error === 'locked-while-running' ? '這個參數在運轉中鎖定，請先讓馬達停下來。' : `可設定範圍是 ${d.min}–${d.max} ${d.unit}，上、下限頻率也不能互相矛盾。`);
      }
      o.onChange?.();
    });
    rows.set(d.code, { tr, input });
    if (o.highlight?.includes(d.code)) tr.classList.add('hl');
    bodies[TAB_OF[d.group]].appendChild(tr);
  }
  return {
    refresh() { for (const [code, r] of rows) r.input.value = String(vfd.getParam(code)); },
    show(code) {
      const d = VFD_PARAMS.find((p) => p.code === code);
      if (d) { t.select(TAB_OF[d.group]); explain(d); }
    },
  };
}

/** Runs `advance` faster than real time until `done()` holds (used by the demonstrations). */
export class FastForward {
  private timer = 0;
  constructor(private advance: (dt: number) => void) {}
  run(done: () => boolean, maxSimS = 40): Promise<void> {
    this.stop();
    return new Promise((resolve) => {
      let t = 0;
      this.timer = window.setInterval(() => {
        for (let k = 0; k < 7 && !done(); k++) { this.advance(0.05); t += 0.05; }
        if (done() || t > maxSimS) { this.stop(); resolve(); }
      }, 40);
    });
  }
  stop(): void { window.clearInterval(this.timer); }
}
