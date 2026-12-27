import type { LessonContext } from '@/types';
import { MqttBroker, describeConnectRefusal } from '@/sim/mqtt';
import { button, configPanel, el, logConsole, selectField, simTitle, type Scene } from '@/ui';
import { ENERGY_TOPIC } from './logic';
import { checklist, shortTopic, zh } from './parts';

const ORDER_TOPIC = 'demo/plant1/packing/line1/packer/command';

/** Step 7 (no task): a hardened broker; try to get a message through its three locks. */
export function securityScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, '一台上了鎖的 broker', '只開 8883');
  const broker = new MqttBroker({
    seed: 4,
    listeners: [{ port: 8883, tls: true }],
    users: [{ username: 'gw-line1', password: 'demo-gw' }, { username: 'dashboard', password: 'demo-dash' }],
    acl: [
      { user: 'gw-line1', topic: 'demo/plant1/filling/line1/#', access: 'readwrite' },
      { user: 'dashboard', topic: 'demo/#', access: 'read' },
    ],
  });
  const dash = broker.connect({ clientId: 'dash', port: 8883, tls: true, username: 'dashboard', password: 'demo-dash', keepAliveS: 0 });
  if (!dash.ok) throw new Error(dash.detail);
  dash.client.subscribe('demo/#', 1);

  const panel = configPanel(host, { title: '閘道的連線設定' });
  const port = selectField(panel.body, { label: '連線方式', value: '1883', options: [{ value: '1883', label: '1883（明文）' }, { value: '8883', label: '8883（TLS）' }] });
  const user = selectField(panel.body, { label: '帳號', value: 'none', options: [{ value: 'none', label: '匿名' }, { value: 'wrong', label: 'gw-line1（密碼打錯）' }, { value: 'good', label: 'gw-line1（密碼正確）' }] });
  const topic = selectField(panel.body, { label: '發布到', value: ORDER_TOPIC, options: [ORDER_TOPIC, ENERGY_TOPIC].map((t) => ({ value: t, label: shortTopic(t) })) });
  topic.el.style.gridColumn = '1 / -1';
  button(panel.footer, { label: '連線並發布', variant: 'primary', small: true, onClick: () => attempt() });

  const show = checklist(host, ['傳輸：走 TLS，內容不會被旁人看見或竄改', '身分：broker 認得你是誰', '權限：topic ACL 允許這個帳號發布到這裡', '儀表板收到訊息']);
  const log = logConsole(host, { title: '結果', height: 150, placeholder: '（選好設定後按「連線並發布」）' });
  host.appendChild(el('p', { class: 'fa-note' }, 'ACL：gw-line1 只能讀寫 …/line1/#（充填區）；dashboard 只能讀 demo/#。'));

  let n = 0;
  function attempt(): void {
    const tls = port.value === '8883';
    const r = broker.connect({
      clientId: 'gw', port: Number(port.value), tls,
      username: user.value === 'none' ? undefined : 'gw-line1',
      password: user.value === 'good' ? 'demo-gw' : user.value === 'wrong' ? 'demo-gx' : undefined,
    });
    const t = `第 ${++n} 次`;
    if (!r.ok) {
      show([tls, false, false, false]);
      log.log(zh(describeConnectRefusal(r.reason)), { level: 'error', t });
      return;
    }
    dash.ok && dash.client.clearReceived();
    r.client.publish(topic.value, '1', { qos: 1 });
    const arrived = dash.ok && dash.client.received.length > 0;
    r.client.disconnect();
    show([true, true, arrived, arrived]);
    log.log(arrived ? '訊息送達儀表板。' : '連線成功，但這個帳號沒有權限發布到這個 topic：這台 broker 照樣回 PUBACK，訊息卻被丟棄（也有 broker 會直接斷線）。MQTT 3.1.1 沒有辦法告訴發布者原因，要查 broker 的紀錄。', { level: arrived ? 'ok' : 'warn', t });
  }

  return { destroy() { /* nothing running */ } };
}
