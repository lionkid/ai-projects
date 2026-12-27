/**
 * Standard function blocks of IEC 61131-3 (timers, counters, edge detection, bistables).
 *
 * Every block is a small class with the outputs as public fields and one method:
 * `update(inputs, dtMs)` = "call the block once". `dtMs` is the time that has passed since the
 * previous call of the same instance; inside a PLC that is the scan time, so a timer can only
 * be as precise as one scan. All times are milliseconds.
 *
 * ```ts
 * const t = new TON();
 * t.update({ IN: true, PT: 30 }, 10);   // rising edge of IN: timing starts, ET = 0
 * t.update({ IN: true, PT: 30 }, 10);   // ET = 10
 * t.update({ IN: true, PT: 30 }, 10);   // ET = 20
 * t.update({ IN: true, PT: 30 }, 10).Q; // ET = 30 → Q = true
 * ```
 */
import type { TagType } from './tags';

/** INT limits used by the counters (IEC: CV stops counting at PVmax / PVmin). */
export const INT_MAX = 32767;
export const INT_MIN = -32768;

const elapsed = (dtMs: number): number => (Number.isFinite(dtMs) && dtMs > 0 ? dtMs : 0);
const preset = (pt: number): number => (Number.isFinite(pt) && pt > 0 ? pt : 0);

/**
 * On-delay timer. Q becomes TRUE once IN has been TRUE for PT; ET counts up and holds at PT.
 * IN = FALSE resets Q and ET immediately, so a short interruption restarts the delay.
 */
export class TON {
  Q = false;
  /** Elapsed time in ms, 0 … PT. */
  ET = 0;
  private timing = false;

  update(inputs: { IN: boolean; PT: number }, dtMs: number): this {
    const pt = preset(inputs.PT);
    if (!inputs.IN) { this.Q = false; this.ET = 0; this.timing = false; return this; }
    if (!this.timing) { this.timing = true; this.ET = 0; } // rising edge: timing starts in this call
    else this.ET += elapsed(dtMs);
    if (this.ET > pt) this.ET = pt;
    this.Q = this.ET >= pt;
    return this;
  }

  /** Back to the state after a cold restart. */
  reset(): void { this.Q = false; this.ET = 0; this.timing = false; }
}

/**
 * Off-delay timer. Q follows IN to TRUE immediately and falls PT after IN has gone FALSE.
 * ET counts while the delay runs, holds at PT and returns to 0 when IN is TRUE again.
 */
export class TOF {
  Q = false;
  ET = 0;
  private prevIn = false;

  update(inputs: { IN: boolean; PT: number }, dtMs: number): this {
    const pt = preset(inputs.PT);
    if (inputs.IN) { this.Q = true; this.ET = 0; }
    else if (this.Q) {
      if (this.prevIn) this.ET = 0; // falling edge: the off-delay starts in this call
      else this.ET += elapsed(dtMs);
      if (this.ET >= pt) { this.ET = pt; this.Q = false; }
    }
    this.prevIn = inputs.IN;
    return this;
  }

  reset(): void { this.Q = false; this.ET = 0; this.prevIn = false; }
}

/**
 * Pulse timer. A rising edge of IN starts a pulse of exactly PT on Q. The pulse cannot be
 * retriggered or shortened: IN is ignored while Q is TRUE. After the pulse ET holds at PT while
 * IN is still TRUE and returns to 0 when IN is FALSE.
 */
export class TP {
  Q = false;
  ET = 0;
  private prevIn = false;

  update(inputs: { IN: boolean; PT: number }, dtMs: number): this {
    const pt = preset(inputs.PT);
    if (this.Q) {
      this.ET += elapsed(dtMs);
      if (this.ET >= pt) { this.ET = pt; this.Q = false; if (!inputs.IN) this.ET = 0; }
    } else if (inputs.IN && !this.prevIn && pt > 0) {
      this.Q = true; this.ET = 0;
    } else if (!inputs.IN) {
      this.ET = 0;
    }
    this.prevIn = inputs.IN;
    return this;
  }

  reset(): void { this.Q = false; this.ET = 0; this.prevIn = false; }
}

/**
 * Up counter. Counts rising edges of CU; R = TRUE holds CV at 0 (reset has priority).
 * Q = (CV ≥ PV). CV stops at 32767.
 */
export class CTU {
  Q = false;
  CV = 0;
  private prevCu = false;
  private pv = 0;

  update(inputs: { CU: boolean; R?: boolean; PV: number }, _dtMs = 0): this {
    const edge = inputs.CU && !this.prevCu;
    this.prevCu = inputs.CU;
    this.pv = inputs.PV;
    if (inputs.R) this.CV = 0;
    else if (edge && this.CV < INT_MAX) this.CV += 1;
    this.Q = this.CV >= this.pv;
    return this;
  }

  /**
   * What R = TRUE does, without touching the edge memory of CU (used by the ladder reset output).
   * `pv` defaults to the PV of the last call.
   */
  clear(pv: number = this.pv): void { this.pv = pv; this.CV = 0; this.Q = this.CV >= pv; }

  reset(): void { this.Q = false; this.CV = 0; this.prevCu = false; this.pv = 0; }
}

/**
 * Down counter. LD = TRUE loads CV with PV (load has priority); rising edges of CD count down.
 * Q = (CV ≤ 0). CV stops at -32768. After a cold restart CV is 0, so Q is TRUE from the first call
 * until the first load.
 */
export class CTD {
  Q = false;
  CV = 0;
  private prevCd = false;
  private pv = 0;

  update(inputs: { CD: boolean; LD?: boolean; PV: number }, _dtMs = 0): this {
    const edge = inputs.CD && !this.prevCd;
    this.prevCd = inputs.CD;
    this.pv = inputs.PV;
    if (inputs.LD) this.CV = this.pv;
    else if (edge && this.CV > INT_MIN) this.CV -= 1;
    this.Q = this.CV <= 0;
    return this;
  }

  /**
   * What LD = TRUE does (CV := PV), without touching the edge memory of CD (used by the ladder
   * reset output). `pv` defaults to the PV of the last call.
   */
  load(pv: number = this.pv): void { this.pv = pv; this.CV = pv; this.Q = this.CV <= 0; }

  reset(): void { this.Q = false; this.CV = 0; this.prevCd = false; this.pv = 0; }
}

/**
 * Up/down counter. Priority: R (CV := 0), then LD (CV := PV), then counting. When CU and CD
 * both have a rising edge in the same call the count does not change. QU = (CV ≥ PV), QD = (CV ≤ 0).
 */
export class CTUD {
  QU = false;
  QD = false;
  CV = 0;
  private prevCu = false;
  private prevCd = false;

  update(inputs: { CU: boolean; CD: boolean; R?: boolean; LD?: boolean; PV: number }, _dtMs = 0): this {
    const up = inputs.CU && !this.prevCu;
    const down = inputs.CD && !this.prevCd;
    this.prevCu = inputs.CU;
    this.prevCd = inputs.CD;
    if (inputs.R) this.CV = 0;
    else if (inputs.LD) this.CV = inputs.PV;
    else if (up && !down) { if (this.CV < INT_MAX) this.CV += 1; }
    else if (down && !up) { if (this.CV > INT_MIN) this.CV -= 1; }
    this.QU = this.CV >= inputs.PV;
    this.QD = this.CV <= 0;
    return this;
  }

  reset(): void { this.QU = false; this.QD = false; this.CV = 0; this.prevCu = false; this.prevCd = false; }
}

/**
 * Rising-edge detector: Q is TRUE for exactly one call after CLK went FALSE → TRUE.
 * As the standard defines it (`Q := CLK AND NOT M; M := CLK;` with M initially FALSE), the block
 * also fires on its very first call when CLK is already TRUE.
 */
export class R_TRIG {
  Q = false;
  private m = false;

  update(inputs: { CLK: boolean }, _dtMs = 0): this {
    this.Q = inputs.CLK && !this.m;
    this.m = inputs.CLK;
    return this;
  }

  reset(): void { this.Q = false; this.m = false; }
}

/**
 * Falling-edge detector: Q is TRUE for exactly one call after CLK went TRUE → FALSE.
 * As the standard defines it (`Q := NOT CLK AND NOT M; M := NOT CLK;` with M initially FALSE),
 * the block also fires on its very first call when CLK is FALSE.
 */
export class F_TRIG {
  Q = false;
  private m = false;

  update(inputs: { CLK: boolean }, _dtMs = 0): this {
    this.Q = !inputs.CLK && !this.m;
    this.m = !inputs.CLK;
    return this;
  }

  reset(): void { this.Q = false; this.m = false; }
}

/** Set-dominant bistable: `Q1 := S1 OR (NOT R AND Q1)`. When both inputs are TRUE, Q1 is TRUE. */
export class SR {
  Q1 = false;

  update(inputs: { S1: boolean; R: boolean }, _dtMs = 0): this {
    this.Q1 = inputs.S1 || (!inputs.R && this.Q1);
    return this;
  }

  reset(): void { this.Q1 = false; }
}

/** Reset-dominant bistable: `Q1 := NOT R1 AND (S OR Q1)`. When both inputs are TRUE, Q1 is FALSE. */
export class RS {
  Q1 = false;

  update(inputs: { S: boolean; R1: boolean }, _dtMs = 0): this {
    this.Q1 = !inputs.R1 && (inputs.S || this.Q1);
    return this;
  }

  reset(): void { this.Q1 = false; }
}

export type FbType = 'TON' | 'TOF' | 'TP' | 'CTU' | 'CTD' | 'CTUD' | 'R_TRIG' | 'F_TRIG' | 'SR' | 'RS';
export type FunctionBlock = TON | TOF | TP | CTU | CTD | CTUD | R_TRIG | F_TRIG | SR | RS;

/** Formal parameters of a function block type: names and data types of its inputs and outputs. */
export interface FbInfo {
  inputs: Readonly<Record<string, TagType>>;
  outputs: Readonly<Record<string, TagType>>;
}

/** Interface of every standard block, used by the Structured Text compiler and by views. */
export const FB_INFO: Readonly<Record<FbType, FbInfo>> = {
  TON: { inputs: { IN: 'BOOL', PT: 'TIME' }, outputs: { Q: 'BOOL', ET: 'TIME' } },
  TOF: { inputs: { IN: 'BOOL', PT: 'TIME' }, outputs: { Q: 'BOOL', ET: 'TIME' } },
  TP: { inputs: { IN: 'BOOL', PT: 'TIME' }, outputs: { Q: 'BOOL', ET: 'TIME' } },
  CTU: { inputs: { CU: 'BOOL', R: 'BOOL', PV: 'INT' }, outputs: { Q: 'BOOL', CV: 'INT' } },
  CTD: { inputs: { CD: 'BOOL', LD: 'BOOL', PV: 'INT' }, outputs: { Q: 'BOOL', CV: 'INT' } },
  CTUD: { inputs: { CU: 'BOOL', CD: 'BOOL', R: 'BOOL', LD: 'BOOL', PV: 'INT' }, outputs: { QU: 'BOOL', QD: 'BOOL', CV: 'INT' } },
  R_TRIG: { inputs: { CLK: 'BOOL' }, outputs: { Q: 'BOOL' } },
  F_TRIG: { inputs: { CLK: 'BOOL' }, outputs: { Q: 'BOOL' } },
  SR: { inputs: { S1: 'BOOL', R: 'BOOL' }, outputs: { Q1: 'BOOL' } },
  RS: { inputs: { S: 'BOOL', R1: 'BOOL' }, outputs: { Q1: 'BOOL' } },
};

/** True when `name` (upper case, e.g. `TON`) is a standard function block type. */
export function isFbType(name: string): name is FbType {
  return Object.prototype.hasOwnProperty.call(FB_INFO, name);
}

/** Create an instance of a standard function block by type name. */
export function createFb(type: FbType): FunctionBlock {
  switch (type) {
    case 'TON': return new TON();
    case 'TOF': return new TOF();
    case 'TP': return new TP();
    case 'CTU': return new CTU();
    case 'CTD': return new CTD();
    case 'CTUD': return new CTUD();
    case 'R_TRIG': return new R_TRIG();
    case 'F_TRIG': return new F_TRIG();
    case 'SR': return new SR();
    case 'RS': return new RS();
  }
}
