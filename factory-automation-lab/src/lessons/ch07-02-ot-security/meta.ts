import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch07-02-ot-security',
  chapter: 7,
  order: 2,
  title: 'OT 資安：區域、管道與縱深防禦',
  refs: 'IEC 62443、NIST SP 800-82',
  summary: '把扁平的工廠網路分成區域，用防火牆允許清單只開放必要的通訊，並做好遠端維護與設備加固。',
  estMinutes: 20,
  tags: ['OT 資安', '防火牆', 'IEC 62443'],
  kind: 'hands-on',
};
