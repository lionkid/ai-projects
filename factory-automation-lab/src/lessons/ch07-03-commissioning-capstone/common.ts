/** Views shared by several scenes: the running line, the network drawing, the "already done" notice. */
import { button, controlPanel, cssVar, el, note, presetChips, readout, row, statusPill } from '@/ui';
import { ProcessScene, drawConveyor, drawMotor, drawStackLight, drawTag } from '@/ui/processGraphics';
import { NetDiagram } from '@/ui/netDiagram';
import type { TraceEvent } from '@/sim/net';
import { STAGE_NAME, bottleOk, type BuildStage, type Station } from './station';
import './lesson.css';

/** Tell the learner which earlier stages were completed for them (nothing when they did it all). */
export function autoNotice(host: HTMLElement, stages: BuildStage[]): void {
  if (stages.length) note(host, `前面的「${stages.map((s) => STAGE_NAME[s]).join('、')}」在這次模擬裡還沒有做完（或剛按過重置），先以正確狀態建立，你可以直接從這一步開始。`);
}

export interface LineView {
  /** Run the simulation fast until `until` holds or `maxSimS` seconds have been simulated. */
  fastForward(until: () => boolean, maxSimS: number): Promise<void>;
  panel: HTMLElement;
  /** Read-out row under the drawing: scenes may add a pill. */
  info: HTMLElement;
  destroy(): void;
}

export interface LineViewOpts {
  onFrame?: () => void;
  /** PLC start/stop buttons, the keypad of the drive, or none. */
  controls: 'plc' | 'keypad' | 'none';
  /** Result strip of the latest bottles. */
  strip?: boolean;
  /** Clear the belt and restart the PLC. */
  restart?: boolean;
}

export function lineView(host: HTMLElement, st: Station, o: LineViewOpts): LineView {
  const LEFT = 48, RIGHT = 42, BELOW = 76, BELT_W = 0.34;
  const span = st.line.lengthM + 0.45 * BELT_W;
  const pxPerM = Math.max(44, ((host.clientWidth || 640) - LEFT - RIGHT) / span);
  const above = 0.42 * pxPerM + 50;
  let speed = 1, boost = 0, boostLeft = 0, frame = 0, angle = 0;
  let until: (() => boolean) | null = null, resolve: (() => void) | null = null;

  const endBoost = () => { boost = 0; until = null; resolve?.(); resolve = null; };
  const scene = new ProcessScene(host, {
    height: Math.round(above + BELOW),
    world: { xmin: -LEFT / pxPerM, xmax: span + RIGHT / pxPerM, ymin: -BELOW / pxPerM, ymax: above / pxPerM },
    onFrame(dt) {
      if (boost > 0) {
        // Half-second slices, so the goal is noticed soon after it is reached.
        for (let left = dt * boost; left > 0 && boost > 0; left -= 0.5) {
          const slice = Math.min(left, 0.5);
          st.advance(slice);
          boostLeft -= slice;
          if (until?.() || boostLeft <= 0) endBoost();
        }
      } else st.advance(dt * speed);
      angle += dt * st.vfd.state.motorRpm / 60;
      o.onFrame?.();
      if (++frame % 6 === 0) refresh();
    },
    draw(cv) {
      const s = st.vfd.state, u = 1 / cv.scale, line = st.line, moving = Math.abs(s.motorRpm) > 1;
      cv.line([-24 * u, -7 * u], [-24 * u, -58 * u], { color: '--dev-stroke', width: 1.5 });
      drawConveyor(cv, { x: 0, y: 0, length: line.lengthM, width: BELT_W, beltPhase: line.travel, items: line.items, sensors: line.sensors, pusher: line.pushers, running: moving });
      drawMotor(cv, { x: -24 * u, y: -7 * u, running: moving, angle, fault: !!s.fault, shaft: 'right' });
      drawTag(cv, { x: -44 * u, y: -58 * u, align: 'left', text: `VFD1 ${s.outputHz.toFixed(1)} Hz`, tone: s.status === 'running' ? 'ok' : 'neutral' });
      drawStackLight(cv, { x: span + 20 * u, y: -37 * u, red: false, amber: false, green: st.dev.h1.lit });
      const font = `600 11px ${cssVar('--font')}`;
      for (const it of line.items) {
        const b = st.bottles.find((x) => x.id === it.id);
        if (b) cv.text([it.x + 0.1, 0.42], String(b.n), { font, dy: -12, align: 'center', color: b.n % 3 === 0 ? '--warn' : '--fg-muted' });
      }
    },
  });

  const info = el('div', { class: 'fa-inline' });
  host.appendChild(info);
  const rCount = readout(info, { label: 'PLC 已檢查', minWidth: '3ch' });
  const rReject = readout(info, { label: 'PLC 剔除', minWidth: '3ch' });
  const rPassed = readout(info, { label: '實際經過 B3', minWidth: '3ch' });
  const valve = statusPill(info, { text: 'Y2 釋放' });
  const strip = el('div', { class: 'cap-strip', 'aria-label': '最近 12 支瓶子的去向' });
  if (o.strip) host.appendChild(strip);

  const panel = controlPanel(host);
  const r = row(panel);
  if (o.controls === 'plc') {
    button(r, { label: 'S1 啟動', variant: 'primary', onClick: () => st.pressStart() });
    button(r, { label: 'S2 停止', onClick: () => st.pressStop() });
  } else if (o.controls === 'keypad') {
    button(r, { label: '面板 RUN（25 Hz）', variant: 'primary', onClick: () => { st.keypadRun = true; } });
    button(r, { label: '面板 STOP', onClick: () => { st.keypadRun = false; } });
  }
  if (o.restart) button(r, { label: '清空輸送帶並重啟 PLC', onClick: () => { st.restartLine(); refresh(); } });
  presetChips(r, [{ label: '1×', apply: () => { speed = 1; } }, { label: '4×', apply: () => { speed = 4; } }], { label: '時間' }).highlight(0);

  let stripKey = '';
  function refresh(): void {
    rCount.set(String(st.count));
    rReject.set(String(st.plc.tags.num('RejectCount')));
    rPassed.set(String(st.bottles.length));
    valve.set(st.dev.y2.energized ? 'Y2 推出' : 'Y2 釋放', st.dev.y2.energized ? 'accent' : 'muted');
    if (!o.strip) return;
    const last = st.bottles.filter((b) => b.fate !== null).slice(-12);
    const key = last.map((b) => `${b.n}${b.fate}`).join();
    if (key === stripKey && strip.childElementCount) return;
    stripKey = key;
    strip.replaceChildren(...(last.length
      ? last.map((b) => el('span', { class: `cap-chip ${bottleOk(b) ? 'ok' : 'bad'}` }, `${b.n} ${b.fate === 'pushed' ? '推出' : '通過'} ${bottleOk(b) ? '✓' : '✗'}`))
      : [el('span', { class: 'cap-empty' }, '瓶子離開輸送帶後，這裡會列出每一支的去向。')]));
  }
  refresh();
  return {
    panel, info,
    fastForward(cond, maxSimS) {
      endBoost();
      return new Promise<void>((done) => { until = cond; boostLeft = maxSimS; boost = 24; resolve = done; });
    },
    destroy() { endBoost(); scene.destroy(); },
  };
}

export interface NetView { refresh(): void; destroy(): void; diagram: NetDiagram }

/** The network of the station; replays the frames of `latest()` every few seconds. */
export function netView(host: HTMLElement, st: Station, latest: () => TraceEvent[], label: string): NetView {
  const d = new NetDiagram(host, { width: 640, height: 290, ariaLabel: '分揀站的網路圖' });
  d.addZone({ id: 'ot', label: '控制網路 192.168.10.0/24', x: 6, y: 6, w: 440, h: 278, tone: 'accent' })
    .addZone({ id: 'it', label: '辦公網路 10.20.0.0/24', x: 456, y: 6, w: 178, h: 278, tone: 'muted' })
    .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 215, y: 150, ports: 8 })
    .addNode({ id: 'scada1', kind: 'server', label: 'SCADA1', sublabel: st.scadaHost.ip, x: 105, y: 62, size: 40, labelSide: 'right' })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: st.plcHost.ip, x: 105, y: 225, size: 40 })
    .addNode({ id: 'edge1', kind: 'gateway', label: 'EDGE1 邊緣閘道', sublabel: st.edgeHost.ip, x: 300, y: 225, size: 40 })
    .addNode({ id: 'r1', kind: 'router', label: 'R1', x: 450, y: 150, ports: ['ot', 'it'] })
    .addNode({ id: 'broker1', kind: 'broker', label: 'BROKER1', sublabel: st.brokerHost.ip, x: 560, y: 225, size: 40 })
    .addLink({ id: 'l-plc', a: 'sw1:1', b: 'plc1' })
    .addLink({ id: 'l-scada', a: 'sw1:2', b: 'scada1' })
    .addLink({ id: 'l-edge', a: 'sw1:3', b: 'edge1' })
    .addLink({ id: 'l-up', a: 'sw1:8', b: 'r1:ot' })
    .addLink({ id: 'l-broker', a: 'r1:it', b: 'broker1' });
  let busy = false, dead = false;
  const timer = window.setInterval(() => {
    const events = latest();
    if (busy || !events.length) return;
    busy = true;
    void d.playTrace(events, { speed: 1.4, label: () => label, maxSteps: 14 }).then(() => { busy = false; if (!dead) d.clearMarks(); });
  }, 2500);
  const refresh = () => { d.updateNode('plc1', { sublabel: st.plcHost.ip }); d.syncFromNetwork(st.net); };
  refresh();
  return { diagram: d, refresh, destroy() { dead = true; window.clearInterval(timer); d.stop(); d.destroy(); } };
}
