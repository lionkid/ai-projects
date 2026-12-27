/** The drawing shared by the topology scene and the ring scene. */
import type { NetDiagram } from '@/ui/netDiagram';
import type { DeviceKind } from '@/ui';
import { CABLES, HOST_DEFS } from './logic';
import type { HostId, TopologyKind } from './logic';

export const VIEW = { width: 440, height: 328, maxScale: 1.12 };

const KIND: Record<HostId, DeviceKind> = { plc1: 'plc', rio1: 'io', hmi1: 'hmi' };

interface Place { x: number; y: number }
const STAR: Record<string, Place> = { sw1: { x: 220, y: 90 }, plc1: { x: 76, y: 220 }, rio1: { x: 220, y: 220 }, hmi1: { x: 364, y: 220 } };
/** Line and ring share one layout, so that the ring is visibly the line plus cable C. */
const TRIANGLE: Record<string, Place> = {
  sw1: { x: 220, y: 56 }, sw2: { x: 112, y: 178 }, sw3: { x: 328, y: 178 },
  plc1: { x: 56, y: 72 }, rio1: { x: 112, y: 262 }, hmi1: { x: 328, y: 262 },
};

/** Draw the devices and cables of a topology; ids equal those of the simulation. */
export function drawTopology(d: NetDiagram, kind: TopologyKind): void {
  const at = kind === 'star' ? STAR : TRIANGLE;
  for (const id of kind === 'star' ? ['sw1'] : ['sw1', 'sw2', 'sw3']) {
    d.addNode({ id, kind: 'switch', label: id.toUpperCase(), ...at[id], ports: kind === 'star' ? ['1', '2', '3'] : ['1', '7', '8'] });
  }
  for (const h of HOST_DEFS) d.addNode({ id: h.id, kind: KIND[h.id], label: h.name, sublabel: h.ip, ...at[h.id], size: 40 });
  for (const c of CABLES[kind]) d.addLink({ id: c.id, a: c.a, b: c.b, label: c.trunk ? c.id : undefined });
}

export const hostName = (id: HostId): string => HOST_DEFS.find((h) => h.id === id)!.name;
