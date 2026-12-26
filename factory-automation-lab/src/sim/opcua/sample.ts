/**
 * Sample server for lessons and demos: a bottle-filling line behind an OPC UA server.
 *
 *   Objects
 *   └─ Line1                      ns=2;s=Line1                 (folder)
 *      ├─ Filler                  ns=2;s=Line1.Filler
 *      │  ├─ Speed       Double   bottles/min, read only
 *      │  ├─ Count       UInt32   bottles since the last Reset
 *      │  ├─ State       String   Running / Stopped / Fault
 *      │  ├─ Temperature Double   °C, slow drift plus sensor noise
 *      │  ├─ SetSpeed    Double   writable by operator and engineer, 0–200
 *      │  ├─ FillVolume  Double   ml, writable by engineer only, 100–1000
 *      │  └─ Start(), Stop(), Reset()   methods for operator and engineer
 *      └─ Capper                  ns=2;s=Line1.Capper
 *         ├─ Torque      Double   N·m
 *         └─ State       String
 *
 * `tick(nowMs)` runs the little process model (every `scanMs`, like a PLC scan) and then the
 * OPC UA sampling and publishing. Everything is deterministic for a given seed.
 */
import { createRng } from '@/sim/util';
import type { UaEndpointConfig } from './security';
import { UaServer, type UaServerLimits, type UaUser } from './server';
import { UA_IDS } from './nodeId';

export const FILLING_LINE_NAMESPACE = 'urn:factory-automation-lab:filling-line';

/** NodeIds of the sample address space (namespace index 2). */
export const FILLING_LINE_NODES = {
  Line1: 'ns=2;s=Line1',
  Filler: 'ns=2;s=Line1.Filler',
  Speed: 'ns=2;s=Line1.Filler.Speed',
  Count: 'ns=2;s=Line1.Filler.Count',
  State: 'ns=2;s=Line1.Filler.State',
  Temperature: 'ns=2;s=Line1.Filler.Temperature',
  SetSpeed: 'ns=2;s=Line1.Filler.SetSpeed',
  FillVolume: 'ns=2;s=Line1.Filler.FillVolume',
  Start: 'ns=2;s=Line1.Filler.Start',
  Stop: 'ns=2;s=Line1.Filler.Stop',
  Reset: 'ns=2;s=Line1.Filler.Reset',
  Capper: 'ns=2;s=Line1.Capper',
  CapperTorque: 'ns=2;s=Line1.Capper.Torque',
  CapperState: 'ns=2;s=Line1.Capper.State',
} as const;

/** Accounts of the sample server. */
export const FILLING_LINE_USERS: readonly UaUser[] = [
  { name: 'guest', password: 'guest', role: 'observer' },
  { name: 'operator', password: 'op123', role: 'operator' },
  { name: 'engineer', password: 'eng123', role: 'engineer' },
];

export type FillingLineState = 'Running' | 'Stopped' | 'Fault';

export interface FillingLineOptions {
  /** Seed of the sensor noise. Default 1. */
  seed?: number;
  /** Default `opc.tcp://192.168.10.20:4840`. */
  endpointUrl?: string;
  /** Leave out the unsecured None endpoint with Anonymous, as a hardened server would. Default false. */
  secureOnly?: boolean;
  limits?: Partial<UaServerLimits>;
  /** Period of the process model in ms, like the scan of the PLC that feeds the server. Default 100. */
  scanMs?: number;
  /** Speed setpoint at start, bottles/min. Default 120. */
  setSpeed?: number;
}

export class FillingLineServer extends UaServer {
  /** NodeIds by name, e.g. `server.nodes.Speed`. */
  readonly nodes = FILLING_LINE_NODES;
  private readonly rng: ReturnType<typeof createRng>;
  private readonly scanMs: number;
  private modelMs = 0;
  private state: FillingLineState = 'Running';
  private speed: number;
  private bottles = 0;
  private sensorFailed = false;

  constructor(o: FillingLineOptions = {}) {
    const endpoints: UaEndpointConfig[] = [
      { securityMode: 'None', securityPolicy: 'None', userTokens: ['Anonymous'] },
      { securityMode: 'Sign', securityPolicy: 'Basic256Sha256', userTokens: ['UserName'] },
      { securityMode: 'SignAndEncrypt', securityPolicy: 'Basic256Sha256', userTokens: ['UserName'] },
      { securityMode: 'SignAndEncrypt', securityPolicy: 'Aes256_Sha256_RsaPss', userTokens: ['UserName'] },
    ];
    super({
      applicationName: 'FillingLine OPC UA Server', applicationUri: 'urn:factory-automation-lab:filling-line:server',
      endpointUrl: o.endpointUrl ?? 'opc.tcp://192.168.10.20:4840', endpoints: o.secureOnly ? endpoints.slice(1) : endpoints,
      users: FILLING_LINE_USERS.map((u) => ({ ...u })), limits: o.limits, productName: 'Filling Line Controller', softwareVersion: '2.4.1',
    });
    this.rng = createRng(o.seed ?? 1);
    this.scanMs = Math.max(10, o.scanMs ?? 100);
    const setSpeed = o.setSpeed ?? 120;
    this.speed = setSpeed;

    const s = this.space;
    const ns = s.registerNamespace(FILLING_LINE_NAMESPACE);
    s.addFolder(UA_IDS.ObjectsFolder, { browseName: 'Line1', ns, description: 'Bottling line 1.' });
    s.addObject(this.nodes.Line1, { browseName: 'Filler', description: 'Rotary filling machine.' });
    const f = this.nodes.Filler;
    s.addVariable(f, { browseName: 'Speed', dataType: 'Double', value: setSpeed, engineeringUnits: 'bottles/min', euRange: { low: 0, high: 200 }, description: 'Measured speed.' });
    s.addVariable(f, { browseName: 'Count', dataType: 'UInt32', value: 0, description: 'Bottles filled since the last Reset.' });
    s.addVariable(f, { browseName: 'State', dataType: 'String', value: 'Running', description: 'Running, Stopped or Fault.' });
    s.addVariable(f, { browseName: 'Temperature', dataType: 'Double', value: 21.5, engineeringUnits: '°C', euRange: { low: 0, high: 50 }, description: 'Product temperature at the filling valve.' });
    s.addVariable(f, { browseName: 'SetSpeed', dataType: 'Double', value: setSpeed, accessLevel: 'readwrite', writeRoles: ['operator', 'engineer'], engineeringUnits: 'bottles/min', euRange: { low: 0, high: 200 }, writeRange: { min: 0, max: 200 }, description: 'Speed setpoint.' });
    s.addVariable(f, { browseName: 'FillVolume', dataType: 'Double', value: 330, accessLevel: 'readwrite', writeRoles: ['engineer'], engineeringUnits: 'ml', writeRange: { min: 100, max: 1000 }, description: 'Recipe parameter; engineers only.' });
    s.addMethod(f, { browseName: 'Start', description: 'Start the filler (not possible while in Fault).' });
    s.addMethod(f, { browseName: 'Stop', description: 'Stop the filler.' });
    s.addMethod(f, { browseName: 'Reset', description: 'Acknowledge a fault and set Count to 0.' });
    s.addObject(this.nodes.Line1, { browseName: 'Capper', description: 'Capping machine.' });
    s.addVariable(this.nodes.Capper, { browseName: 'Torque', dataType: 'Double', value: 1.8, engineeringUnits: 'N·m', euRange: { low: 0, high: 5 }, description: 'Closing torque of the last cap.' });
    s.addVariable(this.nodes.Capper, { browseName: 'State', dataType: 'String', value: 'Running' });

    this.setMethod(this.nodes.Start, () => { if (this.state === 'Fault') return 'BadInvalidState'; this.state = 'Running'; this.publishState(); return 'Good'; });
    this.setMethod(this.nodes.Stop, () => { if (this.state === 'Running') this.state = 'Stopped'; this.publishState(); return 'Good'; });
    this.setMethod(this.nodes.Reset, () => { this.resetLine(); return 'Good'; });
  }

  /** The process as the machine itself knows it (not through OPC UA). */
  get line(): { state: FillingLineState; speed: number; count: number; setSpeed: number; sensorFailed: boolean } {
    return { state: this.state, speed: this.speed, count: Math.floor(this.bottles), setSpeed: Number(this.getValue(this.nodes.SetSpeed).value ?? 0), sensorFailed: this.sensorFailed };
  }

  /** Process side: a bottle jams. The line stops and stays in Fault until Reset is called. */
  injectFault(): void { this.state = 'Fault'; this.publishState(); }
  /** Process side: the same as the Reset method. */
  resetLine(): void {
    if (this.state === 'Fault') this.state = 'Stopped';
    this.bottles = 0;
    this.setValue(this.nodes.Count, 0);
    this.publishState();
  }
  /** Process side: start or stop like the methods do (no effect while in Fault). */
  setRunning(run: boolean): void {
    if (this.state === 'Fault') return;
    this.state = run ? 'Running' : 'Stopped';
    this.publishState();
  }
  /** Process side: break (or repair) the temperature sensor; the value's StatusCode becomes `BadSensorFailure`. */
  setSensorFailure(failed: boolean): void { this.sensorFailed = failed; }

  override tick(nowMs: number): void {
    while (this.modelMs + this.scanMs <= nowMs) {
      this.modelMs += this.scanMs;
      super.tick(this.modelMs);
      this.scan(this.scanMs / 1000, this.modelMs / 1000);
    }
    super.tick(nowMs);
  }

  private publishState(): void {
    this.setValue(this.nodes.State, this.state);
    this.setValue(this.nodes.CapperState, this.state);
  }

  /** One step of the process model. The numbers are made up for the lesson, not taken from a real machine. */
  private scan(dtS: number, tS: number): void {
    const n = this.nodes;
    const running = this.state === 'Running';
    const target = running ? Number(this.getValue(n.SetSpeed).value ?? 0) : 0;
    this.speed += (target - this.speed) * (1 - Math.exp(-dtS / 1.5)); // first-order lag, 1.5 s
    if (Math.abs(target - this.speed) < 0.05) this.speed = target; // below the display resolution: settled
    this.bottles += (this.speed / 60) * dtS;
    const noise = (amp: number): number => (this.rng.next() * 2 - 1) * amp;
    this.setValue(n.Speed, this.speed > 0.5 ? Math.round((this.speed + noise(0.4)) * 10) / 10 : 0);
    this.setValue(n.Count, Math.floor(this.bottles));
    this.publishState();
    const temperature = Math.round((21.5 + 1.2 * Math.sin((2 * Math.PI * tS) / 60) + noise(0.05)) * 100) / 100;
    if (this.sensorFailed) this.setValue(n.Temperature, null, { status: 'BadSensorFailure' });
    else this.setValue(n.Temperature, temperature);
    this.setValue(n.CapperTorque, this.speed > 0.5 ? Math.round((1.8 + noise(0.06)) * 100) / 100 : 0);
  }
}

/** The sample filling-line server. */
export function createFillingLineServer(options?: FillingLineOptions): FillingLineServer {
  return new FillingLineServer(options);
}
