import type { LessonContext } from '@/types';
import { Load, PowerSupply, wireOhms, type Device } from '@/sim/electrical';
import { Plot2D, controlPanel, fmt, kv, select, simTitle, slider, type Scene } from '@/ui';
import { WiringLab, type LabDraw } from '@/ui/wiringLab';
import { SUPPLY_MIN_VOLTS, TARGET_VOLTS, minArea, voltageDrop } from './logic';
import { messageLine, sceneBox, timerBag } from './parts';

const AREAS = ['0.5', '0.75', '1', '1.5', '2.5', '4'] as const;
type Area = (typeof AREAS)[number];
const AMPS = 2;
const TASK_METERS = 60;

/** Step 4: a remote 2 A load at the end of a cable of adjustable length and cross-section. */
export function dropScene(host: HTMLElement, ctx: LessonContext): Scene {
  const box = sceneBox(host);
  simTitle(box, '長電纜的壓降', '24 V・2 A');
  const panel = controlPanel(box, { compact: true });
  const lab = new WiringLab(box, { width: 440, height: 122, minWidth: 320, editable: false, legend: false, hint: false, multimeter: true });
  const psu = lab.add(new PowerSupply('G1', { internalOhms: 0.001 }), { x: 8, y: 8, title: 'G1 電源供應器' });
  const rio = lab.add(new Load('RIO1', { amps: AMPS, minVolts: SUPPLY_MIN_VOLTS }), {
    x: 296, y: 8, title: 'RIO1 遠端 I/O',
    visual: {
      w: 136, h: 106,
      terminals: [{ id: '+', x: 0, y: 57, side: 'left' }, { id: '-', label: '−', x: 0, y: 85, side: 'left' }],
      render(c: LabDraw, d: Device) {
        const l = d as Load;
        c.text(34, 54, '負載 2 A', 'd-t');
        c.led(39, 74, l.active ? 'green' : 'red', l.enabled, { blink: !l.active });
        c.text(50, 78, l.active ? '正常' : '電壓不足', l.active ? 'd-s d-ok' : 'd-s d-warn');
      },
    },
  });
  const plus = lab.wire('G1.L+', 'RIO1.+', { fixed: true });
  const minus = lab.wire('RIO1.-', 'G1.M', { fixed: true });

  let lengthM = 20;
  let area: Area = '0.75';
  const lengthSlider = slider(panel, {
    label: '電纜長度 L（單程）', min: 5, max: 100, step: 5, value: lengthM, unit: 'm', onInput: (v) => { lengthM = v; apply(); },
  });
  const areaSelect = select<Area>(panel, {
    label: '導線截面積 A', value: area, options: AREAS.map((a) => ({ value: a, label: `${a} mm²` })), onChange: (v) => { area = v; apply(); },
  });
  const plot = new Plot2D(box, {
    title: '離電源越遠，兩線之間的電壓越低', xLabel: '距離 (m)', yLabel: 'V', height: 260, legend: false,
    xRange: [0, 100], yRange: [10, 25], series: [{ name: '電壓', color: 'var(--accent)', width: 2.5 }],
  });
  plot.setMarkers([
    { y: TARGET_VOLTS, color: 'var(--ok)', label: '目標 21.6 V', dash: [5, 4] },
    { y: SUPPLY_MIN_VOLTS, color: 'var(--danger)', label: '下限 20.4 V', dash: [5, 4] },
  ]);
  const view = kv(box, ['壓降 ΔV', '導線電阻', '容許壓降']);
  const say = messageLine(box, '');
  const timers = timerBag();

  function apply(): void {
    const r = wireOhms(lengthM, Number(area));
    lab.batch(() => { lab.setWireOhms(plus, r); lab.setWireOhms(minus, r); });
  }
  function refresh(): void {
    const v = rio.volts;
    plot.setXY(0, [0, lengthM], [psu.outputVolts, v]);
    view.set('壓降 ΔV', `2 × ${lengthM} × ${AMPS} × 0.0175 ÷ ${area} = ${fmt(voltageDrop(lengthM, AMPS, Number(area)), 2)} V`);
    view.set('導線電阻', `去 ${fmt(wireOhms(lengthM, Number(area)), 2)} Ω ＋ 回 ${fmt(wireOhms(lengthM, Number(area)), 2)} Ω`);
    view.set('容許壓降', `24 − ${TARGET_VOLTS} = ${fmt(24 - TARGET_VOLTS, 1)} V`);
    if (v < SUPPLY_MIN_VOLTS) say('遠端電壓低於 20.4 V，設備可能不開機，或在負載變大時不定時重開機。', 'warn');
    else if (v < TARGET_VOLTS - 1e-6) say('勉強在 20.4 V 以上，但沒有餘裕：G1 電壓略低或電流再大一點就不夠了。', 'warn');
    else if (lengthM < TASK_METERS) say('這個距離沒有問題。把電纜拉到 60 m，再看看遠端剩多少。');
    else say('壓降已經在目標內。用電表量 RIO1 的 +、−，確認遠端真正的電壓。', 'ok');
    // The proof is the reading at the far end: both probes on RIO1's own terminals.
    const m = lab.meter;
    const atLoad = m.mode === 'volts' && [m.a, m.b].sort().join() === 'RIO1.+,RIO1.-';
    if (lengthM >= TASK_METERS && rio.active && atLoad && m.value !== null && Math.abs(m.value) >= TARGET_VOLTS) ctx.completeTask('fix-voltage-drop');
  }
  lab.onSolved = refresh;
  lab.onMeasure = refresh;
  apply();

  return {
    destroy() { timers.clear(); plot.destroy(); lab.destroy(); },
    solve(taskId) {
      if (taskId !== 'fix-voltage-drop') return;
      timers.clear();
      lengthSlider.set(TASK_METERS);
      areaSelect.set('0.75');
      lab.setTool('volts');
      lab.measureVolts('RIO1.+', 'RIO1.-');
      timers.later(1500, () => {
        areaSelect.set('2.5');
        say(`示範：60 m 用 0.75 mm² 時掉 5.6 V，只剩 18.4 V。算出至少要 ${fmt(minArea(TASK_METERS, AMPS, 24 - TARGET_VOLTS), 2)} mm²，選上一級的 2.5 mm²，遠端回到約 22.3 V。`, 'ok');
      });
    },
  };
}
