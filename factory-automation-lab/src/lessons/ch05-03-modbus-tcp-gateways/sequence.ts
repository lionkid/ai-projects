/** Draws one read through GW1 as a sequence diagram: SCADA1 → GW1 → station → GW1 → SCADA1. */
import type { SequenceDiagram, SeqActor } from '@/ui/sequenceDiagram';
import { describeException } from '@/sim/modbus';
import { hex2, hexBytes } from '@/sim/util';
import { STATIONS, type ReadResult, type StationId } from './logic';

const ICON: Record<StationId, SeqActor['kind']> = { tc1: 'controller', pm1: 'meter', vfd1: 'drive' };

export function readActors(unitId: number): SeqActor[] {
  const st = STATIONS.find((s) => s.unitId === unitId);
  return [
    { id: 'scada1', label: 'SCADA1', kind: 'server' },
    { id: 'gw1', label: 'GW1', kind: 'gateway' },
    { id: 'station', label: st ? `${st.name}（站號 ${unitId}）` : `站號 ${unitId}（無此站）`, kind: st ? ICON[st.id] : 'controller' },
  ];
}

const at = (t: number): string => `${t >= 100 ? Math.round(t) : t.toFixed(1)} ms`;
const exceptionText = (code: number | undefined): string => `例外 ${hex2(code ?? 0)}（${describeException(code ?? 0).zh}）`;

/** Replace the content of `seq` with the story of one read. Times count from the moment SCADA1 pressed 「讀取」. */
export function drawRead(seq: SequenceDiagram, r: ReadResult): void {
  seq.clear();
  seq.setActors(readActors(r.query.unitId));
  const fc = `FC ${hex2(r.query.fc)}`;
  const g = r.gateway;
  if (r.target !== 'gateway' || !g) {
    seq.add({ from: 'scada1', to: 'gw1', label: `TCP 請求：Unit ID ${r.query.unitId}、${fc}`, tone: 'lost', time: at(0) });
    seq.note(`請求沒有到達 GW1：目標 IP 填的是 ${r.query.ip}`, { over: ['scada1', 'gw1'], tone: 'danger' });
    return;
  }
  // SCADA1 may give up in the middle of the gateway's work: insert that at the right moment.
  const gaveUp = r.status === 'timeout';
  let toldGiveUp = false;
  const giveUpBefore = (t: number): void => {
    if (!gaveUp || toldGiveUp || t < r.waitedMs) return;
    toldGiveUp = true;
    seq.note(`${at(r.waitedMs)}：SCADA1 逾時，放棄這個請求`, { over: 'scada1', tone: 'danger' });
  };
  const arrival = r.arrivalMs ?? 0;
  const unit = g.unitId ?? r.query.unitId;
  seq.add({ from: 'scada1', to: 'gw1', label: `TCP 請求：Unit ID ${unit}、${fc}`, detail: hexBytes(r.requestAdu), tone: 'request', time: at(arrival) });
  if (g.status === 'no-route') {
    seq.add({ from: 'gw1', to: 'gw1', label: `Unit ID ${unit} 不在站號對應範圍`, detail: 'RS-485 上什麼都沒送', tone: 'note' });
  } else {
    seq.add({ from: 'gw1', to: 'gw1', label: `拆掉 MBAP，Unit ID ${unit} → 站號 ${unit}，補上 CRC`, tone: 'note' });
  }
  g.attempts.forEach((tx, i) => {
    const start = tx.startMs - r.t0;
    const silent = tx.status !== 'ok' && tx.status !== 'exception';
    giveUpBefore(start);
    seq.add({
      from: 'gw1', to: 'station', label: g.attempts.length > 1 ? `RTU 請求（第 ${i + 1} 次）` : 'RTU 請求',
      detail: hexBytes(tx.request.bytes), tone: silent ? 'lost' : 'request', time: at(start),
    });
    const end = start + tx.totalMs;
    if (silent) {
      giveUpBefore(end);
      seq.note(`${at(end)}：等了 ${Math.round(tx.totalMs)} ms，沒有回應`, { over: ['gw1', 'station'], tone: 'warn' });
    } else {
      seq.add({
        from: 'station', to: 'gw1', label: tx.status === 'exception' ? `RTU ${exceptionText(tx.exceptionCode)}` : 'RTU 回應',
        detail: hexBytes(tx.response?.bytes ?? []), tone: tx.status === 'exception' ? 'error' : 'response', dashed: true, time: at(end),
      });
    }
  });
  if (!g.response) return;
  const sent = arrival + g.totalMs;
  giveUpBefore(sent);
  const what = g.exceptionCode === undefined ? 'TCP 回應' : exceptionText(g.exceptionCode);
  seq.add({
    from: 'gw1', to: 'scada1', label: gaveUp ? `${what}：太晚了` : what, detail: hexBytes(g.response),
    tone: gaveUp ? 'lost' : g.exceptionCode === undefined ? 'response' : 'error', dashed: true, time: at(gaveUp ? sent : r.waitedMs),
  });
}
