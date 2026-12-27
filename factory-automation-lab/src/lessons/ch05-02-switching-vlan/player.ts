/** Plays a trace on the diagram and writes it to the log; a newer run or an abort supersedes it. */
import type { LogConsoleHandle, LogLevel } from '@/ui';
import type { NetDiagram, NetTone } from '@/ui/netDiagram';
import { describeStep, shortFrameLabel } from '@/sim/net';
import type { TraceEvent } from '@/sim/net';
import type { Lab } from './logic';

/** Playback speed of the model solutions: still visible, but quick. */
export const FAST = 2.6;

/** Colour of everything that belongs to a VLAN (cables cannot be recoloured, badges and frames can). */
export function vlanTone(vlan: number): NetTone { return vlan === 10 ? 'accent' : vlan === 20 ? 'data' : 'muted'; }

function levelOf(e: TraceEvent): LogLevel {
  if (e.kind === 'drop') return 'error';
  if (e.kind === 'send') return 'tx';
  if (e.kind === 'deliver') return 'rx';
  if (e.kind === 'forward' || e.kind === 'flood' || e.kind === 'mirror') return 'info';
  return 'muted';
}

export class Player {
  private run = 0;
  constructor(private lab: Lab, private diagram: NetDiagram, private log: LogConsoleHandle) {}

  /** Start a new run: whatever was still playing is superseded. */
  begin(): number {
    this.diagram.stop();
    this.diagram.clearMarks();
    return ++this.run;
  }

  current(run: number): boolean { return run === this.run; }

  /** Resolves to false when the run was superseded meanwhile. */
  async play(run: number, events: TraceEvent[], t0: number, o: { speed?: number; tone?: (e: TraceEvent) => NetTone | undefined; onEvent?: (e: TraceEvent) => void } = {}): Promise<boolean> {
    if (!this.current(run)) return false;
    await this.diagram.playTrace(events, {
      speed: o.speed ?? 1.2,
      tone: o.tone,
      label: (e) => (e.frame ? `${shortFrameLabel(e.frame)}${e.frame.vlan === undefined ? '' : `｜VLAN ${e.frame.vlan}`}` : undefined),
      onEvent: o.onEvent,
      onStep: (step) => {
        if (!this.current(run)) return;
        for (const line of describeStep(step, { network: this.lab.net })) {
          this.log.log(line.text, { level: levelOf(line.event), t: `${(line.event.tMs - t0).toFixed(1)} ms` });
        }
      },
    });
    return this.current(run);
  }

  /** Forget the running playback (settings changed, scene closed). */
  abort(): void { this.begin(); }
}
