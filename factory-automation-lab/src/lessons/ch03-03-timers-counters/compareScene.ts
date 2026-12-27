/**
 * Step 7: the three standard timers driven by the same input, side by side. Hold the button or
 * play one of the prepared input patterns and compare the three outputs.
 */
import { createLoop, el, led, presetChips, simTitle } from '@/ui';
import type { Scene, SceneFactory } from '@/ui';
import { TimingDiagram } from '@/ui/timing';
import { PlcRuntime } from '@/sim/plc';
import { COMPARE_TAGS, SCAN_MS, compareProgram } from './logic';
import { ensureStyle, messageLine, opsRow, pushButton } from './widgets';

/** Input patterns: [from ms, to ms] intervals during which the input is TRUE. */
const PATTERNS: { label: string; note: string; on: [number, number][] }[] = [
  { label: '短按 0.5 s', note: '比 PT 短：TON 來不及成立；TOF 多撐 2 s；TP 仍然輸出完整的 2 s。', on: [[200, 700]] },
  { label: '長按 4 s', note: '比 PT 長：TON 晚 2 s 才成立；TOF 放開後多撐 2 s；TP 2 s 就結束，不管你還按著。', on: [[200, 4200]] },
  { label: '連按兩下', note: '第二下落在 TP 輸出期間：TP 不會重新觸發；TOF 的計時則重新開始。', on: [[200, 700], [1400, 1900]] },
];

export const compareScene: SceneFactory = (host): Scene => {
  ensureStyle();
  simTitle(host, '同一個輸入，三種計時器', 'PT 都是 T#2s');
  const plc = new PlcRuntime({ tags: COMPARE_TAGS, scanMs: SCAN_MS });
  plc.load('main', compareProgram());

  const ops = opsRow(host);
  const s1 = pushButton(ops, { label: 'IN（按住）', color: 'green', title: '按住滑鼠或空白鍵' });
  const leds = el('div', { class: 'l33-ops' });
  ops.appendChild(leds);
  const ton = led(leds, { label: 'TON.Q', color: 'green' });
  const tof = led(leds, { label: 'TOF.Q', color: 'amber' });
  const tp = led(leds, { label: 'TP.Q', color: 'blue' });

  const msg = messageLine(host, '按住 IN，或點下面的範例，比較三個 Q 各在什麼時候成立、什麼時候消失。');
  let script: { atMs: number; on: boolean }[] = [];
  let scripted = false;
  const chips = presetChips(host, PATTERNS.map((p) => ({
    label: p.label,
    apply: () => {
      // Every example starts with the input off and idle timers, or its note would not hold.
      s1.script(false);
      plc.restart('cold');
      chart.clear();
      const t0 = plc.timeMs;
      script = p.on.flatMap(([a, b]) => [{ atMs: t0 + a, on: true }, { atMs: t0 + b, on: false }]);
      scripted = false;
      msg.set(p.note);
    },
  })), { label: '範例輸入' });

  const chart = new TimingDiagram(host, {
    window: 10,
    title: 'TON、TOF、TP 的時序',
    lanes: [
      { id: 'in', label: 'IN', kind: 'digital' },
      { id: 'ton', label: 'TON.Q', kind: 'digital', color: '--led-green' },
      { id: 'tof', label: 'TOF.Q', kind: 'digital', color: '--led-amber' },
      { id: 'tp', label: 'TP.Q', kind: 'digital', color: '--led-blue' },
    ],
  });

  let acc = 0;
  const loop = createLoop((dt) => {
    acc += dt * 1000;
    let n = Math.min(60, Math.floor(acc / SCAN_MS));
    acc -= n * SCAN_MS;
    if (acc > SCAN_MS) acc = 0;
    while (n-- > 0) {
      while (script.length && plc.timeMs >= script[0].atMs) { scripted = script.shift()!.on; s1.script(scripted); }
      plc.setInput('In', s1.pressed);
      plc.scan();
    }
    const q1 = plc.tags.bool('T1.Q'), q2 = plc.tags.bool('T2.Q'), q3 = plc.tags.bool('T3.Q');
    chart.push(plc.timeMs / 1000, { in: plc.getInput('In') === true, ton: q1, tof: q2, tp: q3 });
    ton.set(q1); tof.set(q2); tp.set(q3);
  });
  loop.start();
  chips.activate(1);        // start with an example on the screen

  return {
    destroy() {
      loop.stop();
      s1.destroy();
      chart.destroy();
    },
  };
};
