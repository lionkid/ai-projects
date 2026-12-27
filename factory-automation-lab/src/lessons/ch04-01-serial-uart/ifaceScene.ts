import type { LessonContext } from '@/types';
import { el, presetChips, simTitle, type Scene } from '@/ui';
import { TimingDiagram, type TimingPoint } from '@/ui/timing';
import { bitTime, charBits, charTime, describeUartChar, parseUartConfig } from '@/sim/serial';
import { CFG_9600_8N1 } from './logic';
import { IDLE_BITS, panel } from './widgets';
import './lesson.css';

interface Iface { name: string; svg: string; facts: string[] }

const box = (x: number, y: number, w: number, h: number, label: string, sub = ''): string =>
  `<rect class="box" x="${x}" y="${y}" width="${w}" height="${h}" rx="5"/><text x="${x + w / 2}" y="${y + (sub ? h / 2 - 3 : h / 2 + 4)}" text-anchor="middle" font-size="11" font-weight="700">${label}</text>`
  + (sub ? `<text class="small" x="${x + w / 2}" y="${y + h / 2 + 11}" text-anchor="middle">${sub}</text>` : '');
const pin = (x: number, y: number, label: string, anchor: 'start' | 'end'): string =>
  `<text class="small" x="${x}" y="${y + 3.5}" text-anchor="${anchor}">${label}</text>`;
/** Two parallel conductors of one twisted pair. */
const pair = (d1: string, d2: string): string => `<path class="pa" d="${d1}"/><path class="pb" d="${d2}"/>`;

const IFACES: Iface[] = [
  {
    name: 'RS-232',
    svg: `${box(8, 14, 92, 96, '設備 A')}${box(260, 14, 92, 96, '設備 B')}
      <path class="pa" d="M100 36 H260"/><path class="pb" d="M100 62 H260"/><path class="pg" d="M100 90 H260"/>
      ${pin(96, 36, 'TX', 'end')}${pin(264, 36, 'RX', 'start')}${pin(96, 62, 'RX', 'end')}${pin(264, 62, 'TX', 'start')}${pin(96, 90, 'GND', 'end')}${pin(264, 90, 'GND', 'start')}
      <path class="arrow" d="M186 32 l8 4 l-8 4 z"/><path class="arrow" d="M174 58 l-8 4 l8 4 z"/>
      <text class="small" x="180" y="26" text-anchor="middle">對 GND 量電壓（單端）</text>`,
    facts: [
      '單端：每條訊號線的電壓都是對 GND 量的，雜訊直接疊在訊號上。',
      '邏輯 1 是負電壓（−3 至 −15 V），邏輯 0 是正電壓（+3 至 +15 V）。',
      '只能兩台設備點對點，線長短（約 15 m 以內）。適合維護埠、接筆電設定設備。',
    ],
  },
  {
    name: 'RS-422',
    svg: `${box(8, 36, 84, 78, '設備 A')}${box(268, 36, 84, 78, '設備 B')}${box(146, 2, 68, 32, '設備 C', '只收')}
      ${pair('M92 52 H268', 'M92 58 H268')}${pair('M92 92 H268', 'M92 98 H268')}
      <path class="pa" d="M172 34 V52"/><path class="pb" d="M188 34 V58"/><circle class="da" cx="172" cy="52" r="2.6"/><circle class="db" cx="188" cy="58" r="2.6"/>
      ${pin(88, 55, 'T±', 'end')}${pin(272, 55, 'R±', 'start')}${pin(88, 95, 'R±', 'end')}${pin(272, 95, 'T±', 'start')}
      <path class="arrow" d="M228 51 l8 4 l-8 4 z"/><path class="arrow" d="M132 91 l-8 4 l8 4 z"/>
      <text class="small" x="180" y="73" text-anchor="middle">第 1 對：只有 A 送</text><text class="small" x="180" y="114" text-anchor="middle">第 2 對：只有 B 送</text>`,
    facts: [
      '差動：每個方向用一對雙絞線，接收端看的是兩條線的電壓差。',
      '一對線上只有一個驅動器，可以接多個接收器（標準為 10 個）。',
      '兩個方向各一對線（4 線），可以同時收送：全雙工。',
    ],
  },
  {
    name: 'RS-485',
    svg: `${pair('M26 30 H334', 'M26 38 H334')}
      <rect class="term" x="16" y="26" width="10" height="16" rx="2"/><rect class="term" x="334" y="26" width="10" height="16" rx="2"/>
      <text class="small" x="21" y="18" text-anchor="middle">120 Ω</text><text class="small" x="339" y="18" text-anchor="middle">120 Ω</text>
      ${[0, 1, 2, 3].map((i) => {
        const x = 30 + i * 80;
        return `${box(x, 68, 60, 36, i === 0 ? '主站' : `從站 ${i}`)}<path class="pa" d="M${x + 24} 68 V30"/><path class="pb" d="M${x + 36} 68 V38"/>`
          + `<circle class="da" cx="${x + 24}" cy="30" r="2.6"/><circle class="db" cx="${x + 36}" cy="38" r="2.6"/>`;
      }).join('')}
      <text class="small" x="180" y="122" text-anchor="middle">同一對線，每台設備輪流送</text>`,
    facts: [
      '差動，而且每台設備都能在輪到自己時驅動同一對線：多點匯流排。',
      '2 線半雙工：同一時間只能有一台在送，所以需要協定決定誰先說話。',
      '標準驅動器可帶 32 個單位負載；低速時總長可到約 1200 m。工廠裡 Modbus RTU 幾乎都走它。',
    ],
  },
];

const FORMATS = ['9600 8N1', '19200 8E1', '115200 8N1', '9600 7E1', '19200 8N2'];
const PARITY_NAME = { N: '無同位元', E: '偶同位', O: '奇同位' } as const;

/**
 * Steps 5 and 6. The same UART character on three electrical interfaces, and (in the recap) a
 * reader for setting strings such as `19200 8E1`.
 */
export function ifaceScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '同一個 UART，三種電氣介面', '實體層');

  // ---- recap only: reading a setting string
  const reader = panel(host, '設定字串怎麼讀');
  const breakdown = el('div', { class: 'ch0401-break' });
  const summary = el('div', { class: 'ch0401-info' });
  const formatChips = presetChips(reader, FORMATS.map((f) => ({ label: f, apply: () => showFormat(f) })), { label: '設定' });
  reader.append(breakdown, summary);

  function showFormat(text: string): void {
    const cfg = parseUartConfig(text);
    if (!cfg) return;
    const cell = (big: string, cap: string): HTMLElement => el('div', {}, el('div', { class: 'big' }, big), el('div', { class: 'cap' }, cap));
    breakdown.replaceChildren(
      cell(String(cfg.baud), '鮑率 bit/s'), cell(String(cfg.dataBits), '資料位元'),
      cell(cfg.parity, PARITY_NAME[cfg.parity]), cell(String(cfg.stopBits), '停止位元'),
    );
    summary.textContent = `加上 1 個起始位元，每個字元共 ${charBits(cfg)} 個位元；一個位元 ${(bitTime(cfg) * 1e6).toFixed(2)} µs，`
      + `一個字元 ${(charTime(cfg) * 1e3).toFixed(3)} ms，每秒最多 ${Math.floor(1 / charTime(cfg))} 個字元。`;
  }

  // ---- interface comparison
  const sketch = el('div', {});
  const facts = el('ul', { class: 'ch0401-facts' });
  const ifaceChips = presetChips(host, IFACES.map((f, i) => ({ label: f.name, apply: () => showIface(i) })), { label: '介面' });
  host.append(sketch, facts);

  host.appendChild(el('div', { class: 'ch0401-heading', style: { marginTop: '0.7rem' } }, "同一個字元 'A'（0x41）在線上的電壓"));
  const diagram = new TimingDiagram(host, {
    lanes: [
      { id: 'uart', label: 'UART', kind: 'digital', height: 30 },
      { id: 'v232', label: 'RS-232', kind: 'analog', step: true, range: [-12, 12], unit: 'V', height: 46, color: '--series-2' },
      { id: 'v485', label: '差動', kind: 'analog', step: true, range: [-4, 4], unit: 'V', height: 46, color: '--series-3' },
    ],
    timeUnit: 'ms', labelWidth: 58, title: '同一個字元在 UART、RS-232 與差動線路上的電壓',
  });
  host.appendChild(el('div', { class: 'fa-note' },
    'RS-232：閒置（邏輯 1）是負電壓。差動（RS-422／RS-485）：畫的是兩條線的電壓差，這裡以閒置（邏輯 1）為正、0 為負（正負號取決於用哪條減哪條）；圖中 ±6 V 與 ±2 V 是典型值。'));

  const cells = describeUartChar(0x41, CFG_9600_8N1);
  const T = bitTime(CFG_9600_8N1);
  const end = cells[cells.length - 1].t1;
  const from = -IDLE_BITS * T;
  const trace = (hi: number | boolean, lo: number | boolean): TimingPoint[] =>
    [[from, hi], ...cells.map((c): TimingPoint => [c.t0, c.level ? hi : lo]), [end, hi], [end + IDLE_BITS * T, hi]];
  diagram.setData('uart', trace(true, false));
  diagram.setData('v232', trace(-6, 6));
  diagram.setData('v485', trace(2, -2));
  diagram.setSpans(cells.map((c) => ({ lane: 'uart', t0: c.t0, t1: c.t1, label: c.kind === 'start' ? '起' : c.kind === 'stop' ? '停' : c.label })));
  diagram.setRange(from, end + IDLE_BITS * T);

  function showIface(i: number): void {
    const f = IFACES[i];
    sketch.replaceChildren(el('div', { html: `<svg class="ch0401-sketch" viewBox="0 0 360 130" role="img" aria-label="${f.name} 接線示意">${f.svg}</svg>` }));
    facts.replaceChildren(...f.facts.map((t) => el('li', {}, t)));
  }

  ifaceChips.activate(2);
  formatChips.activate(1);

  return {
    destroy() { diagram.destroy(); },
    onStep(index) { reader.style.display = index >= 5 ? '' : 'none'; },
  };
}
