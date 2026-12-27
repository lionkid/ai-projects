import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch04-04-modbus-data',
  chapter: 4,
  order: 4,
  title: '解讀 Modbus 資料：位址、字組順序與比例',
  refs: 'Modbus Application Protocol V1.1b3',
  summary: '處理手冊參考編號與協定位址差一的問題，解讀有號數、比例、32 位元字組順序與狀態字，並依手冊建立正確的點位表。',
  estMinutes: 20,
  tags: ['Modbus', '資料型別', '位元組順序'],
  kind: 'hands-on',
};
