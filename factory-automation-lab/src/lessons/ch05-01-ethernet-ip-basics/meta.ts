import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch05-01-ethernet-ip-basics',
  chapter: 5,
  order: 1,
  title: '乙太網路與 IP 位址設定',
  refs: 'IEEE 802.3、RFC 791（IP）、RFC 826（ARP）、RFC 1918（私有位址）',
  summary: '替設備設定 IP、遮罩與預設閘道並用 ping 驗證，看懂 ARP，並找出位址重複、遮罩錯誤與沒設閘道的原因。',
  estMinutes: 20,
  tags: ['IP', '子網路', 'ARP', 'ping'],
  kind: 'hands-on',
};
