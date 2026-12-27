/**
 * Static checks over every lesson's meta.ts and content.ts (pure data, no DOM):
 * ids, ordering, step and task shape, quiz shape, and glossary links.
 */
import { describe, expect, it } from 'vitest';
import type { LessonMeta, LessonStep, QuizQuestion } from '@/types';
import { CHAPTERS, PATHS } from './chapters';
import { lookupTerm } from './glossary';
import { renderMarkdown } from '@/ui/markdown';

const metaModules = import.meta.glob<{ meta: LessonMeta }>('../lessons/*/meta.ts', { eager: true });
const contentModules = import.meta.glob<{ steps: LessonStep[]; quiz?: QuizQuestion[] }>('../lessons/*/content.ts', { eager: true });
const indexFiles = import.meta.glob('../lessons/*/index.ts');

const dirOf = (path: string): string => path.split('/').slice(-2)[0];
const lessons = Object.entries(metaModules).map(([path, mod]) => ({
  dir: dirOf(path),
  meta: mod.meta,
  content: contentModules[path.replace(/meta\.ts$/, 'content.ts')],
  hasIndex: path.replace(/meta\.ts$/, 'index.ts') in indexFiles,
}));

/** All `[[term]]` keys used in a piece of markdown (code spans excluded). */
function termsIn(md: string): string[] {
  const noCode = md.replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]+`/g, '');
  return [...noCode.matchAll(/\[\[([^\]|\\\n]+)(?:\\?\|[^\]\n]+)?\]\]/g)].map((m) => m[1].trim());
}

describe('lesson registry', () => {
  it('has at least the orientation lesson', () => {
    expect(lessons.length).toBeGreaterThan(0);
  });

  it('ids match directory names and are unique', () => {
    const ids = lessons.map((l) => l.meta.id);
    for (const l of lessons) expect(l.meta.id, l.dir).toBe(l.dir);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('chapter numbers exist and (chapter, order) pairs are unique', () => {
    const seen = new Set<string>();
    for (const l of lessons) {
      expect(CHAPTERS.some((c) => c.number === l.meta.chapter), `${l.dir}: chapter ${l.meta.chapter}`).toBe(true);
      const key = `${l.meta.chapter}.${l.meta.order}`;
      expect(seen.has(key), `${l.dir}: duplicate order ${key}`).toBe(false);
      seen.add(key);
      expect(l.dir.startsWith(`ch${String(l.meta.chapter).padStart(2, '0')}-${String(l.meta.order).padStart(2, '0')}-`), `${l.dir}: id prefix`).toBe(true);
    }
  });

  it('every path entry follows the id format', () => {
    for (const p of PATHS) for (const id of p.lessons) expect(id, `path ${p.id}`).toMatch(/^ch0[0-7]-\d\d-[a-z0-9-]+$/);
  });
});

describe.each(lessons.map((l) => [l.dir, l] as const))('%s', (_dir, l) => {
  it('has meta, content and index', () => {
    expect(l.content, 'content.ts must export steps').toBeTruthy();
    expect(l.hasIndex, 'index.ts').toBe(true);
    expect(l.meta.title.length).toBeGreaterThan(3);
    expect(l.meta.summary.length).toBeGreaterThan(15);
    expect(l.meta.refs.length).toBeGreaterThan(0);
    expect(['concept', 'hands-on', 'lab']).toContain(l.meta.kind);
    expect(l.meta.estMinutes).toBeGreaterThan(0);
  });

  it('steps are well formed', () => {
    const steps = l.content?.steps ?? [];
    expect(steps.length).toBeGreaterThanOrEqual(4);
    expect(steps.length).toBeLessThanOrEqual(8);
    for (const s of steps) {
      expect(s.title.trim().length, 'step title').toBeGreaterThan(1);
      expect(s.md.trim().length, `step "${s.title}" text`).toBeGreaterThan(60);
      expect((s.simHint ?? '').trim().length, `step "${s.title}" simHint`).toBeGreaterThan(3);
    }
  });

  it('task ids are kebab-case and unique within the lesson', () => {
    const ids = (l.content?.steps ?? []).flatMap((s) => (s.tasks ?? []).map((t) => t.id));
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(new Set(ids).size, `duplicate task id in ${ids.join(', ')}`).toBe(ids.length);
    expect(ids.length, 'a lesson needs at least two verified tasks').toBeGreaterThanOrEqual(2);
    for (const s of l.content?.steps ?? []) for (const t of s.tasks ?? []) expect(t.text.trim().length, `task ${t.id} text`).toBeGreaterThan(5);
  });

  it('quiz is well formed', () => {
    const quiz = l.content?.quiz ?? [];
    expect(quiz.length).toBeGreaterThanOrEqual(2);
    expect(quiz.length).toBeLessThanOrEqual(6);
    for (const q of quiz) {
      expect(q.options.length, q.question).toBeGreaterThanOrEqual(2);
      expect(q.options.length, q.question).toBeLessThanOrEqual(5);
      expect(Number.isInteger(q.answer) && q.answer >= 0 && q.answer < q.options.length, `${q.question}: answer index`).toBe(true);
      expect(q.explanation.trim().length, `${q.question}: explanation`).toBeGreaterThan(10);
      expect(new Set(q.options).size, `${q.question}: duplicate options`).toBe(q.options.length);
    }
  });

  it('glossary links resolve', () => {
    const texts: string[] = [];
    for (const s of l.content?.steps ?? []) {
      texts.push(s.md, s.simHint ?? '');
      for (const t of s.tasks ?? []) texts.push(t.text, t.hint ?? '');
    }
    for (const q of l.content?.quiz ?? []) texts.push(q.question, q.explanation, ...q.options);
    const missing = [...new Set(texts.flatMap(termsIn))].filter((k) => !lookupTerm(k));
    expect(missing, 'unknown [[terms]]').toEqual([]);
  });

  it('no markdown marker is left visible after rendering', () => {
    const texts: string[] = [];
    for (const s of l.content?.steps ?? []) {
      texts.push(s.md, s.simHint ?? '');
      for (const t of s.tasks ?? []) texts.push(t.text, t.hint ?? '');
    }
    for (const q of l.content?.quiz ?? []) texts.push(q.question, q.explanation, ...q.options);
    const leftovers: string[] = [];
    for (const md of texts) {
      if (!md) continue;
      // Code and math may legitimately contain asterisks and brackets.
      const visible = renderMarkdown(md)
        .replace(/<pre[\s\S]*?<\/pre>/g, '')
        .replace(/<code[\s\S]*?<\/code>/g, '')
        .replace(/<span class="katex[\s\S]*?<\/span>(?=\s|[^<]|<(?!span))/g, '')
        .replace(/<[^>]+>/g, '');
      const hit = /\*\*|\[\[|\]\]|\[!\w+\]/.exec(visible);
      if (hit) leftovers.push(visible.slice(Math.max(0, hit.index - 25), hit.index + 25).replace(/\s+/g, ' '));
    }
    expect(leftovers, 'unrendered markdown').toEqual([]);
  });
});
