/** Cheat-sheet page: the tables a commissioning engineer keeps within reach. */
import { el } from '@/ui/dom';
import { mdElement } from '@/ui/markdown';
import { CHEATSHEETS } from '@/content/cheatsheets';

export function renderReference(outlet: HTMLElement): void {
  outlet.replaceChildren(
    el('section', { class: 'hero' }, el('h1', {}, '速查表'), el('p', {}, '接線、通訊設定與排錯時最常回頭查的表格。每一張都對應到課程裡的某一課。')),
    el('nav', { class: 'ref-nav' }, CHEATSHEETS.map((c) => el('a', { class: 'badge', href: '#/reference', onClick: (ev: Event) => { ev.preventDefault(); document.getElementById(`ref-${c.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }, c.title))),
    el('div', { class: 'ref-grid' }, CHEATSHEETS.map((c) => el('article', { class: `card ref-card ${c.wide ? 'wide' : ''}`, id: `ref-${c.id}` }, el('h2', {}, c.title), mdElement(c.md)))),
  );
}
