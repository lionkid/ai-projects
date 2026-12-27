/**
 * Scene "client" (steps 1–3): the engineering laptop ENG1 as an OPC UA client of PLC1.
 *
 * Step 1 shows the connection and its four services, step 2 adds the address-space browser and
 * the attribute table, step 3 adds writing, method calls and the real machine next to it. The
 * two applications already trust each other's certificate here; trust is the topic of step 5.
 */
import type { LessonContext } from '@/types';
import { button, createLoop, dataTable, el, kv, meter, numberField, simTitle, split, taskChecker, toggle, type Scene } from '@/ui';
import { treeView, type TreeNode } from '@/ui/treeView';
import {
  describeAttribute, describeConnectStep, describeNodeClass, formatStatus, formatUaTime,
  type UaAttributeRow, type UaConnectResult, type UaNodeClass, type UaReferenceDescription, type UaStatusCode,
} from '@/sim/opcua';
import { N, UaBench } from './logic';
import { connectForm, endpointLabel, serviceTrace, statusLine } from './parts';

interface AttrRow { key: string; name: string; text: string; title: string; part: boolean; bad: boolean }

const classIcon = (c: UaNodeClass): string => (c === 'Object' ? 'O' : c === 'Variable' ? 'V' : c === 'Method' ? 'fx' : 'T');
const shortName = (id: string): string => id.slice(id.lastIndexOf('.') + 1);
/** The path the learner walks in step 2, parents first. */
const PATH_TO_FILLER = ['i=84', 'i=85', N.Line1, N.Filler];

export function clientScene(host: HTMLElement, ctx: LessonContext): Scene {
  const bench = new UaBench({ preTrusted: true });
  const timers = new Set<number>();
  const later = (ms: number, fn: () => void): void => {
    const id = window.setTimeout(() => { timers.delete(id); fn(); }, ms);
    timers.add(id);
  };
  /** > 0 while the client itself expands tree nodes (restoring its view), so those Browse calls are not the learner's. */
  let auto = 0;
  let step = 0;
  let started = false;
  let selectedId: string | null = null;
  /** Simulation speed; raised for a moment while a solution is shown. */
  let turbo = 1;

  simTitle(host, 'OPC UA 用戶端 ENG1 ⇄ 伺服器 PLC1', 'IEC 62541');
  const stack = el('div', { class: 'l62-stack' });
  host.appendChild(stack);

  // ------------------------------------------------------------------ ① connection
  const form = connectForm(stack, bench, { title: '① 連線設定', editableUrl: true, onResult, onDisconnect });
  const connNote = el('p', { class: 'fa-note l62-msg' }, '還沒連線。端點選 None / None、使用者選 Anonymous，按「連線」。');
  form.panel.el.appendChild(connNote);

  // ------------------------------------------------- step 1: the same number, two ways
  const compare = el('div', { class: 'l62-compare' });
  stack.appendChild(compare);
  const modbusBox = el('div', { class: 'l62-card' });
  const uaBox = el('div', { class: 'l62-card' });
  compare.append(modbusBox, uaBox);
  function paintCompare(): void {
    const s = bench.session;
    const rows = s?.active ? s.readAttributes(N.Speed).rows : [];
    const value = rows.find((r) => r.attribute === 'Value');
    const speed = typeof value?.value.value === 'number' ? value.value.value : null;
    modbusBox.replaceChildren(
      el('h4', {}, 'Modbus 給你的（示意）'),
      el('div', { class: 'l62-big' }, speed === null ? '暫存器 10 → ？' : `暫存器 10 → ${Math.round(speed * 10)}`),
      el('p', {}, '只有位址上的一個 16 位元數字。它是速度嗎？要不要除以 10？單位是什麼？只能翻手冊、自己建對照表。'));
    uaBox.replaceChildren(
      el('h4', {}, 'OPC UA 給你的（剛才 Read 的結果）'),
      el('div', { class: 'l62-big' }, value ? `${rows.find((r) => r.attribute === 'DisplayName')?.text ?? 'Speed'} = ${value.text}` : '連線後顯示'),
      el('p', {}, value
        ? `型別 ${rows.find((r) => r.attribute === 'DataType')?.text ?? ''}｜品質 ${value.value.status}｜來源時間 ${formatUaTime(value.value.sourceTimestamp)}｜NodeId ${N.Speed}`
        : '名稱、型別、單位、品質與時間戳都跟著資料一起回來。'));
  }

  // ------------------------------------------------- steps 2–3: address space, attributes, write
  const space = el('div', { class: 'l62-block' });
  stack.appendChild(space);
  const spaceHint = el('p', { class: 'fa-note' }, '');
  space.appendChild(spaceHint);
  const [left, right] = split(space);
  left.appendChild(el('div', { class: 'l62-cap' }, '② 位址空間（Browse）'));
  const seen = new Set<string>();
  const classes = new Map<string, UaNodeClass>();
  const openIds = new Set<string>();
  /** Nodes whose children the client fetched by itself; the learner's own Browse of them is still to come. */
  const autoLoaded = new Set<string>();
  const toNode = (r: Pick<UaReferenceDescription, 'nodeId' | 'displayName' | 'nodeClass'>): TreeNode => {
    classes.set(r.nodeId, r.nodeClass);
    return {
      id: r.nodeId, label: r.displayName, sublabel: r.nodeId, icon: classIcon(r.nodeClass),
      tone: r.nodeClass === 'Variable' ? 'accent' : r.nodeClass === 'Method' ? 'warn' : 'muted',
      // Variables and methods of this server have no children: they are leaves of the tree.
      lazy: r.nodeClass === 'Variable' || r.nodeClass === 'Method' ? undefined : () => childrenOf(r.nodeId),
    };
  };
  function childrenOf(id: string): TreeNode[] {
    const out: TreeNode[] = [];
    if (auto > 0) autoLoaded.add(id); else autoLoaded.delete(id);
    for (const r of bench.browse(id, auto === 0)) {
      if (seen.has(r.nodeId)) continue; // a node reachable by two paths is shown once
      seen.add(r.nodeId);
      out.push(toNode(r));
    }
    trace.flush();
    check();
    return out;
  }
  const tree = treeView(left, {
    roots: [], maxHeight: 290, ariaLabel: 'OPC UA 位址空間', emptyText: '尚未連線：沒有 Session 就不能 Browse。',
    onSelect: (n) => showAttributes(n.id),
    onToggle: (n, open) => { if (open) openIds.add(n.id); else openIds.delete(n.id); },
  });
  /** Build the tree for the present session. The tree widget re-opens what was open before. */
  function rebuildTree(collapse = false): void {
    const keep = collapse ? null : selectedId;
    auto++;
    if (collapse) for (const id of [...openIds]) tree.expand(id, false);
    seen.clear();
    seen.add('i=84');
    autoLoaded.clear();
    tree.setRoots(bench.connected ? [toNode({ nodeId: 'i=84', displayName: 'Root', nodeClass: 'Object' })] : []);
    if (bench.connected) tree.expand('i=84');
    auto--;
    if (keep && tree.get(keep)) tree.select(keep); else showAttributes(null);
  }
  function openPath(ids: string[], byLearner: boolean): void {
    if (!byLearner) auto++;
    for (const id of ids) tree.expand(id);
    if (!byLearner) auto--;
  }

  const attrTitle = el('div', { class: 'l62-cap' }, '③ 屬性（Read）');
  right.appendChild(attrTitle);
  const attrs = dataTable<AttrRow>(right, {
    compact: true, maxHeight: 420, empty: '在左邊點一個節點，這裡顯示 Read 回來的屬性。',
    rowKey: (r) => r.key,
    columns: [
      { key: 'name', label: '屬性', render: (r) => el('span', { class: r.part ? 'l62-part' : '', title: r.title }, r.part ? `└ ${r.name}` : r.name) },
      { key: 'text', label: '值', render: (r) => el('span', { class: `l62-val${r.bad ? ' bad' : ''}` }, r.text) },
    ],
  });
  function attrRows(rows: UaAttributeRow[]): AttrRow[] {
    const out: AttrRow[] = [];
    for (const r of rows) {
      const bad = r.value.status !== 'Good';
      out.push({ key: r.attribute, name: r.attribute, text: r.attribute === 'Value' && r.value.value === null ? 'null（沒有可用的值）' : r.text, title: describeAttribute(r.attribute), part: false, bad });
      if (r.attribute !== 'Value') continue;
      // A Read of Value returns a DataValue: the value plus its quality and two time stamps.
      out.push({ key: 'StatusCode', name: 'StatusCode', text: formatStatus(r.value.status), title: '這個值的品質：Good 可信、Uncertain 存疑、Bad 不可用', part: true, bad });
      out.push({ key: 'SourceTimestamp', name: 'SourceTimestamp', text: formatUaTime(r.value.sourceTimestamp), title: '值在來源（PLC 內）最後一次改變的時間', part: true, bad: false });
      out.push({ key: 'ServerTimestamp', name: 'ServerTimestamp', text: formatUaTime(r.value.serverTimestamp), title: '伺服器處理這次 Read 的時間', part: true, bad: false });
    }
    return out;
  }
  function showAttributes(id: string | null): void {
    selectedId = id;
    const r = id ? bench.readAttributes(id) : null;
    if (!id || !r) {
      attrs.setRows([]);
      attrTitle.textContent = '③ 屬性（Read）';
    } else {
      trace.flush();
      attrs.setRows(attrRows(r.rows));
      attrs.highlight(r.rows.some((x) => x.attribute === 'Value' && x.value.status !== 'Good') ? ['Value', 'StatusCode'] : [], 'bad');
      const cls = classes.get(id);
      attrTitle.textContent = r.status === 'Good' ? `③ 屬性（Read）：${shortName(id)}${cls ? `｜${describeNodeClass(cls).split('：')[0]}` : ''}` : `③ Read 失敗：${formatStatus(r.status)}`;
    }
    syncActions();
    check();
  }

  // actions on the selected node (from step 3 on)
  const actions = el('div', { class: 'l62-actions' });
  right.appendChild(actions);
  const valueField = numberField(actions, { label: '要寫入的值', value: 150, step: 10, width: '8ch' });
  const buttons = el('div', { class: 'fa-inline' });
  actions.appendChild(buttons);
  const writeBtn = button(buttons, { label: 'Write（寫入選取的節點）', variant: 'primary', small: true, onClick: () => doWrite() });
  const callBtn = button(buttons, { label: 'Call（呼叫選取的 Method）', variant: 'primary', small: true, onClick: () => doCall() });
  button(buttons, { label: 'Read（再讀一次）', small: true, onClick: () => { if (selectedId) showAttributes(selectedId); } });
  const result = el('div', { class: 'fa-note l62-result' }, 'Write 與 Call 的 StatusCode 會顯示在這裡。');
  space.appendChild(result);
  const setResult = (what: string, status: UaStatusCode | null): void => { result.replaceChildren(...statusLine(what, status)); };
  function syncActions(): void {
    const cls = selectedId ? classes.get(selectedId) : undefined;
    const isMethod = cls === 'Method';
    valueField.el.style.display = isMethod ? 'none' : '';
    writeBtn.style.display = isMethod ? 'none' : '';
    callBtn.style.display = isMethod ? '' : 'none';
    writeBtn.disabled = cls !== 'Variable';
  }
  function doWrite(): void {
    if (!selectedId || classes.get(selectedId) !== 'Variable') return;
    if (!valueField.valid) { result.textContent = '請先輸入要寫入的數值。'; return; }
    const id = selectedId;
    const status = bench.write(id, valueField.value);
    trace.flush();
    if (bench.connected) showAttributes(id);
    setResult(`Write ${shortName(id)} = ${valueField.value}`, status);
    check();
  }
  function doCall(): void {
    if (!selectedId || classes.get(selectedId) !== 'Method') return;
    const status = bench.call(selectedId);
    trace.flush();
    setResult(`Call ${shortName(selectedId)}()`, status);
  }

  // ------------------------------------------------------- step 3: the real machine
  const plant = el('div', { class: 'l62-card l62-plant' });
  stack.appendChild(plant);
  plant.appendChild(el('h4', {}, '現場：充填機的實際狀態（直接看機台，不經過 OPC UA）'));
  const speedMeter = meter(plant, { label: '實際速度', max: 200, unit: '瓶/分', digits: 1 });
  const plantKv = kv(plant, ['運轉狀態', '速度設定值']);
  toggle(plant, {
    label: '溫度感測器斷線', title: '讓 Temperature 的來源故障，再 Read 它看看 StatusCode',
    onChange: (v) => { bench.server.setSensorFailure(v); },
  });

  // ------------------------------------------------------------------ service trace
  const traceBox = el('div', { class: 'l62-block' });
  stack.appendChild(traceBox);
  traceBox.appendChild(el('div', { class: 'l62-cap' }, '服務呼叫紀錄（用戶端 → 伺服器 → 回應）'));
  const trace = serviceTrace(traceBox, bench);

  // ------------------------------------------------------------------- connection
  function onResult(r: UaConnectResult): void {
    trace.divider(`連線：${endpointLabel(form.endpoint.value)}，${form.user.value}`);
    trace.flush();
    if (r.session) {
      connNote.textContent = `已連線：${endpointLabel(form.endpoint.value)}｜使用者 ${r.session.user ?? 'Anonymous'}，角色 ${r.session.role}${r.session.role === 'observer' ? '（只能讀）' : '（可以寫入）'}。`;
      paintCompare();
      trace.flush();
    } else {
      const failed = r.steps.find((s) => s.outcome === 'failed');
      connNote.textContent = `連線在第 ${r.steps.findIndex((s) => s.outcome === 'failed') + 1} 步 ${r.failedAt ?? ''} 失敗：${failed ? describeConnectStep(failed) : formatStatus(r.status)}`;
      paintCompare();
    }
    rebuildTree();
    // Step 1 talks about the four connection services: bring them back into view after the reads that follow.
    if (step === 0) later(120, () => {
      const dividers = traceBox.querySelectorAll<HTMLElement>('.fa-seq-divider');
      const scroller = traceBox.querySelector<HTMLElement>('.fa-seq-scroll');
      const head = traceBox.querySelector<HTMLElement>('.fa-seq-actors');
      const last = dividers[dividers.length - 1];
      if (last && scroller) scroller.scrollTop += last.getBoundingClientRect().top - scroller.getBoundingClientRect().top - (head?.offsetHeight ?? 0);
    });
    check();
  }
  function onDisconnect(): void {
    trace.flush();
    connNote.textContent = '已中斷連線（CloseSession）。';
    paintCompare();
    rebuildTree();
  }
  /** Make sure there is a session with the wanted identity; reconnect when it is another one. */
  function ensureSession(endpoint: string, user: 'anonymous' | 'operator'): void {
    const s = bench.session;
    const want = user === 'anonymous' ? null : user;
    if (s?.active && s.user === want) return;
    form.endpoint.set(endpoint);
    form.user.set(user);
    form.connect();
  }

  const check = taskChecker(ctx, {
    'browse-to-node': () => bench.browsedToSpeed,
    'write-denied': () => bench.deniedAsObserver,
    'write-setpoint': () => bench.setpointFollowed,
  });

  function layout(): void {
    compare.style.display = step === 0 ? '' : 'none';
    space.style.display = step >= 1 ? '' : 'none';
    actions.style.display = step >= 2 ? '' : 'none';
    result.style.display = step >= 2 ? '' : 'none';
    plant.style.display = step >= 2 ? '' : 'none';
    spaceHint.textContent = step >= 2
      ? '在位址空間選一個 Variable，輸入數值後按 Write；選到 Method（fx）時可以 Call。'
      : '點 ▸ 展開一個節點（每展開一次就是一次 Browse）；點節點名稱會 Read 它的全部屬性。';
  }

  paintCompare();
  syncActions();
  layout();
  let frame = 0;
  const loop = createLoop((dt) => {
    bench.advance(dt * 1000 * turbo);
    const line = bench.server.line;
    if (turbo > 1 && Math.abs(line.speed - line.setSpeed) < 0.5) turbo = 1;
    if (++frame % 6 !== 0) return;
    speedMeter.set(line.speed);
    plantKv.set('運轉狀態', line.state);
    plantKv.set('速度設定值', `${line.setSpeed} 瓶/分`);
    check();
  });
  loop.start();

  return {
    destroy() {
      loop.stop();
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
      trace.destroy();
      bench.disconnect();
    },
    onStep(i) {
      step = i;
      if (!started) {
        // A learner who starts at step 2 or 3 finds the connection (and for step 3 the path to Filler) ready.
        started = true;
        if (i >= 1) form.connect();
        if (i >= 2) openPath(PATH_TO_FILLER, false);
      } else if (i === 1 && !ctx.isTaskDone('browse-to-node') && PATH_TO_FILLER.slice(1).some((id) => autoLoaded.has(id) && !bench.browsed.has(id))) {
        // The client fetched part of the path by itself earlier: fold the tree so the learner can browse it.
        rebuildTree(true);
      }
      layout();
    },
    solve(taskId) {
      timers.forEach((t) => window.clearTimeout(t));
      timers.clear();
      if (taskId === 'browse-to-node') {
        if (!bench.connected) ensureSession('None|None', 'anonymous');
        rebuildTree(true);
        spaceHint.textContent = '示範：從 Objects 一層一層 Browse 到 Line1 → Filler，再點 Speed，Read 回來的屬性裡就有 NodeId 與 Value。';
        ['i=85', N.Line1, N.Filler].forEach((id, k) => later(350 * (k + 1), () => { tree.expand(id); tree.reveal(id); }));
        later(1500, () => tree.select(N.Speed));
      } else if (taskId === 'write-denied') {
        ensureSession('None|None', 'anonymous');
        openPath(PATH_TO_FILLER, false);
        spaceHint.textContent = '示範：匿名（observer）選取 SetSpeed 後按 Write，伺服器以 BadUserAccessDenied 拒絕。';
        later(400, () => tree.select(N.SetSpeed));
        later(900, () => { valueField.set(150); doWrite(); });
      } else if (taskId === 'write-setpoint') {
        ensureSession('SignAndEncrypt|Basic256Sha256', 'operator');
        if (bench.server.line.state === 'Fault') bench.server.resetLine();
        bench.server.setRunning(true);
        openPath(PATH_TO_FILLER, false);
        spaceHint.textContent = '示範：改用加密端點、以 operator 登入後再寫 SetSpeed，這次成功，下方充填機的實際速度跟著爬到新設定值。';
        const target = bench.server.line.setSpeed <= 135 ? 150 : 100;
        later(400, () => tree.select(N.SetSpeed));
        later(900, () => { valueField.set(target); doWrite(); turbo = 4; });
      }
    },
  };
}
