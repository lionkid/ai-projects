import type { ChapterInfo } from '@/types';

/**
 * Chapter list. The order follows the automation pyramid from the bottom up:
 * field devices → control → communication → supervision → integration.
 */
export const CHAPTERS: ChapterInfo[] = [
  { number: 0, title: '開始之前', titleEn: 'Getting Started', blurb: '認識這個實驗室的操作方式：分步導讀、動手做任務與模擬工具。' },
  { number: 1, title: '整體概念', titleEn: 'The Big Picture', blurb: '自動化金字塔、訊號從感測器到雲端的旅程，以及每一種設備在系統裡扮演的角色。', level: 'L0–L4' },
  { number: 2, title: '現場層：感測器、致動器與接線', titleEn: 'Field Devices & Wiring', blurb: '24 VDC 控制電路、PNP／NPN、數位與類比 I/O 接線、控制盤的電源與接地。', level: 'L0' },
  { number: 3, title: '控制層：PLC 與控制程式', titleEn: 'PLC & Control', blurb: '掃描週期、階梯圖、計時計數、順序控制、變頻器與 PID 迴路。', level: 'L1' },
  { number: 4, title: '串列通訊與 Modbus', titleEn: 'Serial Communication & Modbus', blurb: 'UART 位元、RS-485 匯流排安裝、Modbus RTU 輪詢、資料解讀與故障排除。', level: 'L0–L1' },
  { number: 5, title: '工業乙太網路', titleEn: 'Industrial Ethernet', blurb: 'IP 位址、交換器與 VLAN、Modbus TCP 與閘道器、即時乙太網路、拓撲與備援。', level: 'L1–L2' },
  { number: 6, title: '監控與資訊整合', titleEn: 'Supervision & Information', blurb: 'HMI／SCADA、OPC UA、MQTT 與 IIoT、MES 與 OEE。', level: 'L2–L4' },
  { number: 7, title: '安全、資安與系統整合', titleEn: 'Safety, Security & Integration', blurb: '機械安全回路、OT 資安的區域與管道、整站建置與故障排除。', level: '全階層' },
];

export function chapterInfo(n: number): ChapterInfo {
  return CHAPTERS.find((c) => c.number === n) ?? { number: n, title: `第 ${n} 章`, titleEn: `Chapter ${n}`, blurb: '' };
}

/** Suggested routes through the course for learners with different goals. */
export interface LearningPath { id: string; title: string; blurb: string; lessons: string[] }

export const PATHS: LearningPath[] = [
  {
    id: 'overview',
    title: '全貌速覽',
    blurb: '想先看懂一座自動化工廠由哪些層級與設備組成，再決定往哪裡深入。',
    lessons: ['ch00-01-how-to-use', 'ch01-01-automation-pyramid', 'ch01-02-signal-journey', 'ch01-03-device-roles', 'ch03-01-plc-scan-cycle', 'ch05-01-ethernet-ip-basics', 'ch06-01-hmi-scada', 'ch06-04-mes-oee'],
  },
  {
    id: 'controls',
    title: '控制工程路徑',
    blurb: '從接線、PLC 程式一路做到變頻器與 PID，目標是能讓一台機器動起來。',
    lessons: ['ch02-01-digital-inputs', 'ch02-02-digital-outputs', 'ch02-03-analog-signals', 'ch02-04-control-cabinet', 'ch03-01-plc-scan-cycle', 'ch03-02-ladder-basics', 'ch03-03-timers-counters', 'ch03-04-sequences-st', 'ch03-05-motor-vfd', 'ch03-06-pid-control', 'ch07-01-machine-safety'],
  },
  {
    id: 'comms',
    title: '通訊與網路路徑',
    blurb: '把設備接起來並且通得了：串列、Modbus、乙太網路、閘道器、備援到 OPC UA 與 MQTT。',
    lessons: ['ch04-01-serial-uart', 'ch04-02-rs485-installation', 'ch04-03-modbus-rtu', 'ch04-04-modbus-data', 'ch04-05-modbus-troubleshooting', 'ch05-01-ethernet-ip-basics', 'ch05-02-switching-vlan', 'ch05-03-modbus-tcp-gateways', 'ch05-04-realtime-ethernet', 'ch05-05-topology-redundancy', 'ch06-02-opc-ua', 'ch06-03-mqtt-iiot', 'ch07-02-ot-security'],
  },
];
