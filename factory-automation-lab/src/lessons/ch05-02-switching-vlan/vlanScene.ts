import type { LessonContext } from '@/types';
import { button, configPanel, note, selectField, simTitle, taskChecker, type Scene } from '@/ui';
import { NetDiagram } from '@/ui/netDiagram';
import { VLAN_TESTS, vlanLab } from './logic';
import { FAST, vlanTone } from './player';
import { testBoard } from './testBoard';

const PORTS = [1, 2, 3, 4];
/** Host behind each port, in port order. */
const IDS = ['plc1', 'cam1', 'hmi1', 'cam2'];

/** Step 3: split one switch into two VLANs. */
export function vlanScene(host: HTMLElement, ctx: LessonContext): Scene {
  const lab = vlanLab();
  const sw = lab.switches.sw1;

  simTitle(host, '一台交換器，兩個網路', 'VLAN');
  const diagram = new NetDiagram(host, { width: 452, height: 214, minScale: 0.7, ariaLabel: 'PLC1、HMI1 與兩台攝影機接在同一台 SW1 上' });
  diagram.addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 226, y: 52, ports: 8 });
  IDS.forEach((id, i) => diagram.addNode({ id, kind: id === 'plc1' ? 'plc' : id === 'hmi1' ? 'hmi' : 'camera', label: lab.hosts[id].name, sublabel: lab.hosts[id].ip, x: 52 + i * 106, y: 150, size: 44 }));
  for (const c of lab.cables) diagram.addLink(c);

  const cfg = configPanel(host, { title: 'SW1', subtitle: '埠的 VLAN（access 模式）', compact: true });
  const fields = PORTS.map((p) => selectField(cfg.body, {
    label: `port ${p}`, value: '1',
    options: [{ value: '1', label: 'VLAN 1（預設）' }, { value: '10', label: 'VLAN 10 控制' }, { value: '20', label: 'VLAN 20 影像' }],
    onChange: () => cfg.setStatus('尚未套用', 'warn'),
  }));
  button(cfg.footer, { label: '套用', variant: 'primary', small: true, onClick: () => apply() });

  const vlanOf = (id: string): number => { const i = IDS.indexOf(id); return i < 0 ? 1 : sw.portConfig(i + 1).pvid; };
  const board = testBoard(host, { lab, diagram, tests: VLAN_TESTS, vlanOf, onDone: () => check() });
  note(host, '攝影機廠商先隨手用了控制網段的 IP，所以現在四台設備全部互通。每次測試前都會清空 ARP 快取。');

  // The wanted traffic must really have been tested, on the VLAN numbers of the plant's plan.
  const check = taskChecker(ctx, {
    'isolate-vlan': () => board.allPass && ['plc1', 'hmi1'].every((h) => vlanOf(h) === 10) && ['cam1', 'cam2'].every((h) => vlanOf(h) === 20),
  });

  function refresh(): void {
    diagram.syncFromNetwork(lab.net);
    for (const id of IDS) diagram.setNodeBadge(id, { text: `VLAN ${vlanOf(id)}`, tone: vlanTone(vlanOf(id)) });
  }

  function apply(): void {
    board.invalidate();
    PORTS.forEach((p, i) => sw.setPortConfig(p, { mode: 'access', pvid: Number(fields[i].value) }));
    lab.net.runUntilIdle();
    cfg.setStatus('已套用', 'ok');
    board.say(`SW1 已套用：${PORTS.map((p) => `port ${p} = VLAN ${sw.portConfig(p).pvid}`).join('、')}`);
    refresh();
  }

  refresh();
  return {
    destroy() { board.destroy(); diagram.destroy(); },
    async solve(taskId) {
      if (taskId !== 'isolate-vlan') return;
      IDS.forEach((id, i) => fields[i].set(id.startsWith('cam') ? '20' : '10'));
      apply();
      board.say('對照網路圖：PLC1、HMI1 在 port 1、3 → VLAN 10；兩台攝影機在 port 2、4 → VLAN 20。', 'ok');
      await board.run(FAST * 1.5);
    },
  };
}
