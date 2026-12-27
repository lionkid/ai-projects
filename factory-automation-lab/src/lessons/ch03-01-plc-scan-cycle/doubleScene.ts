/**
 * Scene "double" (step 5): two rungs drive the same coil, and the last one wins.
 *
 * A real `PlcRuntime` scans the two-rung program; the table under the ladder diagram replays
 * what each rung wrote to the output image during the latest scan. The repair is one rung with
 * the two conditions in parallel, which the learner completes in the diagram's slots.
 */
import './lesson.css';
import type { LessonContext } from '@/types';
import { PlcRuntime, describeLadderDiagnostic, ld, validateLadder } from '@/sim/plc';
import type { LadderProgram, LdInput } from '@/sim/plc';
import { button, controlPanel, createLoop, el, renderInline, row, simTitle, taskChecker, type Scene } from '@/ui';
import { LadderView } from '@/ui/ladder';
import { ALARM_TAGS, DOUBLE_COIL, MERGED_ANSWER, MERGED_TEMPLATE, hasDoubleCoil, lampFollowsEither } from './logic';

/** How long a situation has to be on screen before it counts as "seen", s. */
const DWELL_S = 0.6;

/** A rung condition in words, e.g. `LowLevel OR Jam`. */
function conditionText(n: LdInput, nested = false): string {
  switch (n.t) {
    case 'contact': return n.tag ? (n.mode === 'NC' ? `NOT ${n.tag}` : n.mode === 'NO' ? n.tag : `${n.mode}(${n.tag})`) : '（空格）';
    case 'series': return n.items.map((x) => conditionText(x, true)).join(' AND ');
    case 'parallel': { const s = n.branches.map((x) => conditionText(x, true)).join(' OR '); return nested ? `(${s})` : s; }
    case 'wire': return '直通';
    default: return '比較';
  }
}

export function doubleScene(host: HTMLElement, ctx: LessonContext): Scene {
  const plc = new PlcRuntime({ tags: ALARM_TAGS, scanMs: 10 });
  let program: LadderProgram = ld(DOUBLE_COIL, { tags: plc.tags });
  plc.load('main', program);
  plc.scan();
  /** Seconds the two tell-tale situations of the double coil have been on screen. */
  let jamOnlyS = 0, lowOnlyS = 0;
  let sawJamOnly = false, sawLowOnly = false;

  simTitle(host, '故障燈 H2：兩個條件，一顆線圈', '雙重線圈');

  // ---- field inputs and the lamp
  const inputs = el('div', { class: 'l31-inputs' });
  host.appendChild(inputs);
  const sw = (tag: 'LowLevel' | 'Jam', label: string): { el: HTMLButtonElement; paint(): void } => {
    const state = el('span', { class: 'state' }, '0');
    const b = el('button', { class: 'l31-sw', type: 'button', 'aria-pressed': 'false', title: `切換 ${tag}` }, label, el('code', {}, tag), state);
    b.addEventListener('click', () => { setInput(tag, plc.getInput(tag) !== true); });
    inputs.appendChild(b);
    return {
      el: b,
      paint() {
        const on = plc.getInput(tag) === true;
        b.classList.toggle('on', on);
        b.setAttribute('aria-pressed', String(on));
        state.textContent = on ? '1' : '0';
      },
    };
  };
  const swLow = sw('LowLevel', '水位過低');
  const swJam = sw('Jam', '卡瓶');
  const lamp = el('span', { class: 'l31-lamp red', role: 'img', 'aria-label': 'H2 故障燈' });
  const lampCap = el('span', {}, 'H2 熄滅');
  inputs.appendChild(el('span', { class: 'fa-inline', style: { marginLeft: 'auto' } }, lamp, lampCap));

  // ---- program
  const view = new LadderView(host, {
    program, tags: plc.tags, trace: plc.lastTrace, editable: 'slots',
    tagChoices: { contacts: ['LowLevel', 'Jam', 'Lamp'], coils: ['Lamp'] },
    onToggleTag: (tag) => { if (tag === 'LowLevel' || tag === 'Jam') setInput(tag, plc.getInput(tag) !== true); },
    onEdit: (p) => { use(p, false); },
    label: '故障燈的階梯圖',
  });
  const warnLine = el('div', { class: 'l31-warnline', role: 'status' });
  host.appendChild(warnLine);
  const table = el('table', { class: 'l31-exec' });
  host.appendChild(table);
  const msg = el('div', { class: 'l31-msg', role: 'status' });
  host.appendChild(msg);
  const say = (md: string, tone: '' | 'ok' | 'warn' | 'danger' = ''): void => {
    msg.className = `l31-msg ${tone}`.trim();
    msg.innerHTML = renderInline(md);
  };

  const panel = controlPanel(host);
  const btnRow = row(panel);
  const mergeBtn = button(btnRow, { label: '改寫：合併成一階', variant: 'primary', title: '把兩個條件並聯，只留一顆 Lamp 線圈', onClick: () => use(ld(MERGED_TEMPLATE, { tags: plc.tags }), true) });
  const backBtn = button(btnRow, { label: '回到兩階的寫法', variant: 'ghost', onClick: () => use(ld(DOUBLE_COIL, { tags: plc.tags }), true) });

  /** Load a program into the controller (inputs stay as they are). */
  function use(p: LadderProgram, redraw: boolean): void {
    program = p;
    plc.load('main', p);
    plc.scan();
    if (redraw) view.setProgram(p);
    jamOnlyS = 0; lowOnlyS = 0;
    paint();
    explain();
    check();
  }

  function setInput(tag: 'LowLevel' | 'Jam', on: boolean): void {
    plc.setInput(tag, on);
    plc.scan();
    paint();
    explain();
  }

  function explain(): void {
    const low = plc.getInput('LowLevel') === true, jam = plc.getInput('Jam') === true;
    const on = plc.getOutput('Lamp') === true;
    if (hasDoubleCoil(program)) {
      if (low && !jam) say('水位過低，第 1 階**有導通**，燈卻不亮：第 2 階（`Jam` = 0）在同一輪掃描裡又把 `Lamp` 寫成 0。寫到端子的是掃描結束時映像區裡的值。', 'danger');
      else if (jam) say(`卡瓶時燈會亮，因為最後寫 \`Lamp\` 的是第 2 階。${low ? '這時水位過低與否根本沒有影響。' : '現在把卡瓶解除、只留水位過低試試。'}`, low ? 'warn' : '');
      else say('兩個條件都不成立，燈熄滅——到這裡看不出問題。分別只讓其中一個條件成立，比較燈的反應。');
      return;
    }
    const r = lampFollowsEither(program);
    if (!r.ok) say(`還不對：${r.reason}兩個空格各點一下，選出應該並聯的兩個條件。`, 'warn');
    else say(`只有一顆 \`Lamp\` 線圈，兩個條件並聯（OR）：任一個成立燈就亮。${on ? '' : '切換上面的兩個條件驗證看看。'}`, 'ok');
  }

  function paint(): void {
    swLow.paint();
    swJam.paint();
    const on = plc.getOutput('Lamp') === true;
    lamp.classList.toggle('on', on);
    lampCap.textContent = on ? 'H2 亮' : 'H2 熄滅';
    view.setTrace(plc.lastTrace);
    const double = hasDoubleCoil(program);
    mergeBtn.style.display = double ? '' : 'none';
    backBtn.style.display = double ? 'none' : '';
    const dup = validateLadder(program, plc.tags).filter((d) => d.code === 'duplicate-coil');
    warnLine.textContent = dup.length ? `⚠ 編輯器的警告：${describeLadderDiagnostic(dup[0])}` : '';
    // What each rung wrote to the output image in the latest scan, in execution order.
    const rows: HTMLElement[] = [el('tr', {}, el('th', {}, '執行順序'), el('th', {}, '條件'), el('th', {}, '寫進輸出映像'))];
    let prev: boolean | null = null;
    program.rungs.forEach((rung, i) => {
      const power = plc.lastTrace?.rungs[i] === true;
      const writes = rung.out.some((o) => o.t === 'coil' && o.tag === 'Lamp');
      const over = writes && prev !== null && prev !== power;
      rows.push(el('tr', { class: over ? 'over' : '' },
        el('td', {}, `第 ${i + 1} 階`),
        el('td', {}, el('span', { class: 'mono' }, conditionText(rung.in)), power ? ' → 導通' : ' → 不導通'),
        el('td', {}, el('span', { class: 'mono' }, `Lamp := ${power ? 1 : 0}`), over ? '　← 蓋掉上一階寫的值' : '')));
      if (writes) prev = power;
    });
    rows.push(el('tr', { class: 'final' }, el('td', {}, '③ 寫輸出'), el('td', {}, '掃描結束'), el('td', {}, el('span', { class: 'mono' }, `Q0.1 = ${on ? 1 : 0}`), on ? '　H2 亮' : '　H2 熄滅')));
    table.replaceChildren(...rows);
  }

  const check = taskChecker(ctx, {
    'see-double-coil': () => sawJamOnly && sawLowOnly,
    'fix-double-coil': () => !hasDoubleCoil(program) && lampFollowsEither(program).ok,
  });

  const loop = createLoop((dt) => {
    plc.advance(dt * 1000);
    if (hasDoubleCoil(program)) {
      const low = plc.getInput('LowLevel') === true, jam = plc.getInput('Jam') === true;
      const on = plc.getOutput('Lamp') === true;
      jamOnlyS = jam && !low && on ? jamOnlyS + dt : 0;
      lowOnlyS = low && !jam && !on && plc.lastTrace?.rungs[0] === true ? lowOnlyS + dt : 0;
      if (jamOnlyS >= DWELL_S) sawJamOnly = true;
      if (lowOnlyS >= DWELL_S) sawLowOnly = true;
    }
    view.setTrace(plc.lastTrace);
    check();
  });

  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const cancelDemo = (): void => { timers.forEach((t) => window.clearTimeout(t)); timers.length = 0; };

  paint();
  explain();
  loop.start();

  return {
    destroy() {
      cancelDemo();
      loop.stop();
      view.destroy();
    },
    solve(taskId) {
      cancelDemo();
      if (taskId === 'see-double-coil') {
        if (!hasDoubleCoil(program)) use(ld(DOUBLE_COIL, { tags: plc.tags }), true);
        setInput('LowLevel', false);
        setInput('Jam', true);                                   // only the jam: the lamp lights
        later(1100, () => { setInput('Jam', false); setInput('LowLevel', true); });   // only low level: rung 1 conducts, lamp dark
      } else if (taskId === 'fix-double-coil') {
        setInput('LowLevel', false);
        setInput('Jam', false);
        use(ld(MERGED_TEMPLATE, { tags: plc.tags }), true);
        later(700, () => use(ld('// 任一個條件成立就亮故障燈\n(?LowLevel | ?) => Lamp', { tags: plc.tags }), true));
        later(1400, () => use(ld(MERGED_ANSWER, { tags: plc.tags }), true));
        later(2100, () => setInput('LowLevel', true));           // and the lamp now lights for low level alone
      }
    },
  };
}
