/** Lesson-local widgets: a momentary push button, a message line, a parameter box and a box score strip. */
import { el } from '@/ui';

const STYLE_ID = 'ch0303-style';
const CSS = `
.l33-pb { min-width: 5.2rem; padding: 0.5rem 0.8rem; border-radius: 999px; border: 2px solid var(--border); background: var(--bg-elev);
  color: var(--fg); font: inherit; font-size: 0.85rem; font-weight: 600; cursor: pointer; touch-action: none; user-select: none; -webkit-user-select: none; }
.l33-pb.green { border-color: var(--ok); }
.l33-pb.red { border-color: var(--danger); }
.l33-pb.on { transform: translateY(2px); background: var(--accent-soft); box-shadow: inset 0 2px 5px rgba(0,0,0,.28); }
.l33-pb.green.on { background: var(--ok-soft); }
.l33-pb.red.on { background: var(--danger-soft); }
.l33-ops { display: flex; flex-wrap: wrap; gap: 0.6rem 0.9rem; align-items: center; margin: 0.45rem 0; }
.l33-msg { font-size: 0.84rem; padding: 0.35rem 0.6rem; border-radius: var(--radius-sm); background: var(--bg-sunken); color: var(--fg-muted); margin: 0.4rem 0; min-height: 1.4em; line-height: 1.5; }
.l33-msg.ok { background: var(--ok-soft); color: var(--fg); }
.l33-msg.warn { background: var(--warn-soft); color: var(--fg); }
.l33-msg.danger { background: var(--danger-soft); color: var(--fg); }
.l33-params { border: 1px dashed var(--border); border-radius: var(--radius-sm); padding: 0.35rem 0.6rem 0.5rem; margin: 0.4rem 0; }
.l33-params > .l33-params-title { font-size: 0.76rem; color: var(--fg-muted); margin-bottom: 0.25rem; }
.l33-params > .l33-params-body { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.4rem 0.9rem; align-items: end; }
.l33-devs { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0.3rem 0; }
.l33-dev { display: flex; align-items: center; gap: 0.45rem; padding: 0.3rem 0.7rem; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--bg-elev); font-size: 0.82rem; }
.l33-dev .l33-spin { display: inline-block; width: 1.3rem; height: 1.3rem; border-radius: 50%; border: 2px solid var(--fg-muted); border-top-color: transparent; border-bottom-color: transparent; opacity: 0.45; }
.l33-dev.on { border-color: var(--ok); background: var(--ok-soft); }
.l33-dev.on .l33-spin { border-color: var(--ok); border-top-color: transparent; border-bottom-color: transparent; opacity: 1; animation: l33-rot 0.7s linear infinite; }
.l33-dev b { font-weight: 600; }
.l33-dev .l33-dev-state { font-family: var(--mono); font-size: 0.78rem; color: var(--fg-muted); }
@keyframes l33-rot { to { transform: rotate(360deg); } }
.l33-strip { display: flex; flex-wrap: wrap; gap: 0.25rem; margin: 0.35rem 0; align-items: center; }
.l33-strip .l33-strip-label { font-size: 0.76rem; color: var(--fg-muted); margin-right: 0.2rem; }
.l33-cell { width: 1.75rem; height: 1.75rem; display: grid; place-items: center; border: 1px solid var(--border); border-radius: 5px; font-family: var(--mono);
  font-size: 0.72rem; color: var(--fg-muted); background: var(--bg-elev); position: relative; }
.l33-cell.target { border-style: dashed; border-color: var(--accent); }
.l33-cell.seen { background: var(--bg-sunken); color: var(--fg); }
.l33-cell.ok { background: var(--ok-soft); border-color: var(--ok); border-style: solid; color: var(--fg); }
.l33-cell.bad { background: var(--danger-soft); border-color: var(--danger); border-style: solid; color: var(--fg); }
.l33-cell .l33-mark { position: absolute; right: 1px; top: -2px; font-size: 0.62rem; }
.l33-results { display: grid; gap: 0.35rem; margin: 0.4rem 0; }
.l33-result { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 0.4rem 0.6rem; font-size: 0.84rem; background: var(--bg-elev); }
.l33-result b { font-family: var(--mono); }
.l33-result.bad { border-color: var(--danger); background: var(--danger-soft); }
.l33-result.ok { border-color: var(--ok); }
`;

/** Add the lesson's style sheet to the page once. */
export function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  document.head.appendChild(style);
}

/** Shortest press the simulation sees, ms: a quick click still lasts several scans. */
export const MIN_HOLD_MS = 150;

export interface PushButton {
  el: HTMLButtonElement;
  /** TRUE while the button is held (by pointer, key or script). */
  readonly pressed: boolean;
  /** Press or release from a script (the 「看解答」 demonstration). */
  script(pressed: boolean): void;
  destroy(): void;
}

/**
 * Momentary push button: TRUE as long as the pointer or the space / enter key is held down.
 * A press lasts at least {@link MIN_HOLD_MS}. A click without pointer or key events (assistive
 * technology) gives one short press.
 */
export function pushButton(parent: HTMLElement, o: { label: string; color?: 'green' | 'red'; title?: string }): PushButton {
  let user = false;
  let scripted = false;
  let downAt = 0;
  let timer = 0;
  let handled = false;
  const b = el('button', { class: `l33-pb ${o.color ?? ''}`.trim(), type: 'button', title: o.title, 'aria-pressed': 'false' }, o.label);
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

/** A wrapping row for buttons and read-outs. */
export function opsRow(parent: HTMLElement): HTMLDivElement {
  const node = el('div', { class: 'l33-ops' });
  parent.appendChild(node);
  return node;
}

export type MsgTone = 'muted' | 'ok' | 'warn' | 'danger';
export interface MsgHandle { el: HTMLElement; set(text: string, tone?: MsgTone): void }

/** One line of feedback under a simulation. */
export function messageLine(parent: HTMLElement, text = ''): MsgHandle {
  const node = el('div', { class: 'l33-msg', role: 'status' }, text);
  parent.appendChild(node);
  let last = text, lastTone: MsgTone = 'muted';
  return {
    el: node,
    set(t, tone = 'muted') {
      if (t === last && tone === lastTone) return;
      last = t; lastTone = tone;
      node.textContent = t;
      node.className = `l33-msg ${tone === 'muted' ? '' : tone}`.trim();
    },
  };
}

/** Dashed box that holds the controls for program parameters. Returns the body to put controls in. */
export function paramBox(parent: HTMLElement, title: string): HTMLElement {
  const body = el('div', { class: 'l33-params-body' });
  parent.appendChild(el('div', { class: 'l33-params' }, el('div', { class: 'l33-params-title' }, title), body));
  return body;
}

export interface DeviceHandle { el: HTMLElement; set(on: boolean, state?: string): void }

/** A machine tile with a spinner that turns while the device runs. */
export function deviceTile(parent: HTMLElement, name: string): DeviceHandle {
  const state = el('span', { class: 'l33-dev-state' }, '停止');
  const node = el('div', { class: 'l33-dev' }, el('span', { class: 'l33-spin', 'aria-hidden': 'true' }), el('b', {}, name), state);
  parent.appendChild(node);
  let was: boolean | null = null, wasText = '';
  return {
    el: node,
    set(on, text) {
      const t = text ?? (on ? '運轉中' : '停止');
      if (on === was && t === wasText) return;
      was = on; wasText = t;
      node.classList.toggle('on', on);
      state.textContent = t;
    },
  };
}

export type CellState = '' | 'seen' | 'ok' | 'bad';
export interface StripHandle { el: HTMLElement; set(i: number, state: CellState, mark?: string): void; reset(): void }

/** Score strip: one numbered cell per box of a test run. `targets` are drawn with a dashed frame. */
export function boxStrip(parent: HTMLElement, o: { label: string; count: number; targets?: (n: number) => boolean }): StripHandle {
  const cells: HTMLElement[] = [];
  const sig: string[] = [];
  const wrap = el('div', { class: 'l33-strip' }, el('span', { class: 'l33-strip-label' }, o.label));
  for (let n = 1; n <= o.count; n++) {
    const c = el('span', { class: `l33-cell ${o.targets?.(n) ? 'target' : ''}`.trim() }, String(n));
    cells.push(c); sig.push('');
    wrap.appendChild(c);
  }
  parent.appendChild(wrap);
  return {
    el: wrap,
    set(i, state, mark = '') {
      const k = i - 1;
      if (k < 0 || k >= cells.length) return;
      const s = `${state}|${mark}`;
      if (sig[k] === s) return;
      sig[k] = s;
      cells[k].className = `l33-cell ${o.targets?.(i) ? 'target' : ''} ${state}`.replace(/\s+/g, ' ').trim();
      cells[k].replaceChildren(String(i), ...(mark ? [el('span', { class: 'l33-mark' }, mark)] : []));
    },
    reset() { for (let i = 1; i <= cells.length; i++) this.set(i, ''); },
  };
}
