// Run with node scripts/test-audit-suite.mjs. No Electron UI or user data required.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import { DOMParser as XMLParser } from '@xmldom/xmldom';
import { createDocument, getSchema, Node, Mark } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Code from '@tiptap/extension-code';
import Color from '@tiptap/extension-color';
import TextStyle from '@tiptap/extension-text-style';
import Link from '@tiptap/extension-link';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import Highlight from '@tiptap/extension-highlight';
import Underline from '@tiptap/extension-underline';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import { TyporaImage, resolveImageDisplaySrc } from '../src/editor/extensions/TyporaImage.js';
import { isSafeUri, sanitizeInlineStyle } from '../src/editor/extensions/RawHtmlBlock.js';
import { AlignedTableCell, AlignedTableHeader } from '../src/editor/extensions/AlignedTableCells.js';
import { markdownToHtml } from '../src/markdown/parser.js';
import { docToMarkdown } from '../src/markdown/serializer.js';
import { buildOutlineTree, createOutlineCollapseState } from '../src/editor/outlineTree.js';

let passed = 0;
function pass(label) { console.log('PASS', label); passed++; }

// Mirror the editor's atom contracts without instantiating interactive NodeViews.
function atom(name, type, attrs, inline = false) {
  return Node.create({
    name, inline, atom: true, group: inline ? 'inline' : 'block',
    parseHTML: () => [{ tag: (inline ? 'span' : 'div') + '[data-type="' + type + '"]' }],
    addAttributes: () => Object.fromEntries(Object.entries(attrs).map(([key, attribute]) => [
      key, { default: key === 'spaced' ? false : '', parseHTML: el =>
        key === 'spaced' ? el.getAttribute(attribute) === 'true' : el.getAttribute(attribute) || '' }
    ]))
  });
}
const schema = getSchema([
  StarterKit.configure({ code: false }), Code.extend({ excludes: '' }),
  Link.extend({ addAttributes() { return { ...this.parent(), title: { default: null } }; } }),
  TextStyle, Color, Highlight, Underline, Superscript, Subscript,
  Mark.create({ name: 'kbd', parseHTML: () => [{ tag: 'kbd' }] }),
  TyporaImage.configure({ inline: true, allowBase64: true }),
  TaskList, TaskItem.configure({ nested: true }), Table, TableRow, AlignedTableCell, AlignedTableHeader,
  atom('rawHtmlBlock', 'raw-html-block', { raw: 'data-html' }),
  atom('inlineMath', 'inline-math', { latex: 'data-latex', spaced: 'data-spaced' }, true),
  atom('blockMath', 'block-math', { latex: 'data-latex' }),
  atom('mermaidBlock', 'mermaid-block', { code: 'data-code' }),
  atom('tocBlock', 'toc-block', {})
]);

// xmldom is installed with the application. Supply only the browser element
// properties used by these ProseMirror parse rules. No HTML is executed.
class TestDOMParser {
  parseFromString(source, type) {
    const body = new XMLParser().parseFromString(source, type).documentElement;
    for (const el of Array.from(body.getElementsByTagName('*'))) {
      el.nodeName = el.tagName.toUpperCase();
      el.matches = selector => selector.split(/,\s*/).some(s => {
        const [tag, key, value] = s.split(/[\[=\]]/);
        return tag === el.tagName && (!key || (el.hasAttribute(key) &&
          (!value || el.getAttribute(key) === value.replace(/['"]/g, ''))));
      });
      el.classList = (el.getAttribute('class') || '').split(' ');
      el.firstElementChild = Array.from(el.childNodes).find(n => n.nodeType === 1);
      const style = { getPropertyValue: key => style[key] || '' };
      for (const decl of (el.getAttribute('style') || '').split(';')) {
        const [name, value] = decl.split(':');
        if (value) style[name.trim().replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = value.trim();
      }
      el.style = style;
    }
    return { body };
  }
}
globalThis.window = { DOMParser: TestDOMParser };

function parse(source) {
  const { html, frontmatter } = markdownToHtml(source);
  const doc = createDocument(html, schema, {}, { errorOnInvalidContent: false });
  doc.check();
  return { doc, frontmatter };
}

function round(label, input, expected = input + '\n', check) {
  const eol = input.includes('\r\n') ? '\r\n' : '\n';
  const first = parse(input);
  check?.(first.doc);
  const out = docToMarkdown(first.doc, first.frontmatter, eol);
  assert.equal(out, expected, label + ' first save');
  const second = parse(out);
  check?.(second.doc);
  assert.equal(docToMarkdown(second.doc, second.frontmatter, eol), out, label + ' second save');
  pass(label);
}
const ticks = String.fromCharCode(96);
const fence = ticks.repeat(3);
const span = '<span style="color: #1976D2">';
const colored = span + '②关键字' + ticks + 'private' + ticks + '也是一种封装</span>';
round('nested bold + italic', '**hello *world***');
round('one continuous color run', colored);
round('RGB normalization', '<span style="color: rgb(25, 118, 210)">blue</span>', span + 'blue</span>\n');
round('colored math', span + '$x$</span>', undefined, d => assert.equal(d.firstChild.firstChild.marks[0].type.name, 'textStyle'));
round('color in heading', '# ' + colored);
round('color in list', '- ' + colored);
round('color in table', '| A |\n| --- |\n| ' + colored + ' |');
round('color and highlight', span + '==bold==</span>');
round('inline code containing triple backticks', ticks.repeat(4) + 'a' + fence + 'b' + ticks.repeat(4));
round('highlight containing code delimiters', '==a ' + ticks + '==' + ticks + ' b==');
round('hard break', 'a<br>b', 'a  \nb\n');
round('table break stays stable', '| A |\n| --- |\n| a<br>b |');
round('kbd mark', 'press <kbd>Ctrl</kbd>', undefined, d => assert.equal(d.firstChild.lastChild.marks[0].type.name, 'kbd'));
round('linked image', '[![alt](img)](url)');
round('link title', '[x](url "title")');
round('image dimensions + zoom', '<img src="dir/p.png" alt="x" width="300" height="200" style="zoom:50%;" />');
const pic = schema.node('image', { src: 'my pic.png', alt: 'alt' });
const picDoc = schema.node('doc', null, schema.node('paragraph', null, pic));
const picMarkdown = docToMarkdown(picDoc);
assert.equal(picMarkdown, '![alt](<my pic.png>)\n');
assert.equal(parse(picMarkdown).doc.firstChild.firstChild.type.name, 'image');
pass('image destination with spaces');
round('task nesting', '- [x] done\n  - [ ] child', '- [x] done\n\n  - [ ] child\n',
  d => assert.equal(d.firstChild.firstChild.lastChild.type.name, 'taskList'));
round('multiple paragraphs per item', '- one\n\n  two');
round('nested quotes', '> outer\n>\n> > inner');
round('zero start', '0. first\n1. next');
round('linked x is not a task', '- [x](url)', undefined, d => assert.equal(d.firstChild.type.name, 'bulletList'));
round('literal escapes', '\\*x\\* and \\$y\\$');
round('literal heading', '\\# heading');
round('literal HTML', '&lt;kbd&gt;A&lt;/kbd&gt;', '\\<kbd>A\\</kbd>\n');
round('simple legacy font', '<font color="#1976D2">x</font>', span + 'x</span>\n');
for (const raw of [
  '<details open><summary>A</summary>\n\n<details>B</details>\n</details>',
  '<center>title</center>', '<!-- "note" & more -->',
  '<table><tr><td colspan="2" rowspan="3">cell</td></tr></table>',
  '<font color="red" size="5">large</font>', 'before <!-- note --> after'
]) round('raw ' + raw.slice(0, 24), raw, undefined, d => assert.equal(d.firstChild.attrs.raw, raw));
round('footnote', 'a[^1]\n\n[^1]: note');
round('footnote continuation', 'a[^id]\n\n[^id]: note\n    line 2');
round('reference links', '[doc][r]\n\n[r]: ./a.md "title"\n\n[unused]: ./z.md');
round('frontmatter dots', '---\ntitle: x\n...\nbody');
round('frontmatter dashes', '---\ntitle: x\n---\nbody');
{
  // Leading horizontal rule --- MUST NOT be swallowed as YAML frontmatter!
  const hrDoc = '---\n\n# Heading\n\n---\nBody';
  const parsedHr = parse(hrDoc);
  assert.equal(parsedHr.frontmatter, null);
  assert.equal(parsedHr.doc.firstChild.type.name, 'horizontalRule');
  // Self-closing <div /> must not swallow following paragraphs
  const selfClosing = parse('<div />\n\n# AfterDiv\n\nHello');
  let sawAfterHeading = false;
  selfClosing.doc.descendants((n) => {
    if (n.type.name === 'heading' && n.textContent.includes('AfterDiv')) sawAfterHeading = true;
  });
  assert.equal(sawAfterHeading, true);
  // Table cell containing codeBlock or blockMath serializes without dropping content
  const cellDoc = schema.node('doc', null, [
    schema.node('table', null, [
      schema.node('tableRow', null, [
        schema.node('tableHeader', null, [schema.node('paragraph', null, schema.text('Col'))])
      ]),
      schema.node('tableRow', null, [
        schema.node('tableCell', null, [
          schema.node('codeBlock', { language: 'js' }, schema.text('x = 1'))
        ])
      ])
    ])
  ]);
  const cellMd = docToMarkdown(cellDoc);
  assert.match(cellMd, /x = 1/);
  // RawHtmlBlock allowlist URI & CSS sanitizer regression checks
  assert.equal(isSafeUri('java\tscript:alert(1)'), false);
  assert.equal(isSafeUri('java\nscript:alert(1)'), false);
  assert.equal(isSafeUri('vbscript:msgbox(1)'), false);
  assert.equal(isSafeUri('data:text/html,<script>alert(1)</script>', true), false);
  assert.equal(isSafeUri('//attacker.com/share/x.png', true), false);
  assert.equal(isSafeUri('\\\\attacker.com\\share\\x.png', true), false);
  assert.equal(isSafeUri('/\\attacker.com/share/x.png', true), false);
  assert.equal(isSafeUri('\\/attacker.com\\share\\x.png', true), false);
  assert.equal(isSafeUri('data:image/png;base64,YWJj', true), true);
  // TyporaImage display-src network/authority & untitled-doc isolation checks
  assert.equal(resolveImageDisplaySrc('file://attacker.com/share/x.png'), '');
  assert.equal(resolveImageDisplaySrc('/\\attacker.com/share/x.png'), '');
  assert.equal(resolveImageDisplaySrc('\\/attacker.com\\share\\x.png'), '');
  assert.equal(resolveImageDisplaySrc('relative/img.png'), ''); // untitled doc (currentDocDir === '') must not leak raw relative path
  assert.match(resolveImageDisplaySrc('file:///C:/Users/demo/a.png'), /^marky-local:\/\/file\?path=/);
  assert.match(resolveImageDisplaySrc('C:\\Users\\demo\\a.png'), /^marky-local:\/\/file\?path=/);
  assert.equal(resolveImageDisplaySrc('https://example.com/a.png'), 'https://example.com/a.png');
  assert.equal(isSafeUri('https://example.com/a.png'), true);
  assert.equal(isSafeUri('C:/Users/demo/img.png'), true);
  assert.equal(sanitizeInlineStyle('position:fixed;inset:0;z-index:9999;color:red;background-color:url(http://evil)'), 'color: red');
  assert.equal(sanitizeInlineStyle('zoom: 50%; text-align: center'), 'zoom: 50%; text-align: center');
  pass('frontmatter HR guard, self-closing HTML guard, table-cell fallback & RawHtmlBlock allowlist sanitizer');
}
assert.equal(docToMarkdown(parse('body').doc, '---\na: b\n---'), '---\na: b\n---\nbody\n');
pass('frontmatter at EOF then append');
round('CRLF', '---\r\ntitle: x\r\n...\r\none\r\n\r\ntwo', '---\r\ntitle: x\r\n...\r\none\r\n\r\ntwo\r\n');
round('math spaces and escaped dollars', '$ \\frac{a}{b} + \\$ $');
round('code blank lines', fence + 'js\n\ncode\n\n\n' + fence);
round('empty fence', fence + '\n' + fence);
round('Mermaid trailing blanks', fence + 'mermaid\ngraph LR  \n\n' + fence);
for (const code of [ticks.repeat(200000), ('x' + ticks).repeat(200000)]) {
  const doc = schema.node('doc', null, schema.node('codeBlock', null, schema.text(code)));
  const serialized = docToMarkdown(doc);
  assert.equal(serialized.split('\n')[0].length, code[0] === 'x' ? 3 : 200001);
  assert.equal(parse(serialized).doc.firstChild.textContent === code, true);
}
pass('200k contiguous and 200k separate backtick runs');
round('preserve empty paragraph', 'a\n\n\n\nb');
round('preserve repeated spaces', 'one  two');
round('loose list', '- a\n\n- b');
round('mixed bullets and tasks', '- plain\n- [x] done\n- normal');
round('loose tasks', '- [x] done\n\n- [ ] next');
round('image with spaces stays readable', '![x](<my pic.png>)');
round('YAML trailing gap', '---\ntitle: example\n---\n\nbody');
round('escaped bracket', '\\[text]');
round('intraword underscore', 'file_name.ext');
round('literal dollar and unmatched math', 'a $ x$ then $y $', 'a \\$ x\\$ then \\$y \\$\n');
round('literal span in code fence', fence + 'html\n' + span + 'raw</span>\n' + fence);
round('literal span in inline code', ticks + span + 'raw</span>' + ticks);
round('block math with backslashes', '$$\n\\frac{a}{b}\n$$');
round('aligned GFM table', '| A | B |\n| :---: | ---: |\n| X | Y |');
round('escaped pipe in table code', '| A |\n| --- |\n| ' + ticks + 'x\\|y' + ticks + ' |');
assert.match(markdownToHtml('a\nb').html, /data-soft-break="true"/);
assert.match(markdownToHtml(fence + 'js title="abc"\nx\n' + fence).html, /data-info="js title=&quot;abc&quot;"/);
pass('soft-break and fence info import attributes');
delete globalThis.window;

// Verify Typora-style collapsible outline tree (H1 expanded, H2+ auto-folded so H3/H4 are collapsed by default)
{
  const sampleHeadings = [
    { level: 1, text: 'forward', pos: 0 },
    { level: 2, text: '一、vibecoding', pos: 10 },
    { level: 2, text: '七、skills', pos: 20 },
    { level: 3, text: '3.How can we install skills?', pos: 30 },
    { level: 4, text: '(1) 把skills装在哪?', pos: 40 },
    { level: 4, text: '(2) 如何安装skills', pos: 50 },
    { level: 2, text: '八、agent使用说明', pos: 60 },
    { level: 3, text: '1./斜杠命令', pos: 70 }
  ];
  const tree = buildOutlineTree(sampleHeadings);
  const st = createOutlineCollapseState();
  assert.equal(tree.roots.length, 1);
  assert.equal(tree.roots[0].children.length, 3);
  // H1 expanded by default, H2 with children collapsed by default, H3 with children collapsed by default
  assert.equal(st.isCollapsed(tree.nodes[0]), false);
  assert.equal(st.isCollapsed(tree.nodes[1]), false); // leaf H2
  assert.equal(st.isCollapsed(tree.nodes[2]), true);  // H2 '七、skills' folds H3/H4 by default
  assert.equal(st.isCollapsed(tree.nodes[3]), true);  // H3 folds H4 by default
  // When active heading is hidden H4 (idx 4), visible active indicator rolls up to collapsed H2 (idx 2)
  assert.equal(st.findVisibleActiveIdx(tree.nodes, 4), 2);
  // Manually expanding H2 reveals H3 while keeping H3's H4 children folded
  assert.equal(st.toggle(tree.nodes[2]), false);
  assert.equal(st.isCollapsed(tree.nodes[3]), true);
  assert.equal(st.findVisibleActiveIdx(tree.nodes, 4), 3);
  // Locate active reveals full ancestor path
  assert.equal(st.revealNode(tree.nodes[4]), true);
  assert.equal(st.findVisibleActiveIdx(tree.nodes, 4), 4);
  // Expand all / collapse all / reset default
  st.collapseAll(tree.nodes);
  assert.equal(st.isCollapsed(tree.nodes[0]), true);
  st.expandAll(tree.nodes);
  assert.equal(st.isCollapsed(tree.nodes[2]), false);
  assert.equal(st.isCollapsed(tree.nodes[3]), false);
  st.resetDefault();
  assert.equal(st.isCollapsed(tree.nodes[0]), false);
  assert.equal(st.isCollapsed(tree.nodes[2]), true);
  assert.equal(st.isCollapsed(tree.nodes[3]), true);
  pass('collapsible outline tree default H3/H4 folding, expand/collapse and locate-active');
}

// Run the actual main process handlers with a fake Electron host. Only fixture
// documents below the freshly created OS temp directory ever reach real fs.
async function verifyIPC() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'marky-audit-'));
  const dir = path.join(root, 'docs');
  const userData = path.join(root, 'Marky');
  const legacyUserData = path.join(root, 'Markora');
  const a = path.join(dir, 'a.md'), b = path.join(dir, 'b.md');
  const handlers = new Map(), listeners = new Map(), protocols = new Map(), wins = [];
  const electronDir = fileURLToPath(new URL('../electron/', import.meta.url));
  const electronRequire = createRequire(path.join(electronDir, 'main.cjs'));
  let selected, failRename = false, confirmation, lastMenu, jumpList, removedItems = [], lastClipboardImage = null, lastRevealed = null;
  let afterFlush;
  const fakeFs = {
    ...fs,
    fsyncSync(fd) {
      fs.fsyncSync(fd);
      const hook = afterFlush;
      afterFlush = null;
      hook?.();
    },
    renameSync(from, to) {
      if (failRename && to === a) throw new Error('simulated disk failure');
      fs.renameSync(from, to);
    }
  };
  class Window extends EventEmitter {
    static getFocusedWindow() { return null; }
    static fromWebContents(contents) { return wins.find(w => w.webContents === contents); }
    constructor(options) {
      super();
      this.id = wins.push(this);
      this.options = options;
      this.messages = [];
      this.webContents = Object.assign(new EventEmitter(), {
        send: (...args) => this.messages.push(args),
        setWindowOpenHandler: fn => { this.openHandler = fn; }
      });
    }
    loadFile(file) {
      this.webContents.mainFrame = { url: pathToFileURL(file).href };
      this.event = { sender: this.webContents, senderFrame: this.webContents.mainFrame };
    }
    isDestroyed() { return !!this.destroyed; }
    isMinimized() { return false; }
    focus() { this.focused = true; }
    close() { this.destroyed = true; this.emit('closed'); }
    call(channel, ...args) { return handlers.get(channel)(this.event, ...args); }
    send(channel, arg) { listeners.get(channel)(this.event, arg); }
  }
  const electron = {
    app: Object.assign(new EventEmitter(), {
      isPackaged: true,
      getPath: (name) => name === 'appData' ? root : userData,
      setAppUserModelId() {},
      requestSingleInstanceLock: () => true,
      whenReady: async () => {}, addRecentDocument() {},
      getJumpListSettings: () => ({ removedItems }), setJumpList(list) { jumpList = list; return 'ok'; }
    }),
    BrowserWindow: Window,
    Menu: { setApplicationMenu: m => { lastMenu = m; }, buildFromTemplate: m => m },
    ipcMain: { handle: (key, fn) => handlers.set(key, fn), on: (key, fn) => listeners.set(key, fn) },
    protocol: { registerSchemesAsPrivileged() {}, handle: (key, fn) => protocols.set(key, fn) },
    net: { fetch: async url => new Response(fs.readFileSync(fileURLToPath(url))) },
    dialog: {
      showSaveDialog: async () => ({ filePath: selected, canceled: !selected }),
      showOpenDialog: async () => ({ filePaths: [selected], canceled: !selected }),
      showMessageBox: async (_win, options) => { confirmation = options; return { response: 0 }; },
      showMessageBoxSync: (_win, options) => { confirmation = options; return 0; }
    },
    session: {
      defaultSession: {
        setPermissionRequestHandler(fn) { this._req = fn; },
        setPermissionCheckHandler(fn) { this._chk = fn; }
      }
    },
    shell: { trashItem: async file => fs.unlinkSync(file), openExternal: async () => {}, showItemInFolder: file => { lastRevealed = file; } },
    clipboard: { writeImage: img => { lastClipboardImage = img; } },
    nativeImage: {
      createFromPath: file => ({ isEmpty: () => !fs.existsSync(file), sourcePath: file }),
      createFromDataURL: url => ({ isEmpty: () => !url.startsWith('data:image/'), sourceUrl: url })
    }
  };
  try {
    fs.mkdirSync(dir);
    fs.writeFileSync(a, '\uFEFFa\r\nb\r\n');
    fs.writeFileSync(b, 'b\n');
    // Seed a legacy Markora profile to verify non-destructive migration to Marky
    fs.mkdirSync(path.join(legacyUserData, 'temp-assets'), { recursive: true });
    fs.writeFileSync(path.join(legacyUserData, 'temp-assets', 'legacy.png'), 'pngdata');
    fs.writeFileSync(path.join(legacyUserData, 'preferences.json'), JSON.stringify({
      theme: 'night',
      fontSize: 18,
      recentFiles: [b]
    }));
    vm.runInNewContext(fs.readFileSync(path.join(electronDir, 'main.cjs'), 'utf8'), {
      require: id => id === 'electron' ? electron : id === 'node:fs' ? fakeFs : electronRequire(id),
      process: { argv: ['Marky.exe', a], cwd: () => dir, env: {}, pid: process.pid,
        platform: 'win32', execPath: 'Marky.exe' },
      __dirname: electronDir, console, URL, Headers, Response, Buffer, TextDecoder, setTimeout, clearTimeout
    });
    await new Promise(resolve => setImmediate(resolve));
    const w = wins[0];
    assert.equal(fs.existsSync(path.join(userData, '.migrated-from-markora.json')), true);
    assert.equal(fs.existsSync(path.join(userData, 'temp-assets', 'legacy.png')), true);
    assert.equal(fs.existsSync(path.join(legacyUserData, 'preferences.json')), true); // legacy preserved
    pass('legacy Markora profile migration preserves recentFiles, assets and rollback copy');
    // Verify migration P1 fixes: asset filename collision remaps draft reference, and corrupt prefs refuse completion marker
    {
      const { migrateLegacyProfile, MARKER_FILE } = electronRequire('./migration.cjs');
      const migRoot = path.join(root, 'mig-edge');
      const src = path.join(migRoot, 'Markora');
      const dst = path.join(migRoot, 'Marky');
      fs.mkdirSync(path.join(src, 'temp-assets'), { recursive: true });
      fs.mkdirSync(path.join(src, 'draftsRecover'), { recursive: true });
      fs.mkdirSync(path.join(dst, 'temp-assets'), { recursive: true });
      const oldImg = path.join(src, 'temp-assets', 'pic.png');
      fs.writeFileSync(oldImg, 'old-bytes');
      fs.writeFileSync(path.join(dst, 'temp-assets', 'pic.png'), 'new-bytes');
      fs.writeFileSync(path.join(src, 'draftsRecover', 'd1.json'), JSON.stringify({
        docKey: 'k1', filePath: null, content: `![img](${oldImg})`, savedAt: 1
      }));
      // 1) Corrupt prefs must prevent completion marker
      fs.writeFileSync(path.join(src, 'preferences.json'), '{corrupt json');
      const rBad = migrateLegacyProfile({
        legacyDir: src, targetDir: dst, defaultPrefs: {}, validPrefs: p => p,
        localPath: p => typeof p === 'string' && path.isAbsolute(p),
        atomicWrite: (t, d) => fs.writeFileSync(t, d)
      });
      assert.equal(rBad.hadError, true);
      assert.equal(fs.existsSync(path.join(dst, MARKER_FILE)), false);
      // 2) Draft image path remapped to collided .from-markora- filename!
      const migratedDraft = JSON.parse(fs.readFileSync(path.join(dst, 'draftsRecover', 'd1.json'), 'utf8'));
      assert.match(migratedDraft.content, /pic\.from-markora-[a-f0-9]{8}\.png/);
      pass('migration collision remaps draft image paths and corrupt prefs refuse completion marker');
    }
    assert.equal(w.options.webPreferences.sandbox, true);
    assert.equal(w.openHandler().action, 'deny');
    assert.throws(() => handlers.get('prefs:get')({ ...w.event, senderFrame: {} }));
    let api;
    const bridge = Object.assign(new EventEmitter(), {
      send: (key, value) => w.send(key, value),
      invoke: (key, value) => w.call(key, value)
    });
    vm.runInNewContext(fs.readFileSync(path.join(electronDir, 'preload.cjs'), 'utf8'), {
      require: id => {
        assert.equal(id, 'electron');
        return {
          ipcRenderer: bridge, contextBridge: { exposeInMainWorld(name, value) {
            assert.equal(name, 'marky'); api = value;
          } }, webUtils: { getPathForFile(file) { return file.fixturePath; } }
        };
      }
    });
    for (const key of ['getPathForFile', 'saveDraft', 'clearDraft', 'listDrafts', 'readDraft', 'deleteDraft',
      'getImageDataUrl', 'openRelativeFile', 'listQuickOpen', 'onFileRenamed', 'onFileDeleted']) {
      assert.equal(typeof api[key], 'function', `preload.${key}`);
    }
    for (const [method, channel] of [['onFileDeleted', 'file:deleted'], ['onFileRenamed', 'file:renamed']]) {
      let delivered = 0;
      const off = api[method](val => { assert.equal(val, a); delivered++; });
      bridge.emit(channel, {}, a);
      off();
      bridge.emit(channel, {}, a);
      assert.equal(delivered, 1);
    }
    assert.equal(api.getPathForFile({ fixturePath: a }), a);
    pass('preload contract and listener cleanup');
    const init = await api.getInitialState();
    assert.equal(init.eol, '\r\n');
    assert.equal(init.fileHash, electronRequire('node:crypto').createHash('sha256').update(fs.readFileSync(a)).digest('hex'));
    assert.equal(init.prefs.theme, 'night');
    assert.equal(init.prefs.fontSize, 18);
    assert.ok(init.prefs.recentFiles.includes(b));
    assert.equal(init.readError, null);
    pass('owned main frame, sandbox, file hash and EOL');
    const flatten = items => items.flatMap(m => m.submenu ? flatten(m.submenu) : [m]);
    const menu = flatten(lastMenu);
    for (const accelerator of ['CmdOrCtrl+P', 'CmdOrCtrl+Shift+P', 'CmdOrCtrl+Shift+T',
      'CmdOrCtrl+Shift+V', 'F3', 'Shift+F3', 'F11', 'CmdOrCtrl+Alt+1']) {
      assert.equal(menu.filter(item => item.accelerator === accelerator).length, 1, accelerator);
    }
    const prefs = await w.call('prefs:save', { recentFiles: [b], fontSize: 92, sidebarWidth: -1, autoSave: 'bad' });
    assert.equal(prefs.fontSize, 28);
    assert.equal(prefs.sidebarWidth, 180);
    assert.equal(prefs.autoSave, true);
    assert.equal(prefs.recentFiles[0], a);
    assert.equal(await w.call('shell:openExternal', 'file:///test'), false);
    assert.equal(await w.call('shell:openExternal', 'https://example.com/\x7fbad'), false);
    assert.equal(await w.call('shell:openExternal', 'https://example.com/' + 'a'.repeat(9000)), false);
    assert.equal(await w.call('shell:openExternal', 'https://example.com/'), true);
    // Verify defaultSession denies all permission requests/checks
    assert.equal(electron.session.defaultSession._chk(), false);
    let permAllowed = true;
    electron.session.defaultSession._req(null, 'media', (ok) => { permAllowed = ok; });
    assert.equal(permAllowed, false);
    pass('accelerators, preference allowlist, URL schemes and session permission deny-all');

    const save = extra => w.call('file:save', { filePath: a, content: 'new\n', expectedHash: init.fileHash, ...extra });
    assert.equal((await save({ filePath: b })).saved, false);
    failRename = true;
    assert.equal((await save()).saved, false);
    failRename = false;
    assert.equal(fs.readFileSync(a, 'utf8'), init.content);
    assert.equal(fs.readdirSync(dir).some(f => f.includes('.marky.tmp.')), false);
    w.send('window:setDirty', true);
    const saved = await save();
    assert.equal(saved.saved, true);
    assert.equal(fs.readFileSync(a, 'utf8'), '\uFEFFnew\r\n');
    await new Promise(resolve => setTimeout(resolve, 450));
    assert.equal(w.messages.some(([key]) => key === 'file:externalChanged'), false);
    pass('atomic replacement, cleanup, BOM/CRLF and self-write suppression');
    let prevented = false;
    w.emit('close', { preventDefault() { prevented = true; } });
    assert.ok(prevented);
    w.send('window:confirmCloseReady', true);
    assert.equal(w.isDestroyed(), false);
    w.send('window:setDirty', false);
    pass('stale close acknowledgement cannot discard dirty edits');

    afterFlush = () => fs.writeFileSync(a, 'edited during flush');
    const lateConflict = await save({ expectedHash: saved.fileHash });
    assert.equal(lateConflict.conflict, true);
    assert.equal(fs.readFileSync(a, 'utf8'), 'edited during flush');
    assert.equal(fs.readdirSync(dir).some(f => f.includes('.marky.tmp.')), false);
    pass('external edit during temporary write survives commit attempt');

    const replacement = path.join(dir, 'external.tmp');
    fs.writeFileSync(replacement, 'external');
    fs.renameSync(replacement, a);
    for (let i = 0; i < 30 && !w.messages.some(([key]) => key === 'file:externalChanged'); i++)
      await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(w.messages.some(([key, file]) => key === 'file:externalChanged' && file === a));
    const conflict = await save({ expectedHash: saved.fileHash });
    assert.equal(conflict.conflict, true);
    assert.equal(fs.readFileSync(a, 'utf8'), 'external');
    assert.equal((await save({ forceOverwrite: true })).saved, true);
    pass('external atomic replacement, conflict refusal and explicit overwrite');

    const key = '../fixture:key';
    assert.ok((await w.call('draft:save', { docKey: key, filePath: a, content: 'recover' })).ok);
    const drafts = path.join(userData, 'draftsRecover');
    assert.match(fs.readdirSync(drafts)[0], /^[a-f0-9]{64}\.json$/);
    // Live open-window draft MUST NOT be listed as a crash draft to other windows!
    assert.equal((await api.listDrafts()).length, 0);
    await w.call('draft:clear', key);
    assert.equal(fs.readdirSync(drafts).length, 0);
    // Orphan crash draft from a prior crashed session MUST be listed, readable, and deletable
    const orphanFile = electronRequire('node:crypto').createHash('sha256').update('crashed-win-1').digest('hex') + '.json';
    fs.writeFileSync(path.join(drafts, orphanFile), JSON.stringify({
      docKey: 'crashed-win-1', filePath: a, content: 'recover-orphan', savedAt: Date.now()
    }));
    const listedDrafts = await api.listDrafts();
    assert.equal(listedDrafts.length, 1);
    assert.equal(listedDrafts[0].docKey, 'crashed-win-1');
    const readDraftRes = await api.readDraft(listedDrafts[0].fileName);
    assert.equal(readDraftRes.ok, true);
    assert.equal(readDraftRes.content, 'recover-orphan');
    assert.equal((await api.deleteDraft(listedDrafts[0].fileName)).ok, true);
    assert.equal(fs.readdirSync(drafts).length, 0);
    // Oversized draft (>50MB) must be rejected
    assert.equal((await w.call('draft:save', { docKey: 'big', filePath: a, content: 'x'.repeat(51 * 1024 * 1024) })).ok, false);
    pass('draft key containment, live-draft exclusion, orphan recovery API, size guard and removal');

    for (const fileName of ['../a', 'sub\\b', 'CON.md', 'LPT1.txt', 'bad..name', 'a:b', 'bad\0name']) {
      assert.equal((await w.call('file:createInFolder', { folderPath: dir, fileName })).created, false);
      assert.equal((await w.call('file:rename', { oldPath: a, newName: fileName })).renamed, false);
    }
    const outside = path.join(root, 'outside.md');
    fs.writeFileSync(outside, 'outside');
    assert.equal((await w.call('file:read', outside)).ok, false);
    assert.equal((await w.call('file:delete', outside)).deleted, false);
    assert.equal((await w.call('file:createInFolder', { folderPath: root, fileName: 'test' })).created, false);
    assert.equal((await w.call('file:createInFolder', { folderPath: dir, fileName: 'test' })).created, true);
    // Preserves .txt extension (does not become note.txt.md) and rejects >255 char finalName after .md append
    const createdTxt = await w.call('file:createInFolder', { folderPath: dir, fileName: 'note.txt' });
    assert.equal(createdTxt.created, true);
    assert.equal(path.basename(createdTxt.filePath), 'note.txt');
    assert.equal((await w.call('file:createInFolder', { folderPath: dir, fileName: 'x'.repeat(253) })).created, false);
    // Async folder tree skips node_modules and sorts naturally
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'ignored.md'), 'skip');
    fs.writeFileSync(path.join(dir, 'Java10.md'), '10');
    fs.writeFileSync(path.join(dir, 'Java2.md'), '2');
    const tree = await w.call('folder:listTree', dir);
    assert.equal(tree.some(n => n.name === 'node_modules'), false);
    const j2Idx = tree.findIndex(n => n.name === 'Java2.md');
    const j10Idx = tree.findIndex(n => n.name === 'Java10.md');
    assert.ok(j2Idx >= 0 && j10Idx > j2Idx, 'natural sort puts Java2 before Java10');
    pass('filename validation, .txt preservation, async folder tree ignore & natural sort');

    const payload = { docPath: outside, base64Data: 'YWJj', ext: 'png' };
    const image = await w.call('image:saveBuffer', payload);
    assert.equal(path.dirname(image.absPath), path.join(dir, 'a.assets'));
    assert.notEqual((await w.call('image:saveBuffer', payload)).absPath, image.absPath);
    assert.equal((await w.call('image:saveBuffer', { ...payload, ext: 'txt' })).ok, false);
    const asData = rawSrc => w.call('image:getDataUrl', { rawSrc, docPath: outside });
    assert.equal((await asData(image.markdownSrc)).dataUrl, 'data:image/png;base64,YWJj');
    const request = file => protocols.get('marky-local')({
      url: 'marky-local://file?path=' + encodeURIComponent(file), method: 'GET'
    });
    assert.equal((await request(image.absPath)).status, 200);
    assert.equal((await request(a)).status, 404);
    assert.equal((await asData(a)).ok, false);
    // Local drive images outside the .md folder (e.g. Typora's typora-user-images) must load and export
    const externalImage = path.join(root, 'external.png');
    fs.writeFileSync(externalImage, 'test');
    assert.equal((await request(externalImage)).status, 200);
    assert.equal((await asData(externalImage)).dataUrl, 'data:image/png;base64,dGVzdA==');
    // UNC network paths and ungranted external copyFile remain blocked
    assert.equal((await request('\\\\attacker.invalid\\share\\leak.png')).status, 404);
    assert.equal((await asData('\\\\attacker.invalid\\share\\leak.png')).ok, false);
    assert.equal((await w.call('image:copyFile', { sourcePath: externalImage })).ok, false);
    // Verify image:copyToClipboard & image:revealInExplorer work for local/fallback images and reject non-images/UNC
    assert.equal((await w.call('image:copyToClipboard', { rawSrc: externalImage })).ok, true);
    assert.equal(lastClipboardImage.sourcePath, fs.realpathSync(externalImage));
    assert.equal((await w.call('image:copyToClipboard', { rawSrc: 'https://example.com/a.png', fallbackDataUrl: 'data:image/png;base64,YWJj' })).ok, true);
    assert.equal(lastClipboardImage.sourceUrl, 'data:image/png;base64,YWJj');
    assert.equal((await w.call('image:copyToClipboard', { rawSrc: a })).ok, false);
    assert.equal((await w.call('image:copyToClipboard', { rawSrc: '\\\\attacker.invalid\\share\\leak.png' })).ok, false);
    assert.equal(await w.call('image:revealInExplorer', { rawSrc: externalImage }), true);
    assert.equal(lastRevealed, fs.realpathSync(externalImage));
    assert.equal(await w.call('image:revealInExplorer', { rawSrc: a }), false);
    fs.truncateSync(image.absPath, 15 * 1024 * 1024 + 1);
    assert.equal((await asData(image.absPath)).ok, false);
    fs.truncateSync(image.absPath, 25 * 1024 * 1024 + 1);
    assert.equal((await request(image.absPath)).status, 404);
    pass('asset isolation, collision resistance, protocol size guard and data URL limits');

    removedItems = [{ description: a }];
    assert.equal((await w.call('file:openRelative', { docPath: outside, href: 'b.md' })).ok, true);
    const other = wins[1];
    assert.equal((await other.call('window:getInitialState')).content, 'b\n');
    assert.ok(!jumpList.flatMap(group => group.items).some(item => item.description === a));
    assert.equal((await w.call('file:read', b)).focusedExistingWindow, true);
    assert.ok(other.focused);
    selected = b;
    assert.equal((await w.call('file:saveAs', { content: 'wrong', currentFilePath: a })).saved, false);
    assert.equal(fs.readFileSync(b, 'utf8'), 'b\n');
    const quick = await w.call('folder:quickOpen', dir);
    assert.equal(quick.filter(item => item.path === a).length, 1);
    assert.equal(quick.filter(item => item.path === b).length, 1);
    pass('relative links, duplicate windows, quick-open deduplication and removed JumpList items');

    const renamed = await w.call('file:rename', { oldPath: b, newName: 'renamed.md' });
    assert.equal(renamed.renamed, true);
    assert.equal((await other.call('window:getInitialState')).filePath, renamed.filePath);
    assert.ok(w.messages.some(([key, data]) => key === 'file:renamed' && data.oldPath === b));
    assert.equal((await w.call('file:delete', renamed.filePath)).deleted, true);
    assert.equal(confirmation.detail, renamed.filePath);
    assert.equal((await other.call('window:getInitialState')).filePath, null);
    assert.ok(other.messages.some(([key, data]) => key === 'file:deleted' && data === renamed.filePath));
    pass('rename/delete update all windows and confirmation shows full path');

    selected = path.join(dir, 'new.md');
    // P0 regression: rejected/deferred file switch cannot bind main process, and null/non-null save mismatch is refused
    assert.equal((await other.call('file:save', { filePath: a, content: 'wrong' })).saved, false);
    const b2 = path.join(dir, 'b2.md');
    fs.writeFileSync(b2, 'b2\n');
    const deferred = await other.call('file:read', b2, { deferBind: true });
    assert.equal(deferred.ok, true);
    assert.ok(deferred.bindToken);
    // Simulate renderer discarding stale deferred switch while remaining untitled, then pressing Save -> must NOT overwrite b2!
    assert.equal((await other.call('window:getInitialState')).filePath, null);
    // Also verify bound window refuses null filePath save (defense in depth)
    assert.equal((await w.call('file:save', { filePath: null, content: 'wrong-overwrite' })).saved, false);
    assert.equal((await other.call('file:save', { filePath: null, content: 'new' })).saved, true);
    assert.equal(fs.readFileSync(b2, 'utf8'), 'b2\n');
    // Verify committed deferred switch binds and saves cleanly!
    const deferred2 = await other.call('file:read', b2, { deferBind: true });
    assert.equal((await other.call('file:commitBind', deferred2.bindToken)).ok, true);
    const savedB2 = await other.call('file:save', { filePath: b2, content: 'b2-updated\n', expectedHash: deferred2.fileHash });
    assert.equal(savedB2.saved, true);
    assert.equal(fs.readFileSync(b2, 'utf8'), 'b2-updated\n');
    // Re-bind back to selected (`new.md`) for the subsequent reopen-closed test
    const rebindNew = await other.call('file:read', selected);
    assert.equal(rebindNew.ok, true);
    pass('deferred file switch, commitBind save and null-binding mismatch protection');
    other.close();
    menu.find(item => item.accelerator === 'CmdOrCtrl+Shift+T').click();
    assert.equal((await wins.at(-1).call('window:getInitialState')).filePath, selected);
    const invalid = path.join(dir, 'invalid.md');
    fs.writeFileSync(invalid, Buffer.from([255, 255]));
    await w.call('window:openFile', invalid);
    const bad = await wins.at(-1).call('window:getInitialState');
    assert.ok(bad.readError);
    assert.equal(bad.content, null);
    assert.equal((await w.call('file:read', invalid)).ok, false);
    selected = path.join(dir, 'recovered.md');
    assert.ok((await wins.at(-1).call('file:save', { filePath: null, content: 'safe' })).saved);
    assert.deepEqual(fs.readFileSync(invalid), Buffer.from([255, 255]));
    selected = path.join(dir, 'saved-as.md');
    const as = await w.call('file:saveAs', { currentFilePath: a, content: 'saved\n' });
    assert.equal(as.saved, true);
    assert.equal(as.filePath, selected);
    assert.equal(as.fileHash, (await w.call('file:read', selected)).fileHash);
    pass('untitled save, reopen closed and invalid UTF-8 read failure');
    const deep = path.join(dir, '1', '2', '3', '4', '5', '6');
    fs.mkdirSync(path.join(deep, '7'), { recursive: true });
    fs.writeFileSync(path.join(deep, 'six.md'), 'six');
    fs.writeFileSync(path.join(deep, '7', 'seven.md'), 'seven');
    const candidates = await api.listQuickOpen(dir);
    assert.ok(candidates.some(item => item.name === 'six.md'));
    assert.ok(!candidates.some(item => item.name === 'seven.md'));
    pass('quick-open depth limit and successful Save As');
  } finally {
    for (const win of wins) if (!win.isDestroyed()) win.close();
    if (path.dirname(path.resolve(root)) !== path.resolve(os.tmpdir()) ||
        !path.basename(root).startsWith('marky-audit-')) throw new Error('Unexpected fixture root');
    fs.rmSync(root, { recursive: true, force: true });
  }
}
await verifyIPC();
console.log('PASS: ' + passed + ' audit checks');
