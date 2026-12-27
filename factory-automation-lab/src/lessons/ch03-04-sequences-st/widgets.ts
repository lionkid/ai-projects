/** Lesson-local widgets: step chart (SFC style), momentary push button, message line. */
import { el } from '@/ui';

const STYLE_ID = 'ch0304-style';
const CSS = `
.l34-pb { min-width: 4.6rem; padding: 0.45rem 0.8rem; border-radius: 999px; border: 2px solid var(--border); background: var(--bg-elev);
  color: var(--fg); font: inherit; font-size: 0.85rem; font-weight: 600; cursor: pointer; touch-action: none; user-select: none; -webkit-user-select: none; }
.l34-pb.green { border-color: var(--ok); }
.l34-pb.red { border-color: var(--danger); }
.l34-pb.on { transform: translateY(2px); box-shadow: inset 0 2px 5px rgba(0,0,0,.28); }
.l34-pb.green.on { background: var(--ok-soft); }
.l34-pb.red.on { background: var(--danger-soft); }
.l34-ops { display: flex; flex-wrap: wrap; gap: 0.5rem 0.8rem; align-items: center; margin: 0.45rem 0; }
.l34-msg { font-size: 0.84rem; padding: 0.35rem 0.6rem; border-radius: var(--radius-sm); background: var(--bg-sunken); color: var(--fg-muted); margin: 0.4rem 0; min-height: 1.4em; line-height: 1.5; }
.l34-msg.ok { background: var(--ok-soft); color: var(--fg); }
.l34-msg.warn { background: var(--warn-soft); color: var(--fg); }
.l34-msg.danger { background: var(--danger-soft); color: var(--fg); }
.l34-sfc { display: flex; flex-direction: column; align-items: stretch; font-size: 0.78rem; padding: 0.3rem 0.2rem; }
.l34-sfc-step { display: grid; grid-template-columns: 1.5rem 1fr auto; gap: 0.4rem; align-items: center; border: 1.5px solid var(--border); border-radius: 4px;
  padding: 0.2rem 0.45rem; background: var(--bg-elev); }
.l34-sfc-step.initial { outline: 1.5px solid var(--border); outline-offset: 2px; }
.l34-sfc-step .n { font-family: var(--mono); font-weight: 700; text-align: center; color: var(--fg-muted); }
.l34-sfc-step .name { font-weight: 600; white-space: nowrap; }
.l34-sfc-step .act { font-family: var(--mono); font-size: 0.72rem; color: var(--fg-muted); text-align: right; white-space: nowrap; }
.l34-sfc-step.active { border-color: var(--accent); background: var(--accent-soft); }
.l34-sfc-step.active.initial { outline-color: var(--accent); }
.l34-sfc-step.active .n, .l34-sfc-step.active .act { color: var(--accent); }
.l34-sfc-tr { display: flex; align-items: center; gap: 0.45rem; height: 1.35rem; margin-left: 1.05rem; border-left: 1.5px solid var(--border); position: relative; }
.l34-sfc-tr::before { content: ''; position: absolute; left: -0.45rem; top: 50%; width: 0.9rem; border-top: 2.5px solid var(--fg-muted); }
.l34-sfc-tr .cond { margin-left: 0.8rem; font-family: var(--mono); font-size: 0.72rem; color: var(--fg-muted); white-space: nowrap; }
.l34-sfc-tr.ready .cond { color: var(--ok); font-weight: 700; }
.l34-sfc-tr.ready::before { border-top-color: var(--ok); }
.l34-sfc-loop { margin-left: 1.05rem; font-size: 0.72rem; color: var(--fg-muted); padding: 0.1rem 0 0 0.5rem; }
.l34-io { font-size: 0.74rem; color: var(--fg-muted); margin: 0.2rem 0 0.4rem; line-height: 1.6; }
.l34-io code { font-family: var(--mono); font-size: 0.74rem; background: var(--bg-sunken); border-radius: 3px; padding: 0 0.25rem; color: var(--fg); }
.l34-pane-title { font-size: 0.76rem; color: var(--fg-muted); margin: 0.5rem 0 0.2rem; font-weight: 600; }
`;

export function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}

/** Shortest press the simulation sees, ms. */
export const MIN_HOLD_MS = 150;

export interface PushButton {
  el: HTMLButtonElement;
  readonly pressed: boolean;
  /** Press or release from a script (the 「看解答」 demonstration). */
  script(pressed: boolean): void;
  destroy(): void;
}

/** Momentary push button: TRUE while the pointer or the space / enter key is held (at least 150 ms). */
export function pushButton(parent: HTMLElement, o: { label: string; color?: 'green' | 'red'; title?: string }): PushButton {
  let user = false, scripted = false, downAt = 0, timer = 0, handled = false;
  const b = el('button', { class: `l34-pb ${o.color ?? ''}`.trim(), type: 'button', title: o.title, 'aria-pressed': 'false' }, o.label);
  const paint = (): void => {
    const on = user || scripted;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  };
  const press = (): void => {
    window.clearTimeout(timer); timer = 0;
    if (!user) downAt = performance.now();
    user = true;
    paint();
  };
  const release = (): void => {
    if (!user || timer) return;
    const rest = MIN_HOLD_MS - (performance.now() - downAt);
    const up = (): void => { timer = 0; user = false; paint(); };
    if (rest > 0) timer = window.setTimeout(up, rest); else up();
  };
  b.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    handled = true;
    try { b.setPointerCapture(ev.pointerId); } catch { /* synthetic events have no capture */ }
    press();
  });
  b.addEventListener('pointerup', release);
  b.addEventListener('pointercancel', release);
  b.addEventListener('lostpointercapture', release);
  b.addEventListener('keydown', (ev) => {
    if (ev.key !== ' ' && ev.key !== 'Enter') return;
    ev.preventDefault();
    handled = true;
    if (!ev.repeat) press();
  });
  b.addEventListener('keyup', (ev) => { if (ev.key === ' ' || ev.key === 'Enter') release(); });
  b.addEventListener('blur', release);
  b.addEventListener('contextmenu', (ev) => ev.preventDefault());
  b.addEventListener('click', () => {
    if (handled) { handled = false; return; }
    press(); release();
  });
  parent.appendChild(b);
  return {
    el: b,
    get pressed() { return user || scripted; },
    script(p) { scripted = p; paint(); },
    destroy() { window.clearTimeout(timer); },
  };
}

export function opsRow(parent: HTMLElement): HTMLDivElement {
  const node = el('div', { class: 'l34-ops' });
  parent.appendChild(node);
  return node;
}

export type MsgTone = 'muted' | 'ok' | 'warn' | 'danger';
export interface MsgHandle { el: HTMLElement; set(text: string, tone?: MsgTone): void }

export function messageLine(parent: HTMLElement, text = ''): MsgHandle {
  const node = el('div', { class: 'l34-msg', role: 'status' }, text);
  parent.appendChild(node);
  let last = text, lastTone: MsgTone = 'muted';
  return {
    el: node,
    set(t, tone = 'muted') {
      if (t === last && tone === lastTone) return;
      last = t; lastTone = tone;
      node.textContent = t;
      node.className = `l34-msg ${tone === 'muted' ? '' : tone}`.trim();
    },
  };
}

export interface ChartStep { n: number; name: string; action: string; next: string }
export interface StepChartHandle {
  el: HTMLElement;
  /** Highlight a step (null: none). `ready`: its transition condition holds right now. */
  set(active: number | null, ready?: boolean): void;
}

/**
 * Sequence drawn the way an SFC shows it: steps as boxes (the initial step with a double frame),
 * transitions as short bars with their condition, the active step highlighted.
 */
export function stepChart(parent: HTMLElement, steps: readonly ChartStep[]): StepChartHandle {
  const wrap = el('div', { class: 'l34-sfc', role: 'img', 'aria-label': '步驟圖' });
  const boxes: HTMLElement[] = [];
  const bars: HTMLElement[] = [];
  steps.forEach((s, i) => {
    const box = el('div', { class: `l34-sfc-step ${i === 0 ? 'initial' : ''}`.trim() },
      el('span', { class: 'n' }, String(s.n)), el('span', { class: 'name' }, s.name), el('span', { class: 'act' }, s.action));
    const bar = el('div', { class: 'l34-sfc-tr' }, el('span', { class: 'cond' }, s.next));
    boxes.push(box); bars.push(bar);
    wrap.append(box, bar);
  });
  wrap.appendChild(el('div', { class: 'l34-sfc-loop' }, `↺ 回到步驟 ${steps[0].n}`));
  parent.appendChild(wrap);
  let was: number | null = -1, wasReady = false;
  return {
    el: wrap,
    set(active, ready = false) {
      if (active === was && ready === wasReady) return;
      was = active; wasReady = ready;
      boxes.forEach((b, i) => b.classList.toggle('active', steps[i].n === active));
      bars.forEach((b, i) => b.classList.toggle('ready', steps[i].n === active && ready));
    },
  };
}
