import type { LessonContext } from '@/types';
import { button, clear, dataTable, el, note, simTitle, tabs, taskChecker, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { PROTOCOLS, type Protocol, type ProtocolId } from './logic';
import './lesson.css';

const wait = (ms: number): Promise<void> => new Promise((r) => { window.setTimeout(r, ms); });

interface View {
  /** Played to the end, and the question about it answered correctly. */
  readonly understood: boolean;
  play(fast?: boolean): Promise<void>;
  answer(option: number): void;
  stop(): void;
  destroy(): void;
}

/** Step 2: how each protocol moves the same I/O data (simplified walk-throughs). */
export function compareScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '三種協定怎麼送 I/O 資料', '簡化示意');
  const views = {} as Record<ProtocolId, View>;
  const t = tabs<ProtocolId>(host, PROTOCOLS.map((p) => ({ id: p.id, label: p.label })), {
    onChange: () => { for (const v of Object.values(views)) v.stop(); },
  });
  t.el.classList.add('l0504-tabs');
  const check = taskChecker(ctx, { 'explore-protocols': () => Object.values(views).every((v) => v.understood) });
  for (const p of PROTOCOLS) {
    views[p.id] = protocolView(t.panels[p.id], p, () => {
      if (views[p.id].understood) t.setBadge(p.id, '✓');
      check();
    });
  }

  interface Row { k: string; pn: string; eip: string; ecat: string }
  dataTable<Row>(host, {
    compact: true,
    columns: [{ key: 'k', label: '', render: (r) => el('span', { style: { whiteSpace: 'nowrap' } }, r.k) }, { key: 'pn', label: 'PROFINET' }, { key: 'eip', label: 'EtherNet/IP' }, { key: 'ecat', label: 'EtherCAT' }],
    rows: [
      { k: '週期設定', pn: '更新時間 1–512 ms（RT）', eip: 'RPI（要求封包間隔）', ecat: '主站週期，可小於 1 ms' },
      { k: '拓撲', pn: '星狀、線狀、環狀', eip: '星狀、線狀、環狀', ecat: '多為線狀，不經一般交換器' },
      { k: '硬體', pn: 'RT 用標準乙太網路；IRT 需專用硬體', eip: '標準乙太網路', ecat: '主站用標準網卡，從站需專用晶片' },
      { k: '描述檔', pn: 'GSD（GSDML）', eip: 'EDS', ecat: 'ESI' },
    ],
  });
  note(host, '動畫只畫出訊框的順序與內容重點，不是實際的時間比例，也省略了部分欄位。');

  return {
    destroy() { for (const v of Object.values(views)) v.destroy(); },
    async solve(taskId) {
      if (taskId !== 'explore-protocols') return;
      for (const p of PROTOCOLS) {
        t.select(p.id);
        await views[p.id].play(true);
        views[p.id].answer(p.answer);
        await wait(200);
      }
    },
  };
}

function protocolView(host: HTMLElement, p: Protocol, onChange: () => void): View {
  /** Index of the stage on display; -1 = not started. */
  let stage = -1;
  let played = false;
  let picked: number | null = null;
  /** Bumped to cancel a running animation. */
  let run = 0;
  let playing = false;

  const ecat = p.id === 'ecat';
  const diagram = new NetDiagram(host, {
    width: 440, height: ecat ? 130 : 190, minScale: 0.7, ariaLabel: `${p.label} 的示意網路`,
    onSelectNode: () => diagram.select(null), onSelectLink: () => diagram.select(null),
  });
  if (ecat) {
    diagram.addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: '主站', x: 48, y: 50, size: 46 });
    for (let i = 1; i <= 3; i++) {
      diagram.addNode({ id: `s${i}`, kind: i === 1 ? 'io' : 'drive', label: `從站 ${i}`, sublabel: i === 1 ? '遠端 I/O' : '伺服驅動器', x: 48 + 114 * i, y: 50, size: 46 });
      diagram.addLink({ id: `E${i}`, a: i === 1 ? 'plc1' : `s${i - 1}`, b: `s${i}` });
    }
  } else {
    diagram
      .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 220, y: 60, ports: 4 })
      .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', x: 58, y: 118, size: 48 })
      .addNode({ id: 'rio1', kind: 'io', label: 'RIO1', x: 382, y: 118, size: 48 })
      .addLink({ id: 'L1', a: 'sw1:1', b: 'plc1' })
      .addLink({ id: 'L2', a: 'sw1:4', b: 'rio1' });
  }

  const bar = el('div', { class: 'l0504-io' });
  host.appendChild(bar);
  const playBtn = button(bar, { label: '▶ 播放', variant: 'primary', onClick: () => { void play(); } });
  button(bar, { label: '下一步 ›', onClick: () => { void next(); } });
  const frameBox = el('div', { class: 'l0504-frame', role: 'group', 'aria-label': '訊框內容' });
  const list = el('ol', { class: 'l0504-stages' }, p.stages.map((s) => el('li', {}, s.text)));
  const quiz = el('div', { class: 'l0504-quiz' });
  host.append(frameBox, list, quiz);

  async function advance(token: number, hopMs: number): Promise<void> {
    stage = stage >= p.stages.length - 1 ? 0 : stage + 1;
    const s = p.stages[stage];
    paint(stage > 0 ? stage - 1 : 0);
    for (const h of s.hops) {
      await diagram.animate(h.link, { from: h.from, durationMs: hopMs });
      if (token !== run) return;
    }
    paint(stage);
    if (stage === p.stages.length - 1) { played = true; paintQuiz(); }
  }

  function stop(): void {
    run++;
    playing = false;
    diagram.stop();
    playBtn.textContent = '▶ 播放';
  }

  async function next(): Promise<void> {
    stop();
    await advance(run, 600);
  }

  async function play(fast = false): Promise<void> {
    if (playing && !fast) { stop(); return; }
    stop();
    const token = run;
    playing = true;
    playBtn.textContent = '⏸ 停止';
    stage = -1;
    while (stage < p.stages.length - 1) {
      await advance(token, fast ? 70 : 750);
      if (token !== run) return;
      await wait(fast ? 70 : 1100);
      if (token !== run) return;
    }
    stop();
  }

  function answer(i: number): void {
    if (!played) return;
    picked = i;
    // A wrong guess has to be checked against the animation before the next try.
    if (i !== p.answer) played = false;
    paintQuiz();
    onChange();
  }

  function paint(shownFrame: number): void {
    clear(frameBox);
    for (const c of p.stages[shownFrame].frame) frameBox.append(el('div', { class: `l0504-cell ${c.tone ?? ''}` }, c.text, c.sub ? el('small', {}, c.sub) : null));
    [...list.children].forEach((li, i) => { li.className = i === stage ? 'now' : i < stage ? 'done' : 'todo'; });
  }

  function paintQuiz(): void {
    clear(quiz);
    const right = picked === p.answer;
    quiz.append(el('p', {}, el('strong', {}, '看完動畫，回答：'), p.question));
    const opts = el('div', { class: 'opts' });
    p.options.forEach((o, i) => {
      const b = button(opts, { label: o, small: true, variant: right && i === p.answer ? 'primary' : '', onClick: () => answer(i) });
      b.disabled = !played || right;
    });
    quiz.append(opts);
    if (right) quiz.append(el('p', { class: 'ok' }, `✓ ${p.explain}`));
    else if (picked !== null) quiz.append(el('p', { class: 'bad' }, `✕ 不是「${p.options[picked]}」。${played ? '再選一次。' : '再播放一次，注意訊框的內容。'}`));
    else if (!played) quiz.append(el('p', {}, '先把動畫播放到最後一步，才能作答。'));
  }

  paint(0);
  paintQuiz();
  return {
    get understood() { return picked === p.answer; },
    play, answer, stop,
    destroy() { stop(); diagram.destroy(); },
  };
}
