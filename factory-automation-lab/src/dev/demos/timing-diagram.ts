/**
 * Gallery demo: TimingDiagram.
 * 1. Streaming: a physical input, the PLC's input image and the physical output over slow scans
 *    (a pulse shorter than a scan is missed).
 * 2. Streaming with an analog lane: the standard timers TON / TOF / TP.
 * 3. Static and annotated: one UART character with its bit cells.
 */
import type { DevDemo } from '@/app/devGallery';
import { el, simTitle, button, select, toggle, note, createLoop, controlPanel, row, readout } from '@/ui';
import { TimingDiagram } from '@/ui/timing';
import type { TimingMarker, TimingPoint, TimingSpan } from '@/ui/timing';
import { PlcRuntime, ld, TON, TOF, TP } from '@/sim/plc';

const demo: DevDemo = {
  title: '時序圖 TimingDiagram',
  mount(host) {
    // ------------------------------------------------------------ 1. scan cycle
    simTitle(host, '掃描週期與 I/O 映像（串流）', 'push() + window');
    const plc = new PlcRuntime({
      tags: [
        { name: 'Button', type: 'BOOL', kind: 'input', address: '%I0.0' },
        { name: 'Lamp', type: 'BOOL', kind: 'output', address: '%Q0.0' },
      ],
    });
    plc.load('main', ld('Button => Lamp'));
    let scanS = 0.4;
    let t = 0;
    let nextScan = 0;
    let scanNo = 0;
    let held = false;
    let pulse: { t0: number; t1: number } | null = null;
    let level = false;
    let riseAt = 0;
    let seen = false;
    let auto = true;
    let missed = 0;
    let spans: TimingSpan[] = [];

    const panel = controlPanel(host);
    const r1 = row(panel);
    const hold = button(r1, { label: '按住輸入', title: '按住期間實體輸入為 TRUE', onClick: () => {} });
    const press = (on: boolean): void => { held = on; hold.classList.toggle('primary', on); };
    hold.addEventListener('pointerdown', () => press(true));
    hold.addEventListener('pointerup', () => press(false));
    hold.addEventListener('pointerleave', () => press(false));
    hold.addEventListener('keydown', (ev) => { if (ev.key === ' ' || ev.key === 'Enter') press(true); });
    hold.addEventListener('keyup', () => press(false));
    hold.addEventListener('blur', () => press(false));
    // A short pulse starts just after an input read and ends before the next one: it cannot be seen.
    button(r1, { label: '短脈波（0.4 個掃描）', onClick: () => { pulse = { t0: nextScan + 0.15 * scanS, t1: nextScan + 0.55 * scanS }; } });
    button(r1, { label: '長脈波（1.6 個掃描）', onClick: () => { pulse = { t0: t + 0.02, t1: t + 0.02 + 1.6 * scanS }; } });
    toggle(r1, { label: '自動產生脈波', value: true, onChange: (v) => { auto = v; } });
    select(r1, {
      label: '掃描時間', value: '400',
      options: [{ value: '200', label: '200 ms' }, { value: '400', label: '400 ms' }, { value: '1000', label: '1000 ms' }],
      onChange: (v) => { scanS = Number(v) / 1000; plc.scanMs = Number(v); },
    });
    const missedOut = readout(r1, { label: '漏掉的脈波', minWidth: '3ch' });
    missedOut.set(0, 0);
    button(r1, {
      label: '清除', small: true, variant: 'ghost',
      onClick: () => {
        scan.clear(); spans = []; scan.setSpans([]);
        missed = 0; missedOut.set(0, 0);
        t = 0; nextScan = 0; scanNo = 0; pulse = null; level = false; seen = false; riseAt = 0;
        plc.reset(); plc.setInput('Button', false);
      },
    });
    plc.scanMs = scanS * 1000;

    const scan = new TimingDiagram(host, {
      title: '實體輸入、輸入映像與實體輸出',
      lanes: [
        { id: 'phys', label: '實體輸入', kind: 'digital', color: '--series-1' },
        { id: 'img', label: '輸入映像', kind: 'digital', color: '--series-2' },
        { id: 'out', label: '實體輸出', kind: 'digital', color: '--ok' },
        { id: 'scan', label: '掃描', kind: 'bus', color: '--fg-muted', format: (v) => `#${v}` },
      ],
      window: 6,
    });
    note(host, '每次掃描開始時 PLC 才把實體輸入複製到輸入映像，掃描結束時才把結果寫到實體輸出：輸出最多會晚兩個掃描時間，比掃描還短的脈波可能完全沒被讀到（紅色區段）。把滑鼠移到圖上可以讀出各訊號在該時刻的值。');

    /** Advance the scan-cycle model to time `to`, stopping at every edge and scan boundary on the way. */
    const advanceScan = (to: number): void => {
      while (t < to) {
        let te = Math.min(to, nextScan > t ? nextScan : to);
        if (pulse && pulse.t0 > t) te = Math.min(te, pulse.t0);
        if (pulse && pulse.t1 > t) te = Math.min(te, pulse.t1);
        t = te;
        if (pulse && t >= pulse.t1) pulse = null;
        const now = held || (pulse !== null && t >= pulse.t0);
        if (now !== level) {
          level = now;
          if (level) { riseAt = t; seen = false; } else if (!seen) {
            missed++;
            missedOut.set(missed, 0);
            spans = [...spans.filter((s) => s.t1 > t - 8), { lane: 'phys', t0: riseAt, t1: t, label: '漏', color: '--danger' }];
            scan.setSpans(spans);
          }
          plc.setInput('Button', level);
          scan.push(t, { phys: level });
        }
        if (t >= nextScan) {
          // The scan that started one period ago ends here (outputs are written), the next one starts (inputs are read).
          if (scanNo > 0) { plc.execute(); plc.writeOutputs(); }
          plc.readInputs();
          scanNo++;
          if (level) seen = true;
          scan.push(t, { phys: level, img: plc.tags.bool('Button'), out: plc.getOutput('Lamp') === true, scan: scanNo });
          nextScan = t + scanS;
          if (auto && !pulse && !held) {
            if (scanNo % 7 === 2) pulse = { t0: t + 0.3 * scanS, t1: t + 1.9 * scanS };
            else if (scanNo % 7 === 5) pulse = { t0: t + 0.15 * scanS, t1: t + 0.55 * scanS };
          }
        }
      }
      scan.push(t, { phys: level });
    };

    // ------------------------------------------------------------ 2. timers
    simTitle(host, '計時器的時序（類比＋數位）', 'analog lane');
    const PT = 1000;
    let kind: 'TON' | 'TOF' | 'TP' = 'TON';
    let block: TON | TOF | TP = new TON();
    let tt = 0;
    let acc = 0;
    let markers: TimingMarker[] = [];
    const r2 = row(controlPanel(host));
    select(r2, {
      label: '功能塊', value: 'TON',
      options: [{ value: 'TON', label: 'TON 通電延遲' }, { value: 'TOF', label: 'TOF 斷電延遲' }, { value: 'TP', label: 'TP 脈波' }],
      onChange: (v) => {
        kind = v;
        block = v === 'TON' ? new TON() : v === 'TOF' ? new TOF() : new TP();
        markers = [...markers.filter((m) => m.t > tt - 10), { t: tt, label: v }];
        timers.setMarkers(markers);
      },
    });
    r2.appendChild(el('span', { class: 'muted' }, 'PT = T#1s，IN 依固定節奏變化'));
    const timers = new TimingDiagram(host, {
      title: '計時器功能塊的 IN、ET、Q',
      lanes: [
        { id: 'in', label: 'IN', kind: 'digital', color: '--series-1' },
        { id: 'et', label: 'ET', kind: 'analog', range: [0, PT], unit: 'ms', color: '--series-4', height: 54, format: (v) => `${Math.round(Number(v))} ms` },
        { id: 'q', label: 'Q', kind: 'digital', color: '--ok' },
      ],
      window: 8,
    });
    /** IN pattern, period 4.4 s: on 1.6 s, off 0.8 s, on 0.5 s (shorter than PT), off 1.5 s. */
    const inputAt = (time: number): boolean => { const p = time % 4.4; return p < 1.6 || (p >= 2.4 && p < 2.9); };
    const advanceTimers = (dt: number): void => {
      acc += dt;
      while (acc >= 0.01) {
        acc -= 0.01;
        tt += 0.01;
        const input = inputAt(tt);
        block.update({ IN: input, PT }, 10);
        timers.push(tt, { in: input, et: block.ET, q: block.Q });
      }
    };
    void kind;

    // ------------------------------------------------------------ 3. UART character
    simTitle(host, 'UART 字元的位元格（靜態、有標註）', 'setData + setSpans + setMarkers');
    const r3 = row(controlPanel(host));
    let ch = 'A';
    let baud = 9600;
    let parity: 'N' | 'E' | 'O' = 'N';
    select(r3, { label: '字元', value: 'A', options: ['A', 'U', 'z', '0', '\r'].map((c) => ({ value: c, label: c === '\r' ? 'CR (0x0D)' : `'${c}' (0x${c.charCodeAt(0).toString(16).toUpperCase()})` })), onChange: (v) => { ch = v; buildUart(); } });
    select(r3, { label: '鮑率', value: '9600', options: ['9600', '19200', '115200'].map((b) => ({ value: b, label: `${b} bps` })), onChange: (v) => { baud = Number(v); buildUart(); } });
    select<'N' | 'E' | 'O'>(r3, { label: '同位', value: 'N', options: [{ value: 'N', label: '無 (8N1)' }, { value: 'E', label: '偶 (8E1)' }, { value: 'O', label: '奇 (8O1)' }], onChange: (v) => { parity = v; buildUart(); } });
    const bitTime = readout(r3, { label: '位元時間', unit: 'µs', minWidth: '6ch' });
    const uart = new TimingDiagram(host, {
      title: 'UART 字元波形',
      lanes: [
        { id: 'tx', label: 'TX (TTL)', kind: 'digital', color: '--series-1', height: 40 },
        { id: 'v', label: 'RS-232 電壓', kind: 'analog', step: true, range: [-12, 12], unit: 'V', color: '--series-3', height: 52 },
        { id: 'data', label: '資料', kind: 'bus', color: '--series-2' },
      ],
      timeUnit: 'µs',
    });
    const buildUart = (): void => {
      const T = 1 / baud;
      const code = ch.charCodeAt(0);
      const bits: { label: string; level: boolean }[] = [{ label: 'Start', level: false }];
      let ones = 0;
      for (let i = 0; i < 8; i++) {
        const b = ((code >> i) & 1) === 1;
        if (b) ones++;
        bits.push({ label: `D${i}=${b ? 1 : 0}`, level: b });
      }
      if (parity !== 'N') {
        const p = parity === 'E' ? ones % 2 === 1 : ones % 2 === 0;
        bits.push({ label: `P=${p ? 1 : 0}`, level: p });
      }
      bits.push({ label: 'Stop', level: true });
      const tx: TimingPoint[] = [[-1.5 * T, true], ...bits.map((b, i): TimingPoint => [i * T, b.level]), [bits.length * T, true]];
      const end = bits.length * T;
      uart.setData('tx', tx);
      uart.setData('v', tx.map(([time, lv]): TimingPoint => [time, lv ? -6 : 6])); // RS-232: logic 1 (mark) is the negative voltage
      const text = `0x${code.toString(16).toUpperCase().padStart(2, '0')}${code >= 0x20 ? ` '${ch}'` : ''}`;
      uart.setData('data', [[-1.5 * T, null], [T, text], [9 * T, null]]);
      uart.setSpans([
        ...bits.map((b, i): TimingSpan => ({ lane: 'tx', t0: i * T, t1: (i + 1) * T, label: b.label })),
        { t0: T, t1: 9 * T, label: '8 個資料位元，LSB 先送', color: '--series-2' },
      ]);
      uart.setMarkers([{ t: 0, label: '起始' }, { t: end, label: '結束' }]);
      uart.setRange(-1.5 * T, end + 1.5 * T);
      bitTime.set(T * 1e6, 1);
    };
    buildUart();
    note(host, '閒置時線路為 1；起始位元把線路拉到 0，接著由 LSB 開始送 8 個資料位元，最後是停止位元。RS-232 的電壓是反相的：邏輯 1 是負電壓。');

    const loop = createLoop((dt) => {
      advanceScan(t + dt);
      advanceTimers(dt);
    });
    loop.start();
    return () => { loop.stop(); scan.destroy(); timers.destroy(); uart.destroy(); };
  },
};

export default demo;
