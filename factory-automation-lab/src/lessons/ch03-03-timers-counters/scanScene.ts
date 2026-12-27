/**
 * Step 6: what the scan time does to timing. Two real experiments on a controller with an
 * adjustable scan time: how long a TON of 100 ms really takes from input to output, and how many
 * of 20 short sensor pulses a CTU sees.
 */
import { controlPanel, el, simTitle, slider } from '@/ui';
import type { Scene, SceneFactory } from '@/ui';
import { TimingDiagram } from '@/ui/timing';
import { countPulses, tonDelayRange, tonDelayTrial } from './logic';
import { ensureStyle } from './widgets';

const PT_MS = 100;
const PULSES = 20;
const SPAN_MS = 260;

export const scanScene: SceneFactory = (host): Scene => {
  ensureStyle();
  simTitle(host, '掃描週期就是時間的解析度', 'TON 的 PT = T#100ms');
  let scanMs = 10, widthMs = 30;

  const panel = controlPanel(host);
  slider(panel, { label: '掃描週期', min: 1, max: 50, step: 1, value: scanMs, unit: 'ms', onInput: (v) => { scanMs = v; update(); } });
  slider(panel, { label: '感測器脈波寬度', min: 2, max: 60, step: 1, value: widthMs, unit: 'ms', onInput: (v) => { widthMs = v; update(); } });

  const chart = new TimingDiagram(host, {
    range: [0, SPAN_MS / 1000],
    timeUnit: 'ms',
    title: 'TON 的實際延遲',
    lanes: [
      { id: 'in', label: 'IN（實際）', kind: 'digital' },
      { id: 'seen', label: 'PLC 讀到的 IN', kind: 'digital' },
      { id: 'ideal', label: 'Q（理想）', kind: 'digital', color: '--fg-muted' },
      { id: 'q', label: 'Q（實際輸出）', kind: 'digital', color: '--ok' },
    ],
  });
  const results = el('div', { class: 'l33-results' });
  const tonBox = el('div', { class: 'l33-result' });
  const ctuBox = el('div', { class: 'l33-result' });
  results.append(tonBox, ctuBox);
  host.appendChild(results);

  function edge(atMs: number): [number, boolean][] {
    return [[0, false], [atMs / 1000, true], [SPAN_MS / 1000, true]];
  }

  function update(): void {
    const phase = Math.round(scanMs * 0.35 * 10) / 10;
    const trial = tonDelayTrial(scanMs, PT_MS, phase);
    chart.setData('in', edge(trial.inAtMs));
    chart.setData('seen', edge(trial.seenAtMs));
    chart.setData('ideal', edge(trial.inAtMs + PT_MS));
    chart.setData('q', edge(trial.outAtMs));
    // One marker per scan start, as long as they can be told apart.
    const marks: { t: number; color: string }[] = [];
    if (scanMs >= 5) for (let t = 0; t <= SPAN_MS; t += scanMs) marks.push({ t: t / 1000, color: '--border' });
    chart.setMarkers(marks);

    const r = tonDelayRange(scanMs, PT_MS);
    tonBox.replaceChildren(
      'TON：設定 ', el('b', {}, `${PT_MS} ms`), '，從輸入變化到輸出動作實際要 ',
      el('b', {}, `${r.minMs}–${r.maxMs} ms`), `（多出 ${r.minMs - PT_MS}–${r.maxMs - PT_MS} ms）。`,
    );
    tonBox.className = `l33-result ${r.maxMs - PT_MS > 30 ? 'bad' : 'ok'}`;

    const seen = countPulses(scanMs, widthMs, PULSES, phase);
    ctuBox.replaceChildren(
      `CTU：${PULSES} 個寬 ${widthMs} ms 的脈波，PLC 數到 `, el('b', {}, `${seen} 個`),
      seen < PULSES ? `，漏了 ${PULSES - seen} 個：脈波比掃描週期短，有些根本沒被讀到。` : '，一個都沒漏。',
    );
    ctuBox.className = `l33-result ${seen < PULSES ? 'bad' : 'ok'}`;
  }
  update();

  return { destroy() { chart.destroy(); } };
};
