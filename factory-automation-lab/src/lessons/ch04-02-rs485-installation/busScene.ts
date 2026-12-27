import type { LessonContext } from '@/types';
import { clear, controlPanel, el, legend, note, Plot2D, readout, select, simTitle, slider, taskChecker, type ReadoutHandle, type Scene, type SceneFactory } from '@/ui';
import { describeIssue, idleState, RS485, simulateWaveform } from '@/sim/serial';
import type { TransactionStatus } from '@/sim/modbus';
import { busDiagram, type NodeTone } from './busDiagram';
import {
  analyze, BAUD_CHOICES, BIAS_CHOICES, buildSegment, BusPoller, CLEAN_ROUNDS_NEEDED, IDLE_MIN_V, initialInstall, installOk,
  NODE_IDS, polarityConsistent, ruleOfThumbLengthM, SLAVE_IDS, visibleIssues, type Install, type NodeId, type ScenarioKey,
} from './logic';
import './lesson.css';

const TASK: Record<ScenarioKey, string> = {
  polarity: 'fix-polarity', termination: 'terminate-ends', bias: 'add-bias', distance: 'pick-baud',
};
const TITLE: Record<ScenarioKey, string> = {
  polarity: '有一台不通：找出接反的那一台',
  termination: '高速匯流排：反射與終端電阻',
  bias: '沒人說話時，線上是幾伏特',
  distance: '主幹 900 m，鮑率能開多快',
};
const ROUND_MS = 600;
const SOLVE_ROUND_MS = 250;
const PATTERN = [0, 1, 0, 1, 1, 0, 0, 1];
type SwitchField = 'swapped' | 'termination' | 'bias';
const SWITCH: Record<ScenarioKey, { field: SwitchField; on: string; off: string; name: string } | null> = {
  polarity: { field: 'swapped', on: 'A／B 已對調', off: 'A／B 照標示', name: '對調 A／B' },
  termination: { field: 'termination', on: '終端 開', off: '終端 關', name: '終端電阻' },
  bias: { field: 'bias', on: '偏壓 開', off: '偏壓 關', name: '偏壓' },
  distance: null,
};
const STATUS_TEXT: Partial<Record<TransactionStatus, string>> = { ok: '正常', timeout: '逾時' };

/**
 * Steps 3–6: one bus, four starting points. The gateway keeps polling the three slaves through
 * the simulated segment; every change of the installation restarts the statistics.
 */
export function busScene(key: ScenarioKey): SceneFactory {
  return (host: HTMLElement, ctx: LessonContext): Scene => {
    let inst: Install = initialInstall(key);
    let poller = new BusPoller(inst);
    let probe: NodeId = key === 'termination' ? 'PM1' : 'VFD1';
    let timers: number[] = [];
    let ticker = 0;
    const clearTimers = (): void => { timers.forEach((t) => window.clearTimeout(t)); timers = []; };

    const check = taskChecker(ctx, { [TASK[key]]: () => installOk(key, inst) && poller.stable });

    simTitle(host, TITLE[key]);

    // ---------------------------------------------------------- drawing and one column per device
    const bus = el('div', { class: 'ch0402-panel' });
    host.appendChild(bus);
    const diagram = busDiagram(bus);
    const cols = el('div', { class: 'ch0402-cols' });
    bus.appendChild(cols);
    const sw = SWITCH[key];
    const cells = NODE_IDS.map((id) => {
      const btn = sw ? el('button', {
        type: 'button', class: 'ch0402-switch', dataset: { node: id }, 'aria-label': `${id} ${sw.name}`,
        onClick: () => { userEdit(); inst = { ...inst, [sw.field]: { ...inst[sw.field], [id]: !inst[sw.field][id] } }; changed(); },
      }) : null;
      const status = el('span', { class: 'fa-pill muted' });
      const count = el('span', { class: 'count' });
      const volts = el('span', { class: 'count' });
      cols.appendChild(el('div', {}, btn, status, count, key === 'polarity' ? volts : null));
      return { id, btn, status, count, volts };
    });

    if (key !== 'polarity') note(bus, 'PM1 的 A／B 標示與別台相反，已經對調接好（圖上交叉處）。');

    // ---------------------------------------------------------- settings
    const panel = controlPanel(host, { compact: true });
    const lengthSlider = key === 'distance' ? slider(panel, {
      label: '主幹長度', min: 100, max: 1200, step: 50, value: inst.lengthM, unit: 'm',
      onInput: (v) => { userEdit(); inst = { ...inst, lengthM: v }; changed(); },
    }) : null;
    const baudSelect = BAUD_CHOICES[key].length > 1 ? select(panel, {
      label: '鮑率（全部設備一起改）', value: String(inst.baud), options: BAUD_CHOICES[key].map((b) => ({ value: String(b), label: `${b} bit/s` })),
      onChange: (v) => { userEdit(); inst = { ...inst, baud: Number(v) }; changed(); },
    }) : null;
    const biasSelect = key === 'bias' ? select(panel, {
      label: '偏壓電阻（上拉、下拉各一顆）', value: String(inst.biasOhm), options: BIAS_CHOICES.map((b) => ({ value: String(b), label: `${b} Ω` })),
      onChange: (v) => { userEdit(); inst = { ...inst, biasOhm: Number(v) }; changed(); },
    }) : null;
    const probeSelect = key === 'termination' ? select<NodeId>(panel, {
      label: '示波器量哪一台', value: probe, options: NODE_IDS.map((id) => ({ value: id, label: id })),
      onChange: (v) => { probe = v; drawScope(); },
    }) : null;

    const message = el('div', { class: 'ch0402-feedback', role: 'status' });
    host.appendChild(message);

    const readouts = el('div', { class: 'ch0402-readouts' });
    const out: Record<string, ReadoutHandle> = {};
    if (key !== 'polarity') {
      host.appendChild(readouts);
      if (key !== 'distance') out.idle = readout(readouts, { label: '閒置差動電壓', unit: 'mV' });
      if (key === 'termination') out.drive = readout(readouts, { label: '發送時穩態電壓', unit: 'V' });
      if (key === 'distance') out.limit = readout(readouts, { label: '此鮑率的經驗上限', unit: 'm' });
      if (key !== 'bias') out.bit = readout(readouts, { label: '一個位元', unit: 'µs' });
      if (key !== 'bias') out.trip = readout(readouts, { label: '訊號來回一趟', unit: 'µs' });
    }

    // ---------------------------------------------------------- oscilloscope
    const zoom = key === 'bias';
    let scope: Plot2D | null = null;
    const scopeTitle = el('div', { class: 'ch0402-heading' });
    if (key !== 'polarity') {
      const box = el('div', { class: 'ch0402-panel' }, scopeTitle);
      host.appendChild(box);
      scope = new Plot2D(box, {
        series: zoom ? [{ name: 'B − A', color: '--accent' }] : [{ name: '理想', color: '--fg-muted', dash: [3, 3], width: 1 }, { name: 'B − A', color: '--accent' }],
        yRange: zoom ? [-0.6, 0.6] : key === 'termination' ? [-10, 10] : [-3, 3], height: 170, legend: false,
      });
      scope.setMarkers([RS485.RECEIVER_THRESHOLD_V, -RS485.RECEIVER_THRESHOLD_V].map((y) => ({
        y, color: '--warn', dash: [4, 3],
      })));
      legend(box, [
        { color: 'var(--accent)', label: 'B − A（V）' }, ...(zoom ? [] : [{ color: 'var(--fg-muted)', label: '理想波形' }]), { color: 'var(--warn)', label: '門檻 ±200 mV' },
      ]);
      if (zoom) note(box, '縱軸只放大 ±0.6 V，所以發送中的位元會超出畫面。看右半段：發送結束後，線路停在哪裡。橫軸單位是位元。');
      if (key === 'termination') note(box, '橫軸單位是位元。模擬沒有計入收發器的保護二極體，實際的過衝會被削掉一些。');
      if (key === 'distance') note(box, '橫軸單位是位元。經驗上限 ≈ 10⁸ ÷ 鮑率（公尺），最多 1200 m；這是經驗值，實際還要看線材與設備手冊。');
    } else {
      note(host, '「量到」是線路閒置時，用三用電表在該設備端子上量的 V(B) − V(A)：紅棒接它標示的 B、黑棒接 A。');
    }

    function drawScope(): void {
      if (!scope) return;
      scopeTitle.textContent = zoom ? '示波器：GW1 發送結束之後，在 VFD1 量到的差動電壓' : `示波器：GW1 發送，在 ${probe} 量到的差動電壓`;
      const bits = zoom ? [0, 1, 0] : PATTERN;
      const w = simulateWaveform(buildSegment(inst), 'GW1', probe, bits, { samplesPerBit: 48, idleBefore: 1, idleAfter: zoom ? 6 : 1 });
      const x = Array.from(w.t, (t) => t / w.bitTimeS);
      scope.setXY(zoom ? 0 : 1, x, w.v);
      scope.setRanges([x[0], x[x.length - 1]]);
      if (!zoom) {
        const lag = w.delayS / w.bitTimeS;
        const px: number[] = [];
        const py: number[] = [];
        bits.forEach((b, i) => { px.push(i + lag, i + 1 + lag); py.push(b ? 2 : -2, b ? 2 : -2); });
        scope.setXY(0, px, py);
      }
    }

    // ---------------------------------------------------------- texts
    function feedback(): { tone: string; lines: string[] } {
      const failing = SLAVE_IDS.filter((id) => poller.stats[id].timeout + poller.stats[id].error > 0);
      const done = installOk(key, inst) && poller.stable;
      if (key === 'polarity') {
        if (!poller.rounds) return { tone: '', lines: ['開始輪詢……'] };
        if (polarityConsistent(inst)) return { tone: 'ok', lines: [done ? '每一台的極性都一致，三台從站連續多輪都有回應。' : '三台都有回應了，再觀察幾輪。'] };
        if (failing.length === 1) return { tone: 'danger', lines: [`只有 ${failing[0]} 一直逾時，其他兩台正常：主幹和主站沒問題，要查的是單一一台。`] };
        return { tone: 'danger', lines: [`${failing.join('、')} 都逾時：多台同時不通，代表極性和主站不同的不只一台，或是主站自己接反了。`] };
      }
      const issues = visibleIssues(key, analyze(inst).issues);
      if (issues.length) {
        const seen = new Set<string>();
        const lines = issues.filter((i) => !seen.has(i.code) && seen.add(i.code)).slice(0, 2).map((i) => {
          const d = describeIssue(i);
          return `${d.title}：${d.text}`;
        });
        if (poller.rounds >= 2 && !failing.length) lines.unshift('目前每一輪都通，但能通不代表裝對了：');
        return { tone: failing.length ? 'danger' : 'warn', lines };
      }
      if (key === 'distance' && !installOk(key, inst)) {
        return { tone: '', lines: [inst.lengthM === 900 ? '這個鮑率在 900 m 是可靠的，但還不是最快的選擇。' : '這個組合在經驗範圍內。任務的條件是主幹 900 m。'] };
      }
      const good: Record<Exclude<ScenarioKey, 'polarity'>, string> = {
        termination: '波形乾淨、診斷沒有警告：兩端的電阻把能量吸收掉了。',
        bias: '閒置差動電壓超過 200 mV，沒有人發送時接收器也讀得到明確的 1。',
        distance: '900 m 在這個鮑率的經驗範圍內，再快一級就超過了。',
      };
      return { tone: 'ok', lines: [good[key], ...(done ? [] : ['再觀察幾輪通訊。'])] };
    }

    function paint(): void {
      const tone: Partial<Record<NodeId, NodeTone>> = {};
      for (const c of cells) {
        const s = poller.stats[c.id];
        if (c.btn && sw) {
          const on = inst[sw.field][c.id];
          c.btn.textContent = on ? sw.on : sw.off;
          c.btn.setAttribute('aria-pressed', String(on));
        }
        if (!s) {
          c.status.textContent = '主站';
          c.count.textContent = poller.stable ? `連續 ${CLEAN_ROUNDS_NEEDED}+ 輪全通` : `連續 ${poller.cleanStreak} 輪全通`;
        } else {
          const total = s.ok + s.timeout + s.error;
          const state = s.last === null ? 'muted' : s.last === 'ok' ? 'ok' : 'danger';
          c.status.className = `fa-pill ${state}`;
          c.status.textContent = s.last === null ? '等待' : STATUS_TEXT[s.last] ?? '亂碼';
          c.count.textContent = `失敗 ${total ? Math.round((100 * (total - s.ok)) / total) : 0} %`;
          tone[c.id] = s.last === null ? 'idle' : s.last === 'ok' ? 'ok' : 'bad';
        }
        if (key === 'polarity') {
          // Seen at the device's own labels: PM1's print is reversed until its wires are swapped.
          const mv = Math.round(idleState(buildSegment(inst), c.id).voltage * 1000);
          c.volts.textContent = `量到 ${mv > 0 ? '+' : mv < 0 ? '−' : ''}${Math.abs(mv)} mV`;
        }
      }
      diagram.draw({ inst, tone });
      const f = feedback();
      message.className = `ch0402-feedback ${f.tone}`;
      clear(message);
      message.append(...f.lines.map((l) => el('div', {}, l)));
    }

    function changed(): void {
      poller = new BusPoller(inst);
      const a = analyze(inst);
      out.idle?.set(String(Math.round(a.idleVoltage * 1000)));
      out.drive?.set(a.driveVoltage.toFixed(2));
      out.limit?.set(String(Math.round(ruleOfThumbLengthM(inst.baud))));
      out.bit?.set((a.bitTimeS * 1e6).toFixed(a.bitTimeS < 1e-5 ? 2 : 1));
      out.trip?.set((2 * a.propagationDelayS * 1e6).toFixed(1));
      if (key === 'bias') out.idle.el.classList.toggle('ch0402-low', a.idleVoltage < IDLE_MIN_V);
      drawScope();
      paint();
    }

    function tick(): void { poller.round(); paint(); check(); }
    function run(ms: number): void { window.clearInterval(ticker); ticker = window.setInterval(tick, ms); }
    /** The learner takes over from a running demonstration. */
    function userEdit(): void { if (timers.length) { clearTimers(); run(ROUND_MS); } }

    /** Bring the controls in line with an installation set by the program. */
    function apply(next: Install): void {
      inst = next;
      lengthSlider?.set(inst.lengthM, { silent: true });
      baudSelect?.set(String(inst.baud), { silent: true });
      biasSelect?.set(String(inst.biasOhm), { silent: true });
      changed();
    }

    changed();
    run(ROUND_MS);

    return {
      destroy() { clearTimers(); window.clearInterval(ticker); scope?.destroy(); },
      solve(taskId) {
        if (taskId !== TASK[key]) return;
        clearTimers();
        const start = initialInstall(key);
        const steps: Record<ScenarioKey, Install[]> = {
          polarity: [{ ...start, swapped: { ...start.swapped, PM1: true } }],
          termination: [
            { ...start, termination: { ...start.termination, GW1: true } },
            { ...start, termination: { ...start.termination, GW1: true, VFD1: true } },
          ],
          bias: [
            { ...start, bias: { ...start.bias, GW1: true } },
            { ...start, bias: { ...start.bias, GW1: true }, biasOhm: 560 },
          ],
          distance: [{ ...start, baud: 115200 }, { ...start, baud: 57600 }],
        };
        apply(start);
        run(SOLVE_ROUND_MS);
        probe = key === 'termination' ? 'PM1' : 'VFD1';
        probeSelect?.set(probe, { silent: true });
        steps[key].forEach((s, i) => timers.push(window.setTimeout(() => apply(s), 700 * (i + 1))));
        timers.push(window.setTimeout(() => { timers = []; run(ROUND_MS); }, 700 * steps[key].length + 1600));
      },
    };
  };
}
