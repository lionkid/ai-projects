import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch07-01-machine-safety',
  chapter: 7,
  order: 1,
  title: '機械安全：急停與安全回路',
  refs: 'ISO 12100、ISO 13849-1、IEC 62061、ISO 13850、IEC 60204-1、IEC 60947-4-1（鏡像接點）',
  summary: '接出雙通道急停、安全繼電器與兩個接觸器的回路，注入接點熔接故障，看冗餘與監控如何讓機器照樣停下來，並且把故障找出來。',
  estMinutes: 20,
  tags: ['機械安全', '急停', '安全繼電器'],
  kind: 'hands-on',
};
