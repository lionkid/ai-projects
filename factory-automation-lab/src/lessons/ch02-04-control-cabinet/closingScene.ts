import type { LessonContext } from '@/types';
import { clear, el, simTitle, type Scene } from '@/ui';
import { sceneBox, stage } from './parts';

/** Insulation colours are content here (they are what the learner sees in a real cabinet), not theme colours. */
const COLORS: { color: string; stripe?: string; name: string; use: string }[] = [
  { color: '#20242b', name: '黑', use: '動力電路（AC、DC）' },
  { color: '#d42a2a', name: '紅', use: 'AC 控制電路' },
  { color: '#1d4fc4', name: '藍', use: 'DC 控制電路（24 V）' },
  { color: '#2f9e44', stripe: '#f5d90a', name: '黃綠', use: 'PE 保護接地，專用' },
  { color: '#8cc8f0', name: '淺藍', use: '中性線 N' },
  { color: '#f08c1a', name: '橘', use: '主開關切斷後仍帶電的電路（外部電源聯鎖）' },
];

const STAGES: { title: string; power: string; items: string[] }[] = [
  { title: '目視檢查', power: '斷電', items: ['改線的盤：先上鎖掛牌、驗電，確認真的沒電', '對照圖面：線號、極性、保險絲規格', '端子鎖緊，沒有外露的銅絲與遺留的工具', '所有斷路器都在 OFF'] },
  { title: '量測', power: '斷電', items: ['PE 連續性：每個金屬外殼到接地銅排都導通', '動力迴路絕緣電阻；測試前先隔離電子設備', '24 V 的 + 與 0 V 之間沒有短路'] },
  { title: '空載上電', power: '只送電源', items: ['分路全部切開，只送 G1', '量 L+ 與 M：約 24 V，極性正確'] },
  { title: '逐路送電', power: '一次一路', items: ['每合上一路就看 G1 電壓與該路電流', '哪一路跳脫，問題就在那一路', '最後才送動力側'] },
];

/** Steps 6–7: reference boards to look at while reading (no tasks). */
export function closingScene(host: HTMLElement, _ctx: LessonContext): Scene {
  const box = sceneBox(host, 600);

  function colorBoard(): void {
    simTitle(box, '線色與線號', 'IEC 60204-1 建議');
    const s = stage(box, 440, 318, '控制盤配線顏色對照圖');
    COLORS.forEach((c, i) => {
      const y = 24 + i * 38;
      s.wire(`M12 ${y}H108`, 'var(--fg-muted)', 13);
      s.wire(`M12 ${y}H108`, c.color, 11);
      if (c.stripe) s.wire(`M12 ${y}H108`, c.stripe, 11, 'stroke-dasharray:9 9;stroke-linecap:butt');
      s.text(124, y + 5, c.name, { size: 14, bold: true, anchor: 'start' });
      s.text(164, y + 5, c.use, { size: 13, anchor: 'start' });
    });
    // One wire with the same number at both ends.
    const y = 278;
    s.box(12, y - 22, 66, 44);
    s.text(45, y + 5, 'PLC1 I0', { size: 12, bold: true });
    s.box(362, y - 22, 66, 44);
    s.text(395, y + 5, 'X1-05', { size: 12, bold: true });
    s.wire(`M78 ${y}H362`, COLORS[2].color, 5);
    for (const x of [92, 304]) {
      s.box(x, y - 10, 44, 20, 'fill:var(--bg-elev);stroke:var(--fg-muted)');
      s.text(x + 22, y + 5, '2105', { size: 13, bold: true });
    }
    s.text(220, y - 14, '同一條線，兩端同號', { size: 12, color: 'var(--fg-muted)' });
  }

  function powerUpBoard(): void {
    simTitle(box, '上電前後的順序', '由上而下');
    STAGES.forEach((st, i) => {
      const live = i >= 2;
      box.appendChild(el('section', { style: { display: 'grid', gridTemplateColumns: '2.2rem 1fr', gap: '0.7rem', padding: '0.6rem 0.8rem', border: '1px solid var(--border)', borderRadius: '8px', background: 'var(--bg-elev)' } },
        el('div', { style: { width: '2rem', height: '2rem', borderRadius: '50%', display: 'grid', placeItems: 'center', fontWeight: '700', background: 'var(--accent)', color: 'var(--accent-fg)' } }, String(i + 1)),
        el('div', {},
          el('div', { style: { display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' } },
            el('strong', {}, st.title),
            el('span', { style: { fontSize: '0.78rem', padding: '0 0.5rem', borderRadius: '99px', background: live ? 'var(--warn-soft)' : 'var(--ok-soft)', color: live ? 'var(--warn)' : 'var(--ok)' } }, st.power)),
          el('ul', { style: { margin: '0.25rem 0 0', paddingLeft: '1.1rem', fontSize: '0.88rem', lineHeight: '1.6' } }, ...st.items.map((t) => el('li', {}, t))))));
    });
  }

  return {
    destroy() { /* static drawings only */ },
    onStep(i) {
      clear(box);
      if (i >= 6) powerUpBoard(); else colorBoard();
    },
  };
}
