/**
 * Toolkit gallery (`#/dev`, `#/dev/<name>`): one small demo per widget, discovered from
 * `src/dev/demos/*.ts`. Not linked from the course navigation; it exists so widgets can be
 * exercised and smoke-tested on their own and so lesson authors have live examples.
 */
import { el } from '@/ui/dom';

export interface DevDemo {
  title: string;
  /** Build the demo inside `host`; return a teardown function. */
  mount(host: HTMLElement): () => void;
}

const loaders = import.meta.glob<DevDemo>('../dev/demos/*.ts', { import: 'default' });
const names = Object.keys(loaders).map((p) => /demos\/([\w-]+)\.ts$/.exec(p)?.[1] ?? p).sort();

export const devDemoNames = names;

export async function renderDev(outlet: HTMLElement, demo: string | undefined, token: { cancelled: boolean }): Promise<{ destroy(): void } | null> {
  const nav = el('p', {}, el('a', { href: '#/dev' }, '全部'), ...names.flatMap((n) => [' · ', el('a', { href: `#/dev/${n}` }, n)]));
  if (!demo) {
    outlet.replaceChildren(el('h1', {}, '工具組展示（開發用）'), nav, el('p', { class: 'muted' }, '選擇一個展示。'));
    return null;
  }
  const key = Object.keys(loaders).find((p) => p.endsWith(`/demos/${demo}.ts`));
  if (!key) { outlet.replaceChildren(el('h1', {}, '找不到展示'), nav); return null; }
  const mod = await loaders[key]();
  if (token.cancelled) return null;
  const host = el('div', { class: 'sim-host' });
  const page = el('div', { class: 'dev-page', dataset: { dev: demo } }, el('h1', {}, mod.title), nav, el('div', { class: 'card sim-card' }, host));
  outlet.replaceChildren(page);
  let teardown = () => {};
  try { teardown = mod.mount(host); } catch (e) {
    console.error(e);
    host.classList.add('error');
    host.textContent = `展示初始化失敗：${e instanceof Error ? e.stack ?? e.message : String(e)}`;
  }
  page.dataset.devReady = demo;
  return { destroy() { try { teardown(); } catch (e) { console.error(e); } } };
}
