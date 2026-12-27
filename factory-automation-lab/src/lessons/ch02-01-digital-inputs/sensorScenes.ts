import type { LessonContext } from '@/types';
import { DiModule, PowerSupply, Sensor3Wire, type DiType } from '@/sim/electrical';
import { simTitle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { messageLine, sameNet, timers, underBench, wireInSteps, type MessageLine, type Pair, type Timers } from './kit';

interface BenchSpec {
  /** Equipment tag of the sensor, e.g. `'B1'`. */
  id: string;
  output: 'PNP' | 'NPN';
  diType: DiType;
  sensorTitle: string;
  target: string;
  /** Pre-installed wiring that the learner cannot remove. */
  fixed: readonly Pair[];
  /** Wires that are already there but belong to the learner (step 4: the wrong circuit). */
  wires?: readonly Pair[];
  message: string;
}

interface Bench {
  lab: WiringLab;
  b: Sensor3Wire;
  di: DiModule;
  msg: MessageLine;
  t: Timers;
  /** The sensor switches I0: on with the target present, off without it. */
  works(): boolean;
  /** Why I0 stays dark although the target is in front of the sensor. */
  whyDark(): string;
}

/** The bench of steps 2–4: supply on top, a three-wire sensor on the left, the input module on the right. */
function sensorBench(host: HTMLElement, o: BenchSpec): Bench {
  const lab = new WiringLab(host, { width: 440, height: 318, minWidth: 350, multimeter: true });
  lab.add(new PowerSupply('G1'), { x: 172, y: 8, title: 'G1 電源供應器', side: 'bottom' });
  const b = lab.add(new Sensor3Wire(o.id, { output: o.output, logic: 'NO' }), { x: 12, y: 162, title: o.sensorTitle, targetLabel: o.target });
  const di = lab.add(new DiModule('DI', { channels: 2, type: o.diType }), { x: 296, y: 162, title: 'PLC 輸入' });
  lab.batch(() => {
    for (const [a, z] of o.fixed) lab.wire(a, z, { fixed: true });
    for (const [a, z] of o.wires ?? []) lab.wire(a, z);
  });
  const msg = messageLine(underBench(lab), o.message);
  const bk = `${o.id}.BK`;

  const works = (): boolean => lab.whatIf(() => { b.detecting = true; }, () => di.channelOn(0))
    && lab.whatIf(() => { b.detecting = false; }, () => !di.channelOn(0));

  const whyDark = (): string => {
    if (b.reversed) return `${o.id} 的電源接反了，LED 不亮：棕線 BN 要接 +24 V，藍線 BU 要接 0 V。`;
    if (!b.powered) return `${o.id} 沒有電，LED 不亮：棕線 BN 要接 +24 V（L+），藍線 BU 要接 0 V（M）。`;
    if (b.overload) return `${o.id} 的輸出過載了：黑線 BK 不可以直接接到電源，它要接到輸入點 I0。`;
    if (!sameNet(lab, bk, 'DI.I0')) return `${o.id} 的 LED 亮了，表示它偵測到了；但黑線 BK 還沒有接到 I0。`;
    const com = lab.solution.isFloating('DI.COM') ? null : lab.solution.voltage('DI.COM');
    if (o.output === 'PNP') {
      return com !== null && com > 20
        ? `${o.id} 的 LED 亮了，I0 卻不亮：黑線送出 +24 V，但 COM 也在 +24 V，輸入點兩端沒有電壓差。PNP 要配 COM 接 0 V。`
        : `${o.id} 的 LED 亮了，I0 卻不亮：COM 還沒有接到 0 V（M），電流沒有回程。`;
    }
    return com !== null && com < 4
      ? `${o.id} 的 LED 亮了，I0 卻不亮：NPN 把 I0 拉到 0 V，但 COM 也在 0 V，兩端沒有電壓差。COM 要改接 +24 V。`
      : `${o.id} 的 LED 亮了，I0 卻不亮：COM 還沒有接到 +24 V（L+），沒有電流可以流出輸入點。`;
  };

  return { lab, b, di, msg, t: timers(), works, whyDark };
}

/** Standard feedback and detection of a "wire the sensor" task. */
function watchWiring(bench: Bench, ctx: LessonContext, taskId: string, success: string): void {
  const { lab, b, di, msg } = bench;
  lab.onSolved = () => {
    if (!b.detecting) return; // judge while the target is in front of the sensor
    if (!di.channelOn(0)) { msg.say(bench.whyDark(), 'warn'); return; }
    if (bench.works()) { msg.say(success, 'ok'); ctx.completeTask(taskId); }
    else msg.say('I0 亮了，但移開之後它也不會熄：I0 不是由感測器的黑線控制的。', 'warn');
  };
  lab.update();
}

/** Wire the model answer one lead at a time, then move the target in and out again. */
function demo(bench: Bench, answer: readonly Pair[]): void {
  const { lab, b, t } = bench;
  t.clear();
  b.detecting = false;
  const wired = wireInSteps(lab, t, answer);
  t.later(wired + 500, () => { b.detecting = true; lab.update(); });
  t.later(wired + 2400, () => { b.detecting = false; lab.update(); });
}

const scene = (bench: Bench, solve: (taskId: string) => void): Scene => ({
  destroy() {
    bench.t.clear();
    bench.lab.destroy();
  },
  solve,
});

/** Step 2: a PNP sensor on a sinking input. All four wires are the learner's. */
export function pnpScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '三線式感測器（PNP）', 'Sink 型輸入');
  const bench = sensorBench(host, {
    id: 'B1', output: 'PNP', diType: 'sink', sensorTitle: 'B1 入口感測器', target: '瓶子', fixed: [],
    message: '接好四條線後，點一下 B1 前面的瓶子讓它靠近：感測器的黃色 LED 和 I0 應該一起亮。',
  });
  watchWiring(bench, ctx, 'wire-pnp', 'B1 動作：電流從黑線送出 → I0 → 模組內部 → COM → 0 V。再點一下瓶子把它移開，I0 就熄滅。');
  return scene(bench, (taskId) => {
    if (taskId !== 'wire-pnp') return;
    bench.msg.say('示範：棕 BN 接 L+，藍 BU 接 M，黑 BK 接 I0，COM 接 M；然後讓瓶子靠近。');
    demo(bench, [['B1.BN', 'G1.L+'], ['B1.BU', 'G1.M'], ['B1.BK', 'DI.I0'], ['DI.COM', 'G1.M']]);
  });
}

/** Step 3: an NPN sensor; the input common has to go to +24 V. The sensor's supply is pre-wired. */
export function npnScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '三線式感測器（NPN）', 'COM 接哪一極？');
  const bench = sensorBench(host, {
    id: 'B4', output: 'NPN', diType: 'bidirectional', sensorTitle: 'B4 貼標機感測器', target: '工件',
    fixed: [['B4.BN', 'G1.L+'], ['B4.BU', 'G1.M']],
    message: 'B4 的電源（細線）已經接好。接上黑線 BK 與 COM，再點工件讓它靠近。這個模組是雙向型：COM 接哪一極由你決定。',
  });
  watchWiring(bench, ctx, 'wire-npn', 'B4 動作：電流從 L+ → COM → 模組內部 → I0 → 黑線 → 感測器 → 0 V。I0 對 COM 是 −24 V，電流是流「出」輸入點的。');
  return scene(bench, (taskId) => {
    if (taskId !== 'wire-npn') return;
    bench.msg.say('示範：黑 BK 接 I0，COM 接 L+（+24 V）；然後讓工件靠近。');
    demo(bench, [['B4.BK', 'DI.I0'], ['DI.COM', 'G1.L+']]);
  });
}

/** The wrong circuit of step 4: a PNP sensor on an input whose common sits at +24 V. */
const WRONG: Pair[] = [['B1.BK', 'DI.I0'], ['DI.COM', 'G1.L+']];

/** Step 4: find the mismatch with the multimeter, then repair it. */
export function mismatchScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '配錯的電路：PNP 遇上 COM 接 +24 V', '排錯');
  const bench = sensorBench(host, {
    id: 'B1', output: 'PNP', diType: 'bidirectional', sensorTitle: 'B1 入口感測器', target: '瓶子',
    fixed: [['B1.BN', 'G1.L+'], ['B1.BU', 'G1.M']], wires: WRONG,
    message: '這個電路已經接好，但接錯了。點瓶子讓它靠近 B1：感測器的 LED 亮了，I0 呢？',
  });
  const { lab, b, di, msg, t } = bench;

  const check = (): void => {
    if (b.detecting && di.channelOn(0)) {
      if (bench.works()) {
        msg.say('修好了：COM 接到 0 V 之後，B1 動作時 I0 對 COM 有約 24 V，輸入點亮起。', 'ok');
        ctx.completeTask('fix-mismatch');
      }
      return;
    }
    // "measure-mismatch": probes across the input (either way round) while the sensor is switched on.
    const m = lab.meter;
    const across = m.mode === 'volts' && m.a !== undefined && m.b !== undefined
      && ((sameNet(lab, m.a, 'DI.I0') && sameNet(lab, m.b, 'DI.COM')) || (sameNet(lab, m.a, 'DI.COM') && sameNet(lab, m.b, 'DI.I0')));
    if (across && m.value !== null) {
      if (!b.outputOn) {
        msg.say('探棒放對位置了。現在感測器沒有動作：點瓶子讓它靠近（LED 亮），再看讀值。');
      } else if (sameNet(lab, 'B1.BK', 'DI.I0') && Math.abs(m.value) < 2) {
        msg.say(`B1 動作中，I0 對 COM 卻只有 ${Math.abs(m.value).toFixed(1)} V：黑線把 I0 接到 +24 V，COM 也是 +24 V，兩端同電位，沒有電流。問題在 COM 的極性。`, 'ok');
        ctx.completeTask('measure-mismatch');
      }
      return;
    }
    if (b.detecting) msg.say(`${bench.whyDark()} 用電表量 I0 對 COM 的電壓確認看看。`, 'warn');
  };
  lab.onSolved = check;
  lab.onMeasure = check;
  lab.update();

  return scene(bench, (taskId) => {
    t.clear();
    if (taskId === 'measure-mismatch') {
      // Back to the wrong circuit, sensor on, then the probes across the input.
      lab.setTool('wire');
      lab.setUserWires(WRONG);
      b.detecting = true;
      lab.update();
      t.later(700, () => { lab.setTool('volts'); lab.measureVolts('DI.I0', 'DI.COM'); });
    } else if (taskId === 'fix-mismatch') {
      b.detecting = false;
      lab.clearMeter();
      msg.say('示範：拆掉 COM 到 L+ 的線，把 COM 改接到 M（0 V）；然後讓瓶子靠近。');
      lab.setUserWires([WRONG[0]]);
      t.later(700, () => { lab.wire('DI.COM', 'G1.M'); });
      t.later(1300, () => { b.detecting = true; lab.update(); });
    }
  });
}
