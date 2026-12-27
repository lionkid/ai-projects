/**
 * Scene "secure" (steps 5 and 7): the server has no None endpoint any more, and neither side
 * knows the other's certificate. The learner connects, reads which side refused, and moves the
 * certificates to the trust lists of the client and of the server.
 */
import type { LessonContext } from '@/types';
import { button, clear, createLoop, el, note, simTitle, taskChecker, type Scene } from '@/ui';
import { describeConnectStep, formatStatus, type TrustList, type UaConnectResult } from '@/sim/opcua';
import { UaBench } from './logic';
import { connectForm, endpointLabel, serviceTrace } from './parts';

const shortPrint = (t: string): string => (t.match(/.{1,2}/g) ?? []).slice(0, 10).join(' ') + ' …';

export function secureScene(host: HTMLElement, ctx: LessonContext): Scene {
  const bench = new UaBench({ secureOnly: true });
  const timers = new Set<number>();
  const later = (ms: number, fn: () => void): void => {
    const id = window.setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
  };

  simTitle(host, '安全連線：端點、憑證互信、登入', 'Security');
  const stack = el('div', { class: 'l62-stack' });
  host.appendChild(stack);

  const form = connectForm(stack, bench, { title: '用戶端 ENG1 的連線設定', onResult, onDisconnect });
  const connNote = el('p', { class: 'fa-note l62-msg' }, '伺服器已關閉 None 端點。選好端點與使用者後按「連線」，看看停在哪一步。');
  form.panel.el.appendChild(connNote);

  // ------------------------------------------------------------------ trust lists
  const pair = el('div', { class: 'l62-pair' });
  stack.appendChild(pair);
  const clientCard = el('div', { class: 'l62-card', 'data-trust': 'client' });
  const serverCard = el('div', { class: 'l62-card', 'data-trust': 'server' });
  pair.append(clientCard, serverCard);

  function paintList(card: HTMLElement, o: { title: string; intro: string; own: string; list: TrustList }): void {
    clear(card);
    card.append(el('h4', {}, o.title), el('p', {}, o.intro), el('div', { class: 'l62-sub' }, '自己的憑證'), el('div', { class: 'l62-tag' }, `指紋 ${shortPrint(o.own)}`));
    const section = (caption: string, kind: 'rejected' | 'trusted', empty: string): void => {
      card.appendChild(el('div', { class: 'l62-sub' }, caption));
      const certs = o.list[kind];
      if (!certs.length) { card.appendChild(el('div', { class: 'l62-none' }, empty)); return; }
      for (const c of certs) {
        const box = el('div', { class: `l62-cert ${kind}` }, el('span', {}, c.subject), el('code', {}, `指紋 ${shortPrint(c.thumbprint)}`));
        if (kind === 'rejected') button(box, { label: '移到信任清單', small: true, variant: 'primary', onClick: () => { o.list.trust(c.thumbprint); changed(); } });
        else button(box, { label: '取消信任', small: true, onClick: () => { o.list.reject(c.thumbprint); changed(); } });
        card.appendChild(box);
      }
    };
    section('被拒絕的憑證', 'rejected', '（空的）');
    section('信任清單', 'trusted', '（空的）');
  }
  function paintLists(): void {
    paintList(clientCard, { title: '用戶端 ENG1 的憑證管理', intro: '你信任哪些伺服器？', own: bench.client.certificate.thumbprint, list: bench.client.trustList });
    paintList(serverCard, { title: '伺服器 PLC1 的憑證管理', intro: '以管理者身分登入 PLC1：它信任哪些用戶端？', own: bench.server.certificate.thumbprint, list: bench.server.trustList });
  }
  function changed(): void {
    paintLists();
    connNote.textContent = bench.connected
      ? '信任清單已修改。它在建立連線時檢查：中斷後再連一次，才看得到影響。'
      : '信任清單已修改。再按一次「連線」試試。';
  }

  const traceBox = el('div', { class: 'l62-block' });
  stack.appendChild(traceBox);
  traceBox.appendChild(el('div', { class: 'l62-cap' }, '連線的四個服務'));
  const trace = serviceTrace(traceBox, bench, { maxHeight: 260 });
  note(stack, '模擬沒有真的加密；憑證指紋是示意值。信任檢查、錯誤狀態碼與發生的位置則照伺服器的行為計算。');

  const check = taskChecker(ctx, { 'connect-secure': () => bench.secureSession });

  function onResult(r: UaConnectResult): void {
    trace.divider(`連線：${endpointLabel(form.endpoint.value)}，${form.user.value}`);
    trace.flush();
    if (r.session) {
      connNote.textContent = `已連線：${endpointLabel(form.endpoint.value)}，使用者 ${r.session.user ?? 'Anonymous'}（${r.session.role}）。${r.session.endpoint.securityMode === 'Sign' ? '這個端點只簽章，內容沒有加密，旁人仍看得到。' : '訊息經過簽章與加密。'}`;
    } else {
      const k = r.steps.findIndex((s) => s.outcome === 'failed');
      connNote.textContent = `停在第 ${k + 1} 步 ${r.failedAt ?? ''}：${k >= 0 ? describeConnectStep(r.steps[k]) : formatStatus(r.status)}`;
    }
    paintLists();
    check();
  }
  function onDisconnect(): void {
    trace.flush();
    connNote.textContent = '已中斷連線。';
  }

  paintLists();
  const loop = createLoop((dt) => bench.advance(dt * 1000));
  loop.start();

  return {
    destroy() {
      loop.stop();
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
      trace.destroy();
      bench.disconnect();
    },
    solve(taskId) {
      if (taskId !== 'connect-secure') return;
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
      // Start from strangers again, so that both refusals can be seen.
      form.disconnect();
      bench.client.trustList.remove(bench.server.certificate.thumbprint);
      bench.server.trustList.remove(bench.client.certificate.thumbprint);
      form.endpoint.set('SignAndEncrypt|Basic256Sha256');
      form.user.set('operator');
      paintLists();
      later(300, () => { form.connect(); });
      later(1000, () => { bench.client.trustList.trust(bench.server.certificate.thumbprint); changed(); });
      later(1500, () => { form.connect(); });
      later(2300, () => { bench.server.trustList.trust(bench.client.certificate.thumbprint); changed(); });
      later(2900, () => {
        const r = form.connect();
        if (r.session) connNote.textContent = `示範完成：先讓用戶端信任 PLC1，再到 PLC1 把 ENG1 移到信任清單，第三次連線成功。${connNote.textContent ?? ''}`;
      });
    },
  };
}
