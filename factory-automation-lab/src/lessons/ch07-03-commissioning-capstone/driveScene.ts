/** Step 4: put VFD1 on the RS-485 line and let the PLC run the belt at 40 Hz. */
import type { LessonContext } from '@/types';
import { configPanel, el, numberField, selectField, simTitle, split, statusPill, taskChecker, textField, type PillHandle, type Scene } from '@/ui';
import { describeStatus } from '@/sim/modbus';
import { autoNotice, lineView } from './common';
import { BUS_CONFIG, COMM_REF, MASTER_REF, type CommState, type DriveComm, type Station } from './station';

/** '0x2000', '2000h' or a decimal number → protocol address. */
export function parseAddress(text: string): number | null {
  const t = text.trim().toLowerCase();
  const n = /^0x[0-9a-f]{1,4}$/.test(t) ? parseInt(t, 16) : /^[0-9a-f]{1,4}h$/.test(t) ? parseInt(t, 16) : /^\d{1,5}$/.test(t) ? Number(t) : NaN;
  return n >= 0 && n <= 0xffff ? n : null;
}
const hex = (n: number): string => `0x${n.toString(16).toUpperCase().padStart(4, '0')}`;

export function driveScene(host: HTMLElement, ctx: LessonContext, st: Station): Scene {
  autoNotice(host, st.enter(4));
  simTitle(host, '變頻器通訊', `RS-485 · ${BUS_CONFIG}`);
  const check = taskChecker(ctx, {
    'drive-online': () => st.poll.streak >= 5,
    'run-at-speed': () => st.atSpeedS >= 3 && st.line.speed > 0.1,
  });
  let frame = 0;
  const line = lineView(host, st, { controls: 'plc', onFrame() { if (++frame % 6 === 0) refresh(); check(); } });

  const table = el('tbody', {});
  const rowOf = (what: string): { pill: PillHandle; hint: HTMLElement } => {
    const cell = el('td', {}), hint = el('td', {});
    table.appendChild(el('tr', {}, el('td', {}, what), cell, hint));
    return { pill: statusPill(cell, { text: '—' }), hint };
  };
  const rPoll = rowOf('讀狀態字 0x2100'), rRef = rowOf('寫頻率命令'), rCtrl = rowOf('寫控制字');
  host.appendChild(el('div', { class: 'fa-table-wrap' }, el('table', { class: 'fa-table' },
    el('thead', {}, el('tr', {}, ...['PLC1 的週期請求', '結果', '說明'].map((t) => el('th', {}, t)))), table)));

  const [left, right] = split(host);
  const vp = configPanel(left, { title: 'VFD1 參數', subtitle: '操作面板' });
  const locked = (r: ReturnType<typeof st.vfd.setParam>) => { vp.setStatus(r.ok ? '已寫入' : '運轉中不能改這個參數，請先停止', r.ok ? 'ok' : 'warn'); return r.ok; };
  const src = [{ value: '0', label: '0 操作面板' }, { value: '2', label: '2 通訊' }];
  const refSrc = [{ value: '0', label: '0 操作面板' }, { value: '3', label: '3 通訊' }];
  const p20 = selectField(vp.body, { label: 'P20 運轉指令來源', options: src, value: String(st.vfd.getParam('P20')), onChange: (v) => { if (!locked(st.vfd.setParam('P20', Number(v)))) sync(); } });
  const p21 = selectField(vp.body, { label: 'P21 頻率指令來源', options: refSrc, value: String(st.vfd.getParam('P21')), onChange: (v) => { if (!locked(st.vfd.setParam('P21', Number(v)))) sync(); } });
  const fStation = numberField(vp.body, { label: '通訊站號', value: st.comm.station, min: 1, max: 247, integer: true, onChange: (v) => st.setComm({ station: v }) });
  const fBaud = selectField(vp.body, { label: '鮑率', options: ['9600', '19200', '38400'].map((v) => ({ value: v, label: `${v} bit/s` })), value: String(st.comm.baud), onChange: (v) => st.setComm({ baud: Number(v) }) });
  const fFormat = selectField<DriveComm['format']>(vp.body, { label: '資料格式', options: (['8N1', '8E1', '8O1'] as const).map((v) => ({ value: v, label: v })), value: st.comm.format, onChange: (v) => st.setComm({ format: v }) });

  const pp = configPanel(right, { title: 'PLC1 主站設定', subtitle: `埠 ${BUS_CONFIG}` });
  const addr = (label: string, key: 'ctrlAddr' | 'refAddr') => textField(pp.body, {
    label, value: hex(st.masterCfg[key]), mono: true, maxLength: 6, hint: '可用 0x… 或十進位',
    validate: (v) => (parseAddress(v) === null ? '請輸入 0–65535，例如 0x2000' : null),
    onChange: (v) => { const n = parseAddress(v); if (n !== null) st.setMaster({ [key]: n }); },
  });
  const fUnit = numberField(pp.body, { label: '從站站號', value: st.masterCfg.unit, min: 1, max: 247, integer: true, onChange: (v) => st.setMaster({ unit: v }) });
  const fCtrl = addr('控制字位址', 'ctrlAddr');
  const fRef = addr('頻率命令位址', 'refAddr');
  const fRaw = numberField(pp.body, { label: '頻率命令（寫入的原始值）', value: st.masterCfg.refRaw, min: 0, max: 65535, integer: true, onChange: (v) => st.setMaster({ refRaw: v }) });

  function sync(): void {
    p20.set(String(st.vfd.getParam('P20')), { silent: true }); p21.set(String(st.vfd.getParam('P21')), { silent: true });
    fStation.set(st.comm.station, { silent: true }); fBaud.set(String(st.comm.baud), { silent: true }); fFormat.set(st.comm.format, { silent: true });
    fUnit.set(st.masterCfg.unit, { silent: true }); fCtrl.set(hex(st.masterCfg.ctrlAddr), { silent: true });
    fRef.set(hex(st.masterCfg.refAddr), { silent: true }); fRaw.set(st.masterCfg.refRaw, { silent: true });
  }
  function show(r: { pill: PillHandle; hint: HTMLElement }, c: CommState, okText: string): void {
    const d = c.status ? describeStatus(c.status, c.exception ?? undefined) : null;
    r.pill.set(c.status === 'ok' ? '正常' : d?.title ?? '等待', c.status === 'ok' ? 'ok' : c.status ? 'danger' : 'muted');
    const text = c.status === 'ok' ? okText
      : c.status === 'timeout' ? '沒有設備回答：站號、鮑率或格式不同'
      : c.status === 'exception' ? '有設備回答，但拒絕了這個請求：查位址與數值'
      : c.status ? '收到損壞的訊框：可能有兩台設備同時回答' : '';
    if (r.hint.textContent !== text) r.hint.textContent = text;
  }
  function refresh(): void {
    show(rPoll, st.poll, `連續 ${st.poll.streak} 次成功，輸出 ${st.speedHz.toFixed(1)} Hz`);
    show(rRef, st.refWrite, `命令 ${st.drive.referenceHz.toFixed(2)} Hz`);
    show(rCtrl, st.ctrlWrite, st.drive.running ? '運轉' : '停止');
  }
  refresh();

  return {
    destroy() { line.destroy(); },
    async solve(id) {
      st.restartLine();
      st.setComm(COMM_REF);
      st.setMaster(MASTER_REF);
      if (id === 'run-at-speed') st.setDriveSource(true);
      sync();
      vp.setStatus(id === 'run-at-speed' ? 'P20、P21 改為通訊' : '與匯流排一致', 'ok');
      pp.setStatus('40 Hz ÷ 0.01 = 4000', 'ok');
      if (id === 'run-at-speed') {
        st.pressStart();
        await line.fastForward(() => st.atSpeedS >= 3.5, 20);
      }
    },
  };
}
