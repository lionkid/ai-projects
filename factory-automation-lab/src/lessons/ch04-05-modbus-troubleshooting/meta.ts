import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch04-05-modbus-troubleshooting',
  chapter: 4,
  order: 5,
  title: '排錯實驗：Modbus RTU 為什麼不通',
  refs: 'Modbus over Serial Line V1.02',
  summary: '面對「讀不到」，先分辨逾時、CRC／訊框錯誤與例外回應三種症狀，再依症狀縮小範圍，親手排除五種常見故障。',
  estMinutes: 20,
  tags: ['排錯', 'Modbus RTU', 'RS-485'],
  kind: 'lab',
};
