import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch02-01-digital-inputs',
  chapter: 2,
  order: 1,
  title: '數位輸入接線：PNP、NPN 與 Sink／Source',
  refs: 'IEC 61131-2（數位輸入 Type 1/2/3）、IEC 60947-5-2（近接開關）',
  summary: '把按鈕與三線式感測器接到 PLC 的數位輸入，弄懂 PNP／NPN 與公共端的搭配，並學會用電表找出輸入不亮的原因。',
  estMinutes: 20,
  tags: ['DI', 'PNP/NPN', '接線'],
  kind: 'hands-on',
};
