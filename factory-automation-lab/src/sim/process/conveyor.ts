/**
 * Belt conveyor with items, sensors, pushers and stopper gates.
 *
 * Geometry is one-dimensional: positions are metres along the belt, 0 at the infeed, `lengthM` at
 * the discharge end. An item covers the interval [x, x + lengthM], where `x` is its rear
 * (upstream) edge. The belt moves in +x for a positive speed.
 *
 * Inside one `step(dt)` the belt speed is constant, so every sensor edge, pusher hit, spawn and
 * delivery is placed at its exact instant, independent of `dt`. That is what makes the model
 * usable for questions like "is this pulse longer than one PLC scan?".
 *
 * Simplifications: items never slip on the belt (except when a gate holds them: then the belt
 * slides underneath, as on an accumulation conveyor); a pusher removes an item instantly when it
 * reaches full extension; items have no width or mass.
 */
import { createRng, type Rng } from '@/sim/util';
import { Cylinder } from './pneumatic';

export interface ItemSpec {
  /** Length along the belt in m. Default 0.2. */
  lengthM?: number;
  /** Free-form category, e.g. 'box', 'bottle', 'metal', 'reject'. Default 'box'. */
  kind?: string;
  /** Tall items also interrupt `'height'` sensors. Default false. */
  tall?: boolean;
}

export interface ConveyorItem {
  readonly id: number;
  /** Rear (upstream) edge in m; the item covers [x, x + lengthM]. */
  x: number;
  lengthM: number;
  kind: string;
  tall: boolean;
  /** True while a closed stopper, an extended pusher or the item in front holds the item back. */
  held: boolean;
}

/** A fixed item description, or a function called for every new item (index counts from 0). */
export type ItemSource = ItemSpec | ((index: number, rng: Rng) => ItemSpec);

export type SpawnRule =
  | {
    /** A new item every `everyS` seconds (an upstream machine with a fixed cycle). */
    type: 'interval';
    everyS: number;
    /** Time of the first item in s. Default 0. */
    firstAtS?: number;
    item?: ItemSource;
  }
  | {
    /** A new item as soon as the previous one has moved on by a random clear gap (minGapM…maxGapM). */
    type: 'random';
    minGapM: number;
    maxGapM: number;
    item?: ItemSource;
  };

export interface SensorOptions {
  id: string;
  /** Position of the beam in m. */
  x: number;
  /** `'photo'` (default): any item interrupts the beam. `'height'`: mounted high, only tall items do. */
  type?: 'photo' | 'height';
  /** Restrict detection to these kinds (e.g. an inductive sensor that only sees 'metal'). */
  kinds?: string[];
}

export interface ConveyorSensor {
  readonly id: string;
  x: number;
  readonly type: 'photo' | 'height';
  kinds?: string[];
  /** True while an item is in the beam (state at the end of the last step). */
  blocked: boolean;
  /** Number of times the beam has been interrupted (rising edges). */
  pulses: number;
  /** Time of the last rising / falling edge in s (NaN before the first one). */
  lastOnAt: number;
  lastOffAt: number;
  /** Length of the last completed pulse in s (NaN before the first one). */
  lastPulseS: number;
}

export interface PusherOptions {
  id: string;
  /** Centre of the push plate in m. */
  x: number;
  /** Width of the push plate along the belt in m. Default 0.2. */
  widthM?: number;
  /** Stroke times in s. Default 0.3 each. */
  extendS?: number;
  retractS?: number;
}

/**
 * Pneumatic pusher across the belt. An item whose centre is within the plate when the plate
 * reaches full extension is pushed off the belt. While the plate is not fully retracted it blocks
 * the lane: items arriving from upstream are held at its edge.
 */
export class ConveyorPusher {
  readonly id: string;
  x: number;
  widthM: number;
  /** Solenoid valve command: true = extend, false = retract (spring return). */
  command = false;
  /** The actuator; set `cylinder.stuck = true` to inject a fault. */
  readonly cylinder: Cylinder;
  /** Items pushed off so far. */
  pushed = 0;
  /** Full strokes that found nothing in front of the plate. */
  misses = 0;

  constructor(o: PusherOptions) {
    this.id = o.id;
    this.x = o.x;
    this.widthM = o.widthM ?? 0.2;
    this.cylinder = new Cylinder({ extendS: o.extendS ?? 0.3, retractS: o.retractS ?? o.extendS ?? 0.3 });
  }

  /** 0 = retracted … 1 = fully across the belt. */
  get extension(): number { return this.cylinder.position; }
  /** Reed switch "extended". */
  get extended(): boolean { return this.cylinder.extended; }
  /** Reed switch "retracted" (home). */
  get retracted(): boolean { return this.cylinder.retracted; }
}

export interface StopperOptions {
  id: string;
  /** Position of the gate in m. */
  x: number;
  /** Initial state. Default false (open). */
  closed?: boolean;
}

/** Stopper gate: while closed, an item reaching it is held and the following items queue up behind it. */
export interface ConveyorStopper {
  readonly id: string;
  x: number;
  closed: boolean;
}

export interface ConveyorOptions {
  /** Length of the belt in m. */
  lengthM: number;
  /** Initial belt speed in m/s. Default 0. */
  speed?: number;
  /** Belt travel per motor revolution in m, for `setMotorRpm()` (see `beltMetersPerMotorRev`). */
  metersPerRev?: number;
  sensors?: SensorOptions[];
  pushers?: PusherOptions[];
  stoppers?: StopperOptions[];
  /** How items arrive at the infeed; omit to add items by hand with `addItem()`. */
  spawn?: SpawnRule | null;
  /** Seed for random gaps and for `ItemSource` functions. Default 1. */
  seed?: number;
  /** Upper limit of items on the belt (no more are spawned beyond it). Default 200. */
  maxItems?: number;
}

export type ConveyorEvent =
  | { type: 'sensor'; time: number; sensorId: string; blocked: boolean; itemId: number }
  | { type: 'spawn'; time: number; itemId: number; kind: string }
  | { type: 'delivered'; time: number; itemId: number; kind: string }
  | { type: 'pushed'; time: number; itemId: number; kind: string; pusherId: string }
  | { type: 'push-miss'; time: number; pusherId: string }
  | { type: 'fell-off'; time: number; itemId: number; kind: string };

export interface ConveyorCounts {
  spawned: number;
  /** Items that left over the discharge end. */
  delivered: number;
  /** Items pushed off by any pusher. */
  pushed: number;
  /** Items that fell off the infeed end while the belt ran backwards. */
  fellOff: number;
  byKind: Record<string, { delivered: number; pushed: number }>;
}

/** Belt travel per motor revolution for a drive drum of the given diameter behind a gearbox i : 1. */
export function beltMetersPerMotorRev(drumDiameterM: number, gearRatio: number): number {
  return (Math.PI * drumDiameterM) / gearRatio;
}

const EPS = 1e-9;

/**
 * ```ts
 * const line = new Conveyor({
 *   lengthM: 3, speed: 0.3,
 *   spawn: { type: 'interval', everyS: 2, item: { lengthM: 0.25, kind: 'box' } },
 *   sensors: [{ id: 'PE1', x: 1.0 }, { id: 'PE2', x: 2.0 }],
 *   pushers: [{ id: 'P1', x: 2.15, widthM: 0.3 }],
 * });
 * line.speed = motorOn ? 0.3 : 0;          // or line.setMotorRpm(vfd.motorRpm)
 * line.pusher('P1').command = plc.q.push;
 * for (const ev of line.step(dt)) if (ev.type === 'sensor') log(ev.time, ev.sensorId, ev.blocked);
 * plc.i.pe1 = line.sensor('PE1').blocked;
 * ```
 */
export class Conveyor {
  readonly lengthM: number;
  /** Belt speed in m/s (negative = backwards). Constant during a step. */
  speed: number;
  metersPerRev: number;
  /** Items on the belt, in no particular order. */
  readonly items: ConveyorItem[] = [];
  readonly sensors: ConveyorSensor[];
  readonly pushers: ConveyorPusher[];
  readonly stoppers: ConveyorStopper[];
  spawn: SpawnRule | null;
  /**
   * Hold back new items. The timer of an interval rule keeps running meanwhile: an item that became
   * due during the pause appears the moment the pause ends, and the cycle continues from there.
   */
  spawnPaused = false;
  maxItems: number;
  /** Simulated time in s. */
  time = 0;
  /** Distance the belt has moved in total (signed), m — e.g. for an encoder or the belt animation. */
  travel = 0;
  readonly counts: ConveyorCounts = { spawned: 0, delivered: 0, pushed: 0, fellOff: 0, byKind: {} };
  /** What happened during the last step, in time order. */
  events: ConveyorEvent[] = [];
  private rng: Rng;
  private nextId = 1;
  private spawnIndex = 0;
  private nextSpawnAt: number;
  private nextSpec: Required<ItemSpec> | null = null;
  private nextGap = 0;

  constructor(o: ConveyorOptions) {
    if (!(o.lengthM > 0)) throw new Error('Conveyor: lengthM must be positive');
    this.lengthM = o.lengthM;
    this.speed = o.speed ?? 0;
    this.metersPerRev = o.metersPerRev ?? 0;
    this.maxItems = o.maxItems ?? 200;
    this.rng = createRng(o.seed ?? 1);
    this.sensors = (o.sensors ?? []).map((s) => ({
      id: s.id, x: s.x, type: s.type ?? 'photo', kinds: s.kinds,
      blocked: false, pulses: 0, lastOnAt: NaN, lastOffAt: NaN, lastPulseS: NaN,
    }));
    this.pushers = (o.pushers ?? []).map((p) => new ConveyorPusher(p));
    this.stoppers = (o.stoppers ?? []).map((s) => ({ id: s.id, x: s.x, closed: !!s.closed }));
    this.spawn = o.spawn ?? null;
    this.nextSpawnAt = this.spawn?.type === 'interval' ? this.spawn.firstAtS ?? 0 : 0;
  }

  sensor(id: string): ConveyorSensor { return find(this.sensors, id, 'sensor'); }
  pusher(id: string): ConveyorPusher { return find(this.pushers, id, 'pusher'); }
  stopper(id: string): ConveyorStopper { return find(this.stoppers, id, 'stopper'); }

  /** Set the belt speed from the motor speed (uses `metersPerRev`). */
  setMotorRpm(rpm: number): void { this.speed = (rpm / 60) * this.metersPerRev; }

  /** Put an item on the belt by hand; `x` is its rear edge (default 0, the infeed). */
  addItem(spec: ItemSpec & { x?: number } = {}): ConveyorItem {
    const item: ConveyorItem = {
      id: this.nextId++, x: spec.x ?? 0, lengthM: spec.lengthM ?? 0.2, kind: spec.kind ?? 'box', tall: !!spec.tall, held: false,
    };
    this.items.push(item);
    this.counts.spawned++;
    return item;
  }

  /** Take an item off the belt by hand. Returns false when the id is not on the belt. */
  removeItem(id: number): boolean {
    const k = this.items.findIndex((it) => it.id === id);
    if (k < 0) return false;
    this.items.splice(k, 1);
    return true;
  }

  /** Remove everything from the belt (counters are kept). */
  clearItems(): void { this.items.length = 0; }

  /** Zero all counters and sensor pulse counts. */
  resetCounts(): void {
    const c = this.counts;
    c.spawned = 0; c.delivered = 0; c.pushed = 0; c.fellOff = 0; c.byKind = {};
    for (const s of this.sensors) s.pulses = 0;
    for (const p of this.pushers) { p.pushed = 0; p.misses = 0; }
  }

  /** Advance by `dt` seconds. Returns the events of this step (also in `events`). */
  step(dt: number): ConveyorEvent[] {
    const events: ConveyorEvent[] = [];
    this.events = events;
    if (!(dt > 0)) return events;
    const v = Number.isFinite(this.speed) ? this.speed : 0;
    for (const p of this.pushers) p.cylinder.command(p.command);
    let tau = 0;
    this.trySpawn(events);
    // Event loop: run to the next instant at which something changes (a pusher reaches an end
    // position, an item is due at the infeed), handle it, repeat. The cap only guards against
    // pathological input; the last pass always runs to the end of the step.
    let waitForRoom = true;
    for (let guard = 0; tau < dt - 1e-12; guard++) {
      let h = dt - tau;
      let spawnDue = false;     // this pass ends at the predicted instant the infeed becomes free
      if (guard < 500) {
        for (const p of this.pushers) {
          const te = p.cylinder.timeToEnd();
          if (te > 1e-12 && te < h) h = te;
        }
        const onTimer = this.spawn?.type === 'interval' && this.time < this.nextSpawnAt - EPS;
        const ts = this.timeToSpawn(v, waitForRoom);
        if (ts > 1e-12 && ts < h) { h = ts; spawnDue = !onTimer; }
      }
      const wasOut = this.pushers.map((p) => p.cylinder.position >= 1);
      this.advance(h, v, events);
      tau += h;
      this.time += h;
      this.travel += v * h;
      this.pushers.forEach((p, k) => {
        p.cylinder.advance(h);
        if (!wasOut[k] && p.cylinder.position >= 1) this.push(p, events);
      });
      const before = this.counts.spawned;
      this.trySpawn(events);
      // The infeed did not clear as predicted (the rearmost item is being held): stop predicting.
      if (spawnDue && this.counts.spawned === before) waitForRoom = false;
    }
    this.refreshSensors(events);
    events.sort((a, b) => a.time - b.time);
    return events;
  }

  // ---- spawning ---------------------------------------------------------

  private makeSpec(): Required<ItemSpec> {
    const src = this.spawn?.item;
    const s = typeof src === 'function' ? src(this.spawnIndex, this.rng) : src ?? {};
    return { lengthM: s.lengthM ?? 0.2, kind: s.kind ?? 'box', tall: !!s.tall };
  }

  /** Clear length needed at the infeed for the next item, or null when nothing is waiting. */
  private infeedNeed(): number | null {
    const rule = this.spawn;
    if (!rule || this.spawnPaused || this.items.length >= this.maxItems) return null;
    if (rule.type === 'interval' && this.time < this.nextSpawnAt - EPS) return null;
    if (!this.nextSpec) {
      this.nextSpec = this.makeSpec();
      this.nextGap = rule.type === 'random' && this.spawnIndex > 0
        ? this.rng.range(Math.min(rule.minGapM, rule.maxGapM), Math.max(rule.minGapM, rule.maxGapM)) : 0;
    }
    return this.nextSpec.lengthM + this.nextGap;
  }

  private trySpawn(events: ConveyorEvent[]): void {
    if (this.speed < 0) return;                       // nothing is fed onto a belt that runs backwards
    const need = this.infeedNeed();
    if (need === null || !this.nextSpec) return;
    for (const it of this.items) if (it.x < need - EPS) return;   // infeed still occupied
    const spec = this.nextSpec;
    const item: ConveyorItem = { id: this.nextId++, x: 0, lengthM: spec.lengthM, kind: spec.kind, tall: spec.tall, held: false };
    this.items.push(item);
    this.counts.spawned++;
    this.spawnIndex++;
    this.nextSpec = null;
    if (this.spawn?.type === 'interval') {
      // On time: keep the exact phase. Late (infeed was occupied, feed was paused): the cycle restarts now.
      const late = this.time > this.nextSpawnAt + EPS;
      this.nextSpawnAt = (late ? this.time : this.nextSpawnAt) + this.spawn.everyS;
    }
    events.push({ type: 'spawn', time: this.time, itemId: item.id, kind: item.kind });
  }

  /**
   * Seconds until the next item can appear (Infinity when that does not depend on time alone).
   * `predictRoom`: also predict when a waiting item finds room at the infeed.
   */
  private timeToSpawn(v: number, predictRoom: boolean): number {
    const rule = this.spawn;
    if (!rule || this.spawnPaused || v < 0) return Infinity;
    if (rule.type === 'interval' && this.time < this.nextSpawnAt - EPS) return this.nextSpawnAt - this.time;
    const need = this.infeedNeed();
    if (need === null || !(v > 0) || !predictRoom) return Infinity;
    // Waiting for room: the rearmost item has to clear the infeed.
    let rear: ConveyorItem | null = null;
    for (const it of this.items) if (!rear || it.x < rear.x) rear = it;
    if (!rear || rear.x >= need) return Infinity;
    return (need - rear.x) / v;
  }

  // ---- motion -----------------------------------------------------------

  private detects(s: ConveyorSensor, it: ConveyorItem): boolean {
    if (s.type === 'height' && !it.tall) return false;
    return !s.kinds || s.kinds.includes(it.kind);
  }

  /** Move everything for `h` seconds during which nothing but item positions changes. */
  private advance(h: number, v: number, events: ConveyorEvent[]): void {
    const t0 = this.time;
    // Per sensor: intervals [from, to] (seconds into this segment) during which an item is in the beam.
    const spans: { from: number; to: number; id: number }[][] = this.sensors.map(() => []);
    const gone: ConveyorItem[] = [];

    const gates: number[] = [];
    if (v > 0) {
      for (const s of this.stoppers) if (s.closed) gates.push(s.x);
      for (const p of this.pushers) {
        const c = p.cylinder;
        if (c.position > 0 || (c.extending && !c.stuck)) gates.push(p.x - p.widthM / 2);
      }
    }
    const order = this.items.slice().sort((a, b) => (v >= 0 ? b.x - a.x : a.x - b.x));
    let ahead = Infinity;     // rear edge (after this segment) of the item in front
    for (const it of order) {
      const x0 = it.x, len = it.lengthM;
      let x1 = x0 + v * h;
      let present = h;        // the item exists during [0, present]
      let leaves: 'delivered' | 'fell-off' | null = null;
      if (v > 0) {
        let limit = ahead - len;
        for (const g of gates) if (x0 + len <= g + EPS) limit = Math.min(limit, g - len);
        x1 = Math.max(x0, Math.min(x1, limit));
        it.held = x1 < x0 + v * h - 1e-12;
        const xEnd = this.lengthM - len / 2;          // centre over the end of the belt
        if (x1 >= xEnd) { x1 = Math.max(x0, xEnd); present = (x1 - x0) / v; leaves = 'delivered'; }
        ahead = leaves ? Infinity : x1;
      } else if (v < 0) {
        it.held = false;
        const xEnd = -len / 2;
        if (x1 <= xEnd) { x1 = Math.min(x0, xEnd); present = (x0 - x1) / -v; leaves = 'fell-off'; }
      } else it.held = false;

      // Beam of a sensor at sx is interrupted while  sx − len < x ≤ sx.
      this.sensors.forEach((s, k) => {
        if (!this.detects(s, it)) return;
        const lo = s.x - len, hi = s.x;
        const inWindow = (x: number) => x > lo && x <= hi;
        let from: number, to: number;
        if (v > 0) {
          if (!(x0 <= hi && x1 > lo)) return;
          from = x0 > lo ? 0 : (lo - x0) / v;
          to = inWindow(x1) ? present : (hi - x0) / v;
        } else if (v < 0) {
          if (!(x0 > lo && x1 <= hi)) return;
          from = x0 <= hi ? 0 : (x0 - hi) / -v;
          to = inWindow(x1) ? present : (x0 - lo) / -v;
        } else {
          if (!inWindow(x0)) return;
          from = 0; to = present;
        }
        from = Math.min(Math.max(0, from), present);
        to = Math.min(Math.max(from, to), present);
        spans[k].push({ from, to: leaves || to < h - 1e-12 ? to : Infinity, id: it.id });
      });

      it.x = x1;
      if (leaves) {
        gone.push(it);
        const time = t0 + present;
        if (leaves === 'delivered') { this.counts.delivered++; this.kindCount(it.kind).delivered++; }
        else this.counts.fellOff++;
        events.push({ type: leaves, time, itemId: it.id, kind: it.kind });
      }
    }
    for (const it of gone) this.removeItem(it.id);

    // Merge the spans of each sensor into its blocked/clear timeline and emit the edges.
    this.sensors.forEach((s, k) => {
      const list = spans[k].sort((a, b) => a.from - b.from);
      let blocked = s.blocked;
      let i = 0;
      // Whatever was in the beam at the start of the segment is no longer there.
      if (blocked && !(list.length && list[0].from <= 1e-12)) { this.edge(s, false, t0, -1, events); blocked = false; }
      while (i < list.length) {
        const first = list[i];
        let to = first.to, lastId = first.id;
        let j = i + 1;
        while (j < list.length && list[j].from <= to + 1e-12) {
          if (list[j].to > to) { to = list[j].to; lastId = list[j].id; }
          j++;
        }
        if (!blocked) { this.edge(s, true, t0 + first.from, first.id, events); blocked = true; }
        if (to !== Infinity) { this.edge(s, false, t0 + to, lastId, events); blocked = false; }
        i = j;
      }
    });
  }

  private push(p: ConveyorPusher, events: ConveyorEvent[]): void {
    const lo = p.x - p.widthM / 2, hi = p.x + p.widthM / 2;
    const hit = this.items.filter((it) => { const c = it.x + it.lengthM / 2; return c >= lo - EPS && c <= hi + EPS; });
    if (!hit.length) { p.misses++; events.push({ type: 'push-miss', time: this.time, pusherId: p.id }); return; }
    for (const it of hit) {
      this.removeItem(it.id);
      p.pushed++;
      this.counts.pushed++;
      this.kindCount(it.kind).pushed++;
      events.push({ type: 'pushed', time: this.time, itemId: it.id, kind: it.kind, pusherId: p.id });
    }
  }

  private kindCount(kind: string): { delivered: number; pushed: number } {
    return (this.counts.byKind[kind] ??= { delivered: 0, pushed: 0 });
  }

  private edge(s: ConveyorSensor, blocked: boolean, time: number, itemId: number, events: ConveyorEvent[]): void {
    s.blocked = blocked;
    if (blocked) { s.pulses++; s.lastOnAt = time; }
    else { s.lastOffAt = time; if (!Number.isNaN(s.lastOnAt)) s.lastPulseS = time - s.lastOnAt; }
    events.push({ type: 'sensor', time, sensorId: s.id, blocked, itemId });
  }

  /** Bring the sensor states in line with the item positions (after pushes, manual changes). */
  private refreshSensors(events: ConveyorEvent[]): void {
    for (const s of this.sensors) {
      let by = -1;
      for (const it of this.items) {
        if (this.detects(s, it) && it.x > s.x - it.lengthM && it.x <= s.x) { by = it.id; break; }
      }
      if ((by >= 0) !== s.blocked) this.edge(s, by >= 0, this.time, by, events);
    }
  }
}

function find<T extends { id: string }>(list: T[], id: string, what: string): T {
  const x = list.find((e) => e.id === id);
  if (!x) throw new Error(`Conveyor: unknown ${what} "${id}"`);
  return x;
}
