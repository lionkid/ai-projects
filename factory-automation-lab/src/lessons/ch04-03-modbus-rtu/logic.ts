/**
 * DOM-free logic of the lesson "Modbus RTU": the request form of the master tool, the guided
 * tour through the fields of a frame, and the poll list of the cycle-time exercise (merging
 * requests, checking that every point is still read, and one simulated scan on a real `RtuBus`).
 */
import type { UartConfig } from '@/sim/serial';
import {
  ModbusMaster, PowerMeter, RtuBus, TemperatureController, VariableFrequencyDrive, VFD_CONTROL,
  type ModbusRequest, type RtuTransaction, type SimDevice, type TransactionStatus,
} from '@/sim/modbus';
import { createRng } from '@/sim/util';

/** Serial settings of the demo bus: 19200 bit/s, 8 data bits, even parity, 1 stop bit. */
export const BUS_CONFIG: UartConfig = { baud: 19200, dataBits: 8, parity: 'E', stopBits: 1 };

// ------------------------------------------------------------------ master tool

/** Function codes the master tool of this lesson offers. */
export type FormFc = 1 | 2 | 3 | 4 | 5 | 6;

/** The request form as the learner filled it in. */
export interface RequestForm {
  fc: FormFc;
  address: number;
  /** Number of items for the read functions. */
  quantity: number;
  /** Raw 16-bit value for FC 06 (negative numbers are sent as two's complement). */
  value: number;
  /** State for FC 05. */
  coil: boolean;
}

/** Turn the form into a request; only the fields that belong to the function code are used. */
export function formRequest(f: RequestForm): ModbusRequest {
  if (f.fc <= 4) return { fc: f.fc as 1 | 2 | 3 | 4, address: f.address, quantity: f.quantity };
  if (f.fc === 5) return { fc: 5, address: f.address, value: f.coil };
  return { fc: 6, address: f.address, value: f.value & 0xffff };
}

/**
 * Wording of the course for texts that come from the toolkit: numbers such as 40001 are
 * 「參考編號」 (the toolkit says 「參照編號」), and the address of a slave is its 「站號」, so that
 * 「位址」 always means the address of a register or coil.
 */
export function courseWording(text: string): string {
  return text
    .replaceAll('參照編號', '參考編號')
    .replace(/位址 (\d+) 的從站/g, '站號 $1 的從站')
    .replaceAll('位址相符', '站號相符')
    .replaceAll('自己的位址', '自己的站號')
    .replaceAll('從站位址', '站號')
    .replaceAll('送往位址 0', '送往站號 0')
    .replaceAll('這個位址？', '這個站號？')
    .replaceAll('同一個位址', '同一個站號');
}

/** {@link courseWording} applied to the labels and notes of described frame fields. */
export function courseFields<T extends { label: string; note: string }>(fields: T[]): T[] {
  return fields.map((f) => ({ ...f, label: courseWording(f.label), note: courseWording(f.note) }));
}

/** One question of the guided frame tour: the learner has to point at the field that answers it. */
export interface InspectPrompt {
  frame: 'request' | 'response';
  /** Field keys (see `describeRtuFrame`) that count as the right answer. */
  keys: string[];
  ask: string;
  /** Shown after the right field was picked. */
  right: string;
}

export const INSPECT_PROMPTS: InspectPrompt[] = [
  {
    frame: 'request', keys: ['address'],
    ask: '主站指名的是哪一台從站？',
    right: '第 1 個位元組是站號。匯流排上每一台都會收到這個訊框，只有站號相符的那一台處理。',
  },
  {
    frame: 'request', keys: ['function'],
    ask: '哪一個位元組決定「做什麼、用哪一張資料表」？',
    right: '第 2 個位元組是功能碼：03 讀保持暫存器、04 讀輸入暫存器、06 寫單一暫存器……',
  },
  {
    frame: 'request', keys: ['startAddress', 'quantity'],
    ask: '請求的「資料」在哪裡？（起始位址或數量，點其中一個）',
    right: '讀取請求的資料是起始位址與數量，各 2 個位元組，都是高位元組在前。',
  },
  {
    frame: 'request', keys: ['crc'],
    ask: '哪兩個位元組用來檢查訊框有沒有在途中損壞？',
    right: '最後 2 個位元組是 CRC-16。它是整個訊框裡唯一「低位元組在前」的欄位。',
  },
  {
    frame: 'response', keys: ['byteCount'],
    ask: '回應裡，哪一個位元組告訴主站「後面跟著幾個位元組的資料」？',
    right: '位元組數 = 暫存器個數 × 2。主站靠它知道資料有多長。',
  },
];

// ------------------------------------------------------------------ poll cycle

export type DeviceKey = 'TC1' | 'PM1' | 'VFD1';
export const DEVICE_KEYS: DeviceKey[] = ['TC1', 'PM1', 'VFD1'];
export const UNIT_ID: Record<DeviceKey, number> = { TC1: 1, PM1: 2, VFD1: 3 };
/** Processing time of each slave before it answers, ms. Demonstration values; real devices differ widely. */
export const RESPONSE_DELAY_MS: Record<DeviceKey, number> = { TC1: 10, PM1: 20, VFD1: 5 };
/** The scan has to get below this, ms. */
export const CYCLE_TARGET_MS = 200;
export const CYCLE_BAUDS = [9600, 19200, 38400, 57600, 115200];

/** A value the SCADA system needs: where it lives in its device. */
export interface PointDef {
  id: string;
  device: DeviceKey;
  /** Read function of its table: 3 holding registers, 4 input registers. */
  fc: 3 | 4;
  address: number;
  /** Registers it occupies. */
  length: number;
  label: string;
}

/** One read request of the poll list. */
export interface PollDef {
  id: string;
  device: DeviceKey;
  fc: 3 | 4;
  address: number;
  quantity: number;
}

export const POINTS: PointDef[] = [
  { id: 'tc-pv', device: 'TC1', fc: 4, address: 0, length: 1, label: '現在溫度 PV' },
  { id: 'tc-mv', device: 'TC1', fc: 4, address: 1, length: 1, label: '輸出量 MV' },
  { id: 'tc-st', device: 'TC1', fc: 4, address: 2, length: 1, label: '狀態字' },
  { id: 'tc-sv', device: 'TC1', fc: 3, address: 0, length: 1, label: '設定溫度 SV' },
  { id: 'pm-v', device: 'PM1', fc: 4, address: 0, length: 2, label: '電壓' },
  { id: 'pm-i', device: 'PM1', fc: 4, address: 2, length: 2, label: '電流' },
  { id: 'pm-p', device: 'PM1', fc: 4, address: 4, length: 2, label: '有效功率' },
  { id: 'pm-f', device: 'PM1', fc: 4, address: 8, length: 2, label: '頻率' },
  { id: 'pm-e', device: 'PM1', fc: 4, address: 10, length: 2, label: '累積電能' },
  { id: 'vfd-ref', device: 'VFD1', fc: 3, address: 0x2001, length: 1, label: '頻率命令' },
  { id: 'vfd-sw', device: 'VFD1', fc: 3, address: 0x2100, length: 1, label: '狀態字' },
  { id: 'vfd-hz', device: 'VFD1', fc: 3, address: 0x2101, length: 1, label: '輸出頻率' },
  { id: 'vfd-a', device: 'VFD1', fc: 3, address: 0x2102, length: 1, label: '輸出電流' },
];

/** The naive poll list: one request per point. */
export function initialPolls(): PollDef[] {
  return POINTS.map((p) => ({ id: p.id, device: p.device, fc: p.fc, address: p.address, quantity: p.length }));
}

/** The points that lie completely inside the block a poll reads. */
export function pointsOf(poll: PollDef): PointDef[] {
  return POINTS.filter((p) => p.device === poll.device && p.fc === poll.fc
    && p.address >= poll.address && p.address + p.length <= poll.address + poll.quantity);
}

export type MergeResult =
  | { ok: true; polls: PollDef[]; merged: PollDef }
  | { ok: false; reason: 'need-two' | 'different-device' | 'different-table' };

/**
 * Merge the selected polls into one block read from the lowest address to the highest.
 * One request addresses one slave and one table, so anything else is refused. Whether the device
 * accepts the block (125 registers at most, no undefined addresses inside) is for the bus to say.
 */
export function mergePolls(polls: PollDef[], ids: string[]): MergeResult {
  const chosen = polls.filter((p) => ids.includes(p.id));
  if (chosen.length < 2) return { ok: false, reason: 'need-two' };
  const first = chosen[0];
  if (chosen.some((p) => p.device !== first.device)) return { ok: false, reason: 'different-device' };
  if (chosen.some((p) => p.fc !== first.fc)) return { ok: false, reason: 'different-table' };
  const address = Math.min(...chosen.map((p) => p.address));
  const end = Math.max(...chosen.map((p) => p.address + p.quantity));
  const merged: PollDef = { id: chosen.map((p) => p.id).join('+'), device: first.device, fc: first.fc, address, quantity: end - address };
  const out: PollDef[] = [];
  for (const p of polls) {
    if (p === first) out.push(merged);
    else if (!chosen.includes(p)) out.push(p);
  }
  return { ok: true, polls: out, merged };
}

export type CycleDevices = Record<DeviceKey, SimDevice>;

/** The three devices of the demo line, with the drive running at 30 Hz so that every value is alive. */
export function createCycleDevices(): CycleDevices {
  const tc = new TemperatureController({ unitId: UNIT_ID.TC1 });
  const pm = new PowerMeter({ unitId: UNIT_ID.PM1 });
  pm.energyKwh = 1234.56;
  const vfd = new VariableFrequencyDrive({ unitId: UNIT_ID.VFD1 });
  vfd.slave.store.set('holdingRegisters', 0x2001, 3000);
  vfd.slave.store.set('holdingRegisters', 0x2000, VFD_CONTROL.RUN);
  for (const d of [tc, pm, vfd]) d.tick(10);
  return { TC1: tc, PM1: pm, VFD1: vfd };
}

/** One transaction of a simulated scan; times in ms from the first bit of the scan. */
export interface CycleTx {
  poll: PollDef;
  status: TransactionStatus;
  exceptionCode?: number;
  startMs: number;
  /** End of the request frame. */
  requestEndMs: number;
  /** First bit of the response, if one came. */
  responseStartMs: number | null;
  /** End of the transaction (last response bit, or time-out). */
  endMs: number;
  /** Duration including the silent interval after it. */
  slotMs: number;
}

export interface CycleResult {
  baud: number;
  txs: CycleTx[];
  /** From the first request until the next scan may start, ms. */
  cycleMs: number;
  /** Where the time went, ms. The four parts add up to `cycleMs`. */
  breakdown: { request: number; silence: number; processing: number; response: number };
  /** Point id → it was read successfully in this scan. */
  covered: Record<string, boolean>;
  allCovered: boolean;
}

/**
 * Run the poll list once on a fresh RTU bus at `baud` (8E1) and measure it. Every frame is
 * really encoded, sent and answered by the device models; nothing here is estimated.
 */
export function runCycle(devices: CycleDevices, polls: PollDef[], baud: number): CycleResult {
  const config: UartConfig = { ...BUS_CONFIG, baud };
  const bus = new RtuBus({ config, rng: createRng(3) });
  // No jitter: the same list always measures the same, so the 200 ms verdict never flickers.
  for (const key of DEVICE_KEYS) bus.attach(devices[key].slave, { nodeId: key, responseDelayMs: RESPONSE_DELAY_MS[key], responseJitterMs: 0 });
  const master = new ModbusMaster(bus, { timeoutMs: 300, retries: 0 });
  // A huge interval makes every poll due exactly once in the time span below.
  master.setPolls(polls.map((p) => ({ id: p.id, unitId: UNIT_ID[p.device], fc: p.fc, address: p.address, quantity: p.quantity, intervalMs: 1e9 })));
  const done = master.tick(1e6);
  const gap = bus.interFrameMs;
  const breakdown = { request: 0, silence: 0, processing: 0, response: 0 };
  const okPolls: PollDef[] = [];
  const txs: CycleTx[] = done.map((d, i) => {
    const tx = d.result as RtuTransaction;
    const poll = polls[i];
    const responseMs = tx.responseMs ?? 0;
    const wait = tx.totalMs - tx.requestMs - responseMs;
    // The slave first sees 3.5 characters of silence (the end of the request), then works on it.
    const silenceBefore = Math.min(gap, wait);
    breakdown.request += tx.requestMs;
    breakdown.response += responseMs;
    breakdown.silence += silenceBefore + gap;
    breakdown.processing += wait - silenceBefore;
    if (tx.status === 'ok') okPolls.push(poll);
    return {
      poll, status: tx.status, exceptionCode: tx.exceptionCode, startMs: tx.startMs, requestEndMs: tx.startMs + tx.requestMs,
      responseStartMs: tx.responseMs === undefined ? null : tx.startMs + tx.totalMs - tx.responseMs,
      endMs: tx.startMs + tx.totalMs, slotMs: tx.totalMs + gap,
    };
  });
  const cycleMs = txs.reduce((sum, t) => sum + t.slotMs, 0);
  const covered: Record<string, boolean> = {};
  for (const p of POINTS) covered[p.id] = okPolls.some((poll) => pointsOf(poll).includes(p));
  return { baud, txs, cycleMs, breakdown, covered, allCovered: POINTS.every((p) => covered[p.id]) };
}
