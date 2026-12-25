/**
 * Card sorter: the learner assigns cards (devices, events, protocols…) to buckets (levels,
 * loss categories, zones…). Click a card, then click a bucket. Used by concept lessons for
 * classification tasks that the simulation can verify.
 */
import './sorter.css';
import { clear, el } from './dom';
import { deviceIcon, type DeviceKind } from './icons';

export interface SortCard {
  id: string;
  label: string;
  sublabel?: string;
  /** Optional device icon. */
  kind?: DeviceKind;
}

export interface SortBucket {
  id: string;
  label: string;
  sublabel?: string;
}

export interface CardSorterOpts {
  cards: SortCard[];
  buckets: SortBucket[];
  /** Accepted bucket(s) per card id. */
  answer: Record<string, string | string[]>;
  /** zh-TW explanation per card, shown when it is placed in a wrong bucket. */
  explain?: Record<string, string>;
  /** `rows` stacks the buckets vertically (levels of a pyramid); `columns` puts them side by side. */
  layout?: 'rows' | 'columns';
  /** Title of the tray that holds the unplaced cards. */
  trayLabel?: string;
  onChange?: (placement: Record<string, string | null>) => void;
  /** Called once every card sits in an accepted bucket. */
  onSolved?: () => void;
}

export interface CardSorterHandle {
  el: HTMLElement;
  /** Current bucket of every card (`null` = still in the tray). */
  placement(): Record<string, string | null>;
  place(cardId: string, bucketId: string | null): void;
  /** Put every card into its (first) accepted bucket. */
  solve(): void;
  reset(): void;
  readonly solved: boolean;
}

export function cardSorter(parent: HTMLElement, o: CardSorterOpts): CardSorterHandle {
  const where = new Map<string, string | null>(o.cards.map((c) => [c.id, null]));
  let selected: string | null = null;
  let message: { text: string; tone: 'bad' | 'ok' | 'info' } | null = null;
  let wasSolved = false;

  const root = el('div', { class: `fa-sorter fa-sorter-${o.layout ?? 'rows'}` });
  const tray = el('div', { class: 'fa-sorter-tray' });
  const board = el('div', { class: 'fa-sorter-board' });
  const status = el('div', { class: 'fa-sorter-status', role: 'status' });
  root.append(tray, board, status);
  parent.appendChild(root);

  const accepted = (cardId: string): string[] => {
    const a = o.answer[cardId];
    return a === undefined ? [] : Array.isArray(a) ? a : [a];
  };
  const isRight = (cardId: string): boolean => {
    const b = where.get(cardId);
    return b != null && accepted(cardId).includes(b);
  };
  const isSolved = (): boolean => o.cards.every((c) => isRight(c.id));

  function cardEl(c: SortCard): HTMLElement {
    const b = where.get(c.id) ?? null;
    const state = b === null ? '' : isRight(c.id) ? 'right' : 'wrong';
    return el('button', {
      class: `fa-sort-card ${state} ${selected === c.id ? 'selected' : ''}`,
      type: 'button',
      dataset: { card: c.id },
      'aria-pressed': selected === c.id ? 'true' : 'false',
      title: b === null ? '點一下選取，再點要放入的區域' : '點一下可重新選取並移動',
      onClick: (ev: Event) => { ev.stopPropagation(); pick(c.id); },
    },
      c.kind ? deviceIcon(c.kind, 26) : null,
      el('span', { class: 'fa-sort-card-text' }, el('span', { class: 'fa-sort-card-label' }, c.label), c.sublabel ? el('span', { class: 'fa-sort-card-sub' }, c.sublabel) : null),
      state === 'right' ? el('span', { class: 'fa-sort-mark', 'aria-hidden': 'true' }, '✓') : state === 'wrong' ? el('span', { class: 'fa-sort-mark', 'aria-hidden': 'true' }, '✕') : null);
  }

  function paint(): void {
    clear(tray);
    const loose = o.cards.filter((c) => where.get(c.id) == null);
    tray.appendChild(el('div', { class: 'fa-sorter-tray-head' }, o.trayLabel ?? '待分類', el('span', { class: 'muted' }, loose.length ? `　${loose.length} 張` : '　全部放好了')));
    const trayCards = el('div', { class: 'fa-sorter-cards' });
    for (const c of loose) trayCards.appendChild(cardEl(c));
    tray.appendChild(trayCards);
    tray.classList.toggle('target', selected !== null && where.get(selected) != null);
    tray.onclick = () => { if (selected !== null && where.get(selected) != null) drop(null); };

    clear(board);
    for (const b of o.buckets) {
      const cards = el('div', { class: 'fa-sorter-cards' });
      for (const c of o.cards) if (where.get(c.id) === b.id) cards.appendChild(cardEl(c));
      board.appendChild(el('div', {
        class: `fa-sort-bucket ${selected !== null ? 'target' : ''}`,
        dataset: { bucket: b.id },
        role: 'button',
        tabindex: '0',
        'aria-label': `放入 ${b.label}`,
        onClick: () => { if (selected !== null) drop(b.id); },
        onKeydown: (ev: KeyboardEvent) => { if ((ev.key === 'Enter' || ev.key === ' ') && selected !== null) { ev.preventDefault(); drop(b.id); } },
      },
        el('div', { class: 'fa-sort-bucket-head' }, el('span', { class: 'fa-sort-bucket-label' }, b.label), b.sublabel ? el('span', { class: 'fa-sort-bucket-sub' }, b.sublabel) : null),
        cards));
    }

    clear(status);
    const right = o.cards.filter((c) => isRight(c.id)).length;
    status.className = `fa-sorter-status ${message?.tone ?? 'info'}`;
    status.textContent = message?.text
      ?? (selected !== null ? '再點一下要放入的區域。' : right === o.cards.length ? `全部正確（${right} / ${o.cards.length}）。` : `點卡片，再點區域。目前正確 ${right} / ${o.cards.length}。`);
  }

  function pick(cardId: string): void {
    selected = selected === cardId ? null : cardId;
    message = null;
    paint();
  }

  function drop(bucketId: string | null): void {
    if (selected === null) return;
    const id = selected;
    selected = null;
    place(id, bucketId);
  }

  function place(cardId: string, bucketId: string | null): void {
    if (!where.has(cardId)) return;
    where.set(cardId, bucketId);
    const card = o.cards.find((c) => c.id === cardId)!;
    if (bucketId !== null && !isRight(cardId)) message = { text: `「${card.label}」不屬於這裡。${o.explain?.[cardId] ?? '再想想它的工作內容與反應時間。'}`, tone: 'bad' };
    else message = null;
    paint();
    o.onChange?.(placement());
    notifySolved();
  }

  function notifySolved(): void {
    const s = isSolved();
    if (s && !wasSolved) { wasSolved = true; o.onSolved?.(); }
    if (!s) wasSolved = false;
  }

  function placement(): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    for (const c of o.cards) out[c.id] = where.get(c.id) ?? null;
    return out;
  }

  paint();
  return {
    el: root,
    placement,
    place,
    solve() {
      for (const c of o.cards) { const a = accepted(c.id)[0]; if (a !== undefined) where.set(c.id, a); }
      selected = null; message = null;
      paint();
      o.onChange?.(placement());
      notifySolved();
    },
    reset() {
      for (const c of o.cards) where.set(c.id, null);
      selected = null; message = null; wasSolved = false;
      paint();
      o.onChange?.(placement());
    },
    get solved() { return isSolved(); },
  };
}
