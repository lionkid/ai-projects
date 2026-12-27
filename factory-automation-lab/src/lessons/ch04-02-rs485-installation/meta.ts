import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch04-02-rs485-installation',
  chapter: 4,
  order: 2,
  title: 'RS-485 匯流排安裝：拓撲、終端與極性',
  refs: 'TIA/EIA-485-A、Modbus over Serial Line V1.02',
  summary: '把閘道器與三台設備接成一條 RS-485 匯流排：手拉手接線、找出接反的 A/B、在正確的位置加終端與偏壓，並依線長選鮑率。',
  estMinutes: 20,
  tags: ['RS-485', '終端電阻', '佈線'],
  kind: 'hands-on',
};
