/** Drawing of the RS-485 trunk with its four devices; redrawn from the installation. */
import { clear, svgEl } from '@/ui';
import { NODE_IDS, NODE_INFO, type Install, type NodeId } from './logic';

export type NodeTone = 'ok' | 'bad' | 'idle';

export interface BusDrawing {
  inst: Install;
  tone?: Partial<Record<NodeId, NodeTone>>;
  /** Also draw the cable shield, grounded at one place. */
  shield?: boolean;
}

const Y = { B: 56, A: 74, GND: 92 } as const;
const BOX_TOP = 120;
const center = (i: number): number => 50 + i * 100;

/** A 400-unit wide drawing; device i is centred in the i-th quarter, so HTML columns line up below. */
export function busDiagram(parent: HTMLElement): { draw(d: BusDrawing): void } {
  const svg = svgEl('svg', { class: 'ch0402-bus', viewBox: '0 0 400 168', role: 'img', 'aria-label': '匯流排示意圖' });
  parent.appendChild(svg);

  const line = (cls: string, d: string): void => { svg.appendChild(svgEl('path', { class: cls, d })); };
  const text = (cls: string, x: number, y: number, s: string, anchor = 'middle'): void => {
    const t = svgEl('text', { class: cls, x, y, 'text-anchor': anchor });
    t.textContent = s;
    svg.appendChild(t);
  };
  const dot = (cls: string, x: number, y: number): void => { svg.appendChild(svgEl('circle', { class: cls, cx: x, cy: y, r: 2.4 })); };

  return {
    draw({ inst, tone = {}, shield }) {
      clear(svg);
      // length dimension
      line('dim', 'M50,7 V17 M350,7 V17 M50,12 H160 M240,12 H350');
      text('small', 200, 15.5, `主幹 ${inst.lengthM} m`);
      if (shield) {
        svg.appendChild(svgEl('rect', { class: 'shield', x: 34, y: 44, width: 332, height: 58, rx: 9 }));
        line('earth', 'M100,102 V126 M92,126 H108 M95,130 H105 M98,134 H102');
      }
      line('pb', `M16,${Y.B} H384`);
      line('pa', `M16,${Y.A} H384`);
      line('pg', `M30,${Y.GND} H370`);
      text('net', 3, Y.B + 3.5, 'B', 'start');
      text('net', 3, Y.A + 3.5, 'A', 'start');

      NODE_IDS.forEach((id, i) => {
        const c = center(i);
        const xa = c - 22;
        const xb = c;
        const xg = c + 22;
        const swapped = inst.swapped[id];
        dot('da', xa, Y.A); dot('db', xb, Y.B); dot('dg', xg, Y.GND);
        line('pa', `M${xa},${Y.A} V101 L${swapped ? xb : xa},115 V${BOX_TOP}`);
        line('pb', `M${xb},${Y.B} V101 L${swapped ? xa : xb},115 V${BOX_TOP}`);
        line('pg', `M${xg},${Y.GND} V${BOX_TOP}`);
        svg.appendChild(svgEl('rect', { class: `box ${tone[id] ?? 'idle'}`, x: c - 40, y: BOX_TOP, width: 80, height: 46, rx: 6 }));
        text('pin', xa, BOX_TOP + 11, 'A'); text('pin', xb, BOX_TOP + 11, 'B'); text('pin', xg, BOX_TOP + 11, 'GND');
        text('name', c, BOX_TOP + 25, id);
        text('small', c, BOX_TOP + 38, NODE_INFO[id].name);
        if (inst.termination[id]) {
          const x = i === 0 ? 16 : i === 3 ? 384 : c + 36;
          line('lead', `M${x},${Y.B} V${Y.A}`);
          svg.appendChild(svgEl('rect', { class: 'res', x: x - 4.5, y: Y.B + 3, width: 9, height: 12, rx: 1.5 }));
          text('small', i === 0 ? 2 : i === 3 ? 398 : x, 39, '120 Ω', i === 0 ? 'start' : i === 3 ? 'end' : 'middle');
        }
        if (inst.bias[id]) {
          line('lead', `M${c - 11},36 V${Y.A} M${c + 11},36 V${Y.B}`);
          dot('da', c - 11, Y.A); dot('db', c + 11, Y.B);
          svg.appendChild(svgEl('rect', { class: 'bias', x: c - 20, y: 22, width: 40, height: 14, rx: 3 }));
          text('small', c, 32.5, '偏壓');
        }
      });
    },
  };
}
