import type { LessonContext } from '@/types';
import { controlPanel, dataTable, logConsole, optionCards, row, simTitle, statusPill, taskChecker, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { buildPlant, damageOf, probeReachability, showsCharacteristic } from './logic';
import type { CableDef, HostId, Plant, Reachability, TopologyKind } from './logic';
import { VIEW, drawTopology, hostName } from './drawing';

const KINDS: TopologyKind[] = ['star', 'line', 'ring'];
const NAME: Record<TopologyKind, string> = { star: '星狀', line: '線狀', ring: '環狀' };
/** The cable whose loss shows what the topology is known for (used by the solution). */
const TYPICAL_CUT: Record<TopologyKind, string> = { star: 'R', line: 'A', ring: 'A' };

/** Step 1: the same three devices cabled in three ways; cut a cable and see who is cut off. */
export function topoScene(host: HTMLElement, ctx: LessonContext): Scene {
  simTitle(host, '同一組設備，三種接法', '點線剪斷／接回');
  let plant: Plant = buildPlant('star');
  let destroyed = false;
  /** What the learner found out per topology. */
  const found = new Map<TopologyKind, string>();

  const cards = optionCards(host, {
    minWidth: 118, value: 'star',
    options: [
      { id: 'star', title: '星狀', desc: '每台設備各拉一條線回中心' },
      { id: 'line', title: '線狀', desc: '交換器就近一台接一台' },
      { id: 'ring', title: '環狀', desc: '線狀再加一條線，頭尾相接' },
    ],
    onChange: (id) => show(id as TopologyKind),
  });
  const diagram = new NetDiagram(host, {
    ...VIEW, ariaLabel: '網路拓撲圖：點線剪斷或接回，點交換器關機或開機',
    onSelectLink: (id) => { diagram.select(null); toggle(id); },
    onSelectNode: (id) => { diagram.select(null); togglePower(id); },
  });
  const pills = row(controlPanel(host, { compact: true }));
  const pairPills = [0, 1, 2].map(() => statusPill(pills, { text: '', tone: 'muted' }));
  const table = dataTable<{ kind: TopologyKind }>(host, {
    compact: true, rows: KINDS.map((kind) => ({ kind })), rowKey: (r) => r.kind,
    columns: [
      { key: 'kind', label: '拓撲', render: (r) => NAME[r.kind] },
      { key: 'found', label: '只斷一條線的結果', render: (r) => found.get(r.kind) ?? '（還沒試）' },
    ],
  });
  const log = logConsole(host, { title: '紀錄', height: 112, placeholder: '點一條線把它剪斷，看看哪些設備還通。' });
  const check = taskChecker(ctx, { 'compare-topologies': () => KINDS.every((k) => found.has(k)) });

  const names = (ids: HostId[]): string => ids.map(hostName).join('、');
  const cableName = (c: CableDef): string => (c.trunk ? `線 ${c.id} ` : ` ${hostName(c.b as HostId)} 的線`);

  function describe(reach: Reachability): string {
    if (reach.allOk) return '三台設備都還互通';
    const main = reach.groups.find((g) => g.length > 1);
    return main ? `${names(reach.groups.filter((g) => g !== main).flat())} 失聯，${names(main)} 互通` : '三台設備全部互不相通';
  }

  /** Ping every pair of devices and show the answer. */
  function refresh(): Reachability {
    const reach = probeReachability(plant);
    diagram.syncFromNetwork(plant.net);
    reach.pairs.forEach((p, i) => pairPills[i].set(`${hostName(p.a)} ↔ ${hostName(p.b)} ${p.ok ? '通' : '不通'}`, p.ok ? 'ok' : 'danger'));
    const main = reach.groups.find((g) => g.length > 1);
    for (const g of reach.groups) for (const id of g) diagram.setNodeBadge(id, g === main ? null : { text: '失聯', tone: 'danger' });
    return reach;
  }

  function show(kind: TopologyKind): void {
    plant.ring?.destroy();
    plant = buildPlant(kind);
    cards.set(kind, { silent: true });
    diagram.clear();
    drawTopology(diagram, kind);
    refresh();
    log.log(`換成${NAME[kind]}拓撲${kind === 'ring' ? '：這個環已經啟用備援協定，所以線 C 平時是阻斷的（第 3 步說明）' : ''}`, { level: 'muted' });
  }

  function judge(action: string): void {
    const reach = refresh();
    const { cut, off } = damageOf(plant);
    log.log(`${action} → ${describe(reach)}`, { level: reach.allOk ? 'ok' : 'error' });
    if (showsCharacteristic(plant, reach)) {
      found.set(plant.kind, `${cableName(cut[0]).trimStart()}斷 → ${describe(reach)}`);
      table.setRows(KINDS.map((kind) => ({ kind })));
      cards.mark(plant.kind, 'ok');
      check();
    } else if (cut.length === 1 && !off.length && !cut[0].trunk) {
      log.log('這是設備自己的線，剪了只影響那一台。再試試交換器之間的線（A、B…）；先把這條接回去。', { level: 'warn' });
    } else if (cut.length + off.length > 1) {
      log.log('現在不只一處故障。想比較「只斷一條線」，先把其他的恢復。', { level: 'muted' });
    }
  }

  function toggle(id: string): void {
    const c = plant.cables.find((x) => x.id === id);
    const link = plant.net.link(id);
    if (!c || !link) return;
    const up = !link.up;
    plant.net.setLinkUp(id, up);
    judge(`${up ? '接回' : '✂ 剪斷'}${cableName(c).trimEnd()}`);
  }

  function togglePower(id: string): void {
    const sw = plant.switches.find((s) => s.id === id);
    if (!sw) return;
    sw.powered = !sw.powered;
    judge(`${sw.name} ${sw.powered ? '恢復供電' : '斷電'}`);
  }

  show('star');

  return {
    destroy() { destroyed = true; plant.ring?.destroy(); diagram.destroy(); },
    async solve() {
      for (const kind of KINDS) {
        if (destroyed) return;
        show(kind);
        await new Promise((r) => setTimeout(r, 350));
        if (destroyed) return;
        toggle(TYPICAL_CUT[kind]);
        await new Promise((r) => setTimeout(r, 450));
      }
      log.log('做法：每種拓撲都只剪一條線。星狀少一台、線狀分成兩半、環狀繞另一邊，全部還通。', { level: 'info' });
    },
  };
}
