import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch05-02-switching-vlan',
  chapter: 5,
  order: 2,
  title: '交換器與 VLAN',
  refs: 'IEEE 802.1D、IEEE 802.1Q',
  summary: '看交換器怎麼學會「誰在哪個埠」，用 VLAN 把控制設備和攝影機隔開、用 trunk 跨交換器延伸，再用埠鏡像抓到別人的封包。',
  estMinutes: 20,
  tags: ['交換器', 'VLAN', '埠鏡像'],
  kind: 'hands-on',
};
