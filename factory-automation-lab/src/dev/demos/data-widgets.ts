/** Gallery demo: OPC UA client panel, MQTT playground (SequenceDiagram + topic tree) and OEE bars. */
import type { DevDemo } from '@/app/devGallery';
import {
  el, simTitle, button, select, toggle, slider, note, kv, textField, selectField, configPanel, statusPill, dataTable, createLoop, led,
  split, logConsole, meter, legend, controlPanel, row,
} from '@/ui';
import { SequenceDiagram } from '@/ui/sequenceDiagram';
import { treeView, type TreeNode } from '@/ui/treeView';
import {
  MqttBroker, packetLabel, describePacket, describeBrokerEvent, describeConnectRefusal, describeTopicIssue, validateTopicName, validateTopicFilter,
  type MqttClient, type MqttPacket, type QoS,
} from '@/sim/mqtt';
import {
  UaClient, createFillingLineServer, FILLING_LINE_NODES, describeConnectStep, describeStatus, describeNodeClass, formatStatus, formatUaValue, estimateReadBytes,
  type UaSession, type UaSubscription, type UaConnectStep, type UaAttributeRow, type UaNotificationMessage, type UaDataChangeNotification, type UaReferenceDescription,
  type UaSecurityMode, type UaSecurityPolicy, type UaStatusCode, type UaUserIdentity, type UaNodeClass,
} from '@/sim/opcua';
import {
  ProductionLine, IMPROVEMENTS, SIX_BIG_LOSSES, OEE_WORLD_CLASS, describeImprovement,
  type ImprovementKind, type LineTimeKind, type BigLoss,
} from '@/sim/production';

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
  const pubPanel = configPanel(forms, { title: '發布 PUBLISH', compact: true });
  pubPanel.el.style.flex = '1 1 280px';
  const pubWho = selectField(pubPanel.body, { label: 'Client', value: 'plc-1', options: specs.map((s) => ({ value: s.id, label: s.id })) });
  const pubTopic = textField(pubPanel.body, { label: 'Topic', value: 'factory/line1/filler/speed', mono: true, validate: (v) => describeTopicIssue(validateTopicName(v)) || null });
  const pubPayload = textField(pubPanel.body, { label: 'Payload', value: '118.4', mono: true });
  const pubQos = selectField(pubPanel.body, { label: 'QoS', value: '1', options: ['0', '1', '2'].map((v) => ({ value: v, label: `QoS ${v}` })) });
  const pubRetain = toggle(pubPanel.footer, { label: 'Retain' });
  let counter = 0;
  button(pubPanel.footer, {
    label: '發布', variant: 'primary', small: true, onClick: () => {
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
  const linkRow2 = row(linkRow);
  const speed = select(linkRow2, { label: '時間倍率', value: '1', options: [{ value: '1', label: '1×' }, { value: '5', label: '5×' }] });
  toggle(linkRow2, { label: '顯示 PINGREQ / PINGRESP', onChange: (v) => { showPings = v; } });
  button(linkRow2, { label: '清除時序圖', small: true, onClick: () => { seq.clear(); detail.textContent = '點一下時序圖裡的封包，這裡會說明它的意義。'; } });

  // ---- broker state: topic tree, sessions
  simTitle(host, 'Broker 內部狀態', 'topic tree / sessions');
  const tree = treeView(host, { roots: [], maxHeight: 270, ariaLabel: 'MQTT topic 樹', emptyText: '（還沒有任何訊息經過 Broker）' });
  const sessions = dataTable<ReturnType<MqttBroker['sessionInfo']>[number]>(host, {
    compact: true, caption: 'Sessions（Broker 的觀點）',
    columns: [
      { key: 'clientId', label: 'Client ID', mono: true },
      { key: 'connected', label: '連線', render: (r) => el('span', { style: { whiteSpace: 'nowrap' } }, r.connected ? '線上' : '離線') },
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
  note(host, 'plc-1 的 Keep Alive 是 6 秒：拔線後 Broker 要等 9 秒（1.5 倍）才會發布它的遺囑。Historian 用 Clean Session = 0，離線期間的 QoS 1 訊息會替它排隊。');
  return () => { loop.stop(); offPacket(); offEvent(); seq.destroy(); };
}

// ----------------------------------------------------------------------------- OPC UA
const UA_USERS: Record<string, { label: string; identity: UaUserIdentity }> = {
  anonymous: { label: 'Anonymous（匿名）', identity: { type: 'Anonymous' } },
  guest: { label: 'guest（observer：只能讀）', identity: { type: 'UserName', name: 'guest', password: 'guest' } },
  operator: { label: 'operator（可寫 SetSpeed）', identity: { type: 'UserName', name: 'operator', password: 'op123' } },
  engineer: { label: 'engineer（可寫全部參數）', identity: { type: 'UserName', name: 'engineer', password: 'eng123' } },
  typo: { label: 'operator，但密碼打錯', identity: { type: 'UserName', name: 'operator', password: 'op-123' } },
};
const classIcon = (c: UaNodeClass): string => (c === 'Object' ? 'O' : c === 'Variable' ? 'V' : c === 'Method' ? 'fx' : 'T');

function mountOpcUa(host: HTMLElement): () => void {
  simTitle(host, 'OPC UA Client：端點、憑證互信、瀏覽與訂閱', 'sim/opcua + treeView.ts');
  const server = createFillingLineServer({ seed: 7 });
  const client = new UaClient({ applicationName: 'Lab Client' });
  const N = FILLING_LINE_NODES;
  const monitored = [N.Speed, N.Count, N.State, N.Temperature];
  let session: UaSession | null = null;
  let sub: UaSubscription | null = null;
  let offSub: (() => void) | null = null;
  let subStartMs = 0;
  let simMs = 0;
  let selectedId: string | null = null;

  // ---- ① connection
  const cfg = configPanel(host, { title: '① 連線設定' });
  const url = textField(cfg.body, { label: 'Endpoint URL', value: server.endpointUrl, mono: true, hint: 'opc.tcp://主機:埠號，OPC UA 預設埠號是 4840' });
  const endpointKey = (e: { securityMode: string; securityPolicy: string }): string => `${e.securityMode}|${e.securityPolicy}`;
  const endpoint = selectField(cfg.body, {
    label: 'Security Mode / Policy', hint: 'Server 提供的端點（GetEndpoints 的回應）',
    options: server.endpoints.map((e) => ({ value: endpointKey(e), label: `${e.securityMode} / ${e.securityPolicy}` })), value: endpointKey(server.endpoints[0]),
    onChange: () => syncTokens(),
  });
  const user = selectField(cfg.body, { label: '使用者（User Token）', options: Object.entries(UA_USERS).map(([value, u]) => ({ value, label: u.label })), value: 'anonymous' });
  const trust = toggle(cfg.footer, { label: '信任 Server 憑證', value: false, title: 'Client 這一側：把 Server 的憑證放進自己的信任清單' });
  button(cfg.footer, { label: '連線', variant: 'primary', onClick: () => connect() });
  button(cfg.footer, { label: '中斷連線', onClick: () => { disconnect(); cfg.setStatus('未連線', 'muted'); connInfo.textContent = '已中斷連線（CloseSession）。'; showSteps([]); } });
  button(cfg.footer, { label: 'Server 管理員：信任被拒絕的 Client 憑證', onClick: () => trustClient() });
  const connInfo = note(host, '');
  const tokenInfo = note(host, '');
  const trustInfo = note(host, '');
  function syncTokens(): void {
    const e = server.endpoints.find((x) => endpointKey(x) === endpoint.value);
    tokenInfo.textContent = e ? `所選端點接受的登入方式：${e.userTokens.join('、')}${e.securityMode === 'None' ? '｜None：不簽章、不加密，也不檢查憑證' : e.securityMode === 'Sign' ? '｜Sign：訊息有簽章（防竄改），但內容沒有加密' : '｜SignAndEncrypt：訊息簽章並加密'}` : '';
  }
  syncTokens();
  // The four steps of the last connection attempt: one block per step, so that it also reads well on a phone.
  const stepsBox = el('div', { style: { border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', margin: '0.4rem 0 0.7rem', overflow: 'hidden' } });
  host.appendChild(stepsBox);
  function showSteps(list: UaConnectStep[]): void {
    if (!list.length) { stepsBox.replaceChildren(el('div', { class: 'fa-note', style: { padding: '0.4rem 0.6rem', margin: '0' } }, '按「連線」後，這裡會列出連線四個步驟（GetEndpoints → OpenSecureChannel → CreateSession → ActivateSession）各自的結果。')); return; }
    stepsBox.replaceChildren(...list.map((st, i) => el('div', { style: { padding: '0.35rem 0.6rem', borderTop: i ? '1px solid var(--border)' : 'none', fontSize: '0.82rem' } },
      el('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '0.2rem 0.5rem', alignItems: 'center' } },
        el('span', { class: `fa-pill ${st.outcome === 'ok' ? 'ok' : st.outcome === 'failed' ? 'danger' : 'muted'}` }, st.outcome === 'ok' ? '成功' : st.outcome === 'failed' ? '失敗' : '未執行'),
        el('strong', { style: { fontFamily: 'var(--mono)' } }, `${i + 1}. ${st.service}`),
        st.status ? el('span', { style: { fontFamily: 'var(--mono)', color: st.outcome === 'failed' ? 'var(--danger)' : 'var(--fg-muted)' } }, formatStatus(st.status)) : null),
      el('div', { style: { color: 'var(--fg-muted)', marginTop: '0.15rem' } }, describeConnectStep(st)))));
  }

  // ---- ② address space and attributes
  const [left, right] = split(host);
  left.style.minWidth = '0'; // let the tree and the table scroll inside instead of widening the page
  right.style.minWidth = '0';
  left.appendChild(el('div', { class: 'fa-note' }, '② 位址空間（Browse）：徽章是訂閱送來的最新值'));
  const seen = new Set<string>();
  const badgeOf = (id: string): string | undefined => {
    if (!session?.active) return undefined;
    const v = session.read(id);
    return v.status === 'Good' ? formatUaValue(v.value) : v.status;
  };
  const toNode = (r: Pick<UaReferenceDescription, 'nodeId' | 'displayName' | 'nodeClass'>): TreeNode => ({
    id: r.nodeId, label: r.displayName, sublabel: r.nodeId, icon: classIcon(r.nodeClass),
    badge: r.nodeClass === 'Variable' ? badgeOf(r.nodeId) : undefined, tone: 'accent',
    lazy: r.nodeClass === 'Method' ? undefined : () => childrenOf(r.nodeId),
  });
  function childrenOf(id: string): TreeNode[] {
    if (!session?.active) return [];
    const out: TreeNode[] = [];
    for (const r of session.browse(id).references) {
      if (seen.has(r.nodeId)) continue; // a node reachable by two paths is shown once
      seen.add(r.nodeId);
      out.push(toNode(r));
    }
    return out;
  }
  const tree = treeView(left, { roots: [], maxHeight: 400, ariaLabel: 'OPC UA 位址空間', emptyText: '尚未連線：沒有 Session 就不能 Browse。', onSelect: (n) => showAttributes(n?.id ?? null) });
  const attrTitle = el('div', { class: 'fa-note' }, '');
  right.appendChild(attrTitle);
  const attrs = dataTable<UaAttributeRow>(right, {
    compact: true, maxHeight: 230, empty: '在左邊選一個節點。',
    columns: [
      { key: 'attribute', label: 'Attribute', render: (r) => `${r.attribute} (${r.attributeId})` },
      { key: 'text', label: '值', mono: true, render: (r) => (r.value.status === 'Good' ? r.text : `${r.text} [${r.value.status}]`) },
    ],
  });
  function showAttributes(id: string | null): void {
    selectedId = id;
    if (!session?.active || !id) { attrs.setRows([]); attrTitle.textContent = '③ Attributes（Read）：在左邊選一個節點。'; return; }
    const r = session.readAttributes(id);
    attrs.setRows(r.rows);
    const cls = r.rows.find((x) => x.attribute === 'NodeClass')?.text as UaNodeClass | undefined;
    attrTitle.textContent = r.status === 'Good' ? `③ Attributes（Read 一次的結果）：${id}${cls ? `｜${describeNodeClass(cls)}` : ''}` : `讀取 ${id} 失敗：${formatStatus(r.status)}`;
  }
  const acts = controlPanel(right);
  acts.style.gridTemplateColumns = '1fr';
  const setSpeed = slider(acts, { label: '要寫入的 SetSpeed（允許範圍 0–200）', min: 0, max: 260, step: 10, value: 150, unit: '瓶/分' });
  const actRow = row(acts);
  const result = el('div', { class: 'fa-note', style: { minHeight: '2.6em' } }, 'Write 與 Call 的 StatusCode 會顯示在這裡。');
  const report = (what: string, status: UaStatusCode | null): void => {
    result.textContent = status === null ? `${what}：尚未連線，請先按「連線」。` : `${what} → ${formatStatus(status)}：${describeStatus(status)}`;
    if (selectedId) showAttributes(selectedId);
  };
  button(actRow, { label: 'Read（重讀）', small: true, onClick: () => showAttributes(selectedId) });
  button(actRow, { label: 'Write SetSpeed', small: true, onClick: () => report(`Write SetSpeed = ${setSpeed.value}`, session?.active ? session.write(N.SetSpeed, setSpeed.value) : null) });
  for (const m of ['Start', 'Stop', 'Reset'] as const) {
    button(actRow, { label: `Call ${m}`, small: true, onClick: () => report(`Call ${m}()`, session?.active ? session.call(N.Filler, N[m]).status : null) });
  }
  button(actRow, { label: '現場：機台故障', small: true, onClick: () => { server.injectFault(); result.textContent = '充填機進入 Fault：State 變成 Fault、Speed 降到 0。用 Call Reset 復歸後再 Call Start。'; } });
  right.appendChild(result);

  // ---- ③ subscription
  const subCfg = configPanel(host, { title: '④ 訂閱（Subscription）' });
  const ms = (list: number[]): { value: string; label: string }[] => list.map((v) => ({ value: String(v), label: `${v} ms` }));
  const pubInt = selectField(subCfg.body, { label: 'Publishing Interval', hint: 'Server 多久回報一次', options: ms([250, 500, 1000, 2000]), value: '1000', onChange: () => subscribe() });
  const sampInt = selectField(subCfg.body, { label: 'Sampling Interval', hint: 'Server 多久取樣一次', options: ms([100, 250, 500, 1000]), value: '250', onChange: () => subscribe() });
  const dead = selectField(subCfg.body, {
    label: 'Speed 的 Deadband（絕對值）', hint: '變化不超過這個量就不回報',
    options: [{ value: '0', label: '不設（有變就報）' }, { value: '0.5', label: '0.5 瓶/分' }, { value: '2', label: '2 瓶/分' }, { value: '10', label: '10 瓶/分' }], value: '0', onChange: () => subscribe(),
  });
  button(subCfg.footer, { label: '建立／重建訂閱', variant: 'primary', onClick: () => subscribe() });
  button(subCfg.footer, { label: '刪除訂閱', onClick: () => { unsubscribe(); subCfg.setStatus('沒有訂閱', 'muted'); subInfo.textContent = '訂閱已刪除（DeleteSubscriptions）：Server 不再回報，值要靠自己 Read。'; } });
  const subInfo = note(host, '');
  const log = logConsole(host, { title: 'Publish Response（Server 送來的通知）', height: 132, maxLines: 80, placeholder: '（尚無通知）' });
  const stats = kv(host, ['Publish 回應', '其中 Keep-alive', '資料變化通知', '訂閱流量', '同樣的取樣率改用輪詢 Read']);
  const shortName = (id: string): string => id.slice(id.lastIndexOf('.') + 1);
  const shown = (n: UaDataChangeNotification): string => (n.value.status === 'Good' ? formatUaValue(n.value.value) : n.value.status);

  function onPublish(m: UaNotificationMessage): void {
    const t = `${(server.nowMs / 1000).toFixed(1)} s`;
    if (m.keepAlive) { log.log(`Keep-alive：這段時間沒有任何值改變（${m.bytes} bytes）`, { t, level: 'muted' }); return; }
    const latest = new Map<string, UaDataChangeNotification>();
    for (const n of m.notifications) latest.set(n.nodeId, n);
    const overflow = m.notifications.some((n) => n.overflow);
    const text = Array.from(latest, ([id, n]) => `${shortName(id)}=${shown(n)}`).join('、');
    log.log(`#${m.sequenceNumber}：${m.notifications.length} 筆通知（${m.bytes} bytes）｜${text}${overflow ? '｜佇列溢位：有取樣值被丟棄' : ''}`, { t, level: overflow ? 'warn' : 'rx' });
    for (const [id, n] of latest) if (tree.get(id)) { tree.update(id, { badge: shown(n) }); tree.flash(id); }
  }
  function unsubscribe(): void {
    offSub?.();
    offSub = null;
    if (sub && session?.active) sub.delete();
    sub = null;
  }
  function subscribe(): void {
    unsubscribe();
    if (!session?.active) { subCfg.setStatus('尚未連線', 'muted'); subInfo.textContent = '沒有 Session 就不能建立訂閱。'; return; }
    const s = session.createSubscription({ publishingIntervalMs: Number(pubInt.value), keepAliveCount: 5 });
    if (s.status !== 'Good') { subCfg.setStatus('建立失敗', 'danger'); subInfo.textContent = `CreateSubscription → ${formatStatus(s.status)}：${describeStatus(s.status)}`; return; }
    const samplingIntervalMs = Number(sampInt.value);
    const d = Number(dead.value);
    for (const id of monitored) s.createMonitoredItem(id, { samplingIntervalMs, queueSize: 10, deadband: id === N.Speed && d > 0 ? { type: 'absolute', value: d } : undefined });
    offSub = s.onNotification(onPublish);
    sub = s;
    subStartMs = server.nowMs;
    log.clear();
    subCfg.setStatus('訂閱中', 'ok');
    subInfo.textContent = `訂閱 #${s.subscriptionId} 監看 Speed、Count、State、Temperature：Server 每 ${samplingIntervalMs} ms 取樣、每 ${s.publishingIntervalMs} ms 回報一次有變化的值（每個項目的佇列 10 筆）；連續 5 個週期沒有變化就送 Keep-alive。`;
  }

  // ---- connect / disconnect / trust
  function syncTrust(message = ''): void {
    const rejected = server.trustList.rejected;
    trustInfo.textContent = `${message}${message ? ' ' : ''}憑證信任清單｜Client 信任的 Server 憑證：${client.trustedServers.length} 張｜Server 信任的 Client 憑證：${server.trustList.trusted.length} 張｜Server 的 rejected 資料夾：${rejected.length ? rejected.map((c) => `${c.subject}（${c.thumbprint.slice(0, 8)}…）`).join('、') : '空的'}`;
  }
  function trustClient(): void {
    const rejected = Array.from(server.trustList.rejected);
    for (const c of rejected) server.trustList.trust(c.thumbprint);
    syncTrust(rejected.length ? `管理員把 ${rejected.length} 張憑證從 rejected 移到 trusted，請再按一次「連線」。` : 'Server 的 rejected 資料夾是空的：Client 要先用 Sign 或 SignAndEncrypt 連線被拒絕一次，憑證才會出現在那裡。');
  }
  function disconnect(): void {
    unsubscribe();
    if (session?.active) { session.close(); log.log('Session 已關閉：訂閱跟著 Session 一起結束。', { t: `${(server.nowMs / 1000).toFixed(1)} s`, level: 'muted' }); }
    session = null;
    seen.clear();
    tree.setRoots([]);
    showAttributes(null);
    subCfg.setStatus('尚未連線', 'muted');
    subInfo.textContent = '沒有 Session 就不能建立訂閱。';
  }
  function connect(): void {
    disconnect();
    const [securityMode, securityPolicy] = endpoint.value.split('|') as [UaSecurityMode, UaSecurityPolicy];
    const r = client.connect(server, { endpointUrl: url.value, endpoint: { securityMode, securityPolicy }, user: UA_USERS[user.value].identity, trustServerCertificate: trust.value });
    showSteps(r.steps);
    syncTrust();
    if (!r.session) {
      cfg.setStatus('連線失敗', 'danger');
      connInfo.textContent = `連線失敗在 ${r.failedAt ?? '?'}：${formatStatus(r.status)}。${describeStatus(r.status)}`;
      return;
    }
    session = r.session;
    cfg.setStatus('已連線', 'ok');
    connInfo.textContent = `已連線：${securityMode} / ${securityPolicy}｜使用者 ${r.session.user ?? 'Anonymous'}（角色 ${r.session.role}）｜Session ${r.session.sessionId}`;
    seen.add('i=84');
    tree.setRoots([toNode({ nodeId: 'i=84', displayName: 'Root', nodeClass: 'Object' })]);
    for (const id of ['i=84', 'i=85', N.Line1, N.Filler]) tree.expand(id, true);
    tree.select(N.Speed);
    subscribe();
  }

  connect(); // the insecure default that works out of the box: None + Anonymous
  const loop = createLoop((dt) => {
    simMs += Math.min(dt, 0.25) * 1000;
    server.tick(simMs);
    if (!sub || !session?.active) { for (const k of ['Publish 回應', '其中 Keep-alive', '資料變化通知', '訂閱流量', '同樣的取樣率改用輪詢 Read']) stats.set(k, '–'); return; }
    const st = sub.stats;
    const polls = Math.floor((server.nowMs - subStartMs) / Number(sampInt.value)) + 1;
    stats.set('Publish 回應', String(st.publishResponses));
    stats.set('其中 Keep-alive', String(st.keepAlives));
    stats.set('資料變化通知', String(st.valueNotifications));
    stats.set('訂閱流量', `${st.bytes} bytes`);
    stats.set('同樣的取樣率改用輪詢 Read', `${polls * estimateReadBytes(session.endpoint.securityMode, monitored).total} bytes（${polls} 次 Read × 4 個節點）`);
  });
  loop.start();
  note(host, '一開始用 None＋Anonymous 連線：不用憑證、誰都能讀，但寫入會得到 BadUserAccessDenied。試試改選 SignAndEncrypt 與 operator 再連線：先是 BadCertificateUntrusted（Client 不信任 Server）→ 勾「信任 Server 憑證」再連 → BadSecurityChecksFailed（Server 不信任 Client，憑證進了 rejected）→ 按「Server 管理員」那顆按鈕再連，才會成功。');
  return () => { loop.stop(); unsubscribe(); if (session?.active) session.close(); };
}

// -------------------------------------------------------------------------------- OEE
const TIME_KINDS: { kind: LineTimeKind; label: string; color: string }[] = [
  { kind: 'running', label: '運轉', color: 'var(--ok)' },
  { kind: 'micro-stop', label: '短暫停機', color: 'var(--warn)' },
  { kind: 'breakdown', label: '故障', color: 'var(--danger)' },
  { kind: 'changeover', label: '換線', color: 'var(--series-1)' },
  { kind: 'starved', label: '等料', color: 'var(--series-5)' },
  { kind: 'blocked', label: '堵料', color: 'var(--series-6)' },
  { kind: 'idle', label: '休息（計畫停機）', color: 'var(--border)' },
];
const IMPROVEMENT_LABEL: Record<ImprovementKind, string> = {
  'preventive-maintenance': '預防保養（A）', 'quick-changeover': '快速換線 SMED（A）', 'material-flow': '物流與產線平衡（A）',
  'minor-stops': '消除短暫停機（P）', speed: '恢復設計速度（P）', quality: '提升製程能力（Q）',
};
const LOSS_LABEL: Record<BigLoss, string> = {
  'equipment-failure': '設備故障與等待', 'setup-and-adjustments': '換線與調整', 'idling-and-minor-stops': '空轉與短暫停機',
  'reduced-speed': '速度降低', 'process-defects': '製程不良', 'reduced-yield': '開機／換線後的調機報廢',
};
const hhmm = (s: number): string => `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}`;
const pct = (v: number): string => `${(v * 100).toFixed(1)} %`;

function mountOee(host: HTMLElement): () => void {
  simTitle(host, 'OEE：模擬一個 8 小時班次', 'sim/production');
  let seed = 3;
  let kind: ImprovementKind | 'none' = 'none';
  let base = new ProductionLine({ seed });
  let line = base;
  let playing = true;
  line.seek(5.2 * 3600);

  const panel = controlPanel(host);
  const r1 = row(panel);
  select<ImprovementKind | 'none'>(r1, {
    label: '改善方案', value: 'none',
    options: [{ value: 'none', label: '基準（不改善）' }, ...IMPROVEMENTS.map((i) => ({ value: i.kind, label: IMPROVEMENT_LABEL[i.kind] }))],
    onChange: (v) => { kind = v; rebuild(true); },
  });
  select(r1, { label: '亂數種子', value: '3', options: ['1', '2', '3', '4'].map((v) => ({ value: v, label: v })), onChange: (v) => { seed = Number(v); rebuild(true); } });
  const play = toggle(r1, { label: '播放（1 秒 = 10 分鐘）', value: true, onChange: (v) => { playing = v; } });
  button(r1, { label: '跑到下班', small: true, onClick: () => { line.runToEnd(); render(); } });
  button(r1, { label: '從上班開始', small: true, onClick: () => { line.reset(); playing = true; play.set(true, { silent: true }); render(); } });
  const what = note(host, '');

  function rebuild(keepTime: boolean): void {
    const t = line.timeS;
    base = new ProductionLine({ seed });
    line = kind === 'none' ? base : base.withImprovement(kind);
    if (keepTime) line.seek(t);
    stripCount = -1;
    render();
  }

  // ---- A / P / Q / OEE bars
  const [barsBox, lossBox] = split(host);
  barsBox.style.minWidth = '0';
  lossBox.style.minWidth = '0';
  const w = OEE_WORLD_CLASS;
  const mA = meter(barsBox, { label: '稼動率 A', max: 100, unit: '%', digits: 1, invert: true, warn: w.availability * 100, danger: 70 });
  const mP = meter(barsBox, { label: '產能效率 P', max: 100, unit: '%', digits: 1, invert: true, warn: w.performance * 100, danger: 75 });
  const mQ = meter(barsBox, { label: '良率 Q', max: 100, unit: '%', digits: 1, invert: true, warn: w.quality * 100, danger: 90 });
  const mO = meter(barsBox, { label: 'OEE', max: 100, unit: '%', digits: 1, invert: true, warn: w.oee * 100, danger: 60 });
  const compare = el('div', { class: 'fa-note' }, '');
  barsBox.appendChild(compare);
  const counts = kv(barsBox, ['班次時間', '目前狀態', '總產量', '良品', '不良品', '故障／短暫停機次數']);

  // ---- where the time went: each row is what is left of the row above
  lossBox.appendChild(el('div', { class: 'fa-note' }, '時間去哪了（每一列都是上一列扣掉損失後剩下的）'));
  const fallGrid = el('div', { style: { display: 'grid', gridTemplateColumns: 'max-content 1fr max-content', gap: '0.4rem 0.5rem', alignItems: 'center', fontSize: '0.78rem', margin: '0.3rem 0 0.7rem' } });
  lossBox.appendChild(fallGrid);
  const fall = ['計畫生產時間', '實際運轉時間（扣停機）', '淨運轉時間（扣速度損失）', '有效生產時間（扣不良）'].map((label, i) => {
    const fill = el('span', { style: { display: 'block', height: '100%', borderRadius: '4px', background: i === 3 ? 'var(--ok)' : 'var(--accent)' } });
    const value = el('span', { style: { fontFamily: 'var(--mono)', textAlign: 'right' } }, '–');
    fallGrid.append(
      el('span', { style: { color: 'var(--fg-muted)' } }, label),
      el('span', { style: { display: 'block', height: '14px', background: 'var(--danger-soft)', borderRadius: '4px', overflow: 'hidden' } }, fill),
      value,
    );
    return { fill, value };
  });
  const losses = dataTable<{ loss: BigLoss; factor: string; seconds: number }>(lossBox, {
    compact: true, caption: '六大損失（Six Big Losses）',
    columns: [
      { key: 'loss', label: '損失', render: (r) => LOSS_LABEL[r.loss] },
      { key: 'factor', label: '影響', align: 'center' },
      { key: 'seconds', label: '分鐘', align: 'right', mono: true, render: (r) => (r.seconds / 60).toFixed(1) },
    ],
  });

  // ---- shift timeline
  host.appendChild(el('div', { class: 'fa-note' }, '班次時間軸（左邊是上班，右邊是下班）'));
  const strip = el('div', { role: 'img', 'aria-label': '班次時間軸', style: { display: 'flex', height: '26px', borderRadius: '5px', overflow: 'hidden', background: 'var(--bg-sunken)', border: '1px solid var(--border)' } });
  host.appendChild(strip);
  legend(host, TIME_KINDS.map((k) => ({ color: k.color, label: k.label })));
  const colorOf = new Map(TIME_KINDS.map((k) => [k.kind, k.color]));
  let stripCount = -1;
  function drawStrip(): void {
    const segs = line.timeline;
    const rest = Math.max(0, line.config.shiftLengthS - line.timeS);
    if (segs.length !== stripCount) {
      stripCount = segs.length;
      strip.replaceChildren(...segs.map(() => el('span', {})), el('span', {}));
    }
    const cells = strip.children;
    segs.forEach((s, i) => {
      const c = cells[i] as HTMLElement;
      c.style.flex = `${Math.max(0, s.endS - s.startS)} 0 0`;
      c.style.background = colorOf.get((s.reason ?? s.state) as LineTimeKind) ?? 'var(--border)';
    });
    (cells[segs.length] as HTMLElement).style.flex = `${rest} 0 0`;
  }

  function render(): void {
    const r = line.oee();
    const input = line.oeeInput();
    const c = line.counters;
    mA.set(r.availability * 100);
    mP.set(r.performance * 100);
    mQ.set(r.quality * 100);
    mO.set(r.oee * 100);
    counts.set('班次時間', `${hhmm(line.timeS)} / ${hhmm(line.config.shiftLengthS)}${line.finished ? '（下班）' : ''}`);
    counts.set('目前狀態', TIME_KINDS.find((k) => k.kind === (line.reason ?? line.state))?.label ?? line.state);
    counts.set('總產量', String(c.totalCount));
    counts.set('良品', String(c.goodCount));
    counts.set('不良品', `${c.rejectCount}（其中調機報廢 ${c.startupRejectCount}）`);
    counts.set('故障／短暫停機次數', `${c.breakdowns} ／ ${c.microStops}`);
    const ppt = input.plannedProductionTimeS;
    const rowsS = [ppt, input.runTimeS, r.netRunTimeS, r.losses.fullyProductiveTimeS];
    fall.forEach((f, i) => {
      f.fill.style.width = `${ppt > 0 ? Math.max(0, Math.min(1, rowsS[i] / ppt)) * 100 : 0}%`;
      f.value.textContent = `${(rowsS[i] / 60).toFixed(0)} 分`;
    });
    const big = line.bigLossesS();
    losses.setRows(SIX_BIG_LOSSES.map((l) => ({ loss: l.loss, factor: l.factor === 'availability' ? 'A' : l.factor === 'performance' ? 'P' : 'Q', seconds: big[l.loss] })));
    if (kind === 'none') {
      what.textContent = '基準情境：MTBF 45 分、MTTR 6 分、3 小時處換線 20 分鐘、速度是設計值的 93 %、不良率 2 %。選一個改善方案，看它動到 A、P、Q 的哪一個。';
      compare.textContent = `OEE = A × P × Q。世界級水準常引用的參考值：A ${pct(w.availability)}、P ${pct(w.performance)}、Q ${pct(w.quality)}、OEE ${pct(w.oee)}（低於參考值的長條顯示為黃色）。`;
    } else {
      base.seek(line.timeS);
      const b = base.oee();
      what.textContent = describeImprovement(kind);
      compare.textContent = `OEE = A × P × Q。同一個班次、同一組亂數：基準 OEE ${pct(b.oee)} → 改善後 ${pct(r.oee)}（${r.oee >= b.oee ? '+' : '−'}${Math.abs((r.oee - b.oee) * 100).toFixed(1)} 個百分點）。`;
    }
    drawStrip();
  }

  render();
  const loop = createLoop((dt) => {
    if (!playing || line.finished) return;
    line.step(Math.min(dt, 0.25) * 600);
    render();
  });
  loop.start();
  return () => loop.stop();
}

const demo: DevDemo = {
  title: '資料層元件：OPC UA、MQTT、OEE',
  mount(host) {
    const section = (): HTMLElement => {
      const box = el('section', { style: { marginBottom: '1.6rem', paddingBottom: '1rem', borderBottom: '1px solid var(--border)' } });
      host.appendChild(box);
      return box;
    };
    const teardowns = [mountOpcUa(section()), mountMqtt(section()), mountOee(section())];
    return () => { for (const t of teardowns) t(); };
  },
};
export default demo;
