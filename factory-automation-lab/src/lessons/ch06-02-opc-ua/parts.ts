/**
 * Pieces shared by the scenes of the OPC UA lesson: the connection form of the client, the
 * service trace (a sequence diagram fed from the client's call log) and a few formatters.
 */
import './lesson.css';
import { button, configPanel, el, selectField, textField, type ConfigPanelHandle, type FieldHandle } from '@/ui';
import { SequenceDiagram } from '@/ui/sequenceDiagram';
import {
  describeConnectStep, describeService, describeStatus, formatStatus, isGood,
  type UaCallLogEntry, type UaConnectResult, type UaConnectService, type UaStatusCode,
} from '@/sim/opcua';
import { endpointKey, parseEndpointKey, type UaBench, type UserKey } from './logic';

export const fmtSimTime = (ms: number): string => `${(ms / 1000).toFixed(1)} s`;

/** `SignAndEncrypt|Basic256Sha256` → `SignAndEncrypt / Basic256Sha256`. */
export const endpointLabel = (key: string): string => key.replace('|', ' / ');

/** A status code as a coloured pill plus its meaning. */
export function statusLine(what: string, status: UaStatusCode | null): HTMLElement[] {
  if (status === null) return [el('span', { class: 'fa-pill muted' }, '未連線'), el('span', {}, `${what}：沒有 Session，請先連線。`)];
  return [
    el('span', { class: `fa-pill ${isGood(status) ? 'ok' : 'danger'}` }, status),
    el('span', {}, `${what} → ${formatStatus(status)}：${describeStatus(status)}`),
  ];
}

// ---------------------------------------------------------------------- connection form
const USER_LABELS: Record<UserKey, string> = {
  anonymous: 'Anonymous（匿名，不登入）',
  guest: 'guest／guest（observer：只能讀）',
  operator: 'operator／op123（operator：可寫 SetSpeed）',
  engineer: 'engineer／eng123（engineer：可寫全部參數）',
};

export interface ConnectForm {
  panel: ConfigPanelHandle;
  endpoint: FieldHandle<string>;
  user: FieldHandle<UserKey>;
  /** Press "connect" with the present selection. */
  connect(): UaConnectResult;
  disconnect(): void;
  /** Repaint the status pill from the bench. */
  refresh(): void;
}

export function connectForm(parent: HTMLElement, bench: UaBench, o: {
  title: string;
  /** Show an editable endpoint URL (default: fixed to the server's URL). */
  editableUrl?: boolean;
  onResult: (r: UaConnectResult) => void;
  onDisconnect: () => void;
}): ConnectForm {
  const panel = configPanel(parent, { title: o.title, subtitle: bench.server.endpointUrl, compact: true });
  const url = o.editableUrl
    ? textField(panel.body, { label: 'Endpoint URL', value: bench.server.endpointUrl, mono: true, hint: 'opc.tcp://主機:埠號（預設埠 4840）' })
    : null;
  if (url) url.el.style.gridColumn = '1 / -1';
  const endpoints = bench.server.endpoints;
  const endpoint = selectField<string>(panel.body, {
    label: '端點：Security Mode / Policy', hint: 'GetEndpoints 回報伺服器提供的端點',
    options: endpoints.map((e) => ({ value: endpointKey(e), label: `${endpointLabel(endpointKey(e))}［${e.userTokens.join('、')}］` })),
    value: endpointKey(endpoints[0]),
  });
  const user = selectField<UserKey>(panel.body, {
    label: '使用者（User Token）', hint: '登入後的角色決定能不能寫入',
    options: (Object.keys(USER_LABELS) as UserKey[]).map((value) => ({ value, label: USER_LABELS[value] })),
    value: 'anonymous',
  });
  const refresh = (): void => {
    const s = bench.session;
    if (s?.active) panel.setStatus(`已連線：${s.user ?? 'Anonymous'}（${s.role}）`, 'ok');
    else if (bench.lastConnect && bench.lastConnect.status !== 'Good') panel.setStatus(`連線失敗：${bench.lastConnect.status}`, 'danger');
    else panel.setStatus('未連線', 'muted');
  };
  const connect = (): UaConnectResult => {
    const r = bench.connect({ endpoint: parseEndpointKey(endpoint.value), user: user.value, endpointUrl: url ? url.value : undefined });
    refresh();
    o.onResult(r);
    return r;
  };
  const disconnect = (): void => {
    bench.disconnect();
    bench.lastConnect = null;
    refresh();
    o.onDisconnect();
  };
  button(panel.footer, { label: '連線', variant: 'primary', small: true, onClick: () => { connect(); } });
  button(panel.footer, { label: '中斷連線', small: true, onClick: disconnect });
  refresh();
  return { panel, endpoint, user, connect, disconnect, refresh };
}

// ------------------------------------------------------------------------ service trace
const CONNECT_SERVICES: readonly string[] = ['GetEndpoints', 'OpenSecureChannel', 'CreateSession', 'ActivateSession'];

export interface ServiceTrace {
  seq: SequenceDiagram;
  /** Draw the log entries the client has made since the last call. */
  flush(): void;
  divider(text: string): void;
  destroy(): void;
}

/** Sequence diagram of every service call between the client and the server, with an explanation line. */
export function serviceTrace(parent: HTMLElement, bench: UaBench, o: { maxHeight?: number } = {}): ServiceTrace {
  const box = el('div', { class: 'l62-trace' });
  parent.appendChild(box);
  const idle = '點一下圖中的訊息，這裡會說明那個服務在做什麼、為什麼成功或失敗。';
  const detail = el('p', { class: 'fa-note l62-detail' }, idle);
  const explain = (e: UaCallLogEntry): string => {
    if (CONNECT_SERVICES.includes(e.service)) {
      return describeConnectStep({ service: e.service as UaConnectService, outcome: e.status === 'Good' ? 'ok' : 'failed', status: e.status, detail: e.detail ?? '' });
    }
    return `${e.service}：${describeService(e.service)} → ${formatStatus(e.status)}：${describeStatus(e.status)}`;
  };
  const seq = new SequenceDiagram(box, {
    actors: [{ id: 'client', label: '用戶端 ENG1', kind: 'laptop' }, { id: 'server', label: '伺服器 PLC1 :4840', kind: 'plc' }],
    maxHeight: o.maxHeight ?? 230,
    emptyText: '（還沒有任何服務呼叫：按「連線」）',
    ariaLabel: 'OPC UA 服務呼叫時序圖',
    onSelect: (m) => { detail.textContent = explain(m.data as UaCallLogEntry); },
  });
  box.appendChild(detail);
  let drawn = 0;
  const flush = (): void => {
    const log = bench.client.log;
    for (; drawn < log.length; drawn++) {
      const e = log[drawn];
      if (e.service === 'Publish') continue;
      const time = fmtSimTime(e.tMs);
      const good = e.status === 'Good';
      if (!e.reachedServer) {
        // Either nothing answered, or the client itself refused to go on (it does not trust the server yet).
        const local = e.status === 'BadCertificateUntrusted' || e.status === 'BadCertificateTimeInvalid';
        if (local) seq.add({ from: 'client', to: 'client', label: `${e.service} 中止`, detail: `${e.status}（用戶端自己的判斷）`, tone: 'error', time, data: e });
        else seq.add({ from: 'client', to: 'server', label: e.service, detail: `${e.status}：沒有回應`, tone: 'lost', time, data: e });
        continue;
      }
      seq.add({ from: 'client', to: 'server', label: e.service, detail: e.summary, tone: 'request', time, data: e });
      seq.add({ from: 'server', to: 'client', label: good ? e.result ?? 'Good' : e.status, detail: good && e.result ? 'Good' : undefined, tone: good ? 'response' : 'error', dashed: true, data: e });
    }
  };
  return {
    seq, flush,
    divider: (text) => { seq.divider(text); },
    destroy: () => seq.destroy(),
  };
}
