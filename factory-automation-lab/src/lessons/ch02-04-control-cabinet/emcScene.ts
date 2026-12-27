import type { LessonContext } from '@/types';
import { button, controlPanel, el, legend, simTitle, type Scene } from '@/ui';
import { StrikeRound, shuffled } from './logic';
import { Sketch, clickable, messageLine, sceneBox, stage, timerBag } from './parts';

interface Spot {
  id: string;
  /** Badge position on the drawing. */
  x: number;
  y: number;
  what: string;
  /** False for places that are wired correctly. */
  fault: boolean;
  /** The right judgement, and why. */
  answer: string;
  why: string;
  others: string[];
}

const FINE = '這裡沒有問題';

const SPOTS: Spot[] = [
  {
    id: 'duct', x: 184, y: 236, fault: true, what: 'LT1 的類比訊號線和馬達動力線走在同一個線槽。',
    answer: '把訊號線移到另一個線槽', why: '變頻器輸出的是高頻切換的電壓，會耦合到平行的訊號線。分槽走線；一定要交叉時垂直交叉。',
    others: ['訊號線改用粗一點的線'],
  },
  {
    id: 'pigtail', x: 238, y: 214, fault: true, what: '馬達線的屏蔽層被扭成一條細線（豬尾巴），再接到接地點。',
    answer: '改用金屬夾 360° 壓住屏蔽層', why: '細長的豬尾巴對高頻雜訊是高阻抗，屏蔽效果大減。馬達線的屏蔽要在變頻器與馬達兩端都做 360° 接地。',
    others: ['把屏蔽層剪掉不接'],
  },
  {
    id: 'pe-chain', x: 205, y: 17, fault: true, what: 'PE 從 G1 接到 PLC1，再接到 TC1，最後才到接地銅排。',
    answer: '每台設備各拉一條 PE 到銅排', why: 'PE 串接時，拆掉中間一台設備，後面的設備就失去保護接地。',
    others: ['把 PE 線改成藍色'],
  },
  {
    id: 'zero-volt', x: 222, y: 98, fault: true, what: '24 V 系統的 0 V 在 G1 已經接 PE，在 PLC1 又接了一次。',
    answer: '拆掉 PLC1 這條，只留一點', why: '0 V 多點接地時，部分電流會改走接地路徑，兩點之間的電位差變成訊號的雜訊。',
    others: ['在 TC1 再多接一條'],
  },
  {
    id: 'vfd-pe', x: 350, y: 146, fault: true, what: 'VFD1 的 PE 端子是空的，沒有接線。',
    answer: '接一條 PE 到銅排', why: '變頻器內部的濾波器會有漏電流流向 PE；沒接 PE 時外殼可能帶電，會觸電。這是八處裡最危險的一處。',
    others: ['變頻器裝在金屬板上，不必接'],
  },
  {
    id: 'g1-bond', x: 78, y: 98, fault: false, what: 'G1 的 0 V 用一條短線接到 PE 銅排。',
    answer: FINE, why: 'PELV 系統的 0 V 就是要在一點接 PE，通常選在電源供應器旁。',
    others: ['拆掉這條線', '改接到 VFD1 外殼'],
  },
  {
    id: 'signal-shield', x: 163, y: 98, fault: false, what: 'LT1 訊號線的屏蔽層在盤這一端用夾子接到 PE。',
    answer: FINE, why: '低頻類比訊號線的屏蔽通常只在控制盤這一端接地，避免屏蔽層上有電流流動。',
    others: ['改接到 AI0−', '剪掉屏蔽層'],
  },
  {
    id: 'door', x: 412, y: 230, fault: false, what: '盤門用一條可撓的接地線接到 PE。',
    answer: FINE, why: '門鉸鏈不是可靠的接地路徑，門上又裝有電氣設備時，更需要專用的接地線。',
    others: ['靠鉸鏈導通就好，拆掉', '改接到 0 V'],
  },
];
const NEEDED = 4;

const PE = 'var(--wire-pe)', ZERO = 'var(--wire-0v)', MOTOR = 'var(--wire-hot)', SIGNAL = 'var(--wire-data)';

/** Step 5: a wiring sketch with eight check points; five of them are wrong. */
export function emcScene(host: HTMLElement, ctx: LessonContext): Scene {
  const box = sceneBox(host, 600);
  simTitle(box, '佈線檢查', '8 處檢查點・5 處有錯');
  const s = stage(box, 440, 368, '控制盤佈線示意圖，有八個檢查點');
  legend(box, [
    { color: PE, label: 'PE' }, { color: ZERO, label: '0 V' }, { color: MOTOR, label: '馬達線' }, { color: SIGNAL, label: '類比訊號線' },
  ]);
  const say = messageLine(box, '點圖上的編號，判斷那個地方對不對。判斷錯 3 次會全部重來。');
  const panel = controlPanel(box, { compact: true });
  const question = el('div', { style: { minHeight: '1.5em', fontWeight: '600', gridColumn: '1 / -1' } });
  const choices = el('div', { class: 'fa-inline', style: { display: 'flex', flexWrap: 'wrap', gap: '0.4rem', gridColumn: '1 / -1' } });
  const score = el('span', { class: 'fa-note', style: { gridColumn: '1 / -1' } });
  panel.append(question, choices, score);

  const art = s.group();
  const badges = new Map<string, Sketch>();
  const round = new StrikeRound(2);
  const timers = timerBag();
  let current: Spot | null = null;

  const fixed = (id: string): boolean => round.solved.has(id);
  const faultsFixed = (): number => SPOTS.filter((p) => p.fault && fixed(p.id)).length;

  function device(x: number, y: number, w: number, h: number, name: string, sub: string): void {
    art.box(x, y, w, h, 'fill:var(--dev-body);stroke:var(--dev-stroke)', 4);
    art.text(x + w / 2, y + h / 2 + (sub ? 0 : 4), name, { bold: true });
    art.text(x + w / 2, y + h / 2 + 14, sub, { size: 11, color: 'var(--fg-muted)' });
  }
  const dot = (x: number, y: number, color: string): void => { art.add('circle', { cx: x, cy: y, r: 3.6 }, `fill:var(--terminal);stroke:${color};stroke-width:2`); };

  /** The whole drawing follows the round: a judged fault is shown repaired. */
  function paint(): void {
    art.g.replaceChildren();
    art.box(4, 4, 432, 316, 'fill:var(--bg-sunken);stroke:var(--dev-stroke);stroke-width:2', 8);
    art.text(428, 312, '控制盤', { size: 11, anchor: 'end', color: 'var(--fg-muted)' });
    art.text(428, 362, '現場', { size: 11, anchor: 'end', color: 'var(--fg-muted)' });
    for (const [x, y, h, name] of [[18, 90, 224, '訊號線槽'], [186, 156, 158, '動力線槽']] as const) {
      art.box(x, y, 34, h, 'fill:var(--dev-body-2);stroke:var(--dev-stroke);stroke-dasharray:4 3', 3);
      const t = art.text(0, 0, name, { size: 11, color: 'var(--fg-muted)' });
      t.setAttribute('transform', `translate(${x + 46} ${y + 118}) rotate(-90)`);
    }
    // PE bar and its feeder.
    art.box(62, 116, 366, 11, 'fill:var(--led-amber);stroke:var(--dev-stroke)', 2);
    art.text(66, 140, 'PE 銅排', { size: 11, anchor: 'start', color: 'var(--fg-muted)' });

    device(62, 34, 68, 46, 'G1', '24 V');
    device(156, 34, 106, 46, 'PLC1', 'AI');
    device(290, 34, 98, 46, 'TC1', '溫控器');
    device(272, 166, 100, 84, 'VFD1', '變頻器');
    device(262, 332, 64, 32, 'M1 馬達', '');
    device(66, 332, 64, 32, 'LT1 液位', '');

    // PE of the three small devices: chained over the top, or one conductor each.
    const gaps = [[130, 142], [262, 274], [388, 400]];
    if (fixed('pe-chain')) for (const [t, g] of gaps) art.wire(`M${t} 58H${g}V116`, PE);
    else {
      art.wire('M130 58H142V24H274V58H262', PE);
      art.wire('M274 58V24H400V58H388', PE);
      art.wire('M400 58V116', PE);
    }
    for (const [t] of gaps) dot(t, 58, PE);

    // 0 V bond at the supply, and the surplus one at the PLC.
    art.wire('M96 80V116', ZERO);
    dot(96, 80, ZERO);
    if (!fixed('zero-volt')) { art.wire('M240 80V116', ZERO); dot(240, 80, ZERO); }

    // Motor cable: VFD left side → power duct → field.
    const mx = 212;
    art.wire(`M272 186H${mx}V348H262`, MOTOR, 5);
    if (fixed('pigtail')) {
      art.box(258, 178, 14, 16, 'fill:var(--grid-strong);stroke:var(--fg-muted);stroke-width:1.5', 2);
      art.box(248, 340, 14, 16, 'fill:var(--grid-strong);stroke:var(--fg-muted);stroke-width:1.5', 2);
    } else art.wire('M254 188q-6 8 2 10t2 10q2 8 14 4', PE, 1.6);

    // Signal cable: together with the motor cable, or in its own duct.
    if (fixed('duct')) {
      art.wire('M66 348H36V148H188V80', SIGNAL, 3);
    } else art.wire('M130 348H198V102H188V80', SIGNAL, 3);
    art.box(182, 86, 12, 8, 'fill:var(--grid-strong);stroke:var(--fg-muted)', 2);
    art.wire('M182 90H178V116', PE, 1.8);

    // VFD protective earth.
    if (fixed('vfd-pe')) art.wire('M326 166V127', PE);
    dot(326, 166, fixed('vfd-pe') ? PE : 'var(--danger)');
    art.text(334, 180, 'PE', { size: 11, anchor: 'start', color: 'var(--fg-muted)' });

    // Door with its bonding strap.
    art.box(420, 150, 8, 130, 'fill:var(--dev-body-2);stroke:var(--dev-stroke)', 2);
    art.text(412, 276, '門', { size: 11, anchor: 'end', color: 'var(--fg-muted)' });
    art.wire('M410 127V180q0 14 10 14', PE);

    SPOTS.forEach((p, i) => {
      const b = badges.get(p.id)!;
      b.g.replaceChildren();
      const done = fixed(p.id), on = current === p;
      b.add('circle', { cx: p.x, cy: p.y, r: 15 }, 'fill:transparent');
      b.add('circle', { cx: p.x, cy: p.y, r: 10.5 },
        `fill:${done ? 'var(--ok)' : on ? 'var(--accent)' : 'var(--bg-elev)'};stroke:${done ? 'var(--ok)' : 'var(--accent)'};stroke-width:2`);
      b.text(p.x, p.y + 4.5, done ? '✓' : String(i + 1), { size: 13, bold: true, color: done || on ? 'var(--accent-fg)' : 'var(--fg)' });
    });
    score.textContent = `已改正 ${faultsFixed()}／5 處錯誤（任務需要 ${NEEDED} 處）・判斷錯 ${round.strikes} 次`;
  }

  function open(p: Spot): void {
    current = p;
    const no = SPOTS.indexOf(p) + 1;
    question.textContent = `${no}　${p.what}`;
    choices.replaceChildren();
    if (fixed(p.id)) say(`${p.fault ? '已改正' : FINE}。${p.why}`, 'ok');
    else {
      say('對不對？選一個你會做的處置。');
      for (const text of shuffled([...new Set([p.answer, FINE, ...p.others])])) button(choices, { label: text, small: true, onClick: () => { timers.clear(); judge(p, text); } });
    }
    paint();
  }

  function judge(p: Spot, text: string): void {
    const result = round.answer(p.id, text === p.answer);
    if (result === 'right') {
      choices.replaceChildren();
      say(`✓ ${p.answer}。${p.why}`, 'ok');
    } else if (result === 'restart') {
      current = null;
      choices.replaceChildren();
      question.textContent = '重新檢查一次。';
      say('✕ 判斷錯 3 次，圖面恢復原狀。先回想兩個問題：這條線保護的是人還是訊號？電流會從哪裡走？', 'warn');
    } else say(`✕ 「${text}」不對。再想想：這條線保護的是人還是訊號？`, 'warn');
    paint();
    if (faultsFixed() >= NEEDED) ctx.completeTask('spot-emc');
  }

  SPOTS.forEach((p, i) => {
    const b = s.group({ 'data-spot': p.id });
    badges.set(p.id, b);
    clickable(b.g, `檢查點 ${i + 1}`, () => { timers.clear(); open(p); });
  });
  question.textContent = '還沒選檢查點。';
  paint();

  return {
    destroy() { timers.clear(); },
    solve(taskId) {
      if (taskId !== 'spot-emc') return;
      timers.clear();
      round.clear();
      current = null;
      paint();
      const faults = SPOTS.filter((p) => p.fault);
      faults.forEach((p, i) => {
        timers.later(700 * i + 100, () => open(p));
        timers.later(700 * i + 500, () => judge(p, p.answer));
      });
      timers.later(700 * faults.length + 100, () => say('示範：五處都改正了。訊號線分槽、馬達線屏蔽 360° 夾住、每台設備各自接 PE、0 V 只在 G1 接 PE、VFD1 補上 PE。', 'ok'));
    },
  };
}
