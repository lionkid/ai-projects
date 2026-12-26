/** Gallery demo: the wiring bench with the DC circuit solver behind it (WiringLab). */
import type { DevDemo } from '@/app/devGallery';
import {
  AiModule, AoModule, CircuitBreaker, ContactSwitch, Contactor, Diode, DiModule, DoModule, EStop, Fuse, Lamp, Load,
  Potentiometer, PowerSupply, Relay, Resistor, Sensor2Wire, Sensor3Wire, SolenoidValve, TerminalBlock,
  Transmitter2Wire, Transmitter4Wire, type Device,
} from '@/sim/electrical';
import { VfdTerminals } from '@/sim/electrical/examples/vfdTerminals';
import { button, controlPanel, el, note, row, simTitle, toggle } from '@/ui';
import { WiringLab, type LabPlacement } from '@/ui/wiringLab';

/** One correct way to finish the signal wiring (any equivalent wiring passes the checks too). */
const ANSWER: [string, string][] = [
  ['G1.L+', 'S1.13'],
  ['S1.14', 'DI.I0'],
  ['B1.BK', 'DI.I1'],
  ['DQ.Q0', 'H1.X1'],
  ['H1.X2', 'DQ.M'],
];

function mainBench(host: HTMLElement): () => void {
  simTitle(host, '接線工作台：感測器 → DI，DO → 指示燈', 'wiringLab.ts');
  note(host, '電源線（細線、已固定）已經接好；訊號線留給你：點一個端子，再點另一個端子。示範用的「PLC 程式」是 Q0 = I0 或 I1。');

  const lab = new WiringLab(host, { width: 760, height: 420, multimeter: true });
  lab.add(new PowerSupply('G1', { maxAmps: 2.5 }), { x: 236, y: 8, title: 'G1 電源供應器', side: 'bottom' });
  const s1 = lab.add(new ContactSwitch('S1', { contact: 'NO', style: 'pushbutton' }), { x: 30, y: 150, title: 'S1 按鈕', side: 'right' });
  const b1 = lab.add(new Sensor3Wire('B1', { output: 'PNP', logic: 'NO' }), { x: 12, y: 276, title: 'B1 近接開關' });
  const di = lab.add(new DiModule('DI', { channels: 2, type: 'sink' }), { x: 370, y: 260, title: 'PLC 輸入' });
  const dq = lab.add(new DoModule('DQ', { channels: 2, type: 'transistor-source' }), { x: 540, y: 150, title: 'PLC 輸出', interactive: false });
  const h1 = lab.add(new Lamp('H1'), { x: 594, y: 296, title: 'H1 指示燈', color: 'green', flip: true });

  lab.batch(() => {
    lab.wire('G1.L+', 'B1.BN', { fixed: true });
    lab.wire('G1.M', 'B1.BU', { fixed: true, id: 'b1-0v' });
    lab.wire('B1.BU', 'DI.COM', { fixed: true });
    lab.wire('G1.L+', 'DQ.L+', { fixed: true });
    lab.wire('G1.M', 'DQ.M', { fixed: true });
  });

  // ---- task detection the robust way: ask the circuit, do not compare wire lists
  const tasks: { text: string; done: () => boolean; latched?: boolean }[] = [
    {
      text: '按鈕 S1 能讓 I0 變 ON（放開變 OFF）',
      done: () => lab.whatIf(() => { s1.actuated = true; }, () => di.channelOn(0)) && lab.whatIf(() => { s1.actuated = false; }, () => !di.channelOn(0)),
    },
    {
      text: '感測器 B1 能讓 I1 變 ON（移開變 OFF）',
      done: () => lab.whatIf(() => { b1.detecting = true; }, () => di.channelOn(1)) && lab.whatIf(() => { b1.detecting = false; }, () => !di.channelOn(1)),
    },
    {
      text: 'Q0 能點亮 H1（Q0 OFF 時熄滅）',
      done: () => lab.whatIf(() => dq.setOutput(0, true), () => h1.lit) && lab.whatIf(() => dq.setOutput(0, false), () => !h1.lit),
    },
    {
      text: '用電表量到 24 V（例如 G1 的 L+ 對 M）',
      latched: true,
      done: () => { const m = lab.meter; return m.mode === 'volts' && m.value !== null && Math.abs(Math.abs(m.value) - 24) < 1.5; },
    },
  ];
  const seen = tasks.map(() => false);
  const items = tasks.map((t) => el('li', { style: { listStyle: 'none', padding: '0.1rem 0' } }, t.text));
  const list = el('ul', { style: { margin: '0.5rem 0 0', padding: '0', fontSize: '0.9rem' }, 'aria-label': '任務' }, items);

  lab.onSolved = () => {
    // The "PLC program": one rung, Q0 := I0 OR I1.
    const want = di.channelOn(0) || di.channelOn(1);
    if (dq.output(0) !== want) { dq.setOutput(0, want); lab.update(); return; }
    tasks.forEach((t, i) => {
      const ok = t.done();
      if (ok) seen[i] = true;
      const done = t.latched ? seen[i] : ok;
      const text = `${done ? '✔' : '○'} ${t.text}`;
      if (items[i].textContent !== text) items[i].textContent = text;
      items[i].style.color = done ? 'var(--ok)' : 'var(--fg-muted)';
    });
  };

  const panel = controlPanel(host, { compact: true });
  const r = row(panel);
  button(r, { label: '接好全部', variant: 'primary', small: true, onClick: () => { lab.setUserWires(ANSWER); } });
  button(r, { label: '清除', small: true, onClick: () => { lab.clearUserWires(); } });
  toggle(r, { label: '電壓顏色與電流動畫', value: true, title: '排錯練習時可以關掉，只靠電表', onChange: (v) => lab.setShowVoltages(v) });
  toggle(r, { label: '隱藏故障：B1 的 0 V 線內部斷線', title: '導線看起來完好，但不導通；用電表找出來', onChange: (v) => { lab.setWireBroken('b1-0v', v); } });
  toggle(r, { label: '鎖定接線', title: '唯讀示範步驟：只能操作元件與電表', onChange: (v) => lab.setEditable(!v) });
  host.appendChild(list);
  lab.update();
  return () => lab.destroy();
}

/** Every standard drawing once, laid out in rows (sizes are the drawings' nominal sizes). */
function catalogue(host: HTMLElement): () => void {
  simTitle(host, '標準元件圖庫', '@/sim/electrical');
  note(host, '每一種元件各放一個。可以按、可以切換，也可以拿線把它們接起來。');
  const W = 760;
  const entries: [Device, number, number, Omit<LabPlacement, 'x' | 'y'>][] = [
    [new PowerSupply('G1'), 144, 106, { title: 'G1 電源', switchable: true }],
    [new Fuse('F1', { ratedAmps: 2 }), 94, 96, { title: 'F1' }],
    [new CircuitBreaker('Q1', { ratedAmps: 4 }), 94, 108, { title: 'Q1' }],
    [new ContactSwitch('S1', { style: 'pushbutton' }), 98, 102, { title: 'S1' }],
    [new ContactSwitch('S2', { style: 'toggle' }), 98, 102, { title: 'S2' }],
    [new ContactSwitch('S3', { contact: 'NC', style: 'limit', terminals: ['11', '12'] }), 98, 102, { title: 'S3' }],
    [new EStop('S0'), 128, 148, { title: 'S0 急停' }],
    [new Sensor3Wire('B1', { output: 'PNP' }), 190, 130, { title: 'B1 近接開關' }],
    [new Sensor3Wire('B2', { output: 'NPN', logic: 'NC' }), 190, 130, { title: 'B2 光電開關', flip: true, targetLabel: '工件' }],
    [new Sensor2Wire('B3'), 190, 118, { title: 'B3 近接開關' }],
    [new Lamp('H1'), 94, 86, { title: 'H1', color: 'red' }],
    [new Lamp('H2'), 118, 86, { title: 'H2', color: 'amber', side: 'left' }],
    [new SolenoidValve('Y1'), 104, 108, { title: 'Y1' }],
    [new Load('M1', { ohms: 48, label: '風扇' }), 110, 94, { title: 'M1 負載' }],
    [new Resistor('R1', { ohms: 250 }), 94, 96, { title: 'R1' }],
    [new Diode('V1'), 94, 76, { title: 'V1 二極體' }],
    [new Potentiometer('RP1'), 140, 104, { title: 'RP1' }],
    [new Relay('K1'), 144, 160, { title: 'K1' }],
    [new Contactor('Q2'), 156, 214, { title: 'Q2' }],
    [new DiModule('DI'), 132, 186, { title: 'DI 模組' }],
    [new DoModule('DQ'), 148, 158, { title: 'DQ 模組' }],
    [new DoModule('DR', { channels: 2, type: 'relay' }), 148, 102, { title: 'DR 模組' }],
    [new AiModule('AI'), 160, 158, { title: 'AI 模組' }],
    [new AoModule('AO'), 160, 102, { title: 'AO 模組' }],
    [new Transmitter2Wire('LT1', { lo: 0, hi: 5, unit: 'm', pv: 2.5 }), 160, 104, { title: 'LT1 液位' }],
    [new Transmitter4Wire('FT1', { lo: 0, hi: 100, unit: 'L/min', pv: 40 }), 196, 104, { title: 'FT1 流量' }],
    [new TerminalBlock('X1', { ways: 4 }), 146, 58, { title: 'X1 端子台' }],
    [new TerminalBlock('X2', { ways: 3 }), 116, 58, { title: 'X2 0 V', side: 'top' }],
    // A device without a standard drawing: generic box + the lesson's own artwork.
    [new VfdTerminals('U1'), 170, 158, {
      title: 'U1 變頻器', subtitle: '自訂元件・控制端子', w: 170,
      terminals: { left: ['24V', 'MI1', 'MI2', 'DCM'], right: ['10V', 'AVI', 'ACM'] },
      render(c, d) {
        const u = d as VfdTerminals;
        c.rect(52, c.top + 22, 66, 44, 'd-lcd', 4);
        c.text(85, c.top + 40, u.run === 'stop' ? 'STOP' : u.run === 'fwd' ? 'FWD' : 'REV', 'd-lcd-t', 'middle');
        c.text(85, c.top + 58, `${u.refHz.toFixed(1)} Hz`, 'd-lcd-t', 'middle');
      },
    }],
  ];
  // Flow layout: fill rows left to right, then place.
  const GAP_X = 30, GAP_Y = 22;
  const spots: { x: number; y: number }[] = [];
  let x = 14, y = 10, rowH = 0;
  for (const [, w, h] of entries) {
    if (x + w > W - 10) { x = 14; y += rowH + GAP_Y; rowH = 0; }
    spots.push({ x, y });
    x += w + GAP_X;
    rowH = Math.max(rowH, h);
  }
  const lab = new WiringLab(host, { width: W, height: y + rowH + 14, legend: false });
  lab.batch(() => entries.forEach(([device, , , place], i) => { lab.add(device, { ...place, ...spots[i] }); }));
  return () => lab.destroy();
}

const demo: DevDemo = {
  title: '接線工作台',
  mount(host) {
    const stop = [mainBench(host), catalogue(host)];
    return () => stop.forEach((f) => f());
  },
};

export default demo;
