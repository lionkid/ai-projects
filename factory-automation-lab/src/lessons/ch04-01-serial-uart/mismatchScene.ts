import type { LessonContext } from '@/types';
import { configPanel, el, logConsole, selectField, simTitle, slider, taskChecker, type Scene } from '@/ui';
import { TimingDiagram, type TimingPoint } from '@/ui/timing';
import { formatUartConfig, STANDARD_BAUD_RATES, waveformSteps, type Parity, type UartConfig } from '@/sim/serial';
import { hex2 } from '@/sim/util';
import { baudFromPulse, edgeTimes, FACTORY_DEFAULT, isPrintable, lineWaveform, receiveLine, TC1_PORT, type LineResult } from './logic';
import { LABEL_W, panel } from './widgets';
import './lesson.css';

/** Lines that have to arrive clean in a row. */
const NEEDED = 3;
const LINE_PERIOD_MS = 700;

/**
 * Step 4. TC1 keeps sending one text line; the learner's terminal starts with the factory
 * default and has to be matched to the sender. Every line really runs through the UART model
 * with the receiver's settings, so the garbage on screen is the garbage a real terminal shows.
 */
export function mismatchScene(host: HTMLElement, ctx: LessonContext): Scene {
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const clearTimers = (): void => { for (const t of timers.splice(0)) window.clearTimeout(t); };

  const rx: UartConfig = { ...FACTORY_DEFAULT };
  let streak = 0;
  let lineNo = 0;
  let result: LineResult = receiveLine(rx);

  const check = taskChecker(ctx, { 'match-settings': () => streak >= NEEDED });

  simTitle(host, 'TC1 維護埠 → 你的終端機', '設定不明');

  const cfgPanel = configPanel(host, { title: '終端機（接收端）', subtitle: '序列埠設定', compact: true });
  const baudField = selectField(cfgPanel.body, {
    label: '鮑率 (bit/s)', value: String(rx.baud),
    options: STANDARD_BAUD_RATES.map((b) => ({ value: String(b), label: String(b) })),
    onChange: (v) => { rx.baud = Number(v); changed(); },
  });
  const dataField = selectField(cfgPanel.body, {
    label: '資料位元', value: String(rx.dataBits),
    options: [{ value: '8', label: '8' }, { value: '7', label: '7' }],
    onChange: (v) => { rx.dataBits = v === '7' ? 7 : 8; changed(); },
  });
  const parityField = selectField<Parity>(cfgPanel.body, {
    label: '同位元', value: rx.parity,
    options: [{ value: 'N', label: 'N 無' }, { value: 'E', label: 'E 偶同位' }, { value: 'O', label: 'O 奇同位' }],
    onChange: (v) => { rx.parity = v; changed(); },
  });
  const stopField = selectField(cfgPanel.body, {
    label: '停止位元', value: String(rx.stopBits),
    options: [{ value: '1', label: '1' }, { value: '2', label: '2' }],
    onChange: (v) => { rx.stopBits = v === '2' ? 2 : 1; changed(); },
  });

  const termBox = el('div', { class: 'ch0401-terminal' });
  host.appendChild(termBox);
  const terminal = logConsole(termBox, { title: '終端機畫面（TC1 每隔一會兒送出一行）', height: 132, maxLines: 40, placeholder: '等待資料…' });
  const hint = el('div', { class: 'ch0401-feedback' });
  host.appendChild(hint);

  // ------------------------------------------------------------ scope
  const scopeBox = panel(host, '示波器：這條線上一行資料的開頭');
  const wave = lineWaveform();
  const T = 1 / TC1_PORT.baud;
  const VIEW: [number, number] = [-1.5 * T, 23.5 * T];
  const scope = new TimingDiagram(scopeBox, {
    lanes: [{ id: 'line', label: '線路', kind: 'digital', height: 40 }, { id: 'rx', label: '解讀', kind: 'bus', height: 26, color: '--accent' }],
    timeUnit: 'µs', labelWidth: LABEL_W, range: VIEW, title: '線路波形與接收端的解讀',
  });
  scope.setData('line', [[VIEW[0], true], ...waveformSteps(wave, 0, VIEW[1]).map(([t, v]): TimingPoint => [t, v === 1])]);
  const edges = edgeTimes(wave, 0, VIEW[1]);
  let a = 0;
  let b = 1;
  const cursors = el('div', { class: 'fa-controls compact' });
  scopeBox.appendChild(cursors);
  const fmtEdge = (i: number): string => `第 ${Math.round(i) + 1} 個邊緣`;
  const sliderA = slider(cursors, { label: '游標 A', min: 0, max: edges.length - 1, step: 1, value: a, format: fmtEdge, onInput: (v) => { a = Math.round(v); drawCursors(); } });
  const sliderB = slider(cursors, { label: '游標 B', min: 0, max: edges.length - 1, step: 1, value: b, format: fmtEdge, onInput: (v) => { b = Math.round(v); drawCursors(); } });
  const measure = el('div', { class: 'ch0401-readout' });
  scopeBox.appendChild(measure);
  scopeBox.appendChild(el('div', { class: 'fa-note' }, '「解讀」那一列是接收端依目前設定切出來的字元（十六進位與對應的字）；有 ✗ 的是它自己也發現不對的。'));

  function drawCursors(): void {
    scope.setMarkers([{ t: edges[a], label: 'A', color: '--warn' }, { t: edges[b], label: 'B', color: '--series-4' }]);
    const dt = Math.abs(edges[b] - edges[a]);
    if (dt <= 0) { measure.replaceChildren('把兩個游標放在同一個脈波的兩側。'); return; }
    const rate = 1 / dt;
    const std = baudFromPulse(dt, STANDARD_BAUD_RATES);
    measure.replaceChildren('Δt = ', el('b', {}, `${(dt * 1e6).toFixed(1)} µs`), '　1 ÷ Δt = ', el('b', {}, `${Math.round(rate)} bit/s`),
      el('span', { class: std ? 'fa-pill accent' : 'fa-pill muted' }, std ? `標準鮑率 ${std}` : '不是標準鮑率'));
  }

  function drawInterpretation(): void {
    const pts: TimingPoint[] = [[VIEW[0], null]];
    const cs = result.chars.filter((c) => c.startTime < VIEW[1]);
    cs.forEach((c, i) => {
      const end = Math.min(c.endTime, i + 1 < cs.length ? cs[i + 1].startTime : Infinity);
      const bad = c.parityError || c.framingError;
      pts.push([c.startTime, `${hex2(c.value)}${bad ? ' ✗' : isPrintable(c.value) ? ` ${String.fromCharCode(c.value)}` : ''}`]);
      if (i + 1 >= cs.length || cs[i + 1].startTime > end) pts.push([end, null]);
    });
    scope.setData('rx', pts);
  }

  // ------------------------------------------------------------ behaviour
  function errorText(r: LineResult): string {
    const parts: string[] = [];
    if (r.framingErrors) parts.push(`框錯誤 ${r.framingErrors}`);
    if (r.parityErrors) parts.push(`同位錯誤 ${r.parityErrors}`);
    return parts.join('、');
  }

  function showStatus(): void {
    cfgPanel.setStatus(`連續正確 ${Math.min(streak, NEEDED)} / ${NEEDED}`, streak >= NEEDED ? 'ok' : streak > 0 ? 'accent' : 'muted');
    let tone = 'warn';
    let text: string;
    if (result.ok) {
      tone = 'ok';
      text = rx.stopBits === TC1_PORT.stopBits
        ? `每個字元都對，也沒有任何錯誤旗標：兩端都是 ${formatUartConfig(rx)}。`
        : '每個字元都對。不過停止位元其實和對方不同（對方只送 1 個）：多數 UART 接收時只檢查第一個停止位元，所以不會報錯。設定表上還是該寫成一致。';
    } else if (result.sameBytes) {
      text = `字都對了，鮑率沒問題；但接收端回報${errorText(result)}：一個字元裡的位元數或同位元和對方不一樣。`;
    } else {
      text = `整行都是亂碼（${errorText(result) || '字元數也不對'}）：先懷疑鮑率。用示波器量最窄的脈波，它就是一個位元的時間。`;
    }
    hint.className = `ch0401-feedback ${tone}`;
    hint.textContent = text;
  }

  function changed(): void {
    streak = 0;
    result = receiveLine(rx);
    terminal.log(`— 設定改為 ${formatUartConfig(rx)} —`, { level: 'muted' });
    drawInterpretation();
    showStatus();
  }

  function receive(): void {
    lineNo++;
    const err = errorText(result);
    if (result.ok) { streak++; terminal.log(`${result.text}   ✓`, { level: 'ok', t: `#${lineNo}` }); }
    else { streak = 0; terminal.log(`${result.text}   ${result.sameBytes ? '⚠' : '✗'} ${err}`, { level: result.sameBytes ? 'warn' : 'error', t: `#${lineNo}` }); }
    showStatus();
    check();
  }

  drawInterpretation();
  drawCursors();
  showStatus();
  const ticker = window.setInterval(receive, LINE_PERIOD_MS);

  return {
    destroy() { clearTimers(); window.clearInterval(ticker); scope.destroy(); },
    solve(taskId) {
      if (taskId !== 'match-settings') return;
      clearTimers();
      // Measure first, the way it is done at the machine: the narrowest pulse is one bit.
      later(150, () => { sliderA.set(1); sliderB.set(2); a = 1; b = 2; drawCursors(); });
      later(500, () => baudField.set(String(TC1_PORT.baud)));
      later(850, () => parityField.set(TC1_PORT.parity));
      later(1000, () => {
        if (rx.dataBits !== TC1_PORT.dataBits) dataField.set(String(TC1_PORT.dataBits));
        if (rx.stopBits !== TC1_PORT.stopBits) stopField.set(String(TC1_PORT.stopBits));
      });
    },
  };
}
