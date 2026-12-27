import type { LessonContext } from '@/types';
import { cardSorter, note, simTitle, taskChecker, type Scene } from '@/ui';
import { LEVELS, TIME_CARDS } from './logic';

/** Step 8: reaction times, to be matched with the level that works at that pace. */
export function timeScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '這件事多快要反應？由哪一層做？', '時間尺度');
  const sorter = cardSorter(host, {
    layout: 'columns',
    trayLabel: '反應時間',
    cards: TIME_CARDS.map((c) => ({ id: c.id, label: c.label, sublabel: c.sublabel })),
    // The time scale of the level is the answer here, so the headings only give the name.
    buckets: LEVELS.map((l) => ({ id: l.id, label: l.name, sublabel: l.who.replace(/（.*?）/g, '') })),
    answer: Object.fromEntries(TIME_CARDS.map((c) => [c.id, c.answer])),
    explain: Object.fromEntries(TIME_CARDS.map((c) => [c.id, c.explain])),
    onChange: () => check(),
  });
  const check = taskChecker(ctx, { 'match-timescales': () => sorter.solved });
  note(host, '注意分辨「提供訊號」與「依訊號做決定」：兩者不在同一層。有一層會收到兩張卡片。');

  return {
    destroy() { /* nothing running */ },
    solve(taskId) {
      if (taskId !== 'match-timescales') return;
      sorter.reset();
      sorter.solve();
    },
  };
}
