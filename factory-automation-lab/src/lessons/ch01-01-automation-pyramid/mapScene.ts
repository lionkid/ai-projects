import type { LessonContext } from '@/types';
import { button, clear, el, legend, note, simTitle, taskChecker, type Scene } from '@/ui';
import { buildPlant } from './plant';
import { HUNT, Hunt, LINKS, deviceOf, levelOf, type LevelId } from './logic';

/** Level that the text of steps 1–4 is about (`null`: the overview). */
const STEP_FOCUS: (LevelId | null)[] = [null, 'l0', 'l1', 'l2'];
/** The questions belong to the task of step 3 and stay visible afterwards. */
const HUNT_FROM_STEP = 2;

/**
 * Steps 1–4: the bottling line drawn as a pyramid. Bands, devices and cables explain themselves
 * when clicked; from step 3 on the learner answers five "which level does this?" questions by
 * picking a band and confirming it.
 */
export function mapScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '瓶裝水充填線 Line 1', '五個層級');
  const cols = el('div', { class: 'l11-cols' });
  host.appendChild(cols);
  const plant = buildPlant(cols, { ariaLabel: '充填線的自動化金字塔', onLevel: showLevel, onDevice: showDevice, onLink: showLink });
  const huntBox = el('div', { class: 'l11-hunt' });
  const info = el('div', { class: 'l11-info is-empty' }, el('p', {}, '點圖上的任何一層（色帶）、設備或連線，這裡會說明它是誰、多快要反應、用什麼通訊。'));
  cols.appendChild(el('div', { class: 'l11-side' }, huntBox, info));
  legend(host, [
    { color: 'var(--fg-muted)', label: '乙太網路' },
    { color: 'var(--wire-data)', label: 'RS-485 串列' },
    { color: 'var(--wire-hot)', label: '硬接線（24 V、4–20 mA、動力線）' },
  ]);
  note(host, '愈上層管得愈廣、反應愈慢；愈下層愈靠近機器、反應愈快。');

  const timers: number[] = [];
  const later = (ms: number, fn: () => void): void => { timers.push(window.setTimeout(fn, ms)); };
  const stopTimers = (): void => { timers.forEach((t) => window.clearTimeout(t)); timers.length = 0; };

  /** The level the learner is looking at: a band, or the band of the selected device. */
  let level: LevelId | null = null;
  const hunt = new Hunt();
  let huntVisible = false;
  let feedback: { text: string; tone: '' | 'ok' | 'bad' } = { text: '', tone: '' };
  let demonstrated = false;
  const check = taskChecker(ctx, { 'explore-levels': () => hunt.done });

  function card(title: string, sub: string, rows: [string, string][]): void {
    info.className = 'l11-info';
    info.replaceChildren(
      el('div', { class: 'l11-info-head' }, el('b', {}, title), el('span', {}, sub)),
      el('dl', {}, rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
    );
  }

  function showLevel(id: LevelId): void {
    level = id;
    const l = levelOf(id);
    card(l.name, `時間尺度：${l.time}`, [['有誰', l.who], ['做什麼', l.job], ['多快', l.speed], ['說什麼', l.talk]]);
    paintHunt();
  }

  function showDevice(id: string): void {
    const d = deviceOf(id);
    if (!d) return;
    level = d.level;
    card(d.label, `${d.role} · ${levelOf(d.level).name}`, [['做什麼', d.does], ['多快', d.speed], ['怎麼連', d.talk]]);
    paintHunt();
  }

  function showLink(id: string): void {
    const l = LINKS.find((x) => x.id === id);
    if (!l) return;
    level = null;
    card(`${deviceOf(l.a)?.label} ↔ ${deviceOf(l.b)?.label}`, l.medium, [['傳什麼', l.what]]);
    paintHunt();
  }

  function paintHunt(): void {
    huntBox.style.display = huntVisible ? '' : 'none';
    clear(huntBox);
    const line = el('div', { class: `l11-hunt-feedback ${feedback.tone}`, role: 'status' }, feedback.text);
    if (hunt.done) {
      huntBox.className = 'l11-hunt is-done';
      huntBox.append(
        el('div', { class: 'l11-hunt-count' }, `找找看 ${hunt.total} / ${hunt.total}`),
        el('div', { class: 'l11-hunt-q' }, demonstrated ? '示範完成：依序選了 L3、L0、L2、L4、L1。每一題的理由都寫在該層的「做什麼」與「多快」裡。' : '五題都答對了：你已經知道每一層在忙什麼。'),
        line,
      );
      return;
    }
    huntBox.className = 'l11-hunt';
    const actions = el('div', { class: 'fa-inline' });
    const b = button(actions, { label: level ? `就是 ${levelOf(level).name}` : '先在圖上點一層', variant: 'primary', small: true, onClick: answer });
    b.disabled = level === null;
    huntBox.append(
      el('div', { class: 'l11-hunt-count' }, `找找看 ${hunt.solved + 1} / ${hunt.total}`),
      el('div', { class: 'l11-hunt-q' }, hunt.current?.text ?? ''),
      actions,
      line,
    );
  }

  function answer(): void {
    const q = hunt.current;
    if (!q || level === null) return;
    const picked = levelOf(level);
    feedback = hunt.answer(level)
      ? { text: `✓ ${picked.name}，答對了。${q.why}`, tone: 'ok' }
      : { text: `✕ 不是 ${picked.name}：這一層負責${picked.brief}。看看其他層的說明再選。`, tone: 'bad' };
    paintHunt();
    check();
  }

  paintHunt();

  return {
    destroy() {
      stopTimers();
      plant.destroy();
    },
    onStep(i) {
      huntVisible = i >= HUNT_FROM_STEP;
      const focus = STEP_FOCUS[i] ?? null;
      if (focus) {
        plant.focusLevel(focus);
        showLevel(focus);
      } else paintHunt();
    },
    solve(taskId) {
      if (taskId !== 'explore-levels') return;
      // Answer the five questions one after another: pick the band, then confirm it.
      stopTimers();
      hunt.reset();
      demonstrated = true;
      huntVisible = true;
      feedback = { text: '', tone: '' };
      paintHunt();
      HUNT.forEach((_, k) => later(250 + k * 520, () => {
        const q = hunt.current;
        if (!q) return;
        plant.focusLevel(q.answer);
        showLevel(q.answer);
        answer();
      }));
    },
  };
}
