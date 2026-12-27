/** A shift drawn as a time strip, folded into rows so that short stops stay visible on a phone. */
import type { LineSegment, LineTimeKind, ProductionLine } from '@/sim/production';
import { el, legend, svgEl } from '@/ui';

export const KIND_LABEL: Partial<Record<LineTimeKind, string>> = {
  running: '運轉', breakdown: '故障', changeover: '換線', 'micro-stop': '短暫停機', idle: '計畫休息',
};
const KIND_COLOR: Partial<Record<LineTimeKind, string>> = {
  running: 'var(--ok)', breakdown: 'var(--danger)', changeover: 'var(--series-1)', 'micro-stop': 'var(--warn)', idle: 'var(--border)',
};
const kindOf = (s: LineSegment): LineTimeKind => (s.reason ?? s.state) as LineTimeKind;
export const clock = (s: number): string => {
  const min = Math.floor(s / 60 + 1e-6);
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
};

export function stripLegend(parent: HTMLElement): void {
  legend(parent, (Object.keys(KIND_LABEL) as LineTimeKind[]).map((k) => ({ color: KIND_COLOR[k]!, label: KIND_LABEL[k]! })));
}

export interface StripHandle { el: HTMLElement; draw(line: ProductionLine): void }

const W = 600;
const H = 24;
const AXIS = 13;

export function shiftStrip(parent: HTMLElement, o: { rows: number; label: string; onPick?: (text: string) => void }): StripHandle {
  const box = el('div', { class: 'l64-strip' });
  parent.appendChild(box);
  return {
    el: box,
    draw(line) {
      const span = line.config.shiftLengthS / o.rows;
      const segs = line.fullTimeline;
      box.replaceChildren(...Array.from({ length: o.rows }, (_, r) => {
        const t0 = r * span;
        const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': `${o.label}，${clock(t0)} 到 ${clock(t0 + span)}` });
        // Long blocks first, micro-stops on top with a minimum width.
        for (const s of [...segs].sort((a, b) => Number(a.state === 'micro-stop') - Number(b.state === 'micro-stop'))) {
          const a = Math.max(s.startS, t0);
          const b = Math.min(s.endS, t0 + span);
          if (b <= a) continue;
          const kind = kindOf(s);
          const w = ((b - a) / span) * W;
          const rect = svgEl('rect', { x: ((a - t0) / span) * W, y: 0, height: H, width: kind === 'micro-stop' ? Math.max(o.rows > 1 ? 1.6 : 0.8, w) : w });
          rect.style.fill = KIND_COLOR[kind] ?? 'var(--border)';
          if (o.onPick) {
            const dur = s.endS - s.startS;
            rect.addEventListener('click', () => o.onPick!(`${clock(s.startS)} 起：${KIND_LABEL[kind] ?? kind}，${dur < 90 ? `${dur.toFixed(0)} 秒` : `${(dur / 60).toFixed(1)} 分鐘`}`));
          }
          svg.appendChild(rect);
        }
        const ticks = Array.from({ length: Math.round(span / 3600) + 1 }, (_x, i) => el('span', {}, clock(t0 + i * 3600)));
        return el('div', { class: 'l64-striprow' }, svg, el('div', { class: 'l64-ticks', style: { minHeight: `${AXIS}px` } }, ticks));
      }));
    },
  };
}
