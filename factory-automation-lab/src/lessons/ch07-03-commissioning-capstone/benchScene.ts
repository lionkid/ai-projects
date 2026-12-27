/** Steps 1 and 2: wire B3 and Y2 to the PLC I/O, then check every point before any program exists. */
import type { LessonContext } from '@/types';
import { button, el, simTitle, statusPill, taskChecker, type PillHandle, type Scene } from '@/ui';
import { WiringLab } from '@/ui/wiringLab';
import { autoNotice } from './common';
import { FIXED_WIRES, REF_WIRES, fieldDevices, verifyWiring, type Station } from './station';

interface Point { addr: string; what: string; action: string; on: () => boolean; proof: () => boolean; toggle: () => void }

export function benchScene(host: HTMLElement, ctx: LessonContext, st: Station): Scene {
  const notice = el('div', {});
  host.appendChild(notice);
  simTitle(host, '分揀站 I/O 接線', 'WiringLab');
  const lab = new WiringLab(host, { width: 696, height: 420, minWidth: 560, multimeter: true });
  const f = fieldDevices();
  lab.batch(() => {
    lab.add(f.g1, { x: 222, y: 6, title: 'G1 電源', side: 'bottom' });
    lab.add(f.b3, { x: 10, y: 6, title: 'B3 光電感測器', targetLabel: '瓶子' });
    lab.add(f.s1, { x: 10, y: 160, title: 'S1 啟動', side: 'right', color: 'green' });
    lab.add(f.s2, { x: 10, y: 296, title: 'S2 停止', side: 'right', color: 'red' });
    lab.add(f.di, { x: 250, y: 206, title: 'PLC1 輸入', labels: { I0: 'I0.0', I1: 'I0.1', I2: 'I0.2' } });
    lab.add(f.dq, { x: 404, y: 206, title: 'PLC1 輸出', labels: { Q0: 'Q0.0', Q1: 'Q0.1' } });
    lab.add(f.y2, { x: 560, y: 90, title: 'Y2 推桿閥', side: 'left' });
    lab.add(f.h1, { x: 560, y: 296, title: 'H1 運轉燈', side: 'left', color: 'green' });
    for (const [a, b] of FIXED_WIRES) lab.wire(a, b, { fixed: true });
  });

  let step = 0;
  let sensorSeen = false, valveSeen = false;
  const timers: number[] = [];
  const later = (ms: number, fn: () => void) => { timers.push(window.setTimeout(fn, ms)); };
  const stopTimers = () => { timers.splice(0).forEach((t) => window.clearTimeout(t)); };

  // ---- I/O check list
  const input = (d: { detecting?: boolean; actuated?: boolean }, key: 'detecting' | 'actuated') => () => { d[key] = !d[key]; lab.update(); };
  const points: Point[] = [
    { addr: 'I0.0', what: 'B3 檢查位', action: '擋住／移開', on: () => f.di.channelOn(0), proof: () => true, toggle: input(f.b3, 'detecting') },
    { addr: 'I0.1', what: 'S1 啟動（NO）', action: '按下／放開', on: () => f.di.channelOn(1), proof: () => true, toggle: input(f.s1, 'actuated') },
    { addr: 'I0.2', what: 'S2 停止（NC）', action: '按下／放開', on: () => f.di.channelOn(2), proof: () => true, toggle: input(f.s2, 'actuated') },
    { addr: 'Q0.0', what: 'Y2 推桿閥', action: '強制 ON／OFF', on: () => f.dq.output(0), proof: () => f.y2.energized === f.dq.output(0), toggle: () => { f.dq.setOutput(0, !f.dq.output(0)); lab.update(); } },
    { addr: 'Q0.1', what: 'H1 運轉燈', action: '強制 ON／OFF', on: () => f.dq.output(1), proof: () => f.h1.lit === f.dq.output(1), toggle: () => { f.dq.setOutput(1, !f.dq.output(1)); lab.update(); } },
  ];
  const seen = points.map(() => ({ on: false, off: false }));
  const sheet = el('div', { class: 'fa-table-wrap' });
  const pills: { now: PillHandle; on: PillHandle; off: PillHandle }[] = [];
  const body = el('tbody', {});
  points.forEach((p) => {
    const act = el('td', {}), now = el('td', {}), on = el('td', {}), off = el('td', {});
    button(act, { label: p.action, small: true, onClick: p.toggle });
    pills.push({ now: statusPill(now, { text: 'OFF' }), on: statusPill(on, { text: '—' }), off: statusPill(off, { text: '—' }) });
    body.appendChild(el('tr', {}, el('td', {}, el('b', {}, p.addr)), el('td', {}, p.what), act, now, on, off));
  });
  sheet.append(el('table', { class: 'fa-table' },
    el('thead', {}, el('tr', {}, ...['點位', '設備', '測試動作', '目前', 'ON 已確認', 'OFF 已確認'].map((t) => el('th', {}, t)))), body));
  host.appendChild(sheet);

  const check = taskChecker(ctx, {
    'wire-io': () => step === 0 && sensorSeen && valveSeen && verifyWiring(lab.userWires()),
    'io-check': () => step === 1 && seen.every((s) => s.on && s.off),
  });
  lab.onSolved = () => {
    if (f.b3.detecting && f.di.channelOn(0)) sensorSeen = true;
    if (f.dq.output(0) && f.y2.energized) valveSeen = true;
    points.forEach((p, i) => {
      const on = p.on(), good = p.proof();
      if (step === 1 && good) seen[i][on ? 'on' : 'off'] = true;
      pills[i].now.set(good ? (on ? 'ON' : 'OFF') : '致動器沒反應', good ? (on ? 'ok' : 'muted') : 'danger');
      pills[i].on.set(seen[i].on ? '✓' : '—', seen[i].on ? 'ok' : 'muted');
      pills[i].off.set(seen[i].off ? '✓' : '—', seen[i].off ? 'ok' : 'muted');
    });
    check();
  };
  lab.onChange = (kind) => {
    if (kind !== 'wire') return;
    // New wiring needs a new test.
    sensorSeen = valveSeen = false;
    seen.forEach((s) => { s.on = s.off = false; });
    st.setWires(lab.userWires());
    lab.update();
  };

  function rest(): void {
    f.b3.detecting = f.s1.actuated = f.s2.actuated = false;
    f.dq.setOutput(0, false); f.dq.setOutput(1, false);
    if (f.g1.tripped) f.g1.reset();
    f.dq.resetFaults();
  }

  return {
    destroy() { stopTimers(); lab.destroy(); },
    onStep(i) {
      stopTimers();
      step = i;
      notice.replaceChildren();
      autoNotice(notice, st.enter(i === 0 ? 1 : 2));
      rest();
      sensorSeen = valveSeen = false;
      seen.forEach((s) => { s.on = s.off = false; });
      sheet.style.display = i === 0 ? 'none' : '';
      lab.setUserWires(st.wires);
      lab.update();
    },
    solve(id) {
      stopTimers();
      rest();
      lab.setTool('wire');
      if (id === 'wire-io') {
        lab.clearUserWires();
        sensorSeen = valveSeen = false;
        REF_WIRES.forEach(([a, b], k) => later(280 * (k + 1), () => { lab.wire(a, b); st.setWires(lab.userWires()); }));
        later(1800, () => { f.b3.detecting = true; lab.update(); });
        later(2500, () => { f.b3.detecting = false; f.dq.setOutput(0, true); lab.update(); });
        later(3400, () => { f.dq.setOutput(0, false); lab.update(); });
      } else {
        lab.setUserWires(REF_WIRES);
        st.setWires(REF_WIRES);
        // One point at a time: on, look, off, look.
        points.forEach((p, k) => { later(200 + 700 * k, p.toggle); later(550 + 700 * k, p.toggle); });
      }
    },
  };
}
