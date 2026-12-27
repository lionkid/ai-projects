/** Case 2: Q0.0 is on and K1 pulls in, but the fused branch that feeds Y2 is dead. */
import type { LessonContext } from '@/types';
import type { Fuse } from '@/sim/electrical';
import { button, el, led, statusPill, taskChecker, toggle, type Scene } from '@/ui';
import { WiringLab, type LabVisual } from '@/ui/wiringLab';
import { FuseEvidence, InspectionLine, OUTPUT_WIRES, RejectLogic, outputDevices } from './logic';
import { Demo, beltView, checkLog, logCard, logMeter, message, workOrder } from './parts';

const TO_PASS = 2;

/** A closed fuse holder: nothing shows from outside whether the link inside has melted. */
const holder = (amps: number): LabVisual => ({
  w: 96, h: 88, terminals: [{ id: '1', x: 0, y: 58, side: 'left' }, { id: '2', x: 96, y: 58, side: 'right' }],
  render(c) {
    c.line(22, 58, 30, 58); c.line(66, 58, 74, 58);
    c.rect(30, 46, 36, 24, 'd-plate', 5);
    c.text(48, 62, `${amps} A`, 'd-m', 'middle');
  },
});

export function outputScene(host: HTMLElement, ctx: LessonContext): Scene {
  workOrder(host, '剔除站：推桿 Y2 不動作', '案例二', '不良品都沒有被推出去，推桿完全不動。', '昨天 Y2 的配線被壓破而短路，配線已換新，絕緣也量過，短路已排除。');
  const line = new InspectionLine(), plc = new RejectLogic(), demo = new Demo();
  let lab: WiringLab, d = outputDevices(), evidence!: FuseEvidence;
  let fast = false, hold = false, streak = 0, pushed = 0, missed = 0, atB3 = false, req = false;

  const view = beltView(host, line.belt, (dt) => { if (!fast) advance(dt); }, () => ({ moving: true, tag: `推出 ${pushed}　漏掉 ${missed}`, tone: missed && !streak ? 'danger' : streak ? 'ok' : 'neutral' }));
  const bar = el('div', { class: 'fa-inline l74-bar' });
  host.append(bar);
  button(bar, { label: '▶ 送 2 支不良品', variant: 'primary', small: true, onClick: () => feed() });
  const tHold = toggle(bar, { label: '強制 Q0.0 = 1（維修用）', title: '讓輸出保持 ON，才量得到後面的電路', onChange: (v) => { hold = v; log.add(v ? '線上監看：強制 Q0.0 = 1' : '取消強制 Q0.0'); if (!d.f2.blown) msg.set(v ? '強制中：推桿不再聽程式的，這時推出的瓶子不算驗證。' : '強制取消了。送 2 支不良品，讓程式自己跑一次。', v ? 'warn' : ''); drive(); } });
  const mon = el('div', { class: 'fa-inline l74-mon' }, el('span', { class: 'l74-cap' }, 'PLC 線上監看'));
  host.append(mon);
  const lB3 = led(mon, { label: 'I0.0 B3', color: 'green' });
  const lQ = led(mon, { label: 'Q0.0 推出', color: 'green' });
  const msg = message(host);
  const card = logCard(host);
  const benchHost = el('div');
  host.append(benchHost);
  const fuses = el('div', { class: 'fa-inline l74-bar' }, el('span', { class: 'l74-cap' }, '更換保險絲'));
  host.append(fuses);
  for (const f of ['F1', 'F2'] as const) button(fuses, { label: `換 ${f}`, small: true, onClick: () => replace(f) });
  const pill = statusPill(fuses, { text: '尚未更換', tone: 'muted' });
  const log = checkLog(host);
  const check = taskChecker(ctx, { 'fix-blown-fuse': () => streak >= TO_PASS && !d.f2.blown && !hold });

  function build(): void {
    benchHost.replaceChildren();
    d = outputDevices();
    lab = new WiringLab(benchHost, { width: 690, height: 400, multimeter: true, showVoltages: false, legend: false, status: false, editable: false });
    lab.add(d.g1, { x: 8, y: 80, title: 'G1 電源供應器' });
    lab.add(d.f1, { x: 174, y: 10, title: 'F1 模組分路', subtitle: '保險絲座', visual: holder(2) });
    lab.add(d.f2, { x: 174, y: 210, title: 'F2 閥分路', subtitle: '保險絲座', visual: holder(1) });
    lab.add(d.dq, { x: 292, y: 10, title: 'PLC1 輸出模組', subtitle: 'Q0 就是 Q0.0', interactive: false });
    lab.add(d.k1, { x: 470, y: 90, title: 'K1 介面繼電器' });
    lab.add(d.y2, { x: 490, y: 278, title: 'Y2 剔除電磁閥', flip: true });
    lab.batch(() => {
      OUTPUT_WIRES.forEach(([a, b, id]) => lab.wire(a, b, { id, fixed: true }));
      d.f2.blow();
    });
    evidence = new FuseEvidence((a, b) => lab.isWired(a, b));
    logMeter(lab, log, (a, b, v) => evidence.record(a, b, v));
    lab.update();
  }

  function replace(f: 'F1' | 'F2'): void {
    const v = evidence.verdict(f);
    if (v === 'unknown') { msg.set(`先證明 ${f} 真的斷了：量它的進線端（1）和出線端（2）各自對 0 V 的電壓。沒量就換零件，換好了也不知道原因。`, 'warn'); return; }
    if (v === 'good') { msg.set(`${f} 兩端都有電，它是好的，不用換。沿著訊號繼續往後量。`, 'warn'); log.add(`${f} 量測正常，不更換`); return; }
    const dev: Fuse = f === 'F1' ? d.f1 : d.f2;
    dev.replace();
    evidence = new FuseEvidence((a, b) => lab.isWired(a, b));
    streak = 0;
    lab.update();
    pill.set(dev.blown ? `${f} 又燒斷了` : `${f} 已換新`, dev.blown ? 'danger' : 'ok');
    log.add(`更換 ${f}，同規格 ${dev.ratedAmps} A`, 'ok');
    msg.set(hold ? `${f} 換好了。先取消強制 Q0.0，再送不良品，讓程式自己跑一次。` : `${f} 換好了。送 2 支不良品驗證。`);
  }

  function feed(): void {
    demo.cancel(); fast = false;
    if (hold) { msg.set('Q0.0 還在強制狀態，推桿擋在輸送帶上。先取消強制再測試。', 'warn'); return; }
    line.clear();
    line.feed(TO_PASS, 'reject');
    streak = 0;
    msg.set('紅色是不良品。它經過 B3 之後，看 Q0.0、K1、Y2 哪一個有反應。');
  }

  /** Q0.0 follows the program or the maintenance force. */
  function drive(): void {
    const on = req || hold;
    if (d.dq.output(0) !== on) { d.dq.setOutput(0, on); lab.update(); }
    lB3.set(line.belt.sensor('B3').blocked);
    lQ.set(on);
  }

  function advance(dt: number): void {
    const now = line.belt.sensor('B3').blocked;
    if (now && !atB3) plc.request();
    atB3 = now;
    req = plc.step(dt);
    drive();
    for (const e of line.step(dt, d.y2.energized)) {
      // A stroke made by the maintenance force proves nothing about the program.
      if (e.type === 'pushed') { pushed++; streak = hold ? 0 : streak + 1; }
      else if (e.type === 'delivered') { missed++; streak = 0; }
      else continue;
      log.add(e.type === 'pushed' ? (hold ? '強制中推出，不算驗證' : '不良品被推出') : '不良品沒有被推出，流到裝箱區', e.type === 'pushed' && !hold ? 'ok' : 'warn');
      check();
      if (streak >= TO_PASS) { msg.set(`✓ 連續 ${TO_PASS} 支不良品都被推出。修好了，而且驗證過了。`, 'ok'); card.show(2); }
      else if (e.type === 'delivered') msg.set('Q0.0 亮了、K1 也吸合了，Y2 卻沒動：程式沒問題，斷點在 K1 接點這一路。強制 Q0.0 = 1，用電表把這一路對半切。', 'warn');
    }
  }

  build();
  msg.set('先送不良品看現象：程式有沒有輸出？K1 有沒有吸合？Y2 有沒有動作？');
  return {
    destroy() { demo.cancel(); view.destroy(); lab.destroy(); },
    async solve() {
      demo.cancel(); fast = true;
      line.clear(); card.hide(); lab.destroy(); build();
      streak = 0; pill.set('尚未更換', 'muted');
      const say = (t: string) => { msg.set(`看解答：${t}`, 'accent'); log.add(`看解答：${t}`); };
      tHold.set(true); hold = true; drive();
      say('強制 Q0.0 = 1，K1 吸合但 Y2 不動。Y2 線圈兩端 0 V：沒有電送到閥。');
      lab.measureVolts('Y2.1', 'Y2.2');
      await demo.wait(800);
      say('量這一路中間的 K1.11（和 F2 出線端同一條線）：0 V，斷點在它和電源之間。');
      lab.measureVolts('K1.11', 'G1.M');
      await demo.wait(800);
      say('F2 進線端有 24 V。一邊有電、一邊沒電：F2 熔斷。');
      lab.measureVolts('F2.1', 'G1.M');
      await demo.wait(800);
      lab.clearMeter();
      replace('F2');
      tHold.set(false); hold = false; drive();
      say('短路原因已排除，換上同規格 1 A，取消強制，再送不良品驗證。');
      line.feed(TO_PASS, 'reject');
      await demo.fast(advance, () => !line.busy);
      fast = false;
    },
  };
}
