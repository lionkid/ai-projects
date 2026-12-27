/**
 * Steps 4–5: the conveyor with photo-eye B1.
 *   'count': a CTU counts boxes; the lamp must flash with every 6th box (preset and reset
 *            condition are the learner's job).
 *   'kick':  every third box is pushed off; the learner sets the delay and the pulse length.
 * The line and its controller advance in fixed 10 ms steps, so a test gives the same result at
 * every playback speed. Any change of the program restarts the test.
 */
import { button, readout, select, simTitle, slider, taskChecker } from '@/ui';
import type { Scene, SceneFactory } from '@/ui';
import { LadderView } from '@/ui/ladder';
import { ProcessScene, drawConveyor, drawLamp, drawTag } from '@/ui/processGraphics';
import { formatTimeLiteral } from '@/sim/plc';
import type { LadderProgram } from '@/sim/plc';
import {
  COUNT_EVERY_S, COUNT_TARGET, COUNT_TEST_BOXES, KICK_EVERY, KICK_EVERY_S, KICK_TEST_BOXES, LINE, LineSim, SCAN_MS,
  countProgram, countVerdict, kickProgram, kickVerdict, resetContact,
} from './logic';
import type { LineVerdict } from './logic';
import { boxStrip, ensureStyle, messageLine, opsRow, paramBox } from './widgets';

type Variant = 'count' | 'kick';

const BELT_W = 0.22;      // belt width in the drawing, m
const TOP = 0.42;         // upper edge of the drawing, m (tag captions need 25 px above the tag centre)

export function lineScene(variant: Variant): SceneFactory {
  return (host, ctx): Scene => {
    ensureStyle();
    const isCount = variant === 'count';
    const total = isCount ? COUNT_TEST_BOXES : KICK_TEST_BOXES;
    simTitle(host, isCount ? '數箱子：每滿 6 箱亮一次燈' : '每第 3 箱推出去', `帶速 ${LINE.speed} m/s`);

    let pv = 4;
    let delayS = 0.5, pulseS = 0.1;
    let program: LadderProgram = isCount ? countProgram(pv) : kickProgram(delayS * 1000, pulseS * 1000);
    const options = (): { program: LadderProgram; everyS: number; pusher: boolean } =>
      ({ program, everyS: isCount ? COUNT_EVERY_S : KICK_EVERY_S, pusher: !isCount });
    let sim = new LineSim(options());
    let verdict: LineVerdict = { done: false, ok: false, reason: '' };
    let passed = false;
    let acc = 0;

    const scene = new ProcessScene(host, {
      aspect: 3.2,
      margin: 0.02,
      world: { xmin: -0.1, xmax: LINE.lengthM + 0.2, ymin: -0.2, ymax: TOP },
      maxDt: 0.05,
      onFrame(dt) {
        acc += dt * 1000;
        let n = Math.min(400, Math.floor(acc / SCAN_MS));
        acc -= n * SCAN_MS;
        if (acc > SCAN_MS) acc = 0;
        while (n-- > 0) {
          sim.step();
          if (!verdict.done) {
            verdict = isCount ? countVerdict(sim) : kickVerdict(sim);
            if (verdict.done) {
              passed = verdict.ok;
              if (scene.speed > 4) { scene.speed = 1; speedSel.set('1', { silent: true }); }
            }
          }
        }
        refresh();
        check();
      },
      draw(cv) {
        const line = sim.conveyor;
        drawConveyor(cv, {
          x: 0, y: 0, length: LINE.lengthM, width: BELT_W, beltPhase: line.travel, running: true,
          items: line.items,
          sensors: [{ x: LINE.sensorX, blocked: line.sensor('B1').blocked, label: 'B1' }],
          pusher: sim.hasPusher ? line.pushers.map((p) => ({ x: p.x, extension: p.extension, widthM: p.widthM })) : undefined,
        });
        // Box numbers on the faces towards the viewer.
        for (const it of line.items) {
          cv.text([it.x + it.lengthM / 2 + 0.09 * BELT_W, 0.08 * BELT_W + 0.225 * BELT_W], String(it.id), {
            font: `700 11px ${getComputedStyle(document.body).fontFamily}`, color: '--fg',
          });
        }
        const px = 1 / cv.scale;
        if (isCount) {
          drawLamp(cv, { x: LINE.sensorX + 0.55, y: TOP - 16 * px, on: sim.plc.getOutput('FullLamp') === true, color: 'amber', label: '滿箱燈', labelPos: 'right' });
          drawTag(cv, { x: LINE.sensorX - 0.2, y: TOP - 28 * px, label: 'C1.CV', text: `${sim.cv} / ${pv}`, tone: sim.plc.tags.bool('C1.Q') ? 'warn' : 'neutral' });
        } else {
          drawTag(cv, { x: LINE.sensorX - 0.2, y: TOP - 28 * px, label: 'C1.CV', text: `${sim.cv} / ${KICK_EVERY}` });
          drawTag(cv, { x: LINE.pusherX + 0.42, y: TOP - 28 * px, label: 'Y2 推桿', text: sim.plc.getOutput('Pusher') === true ? '伸出' : '縮回', tone: sim.plc.getOutput('Pusher') === true ? 'ok' : 'neutral' });
        }
      },
    });

    const strip = boxStrip(host, {
      label: isCount ? '通過 B1 的箱子' : '12 箱測試',
      count: total,
      targets: (n) => n % (isCount ? COUNT_TARGET : KICK_EVERY) === 0,
    });

    const ops = opsRow(host);
    button(ops, { label: '⟲ 重新測試', small: true, onClick: () => restart('重新開始測試。') });
    const speedSel = select<'1' | '4'>(ops, {
      options: [{ value: '1', label: '速度 1×' }, { value: '4', label: '速度 4×' }],
      value: '1',
      onChange: (v) => { scene.speed = Number(v); },
    });
    const seenOut = readout(ops, { label: '已通過 B1', unit: '箱', minWidth: '1.6em' });

    const params = paramBox(host, isCount ? '計數器 C1 的參數（改了會重新測試）' : '計時器的參數（改了會重新測試）');
    const pvSlider = isCount ? slider(params, {
      label: 'C1 的 PV', min: 2, max: 10, step: 1, value: pv, format: (v) => String(v),
      onInput: (v) => { pv = v; rebuild(); },
    }) : null;
    const delaySlider = isCount ? null : slider(params, {
      label: 'T1 延遲（PT）', min: 0, max: 3, step: 0.1, value: delayS, format: (v) => formatTimeLiteral(Math.round(v * 1000)),
      onInput: (v) => { delayS = v; rebuild(); },
    });
    const pulseSlider = isCount ? null : slider(params, {
      label: 'T2 脈波（PT）', min: 0.1, max: 2, step: 0.1, value: pulseS, format: (v) => formatTimeLiteral(Math.round(v * 1000)),
      onInput: (v) => { pulseS = v; rebuild(); },
    });

    const view = new LadderView(host, {
      program, tags: sim.plc.tags, editable: isCount ? 'slots' : false,
      tagChoices: { contacts: ['BoxAtB1', 'C1.Q', 'T1.Q', 'FullLamp'] },
      onEdit(p) { program = p; restart('程式已更新，重新測試。'); },
    });
    const msg = messageLine(host, isCount
      ? '現在的程式：數到 4 箱燈亮一下，之後再也不亮了。為什麼？'
      : '推桿在第 3 箱到 B1 後 0.5 s 就動作，而且只出 0.1 s 的脈波。看看發生什麼事。');

    /** Build the program again from the controls, keeping the learner's reset contact. */
    function rebuild(): void {
      if (isCount) {
        const c = resetContact(program);
        program = countProgram(pv, c && c.tag ? { tag: c.tag, mode: c.mode } : null);
      } else program = kickProgram(Math.round(delayS * 1000), Math.round(pulseS * 1000));
      view.setProgram(program);
      restart('參數已下載，重新測試。');
    }

    function restart(text: string): void {
      sim = new LineSim(options());
      verdict = { done: false, ok: false, reason: '' };
      passed = false;
      acc = 0;
      view.setOptions({ tags: sim.plc.tags });
      strip.reset();
      msg.set(text);
    }

    function refresh(): void {
      view.setTrace(sim.plc.lastTrace);
      seenOut.set(String(sim.seen));
      if (isCount) {
        for (let n = 1; n <= total; n++) {
          const lit = sim.lampRises.includes(n);
          const due = n % COUNT_TARGET === 0;
          strip.set(n, n > sim.seen ? '' : lit ? (due ? 'ok' : 'bad') : due && sim.seen > n ? 'bad' : 'seen', lit ? '💡' : '');
        }
      } else {
        for (let n = 1; n <= total; n++) {
          const fate = sim.fates.get(n);
          const due = n % KICK_EVERY === 0;
          const stuck = sim.held.has(n);
          strip.set(n, !fate ? (stuck ? 'bad' : n <= sim.seen ? 'seen' : '') : (fate === 'pushed') === due && !stuck ? 'ok' : 'bad', fate === 'pushed' ? '↓' : '');
        }
      }
      if (verdict.done) {
        if (verdict.ok) {
          msg.set(isCount
            ? '第 6 箱和第 12 箱各亮一次燈，C1 每次都自動歸零重數。完成。'
            : '12 箱裡第 3、6、9、12 箱被推出，其他箱子都沒被碰到。完成。', 'ok');
        } else msg.set(verdict.reason, 'warn');
      }
    }

    const check = taskChecker(ctx, isCount ? { 'count-boxes': () => passed } : { 'kick-every-third': () => passed });

    return {
      destroy() {
        scene.destroy();
        view.destroy();
      },
      solve(taskId) {
        if (taskId === 'count-boxes' && isCount) {
          pv = COUNT_TARGET;
          pvSlider?.set(pv, { silent: true });
          program = countProgram(pv, { tag: 'C1.Q' });
          view.setProgram(program);
          restart('PV 改成 6，並用 C1.Q 把計數器自己歸零：數滿的那一次掃描就重新開始。');
          speedSel.set('1', { silent: true });
          scene.speed = 10;
        } else if (taskId === 'kick-every-third' && !isCount) {
          delayS = 1.7; pulseS = 0.4;
          delaySlider?.set(delayS, { silent: true });
          pulseSlider?.set(pulseS, { silent: true });
          program = kickProgram(1700, 400);
          view.setProgram(program);
          restart('延遲 1.7 s（箱子中心走到推桿前要 2.0 s，氣缸伸出要 0.25 s），脈波 0.4 s。');
          speedSel.set('1', { silent: true });
          scene.speed = 20;
        }
      },
    };
  };
}
