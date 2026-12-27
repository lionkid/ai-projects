import type { LessonContext } from '@/types';
import { button, configPanel, controlPanel, dataTable, el, logConsole, note, row, selectField, simTitle, split, statusPill, taskChecker, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { shortFrameLabel, type CapturedFrame } from '@/sim/net';
import { mirrorLab, modbusSeen, poll } from './logic';
import { FAST, Player } from './player';

const PORT: Record<string, number> = { plc1: 2, hmi1: 4, scada1: 5, eng1: 7 };
const IDS = Object.keys(PORT);
const KINDS = { plc1: 'plc', hmi1: 'hmi', scada1: 'server', eng1: 'laptop' } as const;
type Direction = 'rx' | 'tx' | 'both';

/** Step 5: ENG1 captures packets, but only sees the conversation once the port is mirrored. */
export function mirrorScene(host: HTMLElement, ctx: LessonContext): Scene {
  const lab = mirrorLab();
  const { hosts } = lab;
  const sw = lab.switches.sw1;

  simTitle(host, 'ENG1 想看 SCADA1 和 PLC1 在說什麼', '埠鏡像');
  const diagram = new NetDiagram(host, { width: 452, height: 210, minScale: 0.7, ariaLabel: 'SCADA1、PLC1、HMI1 與擷取封包的 ENG1 接在 SW1 上' });
  diagram.addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 226, y: 52, ports: 8 });
  IDS.forEach((id, i) => diagram.addNode({ id, kind: KINDS[id as keyof typeof KINDS], label: hosts[id].name, sublabel: hosts[id].ip, x: 52 + i * 106, y: 146, size: 44 }));
  for (const c of lab.cables) diagram.addLink(c);
  diagram.syncFromNetwork(lab.net);

  const cfg = configPanel(host, { title: 'SW1', subtitle: '埠鏡像', compact: true });
  const dirty = (): void => cfg.setStatus('尚未套用', 'warn');
  const ports = Object.values(PORT).map((p) => ({ value: String(p), label: `port ${p}` }));
  const source = selectField(cfg.body, { label: '來源埠（要看誰）', value: '4', options: ports, onChange: dirty });
  const direction = selectField<Direction>(cfg.body, {
    label: '方向（從交換器看）', value: 'rx', onChange: dirty,
    options: [{ value: 'rx', label: '只有進入交換器的' }, { value: 'tx', label: '只有離開交換器的' }, { value: 'both', label: '兩個方向' }],
  });
  const dest = selectField(cfg.body, { label: '目的埠（送給誰）', value: '', options: [{ value: '', label: '（停用鏡像）' }, ...ports], onChange: dirty });
  button(cfg.footer, { label: '套用', variant: 'primary', small: true, onClick: () => apply() });

  const r = row(controlPanel(host, { compact: true }));
  button(r, { label: 'SCADA1 讀一次 PLC1', variant: 'primary', onClick: () => { void read(1.8); } });
  const pill = statusPill(r, { text: '尚未讀取', tone: 'muted' });

  const [left, right] = split(host);
  left.appendChild(el('div', { class: 'fa-note' }, 'ENG1 的封包擷取視窗'));
  const nameOf = (mac: string): string => (mac.toUpperCase() === 'FF:FF:FF:FF:FF:FF' ? '廣播' : IDS.map((id) => hosts[id]).find((h) => h.iface().mac === mac)?.name ?? mac);
  const table = dataTable<CapturedFrame>(left, {
    compact: true, maxHeight: 190, empty: '（還沒有擷取到封包）',
    columns: [
      { key: 'n', label: '#', align: 'right', render: (_, i) => i + 1 },
      { key: 'src', label: '來源', render: (f) => nameOf(f.src) },
      { key: 'dst', label: '目的', render: (f) => nameOf(f.dst) },
      { key: 'type', label: '內容', render: (f) => shortFrameLabel(f.frame), title: 'TCP 連線一開始的 SYN／SYN-ACK 也看得到' },
    ],
  });
  const log = logConsole(right, { title: '每一跳的紀錄', height: 170 });
  note(host, 'ENG1 一直在擷取「送到它網卡上」的所有訊框。擷取視窗在每次讀取前清空，只顯示最近一次。為了好讀，模擬省略了 TCP 的 ACK 與結束連線的封包，實際擷取會看到更多筆。');

  const player = new Player(lab, diagram, log);
  let transaction = 0;
  let seen = { request: false, response: false };
  const check = taskChecker(ctx, { 'mirror-port': () => seen.request && seen.response });

  function apply(): void {
    if (dest.value && dest.value === source.value) {
      dest.setError('不可和來源埠相同');
      cfg.setStatus('設定未套用', 'danger');
      return;
    }
    dest.setError(null);
    player.abort();
    seen = { request: false, response: false };
    hosts.eng1.clearCapture();
    table.setRows([]);
    sw.setMirror(dest.value ? { source: Number(source.value), destination: Number(dest.value), direction: direction.value } : null);
    for (const id of IDS) {
      const m = sw.mirror;
      diagram.setNodeBadge(id, m && dest.value === String(PORT[id]) ? { text: '鏡像目的', tone: 'data' } : m && source.value === String(PORT[id]) ? { text: '鏡像來源', tone: 'accent' } : null);
    }
    cfg.setStatus(dest.value ? '鏡像已啟用' : '鏡像已停用', dest.value ? 'ok' : 'muted');
    pill.set('設定已變更，再讀一次看看', 'warn');
    log.log(dest.value ? `SW1：把 port ${source.value} 的流量複製到 port ${dest.value}` : 'SW1：停用埠鏡像', { level: 'muted' });
  }

  async function read(speed: number): Promise<void> {
    const run = player.begin();
    seen = { request: false, response: false };
    table.setRows([]);
    pill.set('讀取中…', 'accent');
    log.log('SCADA1 用 Modbus TCP 讀 PLC1（先用 ARP 廣播問 MAC）', { level: 'tx' });
    const out = poll(lab, ++transaction);
    const frames = hosts.eng1.capture.frames.slice();
    if (!(await player.play(run, out.events, out.t0, { speed }))) return;
    table.setRows(frames);
    seen = modbusSeen(frames);
    if (!out.ok) pill.set('SCADA1 讀不到 PLC1！鏡像目的埠不能再正常通訊', 'danger');
    else if (seen.request && seen.response) pill.set('ENG1 看到完整的一問一答', 'ok');
    else if (seen.request || seen.response) pill.set(`ENG1 只看到${seen.request ? '請求，沒有回應' : '回應，沒有請求'}`, 'warn');
    else pill.set('讀取成功，但 ENG1 沒看到 Modbus 封包', 'warn');
    check();
  }

  return {
    destroy() { player.abort(); diagram.destroy(); },
    async solve(taskId) {
      if (taskId !== 'mirror-port') return;
      source.set('2');
      direction.set('both');
      dest.set('7');
      apply();
      log.log('來源 = PLC1 的 port 2，兩個方向都要（請求離開、回應進入），目的 = ENG1 的 port 7。', { level: 'ok' });
      await read(FAST * 1.3);
    },
  };
}
