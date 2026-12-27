/** Shared by all scenes: the belt with B1 on top, and the seven stations of the journey below it. */
import { deviceIcon, el, type DeviceKind } from '@/ui';
import { ProcessScene, drawConveyor } from '@/ui/processGraphics';
import { BELT_M, type Journey, type JourneyHooks } from './logic';
import './lesson.css';

export type StationId = 'sensor' | 'di' | 'image' | 'program' | 'register' | 'scada' | 'cloud';

const STATIONS: { id: StationId; icon: DeviceKind; name: string; sub: string }[] = [
  { id: 'sensor', icon: 'sensor', name: '① B1', sub: '電壓' },
  { id: 'di', icon: 'io', name: '② DI 模組', sub: '濾波後的 bit' },
  { id: 'image', icon: 'controller', name: '③ 輸入映像', sub: 'BottleAtInlet' },
  { id: 'program', icon: 'plc', name: '④ 程式', sub: '計數器 C1.CV' },
  { id: 'register', icon: 'database', name: '⑤ 暫存器', sub: 'BottleCount' },
  { id: 'scada', icon: 'pc', name: '⑥ SCADA1', sub: '輪詢讀到的值' },
  { id: 'cloud', icon: 'cloud', name: '⑦ 儀表板', sub: 'MQTT 的值' },
];

export interface JourneyView {
  scene: ProcessScene;
  /** Show another model (a fresh run); its hooks are taken over. */
  attach(j: Journey, hooks?: JourneyHooks): void;
  /** Refresh the station values. */
  paint(scadaText?: string): void;
  focus(ids: StationId[]): void;
}

export function journeyView(host: HTMLElement, onFrame: (dt: number) => void): JourneyView {
  let model: Journey | null = null;
  const verdict = new Map<number, boolean>();

  // The belt is drawn in metres, the margins in pixels, so that it fits 340 px and 800 px panes.
  const BELT_W = 0.2, SPAN = BELT_M + 0.45 * BELT_W;
  const LEFT = 12, RIGHT = 26, BELOW = 34;
  const pxPerM = Math.min(360, Math.max(40, ((host.clientWidth || 560) - LEFT - RIGHT) / SPAN));
  const above = 0.34 * pxPerM + 20;
  const scene = new ProcessScene(host, {
    height: Math.round(above + BELOW), maxDt: 0.1, margin: 0,
    world: { xmin: -LEFT / pxPerM, xmax: SPAN + RIGHT / pxPerM, ymin: -BELOW / pxPerM, ymax: above / pxPerM },
    onFrame,
    draw(cv) {
      if (!model) return;
      drawConveyor(cv, {
        x: 0, y: 0, length: BELT_M, width: BELT_W, beltPhase: model.line.travel, running: model.line.speed > 0,
        sensors: model.line.sensors,
        // Behind B1 a bottle shows what became of it: green = seen by the PLC, red = lost.
        items: model.line.items.map((it) => {
          const seen = verdict.get(it.id);
          return seen === undefined ? it : { ...it, color: seen ? '--ok' : '--danger' };
        }),
        kindColors: { bottle: '--series-1' },
      });
    },
  });

  const cards = {} as Record<StationId, { box: HTMLElement; val: HTMLElement }>;
  const strip = el('div', { class: 'l12-stations' });
  for (const s of STATIONS) {
    const val = el('span', { class: 'val' }, '0');
    const box = el('div', { class: 'l12-st', dataset: { station: s.id } },
      deviceIcon(s.icon, 26), el('span', { class: 'name' }, s.name), val, el('span', { class: 'sub' }, s.sub));
    cards[s.id] = { box, val };
    strip.appendChild(box);
  }
  host.appendChild(strip);
  const set = (id: StationId, text: string, on = false): void => {
    const c = cards[id];
    if (c.val.textContent !== text) c.val.textContent = text;
    c.box.classList.toggle('on', on);
  };

  return {
    scene,
    attach(j, hooks = {}) {
      model = j;
      verdict.clear();
      j.hooks = {
        ...hooks,
        onOutcome(o) {
          verdict.set(o.itemId, o.seen);
          if (verdict.size > 60) verdict.delete(verdict.keys().next().value!);
          hooks.onOutcome?.(o);
        },
      };
    },
    paint(scadaText) {
      if (!model) return;
      set('sensor', model.phys ? '24 V' : '0 V', model.phys);
      set('di', model.filtered ? '1' : '0', model.filtered);
      set('image', model.image ? '1' : '0', model.image);
      set('program', String(model.cv));
      set('register', String(model.count));
      set('scada', scadaText ?? String(model.scadaCount));
      set('cloud', String(model.dashboard));
    },
    focus(ids) {
      for (const s of STATIONS) cards[s.id].box.classList.toggle('focus', ids.includes(s.id));
    },
  };
}

/** A row of large numbers. */
export function counters(host: HTMLElement, labels: string[]): { set(i: number, text: string, tone?: 'good' | 'bad' | ''): void } {
  const cells = labels.map((label) => {
    const v = el('span', { class: 'v' }, '0');
    return { v, box: el('div', { class: 'l12-count' }, el('span', { class: 'k' }, label), v) };
  });
  host.appendChild(el('div', { class: 'l12-counts' }, cells.map((c) => c.box)));
  return {
    set(i, text, tone = '') {
      if (cells[i].v.textContent !== text) cells[i].v.textContent = text;
      cells[i].box.className = `l12-count ${tone}`.trim();
    },
  };
}

/** One line of feedback under the controls. */
export function message(host: HTMLElement): (text: string, tone?: 'ok' | 'warn' | 'danger' | '') => void {
  const box = el('div', { class: 'l12-msg', 'aria-live': 'polite' });
  host.appendChild(box);
  return (text, tone = '') => {
    if (box.textContent !== text) box.textContent = text;
    box.className = `l12-msg ${tone}`.trim();
  };
}

export interface Segment { ms: number; color: string }
/** Horizontal stacked bars on one common time scale, with an optional goal line. */
export function bars(host: HTMLElement, labels: string[]): { set(rows: (Segment[] | null)[], minScaleMs: number, goalMs?: number): void } {
  const grid = el('div', { class: 'l12-bars' });
  const rows = labels.map((label) => {
    const track = el('div', { class: 'l12-track' });
    const num = el('span', { class: 'num' }, '–');
    grid.append(el('span', {}, label), track, num);
    return { track, num };
  });
  host.appendChild(grid);
  let last = '';
  return {
    set(data, minScaleMs, goalMs) {
      const key = JSON.stringify([data, minScaleMs, goalMs]);
      if (key === last) return;
      last = key;
      const total = (r: Segment[] | null): number => (r ?? []).reduce((a, s) => a + s.ms, 0);
      const scale = Math.max(minScaleMs, ...data.map(total));
      data.forEach((r, i) => {
        rows[i].track.replaceChildren(
          ...(r ?? []).map((s) => el('span', { class: 'seg', style: { width: `${(s.ms / scale) * 100}%`, background: `var(${s.color})` } })),
          ...(goalMs ? [el('span', { class: 'goal', style: { left: `${(goalMs / scale) * 100}%` } })] : []),
        );
        const t = total(r);
        rows[i].num.textContent = r ? `${t < 100 ? t.toFixed(1) : Math.round(t)} ms` : '–';
      });
    },
  };
}
