import { describe, it, expect } from 'vitest';
import { renderMarkdown, renderInline } from './markdown';
import { niceTicks } from './plot2d';

describe('renderMarkdown', () => {
  it('renders inline and display math with KaTeX', () => {
    const html = renderMarkdown('電流 $I = V / R$ 與 $$P = V I$$');
    expect(html).toContain('katex');
    expect(html).toContain('katex-display');
    expect(html).not.toMatch(/[\uE000-\uE003]/);
  });
  it('keeps markdown emphasis away from underscores inside math', () => {
    const html = renderMarkdown('$V_{supply} = V_{tx} + I R_{loop}$ 與 **粗體**');
    expect(html).toContain('<strong>粗體</strong>');
    expect(html).not.toContain('<em>');
  });
  it('closes bold after Chinese punctuation, where CommonMark alone would not', () => {
    expect(renderMarkdown('**比例（P）**讓輸出跟著誤差走')).toContain('<strong>比例（P）</strong>讓');
    expect(renderMarkdown('**注意：**先斷電再接線')).toContain('<strong>注意：</strong>先');
    expect(renderMarkdown('要用**「站號」**而不是位址')).toContain('<strong>「站號」</strong>');
    expect(renderMarkdown('- **一問一答**：主站先問\n- **`FC 03`** 讀取')).toContain('<strong><code>FC 03</code></strong>');
    expect(renderMarkdown('| 欄 |\n|---|\n| **粗體）**字 |')).toContain('<strong>粗體）</strong>字');
  });
  it('leaves asterisks alone in code, in spaced arithmetic and when escaped', () => {
    expect(renderMarkdown('`a ** b ** c`')).toContain('a ** b ** c');
    expect(renderMarkdown('```\nx := 2 ** 3 ** 4;\n```')).toContain('2 ** 3 ** 4');
    expect(renderMarkdown('2 ** 3 ** 4')).not.toContain('<strong>');
    expect(renderMarkdown('***又粗又斜***')).toMatch(/<em><strong>又粗又斜<\/strong><\/em>|<strong><em>又粗又斜<\/em><\/strong>/);
  });
  it('supports escaped dollar signs', () => {
    const html = renderMarkdown('價格 \\$5，而 $x^2$');
    expect(html).toContain('$5');
    expect(html).toContain('katex');
  });
  it('renders lists and blockquotes', () => {
    const html = renderMarkdown('> 提示\n\n- 一\n- 二');
    expect(html).toContain('<blockquote>');
    expect(html).toContain('<li>');
  });
  it('links known glossary terms and leaves unknown ones as plain text', () => {
    const html = renderMarkdown('[[PLC]] 讀取 [[rs-485|RS-485 匯流排]]，但 [[不存在的詞]] 只是文字。');
    expect(html).toContain('data-term="PLC"');
    expect(html).toContain('data-term="RS-485"');
    expect(html).toContain('RS-485 匯流排</span>');
    expect(html).toContain('不存在的詞');
    expect(html).not.toContain('[[');
  });
  it('turns marked blockquotes into callouts', () => {
    const html = renderMarkdown('> [!WARN]\n> 終端電阻只裝在兩端。');
    expect(html).toContain('class="callout warn"');
    expect(html).toContain('常見錯誤');
    expect(html).not.toContain('[!WARN]');
  });
  it('does not treat code as math or terms', () => {
    const html = renderMarkdown('位址 `$40001` 與\n\n```\n[[PLC]] cost $5 and $6\n```');
    expect(html).toContain('<code>$40001</code>');
    expect(html).toContain('[[PLC]] cost $5 and $6');
    expect(html).not.toContain('katex');
    expect(html).not.toMatch(/<p>\s*<pre>/);
  });
  it('renders inline text without a wrapping paragraph', () => {
    expect(renderInline('讓 **I0.0** 亮起')).toBe('讓 <strong>I0.0</strong> 亮起');
  });
});

describe('niceTicks', () => {
  it('produces round tick values covering the range', () => {
    const t = niceTicks(-1.3, 2.7, 5);
    expect(t[0]).toBeGreaterThanOrEqual(-1.3);
    expect(t[t.length - 1]).toBeLessThanOrEqual(2.7 + 1e-9);
    expect(t).toContain(0);
  });
  it('handles degenerate ranges', () => {
    expect(niceTicks(1, 1)).toEqual([1]);
  });
});
