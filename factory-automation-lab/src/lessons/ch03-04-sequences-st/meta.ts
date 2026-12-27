import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch03-04-sequences-st',
  chapter: 3,
  order: 4,
  title: '順序控制：狀態機與 Structured Text',
  refs: 'IEC 61131-3（ST、SFC）、ISA-88',
  summary: '把批次混合槽寫成「步驟＋轉移條件」的狀態機，讀懂並修改 Structured Text 的 CASE 程式，再加上停止處理，讓流程在任何一步都能回到安全狀態。',
  estMinutes: 20,
  tags: ['順序控制', 'ST', 'SFC'],
  kind: 'hands-on',
};
