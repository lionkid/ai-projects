import type { LessonContext } from '@/types';
import type { QoS } from '@/sim/mqtt';
import { button, controlPanel, createLoop, dataTable, el, note, row, select, simTitle, slider, taskChecker, type Scene } from '@/ui';
import { BATCH, QosBench, batchDuplicates, batchMissing, batchTotal, isExactlyOnce, sawDuplicate, sawLoss, type QosBatch } from './logic';
import { packetTrace, waiter } from './parts';

const QOS_OPTIONS: { value: '0' | '1' | '2'; label: string }[] = [
  { value: '0', label: 'QoS 0 最多一次' }, { value: '1', label: 'QoS 1 至少一次' }, { value: '2', label: 'QoS 2 剛好一次' },
];

/** Step 3: twenty "+1 bottle" messages over a bad link, with a choice of QoS on both sides. */
export function qosScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '把 20 個「+1 瓶」送到儀表板', 'QoS 實驗');
  const bench = new QosBench();
  const panel = controlPanel(host);
  const r1 = row(panel);
  const pub = select(r1, { label: '發布 QoS（閘道）', options: QOS_OPTIONS, value: '0' });
  const sub = select(r1, { label: '訂閱 QoS（儀表板）', options: QOS_OPTIONS, value: '0' });
  const loss = slider(panel, { label: '兩段連線的掉包率', min: 0, max: 0.5, step: 0.05, value: 0, format: (v) => `${Math.round(v * 100)} %` });
  const r2 = row(panel);
  const go = button(r2, { label: `送出 ${BATCH} 筆`, variant: 'primary', onClick: () => { send(); } });

  // ---- result: one cell per message, showing how many times it arrived
  const cells = Array.from({ length: BATCH }, (_, i) => el('div', { class: 'mq-cell', title: `第 ${i + 1} 筆` }, '·'));
  host.appendChild(el('div', { class: 'mq-cells', role: 'group', 'aria-label': '每一筆訊息收到幾次' }, cells));
  const message = el('p', { class: 'mq-msg', role: 'status' }, '每一格是一筆「+1」訊息，數字是儀表板收到它的次數。');
  host.appendChild(message);

  const trace = packetTrace(host, bench.broker, {
    actors: [{ id: 'gateway', label: '邊緣閘道', kind: 'gateway' }, { id: 'broker', label: 'Broker', kind: 'broker' }, { id: 'dashboard', label: '儀表板', kind: 'app' }],
    maxHeight: 230, hide: (p) => p.type === 'SUBSCRIBE' || p.type === 'SUBACK', emptyText: '（按「送出 20 筆」開始）',
  });

  const history: QosBatch[] = [];
  const table = dataTable<QosBatch>(host, {
    compact: true, caption: '實驗紀錄（最新在上）', empty: '（還沒有完成的實驗）',
    columns: [
      { key: 'qos', label: '發布／訂閱', render: (b) => `${b.pubQos}／${b.subQos}` },
      { key: 'effective', label: '實際', render: (b) => `QoS ${b.effective}` },
      { key: 'loss', label: '掉包率', align: 'right', render: (b) => `${Math.round(b.loss * 100)} %` },
      { key: 'total', label: '儀表板累加', align: 'right', render: (b) => batchTotal(b) },
      { key: 'missing', label: '漏', align: 'right', render: (b) => batchMissing(b) },
      { key: 'dup', label: '重複', align: 'right', render: (b) => batchDuplicates(b) },
      { key: 'packets', label: '封包數', align: 'right', render: (b) => b.packets },
    ],
  });
  note(host, '課堂模型：真實的 MQTT 跑在 TCP 上，連線正常時不會掉包，訊息是在連線中斷、重連時才會漏掉或重送。這裡直接讓封包消失並定時重送，好讓你看清楚確認機制。');

  const check = taskChecker(ctx, {
    'see-loss': () => history.some(sawLoss),
    'see-duplicate': () => history.some(sawDuplicate),
    'exactly-once': () => history.some(isExactlyOnce),
  });

  function verdict(b: QosBatch): string {
    const miss = batchMissing(b);
    const dup = batchDuplicates(b);
    const head = `應該是 +${BATCH}，儀表板累加出 +${batchTotal(b)}（實際 QoS ${b.effective}）：`;
    if (b.loss === 0) return `${head}連線完美時，三種 QoS 看不出差別。把掉包率調高再試。`;
    if (miss || dup) return `${head}漏了 ${miss} 筆、重複 ${dup} 筆。${b.pubQos !== b.subQos ? '實際 QoS 取發布與訂閱兩者較低的那個。' : ''}`;
    if (b.effective < 2) return `${head}這次剛好全對，但 QoS ${b.effective} 不保證，多送幾次就會出錯。`;
    return b.loss < 0.2 ? `${head}正確。把掉包率調到 20 % 以上，再驗證一次。` : `${head}不漏也不重複，代價是 ${b.packets} 個封包。`;
  }

  function paint(): void {
    const b = bench.batch;
    if (!b) return;
    cells.forEach((c, i) => {
      const n = b.counts[i];
      const text = n ? String(n) : b.done ? '✕' : '·';
      if (c.textContent !== text) c.textContent = text;
      const cls = `mq-cell ${n > 1 ? 'dup' : n === 1 ? 'ok' : b.done ? 'lost' : ''}`.trim();
      if (c.className !== cls) c.className = cls;
    });
  }

  let shown: QosBatch | null = null;
  function send(): void {
    if (!bench.start(Number(pub.value) as QoS, Number(sub.value) as QoS, loss.value)) return;
    trace.seq.divider(`發布 QoS ${pub.value}、訂閱 QoS ${sub.value}`);
    message.textContent = '傳送中…';
    go.disabled = true;
  }

  const loop = createLoop((dt) => {
    bench.advance(dt * 1000);
    const b = bench.batch;
    if (!b || b === shown) return;
    paint();
    if (!b.done) return;
    shown = b;
    go.disabled = false;
    message.textContent = verdict(b);
    history.unshift(b);
    if (history.length > 6) history.pop();
    table.setRows(history);
    trace.seq.scrollToEnd();
    check();
  });
  loop.start();
  const { wait, cancel } = waiter();

  return {
    destroy() { loop.stop(); cancel(); trace.destroy(); },
    async solve(taskId) {
      const qos = ({ 'see-loss': '0', 'see-duplicate': '1', 'exactly-once': '2' } as const)[taskId as 'see-loss'];
      if (!qos) return;
      loop.speed = 6;
      while (bench.busy) await wait(50);
      pub.set(qos); sub.set(qos); loss.set(0.3);
      send();
      while (bench.busy) await wait(50);
      loop.speed = 1;
    },
  };
}
