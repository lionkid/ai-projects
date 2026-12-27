import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch03-05-motor-vfd',
  chapter: 3,
  order: 5,
  title: '馬達控制與變頻器設定',
  refs: 'IEC 61800、IEC 60034',
  summary: '比較直接啟動與變頻器啟動，接好變頻器的控制端子、設定指令來源與加減速時間，讓 PLC 控制馬達的啟停與速度，並排除 OV 與 OC 跳脫。',
  estMinutes: 20,
  tags: ['馬達', '變頻器', '參數設定'],
  kind: 'hands-on',
};
