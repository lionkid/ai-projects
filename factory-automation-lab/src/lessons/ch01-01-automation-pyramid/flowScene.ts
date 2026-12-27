import type { LessonContext } from '@/types';
import { button, el, note, select, simTitle, taskChecker, type Scene } from '@/ui';
import { buildPlant } from './plant';
import {
  LEVELS, LEVEL_IDS, ORDER_SIZES, OrderTrace, ROUTES, deviceOf, frameLabel, levelOf, levelOfMessageEnd,
  messageText, runOrder, thousands, type LevelId, type OrderRun,
} from './logic';
import type { OrderFlowMessage } from '@/sim/production';

interface Pace { hopMs: number; dwellMs: number }
const NORMAL: Pace = { hopMs: 800, dwellMs: 700 };
const FAST: Pace = { hopMs: 110, dwellMs: 50 };

/**
 * Step 6: one production order travels down the pyramid, the line simulator produces it, and the
 * result travels back up. Afterwards the learner opens the messages of every level.
 */
export function flowScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '一張訂單的來回', 'ERP → 閥門 → ERP');
  const bar = el('div', { class: 'l11-bar' });
  host.appendChild(bar);
  const size = select(bar, {
    label: '訂單數量（良品）',
    options: ORDER_SIZES.map((q) => ({ value: String(q), label: `${thousands(q)} 支` })),
    value: String(ORDER_SIZES[0]),
    onChange: () => clearRun(),
  });
  const startBtn = button(bar, { label: '下達訂單', variant: 'primary', onClick: () => void start(NORMAL) });
  const skipBtn = button(bar, { label: '跳到結果', onClick: () => skip() });

  const cols = el('div', { class: 'l11-cols' });
  host.appendChild(cols);
  const plant = buildPlant(cols, {
    ariaLabel: '訂單在自動化金字塔中的流動',
    onLevel: (id) => open(id),
    onDevice: (id) => { const d = deviceOf(id); if (d) open(d.level); },
  });
  const status = el('div', { class: 'l11-result', role: 'status' });
  const list = el('div', { class: 'l11-msgs' });
  cols.appendChild(el('div', { class: 'l11-side' }, status, list));
  note(host, '產量由產線模擬算出來：一班 8 小時，途中會停機，也會有不良品。通訊方式與頻率是典型例子。');

  let trace: OrderTrace | null = null;
  let running = false;
  /** Raised to cancel the playback in progress. */
  let generation = 0;
  const waits = new Map<number, () => void>();
  const check = taskChecker(ctx, { 'trace-order': () => trace?.traced ?? false });

  /** Resolves after `ms`, or at once when the playback is cancelled. */
  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const id = window.setTimeout(() => { waits.delete(id); resolve(); }, ms);
      waits.set(id, resolve);
    });
  }

  function cancel(): void {
    generation++;
    running = false;
    plant.diagram.stop();
    for (const [id, resolve] of waits) { window.clearTimeout(id); resolve(); }
    waits.clear();
  }

  function setStatus(text: string, tone: '' | 'ok' | 'bad' = ''): void {
    status.className = `l11-result ${tone}`.trim();
    status.textContent = text;
  }

  function messageCard(m: OrderFlowMessage, run: OrderRun): HTMLElement {
    const t = messageText(m, run);
    return el('div', { class: `l11-msg ${m.direction}` },
      el('div', { class: 'l11-msg-head' }, el('b', {}, t.title), el('span', {}, t.path)),
      el('div', { class: 'l11-msg-body' }, t.body),
      el('div', { class: 'l11-msg-meta' }, `${t.rate} · ${t.via}`));
  }

  function paintButtons(): void {
    startBtn.textContent = trace ? '重新下達訂單' : '下達訂單';
    skipBtn.disabled = !running;
  }

  /** Back to "no order yet", for example after another order size was chosen. */
  function clearRun(): void {
    cancel();
    trace = null;
    plant.focusLevel(null);
    for (const id of LEVEL_IDS) plant.setLevelMark(id, null);
    list.replaceChildren();
    setStatus('還沒有訂單。先選數量，再按「下達訂單」，看它一層一層變成閥門的動作，再變成報表回來。');
    paintButtons();
  }

  async function start(pace: Pace): Promise<void> {
    clearRun();
    const run = runOrder(Number(size.value));
    const t = new OrderTrace(run);
    const mine = generation;
    trace = t;
    running = true;
    paintButtons();
    for (let m = t.deliverNext(); m; m = t.deliverNext()) {
      plant.focusLevel(levelOfMessageEnd(m.fromLevel));
      setStatus(`傳送中 ${m.step} / ${t.messages.length}`);
      list.replaceChildren(messageCard(m, run));
      for (const stage of ROUTES[m.step] ?? []) {
        await Promise.all(stage.map((leg) => plant.diagram.animate(leg.link, {
          from: leg.from, label: frameLabel(m!.step), tone: m!.direction === 'up' ? 'ok' : 'accent', durationMs: pace.hopMs,
        })));
        if (mine !== generation) return;
      }
      plant.focusLevel(levelOfMessageEnd(m.toLevel));
      await wait(pace.dwellMs);
      if (mine !== generation) return;
    }
    finish();
  }

  function skip(): void {
    if (!trace || !running) return;
    cancel();
    while (trace.deliverNext());
    finish();
  }

  function finish(): void {
    running = false;
    plant.focusLevel(null);
    for (const id of LEVEL_IDS) plant.setLevelMark(id, 'new');
    list.replaceChildren();
    paintButtons();
    paintProgress();
  }

  function paintProgress(): void {
    if (!trace?.done) return;
    const r = trace.run.flow.report;
    const outcome = r.completed
      ? `良品 ${thousands(r.goodQuantity)} 支，如期完工。`
      : `這一班結束時只有良品 ${thousands(r.goodQuantity)} 支，還缺 ${thousands(r.shortfall)} 支，MES 得再排一班。`;
    const left = trace.unopened;
    setStatus(
      left.length
        ? `訂單已走完一趟：${outcome}現在逐層點開，比較每一層收到與送出的內容（還剩 ${left.map((id) => levelOf(id).name.slice(0, 2)).join('、')}）。`
        : `五層都看過了：${outcome}同一件事，每往上一層就更濃縮、更新得更慢。`,
      r.completed ? 'ok' : 'bad',
    );
  }

  /** Show the messages of a level. It counts for the task once the round trip is complete. */
  function open(id: LevelId): void {
    if (!trace || running) return;
    trace.open(id);
    plant.setLevelMark(id, 'seen');
    const { run } = trace;
    list.replaceChildren(
      el('b', {}, `${levelOf(id).name}收到與送出的訊息`),
      ...trace.at(id).map((m) => messageCard(m, run)),
    );
    paintProgress();
    check();
  }

  clearRun();

  return {
    destroy() {
      cancel();
      plant.destroy();
    },
    async solve(taskId) {
      if (taskId !== 'trace-order') return;
      await start(FAST);
      if (!trace?.done) return;
      const mine = generation;
      for (const l of LEVELS) {
        plant.focusLevel(l.id);
        open(l.id);
        await wait(280);
        if (mine !== generation) return;
      }
    },
  };
}
