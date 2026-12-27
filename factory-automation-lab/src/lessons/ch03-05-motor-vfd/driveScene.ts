import type { LessonContext } from '@/types';
import { Vfd, type VfdInputs } from '@/sim/process';
import { button, configPanel, dataTable, el, row, simTitle, slider, taskChecker, toggle, type Scene } from '@/ui';
import { CW, decodeCommand, encodeStatus, hex4, REG, SW, syncRpm } from './logic';
import { beltView, conveyorLoad, driveStatus, FastForward, messageBox, paramTable } from './parts';

/** Steps 3 and 4: parameter list, keypad and PLC signals. The drive starts with factory settings. */
export function paramScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '設定 VFD1，讓 PLC 控制輸送帶', '控制端子已接好');
  const vfd = new Vfd({ load: conveyorLoad() });
  // Someone who opens step 4 directly finds the command sources already set.
  if (ctx.currentStep === 3) { vfd.setParam('P20', 1); vfd.setParam('P21', 1); }
  const inp: Partial<VfdInputs> = { runFwd: false, analogVolts: 3, keypadRef: 20, keypadRun: false };
  let armed = false, hold = 0, frame = 0;

  const view = beltView(host, vfd, (dt) => { advance(dt); if (++frame % 6 === 0) refresh(); });
  const status = driveStatus(host, vfd);
  const msg = messageBox(host);
  const panels = el('div', { class: 'mv-panels' });
  host.appendChild(panels);
  const plc = configPanel(panels, { title: 'PLC1 輸出', compact: true }).body;
  const tQ = toggle(plc, { label: 'Q0 → FWD（正轉）', onChange: (v) => { inp.runFwd = v; } });
  const sV = slider(plc, { label: 'AO0 → AI1', min: 0, max: 10, step: 0.1, value: 3, unit: 'V', onInput: (v) => { inp.analogVolts = v; } });
  const pad = configPanel(panels, { title: 'VFD1 操作面板', compact: true }).body;
  const r = row(pad);
  button(r, { label: 'RUN', small: true, onClick: () => { inp.keypadRun = true; } });
  button(r, { label: 'STOP', small: true, onClick: () => { inp.keypadRun = false; } });
  slider(pad, { label: '面板頻率', min: 0, max: 60, step: 1, value: 20, unit: 'Hz', onInput: (v) => { inp.keypadRef = v; } });
  const tFast = toggle(host, { label: '4 倍速', onChange: (v) => { view.scene.speed = v ? 4 : 1; } });
  tFast.el.title = '加減速很慢時，讓模擬時間走快一點';
  const table = paramTable(host, vfd, { active: 'motor' });

  const external = () => vfd.params.controlSource === 'terminal' && vfd.params.referenceSource === 'analog';
  const check = taskChecker(ctx, {
    // Q0 has to start the motor: it must have been at rest, with these sources and Q0 off, before.
    'set-sources': () => external() && armed && !!inp.runFwd && vfd.state.outputHz > 10,
    'run-at-45hz': () => external() && hold >= 2,
  });

  function advance(dt: number): void {
    const s = vfd.step(inp, dt);
    view.step(dt);
    if (!external()) armed = false;
    else if (!inp.runFwd && s.outputHz === 0) armed = true;
    hold = external() && s.status === 'running' && Math.abs(s.outputHz - 45) <= 0.5 ? hold + dt : 0;
    check();
  }

  function refresh(): void {
    status();
    const s = vfd.state, p = vfd.params;
    if (s.fault) msg.set(`變頻器跳脫 ${s.fault}。把運轉指令關掉，按「⟲ 重置模擬」恢復。`, 'danger');
    else if (inp.runFwd && p.controlSource !== 'terminal') msg.set('Q0 已經 ON，FWD 端子也有 24 V，但變頻器不理會它。想一想：現在是誰有權下運轉指令？', 'warn');
    else if (inp.keypadRun && p.controlSource !== 'keypad') msg.set('面板按了 RUN 也沒有用：運轉指令來源已經不是操作面板。', 'warn');
    else if (s.outputHz === 0 && s.referenceHz === 0 && (inp.runFwd || inp.keypadRun)) msg.set('運轉指令有了，但頻率指令是 0 Hz，馬達不會轉。頻率指令從哪裡來？');
    else if (external() && inp.runFwd && !armed) msg.set('Q0 原本就 ON，所以參數一改完馬達立刻轉了起來！把 Q0 關掉，等馬達停下來再啟動一次。', 'warn');
    else if (s.outputHz !== 0) msg.set(`頻率指令 ${Math.abs(s.referenceHz).toFixed(1)} Hz。目前同步轉速 ${syncRpm(Math.abs(s.outputHz)).toFixed(0)} rpm，馬達實際 ${s.motorRpm.toFixed(0)} rpm，差距就是轉差。`, s.status === 'running' ? 'ok' : '');
    else msg.set('馬達停止中。先試著打開 Q0，看馬達會不會轉。');
  }
  refresh();

  const ff = new FastForward(advance);
  let gone = false;
  return {
    destroy() { gone = true; ff.stop(); view.destroy(); },
    async solve(taskId) {
      tQ.set(false, { silent: true }); inp.runFwd = false; inp.keypadRun = false;
      await ff.run(() => vfd.state.status === 'ready' && vfd.state.outputHz === 0);
      if (gone) return;
      vfd.setParam('P20', 1); vfd.setParam('P21', 1); vfd.setParam('P22', 0); vfd.setParam('P23', 60);
      table.refresh(); table.show('P20');
      const volts = taskId === 'run-at-45hz' ? 7.5 : 5;
      sV.set(volts);
      advance(0.02);
      tQ.set(true, { silent: true }); inp.runFwd = true;
      await ff.run(() => (taskId === 'run-at-45hz' ? hold >= 2.1 : vfd.state.outputHz > 12));
    },
  };
}

/** Step 6: the same drive commanded through registers. */
export function commScene(host: HTMLElement): Scene {
  simTitle(host, '用暫存器控制同一台變頻器', 'Modbus RTU 站號 3');
  const vfd = new Vfd({ load: conveyorLoad(), params: { controlSource: 'fieldbus', referenceSource: 'fieldbus', accelS: 4, decelS: 6 } });
  let link = true, control = 0, reference = 3000, poll = 0, frame = 0;
  let cmd = decodeCommand(0, reference), back = encodeStatus(vfd.state);

  const view = beltView(host, vfd, (dt) => {
    // The master writes the command and reads the status five times a second.
    poll += dt;
    if (poll >= 0.2) { poll = 0; if (link) { cmd = decodeCommand(control, reference); back = encodeStatus(vfd.state); } }
    vfd.step(cmd, dt);
    view.step(dt);
    if (++frame % 6 === 0) refresh();
  });
  const status = driveStatus(host, vfd);
  const msg = messageBox(host);
  const plc = configPanel(host, { title: 'PLC1（主站）寫入的內容', compact: true }).body;
  const bits = row(plc);
  const bit = (label: string, mask: number) => toggle(bits, { label, onChange: (v) => { control = v ? control | mask : control & ~mask; } });
  bit('bit 0 運轉', CW.run); bit('bit 1 反轉', CW.reverse); bit('bit 2 故障重置', CW.reset);
  slider(plc, { label: '頻率給定', min: 0, max: 60, step: 0.5, value: 30, unit: 'Hz', onInput: (v) => { reference = Math.round(v * 100); } });
  toggle(plc, { label: '通訊線接著', value: true, onChange: (v) => { link = v; } });

  type Reg = { addr: string; name: string; value: string; text: string };
  const regs = dataTable<Reg>(host, {
    columns: [
      { key: 'addr', label: '位址' }, { key: 'name', label: '內容' }, { key: 'value', label: '原始值' }, { key: 'text', label: '意義' },
    ],
    rows: [],
  });
  paramTable(host, vfd, { active: 'command', highlight: ['P20', 'P21'] });

  function refresh(): void {
    status();
    const flags = [back.status & SW.running ? '運轉' : '停止', back.status & SW.reverse ? '反轉' : '', back.status & SW.atSpeed ? '到達頻率' : '', back.status & SW.fault ? '故障' : ''].filter(Boolean).join('、');
    regs.setRows([
      { addr: hex4(REG.control), name: '控制字（寫）', value: hex4(control), text: control & CW.run ? (control & CW.reverse ? '反轉運轉' : '正轉運轉') : '停止' },
      { addr: hex4(REG.reference), name: '頻率給定（寫）', value: String(reference), text: `${(reference / 100).toFixed(2)} Hz` },
      { addr: hex4(REG.status), name: '狀態字（讀）', value: hex4(back.status), text: link ? flags : `${flags}（舊值）` },
      { addr: hex4(REG.output), name: '輸出頻率（讀）', value: String(back.output), text: `${(back.output / 100).toFixed(2)} Hz${link ? '' : '（舊值）'}` },
    ]);
    const s = vfd.state;
    if (!link) msg.set(s.outputHz !== 0
      ? '通訊斷了，馬達卻照最後一次的指令繼續轉，PLC 已經停不了它。實機要設定通訊逾時的動作，例如逾時就停車。'
      : '通訊斷了：現在寫什麼變頻器都收不到，讀到的也只是舊值。', 'danger');
    else if (vfd.params.controlSource !== 'fieldbus' && control & CW.run) msg.set('控制字已經寫入，但 P20 不是「通訊」，變頻器不理會。', 'warn');
    else if (vfd.params.referenceSource !== 'fieldbus') msg.set('P21 不是「通訊」，頻率給定暫存器沒有作用。', 'warn');
    else msg.set('打開 bit 0 讓馬達運轉，再改頻率給定。運轉中把「通訊線接著」關掉，看看會發生什麼事。');
  }
  refresh();
  return { destroy() { view.destroy(); } };
}
