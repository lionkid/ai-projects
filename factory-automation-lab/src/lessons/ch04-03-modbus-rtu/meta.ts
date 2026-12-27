import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch04-03-modbus-rtu',
  chapter: 4,
  order: 3,
  title: 'Modbus RTU：主從輪詢與訊框',
  refs: 'Modbus Application Protocol V1.1b3、Modbus over Serial Line V1.02',
  summary: '照著設備手冊組出讀寫請求，看懂請求與回應訊框的每個欄位，認得例外回應，並學會估算與縮短輪詢週期。',
  estMinutes: 20,
  tags: ['Modbus RTU', '功能碼', 'CRC'],
  kind: 'hands-on',
};
