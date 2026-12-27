/** Tabbed container for simulations that have several views (接線 / 設定 / 監看 …). */
import { el } from './dom';

export interface TabsHandle<K extends string> {
  el: HTMLElement;
  /** One panel element per tab id; build each view inside its panel. */
  panels: Record<K, HTMLDivElement>;
  select(id: K, o?: { silent?: boolean }): void;
  readonly active: K;
  /** Small counter/marker on the tab button (null removes it). */
  setBadge(id: K, text: string | null): void;
  /** Hide or show a tab (e.g. a view that only exists from step 3 on). */
  setVisible(id: K, visible: boolean): void;
}

export function tabs<K extends string>(parent: HTMLElement, items: { id: K; label: string; title?: string }[], o: { active?: K; onChange?: (id: K) => void } = {}): TabsHandle<K> {
  let active = o.active ?? items[0].id;
  const bar = el('div', { class: 'fa-tabs-bar', role: 'tablist' });
  const body = el('div', { class: 'fa-tabs-body' });
  const panels = {} as Record<K, HTMLDivElement>;
  const buttons = new Map<K, HTMLButtonElement>();
  const badges = new Map<K, HTMLSpanElement>();
  const paint = () => {
    for (const it of items) {
      buttons.get(it.id)!.classList.toggle('active', it.id === active);
      buttons.get(it.id)!.setAttribute('aria-selected', String(it.id === active));
      panels[it.id].style.display = it.id === active ? '' : 'none';
    }
  };
  const select = (id: K, opts?: { silent?: boolean }) => {
    if (id === active) return;
    active = id; paint();
    // Canvases inside a panel that was hidden have zero size until they see a resize.
    window.dispatchEvent(new Event('resize'));
    if (!opts?.silent) o.onChange?.(id);
  };
  for (const it of items) {
    const badge = el('span', { class: 'fa-tab-badge', style: { display: 'none' } });
    const b = el('button', { class: 'fa-tab', type: 'button', role: 'tab', title: it.title, onClick: () => select(it.id) }, it.label, badge);
    buttons.set(it.id, b); badges.set(it.id, badge); bar.appendChild(b);
    panels[it.id] = el('div', { class: 'fa-tab-panel', role: 'tabpanel' });
    body.appendChild(panels[it.id]);
  }
  const wrap = el('div', { class: 'fa-tabs' }, bar, body);
  parent.appendChild(wrap);
  paint();
  return {
    el: wrap, panels, select,
    get active() { return active; },
    setBadge(id, text) { const b = badges.get(id)!; b.textContent = text ?? ''; b.style.display = text ? '' : 'none'; },
    setVisible(id, visible) { buttons.get(id)!.style.display = visible ? '' : 'none'; if (!visible && active === id) select(items.find((i) => i.id !== id)!.id); },
  };
}
