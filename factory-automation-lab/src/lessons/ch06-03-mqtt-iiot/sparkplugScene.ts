import type { LessonContext } from '@/types';
import { MqttBroker, SparkplugEdgeNode, SparkplugHost, describeSparkplugMessageType, parseSparkplugTopic, type MqttPacket, type SparkplugMessageType } from '@/sim/mqtt';
import { button, createLoop, el, note, simTitle, type Scene } from '@/ui';
import { treeView, type TreeNode } from '@/ui/treeView';
import { packetTrace, zh } from './parts';

/** Step 6 (no task): birth, data and death of one Sparkplug B edge node as the host sees them. */
export function sparkplugScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, 'Sparkplug B 邊緣節點的一生', 'spBv1.0');
  const broker = new MqttBroker({ seed: 2, maxLogEntries: 300 });
  const scada = new SparkplugHost(broker, { hostId: 'SCADA1' });
  // The host connects before the trace starts; every other client id is the edge node.
  scada.connect();
  const scadaId = broker.sessionInfo()[0].clientId;
  const edge = new SparkplugEdgeNode(broker, {
    groupId: 'Plant1', edgeNodeId: 'Line1', keepAliveS: 6,
    devices: [{ deviceId: 'Filler', metrics: [{ name: 'Speed', dataType: 'Double', value: 118.4 }, { name: 'Temperature', dataType: 'Double', value: 22.1 }] }],
  });

  const actions = el('div', { class: 'fa-inline' });
  host.appendChild(actions);
  const connect = button(actions, { label: '節點上線', variant: 'primary', small: true, onClick: () => { edge.connect(); pulled = false; update(); } });
  const change = button(actions, { label: '速度改變', small: true, onClick: () => { speedUp(); } });
  const pull = button(actions, { label: '拔掉網路線', small: true, onClick: () => { edge.dropConnection(); pulled = true; update(); } });
  const state = el('p', { class: 'mq-msg', role: 'status' });
  host.appendChild(state);

  const payload = el('pre', { class: 'mq-code' }, '（點一個 PUBLISH 封包，這裡會拆開它的 topic 與內容）');
  const typeOf = (p: MqttPacket): SparkplugMessageType | null => {
    const r = parseSparkplugTopic(p.topic ?? '');
    return r.ok && r.kind === 'message' ? r.messageType : null;
  };
  const trace = packetTrace(host, broker, {
    actors: [{ id: 'edge', label: 'Line1 節點', kind: 'gateway' }, { id: 'broker', label: 'Broker', kind: 'broker' }, { id: 'host', label: 'SCADA1', kind: 'server' }],
    lane: (id) => (id === scadaId ? 'host' : 'edge'),
    hide: (p) => p.type === 'SUBSCRIBE' || p.type === 'SUBACK' || p.type === 'PUBACK' || (p.type === 'PUBLISH' && !typeOf(p)),
    events: ['keepalive-timeout', 'will-published'], maxHeight: 250, emptyText: '（按「節點上線」）',
    publishText: (p) => ({ label: `${typeOf(p) ?? 'PUBLISH'} (QoS ${p.qos ?? 0})`, detail: p.topic ?? '' }),
    explain: (p) => {
      const type = p.type === 'PUBLISH' ? typeOf(p) : null;
      if (!type) return '';
      payload.textContent = `${p.topic}\n${JSON.stringify(JSON.parse(p.payload ?? '{}', (k, v: unknown) => (k === 'timestamp' && typeof v === 'number' ? Math.round(v) : v)), null, 1)}`;
      return ` ${zh(describeSparkplugMessageType(type))}`;
    },
  });

  simTitle(host, 'SCADA1 自動長出來的標籤');
  const tree = treeView(host, { roots: [], maxHeight: 210, ariaLabel: 'SCADA1 的標籤樹', emptyText: '（還沒有任何節點報到）' });
  host.appendChild(payload);
  note(host, '真正的 Sparkplug B payload 是 Protocol Buffers 二進位格式，這裡用 JSON 呈現相同的欄位。');

  let pulled = false;
  let last = '';
  function update(): void {
    connect.disabled = edge.online;
    change.disabled = pull.disabled = !edge.online;
    const node = scada.node('Plant1', 'Line1');
    const text = !node ? '節點還沒報到，SCADA1 什麼都不知道。'
      : node.online ? `節點在線：SCADA1 不必手動建點，就有了名稱、型別與目前值（seq = ${node.lastSeq}）。`
        : '收到 NDEATH：所有標籤都標成「過期」，不會有人誤信舊數值。';
    state.textContent = pulled && node?.online ? '線拔掉了，broker 還在等 1.5 倍 keep-alive（9 s）…' : text;
    const roots: TreeNode[] = !node ? [] : [{
      id: 'g', label: node.groupId, children: [{
        id: 'n', label: node.edgeNodeId, icon: 'gateway', badge: node.online ? '在線' : '離線', tone: node.online ? 'ok' : 'danger',
        children: [...node.devices.values()].map((d): TreeNode => ({
          id: `d-${d.deviceId}`, label: d.deviceId, badge: d.online ? '在線' : '離線', tone: d.online ? 'ok' : 'danger',
          children: [...d.metrics.values()].map((m): TreeNode => ({ id: `m-${d.deviceId}-${m.name}`, label: m.name, sublabel: `${m.value} (${m.dataType})`, badge: m.stale ? '過期' : undefined, tone: 'warn' })),
        })),
      }],
    }];
    const key = JSON.stringify(roots);
    if (key === last) return;
    last = key;
    tree.setRoots(roots);
    for (const id of ['g', 'n', 'd-Filler']) if (roots.length) tree.expand(id);
  }

  let speed = 118.4;
  function speedUp(): void {
    speed = Number((speed + 1.3).toFixed(1));
    edge.setMetric('Speed', speed, 'Filler');
    edge.publishChanges();
    update();
  }

  const loop = createLoop((dt) => { broker.advance(dt * 1000); update(); });
  loop.start();
  update();

  return { destroy() { loop.stop(); trace.destroy(); } };
}
