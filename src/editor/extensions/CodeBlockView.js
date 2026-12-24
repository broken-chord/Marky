import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { common, createLowlight } from 'lowlight';
import {
  formatBranchTreeText,
  unformatBranchTreeText,
  treeIndentSelection,
  treeHandleEnter,
  treeHandleBackspace
} from '../branchTree.js';
import verilog from 'highlight.js/lib/languages/verilog';
import vhdl from 'highlight.js/lib/languages/vhdl';
import matlab from 'highlight.js/lib/languages/matlab';
import latex from 'highlight.js/lib/languages/latex';
import powershell from 'highlight.js/lib/languages/powershell';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import x86asm from 'highlight.js/lib/languages/x86asm';
import armasm from 'highlight.js/lib/languages/armasm';

export const lowlight = createLowlight(common);
lowlight.register({ verilog, vhdl, matlab, latex, powershell, dockerfile, x86asm, armasm });
lowlight.registerAlias({
  verilog: ['v', 'sv', 'systemverilog'],
  vhdl: ['vhd'],
  c: ['h'],
  cpp: ['c++', 'cc', 'cxx', 'hpp'],
  javascript: ['js', 'jsx'],
  typescript: ['ts', 'tsx'],
  python: ['py'],
  bash: ['sh', 'shell', 'zsh'],
  powershell: ['ps1', 'pwsh'],
  latex: ['tex'],
  x86asm: ['asm', 'assembly']
});

const COMMON_LANGS = [
  'c', 'cpp', 'java', 'python', 'vhdl', 'verilog', 'javascript', 'typescript',
  'html', 'css', 'json', 'sql', 'bash', 'powershell', 'matlab', 'latex',
  'go', 'rust', 'csharp', 'yaml', 'xml', 'markdown', 'x86asm', 'mermaid', 'tree'
];

const COPY_SVG = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M0 6.75C0 5.784.784 5 1.75 5h1.5a.75.75 0 0 1 0 1.5h-1.5a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-1.5a.75.75 0 0 1 1.5 0v1.5A1.75 1.75 0 0 1 9.25 16h-7.5A1.75 1.75 0 0 1 0 14.25Z"/><path fill="currentColor" d="M5 1.75C5 .784 5.784 0 6.75 0h7.5C15.216 0 16 .784 16 1.75v7.5A1.75 1.75 0 0 1 14.25 11h-7.5A1.75 1.75 0 0 1 5 9.25Zm1.75-.25a.25.25 0 0 0-.25.25v7.5c0 .138.112.25.25.25h7.5a.25.25 0 0 0 .25-.25v-7.5a.25.25 0 0 0-.25-.25Z"/></svg>`;
const CHECK_SVG = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M13.78 4.22a.75.75 0 0 1 0 1.06l-7.25 7.25a.75.75 0 0 1-1.06 0L2.22 9.28a.751.751 0 0 1 .018-1.042.751.751 0 0 1 1.042-.018L6 10.94l6.72-6.72a.75.75 0 0 1 1.06 0Z"/></svg>`;

function indentCodeSelection(editor, outdent = false) {
  const { state, view } = editor;
  const { $from, $to, from, to } = state.selection;
  if ($from.parent.type.name !== 'codeBlock' || $from.parent !== $to.parent) return false;

  const blockStart = $from.start();
  const fullText = $from.parent.textContent;
  const relFrom = from - blockStart;
  const relTo = to - blockStart;

  if (from === to && !outdent) {
    view.dispatch(state.tr.insertText('  ', from, to));
    return true;
  }

  // Indent or outdent all touched lines cleanly without replacing selected text!
  const lineStart = fullText.lastIndexOf('\n', Math.max(0, relFrom - 1)) + 1;
  const lineEndIdx = fullText.indexOf('\n', relTo);
  const lineEnd = lineEndIdx === -1 ? fullText.length : lineEndIdx;

  const slice = fullText.slice(lineStart, lineEnd);
  const lines = slice.split('\n');
  let newLines;
  if (outdent) {
    newLines = lines.map((l) => (l.startsWith('  ') ? l.slice(2) : l.startsWith('\t') || l.startsWith(' ') ? l.slice(1) : l));
  } else {
    newLines = lines.map((l) => `  ${l}`);
  }
  const replaced = newLines.join('\n');
  const tr = state.tr.insertText(replaced, blockStart + lineStart, blockStart + lineEnd);
  if (from !== to) {
    tr.setSelection(TextSelection.create(tr.doc, blockStart + lineStart, blockStart + lineStart + replaced.length));
  }
  view.dispatch(tr);
  return true;
}

const PLAIN_CODE_LANGS = new Set(['', 'text', 'plain', 'plaintext', 'txt', 'none', 'raw', 'tree']);
const highlightSpanCache = new WeakMap();
const incrementalLowlightKey = new PluginKey('typoraIncrementalLowlight');

function isTreeCodeBlock(state) {
  const { $from, $to } = state.selection;
  if ($from.parent.type.name !== 'codeBlock' || $from.parent !== $to.parent) return false;
  return String($from.parent.attrs?.language || '').trim().toLowerCase() === 'tree';
}

function applyCodeBlockTransform(editor, transformFn) {
  if (!editor) return false;
  const { state, view } = editor;
  const { $from, $to, from, to } = state.selection;
  if ($from.parent.type.name !== 'codeBlock' || $from.parent !== $to.parent) return false;

  const blockStart = $from.start();
  const blockEnd = $from.end();
  const fullText = $from.parent.textContent;
  const relFrom = from - blockStart;
  const relTo = to - blockStart;
  const next = transformFn(fullText, relFrom, relTo);
  if (!next) return false;

  const tr = state.tr;
  if (next.text !== fullText) {
    if (next.text.length > 0) {
      tr.replaceWith(blockStart, blockEnd, state.schema.text(next.text));
    } else {
      tr.delete(blockStart, blockEnd);
    }
  }
  const safeFrom = blockStart + Math.max(0, Math.min(next.from, next.text.length));
  const safeTo = blockStart + Math.max(0, Math.min(next.to, next.text.length));
  tr.setSelection(TextSelection.create(tr.doc, safeFrom, safeTo));
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function formatActiveCodeBlockAsTree(editor) {
  return applyCodeBlockTransform(editor, formatBranchTreeText);
}

export function unformatActiveCodeBlockTree(editor) {
  return applyCodeBlockTransform(editor, unformatBranchTreeText);
}

function collectHastSpans(nodes, inheritedClasses = [], out = [], offsetRef = { pos: 0 }) {
  for (const node of nodes || []) {
    if (node.type === 'text') {
      const len = node.value.length;
      if (len > 0 && inheritedClasses.length > 0) {
        out.push({ from: offsetRef.pos, to: offsetRef.pos + len, className: inheritedClasses.join(' ') });
      }
      offsetRef.pos += len;
    } else if (node.type === 'element') {
      const cls = Array.isArray(node.properties?.className) ? node.properties.className : [];
      collectHastSpans(node.children, cls.length ? [...inheritedClasses, ...cls] : inheritedClasses, out, offsetRef);
    }
  }
  return out;
}

function getCachedNodeHighlightSpans(node) {
  let cached = highlightSpanCache.get(node);
  if (cached) return cached;
  const lang = String(node.attrs?.language || '').trim().toLowerCase();
  const text = node.textContent || '';
  if (!text || PLAIN_CODE_LANGS.has(lang) || !lowlight.registered(lang) || text.length > 100000) {
    cached = [];
  } else {
    try {
      const tree = lowlight.highlight(lang, text);
      cached = collectHastSpans(tree.children);
    } catch {
      cached = [];
    }
  }
  highlightSpanCache.set(node, cached);
  return cached;
}

function buildCodeBlockDecorationsForNode(node, pos) {
  const spans = getCachedNodeHighlightSpans(node);
  const contentStart = pos + 1;
  const out = [];
  for (const sp of spans) {
    out.push(Decoration.inline(contentStart + sp.from, contentStart + sp.to, { class: sp.className }));
  }
  return out;
}

function buildIncrementalCodeDecorations(doc) {
  const decorations = [];
  doc.descendants((node, pos) => {
    if (node.type.name === 'codeBlock') {
      const spans = getCachedNodeHighlightSpans(node);
      const contentStart = pos + 1;
      for (const sp of spans) {
        decorations.push(Decoration.inline(contentStart + sp.from, contentStart + sp.to, { class: sp.className }));
      }
      return false;
    }
    if (node.isTextblock || node.isAtom) return false;
    return true;
  });
  return DecorationSet.create(doc, decorations);
}

// True O(1)-when-unrelated incremental DecorationSet update:
// Typing in a regular paragraph never walks or reallocates code-block highlight decorations,
// and converting/joining a codeBlock into a non-code textblock cleanly strips any mapped .hljs-* spans!
function updateIncrementalCodeDecorations(tr, oldSet, newDoc) {
  let mapped = oldSet.map(tr.mapping, newDoc);
  const dirtyBlocks = new Map();
  const clearNonCodeRanges = new Map(); // pos -> end
  const docSize = newDoc.content.size;

  const inspectEnclosingTextblock = (pos) => {
    const $p = newDoc.resolve(pos);
    for (let d = $p.depth; d > 0; d--) {
      const n = $p.node(d);
      if (n.type.name === 'codeBlock') {
        dirtyBlocks.set($p.before(d), n);
        return;
      }
      if (n.isTextblock) {
        const bPos = $p.before(d);
        clearNonCodeRanges.set(bPos, bPos + n.nodeSize);
        return;
      }
    }
  };

  const markRange = (from, to) => {
    const safeFrom = Math.max(0, Math.min(docSize, from));
    const safeTo = Math.max(safeFrom, Math.min(docSize, to));
    inspectEnclosingTextblock(safeFrom);
    if (safeTo !== safeFrom) inspectEnclosingTextblock(safeTo);
    newDoc.nodesBetween(safeFrom, safeTo, (node, pos) => {
      if (node.type.name === 'codeBlock') {
        dirtyBlocks.set(pos, node);
        return false;
      }
      if (node.isTextblock) {
        clearNonCodeRanges.set(pos, pos + node.nodeSize);
        return false;
      }
      if (node.isAtom) return false;
      return true;
    });
  };

  for (let i = 0; i < tr.mapping.maps.length; i++) {
    const stepMap = tr.mapping.maps[i];
    const mapAfter = tr.mapping.slice(i + 1);
    let sawMapRange = false;
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      sawMapRange = true;
      markRange(mapAfter.map(newStart, -1), mapAfter.map(newEnd, 1));
    });
    // AttrStep / SetNodeMarkup (e.g. changing codeBlock language) has an empty stepMap;
    // bias +1 so inserting a node at step.pos follows the shifted block start.
    if (!sawMapRange) {
      const step = tr.steps[i];
      if (step && typeof step.pos === 'number') {
        const mappedPos = Math.max(0, Math.min(docSize, mapAfter.map(step.pos, 1)));
        const nodeAt = newDoc.nodeAt(mappedPos);
        if (nodeAt) {
          if (nodeAt.type.name === 'codeBlock') {
            dirtyBlocks.set(mappedPos, nodeAt);
          } else if (nodeAt.isTextblock) {
            clearNonCodeRanges.set(mappedPos, mappedPos + nodeAt.nodeSize);
          }
        }
      }
    }
  }

  const toRemove = [];
  for (const [start, end] of clearNonCodeRanges.entries()) {
    const stale = mapped.find(start, end);
    if (stale.length) toRemove.push(...stale);
  }

  const toAdd = [];
  for (const [pos, node] of dirtyBlocks.entries()) {
    const stale = mapped.find(pos, pos + node.nodeSize);
    if (stale.length) toRemove.push(...stale);
    toAdd.push(...buildCodeBlockDecorationsForNode(node, pos));
  }

  if (toRemove.length) mapped = mapped.remove(toRemove);
  if (toAdd.length) mapped = mapped.add(newDoc, toAdd);
  return mapped;
}

export const TyporaCodeBlock = CodeBlockLowlight.extend({
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: incrementalLowlightKey,
        state: {
          init(_, { doc }) {
            return buildIncrementalCodeDecorations(doc);
          },
          apply(tr, oldSet, _oldState, newState) {
            if (!tr.docChanged) return oldSet;
            return updateIncrementalCodeDecorations(tr, oldSet, newState.doc);
          }
        },
        props: {
          decorations(state) {
            return this.getState(state);
          }
        }
      })
    ];
  },

  addAttributes() {
    return {
      ...this.parent?.(),
      info: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-info') || null,
        renderHTML: (attrs) => (attrs.info ? { 'data-info': attrs.info } : {})
      }
    };
  },

  addKeyboardShortcuts() {
    const parentShortcuts = this.parent?.() || {};
    return {
      ...parentShortcuts,
      Tab: () => {
        if (isTreeCodeBlock(this.editor.state)) {
          return applyCodeBlockTransform(this.editor, (t, f, to) => treeIndentSelection(t, f, to, false));
        }
        return indentCodeSelection(this.editor, false);
      },
      'Shift-Tab': () => {
        if (isTreeCodeBlock(this.editor.state)) {
          return applyCodeBlockTransform(this.editor, (t, f, to) => treeIndentSelection(t, f, to, true));
        }
        return indentCodeSelection(this.editor, true);
      },
      Enter: (props) => {
        if (isTreeCodeBlock(this.editor.state) && applyCodeBlockTransform(this.editor, treeHandleEnter)) {
          return true;
        }
        return parentShortcuts.Enter ? parentShortcuts.Enter(props) : false;
      },
      Backspace: (props) => {
        if (isTreeCodeBlock(this.editor.state) && applyCodeBlockTransform(this.editor, treeHandleBackspace)) {
          return true;
        }
        return parentShortcuts.Backspace ? parentShortcuts.Backspace(props) : false;
      }
    };
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;
      let lastLineCount = 0;
      let destroyed = false;
      let copyTimer = null;

      const outer = document.createElement('div');
      outer.className = 'code-fence-outer';

      const box = document.createElement('div');
      box.className = 'code-fence-wrapper';

      const gutter = document.createElement('div');
      gutter.className = 'code-line-numbers';
      gutter.contentEditable = 'false';
      gutter.setAttribute('aria-hidden', 'true');

      const pre = document.createElement('pre');
      pre.className = 'code-fence-pre';

      const code = document.createElement('code');
      pre.appendChild(code);

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'code-copy-btn';
      copyBtn.contentEditable = 'false';
      copyBtn.title = '复制代码';
      copyBtn.innerHTML = COPY_SVG;
      copyBtn.addEventListener('click', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(currentNode.textContent || '');
          copyBtn.innerHTML = CHECK_SVG;
          copyBtn.classList.add('copied');
          if (copyTimer) clearTimeout(copyTimer);
          copyTimer = setTimeout(() => {
            copyTimer = null;
            if (destroyed) return;
            copyBtn.innerHTML = COPY_SVG;
            copyBtn.classList.remove('copied');
          }, 1200);
        } catch {
          copyBtn.title = '复制失败';
        }
      });

      // Only rebuild line-number DOM when line count actually changes (F32 performance fix)
      const updateLineNumbers = (n) => {
        const text = n.textContent || '';
        const count = Math.max(1, text.split('\n').length);
        if (count === lastLineCount) return;
        lastLineCount = count;
        gutter.innerHTML = '';
        const frag = document.createDocumentFragment();
        for (let i = 1; i <= count; i++) {
          const lineEl = document.createElement('div');
          lineEl.className = 'code-line-num';
          lineEl.textContent = String(i);
          frag.appendChild(lineEl);
        }
        gutter.appendChild(frag);
      };

      box.appendChild(gutter);
      box.appendChild(pre);
      box.appendChild(copyBtn);

      const footerBar = document.createElement('div');
      footerBar.className = 'code-lang-footer';
      footerBar.contentEditable = 'false';

      const langInput = document.createElement('input');
      langInput.type = 'text';
      langInput.className = 'code-lang-input';
      langInput.placeholder = '选择语言';
      langInput.value = currentNode.attrs.language || '';
      langInput.setAttribute('list', 'marky-code-langs');

      if (!document.getElementById('marky-code-langs')) {
        const dl = document.createElement('datalist');
        dl.id = 'marky-code-langs';
        for (const l of COMMON_LANGS) {
          const opt = document.createElement('option');
          opt.value = l;
          dl.appendChild(opt);
        }
        document.body.appendChild(dl);
      }

      let escapeCancelled = false;

      const applyLang = (val) => {
        if (destroyed) return;
        const clean = val.trim().toLowerCase();
        if (clean === (currentNode.attrs.language || '')) return;
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos === null || pos === undefined) return;
        if (editor.state.doc.nodeAt(pos) !== currentNode) return;
        if (clean === 'mermaid') {
          const existing = currentNode.textContent || '';
          const mermaidNode = editor.schema.nodes.mermaidBlock?.create({
            code: existing.trim() ? existing : 'graph LR\n  A[开始] --> B[结束]'
          });
          if (mermaidNode) {
            destroyed = true;
            editor.view.dispatch(
              editor.state.tr.replaceWith(pos, pos + currentNode.nodeSize, mermaidNode)
            );
            return;
          }
        }
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, {
            ...currentNode.attrs,
            language: clean || null,
            info: clean || null
          })
        );
      };

      langInput.addEventListener('change', () => {
        if (destroyed || escapeCancelled) return;
        applyLang(langInput.value);
      });
      langInput.addEventListener('blur', () => {
        if (destroyed) return;
        if (escapeCancelled) {
          escapeCancelled = false;
          return;
        }
        if ((langInput.value.trim().toLowerCase() || null) !== (currentNode.attrs.language || null)) {
          applyLang(langInput.value);
        }
      });
      langInput.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          applyLang(langInput.value);
          editor.commands.focus();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          // True cancel: revert input before blur fires (fixes F30)
          escapeCancelled = true;
          langInput.value = currentNode.attrs.language || '';
          editor.commands.focus();
        }
      });

      footerBar.appendChild(langInput);
      outer.appendChild(box);
      outer.appendChild(footerBar);

      updateLineNumbers(currentNode);

      return {
        dom: outer,
        contentDOM: code,
        update(updatedNode) {
          if (updatedNode.type.name !== 'codeBlock') return false;
          currentNode = updatedNode;
          updateLineNumbers(updatedNode);
          if (document.activeElement !== langInput) {
            langInput.value = updatedNode.attrs.language || '';
          }
          return true;
        },
        stopEvent(event) {
          return footerBar.contains(event.target) || copyBtn.contains(event.target) || gutter.contains(event.target);
        },
        destroy() {
          destroyed = true;
          if (copyTimer) clearTimeout(copyTimer);
        }
      };
    };
  }
}).configure({
  lowlight,
  defaultLanguage: null
});
