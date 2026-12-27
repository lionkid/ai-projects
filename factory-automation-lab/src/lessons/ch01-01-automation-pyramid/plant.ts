/**
 * The demo bottling line drawn as a pyramid: one band per level, the devices of `logic.ts` in
 * their band, and the cables between them. Used by the map scene and by the order-flow scene.
 *
 * `NetDiagram` zones are not interactive, so this helper turns the five bands into buttons
 * (click, Enter / Space) and adds a small mark in the corner of a band.
 */
import './lesson.css';
import { svgEl } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import type { NetTone } from '@/ui/netDiagram';
import { DEVICES, LEVELS, LINKS, deviceOf, type LevelId } from './logic';

const WIDTH = 440;
const HEIGHT = 370;
const ICON = 30;

/** Bands from the top down. L1 is taller: the PLC sits above its remote I/O station and its drive. */
const BANDS: Record<LevelId, { y: number; h: number; tone: NetTone }> = {
  l4: { y: 4, h: 58, tone: 'muted' },
  l3: { y: 67, h: 58, tone: 'data' },
  l2: { y: 130, h: 58, tone: 'accent' },
  l1: { y: 193, h: 106, tone: 'ok' },
  l0: { y: 304, h: 62, tone: 'warn' },
};

/**
 * Cables are straight lines between the icons and are drawn above the labels, so every label sits
 * on a side where no cable leaves its device.
 */
const PLACE: Record<string, { x: number; y: number; side: 'left' | 'right' | 'bottom' }> = {
  erp: { x: 362, y: 33, side: 'right' },
  mes1: { x: 362, y: 96, side: 'right' },
  hist: { x: 196, y: 96, side: 'right' },
  scada1: { x: 262, y: 159, side: 'right' },
  hmi1: { x: 372, y: 159, side: 'right' },
  plc1: { x: 262, y: 223, side: 'left' },
  rio1: { x: 176, y: 269, side: 'left' },
  vfd1: { x: 362, y: 269, side: 'right' },
  b1: { x: 150, y: 324, side: 'bottom' },
  y1: { x: 210, y: 324, side: 'bottom' },
  lt1: { x: 262, y: 324, side: 'bottom' },
  m1: { x: 362, y: 324, side: 'bottom' },
};

export type LevelMark = 'new' | 'seen' | null;

export interface PlantOptions {
  ariaLabel: string;
  /** A band was clicked. The plant highlights it by itself. */
  onLevel(id: LevelId): void;
  /** A device was clicked. Its band is highlighted too. */
  onDevice(id: string): void;
  onLink?(id: string): void;
}

export interface Plant {
  readonly diagram: NetDiagram;
  /** Highlight a band without calling `onLevel` (`null`: nothing highlighted). */
  focusLevel(id: LevelId | null): void;
  /** Highlight a device and its band without calling `onDevice`. */
  focusDevice(id: string): void;
  /** Corner mark of a band: `new` = something to look at, `seen` = looked at. */
  setLevelMark(id: LevelId, mark: LevelMark): void;
  destroy(): void;
}

export function buildPlant(host: HTMLElement, o: PlantOptions): Plant {
  const diagram = new NetDiagram(host, {
    width: WIDTH, height: HEIGHT, minScale: 0.72, maxScale: 1.1, ariaLabel: o.ariaLabel,
    onSelectNode: (id) => { pickBand(deviceOf(id)?.level ?? null); o.onDevice(id); },
    onSelectLink: (id) => { pickBand(null); o.onLink?.(id); },
  });
  diagram.el.classList.add('l11-plant');

  const bands = new Map<LevelId, SVGGElement>();
  const marks = new Map<LevelId, SVGGElement>();
  const markLayer = svgEl('g', { class: 'l11-marks' });
  for (const level of LEVELS) {
    const b = BANDS[level.id];
    diagram.addZone({ id: level.id, label: `${level.name} · ${level.time}`, x: 4, y: b.y, w: WIDTH - 8, h: b.h, tone: b.tone });
    // The zone that was just added is the last child of the zone layer.
    const g = diagram.svg.querySelector('.fa-netdiag__zones')?.lastElementChild as SVGGElement | null;
    if (!g) continue;
    g.setAttribute('data-level', level.id);
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', `${level.name}，時間尺度：${level.time}`);
    g.setAttribute('aria-pressed', 'false');
    bands.set(level.id, g);
    const mark = svgEl('g', { transform: `translate(${WIDTH - 24} ${b.y + 10})` });
    marks.set(level.id, mark);
    markLayer.appendChild(mark);
  }
  for (const d of DEVICES) {
    const p = PLACE[d.id];
    diagram.addNode({ id: d.id, kind: d.kind, label: d.label, x: p.x, y: p.y, size: ICON, labelSide: p.side });
  }
  for (const l of LINKS) diagram.addLink({ id: l.id, a: l.a, b: l.b, kind: l.kind === 'ethernet' ? 'ethernet' : 'serial' });
  describeLinks();
  diagram.svg.appendChild(markLayer);

  /**
   * The diagram names every cable after its kind ("Ethernet", "串列線"). Replace that with the
   * real medium, which matters for the hardwired signals. Needed again whenever a link is redrawn.
   */
  function describeLinks(): void {
    for (const l of LINKS) {
      const g = diagram.svg.querySelector(`[data-link="${l.id}"]`);
      if (!g) continue;
      const name = `${l.medium}：${deviceOf(l.a)?.label} ↔ ${deviceOf(l.b)?.label}`;
      g.setAttribute('aria-label', name);
      const title = g.querySelector('title');
      if (title) title.textContent = name;
    }
  }

  function pickBand(id: LevelId | null): void {
    for (const [k, g] of bands) {
      g.classList.toggle('is-picked', k === id);
      g.setAttribute('aria-pressed', k === id ? 'true' : 'false');
    }
  }

  function bandOf(target: EventTarget | null): LevelId | null {
    const t = target as Element | null;
    if (!t || typeof t.closest !== 'function') return null;
    return (t.closest('[data-level]')?.getAttribute('data-level') as LevelId | null) ?? null;
  }
  const activate = (id: LevelId): void => {
    diagram.select(null);
    pickBand(id);
    o.onLevel(id);
  };
  const onClick = (ev: MouseEvent): void => { const id = bandOf(ev.target); if (id) activate(id); };
  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const t = ev.target as Element | null;
    const id = t?.getAttribute?.('data-level') as LevelId | null;
    if (!id) return;
    ev.preventDefault();
    activate(id);
  };
  diagram.svg.addEventListener('click', onClick);
  diagram.svg.addEventListener('keydown', onKey);

  return {
    diagram,
    focusLevel(id) {
      diagram.select(null);
      pickBand(id);
    },
    focusDevice(id) {
      const d = deviceOf(id);
      if (!d) return;
      diagram.select(id, 'node');
      pickBand(d.level);
    },
    setLevelMark(id, mark) {
      const g = marks.get(id);
      if (!g) return;
      g.replaceChildren();
      if (!mark) return;
      g.setAttribute('class', `l11-mark is-${mark}`);
      const text = svgEl('text', { x: 0, y: 4, 'text-anchor': 'middle' });
      text.textContent = mark === 'new' ? '新' : '✓';
      g.append(svgEl('rect', { x: -10, y: -8.5, width: 20, height: 17, rx: 8.5 }), text);
    },
    destroy() {
      diagram.svg.removeEventListener('click', onClick);
      diagram.svg.removeEventListener('keydown', onKey);
      diagram.destroy();
    },
  };
}
