import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch07-04-troubleshooting-lab',
  chapter: 7,
  order: 4,
  title: '排錯實驗：沿著訊號找故障',
  refs: '故障排除方法：分層、對半、沿訊號追查',
  summary: '接到「機器不動了」「數字不對」的報修，先由現象判斷故障在哪一層，再用對的工具量測，一次只改一件事，最後驗證修復。六個案例從感測器一路查到 SCADA。',
  estMinutes: 25,
  tags: ['排錯', '綜合'],
  kind: 'lab',
};
