// Real ProseMirror EditorState + Parser tests for Marky math UX:
// - Single-line $$...$$ direct typing (standalone -> blockMath, mid-sentence/table -> inlineMath)
// - Unclosed math guard preventing ^, ~, *, _ from mangling LaTeX source mid-typing
// - Enter conversion, bilateral left-side $$ wrap, and raw LaTeX paste handling
// - Markdown parser handling of standalone vs inline $$...$$
// - Caret visibility CSS & NodeView ignoreMutation contract
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getSchema, Node, inputRulesPlugin } from '@tiptap/core';
import { EditorState, TextSelection, NodeSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import Bold from '@tiptap/extension-bold';
import Italic from '@tiptap/extension-italic';
import Strike from '@tiptap/extension-strike';
import Code from '@tiptap/extension-code';
import Highlight from '@tiptap/extension-highlight';
import Underline from '@tiptap/extension-underline';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import TextStyle from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import Link from '@tiptap/extension-link';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { AlignedTableCell, AlignedTableHeader } from '../src/editor/extensions/AlignedTableCells.js';
import { BlockMath } from '../src/editor/extensions/BlockMath.js';
import { InlineMath } from '../src/editor/extensions/InlineMath.js';
import { createTyporaUXExtension, parseInlineMathSegments, extractStandaloneBlockMath } from '../src/editor/extensions/TyporaUX.js';
import { markdownToHtml } from '../src/markdown/parser.js';

function stubBlock(name, attrs = {}) {
  return Node.create({
    name,
    group: 'block',
    atom: true,
    addAttributes: () => attrs
  });
}

const uxExt = createTyporaUXExtension({});
const fullSchema = getSchema([
  StarterKit.configure({ bold: false, italic: false, strike: false, code: false }),
  Bold.extend({ addInputRules: () => [] }),
  Italic.extend({ addInputRules: () => [] }),
  Strike.extend({ addInputRules: () => [] }),
  Code.extend({ excludes: '' }),
  Highlight.extend({ addInputRules: () => [] }),
  Underline,
  Subscript,
  Superscript,
  TextStyle,
  Color,
  Link,
  Table,
  TableRow,
  AlignedTableHeader,
  AlignedTableCell,
  TaskList,
  TaskItem.configure({ nested: true }),
  BlockMath,
  InlineMath,
  stubBlock('tocBlock'),
  stubBlock('mermaidBlock', { code: { default: '' } })
]);

const uxPlugin = uxExt.config.addProseMirrorPlugins.call({ editor: null })[0];
const blockMathRules = BlockMath.config.addInputRules.call({ type: fullSchema.nodes.blockMath });
const inlineMathRules = InlineMath.config.addInputRules.call({ type: fullSchema.nodes.inlineMath });
const uxRules = uxExt.config.addInputRules.call({ editor: null });

function makeHarness(docNode, cursorPos = null) {
  let state = null;
  const view = {
    composing: false,
    get state() {
      return state;
    },
    dispatch(tr) {
      state = state.apply(tr);
      state.doc.check();
    }
  };
  const fakeEditor = {
    get state() {
      return state;
    },
    schema: fullSchema,
    extensionManager: { commands: {} },
    view,
    isActive(name) {
      const { $from } = state.selection;
      for (let d = $from.depth; d > 0; d--) {
        if ($from.node(d).type.name === name) return true;
      }
      return false;
    }
  };
  const irPlugin = inputRulesPlugin({
    editor: fakeEditor,
    rules: [...blockMathRules, ...inlineMathRules, ...uxRules]
  });
  state = EditorState.create({ doc: docNode, schema: fullSchema, plugins: [uxPlugin, irPlugin] });
  if (cursorPos !== null) {
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, cursorPos)));
  }
  const shortcuts = uxExt.config.addKeyboardShortcuts.call({ editor: fakeEditor });

  function typeChar(ch) {
    const { from, to } = state.selection;
    if (uxPlugin.props.handleTextInput(view, from, to, ch)) return;
    if (irPlugin.props.handleTextInput(view, from, to, ch)) return;
    const marks = state.storedMarks || state.selection.$from.marks();
    const tr = state.tr.replaceWith(from, to, fullSchema.text(ch, marks));
    view.dispatch(tr);
  }

  function typeText(str) {
    for (const ch of str) typeChar(ch);
  }

  function pastePlain(plain, html = '') {
    const event = {
      clipboardData: {
        items: [],
        getData(type) {
          if (type === 'text/plain') return plain;
          if (type === 'text/html') return html;
          return '';
        }
      }
    };
    return uxPlugin.props.handlePaste(view, event);
  }

  return {
    get state() {
      return state;
    },
    typeChar,
    typeText,
    pastePlain,
    pressEnter: () => shortcuts.Enter(),
    setCursor(pos) {
      state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos)));
    }
  };
}

let passed = 0;
function pass(label) {
  passed++;
  console.log(`PASS: ${label}`);
}

// 1. Standalone single-line $$D_0 = Q_0 \oplus E$$ immediately renders as blockMath
{
  const doc = fullSchema.node('doc', null, [fullSchema.node('paragraph')]);
  const h = makeHarness(doc, 1);
  h.typeText('$$D_0 = Q_0 \\oplus E$$');
  assert.equal(h.state.doc.childCount, 2);
  assert.equal(h.state.doc.child(0).type.name, 'blockMath');
  assert.equal(h.state.doc.child(0).attrs.latex, 'D_0 = Q_0 \\oplus E');
  assert.equal(h.state.doc.child(1).type.name, 'paragraph');
  pass('single-line $$D_0 = Q_0 \\oplus E$$ converts to blockMath immediately');
}

// 2. Spaced single-line $$ D_0 = Q_0 \oplus E $$ is NOT hijacked on `$$ ` and converts cleanly
{
  const doc = fullSchema.node('doc', null, [fullSchema.node('paragraph')]);
  const h = makeHarness(doc, 1);
  h.typeText('$$ D_0 = Q_0 \\oplus E $$');
  assert.equal(h.state.doc.child(0).type.name, 'blockMath');
  assert.equal(h.state.doc.child(0).attrs.latex, 'D_0 = Q_0 \\oplus E');
  pass('spaced $$ D_0 = Q_0 \\oplus E $$ converts to blockMath without premature hijack');
}

// 3. Unclosed math protects ^, ~, *, _ from triggering inline marks mid-typing
{
  const doc1 = fullSchema.node('doc', null, [fullSchema.node('paragraph')]);
  const h1 = makeHarness(doc1, 1);
  h1.typeText('$$x^2+y^2$$');
  assert.equal(h1.state.doc.child(0).type.name, 'blockMath');
  assert.equal(h1.state.doc.child(0).attrs.latex, 'x^2+y^2');

  const doc2 = fullSchema.node('doc', null, [fullSchema.node('paragraph')]);
  const h2 = makeHarness(doc2, 1);
  h2.typeText('公式 $a^2+b^2=c^2$ 结束');
  let foundInline = null;
  h2.state.doc.descendants((n) => {
    if (n.type.name === 'inlineMath') foundInline = n.attrs.latex;
  });
  assert.equal(foundInline, 'a^2+b^2=c^2');

  const doc3 = fullSchema.node('doc', null, [fullSchema.node('paragraph')]);
  const h3 = makeHarness(doc3, 1);
  h3.typeText('$$(a+b)*c*(d+e) + a~b~c$$');
  assert.equal(h3.state.doc.child(0).type.name, 'blockMath');
  assert.equal(h3.state.doc.child(0).attrs.latex, '(a+b)*c*(d+e) + a~b~c');
  pass('typing ^, ~, * inside unclosed $$ or $ is never mangled into marks');
}

// 4. Currency amount before bold does NOT falsely block normal formatting
{
  const doc = fullSchema.node('doc', null, [fullSchema.node('paragraph')]);
  const h = makeHarness(doc, 1);
  h.typeText('花了 $100 买了 **两本书**');
  let sawBold = false;
  h.state.doc.descendants((n) => {
    if (n.isText && n.text === '两本书' && n.marks.some((m) => m.type.name === 'bold')) sawBold = true;
  });
  assert.equal(sawBold, true);
  pass('currency $100 does not block subsequent **bold** formatting');
}

// 5. Mid-sentence $$...$$ converts to inlineMath without losing surrounding text
{
  const doc = fullSchema.node('doc', null, [fullSchema.node('paragraph')]);
  const h = makeHarness(doc, 1);
  h.typeText('由 $$D_0 = Q_0 \\oplus E$$ 可知');
  const p = h.state.doc.child(0);
  assert.equal(p.type.name, 'paragraph');
  assert.equal(p.childCount, 3);
  assert.equal(p.child(0).text, '由 ');
  assert.equal(p.child(1).type.name, 'inlineMath');
  assert.equal(p.child(1).attrs.latex, 'D_0 = Q_0 \\oplus E');
  assert.equal(p.child(2).text, ' 可知');
  pass('mid-sentence $$...$$ converts to inlineMath preserving text');
}

// 6. Table cell $$...$$ converts to inlineMath (schema-safe)
{
  const doc = fullSchema.node('doc', null, [
    fullSchema.node('table', null, [
      fullSchema.node('tableRow', null, [
        fullSchema.node('tableCell', null, [fullSchema.node('paragraph')])
      ])
    ])
  ]);
  const h = makeHarness(doc, 4);
  h.typeText('$$x^2$$');
  const cell = h.state.doc.child(0).child(0).child(0);
  assert.equal(cell.firstChild.firstChild.type.name, 'inlineMath');
  assert.equal(cell.firstChild.firstChild.attrs.latex, 'x^2');
  pass('table cell $$...$$ converts to inlineMath cleanly');
}

// 7. Standalone $$...$$ inside listItem preserves paragraph block* schema
{
  const doc = fullSchema.node('doc', null, [
    fullSchema.node('bulletList', null, [
      fullSchema.node('listItem', null, [fullSchema.node('paragraph')])
    ])
  ]);
  const h = makeHarness(doc, 3);
  h.typeText('$$a+b$$');
  const li = h.state.doc.child(0).child(0);
  assert.equal(li.child(0).type.name, 'paragraph');
  assert.equal(li.child(1).type.name, 'blockMath');
  assert.equal(li.child(1).attrs.latex, 'a+b');
  pass('standalone $$...$$ inside listItem preserves valid schema');
}

// 8. Pressing Enter on existing standalone $$...$$ converts to blockMath
{
  const doc = fullSchema.node('doc', null, [
    fullSchema.node('paragraph', null, [fullSchema.text('$$D_0 = Q_0 \\oplus E$$')])
  ]);
  const h = makeHarness(doc, 1 + '$$D_0 = Q_0 \\oplus E$$'.length);
  const handled = h.pressEnter();
  assert.equal(handled, true);
  assert.equal(h.state.doc.child(0).type.name, 'blockMath');
  assert.equal(h.state.doc.child(0).attrs.latex, 'D_0 = Q_0 \\oplus E');
  pass('Enter on standalone $$...$$ converts to blockMath');
}

// 9. Bilateral left-side $$ completion before existing `D_0 = Q_0 \oplus E$$`
{
  const doc = fullSchema.node('doc', null, [
    fullSchema.node('paragraph', null, [fullSchema.text('D_0 = Q_0 \\oplus E$$')])
  ]);
  const h = makeHarness(doc, 1);
  h.typeText('$$');
  assert.equal(h.state.doc.child(0).type.name, 'blockMath');
  assert.equal(h.state.doc.child(0).attrs.latex, 'D_0 = Q_0 \\oplus E');
  pass('bilateral left-side $$ wrap converts to blockMath');
}

// 10. Pasting raw LaTeX (single-line $$, multi-line $$, inline $...$, currency & codeBlock guards)
{
  // Single-line $$ paste on empty paragraph -> blockMath
  const h1 = makeHarness(fullSchema.node('doc', null, [fullSchema.node('paragraph')]), 1);
  assert.equal(h1.pastePlain('$$D_0 = Q_0 \\oplus E$$'), true);
  assert.equal(h1.state.doc.child(0).type.name, 'blockMath');
  assert.equal(h1.state.doc.child(0).attrs.latex, 'D_0 = Q_0 \\oplus E');

  // Multi-line $$ paste on empty paragraph -> blockMath
  const h2 = makeHarness(fullSchema.node('doc', null, [fullSchema.node('paragraph')]), 1);
  assert.equal(h2.pastePlain('$$\nD_0 = Q_0 \\oplus E\n$$'), true);
  assert.equal(h2.state.doc.child(0).type.name, 'blockMath');
  assert.equal(h2.state.doc.child(0).attrs.latex, 'D_0 = Q_0 \\oplus E');

  // Single-line sentence paste containing $...$ -> inlineMath
  const h3 = makeHarness(fullSchema.node('doc', null, [fullSchema.node('paragraph')]), 1);
  assert.equal(h3.pastePlain('公式 $D_0 = Q_0 \\oplus E$ 成立'), true);
  assert.equal(h3.state.doc.child(0).child(1).type.name, 'inlineMath');
  assert.equal(h3.state.doc.child(0).child(1).attrs.latex, 'D_0 = Q_0 \\oplus E');

  // Currency paste is NOT intercepted
  const h4 = makeHarness(fullSchema.node('doc', null, [fullSchema.node('paragraph')]), 1);
  assert.equal(h4.pastePlain('Price is $100 and $200 today'), false);

  // Paste inside codeBlock is NOT intercepted
  const h5 = makeHarness(fullSchema.node('doc', null, [fullSchema.node('codeBlock')]), 1);
  assert.equal(h5.pastePlain('$$x^2$$'), false);

  // Helpers direct assertions
  assert.deepEqual(extractStandaloneBlockMath('$$\na\n$$\n$$\nb\n$$'), null);
  assert.equal(parseInlineMathSegments('Price $100 and $200'), null);
  pass('pasting raw LaTeX renders math while respecting currency and codeBlock guards');
}

// 11. Markdown parser handles standalone $$...$$, mid-sentence $$...$$, multiple $$a$$ + $$b$$, and table cell $$...$$
{
  const standalone = markdownToHtml('$$D_0 = Q_0 \\oplus E$$').html;
  assert.match(standalone, /data-type="block-math"/);

  const inlineMid = markdownToHtml('前文 $$D_0 = Q_0 \\oplus E$$ 后文').html;
  assert.match(inlineMid, /data-type="inline-math"/);
  assert.ok(!inlineMid.includes('data-type="block-math"'));

  const multiOnOneLine = markdownToHtml('$$a$$ + $$b$$').html;
  assert.equal((multiOnOneLine.match(/data-type="inline-math"/g) || []).length, 2);
  assert.ok(!multiOnOneLine.includes('data-type="block-math"'));

  const tableMath = markdownToHtml('| Col |\n| --- |\n| $$x^2$$ |').html;
  assert.match(tableMath, /data-type="inline-math"/);
  pass('markdown parser distinguishes standalone block $$...$$ from inline/table/multi $$...$$');
}

// 12. CSS caret-color override & NodeView ignoreMutation contract checks
{
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
  const css = fs.readFileSync(path.join(root, 'src/styles/app.css'), 'utf8');
  assert.match(css, /\.ProseMirror-hideselection\s+\.block-math-textarea[\s\S]*caret-color:\s*var\(--text-color\)\s*!important/);
  assert.match(css, /\.ProseMirror-hideselection\s+\.block-math-textarea::selection[\s\S]*background:\s*var\(--selection-bg\)\s*!important/);
  for (const rel of [
    'src/editor/extensions/BlockMath.js',
    'src/editor/extensions/InlineMath.js',
    'src/editor/extensions/MermaidBlock.js',
    'src/editor/extensions/RawHtmlBlock.js'
  ]) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.match(src, /ignoreMutation\s*\(\)/, `${rel} must define ignoreMutation()`);
  }
  pass('caret-color/selection CSS overrides and NodeView ignoreMutation contracts verified');
}

// 13. $$ + inline atom + $$ does NOT throw RangeError or corrupt preceding paragraphs
{
  // At doc start
  const doc1 = fullSchema.node('doc', null, [
    fullSchema.node('paragraph', null, [
      fullSchema.text('$$'),
      fullSchema.nodes.inlineMath.create({ latex: 'a' }),
      fullSchema.text('$')
    ])
  ]);
  const h1 = makeHarness(doc1, 5);
  h1.typeChar('$');
  assert.equal(h1.state.doc.child(0).type.name, 'paragraph');

  // In paragraph 2 after preceding paragraph
  const doc2 = fullSchema.node('doc', null, [
    fullSchema.node('paragraph', null, [fullSchema.text('Hello world text')]),
    fullSchema.node('paragraph', null, [
      fullSchema.text('$$'),
      fullSchema.nodes.inlineMath.create({ latex: 'a' }),
      fullSchema.text('$')
    ])
  ]);
  const p2End = 1 + 'Hello world text'.length + 2 + 4;
  const h2 = makeHarness(doc2, p2End);
  h2.typeChar('$');
  assert.equal(h2.state.doc.childCount, 2);
  assert.equal(h2.state.doc.child(0).textContent, 'Hello world text');
  pass('$$ spanning inline atom never throws RangeError or corrupts previous paragraph');
}

// 14. Closing $$ before another $$ closes the left formula (never hijacked by bilateral wrap) & respects inline code
{
  const doc = fullSchema.node('doc', null, [
    fullSchema.node('paragraph', null, [fullSchema.text('$$x plus $$y$$')])
  ]);
  const h = makeHarness(doc, 1 + 3); // right after `$$x`
  h.typeText('$$');
  const p = h.state.doc.child(0);
  assert.equal(p.child(0).type.name, 'inlineMath');
  assert.equal(p.child(0).attrs.latex, 'x');
  assert.ok(p.textContent.includes(' plus '));

  // Typing $$ before inline-code `foo$$` must NOT swallow the code mark
  const docCode = fullSchema.node('doc', null, [
    fullSchema.node('paragraph', null, [
      fullSchema.text('foo$$', [fullSchema.marks.code.create()])
    ])
  ]);
  const hCode = makeHarness(docCode, 1);
  hCode.typeText('$$');
  let sawInlineMath = false;
  hCode.state.doc.descendants((n) => { if (n.type.name === 'inlineMath') sawInlineMath = true; });
  assert.equal(sawInlineMath, false);
  pass('closing $$ before later $$ and $$ before inline-code span stay uncorrupted');
}

// 15. Escaped \$ inside $...$ does NOT prematurely close inline math
{
  const doc = fullSchema.node('doc', null, [fullSchema.node('paragraph')]);
  const h = makeHarness(doc, 1);
  h.typeText('$a + \\$5$');
  const p = h.state.doc.child(0);
  assert.equal(p.childCount, 1);
  assert.equal(p.child(0).type.name, 'inlineMath');
  assert.equal(p.child(0).attrs.latex, 'a + \\$5');
  pass('escaped \\$ inside $a + \\$5$ does not prematurely close inline math');
}

// 16. Currency prose ($100， / ($50) / $100元) + math ($1 + 2^3 + 4^5$) coexist cleanly
{
  // Currency before $$x^2+y^2$$
  const h1 = makeHarness(fullSchema.node('doc', null, [fullSchema.node('paragraph')]), 1);
  h1.typeText('成本 $100，公式 $$x^2+y^2$$');
  let math1 = null;
  h1.state.doc.descendants((n) => { if (n.type.name === 'inlineMath') math1 = n.attrs.latex; });
  assert.equal(math1, 'x^2+y^2');

  // Currency with Chinese comma / parens / unit before **bold**
  for (const sample of ['花了 $50，买了 **两本书**', '($50) **两本书**', '$100元**两本书**']) {
    const h = makeHarness(fullSchema.node('doc', null, [fullSchema.node('paragraph')]), 1);
    h.typeText(sample);
    let sawBold = false;
    h.state.doc.descendants((n) => {
      if (n.isText && n.text === '两本书' && n.marks.some((m) => m.type.name === 'bold')) sawBold = true;
    });
    assert.equal(sawBold, true, `Expected bold for: ${sample}`);
  }

  // Math starting with digit + space + operator is still protected from ^superscript^
  const h2 = makeHarness(fullSchema.node('doc', null, [fullSchema.node('paragraph')]), 1);
  h2.typeText('$1 + 2^3 + 4^5$');
  let math2 = null;
  h2.state.doc.descendants((n) => { if (n.type.name === 'inlineMath') math2 = n.attrs.latex; });
  assert.equal(math2, '1 + 2^3 + 4^5');
  pass('currency prose ($50， / ($50) / $100元) and math ($1 + 2^3 + 4^5$) never interfere');
}

// 17. Paste skips backtick code spans and ignores NodeSelection
{
  assert.equal(parseInlineMathSegments('Use `$x^2$` or `echo $a+$b`'), null);
  const mixed = parseInlineMathSegments('Code `$x$` and math $y^2$');
  assert.equal(mixed.length, 2);
  assert.equal(mixed[0].text, 'Code `$x$` and math ');
  assert.equal(mixed[1].type, 'inlineMath');
  assert.equal(mixed[1].latex, 'y^2');

  // NodeSelection on blockMath must not be handled by handlePaste
  const doc = fullSchema.node('doc', null, [
    fullSchema.nodes.blockMath.create({ latex: 'old' }),
    fullSchema.node('paragraph')
  ]);
  const h = makeHarness(doc, null);
  const st = h.state.apply(h.state.tr.setSelection(NodeSelection.create(h.state.doc, 0)));
  const fakeView = { state: st, dispatch() { throw new Error('should not dispatch'); } };
  const handled = uxPlugin.props.handlePaste(fakeView, {
    clipboardData: { items: [], getData: (t) => (t === 'text/plain' ? '$$new$$' : '') }
  });
  assert.equal(handled, false);
  pass('paste preserves backtick code spans and skips non-TextSelection');
}

// 18. Enter on inline-code `$$x^2$$` stays code, and LaTeX `` quotes inside $$ do not trigger inline code
{
  const docCode = fullSchema.node('doc', null, [
    fullSchema.node('paragraph', null, [
      fullSchema.text('$$x^2$$', [fullSchema.marks.code.create()])
    ])
  ]);
  const h1 = makeHarness(docCode, 1 + '$$x^2$$'.length);
  assert.equal(h1.pressEnter(), false);

  const docQuote = fullSchema.node('doc', null, [fullSchema.node('paragraph')]);
  const h2 = makeHarness(docQuote, 1);
  h2.typeText("$$\\text{``hi''}$$");
  assert.equal(h2.state.doc.child(0).type.name, 'blockMath');
  assert.equal(h2.state.doc.child(0).attrs.latex, "\\text{``hi''}");
  pass('Enter skips inline-code $$x^2$$ and LaTeX backtick quotes inside $$ stay intact');
}

console.log(`ALL ${passed} MATH-UX TESTS PASSED!`);
