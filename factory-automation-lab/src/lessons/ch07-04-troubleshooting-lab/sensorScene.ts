/** Case 1: B3 has lost its 0 V. The wire looks intact; only the meter (or the dark sensor LED) tells. */
import type { LessonContext } from '@/types';
import { button, el, readout, taskChecker, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { InspectionLine, LOOSE_WIRE, RunCounter, SENSOR_WIRES, sensorDevices } from './logic';
import { Demo, beltView, checkLog, logCard, logMeter, message, workOrder } from './parts';

const BOTTLES = 3;

export function sensorScene(host: HTMLElement, ctx: LessonContext): Scene {
  workOrder(host, '檢查站：B3 不計數', '案例一', '瓶子明明過去了，機器沒有數到。', '入口的 B1 計數正常，昨天有人整理過線槽。');
  const line = new InspectionLine(), counter = new RunCounter(), demo = new Demo();
  let lab: WiringLab, d = sensorDevices();
  /** A test run is under way; `proven` = the last complete run counted right and the wiring has not changed since. */
  let testing = false, proven = false, fast = false;

  const view = beltView(host, line.belt, (dt) => { if (!fast) advance(dt); }, () => ({ moving: true, tag: testing ? '測試中：3 支瓶子' : '輸送帶運轉中', tone: testing ? 'ok' : 'neutral' }));
  const bar = el('div', { class: 'fa-inline l74-bar' });
  host.append(bar);
  button(bar, { label: `▶ 放 ${BOTTLES} 支瓶子`, variant: 'primary', small: true, onClick: () => startRun() });
  const n1 = readout(bar, { label: 'B1 計數', unit: '支', minWidth: '2ch' });
  const n3 = readout(bar, { label: 'B3 計數', unit: '支', minWidth: '2ch' });
  const msg = message(host);
  const card = logCard(host);
  const benchHost = el('div');
  host.append(benchHost);
  const log = checkLog(host);
  const START = '先放瓶子看現象，再比較 B1 和 B3：感測器與 DI 模組上的燈有什麼不同？電表按「量電壓」，點兩個端子。';
  const check = taskChecker(ctx, { 'fix-sensor-supply': () => proven && works() });

  /** Both inputs follow their sensor in both states. */
  function works(): boolean {
    return [[d.b1, 1], [d.b3, 0]].every(([s, ch]) => {
      const b = s as typeof d.b1;
      return lab.whatIf(() => { b.detecting = true; }, () => d.di.channelOn(ch as number)) && lab.whatIf(() => { b.detecting = false; }, () => !d.di.channelOn(ch as number));
    });
  }

  function build(): void {
    benchHost.replaceChildren();
    d = sensorDevices();
    lab = new WiringLab(benchHost, { width: 700, height: 410, multimeter: true, showVoltages: false, legend: false, status: false });
    lab.add(d.g1, { x: 262, y: 6, title: 'G1 電源供應器', side: 'bottom' });
    lab.add(d.b1, { x: 12, y: 130, title: 'B1 入口感測器', targetLabel: '瓶子' });
    lab.add(d.b3, { x: 12, y: 272, title: 'B3 檢查站感測器', targetLabel: '瓶子' });
    lab.add(d.di, { x: 500, y: 200, title: 'PLC1 輸入模組', labels: { I0: 'I0.0', I1: 'I0.1' } });
    // B3's own wires can be taken off and replaced; the rest of the cabinet stays as it is.
    lab.batch(() => {
      SENSOR_WIRES.forEach(([a, b, id]) => lab.wire(a, b, { id, fixed: !`${a}${b}`.includes('B3') }));
      lab.setWireBroken(LOOSE_WIRE, true);
    });
    lab.onSolved = () => counter.scan(d.di.channelOn(0), d.di.channelOn(1));
    lab.onChange = (k) => {
      if (k === 'device') return;
      if (k === 'wire') { proven = testing = false; line.clear(); card.hide(); log.add('動過接線：要重新放瓶子驗證'); msg.set(`接線變更了。按「放 ${BOTTLES} 支瓶子」驗證。`); }
    };
    logMeter(lab, log);
    lab.update();
  }

  function startRun(): void {
    demo.cancel(); fast = false;
    line.clear();
    d.b1.detecting = d.b3.detecting = false;
    lab.update();
    counter.start();
    line.feed(BOTTLES);
    testing = true; proven = false;
    msg.set('看 B1、B3 經過瓶子時，感測器和 DI 模組的燈。');
  }

  let was = [false, false];
  function advance(dt: number): void {
    line.step(dt);
    const now = [line.belt.sensor('B3').blocked, line.belt.sensor('B1').blocked];
    if (now[0] !== was[0] || now[1] !== was[1]) { d.b3.detecting = now[0]; d.b1.detecting = now[1]; was = now; lab.update(); }
    n1.set(counter.b1, 0); n3.set(counter.b3, 0);
    if (testing && !line.busy) finish();
  }
  function finish(): void {
    testing = false;
    proven = counter.b1 === BOTTLES && counter.b3 === BOTTLES;
    log.add(`放 ${BOTTLES} 支瓶子：B1 數到 ${counter.b1}，B3 數到 ${counter.b3}`, proven && works() ? 'ok' : 'warn');
    check();
    if (proven && works()) { msg.set(`✓ ${BOTTLES} 支瓶子，兩個感測器都數到 ${BOTTLES}。修好了，而且驗證過了。`, 'ok'); card.show(1); }
    else if (proven) msg.set('數字對了，但 I0.0 不是跟著 B3 動作：訊號是從別的地方借來的。拆掉多接的線，修好 B3 本身。', 'warn');
    else msg.set(counter.b3 === 0 ? 'B1 數到了，B3 一支都沒有。兩個感測器型號、接法都一樣：拿 B1 當標準答案，在 B3 量同樣的位置。' : '兩邊計數還是不一致，再檢查一次接線。', 'warn');
  }

  build();
  msg.set(START);
  return {
    destroy() { demo.cancel(); view.destroy(); lab.destroy(); },
    async solve() {
      demo.cancel(); fast = true;
      line.clear(); testing = proven = false; card.hide();
      lab.destroy(); build();
      const say = (t: string) => { msg.set(`看解答：${t}`, 'accent'); log.add(`看解答：${t}`); };
      lab.setTool('volts');
      say('先量 B3 的電源。棕線對藍線 0 V，感測器沒有電。');
      lab.measureVolts('B3.BN', 'B3.BU');
      await demo.wait(900);
      say('棕線對 G1 的 M 是 24 V：+24 V 到了，缺的是 0 V 這一邊。');
      lab.measureVolts('B3.BN', 'G1.M');
      await demo.wait(900);
      lab.clearMeter();
      lab.unwire(LOOSE_WIRE);
      lab.wire('B1.BU', 'B3.BU');
      say('拆掉鬆脫的藍線重接，再放瓶子驗證。');
      counter.start(); line.feed(BOTTLES); testing = true;
      await demo.fast(advance, () => !testing);
      fast = false;
    },
  };
}
