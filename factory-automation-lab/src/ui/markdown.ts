/** Markdown + LaTeX rendering (marked + KaTeX) with glossary terms and callouts. */
import { marked } from 'marked';
import katex from 'katex';
import { el } from './dom';
import { lookupTerm } from '@/content/glossary';

const MACROS: Record<string, string> = {
  '\\R': '\\mathbb{R}',
  '\\dd': '\\mathrm{d}',
  '\\ohm': '\\Omega',
  '\\unit': '\\,\\mathrm{#1}',
};

marked.setOptions({ gfm: true, breaks: false });

/** Render one TeX string to HTML. Errors are shown inline instead of thrown. */
export function renderMath(tex: string, display = false): string {
  return katex.renderToString(tex, {
    displayMode: display,
    throwOnError: false,
    strict: 'ignore',
    trust: false,
    macros: { ...MACROS },
  });
}

// Private-use code points that never occur in lesson text.
const PH_OPEN = '\uE000';
const PH_CLOSE = '\uE001';
const PH_DOLLAR = '\uE002';
const PH_CODE = '\uE003';
const PH_RE = new RegExp(`${PH_OPEN}(\\d+)${PH_CLOSE}`, 'g');
const CODE_RE = new RegExp(`${PH_CODE}(\\d+)${PH_CLOSE}`, 'g');
const DOLLAR_RE = new RegExp(PH_DOLLAR, 'g');

const escapeHtml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Callout kinds: a blockquote whose first line is `[!TIP]`, `[!WARN]`, `[!DANGER]` or `[!FIELD]`. */
const CALLOUTS: Record<string, { cls: string; label: string }> = {
  TIP: { cls: 'tip', label: '提示' },
  NOTE: { cls: 'tip', label: '補充' },
  WARN: { cls: 'warn', label: '常見錯誤' },
  DANGER: { cls: 'danger', label: '安全警告' },
  FIELD: { cls: 'field', label: '現場實務' },
};

/**
 * Convert markdown to HTML.
 * - `$...$` / `$$...$$` math is rendered first and protected by placeholders so markdown
 *   emphasis rules never touch it. Write a literal dollar sign as `\$`.
 * - `[[term]]` or `[[term|shown text]]` becomes a glossary term with a popover.
 * - `> [!TIP]`, `> [!WARN]`, `> [!DANGER]`, `> [!FIELD]` turn a blockquote into a labelled callout.
 */
export function renderMarkdown(md: string): string {
  const stash: string[] = [];
  const keep = (html: string) => { stash.push(html); return `${PH_OPEN}${stash.length - 1}${PH_CLOSE}`; };
  // Code must not be scanned for math or terms: park the raw markdown, put it back before parsing.
  const code: string[] = [];
  const park = (raw: string) => { code.push(raw); return `${PH_CODE}${code.length - 1}${PH_CLOSE}`; };
  let src = md.replace(/```[\s\S]*?```/g, park).replace(/`[^`\n]+`/g, park);
  src = src.replace(/\\\$/g, PH_DOLLAR); // escaped dollar
  // Display math: $$ ... $$ (may span lines)
  src = src.replace(/\$\$([\s\S]+?)\$\$/g, (_m, tex: string) => keep(renderMath(tex.trim(), true)));
  // Inline math: $ ... $ on a single line
  src = src.replace(/\$([^$\n]+?)\$/g, (_m, tex: string) => keep(renderMath(tex.trim(), false)));
  // Glossary terms
  src = src.replace(/\[\[([^\]|\\\n]+)(?:\\?\|([^\]\n]+))?\]\]/g, (_m, key: string, shown?: string) => {
    const entry = lookupTerm(key);
    const text = escapeHtml((shown ?? key).trim());
    if (!entry) { warnUnknownTerm(key.trim()); return text; }
    return keep(`<span class="term" role="button" tabindex="0" data-term="${escapeHtml(entry.key)}">${text}</span>`);
  });
  src = strongSpans(src);
  src = src.replace(CODE_RE, (_m, i: string) => code[Number(i)]);
  let html = marked.parse(src, { async: false }) as string;
  html = html.replace(/<blockquote>\s*<p>\[!(\w+)\]\s*(?:<br\s*\/?>)?\s*/g, (m, kind: string) => {
    const c = CALLOUTS[kind.toUpperCase()];
    return c ? `<blockquote class="callout ${c.cls}"><p><span class="callout-label">${c.label}</span>` : m;
  });
  // Restore placeholders (a stashed fragment may itself contain placeholders, e.g. math inside a term).
  for (let pass = 0; pass < 3; pass++) {
    const next = html.replace(PH_RE, (_m, i: string) => stash[Number(i)]);
    if (next === html) break;
    html = next;
  }
  return html.replace(DOLLAR_RE, '$');
}

/**
 * Turn `**text**` into `<strong>` before the markdown parser sees it. CommonMark does not let `**`
 * close after punctuation when a letter follows, so `**比例（P）**讓輸出…` or `**注意：**先斷電` would
 * show their asterisks; Chinese text is written that way all the time. Pairs that the parser must
 * keep to itself (`***both***`, spaced asterisks such as `2 ** 3`) are left alone.
 * Code is parked before this runs, so asterisks in code are never touched.
 */
function strongSpans(src: string): string {
  return src.replace(/\*\*((?:(?!\*\*)[^\n])+?)\*\*/g, (m, inner: string, at: number, all: string) => {
    const before = all[at - 1];
    const after = all[at + m.length];
    if (before === '\\' || before === '*' || after === '*') return m;
    if (/^[\s*]|[\s*\\]$/.test(inner)) return m;
    return `<strong>${inner}</strong>`;
  });
}

const warnedTerms = new Set<string>();
/** A `[[term]]` without a glossary entry is almost always a typo: say so once (the smoke test fails on it). */
function warnUnknownTerm(key: string): void {
  if (warnedTerms.has(key)) return;
  warnedTerms.add(key);
  console.warn(`[falab] unknown glossary term [[${key}]]: use a key or alias from src/content/glossary.ts, or plain text`);
}

/** Render a single line of markdown without the surrounding `<p>`. */
export function renderInline(md: string): string {
  return renderMarkdown(md).trim().replace(/^<p>/, '').replace(/<\/p>$/, '');
}

/** Render markdown into a `<div class="md">`. */
export function mdElement(md: string, extraClass = ''): HTMLDivElement {
  return el('div', { class: `md ${extraClass}`.trim(), html: renderMarkdown(md) });
}

/** Inline math element for use inside sim panels (labels, readouts). */
export function mathEl(tex: string, display = false): HTMLSpanElement {
  return el('span', { class: 'fa-math', html: renderMath(tex, display) });
}
