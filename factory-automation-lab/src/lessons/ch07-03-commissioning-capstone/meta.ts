import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch07-03-commissioning-capstone',
  chapter: 7,
  order: 3,
  title: '整合實作：讓一座分揀站上線',
  refs: 'IEC 62381（FAT／SAT）',
  summary: '依照真實試車的順序，把一座檢查分揀站從接線、I/O 點檢、程式、變頻器通訊、網路與 SCADA 一路做到 MQTT 上報，最後完成現場驗收。',
  estMinutes: 35,
  tags: ['整合', '試車', '綜合'],
  kind: 'hands-on',
};
