import type { LessonContext } from '@/types';
import { button, clear, controlPanel, el, row, simTitle, taskChecker, type Scene } from '@/ui';
import { WiringBench, type TerminalSide, type WireTone } from '@/ui/wiring';
import { checkDaisyChain, lineEnds, NETS, NODE_IDS, NODE_INFO, wireNet, type Net, type NodeId } from './logic';
import './lesson.css';

const TONE: Record<Net, WireTone> = { A: 'data', B: 'mid', GND: '0v' };
const W = 440;
const DEV_W = 128;
/** Two by two, all terminals towards the middle, so the drawing stays readable on a phone. */
const PLACE: Record<NodeId, { x: number; y: number; side: TerminalSide }> = {
  GW1: { x: 8, y: 8, side: 'right' },
  TC1: { x: W - DEV_W - 8, y: 8, side: 'left' },
  PM1: { x: W - DEV_W - 8, y: 156, side: 'left' },
  VFD1: { x: 8, y: 156, side: 'right' },
};

/** Step 2: wire the gateway and three slaves as one daisy chain. */
export function wireScene(host: HTMLElement, ctx: LessonContext): Scene {
  let timers: number[] = [];
  const clearTimers = (): void => { timers.forEach((t) => window.clearTimeout(t)); timers = []; };

  simTitle(host, '把四台設備接成一條匯流排');
  const bench = new WiringBench(host, { width: W, height: 292, minWidth: 330, label: 'RS-485 接線台', onChange: () => { clearTimers(); update(); } });
  for (const id of NODE_IDS) {
    const p = PLACE[id];
    bench.addDevice({
      id, title: `${id} ${NODE_INFO[id].name}`, subtitle: NODE_INFO[id].role, x: p.x, y: p.y, w: DEV_W, h: 126,
      terminals: NETS.map((n, i) => ({ id: n, x: p.side === 'right' ? DEV_W : 0, y: 48 + i * 30, side: p.side })),
    });
  }
  const tools = row(controlPanel(host));
  button(tools, { label: '全部拆掉', small: true, onClick: () => { clearTimers(); bench.clearWires(); update(); } });
  const list = el('ul', { class: 'ch0402-checks' });
  const message = el('div', { class: 'ch0402-feedback' });
  host.append(list, message);

  const report = (): ReturnType<typeof checkDaisyChain> => checkDaisyChain(bench.wires);
  const check = taskChecker(ctx, { 'wire-daisy-chain': () => report().ok });

  function update(): void {
    for (const w of bench.wires) {
      const net = wireNet(w);
      bench.setWireStyle(w.id, { tone: net ? TONE[net] : 'hot', broken: false, label: net ? '' : '接錯' });
    }
    const r = report();
    clear(list);
    for (const n of NETS) {
      const s = r.nets[n];
      const state = s.ok ? 'ok' : s.wires ? 'warn' : 'muted';
      list.appendChild(el('li', {}, el('span', { class: `fa-pill ${state}` }, n), s.ok ? '四台串成一條線' : s.problem ?? '還沒接線'));
    }
    let tone = '';
    let text = '先點一個端子，再點另一個端子，就會接上一條線。一個端子可以接兩條：一條進、一條出。';
    if (r.mixed.length) {
      tone = 'danger';
      text = `有 ${r.mixed.length} 條線接到不同名稱的端子（${r.mixed.map((w) => `${w.a} — ${w.b}`).join('、')}）。同名的才能相接。`;
    } else if (r.ok) {
      tone = 'ok';
      text = `完成：A、B、GND 走同一條路徑，沒有分岔。這條線的兩個端點是 ${lineEnds(r.nets.A.links).join(' 和 ')}，後面加終端電阻就看它們。`;
    } else if (r.nets.A.ok && r.nets.B.ok && r.nets.GND.ok && !r.samePath) {
      tone = 'warn';
      text = 'A、B、GND 經過設備的順序不一樣。它們是同一條電纜裡的三條芯線，應該走同一條路徑。';
    } else if (bench.wires.length) {
      tone = 'warn';
      text = '還沒完成，看上面三條線各自缺什麼。點導線可以把它移除。';
    }
    message.className = `ch0402-feedback ${tone}`;
    message.textContent = text;
    check();
  }
  update();

  return {
    destroy() { clearTimers(); bench.destroy(); },
    solve(taskId) {
      if (taskId !== 'wire-daisy-chain') return;
      clearTimers();
      bench.clearWires();
      update();
      let i = 0;
      for (const n of NETS) {
        for (let k = 1; k < NODE_IDS.length; k++) {
          timers.push(window.setTimeout(() => { bench.addWire(`${NODE_IDS[k - 1]}.${n}`, `${NODE_IDS[k]}.${n}`); update(); }, 120 * ++i));
        }
      }
    },
  };
}
