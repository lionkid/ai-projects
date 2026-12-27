/**
 * Step 3: why an instruction behind a plain contact runs in every scan, and what an edge contact
 * changes. The learner replaces the contact in front of an ADD instruction (the slot) and proves
 * it by pressing the button five times: the count must be exactly five.
 */
import { createLoop, readout, simTitle, taskChecker } from '@/ui';
import type { Scene, SceneFactory } from '@/ui';
import { LadderView } from '@/ui/ladder';
import { TimingDiagram } from '@/ui/timing';
import { PlcRuntime } from '@/sim/plc';
import type { LadderProgram } from '@/sim/plc';
import { EDGE_TAGS, SCAN_MS, edgeContact, edgeProgram, judgeEdge } from './logic';
import { ensureStyle, messageLine, opsRow, pushButton } from './widgets';

const PRESSES_NEEDED = 5;

export const edgeScene: SceneFactory = (host, ctx): Scene => {
  ensureStyle();
  simTitle(host, '不良品計數：按一下加 1？', `掃描週期 ${SCAN_MS} ms`);

  const plc = new PlcRuntime({ tags: EDGE_TAGS, scanMs: SCAN_MS });
  let program: LadderProgram = edgeProgram('NO');
  plc.load('main', program);

  const ops = opsRow(host);
  const s3 = pushButton(ops, { label: 'S3 不良品', title: '按一下代表發現一個不良品' });
  const s4 = pushButton(ops, { label: 'S4 歸零', color: 'red' });
  const nums = opsRow(host);
  const pressOut = readout(nums, { label: '你按了', unit: '下', minWidth: '1.6em' });
  const countOut = readout(nums, { label: 'RejectCount', minWidth: '2.6em' });
  const holdOut = readout(nums, { label: '上一次按住', unit: 'ms', minWidth: '2.6em' });

  const view = new LadderView(host, {
    program, tags: plc.tags, editable: 'slots', tagChoices: { contacts: ['RejectBtn'] },
    onEdit(p) { load(p, '程式已更新，計數歸零。再按 5 下試試。'); },
  });

  const chart = new TimingDiagram(host, {
    window: 3,
    title: '時序圖',
    lanes: [
      { id: 'btn', label: 'S3', kind: 'digital' },
      { id: 'rung', label: '接點導通', kind: 'digital', color: '--warn' },
      { id: 'cnt', label: 'RejectCount', kind: 'analog', step: true, height: 54 },
    ],
  });
  const msg = messageLine(host, '按一下 S3（按久一點、按短一點都試試），看 RejectCount 加了多少。');

  let presses = 0;
  let btnWas = false, resetWas = false;
  let holdMs = 0, lastHoldMs = 0;
  let script: { atMs: number; run(): void }[] = [];
  let acc = 0;
  let edgeOk = false;                // the present program passes the five-presses scenario

  function zero(): void {
    presses = 0;
    plc.tags.set('RejectCount', 0);
  }

  function load(p: LadderProgram, text: string): void {
    program = p;
    plc.load('main', p);
    edgeOk = judgeEdge(p).ok;
    zero();
    msg.set(text);
  }

  const count = (): number => plc.tags.num('RejectCount');
  const check = taskChecker(ctx, {
    'use-edge': () => !btnWas && presses >= PRESSES_NEEDED && count() === presses && edgeOk,
  });

  function afterScan(btn: boolean, reset: boolean): void {
    if (btn && !btnWas) { presses++; holdMs = 0; }
    if (btn) holdMs += SCAN_MS;
    if (!btn && btnWas) {
      lastHoldMs = holdMs;
      const c = count();
      const mode = edgeContact(program)?.mode ?? 'NO';
      if (c === presses) {
        msg.set(presses >= PRESSES_NEEDED
          ? `按了 ${presses} 下，RejectCount = ${c}。每按一下剛好加 1。`
          : `按了 ${presses} 下，RejectCount = ${c}。繼續按到 ${PRESSES_NEEDED} 下。`, presses >= PRESSES_NEEDED ? 'ok' : 'muted');
      } else if (mode === 'NO') {
        msg.set(`這一下按住 ${lastHoldMs} ms ＝ ${Math.round(lastHoldMs / SCAN_MS)} 次掃描，每次掃描都加 1。現在按了 ${presses} 下，卻數到 ${c}。`, 'warn');
      } else if (mode === 'NC') {
        msg.set('常閉接點在「沒按」的時候導通：不按也一直在加。', 'warn');
      } else msg.set(`按了 ${presses} 下，RejectCount = ${c}：先按 S4 歸零再數一次。`, 'warn');
    }
    if (reset && !resetWas) { presses = 0; msg.set('已歸零。'); }
    btnWas = btn; resetWas = reset;
  }

  const loop = createLoop((dt) => {
    acc += dt * 1000;
    let n = Math.min(60, Math.floor(acc / SCAN_MS));
    acc -= n * SCAN_MS;
    if (acc > SCAN_MS) acc = 0;
    while (n-- > 0) {
      while (script.length && plc.timeMs >= script[0].atMs) script.shift()!.run();
      const btn = s3.pressed, reset = s4.pressed;
      plc.setInput('RejectBtn', btn);
      plc.setInput('ResetBtn', reset);
      plc.scan();
      afterScan(btn, reset);
      chart.push(plc.timeMs / 1000, { btn, rung: plc.lastTrace?.rungs[0] ?? false, cnt: count() });
    }
    view.setTrace(plc.lastTrace);
    pressOut.set(String(presses));
    countOut.set(String(count()));
    holdOut.set(lastHoldMs ? String(lastHoldMs) : '–');
    check();
  });
  loop.start();

  return {
    destroy() {
      loop.stop();
      s3.destroy(); s4.destroy();
      view.destroy();
      chart.destroy();
    },
    solve(taskId) {
      if (taskId !== 'use-edge') return;
      const p = edgeProgram('P');
      view.setProgram(p);
      load(p, '把接點換成上升緣 ┤P├：只有 S3 從 0 變 1 的那一次掃描導通。');
      const t0 = plc.timeMs + 300;
      script = [];
      for (let i = 0; i < PRESSES_NEEDED; i++) {
        script.push({ atMs: t0 + i * 360, run: () => s3.script(true) });
        script.push({ atMs: t0 + i * 360 + 180, run: () => s3.script(false) });
      }
    },
  };
};
