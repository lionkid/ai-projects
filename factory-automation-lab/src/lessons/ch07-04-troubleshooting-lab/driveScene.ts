/** Case 4: VFD1 trips on OV at every stop because somebody shortened the deceleration ramp. */
import type { LessonContext } from '@/types';
import { Conveyor, VFD_PARAMS, beltMetersPerMotorRev, describeVfdFault, type VfdParamDef } from '@/sim/process';
import { Plot2D, button, dataTable, el, readout, statusPill, tabs, taskChecker, type Scene } from '@/ui';
import { COMMISSIONED, DriveCase, STOPS_TO_PASS, STOP_LIMIT_S } from './logic';
import { Demo, beltView, checkLog, logCard, message, workOrder } from './parts';

const STATUS = { ready: '停止', accelerating: '加速中', running: '運轉中', decelerating: '減速中', fault: '跳脫' } as const;
const DEFS = Object.keys(COMMISSIONED).map((c) => VFD_PARAMS.find((p) => p.code === c)!);
const LOCKED: Record<string, string> = { P41: '現場沒有安裝煞車電阻，不能只改參數' };

export function driveScene(host: HTMLElement, ctx: LessonContext): Scene {
  workOrder(host, '輸送帶：一停就亮紅燈', '案例四', '每次按停止就亮紅燈，按 RESET 又可以跑，下次停又來。', `夜班有人「調快一點」。產線要求：從 60 Hz 按停止，${STOP_LIMIT_S} 秒內停穩。`);
  let c = new DriveCase();
  const demo = new Demo();
  let fast = false, frame = 0, judged = 0, faultsLogged = c.vfd.faultLog.length;

  const belt = new Conveyor({ lengthM: 3, metersPerRev: beltMetersPerMotorRev(0.1, 20), spawn: { type: 'interval', everyS: 1.6, item: { lengthM: 0.16 } } });
  belt.setMotorRpm(1700);
  for (let i = 0; i < 400; i++) belt.step(0.02);
  const view = beltView(host, belt, (dt) => { if (!fast) advance(dt); }, () => {
    const s = c.vfd.state;
    return {
      moving: Math.abs(s.motorRpm) > 1, motor: 'M1', tag: s.fault ? `VFD1 ${s.fault}` : `VFD1 ${s.outputHz.toFixed(1)} Hz`, tone: s.fault ? 'danger' : s.status === 'running' ? 'ok' : 'neutral',
      light: { red: !!s.fault, amber: s.status === 'accelerating' || s.status === 'decelerating', green: s.status === 'running' },
    };
  });
  const bar = el('div', { class: 'fa-inline l74-bar' });
  host.append(bar);
  const user = (fn: () => void) => () => { demo.cancel(); fast = false; fn(); };
  button(bar, { label: '啟動 ▶', variant: 'primary', small: true, onClick: user(() => start()) });
  button(bar, { label: '停止 ■', small: true, onClick: user(() => { c.run = false; }) });
  button(bar, { label: 'RESET', small: true, onClick: user(() => { if (c.vfd.state.fault) log.add('按 RESET 清除故障'); c.reset(); refresh(); }) });
  button(bar, { label: '快轉到穩定', small: true, variant: 'ghost', title: '等加速、減速或滑行結束', onClick: user(() => { fast = true; void demo.fast(advance, settled, 30).then(() => { fast = false; }); }) });
  const pill = statusPill(bar, { text: '' });
  const rVdc = readout(bar, { label: '直流母線', unit: 'V', minWidth: '4ch' });
  const streak = statusPill(bar, { text: '', tone: 'muted', title: '參數改變後重新計算' });
  const msg = message(host);
  const card = logCard(host);

  const tb = tabs(host, [{ id: 'fault', label: '故障紀錄' }, { id: 'param', label: '參數表' }, { id: 'trend', label: '趨勢圖' }]);
  const faultText = el('div', { class: 'l74-help' });
  const faults = dataTable<{ i: number; f: (typeof c.vfd.faultLog)[number] }>(tb.panels.fault, {
    compact: true, maxHeight: 170,
    columns: [
      { key: 'i', label: '#', align: 'right', render: (r) => r.i },
      { key: 'code', label: '故障碼', mono: true, render: (r) => r.f.fault },
      { key: 'hz', label: '當時頻率', align: 'right', render: (r) => `${Math.abs(r.f.outputHz).toFixed(1)} Hz` },
      { key: 'v', label: '母線電壓', align: 'right', render: (r) => `${r.f.dcBusVolts.toFixed(0)} V` },
      { key: 'a', label: '電流', align: 'right', render: (r) => `${r.f.amps.toFixed(1)} A` },
    ],
  });
  tb.panels.fault.append(faultText);

  // ---- parameter list next to the values written down at commissioning
  const inputs = new Map<string, HTMLInputElement | HTMLSelectElement>();
  const help = el('div', { class: 'l74-help' }, '點一列看說明。右欄是試車時記下的值。');
  const editor = (d: VfdParamDef): HTMLElement => {
    const input = d.options
      ? el('select', {}, d.options.map((o) => el('option', { value: String(o.value) }, `${o.value}：${o.label}`)))
      : el('input', { type: 'number', min: d.min, max: d.max, step: d.step });
    input.setAttribute('aria-label', `${d.code} ${d.name}`);
    input.dataset.param = d.code;
    input.value = String(c.vfd.getParam(d.code));
    if (LOCKED[d.code]) { input.disabled = true; input.title = LOCKED[d.code]; }
    input.addEventListener('change', () => {
      const v = Number(input.value);
      const before = c.vfd.getParam(d.code);
      const r = input.value.trim() === '' ? { ok: false, error: 'out-of-range' } : c.setParam(d.code, v);
      if (r.ok) { if (before !== v) { log.add(`${d.code} ${d.name}：${before} → ${v} ${d.options ? '' : d.unit}`); judged = 0; card.hide(); } explain(d); }
      else {
        input.value = String(before);
        help.textContent = `${d.code} 沒有寫入：${r.error === 'locked-while-running' ? '這個參數要在停止時才能改。' : `範圍是 ${d.min}–${d.max} ${d.unit}。`}`;
      }
      refresh();
    });
    inputs.set(d.code, input);
    return input;
  };
  const explain = (d: VfdParamDef) => { help.textContent = `${d.code} ${d.name}：${d.help}${LOCKED[d.code] ? `（${LOCKED[d.code]}。）` : ''}`; };
  const optionText = (d: VfdParamDef, v: number) => d.options ? `${v}：${d.options.find((o) => o.value === v)?.label ?? ''}` : `${v} ${d.unit}`;
  const table = dataTable<VfdParamDef>(tb.panels.param, {
    compact: true, rows: DEFS, onRowClick: (d) => explain(d),
    columns: [
      { key: 'code', label: '參數', mono: true }, { key: 'name', label: '名稱' },
      { key: 'now', label: '現在值', render: (d) => editor(d) },
      { key: 'rec', label: '試車紀錄', render: (d) => optionText(d, COMMISSIONED[d.code]) },
    ],
  });
  table.el.classList.add('l74-param');
  tb.panels.param.append(help);

  const vPlot = new Plot2D(tb.panels.trend, { title: '直流母線電壓（V）', series: [{ name: 'Vdc', color: '--series-5' }], xWindow: 25, height: 130, yRange: [270, 450] });
  vPlot.setMarkers([{ y: 410, label: 'OV 跳脫 410 V', color: '--danger' }]);
  const fPlot = new Plot2D(tb.panels.trend, { title: '輸出頻率（Hz）', xLabel: 't (s)', series: [{ name: 'f', color: '--series-1' }], xWindow: 25, height: 130, yRange: [0, 70] });
  const log = checkLog(host);
  const check = taskChecker(ctx, { 'fix-drive-trip': () => c.solved });

  const settled = () => { const s = c.vfd.state; return s.status === 'running' || ((s.status === 'ready' || !!s.fault) && !c.run && Math.abs(s.motorRpm) < 5); };

  function start(): void {
    const s = c.vfd.state;
    if (s.fault) { msg.set('變頻器還在故障狀態，不接受啟動。先看故障紀錄，再按 RESET。', 'warn'); return; }
    if (s.status === 'ready' && Math.abs(s.motorRpm) > 30) { msg.set('馬達還在滑行，等它停下再啟動（可以按「快轉到穩定」）。', 'warn'); return; }
    c.run = true;
  }

  function advance(dt: number): void {
    const s = c.step(dt);
    belt.setMotorRpm(s.motorRpm);
    belt.step(dt);
    const f = c.vfd.faultLog;
    while (faultsLogged < f.length) { const x = f[faultsLogged++]; vPlot.push(c.t, [x.dcBusVolts]); fPlot.push(c.t, [Math.abs(x.outputHz)]); log.add(`跳脫 ${x.fault}：母線 ${x.dcBusVolts.toFixed(0)} V`, 'error'); }
    vPlot.push(c.t, [s.dcBusVolts]); fPlot.push(c.t, [Math.abs(s.outputHz)]);
    while (judged < c.stops.length) {
      const r = c.stops[judged++];
      if (!r.fault) log.add(`60 Hz 停車：${r.seconds.toFixed(1)} s，母線最高 ${r.peakBus.toFixed(0)} V${r.ok ? '' : `，超過 ${STOP_LIMIT_S} s`}`, r.ok ? 'ok' : 'warn');
      check();
      if (c.solved) card.show(4);
    }
    if (++frame % 6 === 0) refresh();
  }

  function refresh(): void {
    const s = c.vfd.state, last = c.stops[c.stops.length - 1];
    pill.set(s.fault ? `跳脫 ${s.fault}` : s.status === 'running' ? `已到 ${s.outputHz.toFixed(0)} Hz` : STATUS[s.status], s.fault ? 'danger' : s.status === 'running' ? 'ok' : s.status === 'ready' ? 'muted' : 'warn');
    rVdc.set(s.dcBusVolts.toFixed(0));
    streak.set(`正常停車 ${Math.min(c.streak, STOPS_TO_PASS)} / ${STOPS_TO_PASS} 次`, c.solved ? 'ok' : 'muted');
    if (faults.rows.length !== c.vfd.faultLog.length) {
      faults.setRows(c.vfd.faultLog.map((f, i) => ({ i: i + 1, f })).reverse());
      const code = c.vfd.faultLog[c.vfd.faultLog.length - 1]?.fault;
      if (code) { const d = describeVfdFault(code); faultText.textContent = `手冊 ${d.code}「${d.name}」：${d.meaning}可能原因：${d.causes.join('；')}`; }
    }
    if (fast) return;
    if (s.fault) msg.set(`跳脫 ${s.fault}，輸出已切斷${Math.abs(s.motorRpm) > 5 ? '，馬達自由滑行中' : ''}。RESET 只清掉故障，不會清掉原因：先看故障紀錄，再決定改什麼。`, 'danger');
    else if (c.solved) msg.set(`✓ 連續 ${STOPS_TO_PASS} 次從 60 Hz 停車，沒有跳脫，也都在 ${STOP_LIMIT_S} 秒內停穩。`, 'ok');
    else if (s.status === 'accelerating') msg.set('加速中，等它到 60 Hz 再停車測試。');
    else if (s.status === 'running' && s.outputHz < 59) msg.set(`只到 ${s.outputHz.toFixed(0)} Hz，從這裡停車不算驗證。產線要跑 60 Hz：P11 或 P21 是不是和試車紀錄不同？`, 'warn');
    else if (c.run && s.status === 'ready') msg.set('啟動指令送出了，變頻器沒有動。對照試車紀錄，看 P20 運轉指令來源。', 'warn');
    else if (s.status === 'running') msg.set('已到 60 Hz。按「停止」，看直流母線電壓。');
    else if (s.status === 'decelerating') msg.set('減速中：輸送帶的動能經由馬達回到變頻器的直流母線。');
    else if (Math.abs(s.motorRpm) > 30) msg.set('輸出已關閉，馬達自由滑行中。');
    else if (last && !last.ok) msg.set(last.fault ? '剛才停車又跳脫了。一次只改一個參數，再測。' : `沒有跳脫，但花了 ${last.seconds.toFixed(1)} 秒才停穩，超過 ${STOP_LIMIT_S} 秒的要求。`, 'warn');
    else if (last) msg.set(`這次 ${last.seconds.toFixed(1)} 秒停穩。再測一次，確認不是碰巧。`, 'ok');
    else msg.set('故障已清除。啟動到 60 Hz 再停車，看現象會不會重現。');
  }
  refresh();

  return {
    destroy() { demo.cancel(); view.destroy(); vPlot.destroy(); fPlot.destroy(); },
    async solve() {
      demo.cancel(); fast = true;
      c = new DriveCase(); judged = 0; faultsLogged = c.vfd.faultLog.length;
      vPlot.clear(); fPlot.clear(); card.hide();
      inputs.forEach((i, code) => { i.value = String(c.vfd.getParam(code)); });
      refresh();
      const say = (t: string) => { msg.set(`看解答：${t}`, 'accent'); log.add(`看解答：${t}`); };
      tb.select('fault');
      say('故障紀錄全是 OV，都發生在停車時：回生能量讓直流母線電壓過高。');
      await demo.wait(700);
      tb.select('param');
      const p13 = inputs.get('P13')!;
      p13.value = String(COMMISSIONED.P13);
      p13.dispatchEvent(new Event('change'));
      say('比對試車紀錄，只有 P13 減速時間不同：1 s → 6 s。');
      await demo.wait(700);
      tb.select('trend');
      say('RESET 後，從 60 Hz 停車兩次驗證。');
      c.reset();
      for (let i = 0; i < STOPS_TO_PASS; i++) {
        c.run = true;
        await demo.fast(advance, () => c.vfd.state.status === 'running');
        c.run = false;
        await demo.fast(advance, () => c.stops.length > i);
      }
      fast = false; refresh();
    },
  };
}
