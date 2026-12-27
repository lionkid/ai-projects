import type { LessonContext } from '@/types';
import { DEFAULT_MOTOR, DolStarter, Vfd } from '@/sim/process';
import { button, controlPanel, createLoop, numberField, Plot2D, readout, row, simTitle, slider, taskChecker, type Scene } from '@/ui';
import { conveyorLoad, FastForward, messageBox } from './parts';

const RATED = DEFAULT_MOTOR.ratedAmps;
const WINDOW = 6;

/** Step 1: the same motor and load, started across the line and by the drive. */
export function compareScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '同一顆馬達，兩種啟動方式', 'M1 0.75 kW');
  const panel = controlPanel(host);
  const r = row(panel);
  button(r, { label: '▶ 直接啟動（接觸器 Q1）', variant: 'primary', onClick: () => startDol() });
  button(r, { label: '▶ 變頻器啟動（VFD1）', variant: 'primary', onClick: () => startVfd() });
  let accel = 4, target = 60;
  const sAcc = slider(panel, { label: '變頻器加速時間', min: 1, max: 5, step: 0.5, value: accel, unit: 's', onInput: (v) => { accel = v; } });
  const sHz = slider(panel, { label: '變頻器頻率', min: 20, max: 60, step: 1, value: target, unit: 'Hz', onInput: (v) => { target = v; } });

  const series = [{ name: '直接啟動', color: '--series-2' }, { name: '變頻器', color: '--series-1' }];
  const iPlot = new Plot2D(host, { title: '馬達電流（A）', series, xRange: [0, WINDOW], yRange: [0, 28], height: 170, legend: true });
  iPlot.setMarkers([{ y: RATED, label: `額定 ${RATED} A`, color: '--ok' }]);
  const nPlot = new Plot2D(host, { title: '馬達轉速（rpm）', xLabel: '啟動後的時間（s）', series, xRange: [0, WINDOW], yRange: [0, 2400], height: 180 });
  nPlot.setMarkers([{ y: 1800, label: '同步 1800 rpm', color: '--fg-muted' }]);

  const out = row(controlPanel(host));
  const pDol = readout(out, { label: '直接啟動峰值', unit: 'A', minWidth: '7ch' });
  const pVfd = readout(out, { label: '變頻器峰值', unit: 'A', minWidth: '7ch' });
  const answer = numberField(out, { label: '直接啟動的峰值是額定電流的幾倍？', value: 0, min: 0, max: 20, step: 0.1, unit: '倍', width: '9ch', onChange: () => { judge(); } });
  const msg = messageBox(host);
  msg.set('每按一次都會從靜止重新啟動。先按左邊，再按右邊，比較兩條曲線。');

  let dol: DolStarter | null = null, vfd: Vfd | null = null;
  let tDol = 0, tVfd = 0, peakDol = 0, peakVfd = 0, dolDone = false, vfdDone = false;

  function startDol(): void {
    dol = new DolStarter({ load: conveyorLoad() });
    tDol = 0; peakDol = 0; iPlot.setSeries(0, []); nPlot.setSeries(0, []);
  }
  function startVfd(): void {
    vfd = new Vfd({ load: conveyorLoad(), params: { controlSource: 'terminal', referenceSource: 'keypad', accelS: accel } });
    vfd.step({ runFwd: true, keypadRef: target }, 0);
    tVfd = 0; peakVfd = 0; iPlot.setSeries(1, []); nPlot.setSeries(1, []);
  }

  const answerOk = () => dolDone && vfdDone && Math.abs(answer.value - peakDol / RATED) <= 0.3;
  const check = taskChecker(ctx, { 'compare-start': answerOk });
  function judge(): void {
    if (!dolDone || !vfdDone) answer.setError('先讓兩種方式都啟動到穩定轉速');
    else if (!answerOk()) answer.setError(`再算一次：峰值電流 ÷ 額定電流 ${RATED} A`);
    else {
      answer.setError(null);
      msg.set(`答對了。直接啟動瞬間要 ${(peakDol / RATED).toFixed(1)} 倍額定電流，變頻器把頻率慢慢拉高，峰值只有 ${(peakVfd / RATED).toFixed(1)} 倍。`, 'ok');
    }
    check();
  }

  function advance(dt: number): void {
    // Small slices: the inrush is over within a few tenths of a second.
    for (let left = dt; left > 1e-9; left -= 0.01) {
      const h = Math.min(0.01, left);
      if (dol && tDol < WINDOW) {
        dol.step({ run: true }, h); tDol += h; peakDol = Math.max(peakDol, dol.amps);
        iPlot.push(tDol, [dol.amps]); nPlot.push(tDol, [dol.motorRpm]);
        if (dol.status === 'running' && !dolDone) { dolDone = true; msg.set('直接啟動不到 1 秒就到全速，電流也衝得最高。它的轉速固定，不能調。'); }
      }
      if (vfd && tVfd < WINDOW) {
        const s = vfd.step({}, h); tVfd += h; peakVfd = Math.max(peakVfd, s.amps);
        const gap = undefined as unknown as number;             // Plot2D skips undefined samples
        iPlot.push(tVfd, [gap, s.amps]); nPlot.push(tVfd, [gap, s.motorRpm]);
        if (s.status === 'running' && !vfdDone) { vfdDone = true; msg.set('變頻器沿著設定的斜率加速。改一下頻率或加速時間再啟動一次，曲線會跟著變。'); }
      }
    }
    pDol.set(dol ? peakDol.toFixed(1) : '–'); pVfd.set(vfd ? peakVfd.toFixed(1) : '–');
  }
  const loop = createLoop((dt) => advance(dt));
  loop.start();
  const ff = new FastForward(advance);

  return {
    destroy() { ff.stop(); loop.stop(); iPlot.destroy(); nPlot.destroy(); },
    async solve() {
      sAcc.set(4); sHz.set(60);
      startDol(); startVfd();
      await ff.run(() => dolDone && vfdDone && tVfd >= WINDOW);
      answer.set(Math.round((peakDol / RATED) * 10) / 10);
      judge();
    },
  };
}
