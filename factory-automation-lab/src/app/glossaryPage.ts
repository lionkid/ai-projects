/** Glossary page and the term popover used by `[[term]]` links in lesson text. */
import { el, clear, append } from '@/ui/dom';
import { GLOSSARY, GLOSSARY_CATEGORIES, lookupTerm } from '@/content/glossary';
import type { GlossaryEntry } from '@/types';
import { glossaryHref } from './router';

const slug = (key: string): string => `term-${encodeURIComponent(key).replace(/%/g, '_')}`;

export function renderGlossary(outlet: HTMLElement, focusTerm?: string): void {
  const search = el('input', { type: 'search', class: 'glossary-search', placeholder: '搜尋名詞、縮寫或英文…', 'aria-label': '搜尋名詞' });
  const body = el('div', { class: 'glossary-body' });
  const count = el('span', { class: 'muted' });
  const paint = () => {
    const q = search.value.trim().toLowerCase();
    clear(body);
    let shown = 0;
    for (const cat of GLOSSARY_CATEGORIES) {
      const items = GLOSSARY.filter((e) => e.cat === cat.id && (!q || matches(e, q)));
      if (!items.length) continue;
      shown += items.length;
      body.appendChild(el('section', { class: 'glossary-cat' },
        el('h2', {}, cat.title),
        el('dl', { class: 'glossary-list' }, items.flatMap((e) => [
          el('dt', { id: slug(e.key) }, el('b', {}, e.key), e.zh !== e.key ? el('span', { class: 'zh' }, e.zh) : null, e.en ? el('span', { class: 'en' }, e.en) : null),
          el('dd', {}, e.def),
        ]))));
    }
    count.textContent = `${shown} / ${GLOSSARY.length} 條`;
    if (!shown) body.appendChild(el('p', { class: 'muted' }, '找不到符合的名詞。'));
  };
  search.addEventListener('input', paint);
  outlet.replaceChildren(
    el('section', { class: 'hero' }, el('h1', {}, '名詞表'), el('p', {}, '課程中出現的縮寫與術語。導讀裡帶虛線底線的名詞點一下也會顯示同樣的解釋。')),
    el('div', { class: 'glossary-tools' }, search, count),
    body);
  paint();
  if (focusTerm) {
    const entry = lookupTerm(focusTerm);
    const node = entry && document.getElementById(slug(entry.key));
    if (node) { node.scrollIntoView({ block: 'center' }); node.classList.add('flash'); }
  }
}

function matches(e: GlossaryEntry, q: string): boolean {
  return [e.key, e.zh, e.en ?? '', e.def, ...(e.aliases ?? [])].some((s) => s.toLowerCase().includes(q));
}

/** One shared popover for every `.term` element on the page (event delegation). */
export function initTermPopover(): void {
  const pop = el('div', { class: 'term-pop', role: 'tooltip' });
  pop.style.display = 'none';
  document.body.appendChild(pop);
  let anchor: HTMLElement | null = null;
  const hide = () => { pop.style.display = 'none'; anchor = null; };
  const show = (node: HTMLElement) => {
    const entry = lookupTerm(node.dataset.term ?? '');
    if (!entry) return;
    anchor = node;
    clear(pop);
    append(pop, [
      el('div', { class: 'term-pop-head' }, el('b', {}, entry.key), entry.zh !== entry.key ? el('span', {}, entry.zh) : null),
      entry.en ? el('div', { class: 'term-pop-en' }, entry.en) : null,
      el('p', {}, entry.def),
      el('a', { href: glossaryHref(entry.key), onClick: hide }, '在名詞表中查看 →'),
    ]);
    pop.style.display = '';
    const r = node.getBoundingClientRect();
    const w = Math.min(340, window.innerWidth - 16);
    pop.style.width = `${w}px`;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2));
    pop.style.left = `${left + window.scrollX}px`;
    const below = r.bottom + 8 + pop.offsetHeight < window.innerHeight;
    pop.style.top = `${(below ? r.bottom + 8 : r.top - pop.offsetHeight - 8) + window.scrollY}px`;
  };
  document.addEventListener('click', (ev) => {
    const t = (ev.target as HTMLElement | null)?.closest?.('.term') as HTMLElement | null;
    if (t) { if (anchor === t) hide(); else show(t); ev.preventDefault(); return; }
    if (!(ev.target as HTMLElement | null)?.closest?.('.term-pop')) hide();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') hide();
    const t = ev.target as HTMLElement | null;
    if ((ev.key === 'Enter' || ev.key === ' ') && t?.classList?.contains('term')) { if (anchor === t) hide(); else show(t); ev.preventDefault(); }
  });
  window.addEventListener('hashchange', hide);
  window.addEventListener('resize', hide);
}
