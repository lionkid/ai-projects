import type { LessonContext } from '@/types';
import { button, el, kv, selectField, simTitle, taskChecker, textField, type Scene } from '@/ui';
import { TimingDiagram } from '@/ui/timing';
import {
  bitTime, charBits, charTime, describeUartChar, formatUartConfig, frameTimeMs, STANDARD_BAUD_RATES,
  type Parity, type UartConfig,
} from '@/sim/serial';
import { bin8, hex2 } from '@/sim/util';
import {
  CFG_9600_8N1, charLabel, fastEnough, isPrintable, judgeDecode, MYSTERY_BYTES, TRANSFER_BYTES, TRANSFER_LIMIT_MS,
} from './logic';
import { LABEL_W, panel, showChar } from './widgets';
import './lesson.css';

const nibbles = (byte: number): string => `${bin8(byte).slice(0, 4)} ${bin8(byte).slice(4)}`;

/**
 * Steps 1 and 2. One character on the line (step 1, with the decode challenge) and how baud rate
 * and format turn into time (step 2).
 */
export function frameScene(host: HTMLElement, ctx: LessonContext): Scene {
  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const clearTimers = (): void => { for (const t of timers.splice(0)) window.clearTimeout(t); };

  let step = ctx.currentStep;
  let byte = 0x41;
  const format: UartConfig = { ...CFG_9600_8N1 };
  let mysteryIndex = 0;
  let answer = 0;
  /** The answer that was checked last was the right one. */
  let verified = false;

  const check = taskChecker(ctx, {
    'decode-byte': () => verified,
    'fast-enough': () => fastEnough(format),
  });

  simTitle(host, 'UART：一個位元組在線上的樣子', '非同步串列');

  // ------------------------------------------------------------ explorer (both steps)
  const controls = el('div', { class: 'ch0401-row' });
  host.appendChild(controls);
  textField(controls, {
    label: '要送的字元', value: 'A', maxLength: 1, mono: true, width: '6ch',
    validate: (v) => (v.length === 1 && isPrintable(v.charCodeAt(0)) ? null : '請輸入一個半形英數字或符號'),
    onInput: (v) => {
      const t = v.trim();
      if (t.length === 1 && isPrintable(t.charCodeAt(0))) { byte = t.charCodeAt(0); refresh(); }
    },
  });
  const formatBox = el('div', { class: 'ch0401-row', style: { margin: '0' } });
  controls.appendChild(formatBox);
  const baudField = selectField(formatBox, {
    label: '鮑率 (bit/s)', value: String(format.baud),
    options: STANDARD_BAUD_RATES.map((b) => ({ value: String(b), label: String(b) })),
    onChange: (v) => { format.baud = Number(v); refresh(); check(); },
  });
  const parityField = selectField<Parity>(formatBox, {
    label: '同位元', value: format.parity,
    options: [{ value: 'N', label: 'N 無' }, { value: 'E', label: 'E 偶同位' }, { value: 'O', label: 'O 奇同位' }],
    onChange: (v) => { format.parity = v; refresh(); check(); },
  });
  const stopField = selectField(formatBox, {
    label: '停止位元', value: String(format.stopBits),
    options: [{ value: '1', label: '1' }, { value: '2', label: '2' }],
    onChange: (v) => { format.stopBits = v === '2' ? 2 : 1; refresh(); check(); },
  });

  const info = el('div', { class: 'ch0401-info' });
  host.appendChild(info);
  const diagram = new TimingDiagram(host, {
    lanes: [{ id: 'tx', label: 'TX', kind: 'digital', height: 40 }, { id: 'bits', label: '位元值', kind: 'bus', height: 26, color: '--accent' }],
    timeUnit: 'ms', labelWidth: LABEL_W, title: '一個字元的 UART 波形',
  });
  const caption = el('div', { class: 'fa-note' });
  host.appendChild(caption);

  // ------------------------------------------------------------ step 1: decode challenge
  const decode = panel(host, '解碼挑戰：這是哪個位元組？（9600 8N1）');
  const mystery = new TimingDiagram(decode, {
    lanes: [{ id: 'rx', label: 'RX', kind: 'digital', height: 40 }],
    timeUnit: 'ms', labelWidth: LABEL_W, title: '待解碼的 UART 波形',
  });
  decode.appendChild(el('div', { class: 'fa-note' }, '直線是位元格的邊界。把你讀到的值撥到下面的開關：左邊是最高位 D7，和平常寫數字的順序一樣。'));
  const answerRow = el('div', { class: 'ch0401-answer' });
  decode.appendChild(answerRow);
  const bitButtons: HTMLButtonElement[] = [];
  for (let bit = 7; bit >= 0; bit--) {
    const b = el('button', { type: 'button', class: 'ch0401-bit', dataset: { bit: String(bit) }, title: `D${bit}（權重 ${1 << bit}）` },
      el('span', { class: 'w' }, `D${bit}`), el('span', { class: 'v' }, '0'));
    b.addEventListener('click', () => { answer ^= 1 << bit; refreshAnswer(); });
    bitButtons[bit] = b;
    answerRow.appendChild(b);
  }
  const answerInfo = el('div', { class: 'ch0401-readout' });
  decode.appendChild(answerInfo);
  const decodeButtons = el('div', { class: 'ch0401-row' });
  decode.appendChild(decodeButtons);
  button(decodeButtons, { label: '核對答案', variant: 'primary', small: true, onClick: () => verify() });
  button(decodeButtons, { label: '換一題', variant: 'ghost', small: true, onClick: () => { clearTimers(); nextMystery(); } });
  const feedback = el('div', { class: 'ch0401-feedback' });
  decode.appendChild(feedback);

  // ------------------------------------------------------------ step 2: time
  const timing = panel(host, `算時間：${TRANSFER_BYTES} 位元組要在 ${TRANSFER_LIMIT_MS / 1000} s 內傳完`);
  const facts = kv(timing, ['一個位元', '一個字元', '每秒最多', `${TRANSFER_BYTES} 位元組`]);
  const verdict = el('div', { class: 'ch0401-feedback' });
  timing.appendChild(verdict);

  // ------------------------------------------------------------ drawing
  function explorerCfg(): UartConfig { return step === 1 ? format : CFG_9600_8N1; }

  function refresh(): void {
    const cfg = explorerCfg();
    const cells = describeUartChar(byte, cfg);
    showChar(diagram, cells, { lane: 'tx', labels: true, valueLane: 'bits' });
    info.replaceChildren(
      el('span', { class: 'mono' }, `${charLabel(byte)} = 0x${hex2(byte)} = ${nibbles(byte)}`), el('sub', {}, '2'),
      '　設定 ', el('span', { class: 'fa-pill accent' }, formatUartConfig(cfg)),
    );
    caption.textContent = `時間由左到右：起始位元（低）→ D0（最低位，LSB）… D7 →${cfg.parity === 'N' ? '' : ' 同位元 P →'} 停止位元（高）。共 ${charBits(cfg)} 個位元。`;

    const ms = frameTimeMs(TRANSFER_BYTES, format);
    facts.set('一個位元', `1 ÷ ${format.baud} = ${(bitTime(format) * 1e6).toFixed(2)} µs`);
    facts.set('一個字元', `1 + 8 + ${format.parity === 'N' ? 0 : 1} + ${format.stopBits} = ${charBits(format)} 位元 → ${(charTime(format) * 1e3).toFixed(3)} ms`);
    facts.set('每秒最多', `${Math.floor(1 / charTime(format))} 個字元`);
    facts.set(`${TRANSFER_BYTES} 位元組`, `${TRANSFER_BYTES} × ${charBits(format)} ÷ ${format.baud} = ${ms.toFixed(1)} ms`);
    const is8E1 = format.parity === 'E' && format.stopBits === 1;
    const fast = ms < TRANSFER_LIMIT_MS;
    verdict.className = `ch0401-feedback ${is8E1 && fast ? 'ok' : 'warn'}`;
    verdict.textContent = !is8E1
      ? `現場規定的格式是 8E1（偶同位、1 個停止位元），目前是 ${formatUartConfig(format).split(' ')[1]}。`
      : fast
        ? `${ms.toFixed(1)} ms < ${TRANSFER_LIMIT_MS} ms：來得及。`
        : `${ms.toFixed(1)} ms > ${TRANSFER_LIMIT_MS} ms：太慢，鮑率要再高。`;
  }

  function refreshMystery(): void {
    const cells = describeUartChar(MYSTERY_BYTES[mysteryIndex], CFG_9600_8N1);
    showChar(mystery, cells, { lane: 'rx', labels: verified });
  }

  function refreshAnswer(): void {
    for (let bit = 0; bit < 8; bit++) {
      const on = (answer >> bit) & 1;
      bitButtons[bit].setAttribute('aria-pressed', on ? 'true' : 'false');
      (bitButtons[bit].lastElementChild as HTMLElement).textContent = String(on);
    }
    answerInfo.replaceChildren('你的答案：', el('b', {}, `${nibbles(answer)}`), el('span', {}, `= 0x${hex2(answer)} = ${answer}`),
      el('span', { class: 'muted' }, isPrintable(answer) ? `ASCII ${charLabel(answer)}` : '（不是可顯示的 ASCII 字元）'));
  }

  function say(tone: 'ok' | 'warn' | '', text: string): void {
    feedback.className = `ch0401-feedback ${tone}`;
    feedback.textContent = text;
  }

  function verify(): void {
    const target = MYSTERY_BYTES[mysteryIndex];
    const v = judgeDecode(answer, target);
    verified = v === 'correct';
    if (v === 'correct') say('ok', `答對了：0x${hex2(target)}，也就是 ASCII 的 ${charLabel(target)}。波形上已標出每一格是哪個位元。`);
    else if (v === 'reversed') say('warn', '位元都讀對了，但順序反了：UART 先送 D0（最低位），所以波形上最左邊的資料位元要放到最右邊的 D0。');
    else if (v === 'inverted') say('warn', '高低電位看反了：閒置是高電位，高 = 1、低 = 0。起始位元永遠是低電位。');
    else say('warn', '還不對。先找到由高變低的那一刻（起始位元），起始位元不算資料；接著 8 格依序是 D0 到 D7，最後一格高電位是停止位元。');
    refreshMystery();
    check();
  }

  function nextMystery(): void {
    mysteryIndex = (mysteryIndex + 1) % MYSTERY_BYTES.length;
    answer = 0;
    verified = false;
    say('', '');
    refreshMystery();
    refreshAnswer();
  }

  refresh();
  refreshMystery();
  refreshAnswer();

  return {
    destroy() { clearTimers(); diagram.destroy(); mystery.destroy(); },
    onStep(index) {
      step = index;
      decode.style.display = index === 0 ? '' : 'none';
      formatBox.style.display = index === 1 ? '' : 'none';
      timing.style.display = index === 1 ? '' : 'none';
      refresh();
    },
    solve(taskId) {
      clearTimers();
      if (taskId === 'decode-byte') {
        answer = 0; verified = false; say('', ''); refreshMystery(); refreshAnswer();
        const target = MYSTERY_BYTES[mysteryIndex];
        let n = 0;
        // Bits in the order they arrive on the line: D0 first.
        for (let bit = 0; bit < 8; bit++) {
          if (!((target >> bit) & 1)) continue;
          later(250 + 220 * n++, () => { answer |= 1 << bit; refreshAnswer(); });
        }
        later(450 + 220 * n, verify);
      } else if (taskId === 'fast-enough') {
        later(300, () => parityField.set('E'));
        later(800, () => baudField.set('19200'));
        later(900, () => stopField.set('1'));
      }
    },
  };
}
