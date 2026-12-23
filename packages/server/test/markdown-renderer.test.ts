import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  MarkdownRenderer,
  parseMarkdown,
  renderMarkdownToSafeHtml,
  sanitizeMarkdownUrl,
} from '../../web/src/components/MarkdownRenderer.js';

describe('APM-10: MarkdownRenderer GFM support, XSS defense & plain-text compatibility', () => {
  it('1. renders full GFM syntax (headings, emphasis, nested/task lists, quotes, code, tables, hr, links)', () => {
    const gfm = [
      '# 一级标题 H1',
      '## 二级标题 `TaskDetailPanel`',
      '### 三级标题',
      '#### 四级标题',
      '##### 五级标题',
      '###### 六级标题',
      '',
      '普通段落包含 **加粗**、*斜体*、~~删除线~~、`inline_code` 以及保留下划线标识符 active_run_id 与 human_verification_status。',
      '还支持外部链接 [AgentPM 文档](https://example.com/docs/guide_(v2)) 与裸链接 https://example.com/status，以及锚点 [跳转章节](#sec-1)。',
      '',
      '> 引用说明第一行',
      '> > 嵌套引用第二层',
      '',
      '1. 有序列表第一项',
      '   - 嵌套无序子项 A',
      '     - 三级子项 A1',
      '   - 嵌套无序子项 B',
      '2. 有序列表第二项',
      '',
      '- [x] 已完成任务复选框',
      '- [ ] 待处理任务复选框',
      '',
      '| 字段 | 对齐居中 | 数值右对齐 | 联合类型 |',
      '| :--- | :---: | ---: | --- |',
      '| `task_key` | 正常 | 100 | `rendered \\| raw` |',
      '| 转义竖线 \\| 值 | 居中 | 256 | `a | b` |',
      '',
      '---',
      '',
      '```tsx',
      'const safe = <MarkdownRenderer content={desc} />;',
      '```',
    ].join('\n');

    const html = renderToStaticMarkup(
      createElement(MarkdownRenderer, {
        content: gfm,
        title: '需求说明',
        showToggle: true,
        resetKey: 'APM-10',
      }),
    );

    // Headings H1 - H6
    assert.match(html, /<h1[^>]*>一级标题 H1<\/h1>/);
    assert.match(html, /<h2[^>]*>二级标题 <code[^>]*>TaskDetailPanel<\/code><\/h2>/);
    assert.match(html, /<h3[^>]*>三级标题<\/h3>/);
    assert.match(html, /<h4[^>]*>四级标题<\/h4>/);
    assert.match(html, /<h5[^>]*>五级标题<\/h5>/);
    assert.match(html, /<h6[^>]*>六级标题<\/h6>/);

    // Inline formatting & intraword underscore preservation
    assert.match(html, /<strong[^>]*>加粗<\/strong>/);
    assert.match(html, /<em[^>]*>斜体<\/em>/);
    assert.match(html, /<del[^>]*>删除线<\/del>/);
    assert.match(html, /<code[^>]*>inline_code<\/code>/);
    assert.ok(html.includes('active_run_id'));
    assert.ok(html.includes('human_verification_status'));

    // External links get target="_blank" rel="noopener noreferrer", anchor link does not
    assert.match(
      html,
      /<a[^>]*href="https:\/\/example\.com\/docs\/guide_\(v2\)"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/,
    );
    assert.match(
      html,
      /<a[^>]*href="https:\/\/example\.com\/status"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/,
    );
    assert.match(html, /<a[^>]*href="#sec-1"/);
    assert.ok(!/<a[^>]*href="#sec-1"[^>]*target="_blank"/.test(html));

    // Blockquotes (including nested blockquote)
    const blockquoteCount = (html.match(/<blockquote/g) ?? []).length;
    assert.equal(blockquoteCount, 2);

    // Ordered + nested unordered lists
    assert.match(html, /<ol[^>]*>/);
    assert.match(html, /<ul[^>]*>/);
    assert.ok(html.includes('三级子项 A1'));

    // GFM task checkboxes
    const checkboxes = html.match(/<input type="checkbox"[^>]*>/g) ?? [];
    assert.equal(checkboxes.length, 2);
    assert.ok(checkboxes[0].includes('checked'));
    assert.ok(!checkboxes[1].includes('checked'));

    // GFM table with wrapper overflow-x-auto, alignments, escaped pipe & backtick pipe
    assert.ok(html.includes('data-testid="markdown-table-wrapper"'));
    assert.ok(html.includes('text-center'));
    assert.ok(html.includes('text-right'));
    assert.ok(html.includes('转义竖线 | 值'));
    assert.ok(html.includes('a | b'));

    // Horizontal rule & fenced code block (code content safely HTML-escaped)
    assert.match(html, /<hr[^>]*>/);
    assert.ok(html.includes('data-testid="markdown-code-block"'));
    assert.ok(html.includes('&lt;MarkdownRenderer content={desc} /&gt;'));
  });

  it('2. strictly blocks raw HTML, event attributes, and dangerous link/image protocols (XSS defense)', () => {
    // Direct unit checks on URL protocol allowlist sanitizer
    assert.equal(sanitizeMarkdownUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeMarkdownUrl('  JaVaScRiPt:alert(document.cookie) '), null);
    assert.equal(sanitizeMarkdownUrl('&#106;avascript:alert(1)'), null);
    assert.equal(sanitizeMarkdownUrl('&#x6a;avascript:alert(1)'), null);
    assert.equal(sanitizeMarkdownUrl('java&#x09;script:alert(1)'), null);
    assert.equal(sanitizeMarkdownUrl('java\nscript:alert(1)'), null);
    assert.equal(sanitizeMarkdownUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(sanitizeMarkdownUrl('DATA:image/svg+xml;base64,PHN2Zz4='), null);
    assert.equal(sanitizeMarkdownUrl('vbscript:msgbox(1)'), null);
    assert.equal(sanitizeMarkdownUrl('file:///etc/passwd'), null);
    assert.equal(sanitizeMarkdownUrl('//evil.example.com/steal.js'), null);

    // Valid safe URLs pass properly
    assert.deepEqual(sanitizeMarkdownUrl('https://agentpm.example.com/path?q=1'), {
      safeHref: 'https://agentpm.example.com/path?q=1',
      isExternal: true,
    });
    assert.deepEqual(sanitizeMarkdownUrl('mailto:sec@example.com'), {
      safeHref: 'mailto:sec@example.com',
      isExternal: true,
    });
    assert.deepEqual(sanitizeMarkdownUrl('/api/artifacts/123'), {
      safeHref: '/api/artifacts/123',
      isExternal: false,
    });
    assert.deepEqual(sanitizeMarkdownUrl('#ac-2'), {
      safeHref: '#ac-2',
      isExternal: false,
    });

    const maliciousMarkdown = [
      '恶意脚本测试：<script>window.__xss=1</script>',
      '恶意图片事件：<img src=x onerror="window.__xss=2">',
      '恶意内联框架：<iframe src="javascript:alert(3)"></iframe>',
      '恶意 SVG：<svg onload="window.__xss=4"></svg>',
      '恶意伪协议链接 1：[bad](javascript:alert(1))',
      '恶意伪协议链接 2：[bad2](data:text/html,<script>1</script>)',
      '恶意伪协议链接 3：[bad3](vbscript:msgbox(1))',
      '恶意实体混淆链接：[bad4](&#106;avascript:window.__xss=5)',
      '恶意 Markdown 图片：![xss-img](javascript:alert(6))',
      '恶意 Data 图片：![xss-svg](data:image/svg+xml,<svg/onload=alert(7)>)',
      '恶意含空格载荷：![xss-svg-space](data:image/svg+xml,<svg onload=alert(8)>)',
      '正常外链：[Safe Link](https://example.org/security)',
    ].join('\n\n');

    const reactMarkup = renderToStaticMarkup(
      createElement(MarkdownRenderer, { content: maliciousMarkdown }),
    );
    const pureHtml = renderMarkdownToSafeHtml(maliciousMarkdown);

    for (const out of [reactMarkup, pureHtml]) {
      // Raw HTML tags and inline event attributes on real HTML elements must NEVER exist
      assert.ok(!/<script\b/i.test(out), 'Must not emit <script> element');
      assert.ok(!/<iframe\b/i.test(out), 'Must not emit <iframe> element');
      assert.ok(!/<img\b[^>]*\bonerror\s*=/i.test(out), 'Must not emit <img onerror>');
      assert.ok(
        !/<[a-zA-Z][^>]*\b(?:onerror|onload|onclick|onmouseover|onfocus)\s*=/i.test(out),
        'Must not emit any on* event attribute on any HTML element',
      );

      // Dangerous schemes must NEVER appear in href or src
      assert.ok(!/href="[^"]*javascript:/i.test(out), 'Must block javascript: href');
      assert.ok(!/href="[^"]*data:/i.test(out), 'Must block data: href');
      assert.ok(!/href="[^"]*vbscript:/i.test(out), 'Must block vbscript: href');
      assert.ok(!/src="[^"]*javascript:/i.test(out), 'Must block javascript: img src');
      assert.ok(!/src="[^"]*data:/i.test(out), 'Must block data: img src');

      // Escaped literal text remains readable for security audit visibility
      assert.ok(out.includes('&lt;script&gt;window.__xss=1&lt;/script&gt;'));
      assert.ok(out.includes('&lt;img src=x onerror=&quot;window.__xss=2&quot;&gt;'));

      // Safe external link still works with noopener noreferrer
      assert.match(
        out,
        /<a[^>]*href="https:\/\/example\.org\/security"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/,
      );
    }

    // Blocked links render as inert spans with blocked marker
    const blockedCount = (reactMarkup.match(/data-blocked-link="true"/g) ?? []).length;
    assert.equal(blockedCount, 6);
  });

  it('3. preserves single line breaks and paragraphs for historical plain-text descriptions', () => {
    const legacyPlainText = [
      '历史工单现象：弱网切换 Wi-Fi 时页面偶发白屏',
      '复现步骤一：打开控制台首页',
      '复现步骤二：断网 3 秒后重连',
      '',
      '预期行为：自动重连并恢复轮询，不吞换行。',
    ].join('\r\n');

    const blocks = parseMarkdown(legacyPlainText);
    assert.equal(blocks.length, 2);
    assert.equal(blocks[0].type, 'paragraph');
    assert.equal(blocks[1].type, 'paragraph');

    const html = renderToStaticMarkup(
      createElement(MarkdownRenderer, { content: legacyPlainText }),
    );
    const paragraphs = html.match(/<p[^>]*>[\s\S]*?<\/p>/g) ?? [];
    assert.equal(paragraphs.length, 2);
    // Single newlines inside the first paragraph become <br/> so lines are never swallowed
    const brsInFirstPara = (paragraphs[0].match(/<br\s*\/?>/g) ?? []).length;
    assert.equal(brsInFirstPara, 2);

    // Empty / whitespace fallback
    const emptyHtml = renderToStaticMarkup(
      createElement(MarkdownRenderer, {
        content: '   \n  ',
        title: '需求说明',
        showToggle: true,
        emptyText: '暂无详细描述',
      }),
    );
    assert.ok(emptyHtml.includes('暂无详细描述'));
    assert.ok(!emptyHtml.includes('data-testid="markdown-view-toggle"'));
  });

  it('4. renders accurate view mode toggle highlight state in both rendered and raw modes', () => {
    const sample = '## 标题\n\n- 列表项 `<script>alert(1)</script>`';

    const renderedModeHtml = renderToStaticMarkup(
      createElement(MarkdownRenderer, {
        content: sample,
        title: '需求说明',
        showToggle: true,
        defaultMode: 'rendered',
      }),
    );
    assert.ok(renderedModeHtml.includes('data-testid="markdown-rendered-view"'));
    assert.ok(!renderedModeHtml.includes('data-testid="markdown-raw-view"'));
    assert.match(
      renderedModeHtml,
      /data-testid="markdown-mode-rendered"[^>]*data-active="true"[^>]*aria-pressed="true"/,
    );
    assert.match(
      renderedModeHtml,
      /data-testid="markdown-mode-raw"[^>]*data-active="false"[^>]*aria-pressed="false"/,
    );

    const rawModeHtml = renderToStaticMarkup(
      createElement(MarkdownRenderer, {
        content: sample,
        title: '详细描述',
        showToggle: true,
        defaultMode: 'raw',
      }),
    );
    assert.ok(rawModeHtml.includes('data-testid="markdown-raw-view"'));
    assert.ok(!rawModeHtml.includes('data-testid="markdown-rendered-view"'));
    assert.match(
      rawModeHtml,
      /data-testid="markdown-mode-rendered"[^>]*data-active="false"[^>]*aria-pressed="false"/,
    );
    assert.match(
      rawModeHtml,
      /data-testid="markdown-mode-raw"[^>]*data-active="true"[^>]*aria-pressed="true"/,
    );
    // Raw mode preserves original markdown markers while still escaping raw HTML tags
    assert.ok(rawModeHtml.includes('## 标题'));
    assert.ok(rawModeHtml.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  });
});
