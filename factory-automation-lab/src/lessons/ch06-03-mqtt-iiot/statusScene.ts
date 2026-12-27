import type { LessonContext } from '@/types';
import { button, configPanel, createLoop, el, numberField, select, selectField, simTitle, taskChecker, textField, toggle, type Scene } from '@/ui';
import { ALARM_TOPIC, STATUS_TOPIC, StatusBench } from './logic';
import { card, checklist, packetTrace, seconds, shortTopic, waiter } from './parts';

/** Step 4: birth message, retain flag and last will of one device; two dashboards watch it. */
export function statusScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '設備在不在線上？', 'retained＋遺囑');
  const bench = new StatusBench();

  const cards = el('div', { class: 'mq-cards' });
  host.appendChild(cards);
  const device = card(cards, '充填機閘道（實際情況）');
  const viewA = card(cards, '儀表板 A（一直開著）');
  const viewB = card(cards, '儀表板 B（新開的）');

  const actions = el('div', { class: 'fa-inline' });
  host.appendChild(actions);
  const cable = button(actions, { label: '拔掉網路線', small: true, onClick: () => { if (bench.link === 'up') bench.unplug(); else bench.reconnect(); update(); } });
  const stop = button(actions, { label: '正常停機', small: true, title: '送出 DISCONNECT 再關閉連線', onClick: () => { bench.shutdown(); update(); } });
  button(actions, { label: '新開一個儀表板', small: true, onClick: () => { bench.openViewer(); update(); } });
  const speed = select(actions, { label: '時間', options: [{ value: '1', label: '1×' }, { value: '5', label: '5×' }], value: '1', onChange: (v) => { loop.speed = Number(v); } });

  const panel = configPanel(host, { title: '充填機閘道的 MQTT 設定', subtitle: `狀態 topic：${shortTopic(STATUS_TOPIC)}` });
  const keepAlive = numberField(panel.body, { label: 'Keep-alive', value: 10, min: 2, max: 60, integer: true, unit: 's' });
  const willTopic = selectField(panel.body, {
    label: '遺囑 topic', value: '',
    options: [{ value: '', label: '（不設遺囑）' }, { value: ALARM_TOPIC, label: shortTopic(ALARM_TOPIC) }, { value: STATUS_TOPIC, label: shortTopic(STATUS_TOPIC) }],
  });
  const willPayload = textField(panel.body, { label: '遺囑內容', value: '', placeholder: '例如 online／offline', mono: true });
  const birthRetain = toggle(panel.footer, { label: '上線訊息「online」設為 retained' });
  const willRetain = toggle(panel.footer, { label: '遺囑設為 retained' });
  button(panel.footer, { label: '套用並連線', variant: 'primary', small: true, onClick: () => { apply(); } });

  const showChecks = checklist(host, [
    '設備在線時，新開的儀表板一訂閱就顯示「在線」',
    '拔線後，儀表板 A 在 1.5 倍 keep-alive 內顯示「離線」',
    '設備離線時，新開的儀表板一訂閱就顯示「離線」',
  ]);

  const trace = packetTrace(host, bench.broker, {
    actors: [
      { id: 'filler', label: '充填機', kind: 'gateway' }, { id: 'broker', label: 'Broker', kind: 'broker' },
      { id: 'dash-a', label: '儀表板 A', kind: 'app' }, { id: 'dash-b', label: '儀表板 B', kind: 'app' },
    ],
    maxHeight: 230, hide: (p) => p.type === 'PUBACK' || p.type === 'SUBACK' || (p.clientId === 'dash-b' && p.type === 'DISCONNECT'),
    events: ['keepalive-timeout', 'will-published', 'retained-cleared'],
  });

  const check = taskChecker(ctx, { 'configure-lwt': () => bench.checksDone });

  function apply(): void {
    if (!keepAlive.valid) return;
    trace.seq.divider('套用新設定，清掉舊的 retained 狀態');
    bench.apply({ retainBirth: birthRetain.value, willTopic: willTopic.value, willPayload: willPayload.value, willRetain: willRetain.value, keepAliveS: keepAlive.value });
    update();
  }

  const show = (c: ReturnType<typeof card>, s: string | null, unknown: string): void => {
    if (s === 'online') c.set('● 在線', '收到「online」', 'ok');
    else if (s === 'offline') c.set('● 離線', '收到「offline」', 'danger');
    else if (s === null) c.set('？ 未知', unknown, 'muted');
    else c.set('？ 看不懂', `收到「${s}」，儀表板只認得 online 與 offline`, 'warn');
  };

  function update(): void {
    const limit = (bench.config?.keepAliveS ?? 0) * 1.5;
    if (bench.link === 'up') device.set('已連線', '每個 keep-alive 週期至少送一個封包', 'ok');
    else if (bench.link === 'unplugged') device.set('網路線拔掉了', `已經過 ${seconds(bench.broker.nowMs - bench.unpluggedAtMs)}；broker 最久等 ${limit.toFixed(1)} s`, 'danger');
    else if (bench.link === 'stopped') device.set('已正常停機', '送過 DISCONNECT，broker 丟掉了遺囑', 'warn');
    else device.set('尚未連線', '填好設定後按「套用並連線」', 'muted');
    show(viewA, bench.shownA, '還沒收到任何狀態');
    show(viewB, bench.shownB, bench.viewerBOpen ? '已訂閱，但 broker 沒有現況可以給' : '還沒打開');
    cable.disabled = bench.link === 'none';
    const text = bench.link === 'up' || bench.link === 'none' ? '拔掉網路線' : bench.link === 'stopped' ? '重新啟動' : '接回網路線';
    if (cable.textContent !== text) cable.textContent = text;
    stop.disabled = bench.link !== 'up';
    showChecks([bench.checks.freshOnline, bench.checks.detectsOffline, bench.checks.freshOffline]);
    check();
  }

  const loop = createLoop((dt) => { bench.advance(dt * 1000); update(); });
  loop.start();
  const { wait, cancel } = waiter();
  update();

  return {
    destroy() { loop.stop(); cancel(); trace.destroy(); },
    async solve(taskId) {
      if (taskId !== 'configure-lwt') return;
      keepAlive.set(10); willTopic.set(STATUS_TOPIC); willPayload.set('offline'); birthRetain.set(true); willRetain.set(true);
      apply();
      trace.seq.note('online 與遺囑都是 retained，而且用同一個 topic：broker 永遠只留著最新的狀態。', { tone: 'accent' });
      await wait(400);
      bench.openViewer(); update();
      await wait(500);
      bench.unplug(); update();
      loop.speed = 12;
      for (let i = 0; i < 80 && !bench.checks.detectsOffline; i++) await wait(50);
      loop.speed = Number(speed.value);
      await wait(300);
      bench.openViewer(); update();
    },
  };
}
