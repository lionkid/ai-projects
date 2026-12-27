import type { LessonContext } from '@/types';
import {
  PowerMeter, RtuBus, TemperatureController, VariableFrequencyDrive, VFD_CONTROL, buildRequest, decodeByDoc, findDoc,
  type ModbusRequest, type RtuTransaction, type SimDevice,
} from '@/sim/modbus';
import { createRng, hexBytes } from '@/sim/util';
import { button, createLoop, el, kv, logConsole, note, select, simTitle, svgEl, type Scene } from '@/ui';
import { BUS_CONFIG } from './logic';
import './lesson.css';

type Pt = [number, number];
interface Token { node: SVGGElement; path: Pt[] }
interface Phase { ms: number; enter?: () => void; tokens?: Token[]; leave?: () => void }

interface Station { key: string; kind: string; unit: number; x: number; device: SimDevice }

const MASTER_X = 180;
const MASTER_BOTTOM = 52;
const TRUNK_Y = 84;
const SLAVE_TOP = 116;

/** Position at fraction `f` (0…1) along a polyline. */
function along(path: Pt[], f: number): Pt {
  const lens: number[] = [];
  let total = 0;
  for (let i = 1; i < path.length; i++) { const d = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]); lens.push(d); total += d; }
  let left = Math.max(0, Math.min(1, f)) * total;
  for (let i = 0; i < lens.length; i++) {
    if (left <= lens[i] || i === lens.length - 1) {
      const k = lens[i] > 0 ? Math.min(1, left / lens[i]) : 1;
      return [path[i][0] + (path[i + 1][0] - path[i][0]) * k, path[i][1] + (path[i + 1][1] - path[i][1]) * k];
    }
    left -= lens[i];
  }
  return path[path.length - 1];
}

/** Step 1: one master, three slaves, and frames travelling on the shared pair of wires. */
export function pollScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, 'RS-485 匯流排：一台主站、三台從站', '19200 8E1');

  // ---- the plant: every frame below is really sent over this bus model
  const tc = new TemperatureController({ unitId: 1 });
  const pm = new PowerMeter({ unitId: 2 });
  const vfd = new VariableFrequencyDrive({ unitId: 3 });
  vfd.slave.store.set('holdingRegisters', 0x2001, 3000);
  vfd.slave.store.set('holdingRegisters', 0x2000, VFD_CONTROL.RUN);
  const stations: Station[] = [
    { key: 'TC1', kind: '溫控器', unit: 1, x: 60, device: tc },
    { key: 'PM1', kind: '電表', unit: 2, x: 180, device: pm },
    { key: 'VFD1', kind: '變頻器', unit: 3, x: 300, device: vfd },
  ];
  for (const s of stations) s.device.tick(10);
  const bus = new RtuBus({ config: { ...BUS_CONFIG }, rng: createRng(11) });
  for (const s of stations) bus.attach(s.device.slave, { nodeId: s.key });

  // ---- drawing
  const svg = svgEl('svg', { viewBox: '0 0 360 204', class: 'l0403-bus', role: 'img', 'aria-label': '主站與三台從站接在同一條 RS-485 匯流排上' });
  const add = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, text?: string): SVGElementTagNameMap[K] => {
    const n = svgEl(tag, attrs);
    if (text != null) n.textContent = text;
    svg.appendChild(n);
    return n;
  };
  add('line', { x1: 34, y1: TRUNK_Y, x2: 326, y2: TRUNK_Y, class: 'l0403-wire trunk' });
  add('line', { x1: MASTER_X, y1: MASTER_BOTTOM, x2: MASTER_X, y2: TRUNK_Y, class: 'l0403-wire' });
  add('text', { x: 34, y: TRUNK_Y - 7, class: 'l0403-small' }, 'RS-485 匯流排');
  add('rect', { x: 120, y: 8, width: 120, height: 44, rx: 6, class: 'l0403-box master' });
  add('text', { x: MASTER_X, y: 27, class: 'l0403-name' }, '主站 ENG1');
  add('text', { x: MASTER_X, y: 43, class: 'l0403-sub' }, '測試工具');
  const masterState = add('text', { x: 248, y: 34, class: 'l0403-state' }, '');
  const badges = new Map<string, SVGTextElement>();
  const lines = new Map<string, SVGTextElement>();
  const boxes = new Map<string, SVGRectElement>();
  for (const s of stations) {
    add('line', { x1: s.x, y1: TRUNK_Y, x2: s.x, y2: SLAVE_TOP, class: 'l0403-wire' });
    boxes.set(s.key, add('rect', { x: s.x - 52, y: SLAVE_TOP, width: 104, height: 54, rx: 6, class: 'l0403-box' }));
    add('text', { x: s.x, y: SLAVE_TOP + 17, class: 'l0403-name' }, `${s.key} ${s.kind}`);
    add('text', { x: s.x, y: SLAVE_TOP + 32, class: 'l0403-sub' }, `站號 ${s.unit}`);
    lines.set(s.key, add('text', { x: s.x, y: SLAVE_TOP + 47, class: 'l0403-sub' }, ''));
    badges.set(s.key, add('text', { x: s.x, y: SLAVE_TOP + 72, class: 'l0403-badge' }, ''));
  }
  const tokenLayer = add('g', {});
  host.appendChild(svg);

  const setBadge = (key: string, text: string, tone: 'ok' | 'muted' | 'warn' | '' = ''): void => {
    const b = badges.get(key);
    if (!b) return;
    b.textContent = text;
    b.setAttribute('class', `l0403-badge ${tone}`.trim());
    boxes.get(key)?.setAttribute('class', `l0403-box ${tone === 'ok' ? 'hit' : ''}`.trim());
  };
  const clearBadges = (): void => { for (const s of stations) setBadge(s.key, ''); };
  const setMaster = (text: string): void => { masterState.textContent = text; };
  const paintDevices = (): void => {
    lines.get('TC1')!.textContent = tc.running ? '運轉中' : '已停止';
    lines.get('PM1')!.textContent = '量測中';
    lines.get('VFD1')!.textContent = vfd.running ? '運轉中' : '已停止';
  };
  paintDevices();

  // ---- controls
  const bar = el('div', { class: 'fa-inline l0403-bar' });
  host.appendChild(bar);
  const buttons: HTMLButtonElement[] = [];
  buttons.push(button(bar, { label: '▶ 輪詢一輪', variant: 'primary', small: true, onClick: () => pollRound() }));
  buttons.push(button(bar, { label: '問 9 號站', small: true, title: '匯流排上沒有 9 號站', onClick: () => askMissing() }));
  buttons.push(button(bar, { label: '廣播（站號 0）', small: true, title: '對所有從站寫入，沒有回應', onClick: () => broadcast() }));
  let speed = 1;
  select(bar, {
    options: [{ value: '0.5', label: '慢速' }, { value: '1', label: '正常速度' }, { value: '2.5', label: '快速' }],
    value: '1', onChange: (v) => { speed = Number(v); },
  });

  note(host, '主站知道的值（只有問到的那一刻才會更新）');
  const KEYS = { TC1: 'TC1 現在溫度', PM1: 'PM1 電壓', VFD1: 'VFD1 輸出頻率' } as const;
  const values = kv(host, Object.values(KEYS));
  const log = logConsole(host, { title: '匯流排紀錄', height: 132, placeholder: '按「輪詢一輪」開始。' });
  const stamp = (ms: number): string => `${ms.toFixed(1)} ms`;

  // ---- animation: a queue of phases, advanced by the frame loop
  const queue: Phase[] = [];
  let cur: Phase | null = null;
  let curT = 0;
  const setBusy = (busy: boolean): void => { for (const b of buttons) b.disabled = busy; };
  const makeToken = (label: string, tone: 'req' | 'rsp', path: Pt[]): Token => {
    const g = svgEl('g', { class: `l0403-token ${tone}` });
    g.appendChild(svgEl('rect', { x: -24, y: -8, width: 48, height: 16, rx: 4 }));
    const t = svgEl('text', { x: 0, y: 3.5 });
    t.textContent = label;
    g.appendChild(t);
    return { node: g, path };
  };
  const place = (ph: Phase, f: number): void => {
    for (const tk of ph.tokens ?? []) {
      const [x, y] = along(tk.path, f);
      tk.node.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
    }
  };
  const advance = (ms: number): void => {
    let left = ms;
    while (left > 0) {
      if (!cur) {
        cur = queue.shift() ?? null;
        if (!cur) { setBusy(false); return; }
        curT = 0;
        for (const tk of cur.tokens ?? []) tokenLayer.appendChild(tk.node);
        cur.enter?.();
      }
      const step = Math.min(cur.ms - curT, left);
      curT += step; left -= step;
      place(cur, cur.ms > 0 ? curT / cur.ms : 1);
      if (curT >= cur.ms) {
        for (const tk of cur.tokens ?? []) tk.node.remove();
        cur.leave?.();
        cur = null;
      }
    }
  };

  const TIMEOUT_MS = 300;
  /** A broadcast write to coil 0 only does something on devices that have this coil. */
  const obeys = (key: string): boolean => !!stations.find((s) => s.key === key)?.device.slave.store.has('coils', 0);
  const requestPath = (x: number): Pt[] => [[MASTER_X, MASTER_BOTTOM], [MASTER_X, TRUNK_Y], [x, TRUNK_Y], [x, SLAVE_TOP]];
  const short = (bytes: number[]): string => `${hexBytes(bytes.slice(0, 2))} …`;

  /** Queue the animation of one finished transaction. */
  function play(tx: RtuTransaction, title: string, onAnswer?: (tx: RtuTransaction) => string): void {
    const who = tx.unitId === 0 ? '所有從站（廣播）' : `站號 ${tx.unitId}`;
    queue.push({
      ms: 900,
      tokens: stations.map((s) => makeToken(short(tx.request.bytes), 'req', requestPath(s.x))),
      enter: () => {
        clearBadges();
        setMaster('送出請求');
        log.log(`ENG1 → ${who}　${hexBytes(tx.request.bytes)}　${title}`, { level: 'tx', t: stamp(tx.startMs) });
      },
    });
    const answering = tx.slaves.find((v) => v.response && v.response.length > 0);
    queue.push({
      ms: 650,
      enter: () => {
        for (const v of tx.slaves) {
          if (tx.status === 'broadcast') {
            const acts = obeys(v.nodeId);
            setBadge(v.nodeId, acts ? '照做，不回應' : '不支援，略過', acts ? 'ok' : 'muted');
          } else if (v.outcome === 'accepted') setBadge(v.nodeId, '站號相符 ✓', 'ok');
          else setBadge(v.nodeId, '不是我', 'muted');
        }
        setMaster(tx.status === 'broadcast' ? '不等回應' : '等待回應…');
        paintDevices();
      },
    });
    if (answering && tx.response) {
      const station = stations.find((s) => s.key === answering.nodeId)!;
      const rsp = tx.response.bytes;
      queue.push({ ms: 900, tokens: [makeToken(short(rsp), 'rsp', requestPath(station.x).reverse())] });
      queue.push({
        ms: 500,
        enter: () => {
          setMaster('收到回應');
          const text = onAnswer ? onAnswer(tx) : '';
          log.log(`${station.key} → ENG1　${hexBytes(rsp)}${text ? `　→ ${text}` : ''}`, { level: 'rx', t: stamp(tx.startMs + tx.totalMs) });
        },
      });
    } else if (tx.status === 'timeout') {
      queue.push({
        ms: 1100,
        leave: () => {
          setMaster('逾時');
          log.log(`沒有任何從站回應：主站等了 ${TIMEOUT_MS} ms 後放棄（逾時）`, { level: 'warn', t: stamp(tx.startMs + tx.totalMs) });
        },
      });
      queue.push({ ms: 400 });
    } else {
      const did = stations.filter((s) => obeys(s.key)).map((s) => s.key).join('、');
      const skipped = stations.filter((s) => !obeys(s.key)).map((s) => s.key).join('、');
      queue.push({
        ms: 700,
        enter: () => log.log(`廣播沒有回應：${did} 執行了寫入，${skipped} 沒有線圈、略過不做，主站無從確認`, { level: 'info', t: stamp(tx.startMs + tx.totalMs) }),
      });
    }
  }

  const send = (unit: number, req: ModbusRequest): RtuTransaction => bus.transact(unit, buildRequest(req), { timeoutMs: TIMEOUT_MS });
  const registersOf = (tx: RtuTransaction): number[] => (tx.response?.parsed?.kind === 'registers' ? tx.response.parsed.values : []);
  const reading = (device: SimDevice, docName: string, digits: number) => (tx: RtuTransaction): string => {
    const doc = findDoc(device, docName);
    const regs = registersOf(tx);
    if (!doc || regs.length < doc.length) return '';
    const v = decodeByDoc(doc, regs);
    return typeof v === 'number' ? `${v.toFixed(digits)} ${doc.unit ?? ''}`.trim() : String(v);
  };

  function begin(): boolean {
    if (cur || queue.length) return false;
    setBusy(true);
    return true;
  }

  function pollRound(): void {
    if (!begin()) return;
    const jobs: { unit: number; req: ModbusRequest; title: string; key: keyof typeof KEYS; decode: (tx: RtuTransaction) => string }[] = [
      { unit: 1, req: { fc: 4, address: 0, quantity: 1 }, title: '讀現在溫度', key: 'TC1', decode: reading(tc, 'Process value PV', 1) },
      { unit: 2, req: { fc: 4, address: 0, quantity: 2 }, title: '讀電壓', key: 'PM1', decode: reading(pm, 'Voltage', 1) },
      { unit: 3, req: { fc: 3, address: 0x2101, quantity: 1 }, title: '讀輸出頻率', key: 'VFD1', decode: reading(vfd, 'Output frequency', 2) },
    ];
    let first = 0;
    let end = 0;
    jobs.forEach((job, i) => {
      const tx = send(job.unit, job.req);
      if (i === 0) first = tx.startMs;
      end = tx.startMs + tx.totalMs;
      play(tx, job.title, (done) => {
        const text = job.decode(done);
        if (text) values.set(KEYS[job.key], text);
        return text;
      });
    });
    queue.push({
      ms: 300,
      enter: () => {
        clearBadges(); setMaster('');
        log.log(`這一輪在匯流排上實際只花了 ${(end - first).toFixed(1)} ms，動畫放慢了很多倍`, { level: 'muted' });
      },
    });
  }

  function askMissing(): void {
    if (!begin()) return;
    play(send(9, { fc: 4, address: 0, quantity: 1 }), '讀現在溫度');
  }

  function broadcast(): void {
    if (!begin()) return;
    // Alternate between stop and run so that the effect stays visible on TC1.
    const on = !tc.running;
    play(send(0, { fc: 5, address: 0, value: on }), on ? '寫線圈 0 = ON（運轉）' : '寫線圈 0 = OFF（停止）');
  }

  const loop = createLoop((dt) => {
    for (const s of stations) s.device.tick(dt);
    advance(dt * 1000 * speed);
  });
  loop.start();

  return {
    destroy() { loop.stop(); },
  };
}
