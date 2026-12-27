import type { LessonContext } from '@/types';
import { controlPanel, legend, logConsole, select, simTitle, taskChecker, type Scene } from '@/ui';
import {
  Journey, LATENCY_GOAL_MS, LATENCY_SAMPLES, STAGES, stagesMs, sum, totalMs, withinBudget, worstStagesMs, type PublishRule,
} from './logic';
import { bars, counters, journeyView, message, type Segment } from './view';

const TOPIC = 'demo/plant1/filling/line1/conveyor/bottle_count';
const RULES: Record<string, { label: string; rule: PublishRule }> = {
  every5: { label: '固定每 5 s 發布', rule: { type: 'interval', everyS: 5 } },
  every1: { label: '固定每 1 s 發布', rule: { type: 'interval', everyS: 1 } },
  delta10: { label: '變化達 10 支才發布', rule: { type: 'change', delta: 10 } },
  delta1: { label: '一有變化就發布', rule: { type: 'change', delta: 1 } },
};
const COLORS = ['--series-6', '--series-4', '--series-3', '--series-1', '--series-5', '--series-2'];
const segments = (ms: number[]): Segment[] => ms.map((v, i) => ({ ms: v, color: COLORS[i] }));

/** Steps 5 and 6: from the PLC register to the dashboard, with the latency of every hop. */
function publishScene(initial: { poll: string; rule: string; warmUpS?: number }, title: string) {
  return (host: HTMLElement, ctx: LessonContext): Scene => {
    simTitle(host, title, '目標 < 1 秒');
    const model = new Journey({ pollS: Number(initial.poll), publish: RULES[initial.rule].rule });
    let turbo = 1;

    const view = journeyView(host, (dt) => {
      model.step(dt * turbo);
      if (turbo > 1 && model.finished.length >= LATENCY_SAMPLES && demo) { demo = false; turbo = Number(pace.value); }
      paint();
      check();
    });
    let demo = false;
    view.focus(['register', 'scada', 'cloud']);
    view.attach(model, {
      onMessage(m) {
        log.log(`${TOPIC}  {"value": ${m.value}}${m.repeat ? '  ← 值沒變' : ''}`, { t: `${m.t.toFixed(1)} s`, level: m.repeat ? 'muted' : 'rx' });
      },
    });

    const panel = controlPanel(host, { compact: true });
    const poll = select(panel, {
      label: 'SCADA 輪詢週期', value: initial.poll,
      options: ['0.2', '0.5', '1', '2', '5'].map((v) => ({ value: v, label: `${v} s` })),
      onChange: (v) => { model.configure({ pollS: Number(v) }); model.restartStats(); },
    });
    const rule = select(panel, {
      label: '閘道器發布條件', value: initial.rule,
      options: Object.entries(RULES).map(([value, r]) => ({ value, label: r.label })),
      onChange: (v) => { model.configure({ publish: RULES[v].rule }); model.restartStats(); },
    });
    const pace = select(panel, {
      label: '播放速度', value: '1', options: [{ value: '1', label: '1×' }, { value: '5', label: '5×（快轉）' }],
      onChange: (v) => { turbo = Number(v); },
    });

    const stack = bars(host, ['最近一支', '實測最慢', '理論最壞']);
    legend(host, STAGES.map((label, i) => ({ color: `var(${COLORS[i]})`, label })));
    const say = message(host);
    const count = counters(host, ['量到的瓶數', '送出的訊息', '其中值沒變']);
    const log = logConsole(host, { title: '儀表板收到的 MQTT 訊息', height: 92, maxLines: 60 });

    if (initial.warmUpS) model.step(initial.warmUpS); // something to look at right away

    function paint(): void {
      view.paint();
      const f = model.finished;
      const last = f[f.length - 1];
      const slowest = f.reduce((a, x) => (totalMs(x) > totalMs(a) ? x : a), last);
      const worst = worstStagesMs(model.cfg);
      stack.set([last ? segments(stagesMs(last)) : null, slowest ? segments(stagesMs(slowest)) : null, segments(worst)], 1200, LATENCY_GOAL_MS);
      count.set(0, String(f.length));
      count.set(1, String(model.messages));
      count.set(2, String(model.repeats));
      const w = Math.round(sum(worst));
      const top = worst.indexOf(Math.max(...worst));
      if (withinBudget(model)) say(`連續 ${f.length} 支都在 1 秒內更新，理論最壞 ${w} ms 也在目標內。`, 'ok');
      else if (sum(worst) < LATENCY_GOAL_MS) say(`理論最壞 ${w} ms，在目標內。還要實測 ${Math.max(0, LATENCY_SAMPLES - f.length)} 支來確認。`);
      else say(`理論最壞 ${w} ms，超過 1 秒。最長的一段是「${STAGES[top]}」，先從這裡改。`, 'warn');
    }

    // The recap starts from good settings, so just looking at it must not complete the task of step 5.
    const check = taskChecker(ctx, initial.warmUpS ? {} : { 'latency-budget': () => withinBudget(model) });

    return {
      destroy() { view.scene.destroy(); },
      onStep(i) { if (i === 5) view.focus([]); },
      solve() {
        poll.set('0.5');
        rule.set('delta1');
        demo = true;
        turbo = 6;
      },
    };
  };
}

export const latencyScene = publishScene({ poll: '1', rule: 'every5' }, '多久之後，儀表板才知道？');
export const recapScene = publishScene({ poll: '0.5', rule: 'delta1', warmUpS: 10 }, '整趟旅程的延遲堆疊');
