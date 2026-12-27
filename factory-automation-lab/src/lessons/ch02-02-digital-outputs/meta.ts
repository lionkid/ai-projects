import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch02-02-digital-outputs',
  chapter: 2,
  order: 2,
  title: '數位輸出：驅動燈號、繼電器與接觸器',
  refs: 'IEC 61131-2（數位輸出）、IEC 60947-4-1（接觸器）',
  summary: '用 PLC 的電晶體輸出點亮指示燈、推動繼電器與接觸器，弄懂過載、突波抑制，以及為什麼要把輔助接點接回來當回授。',
  estMinutes: 20,
  tags: ['DO', '繼電器', '接觸器'],
  kind: 'hands-on',
};
