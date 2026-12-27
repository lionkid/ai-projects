import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch03-01-plc-scan-cycle',
  chapter: 3,
  order: 1,
  title: 'PLC 掃描週期：讀入、運算、寫出',
  refs: 'IEC 61131-1、IEC 61131-3',
  summary: '看懂 PLC 每一輪掃描做的三件事，量出輸入到輸出的反應延遲，並解釋短脈波為什麼會漏接、雙重線圈為什麼只有最後一階算數。',
  estMinutes: 15,
  tags: ['PLC', '掃描週期'],
  kind: 'concept',
};
