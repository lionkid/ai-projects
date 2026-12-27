/** Case 5: the replacement meter PM1 still has its factory serial format; SCADA1 shows question marks. */
import type { LessonContext } from '@/types';
import { describeGatewayEvent, describeSlaveOutcome } from '@/sim/modbus';
import { button, configPanel, dataTable, el, presetChips, selectField, statusPill, tabs, taskChecker, type Scene } from '@/ui';
import { CommPlant, FACTORY_UART, PING_TARGETS, POLLS_TO_PASS, ScadaScreen, UNIT, showNumber, truthOf, uartText, type DeviceId, type ScadaTag } from './logic';
import { Demo, checkLog, logCard, message, workOrder } from './parts';

type Node = DeviceId | 'GW1';
const NODES: { id: Node; zh: string }[] = [{ id: 'GW1', zh: '閘道器（序列埠）' }, { id: 'TC1', zh: '溫控器' }, { id: 'PM1', zh: '電表' }, { id: 'VFD1', zh: '變頻器' }];
const IDS: DeviceId[] = ['TC1', 'PM1', 'VFD1'];
const PANEL_TAG: Record<DeviceId, string> = { TC1: 'PV', PM1: 'V', VFD1: 'Hz' };

export function commScene(host: HTMLElement, ctx: LessonContext): Scene {
  workOrder(host, 'SCADA1：電表的值變成問號', '案例五', '畫面上電表那幾格都變成問號了，其他的還在跳。', 'PM1 昨天故障，換了一台同型號的新品。站號已經設成 2。');
  const demo = new Demo();
  let plant!: CommPlant, scada!: ScadaScreen;
  let node: Node = 'GW1';
  let known = false;

  const cards = el('div', { class: 'l74-cards' });
  host.append(cards);
  const bar = el('div', { class: 'fa-inline l74-bar' });
  host.append(bar);
  const streak = statusPill(bar, { text: '' });
  bar.append(el('span', { class: 'l74-cap' }, 'SCADA1 → SW1 → GW1 → RS-485 → TC1、PM1、VFD1'));
  const msg = message(host);
  const card = logCard(host);
  const tb = tabs(host, [{ id: 'ping', label: 'ping' }, { id: 'gw', label: '閘道器診斷' }, { id: 'dev', label: '設備面板' }], { onChange: () => paint() });

  // ---- ping
  const pingBar = el('div', { class: 'fa-inline l74-bar' });
  tb.panels.ping.append(pingBar, el('div', { class: 'l74-help' }, '從 SCADA1 發出。PM1 掛在 RS-485 上，沒有 IP 位址，所以 ping 只能查到 GW1 為止。'));
  const ping = (t: { name: string; ip: string }): void => { const r = plant.ping(t.ip); log.add(`ping ${t.name}：${r.text}`, r.ok ? 'ok' : 'error'); };
  PING_TARGETS.forEach((t) => button(pingBar, { label: `ping ${t.name}`, small: true, title: t.ip, onClick: () => ping(t) }));

  // ---- gateway diagnostics: result per unit id, events of the last job
  let unit: DeviceId = 'TC1';
  const statusText = (id: DeviceId): [string, 'ok' | 'danger' | 'muted'] => {
    const g = plant.last.get(id)?.gateway;
    if (!g) return ['—', 'muted'];
    return g.status === 'ok' ? ['有回應', 'ok'] : [`${g.attempts.length} 次都逾時 → 例外碼 0B`, 'danger'];
  };
  const gw = dataTable<DeviceId>(tb.panels.gw, {
    compact: true, rowKey: (d) => d, onRowClick: (d) => { unit = d; paint(); },
    columns: [
      { key: 'u', label: '站號', align: 'right', render: (d) => UNIT[d] }, { key: 'd', label: '設備', render: (d) => d },
      { key: 's', label: '序列埠結果', render: (d) => { const [t, tone] = statusText(d); return el('span', { class: `fa-pill ${tone}` }, t); } },
    ],
  });
  const evBox = el('div', { class: 'l74-mono' });
  tb.panels.gw.append(el('div', { class: 'l74-cap' }, '選取站號的最近一次轉送（點上表切換）'), evBox);

  // ---- device panels
  const chips = presetChips(tb.panels.dev, NODES.map((n) => ({ label: n.id, apply: () => { node = n.id; renderPanel(); } })), { label: '設備' });
  const panelHost = el('div');
  tb.panels.dev.append(panelHost);
  let panelInfo: () => void = () => undefined;
  function renderPanel(): void {
    chips.highlight(NODES.findIndex((n) => n.id === node));
    panelHost.replaceChildren();
    const u = plant.uartOf(node), id = node;
    const p = configPanel(panelHost, { title: `${id} ${NODES.find((n) => n.id === id)!.zh}`, compact: true });
    const changed = () => {
      demo.cancel(); scada.changed(); known = false; card.hide();
      log.add(`${id} 通訊設定改為 ${uartText(plant.uartOf(id))}`);
      msg.set(`設定變更了，SCADA1 每秒輪詢一次；要連續 ${POLLS_TO_PASS} 輪全部讀對。`);
      paint();
    };
    selectField(p.body, { label: '鮑率', value: String(u.baud), options: [9600, 19200, 38400].map((b) => ({ value: String(b), label: `${b} bit/s` })), onChange: (v) => { plant.setUart(id, { baud: Number(v) }); changed(); } });
    selectField(p.body, {
      label: '資料格式', value: `${u.parity}${u.stopBits}`, options: [{ value: 'E1', label: '8E1（偶同位）' }, { value: 'O1', label: '8O1（奇同位）' }, { value: 'N1', label: '8N1（無同位）' }],
      onChange: (v) => { plant.setUart(id, { parity: v[0] as 'E' | 'O' | 'N', stopBits: 1 }); changed(); },
    });
    const info = el('div', { class: 'l74-help' });
    p.footer.append(info);
    panelInfo = () => {
      if (id === 'GW1') { info.textContent = '匯流排的主站。這條匯流排規劃為 19200 8E1，站號 1–3。'; return; }
      const tag = scada.tags.find((t) => t.id === PANEL_TAG[id])!;
      const view = plant.last.get(id)?.gateway?.attempts[0]?.slaves.find((s) => s.nodeId === id);
      info.textContent = `面板顯示 ${truthOf(plant, tag.id).toFixed(tag.digits)} ${tag.unit}。站號 ${UNIT[id]}。通訊狀態：${view ? describeSlaveOutcome(view.outcome) : '—'}。`;
    };
    panelInfo();
  }
  const log = checkLog(host);
  const check = taskChecker(ctx, { 'fix-comm': () => scada.solved && plant.onPlan });

  function tile(t: ScadaTag): HTMLElement {
    const r = scada.readings.get(t.id);
    const ok = !!r && r.value !== null;
    return el('div', { class: `l74-card ${ok ? 'good' : 'bad'}`, 'data-tag': t.id }, el('small', {}, `${t.device} ${t.zh}`), el('b', {}, ok ? `${showNumber(r.value!, t.digits)} ${t.unit}` : '???'));
  }
  function paint(): void {
    cards.replaceChildren(...scada.tags.map(tile));
    streak.set(`連續讀對 ${Math.min(scada.streak, POLLS_TO_PASS)} / ${POLLS_TO_PASS} 輪`, scada.solved && plant.onPlan ? 'ok' : 'muted');
    if (tb.active === 'gw') {
      gw.setRows([...IDS]); gw.highlight([unit]);
      evBox.replaceChildren(...(plant.last.get(unit)?.gateway?.events ?? []).map((e) => el('div', {}, `${e.tMs.toFixed(0).padStart(4)} ms　${describeGatewayEvent(e)}`)));
    }
    if (tb.active === 'dev') panelInfo();
  }
  function poll(): void {
    scada.poll();
    paint();
    check();
    if (scada.solved && !plant.onPlan) {
      msg.set('五個值都讀得到，但你為了一台新電表改了整條匯流排，和規劃的 19200 8E1 不符，下一個照文件換設備的人會再斷線一次。把大家改回去，只改 PM1。', 'warn');
    } else if (scada.solved && !known) {
      known = true;
      msg.set(`✓ 五個值連續 ${POLLS_TO_PASS} 輪都讀對。修好了，而且驗證過了。`, 'ok');
      log.add(`連續 ${POLLS_TO_PASS} 輪全部讀對`, 'ok');
      card.show(5);
    } else if (!scada.solved && [...scada.readings.values()].filter((r) => r.value === null).some((r) => r.outcome.gateway?.unitId !== UNIT.PM1)) {
      msg.set('現在連原本正常的設備也讀不到了。改到大家共用的設定會影響整條匯流排：先改回去。', 'warn');
    }
  }
  function load(): void {
    plant = new CommPlant(FACTORY_UART);
    scada = new ScadaScreen(plant, ['V', 'A', 'kW', 'PV', 'Hz']);
    scada.poll();
    known = false; card.hide();
    renderPanel(); paint();
  }
  load();
  msg.set('SCADA1 到 PM1 中間隔著網路、閘道器和匯流排。先分段：問題在 GW1 之前，還是之後？');
  const timer = window.setInterval(poll, 1000);

  return {
    destroy() { demo.cancel(); window.clearInterval(timer); },
    async solve() {
      demo.cancel(); node = 'GW1'; load();
      const say = (t: string) => { msg.set(`看解答：${t}`, 'accent'); log.add(`看解答：${t}`); };
      tb.select('ping');
      say('ping GW1 有回應，TC1、VFD1 也讀得到：網路和閘道器沒問題。');
      ping(PING_TARGETS[0]);
      await demo.wait(700);
      unit = 'PM1'; tb.select('gw'); paint();
      say('閘道器問站號 2 每次都逾時：只有 PM1 這一台不回答。');
      await demo.wait(800);
      node = 'PM1'; tb.select('dev'); renderPanel();
      say('PM1 收得到字元但看不懂，因為它還是出廠的 9600 8N1。改成 19200 8E1。');
      await demo.wait(700);
      plant.setUart('PM1', { baud: 19200, parity: 'E', stopBits: 1 });
      scada.changed(); renderPanel();
      for (let i = 0; i < POLLS_TO_PASS; i++) { await demo.wait(180); poll(); }
    },
  };
}
