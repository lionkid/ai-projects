import { el, simTitle, staticScene, svgEl } from '@/ui';

/** Speed curve and power bar of one stop category; the command comes at x = 60. */
interface Category { name: string; how: string; speed: string; powerEnd: number; emergency: boolean }

const CATEGORIES: Category[] = [
  { name: '類別 0', how: '立即切斷動力，機器靠慣性滑行到停止', speed: 'M34,30 H70 C90,62 120,84 178,90 H214', powerEnd: 70, emergency: true },
  { name: '類別 1', how: '先受控減速，停下來之後才切斷動力', speed: 'M34,30 H70 L130,90 H214', powerEnd: 136, emergency: true },
  { name: '類別 2', how: '受控減速到停止，動力一直保持', speed: 'M34,30 H70 L130,90 H214', powerEnd: 214, emergency: false },
];

const box = (): HTMLDivElement => el('div', {
  style: { flex: '1 1 165px', minWidth: '0', padding: '0.6rem 0.7rem', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', background: 'var(--bg-elev)' },
});
const small = (text: string): HTMLElement => el('div', { style: { fontSize: '0.82rem', lineHeight: '1.5', color: 'var(--fg-muted)' } }, text);

function chart(c: Category): SVGSVGElement {
  const svg = svgEl('svg', { viewBox: '0 0 220 136', role: 'img', 'aria-label': `停止${c.name}：${c.how}`, style: 'display:block;width:100%;max-width:320px;margin:0 auto' });
  const text = (x: number, y: number, s: string, fill = 'var(--fg-muted)'): void => {
    const t = svgEl('text', { x, y, style: `font-size:15px;fill:${fill}` });
    t.textContent = s;
    svg.appendChild(t);
  };
  const line = (d: string, style: string): void => { svg.appendChild(svgEl('path', { d, style: `fill:none;${style}` })); };
  line('M34,16 V92 H216', 'stroke:var(--fg-muted);stroke-width:1.2');
  line('M70,18 V128', 'stroke:var(--danger);stroke-width:1.2;stroke-dasharray:4 3');
  text(74, 24, '停止命令', 'var(--danger)');
  text(1, 36, '速度');
  line(c.speed, 'stroke:var(--accent);stroke-width:2.6;stroke-linejoin:round');
  text(1, 119, '動力');
  svg.appendChild(svgEl('rect', { x: 34, y: 106, width: 180, height: 16, rx: 2, style: 'fill:var(--bg-sunken, var(--bg));stroke:var(--border)' }));
  svg.appendChild(svgEl('rect', { x: 34, y: 106, width: c.powerEnd - 34, height: 16, rx: 2, style: 'fill:var(--ok)' }));
  return svg;
}

const ICONS: { name: string; text: string; d: string }[] = [
  { name: '安全門開關', text: '防護門打開，危險動作就停止', d: 'M6,6 H22 V42 H6 Z M26,6 H42 V42 H26 Z M22,20 H30 V28 H22' },
  { name: '光柵', text: '手或身體遮斷光束就停止', d: 'M6,5 H13 V43 H6 Z M35,5 H42 V43 H35 Z M13,12 H35 M13,20 H35 M13,28 H35 M13,36 H35' },
  { name: '雙手操作', text: '兩手同時按住才動作，手不會在危險區', d: 'M4,32 H44 V42 H4 Z M8,32 V26 H18 V32 M30,32 V26 H40 V32 M13,8 V20 M9,16 L13,21 L17,16 M35,8 V20 M31,16 L35,21 L39,16' },
  { name: '變頻器的 STO', text: '讓馬達無法產生扭力，但不是電氣隔離', d: 'M5,6 H27 V42 H5 Z M10,12 H22 V20 H10 Z M27,32 H33 M41,24 A9,9 0 1 1 40.9,24 M36,28 L46,38 M46,28 L36,38' },
  { name: '安全 PLC', text: '用經過認證的程式與 I/O 實現安全功能', d: 'M4,8 H44 V40 H4 Z M16,8 V40 M30,8 V40 M8,16 H12 M8,22 H12 M20,16 H26 M20,22 H26 M34,16 H40 M34,22 H40' },
];

/** Steps 6–7: stop categories side by side, and the other parts a safety function is built from. */
export const stopScene = staticScene((host) => {
  simTitle(host, '停止類別 0、1、2', 'IEC 60204-1');
  host.appendChild(el('div', { class: 'fa-inline', style: { alignItems: 'stretch', gap: '0.6rem', flexWrap: 'wrap', display: 'flex' } },
    CATEGORIES.map((c) => {
      const b = box();
      b.append(
        el('div', { style: { fontWeight: '700' } }, c.name),
        chart(c),
        small(c.how),
        el('span', { class: `fa-pill ${c.emergency ? 'ok' : 'danger'}`, style: { marginTop: '0.35rem', display: 'inline-block' } }, c.emergency ? '急停可以用' : '急停不能用'),
      );
      return b;
    })));
  host.appendChild(small('示意圖：曲線的形狀與時間依機器而異。'));
  simTitle(host, '其他安全元件');
  host.appendChild(el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '0.6rem' } }, ICONS.map((i) => {
    const b = box();
    const svg = svgEl('svg', { viewBox: '0 0 48 48', 'aria-hidden': 'true', style: 'width:44px;height:44px;flex:none' });
    svg.appendChild(svgEl('path', { d: i.d, style: 'fill:none;stroke:var(--accent);stroke-width:2;stroke-linejoin:round;stroke-linecap:round' }));
    b.append(el('div', { style: { display: 'flex', gap: '0.6rem', alignItems: 'center' } }, svg,
      el('div', {}, el('div', { style: { fontWeight: '700', fontSize: '0.9rem' } }, i.name), small(i.text))));
    return b;
  })));
});
