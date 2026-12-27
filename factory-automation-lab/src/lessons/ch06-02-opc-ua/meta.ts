import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch06-02-opc-ua',
  chapter: 6,
  order: 2,
  title: 'OPC UA：有語意的標準資料介面',
  refs: 'IEC 62541（OPC UA）',
  summary: '用 OPC UA 用戶端連上 PLC、瀏覽位址空間、讀寫節點，調整訂閱讓流量降下來，最後完成一次有憑證互信的安全連線。',
  estMinutes: 20,
  tags: ['OPC UA', '資訊模型', '訂閱', '憑證'],
  kind: 'hands-on',
};
