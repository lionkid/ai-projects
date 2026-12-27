import 'katex/dist/katex.min.css';
import './styles.css';
import { el } from '@/ui/dom';
import { initTheme } from './app/theme';
import { mountShell } from './app/shell';
import { onRoute, lessonHref, parseRoute } from './app/router';
import { renderHome } from './app/home';
import { renderLesson } from './app/lessonView';
import { renderGlossary, initTermPopover } from './app/glossaryPage';
import { renderReference } from './app/referencePage';
import { renderDev, devDemoNames } from './app/devGallery';
import { getLesson, lessons, lessonsByChapter } from './app/registry';
import { progress } from './app/progress';
import { chapterInfo } from './content/chapters';

const SITE = 'Factory Automation Lab';

initTheme();
const root = document.getElementById('app')!;
const shell = mountShell(root);
initTermPopover();

let current: { destroy(): void } | null = null;
let token = { cancelled: false };

const startRouter = () => onRoute(async (route) => {
  token.cancelled = true;
  token = { cancelled: false };
  current?.destroy();
  current = null;
  shell.closeSidebar();
  window.scrollTo({ top: 0 });
  if (route.name === 'home') {
    shell.setActiveLesson(null);
    shell.setCrumbs(['課程地圖']);
    renderHome(shell.outlet);
    document.title = `${SITE}｜互動式工廠自動化實驗室`;
    return;
  }
  if (route.name === 'glossary') {
    shell.setActiveLesson(null);
    shell.setCrumbs([el('a', { href: '#/' }, '課程地圖'), el('b', {}, '名詞表')]);
    renderGlossary(shell.outlet, route.term);
    document.title = `名詞表｜${SITE}`;
    return;
  }
  if (route.name === 'reference') {
    shell.setActiveLesson(null);
    shell.setCrumbs([el('a', { href: '#/' }, '課程地圖'), el('b', {}, '速查表')]);
    renderReference(shell.outlet);
    document.title = `速查表｜${SITE}`;
    return;
  }
  if (route.name === 'dev') {
    shell.setActiveLesson(null);
    shell.setCrumbs([el('a', { href: '#/' }, '課程地圖'), el('b', {}, '工具組展示')]);
    document.title = `工具組展示｜${SITE}`;
    const myToken = token;
    const page = await renderDev(shell.outlet, route.demo, myToken);
    if (myToken.cancelled) { page?.destroy(); return; }
    current = page;
    return;
  }
  if (route.name === 'chapter') {
    const target = lessonsByChapter(route.chapter)[0];
    if (target) { location.replace(lessonHref(target.dir)); return; }
  }
  if (route.name === 'lesson') {
    const entry = getLesson(route.id);
    if (entry) {
      const ch = chapterInfo(entry.meta.chapter);
      shell.setActiveLesson(entry.dir);
      shell.setCrumbs([el('a', { href: '#/' }, '課程地圖'), `Ch ${ch.number} ${ch.title}`, el('b', {}, entry.meta.title)]);
      document.title = `${entry.meta.title}｜${SITE}`;
      const myToken = token;
      const page = await renderLesson(shell.outlet, entry, myToken);
      if (myToken.cancelled) { page?.destroy(); return; }
      current = page;
      return;
    }
  }
  shell.setActiveLesson(null);
  shell.setCrumbs(['找不到頁面']);
  shell.outlet.replaceChildren(el('div', { class: 'notfound' }, el('h2', {}, '找不到這個頁面'), el('p', {}, el('a', { href: '#/' }, '回到課程地圖'))));
});

// A page that hosts the app may reload it in place (for example when a new version is published).
// It offers a small hand-over API for that case; use it to reopen the view the learner was on.
interface HandOver { route?: string; progress?: unknown }
interface HotApi { snapshot?(take: () => HandOver): void; ready?(resume: (data?: HandOver | null) => void): void; data?: HandOver | null }
const hot = (window as unknown as { claude?: { hot?: HotApi } }).claude?.hot;
let started = false;
function start(data?: HandOver | null): void {
  if (started) return;
  started = true;
  try { progress.adopt(data?.progress); } catch { /* start without it */ }
  const route = data?.route;
  if (!location.hash && typeof route === 'string' && route.startsWith('#') && parseRoute(route).name !== 'notfound') {
    try { history.replaceState(null, '', route); } catch { /* open the start view instead */ }
  }
  startRouter();
}
try { hot?.snapshot?.(() => ({ route: location.hash, progress: progress.snapshot() })); } catch { /* optional */ }
if (hot?.ready) {
  try { hot.ready(start); } catch { start(hot.data); }
  // Never let a silent host keep the app from starting.
  window.setTimeout(() => start(hot.data), 1500);
} else {
  start(hot?.data);
}

// Exposed for smoke tests and debugging.
(window as unknown as { __FALAB__: unknown }).__FALAB__ = {
  lessons: lessons.map((l) => ({ id: l.dir, chapter: l.meta.chapter, order: l.meta.order, title: l.meta.title, hasIndex: l.hasIndex })),
  demos: devDemoNames,
};
