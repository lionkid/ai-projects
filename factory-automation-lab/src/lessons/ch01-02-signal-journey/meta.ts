import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch01-02-signal-journey',
  chapter: 1,
  order: 2,
  title: '一個訊號的旅程：從感測器到雲端',
  refs: 'IEC 61131-2、IEC 61131-3',
  summary: '跟著一支瓶子的訊號走完全程：24 V 電壓、輸入映像的一個 bit、PLC 的計數、暫存器、SCADA 畫面，到雲端儀表板。弄懂每一站的延遲從哪裡來，以及為什麼事件要在 PLC 裡數。',
  estMinutes: 15,
  tags: ['訊號', '延遲', '資料流'],
  kind: 'concept',
};
