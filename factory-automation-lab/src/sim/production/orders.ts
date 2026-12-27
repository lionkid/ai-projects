/**
 * How a production order travels down the automation pyramid and how the result travels back
 * up: ERP → MES → SCADA → PLC → machine, then counts and states → MES → ERP.
 *
 * This is a data-flow illustration, not an implementation of B2MML or any vendor's interface.
 * The message names follow ISA-95 (IEC 62264) terminology where it has one.
 */
import { computeOee, type OeeInput } from './oee';

/**
 * Levels of the automation pyramid as commonly drawn (after ISA-95 / the Purdue model).
 * ISA-95 itself words levels 1 and 2 as "sensing and manipulating" and "monitoring and
 * controlling" the process; the widespread drawing used here puts PLCs on level 1 and
 * SCADA/HMI on level 2.
 */
export type Isa95Level = 0 | 1 | 2 | 3 | 4;

export const ISA95_LEVELS: Record<Isa95Level, { name: string; systems: string; timeFrame: string }> = {
  4: { name: 'Business planning and logistics', systems: 'ERP', timeFrame: 'months, weeks, days' },
  3: { name: 'Manufacturing operations management', systems: 'MES / MOM, historian', timeFrame: 'shifts, hours, minutes' },
  2: { name: 'Supervisory control', systems: 'SCADA, HMI', timeFrame: 'minutes, seconds' },
  1: { name: 'Basic control', systems: 'PLC, drives, remote I/O', timeFrame: 'seconds, milliseconds' },
  0: { name: 'Process', systems: 'sensors, actuators, the machine itself', timeFrame: 'continuous' },
};

/** Learner-facing (zh-TW) description of a level. */
export function describeIsa95Level(level: Isa95Level): string {
  switch (level) {
    case 4: return 'Level 4 企業營運層（ERP）：接單、排定要生產什麼、多少、何時交貨；時間尺度是天到月。';
    case 3: return 'Level 3 製造營運層（MES）：把訂單變成各產線的工單，派工、追蹤、記錄品質與產量；時間尺度是班次到分鐘。';
    case 2: return 'Level 2 監控層（SCADA／HMI）：監看整條產線、下配方與設定值、收集資料與警報；時間尺度是秒到分鐘。';
    case 1: return 'Level 1 控制層（PLC）：依程式即時控制機器；時間尺度是毫秒到秒。';
    case 0: return 'Level 0 現場層：感測器、致動器與製程本身。';
  }
}

export type OrderSystem = 'ERP' | 'MES' | 'SCADA' | 'PLC' | 'Machine';

export const ORDER_SYSTEM_LEVEL: Record<OrderSystem, Isa95Level> = { ERP: 4, MES: 3, SCADA: 2, PLC: 1, Machine: 0 };

/** Level 4: what the business wants made. */
export interface ProductionOrder {
  orderId: string;
  material: string;
  /** Good units required. */
  quantity: number;
  /** ISO date. */
  dueDate: string;
}

/** Level 3: the order turned into work for one line. */
export interface WorkOrder {
  workOrderId: string;
  orderId: string;
  line: string;
  recipe: string;
  /** Units to start, including the scrap allowance. */
  targetQuantity: number;
  /** Target quantity × ideal cycle time: the run time needed at ideal speed, seconds. */
  idealRunTimeS: number;
}

/** Levels 2/1: what the controller needs. */
export interface PlcJob {
  jobId: number;
  recipeNumber: number;
  targetCount: number;
  /** Recipe parameters written to the PLC. */
  setpoints: Record<string, number>;
}

/** What goes back up to level 4. */
export interface ProductionReport {
  orderId: string;
  workOrderId: string;
  producedQuantity: number;
  goodQuantity: number;
  scrapQuantity: number;
  /** Good quantity ≥ ordered quantity. */
  completed: boolean;
  /** Good units still missing (0 when completed). */
  shortfall: number;
  runTimeS: number;
  downTimeS: number;
  oee: number;
}

export interface OrderFlowMessage {
  step: number;
  from: OrderSystem;
  to: OrderSystem;
  fromLevel: Isa95Level;
  toLevel: Isa95Level;
  /** `down`: instructions; `up`: results; `internal`: processing inside one system. */
  direction: 'down' | 'up' | 'internal';
  /** Short name of the message. */
  name: string;
  /** The corresponding ISA-95 / IEC 62264 information object, where there is one. */
  isa95Object?: string;
  /** How it typically travels (examples, not requirements). */
  transport: string;
  /** One line for a diagram label. */
  summary: string;
  payload: Record<string, unknown>;
}

export interface OrderFlowOptions {
  line: string;
  recipe: string;
  recipeNumber: number;
  /** Recipe parameters for the PLC, e.g. `{ fillVolumeMl: 330, speedBpm: 120 }`. */
  setpoints: Record<string, number>;
  /** Scrap the MES plans for, 0–1. The target quantity is raised so that enough good units come out. Default 0.02. */
  expectedScrapRate?: number;
  /** What the line actually did, e.g. `ProductionLine.oeeInput()`. */
  actual: OeeInput;
}

export interface OrderFlow {
  workOrder: WorkOrder;
  job: PlcJob;
  report: ProductionReport;
  /** The nine messages in order: five on the way down (one of them is the scheduling step inside the MES), four back up. */
  messages: OrderFlowMessage[];
}

/** Learner-facing (zh-TW) explanation of a message of the flow. */
export function describeOrderFlowMessage(m: OrderFlowMessage): string {
  switch (m.step) {
    case 1: return 'ERP 把「生產訂單」交給 MES：要做什麼料號、幾個、什麼時候要。ERP 不知道也不管是哪一台機器做。';
    case 2: return 'MES 排程：把訂單拆成某條產線的「工單」，選好配方，並依預期不良率多排一些投產量。';
    case 3: return 'MES 把工單下達到產線的 SCADA：配方編號、目標數量。常見做法是透過 OPC UA 寫入或呼叫 Method。';
    case 4: return 'SCADA 把配方參數（設定值）寫進 PLC，操作員在 HMI 上按下開始。';
    case 5: return 'PLC 依程式每個掃描週期更新輸出，驅動閥門、馬達等致動器。';
    case 6: return '感測器把現場狀態回授給 PLC：計數、到位、溫度、警報。';
    case 7: return 'PLC 的計數與狀態被 SCADA 收集並顯示（訂閱或輪詢）。';
    case 8: return 'SCADA／閘道把產量、良品數、停機事件回報 MES；MES 用這些資料算 OEE、做追溯紀錄。';
    case 9: return 'MES 向 ERP 回報完工：良品與報廢數量、實際工時。ERP 據此更新庫存、成本與交期。';
    default: return m.summary;
  }
}

/**
 * Build the complete flow for one production order.
 *
 *   const flow = simulateOrderFlow({ orderId: 'PO-1001', material: 'Cola 330 ml', quantity: 18000, dueDate: '2025-01-07' },
 *     { line: 'Line1', recipe: 'COLA-330', recipeNumber: 12, setpoints: { fillVolumeMl: 330 }, actual: line.oeeInput() });
 *   flow.messages.forEach((m) => diagram.add({ from: m.from, to: m.to, label: m.name, detail: m.summary }));
 */
export function simulateOrderFlow(order: ProductionOrder, o: OrderFlowOptions): OrderFlow {
  const scrapRate = Math.min(0.9, Math.max(0, o.expectedScrapRate ?? 0.02));
  const targetQuantity = Math.ceil(order.quantity / (1 - scrapRate) - 1e-9);
  const suffix = order.orderId.replace(/^[A-Za-z]+-?/, '') || order.orderId;
  const workOrder: WorkOrder = { workOrderId: `WO-${suffix}-1`, orderId: order.orderId, line: o.line, recipe: o.recipe, targetQuantity, idealRunTimeS: targetQuantity * o.actual.idealCycleTimeS };
  const job: PlcJob = { jobId: 1, recipeNumber: o.recipeNumber, targetCount: targetQuantity, setpoints: { ...o.setpoints } };
  const a = o.actual;
  const oee = computeOee(a);
  const report: ProductionReport = {
    orderId: order.orderId, workOrderId: workOrder.workOrderId, producedQuantity: a.totalCount, goodQuantity: a.goodCount, scrapQuantity: a.totalCount - a.goodCount,
    completed: a.goodCount >= order.quantity, shortfall: Math.max(0, order.quantity - a.goodCount), runTimeS: a.runTimeS, downTimeS: a.plannedProductionTimeS - a.runTimeS, oee: oee.oee,
  };
  const L = ORDER_SYSTEM_LEVEL;
  const msg = (step: number, from: OrderSystem, to: OrderSystem, name: string, isa95Object: string | undefined, transport: string, summary: string, payload: Record<string, unknown>): OrderFlowMessage =>
    ({ step, from, to, fromLevel: L[from], toLevel: L[to], direction: from === to ? 'internal' : L[from] > L[to] ? 'down' : 'up', name, isa95Object, transport, summary, payload });
  const pct = (x: number): string => `${(x * 100).toFixed(1)} %`;
  const messages: OrderFlowMessage[] = [
    msg(1, 'ERP', 'MES', 'Production order', 'Operations schedule', 'web service / message queue (e.g. B2MML over REST)', `${order.orderId}: ${order.quantity} × ${order.material}, due ${order.dueDate}`, { ...order }),
    msg(2, 'MES', 'MES', 'Schedule work order', 'Work schedule', 'inside the MES', `${workOrder.workOrderId} on ${o.line}, recipe ${o.recipe}, start ${targetQuantity} (scrap allowance ${pct(scrapRate)})`, { ...workOrder }),
    msg(3, 'MES', 'SCADA', 'Job order', 'Job order', 'OPC UA (Write / Call)', `recipe ${o.recipeNumber}, target ${targetQuantity}`, { workOrderId: workOrder.workOrderId, recipeNumber: o.recipeNumber, targetCount: targetQuantity }),
    msg(4, 'SCADA', 'PLC', 'Recipe download', undefined, 'PLC protocol (OPC UA, S7, EtherNet/IP, Modbus TCP)', Object.entries(o.setpoints).map(([k, v]) => `${k} = ${v}`).join(', ') || 'setpoints', { ...job }),
    msg(5, 'PLC', 'Machine', 'Control outputs', undefined, 'I/O wiring / fieldbus, every scan', 'valves, drives, conveyors', { cyclic: true }),
    msg(6, 'Machine', 'PLC', 'Sensor inputs', undefined, 'I/O wiring / fieldbus, every scan', 'bottle counted, level reached, jam detected', { cyclic: true }),
    msg(7, 'PLC', 'SCADA', 'Process data', undefined, 'OPC UA subscription or polling', `count ${a.totalCount}, state, alarms`, { totalCount: a.totalCount, goodCount: a.goodCount }),
    msg(8, 'SCADA', 'MES', 'Production data', 'Job response', 'OPC UA / MQTT', `${a.totalCount} made, ${a.goodCount} good, ${Math.round((a.plannedProductionTimeS - a.runTimeS) / 60)} min stopped`, { ...a }),
    msg(9, 'MES', 'ERP', 'Production report', 'Operations performance', 'web service / message queue', `${order.orderId}: ${a.goodCount} good, ${a.totalCount - a.goodCount} scrap, OEE ${pct(oee.oee)}${report.completed ? '' : `, short by ${report.shortfall}`}`, { ...report }),
  ];
  return { workOrder, job, report, messages };
}
