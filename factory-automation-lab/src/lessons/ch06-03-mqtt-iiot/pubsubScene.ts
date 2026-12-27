import type { LessonContext } from '@/types';
import { MqttBroker, describeTopicIssue, describeTopicMatch, explainTopicMatch, validateTopicFilter, type MqttClient } from '@/sim/mqtt';
import { button, configPanel, dataTable, el, note, readout, simTitle, taskChecker, textField, toggle, type Scene } from '@/ui';
import { AREA, PLANT_TOPICS, judgeSubscription, type PlantTopic } from './logic';
import { packetTrace, shortTopic, waiter, zh } from './parts';

const START_FILTER = `${AREA}/line1/filler/speed`;
const MES_FILTER = `${AREA}/line1/#`;

/** Steps 1–2: one publishing gateway, the broker, a dashboard and (optionally) the MES. */
export function pubsubScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '發布／訂閱', 'BROKER1 10.20.0.60:1883');
  const broker = new MqttBroker({ seed: 1, maxLogEntries: 300 });
  const open = (clientId: string): MqttClient => {
    const r = broker.connect({ clientId, keepAliveS: 0 });
    if (!r.ok) throw new Error(r.detail);
    return r.client;
  };
  const gateway = open('gateway');
  const dashboard = open('dashboard');
  const mes = open('mes');

  const buttons = el('div', { class: 'fa-inline' });
  host.appendChild(buttons);
  const trace = packetTrace(host, broker, {
    actors: [
      { id: 'gateway', label: '邊緣閘道', kind: 'gateway' }, { id: 'broker', label: 'Broker', kind: 'broker' },
      { id: 'dashboard', label: '儀表板', kind: 'app' }, { id: 'mes', label: 'MES', kind: 'server' },
    ],
    maxHeight: 230, emptyText: '（按「發布一筆」，看訊息怎麼走）',
  });

  // ---- counters: the publisher's effort does not depend on the number of subscribers
  const counters = el('div', { class: 'fa-inline' });
  host.appendChild(counters);
  const outReadout = readout(counters, { label: '閘道送出', unit: '筆' });
  const dashReadout = readout(counters, { label: '儀表板收到', unit: '筆' });
  const mesReadout = readout(counters, { label: 'MES 收到', unit: '筆' });
  let sent = 0;
  let dashCount = 0;
  let mesCount = 0;
  let filter = START_FILTER;
  let round = 0;
  const latest = new Map<string, string>();
  const published = new Set<string>();
  const received = new Map<string, number>();
  const mesReceived = new Map<string, number>();
  dashboard.subscribe(filter);
  dashboard.onMessage((m) => { received.set(m.topic, (received.get(m.topic) ?? 0) + 1); dashCount++; });
  mes.onMessage((m) => { mesReceived.set(m.topic, (mesReceived.get(m.topic) ?? 0) + 1); mesCount++; });

  // ---- the dashboard's subscription
  const panel = configPanel(host, { title: '儀表板的訂閱', subtitle: '一次只用一個 topic filter' });
  const field = textField(panel.body, {
    label: 'Topic filter', value: filter, mono: true,
    validate: (v) => zh(describeTopicIssue(validateTopicFilter(v))) || null,
  });
  field.el.style.gridColumn = '1 / -1';
  button(panel.footer, { label: '訂閱', variant: 'primary', small: true, onClick: () => { subscribe(); } });
  const message = el('p', { class: 'mq-msg', role: 'status' });
  panel.el.appendChild(el('div', { style: { padding: '0 0.6rem 0.5rem' } }, message));

  const topics = el('div', { class: 'mq-topics' });
  host.appendChild(topics);
  const table = dataTable<PlantTopic>(topics, {
    compact: true, rowKey: (t) => t.topic, maxHeight: 360, caption: 'Broker 上的 topic（點一列看為什麼匹配或不匹配）',
    columns: [
      { key: 'topic', label: 'Topic', mono: true, render: (t) => shortTopic(t.topic) },
      { key: 'value', label: '最新值', align: 'right', mono: true, render: (t) => latest.get(t.topic) ?? '–' },
      { key: 'dash', label: '儀表板', align: 'right', render: (t) => received.get(t.topic) ?? '·' },
      { key: 'mes', label: 'MES', align: 'right', render: (t) => mesReceived.get(t.topic) ?? '·' },
    ],
    rows: PLANT_TOPICS,
    onRowClick: (t) => { why.textContent = `${shortTopic(t.topic)}：${zh(describeTopicMatch(explainTopicMatch(filter, t.topic)))}`; },
  });
  const why = note(host, '「…/」代表 demo/plant1/filling/（裝箱區則是 demo/plant1/）。');

  const { wait, cancel } = waiter();
  let running = 0;

  const check = taskChecker(ctx, { 'subscribe-wildcard': () => judgeSubscription(published, new Set(received.keys())).ok });

  function refresh(): void {
    outReadout.set(String(sent)); dashReadout.set(String(dashCount)); mesReadout.set(String(mesCount));
    table.setRows(PLANT_TOPICS);
    table.highlight([...received.keys()], 'ok');
    const v = judgeSubscription(published, new Set(received.keys()));
    if (!v.complete) message.textContent = `目前訂閱：${filter}。發布一整輪，看看誰會收到。`;
    else if (v.ok) message.textContent = '✓ 三條產線的溫度都收到了，沒有多收別的量測。';
    else {
      const parts = [
        v.missing.length ? `少了 ${v.missing.length} 條產線的溫度` : '三條產線的溫度都有',
        v.extra.length ? `多收了 ${v.extra.length} 個不需要的量測` : '沒有多收',
      ];
      message.textContent = `✕ ${parts.join('，')}。`;
    }
    check();
  }

  function subscribe(): boolean {
    if (!field.valid) return false;
    dashboard.unsubscribe(filter);
    filter = field.value;
    published.clear();
    received.clear();
    dashboard.subscribe(filter);
    refresh();
    return true;
  }

  function publish(t: PlantTopic): void {
    const step = t.topic.endsWith('/count') ? sent : (sent % 5) * (t.digits ? 0.1 : 1);
    const value = (t.base + step).toFixed(t.digits);
    latest.set(t.topic, `${value} ${t.unit}`);
    published.add(t.topic);
    sent++;
    gateway.publish(t.topic, value);
    refresh();
  }

  async function publishRound(): Promise<void> {
    const mine = ++running;
    trace.seq.divider(`第 ${++round} 輪`);
    for (const t of PLANT_TOPICS) {
      if (mine !== running) return;
      publish(t);
      await wait(100);
    }
  }

  button(buttons, { label: '發布一筆', variant: 'primary', small: true, title: 'Line 1 充填機速度', onClick: () => publish(PLANT_TOPICS[1]) });
  button(buttons, { label: '發布一整輪', small: true, title: '全部 topic 各發布一筆', onClick: () => { void publishRound(); } });
  toggle(buttons, {
    label: 'MES 也來訂閱 line1/#',
    onChange: (on) => { if (on) mes.subscribe(MES_FILTER); else mes.unsubscribe(MES_FILTER); },
  });
  refresh();

  return {
    destroy() { cancel(); trace.destroy(); },
    async solve(taskId) {
      if (taskId !== 'subscribe-wildcard') return;
      running++;
      field.set(`${AREA}/+/filler/temperature`);
      await wait(400);
      subscribe();
      trace.seq.note('用 + 代替「哪一條線」這一層，其他層寫死，就只會匹配到溫度。', { tone: 'accent' });
      await publishRound();
    },
  };
}
