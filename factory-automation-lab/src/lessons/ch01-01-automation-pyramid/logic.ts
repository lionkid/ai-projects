/**
 * Lesson ch01-01: the model behind the scenes, free of DOM code.
 *
 *  - the five levels of the pyramid and the devices of the demo bottling line,
 *  - the "find the level" questions of the map scene,
 *  - one production order run on the line simulator and traced through the levels,
 *  - the cards of the two sorting exercises,
 *  - how far a bottle travels while a decision is on its way (PLC, SCADA or cloud).
 */
import { ProductionLine, simulateOrderFlow } from '@/sim/production';
import type { OrderFlow, OrderFlowMessage, ProductionOrder } from '@/sim/production';
import type { DeviceKind } from '@/ui/icons';

export type LevelId = 'l0' | 'l1' | 'l2' | 'l3' | 'l4';

export interface Level {
  id: LevelId;
  n: 0 | 1 | 2 | 3 | 4;
  /** `L1 控制層` */
  name: string;
  /** Time scale as shown in the band label. */
  time: string;
  who: string;
  job: string;
  speed: string;
  talk: string;
  /** Short clause used in feedback sentences: 「這一層負責…」. */
  brief: string;
}

/** Top of the pyramid first, the way it is drawn. */
export const LEVELS: readonly Level[] = [
  {
    id: 'l4', n: 4, name: 'L4 企業層', time: '日～月',
    who: 'ERP（企業資源規劃）',
    job: '接客戶訂單，決定這個月要生產什麼、買多少料，並計算成本與交期。',
    speed: '日～月。晚幾分鐘沒有人會發現。',
    talk: '資料庫、Web 服務、檔案交換：辦公室（IT）網路上的通訊。',
    brief: '管訂單、物料與成本',
  },
  {
    id: 'l3', n: 3, name: 'L3 製造營運層', time: '分鐘～班次',
    who: 'MES（製造執行系統）、Historian（歷史資料庫）',
    job: '把訂單拆成各產線的工單，派工、記錄每一批的生產履歷與品質，統計產量與 OEE。',
    speed: '分鐘～班次。',
    talk: '往下用 OPC UA、MQTT 向產線收資料；往上用 Web 服務或資料庫與 ERP 交換。',
    brief: '把訂單變成工單，並統計產量與 OEE',
  },
  {
    id: 'l2', n: 2, name: 'L2 監控層', time: '約 1 秒',
    who: 'SCADA 伺服器、HMI（人機介面）',
    job: '把現場的狀態變成畫面給人看，讓人下指令、改設定值，並記錄警報與趨勢。',
    speed: '約 1 秒。人的眼睛與手就是這個速度，畫面更新得再快也用不上。',
    talk: '乙太網路上的 Modbus TCP、OPC UA，或各廠自己的 PLC 通訊協定。',
    brief: '給人看畫面、處理警報、下指令',
  },
  {
    id: 'l1', n: 1, name: 'L1 控制層', time: '毫秒',
    who: 'PLC、遠端 I/O、變頻器',
    job: '依照程式即時決定每一個輸出：瓶子到位就開閥，數量到了就停線。',
    speed: '毫秒。PLC 每個掃描週期（典型為數毫秒到數十毫秒）重新決定一次，而且每次都要在可預期的時間內完成。',
    talk: '現場匯流排（例如 RS-485 上的 Modbus RTU）與即時乙太網路（PROFINET、EtherNet/IP、EtherCAT）。',
    brief: '每幾毫秒依程式決定一次輸出',
  },
  {
    id: 'l0', n: 0, name: 'L0 現場層', time: '連續',
    who: '感測器（光電開關、液位傳送器）與致動器（電磁閥、馬達）',
    job: '感測器把物理量變成電訊號，致動器把電訊號變成動作。',
    speed: '連續。訊號隨時都在線上，沒有「週期」可言。',
    talk: '最單純的電訊號：24 V 開關量、4–20 mA 類比電流；較新的感測器也用 IO-Link。',
    brief: '把物理量變成電訊號、把電訊號變成動作',
  },
];

export const LEVEL_IDS: readonly LevelId[] = LEVELS.map((l) => l.id);

export function levelOf(id: LevelId): Level {
  return LEVELS.find((l) => l.id === id)!;
}

// ---------------------------------------------------------------- the demo plant

export interface PlantDevice {
  /** Node id in the diagram. */
  id: string;
  level: LevelId;
  kind: DeviceKind;
  label: string;
  /** What it is, with its address where the curriculum gives one. */
  role: string;
  does: string;
  speed: string;
  talk: string;
}

/** Bottling line "Line 1" of the curriculum, reduced to one or two devices per job. */
export const DEVICES: readonly PlantDevice[] = [
  {
    id: 'erp', level: 'l4', kind: 'app', label: 'ERP', role: '企業資源規劃系統',
    does: '記錄客戶訂單，算出要備多少空瓶與瓶蓋，再把「做什麼、做多少、何時要」交給 MES。',
    speed: '以天為單位排程；一張訂單可能幾週前就進來了。',
    talk: '與 MES1 走辦公網路 10.20.0.0/24：Web 服務或資料庫。',
  },
  {
    id: 'mes1', level: 'l3', kind: 'server', label: 'MES1', role: '製造執行系統（10.20.0.50）',
    does: '把訂單變成 Line 1 的工單、選好配方，追蹤做了幾支、良品幾支，算出 OEE。',
    speed: '以工單與班次為單位；資料幾分鐘更新一次就夠。',
    talk: '向 SCADA1 下工單、收產量（OPC UA 或 MQTT）；向 ERP 回報完工。',
  },
  {
    id: 'hist', level: 'l3', kind: 'database', label: 'Historian', role: '歷史資料庫',
    does: '把液位、溫度、速度這些製程值長期存起來，幾個月後還能調出趨勢圖來比對。',
    speed: '每秒到每分鐘存一筆，保存好幾年。',
    talk: '向 SCADA1（或直接向 PLC）收資料。一般歸在 L3，也常被畫在 L2 與 L3 之間。',
  },
  {
    id: 'scada1', level: 'l2', kind: 'pc', label: 'SCADA1', role: 'SCADA 伺服器（192.168.10.100）',
    does: '收集整條線的資料，顯示總覽畫面、警報與趨勢，並把配方的設定值寫進 PLC1。',
    speed: '約每 1 秒向 PLC1 讀一次資料（輪詢）。',
    talk: '控制網路 192.168.10.0/24 上的 Modbus TCP 或 OPC UA。',
  },
  {
    id: 'hmi1', level: 'l2', kind: 'hmi', label: 'HMI1', role: '機台旁的操作面板（192.168.10.20）',
    does: '操作員在機台旁啟動、停止、改設定、看警報用的觸控螢幕。',
    speed: '畫面約 0.5–1 秒更新一次（典型）。',
    talk: '用乙太網路直接讀寫 PLC1 的資料。',
  },
  {
    id: 'plc1', level: 'l1', kind: 'plc', label: 'PLC1', role: '產線 PLC（192.168.10.10）',
    does: '整條線的大腦：反覆「讀輸入 → 執行程式 → 寫輸出」，決定充填閥與輸送帶的動作。',
    speed: '一個掃描週期典型為數毫秒到數十毫秒。',
    talk: '往下：I/O 接線、即時乙太網路（RIO1）、RS-485 Modbus RTU（VFD1）。往上：Modbus TCP 或 OPC UA。',
  },
  {
    id: 'rio1', level: 'l1', kind: 'io', label: 'RIO1', role: '遠端 I/O 站（192.168.10.30）',
    does: '裝在機台旁的 I/O 模組：感測器與閥就近接到這裡，只用一條網路線回 PLC1，省下一大把長配線。',
    speed: '與 PLC1 以固定週期交換資料（典型 1–10 ms）。',
    talk: '即時乙太網路（PROFINET、EtherNet/IP、EtherCAT 這一類）。',
  },
  {
    id: 'vfd1', level: 'l1', kind: 'drive', label: 'VFD1', role: '輸送帶變頻器',
    does: '改變輸出頻率來調整馬達 M1 的轉速，同時保護馬達。',
    speed: '收到命令後，依設定的加速時間（數秒，可調）把轉速拉上去。',
    talk: 'PLC1 透過 RS-485 以 Modbus RTU 下命令（站號 3）。',
  },
  {
    id: 'b1', level: 'l0', kind: 'sensor', label: 'B1', role: '入口光電感測器（3 線 PNP）',
    does: '瓶子擋住光線時，輸出由 0 V 變成 24 V。',
    speed: '反應時間典型在 1 毫秒以內。',
    talk: '一條 24 V 的開關量訊號線，接到 RIO1 的數位輸入。',
  },
  {
    id: 'y1', level: 'l0', kind: 'valve', label: 'Y1', role: '充填電磁閥（24 VDC）',
    does: '線圈通電就打開，讓水流進瓶子；斷電就關閉。',
    speed: '開關一次典型需要數十毫秒。',
    talk: '一條 24 V 的輸出線，來自 RIO1 的數位輸出。',
  },
  {
    id: 'lt1', level: 'l0', kind: 'meter', label: 'LT1', role: '水槽液位傳送器（2 線式）',
    does: '把緩衝水槽 T1 的水位 0–2.0 m 變成 4–20 mA 的電流。',
    speed: '連續輸出，水位一變電流就跟著變。',
    talk: '4–20 mA 電流迴路，接到 PLC1 的類比輸入。',
  },
  {
    id: 'm1', level: 'l0', kind: 'motor', label: 'M1', role: '輸送帶馬達（三相感應馬達 0.75 kW）',
    does: '帶動輸送帶，把瓶子送過充填站。',
    speed: '轉速跟著變頻器的輸出頻率走。',
    talk: '三相動力線，接在變頻器 VFD1 的輸出端。',
  },
];

export function deviceOf(id: string): PlantDevice | undefined {
  return DEVICES.find((d) => d.id === id);
}

export interface PlantLink {
  id: string;
  a: string;
  b: string;
  /** `wire` = a hardwired signal or power cable, not a network. */
  kind: 'ethernet' | 'serial' | 'wire';
  /** Medium, for the tooltip: 「乙太網路」、「24 V 硬接線」… */
  medium: string;
  what: string;
}

export const LINKS: readonly PlantLink[] = [
  { id: 'erp-mes', a: 'erp', b: 'mes1', kind: 'ethernet', medium: '辦公網路', what: 'ERP 把生產訂單交給 MES，MES 回報完工數量。一張訂單只交換幾次。' },
  { id: 'mes-scada', a: 'mes1', b: 'scada1', kind: 'ethernet', medium: '乙太網路（經路由器／防火牆）', what: 'MES 下工單、收產量，常見做法是 OPC UA 或 MQTT。辦公網路與控制網路之間隔著路由器／防火牆。' },
  { id: 'hist-scada', a: 'hist', b: 'scada1', kind: 'ethernet', medium: '乙太網路', what: 'Historian 向 SCADA 收集製程資料（每秒到每分鐘一筆）長期保存。' },
  { id: 'scada-plc', a: 'scada1', b: 'plc1', kind: 'ethernet', medium: '控制網路（乙太網路）', what: 'SCADA 約每 1 秒讀一次 PLC 的資料，常用 Modbus TCP 或 OPC UA。' },
  { id: 'hmi-plc', a: 'hmi1', b: 'plc1', kind: 'ethernet', medium: '控制網路（乙太網路）', what: 'HMI 直接讀寫 PLC 的資料，讓操作員在機台旁操作。' },
  { id: 'plc-rio', a: 'plc1', b: 'rio1', kind: 'ethernet', medium: '即時乙太網路', what: 'PLC 與遠端 I/O 每幾毫秒交換一次全部的輸入與輸出。' },
  { id: 'plc-vfd', a: 'plc1', b: 'vfd1', kind: 'serial', medium: 'RS-485（Modbus RTU）', what: 'PLC 是主站，向站號 3 的變頻器下達運轉命令與頻率。' },
  { id: 'w-b1', a: 'rio1', b: 'b1', kind: 'wire', medium: '24 V 硬接線', what: '一條線只傳一個 ON／OFF 訊號：有瓶子是 24 V，沒有是 0 V。' },
  { id: 'w-y1', a: 'rio1', b: 'y1', kind: 'wire', medium: '24 V 硬接線', what: '數位輸出直接替電磁閥的線圈通電。' },
  { id: 'w-lt1', a: 'plc1', b: 'lt1', kind: 'wire', medium: '4–20 mA 電流迴路', what: '電流的大小代表水位：4 mA 是 0 m，20 mA 是 2.0 m。' },
  { id: 'w-m1', a: 'vfd1', b: 'm1', kind: 'wire', medium: '三相動力線', what: '變頻器把頻率可調的三相電送給馬達。' },
];

// ---------------------------------------------------------------- map scene: find the level

export interface HuntQuestion {
  text: string;
  answer: LevelId;
  why: string;
}

/** Deliberately not in pyramid order, so that the answers cannot be clicked bottom-up. */
export const HUNT: readonly HuntQuestion[] = [
  { text: '哪一層把客戶訂單拆成各產線的工單，並統計每一班的產量與 OEE？', answer: 'l3', why: 'MES 在 L3：它管的是「這一班、這張工單」。' },
  { text: '哪一層把「瓶子到了」「水位多高」這些物理現象變成電訊號？', answer: 'l0', why: '感測器在 L0，直接接觸製程。' },
  { text: '操作員在哪一層看整條線的畫面、處理警報、下達指令？', answer: 'l2', why: 'HMI 與 SCADA 在 L2：這一層是給人用的。' },
  { text: '哪一層決定這個月要生產什麼、買多少料、算成本？', answer: 'l4', why: 'ERP 在 L4，管的是整個企業的計畫。' },
  { text: '哪一層每幾毫秒就要重新決定一次閥門與馬達該不該動？', answer: 'l1', why: 'PLC 在 L1：只有這一層夠快，反應時間也可預期。' },
];

/** The five questions, answered one after another; a wrong answer leaves the question open. */
export class Hunt {
  private i = 0;
  readonly total = HUNT.length;

  /** Number of questions answered correctly. */
  get solved(): number { return this.i; }
  get current(): HuntQuestion | null { return HUNT[this.i] ?? null; }
  get done(): boolean { return this.i >= HUNT.length; }

  answer(level: LevelId): boolean {
    const q = this.current;
    if (!q || q.answer !== level) return false;
    this.i += 1;
    return true;
  }

  reset(): void { this.i = 0; }
}

// ---------------------------------------------------------------- sorting exercises

export interface LevelCard {
  id: string;
  label: string;
  sublabel: string;
  kind?: DeviceKind;
  /** Accepted level(s); the first one is the model answer. */
  answer: LevelId | LevelId[];
  explain: string;
}

/** `sort-levels`: ten devices of a plant. */
export const DEVICE_CARDS: readonly LevelCard[] = [
  { id: 'hmi', label: 'HMI', sublabel: '機台旁的操作畫面', kind: 'hmi', answer: 'l2', explain: 'HMI 是給人看狀態、下指令的畫面，屬於 L2 監控層。' },
  { id: 'photo', label: '光電感測器', sublabel: '偵測瓶子有沒有到位', kind: 'sensor', answer: 'l0', explain: '感測器直接接觸製程，把物理量變成電訊號，屬於 L0 現場層。' },
  { id: 'erp', label: 'ERP', sublabel: '訂單、物料、成本', kind: 'app', answer: 'l4', explain: 'ERP 管的是整個企業的訂單與資源，時間尺度是日到月，屬於 L4。' },
  { id: 'vfd', label: '變頻器', sublabel: '調整馬達轉速', kind: 'drive', answer: 'l1', explain: '變頻器即時控制馬達的轉速，和 PLC 一樣屬於 L1 控制層；馬達本身才是 L0。' },
  { id: 'scada', label: 'SCADA 伺服器', sublabel: '整條線的監視、警報、趨勢', kind: 'pc', answer: 'l2', explain: 'SCADA 把整條線的資料收集起來給人監視與操作，屬於 L2 監控層。' },
  { id: 'valve', label: '電磁閥', sublabel: '通電就開、斷電就關', kind: 'valve', answer: 'l0', explain: '電磁閥是致動器，把電訊號變成動作，屬於 L0 現場層。' },
  { id: 'mes', label: 'MES', sublabel: '工單、追溯、品質、OEE', kind: 'server', answer: 'l3', explain: 'MES 管的是「這張工單、這一班」做了多少、品質如何，屬於 L3 製造營運層。' },
  { id: 'plc', label: 'PLC', sublabel: '每個掃描週期執行控制程式', kind: 'plc', answer: 'l1', explain: 'PLC 每幾毫秒就要做一次決定，屬於 L1 控制層。' },
  { id: 'hist', label: 'Historian', sublabel: '長期保存製程資料', kind: 'database', answer: ['l3', 'l2'], explain: 'Historian 保存的是長期的製程資料，一般歸在 L3（也常被畫在 L2 與 L3 之間）。' },
  { id: 'rio', label: '遠端 I/O', sublabel: '把 I/O 點拉到機台旁', kind: 'io', answer: 'l1', explain: '遠端 I/O 是 PLC 伸出去的手腳，跟著 PLC 以毫秒級交換資料，屬於 L1 控制層。' },
];

/** `match-timescales`: a reaction time together with the job on the bottling line that needs it. */
export const TIME_CARDS: readonly LevelCard[] = [
  { id: 't-1s', label: '約 1 s', sublabel: '畫面上的數字與警報更新', answer: 'l2', explain: '約 1 秒是「給人看」的速度：HMI 與 SCADA 的畫面，屬於 L2。' },
  { id: 't-month', label: '日～月', sublabel: '接單、備料、算成本', answer: 'l4', explain: '以日到月計的是企業的計畫：訂單、物料、成本，屬於 L4 的 ERP。' },
  { id: 't-10ms', label: '< 10 ms', sublabel: '瓶子到位就開充填閥', answer: 'l1', explain: '感測器與閥雖然在 L0，但「看到瓶子就開閥」這個決定是 L1 的 PLC 每個掃描週期做的。' },
  { id: 't-shift', label: '班次（8 小時）', sublabel: '結算這一班的產量與 OEE', answer: 'l3', explain: '以班次為單位結算產量、良率與 OEE，是 L3 的 MES 在做的事。' },
  { id: 't-cont', label: '連續', sublabel: '水位隨時反映在 4–20 mA 電流上', answer: 'l0', explain: '物理訊號沒有週期，一直都在線上：這是 L0 的感測器。' },
  { id: 't-min', label: '分鐘', sublabel: '派下一張工單、換配方', answer: 'l3', explain: '派工與換工單以分鐘計，是 L3 的 MES 的工作；L2 只負責把配方的設定值送進 PLC。' },
];

export function acceptedLevels(card: LevelCard): LevelId[] {
  return Array.isArray(card.answer) ? card.answer : [card.answer];
}

// ---------------------------------------------------------------- one order, down and up

/** Order sizes offered to the learner (good bottles). The largest does not fit into one shift. */
export const ORDER_SIZES: readonly number[] = [6000, 18000, 24000];

/** Scrap the MES plans for: it starts this much more than was ordered. */
export const SCRAP_ALLOWANCE = 0.02;

/**
 * The shift of the line simulator used for every order. Seed 4 is a shift in which the 6 000 and
 * the 18 000 order are finished (the latter two minutes before the shift ends) and the 24 000
 * order is not, so each choice tells a different story.
 */
const LINE_SEED = 4;

const ORDER_BASE = { orderId: 'PO-1001', material: '瓶裝水 600 mL', dueDate: '2027-01-08' };
const FLOW_BASE = { line: 'Line 1', recipe: 'WATER-600', recipeNumber: 12, setpoints: { fillVolumeMl: 600, speedBpm: 60 }, expectedScrapRate: SCRAP_ALLOWANCE };

export interface OrderRun {
  order: ProductionOrder;
  flow: OrderFlow;
  /** Shift time at which the PLC counter reached the target, or the shift length. */
  stoppedAtS: number;
  /** False when the shift ended before the target count was reached. */
  reachedTarget: boolean;
}

/**
 * Run one order: the MES adds the scrap allowance, the PLC counts bottles until the target is
 * reached (or the shift is over), and what the line really did goes back up as the report.
 */
export function runOrder(quantity: number): OrderRun {
  const order: ProductionOrder = { ...ORDER_BASE, quantity };
  const line = new ProductionLine({ seed: LINE_SEED, changeovers: [] });
  // The target count comes from the order flow itself, so the rounding rule lives in one place.
  const target = simulateOrderFlow(order, { ...FLOW_BASE, actual: line.oeeInput() }).workOrder.targetQuantity;
  line.runToEnd();
  const reachedTarget = line.counters.totalCount >= target;
  let stoppedAtS = line.config.shiftLengthS;
  if (reachedTarget) {
    // The counter only grows with time: bisect for the moment it reaches the target. Bottles are
    // about a second apart, so 10 ms is fine enough to stop on exactly the target count.
    let lo = 0;
    while (stoppedAtS - lo > 0.01) {
      const mid = (lo + stoppedAtS) / 2;
      line.seek(mid);
      if (line.counters.totalCount >= target) stoppedAtS = mid; else lo = mid;
    }
    line.seek(stoppedAtS);
  }
  return { order, flow: simulateOrderFlow(order, { ...FLOW_BASE, actual: line.oeeInput() }), stoppedAtS, reachedTarget };
}

/** System of the order flow → level of the pyramid. */
export function levelOfMessageEnd(level: number): LevelId {
  return `l${Math.max(0, Math.min(4, level))}` as LevelId;
}

export interface RouteLeg {
  link: string;
  /** Node the frame starts from. */
  from: string;
}

/**
 * Where each of the nine messages travels in the plant diagram: stages are played one after
 * another, the legs of one stage together. Message 2 is the scheduling inside the MES.
 */
export const ROUTES: Readonly<Record<number, RouteLeg[][]>> = {
  1: [[{ link: 'erp-mes', from: 'erp' }]],
  2: [],
  3: [[{ link: 'mes-scada', from: 'mes1' }]],
  4: [[{ link: 'scada-plc', from: 'scada1' }]],
  5: [[{ link: 'plc-rio', from: 'plc1' }, { link: 'plc-vfd', from: 'plc1' }], [{ link: 'w-y1', from: 'rio1' }, { link: 'w-m1', from: 'vfd1' }]],
  6: [[{ link: 'w-b1', from: 'b1' }, { link: 'w-lt1', from: 'lt1' }], [{ link: 'plc-rio', from: 'rio1' }]],
  7: [[{ link: 'scada-plc', from: 'plc1' }]],
  8: [[{ link: 'mes-scada', from: 'scada1' }]],
  9: [[{ link: 'erp-mes', from: 'mes1' }]],
};

/** The round trip of one order, message by message, and which levels the learner has looked into. */
export class OrderTrace {
  private count = 0;
  private readonly seen = new Set<LevelId>();

  constructor(readonly run: OrderRun) {}

  get messages(): readonly OrderFlowMessage[] { return this.run.flow.messages; }
  /** Messages delivered so far. */
  get delivered(): number { return this.count; }
  /** The production report is back at the ERP. */
  get done(): boolean { return this.count >= this.messages.length; }

  /** Deliver the next message; `null` once the round trip is over. */
  deliverNext(): OrderFlowMessage | null {
    if (this.done) return null;
    this.count += 1;
    return this.messages[this.count - 1];
  }

  /** Delivered messages that were sent or received by a level. */
  at(level: LevelId): OrderFlowMessage[] {
    const n = levelOf(level).n;
    return this.messages.slice(0, this.count).filter((m) => m.fromLevel === n || m.toLevel === n);
  }

  /**
   * The learner opened the messages of a level. It only counts after the round trip, when the
   * level shows both what came down and what went back up.
   */
  open(level: LevelId): boolean {
    if (!this.done) return false;
    this.seen.add(level);
    return true;
  }

  isOpened(level: LevelId): boolean { return this.seen.has(level); }
  get unopened(): LevelId[] { return LEVEL_IDS.filter((id) => !this.seen.has(id)); }
  /** Goal of the task: a complete round trip, and every level looked into afterwards. */
  get traced(): boolean { return this.done && this.unopened.length === 0; }
}

// ---------------------------------------------------------------- wording of the messages (zh-TW)

const CIRCLED = '①②③④⑤⑥⑦⑧⑨';
const NAMES = ['生產訂單', '排程：訂單變工單', '工作指令（Job order）', '配方下載', '控制輸出', '感測器輸入', '製程資料', '生產資料', '完工回報'];
/** How the message typically travels. Examples, not requirements of ISA-95. */
const VIA = [
  'Web 服務或訊息佇列（IT 的通訊）', 'MES 內部', 'OPC UA（寫入或呼叫 Method）', 'PLC 通訊協定（例如 Modbus TCP、OPC UA）',
  'I/O 接線與現場匯流排', 'I/O 接線與現場匯流排', 'OPC UA 訂閱或輪詢', 'OPC UA 或 MQTT', 'Web 服務或訊息佇列',
];
/** How often it is sent (typical). */
const RATE = ['每張訂單一次', '每張訂單一次', '每張工單一次', '每次換工單一次', '每個掃描週期（每秒數十到上百次）', '每個掃描週期（每秒數十到上百次）', '約每秒一次', '每分鐘，或有事件時', '每張工單一次'];

/** `12245` → `12,245`. */
export function thousands(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** `15126` s → `4 小時 12 分`. */
export function hoursMinutes(seconds: number): string {
  const min = Math.round(seconds / 60);
  return `${Math.floor(min / 60)} 小時 ${min % 60} 分`;
}

export interface MessageText {
  /** `① 生產訂單` */
  title: string;
  /** `ERP → MES` */
  path: string;
  via: string;
  rate: string;
  /** The content in the words of the receiving level. */
  body: string;
}

const SYSTEM_ZH: Record<string, string> = { ERP: 'ERP', MES: 'MES', SCADA: 'SCADA', PLC: 'PLC', Machine: '機台' };

export function messageText(m: OrderFlowMessage, run: OrderRun): MessageText {
  const { order, flow } = run;
  const { workOrder: wo, job, report: r } = flow;
  const i = m.step - 1;
  const bodies = [
    `${order.orderId}：${order.material} × ${thousands(order.quantity)} 支，交期 ${order.dueDate}`,
    `${wo.workOrderId}：${wo.line}、配方 ${wo.recipe}、投產 ${thousands(wo.targetQuantity)} 支（多排 ${Math.round(SCRAP_ALLOWANCE * 100)} % 留給不良品）`,
    `配方編號 ${job.recipeNumber}、目標 ${thousands(job.targetCount)} 支`,
    `充填量 ${job.setpoints.fillVolumeMl} mL、速度 ${job.setpoints.speedBpm} 支/分、目標計數 ${thousands(job.targetCount)}`,
    '充填閥 Y1 的開與關、給變頻器 VFD1 的運轉與頻率命令',
    'B1 每看到一支瓶子就送出一個 24 V 脈波；LT1 持續送出代表水位的電流',
    `計數 ${thousands(r.producedQuantity)} 支、運轉狀態、警報`,
    `${hoursMinutes(run.stoppedAtS)}內做了 ${thousands(r.producedQuantity)} 支，良品 ${thousands(r.goodQuantity)} 支，停機 ${Math.round(r.downTimeS / 60)} 分鐘`,
    `${order.orderId}：良品 ${thousands(r.goodQuantity)} 支、報廢 ${thousands(r.scrapQuantity)} 支、OEE ${(r.oee * 100).toFixed(1)} %，${r.completed ? '如期完工' : `還缺 ${thousands(r.shortfall)} 支`}`,
  ];
  return {
    title: `${CIRCLED[i]} ${NAMES[i]}`,
    path: m.direction === 'internal' ? `${SYSTEM_ZH[m.from]} 內部` : `${SYSTEM_ZH[m.from]} → ${SYSTEM_ZH[m.to]}`,
    via: VIA[i],
    rate: RATE[i],
    body: bodies[i],
  };
}

/** Text on the frame that travels along the cables for message `step`. */
export function frameLabel(step: number): string {
  return ['訂單', '排程', '工單', '配方', '輸出', '輸入', '計數', '產量', '報工'][step - 1] ?? '';
}

// ---------------------------------------------------------------- beyond the pyramid: where may the decision live?

export type DeciderId = 'plc' | 'scada' | 'cloud';

export interface Decider {
  id: DeciderId;
  name: string;
  /** Delay between "bottle seen" and "valve told to open", an assumed typical value. */
  delayMs: number;
  why: string;
  /** Links of the small diagram from the PLC to the decider; the answer comes back the same way. */
  up: RouteLeg[];
}

export const DECIDERS: readonly Decider[] = [
  { id: 'plc', name: 'PLC1（L1）', delayMs: 10, why: '一個掃描週期', up: [] },
  { id: 'scada', name: 'SCADA1（L2）', delayMs: 1000, why: '每 1 秒輪詢，最壞等一輪', up: [{ link: 'plc-scada', from: 'plc1' }] },
  { id: 'cloud', name: '雲端', delayMs: 200, why: '網際網路來回，時快時慢', up: [{ link: 'plc-edge', from: 'plc1' }, { link: 'edge-cloud', from: 'edge1' }] },
];

/** Position error the filling nozzle tolerates in this thought experiment. */
export const TOLERANCE_MM = 10;

/** Distance a bottle travels on the conveyor during a delay. */
export function travelMm(speedMps: number, delayMs: number): number {
  return speedMps * delayMs;
}

export function hitsBottle(speedMps: number, delayMs: number): boolean {
  return travelMm(speedMps, delayMs) <= TOLERANCE_MM + 1e-9;
}
