// Automated tests for Unicode Branch Tree formatting, unformatting, live ```tree editing, and list conversion.
import assert from 'node:assert/strict';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import {
  formatBranchTreeText,
  unformatBranchTreeText,
  treeIndentSelection,
  treeHandleEnter,
  treeHandleBackspace,
  listNodeToBranchTree
} from '../src/editor/branchTree.js';

let passed = 0;
function pass(label) {
  console.log('PASS:', label);
  passed++;
}

// 1. User's exact Java Object/Number hierarchy screenshot with top comment
{
  const input = [
    '//结构分支',
    'Object',
    '  Boolean',
    '  Character',
    '  Number',
    '    Byte',
    '    Short',
    '    Integer',
    '    Long',
    '    Float',
    '    Double'
  ].join('\n');

  const expected = [
    '//结构分支',
    'Object',
    '├── Boolean',
    '├── Character',
    '└── Number',
    '    ├── Byte',
    '    ├── Short',
    '    ├── Integer',
    '    ├── Long',
    '    ├── Float',
    '    └── Double'
  ].join('\n');

  const res = formatBranchTreeText(input, 0, 0);
  assert.equal(res.text, expected);
  // Idempotent on second run
  assert.equal(formatBranchTreeText(res.text, 0, 0).text, expected);
  // Unformat -> reformat roundtrip
  const unfmt = unformatBranchTreeText(res.text, 0, 0).text;
  assert.equal(unfmt, input);
  assert.equal(formatBranchTreeText(unfmt, 0, 0).text, expected);
  pass('user Java hierarchy screenshot formats, stays idempotent, and roundtrips unformat cleanly');
}

// 2. Vertical continuation bar `│   ` when a later sibling follows nested children
{
  const input = [
    'Object',
    '  Boolean',
    '  Number',
    '    Byte',
    '    Integer',
    '  String'
  ].join('\n');
  const expected = [
    'Object',
    '├── Boolean',
    '├── Number',
    '│   ├── Byte',
    '│   └── Integer',
    '└── String'
  ].join('\n');
  assert.equal(formatBranchTreeText(input).text, expected);
  pass('ancestor continuation bars (│   ) align accurately when sibling follows subtree');
}

// 3. 4-space and tab indentation both normalize cleanly
{
  const input4 = 'Root\n    A\n        A1\n    B';
  const inputTab = 'Root\n\tA\n\t\tA1\n\tB';
  const expected = 'Root\n├── A\n│   └── A1\n└── B';
  assert.equal(formatBranchTreeText(input4).text, expected);
  assert.equal(formatBranchTreeText(inputTab).text, expected);
  pass('4-space and tab indentation produce identical normalized tree');
}

// 4. Multiple independent trees separated by blank lines or top comments
{
  const input = 'Tree1\n  A\n  B\n\n// Tree 2\nTree2\n  X\n    X1';
  const expected = 'Tree1\n├── A\n└── B\n\n// Tree 2\nTree2\n└── X\n    └── X1';
  assert.equal(formatBranchTreeText(input).text, expected);
  pass('blank lines and // comments separate independent trees cleanly');
}

// 5. Cursor position maps accurately onto the same character after formatting
{
  const input = 'Object\n  Number\n    Byte';
  const cursorOnY = input.indexOf('Byte') + 1; // B|yte
  const res = formatBranchTreeText(input, cursorOnY, cursorOnY);
  assert.equal(res.text.slice(res.from - 1, res.from + 3), 'Byte');
  pass('cursor position stays anchored on exact text character after Ctrl+Shift+B format');
}

// 6. Full live ```tree typing workflow (Enter, Tab, Shift+Tab, Backspace)
{
  let text = '//结构分支\nObject';
  let pos = text.length;

  // Enter after root Object -> creates depth-1 child `└── |`
  let r = treeHandleEnter(text, pos, pos);
  text = r.text; pos = r.from;
  assert.equal(text, '//结构分支\nObject\n└── ');

  // Type Boolean + Enter -> Boolean becomes ├──, new sibling └── |
  text = text.slice(0, pos) + 'Boolean' + text.slice(pos);
  pos += 'Boolean'.length;
  r = treeHandleEnter(text, pos, pos);
  text = r.text; pos = r.from;
  assert.equal(text, '//结构分支\nObject\n├── Boolean\n└── ');

  // Type Number + Enter + Tab -> indents under Number (`    └── |`)
  text = text.slice(0, pos) + 'Number' + text.slice(pos);
  pos += 'Number'.length;
  r = treeHandleEnter(text, pos, pos);
  text = r.text; pos = r.from;
  r = treeIndentSelection(text, pos, pos, false);
  text = r.text; pos = r.from;
  assert.equal(text, '//结构分支\nObject\n├── Boolean\n└── Number\n    └── ');

  // Type Byte + Enter + Double
  text = text.slice(0, pos) + 'Byte' + text.slice(pos);
  pos += 'Byte'.length;
  r = treeHandleEnter(text, pos, pos);
  text = r.text; pos = r.from;
  text = text.slice(0, pos) + 'Double' + text.slice(pos);
  pos += 'Double'.length;
  assert.equal(text, '//结构分支\nObject\n├── Boolean\n└── Number\n    ├── Byte\n    └── Double');

  // Enter + Shift+Tab -> steps back out to depth 1, updating Number to ├── and Byte/Double to │   !
  r = treeHandleEnter(text, pos, pos);
  text = r.text; pos = r.from;
  r = treeIndentSelection(text, pos, pos, true);
  text = r.text; pos = r.from;
  text = text.slice(0, pos) + 'String' + text.slice(pos);
  pos += 'String'.length;
  assert.equal(text, '//结构分支\nObject\n├── Boolean\n├── Number\n│   ├── Byte\n│   └── Double\n└── String');

  // Enter on empty branch twice exits cleanly back to blank line and restores └── String
  r = treeHandleEnter(text, pos, pos);
  text = r.text; pos = r.from;
  assert.equal(text.endsWith('├── String\n└── '), true);
  r = treeHandleEnter(text, pos, pos);
  text = r.text; pos = r.from;
  assert.equal(text, '//结构分支\nObject\n├── Boolean\n├── Number\n│   ├── Byte\n│   └── Double\n└── String\n');

  pass('live ```tree workflow (Enter, Tab, Shift+Tab, empty-branch exit) updates all connectors dynamically');
}

// 7. Backspace right after connector prefix cleanly outdents without leaving broken `├─`
{
  const text = 'Object\n└── Number\n    └── Byte';
  const pos = text.indexOf('Byte'); // right after `    └── `
  const r = treeHandleBackspace(text, pos, pos);
  assert.equal(r.text, 'Object\n├── Number\n└── Byte');
  assert.equal(r.text.slice(r.from, r.from + 4), 'Byte');
  pass('Backspace at branch connector outdents cleanly without leaving broken box chars');
}

// 8. Nested ProseMirror bulletList converts into a crisp Unicode branch tree
{
  const schema = getSchema([StarterKit]);
  const listNode = schema.node('bulletList', null, [
    schema.node('listItem', null, [
      schema.node('paragraph', null, [schema.text('Object')]),
      schema.node('bulletList', null, [
        schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('Boolean')])]),
        schema.node('listItem', null, [
          schema.node('paragraph', null, [schema.text('Number')]),
          schema.node('bulletList', null, [
            schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('Integer')])])
          ])
        ])
      ])
    ])
  ]);
  const tree = listNodeToBranchTree(listNode);
  assert.equal(tree, 'Object\n├── Boolean\n└── Number\n    └── Integer');
  pass('nested ProseMirror bulletList converts cleanly to branch tree');
}

// 9. Multi-line selection ending at col 0 of next line does not pull next line into repeated Tab/Shift+Tab
{
  const text = 'root\n├── a\n├── b\n└── c';
  const from = text.indexOf('b');
  const to = text.indexOf('└── c'); // col 0 of line 3
  const r1 = treeIndentSelection(text, from, to, false);
  assert.equal(r1.text, 'root\n├── a\n│   └── b\n└── c');
  const r2 = treeIndentSelection(r1.text, r1.from, r1.to, true);
  assert.equal(r2.text, text);
  pass('selection ending at col 0 of next line stays isolated across Tab then Shift+Tab');
}

// 10. Pressing Enter at end of a parent with existing children inserts a child instead of stealing children
{
  const text = 'root\n├── src\n│   ├── main.js\n│   └── utils.js\n└── docs';
  const pos = text.indexOf('src') + 3;
  const r = treeHandleEnter(text, pos, pos);
  assert.equal(r.text, 'root\n├── src\n│   ├── \n│   ├── main.js\n│   └── utils.js\n└── docs');
  pass('Enter at end of parent with children inserts a child branch without reparenting subtree');
}

// 11. Outdenting or deleting a parent keeps its orphaned children as siblings (never reparents a2 under a1!)
{
  const text = 'root\n├── a\n│   ├── a1\n│   └── a2\n└── b';
  const posA = text.indexOf('a');
  const r = treeIndentSelection(text, posA, posA, true);
  assert.equal(r.text, 'root\na\n├── a1\n├── a2\n└── b');
  const deletedParent = 'root\n│   ├── a1\n│   └── a2\n└── b';
  assert.equal(formatBranchTreeText(deletedParent, 0, deletedParent.length).text, 'root\n├── a1\n├── a2\n└── b');
  pass('outdenting or deleting parent preserves sibling relationship of children (a1 and a2)');
}

// 12. listNodeToBranchTree handles // comments, # headers, and embedded newlines cleanly
{
  const schema = getSchema([StarterKit]);
  const listNode = schema.node('bulletList', null, [
    schema.node('listItem', null, [
      schema.node('paragraph', null, [schema.text('// API Routes')]),
      schema.node('bulletList', null, [
        schema.node('listItem', null, [schema.node('paragraph', null, [schema.text('GET /users')])]),
        schema.node('listItem', null, [schema.node('paragraph'), schema.node('codeBlock', null, [schema.text('POST\n/login')])])
      ])
    ])
  ]);
  const tree = listNodeToBranchTree(listNode);
  assert.equal(tree, '// API Routes\n├── GET /users\n└── POST /login');
  pass('listNodeToBranchTree handles // prefixes and multiline child blocks safely');
}

console.log(`ALL ${passed} BRANCH-TREE TESTS PASSED!`);
