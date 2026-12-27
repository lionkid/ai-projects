import type { LessonContext } from '@/types';
import { button, dataTable, el, selectField, simTitle, taskChecker, textField, type Scene } from '@/ui';
import { TimingDiagram, type TimingSpan } from '@/ui/timing';
import { describeUartChar, formatUartConfig, type Parity, type UartBitCell, type UartConfig } from '@/sim/serial';
import { hex2 } from '@/sim/util';
import { caughtByParity, charLabel, isPrintable, noisyCells, sendWithNoise, slippedThrough, type NoiseResult } from './logic';
import { bitStrip, charTrace, LABEL_W } from './widgets';
import './lesson.css';

interface LogRow { n: number; hit: string; result: NoiseResult }

const ones = (v: number): number => v.toString(2).replace(/0/g, '').length;

/**
 * Step 3. The learner decides which bit cells the noise inverts, sends the character and sees
 * what a receiver with a parity check makes of it.
 */
export function parityScene(host: HTMLElement, ctx: LessonContext): Scene {
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const clearTimers = (): void => { for (const t of timers.splice(0)) window.clearTimeout(t); };

  let byte = 0x41;
  const cfg: UartConfig = { baud: 9600, dataBits: 8, parity: 'E', stopBits: 1 };
  /** Indices of the bit cells (0 = start bit) the noise inverts. */
  const flips = new Set<number>();
  let last: NoiseResult | null = null;
  let sentCount = 0;
  const rows: LogRow[] = [];

  const check = taskChecker(ctx, {
    'catch-error': () => caughtByParity(last),
    'sneak-error': () => slippedThrough(last),
  });

  const title = simTitle(host, '同位元：抓得到什麼、漏掉什麼', formatUartConfig(cfg));
  const badge = title.querySelector('.badge');

  const controls = el('div', { class: 'ch0401-row' });
  host.appendChild(controls);
  textField(controls, {
    label: '要送的字元', value: 'A', maxLength: 1, mono: true, width: '6ch',
    validate: (v) => (v.length === 1 && isPrintable(v.charCodeAt(0)) ? null : '請輸入一個半形英數字或符號'),
    onInput: (v) => {
      const t = v.trim();
      if (t.length === 1 && isPrintable(t.charCodeAt(0))) { byte = t.charCodeAt(0); refresh(); }
    },
  });
  const parityField = selectField<Parity>(controls, {
    label: '同位元', value: cfg.parity,
    options: [{ value: 'E', label: 'E 偶同位' }, { value: 'O', label: 'O 奇同位' }, { value: 'N', label: 'N 無' }],
    onChange: (v) => { cfg.parity = v; flips.clear(); refresh(); },
  });

  const info = el('div', { class: 'ch0401-info' });
  host.appendChild(info);
  const diagram = new TimingDiagram(host, {
    lanes: [{ id: 'tx', label: '送出', kind: 'digital', height: 34 }, { id: 'line', label: '線路上', kind: 'digital', height: 34, color: '--fg-muted' }],
    timeUnit: 'ms', labelWidth: LABEL_W, title: '送出的波形與受雜訊干擾後的波形',
  });
  const strip = bitStrip(host);
  host.appendChild(el('div', { class: 'fa-note' }, '點資料位元或 P 的格子，讓雜訊把線路上的那個位元打反（再點一次復原），然後按「送出這個字元」。'));
  const buttons = el('div', { class: 'ch0401-row' });
  host.appendChild(buttons);
  button(buttons, { label: '送出這個字元', variant: 'primary', small: true, onClick: () => send() });
  button(buttons, { label: '清除雜訊', variant: 'ghost', small: true, onClick: () => { flips.clear(); refresh(); } });
  const feedback = el('div', { class: 'ch0401-feedback' });
  host.appendChild(feedback);

  const table = dataTable<LogRow>(host, {
    compact: true, empty: '還沒有送出任何字元', rowKey: (r) => String(r.n),
    columns: [
      { key: 'n', label: '#', render: (r) => r.n },
      { key: 'hit', label: '雜訊打到', render: (r) => r.hit },
      { key: 'rx', label: '接收端讀到', mono: true, render: (r) => (r.result.received === null ? '—' : `0x${hex2(r.result.received)} ${charLabel(r.result.received)}`) },
      {
        key: 'verdict', label: '接收端判定', render: (r) => {
          const x = r.result;
          if (x.detected) return el('span', { class: 'fa-pill ok' }, '同位錯誤，丟棄');
          if (x.corrupted) return el('span', { class: 'fa-pill danger' }, '沒發現，收下錯的');
          return el('span', { class: 'fa-pill muted' }, '正確');
        },
      },
    ],
  });

  function cellName(c: UartBitCell): string { return c.kind === 'parity' ? 'P' : c.label; }

  function refresh(): void {
    if (badge) badge.textContent = formatUartConfig(cfg);
    const clean = describeUartChar(byte, cfg);
    const noisy = noisyCells(byte, cfg, flips);
    const a = charTrace(clean, { lane: 'tx', labels: true });
    const b = charTrace(noisy, { lane: 'line', marked: flips });
    diagram.setData('tx', a.points);
    diagram.setData('line', b.points);
    const hit: TimingSpan[] = b.spans.filter((_, i) => flips.has(i)).map((s) => ({ ...s, label: '✗' }));
    diagram.setSpans([...a.spans, ...hit]);
    diagram.setRange(a.from, a.to);
    strip.set(noisy.map((c, i) => {
      const editable = c.kind === 'data' || c.kind === 'parity';
      return {
        text: String(c.level), tone: c.kind, hit: flips.has(i),
        title: editable ? `${cellName(c)}：點一下讓雜訊打反這個位元` : (c.kind === 'start' ? '起始位元' : '停止位元'),
        onClick: editable ? () => { if (flips.has(i)) flips.delete(i); else flips.add(i); refresh(); } : undefined,
      };
    }));
    const n = ones(byte);
    const p = clean.find((c) => c.kind === 'parity');
    info.replaceChildren(
      el('span', { class: 'mono' }, `${charLabel(byte)} = 0x${hex2(byte)}`),
      cfg.parity === 'N'
        ? '：沒有同位元，一個字元只有 10 個位元，接收端沒有東西可以檢查。'
        : `：資料位元裡有 ${n} 個 1 → ${cfg.parity === 'E' ? '偶' : '奇'}同位 P = ${p?.level ?? 0}，讓「資料 + P」的 1 共 ${n + (p?.level ?? 0)} 個（${cfg.parity === 'E' ? '偶' : '奇'}數）。`,
    );
  }

  function send(): void {
    const noisy = noisyCells(byte, cfg, flips);
    const hitNames = noisy.filter((_, i) => flips.has(i)).map(cellName);
    last = sendWithNoise(byte, cfg, flips);
    rows.unshift({ n: ++sentCount, hit: hitNames.length ? hitNames.join('、') : '（無）', result: last });
    if (rows.length > 5) rows.length = 5;
    table.setRows([...rows]);
    const rx = last.received === null ? '—' : `0x${hex2(last.received)} ${charLabel(last.received)}`;
    let tone = '';
    let text: string;
    if (!last.corrupted && !last.detected) {
      text = `沒有雜訊：收到 ${rx}，${last.parityEnabled ? '同位檢查通過。' : '資料正確。'}`;
    } else if (last.detected) {
      tone = 'ok';
      text = `${last.flips} 個位元被打反，1 的個數奇偶變了 → 接收端回報同位錯誤，知道這個字元不能用。它不知道壞的是哪一位，也沒辦法修正，只能丟掉。`;
    } else if (last.parityEnabled) {
      tone = 'danger';
      text = `${last.flips} 個位元被打反，1 的個數奇偶沒變 → 同位檢查通過。接收端把 ${rx} 當成正確資料收下，其實送的是 0x${hex2(byte)} ${charLabel(byte)}。`;
    } else {
      tone = 'danger';
      text = `沒有同位元：接收端直接收下 ${rx}，完全不知道資料被改過。`;
    }
    feedback.className = `ch0401-feedback ${tone}`;
    feedback.textContent = text;
    check();
  }

  refresh();

  return {
    destroy() { clearTimers(); diagram.destroy(); },
    solve(taskId) {
      clearTimers();
      const cells = taskId === 'catch-error' ? [3] : taskId === 'sneak-error' ? [3, 4] : null;
      if (!cells) return;
      flips.clear();
      if (cfg.parity === 'N') parityField.set('E');
      refresh();
      cells.forEach((c, k) => later(350 + 350 * k, () => { flips.add(c); refresh(); }));
      later(500 + 350 * cells.length, send);
    },
  };
}
