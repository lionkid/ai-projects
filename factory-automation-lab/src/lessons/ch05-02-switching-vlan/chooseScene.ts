import type { LessonContext } from '@/types';
import { cardSorter, note, simTitle, taskChecker, type Scene } from '@/ui';

/** Steps 6–7: which requirement needs a managed switch? */
export function chooseScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '選哪一種交換器？', '選型');
  const sorter = cardSorter(host, {
    layout: 'columns',
    trayLabel: '現場的需求',
    cards: [
      { id: 'bench', label: '測試桌', sublabel: '筆電接一台 PLC，改完設定就拆' },
      { id: 'camera', label: '攝影機共用交換器', sublabel: '不能讓影像流量碰到 PLC' },
      { id: 'panel', label: '單機小盤', sublabel: 'PLC、HMI、遠端 I/O 各一台，獨立運作' },
      { id: 'capture', label: '間歇性通訊錯誤', sublabel: '要抓 SCADA 與 PLC 的封包' },
      { id: 'ring', label: '環狀網路', sublabel: '斷一條線還要能通' },
      { id: 'monitor', label: '遠端監看每個埠', sublabel: '哪個埠斷線、錯誤變多要知道' },
    ],
    buckets: [
      { id: 'unmanaged', label: '非管理型就夠', sublabel: '插上就用，沒有設定' },
      { id: 'managed', label: '需要管理型', sublabel: '可設定、可監控' },
    ],
    answer: { bench: 'unmanaged', panel: 'unmanaged', camera: 'managed', capture: 'managed', ring: 'managed', monitor: 'managed' },
    explain: {
      bench: '只有兩台設備互連，沒有要隔離、也沒有要監控，插上就用最省事。',
      panel: '設備少、只有一種流量、不和別的網路相連，非管理型就能勝任。',
      camera: '同一台交換器要隔開兩種流量，必須用 VLAN。',
      capture: '交換器不會把別人的單點流量送給你，需要埠鏡像。',
      ring: '環就是迴圈，沒有備援協定會造成廣播風暴。「網路拓撲與備援」那一課會實際看到。',
      monitor: '要讀出每個埠的狀態與計數器，得靠 SNMP 之類的管理功能。',
    },
    onChange: () => check(),
  });
  const check = taskChecker(ctx, { 'pick-switch': () => sorter.solved });
  note(host, '點一張卡片，再點它該去的區域。放錯會說明原因。');
  return {
    destroy() { /* nothing running */ },
    solve(taskId) {
      if (taskId !== 'pick-switch') return;
      sorter.reset();
      sorter.solve();
    },
  };
}
