// Automated verification of EVERY TyporaUX InputRule regex & capture groups
// Ensures zero group-index bugs (like the match[1] vs match[2] bug) ever happen again!

const rules = [
  { name: 'doubleBacktickCode', re: /(^|[^`\\])``([^`\n]+(?:`[^`\n]+)*)``$/ },
  { name: 'inlineCode', re: /(^|[^`\\])`([^`\n]+)`$/ },
  { name: 'boldItalic', re: /(^|[^*\\])\*\*\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*\*\*$/ },
  { name: 'boldStar', re: /(^|[^*\\])\*\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*\*$/ },
  { name: 'boldUnder', re: /(^|[^A-Za-z0-9_\\])__([^\s_\n](?:[^_\n]*?[^\s_\n])?)__$/ },
  { name: 'italic', re: /(^|[^A-Za-z0-9*\\])\*([^\s*\n](?:[^*\n]*?[^\s*\n])?)\*$/ },
  { name: 'italicUnder', re: /(^|[^A-Za-z0-9_\\])_([^\s_\n](?:[^_\n]*?[^\s_\n])?)_$/ },
  { name: 'strike', re: /(^|[^~\\])~~([^\s~\n](?:[^~\n]*?[^\s~\n])?)~~$/ },
  { name: 'highlight', re: /(^|[^=\\])==([^\s=\n](?:[^=\n]*?[^\s=\n])?)==$/ },
  { name: 'superscript', re: /(^|[^^\\])\^([^\s^\n]+?)\^$/ },
  { name: 'subscript', re: /(^|[^~\\])~([^\s~\n]+?)~$/ },
  { name: 'underline', re: /()<u>([^<\n]+?)<\/u>$/i },
  { name: 'kbd', re: /()<kbd>([^<\n]+?)<\/kbd>$/i }
];

function runRules(input) {
  for (const r of rules) {
    const m = input.match(r.re);
    if (m) return { rule: r.name, prefix: m[1], inner: m[2] };
  }
  return null;
}

const cases = [
  // Inline code (start of line, after space, directly after Chinese, inside list)
  ['`public V put(K key,V value)`', 'inlineCode', '', 'public V put(K key,V value)'],
  ['`hi`', 'inlineCode', '', 'hi'],
  ['方法`put(k,v)`', 'inlineCode', '法', 'put(k,v)'],
  ['``code `inner` end``', 'doubleBacktickCode', '', 'code `inner` end'],
  // Bold / Italic / Strike / Underline / Kbd
  ['***粗斜***', 'boldItalic', '', '粗斜'],
  ['**hell**', 'boldStar', '', 'hell'],
  ['中文**重点**', 'boldStar', '文', '重点'],
  ['*hello*', 'italic', '', 'hello'],
  ['中文_斜体_', 'italicUnder', '文', '斜体'],
  ['foo_bar_baz', null, null, null], // MUST NOT trigger italic on snake_case!
  ['**hell*', null, null, null], // MUST NOT trigger italic mid-bold!
  ['~~删除~~', 'strike', '', '删除'],
  ['~~删除~', null, null, null], // MUST NOT trigger subscript mid-strike!
  // Highlight / Sup / Sub / Underline / Kbd
  ['==1==', 'highlight', '', '1'],
  ['中文==高亮==', 'highlight', '文', '高亮'],
  ['==考试题型==', 'highlight', '', '考试题型'],
  ['x^1^', 'superscript', 'x', '1'],
  ['H~2~', 'subscript', 'H', '2'],
  ['<u>下划线</u>', 'underline', '', '下划线'],
  ['重点<u>下划线</u>', 'underline', '', '下划线'],
  ['<kbd>Ctrl</kbd>', 'kbd', '', 'Ctrl'],
  ['按下<kbd>Ctrl</kbd>', 'kbd', '', 'Ctrl'],
  // False-positive guards: math/code expressions MUST NOT trigger inline marks!
  ['a == b ==', null, null, null],
  ['2*3*4', null, null, null],
  ['** spaced **', null, null, null],
  ['~~ spaced ~~', null, null, null],
  ['== spaced ==', null, null, null]
];

let failed = 0;
for (const [input, expRule, expPre, expInner] of cases) {
  const res = runRules(input);
  const ok = expRule === null
    ? res === null
    : (res && res.rule === expRule && res.prefix === expPre && res.inner === expInner);
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${JSON.stringify(input)} -> ${JSON.stringify(res)}`);
  if (!ok) failed++;
}

// Link rule
const linkRe = /(^|[^!\\])\[([^\]\n]+)\]\(([^)\s\n]+)\)$/;
const lm1 = '[百度](https://baidu.com)'.match(linkRe);
const lm2 = '访问[百度](https://baidu.com)'.match(linkRe);
const linkOk = lm1 && lm1[1] === '' && lm1[2] === '百度' && lm1[3] === 'https://baidu.com'
  && lm2 && lm2[1] === '问' && lm2[2] === '百度' && lm2[3] === 'https://baidu.com';
console.log(`${linkOk ? 'PASS' : 'FAIL'}: link CJK + start-of-line`);
if (!linkOk) failed++;

if (failed > 0) {
  console.error(`${failed} tests FAILED`);
  process.exit(1);
}
console.log(`ALL ${cases.length + 1} INPUT-RULE TESTS PASSED!`);
