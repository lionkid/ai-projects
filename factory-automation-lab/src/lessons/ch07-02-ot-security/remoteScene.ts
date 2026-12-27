import type { LessonContext } from '@/types';
import { button, controlPanel, el, optionCards, select, simTitle, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { IP, REMOTE_TESTS, buildRemote, runRemoteTests } from './logic';
import type { Plan, RemoteConfig } from './logic';
import { player, replayTests, testTable } from './lab';

const PLAN_NOTE: Record<Plan, string> = {
  forward: 'R1 把公開位址的 502 埠轉給 PLC1。沒有登入這一關，所以下面三項設定用不上。',
  vpn: 'VPN 登入後，廠商的筆電就像直接插在控制網路上。',
  jump: 'VPN 登入後只到得了 DMZ 的跳板主機；跳板主機只能連 PLC1 的 502。',
};

/** Step 4: choose a remote-access design and prove it with six tests. */
export function remoteScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '廠商要從外面維護 PLC1', '遠端連線方案');
  const lab = buildRemote();
  let destroyed = false;
  const cfg: RemoteConfig = { plan: null, account: 'shared', window: 'always', log: false };

  const diagram = new NetDiagram(host, { width: 440, height: 340, ariaLabel: '網際網路、DMZ 與控制區由 R1 隔開' });
  diagram.addZone({ id: 'net', label: '網際網路', x: 4, y: 4, w: 432, h: 118, tone: 'danger' })
    .addZone({ id: 'dmz', label: 'DMZ', x: 4, y: 188, w: 200, h: 148, tone: 'warn' })
    .addZone({ id: 'ctl', label: '控制區', x: 212, y: 188, w: 224, h: 148, tone: 'ok' })
    .addNode({ id: 'vendor', kind: 'laptop', label: '廠商工程師', x: 62, y: 76, size: 40 })
    .addNode({ id: 'inet', kind: 'cloud', label: '網際網路', x: 226, y: 46, ports: 3 })
    .addNode({ id: 'stranger', kind: 'laptop', label: '不明來源', x: 382, y: 76, size: 40 })
    .addNode({ id: 'r1', kind: 'firewall', label: 'R1', x: 165, y: 154, ports: ['wan', 'dmz', 'ctl'] })
    .addNode({ id: 'jump1', kind: 'server', label: '跳板主機', x: 90, y: 262, size: 40 })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', x: 244, y: 292, size: 36 })
    .addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 346, y: 226, ports: 3 })
    .addNode({ id: 'rio1', kind: 'io', label: 'RIO1', x: 402, y: 294, size: 36 });
  for (const [id, a, b] of lab.cables) diagram.addLink({ id, a, b });
  const replay = player(diagram);

  const cards = optionCards(host, {
    prompt: '選一個方案', minWidth: 170,
    options: [
      { id: 'forward', title: 'A　埠轉發', desc: '在 R1 把 PLC1 的 502 埠開到網際網路上', kind: 'router' },
      { id: 'vpn', title: 'B　VPN 直達控制區', desc: '登入 VPN 後，可連到整個控制網路', kind: 'laptop' },
      { id: 'jump', title: 'C　VPN＋跳板主機', desc: '登入 VPN 後只到 DMZ，再由跳板主機連 PLC1', kind: 'server' },
    ],
    onChange: (id) => { cfg.plan = id as Plan; changed(); },
  });

  const panel = controlPanel(host, { compact: true });
  const account = select<RemoteConfig['account']>(panel, {
    label: '帳號', value: cfg.account, options: [{ value: 'shared', label: '廠商共用一組帳號密碼' }, { value: 'named', label: '個人帳號＋多因素驗證' }],
    onChange: (v) => { cfg.account = v; changed(); },
  });
  const window_ = select<RemoteConfig['window']>(panel, {
    label: '開放時段', value: cfg.window, options: [{ value: 'always', label: '一直開著' }, { value: 'limited', label: '約定時段才開，逾時關閉' }],
    onChange: (v) => { cfg.window = v; changed(); },
  });
  const log = select<'off' | 'on'>(panel, {
    label: '連線紀錄', value: 'off', options: [{ value: 'off', label: '不留' }, { value: 'on', label: '記錄帳號、時間與操作' }],
    onChange: (v) => { cfg.log = v === 'on'; changed(); },
  });
  const bar = el('div', { class: 'fa-inline', style: { margin: '0.4rem 0' } });
  host.appendChild(bar);
  button(bar, { label: '執行測試', variant: 'primary', onClick: () => { void run(5); } });
  button(bar, { label: '跳到結果', small: true, onClick: () => replay.skip() });
  const table = testTable(host, REMOTE_TESTS);
  table.reset('先選方案、調整設定，再執行測試。');

  function changed(): void {
    replay.cancel();
    if (cfg.plan) cards.setNote(PLAN_NOTE[cfg.plan]);
    table.reset('設定已變更，請執行測試。');
  }

  async function run(speed: number): Promise<void> {
    if (!cfg.plan) { table.summary('還沒選方案。', 'bad'); return; }
    const results = runRemoteTests(lab, cfg);
    if (!(await replayTests(replay, table, results, speed)) || destroyed) return;
    const failed = results.filter((r) => !r.pass).length;
    if (failed) { table.summary(`有 ${failed} 項不合格。看紅色的說明，想想要換方案還是改設定。`, 'bad'); return; }
    table.summary('全部合格：對的人、在對的時間、只到得了該去的設備，而且留下紀錄。', 'ok');
    ctx.completeTask('pick-remote-access');
  }

  return {
    destroy() { destroyed = true; replay.cancel(); diagram.destroy(); },
    async solve(taskId) {
      if (taskId !== 'pick-remote-access') return;
      Object.assign(cfg, { plan: 'jump', account: 'named', window: 'limited', log: true } satisfies RemoteConfig);
      cards.set('jump', { silent: true });
      account.set('named', { silent: true });
      window_.set('limited', { silent: true });
      log.set('on', { silent: true });
      changed();
      await run(14);
      if (!destroyed) table.summary(`做法：選 C，路徑只有「廠商 → 跳板主機 → PLC1（${IP.plc1}）」；再改用個人帳號、限定時段並留下紀錄。`, 'ok');
    },
  };
}
