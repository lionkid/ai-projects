import type { LessonContext } from '@/types';
import { button, el, row, simTitle, statusPill, taskChecker, type Scene } from '@/ui';
import { frameLegend, frameView, type FrameViewHandle } from '@/ui/frameView';
import { FRAME_TONE_LABELS, describeRtuFrame, describeTcpFrame } from '@/sim/modbus';
import { COMPARE_REQUEST, RTU_ONLY_FIELDS, TCP_ONLY_FIELDS, compareFrames, judgeMarks } from './logic';
import './lesson.css';

type Side = 'tcp' | 'rtu';

/** Why a marked field is *not* one-sided: where its counterpart sits in the other frame. */
const COUNTERPART: Record<Side, Record<string, string>> = {
  tcp: {
    unitId: 'Unit ID 在 RTU 訊框裡也有：就是最前面的「位址」（站號），兩邊都是 02。',
    function: '功能碼屬於 PDU，兩種訊框裡一模一樣。',
    startAddress: '起始位址屬於 PDU，兩種訊框裡一模一樣。',
    quantity: '數量屬於 PDU，兩種訊框裡一模一樣。',
  },
  rtu: {
    address: 'RTU 的位址（站號）在 TCP 訊框裡沒有消失：它變成 MBAP 標頭最後的 Unit ID。',
    function: '功能碼屬於 PDU，兩種訊框裡一模一樣。',
    startAddress: '起始位址屬於 PDU，兩種訊框裡一模一樣。',
    quantity: '數量屬於 PDU，兩種訊框裡一模一樣。',
  },
};
const PDU_KEYS = ['function', 'startAddress', 'quantity'];

/** Step 2: the same request as an RTU frame and as a TCP frame; mark what only one of them has. */
export function compareScene(host: HTMLElement, ctx: LessonContext): Scene {
  const frames = compareFrames();
  const marks: Record<Side, Set<string>> = { tcp: new Set(), rtu: new Set() };
  const last: Record<Side, string | null> = { tcp: null, rtu: null };
  const timers: number[] = [];
  let showPdu = false;

  host.classList.add('l0503-compare');
  simTitle(host, '同一個請求，兩種包裝', `讀 PM1 電壓：站號 ${COMPARE_REQUEST.unitId}、FC 04、位址 ${COMPARE_REQUEST.address}、數量 ${COMPARE_REQUEST.quantity}`);
  frameLegend(host, (['mbap', 'addr', 'fc', 'data', 'crc'] as const).map((tone) => ({ tone, label: FRAME_TONE_LABELS[tone] })));

  // A click on a field toggles its mark. The frame view reports a second click on the same
  // field as "nothing selected", so the last key per side is remembered.
  const onSelect = (side: Side) => (field: { key: string } | null): void => {
    const key = field?.key ?? last[side];
    last[side] = field?.key ?? null;
    if (key === null) return;
    if (marks[side].has(key)) marks[side].delete(key); else marks[side].add(key);
    paint();
  };
  const hint = '點一下欄位：標記／取消標記，同時在這裡看它的說明。';
  const views: Record<Side, FrameViewHandle> = {
    rtu: frameView(host, {
      title: `Modbus RTU：在 RS-485 上（${frames.rtu.length} 個位元組）`, bytes: frames.rtu, fields: describeRtuFrame(frames.rtu, 'request'),
      onSelect: onSelect('rtu'), hint,
    }),
    tcp: frameView(host, {
      title: `Modbus TCP：在乙太網路上（${frames.tcp.length} 個位元組）`, bytes: frames.tcp, fields: describeTcpFrame(frames.tcp, 'request'),
      onSelect: onSelect('tcp'), hint,
    }),
  };

  const statusRow = el('div', { class: 'fa-inline' });
  const pill = statusPill(statusRow, { text: '已標記 0 / 4', tone: 'muted' });
  host.append(statusRow);
  const feedback = el('div', { class: 'l0503-feedback' });
  host.append(feedback);
  const buttons = row(host);
  const pduButton = button(buttons, { label: '標出兩邊相同的位元組（PDU）', small: true, onClick: () => { showPdu = !showPdu; paint(); } });
  button(buttons, { label: '清除標記', small: true, variant: 'ghost', onClick: () => { reset(); paint(); } });

  const check = taskChecker(ctx, { 'compare-frames': () => judgeMarks(marks.tcp, marks.rtu).done });

  const group = (side: Side, key: string): HTMLElement | null => views[side].el.querySelector<HTMLElement>(`.fa-frame-group[data-key="${key}"]`);

  function reset(): void {
    marks.tcp.clear();
    marks.rtu.clear();
  }

  function paint(): void {
    const j = judgeMarks(marks.tcp, marks.rtu);
    for (const side of ['tcp', 'rtu'] as const) {
      const wrong = side === 'tcp' ? j.wrongTcp : j.wrongRtu;
      for (const node of views[side].el.querySelectorAll<HTMLElement>('.fa-frame-group')) {
        const key = node.dataset.key ?? '';
        node.classList.toggle('l0503-marked', marks[side].has(key));
        node.classList.toggle('l0503-wrong', wrong.includes(key));
        node.classList.toggle('l0503-pdu', showPdu && PDU_KEYS.includes(key));
      }
    }
    pduButton.textContent = showPdu ? '隱藏 PDU 標示' : '標出兩邊相同的位元組（PDU）';
    const right = TCP_ONLY_FIELDS.length + RTU_ONLY_FIELDS.length - j.missing;
    const total = TCP_ONLY_FIELDS.length + RTU_ONLY_FIELDS.length;
    const wrongCount = j.wrongTcp.length + j.wrongRtu.length;
    pill.set(j.done ? '全部找到了' : `找到 ${right} / ${total}${wrongCount ? `，${wrongCount} 個標錯` : ''}`, j.done ? 'ok' : wrongCount ? 'danger' : right ? 'accent' : 'muted');
    feedback.replaceChildren();
    if (j.done) {
      feedback.append('TCP 多了交易識別碼、協定識別碼、長度（MBAP 標頭的前 6 個位元組），少了 CRC；站號換了名字叫 Unit ID，中間的 PDU 一個位元組都沒變。');
    } else if (wrongCount) {
      const list = el('ul', {});
      for (const k of j.wrongTcp) list.append(el('li', {}, COUNTERPART.tcp[k] ?? '這個欄位在 RTU 訊框裡有對應。'));
      for (const k of j.wrongRtu) list.append(el('li', {}, COUNTERPART.rtu[k] ?? '這個欄位在 TCP 訊框裡有對應。'));
      feedback.append('標成 ✕ 的欄位在另一邊找得到對應：', list);
    } else if (right) {
      feedback.append(`還有 ${j.missing} 個「只有一邊有」的欄位。提示：先把兩邊一模一樣的位元組排除掉。`);
    } else {
      feedback.append('在兩個訊框上點選「只有這一邊有、另一邊找不到對應」的欄位。');
    }
    check();
  }
  paint();

  return {
    destroy() {
      for (const t of timers) window.clearTimeout(t);
      host.classList.remove('l0503-compare');
    },
    solve(taskId) {
      if (taskId !== 'compare-frames') return;
      reset();
      showPdu = true;   // first rule out what is identical
      paint();
      const steps: [Side, string][] = [...TCP_ONLY_FIELDS.map((k): [Side, string] => ['tcp', k]), ...RTU_ONLY_FIELDS.map((k): [Side, string] => ['rtu', k])];
      steps.forEach(([side, key], i) => {
        timers.push(window.setTimeout(() => {
          marks[side].add(key);
          views[side].highlight(key);   // also shows the field's explanation
          last[side] = key;
          group(side, key)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
          paint();
        }, 350 * (i + 1)));
      });
    },
  };
}
