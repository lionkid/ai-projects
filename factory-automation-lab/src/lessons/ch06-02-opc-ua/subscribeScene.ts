/**
 * Scene "subscribe" (step 4): one subscription on `Temperature`. The learner sets the publishing
 * interval of the Subscription and the sampling interval and deadband of the MonitoredItem; the
 * plot compares the true temperature with what the client knows from the notifications.
 */
import type { LessonContext } from '@/types';
import {
  Plot2D, button, configPanel, createLoop, el, logConsole, note, select, selectField, simTitle, taskChecker, type Scene,
} from '@/ui';
import { formatStatus } from '@/sim/opcua';
import {
  DEADBAND_OPTIONS, DEFAULT_SETTINGS, ERROR_LIMIT, MODEL_SETTINGS, NOTIFY_LIMIT, PUBLISHING_OPTIONS_MS, SAMPLING_OPTIONS_MS, SubscriptionLab, WINDOW_MS,
  type SubSettings,
} from './logic';
import { fmtSimTime } from './parts';

const msLabel = (ms: number): string => (ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`);
const kb = (bytes: number): string => `${(bytes / 1000).toFixed(1)} kB`;

export function subscribeScene(host: HTMLElement, ctx: LessonContext): Scene {
  const lab = new SubscriptionLab();
  /** Fast-forwarding: hundreds of messages at once are summarised instead of logged one by one. */
  let quiet = false;

  simTitle(host, '訂閱 Temperature：伺服器有變才通知', 'Subscription');
  const stack = el('div', { class: 'l62-stack' });
  host.appendChild(stack);

  // ------------------------------------------------------------------ settings
  const panel = configPanel(stack, { title: '訂閱設定', subtitle: 'ns=2;s=Line1.Filler.Temperature', compact: true });
  panel.body.classList.add('l62-three');
  const options = (values: readonly number[], label: (v: number) => string): { value: string; label: string }[] => values.map((v) => ({ value: String(v), label: label(v) }));
  const markDirty = (): void => {
    const p = pending();
    const same = p.samplingMs === lab.settings.samplingMs && p.publishingMs === lab.settings.publishingMs && p.deadband === lab.settings.deadband;
    panel.setStatus(same ? '設定已套用' : '設定尚未套用', same ? 'ok' : 'warn');
  };
  const sampling = selectField<string>(panel.body, {
    label: 'MonitoredItem：取樣間隔', hint: '伺服器多久看一次值', options: options(SAMPLING_OPTIONS_MS, msLabel), value: String(DEFAULT_SETTINGS.samplingMs), onChange: markDirty,
  });
  const deadband = selectField<string>(panel.body, {
    label: 'MonitoredItem：死區（絕對值）', hint: '與上次回報值差多少才算有變', options: options(DEADBAND_OPTIONS, (v) => (v === 0 ? '無' : `${v} °C`)), value: String(DEFAULT_SETTINGS.deadband), onChange: markDirty,
  });
  const publishing = selectField<string>(panel.body, {
    label: 'Subscription：發布間隔', hint: '多久把累積的通知送出一次', options: options(PUBLISHING_OPTIONS_MS, msLabel), value: String(DEFAULT_SETTINGS.publishingMs), onChange: markDirty,
  });
  const pending = (): SubSettings => ({ samplingMs: Number(sampling.value), publishingMs: Number(publishing.value), deadband: Number(deadband.value) });
  button(panel.footer, { label: '套用（重建訂閱）', variant: 'primary', small: true, onClick: () => apply() });
  button(panel.footer, { label: '快轉 60 秒', small: true, onClick: () => fastForward() });
  const speed = select(panel.footer, { label: '模擬速度', options: [{ value: '1', label: '1×' }, { value: '5', label: '5×' }, { value: '10', label: '10×' }], value: '5' });

  // ------------------------------------------------------------------ plot and goals
  const plotBox = el('div', { class: 'l62-block' });
  stack.appendChild(plotBox);
  const plot = new Plot2D(plotBox, {
    xLabel: '時間 (s)', yLabel: '°C', height: 200, xWindow: WINDOW_MS / 1000, yRange: [19.5, 23.5], legend: true,
    series: [{ name: '現場實際溫度', color: 'var(--fg-muted)', width: 1.2 }, { name: '用戶端畫面上的值', color: 'var(--accent)', width: 2.2 }],
  });
  const goals = el('div', { class: 'l62-goals' });
  stack.appendChild(goals);
  const goal = (): { el: HTMLElement; set(value: string, text: string, tone: '' | 'ok' | 'bad'): void } => {
    const value = el('b');
    const text = el('span');
    const box = el('div', { class: 'l62-goal' }, value, text);
    goals.appendChild(box);
    return { el: box, set(v, t, tone) { value.textContent = v; text.textContent = t; box.className = `l62-goal ${tone}`; } };
  };
  const gCount = goal();
  const gError = goal();
  const gTraffic = goal();
  const message = note(stack, '');
  const log = logConsole(stack, { title: 'Publish 回應', height: 130, maxLines: 80, placeholder: '（等待第一筆通知）' });

  lab.onPublish = (m) => {
    if (quiet) return;
    const t = fmtSimTime(m.publishTimeMs);
    if (m.keepAlive) log.log('keep-alive：值沒有變，只是告訴用戶端「訂閱還活著」', { level: 'muted', t });
    else log.log(`${m.notifications.length} 筆通知：${m.notifications.slice(-4).map((n) => Number(n.value.value).toFixed(2)).join('、')} °C${m.notifications.length > 4 ? '（只列最後 4 筆）' : ''}`, { level: 'rx', t });
  };
  const push = (tMs: number, actual: number, shown: number | null): void => plot.push(tMs / 1000, [actual, shown ?? NaN]);

  const check = taskChecker(ctx, { 'tune-subscription': () => lab.verdict().pass });

  function paint(): void {
    const w = lab.window();
    const v = lab.verdict(w);
    const progress = `已量 ${Math.floor(w.measuredMs / 1000)}／60 s`;
    // The limit can be broken before the window is full, but it is only met once the window is full.
    gCount.set(`${w.notifications} 筆`, `60 s 內的值變通知（目標 ≤ ${NOTIFY_LIMIT}）｜${progress}`, !v.fewEnough ? 'bad' : v.ready ? 'ok' : '');
    gError.set(w.maxError === null ? '–' : `${w.maxError.toFixed(2)} °C`, `畫面與實際的最大差距（目標 < ${ERROR_LIMIT} °C）`, w.maxError === null ? '' : !v.accurate ? 'bad' : v.ready ? 'ok' : '');
    gTraffic.set(kb(w.bytes), `訂閱流量估計（含 ${w.keepAlives} 次 keep-alive）；同樣間隔改用輪詢約 ${kb(w.pollBytes)}`, '');
    // Early in the window the count is still low; judge the rate instead of praising a flood.
    const flood = w.notifications >= 8 && (w.notifications * WINDOW_MS) / Math.max(w.measuredMs, 1) > NOTIFY_LIMIT;
    if (!v.fewEnough || (!v.ready && flood)) message.textContent = '通知太多：大部分是感測器雜訊造成的小跳動。想想哪個設定可以讓「不重要的變化」不算變化。';
    else if (w.maxError !== null && !v.accurate) message.textContent = '通知夠少，但畫面跟不上現場，1 °C 的變化會被漏掉或太晚看到：檢查死區是否太大、取樣或發布是否太慢。';
    else if (!v.ready) message.textContent = '目前看起來不錯，量滿 60 秒（一個完整的溫度起伏）才算數。';
    else message.textContent = '達成：通知很少，畫面仍然跟得上現場的變化。';
  }

  function apply(): void {
    const status = lab.apply(pending());
    plot.clear();
    log.clear();
    log.log(`重新建立訂閱：${formatStatus(status)}。取樣 ${msLabel(lab.item.samplingIntervalMs)}、死區 ${lab.settings.deadband || '無'}${lab.settings.deadband ? ' °C' : ''}、發布 ${msLabel(lab.settings.publishingMs)}`, { level: status === 'Good' ? 'ok' : 'error', t: fmtSimTime(lab.nowMs) });
    markDirty();
    paint();
  }
  function fastForward(): void {
    quiet = true;
    lab.advance(WINDOW_MS, push);
    quiet = false;
    const w = lab.window();
    log.log(`快轉 60 秒：收到 ${w.publishResponses} 個 Publish 回應、${w.notifications} 筆通知、${w.keepAlives} 次 keep-alive`, { level: 'info', t: fmtSimTime(lab.nowMs) });
    paint();
    check();
  }

  markDirty();
  paint();
  let frame = 0;
  const loop = createLoop((dt) => {
    lab.advance(dt * 1000 * Number(speed.value), push);
    if (++frame % 10 !== 0) return;
    paint();
    check();
  });
  loop.start();

  const timers = new Set<number>();
  const later = (ms: number, fn: () => void): void => {
    const id = window.setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
  };
  return {
    destroy() {
      loop.stop();
      timers.forEach((t) => window.clearTimeout(t));
      lab.onPublish = null;
      plot.destroy();
      lab.session.close();
    },
    solve(taskId) {
      if (taskId !== 'tune-subscription') return;
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
      sampling.set(String(MODEL_SETTINGS.samplingMs));
      publishing.set(String(MODEL_SETTINGS.publishingMs));
      deadband.set(String(MODEL_SETTINGS.deadband));
      later(500, () => {
        apply();
        log.log('示範：取樣與發布維持夠快，只把死區設成 0.5 °C：比雜訊大、比要看到的 1 °C 小', { level: 'info' });
      });
      // One window plus the wait for the first notification.
      later(1500, () => { fastForward(); });
    },
  };
}
