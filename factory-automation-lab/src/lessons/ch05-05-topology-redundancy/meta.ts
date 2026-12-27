import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch05-05-topology-redundancy',
  chapter: 5,
  order: 5,
  title: '網路拓撲與備援：環狀網路不當機',
  refs: 'IEEE 802.1D-2004（RSTP，現併入 802.1Q）、IEC 62439-2（MRP）、IEC 62439-3（PRP／HSR）',
  summary: '比較星狀、線狀與環狀拓撲，親手造成並解除廣播風暴，再依 I/O 的看門狗時間選出斷線時不會停機的備援技術。',
  estMinutes: 20,
  tags: ['拓撲', '環網', 'RSTP', '備援'],
  kind: 'hands-on',
};
