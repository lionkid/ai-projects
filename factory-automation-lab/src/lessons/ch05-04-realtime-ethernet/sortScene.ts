import type { LessonContext } from '@/types';
import { cardSorter, note, simTitle, type Scene } from '@/ui';

/** Steps 6–7: recap exercise (no task): which feature belongs to which protocol? */
export function sortScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, '這是哪一種協定的特徵？', '回顧練習');
  cardSorter(host, {
    layout: 'rows',
    trayLabel: '特徵卡片',
    cards: [
      { id: 'pass', label: '一個訊框穿過所有從站', sublabel: '邊走邊讀寫' },
      { id: 'name', label: '靠設備名稱識別', sublabel: 'IP 由控制器指派' },
      { id: 'rpi', label: '用 RPI 設定週期', sublabel: '描述檔是 EDS' },
      { id: 'chip', label: '主站用標準網卡', sublabel: '從站要專用晶片' },
      { id: 'udp', label: 'UDP 2222 送 I/O', sublabel: 'TCP 44818 做設定' },
      { id: 'gsd', label: 'EtherType 0x8892', sublabel: '描述檔是 GSDML' },
    ],
    buckets: [
      { id: 'pn', label: 'PROFINET', sublabel: '即時資料不經過 IP' },
      { id: 'eip', label: 'EtherNet/IP', sublabel: 'CIP 放在標準 TCP／UDP 上' },
      { id: 'ecat', label: 'EtherCAT', sublabel: '從站串在一起' },
    ],
    answer: { pass: 'ecat', name: 'pn', rpi: 'eip', chip: 'ecat', udp: 'eip', gsd: 'pn' },
    explain: {
      pass: '其他兩種是控制器與每台設備各自交換訊框；一個訊框穿過所有從站的是 EtherCAT。',
      name: '控制器先用名稱找到設備，再指派 IP，這是 PROFINET 的做法。',
      rpi: 'RPI（要求封包間隔）是 EtherNet/IP 的用語，相當於 PROFINET 的更新時間。',
      chip: '從站要在訊框通過時就讀寫，必須靠專用晶片，這是 EtherCAT。',
      udp: '用標準 UDP／TCP 承載 CIP 的是 EtherNet/IP。',
      gsd: '0x8892 是 PROFINET 即時資料的 EtherType；EtherCAT 是 0x88A4。',
    },
  });
  note(host, '點一張卡片，再點它該去的那一列。這個練習不計入任務。');
  return { destroy() { /* nothing running */ } };
}
