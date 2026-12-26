/**
 * Gallery demo: the process models of `@/sim/process` drawn with `@/ui/processGraphics`.
 *  1. Tank with a PID level loop (SP / PV / output plot, tuning sliders, disturbance).
 *  2. Conveyor driven through the VFD model, two photo-eyes, a pusher that kicks every third box,
 *     and plots of frequency / current / DC-bus voltage with one-click OV and OC scenarios.
 *  3. Batch tank running a fixed fill–mix–drain sequence, checked against a recipe.
 *  4. The remaining symbols at a glance.
 */
import type { DevDemo } from '@/app/devGallery';
import {
  el, cssVar, simTitle, controlPanel, row, slider, toggle, button, select, note, readout, split, Plot2D, presetChips, statusPill,
} from '@/ui';
import {
  ProcessScene, drawTank, drawPipe, drawValve, drawPump, drawMotor, drawConveyor, drawCylinder, drawStackLight, drawLamp,
  drawHeater, drawGauge, drawSensorBeam, drawTag,
} from '@/ui/processGraphics';
import {
  Tank, Pid, BatchTank, checkBatch, describeBatchError, Vfd, constantTorqueLoad, Conveyor, beltMetersPerMotorRev,
  describeVfdFault, type AntiWindup, type Recipe,
} from '@/sim/process';

/** Canvas height that keeps a scene of the given aspect ratio readable on a phone and compact on a desktop. */
function sceneHeight(host: HTMLElement, aspect: number, max: number, min = 170): number {
  const w = host.clientWidth || 640;
  return Math.round(Math.max(min, Math.min(max, w / aspect)));
}

/** Mix two `#rrggbb` colours (t = 0 → a, 1 → b). */
function mixHex(a: string, b: string, t: number): string {
  const pa = /^#([0-9a-f]{6})$/i.exec(a), pb = /^#([0-9a-f]{6})$/i.exec(b);
  if (!pa || !pb) return a;
  const na = parseInt(pa[1], 16), nb = parseInt(pb[1], 16);
  const ch = (sh: number) => Math.round(((na >> sh) & 255) * (1 - t) + ((nb >> sh) & 255) * t);
  return `rgb(${ch(16)}, ${ch(8)}, ${ch(0)})`;
}

// ------------------------------------------------------------------ 1. tank + PID

function levelLoop(host: HTMLElement): () => void {
  simTitle(host, '① 水位 PID 控制迴路', 'Tank · Pid');
  const H = 0.05;                                     // controller cycle and plant step, s
  // 0.25 m² × 1 m tank; LT-101 spans 0–1 m, so 1 % = 1 cm. Inlet 8 L/s at 100 %, gravity outlet.
  const OUT_OPEN = 0.5, OUT_DISTURBED = 0.9, START = 0.3;
  // Valve position that holds the starting level, % (inlet and outlet have the same maxFlow).
  const u0 = 100 * OUT_OPEN * Math.sqrt(START);
  const tank = new Tank({
    area: 0.25, height: 1, level: START,
    inlets: [{ id: 'LV', maxFlow: 0.008, opening: u0 / 100, strokeS: 1.5 }],
    outlet: { mode: 'gravity', maxFlow: 0.008, opening: OUT_OPEN },
    transmitter: { min: 0, max: 1, tau: 0.5, noiseSd: 0.0015, seed: 7 },
  });
  const pid = new Pid({ kp: 4, ti: 30, td: 0, outMin: 0, outMax: 100, mode: 'manual', manualOutput: u0 });
  let sp = 100 * START, t = 0, acc = 0, phIn = 0, phOut = 0, tick = 0;
  let disturbed = false;

  const [left, right] = split(host);
  const height = sceneHeight(left, 1.75, 290);
  const scene = new ProcessScene(left, {
    height, world: { xmin: 0, xmax: 100, ymin: 0, ymax: 57 },
    onFrame(dt) {
      acc += dt;
      while (acc >= H) { acc -= H; step(); }
      phIn += dt * (0.6 + 3 * tank.inlet('LV').opening);
      phOut += dt * (0.6 + 250 * tank.outflow);
    },
    draw(cv) {
      const lv = tank.inlet('LV');
      const signal = { color: '--fg-muted', width: 1.2, dash: [4, 3] };
      cv.polyline([[56, 24], [97, 24], [97, 44], [64, 44], [64, 53.5], [16, 53.5], [16, 51]], signal);
      drawPipe(cv, [[3, 47], [43, 47], [43, 38.5]], { flowing: tank.inflow > 1e-5, phase: phIn });
      drawPipe(cv, [[56, 9], [97, 9]], { flowing: tank.outflow > 1e-5, phase: phOut });
      drawValve(cv, { x: 16, y: 47, open: lv.opening, actuator: 'pneumatic', label: `LV-101 ${(lv.opening * 100).toFixed(0)} %` });
      drawValve(cv, { x: 76, y: 9, open: tank.outlet.opening, actuator: 'hand', label: `出水閥 ${(tank.outlet.opening * 100).toFixed(0)} %` });
      drawTank(cv, { x: 30, y: 6, w: 26, h: 32, level: tank.fill, label: 'T-101', setpoint: sp / 100, alarm: tank.overflow });
      cv.text([3, 47], '進水', { dy: -14, align: 'left', color: '--fg-muted' });
      cv.text([97, 9], '下游', { dy: -14, align: 'right', color: '--fg-muted' });
      drawTag(cv, { x: 81, y: 24, label: 'LT-101', text: `${tank.transmitter.percent.toFixed(1)} %` });
      drawTag(cv, { x: 81, y: 44, label: pid.mode === 'auto' ? 'LIC-101 AUTO' : 'LIC-101 MAN', text: `OUT ${pid.output.toFixed(0)} %`, tone: pid.saturated ? 'warn' : 'accent' });
    },
  });

  const plot = new Plot2D(right, {
    title: 'SP／PV／控制輸出（%）', xLabel: 't (s)', xWindow: 60, height: Math.max(180, height - 30), yRange: [0, 100],
    series: [{ name: 'SP', color: '--fg-muted', dash: [5, 4] }, { name: 'PV', color: '--series-6' }, { name: 'OUT', color: '--series-4' }],
  });
  const termRow = el('div', { class: 'fa-inline' }); right.appendChild(termRow);
  const rE = readout(termRow, { label: '誤差 e', unit: ' %', minWidth: '6ch' });
  const rP = readout(termRow, { label: 'P', minWidth: '6ch' });
  const rI = readout(termRow, { label: 'I', minWidth: '6ch' });
  const rD = readout(termRow, { label: 'D', minWidth: '6ch' });

  function step(): void {
    const out = pid.update(sp, tank.transmitter.percent, H);
    tank.setInlet('LV', out / 100);
    tank.step(H);
    t += H;
    plot.push(t, [sp, tank.transmitter.percent, out]);
    if (++tick % 4 === 0) { rE.set(pid.error.toFixed(1)); rP.set(pid.p.toFixed(1)); rI.set(pid.i.toFixed(1)); rD.set(pid.d.toFixed(1)); }
  }
  // Start from steady state at 30 % (bumpless manual → auto), then show a setpoint step to 50 %.
  step(); pid.mode = 'auto';
  for (let k = 0; k < 200; k++) step();
  sp = 50;
  for (let k = 0; k < 700; k++) step();

  /** Change Ti. Switching the integral off parks its value in `bias` (the "manual reset"), so the output does not jump. */
  const setTi = (v: number): void => {
    if (!(v > 0) && pid.integralEnabled) pid.bias += pid.i;
    pid.ti = v;
  };
  const panel = controlPanel(host);
  slider(panel, { label: '設定值 SP', min: 10, max: 90, step: 1, value: sp, unit: '%', onInput: (v) => { sp = v; } });
  const sKp = slider(panel, { label: '比例增益 Kp', min: 0.2, max: 20, step: 0.1, value: pid.kp, onInput: (v) => { pid.kp = v; chips.clear(); } });
  const sTi = slider(panel, { label: '積分時間 Ti（0 = 關閉）', min: 0, max: 60, step: 0.5, value: pid.ti, unit: 's', onInput: (v) => { setTi(v); chips.clear(); } });
  const sTd = slider(panel, { label: '微分時間 Td', min: 0, max: 5, step: 0.1, value: pid.td, unit: 's', onInput: (v) => { pid.td = v; chips.clear(); } });
  const sMan = slider(panel, { label: '手動輸出（MAN 時有效）', min: 0, max: 100, step: 1, value: Math.round(pid.output), unit: '%', onInput: (v) => { pid.manualOutput = v; } });
  select<AntiWindup>(panel, {
    label: '抗積分飽和', value: pid.antiWindup,
    options: [{ value: 'clamp', label: 'clamp（停止積分）' }, { value: 'back-calculation', label: 'back-calculation' }, { value: 'none', label: 'none（會積分飽和）' }],
    onChange: (v) => { pid.antiWindup = v; },
  });
  const r = row(panel);
  toggle(r, {
    label: '自動（AUTO）', value: true,
    onChange: (auto) => {
      // Entering manual: start from the present output (bumpless); entering auto is bumpless inside Pid.
      if (!auto) { pid.manualOutput = pid.output; sMan.set(Math.round(pid.output), { silent: true }); }
      pid.mode = auto ? 'auto' : 'manual';
    },
  });
  const bDist = button(r, {
    label: '擾動：出水閥開大', onClick: () => {
      disturbed = !disturbed;
      tank.setOutlet(disturbed ? OUT_DISTURBED : OUT_OPEN);
      bDist.textContent = disturbed ? '恢復出水閥' : '擾動：出水閥開大';
    },
  });
  const tune = (kp: number, ti: number, td: number) => () => {
    pid.kp = kp; setTi(ti); pid.td = td;
    sKp.set(kp, { silent: true }); sTi.set(ti, { silent: true }); sTd.set(td, { silent: true });
  };
  const chips = presetChips(host, [
    { label: '只有 P（有穩態誤差）', apply: tune(4, 0, 0) },
    { label: 'PI（建議）', apply: tune(4, 30, 0) },
    { label: '積分太強（振盪）', apply: tune(4, 1.5, 0) },
    { label: '加上 D（放大雜訊）', apply: tune(4, 30, 2) },
  ], { label: '整定' });
  chips.highlight(1);
  note(host, 'PV 與 SP 以傳送器量程的百分比表示（0–1 m → 0–100 %）。先按「只有 P」再按「擾動」，可以看到 P 控制留下的穩態誤差；換回 PI 後誤差會被積分項消除。關掉積分時，示範程式把當下的積分量存進 bias（manual reset），所以輸出不會跳動。');
  return () => { scene.destroy(); plot.destroy(); };
}

// ------------------------------------------------------------------ 2. VFD conveyor

function vfdConveyor(host: HTMLElement): () => void {
  simTitle(host, '② 變頻器驅動輸送帶：每第 3 箱推出', 'Vfd · Conveyor');
  const BOX = 0.22, PE2 = 1.8, PUSH_X = 2.15, STROKE = 0.2;
  const line = new Conveyor({
    lengthM: 3, metersPerRev: beltMetersPerMotorRev(0.1, 20), seed: 3,
    spawn: { type: 'random', minGapM: 0.3, maxGapM: 0.75, item: { lengthM: BOX } },
    sensors: [{ id: 'PE1', x: 0.6 }, { id: 'PE2', x: PE2 }],
    pushers: [{ id: 'P1', x: PUSH_X, widthM: 0.3, extendS: STROKE }],
  });
  const pusher = line.pusher('P1');
  // Conveyor load at the motor shaft: plenty of inertia, little friction — the recipe for OV trips.
  const cfg = { accelS: 3, decelS: 10, brakingResistor: false };
  const makeVfd = () => new Vfd({
    load: constantTorqueLoad(0.6, 0.03),
    params: { controlSource: 'terminal', referenceSource: 'keypad', ...cfg },
  });
  let vfd = makeVfd();
  let run = true, ref = 45, resetReq = false, t = 0, angle = 0, count = 0, logged = 0, frame = 0;
  let hint = '', hintUntil = 0;
  /** Belt positions (encoder counts, in m) at which the pusher has to fire. */
  const fireAt: number[] = [];
  /** Scripted scenario: stop this long after the drive first reports "running". */
  let stopAfter: number | null = null, runningSince = NaN;

  // The conveyor is drawn in metres, symbols and tags have pixel sizes. Lay the scene out in pixels
  // and convert with the scale, so the same code fits a 360 px phone and a 1000 px desktop pane.
  const BELT_W = 0.4, SPAN = line.lengthM + 0.45 * BELT_W;          // drawn width of the conveyor, m
  const LEFT = 48, RIGHT = 40, BELOW = 78;                          // room for motor, stack light and tags, px
  const pxPerM = Math.max(40, ((host.clientWidth || 640) - LEFT - RIGHT) / SPAN);
  const above = 0.5 * pxPerM + 34;
  const scene = new ProcessScene(host, {
    height: Math.round(above + BELOW),
    world: { xmin: -LEFT / pxPerM, xmax: SPAN + RIGHT / pxPerM, ymin: -BELOW / pxPerM, ymax: above / pxPerM },
    onFrame(dt) {
      advance(dt);
      if (++frame % 6 === 0) refreshStatus();                       // DOM text at about 10 Hz is plenty
    },
    draw(cv) {
      const s = vfd.state, u = 1 / cv.scale;                        // u = one pixel in world units
      const moving = Math.abs(s.motorRpm) > 1;
      cv.line([-24 * u, -7 * u], [-24 * u, -60 * u], { color: '--dev-stroke', width: 1.5 });
      drawConveyor(cv, { x: 0, y: 0, length: line.lengthM, width: BELT_W, beltPhase: line.travel, items: line.items, sensors: line.sensors, pusher: line.pushers, running: moving });
      drawMotor(cv, { x: -24 * u, y: -7 * u, running: moving, angle, fault: !!s.fault, shaft: 'right' });
      drawTag(cv, { x: -44 * u, y: -60 * u, align: 'left', text: s.fault ? `VFD ${s.fault}` : `VFD ${Math.abs(s.outputHz).toFixed(1)} Hz`, tone: s.fault ? 'danger' : s.status === 'running' ? 'ok' : 'neutral' });
      drawTag(cv, { x: 62 * u, y: -60 * u, align: 'left', text: `${(line.speed * 60).toFixed(1)} m/min` });
      drawStackLight(cv, { x: SPAN + 20 * u, y: -37 * u, red: s.fault ? 'blink' : false, amber: s.status === 'accelerating' || s.status === 'decelerating', green: s.status === 'running' });
      cv.text([PUSH_X + 0.36, 0.5], 'P1 推桿', { color: '--fg-muted', align: 'left', font: `11px ${cssVar('--font')}` });
    },
  });

  const statusRow = el('div', { class: 'fa-inline' }); host.appendChild(statusRow);
  const pill = statusPill(statusRow, { text: '', tone: 'muted' });
  const rCount = readout(statusRow, { label: 'PE2 計數', minWidth: '3ch' });
  const rPushed = readout(statusRow, { label: '推出', minWidth: '3ch' });
  const rPassed = readout(statusRow, { label: '通過', minWidth: '3ch' });
  const faultNote = note(host, '');
  const fPlot = new Plot2D(host, { title: '輸出頻率（Hz）', series: [{ name: 'f', color: '--series-1' }], xWindow: 30, height: 96, yRange: [0, 66] });
  const iPlot = new Plot2D(host, { title: '輸出電流（A）', series: [{ name: 'I', color: '--series-4' }], xWindow: 30, height: 96, yRange: [0, 8] });
  const vPlot = new Plot2D(host, { title: '直流母線電壓（V）', xLabel: 't (s)', series: [{ name: 'Vdc', color: '--series-5' }], xWindow: 30, height: 180, yRange: [280, 450] });
  iPlot.setMarkers([{ y: 6.8, label: 'OC 跳脫 6.8 A', color: '--danger' }]);
  const busMarkers = () => vPlot.setMarkers([
    { y: 410, label: 'OV 跳脫 410 V', color: '--danger' },
    ...(cfg.brakingResistor ? [{ y: 380, label: '煞車晶體導通 380 V', color: '--warn' }] : []),
  ]);
  busMarkers();

  function advance(dt: number): void {
    if (!(dt > 0)) return;
    const s = vfd.step({ runFwd: run, keypadRef: ref, reset: resetReq }, dt);
    resetReq = false;
    if (s.fault) run = false;                         // the run latch drops out on a drive fault
    line.setMotorRpm(s.motorRpm);
    const before = line.travel;
    for (const ev of line.step(dt)) {
      if (ev.type !== 'sensor' || ev.sensorId !== 'PE2' || !ev.blocked) continue;
      // Front edge at PE2: the box centre is in front of the pusher after this much more belt travel.
      const edge = line.travel - line.speed * (line.time - ev.time);
      if (++count % 3 === 0) fireAt.push(edge + (PUSH_X - PE2) + BOX / 2);
    }
    // Fire early enough for the stroke to finish as the box arrives (belt travel = encoder).
    if (fireAt.length && line.travel + line.speed * STROKE >= fireAt[0]) { fireAt.shift(); pusher.command = true; }
    else if (pusher.extended) pusher.command = false;
    angle += ((line.travel - before) / 0.05) * 0.6;   // slowed-down rotation marks on the motor symbol
    t += dt;

    while (logged < vfd.faultLog.length) {            // show the peak that caused the trip
      const rec = vfd.faultLog[logged++];
      fPlot.push(t, [Math.abs(rec.outputHz)]); iPlot.push(t, [rec.amps]); vPlot.push(t, [rec.dcBusVolts]);
    }
    fPlot.push(t, [Math.abs(s.outputHz)]); iPlot.push(t, [s.amps]); vPlot.push(t, [s.dcBusVolts]);

    if (stopAfter !== null) {
      if (s.status === 'running' && Number.isNaN(runningSince)) runningSince = t;
      if (s.fault || t - runningSince >= stopAfter) { run = false; stopAfter = null; }
    }
  }

  function refreshStatus(): void {
    const s = vfd.state;
    rCount.set(String(count)); rPushed.set(String(line.counts.pushed)); rPassed.set(String(line.counts.delivered));
    let msg = t < hintUntil ? hint : '';
    if (s.fault) {
      const info = describeVfdFault(s.fault);
      pill.set(`${info.code} ${info.name}`, 'danger');
      msg = `${info.meaning}常見原因：${info.causes[0]}。對策：${info.remedies.slice(0, 2).join('、')}。按 RESET 後再 RUN。`;
    } else {
      const label = { ready: '停止', accelerating: '加速中', running: '運轉中', decelerating: '減速中', fault: '' }[s.status];
      pill.set(`${label} ${Math.abs(s.outputHz).toFixed(1)} Hz · ${s.amps.toFixed(2)} A · ${s.dcBusVolts.toFixed(0)} V`, s.status === 'running' ? 'ok' : s.status === 'ready' ? 'muted' : 'warn');
    }
    if (faultNote.textContent !== msg) faultNote.textContent = msg;
  }
  for (let k = 0; k < 700; k++) advance(0.02);        // start with a running line and some history
  refreshStatus();

  const panel = controlPanel(host);
  const r = row(panel);
  button(r, { label: 'RUN ▶', variant: 'primary', onClick: () => { run = true; stopAfter = null; } });
  button(r, { label: 'STOP ■', onClick: () => { run = false; stopAfter = null; } });
  button(r, { label: 'RESET', onClick: () => { resetReq = true; } });
  const tBr = toggle(r, {
    label: '煞車電阻（P41）', value: cfg.brakingResistor,
    onChange: (v) => {
      // P41 is a stop-only parameter, exactly like on a real keypad.
      if (vfd.setParam('P41', v ? 1 : 0).ok) { cfg.brakingResistor = v; busMarkers(); chips.clear(); }
      else {
        tBr.set(cfg.brakingResistor, { silent: true });
        hint = 'P41 只能在停止時變更：先按 STOP，等輸出頻率降到 0 再切換。'; hintUntil = t + 6;
      }
    },
    title: '只能在停止時變更',
  });
  const sRef = slider(panel, { label: '頻率指令', min: 0, max: 60, step: 1, value: ref, unit: 'Hz', onInput: (v) => { ref = v; } });
  const sAcc = slider(panel, { label: '加速時間 P12', min: 0.3, max: 10, step: 0.1, value: cfg.accelS, unit: 's', onInput: (v) => { cfg.accelS = v; vfd.setParam('P12', v); chips.clear(); } });
  const sDec = slider(panel, { label: '減速時間 P13', min: 0.5, max: 15, step: 0.1, value: cfg.decelS, unit: 's', onInput: (v) => { cfg.decelS = v; vfd.setParam('P13', v); chips.clear(); } });

  /** Power-cycle the drive with new parameters, run up to 60 Hz and (optionally) press STOP 1.5 s later. */
  const scenario = (accelS: number, decelS: number, brakingResistor: boolean, thenStop: boolean) => () => {
    Object.assign(cfg, { accelS, decelS, brakingResistor });
    vfd = makeVfd(); logged = 0;
    fPlot.push(t, [NaN]); iPlot.push(t, [NaN]); vPlot.push(t, [NaN]);
    ref = 60; run = true; runningSince = NaN; stopAfter = thenStop ? 1.5 : null;
    sRef.set(60, { silent: true }); sAcc.set(accelS, { silent: true }); sDec.set(decelS, { silent: true });
    tBr.set(brakingResistor, { silent: true }); busMarkers();
  };
  const chips = presetChips(host, [
    { label: '減速 10 s：正常停止', apply: scenario(3, 10, false, true) },
    { label: '減速 2 s → OV', apply: scenario(3, 2, false, true) },
    { label: '減速 2 s＋煞車電阻', apply: scenario(3, 2, true, true) },
    { label: '加速 0.3 s → OC', apply: scenario(0.3, 10, false, false) },
  ], { label: '情境（重新上電後自動執行）' });
  note(host, '光電開關 PE2 數到每第 3 箱，就依輸送帶行程（編碼器）算好時機讓推桿 P1 伸出。負載慣量大、摩擦小：減速太快時回生能量會把直流母線充到 410 V 而跳 OV。');
  return () => { scene.destroy(); fPlot.destroy(); iPlot.destroy(); vPlot.destroy(); };
}

// ------------------------------------------------------------------ 3. batch tank

function batchCycle(host: HTMLElement): () => void {
  simTitle(host, '③ 批次攪拌槽：加料 → 攪拌 → 排料', 'BatchTank · checkBatch');
  const batch = new BatchTank({ area: 0.5, height: 1.2, flowA: 0.05, flowB: 0.05, drainFlow: 0.12 });
  const recipe: Recipe = { volumeA: 0.3, volumeB: 0.24, mixS: 4 };
  const STEPS = ['加入 A', '加入 B', '攪拌', '排料'];
  let stepNo = 0, stepT = 0, auto = true, shortMix = false, angle = 0, phase = 0, shown = 0;

  const [left, right] = split(host);
  const scene = new ProcessScene(left, {
    height: sceneHeight(left, 1.67, 300), world: { xmin: 0, xmax: 100, ymin: 0, ymax: 60 },
    onFrame(dt) {
      if (!(dt > 0)) return;
      stepT += dt;
      const next = (n: number) => { stepNo = n; stepT = 0; };
      // The sequence a PLC would run (at most one transition per scan). Step 0 = idle.
      if (!auto) { /* hold the present step with every output off */ }
      else if (stepNo === 0 && stepT >= 1.5) next(1);
      else if (stepNo === 1 && batch.switchOn('mid')) next(2);          // A until LSM (50 %)
      else if (stepNo === 2 && batch.switchOn('high')) next(3);         // B until LSH (90 %)
      else if (stepNo === 3 && stepT >= (shortMix ? 1 : recipe.mixS)) next(4);
      else if (stepNo === 4 && batch.empty && !batch.draining) next(0);
      batch.step({ valveA: auto && stepNo === 1, valveB: auto && stepNo === 2, agitator: auto && stepNo === 3, drain: auto && stepNo === 4 }, dt);
      if (batch.inputs.agitator) angle += dt * 7;
      phase += dt * 3;
      if (batch.batches.length > shown) {
        shown = batch.batches.length;
        const b = batch.batches[shown - 1], res = checkBatch(b, recipe);
        result.set(res.ok ? `批次 #${b.index} 合格` : `批次 #${b.index} 不合格`, res.ok ? 'ok' : 'danger');
        detail.textContent = `A ${b.volumeA.toFixed(3)} m³ · B ${b.volumeB.toFixed(3)} m³ · 攪拌 ${b.mixedS.toFixed(1)} s`
          + (res.ok ? '' : `　→ ${res.errors.map(describeBatchError).join('；')}`);
      }
    },
    draw(cv) {
      const i = batch.inputs;
      const colA = cssVar('--series-6', '#0891b2'), colB = cssVar('--series-5', '#7c3aed');
      const mixed = mixHex(colA, colB, 1 - batch.ratioA);
      drawPipe(cv, [[4, 54], [42, 54], [42, 46.5]], { flowing: i.valveA, phase, color: colA });
      drawPipe(cv, [[96, 54], [56, 54], [56, 46.5]], { flowing: i.valveB, phase, color: colB });
      drawPipe(cv, [[49, 13], [49, 8], [94, 8]], { flowing: batch.draining, phase, color: mixed });
      drawValve(cv, { x: 20, y: 54, open: i.valveA, label: 'A 閥' });
      drawValve(cv, { x: 78, y: 54, open: i.valveB, label: 'B 閥' });
      drawValve(cv, { x: 78, y: 8, open: i.drain, label: '排料閥' });
      drawTank(cv, {
        x: 36, y: 13, w: 26, h: 32, level: batch.fill, label: 'R-201', labelPos: 'bottom', liquid: mixed,
        agitator: { on: i.agitator, angle },
        switches: [{ at: 0.1, on: batch.switchOn('low'), label: 'LSL' }, { at: 0.5, on: batch.switchOn('mid'), label: 'LSM' }, { at: 0.9, on: batch.switchOn('high'), label: 'LSH' }],
      });
      STEPS.forEach((name, k) => drawLamp(cv, { x: 80, y: 42 - k * 7, on: auto && stepNo === k + 1, label: `${k + 1} ${name}` }));
      drawTag(cv, { x: 3, y: 39, align: 'left', label: 'A 累計', text: `${batch.volumeA.toFixed(3)} m³` });
      drawTag(cv, { x: 3, y: 27, align: 'left', label: 'B 累計', text: `${batch.volumeB.toFixed(3)} m³` });
      drawTag(cv, { x: 3, y: 15, align: 'left', label: '已攪拌', text: `${batch.mixedS.toFixed(1)} s`, tone: batch.mixing ? 'ok' : 'neutral' });
    },
  });

  note(right, `配方：A ${recipe.volumeA} m³（加到 LSM）、B ${recipe.volumeB} m³（加到 LSH），容許誤差 ±5 %，攪拌至少 ${recipe.mixS} s。`);
  const result = statusPill(right, { text: '尚未完成批次', tone: 'muted' });
  const detail = note(right, '第一批排空後，這裡會顯示 checkBatch() 的結果。');
  const panel = controlPanel(right);
  toggle(panel, { label: '自動循環', value: true, onChange: (v) => { auto = v; } });
  toggle(panel, { label: '故障注入：攪拌計時器設成 1 s', value: false, onChange: (v) => { shortMix = v; } });
  note(right, '每一批排空後，checkBatch() 會拿 BatchTank 記錄的 A／B 體積與實際攪拌時間和配方比對，課程可以用它判斷學員寫的順序控制對不對。');
  return () => scene.destroy();
}

// ------------------------------------------------------------------ 4. symbols

function symbols(host: HTMLElement): () => void {
  simTitle(host, '④ 其他圖形元件', 'processGraphics');
  let t = 0;
  const scene = new ProcessScene(host, {
    height: sceneHeight(host, 2.3, 250), world: { xmin: 0, xmax: 110, ymin: 0, ymax: 48 },
    onFrame(dt) { t += dt; },
    draw(cv) {
      const on = Math.floor(t / 3) % 2 === 0;                     // alternates every 3 s
      const tri = Math.abs(((t / 2) % 2) - 1);                    // 0…1…0 triangle wave
      const pos = Math.min(1, Math.max(0, tri * 1.6 - 0.3));
      drawPump(cv, { x: 10, y: 36, running: on, angle: on ? t * 6 : 0, label: on ? 'P-101 運轉' : 'P-101 停止' });
      drawMotor(cv, { x: 29, y: 36, running: !on, angle: on ? undefined : t * 5, label: 'M-102' });
      drawMotor(cv, { x: 45, y: 36, running: false, fault: true, label: '過載跳脫', shaft: 'none' });
      drawValve(cv, { x: 62, y: 36, open: on, label: '電磁閥' });
      drawValve(cv, { x: 80, y: 36, open: tri, actuator: 'pneumatic', label: `CV ${(tri * 100).toFixed(0)} %` });
      drawValve(cv, { x: 98, y: 36, open: !on, actuator: 'hand', fault: on, label: on ? '閥故障' : '手動閥' });
      drawCylinder(cv, { x: 3, y: 13, length: 13, position: pos, label: 'CY1' });
      drawHeater(cv, { x: 34, y: 13, w: 14, duty: tri, label: `加熱 ${(tri * 100).toFixed(0)} %` });
      drawGauge(cv, { x: 64, y: 15, r: 8.5, value: 2 + tri * 6, min: 0, max: 10, unit: 'bar', label: 'PI-103', zones: [{ from: 7, to: 10, color: '--danger' }] });
      drawSensorBeam(cv, { from: [84, 21], to: [97, 21], blocked: on, blockedAt: 0.55, label: 'PE' });
      drawLamp(cv, { x: 84, y: 9, on: 'blink', color: 'amber', label: '警報' });
      drawStackLight(cv, { x: 105.5, y: 4, red: !on, amber: 'blink', green: on });
    },
  });
  return () => scene.destroy();
}

const demo: DevDemo = {
  title: '製程模型與製程圖形',
  mount(host) {
    const teardowns = [levelLoop(host), vfdConveyor(host), batchCycle(host), symbols(host)];
    return () => { for (const t of teardowns) t(); };
  },
};
export default demo;
