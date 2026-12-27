import type { LessonContext } from '@/types';
import { el, note, simTitle, tabs, type Scene } from '@/ui';
import { frameLegend, frameView } from '@/ui/frameView';
import { FRAME_TONE_LABELS, describeRtuFrame, describeTcpFrame } from '@/sim/modbus';
import { compareFrames } from './logic';
import './lesson.css';

type Way = 'gateway' | 'serial-server' | 'native';

/** Steps 6–7: the same request on every segment, for three ways to get a device onto the network. */
export function pathScene(host: HTMLElement, _ctx: LessonContext): Scene {
  const f = compareFrames();
  simTitle(host, '三種上網路的方式', '同一個請求：讀站號 2 的電壓');
  frameLegend(host, (['mbap', 'addr', 'fc', 'data', 'crc'] as const).map((tone) => ({ tone, label: FRAME_TONE_LABELS[tone] })));
  const view = tabs<Way>(host, [
    { id: 'gateway', label: '協定閘道器' },
    { id: 'serial-server', label: '串列伺服器' },
    { id: 'native', label: '內建乙太網路' },
  ]);
  const box = (way: Way, title: string, sub: string): void => { path[way].append(el('div', { class: 'l0503-box' }, title, el('small', {}, sub))); };
  const segment = (way: Way, title: string, sub: string, kind: 'tcp' | 'rtu'): void => {
    const s = el('div', { class: 'l0503-seg' }, el('header', {}, title, el('small', {}, sub)));
    path[way].append(s);
    if (kind === 'tcp') frameView(s, { bytes: f.tcp, fields: describeTcpFrame(f.tcp, 'request'), compact: true });
    else frameView(s, { bytes: f.rtu, fields: describeRtuFrame(f.rtu, 'request'), compact: true });
  };
  const path = {} as Record<Way, HTMLElement>;
  for (const way of ['gateway', 'serial-server', 'native'] as const) {
    path[way] = el('div', { class: 'l0503-path' });
    view.panels[way].append(path[way]);
  }

  box('gateway', 'SCADA1', '會說 Modbus TCP');
  segment('gateway', '乙太網路', 'TCP 埠 502 的內容', 'tcp');
  box('gateway', '協定閘道器', '拆掉 MBAP、補上 CRC；自己管逾時與重試；多個上位的請求在這裡排隊');
  segment('gateway', 'RS-485', '', 'rtu');
  box('gateway', 'PM1', '站號 2，不知道網路的存在');

  box('serial-server', 'SCADA1', '仍然說 Modbus RTU，自己算 CRC');
  segment('serial-server', '乙太網路', 'TCP 裡面裝著原封不動的 RTU 位元組', 'rtu');
  box('serial-server', '串列伺服器', '只搬位元組，不看內容');
  segment('serial-server', 'RS-485', '一模一樣的位元組', 'rtu');
  box('serial-server', 'PM1', '站號 2');

  box('native', 'SCADA1', '會說 Modbus TCP');
  segment('native', '乙太網路', '一路到設備', 'tcp');
  box('native', '內建乙太網路的電表', '自己有 IP 位址；Unit ID 依設備手冊填寫');
  note(host, '點欄位可以看說明。切換分頁，比較「乙太網路」那一段裝的是什麼。');

  return { destroy() { /* nothing running */ }, solve() { /* no tasks in these steps */ } };
}
