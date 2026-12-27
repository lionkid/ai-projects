import type { LessonContext } from '@/types';
import { dataTable, el, simTitle, tabs, toggle, type Scene } from '@/ui';
import './lesson.css';

interface Comm { id: string; name: string; port: string; who: string; sign: string; enc: string; note: string }
const COMMS: Comm[] = [
  { id: 'mb', name: 'Modbus TCP', port: '502', who: '✕', sign: '✕', enc: '✕', note: '沒有任何保護。主要靠分區與防火牆限制誰連得到它。' },
  { id: 'mbs', name: 'Modbus/TCP Security', port: '802', who: '✓ 雙向憑證', sign: '✓', enc: '✓', note: '用 TLS 包住原本的 Modbus。兩端設備都要支援，舊設備通常做不到。' },
  { id: 'uan', name: 'OPC UA：None', port: '4840', who: '△ 使用者帳號', sign: '✕', enc: '✕', note: '不驗證對方的應用程式，訊息不簽章也不加密；頂多要求使用者登入。只適合短暫測試，正式上線要停用。' },
  { id: 'uas', name: 'OPC UA：Sign', port: '4840', who: '✓ 憑證', sign: '✓', enc: '✕', note: '內容看得到，但改過就會被發現。要保密就選 SignAndEncrypt。' },
  { id: 'uae', name: 'OPC UA：SignAndEncrypt', port: '4840', who: '✓ 憑證', sign: '✓', enc: '✓', note: '簽章加上加密。兩端要先互相信任對方的憑證，也要記得在到期前更新。' },
  { id: 'mq', name: 'MQTT', port: '1883', who: '△ 帳號密碼', sign: '✕', enc: '✕', note: '可以要求帳號密碼，但沒有 TLS 時密碼也是明文。' },
  { id: 'mqs', name: 'MQTT over TLS', port: '8883', who: '✓ 憑證', sign: '✓', enc: '✓', note: '用戶端會驗證 broker 的憑證；用戶端自己則用帳號密碼或憑證登入。' },
];

const LEVELS: [string, string][] = [
  ['SL 1', '防止無意或偶然的違規，例如點錯設備、改錯設定'],
  ['SL 2', '防止有意的違規：手段簡單、資源少、一般技能、動機低'],
  ['SL 3', '防止有意的違規：手段精密、資源中等、懂工控系統、動機中等'],
  ['SL 4', '防止有意的違規：手段精密、資源充足、懂工控系統、動機強'],
];

const CHECKS: [string, string][] = [
  ['資產清單', '列出每一台設備、韌體版本與用途。不知道有什麼，就談不上保護'],
  ['分區', '辦公、DMZ、監控、控制分開，畫出每一條管道'],
  ['允許清單', '防火牆預設拒絕，每一條允許都說得出理由'],
  ['遠端存取', '經由 VPN 與跳板主機，個人帳號、限時、留紀錄'],
  ['備份', 'PLC 程式與設備設定有離線備份，而且實際還原過'],
  ['修補', '先測試，再排進停機時段更新；不能更新的設備用分區隔開'],
  ['監控', '有人定期看登入與防火牆紀錄，出事知道找誰'],
];

/** Steps 6–7: comparison of protocol protection, security levels, and a checklist to take away. */
export function reviewScene(host: HTMLElement, _ctx: LessonContext): Scene {
  simTitle(host, '安全的通訊與自我檢查', '參考工具');
  const views = tabs(host, [{ id: 'comms', label: '通訊比較' }, { id: 'levels', label: 'SL 1–4' }, { id: 'check', label: '自我檢查表' }]);

  const table = dataTable<Comm>(views.panels.comms, {
    compact: true, rows: COMMS, rowKey: (c) => c.id, onRowClick: (c) => pick(c),
    columns: [
      { key: 'name', label: '通訊方式' }, { key: 'port', label: 'TCP 埠', mono: true },
      { key: 'who', label: '確認身分' }, { key: 'sign', label: '防竄改' }, { key: 'enc', label: '加密' },
    ],
  });
  const info = el('div', { class: 'l0702-sum info', role: 'status', style: { marginTop: '0.5rem' } });
  views.panels.comms.append(info, el('p', { class: 'muted', style: { fontSize: '0.8rem' } }, '表中是常用的預設埠，實際可以更改。'));
  function pick(c: Comm): void { table.highlight([c.id]); info.textContent = `${c.name}：${c.note}`; }
  pick(COMMS[0]);

  views.panels.levels.append(
    el('ul', { class: 'l0702-levels' }, LEVELS.map(([k, v]) => el('li', {}, el('b', {}, k), v))),
    el('div', { class: 'l0702-sum info' }, '等級是依風險替每個區域或管道訂的目標，不是整座工廠一個分數。控制區可以訂得比監控區高。'));

  const done = CHECKS.map(() => false);
  const next = el('div', { class: 'l0702-sum info', role: 'status' });
  const list = el('div', { class: 'l0702-check' });
  CHECKS.forEach(([title, text], i) => {
    const item = el('div', {});
    toggle(item, { label: title, onChange: (v) => { done[i] = v; paint(); } });
    item.appendChild(el('small', {}, text));
    list.appendChild(item);
  });
  views.panels.check.append(list, next);
  function paint(): void {
    const n = done.filter(Boolean).length;
    const first = done.indexOf(false);
    next.textContent = first < 0 ? '7 / 7：都做到了。接著訂一個固定的日期重新檢查。' : `${n} / 7　下一件可以做的事：${CHECKS[first][0]}。${CHECKS[first][1]}。`;
  }
  paint();

  return {
    destroy() { /* nothing running */ },
    onStep(i) { views.select(i >= 6 ? 'check' : 'comms'); },
  };
}
