import type { LessonContext } from '@/types';
import { Fuse, Load, PowerSupply, TerminalBlock, type Device } from '@/sim/electrical';
import { button, controlPanel, fmt, kv, numberField, row, select, simTitle, toggle, type Scene } from '@/ui';
import { WiringLab, type LabDraw } from '@/ui/wiringLab';
import { BRANCHES, SUPPLY_MIN_VOLTS, loadFactor, sizedWithMargin, totalAmps } from './logic';
import { messageLine, sceneBox, timerBag } from './parts';

const RATINGS = ['2.5', '5', '10'] as const;
type Rating = (typeof RATINGS)[number];
/** Fuse sizes a click cycles through; `null` is a plain link without protection. */
const FUSES: (number | null)[] = [null, 1, 2, 4, 6];
const LINK_AMPS = 1e6;
const SHORT_OHMS = 0.02;
const PITCH = 44, TOP = 76, ROW_H = 38;
/** Index (0-based) of the lesson step that introduces branch protection. */
const PROTECT_STEP = 2;

type BranchId = (typeof BRANCHES)[number]['id'];

/** Steps 2–3: one 24 V supply feeding five branches; sizing first, branch protection second. */
export function powerScene(host: HTMLElement, ctx: LessonContext): Scene {
  const box = sceneBox(host);
  simTitle(box, '24 V 配電', '控制側');
  const lab = new WiringLab(box, { width: 440, height: TOP + PITCH * BRANCHES.length + 6, minWidth: 320, editable: false, legend: false, hint: false });
  let protecting = false;
  let shorted = false;
  /** Rating of F3 at the moment G1 tripped (`undefined`: G1 is running). */
  let ratingAtTrip: number | null | undefined;

  const psu = lab.add(new PowerSupply('G1', { maxAmps: 2.5 }), {
    x: 116, y: 4, title: 'G1 電源供應器',
    visual: {
      w: 204, h: 62, bare: true,
      terminals: [{ id: 'L+', x: 0, y: 38, side: 'left', lx: 13, ly: 4, anchor: 'start' }, { id: 'M', x: 204, y: 38, side: 'right', lx: -13, ly: 4, anchor: 'end' }],
      render(c: LabDraw, d: Device) {
        const g = d as PowerSupply;
        c.rect(0, 0, c.w, c.h, 'd-box', 6);
        c.text(102, 16, `G1 24 V DC・${g.maxAmps} A`, 'd-b', 'middle');
        if (g.tripped) {
          c.rect(40, 23, 124, 32, 'd-lcd', 4);
          c.text(102, 44, g.tripCause === 'short-circuit' ? '短路保護' : '過載保護', 'd-lcd-t', 'middle');
          c.led(14, 14, 'red', true, { blink: true });
          c.zone(0, 0, c.w, c.h, { key: 'reset', label: 'G1：重新送電', onClick: () => { ratingAtTrip = undefined; g.reset(); } });
          return;
        }
        c.rect(40, 23, 124, 32, 'd-lcd', 4);
        c.text(102, 44, `${fmt(g.outputVolts, 1)} V  ${fmt(g.amps, 2)} A`, 'd-lcd-t', 'middle');
        c.led(14, 14, 'green', g.on);
      },
    },
  });

  const rail = (id: 'XP' | 'XM', x: number, side: 'left' | 'right', label: string): void => {
    const tx = side === 'right' ? 26 : 0;
    lab.add(new TerminalBlock(id, { ways: BRANCHES.length + 1 }), {
      x, y: TOP, title: `${id} ${label}`,
      visual: {
        w: 26, h: PITCH * BRANCHES.length, bare: true,
        terminals: [
          { id: '1', label: '', x: 13, y: 0, side: 'top' },
          ...BRANCHES.map((_, i) => ({ id: String(i + 2), label: '', x: tx, y: ROW_H / 2 + i * PITCH, side })),
        ],
        render(c: LabDraw) {
          c.rect(0, 0, c.w, c.h, 'd-plate', 4);
          c.text(13, PITCH * 2 + 1, label === '+24 V' ? '+' : '0V', 'd-b', 'middle');
        },
      },
    });
  };
  rail('XP', 8, 'right', '+24 V');
  rail('XM', 406, 'left', '0 V');
  lab.wire('G1.L+', 'XP.1', { fixed: true });
  lab.wire('XM.1', 'G1.M', { fixed: true });

  const fuses = new Map<BranchId, Fuse>();
  const loads = new Map<BranchId, Load>();
  const ratingOf = (f: Fuse): number | null => (f.ratedAmps === LINK_AMPS ? null : f.ratedAmps);
  const setRating = (f: Fuse, amps: number | null): void => { f.ratedAmps = amps ?? LINK_AMPS; f.replace(); };

  BRANCHES.forEach((b, i) => {
    const y = TOP + i * PITCH;
    const fuse = lab.add(new Fuse(b.fuse, { ratedAmps: LINK_AMPS }), {
      x: 60, y, title: `${b.fuse} ${b.name}`,
      visual: {
        w: 88, h: ROW_H, bare: true,
        terminals: [{ id: '1', label: '', x: 0, y: ROW_H / 2, side: 'left' }, { id: '2', label: '', x: 88, y: ROW_H / 2, side: 'right' }],
        render(c: LabDraw, d: Device) {
          const f = d as Fuse;
          const amps = ratingOf(f);
          if (!protecting && amps === null) { c.line(0, 19, 88, 19); return; }
          c.rect(8, 3, 72, 32, f.blown ? 'd-box d-bad' : amps === null ? 'd-box d-dash' : 'd-box', 5);
          c.text(44, 16, f.blown ? `${b.fuse} 熔斷` : b.fuse, f.blown ? 'd-s d-warn' : 'd-s', 'middle');
          c.text(44, 30, amps === null ? '未裝' : `${amps} A`, amps === null ? 'd-s' : 'd-b', 'middle');
          if (!protecting) return;
          c.zone(6, 0, 76, ROW_H, {
            key: 'rating', label: `${b.fuse}：換成下一種規格`,
            // Also for a blown fuse: with the short still present, the same rating would only blow again.
            onClick: () => setRating(f, FUSES[(FUSES.indexOf(ratingOf(f)) + 1) % FUSES.length]),
          });
        },
      },
    });
    const load = lab.add(new Load(b.id, { amps: b.amps, minVolts: SUPPLY_MIN_VOLTS, enabled: i < 2 }), {
      x: 180, y, title: b.name,
      visual: {
        w: 196, h: ROW_H, bare: true,
        terminals: [{ id: '+', label: '', x: 0, y: ROW_H / 2, side: 'left' }, { id: '-', label: '', x: 196, y: ROW_H / 2, side: 'right' }],
        render(c: LabDraw, d: Device) {
          const l = d as Load;
          const isShort = l.constantAmps === null;
          c.rect(0, 0, c.w, c.h, isShort ? 'd-box d-bad' : 'd-box', 5);
          c.led(18, 19, 'green', l.active);
          c.text(30, 16, b.name, 'd-t');
          c.text(30, 31, isShort ? '⚡ 線路短路' : `${fmt(b.amps, 1)} A`, isShort ? 'd-s d-warn' : 'd-m');
          c.button(142, 9, 42, 20, l.enabled ? 'ON' : 'OFF', { key: 'enable', label: `${b.name}：啟用或停用`, onClick: () => { l.enabled = !l.enabled; } });
        },
      },
    });
    fuses.set(b.id, fuse);
    loads.set(b.id, load);
    lab.wire(`XP.${i + 2}`, `${b.fuse}.1`, { fixed: true });
    lab.wire(`${b.fuse}.2`, `${b.id}.+`, { fixed: true });
    lab.wire(`${b.id}.-`, `XM.${i + 2}`, { fixed: true });
  });
  const valve = loads.get('Y')!, valveFuse = fuses.get('Y')!;
  const valveAmps = BRANCHES.find((b) => b.id === 'Y')!.amps;

  const panel = controlPanel(box, { compact: true });
  const sizing = row(panel);
  const rating = select<Rating>(sizing, {
    label: 'G1 額定電流', value: '2.5', options: RATINGS.map((r) => ({ value: r, label: `${r} A` })),
    onChange: (v) => { psu.maxAmps = Number(v); psu.reset(); lab.update(); },
  });
  const estimate = numberField(sizing, {
    label: '你估算的總電流', value: 0, min: 0, max: 20, step: 0.1, unit: 'A', width: '8ch', onChange: () => check(),
  });
  button(sizing, { label: '五路全部啟用', onClick: () => { enableAll(); lab.update(); } });
  const faults = row(panel);
  const shortToggle = toggle(faults, { label: '⚡ 短路 Y1・Y2 這一路', onChange: (v) => { setShort(v); lab.update(); } });
  button(faults, { label: '復歸（換保險絲、重新送電）', onClick: () => { restore(); lab.update(); } });
  const view = kv(box, ['負載率', '判定']);
  const say = messageLine(box, '');
  const timers = timerBag();

  function enableAll(): void { loads.forEach((l) => { l.enabled = true; }); }
  function setShort(on: boolean): void {
    shorted = on;
    valve.constantAmps = on ? null : valveAmps;
    valve.ohms = on ? SHORT_OHMS : 24 / valveAmps;
  }
  function restore(): void { ratingAtTrip = undefined; fuses.forEach((f) => f.replace()); psu.reset(); }

  const allActive = (): boolean => [...loads.values()].every((l) => l.active);
  const estimateRight = (): boolean => estimate.valid && Math.abs(estimate.value - totalAmps(BRANCHES.map((b) => b.amps))) < 0.05;
  /** The other four branches stay alive while the valve branch is cut off by its own fuse. */
  const selective = (): boolean => shorted && valve.enabled && valveFuse.blown && valveFuse.ratedAmps >= valveAmps && !psu.tripped
    && BRANCHES.every((b) => b.id === 'Y' || (loads.get(b.id)!.active && !fuses.get(b.id)!.blown));

  function verdict(): [string, 'plain' | 'ok' | 'warn'] {
    if (protecting) {
      if (psu.tripped && shorted) {
        const r = ratingOf(valveFuse);
        if (r !== ratingAtTrip) return [`F3 已換成${r === null ? '「未裝」' : ` ${r} A`}，但 G1 還停在保護狀態。按「復歸」重新送電，看這次誰先斷。`, 'plain'];
        return [r === null
          ? 'Y1・Y2 一短路，G1 整台關機，PLC 也跟著斷電。替 F3 裝上保險絲，再按「復歸」試一次。'
          : `F3（${r} A）要 ${fmt(r * valveFuse.blowFactor, 1)} A 以上才會熔斷，G1 最多只給 ${fmt(psu.limitAmps, 2)} A 左右，還要分給其他路：G1 先關機了。換小一點的保險絲，再按「復歸」。`, 'warn'];
      }
      if (psu.tripped) return ['G1 過載關機。換大一點的電源，或停用一部分負載。', 'warn'];
      if (selective()) return ['只有 F3 熔斷，G1 沒有關機，PLC 與其他三路照常工作。這就是「選擇性」。', 'ok'];
      if (shorted && valveFuse.blown && valveFuse.ratedAmps < valveAmps) return [`F3 斷了沒錯，但 ${valveFuse.ratedAmps} A 比這一路的工作電流 ${valveAmps} A 還小，平時就會誤熔斷。請選不小於工作電流的規格。`, 'warn'];
      if (shorted && valveFuse.blown) return ['F3 熔斷了，但其他分路沒有全部在工作。把五路都啟用，才看得出是否真的只斷一路。', 'plain'];
      if (shorted) return ['短路的這一路沒有電流：先把 Y1・Y2 啟用，或檢查它的保險絲。', 'plain'];
      return ['點 F1–F5 換保險絲規格（未裝 → 1 → 2 → 4 → 6 A），再短路 Y1・Y2 這一路，看誰先斷電。', 'plain'];
    }
    if (psu.tripped) return ['G1 過載關機，全部負載一起斷電。換額定較大的電源，再送一次電。', 'warn'];
    if (!allActive()) return ['負載還沒有全部啟用。把五路都打開，才是電源真正要供應的電流。', 'plain'];
    if (!sizedWithMargin(psu.amps, psu.maxAmps)) return ['電源還撐得住，但負載率超過 80 %，沒有餘裕。', 'warn'];
    if (!estimateRight()) return ['電源夠用。把你估算的總電流填進「你估算的總電流」，和模擬核對。', 'plain'];
    return ['五路全開，負載率在 80 % 以下，估算值也和實際相符。', 'ok'];
  }

  function check(): void {
    if (!view) return;
    if (!psu.tripped) ratingAtTrip = undefined;
    else if (ratingAtTrip === undefined) ratingAtTrip = ratingOf(valveFuse);
    const factor = loadFactor(psu.amps, psu.maxAmps);
    view.set('負載率', psu.tripped ? 'G1 已關機' : `${fmt(psu.amps, 2)} A ÷ ${psu.maxAmps} A = ${Math.round(factor * 100)} %`);
    view.set('判定', psu.tripped ? '✕ 過載或短路' : sizedWithMargin(psu.amps, psu.maxAmps) ? '✓ 在 80 % 以內' : '△ 超過 80 %');
    say(...verdict());
    if (!protecting && !shorted && allActive() && !psu.tripped && sizedWithMargin(psu.amps, psu.maxAmps) && estimateRight()) ctx.completeTask('size-psu');
    if (protecting && selective()) ctx.completeTask('protect-branches');
  }
  lab.onSolved = check;

  function onStep(i: number): void {
    protecting = i >= PROTECT_STEP;
    timers.clear();
    sizing.style.display = protecting ? 'none' : '';
    faults.style.display = protecting ? '' : 'none';
    if (protecting) {
      // Protection only makes sense on a supply that carries the whole cabinet.
      if (psu.maxAmps < 5) rating.set('5', { silent: true });
      psu.maxAmps = Number(rating.value);
      enableAll();
    } else if (shorted) {
      shortToggle.set(false, { silent: true });
      setShort(false);
    }
    restore();
    lab.update();
  }

  return {
    onStep,
    destroy() { timers.clear(); lab.destroy(); },
    solve(taskId) {
      timers.clear();
      if (taskId === 'size-psu') {
        restore();
        rating.set('2.5');
        enableAll();
        lab.update();                                     // 3 A on a 2.5 A supply: watch it trip
        timers.later(1100, () => { rating.set('5'); });
        timers.later(1900, () => {
          estimate.set(totalAmps(BRANCHES.map((b) => b.amps)));
          say('示範：0.5＋0.3＋1.2＋0.6＋0.4 = 3.0 A。2.5 A 的電源過載關機；5 A 的負載率是 60 %，留有餘裕。', 'ok');
        });
      } else if (taskId === 'protect-branches') {
        shortToggle.set(false);
        fuses.forEach((f) => setRating(f, null));
        restore();
        enableAll();
        lab.update();
        timers.later(400, () => shortToggle.set(true));   // unprotected: everything goes dark
        timers.later(1500, () => {
          shortToggle.set(false);
          fuses.forEach((f) => setRating(f, 2));
          restore();
          lab.update();
        });
        timers.later(2400, () => {
          shortToggle.set(true);
          say('示範：先看沒有保護時 G1 整台關機；每路裝上 2 A 保險絲後再短路一次，只有 F3 熔斷（約需 3 A，G1 給得起），PLC 照常有電。', 'ok');
        });
      }
    },
  };
}
