import type { DeviceKind } from '@/ui';
import { commonMethods } from './logic';

export type MethodId = 'wire' | 'ma' | 'rtu' | 'rt' | 'mtcp' | 'opcua' | 'mqtt';
export type ConnectorId = 'terminal' | 'rj45' | 'm12' | 'db9' | 'fiber';

export interface Method { id: MethodId; title: string; short: string; desc: string; why: string }

export const METHODS: Method[] = [
  { id: 'wire', title: '24 V 硬接線', short: '24 V 硬接線', desc: '一條線一個 ON／OFF', why: '一條線就是一個 ON／OFF，最簡單、最快，也最好查。' },
  { id: 'ma', title: '4–20 mA', short: '4–20 mA', desc: '一對線一個連續量', why: '只要供電電壓足夠，電流就不受線路電阻影響，適合拉長線；讀到 0 mA 還能判斷出斷線。' },
  { id: 'rtu', title: 'RS-485 Modbus RTU', short: 'RS-485 RTU', desc: '一對線串多台，輪流問答', why: '一對雙絞線就能串起多台儀表，依站號輪流詢問。用電量不需要毫秒更新，剛剛好。' },
  { id: 'rt', title: '即時乙太網路', short: '即時乙太網路', desc: '固定週期交換 I/O', why: '每個週期都準時交換整組 I/O，逾時就能發現斷線並讓輸出進入預設狀態。' },
  { id: 'mtcp', title: 'Modbus TCP', short: 'Modbus TCP', desc: '乙太網路上讀寫暫存器', why: '透過 TCP 讀寫暫存器，簡單、支援度高；要自己對照位址表。' },
  { id: 'opcua', title: 'OPC UA', short: 'OPC UA', desc: '有名稱、型別與安全', why: '資料有名稱、型別與單位，內建加密與認證，適合控制層往上層交換。' },
  { id: 'mqtt', title: 'MQTT', short: 'MQTT', desc: '經 broker 發布／訂閱', why: '由現場主動往外連到 broker，可以只送有變化的資料，適合頻寬有限、會斷線的廣域網路。' },
];
export const methodById = (id: MethodId): Method => METHODS.find((m) => m.id === id)!;

export interface PlantNode {
  id: string;
  kind: DeviceKind;
  label: string;
  role: string;
  x: number;
  y: number;
  side: 'left' | 'right' | 'bottom';
  /** What the learner reads on the data sheet: physical interface, without naming the method. */
  iface: string;
  /** What the device can really do; the link check compares both ends. */
  methods: MethodId[];
  connectors: ConnectorId[];
}

export const NODES: PlantNode[] = [
  { id: 'scada1', kind: 'server', label: 'SCADA1', role: '監控伺服器', x: 140, y: 40, side: 'left', iface: 'RJ45 網路孔；軟體能當用戶端，向控制器讀取標籤或暫存器', methods: ['mtcp', 'opcua'], connectors: ['rj45'] },
  { id: 'edge1', kind: 'pc', label: '邊緣閘道', role: '收集並上傳', x: 268, y: 40, side: 'bottom', iface: 'RJ45 網路孔；能把變化的資料主動發布出去', methods: ['mqtt'], connectors: ['rj45'] },
  { id: 'cloud', kind: 'cloud', label: '雲端平台', role: '儀表板與分析', x: 390, y: 40, side: 'bottom', iface: '網際網路上的 broker，等設備主動連進來', methods: ['mqtt'], connectors: [] },
  { id: 'plc1', kind: 'plc', label: 'PLC1', role: '產線控制器', x: 140, y: 172, side: 'left', iface: '數位輸入端子、類比輸入端子（電流）、RJ45 網路孔；沒有 RS-485', methods: ['wire', 'ma', 'rt', 'mtcp', 'opcua'], connectors: ['terminal', 'rj45'] },
  { id: 'rio1', kind: 'io', label: 'RIO1', role: '遠端 I/O 站', x: 268, y: 172, side: 'bottom', iface: '兩個 RJ45 網路孔；以固定週期與控制器交換整組 I/O', methods: ['rt'], connectors: ['rj45', 'terminal'] },
  { id: 'gw1', kind: 'gateway', label: 'GW1', role: 'Modbus 閘道器', x: 364, y: 172, side: 'right', iface: '一側 RJ45、一側 A／B 差動串列端子（主站）', methods: ['rtu', 'mtcp'], connectors: ['rj45', 'terminal'] },
  { id: 's1', kind: 'controller', label: 'S1', role: '啟動按鈕', x: 80, y: 284, side: 'bottom', iface: '一組乾接點：按下導通、放開斷開', methods: ['wire'], connectors: ['terminal'] },
  { id: 'lt1', kind: 'tank', label: 'LT1', role: '液位傳送器', x: 205, y: 284, side: 'bottom', iface: '二線式電流輸出，對應 0–2.0 m', methods: ['ma'], connectors: ['m12'] },
  { id: 'pm1', kind: 'meter', label: 'PM1', role: '電表', x: 364, y: 284, side: 'bottom', iface: 'A／B 差動串列端子，站號 2', methods: ['rtu'], connectors: ['terminal'] },
];
export const nodeById = (id: string): PlantNode => NODES.find((n) => n.id === id)!;

export interface PlantLink {
  id: string;
  no: string;
  a: string;
  b: string;
  need: string;
  model: MethodId;
  /** Extra remark for a tempting wrong choice; the general reason comes from `diagnose`. */
  traps: Partial<Record<MethodId, string>>;
}

export const LINKS: PlantLink[] = [
  { id: 'l-s1', no: '①', a: 's1', b: 'plc1', need: '一個 ON／OFF 訊號，按下就要立刻知道', model: 'wire', traps: { ma: '按鈕只有開與關，沒有連續量可以送。', rt: '一顆按鈕沒有網路介面，為一個點加網路也不划算。' } },
  { id: 'l-lt1', no: '②', a: 'lt1', b: 'plc1', need: '一個連續變化的液位值，線有幾十公尺', model: 'ma', traps: { wire: 'ON／OFF 只能說「有水、沒水」，說不出液位是 1.2 m。' } },
  { id: 'l-pm1', no: '③', a: 'pm1', b: 'gw1', need: '每秒讀幾個電力數值，之後還要串更多電表', model: 'rtu', traps: { mtcp: 'GW1 會 Modbus TCP，但那是朝 SCADA1 的一側；PM1 沒有網路孔。' } },
  { id: 'l-rio1', no: '④', a: 'plc1', b: 'rio1', need: '每幾毫秒準時交換一整組 I/O', model: 'rt', traps: { mtcp: '有些遠端 I/O 也能用 Modbus TCP，但它是一問一答，不保證準時；這裡每幾毫秒就要更新一次。', mqtt: '經過 broker 轉一手，時間不固定，不能拿來做控制。', opcua: '一般的 OPC UA 用戶端／伺服器連線適合往上層送資料，不適合毫秒級的 I/O 交換。' } },
  { id: 'l-scada', no: '⑤', a: 'scada1', b: 'plc1', need: '每秒讀取產量與狀態，偶爾寫入設定', model: 'opcua', traps: { rt: '監控畫面一秒更新一次就夠，不需要占用即時控制的通訊週期。', mqtt: '這裡的 PLC1 沒有 MQTT 功能；SCADA 也常需要直接讀寫指定的標籤。' } },
  { id: 'l-cloud', no: '⑥', a: 'edge1', b: 'cloud', need: '穿過網際網路上傳資料，斷線後要能接續', model: 'mqtt', traps: { mtcp: 'Modbus TCP 沒有加密與認證，不該直接暴露在網際網路上。', rt: '即時乙太網路是給廠內區域網路用的，出不了網際網路。', opcua: 'OPC UA 也能上雲，但這個平台只提供 broker 讓設備發布資料。' } },
];

export type Choices = Record<string, MethodId | null>;

const LACK: Record<MethodId, string> = {
  wire: '接收或送出單一 ON／OFF 的接點或數位輸入',
  ma: '電流訊號的類比接口',
  rtu: ' RS-485 端子',
  rt: '即時乙太網路功能',
  mtcp: ' Modbus TCP 功能',
  opcua: ' OPC UA 功能',
  mqtt: ' MQTT 功能',
};

/** Does this method work on this link? It needs support at both ends. */
export function diagnose(link: PlantLink, method: MethodId): { ok: boolean; why: string } {
  const a = nodeById(link.a);
  const b = nodeById(link.b);
  if (commonMethods(a.methods, b.methods).includes(method)) return { ok: true, why: methodById(method).why };
  const lacking = [a, b].filter((n) => !n.methods.includes(method)).map((n) => n.label);
  return { ok: false, why: link.traps[method] ?? `${lacking.join(' 與 ')} 沒有${LACK[method]}，這條線接不起來。` };
}

export interface Connector { id: ConnectorId; name: string; use: string; note: string }

export const CONNECTORS: Connector[] = [
  { id: 'terminal', name: '端子台', use: '24 V 訊號、4–20 mA、RS-485', note: '一條芯線一個端子，螺絲或彈簧夾緊。盤內最常見，也最方便用電表量。' },
  { id: 'rj45', name: 'RJ45', use: '乙太網路', note: '和辦公室的網路孔相同，適合盤內與機房。銅線單段最長 100 m。' },
  { id: 'm12', name: 'M12', use: '感測器、乙太網路', note: '圓形螺鎖接頭，防水、耐震，不會被震鬆。針位編碼不同就插不進去：A 碼多用於感測器，D 碼與 X 碼用於乙太網路。' },
  { id: 'db9', name: 'DB9', use: 'RS-232、RS-485', note: '九針 D 型接頭，常見於老設備、儀器與條碼機。RS-485 用哪幾針因廠而異，接線前一定要查手冊。' },
  { id: 'fiber', name: '光纖', use: '長距離乙太網路', note: '用光傳訊，不受電磁干擾，兩端也沒有電氣連接。適合超過 100 m 或跨廠房的線路。' },
];
