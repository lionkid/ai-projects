import type { LessonContext } from '@/types';
import { button, clear, controlPanel, el, fmt, note, simTitle, slider, svgEl, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { DECIDERS, TOLERANCE_MM, hitsBottle, travelMm, type DeciderId, type RouteLeg } from './logic';

const BELT_W = 440;
const NOZZLE_X = 60;
/** Drawing scale of the belt; bottles beyond the right edge get an arrow instead. */
const PX_PER_MM = 1;
const MAX_MM = 330;

/**
 * Step 7: data may skip levels through an edge gateway, a control decision may not. The learner
 * picks who decides and sees how far the bottle has moved when the answer arrives.
 */
export function beyondScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, '跳層上雲：什麼可以搬，什麼不行？', '邊緣運算');
  const root = el('div', { class: 'l11-beyond' });
  host.appendChild(root);

  const diagram = new NetDiagram(root, { width: 440, height: 214, minScale: 0.72, maxScale: 1.1, ariaLabel: '逐層往上與經由邊緣閘道器直達雲端的兩條路' });
  diagram
    .addZone({ id: 'stairs', label: '金字塔：一層一層往上', x: 4, y: 4, w: 210, h: 206, tone: 'muted' })
    .addZone({ id: 'skip', label: '跳層：只送資料', x: 226, y: 4, w: 210, h: 130, tone: 'accent' })
    .addNode({ id: 'mes1', kind: 'server', label: 'MES1', x: 70, y: 48, size: 30, labelSide: 'right' })
    .addNode({ id: 'scada1', kind: 'pc', label: 'SCADA1', x: 70, y: 112, size: 30, labelSide: 'right' })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', x: 70, y: 176, size: 30, labelSide: 'left' })
    .addNode({ id: 'cloud', kind: 'cloud', label: '雲端平台', x: 300, y: 42, size: 30, labelSide: 'right' })
    .addNode({ id: 'edge1', kind: 'gateway', label: '邊緣閘道器', x: 300, y: 104, size: 30, labelSide: 'right' })
    .addLink({ id: 'scada-mes', a: 'scada1', b: 'mes1' })
    .addLink({ id: 'plc-scada', a: 'plc1', b: 'scada1' })
    .addLink({ id: 'plc-edge', a: 'plc1', b: 'edge1' })
    .addLink({ id: 'edge-cloud', a: 'edge1', b: 'cloud' });

  const actions = el('div', { class: 'l11-bar' });
  root.appendChild(actions);
  button(actions, { label: '送一筆資料上雲', small: true, onClick: () => void sendData() });
  const line = el('span', { class: 'fa-note', role: 'status' }, '資料可以走右邊直接上雲，不影響左邊的控制。');
  actions.appendChild(line);

  root.appendChild(el('b', {}, '如果把「瓶子到了就開閥」交給別人決定？'));
  const cards = el('div', { class: 'l11-paths' });
  root.appendChild(cards);
  const belt = svgEl('svg', { class: 'l11-belt', viewBox: `0 0 ${BELT_W} 92`, role: 'img' });
  root.appendChild(belt);
  const result = el('div', { class: 'l11-result', role: 'status' });
  root.appendChild(result);

  let who: DeciderId = 'plc';
  let speed = 0.3;
  let generation = 0;
  const buttons = new Map<DeciderId, { b: HTMLButtonElement; mm: HTMLElement }>();
  for (const d of DECIDERS) {
    const mm = el('span', {});
    const b = el('button', { class: 'l11-path', type: 'button', onClick: () => void choose(d.id) },
      el('b', {}, d.name), el('span', {}, `約 ${fmt(d.delayMs, 0)} ms`), el('span', {}, d.why), mm);
    buttons.set(d.id, { b, mm });
    cards.appendChild(b);
  }
  slider(controlPanel(root, { compact: true }), {
    label: '輸送帶速度', min: 0.05, max: 1, step: 0.05, value: speed, unit: 'm/s', onInput: (v) => { speed = v; paint(); },
  });
  note(root, `延遲是假設的典型值，SCADA 以最壞情況（剛好錯過一次輪詢）計算；這裡設定瓶口偏離超過 ${TOLERANCE_MM} mm 就會灌到外面。`);

  async function play(legs: readonly RouteLeg[], label: string): Promise<boolean> {
    const mine = ++generation;
    diagram.stop();
    for (const leg of legs) {
      await diagram.animate(leg.link, { from: leg.from, label, durationMs: 600 });
      if (mine !== generation) return false;
    }
    return true;
  }

  async function sendData(): Promise<void> {
    line.textContent = 'PLC1 → 邊緣閘道器 → 雲端：慢一點沒關係，斷線時先存著，恢復後再補送。';
    await play([{ link: 'plc-edge', from: 'plc1' }, { link: 'edge-cloud', from: 'edge1' }], '產量');
  }

  async function choose(id: DeciderId): Promise<void> {
    who = id;
    paint();
    const up = DECIDERS.find((d) => d.id === id)!.up;
    // The question goes up, the answer returns over the same cables from their far ends.
    const down = [...up].reverse().map((leg) => {
      const ends = diagram.linkEnds(leg.link)!;
      return { link: leg.link, from: ends.a === leg.from ? ends.b : ends.a };
    });
    if (await play(up, '瓶子到了')) await play(down, '開閥');
  }

  function paint(): void {
    for (const d of DECIDERS) {
      const h = buttons.get(d.id)!;
      h.b.setAttribute('aria-pressed', d.id === who ? 'true' : 'false');
      h.mm.textContent = `瓶子已走 ${fmt(travelMm(speed, d.delayMs), 0)} mm`;
    }
    const d = DECIDERS.find((x) => x.id === who)!;
    const mm = travelMm(speed, d.delayMs);
    const ok = hitsBottle(speed, d.delayMs);
    drawBelt(mm, ok);
    result.className = `l11-result ${ok ? 'ok' : 'bad'}`;
    // At crawling speed even the cloud is in time, so its other weakness is always mentioned.
    result.textContent = (ok
      ? `由 ${d.name} 決定：開閥時瓶子只走了 ${fmt(mm, 0)} mm，水灌進瓶子裡。`
      : `由 ${d.name} 決定：命令回來時瓶子已走了 ${fmt(mm, 0)} mm，水灌到外面。`)
      + (d.id !== 'cloud' ? '' : ok ? '但延遲稍微變長就會失準，斷網時閥更不會動作。' : '而且斷網時，閥就不會再動作。');
  }

  function drawBelt(mm: number, ok: boolean): void {
    clear(belt);
    belt.setAttribute('aria-label', `開閥時瓶子離充填嘴 ${fmt(mm, 0)} mm`);
    const x = NOZZLE_X + Math.min(mm, MAX_MM) * PX_PER_MM;
    const tone = ok ? 'var(--ok)' : 'var(--danger)';
    const text = (tx: number, ty: number, s: string, anchor = 'start'): SVGElement => {
      const t = svgEl('text', { x: tx, y: ty, 'text-anchor': anchor });
      t.textContent = s;
      return t;
    };
    belt.append(
      svgEl('rect', { x: 4, y: 78, width: BELT_W - 8, height: 7, rx: 3.5, fill: 'var(--border)' }),
      svgEl('path', { d: `M${NOZZLE_X - 7} 4h14v10l-4 6h-6l-4 -6z`, fill: 'var(--fg-muted)' }),
      svgEl('line', { x1: NOZZLE_X, y1: 22, x2: NOZZLE_X, y2: 76, stroke: 'var(--accent)', 'stroke-width': 3, 'stroke-dasharray': '5 4' }),
      // The mouth is ±11 mm wide, so that a jet within the tolerance is also drawn inside the bottle.
      svgEl('path', { d: `M${x - 11} 34h22v8q5 3 5 10v25h-32v-25q0 -7 5 -10z`, fill: 'var(--bg-elev)', 'fill-opacity': 0.7, stroke: tone, 'stroke-width': 2 }),
      text(NOZZLE_X + 14, 15, '充填嘴'),
    );
    if (mm > MAX_MM) belt.append(text(x + 18, 60, '→ 更遠'));
  }

  paint();
  return {
    destroy() {
      generation++;
      diagram.destroy();
    },
  };
}
