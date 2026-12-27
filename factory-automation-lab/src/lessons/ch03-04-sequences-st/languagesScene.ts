/**
 * Step 6: one start/stop circuit in four IEC 61131-3 languages. The ladder and the ST version are
 * two real programs, each in its own controller fed with the same inputs; the FBD and SFC
 * drawings show the live state of the ladder controller.
 */
import { codeEditor, createLoop, el, led, simTitle, svgEl, tabs } from '@/ui';
import type { Scene, SceneFactory } from '@/ui';
import { LadderView } from '@/ui/ladder';
import { PlcRuntime } from '@/sim/plc';
import { LANG_ST, LANG_TAGS, SCAN_MS, langLadder, langSt } from './logic';
import { ensureStyle, messageLine, opsRow, pushButton, stepChart } from './widgets';

type Lang = 'ld' | 'fbd' | 'st' | 'sfc';

const ABOUT: Record<Lang, string> = {
  ld: 'LD：看得到「電」通到哪裡，適合位元邏輯與聯鎖，維修人員最熟悉。',
  fbd: 'FBD：訊號由左往右流過功能塊，適合類比處理與 PID 這類連續的訊號流。',
  st: 'ST：文字敘述，適合計算、迴圈、陣列與 CASE 狀態機。',
  sfc: 'SFC：步驟與轉移條件直接畫出來，適合有明確先後的流程。',
};

/** Function block diagram of Motor := (Start OR Motor) AND StopPB with live wire colours. */
function fbd(parent: HTMLElement): (s: { start: boolean; stopPb: boolean; motorIn: boolean; motor: boolean }) => void {
  const svg = svgEl('svg', { viewBox: '0 0 380 170', role: 'img', 'aria-label': 'FBD：Start 與 Motor 經 OR，再與 StopPB 經 AND，輸出 Motor' });
  svg.setAttribute('style', 'width:100%;max-width:560px;display:block;margin:0 auto');
  const wire = (d: string): SVGElement => {
    const p = svgEl('path', { d, fill: 'none' });
    svg.appendChild(p);
    return p;
  };
  const text = (x: number, y: number, t: string, anchor = 'start', size = 13): void => {
    const n = svgEl('text', { x, y, 'text-anchor': anchor, 'font-size': size });
    n.setAttribute('style', 'fill:var(--fg);font-family:var(--mono)');
    n.textContent = t;
    svg.appendChild(n);
  };
  const block = (x: number, y: number, label: string): void => {
    const r = svgEl('rect', { x, y, width: 60, height: 70, rx: 3 });
    r.setAttribute('style', 'fill:var(--bg-elev);stroke:var(--fg-muted);stroke-width:1.5');
    svg.appendChild(r);
    text(x + 30, y + 22, label, 'middle', 14);
  };
  const w = {
    start: wire('M62 53 H110'), motorIn: wire('M62 78 H110'), or: wire('M170 65 H225'),
    stopPb: wire('M205 128 H215 V92 H225'), motor: wire('M285 78 H325'),
  };
  block(110, 25, 'OR'); block(225, 40, 'AND');
  text(56, 57, 'Start', 'end'); text(56, 82, 'Motor', 'end'); text(199, 132, 'StopPB', 'end'); text(330, 82, 'Motor');
  parent.appendChild(svg);
  const paint = (p: SVGElement, on: boolean): void => {
    p.setAttribute('style', `stroke:var(${on ? '--ok' : '--fg-muted'});stroke-width:${on ? 3.5 : 1.5}`);
  };
  return (s) => {
    paint(w.start, s.start); paint(w.motorIn, s.motorIn); paint(w.or, s.start || s.motorIn);
    paint(w.stopPb, s.stopPb); paint(w.motor, s.motor);
  };
}

export const languagesScene: SceneFactory = (host): Scene => {
  ensureStyle();
  simTitle(host, '同一個啟動／停止電路，四種寫法', '輸入相同，結果相同');

  const ladder = new PlcRuntime({ tags: LANG_TAGS, scanMs: SCAN_MS });
  const program = langLadder();
  ladder.load('main', program);
  const text = new PlcRuntime({ tags: LANG_TAGS, scanMs: SCAN_MS });
  text.load('main', langSt());

  const ops = opsRow(host);
  const s1 = pushButton(ops, { label: 'S1 啟動', color: 'green' });
  const s2 = pushButton(ops, { label: 'S2 停止', color: 'red', title: '常閉按鈕：沒按時 StopPB 為 TRUE' });
  const lamp = led(ops, { label: 'Motor', color: 'green' });

  const views = tabs<Lang>(host, [
    { id: 'ld', label: 'LD 階梯圖' }, { id: 'fbd', label: 'FBD 功能塊圖' }, { id: 'st', label: 'ST 文字' }, { id: 'sfc', label: 'SFC 流程圖' },
  ], { onChange: (id) => msg.set(ABOUT[id]) });
  const view = new LadderView(views.panels.ld, { program, tags: ladder.tags });
  const paintFbd = fbd(views.panels.fbd);
  const editor = codeEditor(views.panels.st, { value: LANG_ST, rows: LANG_ST.trimEnd().split('\n').length, label: 'ST 版本' });
  editor.readOnly = true;
  const chart = stepChart(views.panels.sfc, [
    { n: 0, name: '停止', action: '', next: 'Start AND StopPB' },
    { n: 1, name: '運轉', action: 'Motor', next: 'NOT StopPB' },
  ]);
  host.appendChild(el('div', { class: 'l34-io' }, 'S2 是常閉按鈕：沒按時 ', el('code', {}, 'StopPB'), ' 為 TRUE，按下或斷線時為 FALSE。'));
  const msg = messageLine(host, ABOUT.ld);

  let acc = 0;
  let motorIn = false;
  const loop = createLoop((dt) => {
    acc = Math.min(acc + dt * 1000, 200);
    for (; acc >= SCAN_MS; acc -= SCAN_MS) {
      motorIn = ladder.getOutput('Motor') === true;
      for (const plc of [ladder, text]) {
        plc.setInput('Start', s1.pressed);
        plc.setInput('StopPB', !s2.pressed);
        plc.scan();
      }
    }
    const motor = ladder.getOutput('Motor') === true;
    lamp.set(motor);
    view.setTrace(ladder.lastTrace);
    paintFbd({ start: s1.pressed, stopPb: !s2.pressed, motorIn, motor });
    editor.highlightLines(text.executedLines('main'));
    chart.set(motor ? 1 : 0, motor ? s2.pressed : s1.pressed && !s2.pressed);
  });
  loop.start();

  return {
    destroy() { loop.stop(); view.destroy(); s1.destroy(); s2.destroy(); },
  };
};
