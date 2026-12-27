/** Case 3: the start rung is blocked by a guard contact, because a bottle keeps the door from closing. */
import type { LessonContext } from '@/types';
import { Conveyor } from '@/sim/process';
import { LadderView } from '@/ui/ladder';
import { button, dataTable, el, led, svgEl, tabs, taskChecker, toggle, type Scene } from '@/ui';
import { GuardStation, LINE_TAGS, RUN_PROOF_S } from './logic';
import { Demo, beltView, checkLog, logCard, message, workOrder } from './parts';

const INPUTS = LINE_TAGS.filter((t) => t.kind === 'input');
const FIELD: Record<string, string> = { Start: 'S1 啟動鈕', Stop: 'S2 停止鈕（NC）', EStopOk: 'S0 急停', GuardClosed: '安全門開關', DriveReady: 'VFD1 就緒接點' };

export function logicScene(host: HTMLElement, ctx: LessonContext): Scene {
  workOrder(host, '輸送帶：按了啟動沒反應', '案例三', '早上還好好的，換完瓶子之後按啟動就沒反應，是不是程式壞了？', '沒有任何燈號或警報，程式上週之後沒有人改過。');
  let st = new GuardStation();
  const demo = new Demo();
  let fast = false, wasRunning = false, wasSolved = false, frame = 0;

  const belt = new Conveyor({ lengthM: 3, metersPerRev: 1, spawn: { type: 'interval', everyS: 1.6, item: { lengthM: 0.16 } } });
  belt.setMotorRpm(20);
  for (let i = 0; i < 400; i++) belt.step(0.02);
  const view = beltView(host, belt, (dt) => { if (!fast) advance(dt); }, () => ({
    moving: st.running, motor: 'M1', tag: st.running ? (st.guardClosed ? '運轉中' : '運轉中：安全門沒關！') : '停止', tone: st.running ? (st.guardClosed ? 'ok' : 'danger') : 'neutral',
  }));

  const bar = el('div', { class: 'fa-inline l74-bar' });
  host.append(bar);
  const releases: (() => void)[] = [];
  const pushButton = (label: string, cls: string, title: string, set: (p: boolean) => void): ((on: boolean) => void) => {
    let timer = 0;
    const b = el('button', { type: 'button', class: `l74-pb ${cls}`, title, 'aria-label': title, 'data-pb': label }, label);
    const apply = (p: boolean) => { set(p); b.classList.toggle('on', p); };
    const down = () => { window.clearTimeout(timer); demo.cancel(); fast = false; apply(true); };
    // Even a quick tap lasts long enough to be seen and scanned.
    const up = () => { window.clearTimeout(timer); timer = window.setTimeout(() => apply(false), 200); };
    b.addEventListener('pointerdown', down);
    for (const e of ['pointerup', 'pointercancel', 'pointerleave', 'blur'] as const) b.addEventListener(e, up);
    b.addEventListener('keydown', (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); down(); } });
    b.addEventListener('keyup', up);
    bar.append(b);
    releases.push(() => window.clearTimeout(timer));
    return apply;
  };
  const s1 = pushButton('S1', 'green', 'S1 啟動', (p) => { if (p && !st.startPressed) pressed(); st.startPressed = p; });
  pushButton('S2', 'red', 'S2 停止', (p) => { st.stopPressed = p; });
  const lRun = led(bar, { label: 'Q0.0 輸送帶運轉', color: 'green' });
  const msg = message(host);
  const card = logCard(host);

  const tb = tabs(host, [{ id: 'online', label: '線上監看' }, { id: 'di', label: 'DI 模組' }, { id: 'site', label: '到現場看' }]);
  // ---- online view
  const ladder = new LadderView(tb.panels.online, { program: st.program, tags: st.plc.tags, trace: st.plc.lastTrace, editable: false, showAddresses: true, label: '輸送帶程式' });
  const tForce = toggle(el2(tb.panels.online), { label: '強制 GuardClosed = 1', title: '讓程式以為安全門關著', onChange: (v) => { st.force(v); log.add(v ? '強制 GuardClosed = 1' : '取消強制 GuardClosed', v ? 'warn' : 'info'); paint(); } });
  // ---- input module
  const leds = new Map(INPUTS.map((t) => [t.name, led(el('span'), { color: 'green' })]));
  dataTable(tb.panels.di, {
    compact: true, rows: INPUTS,
    columns: [
      { key: 'led', label: '燈', render: (t) => leds.get(t.name)!.el },
      { key: 'address', label: '位址', mono: true, render: (t) => t.address!.replace('%', '') },
      { key: 'name', label: '標籤', mono: true },
      { key: 'dev', label: '接到現場的', render: (t) => FIELD[t.name] },
    ],
  });
  // ---- the site
  const svg = svgEl('svg', { viewBox: '0 0 520 190', class: 'l74-site', role: 'img', 'aria-label': '安全門現況' });
  tb.panels.site.append(svg);
  const siteBar = el('div', { class: 'fa-inline l74-bar' });
  tb.panels.site.append(siteBar);
  const act = (label: string, fn: () => void): HTMLButtonElement => button(siteBar, { label, small: true, onClick: () => { demo.cancel(); fast = false; fn(); st.step(0.02); drawSite(); paint(); } });
  act('把門打開', () => { st.openDoor(); log.add('現場：把安全門打開'); });
  act('取出瓶子', () => {
    const had = st.obstacle;
    if (st.removeObstacle()) log.add(had ? '現場：取出卡在門縫的瓶子' : '現場：門軌是乾淨的');
    else { const why = st.running ? '輸送帶在動，不可以伸手進去。先按 S2 停止。' : '門縫太窄，手伸不進去。先把門打開。'; msg.set(why, 'warn'); hold = 40; }
  });
  act('把門關上', () => { st.pushDoor(); log.add(st.guardClosed ? '現場：門關到底了' : '現場：推了門，但關不到底', st.guardClosed ? 'ok' : 'warn'); });
  const estopBtn = act('按下／拉起 S0', () => { st.estopPressed = !st.estopPressed; log.add(st.estopPressed ? '現場：按下急停' : '現場：拉起急停'); });
  estopBtn.title = '急停按鈕';
  const log = checkLog(host);
  const check = taskChecker(ctx, { 'fix-interlock': () => st.solved });
  /** Frames for which a short remark stays on screen. */
  let hold = 0;

  function el2(p: HTMLElement): HTMLElement { const r = el('div', { class: 'fa-inline l74-bar' }); p.append(r); return r; }

  function pressed(): void { log.add(`按 S1：GuardClosed = ${st.plc.tags.bool('GuardClosed') ? 1 : 0}，LineReady = ${st.plc.tags.bool('LineReady') ? 1 : 0}`); }

  function drawSite(): void {
    const px = st.doorOpen ? 170 : st.obstacle ? 34 : 0;
    const a = (tag: 'rect' | 'line' | 'circle' | 'path', at: Record<string, string | number>) => svg.append(svgEl(tag, at));
    const t = (x: number, y: number, s: string, anchor = 'start', fill = 'var(--fg)') => { const n = svgEl('text', { x, y, 'text-anchor': anchor, style: `fill:${fill}` }); n.textContent = s; svg.append(n); };
    svg.replaceChildren();
    a('rect', { x: 20, y: 24, width: 200, height: 130, fill: 'var(--dev-body)', stroke: 'var(--dev-stroke)', 'stroke-width': 2 });   // fixed panel
    a('line', { x1: 16, y1: 160, x2: 470, y2: 160, stroke: 'var(--dev-stroke)', 'stroke-width': 4 });
    t(120, 95, '固定護罩', 'middle', 'var(--fg-muted)');
    // Sliding door: closes to the left against the fixed panel.
    a('rect', { x: 222 + px, y: 24, width: 180, height: 130, rx: 3, fill: 'var(--accent-soft)', stroke: 'var(--accent)', 'stroke-width': 2, 'fill-opacity': 0.7 });
    t(st.doorOpen ? 452 : 312 + px, 95, '安全門 →開', 'middle');
    if (st.obstacle) {
      a('path', { d: 'M225,158 v-28 q0,-6 6,-9 v-10 h8 v10 q6,3 6,9 v28 z', fill: 'var(--series-1)', stroke: 'var(--fg)', 'stroke-width': 1 });
      if (!st.doorOpen) t(262 + px, 182, '↖ 瓶子卡在門縫', 'start', 'var(--danger)');
      else t(262, 182, '↖ 門軌上躺著一支瓶子', 'start', 'var(--danger)');
    }
    // Guard switch on the frame, its actuator on the door.
    a('rect', { x: 196, y: 6, width: 24, height: 14, rx: 2, fill: st.guardClosed ? 'var(--ok)' : 'var(--dev-body-2)', stroke: 'var(--dev-stroke)' });
    a('rect', { x: 222 + px, y: 6, width: 18, height: 14, rx: 2, fill: 'var(--dev-stroke)' });
    t(190, 17, `門開關 ${st.guardClosed ? 'ON' : 'OFF'}`, 'end');
    t(500, 17, `門縫 ${st.gapMm} mm`, 'end', st.guardClosed ? 'var(--ok)' : 'var(--danger)');
    t(20, 182, `S0 急停：${st.estopPressed ? '已按下' : '拉起'}`);
  }

  function advance(dt: number): void {
    st.step(dt);
    belt.setMotorRpm(st.running ? 20 : 0);
    belt.spawnPaused = !st.running;
    belt.step(dt);
    if (st.running !== wasRunning) { wasRunning = st.running; log.add(st.running ? '輸送帶啟動' : '輸送帶停止'); paint(); }
    if (st.solved && !wasSolved) { wasSolved = true; card.show(3); log.add(`連續運轉 ${RUN_PROOF_S} 秒，沒有強制任何點`, 'ok'); }
    check();
    if (hold > 0) hold--;
    if (++frame % 3 === 0) paint();
  }

  function paint(): void {
    ladder.setTrace(st.plc.lastTrace);
    INPUTS.forEach((t) => leds.get(t.name)!.set(st.plc.getInput(t.name) === true));
    lRun.set(st.running);
    if (hold > 0 || fast) return;
    if (st.running && !st.guardClosed) msg.set('輸送帶在安全門沒關的情況下運轉，任何人都可能把手伸進去。強制互鎖不是修理：取消強制，去找 I0.4 為什麼是 0。', 'danger');
    else if (st.running && st.forced) msg.set('門關好了，但 GuardClosed 還在強制狀態：以後開門也不會停。取消強制，再啟動一次。', 'warn');
    else if (st.solved) msg.set('✓ 門關到底、沒有強制任何點，輸送帶穩定運轉。程式一個字都沒改。', 'ok');
    else if (st.running) msg.set('啟動了，觀察幾秒確認它不會自己停。', 'ok');
    else if (st.startPressed) msg.set('S1 按住了，輸送帶沒動。看綠色能流停在哪一個接點。', 'warn');
    else if (!st.plc.tags.bool('LineReady')) msg.set('按住 S1，看「線上監看」的綠色能流停在哪裡；再往回找那個接點是誰寫的。');
    else msg.set('允許運轉（LineReady）成立了。按 S1 啟動。', 'accent');
  }

  drawSite(); paint();
  return {
    destroy() { demo.cancel(); releases.forEach((f) => f()); view.destroy(); ladder.destroy(); },
    async solve() {
      demo.cancel(); fast = false; hold = 0;
      st = new GuardStation(); wasRunning = wasSolved = false;
      card.hide(); tForce.set(false, { silent: true });
      ladder.setProgram(st.program); ladder.setOptions({ tags: st.plc.tags });
      drawSite(); paint();
      const say = (t: string) => { msg.set(`看解答：${t}`, 'accent'); hold = 200; log.add(`看解答：${t}`); };
      tb.select('online');
      say('按 S1，能流停在 LineReady；往回看上一階，擋住的是 GuardClosed（I0.4）。');
      s1(true); await demo.wait(600); s1(false);
      tb.select('site');
      say('I0.4 接的是安全門開關。到現場看：瓶子卡在門縫。開門、取出、關到底。');
      await demo.wait(700); st.openDoor(); drawSite();
      await demo.wait(400); st.removeObstacle(); drawSite();
      await demo.wait(400); st.pushDoor(); drawSite();
      await demo.wait(400);
      tb.select('online');
      say('條件都成立了，再按 S1。程式沒有改。');
      s1(true); await demo.wait(300); s1(false);
      fast = true;
      await demo.fast((dt) => advance(dt), () => st.solved);
      fast = false; hold = 0; paint();
    },
  };
}
