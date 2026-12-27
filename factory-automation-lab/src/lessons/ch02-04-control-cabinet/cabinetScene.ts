import type { LessonContext } from '@/types';
import { button, controlPanel, el, row, simTitle, type Scene } from '@/ui';
import { StrikeRound, shuffled } from './logic';
import { clickable, messageLine, sceneBox, stage, timerBag, type Sketch } from './parts';

interface Part { id: string; name: string; what: string }

const PARTS: Part[] = [
  { id: 'Q0', name: 'Q0 主斷路器', what: '整個控制盤的電源總開關，維修時切到 OFF 並上鎖。它的進線側即使切斷後仍然帶電。' },
  { id: 'G1', name: 'G1 電源供應器', what: '把 AC 市電轉成 24 V DC，供應 PLC、感測器、電磁閥等控制側設備。' },
  { id: 'F', name: 'F1–F5 分路保護', what: '每一路 24 V 各有一個保險絲或小型斷路器；哪一路短路，就只斷那一路。' },
  { id: 'PLC', name: 'PLC1 與 I/O 模組', what: '讀輸入、執行程式、寫輸出。輸出點只能推動小電流。' },
  { id: 'K1', name: 'K1 中間繼電器', what: '用 PLC 的小電流輸出控制另一個迴路，並把兩邊隔離開來。' },
  { id: 'Q1', name: 'Q1 接觸器', what: '24 V 線圈吸合後，用主接點接通或切斷馬達的三相電源。' },
  { id: 'VFD', name: 'VFD1 變頻器', what: '改變輸出的頻率與電壓來調整馬達轉速。也是盤內最大的雜訊來源。' },
  { id: 'DUCT', name: '線槽', what: '收納盤內配線。動力線與訊號線要走不同的線槽。' },
  { id: 'RAIL', name: 'DIN 軌', what: '35 mm 寬的金屬軌道，設備直接卡上去，拆裝不用鑽孔。' },
  { id: 'X1', name: 'X1 端子台', what: '盤內配線與現場電纜的交界。現場來的線先接到這裡，查線、量測都方便。' },
  { id: 'PE', name: 'PE 接地銅排', what: '所有設備與盤體的保護接地線都各自接到這裡，再接到工廠的接地系統。' },
];

const QUESTIONS: { id: string; ask: string }[] = [
  { id: 'Q0', ask: '要維修整個控制盤，應該切斷並上鎖的是哪一個？' },
  { id: 'G1', ask: '把 AC 市電變成 24 V DC 的是哪一個？' },
  { id: 'F', ask: '一顆電磁閥短路時，負責只切斷那一路 24 V 的是哪一個？' },
  { id: 'Q1', ask: '線圈吃 24 V、用主接點直接接通或切斷馬達三相電源的是哪一個？' },
  { id: 'X1', ask: '現場感測器的電纜進盤後，應該先接到哪裡？' },
  { id: 'PE', ask: '每台設備的黃綠色接地線最後都集中到哪裡？' },
];

const BODY = 'fill:var(--dev-body);stroke:var(--dev-stroke)';
const DARK = 'fill:var(--dev-body-2);stroke:var(--dev-stroke)';

/** Step 1: a clickable cabinet layout, and a short "point at it" round. */
export function cabinetScene(host: HTMLElement, ctx: LessonContext): Scene {
  const box = sceneBox(host, 580);
  simTitle(box, '控制盤配置圖', '示意');
  const s = stage(box, 440, 352, '控制盤配置圖，可點選各元件');
  const groups = new Map<string, SVGElement[]>();

  s.box(4, 4, 432, 344, 'fill:var(--bg-sunken);stroke:var(--dev-stroke);stroke-width:2', 8);

  /** One clickable area of a part; a part may consist of several areas (rails, ducts). */
  function area(id: string, draw: (g: Sketch) => void): void {
    const g = s.group({ 'data-part': id });
    draw(g);
    clickable(g.g, `盤內元件 ${PARTS.find((p) => p.id === id)!.name}`, () => pick(id));
    groups.set(id, [...(groups.get(id) ?? []), g.g]);
  }
  const duct = (x: number, y: number, w: number, h: number): void => area('DUCT', (g) => {
    g.box(x, y, w, h, DARK, 2);
    const n = Math.floor(Math.max(w, h) / 10);
    for (let i = 1; i < n; i++) {
      g.wire(w > h ? `M${x + i * 10} ${y + 2}V${y + h - 2}` : `M${x + 2} ${y + i * 10}H${x + w - 2}`, 'var(--dev-stroke)', 1, 'opacity:.45');
    }
  });
  const rail = (y: number): void => area('RAIL', (g) => {
    g.box(44, y, 382, 24, 'fill:transparent;stroke:none');
    g.box(44, y + 5, 382, 14, 'fill:var(--grid-strong);stroke:var(--dev-stroke)', 1);
    for (let x = 52; x < 420; x += 16) g.box(x, y + 10, 8, 4, 'fill:var(--bg-sunken);stroke:none', 2);
  });
  duct(12, 14, 24, 268);
  duct(44, 90, 382, 22);
  duct(44, 188, 382, 22);
  rail(40);
  rail(138);
  s.text(24, 148, '線', { size: 11, color: 'var(--fg-muted)' });
  s.text(24, 162, '槽', { size: 11, color: 'var(--fg-muted)' });
  // Labels sit on top of the ducts and must not swallow the click.
  [...s.g.querySelectorAll<SVGElement>(':scope > text')].forEach((t) => { t.style.pointerEvents = 'none'; });

  area('Q0', (g) => {
    g.box(52, 18, 58, 66, BODY);
    g.box(70, 36, 22, 28, 'fill:var(--danger);stroke:none');
    g.box(76, 40, 10, 10, 'fill:var(--accent-fg);stroke:none', 2);
    g.text(81, 79, 'Q0', { bold: true });
    g.text(81, 31, 'ON', { size: 10, color: 'var(--fg-muted)' });
  });
  area('G1', (g) => {
    g.box(124, 18, 84, 66, BODY);
    g.text(166, 38, 'G1', { bold: true });
    g.text(166, 55, 'AC → DC', { size: 11, color: 'var(--fg-muted)' });
    g.add('circle', { cx: 142, cy: 72, r: 4 }, 'fill:var(--led-green)');
    g.text(151, 76, 'DC OK', { size: 10, anchor: 'start', color: 'var(--fg-muted)' });
  });
  area('F', (g) => {
    for (let i = 0; i < 5; i++) {
      const x = 224 + i * 26;
      g.box(x, 24, 24, 54, BODY);
      g.box(x + 8, 34, 8, 16, 'fill:var(--fg-muted);stroke:none', 2);
      g.text(x + 12, 70, `F${i + 1}`, { size: 11, bold: true });
    }
  });
  area('PLC', (g) => {
    g.box(52, 118, 150, 64, BODY);
    [98, 134, 168].forEach((x) => g.wire(`M${x} 118V182`, 'var(--dev-stroke)', 1));
    g.text(75, 146, 'PLC1', { bold: true });
    ['DI', 'DO', 'AI'].forEach((t, i) => {
      const x = [116, 151, 185][i];
      g.text(x, 174, t, { size: 11 });
      for (let k = 0; k < 6; k++) g.add('circle', { cx: x - 5 + (k % 2) * 10, cy: 130 + Math.floor(k / 2) * 11, r: 2.6 }, `fill:${(k + i) % 3 ? 'var(--led-off)' : 'var(--led-green)'}`);
    });
    g.add('circle', { cx: 75, cy: 162, r: 4 }, 'fill:var(--led-green)');
  });
  area('K1', (g) => {
    g.box(222, 122, 40, 56, BODY);
    g.box(230, 130, 24, 22, 'fill:var(--accent-soft);stroke:var(--accent)');
    g.text(242, 170, 'K1', { bold: true });
  });
  area('Q1', (g) => {
    g.box(286, 118, 70, 64, BODY);
    [302, 321, 340].forEach((x) => { g.add('circle', { cx: x, cy: 127, r: 4 }, 'fill:var(--terminal);stroke:var(--dev-stroke)'); g.add('circle', { cx: x, cy: 173, r: 4 }, 'fill:var(--terminal);stroke:var(--dev-stroke)'); });
    g.box(300, 138, 42, 24, DARK);
    g.text(321, 155, 'Q1', { bold: true });
  });
  area('VFD', (g) => {
    g.box(316, 216, 104, 74, BODY);
    g.box(328, 224, 80, 24, 'fill:var(--bg-elev);stroke:var(--dev-stroke)');
    g.text(368, 241, '45.0 Hz', { size: 12 });
    g.text(368, 266, 'VFD1', { bold: true });
    for (let i = 0; i < 9; i++) g.wire(`M${332 + i * 9} 274V284`, 'var(--dev-stroke)', 1.5);
  });
  area('X1', (g) => {
    for (let i = 0; i < 11; i++) {
      g.box(52 + i * 22, 222, 21, 52, BODY, 2);
      g.add('circle', { cx: 62.5 + i * 22, cy: 232, r: 4 }, 'fill:var(--terminal);stroke:var(--dev-stroke)');
      g.add('circle', { cx: 62.5 + i * 22, cy: 264, r: 4 }, 'fill:var(--terminal);stroke:var(--dev-stroke)');
    }
    g.box(148, 239, 48, 17, 'fill:var(--bg-elev);stroke:none');
    g.text(172, 252, 'X1', { bold: true });
  });
  area('PE', (g) => {
    g.box(52, 300, 368, 30, 'fill:transparent;stroke:none');
    g.box(52, 306, 368, 18, 'fill:var(--led-amber);stroke:var(--dev-stroke)', 2);
    for (let i = 0; i < 14; i++) if (i !== 6 && i !== 7) g.add('circle', { cx: 66 + i * 26, cy: 315, r: 4.5 }, 'fill:var(--terminal);stroke:var(--dev-stroke)');
    g.box(221, 307, 30, 16, 'fill:var(--bg-elev);stroke:none');
    g.text(236, 320, 'PE', { bold: true });
  });

  const say = messageLine(box, '點盤面上的任何元件，看看它是做什麼的。');
  const panel = controlPanel(box, { compact: true });
  const ask = el('div', { style: { fontWeight: '600', minHeight: '1.5em', gridColumn: '1 / -1' } }, '看熟了嗎？接下來會問 6 題，請直接在盤面上點出答案。');
  panel.appendChild(ask);
  const bar = row(panel);
  const start = button(bar, { label: '開始點名', variant: 'primary', onClick: () => { timers.clear(); begin(); } });
  const score = el('span', { class: 'fa-note' }, '答錯 3 次會重新出題');
  bar.appendChild(score);

  const timers = timerBag();
  const round = new StrikeRound(2);
  let queue: { id: string; ask: string }[] = [];
  let playing = false;

  function mark(id: string | null, color = 'var(--accent)'): void {
    groups.forEach((gs, key) => gs.forEach((g) => { g.style.filter = key === id ? `drop-shadow(0 0 2px ${color}) drop-shadow(0 0 3px ${color})` : ''; }));
  }
  function showQuestion(): void {
    ask.textContent = queue.length ? `第 ${round.solved.size + 1} 題：${queue[0].ask}` : '六個元件都認出來了！';
    score.textContent = `答對 ${round.solved.size}／${QUESTIONS.length}・答錯 ${round.strikes}`;
  }
  function begin(): void {
    round.clear();
    queue = shuffled(QUESTIONS);
    playing = true;
    start.textContent = '重新出題';
    mark(null);
    say('在盤面上點出答案。');
    showQuestion();
  }
  function pick(id: string): void {
    const part = PARTS.find((p) => p.id === id)!;
    if (!playing) {
      mark(id);
      say(`${part.name}：${part.what}`);
      return;
    }
    const right = queue[0].id === id;
    const result = round.answer(queue[0].id, right);
    mark(id, right ? 'var(--ok)' : 'var(--danger)');
    if (right) {
      queue.shift();
      say(`✓ ${part.name}：${part.what}`, 'ok');
      if (!queue.length) playing = false;
    } else if (result === 'restart') {
      queue = shuffled(QUESTIONS);
      say(`✕ 這是 ${part.name}。已經答錯 3 次，重新出題；可以先按「⟲ 重置模擬」回到瀏覽模式看一遍。`, 'warn');
    } else say(`✕ 你點的是 ${part.name}：${part.what}再找找看。`, 'warn');
    showQuestion();
    if (round.solved.size === QUESTIONS.length) ctx.completeTask('identify-parts');
  }

  return {
    destroy() { timers.clear(); },
    solve(taskId) {
      if (taskId !== 'identify-parts') return;
      timers.clear();
      begin();
      QUESTIONS.forEach((_, i) => timers.later(500 * (i + 1), () => { if (playing) pick(queue[0].id); }));
      timers.later(500 * QUESTIONS.length + 60, () => say('示範：依序點出六個元件。認元件先看「它的電從哪裡來、送到哪裡去」，再看外形。', 'ok'));
    },
  };
}
