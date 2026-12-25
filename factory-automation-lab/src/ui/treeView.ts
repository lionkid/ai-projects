/**
 * Tree view with keyboard navigation and ARIA tree roles, for an OPC UA address space, an MQTT
 * topic tree, a device/module hierarchy…
 *
 *   const tree = treeView(host, {
 *     roots: [{ id: 'i=85', label: 'Objects', icon: 'O', lazy: () => browse('i=85') }],
 *     onSelect: (node) => showAttributes(node.id),
 *     maxHeight: 260,
 *   });
 *   tree.update('ns=2;s=Line1.Filler.Speed', { sublabel: '118.4' });   // live value
 *   tree.flash('plant/line1/temp');                                    // a message arrived
 */
import './treeView.css';
import { el } from './dom';
import { deviceIcon, DEVICE_KINDS, type DeviceKind } from './icons';
import type { Tone } from './indicators';

export interface TreeNode {
  /** Unique within the tree (a NodeId, a full topic…). */
  id: string;
  label: string;
  /** Secondary text after the label in grey monospace, e.g. the current value. */
  sublabel?: string;
  /** A `DeviceKind` from icons.ts, or up to ~3 characters shown in a small box (`V`, `O`, `fx`). */
  icon?: string;
  /** Small pill at the right edge, e.g. `RW`, `QoS 1`, a message count. */
  badge?: string;
  /** Colour of the icon box and the badge. */
  tone?: Tone;
  children?: TreeNode[];
  /**
   * Children that are only fetched when the node is first opened (an OPC UA Browse call, for
   * example). The result is stored in `children`; return `[]` for a leaf.
   */
  lazy?: () => TreeNode[];
}

export interface TreeViewOptions {
  roots: TreeNode[];
  /** Click, Enter or Space on a node, and `select()` unless silent. */
  onSelect?: (node: TreeNode) => void;
  /** A node was opened or closed (by the learner or by `expand()`). */
  onToggle?: (node: TreeNode, open: boolean) => void;
  /** Initially selected node id. */
  selected?: string;
  /** Initially open node ids. */
  expanded?: string[];
  /** Height in px after which the tree scrolls. */
  maxHeight?: number;
  /** Clicking a closed node also opens it; closing needs its arrow or the ← key. Default true. With false, a double click toggles. */
  expandOnSelect?: boolean;
  /** Accessible name. Default `樹狀清單`. */
  ariaLabel?: string;
  /** Shown when there are no roots. */
  emptyText?: string;
}

export interface TreeViewHandle {
  el: HTMLElement;
  /** Replace the whole tree. Open nodes and the selection survive when their ids still exist. */
  setRoots(roots: TreeNode[]): void;
  /** Select a node (null clears), opening its ancestors. Fires `onSelect` unless `silent`. */
  select(id: string | null, o?: { silent?: boolean }): void;
  /** Open (default) or close a node. */
  expand(id: string, open?: boolean): void;
  /**
   * Change fields of a node in place: label, sublabel, icon, badge, tone, or its `children`
   * (pass `children: undefined` together with a new `lazy` to make it fetch again).
   */
  update(id: string, patch: Partial<Omit<TreeNode, 'id'>>): void;
  /** Open all ancestors of the node and scroll it into view. */
  reveal(id: string): void;
  /** Briefly highlight a node (or, when it is inside a closed branch, the closed ancestor). */
  flash(id: string): void;
  /** The node object for an id, if the tree knows it (lazy children are known once fetched). */
  get(id: string): TreeNode | undefined;
  isExpanded(id: string): boolean;
  /** Id of the selected node, or null. */
  readonly selected: string | null;
}

interface Entry {
  node: TreeNode;
  parent: Entry | null;
  level: number;
  /** The lazy loader has run. */
  loaded: boolean;
  item: HTMLDivElement | null;
  row: HTMLDivElement | null;
  group: HTMLDivElement | null;
  twisty: HTMLSpanElement | null;
  icon: HTMLSpanElement | null;
  label: HTMLSpanElement | null;
  sub: HTMLSpanElement | null;
  badge: HTMLSpanElement | null;
  flip: boolean;
}

const isDeviceKind = (s: string): s is DeviceKind => (DEVICE_KINDS as string[]).includes(s);

export function treeView(parent: HTMLElement, opts: TreeViewOptions): TreeViewHandle {
  const expandOnSelect = opts.expandOnSelect ?? true;
  const root = el('div', { class: 'fa-tree', role: 'tree', 'aria-label': opts.ariaLabel ?? '樹狀清單' });
  if (opts.maxHeight) root.style.maxHeight = `${opts.maxHeight}px`;
  const empty = el('div', { class: 'fa-tree-empty' }, opts.emptyText ?? '（沒有項目）');
  parent.appendChild(root);

  let roots: TreeNode[] = [];
  let entries = new Map<string, Entry>();
  const expanded = new Set<string>(opts.expanded ?? []);
  let selected: string | null = opts.selected ?? null;
  /** The item that owns tabindex 0 (roving tab stop). */
  let tabId: string | null = null;

  // ------------------------------------------------------------------- data index
  const indexNodes = (nodes: TreeNode[], parentEntry: Entry | null, level: number): void => {
    for (const node of nodes) {
      const e: Entry = { node, parent: parentEntry, level, loaded: !node.lazy || !!node.children, item: null, row: null, group: null, twisty: null, icon: null, label: null, sub: null, badge: null, flip: false };
      entries.set(node.id, e);
      if (node.children) indexNodes(node.children, e, level + 1);
    }
  };
  const forget = (e: Entry): void => {
    for (const c of e.node.children ?? []) { const ce = entries.get(c.id); if (ce && ce.parent === e) { forget(ce); entries.delete(c.id); } }
  };
  const canOpen = (e: Entry): boolean => (e.node.children?.length ?? 0) > 0 || (!!e.node.lazy && !e.loaded);
  const load = (e: Entry): void => {
    if (e.loaded || !e.node.lazy) return;
    e.loaded = true;
    let kids: TreeNode[] = [];
    try { kids = e.node.lazy() ?? []; } catch (err) { console.error(err); }
    e.node.children = kids;
    indexNodes(kids, e, e.level + 1);
  };

  // --------------------------------------------------------------------- rendering
  const paintIcon = (e: Entry): void => {
    const span = e.icon!;
    const icon = e.node.icon;
    span.className = `fa-tree-icon${icon && !isDeviceKind(icon) ? ` glyph tone-${e.node.tone ?? 'muted'}` : ''}`;
    if (!icon) { span.replaceChildren(); span.style.display = 'none'; return; }
    span.style.display = '';
    if (isDeviceKind(icon)) span.replaceChildren(deviceIcon(icon, 18));
    else span.textContent = icon;
  };
  const paintRow = (e: Entry): void => {
    const n = e.node;
    if (e.label!.textContent !== n.label) e.label!.textContent = n.label;
    const sub = n.sublabel ?? '';
    if (e.sub!.textContent !== sub) e.sub!.textContent = sub;
    const badge = n.badge ?? '';
    if (e.badge!.textContent !== badge) e.badge!.textContent = badge;
    const cls = `fa-tree-badge fa-pill ${n.tone ?? 'muted'}`;
    if (e.badge!.className !== cls) e.badge!.className = cls;
    e.badge!.style.display = badge ? '' : 'none';
    const title = sub ? `${n.label} — ${sub}` : n.label;
    if (e.row!.title !== title) e.row!.title = title;
  };
  const paintState = (e: Entry): void => {
    if (!e.item) return;
    const open = canOpen(e);
    const isOpen = open && expanded.has(e.node.id);
    if (open) e.item.setAttribute('aria-expanded', String(isOpen)); else e.item.removeAttribute('aria-expanded');
    e.item.setAttribute('aria-selected', String(selected === e.node.id));
    e.item.classList.toggle('selected', selected === e.node.id);
    e.twisty!.className = `fa-tree-twisty${open ? '' : ' leaf'}${isOpen ? ' open' : ''}`;
    if (e.group) e.group.style.display = isOpen ? '' : 'none';
  };
  const build = (e: Entry): HTMLDivElement => {
    e.twisty = el('span', { class: 'fa-tree-twisty', 'aria-hidden': 'true' });
    e.icon = el('span', { class: 'fa-tree-icon', 'aria-hidden': 'true' });
    e.label = el('span', { class: 'fa-tree-label' });
    e.sub = el('span', { class: 'fa-tree-sub' });
    e.badge = el('span', { class: 'fa-tree-badge fa-pill muted' });
    e.row = el('div', { class: 'fa-tree-row', style: { paddingLeft: `${0.2 + (e.level - 1) * 0.95}rem` } }, e.twisty, e.icon, e.label, e.sub, e.badge);
    e.item = el('div', { class: 'fa-tree-item', role: 'treeitem', 'aria-level': e.level, tabindex: '-1', dataset: { id: e.node.id } }, e.row);
    e.group = null;
    paintIcon(e);
    paintRow(e);
    if (expanded.has(e.node.id) && canOpen(e)) buildGroup(e);
    paintState(e);
    return e.item;
  };
  /** Create (or re-create) the children container of an open node. */
  const buildGroup = (e: Entry): void => {
    load(e);
    if (!e.item) return;
    e.group?.remove();
    e.group = null;
    const kids = e.node.children ?? [];
    if (!kids.length) return;
    e.group = el('div', { class: 'fa-tree-group', role: 'group' }, kids.map((k) => build(entries.get(k.id)!)));
    e.item.appendChild(e.group);
  };
  const renderAll = (): void => {
    if (!roots.length) { root.replaceChildren(empty); return; }
    root.replaceChildren(...roots.map((r) => build(entries.get(r.id)!)));
    ensureTabStop();
  };

  // ------------------------------------------------------------------- navigation
  const visible = (): Entry[] => {
    const out: Entry[] = [];
    const walk = (nodes: TreeNode[]): void => {
      for (const n of nodes) {
        const e = entries.get(n.id);
        if (!e || e.node !== n) continue;
        out.push(e);
        if (expanded.has(n.id) && n.children?.length) walk(n.children);
      }
    };
    walk(roots);
    return out;
  };
  const setTabStop = (id: string | null): void => {
    if (tabId === id) return;
    const prev = tabId != null ? entries.get(tabId) : undefined;
    if (prev?.item) prev.item.tabIndex = -1;
    tabId = id;
    const cur = id != null ? entries.get(id) : undefined;
    if (cur?.item) cur.item.tabIndex = 0;
  };
  const ensureTabStop = (): void => {
    const cur = tabId != null ? entries.get(tabId) : undefined;
    if (cur?.item?.isConnected && cur.item.offsetParent !== null) { cur.item.tabIndex = 0; return; }
    const sel = selected != null ? entries.get(selected) : undefined;
    tabId = null;
    setTabStop(sel?.item ? sel.node.id : roots[0]?.id ?? null);
  };
  const scrollIntoView = (e: Entry): void => {
    if (!e.row) return;
    const box = root.getBoundingClientRect();
    const r = e.row.getBoundingClientRect();
    if (r.top < box.top) root.scrollTop -= box.top - r.top + 2;
    else if (r.bottom > box.bottom) root.scrollTop += r.bottom - box.bottom + 2;
  };
  const focusEntry = (e: Entry): void => {
    if (!e.item) return;
    setTabStop(e.node.id);
    e.item.focus({ preventScroll: true });
    scrollIntoView(e);
  };

  const setExpanded = (e: Entry, open: boolean, notify: boolean): void => {
    const id = e.node.id;
    if (open) {
      if (!canOpen(e)) return;
      if (expanded.has(id) && e.group) return;
      expanded.add(id);
      if (e.item && !e.group) buildGroup(e);
      // A lazy node that turned out to be a leaf stays closed.
      if (!canOpen(e)) expanded.delete(id);
    } else {
      if (!expanded.has(id)) return;
      expanded.delete(id);
      // Keep the tab stop on something visible.
      if (tabId != null && tabId !== id && isDescendant(tabId, e)) setTabStop(id);
    }
    paintState(e);
    if (notify) opts.onToggle?.(e.node, expanded.has(id));
  };
  const isDescendant = (id: string, ancestor: Entry): boolean => {
    for (let p = entries.get(id)?.parent ?? null; p; p = p.parent) if (p === ancestor) return true;
    return false;
  };
  const openAncestors = (e: Entry): void => {
    const chain: Entry[] = [];
    for (let p = e.parent; p; p = p.parent) chain.unshift(p);
    for (const p of chain) setExpanded(p, true, false);
  };
  const doSelect = (id: string | null, silent: boolean): void => {
    const e = id != null ? entries.get(id) : undefined;
    const prev = selected != null ? entries.get(selected) : undefined;
    selected = e ? e.node.id : null;
    if (prev && prev !== e) paintState(prev);
    if (!e) return;
    openAncestors(e);
    paintState(e);
    setTabStop(e.node.id);
    if (!silent) opts.onSelect?.(e.node);
  };

  const entryOf = (target: EventTarget | null): Entry | undefined => {
    const item = target instanceof Element ? target.closest<HTMLElement>('.fa-tree-item') : null;
    return item?.dataset.id != null ? entries.get(item.dataset.id) : undefined;
  };
  root.addEventListener('click', (ev) => {
    const e = entryOf(ev.target);
    if (!e) return;
    const onTwisty = ev.target instanceof Element && !!ev.target.closest('.fa-tree-twisty');
    if (onTwisty && canOpen(e)) { setExpanded(e, !expanded.has(e.node.id), true); setTabStop(e.node.id); return; }
    doSelect(e.node.id, false);
    if (expandOnSelect && canOpen(e) && !expanded.has(e.node.id)) setExpanded(e, true, true);
  });
  root.addEventListener('dblclick', (ev) => {
    // With expandOnSelect the single click already opens; otherwise a double click toggles.
    if (expandOnSelect) return;
    const e = entryOf(ev.target);
    if (!e || !canOpen(e) || (ev.target instanceof Element && ev.target.closest('.fa-tree-twisty'))) return;
    setExpanded(e, !expanded.has(e.node.id), true);
  });
  root.addEventListener('keydown', (ev) => {
    const e = entryOf(ev.target);
    if (!e) return;
    const list = visible();
    const k = list.indexOf(e);
    let handled = true;
    switch (ev.key) {
      case 'ArrowDown': if (list[k + 1]) focusEntry(list[k + 1]); break;
      case 'ArrowUp': if (k > 0) focusEntry(list[k - 1]); break;
      case 'Home': if (list[0]) focusEntry(list[0]); break;
      case 'End': if (list.length) focusEntry(list[list.length - 1]); break;
      case 'ArrowRight':
        if (canOpen(e) && !expanded.has(e.node.id)) setExpanded(e, true, true);
        else if (expanded.has(e.node.id) && e.node.children?.length) { const c = entries.get(e.node.children[0].id); if (c) focusEntry(c); }
        break;
      case 'ArrowLeft':
        if (canOpen(e) && expanded.has(e.node.id)) setExpanded(e, false, true);
        else if (e.parent) focusEntry(e.parent);
        break;
      case 'Enter': case ' ': doSelect(e.node.id, false); break;
      default: handled = false;
    }
    if (handled) { ev.preventDefault(); ev.stopPropagation(); }
  });
  root.addEventListener('focusin', (ev) => {
    const e = entryOf(ev.target);
    if (e) setTabStop(e.node.id);
  });

  // -------------------------------------------------------------------- public API
  const setRoots = (next: TreeNode[]): void => {
    roots = next;
    entries = new Map();
    indexNodes(roots, null, 1);
    if (selected != null && !entries.has(selected)) selected = null;
    tabId = null;
    renderAll();
  };
  setRoots(opts.roots);
  if (selected != null) { const e = entries.get(selected); if (e) { openAncestors(e); paintState(e); setTabStop(selected); } }

  return {
    el: root,
    setRoots,
    select(id, o) { doSelect(id, !!o?.silent); },
    expand(id, open = true) { const e = entries.get(id); if (e) { if (open) openAncestors(e); setExpanded(e, open, true); } else if (open) expanded.add(id); else expanded.delete(id); },
    update(id, patch) {
      const e = entries.get(id);
      if (!e) return;
      const kidsChanged = 'children' in patch || 'lazy' in patch;
      if (kidsChanged) forget(e);
      Object.assign(e.node, patch);
      if (kidsChanged) {
        e.loaded = !e.node.lazy || !!e.node.children;
        if (e.node.children) indexNodes(e.node.children, e, e.level + 1);
        if (selected != null && !entries.has(selected)) selected = null;
        if (e.item) {
          e.group?.remove();
          e.group = null;
          if (expanded.has(id) && canOpen(e)) buildGroup(e);
          ensureTabStop();
        }
      }
      if (!e.item) return;
      if ('icon' in patch || 'tone' in patch) paintIcon(e);
      paintRow(e);
      paintState(e);
    },
    reveal(id) {
      const e = entries.get(id);
      if (!e) return;
      openAncestors(e);
      scrollIntoView(e);
    },
    flash(id) {
      let e = entries.get(id);
      if (!e) return;
      // Inside a closed branch: flash the closed ancestor that is actually on screen.
      const chain: Entry[] = [];
      for (let p = e.parent; p; p = p.parent) chain.unshift(p);
      for (const p of chain) if (!expanded.has(p.node.id) || !p.group) { e = p; break; }
      if (!e.row) return;
      // Alternating between two identical keyframes restarts the animation without forcing layout.
      e.flip = !e.flip;
      e.row.classList.toggle('flash-a', e.flip);
      e.row.classList.toggle('flash-b', !e.flip);
    },
    get(id) { return entries.get(id)?.node; },
    isExpanded(id) { return expanded.has(id); },
    get selected() { return selected; },
  };
}
