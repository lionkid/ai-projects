import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch03-06-pid-control',
  chapter: 3,
  order: 6,
  title: 'PID 迴路：讓製程自己穩下來',
  refs: 'ISA-5.1、IEC 61131-3（PID 功能塊）',
  summary: '從 ON-OFF 控制走到 PID：看懂 P、I、D 各自的作用與副作用，用階躍測試算出參數，並認得作用方向設反與積分飽和。',
  estMinutes: 20,
  tags: ['PID', '閉迴路', '調整'],
  kind: 'hands-on',
};
