/**
 * Turning a trace into animation steps.
 *
 * A trace is a flat list of events in the order they happened. To show it, a diagram has to
 * know which frames travel *together* (the copies a switch floods out of several ports) and
 * which events are merely consequences of an arrival (receive, learn, deliver, drop…).
 * `traceSteps()` does that grouping; `NetDiagram.playTrace()` (in `@/ui/netDiagram`) plays the
 * steps, and a lesson can also walk through them one at a time with its own 「下一步」 button.
 */
import type { TraceEvent } from './network';
import { isMovement } from './network';

export interface TraceStep {
  /**
   * `true`: the events put frames on links, and all of them move at the same time (animate
   * them together). `false`: things that happen at devices once a frame has arrived, or events
   * without a frame (a cable was unplugged, a storm was detected).
   */
  moving: boolean;
  /** The message the step belongs to (`TraceEvent.frameId`); 0 for events without a frame. */
  frameId: number;
  /** Hop depth of the events (`TraceEvent.wave`). */
  wave: number;
  /** The events of the step, in trace order. */
  events: TraceEvent[];
}

/**
 * Group trace events into steps: one step per (frame, hop, "moving or not"), in the order in
 * which each step first appears in the trace.
 *
 * ```ts
 * const mark = net.traceMark;
 * eng.ping('192.168.10.10', { count: 1 });
 * net.runUntilIdle();
 * for (const step of traceSteps(net.traceSince(mark))) {
 *   // step.moving: ARP request eng1 → sw1; then (not moving) sw1 receives and learns;
 *   // then (moving) the two flooded copies sw1 → plc1 and sw1 → hmi1 together; …
 * }
 * ```
 *
 * For one frame the order is always: what happens on arrival at hop *n* (not moving), then the
 * transmissions that leave from hop *n* (moving), then the arrivals at hop *n + 1*, and so on.
 */
export function traceSteps(events: readonly TraceEvent[]): TraceStep[] {
  const steps: TraceStep[] = [];
  const open = new Map<string, TraceStep>();
  for (const e of events) {
    if (!e.frameId) {
      steps.push({ moving: false, frameId: 0, wave: e.wave, events: [e] });
      continue;
    }
    const moving = isMovement(e);
    const key = `${e.frameId}/${e.wave}/${moving ? 'm' : 'i'}`;
    let step = open.get(key);
    if (!step) {
      step = { moving, frameId: e.frameId, wave: e.wave, events: [] };
      open.set(key, step);
      steps.push(step);
    }
    step.events.push(e);
  }
  return steps;
}
