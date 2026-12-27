/**
 * The workbench shared by the three network scenes: the diagram, a ping tool, the settings of the
 * selected device, and a packet log whose frames can be opened.
 *
 * A ping is simulated completely when the button is pressed; the animation and the log only replay
 * its trace. The scene's `judge` therefore sees the network exactly as the ping saw it, and the
 * tasks it returns are ticked off when the replay ends.
 */
import {
  Host, Router, Switch, describeHostConfigIssue, describePingResult, describeStep, maskToPrefix, shortFrameLabel, traceSteps,
} from '@/sim/net';
import type { TraceEvent } from '@/sim/net';
import { button, clear, configPanel, controlPanel, dataTable, el, ipField, row, select, split, statusPill, tabs } from '@/ui';
import type { FieldHandle } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { andNetwork, conflictPeer, frameFields, frameKind, ownerOfMac, planWarning, runPing, staleArpHint } from './logic';
import type { FrameKind, HostSettings, Lab, PingRun } from './logic';
import './lesson.css';

type LineLevel = 'ok' | 'warn' | 'error' | 'muted';
type FieldKey = keyof HostSettings;

export interface NetBenchOptions {
  lab: Lab;
  /** Place the devices; the cables are added from `lab.cables` afterwards. */
  draw(d: NetDiagram): void;
  width: number;
  height: number;
  roles: Record<string, string>;
  /** Device whose settings are shown first. */
  focus: string;
  source: string;
  target: string;
  /** Targets offered as one-click chips. */
  chips: { ip: string; label: string }[];
  /** Called right after the ping was simulated; returns the ids of the tasks it proves. */
  judge?(run: PingRun): string[];
  onComplete(taskId: string): void;
  /** An IP setting changed. */
  onSettings?(): void;
  /** The learner opened a frame in the log; `opened` holds the kinds opened for that ping so far. */
  onOpenFrame?(run: PingRun, opened: ReadonlySet<FrameKind>): void;
}

export interface NetBench {
  /** Same path as the 「套用」 button. */
  configure(id: string, s: Partial<HostSettings>): void;
  ping(source: string, target: string, speed?: number): Promise<void>;
  clearArp(): void;
  /** Add an explanatory line to the log. */
  say(text: string, level?: LineLevel): void;
  /** Open the newest log entry of a kind. */
  openFrame(kind: FrameKind): void;
  collapseFrames(): void;
  showNode(id: string): void;
  /** Re-read everything on screen from the simulation. */
  refresh(): void;
  destroy(): void;
}

/** Older pings are dropped from the log. */
const MAX_ENTRIES = 12;

export function netBench(host: HTMLElement, o: NetBenchOptions): NetBench {
  const { lab } = o;
  const { net } = lab;
  let destroyed = false;
  let current = o.focus;
  /** Finishes the replay in progress at once; null when nothing is playing. */
  let skip: (() => void) | null = null;
  /** Conflicts are shown in the diagram only for devices the learner has looked at. */
  const inspected = new Set<string>();

  // ---------------------------------------------------------------- diagram
  const diagram = new NetDiagram(host, {
    width: o.width, height: o.height, ariaLabel: '網路圖：點設備看設定', onSelectNode: (id) => showNode(id), onSelectLink: () => diagram.select(current),
  });
  o.draw(diagram);
  for (const [id, a, b] of lab.cables) diagram.addLink({ id, a, b });

  // ---------------------------------------------------------------- ping tool
  const panel = controlPanel(host, { compact: true });
  const r1 = row(panel);
  const source = select(r1, {
    label: '從', value: o.source, options: lab.hosts.map((h) => ({ value: h.id, label: h.name })), onChange: () => showDecision(),
  });
  const target = ipField(r1, { label: 'ping 的目標 IP', value: o.target, onInput: () => showDecision() });
  target.input.classList.add('l0501-target');
  button(r1, {
    label: 'Ping', variant: 'primary',
    onClick: () => {
      if (!target.valid) { say('目標 IP 的格式不對，沒有送出 ping。', 'error'); return; }
      void ping(source.value, target.value);
    },
  });
  const speed = select(r1, { label: '動畫', value: '1', options: [{ value: '0.5', label: '慢' }, { value: '1', label: '正常' }, { value: '3', label: '快' }] });
  const chips = el('div', { class: 'l0501-chips' }, el('span', {}, '目標：'));
  for (const c of o.chips) {
    button(chips, { label: c.label, small: true, title: c.ip, onClick: () => { target.set(c.ip); showDecision(); } });
  }
  panel.appendChild(chips);
  const r2 = row(panel);
  const pill = statusPill(r2, { text: '尚未 ping', tone: 'muted' });
  const skipBtn = button(r2, { label: '跳到結果', small: true, onClick: () => skip?.() });
  button(r2, { label: '清除 ARP 快取', small: true, title: '讓所有設備忘記「IP → MAC」的對應', onClick: () => clearArp() });
  skipBtn.disabled = true;

  // ---------------------------------------------------------------- settings and views
  const [left, right] = split(host);
  const cfg = configPanel(left, { title: '' });
  const views = tabs(right, [
    { id: 'log', label: '封包紀錄' }, { id: 'subnet', label: '同網段？' }, { id: 'arp', label: 'ARP 快取' },
  ]);
  const log = el('div', { class: 'l0501-log', role: 'log', 'aria-label': '封包紀錄' },
    el('div', { class: 'l0501-empty' }, '按 Ping 之後，每一個訊框會在這裡列成一行，可以點開看內容。最新的在最上面。'));
  views.panels.log.appendChild(log);
  const decision = el('div', { class: 'l0501-decision' });
  views.panels.subnet.appendChild(decision);
  const arpTitle = el('div', { class: 'l0501-line muted' });
  views.panels.arp.appendChild(arpTitle);
  const arp = dataTable<{ ip: string; mac: string; owner: string }>(views.panels.arp, {
    compact: true, empty: '（空的）還沒問過任何人',
    columns: [{ key: 'ip', label: 'IP', mono: true }, { key: 'mac', label: 'MAC', mono: true }, { key: 'owner', label: '其實是' }],
  });

  function addEntry(node: HTMLElement): void {
    log.querySelector('.l0501-empty')?.remove();
    log.prepend(node);
    while (log.children.length > MAX_ENTRIES) log.lastElementChild?.remove();
    log.scrollTop = 0;
  }
  function line(text: string, level?: LineLevel): HTMLElement {
    return el('div', { class: `l0501-line ${level ?? ''}` }, text);
  }
  function say(text: string, level?: LineLevel): void { addEntry(line(text, level)); }

  /** The sender's own decision: is the target in my subnet, or does it go to the gateway? */
  function showDecision(): void {
    clear(decision);
    const src = lab.host(source.value);
    const mine = andNetwork(src.ip, src.mask);
    const theirs = target.valid ? andNetwork(target.value, src.mask) : null;
    if (!mine || !theirs) { decision.append(line('來源沒有設定 IP，或目標 IP 還沒填完整。', 'muted')); return; }
    const block = (who: string, ip: string, a: typeof mine): HTMLElement => el('div', { class: 'l0501-and' },
      el('div', { class: 'l0501-and-head' }, who),
      el('span', {}, 'IP'), el('code', {}, a.ipBits), el('code', {}, ip),
      el('span', {}, '遮罩'), el('code', {}, a.maskBits), el('code', {}, src.mask),
      el('span', {}, 'AND'), el('code', { class: 'res' }, a.networkBits), el('code', { class: 'res' }, a.network));
    const same = mine.network === theirs.network;
    decision.append(
      block(`${src.name} 自己`, src.ip, mine),
      block('目標（也用來源的遮罩算）', target.value, theirs),
      line(same
        ? `兩個網路位址相同 → ${src.name} 認為目標在同一個網段，直接送。`
        : `兩個網路位址不同 → ${src.name} 認為目標在別的網段，要交給預設閘道（${src.gateway || '沒有設定！'}）。`, same ? 'ok' : 'warn'),
    );
  }

  function showArp(): void {
    const dev = net.device(current);
    const h = dev instanceof Host ? dev : lab.host(source.value);
    arpTitle.textContent = `${h.name} 記住的對應（IP → MAC）。點網路圖上的設備可以換一台看。`;
    arp.setRows(h.arpTable().map((e) => ({ ip: e.ip, mac: e.mac, owner: ownerOfMac(lab, e.mac) ?? '？' })));
  }

  function refresh(): void {
    diagram.syncFromNetwork(net);
    for (const h of lab.hosts) {
      diagram.updateNode(h.id, { sublabel: h.ip || '（沒有 IP）' });
      const clash = inspected.has(h.id) && conflictPeer(lab, h) !== null;
      diagram.setNodeBadge(h.id, clash ? { text: 'IP 衝突', tone: 'danger' } : null);
    }
    showArp();
    showDecision();
  }

  function facts(rows: [string, string][]): void {
    cfg.body.appendChild(el('dl', { class: 'l0501-facts' }, rows.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])));
  }

  function showNode(id: string): void {
    current = id;
    inspected.add(id);
    diagram.select(id);
    const dev = net.device(id);
    clear(cfg.body);
    clear(cfg.footer);
    cfg.setTitle(dev?.name ?? id, o.roles[id] ?? '');
    cfg.setStatus('');
    if (dev instanceof Host) {
      const fields: Record<FieldKey, FieldHandle<string>> = {
        ip: ipField(cfg.body, { label: 'IP 位址', value: dev.ip, width: '100%' }),
        mask: ipField(cfg.body, { label: '子網路遮罩', value: dev.mask, width: '100%' }),
        gateway: ipField(cfg.body, { label: '預設閘道', value: dev.gateway, allowEmpty: true, width: '100%', placeholder: '（未設定）' }),
      };
      facts([['MAC 位址', dev.mac]]);
      const diagnose = (): void => {
        const issues = dev.configIssues();
        for (const i of issues) fields[i.field].setError(describeHostConfigIssue(i));
        const peer = conflictPeer(lab, dev);
        if (peer) fields.ip.setError(`位址衝突：MAC ${peer.mac} 也在用這個 IP`);
        if (issues.length || peer) cfg.setStatus('設定有問題', 'danger');
      };
      button(cfg.footer, {
        label: '套用', variant: 'primary', small: true,
        onClick: () => {
          if (!fields.ip.valid || !fields.mask.valid || !fields.gateway.valid) { cfg.setStatus('先修正紅色欄位', 'danger'); return; }
          const next = { ip: fields.ip.value, mask: fields.mask.value, gateway: fields.gateway.value };
          const bad = apply(dev, next);
          if (bad.length) {
            for (const i of bad) fields[i.field].setError(describeHostConfigIssue(i));
            cfg.setStatus('沒有套用', 'danger');
          }
        },
      });
      diagnose();
    } else if (dev instanceof Switch) {
      const rows = dev.macTable().map((e): [string, string] => [`port ${e.port}`, `${e.mac}（${ownerOfMac(lab, e.mac) ?? '？'}）`]);
      cfg.body.append(line('交換器只看 MAC 位址，並記住每個 MAC 在哪個埠：', 'muted'));
      facts(rows.length ? rows : [['MAC 表', '（空的）']]);
    } else if (dev instanceof Router) {
      cfg.body.append(line('路由器在每個網段各有一個介面、一個 IP：', 'muted'));
      facts(dev.interfaces.map((i) => [i.name === 'ot' ? '控制側' : '辦公側', `${i.ip}/${maskToPrefix(i.mask) ?? '?'}`]));
    }
    refresh();
  }

  /** Apply settings; returns the issues that made the device reject them. */
  function apply(dev: Host, s: Partial<HostSettings>): ReturnType<Host['configure']> {
    skip?.();
    const before = [dev.ip, dev.mask, dev.gateway].join();
    const bad = dev.configure(s).filter((i) => i.code.startsWith('invalid'));
    if (bad.length) return bad;
    net.runUntilIdle();
    if ([dev.ip, dev.mask, dev.gateway].join() !== before) {
      diagram.clearMarks();
      pill.set('設定已變更，再 ping 一次', 'muted');
      o.onSettings?.();
    }
    showNode(dev.id);
    if (!dev.configIssues().length && !conflictPeer(lab, dev)) cfg.setStatus('已套用', 'ok');
    say(`${dev.name} 套用設定：${dev.ip}/${maskToPrefix(dev.mask) ?? '?'}，閘道 ${dev.gateway || '（無）'}`, 'muted');
    return [];
  }

  function clearArp(): void {
    skip?.();
    for (const h of lab.hosts) h.clearArp();
    lab.router?.clearArp();
    say('已清除所有設備的 ARP 快取：下一次 ping 要重新問 MAC。', 'muted');
    refresh();
  }

  // ---------------------------------------------------------------- ping + replay
  async function ping(from: string, to: string, atSpeed = Number(speed.value)): Promise<void> {
    skip?.();
    views.select('log');
    source.set(from, { silent: true });
    target.set(to, { silent: true });
    const src = lab.host(from);
    const run = runPing(lab, from, to);
    const tasks = o.judge?.(run) ?? [];
    diagram.clearMarks();
    pill.set(`${src.name} → ${to}：傳送中…`, 'accent');
    skipBtn.disabled = false;

    const body = el('div', {});
    addEntry(el('section', { class: 'l0501-run' }, el('header', {}, `${src.name}> ping ${to}`), body));
    const opened = new Set<FrameKind>();
    const frames = new Map<string, HTMLElement>();

    // One row per frame. A router sends the same packet on in a new frame, which gets its own row.
    const report = (e: TraceEvent, text: string): void => {
      const f = e.frame;
      const key = f ? `${e.frameId}|${f.src}|${f.dst}` : '';
      if (f && !frames.has(key) && (e.kind === 'send' || e.kind === 'forward')) {
        const kind = frameKind(f);
        const hops = el('div', { class: 'l0501-hops' });
        const ttl = f.type === 'ipv4' && e.kind === 'forward' ? `（路由器轉送，TTL ${f.payload.ttl}）` : '';
        const d = el('details', { class: 'l0501-frame', 'data-kind': kind },
          el('summary', {}, el('b', { class: f.type === 'arp' ? 'arp' : 'icmp' }, shortFrameLabel(f)),
            ` ${ownerOfMac(lab, f.src) ?? f.src} → ${kind === 'arp-request' ? '廣播' : ownerOfMac(lab, f.dst) ?? f.dst}${ttl}`),
          el('dl', { class: 'l0501-facts' }, frameFields(lab, f).flatMap((x) => [
            el('dt', {}, x.label), el('dd', {}, x.value, x.note ? el('small', {}, x.note) : null),
          ])),
          el('div', { class: 'l0501-hops-title' }, '一路經過'), hops);
        d.addEventListener('toggle', () => {
          if (!d.open || destroyed) return;
          opened.add(kind);
          o.onOpenFrame?.(run, opened);
        });
        frames.set(key, hops);
        body.appendChild(d);
      }
      const t = `${(e.tMs - run.t0).toFixed(1)} ms  `;
      const hops = frames.get(key);
      if (e.kind === 'drop' || e.kind === 'ip-conflict' || !hops) body.appendChild(line(t + text, e.kind === 'drop' || e.kind === 'ip-conflict' ? 'error' : 'muted'));
      else hops.appendChild(line(t + text));
    };

    let skipped = false;
    const mySkip = (): void => { skipped = true; if (skip === mySkip) skip = null; diagram.stop(); finish(); };
    skip = mySkip;
    const steps = traceSteps(run.events);
    let next = 0;
    const logStep = (): void => { for (const l of describeStep(steps[next], { network: net })) report(l.event, l.text); next++; };
    let finished = false;
    /** Log what has not been shown yet, then the result. Runs exactly once. */
    function finish(): void {
      if (finished || destroyed) return;
      finished = true;
      while (next < steps.length) logStep();
      if (skip === mySkip) skip = null;
      skipBtn.disabled = true;
      body.appendChild(line(describePingResult(run.result, to), run.ok ? 'ok' : 'error'));
      const extra = planWarning(lab, run) ?? staleArpHint(lab, run);
      if (extra) body.appendChild(line(extra, 'warn'));
      pill.set(`${src.name} → ${to}：${run.ok ? '有回應' : RESULT_ZH[run.result.status] ?? '失敗'}`, run.ok ? 'ok' : 'danger');
      refresh();
      for (const id of tasks) o.onComplete(id);
    }
    while (next < steps.length && !skipped) {
      const step = steps[next];
      logStep();
      await diagram.playStep(step, { speed: atSpeed });
      if (destroyed) return;
    }
    finish();
  }

  function newest(kind: FrameKind): HTMLDetailsElement | null {
    return log.querySelector<HTMLDetailsElement>(`details[data-kind="${kind}"]`);
  }

  showNode(o.focus);

  return {
    configure(id, s) { apply(lab.host(id), s); },
    ping, clearArp, say, showNode, refresh,
    openFrame(kind) { const d = newest(kind); if (d) d.open = true; },
    collapseFrames() { for (const d of log.querySelectorAll('details')) d.open = false; },
    destroy() {
      destroyed = true;
      skip = null;
      diagram.destroy();
    },
  };
}

/** The three ways a ping fails mean three different things, so the pill names them. */
const RESULT_ZH: Record<string, string> = {
  timeout: '逾時', unreachable: '主機無法到達', 'no-route': '無路由（沒有送出）', 'ttl-exceeded': 'TTL 到期',
};
