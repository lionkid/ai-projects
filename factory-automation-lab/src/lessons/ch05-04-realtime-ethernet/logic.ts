/**
 * DOM-free models of ch05-04: a PLC1 – SW1 – RIO1 network with cyclic I/O, the acceptance test for
 * update time and watchdog, the commissioning bench (name and modules), and the simplified
 * per-protocol walk-throughs of the comparison step.
 */
import { CyclicConnection, Host, Network, Switch, diffModules } from '@/sim/net';

const MASK = '255.255.255.0';
export const RIO_IP = '192.168.10.30';

/** PROFINET update times: powers of two, 1–512 ms. */
export const UPDATE_TIMES = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512] as const;
export const FACTORS = [1, 2, 3, 4, 5, 6, 8, 10] as const;

/** The requirement of the task `set-update-time`. */
export const REQUIREMENT = { maxReactionMs: 100, maxLoadPct: 5, devices: 40, toleratedLosses: 2 } as const;

/** Bytes one minimum-size frame occupies on the wire: 64 + 8 (preamble, SFD) + 12 (inter-frame gap). */
const WIRE_BYTES = 84;

/** Load in one direction at the controller's 100 Mbit/s port, in percent. */
export function loadPct(periodMs: number, devices: number = REQUIREMENT.devices): number {
  const bitsPerSecond = devices * WIRE_BYTES * 8 * (1000 / periodMs);
  return (bitsPerSecond / 100e6) * 100;
}

interface RioNet { net: Network; plc: Host; rio: Host }

function buildNet(rioIp: string): RioNet {
  const net = new Network();
  const plc = net.addDevice(new Host({ id: 'plc1', name: 'PLC1', ip: '192.168.10.10', mask: MASK }));
  const rio = net.addDevice(new Host({ id: 'rio1', name: 'RIO1', ip: rioIp, mask: MASK }));
  net.addDevice(new Switch({ id: 'sw1', name: 'SW1', ports: 4 }));
  net.connect('sw1:1', 'plc1', { id: 'L1' });
  net.connect('sw1:4', 'rio1', { id: 'L2' });
  return { net, plc, rio };
}

// ============================================================================ cyclic I/O bench

export class IoBench {
  readonly net: Network;
  readonly io: CyclicConnection;
  /** Simulated time from pulling the cable to RIO1 switching its outputs off (last time it happened). */
  reactionMs: number | null = null;
  /** Y1 was on, the cable was pulled, the watchdog switched Y1 off, and the connection came back. */
  observed = false;
  private pulledAt: number | null = null;
  private armed = false;
  private tripped = false;

  constructor(periodMs: number, factor: number) {
    const { net, plc, rio } = buildNet(RIO_IP);
    this.net = net;
    this.io = new CyclicConnection(net, {
      controller: plc, device: rio, periodMs, watchdogFactor: factor,
      expected: { name: 'rio1', modules: ['DI16', 'DO8'] },
    });
    this.io.outputs = { y1: true };
    this.io.inputs = { b2: false };
    this.apply(periodMs, factor);
  }

  /** Download new timing to the controller and connect again. */
  apply(periodMs: number, factor: number): void {
    const io = this.io;
    io.stop();
    io.periodMs = periodMs;
    io.watchdogFactor = factor;
    // Retry quickly compared with the cycle, so nobody has to wait in slow motion.
    io.responseTimeoutMs = Math.max(5, periodMs);
    io.retryMs = 2 * periodMs;
    this.armed = false;
    this.tripped = false;
    this.pulledAt = null;
    this.reactionMs = null;
    io.start();
    this.net.runUntilIdle();
  }

  get plugged(): boolean { return this.net.link('L2')?.up === true; }

  setPlugged(on: boolean): void {
    if (on === this.plugged) return;
    if (!on) {
      this.pulledAt = this.net.timeMs;
      this.reactionMs = null;
      this.tripped = false;
      this.armed = this.y1 && this.io.deviceState === 'running';
    }
    this.net.setLinkUp('L2', on);
    this.track();
  }

  /** What the program in PLC1 wants. */
  get y1Command(): boolean { return (this.io.outputs as { y1: boolean }).y1; }
  set y1Command(on: boolean) { this.io.outputs = { y1: on }; }
  /** The physical output of RIO1; off in the safe state. */
  get y1(): boolean { return (this.io.deviceOutputs as { y1: boolean } | null)?.y1 === true; }
  /** The physical input of RIO1 … */
  get b2(): boolean { return (this.io.inputs as { b2: boolean }).b2; }
  set b2(on: boolean) { this.io.inputs = { b2: on }; }
  /** … and what PLC1 knows about it (`null` while the connection is down). */
  get b2InPlc(): boolean | null { return (this.io.controllerInputs as { b2: boolean } | null)?.b2 ?? null; }

  /** Advance simulated time in slices short enough to see every frame and state change. */
  run(ms: number, onSlice?: () => void): void {
    const slice = this.io.periodMs / 40;
    for (let left = ms; left > 1e-9; left -= slice) {
      this.net.runFor(Math.min(slice, left));
      this.track();
      onSlice?.();
    }
  }

  private track(): void {
    if (this.pulledAt !== null && this.reactionMs === null && this.io.deviceState === 'safe') {
      this.reactionMs = this.net.timeMs - this.pulledAt;
      if (this.armed && !this.y1) this.tripped = true;
    }
    if (this.tripped && this.plugged && this.io.state === 'running' && this.y1) {
      this.observed = true;
      this.tripped = false;
    }
  }

  /** Run until RIO1 has just received a frame: the worst moment for a cable to fail. */
  runToFrame(): void {
    const n = this.io.stats.received.device;
    for (let i = 0; i < 200 && this.io.stats.received.device === n; i++) this.run(this.io.periodMs / 40);
  }
}

export interface TimingTest {
  periodMs: number;
  factor: number;
  loadPct: number;
  /** Measured: from the cable failing right after a frame until the outputs of RIO1 are off. */
  reactionMs: number;
  /** Measured: does the connection survive two lost frames in a row? */
  survives: boolean;
  loadOk: boolean;
  reactionOk: boolean;
  ok: boolean;
}

/** The acceptance test: two trials on a test network of their own. */
export function testTiming(periodMs: number, factor: number): TimingTest {
  const cut = new IoBench(periodMs, factor);
  cut.run(5 * periodMs);
  cut.runToFrame();
  cut.setPlugged(false);
  cut.run((factor + 2) * periodMs);
  const reactionMs = cut.reactionMs ?? Infinity;

  const glitch = new IoBench(periodMs, factor);
  glitch.run(5 * periodMs);
  glitch.runToFrame();
  glitch.setPlugged(false);
  glitch.run((REQUIREMENT.toleratedLosses + 0.6) * periodMs);
  glitch.setPlugged(true);
  glitch.run(3 * periodMs);
  const survives = glitch.io.stats.watchdogTrips === 0 && glitch.reactionMs === null;

  const load = loadPct(periodMs);
  const loadOk = load <= REQUIREMENT.maxLoadPct;
  const reactionOk = reactionMs <= REQUIREMENT.maxReactionMs;
  return { periodMs, factor, loadPct: load, reactionMs, survives, loadOk, reactionOk, ok: loadOk && reactionOk && survives };
}

// ============================================================================ commissioning

export const MODULE_TYPES = ['DI8', 'DI16', 'DO8', 'DO16', 'AI4'] as const;
export const REAL_MODULES: readonly string[] = ['DI16', 'DO8'];
export const PROJECT_NAME = 'rio1';

/** Error message for an invalid PROFINET device name, or null. */
export function stationNameError(name: string): string | null {
  if (name === '') return null;
  if (/[A-Z]/.test(name)) return '設備名稱只能用小寫字母';
  if (!/^[a-z0-9.-]+$/.test(name)) return '只能用小寫字母、數字、連字號與句點';
  if (name.split('.').some((p) => p === '' || p.length > 63 || p.startsWith('-') || p.endsWith('-'))) return '每一段不能空白，也不能用連字號開頭或結尾';
  return null;
}

export class CommissionBench {
  readonly net: Network;
  readonly rio: Host;
  readonly io: CyclicConnection;
  downloaded = false;

  constructor() {
    const { net, plc, rio } = buildNet('');
    this.net = net;
    this.rio = rio;
    this.io = new CyclicConnection(net, {
      controller: plc, device: rio, periodMs: 8, watchdogFactor: 3,
      expected: { name: PROJECT_NAME, modules: [] },
      actual: { name: '', modules: [...REAL_MODULES] },
    });
  }

  /** Download the project (slots 1…n, '' = empty) to PLC1, which then tries to connect. */
  download(slots: readonly string[]): void {
    const modules = [...slots];
    while (modules.length && modules[modules.length - 1] === '') modules.pop();
    this.io.expected = { name: PROJECT_NAME, modules };
    this.downloaded = true;
    this.connect();
  }

  /** Write a new name into the real device. */
  assignName(name: string): void {
    this.io.actual.name = name;
    if (this.downloaded) this.connect();
  }

  /** PLC1 found the device by its name (whether or not the modules match). */
  get nameFound(): boolean { return this.io.state === 'running' || this.io.failure === 'module-mismatch'; }
  get running(): boolean { return this.io.state === 'running'; }
  get diff() { return diffModules(this.io.expected.modules, this.io.actual.modules); }

  private connect(): void {
    this.io.restart();
    this.net.runUntilIdle();
    // The controller hands the configured address to the device it has found by name.
    if (this.nameFound && this.rio.ip !== RIO_IP) {
      this.rio.configure({ ip: RIO_IP, mask: MASK });
      this.net.runUntilIdle();
    }
  }
}

// ============================================================================ protocol walk-throughs

export interface FrameCell { text: string; sub?: string; tone?: 'head' | 'data' | 'done' }
export interface Stage {
  text: string;
  /** Cables the frame travels in this stage, in order. */
  hops: { link: string; from: string }[];
  /** The frame after this stage. */
  frame: FrameCell[];
}
export type ProtocolId = 'pn' | 'eip' | 'ecat';
export interface Protocol {
  id: ProtocolId;
  label: string;
  stages: Stage[];
  question: string;
  options: string[];
  answer: number;
  explain: string;
}

export interface EcatSlot { station: number; output: number; input: number | null }
/** One slave reads its outputs from the passing frame and puts its inputs into the same place. */
export function processOnTheFly(frame: readonly EcatSlot[], station: number, input: number): EcatSlot[] {
  return frame.map((s) => (s.station === station ? { ...s, input } : s));
}

const OUT = [{ link: 'L1', from: 'plc1' }, { link: 'L2', from: 'sw1' }];
const BACK = [{ link: 'L2', from: 'rio1' }, { link: 'L1', from: 'sw1' }];

function ecatStages(): Stage[] {
  const head: FrameCell[] = [{ text: '乙太網路標頭', sub: 'EtherType 0x88A4', tone: 'head' }];
  const inputs = [7, 4, 9];
  let slots: EcatSlot[] = [1, 0, 1].map((output, i) => ({ station: i + 1, output, input: null }));
  const cells = (): FrameCell[] => head.concat(slots.map((s) => ({
    text: `從站 ${s.station}`, sub: `輸出 ${s.output}｜輸入 ${s.input ?? '－'}`, tone: s.input === null ? 'data' : 'done',
  })));
  const stages: Stage[] = [{ text: 'PLC1（主站）把三台從站的輸出資料排進同一個訊框，輸入的位置先留空。', hops: [], frame: cells() }];
  for (let i = 1; i <= 3; i++) {
    slots = processOnTheFly(slots, i, inputs[i - 1]);
    stages.push({
      text: `訊框通過從站 ${i}：晶片一邊轉送，一邊取走自己的輸出、填入自己的輸入。`,
      hops: [{ link: `E${i}`, from: i === 1 ? 'plc1' : `s${i - 1}` }], frame: cells(),
    });
  }
  stages.push({
    text: '最後一台把訊框折返，沿同一條線回到 PLC1。一趟就更新完三台。',
    hops: [{ link: 'E3', from: 's3' }, { link: 'E2', from: 's2' }, { link: 'E1', from: 's1' }], frame: cells(),
  });
  return stages;
}

const pnFrame = (data: string): FrameCell[] => [
  { text: '乙太網路標頭', sub: '目的／來源 MAC', tone: 'head' }, { text: 'VLAN 標籤', sub: '優先權 6', tone: 'head' },
  { text: 'EtherType', sub: '0x8892', tone: 'head' }, { text: data, sub: 'I/O 資料', tone: 'data' },
];
const eipFrame = (transport: string, data: string, sub: string): FrameCell[] => [
  { text: '乙太網路標頭', sub: '目的／來源 MAC', tone: 'head' }, { text: 'IP 標頭', sub: '目的／來源 IP', tone: 'head' },
  { text: transport, sub: '連接埠', tone: 'head' }, { text: data, sub, tone: 'data' },
];

export const PROTOCOLS: Protocol[] = [
  {
    id: 'pn', label: 'PROFINET RT',
    stages: [
      { text: 'PLC1 把輸出資料直接放進標準乙太網路訊框，用 EtherType 0x8892 標明這是即時資料。', hops: [], frame: pnFrame('PLC1 的輸出') },
      { text: '交換器看到 VLAN 標籤裡的優先權，可以讓它排在一般流量前面。', hops: [OUT[0]], frame: pnFrame('PLC1 的輸出') },
      { text: 'RIO1 收到後直接取出資料，不必經過 IP 與 TCP／UDP 的處理。', hops: [OUT[1]], frame: pnFrame('PLC1 的輸出') },
      { text: 'RIO1 不等人問，也依同樣的方式每個週期送出輸入資料。', hops: BACK, frame: pnFrame('RIO1 的輸入') },
    ],
    question: '這個即時訊框裡，少了哪一層？', options: ['乙太網路標頭', 'IP 與 TCP／UDP', 'I/O 資料'], answer: 1,
    explain: '即時資料直接放在乙太網路訊框裡，所以過不了路由器，只能在同一個網段內交換。',
  },
  {
    id: 'eip', label: 'EtherNet/IP',
    stages: [
      { text: '顯式訊息：PLC1 先用 TCP 44818 要求建立 I/O 連線，並談好多久送一次（RPI）。', hops: OUT, frame: eipFrame('TCP 44818', 'CIP 顯式訊息', '建立連線、設定、診斷') },
      { text: 'RIO1 用同一條 TCP 連線回覆同意。設定與診斷也走這裡：一問一答。', hops: BACK, frame: eipFrame('TCP 44818', 'CIP 顯式訊息', '回覆') },
      { text: '隱式訊息：之後 PLC1 每隔一個 RPI 就用 UDP 2222 送出輸出，不再一問一答。', hops: OUT, frame: eipFrame('UDP 2222', 'CIP 隱式 I/O', 'PLC1 的輸出') },
      { text: 'RIO1 也依 RPI 用 UDP 2222 送出輸入。這個方向可以設成單點或多播。', hops: BACK, frame: eipFrame('UDP 2222', 'CIP 隱式 I/O', 'RIO1 的輸入') },
    ],
    question: '週期性的 I/O 資料走哪一種？', options: ['TCP 44818', 'TCP 502', 'UDP 2222'], answer: 2,
    explain: 'TCP 44818 用來建立連線、設定與診斷；TCP 502 是 Modbus TCP。週期 I/O 走 UDP 2222：漏掉一筆不重送，等下一筆新的就好。',
  },
  {
    id: 'ecat', label: 'EtherCAT',
    stages: ecatStages(),
    question: '更新這三台從站，主站送出幾個訊框？', options: ['1 個', '3 個', '6 個'], answer: 0,
    explain: '三台共用一個訊框，每台只處理自己的那一段。邊收邊改的動作要由從站的專用晶片完成。',
  },
];
