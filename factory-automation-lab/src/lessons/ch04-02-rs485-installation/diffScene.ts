import type { LessonContext } from '@/types';
import { clear, controlPanel, el, legend, note, Plot2D, simTitle, slider, type Scene } from '@/ui';
import { DEMO_BITS, IDLE_MIN_V, noiseDemo, SINGLE_THRESHOLD_V } from './logic';
import './lesson.css';

/** Step 1: the same bits and the same noise on a single-ended line and on a differential pair. */
export function diffScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, '同樣的雜訊，兩種傳法');
  const panel = controlPanel(host);
  slider(panel, { label: '雜訊振幅', min: 0, max: 6, step: 0.1, value: 2, unit: 'V', onInput: draw });

  const xRange: [number, number] = [0, DEMO_BITS.length];
  const block = (title: string): { box: HTMLElement; bits: HTMLElement } => {
    const bits = el('div', { class: 'ch0402-bits' });
    const box = el('div', { class: 'ch0402-panel' }, el('div', { class: 'ch0402-heading' }, title));
    host.appendChild(box);
    return { box, bits };
  };

  const s = block('單端：一條訊號線對 GND（虛線是門檻 2.5 V）');
  const single = new Plot2D(s.box, { series: [{ name: '訊號', color: '--danger' }], xRange, yRange: [-7, 12], height: 120, legend: false });
  single.setMarkers([{ y: SINGLE_THRESHOLD_V, color: '--fg-muted', dash: [4, 3] }]);
  s.box.appendChild(s.bits);

  const d = block('差動：兩條線一起受到雜訊');
  const pair = new Plot2D(d.box, { series: [{ name: 'A', color: '--wire-data' }, { name: 'B', color: '--wire-mid' }], xRange, yRange: [-7, 12], height: 120, legend: false });
  legend(d.box, [{ color: 'var(--wire-data)', label: 'A 線' }, { color: 'var(--wire-mid)', label: 'B 線' }, { color: 'var(--ok)', label: '接收器看到的 B − A' }]);
  const diff = new Plot2D(d.box, { series: [{ name: 'B − A', color: '--ok' }], xRange, yRange: [-3, 3], height: 100, legend: false });
  diff.setMarkers([IDLE_MIN_V, -IDLE_MIN_V].map((y) => ({ y, color: '--fg-muted', dash: [4, 3] })));
  d.box.appendChild(d.bits);
  note(host, '橫軸是時間（單位：位元），縱軸是電壓（V）。最下面一張圖的兩條虛線是接收器門檻 ±200 mV。示意用的電壓：單端 0／5 V，差動 ±2 V。');

  function showBits(row: HTMLElement, got: readonly (number | null)[]): void {
    clear(row);
    const wrong = got.filter((b, i) => b !== DEMO_BITS[i]).length;
    row.append(
      el('span', { class: 'cap' }, '收到'),
      ...got.map((b, i) => el('span', { class: `bit${b === DEMO_BITS[i] ? '' : ' bad'}` }, b === null ? '?' : String(b))),
      el('span', { class: `fa-pill ${wrong ? 'danger' : 'ok'}` }, wrong ? `錯 ${wrong} 個` : '全對'),
    );
  }

  function draw(noiseV: number): void {
    const r = noiseDemo(noiseV);
    single.setXY(0, r.t, r.single);
    pair.setXY(0, r.t, r.a);
    pair.setXY(1, r.t, r.b);
    diff.setXY(0, r.t, r.diff);
    showBits(s.bits, r.singleBits);
    showBits(d.bits, r.diffBits);
  }
  draw(2);

  return { destroy() { single.destroy(); pair.destroy(); diff.destroy(); } };
}
