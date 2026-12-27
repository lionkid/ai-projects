/** Pieces shared by the scenes: packet trace, checklist, cards, cancellable waits. */
import './lesson.css';
import { SequenceDiagram, type SeqActor } from '@/ui/sequenceDiagram';
import { describeBrokerEvent, describePacket, type BrokerEvent, type MqttBroker, type MqttPacket } from '@/sim/mqtt';
import { el } from '@/ui';

/** The course writes 發布 everywhere; the toolkit's descriptions use the variant 發佈. */
export const zh = (text: string): string => text.replaceAll('發佈', '發布');

export const seconds = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;
export const shortTopic = (t: string): string => t.replace(/^demo\/plant1\/(filling\/)?/, '…/');

const ACKS = new Set(['CONNACK', 'SUBACK', 'UNSUBACK', 'PUBACK', 'PUBREC', 'PUBCOMP', 'PINGRESP']);

/** The diagram already shows who sends to whom, so the label only needs type, QoS and short topic. */
function label(p: MqttPacket): string {
  const id = p.packetId ? ` #${p.packetId}` : '';
  switch (p.type) {
    case 'PUBLISH': return `PUBLISH QoS ${p.qos ?? 0}${id}${p.dup ? ' DUP' : ''}${p.retain ? ' RETAIN' : ''}`;
    case 'SUBSCRIBE': return `SUBSCRIBE ${shortTopic(p.topic ?? '')}`;
    case 'CONNACK': return p.returnCode ? `CONNACK rc=${p.returnCode}` : 'CONNACK';
    case 'CONNECT': case 'SUBACK': case 'UNSUBACK': case 'UNSUBSCRIBE': return p.type;
    default: return `${p.type}${id}`;
  }
}

export interface TraceOptions {
  actors: SeqActor[];
  /** Actor id for a client id; null hides the packet. */
  lane?: (clientId: string) => string | null;
  hide?: (p: MqttPacket) => boolean;
  /** Broker decisions to show as notes. */
  events?: BrokerEvent['kind'][];
  maxHeight?: number;
  maxRows?: number;
  emptyText?: string;
  /** Own arrow texts for a PUBLISH instead of QoS, topic and payload. */
  publishText?: (p: MqttPacket) => { label: string; detail: string };
  /** Extra explanation of the selected packet. */
  explain?: (p: MqttPacket) => string;
}

/** Sequence diagram fed by a broker, with one line under it that explains the clicked packet. */
export function packetTrace(host: HTMLElement, broker: MqttBroker, o: TraceOptions): { seq: SequenceDiagram; destroy(): void } {
  const lane = o.lane ?? ((id: string) => id);
  const detail = el('p', { class: 'fa-note' }, '點一下封包，這裡會說明它的意義。');
  const seq = new SequenceDiagram(host, {
    actors: o.actors, maxHeight: o.maxHeight ?? 260, maxRows: o.maxRows ?? 200, emptyText: o.emptyText, ariaLabel: 'MQTT 封包時序圖',
    onSelect: (m) => { const p = m.data as MqttPacket; detail.textContent = zh(describePacket(p)) + (o.explain ? o.explain(p) : ''); },
  });
  host.appendChild(detail);
  const offPacket = broker.onPacket((p) => {
    if (p.type === 'PINGREQ' || p.type === 'PINGRESP' || o.hide?.(p)) return;
    const id = lane(p.clientId);
    if (id === null) return;
    const up = p.dir === 'c2b';
    const ack = ACKS.has(p.type);
    const refused = (p.type === 'CONNACK' && !!p.returnCode) || (p.type === 'SUBACK' && p.returnCode === 0x80);
    const own = p.type === 'PUBLISH' ? o.publishText?.(p) : undefined;
    seq.add({
      from: up ? id : 'broker', to: up ? 'broker' : id, label: own?.label ?? label(p),
      detail: own ? own.detail : p.type === 'PUBLISH' ? `${shortTopic(p.topic ?? '')} = ${p.payload || '（空）'}` : undefined,
      tone: p.lost ? 'lost' : refused ? 'error' : ack ? 'response' : 'request', dashed: ack, data: p,
    });
  });
  const kinds = new Set(o.events ?? []);
  const offEvent = broker.onEvent((e) => {
    if (kinds.has(e.kind)) seq.note(zh(describeBrokerEvent(e)), { over: 'broker', tone: 'warn' });
  });
  return { seq, destroy() { offPacket(); offEvent(); seq.destroy(); } };
}

/** Live checklist: what the simulation has verified so far. */
export function checklist(parent: HTMLElement, items: string[]): (state: boolean[]) => void {
  const lis = items.map((t) => el('li', {}, t));
  parent.appendChild(el('ul', { class: 'mq-checks' }, lis));
  return (state) => lis.forEach((li, i) => li.classList.toggle('ok', !!state[i]));
}

export function card(parent: HTMLElement, title: string): { el: HTMLElement; set(big: string, sub?: string, tone?: 'ok' | 'danger' | 'warn' | 'muted'): void } {
  const big = el('div', { class: 'big' }, '–');
  const sub = el('div', { class: 'sub' });
  const box = el('div', { class: 'mq-card' }, el('h4', {}, title), big, sub);
  parent.appendChild(box);
  return {
    el: box,
    set(b, s = '', tone) {
      if (big.textContent !== b) big.textContent = b;
      if (sub.textContent !== s) sub.textContent = s;
      const color = tone ? `var(--${tone === 'muted' ? 'fg-muted' : tone})` : '';
      if (big.style.color !== color) big.style.color = color;
    },
  };
}

/** `await wait(ms)` that never resumes once the scene is gone. */
export function waiter(): { wait(ms: number): Promise<void>; cancel(): void } {
  const timers = new Set<number>();
  return {
    wait: (ms) => new Promise((resolve) => {
      const t = window.setTimeout(() => { timers.delete(t); resolve(); }, ms);
      timers.add(t);
    }),
    cancel() { timers.forEach((t) => window.clearTimeout(t)); timers.clear(); },
  };
}
