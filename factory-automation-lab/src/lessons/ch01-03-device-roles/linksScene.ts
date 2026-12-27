import './lesson.css';
import type { LessonContext } from '@/types';
import { button, clear, el, note, optionCards, simTitle, svgEl, taskChecker, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { CONNECTORS, LINKS, METHODS, NODES, diagnose, methodById, nodeById, type Choices, type ConnectorId, type MethodId } from './links';

const SERIAL_LOOK = new Set(['l-s1', 'l-lt1', 'l-pm1']);

/** Simple front views of the connectors, on a 48×36 grid. */
function connectorArt(id: ConnectorId): SVGSVGElement {
  const s = svgEl('svg', { viewBox: '0 0 48 36', width: 48, height: 36, fill: 'var(--dev-body)', stroke: 'currentColor', 'stroke-width': 1.6, 'aria-hidden': 'true' });
  const dot = (cx: number, cy: number, r = 1.6): void => { s.appendChild(svgEl('circle', { cx, cy, r, fill: 'currentColor', stroke: 'none' })); };
  if (id === 'terminal') {
    for (let i = 0; i < 4; i++) {
      s.append(svgEl('rect', { x: 4 + i * 10, y: 5, width: 10, height: 26 }), svgEl('circle', { cx: 9 + i * 10, cy: 13, r: 3 }), svgEl('rect', { x: 6.5 + i * 10, y: 22, width: 5, height: 5, fill: 'var(--dev-body-2)' }));
    }
  } else if (id === 'rj45') {
    s.append(svgEl('rect', { x: 9, y: 4, width: 30, height: 28, rx: 2 }), svgEl('path', { d: 'M13 9h22v14h-5v5H18v-5h-5z', fill: 'var(--dev-body-2)' }));
    for (let i = 0; i < 8; i++) s.appendChild(svgEl('path', { d: `M${15.25 + i * 2.5} 9v5`, 'stroke-width': 1 }));
  } else if (id === 'm12') {
    s.append(svgEl('circle', { cx: 24, cy: 18, r: 15 }), svgEl('circle', { cx: 24, cy: 18, r: 11, fill: 'var(--dev-body-2)' }));
    for (const [x, y] of [[19, 13], [29, 13], [19, 23], [29, 23]]) dot(x, y, 2);
  } else if (id === 'db9') {
    s.append(svgEl('path', { d: 'M6 8h36l-4 20H10z' }));
    for (let i = 0; i < 5; i++) dot(14 + i * 5, 15);
    for (let i = 0; i < 4; i++) dot(16.5 + i * 5, 22);
  } else {
    for (const x of [6, 26]) s.append(svgEl('rect', { x, y: 8, width: 16, height: 20, rx: 1.5 }), svgEl('circle', { cx: x + 8, cy: 18, r: 4.5, fill: 'var(--dev-body-2)' }), svgEl('circle', { cx: x + 8, cy: 18, r: 1.4, fill: 'var(--accent)', stroke: 'none' }));
  }
  return s;
}

/** The demo plant with six open connections. `complete` shows the finished map of the recap step. */
function mapScene(root: HTMLElement, ctx: LessonContext, complete: boolean): Scene {
  const host = el('div', { class: 'fa-stack l13-links' });
  root.appendChild(host);
  simTitle(host, complete ? '完成的連接圖' : '示範工廠：六條待決定的連線', '誰和誰交換訊號');
  const choices: Choices = Object.fromEntries(LINKS.map((l) => [l.id, complete ? l.model : null]));
  let tested = complete;
  let selected: string | null = null;
  let device: string | null = null;
  let connector: ConnectorId | null = null;
  const timers: number[] = [];

  const main = el('div', { class: 'l13-main l13-map' });
  const info = el('div', { class: 'l13-card' });
  const chips = el('div', { class: 'l13-chips' });
  host.appendChild(el('div', { class: 'l13-cols' }, main, el('div', { class: 'l13-side' }, chips, info)));

  const diagram = new NetDiagram(main, {
    width: 440, height: 330, minScale: 0.7, maxScale: 1.1, ariaLabel: '示範工廠的設備與連線',
    onSelectNode: (id) => { device = id; selected = null; paint(); },
    onSelectLink: (id) => { if (LINKS.some((l) => l.id === id)) pickLink(id); else pickFixed(); },
  });
  for (const n of NODES) diagram.addNode({ id: n.id, kind: n.kind, label: n.label, x: n.x, y: n.y, size: 40, labelSide: n.side });
  for (const l of LINKS) diagram.addLink({ id: l.id, a: l.a, b: l.b, kind: SERIAL_LOOK.has(l.id) ? 'serial' : 'ethernet', label: l.no });
  // Two connections are given, so that the meter and the cloud have a path to the rest of the plant.
  diagram.addLink({ id: 'f-gw', a: 'scada1', b: 'gw1' }).addLink({ id: 'f-edge', a: 'scada1', b: 'edge1' });

  const chipOf = new Map(LINKS.map((l) => {
    const c = el('button', { class: 'l13-chip', type: 'button', dataset: { chip: l.id }, onClick: () => pickLink(l.id) }, `${l.no} ${nodeById(l.a).label}–${nodeById(l.b).label}`);
    chips.appendChild(c);
    return [l.id, c] as const;
  }));

  // ---- step 4: connectors
  const connBox = el('div', { class: 'fa-stack' });
  const connInfo = el('div', { class: 'l13-card' });
  const connTiles = new Map(CONNECTORS.map((c) => [c.id, el('button', {
    class: 'l13-tile', type: 'button', dataset: { connector: c.id },
    onClick: () => { connector = connector === c.id ? null : c.id; paint(); },
  }, connectorArt(c.id), c.name)] as const));
  connBox.append(el('div', { class: 'l13-group' }, '接頭：點一個，看圖上哪些設備用到它'), el('div', { class: 'l13-conns' }, [...connTiles.values()]), connInfo);

  // ---- step 5: methods
  const pickBox = el('div', { class: 'fa-stack' });
  const cards = optionCards(pickBox, {
    prompt: '先選一條連線，再選它的連接方式',
    minWidth: 145,
    options: METHODS.map((m) => ({ id: m.id, title: m.title, desc: m.desc })),
    onChange: (id) => {
      if (!selected) { cards.set(null, { silent: true }); cards.setNote('先在圖上或上方的編號選一條連線。', 'info'); return; }
      choices[selected] = id as MethodId;
      tested = false;
      paint();
    },
  });
  const bar = el('div', { class: 'fa-inline' });
  pickBox.appendChild(bar);
  const testBtn = button(bar, { label: '測試六條連線', variant: 'primary', onClick: () => test() });
  const status = el('span', { role: 'status' });
  bar.appendChild(status);
  if (!complete) host.append(connBox, pickBox);
  note(host, '圖上畫的是「誰和誰交換訊號」。實際上，乙太網路設備的線通常先接到交換器。');

  const okAt = (id: string): boolean => {
    const m = choices[id];
    return m !== null && diagnose(LINKS.find((l) => l.id === id)!, m).ok;
  };
  const check = taskChecker(ctx, { 'pick-links': () => !complete && tested && LINKS.every((l) => okAt(l.id)) });

  function pickLink(id: string): void { selected = id; device = null; paint(); }
  function pickFixed(): void {
    selected = null; device = null; paint();
    clear(info);
    info.append(el('p', {}, '這條連線已經接好，不需要決定。'));
  }

  function test(): void {
    if (LINKS.some((l) => choices[l.id] === null)) return;
    tested = true;
    const bad = LINKS.find((l) => !okAt(l.id));
    if (bad) { selected = bad.id; device = null; }
    paint();
    for (const l of LINKS) if (okAt(l.id)) void diagram.animate(l.id, { from: l.a, tone: 'ok', durationMs: 700 });
    check();
  }

  function paint(): void {
    for (const l of LINKS) {
      const m = choices[l.id];
      const ok = okAt(l.id);
      diagram.setLinkState(l.id, tested ? (ok ? 'active' : 'down') : 'up');
      diagram.setLinkLabel(l.id, m ? methodById(m).short : `${l.no} ？`);
      const c = chipOf.get(l.id)!;
      c.className = `l13-chip ${l.id === selected ? 'is-open' : ''} ${tested ? (ok ? 'is-ok' : 'is-bad') : m ? 'is-filled' : ''}`;
      // The widget announces the cable kind; name the connection and the current choice instead.
      diagram.svg.querySelector(`[data-link="${l.id}"]`)?.setAttribute('aria-label', `連線 ${l.no}：${nodeById(l.a).label} 到 ${nodeById(l.b).label}，${m ? methodById(m).title : '尚未決定'}`);
    }
    diagram.select(selected ?? device, selected ? 'link' : 'node');
    for (const n of NODES) diagram.setNodeBadge(n.id, connector && n.connectors.includes(connector) ? { text: CONNECTORS.find((c) => c.id === connector)!.name, tone: 'accent' } : null);

    clear(info);
    info.classList.toggle('is-empty', !selected && !device);
    if (selected) {
      const l = LINKS.find((x) => x.id === selected)!;
      const [a, b] = [nodeById(l.a), nodeById(l.b)];
      const m = choices[l.id];
      info.append(el('h4', {}, `${l.no} ${a.label}（${a.role}）到 ${b.label}（${b.role}）`), el('dl', {},
        el('dt', {}, '需求'), el('dd', {}, l.need),
        el('dt', {}, a.label), el('dd', {}, a.iface),
        el('dt', {}, b.label), el('dd', {}, b.iface)));
      if (tested && m) {
        const r = diagnose(l, m);
        info.append(el('p', { class: r.ok ? 'l13-ok' : 'l13-bad' }, `${r.ok ? '✓' : '✕'} ${methodById(m).title}：${r.why}`));
      }
    } else if (device) {
      const n = nodeById(device);
      info.append(el('h4', {}, `${n.label}（${n.role}）`), el('p', {}, n.iface));
    } else {
      info.append(el('p', {}, '點一條連線，看它的需求與兩端的接口；點設備看它有哪些接口。'));
    }

    for (const [id, t] of connTiles) { t.classList.toggle('is-open', id === connector); t.setAttribute('aria-pressed', String(id === connector)); }
    clear(connInfo);
    const c = CONNECTORS.find((x) => x.id === connector);
    connInfo.classList.toggle('is-empty', !c);
    if (c) {
      const used = NODES.filter((n) => n.connectors.includes(c.id)).map((n) => n.label);
      connInfo.append(el('p', {}, el('b', {}, `${c.name}（${c.use}）：`), c.note, ` 圖上：${used.length ? used.join('、') : '沒有用到'}。`));
    } else connInfo.append(el('p', {}, '同一條線的兩端可以是不同的接頭，例如感測器端是 M12，盤內端是端子台。'));

    cards.set(selected ? choices[selected] : null, { silent: true });
    cards.setNote(selected ? '' : '先在圖上或上方的編號選一條連線。', 'info');
    const filled = LINKS.filter((l) => choices[l.id] !== null).length;
    const good = LINKS.filter((l) => okAt(l.id)).length;
    testBtn.disabled = filled < LINKS.length;
    status.textContent = tested ? (good === LINKS.length ? '六條都通了。' : `${good} 條通、${LINKS.length - good} 條不通。點紅色的連線看原因。`) : `已決定 ${filled}／${LINKS.length} 條`;
    status.className = `l13-status ${tested ? (good === LINKS.length ? 'l13-ok' : 'l13-bad') : ''}`;
  }
  paint();

  const stop = (): void => { timers.splice(0).forEach((t) => window.clearTimeout(t)); };
  return {
    destroy() { stop(); diagram.destroy(); },
    onStep(i) {
      if (complete) return;
      connBox.style.display = i === 3 ? '' : 'none';
      pickBox.style.display = i === 3 ? 'none' : '';
      if (i !== 3) connector = null;
      paint();
    },
    solve(taskId) {
      if (taskId !== 'pick-links' || complete) return;
      stop();
      for (const l of LINKS) choices[l.id] = null;
      tested = false;
      selected = null;
      paint();
      LINKS.forEach((l, i) => timers.push(window.setTimeout(() => { pickLink(l.id); cards.set(l.model); }, 300 * (i + 1))));
      timers.push(window.setTimeout(test, 300 * (LINKS.length + 2)));
    },
  };
}

export const linksScene = (host: HTMLElement, ctx: LessonContext): Scene => mapScene(host, ctx, false);
export const recapScene = (host: HTMLElement, ctx: LessonContext): Scene => mapScene(host, ctx, true);
