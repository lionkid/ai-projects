/** Step 5: give PLC1 its planned address and point the SCADA tag at the right register. */
import type { LessonContext } from '@/types';
import { button, configPanel, el, ipField, numberField, simTitle, split, statusPill, taskChecker, type Scene } from '@/ui';
import { describeHostConfigIssue } from '@/sim/net';
import { autoNotice, lineView, netView } from './common';
import { PLC_REF_NET, SCADA_REF, type Station } from './station';

export function networkScene(host: HTMLElement, ctx: LessonContext, st: Station): Scene {
  autoNotice(host, st.enter(5));
  st.pressStart();
  simTitle(host, '網路與 SCADA', 'Modbus TCP · 502');
  const net = netView(host, st, () => st.lastPoll, 'Modbus TCP');

  const screen = el('div', { class: 'cap-screen' });
  const big = el('span', { class: 'big' }, '—'), sub = el('span', { class: 'sub' });
  screen.append(el('b', {}, 'SCADA1｜已檢查數量'), big);
  const pill = statusPill(screen, { text: '尚未讀取' });
  screen.append(sub);
  host.appendChild(screen);

  const [left, right] = split(host);
  const pp = configPanel(left, { title: 'PLC1 網路設定', subtitle: '乙太網路埠' });
  const cur = () => st.plcHost.iface(1);
  const fIp = ipField(pp.body, { label: 'IP 位址', value: cur().ip });
  const fMask = ipField(pp.body, { label: '子網路遮罩', value: cur().mask });
  const fGw = ipField(pp.body, { label: '預設閘道', value: cur().gateway, allowEmpty: true });
  button(pp.footer, { label: '套用', variant: 'primary', small: true, onClick: () => apply() });
  function apply(): void {
    const issues = st.setPlcNet({ ip: fIp.value, mask: fMask.value, gateway: fGw.value });
    const text = issues.length ? describeHostConfigIssue(issues[0]) : st.plcAtPlannedIp ? '已套用' : '已套用，但 IP 與規劃不同';
    pp.setStatus(text, text === '已套用' ? 'ok' : 'warn');
    net.refresh();
  }
  const sp = configPanel(right, { title: 'SCADA1 標籤設定', subtitle: '標籤「已檢查數量」' });
  const tIp = ipField(sp.body, { label: '設備 IP', value: st.scadaTag.ip, onChange: (v) => st.setScada({ ip: v }) });
  const tAddr = numberField(sp.body, { label: '保持暫存器位址（0 起算）', value: st.scadaTag.address, min: 0, max: 65535, integer: true, hint: 'FC 03，每 0.5 秒讀一次', onChange: (v) => st.setScada({ address: v }) });

  const good = () => st.plcAtPlannedIp && st.scada.good && st.scadaMatches.length >= 3;
  const check = taskChecker(ctx, { 'scada-reads-count': good });
  let frame = 0;
  const line = lineView(host, st, {
    controls: 'plc',
    onFrame() {
      if (++frame % 6 === 0) {
        big.textContent = st.scada.value === null ? '—' : String(st.scada.value);
        pill.set(st.scada.good ? '品質 Good' : '品質 Bad', st.scada.good ? 'ok' : 'danger');
        sub.textContent = `${st.scada.text}｜PLC 內的值 ${st.count}`;
      }
      check();
    },
  });
  return {
    destroy() { net.destroy(); line.destroy(); },
    async solve() {
      fIp.set(PLC_REF_NET.ip, { silent: true }); fMask.set(PLC_REF_NET.mask, { silent: true }); fGw.set(PLC_REF_NET.gateway, { silent: true });
      apply();
      tIp.set(SCADA_REF.ip, { silent: true }); tAddr.set(SCADA_REF.address, { silent: true });
      st.setScada(SCADA_REF);
      sp.setStatus('已改讀位址 10', 'ok');
      if (!st.plc.tags.bool('LineRun')) st.pressStart();
      await line.fastForward(good, 40);
    },
  };
}
