import { markdownToHtml } from '../src/markdown/parser.js';

const sample = `# 字体颜色与公式示例

<span style="color: #D32F2F">红色文字</span> <span style="color: #1976D2">蓝色文字</span> <span style="color: #2E7D32">绿色文字</span> <span style="color: #7B1FA2">紫色文字</span>

## 行内公式示例

带空格写法：$ \\color{red}{\\text{h a h}} $

紧凑写法：$\\color{red}{\\text{h a h}}$
`;
const { html } = markdownToHtml(sample);
console.log('=== Parsed HTML of sample fixture ===');
console.log(html);

const assertions = [
  ['Red span preserved', html.includes('style="color: #D32F2F"')],
  ['Blue span preserved', html.includes('style="color: #1976D2"')],
  ['Green span preserved', html.includes('style="color: #2E7D32"')],
  ['Purple span preserved', html.includes('style="color: #7B1FA2"')],
  ['Spaced inline math parsed', html.includes('data-type="inline-math"') && html.includes('data-spaced="true"')],
  ['Compact inline math parsed', (html.match(/data-type="inline-math"/g) || []).length === 2]
];

let ok = true;
for (const [label, passed] of assertions) {
  console.log(`${passed ? 'PASS' : 'FAIL'}: ${label}`);
  if (!passed) ok = false;
}

// Test block math, mermaid, task list, table alignment, currency safety
const extraMd = `---
title: Test
---

# Heading

Price is $100 and $200 today.

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

\`\`\`mermaid
graph LR
  A --> B
\`\`\`

- [x] Done item
- [ ] Todo item

| Left | Center | Right |
| :--- | :----: | ----: |
| 1 | 2 | 3 |
`;

const extra = markdownToHtml(extraMd);
const extraChecks = [
  ['Frontmatter extracted', extra.frontmatter?.includes('title: Test')],
  ['Currency not mistaken for math', extra.html.includes('Price is $100 and $200 today.')],
  ['Block math parsed', extra.html.includes('data-type="block-math"')],
  ['Mermaid block parsed', extra.html.includes('data-type="mermaid-block"')],
  ['Task list parsed', extra.html.includes('data-type="taskList"') && extra.html.includes('data-checked="true"')],
  ['Table alignment parsed', extra.html.includes('text-align:center') && extra.html.includes('text-align:right')]
];

for (const [label, passed] of extraChecks) {
  console.log(`${passed ? 'PASS' : 'FAIL'}: ${label}`);
  if (!passed) ok = false;
}

if (!ok) process.exit(1);
console.log('ALL PARSER TESTS PASSED!');
