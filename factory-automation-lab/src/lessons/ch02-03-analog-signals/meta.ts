import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch02-03-analog-signals',
  chapter: 2,
  order: 3,
  title: '類比訊號：4–20 mA 迴路與比例換算',
  refs: 'NAMUR NE 43、IEC 60381-1',
  summary: '接好兩線式傳送器的 4–20 mA 電流迴路，把 mA 換算成工程值並設定 PLC 的比例參數，用「低於 4 mA」判斷斷線，並估算迴路電壓夠不夠。',
  estMinutes: 20,
  tags: ['AI', '4–20 mA', '傳送器'],
  kind: 'hands-on',
};
