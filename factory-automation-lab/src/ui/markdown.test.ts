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
