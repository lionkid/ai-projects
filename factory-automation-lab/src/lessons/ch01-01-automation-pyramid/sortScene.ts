import type { LessonContext } from '@/types';
import { cardSorter, note, simTitle, taskChecker, type Scene } from '@/ui';
import { DEVICE_CARDS, LEVELS } from './logic';

/** Step 5: ten devices of a plant, to be placed on the five levels. */
export function sortScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '這十樣東西各在哪一層？', 'L0–L4');
  const sorter = cardSorter(host, {
    layout: 'rows',
    trayLabel: '設備與系統',
    cards: DEVICE_CARDS.map((c) => ({ id: c.id, label: c.label, sublabel: c.sublabel, kind: c.kind })),
    buckets: LEVELS.map((l) => ({ id: l.id, label: l.name, sublabel: `${l.time}：${l.brief}` })),
    answer: Object.fromEntries(DEVICE_CARDS.map((c) => [c.id, c.answer])),
    explain: Object.fromEntries(DEVICE_CARDS.map((c) => [c.id, c.explain])),
    onChange: () => check(),
  });
  const check = taskChecker(ctx, { 'sort-levels': () => sorter.solved });
  note(host, '判斷的訣竅：它多快要反應？它面對的是機器、是人，還是整張訂單？放錯會說明原因，點卡片可以重新放。');

  return {
    destroy() { /* nothing running */ },
    solve(taskId) {
      if (taskId !== 'sort-levels') return;
      sorter.reset();
      sorter.solve();
    },
  };
}
