import type { LessonContext } from '@/types';
import { hex4 } from '@/sim/util';
import { button, dataTable, el, legend, note, select, simTitle, statusPill, taskChecker, type Scene } from '@/ui';
import { TimingDiagram, type TimingPoint, type TimingSpan } from '@/ui/timing';
import {
  CYCLE_BAUDS, CYCLE_TARGET_MS, DEVICE_KEYS, POINTS, RESPONSE_DELAY_MS, createCycleDevices, initialPolls, mergePolls,
  pointsOf, runCycle, type CycleResult, type CycleTx, type DeviceKey, type PollDef,
} from './logic';
import './lesson.css';

const COLORS = { request: 'var(--series-1)', silence: 'var(--series-8)', processing: 'var(--series-4)', response: 'var(--series-3)' };

const REFUSAL: Record<'need-two' | 'different-device' | 'different-table', string> = {
  'need-two': '先勾選至少兩個請求，再按合併。',
  'different-device': '勾選的請求屬於不同的設備。一個請求只帶一個站號，只能問一台從站。',
  'different-table': '勾選的請求不在同一張資料表：功能碼 03 讀保持暫存器，04 讀輸入暫存器，一個請求只有一個功能碼。',
};

const addressText = (a: number): string => (a >= 0x1000 ? `0x${hex4(a)}` : String(a));
const rangeText = (p: PollDef): string => (p.quantity > 1 ? `${addressText(p.address)}–${addressText(p.address + p.quantity - 1)}` : addressText(p.address));
const fcText = (fc: number): string => `FC ${String(fc).padStart(2, '0')}`;

/** Steps 6–7: the poll list of a SCADA system; merge requests until one scan takes less than 200 ms. */
export function cycleScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, 'SCADA1 的輪詢表', `${POINTS.length} 個點`);

  const devices = createCycleDevices();
  let polls = initialPolls();
  let baud = 19200;
  const checked = new Set<string>();
  let result: CycleResult = runCycle(devices, polls, baud);
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const clearTimers = (): void => { timers.forEach((t) => window.clearTimeout(t)); timers.length = 0; };

  const check = taskChecker(ctx, {
    'cycle-under-200ms': () => result.cycleMs < CYCLE_TARGET_MS && result.allCovered,
  });

  // ---- summary
  const head = el('div', { class: 'l0403-head' });
  host.appendChild(head);
  const baudSel = select(head, {
    label: '鮑率', value: String(baud), options: CYCLE_BAUDS.map((b) => ({ value: String(b), label: `${b} bit/s` })),
    onChange: (v) => { baud = Number(v); rerun(); },
  });
  const pill = statusPill(head, { text: '', tone: 'muted' });
  const countEl = el('span', { class: 'fa-note' });
  head.appendChild(countEl);

  // ---- timing diagram of one scan
  const chartHost = el('div', {});
  host.appendChild(chartHost);
  const chart = new TimingDiagram(chartHost, {
    lanes: [
      { id: 'master', label: '主站請求', kind: 'bus', color: COLORS.request },
      ...DEVICE_KEYS.map((k) => ({ id: k, label: `${k} 回應`, kind: 'bus' as const, color: COLORS.response })),
    ],
    range: [0, 0.35], timeUnit: 'ms', title: '一輪輪詢的時序',
  });

  const stack = el('div', { class: 'l0403-stack', role: 'img' });
  host.appendChild(stack);
  const legendHost = el('div', {});
  host.appendChild(legendHost);
  const coverEl = el('p', { class: 'l0403-cover' });
  host.appendChild(coverEl);

  // ---- the poll list
  const table = dataTable<CycleTx>(host, {
    compact: true,
    rowKey: (t) => t.poll.id,
    columns: [
      {
        key: 'req', label: '請求（勾選後可合併）',
        render: (t) => {
          const box = el('input', { type: 'checkbox', 'aria-label': `選取 ${t.poll.device} ${fcText(t.poll.fc)} 位址 ${rangeText(t.poll)}` });
          box.checked = checked.has(t.poll.id);
          box.addEventListener('change', () => { if (box.checked) checked.add(t.poll.id); else checked.delete(t.poll.id); });
          return el('label', { class: 'l0403-check' }, box,
            el('span', {}, `${t.poll.device} · ${fcText(t.poll.fc)}`, el('span', { class: 'l0403-cell-sub mono' }, `位址 ${rangeText(t.poll)}（${t.poll.quantity} 個）`)));
        },
      },
      { key: 'points', label: '讀到的點', render: (t) => (t.status === 'ok' ? pointsOf(t.poll).map((p) => p.label).join('、') : '（被拒絕，什麼都沒讀到）') },
      {
        key: 'time', label: '時間', align: 'right', mono: true,
        render: (t) => el('span', { class: 'l0403-nowrap' }, `${t.slotMs.toFixed(1)} ms`,
          t.status === 'ok' ? null : el('span', { class: 'l0403-cell-sub' }, t.status === 'exception' ? `例外碼 ${String(t.exceptionCode ?? 0).padStart(2, '0')}` : '沒有回應')),
      },
    ],
    rows: result.txs,
  });

  const actions = el('div', { class: 'l0403-actions' });
  host.appendChild(actions);
  button(actions, { label: '合併勾選的請求', variant: 'primary', small: true, onClick: () => merge() });
  button(actions, { label: '還原成逐點讀取', small: true, onClick: () => reset() });
  const feedbackEl = el('p', { class: 'l0403-feedback' }, '勾選同一台設備、同一張資料表的請求，再按「合併勾選的請求」。');
  host.appendChild(feedbackEl);
  note(host, `從站處理時間是示範值（TC1 ${RESPONSE_DELAY_MS.TC1} ms、PM1 ${RESPONSE_DELAY_MS.PM1} ms、VFD1 ${RESPONSE_DELAY_MS.VFD1} ms），實際數值要看設備或實測。鮑率高於 19200 bit/s 時，規範建議訊框間的靜默固定用 1.75 ms。`);

  const feedback = (text: string, tone: 'ok' | 'bad' | '' = ''): void => { feedbackEl.textContent = text; feedbackEl.className = `l0403-feedback ${tone}`.trim(); };

  // ---- painting
  function paint(): void {
    const r = result;
    const fast = r.cycleMs < CYCLE_TARGET_MS;
    pill.set(`一輪 ${r.cycleMs.toFixed(1)} ms`, fast && r.allCovered ? 'ok' : fast ? 'warn' : 'danger');
    countEl.textContent = `${r.txs.length} 個請求 · 每個點每秒更新 ${(1000 / r.cycleMs).toFixed(1)} 次 · 目標：一輪少於 ${CYCLE_TARGET_MS} ms`;

    const master: TimingPoint[] = [[0, null]];
    const lanes: Record<DeviceKey, TimingPoint[]> = { TC1: [[0, null]], PM1: [[0, null]], VFD1: [[0, null]] };
    const spans: TimingSpan[] = [];
    for (const t of r.txs) {
      master.push([t.startMs / 1000, 'Q'], [t.requestEndMs / 1000, null]);
      if (t.responseStartMs !== null) {
        lanes[t.poll.device].push([t.responseStartMs / 1000, t.status === 'ok' ? 'R' : '!'], [t.endMs / 1000, null]);
        spans.push({ lane: t.poll.device, t0: t.requestEndMs / 1000, t1: t.responseStartMs / 1000, color: COLORS.processing });
      }
    }
    const end = Math.max(r.cycleMs, CYCLE_TARGET_MS) * 1.06;
    chart.setRange(0, end / 1000);
    chart.setData('master', master);
    for (const k of DEVICE_KEYS) chart.setData(k, lanes[k]);
    chart.setSpans(spans);
    const far = Math.abs(r.cycleMs - CYCLE_TARGET_MS) > end * 0.22;
    chart.setMarkers([
      { t: CYCLE_TARGET_MS / 1000, label: `目標 ${CYCLE_TARGET_MS} ms`, color: 'var(--danger)' },
      { t: r.cycleMs / 1000, label: far ? '一輪結束' : undefined, color: fast ? 'var(--ok)' : 'var(--warn)' },
    ]);

    const b = r.breakdown;
    const parts: { key: keyof typeof COLORS; label: string; ms: number }[] = [
      { key: 'request', label: '請求', ms: b.request },
      { key: 'silence', label: '訊框間靜默', ms: b.silence },
      { key: 'processing', label: '從站處理', ms: b.processing },
      { key: 'response', label: '回應', ms: b.response },
    ];
    stack.replaceChildren(...parts.map((p) => el('span', { style: { flex: `${Math.max(p.ms, 0.001)} 0 0`, background: COLORS[p.key] }, title: `${p.label} ${p.ms.toFixed(1)} ms` })));
    stack.setAttribute('aria-label', parts.map((p) => `${p.label} ${p.ms.toFixed(1)} ms`).join('，'));
    legendHost.replaceChildren();
    legend(legendHost, parts.map((p) => ({ color: COLORS[p.key], label: `${p.label} ${p.ms.toFixed(1)} ms` })));

    const missing = POINTS.filter((p) => !r.covered[p.id]);
    if (missing.length === 0) {
      coverEl.textContent = `✓ ${POINTS.length} 個點都讀到了`;
      coverEl.className = 'l0403-cover ok';
    } else {
      coverEl.textContent = `⚠ 有 ${missing.length} 個點沒讀到：${missing.map((p) => `${p.device} ${p.label}`).join('、')}`;
      coverEl.className = 'l0403-cover bad';
    }
    table.setRows(r.txs);
    table.highlight(r.txs.filter((t) => t.status !== 'ok').map((t) => t.poll.id), 'bad');
  }

  /** Measure the current list on the bus again and show the result. */
  function rerun(): void {
    result = runCycle(devices, polls, baud);
    paint();
    check();
  }

  function merge(): void {
    const r = mergePolls(polls, [...checked]);
    if (!r.ok) { feedback(REFUSAL[r.reason], 'bad'); return; }
    polls = r.polls;
    checked.clear();
    rerun();
    const p = r.merged;
    const tx = result.txs.find((t) => t.poll.id === p.id);
    const what = `${p.device} ${fcText(p.fc)} 位址 ${rangeText(p)}（${p.quantity} 個暫存器）`;
    if (!tx || tx.status === 'ok') {
      feedback(`合併成 1 個請求：${what}，花 ${tx ? tx.slotMs.toFixed(1) : '?'} ms。`, 'ok');
    } else if (tx.status === 'exception' && tx.exceptionCode === 3) {
      feedback(`${p.device} 用例外碼 03 拒絕了 ${what}：一個請求最多讀 125 個暫存器。區塊裡的點現在全都讀不到，按「還原成逐點讀取」重來。`, 'bad');
    } else if (tx.status === 'exception') {
      feedback(`${p.device} 用例外碼 ${String(tx.exceptionCode ?? 0).padStart(2, '0')} 拒絕了 ${what}：區塊裡有設備沒有定義的位址。區塊裡的點現在全都讀不到，按「還原成逐點讀取」重來。`, 'bad');
    } else {
      feedback(`${what} 沒有得到回應。按「還原成逐點讀取」重來。`, 'bad');
    }
  }

  function reset(): void {
    polls = initialPolls();
    checked.clear();
    rerun();
    feedback('已還原成一個點問一次。');
  }

  function solve(taskId: string): void {
    if (taskId !== 'cycle-under-200ms') return;
    clearTimers();
    baud = 19200;
    baudSel.set('19200', { silent: true });
    reset();
    feedback('示範：把同一台設備、同一張表的請求勾起來合併。');
    const groups: string[][] = [
      ['pm-v', 'pm-i', 'pm-p', 'pm-f', 'pm-e'],
      ['tc-pv', 'tc-mv', 'tc-st'],
      ['vfd-sw', 'vfd-hz', 'vfd-a'],
    ];
    let at = 400;
    for (const ids of groups) {
      for (const id of ids) {
        later(at, () => { checked.add(id); table.setRows(result.txs); });
        at += 130;
      }
      later(at + 250, merge);
      at += 900;
    }
  }

  paint();
  check();

  return {
    destroy() { clearTimers(); chart.destroy(); },
    solve,
  };
}
