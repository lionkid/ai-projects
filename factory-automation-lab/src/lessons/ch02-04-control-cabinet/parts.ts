/** Lesson-local building blocks shared by the scenes of ch02-04. */
import { el, svgEl } from '@/ui';

/** Everything of a scene goes into one column that does not grow past a comfortable width. */
export function sceneBox(host: HTMLElement, maxWidth = 620): HTMLDivElement {
  const box = el('div', { class: 'fa-stack', style: { maxWidth: `${maxWidth}px`, margin: '0 auto' } });
  host.appendChild(box);
  return box;
}

export type MessageTone = 'plain' | 'ok' | 'warn';

/** A framed status line for 1–3 sentences about what just happened. */
export function messageLine(parent: HTMLElement, text: string): (text: string, tone?: MessageTone) => void {
  const p = el('div', { role: 'status', 'aria-live': 'polite' });
  parent.appendChild(p);
  const set = (t: string, tone: MessageTone = 'plain'): void => {
    const color = tone === 'ok' ? 'var(--ok)' : tone === 'warn' ? 'var(--warn)' : 'var(--accent)';
    const bg = tone === 'ok' ? 'var(--ok-soft)' : tone === 'warn' ? 'var(--warn-soft)' : 'var(--bg-sunken)';
    p.setAttribute('style', `font-size:0.88rem;line-height:1.55;padding:0.5rem 0.7rem;border-radius:6px;border-left:3px solid ${color};background:${bg};color:var(--fg)`);
    if (p.textContent !== t) p.textContent = t;
  };
  set(text);
  return set;
}

/** Timeouts that a scene can cancel together (before the next demonstration, and on destroy). */
export function timerBag(): { later(ms: number, fn: () => void): void; clear(): void } {
  let ids: number[] = [];
  return {
    later(ms, fn) { ids.push(window.setTimeout(fn, ms)); },
    clear() { ids.forEach((t) => window.clearTimeout(t)); ids = []; },
  };
}

/** A small SVG sketchpad: shapes are styled inline with theme variables. */
export class Sketch {
  constructor(readonly g: SVGElement) {}

  add<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, style = '', text?: string): SVGElementTagNameMap[K] {
    const n = svgEl(tag, attrs);
    if (style) n.setAttribute('style', style);
    if (text !== undefined) n.textContent = text;
    this.g.appendChild(n);
    return n;
  }
  group(attrs: Record<string, string | number> = {}): Sketch { return new Sketch(this.add('g', attrs)); }
  box(x: number, y: number, w: number, h: number, style = 'fill:var(--dev-body);stroke:var(--dev-stroke)', rx = 3): SVGRectElement {
    return this.add('rect', { x, y, width: w, height: h, rx }, style);
  }
  wire(d: string, color: string, width = 2.5, extra = ''): SVGPathElement {
    return this.add('path', { d }, `fill:none;stroke:${color};stroke-width:${width};stroke-linejoin:round;stroke-linecap:round;${extra}`);
  }
  text(x: number, y: number, s: string, o: { size?: number; anchor?: 'start' | 'middle' | 'end'; color?: string; bold?: boolean } = {}): SVGTextElement {
    return this.add('text', { x, y, 'text-anchor': o.anchor ?? 'middle' },
      `fill:${o.color ?? 'var(--fg)'};font-size:${o.size ?? 12}px;font-weight:${o.bold ? 700 : 400}`, s);
  }
}

/** A scaling SVG drawing; `label` is its accessible name. */
export function stage(parent: HTMLElement, w: number, h: number, label: string): Sketch {
  const svg = svgEl('svg', { viewBox: `0 0 ${w} ${h}`, role: 'group', 'aria-label': label });
  svg.setAttribute('style', 'display:block;width:100%;height:auto;font-family:var(--font);user-select:none');
  parent.appendChild(el('div', {}, svg as unknown as Node));
  return new Sketch(svg);
}

/** Make an SVG group operable by mouse, touch and keyboard. */
export function clickable(g: SVGElement, label: string, onClick: () => void): void {
  g.setAttribute('role', 'button');
  g.setAttribute('tabindex', '0');
  g.setAttribute('aria-label', label);
  g.style.cursor = 'pointer';
  g.addEventListener('click', onClick);
  g.addEventListener('keydown', (ev) => {
    const k = (ev as KeyboardEvent).key;
    if (k === 'Enter' || k === ' ') { ev.preventDefault(); onClick(); }
  });
}
