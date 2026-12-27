import type { LessonContext } from '@/types';
import { cardSorter, note, simTitle, taskChecker, type Scene } from '@/ui';

/** Steps 4–5: a first classification exercise on the automation pyramid. */
export function sortScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '分類練習：誰在哪一層？', '自動化金字塔');
  const sorter = cardSorter(host, {
    layout: 'rows',
    trayLabel: '設備卡片',
    cards: [
      { id: 'sensor', label: '光電感測器', sublabel: '偵測瓶子有沒有到位', kind: 'sensor' },
      { id: 'plc', label: 'PLC', sublabel: '決定閥門何時開', kind: 'plc' },
      { id: 'hmi', label: 'HMI', sublabel: '機台旁的操作畫面', kind: 'hmi' },
      { id: 'mes', label: 'MES', sublabel: '管理工單與產量', kind: 'server' },
    ],
    buckets: [
      { id: 'l3', label: 'L3 製造營運', sublabel: '分鐘～班次：排程、派工、追溯' },
      { id: 'l2', label: 'L2 監控', sublabel: '約 1 秒：畫面、警報、操作' },
      { id: 'l1', label: 'L1 控制', sublabel: '毫秒：邏輯與順序控制' },
      { id: 'l0', label: 'L0 現場', sublabel: '即時：量測與動作' },
    ],
    answer: { sensor: 'l0', plc: 'l1', hmi: 'l2', mes: 'l3' },
    explain: {
      sensor: '感測器直接接觸製程，把物理量變成電訊號，屬於最底層的現場層。',
      plc: 'PLC 每幾毫秒就要做一次決定，屬於控制層。',
      hmi: 'HMI 是給人看狀態、下指令的畫面，屬於監控層。',
      mes: 'MES 管的是整條產線一個班次要做什麼、做了多少，屬於製造營運層。',
    },
    onChange: () => check(),
  });
  const check = taskChecker(ctx, { 'sort-first': () => sorter.solved });
  note(host, '放錯了沒關係：卡片會標示 ✕ 並說明原因，點它可以重新放。');

  return {
    destroy() { /* nothing running */ },
    solve(taskId) {
      if (taskId !== 'sort-first') return;
      sorter.reset();
      sorter.solve();
    },
  };
}
