/** Landing page: what the lab is, how to use it, learning paths and the course map. */
import { el } from '@/ui/dom';
import { CHAPTERS, PATHS, type LearningPath } from '@/content/chapters';
import type { ChapterInfo } from '@/types';
import { lessons, lessonsByChapter, getLesson } from './registry';
import { progress } from './progress';
import { lessonHref } from './router';

export function renderHome(outlet: HTMLElement): void {
  const first = lessons[0];
  const last = progress.lastVisited ? lessons.find((l) => l.dir === progress.lastVisited) : undefined;
  outlet.replaceChildren(
    el('section', { class: 'hero' },
      el('h1', {}, '動手接線、設定、排錯，一步一步看懂工廠自動化'),
      el('p', {}, '這是一座以模擬為主的自學實驗室。從感測器的一條訊號線開始，往上經過 PLC、工業網路、SCADA，一路到 MES 與雲端。每一課都有一個可以親手操作的模擬：把線接上、把參數設對、把故障找出來，系統會檢查你有沒有做到。'),
      el('div', { class: 'actions' },
        last ? el('a', { class: 'btn primary', href: lessonHref(last.dir) }, `繼續：${last.meta.title}`) : null,
        first ? el('a', { class: `btn ${last ? '' : 'primary'}`, href: lessonHref(first.dir) }, '從第一課開始') : null,
        el('a', { class: 'btn', href: '#/glossary' }, '名詞表'),
        el('a', { class: 'btn ghost', href: '#/reference' }, '速查表'))),
    el('section', { class: 'howto' },
      card(1, '讀一小步', '左側導讀每次只講一個想法。看到帶虛線底線的名詞可以點開看解釋。用「下一步」或鍵盤 ← → 前進。'),
      card(2, '完成動手做任務', '每一步列出要在模擬裡達成的目標，例如「讓 I0.0 亮起」。做到了系統會自動打勾；卡住時可以看提示或解答。'),
      card(3, '觀察與診斷', '模擬裡有三用電表、匯流排監看、Ping 等工具。養成先量測再判斷的習慣，這也是現場最重要的能力。'),
      card(4, '自我檢測', '每課最後有幾題小測驗，答錯會說明原因。進度保存在這個瀏覽器裡。')),
    el('h2', {}, '學習路徑'),
    el('p', { class: 'muted' }, '可以依章節順序全部走完，也可以依目標挑一條路徑。'),
    el('div', { class: 'path-grid' }, PATHS.map(pathCard)),
    el('h2', {}, '課程地圖'),
    el('p', { class: 'muted' }, '章節由自動化金字塔的底層往上排：先把現場訊號接進來，再談控制、通訊與資訊整合。'),
    el('div', { class: 'chapter-grid' }, CHAPTERS.map(chapterCard)),
  );
}

function card(n: number, title: string, body: string): HTMLElement {
  return el('div', { class: 'card' }, el('span', { class: 'n' }, String(n)), el('h3', { style: { margin: '0 0 0.2rem' } }, title), el('p', { class: 'muted', style: { margin: 0, fontSize: '0.9rem' } }, body));
}

function pathCard(p: LearningPath): HTMLElement {
  const list = p.lessons.map((id) => getLesson(id)).filter((l): l is NonNullable<typeof l> => !!l);
  const done = progress.completedCount(list.map((l) => l.dir));
  const nextUp = list.find((l) => !progress.isCompleted(l.dir));
  return el('article', { class: 'card path-card' },
    el('h3', {}, p.title),
    el('p', { class: 'blurb' }, p.blurb),
    el('ol', {}, list.map((l) => el('li', { class: progress.isCompleted(l.dir) ? 'done' : '' }, el('a', { href: lessonHref(l.dir) }, l.meta.title)))),
    el('div', { class: 'path-foot' },
      el('span', { class: 'muted' }, `${done} / ${list.length} 課`),
      nextUp ? el('a', { class: 'btn small', href: lessonHref(nextUp.dir) }, done ? '繼續' : '開始') : el('span', { class: 'badge ok' }, '已完成')));
}

function chapterCard(ch: ChapterInfo): HTMLElement {
  const list = lessonsByChapter(ch.number);
  const done = progress.completedCount(list.map((l) => l.dir));
  const pct = list.length ? (100 * done) / list.length : 0;
  return el('article', { class: 'card chapter-card' },
    el('header', {}, el('span', { class: 'num' }, `Ch ${ch.number}`), el('h3', {}, ch.title), ch.level ? el('span', { class: 'badge' }, ch.level) : null),
    el('small', { class: 'muted' }, ch.titleEn),
    el('p', { class: 'blurb' }, ch.blurb),
    list.length
      ? el('ol', {}, list.map((l) => el('li', { class: progress.isCompleted(l.dir) ? 'done' : '' },
        el('a', { href: lessonHref(l.dir) }, l.meta.title),
        l.meta.kind === 'hands-on' ? el('span', { class: 'badge kind-hands-on' }, '動手做') : l.meta.kind === 'lab' ? el('span', { class: 'badge kind-lab' }, '排錯') : null)))
      : el('p', { class: 'empty-chapter' }, '課程製作中…'),
    list.length ? el('div', { class: 'progress-bar', title: `${done}/${list.length}` }, el('span', { style: { width: `${pct}%` } })) : null,
  );
}
