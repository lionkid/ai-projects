import type { LessonContext } from '@/types';
import { AiModule, PowerSupply, Resistor, wireOhms } from '@/sim/electrical';
import { controlPanel, el, fmt, kv, row, select, simTitle, slider, toggle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { cableLoopOhms, currentForPv, maxLoopOhms, transmitterVolts } from './logic';
import { AI_LABELS, BENCH, LT_MIN_VOLTS, levelSlider, levelTransmitterPlacement, messageLine, newLevelTransmitter, sceneBox, timerBag } from './parts';

const SUPPLY_VOLTS = 24;
const AREAS = ['0.14', '0.25', '0.5', '1', '1.5'] as const;
type Area = (typeof AREAS)[number];

/** A stacked bar that shows where the 24 V of the loop go. */
function budgetBar(parent: HTMLElement): (parts: { label: string; volts: number; color: string }[]) => void {
  const bar = el('div', { style: { display: 'flex', height: '20px', borderRadius: '6px', overflow: 'hidden', border: '1px solid var(--border)', background: 'var(--bg-sunken)' } });
  const key = el('div', { class: 'fa-legend' });
  parent.append(el('div', { class: 'fa-note', style: { margin: '0' } }, `${SUPPLY_VOLTS} V 分給誰（目前的電流下）`), bar, key);
  let last = '';
  return (parts) => {
    const sig = parts.map((p) => `${p.label}${fmt(p.volts, 1)}${p.color}`).join('|');
    if (sig === last) return;
    last = sig;
    bar.replaceChildren(...parts.filter((p) => p.volts > 0.02).map((p) => el('span', { style: { flex: `${p.volts} 0 0`, background: p.color }, title: `${p.label} ${fmt(p.volts, 1)} V` })));
    key.replaceChildren(...parts.map((p) => el('span', {}, el('span', { class: 'sw', style: { background: p.color } }), `${p.label} ${fmt(p.volts, 1)} V`)));
  };
}

/** Step 5: how much loop resistance a 24 V supply can drive before the current stalls at high level. */
export function budgetScene(host: HTMLElement, ctx: LessonContext): Scene {
  const box = sceneBox(host);
  simTitle(box, '迴路電壓預算', `LT1 最低 ${LT_MIN_VOLTS} V`);
  const panel = controlPanel(box, { compact: true });
  const lab = new WiringLab(box, { ...BENCH, editable: false, legend: false, hint: false });
  const lt = lab.add(newLevelTransmitter(1), levelTransmitterPlacement(10, 8));
  lab.add(new PowerSupply('G1'), { x: 10, y: 170, title: 'G1 電源供應器' });
  const li1 = lab.add(new Resistor('LI1', 250), { x: 300, y: 8, title: 'LI1 顯示表', subtitle: '現場指示・250 Ω', side: 'left' });
  const ai = lab.add(new AiModule('AI', { channels: 1 }), { x: 300, y: 120, title: 'PLC 類比輸入', labels: AI_LABELS });

  let lengthM = 300;
  let area: Area = '0.5';
  let withDisplay = false;

  /** The field cable is the pair G1 → LT1 and LT1 → cabinet; each conductor has its own resistance. */
  function rewire(): void {
    const r = wireOhms(lengthM, Number(area));
    lab.batch(() => {
      for (const w of lab.wires()) lab.unwire(w.id);
      lab.wire('G1.L+', 'LT1.+', { ohms: r });
      if (withDisplay) {
        lab.wire('LT1.-', 'LI1.1', { ohms: r });
        lab.wire('LI1.2', 'AI.AI0+');
      } else lab.wire('LT1.-', 'AI.AI0+', { ohms: r });
      lab.wire('AI.AI0-', 'G1.M');
    });
  }

  const level = levelSlider(panel, lab, lt);
  const lengthSlider = slider(panel, {
    label: '電纜長度（單程）', min: 50, max: 1500, step: 50, value: lengthM, unit: 'm',
    onInput: (v) => { lengthM = v; rewire(); },
  });
  const areaSelect = select<Area>(panel, {
    label: '導線截面積', value: area, options: AREAS.map((a) => ({ value: a, label: `${a} mm²` })),
    onChange: (v) => { area = v; rewire(); },
  });
  const display = toggle(row(panel), { label: '串入現場顯示表 LI1（250 Ω）', value: withDisplay, onChange: (v) => { withDisplay = v; rewire(); } });

  const paintBar = budgetBar(box);
  const view = kv(box, ['迴路總電阻', '20 mA 時留給 LT1', '判定']);
  const say = messageLine(box, '把液位拉到 2.0 m，再增加迴路電阻，看電流什麼時候開始「上不去」。');
  const timers = timerBag();

  const fullRangeOk = (): boolean => [0, 1, 2].every((pv) => lab.whatIf(
    () => { lt.pv = pv; },
    () => !lt.starved && Math.abs(ai.milliamps(0) - currentForPv(pv, lt.lo, lt.hi)) < 0.05,
  ));
  /** "fix-budget" is a repair: it only counts after the loop was seen starving on this bench. */
  let wasStarved = false;

  lab.onSolved = () => {
    const amps = ai.milliamps(0) / 1000;
    const cable = cableLoopOhms(lengthM, Number(area));
    const total = ai.shuntOhms + (withDisplay ? li1.ohms : 0) + cable;
    const left = transmitterVolts(SUPPLY_VOLTS, total, 20);
    paintBar([
      { label: '電纜', volts: amps * cable, color: 'var(--series-4)' },
      { label: 'LI1', volts: withDisplay ? amps * li1.ohms : 0, color: 'var(--series-5)' },
      { label: 'AI 250 Ω', volts: amps * ai.shuntOhms, color: 'var(--series-1)' },
      { label: 'LT1 兩端', volts: Math.max(0, lt.terminalVolts), color: lt.starved ? 'var(--danger)' : 'var(--series-3)' },
    ]);
    view.set('迴路總電阻', `${fmt(total, 0)} Ω（其中電纜來回 ${fmt(cable, 0)} Ω）`);
    view.set('20 mA 時留給 LT1', `${fmt(left, 1)} V（需要 ≥ ${LT_MIN_VOLTS} V）`);
    const limit22 = maxLoopOhms(SUPPLY_VOLTS, LT_MIN_VOLTS, 22);
    view.set('判定', left < LT_MIN_VOLTS ? '✕ 電壓不足：高液位時電流上不去'
      : total > limit22 ? `△ 20 mA 勉強夠，但超過 ${fmt(limit22, 0)} Ω，送不出 22 mA 的故障訊號`
        : `✓ 足夠（上限約 ${fmt(limit22, 0)} Ω）`);

    const mA = amps * 1000;
    if (lt.pv >= lt.hi - 1e-6 && lt.starved && mA > 4 && mA < 19.9) {
      wasStarved = true;
      ctx.completeTask('starve-loop');
    }
    if (wasStarved && !ctx.isTaskDone('fix-budget') && fullRangeOk()) ctx.completeTask('fix-budget');
  };
  lab.onChange = (kind) => { if (kind === 'device') level.set(lt.pv, { silent: true }); };
  rewire();

  /** Demonstration: display in the loop, 1000 m of thin cable, tank full. */
  function starve(): void {
    display.set(true);
    timers.later(450, () => { lengthSlider.set(1000); areaSelect.set('0.25'); });
    timers.later(900, () => {
      level.set(2);
      say('示範：串入 LI1（250 Ω）＋ 1000 m 的 0.25 mm² 電纜（來回 140 Ω），總電阻 640 Ω。20 mA 需要 12.8 V，LT1 只剩 11.2 V：液位 2.0 m 時電流停在約 18.7 mA。');
    });
  }

  return {
    destroy() {
      timers.clear();
      lab.destroy();
    },
    solve(taskId) {
      timers.clear();
      if (taskId === 'starve-loop') starve();
      else if (taskId === 'fix-budget') {
        const needStarve = !wasStarved;
        if (needStarve) starve();
        timers.later(needStarve ? 2000 : 0, () => {
          areaSelect.set('1');
          say('示範：保留顯示表，把電纜換成 1.0 mm²。截面積越大電阻越小，20 mA 時 LT1 又有 12 V 以上，0–100 % 都正確。');
        });
      }
    },
  };
}
