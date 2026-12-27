/** Step 7: the site acceptance test. 30 bottles, then the learner writes the record and signs. */
import type { LessonContext } from '@/types';
import { button, configPanel, el, led, numberField, simTitle, statusPill, taskChecker, toggle, type LedHandle, type Scene } from '@/ui';
import { autoNotice, lineView } from './common';
import { ACCEPT_BOTTLES, type FaultKey, type Station } from './station';

export function acceptanceScene(host: HTMLElement, ctx: LessonContext, st: Station): Scene {
  autoNotice(host, st.enter(7));
  simTitle(host, '現場驗收（SAT）', `連續 ${ACCEPT_BOTTLES} 支`);

  const lights = el('div', { class: 'cap-lights' });
  host.appendChild(lights);
  const light = (label: string): LedHandle => led(lights, { label, color: 'green' });
  const lField = light('I/O 與推桿'), lPlc = light('PLC 程式'), lDrive = light('變頻器通訊'), lScada = light('SCADA1'), lDash = light('MQTT 儀表板');
  const paint = (l: LedHandle, ok: boolean) => { l.setColor(ok ? 'green' : 'red'); l.set(ok ? true : 'blink'); };

  let signed = false, frame = 0;
  const check = taskChecker(ctx, { 'acceptance-run': () => signed && st.acceptance.result?.pass === true });
  const line = lineView(host, st, { controls: 'none', strip: true, onFrame() { if (++frame % 6 === 0) refresh(); } });

  const row = el('div', { class: 'fa-inline' });
  line.panel.appendChild(row);
  const start = () => { signed = false; st.startAcceptance(); shown = null; result.style.display = 'none'; refresh(); };
  button(row, { label: '計數歸零並開始驗收', variant: 'primary', onClick: start });
  const pill = statusPill(row, { text: '尚未開始' });
  const faults = el('div', { class: 'fa-inline' });
  host.append(el('div', { class: 'cap-empty' }, '故障測試（可不做）：打開一項再驗收，看結果卡在哪一層。'), faults);
  const names: [FaultKey, string][] = [['b3', 'B3 訊號線鬆脫'], ['rs485', '拔掉 RS-485'], ['scada', '拔掉 SCADA1 網路線'], ['wan', '拔掉 BROKER1 網路線']];
  const switches = names.map(([k, label]) => toggle(faults, { label, value: false, onChange: (v) => st.setFault(k, v) }));

  const result = el('div', { class: 'fa-table-wrap' });
  result.style.display = 'none';
  host.appendChild(result);
  const rec = configPanel(host, { title: '驗收紀錄', subtitle: '跑完後依畫面上的實際值填寫' });
  const form = el('div', { class: 'cap-form' });
  rec.body.appendChild(form);
  const field = (label: string) => numberField(form, { label, value: 0, min: 0, max: 9999, integer: true });
  const fPushed = field('實際剔除支數'), fScada = field('SCADA1 數量'), fDash = field('儀表板數量');
  button(rec.footer, { label: '核對並簽核', variant: 'primary', small: true, onClick: () => sign() });

  function sign(): void {
    const r = st.acceptance.result;
    if (!r) { rec.setStatus('還沒有完成的驗收結果', 'warn'); return; }
    if (!r.pass) { rec.setStatus(`不能簽核：${r.reason}`, 'danger'); return; }
    if (fPushed.value !== r.pushed || fScada.value !== r.scada || fDash.value !== r.dash) { rec.setStatus('紀錄與實際值不同，請再核對', 'warn'); return; }
    signed = true;
    rec.setStatus('已簽核，分揀站正式上線', 'ok');
    check();
  }

  let shown: object | null = null;
  function refresh(): void {
    const a = st.acceptance, r = a.result;
    paint(lField, st.bottles.length === 0 || st.count > 0);
    paint(lPlc, st.plc.mode === 'RUN' && !st.plc.fault);
    paint(lDrive, st.poll.status === 'ok');
    paint(lScada, st.scada.good);
    paint(lDash, st.edgeOnline && (st.dash.good || st.count === 0));
    pill.set(a.running ? `進行中：${st.bottles.length}／${ACCEPT_BOTTLES} 支` : r ? (r.pass ? '通過，請填寫紀錄' : `不通過：${r.reason}`) : '尚未開始', a.running ? 'accent' : r ? (r.pass ? 'ok' : 'danger') : 'muted');
    if (!r || r === shown) return;
    shown = r;
    const exp = ACCEPT_BOTTLES / 3;
    // Source to destination: the first failed row is the one closest to the fault (see the hint).
    const rows: [string, string | number, string | number | null, boolean][] = [
      ['變頻器通訊', '正常', r.commOk ? '正常' : '中斷', r.commOk],
      ['經過 B3 的瓶子', ACCEPT_BOTTLES, r.bottles, r.bottles === ACCEPT_BOTTLES],
      ['實際剔除（第 3、6、9…支）', exp, r.pushed, r.sortOk],
      ['PLC1 已檢查數量', ACCEPT_BOTTLES, r.plc, r.plc === ACCEPT_BOTTLES],
      ['SCADA1 已檢查數量', ACCEPT_BOTTLES, r.scada, r.scada === ACCEPT_BOTTLES],
      ['儀表板已檢查數量', ACCEPT_BOTTLES, r.dash, r.dash === ACCEPT_BOTTLES],
    ];
    result.style.display = '';
    result.replaceChildren(el('table', { class: 'fa-table' },
      el('thead', {}, el('tr', {}, ...['驗收項目', '預期', '實際', '判定'].map((t) => el('th', {}, t)))),
      el('tbody', {}, ...rows.map(([n, e, v, ok]) => el('tr', {}, el('td', {}, n), el('td', {}, e), el('td', {}, v ?? '無資料'), el('td', {}, el('span', { class: `fa-pill ${ok ? 'ok' : 'danger'}` }, ok ? '合格' : '不合格')))))));
  }
  refresh();

  return {
    destroy() { line.destroy(); },
    async solve() {
      st.clearFaults();
      switches.forEach((s) => s.set(false, { silent: true }));
      start();
      await line.fastForward(() => !st.acceptance.running, 120);
      const r = st.acceptance.result;
      if (!r) return;
      refresh();
      fPushed.set(r.pushed, { silent: true }); fScada.set(r.scada ?? 0, { silent: true }); fDash.set(r.dash ?? 0, { silent: true });
      sign();
    },
  };
}
