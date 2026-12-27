import type { LessonContext } from '@/types';
import { button, configPanel, el, selectField, simTitle, statusPill, textField, toggle, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { FACTORY, HARDENED, REQUIRED_FIXES, USED_PORTS, applySettings, audit, buildHarden } from './logic';
import type { SnmpMode, SwitchSettings } from './logic';
import { testTable } from './lab';

const copy = (s: Readonly<SwitchSettings>): SwitchSettings => ({ ...s, ports: [...s.ports] });

/** Step 5: the settings page of SW1 with six insecure factory defaults, and an audit from ENG1. */
export function hardenScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, 'SW1 的設定頁：剛拆箱，全是出廠值', '設備加固');
  const lab = buildHarden();
  let form = copy(FACTORY);

  const diagram = new NetDiagram(host, { width: 440, height: 160, ariaLabel: 'SW1 與接在 port 1 到 4 的設備' });
  diagram.addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 220, y: 36, ports: 8 });
  (['plc1', 'hmi1', 'scada1', 'eng1'] as const).forEach((id, i) => {
    diagram.addNode({ id, kind: (['plc', 'hmi', 'server', 'laptop'] as const)[i], label: USED_PORTS[i], x: 62 + i * 105, y: 116, size: 42 });
  });
  for (const [id, a, b] of lab.cables) diagram.addLink({ id, a, b });

  const cfg = configPanel(host, { title: 'SW1 管理設定', subtitle: '192.168.10.2' });
  const edited = (): void => cfg.setStatus('尚未套用', 'warn');
  const password = textField(cfg.body, { label: '管理者 admin 的密碼', value: form.password, mono: true, maxLength: 40, hint: '至少 12 個字元', onInput: (v) => { form.password = v; edited(); } });
  const snmp = selectField<SnmpMode>(cfg.body, {
    label: 'SNMP（網管讀取狀態）', value: form.snmp,
    options: [
      { value: 'v2-public', label: 'v2c，community「public」' }, { value: 'v2-custom', label: 'v2c，自訂 community' },
      { value: 'v3', label: 'v3，驗證＋加密' }, { value: 'off', label: '關閉' },
    ],
    onChange: (v) => { form.snmp = v; edited(); },
  });
  const group = (caption: string): HTMLElement => { const g = el('div', { class: 'l0702-group' }, el('span', { class: 'cap' }, caption)); cfg.body.appendChild(g); return g; };
  const services = group('管理服務');
  const flag = (parent: HTMLElement, label: string, key: 'telnet' | 'http' | 'ssh' | 'https' | 'log') =>
    ({ key, t: toggle(parent, { label, value: form[key], onChange: (v) => { form[key] = v; edited(); } }) });
  const flags = [flag(services, 'Telnet（23）', 'telnet'), flag(services, 'HTTP（80）', 'http'), flag(services, 'SSH（22）', 'ssh'), flag(services, 'HTTPS（443）', 'https')];
  const portGroup = group('啟用的埠');
  const ports = form.ports.map((v, i) => toggle(portGroup, {
    label: `${i + 1}${USED_PORTS[i] ? ` ${USED_PORTS[i]}` : ' 空'}`, value: v, onChange: (on) => { form.ports[i] = on; edited(); },
  }));
  flags.push(flag(group('紀錄'), '把登入成功與失敗送到紀錄伺服器', 'log'));

  button(cfg.footer, { label: '套用並檢查', variant: 'primary', onClick: () => apply() });
  const production = statusPill(cfg.footer, { text: '', tone: 'muted' });
  const admin = statusPill(cfg.footer, { text: '', tone: 'muted' });

  host.appendChild(el('div', { class: 'l0702-head' }, '從 ENG1 實際檢查的結果'));
  const titles: [string, string][] = [['password', '管理密碼'], ['telnet', 'Telnet'], ['http', 'HTTP 網頁'], ['ports', '未使用的埠'], ['snmp', 'SNMP'], ['log', '登入紀錄']];
  const table = testTable(host, titles.map(([id, title]) => ({ id, title, want: '' })));

  function apply(): void {
    applySettings(lab, form);
    const a = audit(lab, form);
    diagram.syncFromNetwork(lab.net);
    for (const i of a.items) table.show({ ...i, events: [] });
    production.set(a.productionOk ? '產線通訊正常' : '產線通訊中斷！', a.productionOk ? 'ok' : 'danger');
    admin.set(a.adminOk ? '可用加密方式管理' : '沒有加密的管理方式', a.adminOk ? 'ok' : 'warn');
    cfg.setStatus('已套用', 'ok');
    const n = a.items.length;
    if (a.ok) {
      table.summary(`已修正 ${a.fixed} / ${n} 項，產線通訊正常，也還管得到這台交換器。${a.fixed < n ? '把剩下的也補起來更好。' : ''}`, 'ok');
      ctx.completeTask('harden-device');
    } else if (!a.productionOk) table.summary('PLC1、HMI1 或 SCADA1 斷線了：停用埠之前，要先確認上面沒有設備。', 'bad');
    else if (a.fixed >= REQUIRED_FIXES) table.summary('項目修好了，但你也把自己鎖在門外：至少要留 SSH 或 HTTPS 其中一種管理方式。', 'bad');
    else table.summary(`目前合格 ${a.fixed} / ${n} 項。改好設定後按「套用並檢查」。`, 'info');
  }

  function showForm(): void {
    password.set(form.password, { silent: true });
    snmp.set(form.snmp, { silent: true });
    for (const f of flags) f.t.set(form[f.key], { silent: true });
    ports.forEach((t, i) => t.set(form.ports[i], { silent: true }));
  }

  apply();
  cfg.setStatus('出廠值', 'warn');

  return {
    destroy() { diagram.destroy(); },
    solve(taskId) {
      if (taskId !== 'harden-device') return;
      form = copy(HARDENED);
      showForm();
      apply();
      table.summary('做法：換掉預設密碼；先開 SSH／HTTPS，再關 Telnet／HTTP；停用空的 port 5–8；SNMP 改 v3；打開登入紀錄。', 'ok');
    },
  };
}
