import { Editor, Extension } from '@tiptap/core';
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import Bold from '@tiptap/extension-bold';
import Italic from '@tiptap/extension-italic';
import Strike from '@tiptap/extension-strike';
import Code from '@tiptap/extension-code';
import HardBreak from '@tiptap/extension-hard-break';
import Heading from '@tiptap/extension-heading';
import Underline from '@tiptap/extension-underline';
import Highlight from '@tiptap/extension-highlight';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import TextStyle from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import Link from '@tiptap/extension-link';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Placeholder from '@tiptap/extension-placeholder';

import { InlineMath } from './extensions/InlineMath.js';
import { BlockMath } from './extensions/BlockMath.js';
import { MermaidBlock } from './extensions/MermaidBlock.js';
import { TocBlock } from './extensions/TocBlock.js';
import { RawHtmlBlock } from './extensions/RawHtmlBlock.js';
import { KbdMark } from './extensions/KbdMark.js';
import { TyporaCodeBlock } from './extensions/CodeBlockView.js';
import { TyporaImage } from './extensions/TyporaImage.js';
import { AlignedTableCell, AlignedTableHeader } from './extensions/AlignedTableCells.js';
import { createTyporaUXExtension } from './extensions/TyporaUX.js';

const TyporaHeading = Heading.extend({
  addKeyboardShortcuts() {
    return {};
  }
}).configure({ levels: [1, 2, 3, 4, 5, 6] });

const TyporaInlineCode = Code.extend({
  excludes: '',
  addInputRules() {
    return [];
  }
});

const TyporaHighlight = Highlight.extend({
  addInputRules() {
    return [];
  }
}).configure({ multicolor: false });

// Preserve soft-break vs hard-break distinction cleanly through HTML import/export
const TyporaHardBreak = HardBreak.extend({
  addAttributes() {
    return {
      soft: {
        default: false,
        parseHTML: (el) => el.getAttribute('data-soft-break') === 'true',
        renderHTML: (attrs) => (attrs.soft ? { 'data-soft-break': 'true' } : {})
      }
    };
  }
});

const TyporaBold = Bold.extend({
  addInputRules() {
    return [];
  },
  addPasteRules() {
    return [];
  }
});

const TyporaItalic = Italic.extend({
  addInputRules() {
    return [];
  },
  addPasteRules() {
    return [];
  }
});

const TyporaStrike = Strike.extend({
  addInputRules() {
    return [];
  },
  addPasteRules() {
    return [];
  }
});

const TyporaTaskItem = TaskItem.extend({
  addInputRules() {
    return [];
  }
}).configure({
  nested: true
});

const findHighlightKey = new PluginKey('markyFindHighlights');

const FindHighlightExtension = Extension.create({
  name: 'findHighlight',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: findHighlightKey,
        state: {
          init() {
            return DecorationSet.empty;
          },
          apply(tr, oldSet) {
            const meta = tr.getMeta(findHighlightKey);
            if (meta) {
              const { matches = [], activeIndex = -1 } = meta;
              if (!matches.length) return DecorationSet.empty;
              const docSize = tr.doc.content.size;
              const decos = [];
              for (let i = 0; i < matches.length; i++) {
                const m = matches[i];
                if (m.from >= 0 && m.to <= docSize && m.from < m.to) {
                  decos.push(
                    Decoration.inline(m.from, m.to, {
                      class: i === activeIndex ? 'marky-find-match marky-find-match-active' : 'marky-find-match'
                    })
                  );
                }
              }
              return DecorationSet.create(tr.doc, decos);
            }
            return tr.docChanged ? oldSet.map(tr.mapping, tr.doc) : oldSet;
          }
        },
        props: {
          decorations(state) {
            return this.getState(state);
          }
        }
      })
    ];
  }
});

export function setFindHighlights(editor, matches = [], activeIndex = -1) {
  if (!editor?.view || editor.isDestroyed) return;
  try {
    editor.view.dispatch(editor.state.tr.setMeta(findHighlightKey, { matches, activeIndex }));
  } catch {}
}

// Preserve link title attribute & block unsafe link schemes (javascript:/vbscript:/data:text/html)
const TyporaLink = Link.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      title: {
        default: null,
        parseHTML: (el) => el.getAttribute('title') || null,
        renderHTML: (attrs) => (attrs.title ? { title: attrs.title } : {})
      }
    };
  }
}).configure({
  openOnClick: false,
  autolink: true,
  linkOnPaste: true,
  validate: (href) => {
    const cleaned = String(href || '').replace(/[\u0000-\u001f\u007f]+/g, '').trim();
    return !/^(?:javascript|vbscript):|^data:text\/html/i.test(cleaned);
  },
  HTMLAttributes: {
    rel: 'noopener noreferrer'
  }
});

export function normalizeHexColor(color) {
  if (!color) return '';
  const str = String(color).trim();
  const rgbMatch = str.match(/^rgb\s*\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/i);
  if (rgbMatch) {
    const hex = [rgbMatch[1], rgbMatch[2], rgbMatch[3]]
      .map((n) => Math.max(0, Math.min(255, parseInt(n, 10))).toString(16).padStart(2, '0'))
      .join('');
    return `#${hex}`.toUpperCase();
  }
  if (/^#[0-9a-f]{3}$/i.test(str)) {
    return `#${str[1]}${str[1]}${str[2]}${str[2]}${str[3]}${str[3]}`.toUpperCase();
  }
  return str.toUpperCase();
}

export function applyTextColor(editor, colorHex) {
  if (!editor) return;
  if (editor.isActive('codeBlock')) return;

  const normalizedTarget = normalizeHexColor(colorHex);
  const { from, to } = editor.state.selection;
  if (from === to) {
    const placeholder = '文字';
    editor
      .chain()
      .focus()
      .insertContent({
        type: 'text',
        text: placeholder,
        marks: [{ type: 'textStyle', attrs: { color: normalizedTarget } }]
      })
      .setTextSelection({ from, to: from + placeholder.length })
      .run();
    return;
  }

  const current = normalizeHexColor(editor.getAttributes('textStyle')?.color);
  if (current && current === normalizedTarget) {
    editor.chain().focus().unsetColor().run();
  } else {
    editor.chain().focus().setColor(normalizedTarget).run();
  }
}

export function clearTextColor(editor) {
  if (!editor) return;
  if (editor.isActive('codeBlock')) return;
  editor.chain().focus().unsetColor().run();
}

// Column-wide alignment: applies textAlign to EVERY cell in the current column (including header) so GFM alignment persists (fixes F25)
export function setTableColumnAlignment(editor, align) {
  if (!editor || !editor.isActive('table')) return false;
  const { state, view } = editor;
  const { $from } = state.selection;

  let tableDepth = -1;
  let cellDepth = -1;
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name;
    if (cellDepth === -1 && (name === 'tableCell' || name === 'tableHeader')) {
      cellDepth = d;
    }
    if (name === 'table') {
      tableDepth = d;
      break;
    }
  }
  if (tableDepth === -1 || cellDepth === -1) return false;

  const rowDepth = tableDepth + 1;
  const colIndex = $from.index(rowDepth);
  const tableNode = $from.node(tableDepth);
  const tableStart = $from.start(tableDepth);

  let tr = state.tr;
  let rowOffset = 0;
  tableNode.forEach((rowNode) => {
    let cellOffset = 0;
    rowNode.forEach((cellNode, _off, cIdx) => {
      if (cIdx === colIndex) {
        const cellPos = tableStart + rowOffset + 1 + cellOffset;
        tr = tr.setNodeMarkup(cellPos, undefined, {
          ...cellNode.attrs,
          textAlign: align
        });
      }
      cellOffset += cellNode.nodeSize;
    });
    rowOffset += rowNode.nodeSize;
  });

  view.dispatch(tr);
  return true;
}

function getSingleSelectedImage(state, view) {
  const { selection, doc } = state;
  let imgNode = null;
  let imgPos = null;

  if (selection instanceof NodeSelection && selection.node?.type?.name === 'image') {
    imgNode = selection.node;
    imgPos = selection.from;
  } else if (!selection.empty) {
    let foundCount = 0;
    let hasOtherContent = false;
    doc.nodesBetween(selection.from, selection.to, (node, pos) => {
      if (node.type.name === 'image') {
        foundCount++;
        imgNode = node;
        imgPos = pos;
        return false;
      }
      if (node.isText && node.text.trim().length > 0) {
        hasOtherContent = true;
      } else if (node.isAtom && node.type.name !== 'hardBreak') {
        hasOtherContent = true;
      }
    });
    if (foundCount !== 1 || hasOtherContent) return null;
  }

  if (!imgNode || imgPos === null) return null;
  let imgEl = null;
  try {
    const dom = view.nodeDOM(imgPos);
    imgEl = dom?.tagName === 'IMG' ? dom : dom?.querySelector?.('img') || null;
  } catch {}

  return {
    src: imgNode.attrs.src || '',
    alt: imgNode.attrs.alt || '',
    imgEl
  };
}

export function createTyporaEditor({
  element,
  onUpdate,
  onSelectionUpdate,
  onPasteImage,
  onCopyImage,
  onDropFiles,
  onLinkActivate
}) {
  let editorRef = null;

  const editor = new Editor({
    element,
    autofocus: 'start',
    extensions: [
      StarterKit.configure({
        heading: false,
        bold: false,
        italic: false,
        strike: false,
        code: false,
        codeBlock: false,
        hardBreak: false
      }),
      TyporaHeading,
      TyporaBold,
      TyporaItalic,
      TyporaStrike,
      TyporaInlineCode,
      TyporaHardBreak,
      TyporaCodeBlock,
      Underline,
      TyporaHighlight,
      Subscript,
      Superscript,
      KbdMark,
      TextStyle,
      Color.configure({ types: ['textStyle'] }),
      TyporaLink,
      TyporaImage.configure({
        inline: true,
        allowBase64: true
      }),
      Table.configure({
        resizable: false,
        HTMLAttributes: {
          class: 'typora-table'
        }
      }),
      TableRow,
      AlignedTableHeader,
      AlignedTableCell,
      TaskList,
      TyporaTaskItem,
      BlockMath,
      InlineMath,
      MermaidBlock,
      TocBlock,
      RawHtmlBlock,
      FindHighlightExtension,
      createTyporaUXExtension({
        onApplyColor: (hex) => applyTextColor(editorRef, hex),
        onClearColor: () => clearTextColor(editorRef)
      }),
      Placeholder.configure({
        placeholder: '开始写作...'
      })
    ],
    editorProps: {
      attributes: {
        class: 'ProseMirror typora-editor-body',
        spellcheck: 'false'
      },
      handleKeyDown(view, event) {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
          const key = event.key.toLowerCase();
          if (key === 'c' || key === 'x') {
            const selectedImg = getSingleSelectedImage(view.state, view);
            if (selectedImg && onCopyImage) {
              event.preventDefault();
              onCopyImage(selectedImg);
              if (key === 'x') {
                view.dispatch(view.state.tr.deleteSelection());
              }
              return true;
            }
          }
        }
        return false;
      },
      handleDOMEvents: {
        click(_view, event) {
          const anchor = event.target?.closest?.('a[href]');
          if (anchor && (event.ctrlKey || event.metaKey)) {
            event.preventDefault();
            const href = anchor.getAttribute('href');
            if (href) onLinkActivate?.(href);
            return true;
          }
          return false;
        },
        copy(view, event) {
          const selectedImg = getSingleSelectedImage(view.state, view);
          if (selectedImg && onCopyImage) {
            event.preventDefault();
            onCopyImage(selectedImg);
            return true;
          }
          return false;
        },
        cut(view, event) {
          const selectedImg = getSingleSelectedImage(view.state, view);
          if (selectedImg && onCopyImage) {
            event.preventDefault();
            onCopyImage(selectedImg);
            view.dispatch(view.state.tr.deleteSelection());
            return true;
          }
          return false;
        },
        paste(_view, event) {
          const items = event.clipboardData?.items;
          if (!items) return false;
          for (const item of items) {
            if (item.type && item.type.startsWith('image/')) {
              const file = item.getAsFile();
              if (file && onPasteImage) {
                event.preventDefault();
                onPasteImage(file);
                return true;
              }
            }
          }
          return false;
        },
        drop(view, event) {
          const files = event.dataTransfer?.files;
          if (files && files.length > 0 && onDropFiles) {
            event.preventDefault();
            // Position cursor at drop coordinates if possible (fixes F36)
            const dropCoords = view.posAtCoords({ left: event.clientX, top: event.clientY });
            onDropFiles(Array.from(files), dropCoords?.pos ?? null);
            return true;
          }
          return false;
        }
      }
    },
    onUpdate({ editor: ed, transaction }) {
      if (transaction?.docChanged) {
        onUpdate?.(ed);
      }
    },
    onSelectionUpdate({ editor: ed }) {
      onSelectionUpdate?.(ed);
    }
  });

  editorRef = editor;
  return editor;
}
