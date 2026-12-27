/**
 * Scene "model" (step 6): two filling machines from different makers and one program that finds
 * its data by browse path. With each maker's own model the program only works on the machine it
 * was written for; with a shared model the same path works on both.
 */
import { button, clear, controlPanel, el, note, select, simTitle, type Scene } from '@/ui';
import { treeView, type TreeNode } from '@/ui/treeView';
import type { UaSession } from '@/sim/opcua';
import { COMMON_SPEED_PATH, VENDOR_A_SPEED_PATH, createModelPair, readByPath } from './logic';
import { statusLine } from './parts';

/** Everything below a node, except the standard Server object. */
function nodesBelow(session: UaSession, id: string): TreeNode[] {
  return session.browse(id).references.filter((r) => r.nodeId !== 'i=2253').map((r) => {
    const children = r.nodeClass === 'Variable' ? [] : nodesBelow(session, r.nodeId);
    const value = r.nodeClass === 'Variable' ? session.readAttributes(r.nodeId).rows.find((x) => x.attribute === 'Value')?.text : undefined;
    return {
      id: r.nodeId, label: r.browseName, sublabel: value, icon: r.nodeClass === 'Variable' ? 'V' : 'O',
      tone: r.nodeClass === 'Variable' ? 'accent' : 'muted', children: children.length ? children : undefined,
    };
  });
}
const idsOf = (nodes: TreeNode[]): string[] => nodes.flatMap((n) => [n.id, ...idsOf(n.children ?? [])]);

export function modelScene(host: HTMLElement): Scene {
  let common = false;
  let machines = createModelPair(common);

  simTitle(host, '同一種機器，兩種資訊模型', 'Companion Spec');
  const stack = el('div', { class: 'l62-stack' });
  host.appendChild(stack);
  const panel = controlPanel(stack);
  select<'own' | 'common'>(panel, {
    label: '兩台充填機的資訊模型', value: 'own',
    options: [{ value: 'own', label: '各廠自訂' }, { value: 'common', label: '共用同一套模型' }],
    onChange: (v) => { common = v === 'common'; rebuild(); },
  });
  const path = select<string>(panel, {
    label: '監控程式要讀的路徑', value: VENDOR_A_SPEED_PATH,
    options: [{ value: VENDOR_A_SPEED_PATH, label: `為 A 機寫的：${VENDOR_A_SPEED_PATH}` }, { value: COMMON_SPEED_PATH, label: `依共用模型寫的：${COMMON_SPEED_PATH}` }],
    onChange: () => clearResults(),
  });
  button(panel, { label: '同一支程式讀兩台', variant: 'primary', small: true, onClick: () => readBoth() });

  const pair = el('div', { class: 'l62-pair' });
  stack.appendChild(pair);
  const verdict = note(stack, '');
  note(stack, '路徑裡的「2:」是命名空間索引。這裡的共用模型是示意，不是某一份真實的 Companion Specification。');
  let results: HTMLElement[] = [];

  function clearResults(): void {
    for (const r of results) r.replaceChildren(el('span', { class: 'fa-pill muted' }, '尚未讀取'));
    verdict.textContent = common
      ? '兩台的名稱、結構與單位都一樣了。選「依共用模型寫的」路徑，再讀一次。'
      : '兩台都符合 OPC UA，都能 Browse；但名稱、結構、單位（瓶/分與瓶/時）和狀態的表示法都不同。';
  }
  function rebuild(): void {
    machines.forEach((m) => m.session.close());
    machines = createModelPair(common);
    clear(pair);
    results = machines.map((m) => {
      const card = el('div', { class: 'l62-card' }, el('h4', {}, `充填機 ${m.id}（${m.id === 'A' ? '甲' : '乙'}廠製造）`));
      const roots = nodesBelow(m.session, 'i=85');
      treeView(card, { roots, expanded: idsOf(roots), ariaLabel: `充填機 ${m.id} 的位址空間` });
      const result = el('div', { class: 'fa-note l62-result' });
      card.appendChild(result);
      pair.appendChild(card);
      return result;
    });
    clearResults();
  }
  function readBoth(): void {
    const reads = machines.map((m) => readByPath(m.session, path.value));
    reads.forEach((r, i) => {
      if (r.status === 'Good') results[i].replaceChildren(el('span', { class: 'fa-pill ok' }, 'Good'), el('b', {}, r.text ?? ''));
      else results[i].replaceChildren(...statusLine(`找不到「${r.failedElement ?? path.value}」`, r.status));
    });
    const good = reads.filter((r) => r.status === 'Good').length;
    verdict.textContent = good === 2
      ? '同一支程式不用改就能讀兩台，單位也一致。這就是共用資訊模型的價值。'
      : good === 1 ? '只有 A 機讀得到。每多一家廠商，就要多寫一份對照。' : '兩台都沒有這條路徑：程式與機器用的不是同一套模型。';
  }
  rebuild();
  return { destroy() { machines.forEach((m) => m.session.close()); } };
}
