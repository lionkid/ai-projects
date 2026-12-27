import type { LessonContext } from '@/types';
import { describeTopicIssue, validateTopicName } from '@/sim/mqtt';
import { Plot2D, button, configPanel, createLoop, el, logConsole, note, numberField, select, selectField, simTitle, taskChecker, textField, type Scene } from '@/ui';
import { ENERGY_TOPIC, EdgeBench, OUTAGE_S, VOLTAGE_TOPIC, meterAt } from './logic';
import { card, checklist, seconds, waiter, zh } from './parts';

/** Step 5: map PM1's registers to topics, set deadbands and survive an uplink outage. */
export function edgeScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '電表 PM1 → 邊緣閘道 → Broker → 儀表板', 'Modbus 轉 MQTT');
  const bench = new EdgeBench();

  const cards = el('div', { class: 'mq-cards' });
  host.appendChild(cards);
  const meter = card(cards, 'PM1 面板');
  const dash = card(cards, '儀表板顯示');
  const gate = card(cards, '邊緣閘道');

  const plot = new Plot2D(host, {
    title: '電壓：電表實際值與儀表板的紀錄', xLabel: '量測時間 (s)', yLabel: 'V', height: 180, legend: true, yRange: [214, 226],
    series: [{ name: '電表實際值', color: 'var(--fg-muted)', width: 1.5, dash: [4, 3] }, { name: '儀表板紀錄', color: 'var(--accent)', width: 2 }],
  });

  const actions = el('div', { class: 'fa-inline' });
  host.appendChild(actions);
  const cut = button(actions, { label: `中斷上行連線 ${OUTAGE_S} 秒`, small: true, onClick: () => { bench.startOutage(); update(); } });
  const speed = select(actions, { label: '時間', options: [{ value: '1', label: '1×' }, { value: '5', label: '5×' }], value: '5', onChange: (v) => { loop.speed = Number(v); } });
  const showChecks = checklist(host, [
    '儀表板的電壓與電能一直和電表一致（誤差 2 V、0.05 kWh 以內）',
    '電壓變化才送：訊息數不到掃描次數的一半',
    '中斷 30 秒再恢復後，期間的資料補齊',
    '補送的資料時間順序正確',
  ]);

  // ---- mapping table
  const panel = configPanel(host, { title: '點位對應表', subtitle: 'PM1 站號 2，每秒讀一次' });
  const topicError = (v: string): string | null => zh(describeTopicIssue(validateTopicName(v))) || null;
  const wide = (f: { el: HTMLElement }): void => { f.el.style.gridColumn = '1 / -1'; };
  const vTopic = textField(panel.body, { label: '電壓（參考編號 30001，float32）→ topic', value: 'Voltage', mono: true, validate: topicError });
  wide(vTopic);
  const eTopic = textField(panel.body, { label: '累計電能（參考編號 30011，uint32 × 0.01）→ topic', value: 'Energy', mono: true, validate: topicError });
  wide(eTopic);
  const vBand = numberField(panel.body, { label: '電壓死區', value: 0, min: 0, max: 50, step: 0.1, unit: 'V' });
  const eBand = numberField(panel.body, { label: '電能死區', value: 0, min: 0, max: 50, step: 0.01, unit: 'kWh' });
  const format = selectField(panel.body, { label: '訊息內容', value: 'json', options: [{ value: 'json', label: 'JSON（值、單位、品質、時間）' }, { value: 'raw', label: '只有數值' }] });
  const buffer = selectField(panel.body, { label: '斷線暫存', value: '0', options: [{ value: '0', label: '不暫存' }, { value: '10', label: '10 筆' }, { value: '500', label: '500 筆' }] });
  const applyBtn = button(panel.footer, { label: '套用', variant: 'primary', small: true, onClick: () => { apply(); } });
  note(host, `儀表板已經訂閱 ${VOLTAGE_TOPIC} 與 ${ENERGY_TOPIC}。`);
  const payload = el('pre', { class: 'mq-code' }, '（儀表板還沒收到訊息）');
  host.appendChild(payload);
  const log = logConsole(host, { title: '閘道紀錄', height: 90 });

  const check = taskChecker(ctx, { 'configure-edge': () => bench.verdict().ok });

  function apply(): boolean {
    if (![vTopic, eTopic, vBand, eBand].every((f) => f.valid)) { panel.setStatus('欄位有誤', 'danger'); return false; }
    const problem = bench.apply({
      voltageTopic: vTopic.value, voltageDeadband: vBand.value, energyTopic: eTopic.value, energyDeadband: eBand.value,
      format: format.value, bufferSize: Number(buffer.value),
    });
    panel.setStatus(problem ? '未套用' : '已套用', problem ? 'danger' : 'ok');
    log.log(problem ? zh(problem) : '新的對應表已載入，儀表板的紀錄從頭開始。', { level: problem ? 'error' : 'ok', t: seconds(bench.nowMs) });
    if (!problem) { wasOut = false; seen = -1; }
    update();
    return !problem;
  }

  let wasOut = false;
  let seen = -1;
  function draw(): void {
    const now = bench.nowMs / 1000;
    const from = Math.max(bench.truth[0]?.tMs ?? bench.nowMs, bench.nowMs - 80_000) / 1000;
    plot.setSeries(0, bench.truth.map((t): [number, number] => [t.tMs / 1000, t.voltage]));
    // Hold the last value until the next message: that is what a dashboard displays.
    const held: [number, number][] = [];
    bench.voltage.forEach((s, i) => {
      if (i) held.push([s.tMs / 1000, bench.voltage[i - 1].value]);
      held.push([s.tMs / 1000, s.value]);
    });
    if (bench.voltage.length) held.push([now, bench.voltage[bench.voltage.length - 1].value]);
    plot.setSeries(1, held);
    plot.setRanges([from, Math.max(now, from + 20)], [214, 226]);
  }

  function update(): void {
    const m = meterAt(bench.nowMs);
    meter.set(`${m.voltage.toFixed(1)} V`, `${m.energy.toFixed(2)} kWh`);
    const v = bench.voltage[bench.voltage.length - 1];
    const e = bench.energy[bench.energy.length - 1];
    dash.set(v ? `${v.value.toFixed(1)} V` : '– V', `${e ? e.value.toFixed(2) : '–'} kWh；閘道狀態 ${bench.edgeStatus || '未知'}`);
    const g = bench.gateway;
    const left = bench.outage ? (bench.outage.endMs - bench.nowMs) / 1000 : 0;
    gate.set(!g ? '尚未設定' : bench.inOutage ? `中斷中，剩 ${left.toFixed(0)} s` : '上行正常',
      g ? `掃描 ${g.stats.scans} 次；電壓訊息 ${bench.voltage.length} 筆；暫存 ${g.stats.buffered}、遺失 ${g.stats.dropped}` : '填好對應表後按「套用」', !g ? 'muted' : bench.inOutage ? 'danger' : 'ok');
    cut.disabled = !g || bench.inOutage;
    applyBtn.disabled = bench.inOutage;
    if (bench.inOutage !== wasOut) {
      wasOut = bench.inOutage;
      if (wasOut) log.log('上行連線中斷，南向仍繼續讀電表。', { level: 'warn', t: seconds(bench.nowMs) });
      else if (g) log.log(`連線恢復：補送 ${g.stats.replayed} 筆，遺失 ${g.stats.dropped} 筆。`, { level: g.stats.dropped ? 'error' : 'ok', t: seconds(bench.nowMs) });
    }
    const scans = g?.stats.scans ?? 0;
    if (scans === seen) return;
    seen = scans;
    if (bench.lastPayload) payload.textContent = `儀表板最近收到：${bench.lastPayload}`;
    else payload.textContent = '（儀表板還沒收到訊息：topic 要和它訂閱的一模一樣）';
    const r = bench.verdict();
    showChecks([r.values, r.quiet, r.backfilled, r.backfilled && r.ordered]);
    draw();
    check();
  }

  const loop = createLoop((dt) => { bench.advance(dt * 1000); update(); });
  loop.speed = 5;
  loop.start();
  const { wait, cancel } = waiter();
  update();

  return {
    destroy() { loop.stop(); cancel(); plot.destroy(); },
    async solve(taskId) {
      if (taskId !== 'configure-edge') return;
      loop.speed = 20;
      while (bench.inOutage) await wait(50);
      vTopic.set(VOLTAGE_TOPIC); eTopic.set(ENERGY_TOPIC); vBand.set(1); eBand.set(0); format.set('json'); buffer.set('500');
      apply();
      log.log('電壓死區 1 V 濾掉抖動；電能每次增加都要送；開啟暫存才補得回斷線期間的資料。', { level: 'info' });
      const t0 = bench.nowMs;
      while (bench.nowMs - t0 < 12_000) await wait(50);
      bench.startOutage(); update();
      while (bench.inOutage) await wait(50);
      loop.speed = Number(speed.value);
    },
  };
}
