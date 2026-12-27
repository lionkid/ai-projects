import type { LessonContext } from '@/types';
import type { ImprovementKind } from '@/sim/production';
import { button, el, simTitle, statusPill, taskChecker, type Scene } from '@/ui';
import { ImprovementStudy, OPTIONS, ROUNDS, lowestFactor, pct, type ShiftData } from './logic';
import { shiftStrip, stripLegend } from './strip';

const points = (x: number): string => `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(1)}`;
const nameOf = (k: ImprovementKind): string => OPTIONS.find((o) => o.kind === k)!.name;
/** Full width of a gain bar, in OEE (0.12 = 12 points). */
const GAIN_SCALE = 0.12;

/** Step 4: rerun the same shift with each improvement, adopt the best one, then do it again. */
export function improveScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '同一個班次，換一個改善再跑一次');
  let study = new ImprovementStudy();
  let shown: { label: string; data: ShiftData } | null = null;
  const timers = new Set<number>();
  let generation = 0;
  const check = taskChecker(ctx, { 'pick-improvement': () => study.done });

  const head = el('div', { class: 'fa-inline' });
  host.appendChild(head);
  const roundPill = statusPill(head, { text: '' });
  const tiles = el('div', { class: 'l64-tiles' });
  const status = el('div', { class: 'l64-status', role: 'status' });
  const list = el('div', { class: 'l64-options' });
  host.append(tiles, status, list);
  const stripTitle = el('div', { class: 'l64-striptitle' });
  host.appendChild(stripTitle);
  const strip = shiftStrip(host, { rows: 1, label: '班次時間軸' });
  stripLegend(host);

  function setStatus(text: string, tone: '' | 'ok' | 'bad' = ''): void {
    status.textContent = text;
    status.className = `l64-status ${tone}`.trim();
  }

  function paint(): void {
    const b = study.base.result;
    roundPill.set(study.done ? '兩輪改善完成' : `第 ${study.adopted.length + 1} 輪，共 ${ROUNDS} 輪`, study.done ? 'ok' : 'accent');
    const low = lowestFactor(b);
    tiles.replaceChildren(...([['稼動率', b.availability], ['產能效率', b.performance], ['良率', b.quality], ['OEE', b.oee]] as const).map(([label, v]) =>
      el('div', { class: `l64-tile${label === low ? ' low' : ''}${label === 'OEE' ? ' total' : ''}` },
        el('span', {}, label === low ? `${label}（最低）` : label), el('b', {}, pct(v)))));
    list.replaceChildren(...OPTIONS.map((o) => {
      const t = study.trial(o.kind);
      const box = el('div', { class: `l64-option${study.done && study.adopted[ROUNDS - 1] === o.kind ? ' taken' : ''}`, 'data-kind': o.kind },
        el('div', { class: 'l64-optiontext' }, el('b', {}, o.name), el('span', {}, `${o.change}（${o.factor}）`)));
      const result = el('div', { class: 'l64-gain' });
      if (t) {
        result.append(
          el('span', { class: 'l64-gaintrack' }, el('span', { style: { width: `${Math.max(0, Math.min(1, t.gain / GAIN_SCALE)) * 100}%` } })),
          el('span', { class: 'l64-gainvalue' }, `OEE ${pct(t.data.result.oee)}（${points(t.gain)}）`));
      } else result.appendChild(el('span', { class: 'l64-gainvalue muted' }, '尚未試跑'));
      box.appendChild(result);
      const acts = el('div', { class: 'l64-acts' });
      button(acts, { label: '試跑', small: true, onClick: () => tryOut(o.kind) }).disabled = study.done;
      button(acts, { label: '採用', small: true, variant: 'primary', onClick: () => adopt(o.kind) }).disabled = !study.canDecide;
      box.appendChild(acts);
      return box;
    }));
    stripTitle.textContent = shown ? `時間軸：${shown.label}` : '時間軸：目前的產線';
    strip.draw((shown?.data ?? study.base).line);
  }

  function tryOut(kind: ImprovementKind): void {
    const t = study.run(kind);
    if (!t) return;
    shown = { label: `試跑「${nameOf(kind)}」`, data: t.data };
    const left = OPTIONS.filter((o) => !study.trial(o.kind)).length;
    setStatus(left ? `「${nameOf(kind)}」讓 OEE ${points(t.gain)} 個百分點。還有 ${left} 個方案沒試。` : '四個方案都試過了。比較長條，採用提升最多的那一個。');
    paint();
  }

  function adopt(kind: ImprovementKind): void {
    const missed = study.adopt(kind);
    if (missed === null) return;
    shown = null;
    if (missed > 0) {
      setStatus(`「${nameOf(kind)}」不是最有效的：另一個方案還能多 ${(missed * 100).toFixed(1)} 個百分點。這一輪重來，請重新試跑並比較。`, 'bad');
    } else if (study.done) {
      const path = study.baselines.map((x) => pct(x.result.oee)).join(' → ');
      setStatus(`OEE ${path}。先${nameOf(study.adopted[0])}、再${nameOf(study.adopted[1])}：最該改善的地方會換，每改善一次就要重新量一次。`, 'ok');
    } else {
      setStatus(`採用「${nameOf(kind)}」，OEE 變成 ${pct(study.base.result.oee)}。現在最低的是${lowestFactor(study.base.result)}：同一招還會最有效嗎？重新試跑四個方案。`, 'ok');
    }
    paint();
    check();
  }

  const wait = (ms: number): Promise<void> => new Promise((resolve) => {
    const id = window.setTimeout(() => { timers.delete(id); resolve(); }, ms);
    timers.add(id);
  });

  setStatus('先看哪個因子最低，猜猜哪個方案最有效，再逐一試跑。');
  paint();

  return {
    destroy() {
      generation++;
      timers.forEach((id) => window.clearTimeout(id));
    },
    async solve(taskId) {
      if (taskId !== 'pick-improvement') return;
      const mine = ++generation;
      study = new ImprovementStudy();
      shown = null;
      paint();
      while (!study.done) {
        for (const o of OPTIONS) {
          await wait(220);
          if (mine !== generation) return;
          tryOut(o.kind);
        }
        await wait(500);
        if (mine !== generation) return;
        // Compare the four results on screen and take the largest gain.
        adopt([...OPTIONS].sort((a, b) => study.trial(b.kind)!.gain - study.trial(a.kind)!.gain)[0].kind);
      }
    },
  };
}
