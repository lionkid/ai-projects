/**
 * The batch mixing cell with its ST program: tank, step chart, operator buttons and the editor.
 *   'watch'  steps 1–2  complete program, read-only, executed lines highlighted
 *   'fill-b' step 3     branch 2 and the B valve are missing
 *   'mix'    step 4     complete program, mixing time to be changed
 *   'abort'  step 5     no reaction to Stop yet
 *   'final'  step 7     everything in place, free to experiment
 * Edits are compiled as you type (errors appear beside the line numbers) but only reach the
 * controller with 「下載到 PLC」; a download restarts the cell with an empty tank.
 */
import { button, codeEditor, el, readout, select, simTitle, split, statusPill, taskChecker } from '@/ui';
import type { Scene, SceneFactory } from '@/ui';
import { ProcessScene, drawPipe, drawTag, drawTank, drawValve } from '@/ui/processGraphics';
import {
  BatchCell, SCAN_MS, SRC_COMPLETE, SRC_FILL_B_GAP, SRC_MIX_5S, SRC_NO_STOP, SRC_WITH_STOP, STEPS, compile, judgeAbort,
  judgeMixTime, judgeRatio,
} from './logic';
import type { BatchReport, Verdict } from './logic';
import { ensureStyle, messageLine, opsRow, pushButton, stepChart } from './widgets';

export type BatchVariant = 'watch' | 'fill-b' | 'mix' | 'abort' | 'final';

interface Config {
  title: string;
  src: string;
  editable: boolean;
  stopButton: boolean;
  intro: string;
  task?: string;
}

const CONFIG: Record<BatchVariant, Config> = {
  watch: {
    title: '批次混合槽：一個批次的完整流程', src: SRC_COMPLETE, editable: false, stopButton: false,
    intro: '按「啟動」跑一個批次：看步驟圖、桶槽，以及程式左邊標出的「這次掃描執行到的行」。',
  },
  'fill-b': {
    title: '補上「加 B 料」這一步', src: SRC_FILL_B_GAP, editable: true, stopButton: false, task: 'complete-fill-b',
    intro: '先按「啟動」看看現在的程式會卡在哪裡，再修改程式、下載、重新啟動。',
  },
  mix: {
    title: '改參數：攪拌時間', src: SRC_COMPLETE, editable: true, stopButton: false, task: 'set-mix-time',
    intro: '現在的配方攪拌 10 s。把它改成 5 s，下載後跑一個完整的批次。',
  },
  abort: {
    title: '異常處理：停止', src: SRC_NO_STOP, editable: true, stopButton: true, task: 'add-abort',
    intro: '按「啟動」，加料途中按「停止」：現在的程式完全沒有反應。',
  },
  final: {
    title: '完整的程式：自由實驗', src: SRC_WITH_STOP, editable: true, stopButton: true,
    intro: '這是完整的版本。改改看：門檻、時間、步驟順序，下載後觀察流程怎麼變。',
  },
};

/** Longer than any normal feeding or draining step (6–8 s). */
const STALL_S = 10;

export function batchScene(variant: BatchVariant): SceneFactory {
  return (host, ctx): Scene => {
    ensureStyle();
    const cfg = CONFIG[variant];
    simTitle(host, cfg.title, `掃描週期 ${SCAN_MS} ms`);

    let downloaded = cfg.src;
    let version = 1;
    let cell = new BatchCell(compile(cfg.src).program!);
    let acc = 0;
    let angle = 0, flow = 0;
    let draining = false;                         // manual draining in progress
    let reportsSeen = 0;
    let taskOk = false;
    let abortVerdict: Verdict | null = null;      // headless check of the downloaded program (lazy)
    let stopWas = false;
    let stopProbe: { wasFeeding: boolean; ticks: number } | null = null;
    let script: { at: number; run(): void }[] = [];
    let turbo: (() => boolean) | null = null;     // 「看解答」 fast-forward until this holds

    // ---- tank and step chart
    const [left, right] = split(host);
    const scene = new ProcessScene(left, {
      height: 225,
      margin: 0.02,
      world: { xmin: 0, xmax: 100, ymin: -6, ymax: 74 },
      maxDt: 0.05,
      onFrame(dt) {
        acc += dt * 1000;
        let n = Math.min(400, Math.floor(acc / SCAN_MS));
        acc -= n * SCAN_MS;
        if (acc > SCAN_MS) acc = 0;
        while (n-- > 0) tick();
        if (cell.out('Agitator')) angle += dt * 7;
        if (cell.out('ValveA') || cell.out('ValveB') || cell.tank.inputs.drain) flow += dt * 2;
        refresh();
        check();
      },
      draw(cv) {
        const a = cell.out('ValveA'), b = cell.out('ValveB'), d = cell.tank.inputs.drain && !cell.tank.empty;
        drawPipe(cv, [[6, 64], [38, 64], [38, 54]], { flowing: a, phase: flow });
        drawPipe(cv, [[94, 64], [62, 64], [62, 54]], { flowing: b, phase: flow, color: '--series-3' });
        drawPipe(cv, [[50, 14], [50, 5], [90, 5]], { flowing: d, phase: flow });
        drawTank(cv, {
          x: 30, y: 14, w: 40, h: 40, level: cell.tank.fill, label: '混合槽', labelPos: 'bottom',
          agitator: { on: cell.out('Agitator'), angle }, alarm: cell.tank.overflow,
        });
        drawValve(cv, { x: 20, y: 64, open: a, label: 'A 料' });
        drawValve(cv, { x: 80, y: 64, open: b, label: 'B 料' });
        drawValve(cv, { x: 70, y: 5, open: cell.tank.inputs.drain, label: '排料' });
        drawTag(cv, { x: 86, y: 36, label: 'Level', text: `${cell.level.toFixed(1)} %`, tone: cell.tank.overflow ? 'danger' : 'neutral' });
      },
    });
    const chart = stepChart(right, STEPS);

    // ---- operator panel
    const ops = opsRow(host);
    const startBtn = pushButton(ops, { label: '啟動', color: 'green', title: 'Start：按一下開始一個批次' });
    const stopBtn = cfg.stopButton ? pushButton(ops, { label: '停止', color: 'red', title: 'Stop：要求停止' }) : null;
    const drainBtn = button(ops, {
      label: '手動排空', small: true, title: '步驟 0 時把槽裡剩下的料排掉',
      onClick: () => {
        if (cell.step !== 0) { msg.set('流程進行中不能手動排空。', 'warn'); return; }
        if (cell.tank.empty) { msg.set('槽已經是空的。'); return; }
        draining = true;
        msg.set('手動排空中……這一槽不列入批次紀錄。');
      },
    });
    const speedSel = select<'1' | '4'>(ops, {
      options: [{ value: '1', label: '速度 1×' }, { value: '4', label: '速度 4×' }],
      value: '1',
      onChange: (v) => { if (!turbo) scene.speed = Number(v); },
    });
    const stepOut = readout(ops, { label: 'Step', minWidth: '5.5em' });
    const mixOut = readout(ops, { label: 'tMix.ET', unit: 's', minWidth: '2.6em' });

    const msg = messageLine(host, cfg.intro);

    // ---- program
    host.appendChild(el('div', { class: 'l34-io' },
      '輸入 ', el('code', {}, 'Start'), ' ', el('code', {}, 'Stop'), ' ', el('code', {}, 'Level'), '（REAL，%）　輸出 ',
      el('code', {}, 'ValveA'), ' ', el('code', {}, 'ValveB'), ' ', el('code', {}, 'Agitator'), ' ', el('code', {}, 'DrainValve'),
      '　內部 ', el('code', {}, 'Step'), '（INT）'));
    const editor = codeEditor(host, {
      value: cfg.src,
      rows: Math.min(26, cfg.src.split('\n').length),
      label: 'Structured Text 程式',
      onChange: () => lint(),
    });
    editor.readOnly = !cfg.editable;
    const dl = opsRow(host);
    if (cfg.editable) button(dl, { label: '⬇ 下載到 PLC', variant: 'primary', small: true, onClick: () => download() });
    const state = statusPill(dl, { text: 'PLC 執行中：第 1 版', tone: 'ok' });
    if (cfg.editable) {
      button(dl, { label: '還原範本', variant: 'ghost', small: true, onClick: () => { editor.set(cfg.src); lint(); } });
    }

    /** Compile what is in the editor and show the result; the controller keeps its program. */
    function lint(): boolean {
      const c = compile(editor.value);
      editor.setErrors(c.errors);
      if (!c.ok) state.set(`有 ${c.errors.length} 個錯誤：PLC 仍在執行第 ${version} 版`, 'danger');
      else if (editor.value !== downloaded) state.set('已修改，尚未下載', 'warn');
      else state.set(`PLC 執行中：第 ${version} 版`, 'ok');
      return c.ok;
    }

    function download(): void {
      const c = compile(editor.value);
      editor.setErrors(c.errors);
      if (!c.ok || !c.program) {
        state.set(`有 ${c.errors.length} 個錯誤：PLC 仍在執行第 ${version} 版`, 'danger');
        msg.set(`第 ${c.errors[0].line} 行：${c.errors[0].message}`, 'danger');
        return;
      }
      // A download also ends a demonstration that is still running.
      script = [];
      startBtn.script(false);
      stopBtn?.script(false);
      if (turbo) { turbo = null; scene.speed = Number(speedSel.value); }
      downloaded = editor.value;
      version++;
      cell = new BatchCell(c.program);
      acc = 0; draining = false; reportsSeen = 0; abortVerdict = null; stopProbe = null; stopWas = false;
      state.set(`PLC 執行中：第 ${version} 版`, 'ok');
      msg.set(`第 ${version} 版已下載：設備回到空槽、步驟 0。按「啟動」。${c.warnings.length ? `（提醒：${c.warnings[0]}）` : ''}`);
    }

    function tick(): void {
      while (script.length && cell.time >= script[0].at) script.shift()!.run();
      const stop = stopBtn?.pressed ?? false;
      cell.inputs.start = startBtn.pressed;
      cell.inputs.stop = stop;
      cell.inputs.manualDrain = draining;
      if (stop && !stopWas) stopProbe = { wasFeeding: cell.out('ValveA') || cell.out('ValveB'), ticks: 0 };
      stopWas = stop;
      const stepBefore = cell.step;
      cell.tick();
      if (stepBefore === 0 && cell.step !== 0 && !turbo) msg.set('批次進行中：看步驟圖走到哪一步，它在等什麼條件。');
      if (draining && cell.tank.empty) { draining = false; msg.set('槽已排空。'); }
      if (stopProbe && ++stopProbe.ticks >= 3) { judgeStop(stopProbe.wasFeeding); stopProbe = null; }
      if (cell.reports.length > reportsSeen) { reportsSeen = cell.reports.length; onReport(cell.reports[reportsSeen - 1]); }
      if (turbo?.()) { turbo = null; scene.speed = Number(speedSel.value); }
    }

    /** Three scans after Stop was pressed: did the program react? */
    function judgeStop(wasFeeding: boolean): void {
      if (cell.step !== 0 || !cell.allOff) {
        msg.set(`按了停止，程式沒有反應：Step 還是 ${cell.step}，輸出照舊。`, 'warn');
        return;
      }
      if (variant !== 'abort') { msg.set('停止：所有輸出關閉，回到步驟 0。槽裡剩下的料用「手動排空」處理。'); return; }
      abortVerdict ??= judgeAbort(downloaded);
      if (!abortVerdict.ok) msg.set(`這次停下來了，但還不完整。${abortVerdict.reason}`, 'warn');
      else if (!wasFeeding) msg.set('停止有效。任務要在加料途中（A 閥或 B 閥開著時）按停止，再試一次。', 'warn');
      else { taskOk = true; msg.set('加料途中按停止：所有輸出立刻關閉，回到步驟 0，放開後也不會自己重新啟動。完成。', 'ok'); }
    }

    function onReport(r: BatchReport): void {
      const text = `第 ${r.index} 批：A ${r.litresA.toFixed(0)} L、B ${r.litresB.toFixed(0)} L，攪拌 ${r.mixedS.toFixed(1)} s。`;
      if (!r.clean) { msg.set(`${text}（中途停止或手動排空，不列入紀錄）`); return; }
      const v = variant === 'mix' ? judgeMixTime(r) : judgeRatio(r);
      if (v.ok) {
        if (variant === 'fill-b' || variant === 'mix') taskOk = true;
        msg.set(`${text}${variant === 'mix' ? '攪拌時間符合新配方。' : 'A：B = 1：1，符合配方。'}`, 'ok');
      } else msg.set(`${text}${v.reason}`, 'warn');
    }

    /** Does the condition that ends the present step (as designed) hold right now? */
    function ready(step: number): boolean {
      switch (step) {
        case 0: return cell.inputs.start;
        case 1: return cell.level >= 40;
        case 2: return cell.level >= 80;
        case 4: return cell.level <= 1;
        default: return false;
      }
    }

    function refresh(): void {
      const s = cell.step;
      const known = STEPS.find((x) => x.n === s);
      chart.set(known ? s : null, ready(s));
      stepOut.set(known ? `${s} ${known.name}` : String(s));
      mixOut.set(cell.mixElapsedS.toFixed(1));
      editor.highlightLines(editor.value === downloaded ? cell.plc.executedLines('main') : null);
      drainBtn.disabled = cell.step !== 0 || cell.tank.empty || draining;
      if (cell.plc.fault) msg.set('PLC 故障停機：檢查程式後重新下載。', 'danger');
      else if (cell.tank.overflow) {
        msg.set(`桶槽溢流！步驟 ${s} 一直沒有結束，進料閥還開著。${cfg.editable ? '修改程式後重新下載。' : ''}`, 'danger');
      } else if (s !== 0 && s !== 3 && cell.stepAge > STALL_S) {
        msg.set(`步驟 ${s}${known ? `（${known.name}）` : ''}已經停留 ${cell.stepAge.toFixed(0)} s：Level = ${cell.level.toFixed(1)} %。它的轉移條件會成立嗎？該開的閥有沒有開？`, 'warn');
      } else if (!known) msg.set(`Step = ${s}：CASE 裡沒有這一步，流程停住了。`, 'warn');
    }

    const check = taskChecker(ctx, cfg.task ? { [cfg.task]: () => taskOk } : {});

    /** Put a solution into the editor, download it and start a batch. */
    function demo(src: string, text: string): void {
      editor.set(src);
      download();
      msg.set(text);
      script = [
        { at: cell.time + 0.2, run: () => startBtn.script(true) },
        { at: cell.time + 0.5, run: () => startBtn.script(false) },
      ];
    }

    return {
      destroy() {
        scene.destroy();
        startBtn.destroy();
        stopBtn?.destroy();
      },
      solve(taskId) {
        if (taskId !== cfg.task) return;
        if (taskId === 'complete-fill-b') {
          demo(SRC_COMPLETE, '步驟 2 補上轉移條件 Level >= 80.0，並讓 B 閥在 Step = 2 時打開。');
          scene.speed = 20;
          turbo = () => cell.reports.length > 0;
        } else if (taskId === 'set-mix-time') {
          demo(SRC_MIX_5S, '把 tMix 的 PT 從 T#10s 改成 T#5s，其他都不用動。');
          scene.speed = 20;
          turbo = () => cell.reports.length > 0;
        } else if (taskId === 'add-abort') {
          demo(SRC_WITH_STOP, 'CASE 之後加上 IF Stop THEN Step := 0; END_IF;，然後在加 A 料途中按停止。');
          scene.speed = 4;
          turbo = () => taskOk;
          script.push(
            { at: cell.time + 2.6, run: () => stopBtn?.script(true) },
            { at: cell.time + 3.0, run: () => stopBtn?.script(false) },
          );
        }
      },
    };
  };
}
