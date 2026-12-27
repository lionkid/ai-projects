import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch06-03-mqtt-iiot',
  chapter: 6,
  order: 3,
  title: 'MQTT 與 IIoT：用發布／訂閱把資料送上雲',
  refs: 'MQTT 3.1.1（OASIS／ISO/IEC 20922）、MQTT 5.0、Sparkplug B',
  summary: '認識 broker 與 topic，用萬用字元訂閱、依需求選 QoS、以 retained 與遺囑呈現設備上下線，再設定邊緣閘道把電表資料送上去，斷線也不漏。',
  estMinutes: 20,
  tags: ['MQTT', '發布訂閱', 'QoS', 'Sparkplug'],
  kind: 'hands-on',
};
