import type { LessonMeta } from '@/types';

export const meta: LessonMeta = {
  id: 'ch05-03-modbus-tcp-gateways',
  chapter: 5,
  order: 3,
  title: 'Modbus TCP 與閘道器：把串列設備帶上網路',
  refs: 'Modbus Messaging on TCP/IP Implementation Guide V1.0b',
  summary: '看懂 Modbus TCP 與 RTU 訊框的異同，安裝並設定一台閘道器，讓 SCADA 讀到 RS-485 上的電表，並用例外碼 0A／0B 與逾時設定找出問題在哪一段。',
  estMinutes: 20,
  tags: ['Modbus TCP', '閘道器', 'MBAP'],
  kind: 'hands-on',
};
