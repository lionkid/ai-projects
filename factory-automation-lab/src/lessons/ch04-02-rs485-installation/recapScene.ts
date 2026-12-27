import { el, simTitle, staticScene } from '@/ui';
import { busDiagram } from './busDiagram';
import { initialInstall, NODE_IDS } from './logic';
import './lesson.css';

const POINTS: [string, string][] = [
  ['一條主幹', '四台設備依序串接，兩端是 GW1 和 VFD1。'],
  ['極性一致', 'PM1 的標示與別台相反，所以它的 A、B 對調接（圖上交叉處）。'],
  ['兩顆終端', '120 Ω 只在兩個端點，中間的開關全部關掉。'],
  ['一處偏壓', '只在主站 GW1，閒置差動電壓約 0.25 V。'],
  ['第三條線', 'GND 把各站的參考電位拉在一起。'],
  ['屏蔽層', '虛線是電纜的屏蔽層，全線接續，只在一點接地。'],
];

/** Step 7: the finished installation with everything the check-list mentions. */
export const recapScene = staticScene((host) => {
  simTitle(host, '一條裝對的 RS-485 匯流排');
  const inst = initialInstall('distance');
  inst.lengthM = 300;
  const box = el('div', { class: 'ch0402-panel' });
  host.appendChild(box);
  busDiagram(box).draw({ inst, shield: true, tone: Object.fromEntries(NODE_IDS.map((id) => [id, 'ok'])) });
  host.appendChild(el('ol', { class: 'ch0402-points' }, POINTS.map(([t, d]) => el('li', {}, el('b', {}, t), `：${d}`))));
});
