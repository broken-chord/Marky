// Real ProseMirror EditorState integration tests for TyporaUX backtick & code-fence state machine.
// Ensures 3-backtick code fences (empty line, whitespace line, Shift+Enter hardBreak line, listItem)
// and leading-backtick inline code work together with zero regressions.
import assert from 'node:assert/strict';
import { getSchema, Node } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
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
import { createTyporaUXExtension } from '../src/editor/extensions/TyporaUX.js';
import { docToMarkdown } from '../src/markdown/serializer.js';

function stubBlock(name, attrs = {}) {
  return Node.create({
    name,
    group: 'block',
    atom: true,
    addAttributes: () => attrs
  });
}

const uxExt = createTyporaUXExtension({});
const schema = getSchema([
  StarterKit.configure({ code: false }),
  Code.extend({ excludes: '' }),
  Highlight,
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
  stubBlock('tocBlock'),
  stubBlock('blockMath', { latex: { default: '' } }),
  stubBlock('mermaidBlock', { code: { default: '' } })
]);

const uxPlugin = uxExt.config.addProseMirrorPlugins.call({ editor: null })[0];
const handleTextInput = uxPlugin.props.handleTextInput;

function makeHarness(docNode, cursorPos = null) {
  let state = EditorState.create({ doc: docNode, schema, plugins: [uxPlugin] });
  if (cursorPos !== null) {
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, cursorPos)));
  }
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
    view,
    isActive(name) {
      const { $from } = state.selection;
      for (let d = $from.depth; d > 0; d--) {
        if ($from.node(d).type.name === name) return true;
      }
      return false;
    }
  };
  const shortcuts = uxExt.config.addKeyboardShortcuts.call({ editor: fakeEditor });

  function typeChar(ch) {
    const { from, to } = state.selection;
    const handled = handleTextInput(view, from, to, ch);
    if (!handled) {
      view.dispatch(state.tr.insertText(ch, from, to));
    }
  }
  function typeStr(str) {
    for (const ch of str) typeChar(ch);
  }
  function press(key) {
    return shortcuts[key]();
  }
  return { getState: () => state, typeChar, typeStr, press };
}

let passed = 0;
function pass(label) {
  console.log('PASS:', label);
  passed++;
}

// 1. Empty paragraph: ```java + Enter -> codeBlock(java) + trailing paragraph
{
  const h = makeHarness(schema.node('doc', null, [schema.node('paragraph')]), 1);
  h.typeStr('```java');
  assert.equal(h.getState().doc.firstChild.textContent, '```java');
  assert.equal(h.getState().doc.firstChild.firstChild.marks.length, 0);
  assert.equal(h.press('Enter'), true);
  assert.equal(h.getState().doc.child(0).type.name, 'codeBlock');
  assert.equal(h.getState().doc.child(0).attrs.language, 'java');
  assert.equal(h.getState().doc.child(1).type.name, 'paragraph');
  pass('empty paragraph: ```java + Enter creates Java codeBlock');
}

// 2. Whitespace-only paragraph: spaces + ```c# + Enter -> codeBlock(c#)
{
  const h = makeHarness(schema.node('doc', null, [schema.node('paragraph', null, [schema.text('  ')])]), 3);
  h.typeStr('```c#');
  assert.equal(h.getState().doc.firstChild.textContent, '```c#');
  assert.equal(h.press('Enter'), true);
  assert.equal(h.getState().doc.child(0).type.name, 'codeBlock');
  assert.equal(h.getState().doc.child(0).attrs.language, 'c#');
  pass('whitespace-only paragraph: ```c# + Enter creates C# codeBlock');
}

// 3. Shift+Enter hardBreak after heading/label (exact screenshot case: 格式：<br> + ```python + Enter)
{
  const doc = schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('格式：'), schema.nodes.hardBreak.create()])
  ]);
  const h = makeHarness(doc, 5);
  h.typeStr('``');
  // After 2nd backtick, empty inline code mode is active (storedMarks has code)
  assert.equal(h.getState().storedMarks?.some((m) => m.type.name === 'code'), true);
  h.typeChar('`');
  // After 3rd backtick, hardBreak splits cleanly into a new paragraph starting with ```
  assert.equal(h.getState().doc.childCount, 2);
  assert.equal(h.getState().doc.child(0).textContent, '格式：');
  assert.equal(h.getState().doc.child(1).textContent, '```');
  h.typeStr('python');
  assert.equal(h.press('Enter'), true);
  assert.equal(h.getState().doc.child(0).textContent, '格式：');
  assert.equal(h.getState().doc.child(1).type.name, 'codeBlock');
  assert.equal(h.getState().doc.child(1).attrs.language, 'python');
  pass('Shift+Enter hardBreak line: 格式：<br> + ```python + Enter splits & creates Python codeBlock');
}

// 4. Instant `` inline code still works on empty line and exits on closing `
{
  const h = makeHarness(schema.node('doc', null, [schema.node('paragraph')]), 1);
  h.typeStr('``hello` world');
  const p = h.getState().doc.firstChild;
  assert.equal(p.child(0).text, 'hello');
  assert.equal(p.child(0).marks.some((m) => m.type.name === 'code'), true);
  assert.equal(p.child(1).text, ' world');
  assert.equal(p.child(1).marks.some((m) => m.type.name === 'code'), false);
  pass('instant ``hello` world still creates inline code and exits cleanly');
}

// 5. Mid-sentence inline code starting with a literal backtick (`foo) + lossless Markdown serialization
{
  const doc = schema.node('doc', null, [schema.node('paragraph', null, [schema.text('示例：')])]);
  const h = makeHarness(doc, 4);
  h.typeStr('```foo` 结束');
  const p = h.getState().doc.firstChild;
  assert.equal(p.child(0).text, '示例：');
  assert.equal(p.child(1).text, '`foo');
  assert.equal(p.child(1).marks.some((m) => m.type.name === 'code'), true);
  assert.equal(p.child(2).text, ' 结束');
  assert.equal(p.child(2).marks.some((m) => m.type.name === 'code'), false);
  assert.equal(docToMarkdown(h.getState().doc), '示例：`` `foo `` 结束\n');
  pass('mid-sentence `` + `foo` creates inline code starting with literal backtick and serializes cleanly');
}

// 6. Typing ` strictly in the middle of an existing inline code span inserts literal backtick
{
  const codeMark = schema.marks.code.create();
  const doc = schema.node('doc', null, [schema.node('paragraph', null, [schema.text('abcd', [codeMark])])]);
  const h = makeHarness(doc, 3); // ab|cd
  h.typeChar('`');
  const p = h.getState().doc.firstChild;
  assert.equal(p.textContent, 'ab`cd');
  assert.equal(p.firstChild.marks.some((m) => m.type.name === 'code'), true);
  pass('middle of inline code span inserts literal backtick');
}

// 7. Standard single-backtick wrap `put(k,v)` still works after Chinese text
{
  const doc = schema.node('doc', null, [schema.node('paragraph', null, [schema.text('方法')])]);
  const h = makeHarness(doc, 3);
  h.typeStr('`put(k,v)`!');
  const p = h.getState().doc.firstChild;
  assert.equal(p.child(0).text, '方法');
  assert.equal(p.child(1).text, 'put(k,v)');
  assert.equal(p.child(1).marks.some((m) => m.type.name === 'code'), true);
  assert.equal(p.child(2).text, '!');
  assert.equal(p.child(2).marks.length, 0);
  pass('standard `put(k,v)` wrap preserves existing behavior');
}

// 8. Code fence inside first paragraph of bulletList > listItem stays schema-valid
{
  const doc = schema.node('doc', null, [
    schema.node('bulletList', null, [
      schema.node('listItem', null, [schema.node('paragraph')])
    ])
  ]);
  const h = makeHarness(doc, 3);
  h.typeStr('```js');
  assert.equal(h.press('Enter'), true);
  const li = h.getState().doc.firstChild.firstChild;
  assert.equal(li.child(0).type.name, 'paragraph');
  assert.equal(li.child(1).type.name, 'codeBlock');
  assert.equal(li.child(1).attrs.language, 'js');
  pass('```js + Enter inside first paragraph of listItem preserves schema validity');
}

// 9. Inside a table cell, `` + ` inserts literal backtick inside inline code (never creates code block)
{
  const doc = schema.node('doc', null, [
    schema.node('table', null, [
      schema.node('tableRow', null, [
        schema.node('tableCell', null, [schema.node('paragraph')])
      ])
    ])
  ]);
  const h = makeHarness(doc, 4);
  h.typeStr('```x`');
  const cellPara = h.getState().doc.firstChild.firstChild.firstChild.firstChild;
  assert.equal(cellPara.textContent, '`x');
  assert.equal(cellPara.firstChild.marks.some((m) => m.type.name === 'code'), true);
  pass('inside table cell, `` + ` inserts literal backtick in inline code');
}

// 10. Backspace / ArrowLeft / ArrowRight cancel empty inline code mode cleanly
{
  const doc = schema.node('doc', null, [schema.node('paragraph', null, [schema.text('前缀')])]);
  const h = makeHarness(doc, 3);
  h.typeStr('``');
  assert.equal(h.getState().storedMarks?.some((m) => m.type.name === 'code'), true);
  assert.equal(h.press('Backspace'), true);
  assert.equal(h.getState().storedMarks?.some((m) => m.type.name === 'code'), false);
  assert.equal(h.getState().doc.firstChild.textContent, '前缀');
  pass('Backspace cancels empty inline code mode without deleting preceding text');
}

// 11. Blank line sandwiched between two Shift+Enter hardBreaks preserves following lines
{
  const doc = schema.node('doc', null, [
    schema.node('paragraph', null, [
      schema.text('格式：'),
      schema.nodes.hardBreak.create(),
      schema.nodes.hardBreak.create(),
      schema.text('下文')
    ])
  ]);
  const h = makeHarness(doc, 5); // 格式：<br>|<br>下文
  h.typeStr('```go');
  assert.equal(h.getState().doc.childCount, 3);
  assert.equal(h.getState().doc.child(0).textContent, '格式：');
  assert.equal(h.getState().doc.child(1).textContent, '```go');
  assert.equal(h.getState().doc.child(2).textContent, '下文');
  assert.equal(h.press('Enter'), true);
  assert.equal(h.getState().doc.child(0).textContent, '格式：');
  assert.equal(h.getState().doc.child(1).type.name, 'codeBlock');
  assert.equal(h.getState().doc.child(1).attrs.language, 'go');
  assert.equal(h.getState().doc.child(3).textContent, '下文');
  pass('Shift+Enter blank line before another <br> splits cleanly and preserves following text');
}

// 12. Blank line after hardBreak with trailing whitespace still promotes ```
{
  const doc = schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('格式：'), schema.nodes.hardBreak.create(), schema.text('  ')])
  ]);
  const h = makeHarness(doc, 5); // 格式：<br>|  
  h.typeStr('```');
  assert.equal(h.getState().doc.childCount, 2);
  assert.equal(h.getState().doc.child(0).textContent, '格式：');
  assert.equal(h.getState().doc.child(1).textContent, '```');
  pass('hardBreak blank line with trailing spaces still promotes to ```');
}

// 13. Multiline paragraph containing hardBreak (```<br>js) must NOT be converted on Enter
{
  const doc = schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('```'), schema.nodes.hardBreak.create(), schema.text('js')])
  ]);
  const h = makeHarness(doc, 7);
  assert.equal(h.press('Enter'), false);
  pass('Enter does not convert multiline paragraph containing hardBreak into codeBlock');
}

// 14. Backtick run split across differently formatted text nodes is not treated as a single opening backtick
{
  const boldMark = schema.marks.bold.create();
  const doc = schema.node('doc', null, [
    schema.node('paragraph', null, [schema.text('`', [boldMark]), schema.text('`foo')])
  ]);
  const h = makeHarness(doc, 6);
  h.typeChar('`');
  const p = h.getState().doc.firstChild;
  let hasCodeMark = false;
  p.forEach((ch) => {
    if (ch.marks.some((m) => m.type.name === 'code')) hasCodeMark = true;
  });
  assert.equal(hasCodeMark, false);
  pass('cross-node backtick run is not misread as single opening backtick');
}

console.log(`ALL ${passed} BACKTICK & CODE-FENCE UX TESTS PASSED!`);
