import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch03-03-timers-counters',
  chapter: 3,
  order: 3,
  title: '計時器、計數器與邊緣偵測',
  refs: 'IEC 61131-3（標準功能塊）',
  summary: '用 TON、TOF、TP 做延遲與脈波，用 CTU 數箱子，並用邊緣偵測讓「按一下」只算一次；最後把計數和計時組合起來，讓推桿每第三箱剔除一次。',
  estMinutes: 20,
  tags: ['TON', 'CTU', '邊緣'],
  kind: 'hands-on',
};
