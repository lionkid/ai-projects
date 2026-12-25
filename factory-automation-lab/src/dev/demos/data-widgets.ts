/** Gallery demo: OPC UA client panel, MQTT playground (SequenceDiagram + topic tree) and OEE bars. */
import type { DevDemo } from '@/app/devGallery';
import {
  el, simTitle, button, select, toggle, slider, note, kv, textField, selectField, configPanel, statusPill, dataTable, createLoop, led,
} from '@/ui';
import { SequenceDiagram } from '@/ui/sequenceDiagram';
import { treeView, type TreeNode } from '@/ui/treeView';
import {
  MqttBroker, packetLabel, describePacket, describeBrokerEvent, describeConnectRefusal, describeTopicIssue, validateTopicName, validateTopicFilter,
  type MqttClient, type MqttPacket, type QoS,
} from '@/sim/mqtt';

const fmtT = (ms: number): string => `${(ms / 1000).toFixed(2)} s`;

// ------------------------------------------------------------------------------- MQTT
function mountMqtt(host: HTMLElement): () => void {
  simTitle(host, 'MQTT 遊樂場：Broker 與三個 Client', 'sequenceDiagram.ts / treeView.ts');
  const broker = new MqttBroker({ seed: 11, sysTopics: true });
  const specs = [
    { id: 'plc-1', label: 'PLC 閘道 plc-1', kind: 'gateway' as const, options: { clientId: 'plc-1', keepAliveS: 6, will: { topic: 'factory/line1/plc-1/status', payload: 'offline', qos: 1 as QoS, retain: true } } },
    { id: 'hmi-1', label: 'HMI hmi-1', kind: 'hmi' as const, options: { clientId: 'hmi-1', keepAliveS: 30 } },
    { id: 'historian', label: 'Historian', kind: 'database' as const, options: { clientId: 'historian', keepAliveS: 30, cleanSession: false } },
  ];
  const clients = new Map<string, MqttClient>();

  // ---- sequence diagram fed by the packet log and the broker events
  const detail = el('div', { class: 'fa-note', style: { minHeight: '2.6em' } }, '點一下時序圖裡的封包，這裡會說明它的意義。');
  const seq = new SequenceDiagram(host, {
    actors: [{ id: 'plc-1', label: 'plc-1', kind: 'gateway' }, { id: 'broker', label: 'Broker :1883', kind: 'broker' }, { id: 'hmi-1', label: 'hmi-1', kind: 'hmi' }, { id: 'historian', label: 'historian', kind: 'database' }],
    maxHeight: 300,
    onSelect: (m) => { const p = m.data as MqttPacket; detail.textContent = `${packetLabel(p)}（${p.bytes} bytes）：${describePacket(p)}`; },
  });
  host.appendChild(detail);
  let showPings = false;
  const offPacket = broker.onPacket((p) => {
    if (!showPings && (p.type === 'PINGREQ' || p.type === 'PINGRESP')) return;
    const c2b = p.dir === 'c2b';
    const ack = p.type === 'PUBACK' || p.type === 'PUBREC' || p.type === 'PUBCOMP' || p.type === 'CONNACK' || p.type === 'SUBACK' || p.type === 'UNSUBACK' || p.type === 'PINGRESP';
    seq.add({
      from: c2b ? p.clientId : 'broker', to: c2b ? 'broker' : p.clientId, label: packetLabel(p),
      detail: p.type === 'PUBLISH' ? (p.payload === '' ? '（空 payload）' : p.payload) : undefined,
      tone: p.lost ? 'lost' : p.type === 'PINGREQ' || p.type === 'PINGRESP' ? 'note' : p.returnCode && p.returnCode !== 0 && (p.type === 'CONNACK' || p.returnCode === 0x80) ? 'error' : ack ? 'response' : 'request',
      dashed: ack, time: fmtT(p.tMs), data: p,
    });
  });
  const offEvent = broker.onEvent((e) => {
    if (e.kind === 'will-published' || e.kind === 'keepalive-timeout' || e.kind === 'session-taken-over' || e.kind === 'message-queued' || e.kind === 'session-resumed' || e.kind === 'retained-cleared' || e.kind === 'queue-overflow') {
      seq.note(describeBrokerEvent(e), { over: 'broker', tone: e.kind === 'will-published' || e.kind === 'keepalive-timeout' ? 'warn' : 'muted' });
    }
  });

  // ---- client cards
  const cards = el('div', { class: 'fa-inline', style: { alignItems: 'stretch' } });
  host.appendChild(cards);
  const ui = new Map<string, { lamp: ReturnType<typeof led>; pill: ReturnType<typeof statusPill>; inbox: HTMLElement }>();
  for (const s of specs) {
    const card = configPanel(cards, { title: s.label, compact: true });
    card.el.style.flex = '1 1 200px';
    const lampRow = el('div', { class: 'fa-inline' });
    card.body.appendChild(lampRow);
    const lamp = led(lampRow, { label: 'Client 認為已連線', color: 'green' });
    const pill = statusPill(lampRow, { text: 'Broker：—' });
    const inbox = el('div', { class: 'fa-note mono', style: { margin: '0', gridColumn: '1 / -1' } }, '尚未收到訊息');
    card.body.appendChild(inbox);
    ui.set(s.id, { lamp, pill, inbox });
    button(card.footer, { label: '拔線', small: true, title: '線路中斷，沒有送出 DISCONNECT', onClick: () => clients.get(s.id)?.dropConnection() });
    button(card.footer, { label: '正常離線', small: true, title: '送出 DISCONNECT', onClick: () => clients.get(s.id)?.disconnect() });
    button(card.footer, { label: '重新連線', small: true, onClick: () => connect(s.id) });
  }
  function connect(id: string): void {
    const s = specs.find((x) => x.id === id)!;
    const existing = clients.get(id);
    const r = existing ? existing.reconnect() : broker.connect(s.options);
    if (!r.ok) { seq.note(describeConnectRefusal(r.reason), { over: id, tone: 'danger' }); return; }
    if (!existing) {
      clients.set(id, r.client);
      r.client.onMessage((m) => {
        ui.get(id)!.inbox.textContent = `收到 ${m.topic} = ${m.payload === '' ? '（空）' : m.payload}（QoS ${m.qos}${m.retain ? '，retained' : ''}${m.dup ? '，DUP' : ''}）`;
      });
    }
  }

  // ---- publish / subscribe forms
  const forms = el('div', { class: 'fa-inline', style: { alignItems: 'stretch' } });
  host.appendChild(forms);
  const pubPanel = configPanel(forms, { title: '發佈 PUBLISH', compact: true });
  pubPanel.el.style.flex = '1 1 280px';
  const pubWho = selectField(pubPanel.body, { label: 'Client', value: 'plc-1', options: specs.map((s) => ({ value: s.id, label: s.id })) });
  const pubTopic = textField(pubPanel.body, { label: 'Topic', value: 'factory/line1/filler/speed', mono: true, validate: (v) => describeTopicIssue(validateTopicName(v)) || null });
  const pubPayload = textField(pubPanel.body, { label: 'Payload', value: '118.4', mono: true });
  const pubQos = selectField(pubPanel.body, { label: 'QoS', value: '1', options: ['0', '1', '2'].map((v) => ({ value: v, label: `QoS ${v}` })) });
  const pubRetain = toggle(pubPanel.footer, { label: 'Retain' });
  let counter = 0;
  button(pubPanel.footer, {
    label: '發佈', variant: 'primary', small: true, onClick: () => {
      const c = clients.get(pubWho.value);
      if (!c || !pubTopic.valid) return;
      const r = c.publish(pubTopic.value, pubPayload.value, { qos: Number(pubQos.value) as QoS, retain: pubRetain.value });
      pubPanel.setStatus(r.ok ? `已送出 #${++counter}` : r.reason === 'not-connected' ? '尚未連線' : 'Topic 不合法', r.ok ? 'ok' : 'danger');
    },
  });
  const subPanel = configPanel(forms, { title: '訂閱 SUBSCRIBE', compact: true });
  subPanel.el.style.flex = '1 1 240px';
  const subWho = selectField(subPanel.body, { label: 'Client', value: 'hmi-1', options: specs.map((s) => ({ value: s.id, label: s.id })) });
  const subFilter = textField(subPanel.body, { label: 'Topic filter', value: 'factory/+/filler/#', mono: true, validate: (v) => describeTopicIssue(validateTopicFilter(v)) || null });
  const subQos = selectField(subPanel.body, { label: '最高 QoS', value: '1', options: ['0', '1', '2'].map((v) => ({ value: v, label: `QoS ${v}` })) });
  button(subPanel.footer, {
    label: '訂閱', variant: 'primary', small: true, onClick: () => {
      const c = clients.get(subWho.value);
      if (!c || !subFilter.valid) return;
      const r = c.subscribe(subFilter.value, Number(subQos.value) as QoS);
      subPanel.setStatus(r.ok ? `核准 QoS ${r.granted}` : r.reason === 'not-connected' ? '尚未連線' : '被拒絕', r.ok ? 'ok' : 'danger');
    },
  });
  button(subPanel.footer, { label: '取消訂閱', small: true, onClick: () => { if (subFilter.valid) clients.get(subWho.value)?.unsubscribe(subFilter.value); } });

  // ---- link impairment and time
  const linkRow = el('div', { class: 'fa-controls compact' });
  host.appendChild(linkRow);
  slider(linkRow, { label: 'plc-1 封包遺失率', min: 0, max: 0.6, step: 0.05, value: 0, format: (v) => `${Math.round(v * 100)} %`, onInput: (v) => clients.get('plc-1')?.setLink({ lossRate: v }) });
  slider(linkRow, { label: 'plc-1 延遲', min: 0, max: 400, step: 20, value: 60, unit: 'ms', onInput: (v) => clients.get('plc-1')?.setLink({ latencyMs: v }) });
  const speed = select(linkRow, { label: '時間倍率', value: '1', options: [{ value: '1', label: '1×' }, { value: '5', label: '5×' }] });
  toggle(linkRow, { label: '顯示 PINGREQ / PINGRESP', onChange: (v) => { showPings = v; } });
  button(linkRow, { label: '清除時序圖', small: true, onClick: () => { seq.clear(); detail.textContent = '點一下時序圖裡的封包，這裡會說明它的意義。'; } });

  // ---- broker state: topic tree, sessions
  simTitle(host, 'Broker 內部狀態', 'topic tree / sessions');
  const tree = treeView(host, { roots: [], maxHeight: 190, ariaLabel: 'MQTT topic 樹', emptyText: '（還沒有任何訊息經過 Broker）' });
  const sessions = dataTable<ReturnType<MqttBroker['sessionInfo']>[number]>(host, {
    compact: true, caption: 'Sessions（Broker 的觀點）',
    columns: [
      { key: 'clientId', label: 'Client ID', mono: true },
      { key: 'connected', label: '連線', render: (r) => (r.connected ? '線上' : '離線') },
      { key: 'persistent', label: 'Session', render: (r) => (r.persistent ? '保留' : 'clean') },
      { key: 'subscriptions', label: '訂閱', mono: true, render: (r) => r.subscriptions.map((s) => `${s.filter} (q${s.qos})`).join(', ') || '—' },
      { key: 'queued', label: '排隊', align: 'right', mono: true },
      { key: 'inflight', label: '未確認', align: 'right', mono: true },
    ],
    rowKey: (r) => r.clientId,
  });
  const known = new Map<string, number>();
  function syncTree(): void {
    const topics = broker.topics();
    let structural = false;
    for (const t of topics) if (!known.has(t.topic)) structural = true;
    if (structural) {
      const rootNodes: TreeNode[] = [];
      for (const t of topics) {
        const parts = t.topic.split('/');
        let level = rootNodes;
        let path = '';
        parts.forEach((part, i) => {
          path = i ? `${path}/${part}` : part;
          let n = level.find((x) => x.id === path);
          if (!n) { n = { id: path, label: part === '' ? '（空）' : part, children: [] }; level.push(n); }
          if (i === parts.length - 1) { n.sublabel = t.lastPayload; n.badge = t.retained ? `R ×${t.count}` : `×${t.count}`; n.tone = t.retained ? 'accent' : 'muted'; }
          level = n.children!;
        });
      }
      const open = topics.flatMap((t) => t.topic.split('/').map((_, i, a) => a.slice(0, i + 1).join('/')));
      tree.setRoots(rootNodes);
      for (const id of open) tree.expand(id, true);
    }
    for (const t of topics) {
      const prev = known.get(t.topic);
      if (!structural && prev !== t.count) tree.update(t.topic, { sublabel: t.lastPayload, badge: t.retained ? `R ×${t.count}` : `×${t.count}`, tone: t.retained ? 'accent' : 'muted' });
      if (prev !== t.count) tree.flash(t.topic);
      known.set(t.topic, t.count);
    }
  }
  function syncStatus(): void {
    for (const s of specs) {
      const c = clients.get(s.id);
      const u = ui.get(s.id)!;
      u.lamp.set(!!c?.connected);
      const online = broker.isConnected(s.id);
      u.pill.set(online ? 'Broker：線上' : 'Broker：離線', online ? 'ok' : 'muted');
    }
    sessions.setRows(broker.sessionInfo());
  }

  // ---- initial scene
  for (const s of specs) connect(s.id);
  clients.get('plc-1')?.setLink({ latencyMs: 60 });
  clients.get('hmi-1')?.subscribe('factory/#', 0);
  clients.get('historian')?.subscribe('factory/+/filler/#', 1);
  clients.get('plc-1')?.publish('factory/line1/plc-1/status', 'online', { qos: 1, retain: true });
  clients.get('plc-1')?.publish('factory/line1/filler/speed', '118.4', { qos: 1 });

  let last = '';
  const loop = createLoop((dt) => {
    broker.advance(dt * 1000 * Number(speed.value));
    syncTree();
    const sig = JSON.stringify(broker.sessionInfo()) + specs.map((s) => clients.get(s.id)?.connected).join();
    if (sig !== last) { last = sig; syncStatus(); }
  });
  loop.start();
  note(host, 'plc-1 的 Keep Alive 是 6 秒：拔線後 Broker 要等 9 秒（1.5 倍）才會發佈它的遺囑。Historian 用 Clean Session = 0，離線期間的 QoS 1 訊息會替它排隊。');
  return () => { loop.stop(); offPacket(); offEvent(); seq.destroy(); };
}

const demo: DevDemo = {
  title: '資料層元件：OPC UA、MQTT、OEE',
  mount(host) {
    const teardowns: (() => void)[] = [];
    teardowns.push(mountMqtt(host));
    void kv;
    return () => { for (const t of teardowns) t(); };
  },
};
export default demo;
