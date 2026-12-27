import type { LessonContext } from '@/types';
import { button, clear, dataTable, el, row, controlPanel, select, simTitle, statusPill, tabs, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { IP, POLICY_TESTS, buildPlant, decidedBy, draftProblem, isBroad, reached, runPolicyTests, send, shadowedBy, toRule } from './logic';
import type { PlantLab, RuleDraft } from './logic';
import { player, replayTests, testTable } from './lab';

const ADDRESSES: [string, string][] = [
  ['any', '任意'], [IP.pc1, `辦公室 PC　${IP.pc1}`], [IP.mes1, `MES1　${IP.mes1}`], [IP.scada1, `SCADA1　${IP.scada1}`], [IP.plc1, `PLC1　${IP.plc1}`],
  ['10.20.0.0/24', '整個辦公網路　10.20.0.0/24'], ['192.168.30.0/24', '整個監控區　192.168.30.0/24'], ['192.168.10.0/24', '整個控制區　192.168.10.0/24'],
];
type HostId = keyof PlantLab['hosts'];

/** Step 3: replace "allow any" on R1 by an allow-list; four tests send real packets. */
export function firewallScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, 'R1 的防火牆規則', '由上而下，第一條符合的決定');
  const lab = buildPlant();
  const { r1 } = lab;
  let destroyed = false;
  let defaultPolicy: 'allow' | 'deny' = 'deny';
  let drafts: RuleDraft[] = [{ action: 'allow', src: 'any', dst: 'any', proto: 'any', port: '' }];
  /** Table row of every rule loaded into R1 (drafts with a problem are left out). */
  let rowOf: number[] = [];

  const diagram = new NetDiagram(host, { width: 440, height: 322, ariaLabel: '辦公網路、監控區與控制區由 R1 隔開' });
  diagram.addZone({ id: 'it', label: '辦公 10.20.0.0/24', x: 4, y: 4, w: 432, h: 126, tone: 'data' })
    .addZone({ id: 'sup', label: '監控區', x: 4, y: 198, w: 212, h: 120, tone: 'accent' })
    .addZone({ id: 'ctl', label: '控制區', x: 224, y: 198, w: 212, h: 120, tone: 'ok' })
    .addNode({ id: 'pc1', kind: 'pc', label: '辦公室 PC', sublabel: IP.pc1, x: 66, y: 72, size: 40 })
    .addNode({ id: 'swit', kind: 'switch', label: '交換器', x: 236, y: 42, ports: 3 })
    .addNode({ id: 'mes1', kind: 'server', label: 'MES1', sublabel: IP.mes1, x: 380, y: 72, size: 40 })
    .addNode({ id: 'r1', kind: 'firewall', label: 'R1', x: 220, y: 164, ports: ['it', 'sup', 'ctl'] })
    .addNode({ id: 'scada1', kind: 'server', label: 'SCADA1', sublabel: IP.scada1, x: 110, y: 262, size: 40 })
    .addNode({ id: 'plc1', kind: 'plc', label: 'PLC1', sublabel: IP.plc1, x: 350, y: 262, size: 40 });
  for (const [id, a, b] of lab.cables) diagram.addLink({ id, a, b });
  const replay = player(diagram);

  // ---- rule table
  const rulesEl = el('div', { class: 'l0702-rules' });
  host.appendChild(rulesEl);
  const bar = el('div', { class: 'fa-inline', style: { margin: '0.4rem 0' } });
  host.appendChild(bar);
  button(bar, { label: '＋ 新增規則', small: true, onClick: () => { drafts.push({ action: 'allow', src: 'any', dst: 'any', proto: 'tcp', port: '' }); changed(); } });
  button(bar, { label: '執行四項測試', variant: 'primary', onClick: () => { void runTests(4); } });
  button(bar, { label: '跳到結果', small: true, onClick: () => replay.skip() });

  const views = tabs(host, [{ id: 'tests', label: '四項測試' }, { id: 'single', label: '單次連線' }, { id: 'drops', label: '丟棄紀錄' }]);
  const table = testTable(views.panels.tests, POLICY_TESTS);
  const drops = dataTable<{ src: string; dst: string; port: string; rule: string }>(views.panels.drops, {
    compact: true, maxHeight: 190, empty: '（沒有丟棄任何封包）',
    columns: [{ key: 'src', label: '來源', mono: true }, { key: 'dst', label: '目的', mono: true }, { key: 'port', label: '協定／埠', mono: true }, { key: 'rule', label: '誰擋下' }],
  });

  // ---- single connection
  const panel = controlPanel(views.panels.single, { compact: true });
  const hostOptions = (Object.keys(lab.hosts) as HostId[]).map((id) => ({ value: id, label: lab.hosts[id].name }));
  const from = select<HostId>(panel, { label: '從', value: 'pc1', options: hostOptions });
  const to = select<HostId>(panel, { label: '到', value: 'plc1', options: hostOptions });
  const port = select(panel, {
    label: 'TCP 埠', value: '502',
    options: [['502', '502 Modbus TCP'], ['4840', '4840 OPC UA'], ['443', '443 HTTPS'], ['3389', '3389 遠端桌面']].map(([value, label]) => ({ value, label })),
  });
  const r = row(panel);
  button(r, { label: '試著連線', onClick: () => { void single(); } });
  const pill = statusPill(r, { text: '尚未測試', tone: 'muted' });

  async function single(): Promise<void> {
    if (from.value === to.value) { pill.set('來源和目的是同一台', 'warn'); return; }
    const a = lab.hosts[from.value];
    const b = lab.hosts[to.value];
    const dport = Number(port.value);
    const sameZone = a.ip.startsWith('10.20.') && b.ip.startsWith('10.20.');
    r1.flushConnections();
    const { job, events } = send(lab.net, a, b.ip, dport, port.value === '502' ? [0, 1, 0, 0, 0, 6, 1, 1, 0, 0, 0, 3] : 'hello', `port ${dport}`);
    const why = sameZone ? '同一個網段，不經過 R1' : decidedBy(r1, a.ip, b.ip, 'tcp', dport, rowOf);
    refresh();
    pill.set('連線中…', 'accent');
    const id = replay.begin();
    if (!(await replay.play(id, events, 2)) || destroyed) return;
    pill.set(reached(job) ? `${job.status === 'ok' ? '連上了' : '到得了，但沒有這個服務'}（${why}）` : `連不上（${why}）`, reached(job) ? 'ok' : 'danger');
  }

  function load(): void {
    rowOf = drafts.map((_, i) => i).filter((i) => !draftProblem(drafts[i]));
    r1.setFirewall({ defaultPolicy, rules: rowOf.map((i) => toRule(drafts[i])) });
  }

  /** A rule was edited: load the table into R1 and withdraw results that no longer apply. */
  function changed(): void {
    replay.cancel();
    load();
    paintRules();
    refresh();
    pill.set('尚未測試', 'muted');
    table.reset('規則已變更，請執行測試。');
  }

  const msgs: { hits: HTMLElement; msg: HTMLElement; port: HTMLInputElement | null }[] = [];

  function picker(value: string, options: [string, string][], label: string, cls: string, set: (v: string) => void): HTMLSelectElement {
    const s = el('select', { class: cls, 'aria-label': label }, options.map(([v, t]) => el('option', { value: v }, t)));
    s.value = value;
    s.addEventListener('change', () => { set(s.value); changed(); });
    return s;
  }

  function paintRules(): void {
    clear(rulesEl);
    msgs.length = 0;
    drafts.forEach((d, i) => {
      const n = `規則 ${i + 1}`;
      const portInput = el('input', { class: 'port', type: 'text', value: d.port, placeholder: '任意埠', maxlength: 11, 'aria-label': `${n} 的目的埠` });
      // Rebuilding the table while the learner types would lose the focus.
      portInput.addEventListener('input', () => { d.port = portInput.value; replay.cancel(); load(); refresh(); table.reset('規則已變更，請執行測試。'); });
      const hits = el('span', { class: 'hits' });
      const msg = el('span', { class: 'msg' });
      const move = (by: number): void => { const [x] = drafts.splice(i, 1); drafts.splice(i + by, 0, x); changed(); };
      const node = el('div', { class: `l0702-rule ${d.action}`, 'data-rule': i + 1 },
        el('span', { class: 'no' }, String(i + 1)),
        picker(d.action, [['allow', '允許'], ['deny', '拒絕']], `${n} 的動作`, 'act', (v) => { d.action = v as RuleDraft['action']; }),
        picker(d.src, ADDRESSES, `${n} 的來源`, 'addr src', (v) => { d.src = v; }), '→',
        picker(d.dst, ADDRESSES, `${n} 的目的`, 'addr dst', (v) => { d.dst = v; }),
        el('span', { class: 'brk' }), '協定',
        picker(d.proto, [['any', '任意'], ['tcp', 'TCP'], ['udp', 'UDP'], ['icmp', 'ICMP']], `${n} 的協定`, 'proto', (v) => { d.proto = v as RuleDraft['proto']; }),
        '埠', portInput, hits);
      if (i > 0) button(node, { label: '↑', small: true, title: `${n} 往上移`, onClick: () => move(-1) });
      if (i < drafts.length - 1) button(node, { label: '↓', small: true, title: `${n} 往下移`, onClick: () => move(1) });
      button(node, { label: '✕', small: true, title: `刪除${n}`, onClick: () => { drafts.splice(i, 1); changed(); } });
      node.appendChild(msg);
      rulesEl.appendChild(node);
      msgs.push({ hits, msg, port: portInput });
    });
    const hits = el('span', { class: 'hits' });
    rulesEl.appendChild(el('div', { class: `l0702-rule last ${defaultPolicy}` }, el('span', { class: 'no' }, '＊'), '以上都不符合時（預設動作）',
      picker(defaultPolicy, [['deny', '拒絕'], ['allow', '允許']], '預設動作', 'act', (v) => { defaultPolicy = v as 'allow' | 'deny'; }), hits));
    msgs.push({ hits, msg: el('span'), port: null });
  }

  /** Counters, remarks and the log: everything that follows from the rules now in R1. */
  function refresh(): void {
    const loaded = r1.firewall.rules;
    drafts.forEach((d, i) => {
      const m = msgs[i];
      const k = rowOf.indexOf(i);
      const problem = draftProblem(d);
      const shadow = k < 0 ? -1 : shadowedBy(loaded, k);
      m.port?.classList.toggle('bad', !!problem);
      m.hits.textContent = k < 0 ? '未生效' : `命中 ${loaded[k].hits}`;
      m.msg.className = `msg ${problem ? 'bad' : ''}`;
      m.msg.textContent = problem ?? (shadow >= 0 ? `永遠輪不到：規則 ${rowOf[shadow] + 1} 已經先決定了` : k >= 0 && isBroad(loaded[k]) ? '範圍很寬：來源、目的、協定或埠有「任意」' : '');
    });
    msgs[drafts.length].hits.textContent = `命中 ${r1.firewall.defaultHits}`;
    drops.setRows(r1.firewall.log.slice(-30).reverse().map((e) => ({
      src: e.src, dst: e.dst, port: `${e.proto.toUpperCase()}${e.dport ? ` ${e.dport}` : ''}`,
      rule: e.ruleIndex === 'default' ? '預設動作' : `規則 ${rowOf[e.ruleIndex] + 1}`,
    })));
  }

  async function runTests(speed: number): Promise<void> {
    views.select('tests');
    const results = runPolicyTests(lab, rowOf);
    refresh();
    if (!(await replayTests(replay, table, results, speed)) || destroyed) return;
    const failed = results.filter((x) => !x.pass);
    if (!failed.length) {
      table.summary('四項同時通過：必要的通，其他都不通。', 'ok');
      ctx.completeTask('write-allowlist');
    } else {
      const blocked = failed.some((x) => x.id === 'scada-plc' || x.id === 'mes-scada');
      const open = failed.some((x) => x.id === 'pc-plc' || x.id === 'rest');
      table.summary([blocked ? '有必要的通訊被擋住，產線會受影響。' : '', open ? '還有不在清單上的連線進得去。' : ''].join(''), 'bad');
    }
  }

  load();
  paintRules();
  refresh();
  table.reset('目前的規則是施工時留下的「全部允許」。先執行一次測試，看哪幾項不合格。');

  return {
    destroy() { destroyed = true; replay.cancel(); diagram.destroy(); },
    async solve(taskId) {
      if (taskId !== 'write-allowlist') return;
      defaultPolicy = 'deny';
      drafts = [
        { action: 'allow', src: IP.scada1, dst: IP.plc1, proto: 'tcp', port: '502' },
        { action: 'allow', src: IP.mes1, dst: IP.scada1, proto: 'tcp', port: '4840' },
      ];
      changed();
      await runTests(12);
      if (!destroyed) table.summary('做法：刪掉「任意 → 任意」，只留兩條「誰 → 誰 → 哪個埠」，其餘交給預設拒絕。不必為辦公室 PC 另寫拒絕規則。', 'ok');
    },
  };
}
