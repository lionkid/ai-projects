import type { LessonContext } from '@/types';
import { button, configPanel, dataTable, el, note, numberField, simTitle, statusPill, tabs, taskChecker, toggle, type Scene } from '@/ui';
import { SequenceDiagram } from '@/ui/sequenceDiagram';
import { TimingDiagram, type TimingPoint } from '@/ui/timing';
import {
  ADDR, GATEWAY_READY, ModbusPlant, POLL_ITEMS, STATIONS, gatewayWorstCaseMs, isGatewayTargetFailure, simulatePolling, timeoutFit,
  type PollSegment, type PollVerdict, type StationId, type StationPollStats,
} from './logic';
import './lesson.css';
import { explainRead } from './readTool';
import { drawRead, readActors } from './sequence';

const NAME = Object.fromEntries(STATIONS.map((s) => [s.id, s.name])) as Record<StationId, string>;

const VERDICT: Record<PollVerdict, { tone: 'ok' | 'warn' | 'danger' | 'muted'; text: string }> = {
  ok: { tone: 'ok', text: '正常的兩台都在 1 秒內更新，離線的 VFD1 也清楚回報 0B。一台壞掉不再拖垮其他站。' },
  'vfd-online': { tone: 'muted', text: '三台都在線，逾時根本沒有用到，所以看不出設定好不好。先把 VFD1 斷電再測。' },
  'healthy-timeouts': { tone: 'danger', text: '錯拍了：SCADA1 已經放棄 VFD1、改問下一台，閘道器卻還在等 VFD1。新的請求在閘道器裡排隊，結果連正常的站也逾時。' },
  'no-0b': { tone: 'warn', text: '正常的站有更新，但 SCADA1 總是在閘道器回報 0B 之前就放棄，只看到「逾時」，分不出是閘道器還是從站的問題。' },
  'too-slow': { tone: 'warn', text: '兩邊沒有錯拍，但每一輪都要為 VFD1 等太久，正常的站超過 1 秒才更新一次。' },
};

/** A wrapping row for buttons, toggles and pills. */
function actionRow(parent: HTMLElement): HTMLElement {
  const r = el('div', { class: 'l0503-actions' });
  parent.append(r);
  return r;
}

/** Turn segments into lane data: the station's name while the segment lasts, nothing in between. */
function lanePoints(segments: readonly PollSegment[]): TimingPoint[] {
  const out: TimingPoint[] = [[0, null]];
  segments.forEach((s, i) => {
    out.push([s.t0 / 1000, NAME[s.station]]);
    const next = segments[i + 1];
    if (!next || next.t0 > s.t1) out.push([s.t1 / 1000, null]);
  });
  return out;
}

/** Step 5: a dead station, exception 0B, and timeouts that fit together. */
export function gwTimeoutScene(host: HTMLElement, ctx: LessonContext): Scene {
  const plant = new ModbusPlant();
  const timers: number[] = [];
  let seen0b = false;
  let verdict: PollVerdict | null = null;

  simTitle(host, '一台從站離線時', `SCADA1 → GW1（${ADDR.gw}）→ RS-485`);
  const panel = configPanel(host, { title: '逾時設定', subtitle: '改了立即生效', compact: true });
  const changed = (): void => { if (fields.every((x) => x.valid)) applyFields(); };
  const scada = numberField(panel.body, { label: 'SCADA1 逾時', value: 1000, min: 100, max: 10000, integer: true, unit: 'ms', width: '12ch', onChange: changed });
  const gwTimeout = numberField(panel.body, { label: 'GW1 從站逾時', value: GATEWAY_READY.timeoutMs, min: 50, max: 5000, integer: true, unit: 'ms', width: '12ch', onChange: changed });
  const retries = numberField(panel.body, { label: 'GW1 重試次數', value: GATEWAY_READY.retries, min: 0, max: 5, integer: true, width: '8ch', onChange: changed });
  const fields = [scada, gwTimeout, retries];
  const budget = el('div', { class: 'l0503-budget' });
  panel.footer.append(budget);

  const powerRow = actionRow(host);
  const power = toggle(powerRow, { label: 'VFD1 送電', value: true, onChange: (on) => { plant.setPower('vfd1', on); paintPower(); staleResult(); } });
  const powerPill = statusPill(powerRow, { text: '', tone: 'ok' });

  const view = tabs(host, [{ id: 'single', label: '單筆讀取' }, { id: 'poll', label: '輪詢 10 秒' }]);
  // ---- one read
  const readRow = actionRow(view.panels.single);
  for (const st of STATIONS) button(readRow, { label: `讀 ${st.name}（站號 ${st.unitId}）`, small: true, onClick: () => readStation(st.id) });
  const line = el('div', { class: 'fa-inline' });
  const pill = statusPill(line, { text: '尚未讀取', tone: 'muted' });
  view.panels.single.append(line);
  const explain = note(view.panels.single, '先讀一次 VFD1 看看正常的樣子，再把它斷電重讀。');
  const seq = new SequenceDiagram(view.panels.single, { actors: readActors(3), maxHeight: 480, emptyText: '（按上面的按鈕讀一台從站）', ariaLabel: 'SCADA1、GW1 與從站之間的訊息' });
  // ---- polling
  const pollRow = actionRow(view.panels.poll);
  button(pollRow, { label: '輪詢三台，模擬 10 秒', small: true, variant: 'primary', onClick: () => runPolling() });
  const verdictBox = el('div', { class: 'l0503-verdict muted' }, 'SCADA1 每 500 ms 依序讀 TC1、PM1、VFD1，一次只等一筆。按按鈕看 10 秒內發生的事。');
  view.panels.poll.append(verdictBox);
  const table = dataTable<StationPollStats>(view.panels.poll, {
    compact: true, empty: '（還沒有輪詢）', rowKey: (s) => s.station,
    columns: [
      { key: 'station', label: '從站', render: (s) => NAME[s.station] },
      { key: 'ok', label: '成功／次數', align: 'right', render: (s) => `${s.ok} / ${s.polls}` },
      { key: 'gap', label: '最久沒更新', align: 'right', render: (s) => (s.ok === 0 ? '從未更新' : `${(s.maxGapMs / 1000).toFixed(2)} s`) },
      { key: 'last', label: 'SCADA1 最後看到', render: (s) => (s.lastStatus === 'ok' ? '正常' : s.lastException !== null ? `例外 ${s.lastException.toString(16).toUpperCase().padStart(2, '0')}` : s.lastStatus === 'timeout' ? '逾時' : '–') },
    ],
  });
  const timing = new TimingDiagram(view.panels.poll, {
    title: 'SCADA1 正在等誰、RS-485 上正在問誰', range: [0, 10], timeUnit: 's',
    lanes: [
      { id: 'scada', label: 'SCADA1 在等', kind: 'bus', height: 34 },
      { id: 'serial', label: 'GW1 在問', kind: 'bus', height: 34 },
    ],
  });
  const rangeNote = note(view.panels.poll, '上下兩列應該對齊。對不上，就是 SCADA1 和閘道器錯拍了。');

  const check = taskChecker(ctx, {
    'see-0b': () => seen0b,
    'tune-timeouts': () => verdict === 'ok',
  });

  function applyFields(): void {
    plant.applyGateway({ ...plant.settings, timeoutMs: gwTimeout.value, retries: retries.value });
    paintBudget();
    staleResult();
  }
  function paintBudget(): void {
    const worst = gatewayWorstCaseMs({ timeoutMs: gwTimeout.value, retries: retries.value });
    const fit = timeoutFit(scada.value, { timeoutMs: gwTimeout.value, retries: retries.value });
    budget.textContent = `閘道器最久花 ${gwTimeout.value} ×（1 + ${retries.value}）= ${worst} ms，外加訊框時間；SCADA1 願意等 ${scada.value} ms`;
    panel.setStatus(fit === 'ok' ? 'SCADA1 等得比較久' : fit === 'tight' ? '餘裕太少' : 'SCADA1 會先放棄', fit === 'ok' ? 'ok' : 'warn');
  }
  function paintPower(): void { powerPill.set(power.value ? 'VFD1 在線' : 'VFD1 斷電，不會回應', power.value ? 'ok' : 'danger'); }
  /** A polling result only describes the settings it was made with. */
  function staleResult(): void {
    if (verdict === null) return;
    verdict = null;
    verdictBox.className = 'l0503-verdict muted';
    verdictBox.textContent = '條件已變更，下面是舊的結果。請再輪詢一次。';
  }
  function valid(): boolean {
    if (fields.every((x) => x.valid)) return true;
    panel.setStatus('請先修正紅色欄位', 'danger');
    return false;
  }

  function readStation(id: StationId): void {
    if (!valid()) return;
    applyFields();
    const it = POLL_ITEMS.find((p) => p.station === id)!;
    const r = plant.read({ ip: ADDR.gw, unitId: it.unitId, fc: it.fc, address: it.address, quantity: it.quantity, timeoutMs: scada.value });
    const ex = explainRead(r, plant);
    pill.set(ex.title, ex.tone);
    explain.textContent = ex.values.length ? `${ex.values.join('、')}。${Math.round(r.waitedMs)} ms 就回來了。` : ex.text;
    drawRead(seq, r);
    if (isGatewayTargetFailure(r, 'vfd1')) seen0b = true;
    check();
  }

  function runPolling(): void {
    if (!valid()) return;
    applyFields();
    const r = simulatePolling({ scadaTimeoutMs: scada.value, gatewayTimeoutMs: gwTimeout.value, gatewayRetries: retries.value, vfdPowered: power.value });
    verdict = r.verdict;
    verdictBox.className = `l0503-verdict ${VERDICT[r.verdict].tone}`;
    verdictBox.textContent = VERDICT[r.verdict].text;
    table.setRows(STATIONS.map((s) => r.stations[s.id]));
    timing.setData('scada', lanePoints(r.scada));
    timing.setData('serial', lanePoints(r.serial));
    // Three rounds are enough to see the pattern; the table covers all ten seconds.
    const shown = Math.min(10, Math.max(1, (r.scada[8]?.t1 ?? 10000) / 1000));
    timing.setRange(0, shown);
    rangeNote.textContent = `圖中是前 ${shown.toFixed(1)} 秒（約三輪），表格統計整整 10 秒。上下兩列應該對齊；對不上，就是 SCADA1 和閘道器錯拍了。`;
    check();
  }
  paintPower();
  paintBudget();

  return {
    destroy() {
      timers.forEach((t) => window.clearTimeout(t));
      seq.destroy();
      timing.destroy();
    },
    solve(taskId) {
      const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
      if (taskId === 'see-0b') {
        // Be more patient than the gateway's 3 × 1000 ms, so that its verdict arrives in time.
        view.select('single');
        power.set(false);
        gwTimeout.set(1000); retries.set(2);
        later(500, () => scada.set(4000));
        later(1100, () => {
          readStation('vfd1');
          explain.textContent = `示範：VFD1 斷電，SCADA1 逾時改成 4000 ms（大於 3 × 1000 ms）。${explain.textContent}`;
        });
      } else if (taskId === 'tune-timeouts') {
        view.select('poll');
        power.set(false);
        later(400, () => { gwTimeout.set(300); retries.set(1); });
        later(900, () => scada.set(800));
        later(1500, () => {
          runPolling();
          verdictBox.textContent = `示範：閘道器 300 ×（1 + 1）= 600 ms，SCADA1 等 800 ms。${verdictBox.textContent}`;
        });
      }
    },
  };
}
