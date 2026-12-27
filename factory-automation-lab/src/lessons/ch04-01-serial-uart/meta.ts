import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch04-01-serial-uart',
  chapter: 4,
  order: 1,
  title: '串列通訊基礎：UART 的一個位元組',
  refs: 'TIA-232、TIA-485（實體層）；UART 非同步串列格式',
  summary: '看懂一個位元組在線上的波形，會讀「19200 8E1」這種設定、算出傳輸時間，並能從亂碼判斷是鮑率還是同位元沒對上。',
  estMinutes: 15,
  tags: ['UART', '鮑率', '同位元'],
  kind: 'concept',
};
