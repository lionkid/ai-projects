import type { LessonContext } from '@/types';
import { ProductionLine } from '@/sim/production';
import { button, createLoop, el, presetChips, simTitle, type Scene } from '@/ui';
import { SHIFT_CONFIG, pct, thousands } from './logic';
import { KIND_LABEL, clock } from './strip';

const BANDS = [
  { id: 'l4', name: 'L4 ERP', chapter: '第 6 章', what: '下班後一行回報' },
  { id: 'l3', name: 'L3 MES', chapter: '第 6 章', what: '到目前為止的 OEE' },
  { id: 'l2', name: 'L2 SCADA1', chapter: '第 5、6 章', what: '狀態與最近一分鐘的速度' },
  { id: 'l1', name: 'L1 PLC1', chapter: '第 3–5 章', what: '兩個計數器' },
  { id: 'l0', name: 'L0 B2', chapter: '第 2 章', what: '一個 bit：充填位有沒有瓶子' },
] as const;
type BandId = (typeof BANDS)[number]['id'];

/** Step 6: the same bottles seen from every level, live. */
export function recapScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, '同一批瓶子，五種樣子');
  const line = new ProductionLine(SHIFT_CONFIG);
  // Start in mid-shift so that every level already has something to show.
  line.seek(1.5 * 3600);
  let speed = 1;
  const bar = el('div', { class: 'fa-inline' });
  host.appendChild(bar);
  presetChips(bar, [1, 60, 1200].map((x) => ({ label: `${x}×`, apply: () => { speed = x; } })), { label: '播放速度' }).highlight(0);
  button(bar, { label: '重新上班', small: true, onClick: () => { line.reset(); paint(true); } });
  const time = el('span', { class: 'l64-time' });
  bar.appendChild(time);

  const cells = {} as Record<BandId, HTMLElement>;
  const pyramid = el('div', { class: 'l64-pyramid' });
  BANDS.forEach((b, i) => {
    cells[b.id] = el('div', { class: 'l64-bandvalue' });
    pyramid.appendChild(el('div', { class: 'l64-band', style: { marginInline: `${(BANDS.length - 1 - i) * 3}%` } },
      el('div', { class: 'l64-bandhead' }, el('b', {}, b.name), el('span', {}, b.chapter)),
      cells[b.id], el('div', { class: 'l64-bandwhat' }, b.what)));
  });
  host.appendChild(pyramid);
  const lamp = el('span', { class: 'l64-bit' });
  const bitText = el('span', {});
  cells.l0.append(lamp, bitText);

  let sinceSlow = 0;
  function paint(slow: boolean): void {
    const running = !line.finished && line.state === 'running';
    // One pulse per bottle: the bottle blocks the sensor for part of each cycle.
    const cycle = line.config.idealCycleTimeS / line.config.speedFactor;
    const on = running && (line.timeS % cycle) / cycle < 0.45;
    if (speed <= 1 || line.finished) {
      lamp.className = `l64-bit${on ? ' on' : ''}`;
      bitText.textContent = on ? '1' : '0';
    } else {
      lamp.className = `l64-bit${running ? ' blur' : ''}`;
      bitText.textContent = running ? '閃得太快，只能靠 PLC 計數' : '0（沒有瓶子經過）';
    }
    if (!slow) return;
    const c = line.counters;
    time.textContent = `班次時間 ${clock(line.timeS)}${line.finished ? '（下班）' : ''}`;
    cells.l1.textContent = `TotalCount ${c.totalCount}　RejectCount ${c.rejectCount}`;
    const t = line.timeS;
    line.seek(Math.max(0, t - 60));
    const before = line.counters.totalCount;
    line.seek(t);
    const kind = line.reason ?? line.state;
    cells.l2.textContent = line.finished ? '停線（下班）' : `${KIND_LABEL[kind as keyof typeof KIND_LABEL] ?? kind}　${t >= 60 ? `${c.totalCount - before} 支／分` : '速度累積中'}`;
    cells.l3.textContent = t >= 60 ? `OEE ${pct(line.oee().oee)}` : '資料累積中';
    cells.l4.textContent = line.finished ? `良品 ${thousands(c.goodCount)} 支、報廢 ${thousands(c.rejectCount)} 支` : '生產中，等待回報';
  }

  const loop = createLoop((dt) => {
    if (!line.finished) line.step(dt * speed);
    sinceSlow += dt;
    const slow = sinceSlow > 0.2;
    if (slow) sinceSlow = 0;
    paint(slow);
  });
  paint(true);
  loop.start();
  return { destroy() { loop.stop(); } };
}
