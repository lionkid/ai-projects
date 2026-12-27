import type { LessonContext } from '@/types';
import { button, configPanel, note, selectField, simTitle, split, taskChecker, textField, type Scene } from '@/ui';
import { frameView } from '@/ui/frameView';
import { NetDiagram } from '@/ui/netDiagram';
import { TRUNK_TESTS, headerBytes, parseVlanList, trunkLab } from './logic';
import { FAST, vlanTone } from './player';
import { testBoard } from './testBoard';

const VLAN: Record<string, number> = { plc1: 10, rio1: 10, cam1: 20, cam2: 20 };
const KINDS = { plc1: 'plc', cam1: 'camera', rio1: 'io', cam2: 'camera' } as const;

/** Step 4: carry two VLANs over the single cable between SW1 and SW2. */
export function trunkScene(host: HTMLElement, ctx: LessonContext): Scene {
  const lab = trunkLab();

  simTitle(host, '一條線帶兩個 VLAN', 'Trunk');
  const diagram = new NetDiagram(host, { width: 452, height: 214, minScale: 0.7, ariaLabel: 'SW1 與 SW2 以 port 8 互連，各接一台控制設備與一台攝影機' });
  diagram.addNode({ id: 'sw1', kind: 'switch', label: 'SW1', x: 110, y: 62, ports: ['1', '2', '8'] })
    .addNode({ id: 'sw2', kind: 'switch', label: 'SW2', x: 330, y: 62, ports: ['1', '2', '8'] });
  (Object.keys(KINDS) as (keyof typeof KINDS)[]).forEach((id, i) => {
    diagram.addNode({ id, kind: KINDS[id], label: lab.hosts[id].name, sublabel: lab.hosts[id].ip, x: 52 + i * 106, y: 152, size: 44 });
    diagram.setNodeBadge(id, { text: `VLAN ${VLAN[id]}`, tone: vlanTone(VLAN[id]) });
  });
  for (const c of lab.cables) diagram.addLink(c);
  diagram.syncFromNetwork(lab.net);

  const panels = Object.fromEntries(split(host).map((side, i) => {
    const sw = lab.switches[`sw${i + 1}`];
    const cfg = configPanel(side, { title: `${sw.name} port 8`, subtitle: '互連埠', compact: true });
    const dirty = (): void => cfg.setStatus('尚未套用', 'warn');
    const mode = selectField<'access' | 'trunk'>(cfg.body, {
      label: '模式', value: 'access', options: [{ value: 'access', label: 'access' }, { value: 'trunk', label: 'trunk' }],
      onChange: () => { dirty(); showFields(); },
    });
    const pvid = selectField(cfg.body, {
      label: 'VLAN（PVID）', value: '1', onChange: dirty,
      options: [{ value: '1', label: '1（預設）' }, { value: '10', label: '10' }, { value: '20', label: '20' }],
    });
    const allowed = textField(cfg.body, {
      label: '允許的 VLAN', value: '', mono: true, width: '12ch', maxLength: 40, onInput: dirty,
      hint: '用逗號分隔', validate: (v) => (parseVlanList(v) ? null : '請填 1–4094 的 VLAN ID'),
    });
    const showFields = (): void => {
      pvid.el.style.display = mode.value === 'access' ? '' : 'none';
      allowed.el.style.display = mode.value === 'trunk' ? '' : 'none';
    };
    const apply = (): void => {
      const list = parseVlanList(allowed.value);
      if (mode.value === 'trunk' && !list) { allowed.setError('請填 1–4094 的 VLAN ID'); cfg.setStatus('設定未套用', 'danger'); return; }
      board.invalidate();
      // The native VLAN stays 1: nothing in this network uses it.
      if (mode.value === 'trunk' && list) sw.setPortConfig(8, { mode: 'trunk', allowed: list, native: 1 });
      else sw.setPortConfig(8, { mode: 'access', pvid: Number(pvid.value) });
      lab.net.runUntilIdle();
      cfg.setStatus('已套用', 'ok');
      board.say(`${sw.name} port 8 = ${mode.value === 'trunk' ? `trunk，允許 VLAN ${allowed.value}` : `access，VLAN ${pvid.value}`}`);
    };
    showFields();
    button(cfg.footer, { label: '套用', variant: 'primary', small: true, onClick: apply });
    return [sw.id, { mode, allowed, apply }];
  }));

  const board = testBoard(host, {
    lab, diagram, tests: TRUNK_TESTS, vlanOf: (id) => VLAN[id] ?? 1, onDone: () => check(),
    onEvent: (e) => {
      if (e.linkId !== 'UPLINK' || !e.frame) return;
      const h = headerBytes(e.frame);
      view.set(h.bytes, h.fields, `互連線上最近一個訊框的標頭（${e.frame.vlan === undefined ? '沒有標籤' : `帶 VLAN ${e.frame.vlan} 標籤`}）`);
    },
  });
  const view = frameView(host, { title: '互連線上最近一個訊框的標頭', bytes: [], fields: [], emptyText: '（還沒有訊框經過互連線）' });
  note(host, '兩台交換器的 port 1（VLAN 10）與 port 2（VLAN 20）都已經設好，只差互連埠。攝影機已改用影像網段 192.168.20.0/24。');

  const check = taskChecker(ctx, { 'configure-trunk': () => board.allPass });

  return {
    destroy() { board.destroy(); diagram.destroy(); },
    async solve(taskId) {
      if (taskId !== 'configure-trunk') return;
      for (const p of Object.values(panels)) {
        p.mode.set('trunk');
        p.allowed.set('10, 20');
        p.apply();
      }
      board.say('兩端都要設成 trunk，而且兩端都要允許 10 和 20；少一邊、少一個都不通。', 'ok');
      await board.run(FAST * 1.9);
    },
  };
}
