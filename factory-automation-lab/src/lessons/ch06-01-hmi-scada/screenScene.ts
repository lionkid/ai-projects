import type { LessonContext } from '@/types';
import {
  button, configPanel, dataTable, el, fmt, led, logConsole, numberField, selectField, simTitle, split, tabs, taskChecker,
  type Scene,
} from '@/ui';
import { ProcessScene, drawPipe, drawPump, drawTag, drawTank, drawValve } from '@/ui/processGraphics';
import {
  BIT_MAP, FeedbackMonitor, LEVEL_SPAN_M, REGISTER_COUNT, REGISTER_MAP, TAG_TYPES, TankStation, commandBindingWorks,
  feedbackBindingWorks, levelBindingWorks, readLevel, type LevelBinding, type PlcImage, type TagType,
} from './logic';

const POLL_S = 0.5;
const PLANT_DT = 0.05;

/** Row of the combined point list: registers first, then bits. */
interface PointRow { addr: string; symbol: string; type: string; raw: string; desc: string }

function pointRows(image: PlcImage): PointRow[] {
  return [
    ...REGISTER_MAP.map((r) => ({
      addr: `暫存器 ${r.addr}${r.words > 1 ? `–${r.addr + r.words - 1}` : ''}`, symbol: r.symbol, type: r.type,
      raw: image.regs.slice(r.addr, r.addr + r.words).join(' '), desc: r.desc,
    })),
    ...BIT_MAP.map((b) => ({
      addr: `位元 ${b.addr}`, symbol: b.symbol, type: `BOOL ${b.access}`, raw: image.bits[b.addr] ? '1' : '0', desc: b.desc,
    })),
  ];
}

/** Steps 1–3: the real tank on the left, a SCADA screen on the right that shows only what its tags deliver. */
export function screenScene(host: HTMLElement, ctx: LessonContext): Scene {
  const station = new TankStation();
  const monitor = new FeedbackMonitor(1);
  const level: LevelBinding = { addr: null, type: 'UINT16', rawLo: 0, rawHi: 32767, euLo: 0, euHi: 100 };
  let cmdAddr: number | null = null;
  let runAddr: number | null = null;
  let image = station.image();
  let polls = 0;
  /** The pump was started from the screen while both tags were right, and its lamp went off → on. */
  let lampSeenOff = false;
  let startSeen = false;

  // ---------------------------------------------------------------- plant and screen
  const [left, right] = split(host);
  simTitle(left, '現場：水槽 T1', '真實');
  let phaseIn = 0, phaseOut = 0, angle = 0, acc = 0, pollAcc = 0;
  const plant = new ProcessScene(left, {
    height: 252, world: { xmin: 0, xmax: 100, ymin: 0, ymax: 76 },
    onFrame(dt) {
      acc += dt;
      while (acc >= PLANT_DT) { acc -= PLANT_DT; station.step(PLANT_DT); }
      pollAcc += dt;
      if (pollAcc >= POLL_S) { pollAcc = 0; poll(); }
      phaseIn += dt * 2.5; phaseOut += dt * 2;
      if (station.running) angle += dt * 9;
    },
    draw(cv) {
      const inflow = station.tank.inflow > 1e-5;
      drawPipe(cv, [[3, 62], [40, 62], [40, 50]], { flowing: inflow, phase: phaseIn });
      drawPipe(cv, [[56, 17], [97, 17]], { flowing: station.running, phase: phaseOut });
      drawValve(cv, { x: 18, y: 62, open: station.tank.inlet('V1').opening, actuator: 'solenoid', label: 'V1' });
      drawTank(cv, { x: 28, y: 12, w: 30, h: 42, level: station.tank.fill, label: '' });
      drawPump(cv, { x: 75, y: 17, running: station.running, fault: station.tripped, angle });
      cv.text([26, 6], 'T1，高 2.0 m', { align: 'left', color: '--fg-muted' });
      cv.text([80, 6], station.tripped ? 'P1 過載跳脫' : station.running ? 'P1 運轉中' : 'P1 停止', { align: 'center', color: station.tripped ? '--danger' : '--fg' });
      drawTag(cv, { x: 80, y: 46, label: '實際液位', text: `${station.level.toFixed(2)} m` });
    },
  });

  simTitle(right, '畫面：SCADA1', '每 0.5 s 輪詢 PLC1');
  const pollEl = el('span', { class: 'hs-poll' });
  const fill = el('div', { class: 'hs-bar-fill' });
  const ticks = [0, 0.5, 1, 1.5, 2].map((v) => el('span', { class: 'hs-bar-tick', style: { bottom: `${(v / LEVEL_SPAN_M) * 100}%` } }, v.toFixed(1)));
  const levelText = el('div', { class: 'hs-value' });
  const pumpBox = el('div', { class: 'hs-pump' }, el('span', { class: 'hs-caption' }, '出水泵 P1'));
  const lamp = led(pumpBox, { label: '運轉燈', color: 'green' });
  const buttons = el('div', { class: 'fa-inline' });
  pumpBox.appendChild(buttons);
  button(buttons, { label: '啟動', onClick: () => press(true) });
  button(buttons, { label: '停止', onClick: () => press(false) });
  const banner = el('div', { class: 'hs-banner', role: 'status', style: { display: 'none' } }, '⚠ P1 有命令、沒運轉');
  pumpBox.appendChild(banner);
  right.appendChild(el('div', { class: 'hs-screen' },
    el('header', {}, el('span', {}, '緩衝水槽 T1'), pollEl),
    el('div', { class: 'hs-screen-body' },
      el('div', { class: 'hs-level' }, el('span', { class: 'hs-caption' }, '液位（m）'), el('div', { class: 'hs-bar' }, fill, ticks), levelText),
      pumpBox)));

  const cell = (cls = 'mono') => el('span', { class: cls });
  const cmp = { l1: cell(), l2: cell(), l3: cell(), p1: cell(), p2: cell(), p3: cell() };
  host.appendChild(el('div', { class: 'hs-compare' },
    el('span', { class: 'hs-caption' }, '對照'), el('span', { class: 'hs-caption' }, '現場實際'), el('span', { class: 'hs-caption' }, '畫面顯示'), el('span'),
    '液位', cmp.l1, cmp.l2, cmp.l3, 'P1', cmp.p1, cmp.p2, cmp.p3));

  // ---------------------------------------------------------------- tag properties
  const tab = tabs(host, [{ id: 'level', label: '液位條的標籤' }, { id: 'pump', label: '泵按鈕與運轉燈的標籤' }]);
  const regOptions = [{ value: '', label: '（未綁定）' }, ...Array.from({ length: REGISTER_COUNT }, (_, a) => ({ value: String(a), label: `暫存器 ${a}` }))];
  const bitOptions = [{ value: '', label: '（未綁定）' }, ...BIT_MAP.map((b) => ({ value: String(b.addr), label: `位元 ${b.addr}` }))];
  const toAddr = (v: string): number | null => (v === '' ? null : Number(v));

  const lp = configPanel(tab.panels.level, { title: '標籤屬性', subtitle: '液位條', compact: true });
  const refresh = (): void => { paintScreen(); check(); };
  const fAddr = selectField(lp.body, { label: '位址', options: regOptions, value: '', onChange: (v) => { level.addr = toAddr(v); refresh(); } });
  const fType = selectField<TagType>(lp.body, { label: '型別', options: TAG_TYPES.map((t) => ({ value: t, label: t })), value: level.type, onChange: (v) => { level.type = v; refresh(); } });
  const num = (key: 'rawLo' | 'rawHi' | 'euLo' | 'euHi', label: string, unit?: string) =>
    numberField(lp.body, { label, value: level[key], unit, width: '9ch', onChange: (v) => { level[key] = v; refresh(); } });
  const fRawLo = num('rawLo', '原始值下限');
  const fRawHi = num('rawHi', '原始值上限');
  const fEuLo = num('euLo', '工程值下限', 'm');
  const fEuHi = num('euHi', '工程值上限', 'm');

  const pp = configPanel(tab.panels.pump, { title: '標籤屬性', subtitle: 'P1 按鈕與運轉燈', compact: true });
  const bindBit = (which: 'cmd' | 'run', v: string): void => {
    if (which === 'cmd') cmdAddr = toAddr(v); else runAddr = toAddr(v);
    lampSeenOff = false; startSeen = false; monitor.reset();
    refresh();
  };
  const fCmd = selectField(pp.body, { label: '啟動／停止按鈕寫入', options: bitOptions, value: '', onChange: (v) => bindBit('cmd', v) });
  const fRun = selectField(pp.body, { label: '運轉燈顯示', options: bitOptions, value: '', onChange: (v) => bindBit('run', v) });
  const tripBtn = button(pp.footer, { label: '', onClick: () => setTrip(!station.tripped) });

  const table = dataTable<PointRow>(host, {
    caption: 'PLC1 點位表（原始值：最近一次輪詢）', compact: true, rows: pointRows(image), rowKey: (r) => r.symbol,
    columns: [
      // The description comes third so that a phone shows it without sideways scrolling.
      { key: 'addr', label: '位址' }, { key: 'symbol', label: '符號', mono: true }, { key: 'desc', label: '說明' },
      { key: 'type', label: '型別' }, { key: 'raw', label: '原始值', mono: true, align: 'right', width: '10ch' },
    ],
  });
  table.el.classList.add('hs-points');
  const log = logConsole(host, { title: '寫入與事件紀錄', height: 84, placeholder: '（按畫面上的按鈕，或注入故障後，這裡會有紀錄）' });

  // ---------------------------------------------------------------- behaviour
  const stamp = (): string => `${station.time.toFixed(1)} s`;

  function press(on: boolean): void {
    if (cmdAddr === null) { log.log('按鈕還沒有綁定標籤：按了什麼也不會發生。', { level: 'warn', t: stamp() }); return; }
    const symbol = BIT_MAP[cmdAddr].symbol;
    if (station.writeBit(cmdAddr, on) === 'accepted') log.log(`寫入位元 ${cmdAddr}（${symbol}）= ${on ? 1 : 0}`, { level: 'tx', t: stamp() });
    else log.log(`寫入位元 ${cmdAddr}（${symbol}）= ${on ? 1 : 0}，但它是 PLC 算出來的結果，下一次掃描就被覆寫。`, { level: 'warn', t: stamp() });
  }

  function setTrip(on: boolean): void {
    if (on) {
      station.trip();
      log.log('現場：P1 過載電驛跳脫，接觸器釋放。', { level: 'error', t: stamp() });
    } else {
      station.resetTrip();
      log.log(station.cmd ? '過載電驛復歸。命令位元還是 1，所以泵立刻又轉了；真實設備若自動重啟會造成危險，就必須設計成復歸後要重新按啟動。' : '過載電驛復歸。', { t: stamp() });
    }
    paintScreen();
  }

  function poll(): void {
    image = station.image();
    polls++;
    const lampOn = runAddr !== null && image.bits[runAddr];
    monitor.update(cmdAddr !== null && image.bits[cmdAddr], runAddr === null || lampOn, station.time);
    if (commandBindingWorks(cmdAddr) && feedbackBindingWorks(runAddr)) {
      if (!lampOn && !station.tripped) lampSeenOff = true;
      if (lampOn && lampSeenOff) startSeen = true;
    }
    table.setRows(pointRows(image));
    paintScreen();
    check();
  }

  function setMatch(node: HTMLElement, ok: boolean | null): void {
    node.textContent = ok === null ? '—' : ok ? '✓ 一致' : '✕ 不一致';
    node.className = ok === null ? '' : ok ? 'hs-match' : 'hs-differ';
  }

  function paintScreen(): void {
    const shown = readLevel(image, level);
    pollEl.textContent = `輪詢 #${polls}`;
    fill.style.height = `${shown === null ? 0 : Math.max(0, Math.min(1, shown / LEVEL_SPAN_M)) * 100}%`;
    const huge = shown !== null && Math.abs(shown) >= 1e5;
    const text = level.addr === null ? '未綁定' : shown === null ? '讀取錯誤' : `${huge || (shown !== 0 && Math.abs(shown) < 1e-3) ? shown.toExponential(1) : fmt(shown, 2)} m`;
    levelText.textContent = text;
    levelText.classList.toggle('hs-unbound', shown === null);

    const lampOn = runAddr !== null && image.bits[runAddr];
    lamp.set(lampOn);
    lamp.setLabel(runAddr === null ? '運轉燈：未綁定' : lampOn ? '運轉燈：運轉中' : '運轉燈：停止');
    banner.style.display = monitor.active ? '' : 'none';
    tripBtn.textContent = station.tripped ? '復歸過載電驛' : '⚡ 注入故障：P1 過載跳脫';

    cmp.l1.textContent = `${station.level.toFixed(2)} m`;
    cmp.l2.textContent = text;
    setMatch(cmp.l3, shown === null ? null : Math.abs(shown - station.level) < 0.05);
    cmp.p1.textContent = station.tripped ? '跳脫，已停' : station.running ? '運轉中' : '停止';
    cmp.p2.textContent = runAddr === null ? '未綁定' : monitor.active ? '有命令、沒運轉' : lampOn ? '運轉中' : '停止';
    setMatch(cmp.p3, runAddr === null ? null : lampOn === station.running);
  }

  const check = taskChecker(ctx, {
    'bind-level': () => polls > 0 && levelBindingWorks(level),
    'bind-pump': () => startSeen && station.tripped && monitor.active && commandBindingWorks(cmdAddr) && feedbackBindingWorks(runAddr),
  });
  paintScreen();

  // ---------------------------------------------------------------- lesson hooks
  let timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };

  return {
    destroy() { timers.forEach((t) => window.clearTimeout(t)); plant.destroy(); },
    onStep(i) { tab.select(i >= 2 ? 'pump' : 'level'); },
    solve(taskId) {
      timers.forEach((t) => window.clearTimeout(t));
      timers = [];
      if (taskId === 'bind-level') {
        tab.select('level');
        log.log('示範：點位表寫 LT1_Raw 在暫存器 1、INT16，0–27648 對應 0–2.0 m，照著填。');
        fAddr.set('1'); fType.set('INT16');
        later(400, () => { fRawLo.set(0); fRawHi.set(27648); });
        later(1000, () => { fEuLo.set(0); fEuHi.set(LEVEL_SPAN_M); });
      } else if (taskId === 'bind-pump') {
        tab.select('pump');
        if (station.tripped) setTrip(false);
        log.log('示範：按鈕寫命令 P1_Cmd（位元 2），運轉燈讀接觸器回授 P1_Run（位元 3）。');
        fCmd.set('2'); fRun.set('3');
        later(300, () => press(false));
        later(1200, () => press(true));
        later(2200, () => setTrip(true));
      }
    },
  };
}
