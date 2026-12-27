/**
 * Gallery demo: PlcRuntime + LadderView.
 * A conveyor station (start/stop seal-in, on-delay timer, counter) shown live, a fully editable
 * copy of the same program, a fill-in-the-slots exercise checked with `runScenario`, the same
 * logic in Structured Text with live compilation, the tag table and an overview of every symbol
 * the view can draw.
 */
import type { DevDemo } from '@/app/devGallery';
import { el, simTitle, button, select, toggle, led, statusPill, note, dataTable, createLoop, controlPanel, row, readout, codeEditor } from '@/ui';
import type { LedHandle } from '@/ui';
import { LadderView } from '@/ui/ladder';
import {
  PlcRuntime, ld, formatLadder, formatDuration, runScenario, validateLadder, describeLadderDiagnostic, describePlcFault, compileST,
} from '@/sim/plc';
import type { LadderProgram, ScenarioStep, StProgram, TagDef, TagValue } from '@/sim/plc';

const TAGS: TagDef[] = [
  { name: 'Start', type: 'BOOL', kind: 'input', address: '%I0.0', comment: '啟動按鈕 (NO)' },
  { name: 'StopPB', type: 'BOOL', kind: 'input', address: '%I0.1', comment: '停止按鈕 (NC)', initial: true },
  { name: 'Sensor', type: 'BOOL', kind: 'input', address: '%I0.2', comment: '工件感測器' },
  { name: 'Reset', type: 'BOOL', kind: 'input', address: '%I0.3', comment: '計數歸零' },
  { name: 'Motor', type: 'BOOL', kind: 'output', address: '%Q0.0', comment: '輸送帶馬達' },
  { name: 'Lamp', type: 'BOOL', kind: 'output', address: '%Q0.1', comment: '運轉燈' },
  { name: 'BatchDone', type: 'BOOL', kind: 'output', address: '%Q0.2', comment: '滿箱指示' },
];

const MAIN = `
// 啟動／停止自保持。StopPB 是常閉 (NC) 按鈕：沒按時輸入為 TRUE，斷線時等同按下停止
(Start | Motor) & StopPB => Motor
// 馬達運轉滿 3 秒後運轉燈才亮 (TON)
Motor => TON T1 3s
T1.Q => Lamp
// 每經過一個工件計數一次，滿 5 個亮滿箱指示 (CTU)
Sensor & Motor => CTU C1 5
C1.Q => BatchDone
Reset => R C1
`;

const EXERCISE = `
// 練習：把這一階完成成「啟動／停止自保持」電路
(? | ?) & ? => ?
`;

const ST_SOURCE = `(* 啟動／停止與延遲亮燈：和上面的階梯圖做同一件事 *)
VAR
  tRun : TON;
END_VAR

IF NOT StopPB THEN        // 停止按鈕是 NC：按下（或斷線）時為 FALSE
  Motor := FALSE;
ELSIF Start THEN
  Motor := TRUE;
END_IF;

tRun(IN := Motor, PT := T#3s);
Lamp := tRun.Q;
`;

const SYMBOLS = `
// 接點：常開、常閉 ／ 線圈：一般、反相
A & !B => Y1, !Y2
// 上升緣 P、下降緣 N 接點只導通一個掃描 ／ 線圈：設定 S、重置 R
P(C) => S Y3
N(D) => R Y3, ADD Count 1 Count
// 並聯分支與比較
(A & B | C | !D) & Count >= 3 => MOV 100 Speed
// 計時器：TON 通電延遲、TOF 斷電延遲、TP 脈波
A => TON T1 2s, TOF T2 2s, TP T3 2s
// 計數器：CTU 上數、CTD 下數；用 R 重置（CTD 為載入 PV）
C => CTU C1 3, CTD C2 3
D => R C1, R C2
`;

const SYMBOL_TAGS: TagDef[] = [
  { name: 'A', type: 'BOOL', initial: true }, { name: 'B', type: 'BOOL' }, { name: 'C', type: 'BOOL' }, { name: 'D', type: 'BOOL' },
  { name: 'Y1', type: 'BOOL' }, { name: 'Y2', type: 'BOOL' }, { name: 'Y3', type: 'BOOL' },
  { name: 'Count', type: 'INT', initial: 2 }, { name: 'Speed', type: 'INT' },
];

/** Steps that a correct seal-in circuit passes (the stop button is NC: FALSE while pressed). */
const SEAL_IN_CHECK: ScenarioStep[] = [
  { label: '一開始馬達不應該轉', expect: { Motor: false } },
  { label: '按下啟動，馬達應該運轉', set: { Start: true }, expect: { Motor: true } },
  { label: '放開啟動，馬達應該自保持', set: { Start: false }, scans: 3, expect: { Motor: true } },
  { label: '按下停止，馬達應該停止', set: { StopPB: false }, expect: { Motor: false } },
  { label: '放開停止，馬達不應該自己再啟動', set: { StopPB: true }, scans: 3, expect: { Motor: false } },
];

const HOLD_MS = 150; // a click holds the button at least this long, so a scan certainly sees it

interface PushButton { tick(dtMs: number): void; release(): void; setLatching(on: boolean): void }

/**
 * A push button on the operator panel. While the PLC runs it is momentary (held as long as the
 * pointer or key is down); in single-step mode it latches, so an input can be held across steps.
 */
function pushButton(parent: HTMLElement, label: string, title: string, set: (pressed: boolean) => void): PushButton {
  let pressed = false;
  let holdMs = 0;
  let wantRelease = false;
  let handled = false;
  let latching = false;
  const apply = (p: boolean): void => {
    if (p === pressed) return;
    pressed = p;
    b.classList.toggle('primary', p);
    b.setAttribute('aria-pressed', String(p));
    set(p);
  };
  const press = (): void => {
    if (latching) { apply(!pressed); return; }
    holdMs = HOLD_MS;
    wantRelease = false;
    apply(true);
  };
  const release = (): void => {
    if (latching || !pressed) return;
    if (holdMs > 0) wantRelease = true; else apply(false);
  };
  const b = button(parent, {
    label, title,
    onClick: () => {
      if (handled) { handled = false; return; }
      press(); // a click without pointer or key events (assistive technology, scripts): a short tap
      release();
    },
  });
  b.setAttribute('aria-pressed', 'false');
  b.addEventListener('pointerdown', (ev) => { if (ev.button === 0) { handled = true; press(); } });
  b.addEventListener('pointerup', release);
  b.addEventListener('pointercancel', release);
  b.addEventListener('pointerleave', release);
  b.addEventListener('keydown', (ev) => { if ((ev.key === ' ' || ev.key === 'Enter') && !ev.repeat) { handled = true; press(); } });
  b.addEventListener('keyup', (ev) => { if (ev.key === ' ' || ev.key === 'Enter') release(); });
  b.addEventListener('blur', () => { handled = false; release(); });
  return {
    tick(dtMs) {
      if (holdMs > 0) holdMs -= dtMs;
      if (wantRelease && holdMs <= 0) { wantRelease = false; apply(false); }
    },
    release() { holdMs = 0; wantRelease = false; apply(false); },
    setLatching(on) { latching = on; },
  };
}

const showValue = (def: TagDef, v: TagValue): string =>
  (typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : def.type === 'TIME' ? formatDuration(v) : String(v));

const demo: DevDemo = {
  title: 'PLC 階梯圖',
  mount(host) {
    // ------------------------------------------------------------ station
    const plc = new PlcRuntime({ tags: TAGS, scanMs: 10 });
    let program: LadderProgram = ld(MAIN, { tags: plc.tags });
    plc.load('main', program);

    simTitle(host, '輸送帶工作站：PlcRuntime + LadderView', 'sim/plc · ui/ladder.ts');
    const panel = controlPanel(host);
    const r1 = row(panel);
    r1.appendChild(el('span', { class: 'muted' }, '操作面板（實體輸入）'));
    const buttons: PushButton[] = [
      pushButton(r1, '啟動 Start', '%I0.0，常開按鈕：按下時輸入為 TRUE', (p) => plc.setInput('Start', p)),
      pushButton(r1, '停止 Stop', '%I0.1，常閉按鈕：按下時輸入變成 FALSE', (p) => plc.setInput('StopPB', !p)),
      pushButton(r1, '工件 Sensor', '%I0.2，工件通過感測器', (p) => plc.setInput('Sensor', p)),
      pushButton(r1, '歸零 Reset', '%I0.3，計數歸零', (p) => plc.setInput('Reset', p)),
    ];
    const r2 = row(panel);
    r2.appendChild(el('span', { class: 'muted' }, '實體輸出'));
    const lamps: Record<string, LedHandle> = {
      Motor: led(r2, { label: 'Motor %Q0.0', color: 'green' }),
      Lamp: led(r2, { label: 'Lamp %Q0.1', color: 'amber' }),
      BatchDone: led(r2, { label: 'BatchDone %Q0.2', color: 'blue' }),
    };
    const r3 = row(panel);
    const modePill = statusPill(r3, { text: 'RUN', tone: 'ok' });
    const runToggle = toggle(r3, { label: 'RUN', value: true, title: '切到 STOP：程式不執行，所有輸出關閉；回到 RUN 是暖啟動', onChange: (v) => { plc.mode = v ? 'RUN' : 'STOP'; } });
    let stepping = false;
    const stepToggle = toggle(r3, {
      label: '單步模式', value: false, title: '暫停連續掃描，改成一次執行一個掃描；按鈕會變成鎖定式',
      onChange: (v) => { stepping = v; stepBtn.disabled = !v; for (const b of buttons) { b.release(); b.setLatching(v); } },
    });
    const stepBtn = button(r3, { label: '執行一次掃描', small: true, onClick: () => { plc.scan(); paint(); } });
    stepBtn.disabled = true;
    const scans = readout(r3, { label: '掃描次數', minWidth: '6ch' });
    const clock = readout(r3, { label: 'PLC 時間', unit: 's', minWidth: '6ch' });
    const hl = select(r3, {
      label: '標示階梯', value: '',
      options: [{ value: '', label: '（無）' }, ...[1, 2, 3, 4, 5, 6].map((n) => ({ value: String(n), label: `第 ${n} 階` }))],
      onChange: (v) => live.highlightRung(v === '' ? null : Number(v) - 1),
    });
    toggle(r3, { label: '顯示位址', value: false, title: '接點與線圈下方改顯示 %I／%Q 位址', onChange: (v) => { live.setOptions({ showAddresses: v }); live.setTrace(plc.lastTrace); } });
    void hl; void stepToggle;
    const faultNote = el('div', { class: 'task-hint', style: { display: 'none' } });
    host.appendChild(faultNote);

    const toggleTag = (tag: string): void => {
      const def = plc.tags.def(tag);
      if (!def || def.type !== 'BOOL') return;
      if (def.kind === 'input') plc.setInput(tag, !plc.getInput(tag));
      else plc.tags.toggle(tag);
    };
    const live = new LadderView(host, { program, tags: plc.tags, onToggleTag: toggleTag, label: '工作站階梯圖（即時）' });
    note(host, '粗綠線表示這次掃描有電力流；接點或線圈內部填藍色表示它的標籤現在是 TRUE。點接點可以直接切換該輸入（等於用手去壓感測器）。');

    // ------------------------------------------------------------ editable copy
    simTitle(host, '同一支程式，可完整編輯', "editable: 'full'");
    const edit = new LadderView(host, {
      program, tags: plc.tags, editable: 'full', onToggleTag: toggleTag, label: '工作站階梯圖（可編輯）',
      onEdit: (p) => { program = p; plc.load('main', p); live.setProgram(p); showText(); },
    });
    const text = el('pre', { class: 'mono', style: { fontSize: '0.78rem', margin: '0.4rem 0', padding: '0.5rem 0.7rem', background: 'var(--bg-sunken)', borderRadius: 'var(--radius-sm)', overflowX: 'auto' } });
    const diag = el('div', { class: 'muted', style: { fontSize: '0.82rem' } });
    host.append(text, diag);
    const showText = (): void => {
      text.textContent = formatLadder(program);
      const problems = validateLadder(program, plc.tags);
      diag.replaceChildren(...(problems.length
        ? problems.map((d) => el('div', { style: { color: d.severity === 'error' ? 'var(--danger)' : 'var(--warn)' } }, `${d.severity === 'error' ? '✕' : '⚠'} 第 ${Number(/^r(\d+)/.exec(d.id)?.[1] ?? 0) + 1} 階${d.id.includes('.out.') ? '的輸出' : d.id.includes('.in') ? '的條件' : ''}：${describeLadderDiagnostic(d)}`))
        : ['validateLadder：沒有發現問題。']));
    };
    showText();
    button(host, { label: '還原成原本的程式', small: true, onClick: () => { program = ld(MAIN, { tags: plc.tags }); plc.load('main', program); live.setProgram(program); edit.setProgram(program); showText(); } });
    note(host, '上面的文字是同一支程式的文字記法（formatLadder）：課程作者可以用 ld(`…`) 直接寫出階梯圖。');

    // ------------------------------------------------------------ slots exercise
    simTitle(host, '填空練習', "editable: 'slots' + runScenario");
    const exTags = TAGS.filter((t) => ['Start', 'StopPB', 'Motor'].includes(t.name));
    const ex = new PlcRuntime({ tags: exTags, scanMs: 10 });
    let exProgram = ld(EXERCISE);
    ex.load('main', exProgram);
    const exPanel = controlPanel(host);
    const e1 = row(exPanel);
    const exButtons: PushButton[] = [
      pushButton(e1, '啟動 Start', '常開按鈕', (p) => ex.setInput('Start', p)),
      pushButton(e1, '停止 Stop', '常閉按鈕：按下時輸入變成 FALSE', (p) => ex.setInput('StopPB', !p)),
    ];
    const exLamp = led(e1, { label: 'Motor', color: 'green' });
    const verdict = statusPill(e1, { text: '尚未完成', tone: 'muted' });
    const exView = new LadderView(host, {
      program: exProgram, tags: ex.tags, editable: 'slots', tagChoices: { contacts: ['Start', 'StopPB', 'Motor'], coils: ['Motor'] }, label: '填空練習',
      onEdit: (p) => { exProgram = p; ex.load('main', p); check(); },
    });
    const exHint = el('div', { class: 'task-hint' }, '點有虛線框的 ? 選擇標籤與接點類型。提示：停止按鈕是常閉 (NC) 接線，沒按時輸入就是 TRUE。');
    host.appendChild(exHint);
    const check = (): void => {
      if (validateLadder(exProgram, ex.tags).some((d) => d.code === 'empty-slot')) { verdict.set('尚未完成', 'muted'); return; }
      const fresh = new PlcRuntime({ tags: exTags, scanMs: 10 });
      fresh.load('main', exProgram);
      const result = runScenario(fresh, SEAL_IN_CHECK);
      if (result.ok) { verdict.set('✓ 通過：這是正確的自保持電路', 'ok'); exHint.textContent = '完成！試著按「啟動」再放開，馬達會保持運轉；按「停止」才停。'; return; }
      const m = result.mismatches[0];
      verdict.set('✕ 行為不對', 'danger');
      exHint.textContent = `檢查在這一步失敗：${m.label ?? ''}（${m.tag} 實際為 ${String(m.actual).toUpperCase()}）。`;
    };
    button(e1, { label: '看解答', small: true, variant: 'ghost', onClick: () => { exProgram = ld('// 練習：把這一階完成成「啟動／停止自保持」電路\n(?Start | ?Motor) & ?StopPB => ?Motor'); ex.load('main', exProgram); exView.setProgram(exProgram); check(); } });
    button(e1, { label: '重來', small: true, variant: 'ghost', onClick: () => { exProgram = ld(EXERCISE); ex.reset(); ex.load('main', exProgram); exView.setProgram(exProgram); exHint.textContent = '點有虛線框的 ? 選擇標籤與接點類型。'; check(); } });

    // ------------------------------------------------------------ Structured Text
    simTitle(host, 'Structured Text：同樣的邏輯用 ST 寫', 'compileST + codeEditor');
    const stTags = TAGS.filter((t) => ['Start', 'StopPB', 'Motor', 'Lamp'].includes(t.name));
    const st = new PlcRuntime({ tags: stTags, scanMs: 10 });
    const stPanel = controlPanel(host);
    const s1 = row(stPanel);
    const stButtons: PushButton[] = [
      pushButton(s1, '啟動 Start', '常開按鈕', (p) => st.setInput('Start', p)),
      pushButton(s1, '停止 Stop', '常閉按鈕：按下時輸入變成 FALSE', (p) => st.setInput('StopPB', !p)),
    ];
    const stMotor = led(s1, { label: 'Motor', color: 'green' });
    const stLamp = led(s1, { label: 'Lamp', color: 'amber' });
    const stEt = readout(s1, { label: 'tRun.ET', unit: 'ms', minWidth: '5ch' });
    const stState = statusPill(s1, { text: '已編譯', tone: 'ok' });
    button(s1, { label: '重新啟動', small: true, variant: 'ghost', title: '清除故障並暖啟動', onClick: () => st.restart('warm') });
    let stProgram: StProgram | null = null;
    let stStatus: { text: string; tone: 'ok' | 'warn' | 'danger' } = { text: '已編譯', tone: 'ok' };
    const editor = codeEditor(host, { value: ST_SOURCE, rows: 12, label: 'Structured Text 程式', onChange: (v) => build(v) });
    const build = (source: string): void => {
      const r = compileST(source, { tags: st.tags });
      if (!r.ok) {
        editor.setErrors(r.errors);
        stStatus = { text: `有 ${r.errors.length} 個錯誤，仍執行上一版`, tone: 'danger' };
        return;
      }
      editor.setErrors(r.warnings);
      stProgram = r.program;
      st.load('main', r.program);
      stStatus = r.warnings.length ? { text: '已編譯（有警告）', tone: 'warn' } : { text: '已編譯', tone: 'ok' };
    };
    build(ST_SOURCE);
    note(host, '修改程式會立刻重新編譯；錯誤訊息標在行號旁。試試把「:=」改成「=」、拿掉一個分號，或把 T#3s 改成 3。');

    // ------------------------------------------------------------ tag table
    simTitle(host, '標籤表', 'TagTable');
    interface TagRow { name: string; type: string; address: string; kind: string; value: string; comment: string }
    const KIND: Record<string, string> = { input: '輸入', output: '輸出', memory: '內部' };
    const table = dataTable<TagRow>(host, {
      columns: [
        { key: 'name', label: '名稱', mono: true }, { key: 'type', label: '型別', mono: true }, { key: 'address', label: '位址', mono: true },
        { key: 'kind', label: '種類' }, { key: 'value', label: '目前值', mono: true, align: 'right' }, { key: 'comment', label: '說明' },
      ],
      rowKey: (r) => r.name, compact: true, maxHeight: 260,
    });
    let tableSig = '';
    const paintTable = (): void => {
      const rows: TagRow[] = plc.tags.defs().map((d) => ({
        name: d.name, type: d.type, address: d.address ?? '', kind: KIND[d.kind ?? 'memory'], value: showValue(d, plc.tags.get(d.name)), comment: d.comment ?? '',
      }));
      const sig = rows.map((r) => `${r.name}=${r.value}`).join('|');
      if (sig === tableSig) return;
      tableSig = sig;
      table.setRows(rows);
      table.highlight(rows.filter((r) => r.value === 'TRUE').map((r) => r.name), 'ok');
    };
    note(host, '標籤表顯示的是「映像區」的值：輸入在每次掃描開始時才從實體輸入複製進來，輸出在掃描結束時才寫到實體輸出。T1.Q、T1.ET、C1.CV 是計時器與計數器自動產生的成員標籤。');

    // ------------------------------------------------------------ symbol overview
    simTitle(host, '符號總覽', '所有元件種類');
    const sym = new PlcRuntime({ tags: SYMBOL_TAGS, scanMs: 20 });
    const symProgram = ld(SYMBOLS, { tags: sym.tags });
    sym.load('main', symProgram);
    const symView = new LadderView(host, { program: symProgram, tags: sym.tags, onToggleTag: (t) => { if (sym.tags.def(t)?.type === 'BOOL') sym.tags.toggle(t); }, label: '符號總覽' });
    note(host, '點 A、B、C、D 切換它們的值，觀察各種接點、線圈、計時器與計數器的反應。');

    // ------------------------------------------------------------ loop
    let tableTimer = 0;
    const paint = (): void => {
      live.setTrace(plc.lastTrace);
      edit.setTrace(plc.lastTrace);
      for (const [name, lamp] of Object.entries(lamps)) lamp.set(plc.getOutput(name) === true);
      const fault = plc.fault;
      modePill.set(fault ? 'FAULT' : plc.mode, fault ? 'danger' : plc.mode === 'RUN' ? 'ok' : 'muted');
      if (runToggle.value !== (plc.mode === 'RUN')) runToggle.set(plc.mode === 'RUN', { silent: true });
      faultNote.style.display = fault ? '' : 'none';
      if (fault) faultNote.textContent = describePlcFault(fault);
      scans.set(plc.scanCount, 0);
      clock.set(plc.timeMs / 1000, 2);
      exView.setTrace(ex.lastTrace);
      exLamp.set(ex.getOutput('Motor') === true);
      stMotor.set(st.getOutput('Motor') === true);
      stLamp.set(st.getOutput('Lamp') === true);
      stEt.set(Number(stProgram?.getVar('tRun.ET') ?? 0), 0);
      if (st.fault) stState.set(describePlcFault(st.fault), 'danger'); else stState.set(stStatus.text, stStatus.tone);
      symView.setTrace(sym.lastTrace);
    };
    const loop = createLoop((dt) => {
      const ms = dt * 1000;
      for (const b of buttons) b.tick(ms);
      for (const b of exButtons) b.tick(ms);
      for (const b of stButtons) b.tick(ms);
      st.advance(ms);
      if (!stepping) plc.advance(ms);
      ex.advance(ms);
      sym.advance(ms);
      paint();
      tableTimer -= ms;
      if (tableTimer <= 0) { tableTimer = 150; paintTable(); }
    });
    paint();
    paintTable();
    loop.start();
    return () => { loop.stop(); live.destroy(); edit.destroy(); exView.destroy(); symView.destroy(); };
  },
};

export default demo;
