import { Node, mergeAttributes, InputRule } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { renderKatexCached, hasCachedKatex } from '../mathCache.js';

const activeBlockMathViews = new Set();
const blockMathByDom = new WeakMap();
let blockMathObserver = null;
let blockMathObserverRoot = null;

function getBlockMathObserver() {
  if (typeof IntersectionObserver === 'undefined' || typeof document === 'undefined') return null;
  const scroller = document.getElementById('editor-scroller') || null;
  if (blockMathObserver && blockMathObserverRoot === scroller) return blockMathObserver;
  if (blockMathObserver) {
    blockMathObserver.disconnect();
    blockMathObserver = null;
  }
  blockMathObserverRoot = scroller;
  blockMathObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const flush = blockMathByDom.get(entry.target);
        if (flush) flush();
      }
    },
    { root: scroller, rootMargin: '800px 0px', threshold: 0 }
  );
  for (const flush of activeBlockMathViews) {
    if (flush.dom && flush.dom.isConnected && !flush.rendered) {
      blockMathObserver.observe(flush.dom);
    }
  }
  return blockMathObserver;
}

export function flushAllBlockMathRenders() {
  for (const flush of activeBlockMathViews) {
    flush();
  }
}

export const BlockMath = Node.create({
  name: 'blockMath',
  group: 'block',
  atom: true,
  selectable: true,
  defining: true,

  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-latex') || el.textContent || '',
        renderHTML: (attrs) => ({ 'data-latex': attrs.latex })
      }
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="block-math"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-type': 'block-math', class: 'block-math-node' }, HTMLAttributes)];
  },

  addInputRules() {
    return [
      // Single-line standalone $$...$$ immediately renders as a BlockMath node
      new InputRule({
        find: /^\s*\$\$((?:\\.|[^$\\\n])+?)\$\$$/,
        handler: ({ state, range, match }) => {
          const rawInner = match[1] || '';
          const latex = rawInner.trim();
          if (!latex || rawInner.includes('%leaf%')) return null;
          if (range.from < 0 || range.to > state.doc.content.size || range.from > range.to) return null;
          const $from = state.doc.resolve(range.from);
          const $to = state.doc.resolve(range.to);
          if (!$from.sameParent($to) || $from.parent.type.name !== 'paragraph') return null;
          // Only convert to BlockMath when $$...$$ is the sole content of the paragraph
          if (range.from !== $from.start() || range.to !== $from.end()) return null;
          if (state.doc.textBetween(range.from, range.to, '\n', '\ufffc').includes('\ufffc')) return null;
          const codeType = state.schema.marks.code;
          if (codeType && state.doc.rangeHasMark(range.from, range.to, codeType)) return null;
          for (let d = $from.depth; d > 0; d--) {
            const n = $from.node(d).type.name;
            if (n === 'tableCell' || n === 'tableHeader') return null;
          }

          const blockStart = $from.before($from.depth);
          const blockEnd = $from.after($from.depth);
          const parentContainer = $from.depth >= 2 ? $from.node($from.depth - 1).type.name : 'doc';
          const isFirstInListItem =
            (parentContainer === 'listItem' || parentContainer === 'taskItem') &&
            $from.index($from.depth - 1) === 0;

          const mathNode = this.type.create({ latex });
          const pType = state.schema.nodes.paragraph;
          const trailP = pType.create();
          if (isFirstInListItem) {
            const leadP = pType.create();
            state.tr.replaceWith(blockStart, blockEnd, [leadP, mathNode, trailP]);
            const targetPos = blockStart + leadP.nodeSize + mathNode.nodeSize + 1;
            state.tr.setSelection(TextSelection.near(state.tr.doc.resolve(Math.min(targetPos, state.tr.doc.content.size)), 1));
          } else {
            state.tr.replaceWith(blockStart, blockEnd, [mathNode, trailP]);
            const targetPos = blockStart + mathNode.nodeSize + 1;
            state.tr.setSelection(TextSelection.near(state.tr.doc.resolve(Math.min(targetPos, state.tr.doc.content.size)), 1));
          }
        }
      })
    ];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;
      let isEditing = !node.attrs.latex && editor.isFocused;
      let lastRenderedLatex = null;
      let outsideListenerActive = false;
      let focusRafId = null;

      const wrapper = document.createElement('div');
      wrapper.className = 'block-math-node';
      wrapper.contentEditable = 'false';

      const editorBox = document.createElement('div');
      editorBox.className = 'block-math-editor';
      editorBox.innerHTML = `
        <div class="block-math-delim">$$</div>
        <textarea class="block-math-textarea" rows="3" spellcheck="false" placeholder="输入 LaTeX 公式块，按 Ctrl+Enter 或点击外部完成..."></textarea>
        <div class="block-math-delim-row">
          <span class="block-math-delim">$$</span>
          <span class="block-math-hint">Ctrl+Enter 完成</span>
        </div>
      `;

      const textarea = editorBox.querySelector('textarea');
      const preview = document.createElement('div');
      preview.className = 'block-math-preview';

      wrapper.appendChild(editorBox);
      wrapper.appendChild(preview);

      const autoResize = () => {
        textarea.style.height = 'auto';
        textarea.style.height = `${Math.max(48, textarea.scrollHeight)}px`;
      };

      let isVisibleOrRendered = false;
      let flushRender = null;

      const renderPreviewNow = (latex) => {
        isVisibleOrRendered = true;
        if (flushRender) {
          flushRender.rendered = true;
          if (blockMathObserver) blockMathObserver.unobserve(wrapper);
        }
        if (latex === lastRenderedLatex) return;
        lastRenderedLatex = latex;
        if (!latex || !latex.trim()) {
          preview.innerHTML = '<span class="math-empty">点击输入 LaTeX 公式块</span>';
          return;
        }
        try {
          preview.innerHTML = renderKatexCached(latex, true);
        } catch (err) {
          preview.innerHTML = '';
          const span = document.createElement('span');
          span.className = 'math-error';
          span.textContent = String(err?.message || err);
          preview.appendChild(span);
        }
      };

      const renderPreview = (latex, eager = false) => {
        if (eager || isEditing || isVisibleOrRendered || !latex || !latex.trim() || hasCachedKatex(latex, true)) {
          renderPreviewNow(latex);
          return;
        }
        const obs = getBlockMathObserver();
        if (!obs) {
          renderPreviewNow(latex);
          return;
        }
        if (lastRenderedLatex === null) {
          preview.innerHTML = '<span class="math-empty">公式加载中…</span>';
        }
        obs.observe(wrapper);
      };

      flushRender = () => {
        renderPreviewNow(currentNode.attrs.latex);
      };
      flushRender.dom = wrapper;
      flushRender.rendered = false;
      blockMathByDom.set(wrapper, flushRender);
      activeBlockMathViews.add(flushRender);

      const focusTextarea = (placeCaretAtEnd = false) => {
        if (!isEditing) return;
        autoResize();
        const wasFocused = document.activeElement === textarea;
        textarea.focus({ preventScroll: true });
        if (placeCaretAtEnd && !wasFocused) {
          const len = textarea.value.length;
          try {
            textarea.setSelectionRange(len, len);
          } catch {}
        }
      };

      const syncView = (placeCaretAtEnd = false) => {
        editorBox.classList.toggle('hidden', !isEditing);
        wrapper.classList.toggle('is-editing', isEditing);
        if (document.activeElement !== textarea) {
          textarea.value = currentNode.attrs.latex || '';
        }
        renderPreview(currentNode.attrs.latex);
        if (focusRafId !== null) {
          cancelAnimationFrame(focusRafId);
          focusRafId = null;
        }
        if (isEditing) {
          if (textarea.isConnected) {
            focusTextarea(placeCaretAtEnd);
          }
          focusRafId = requestAnimationFrame(() => {
            focusRafId = null;
            focusTextarea(placeCaretAtEnd);
          });
        }
      };

      const commitLatex = (val) => {
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos === null || pos === undefined) return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, {
            ...currentNode.attrs,
            latex: val
          })
        );
      };

      textarea.addEventListener('input', () => {
        autoResize();
        renderPreview(textarea.value);
        commitLatex(textarea.value);
      });

      // Clicking padding or $$ header/footer inside editorBox keeps focus on textarea
      editorBox.addEventListener('mousedown', (e) => {
        if (e.target !== textarea) {
          e.preventDefault();
          textarea.focus({ preventScroll: true });
        }
      });

      const onOutsideClick = (e) => {
        if (isEditing && !wrapper.contains(e.target)) {
          setEditing(false);
        }
      };

      const setEditing = (next) => {
        const nextEditing = Boolean(next);
        const entering = nextEditing && !isEditing;
        isEditing = nextEditing;
        if (isEditing && !outsideListenerActive) {
          document.addEventListener('mousedown', onOutsideClick, true);
          outsideListenerActive = true;
        } else if (!isEditing && outsideListenerActive) {
          document.removeEventListener('mousedown', onOutsideClick, true);
          outsideListenerActive = false;
        }
        syncView(entering || nextEditing);
      };

      textarea.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
          e.preventDefault();
          setEditing(false);
          const pos = typeof getPos === 'function' ? getPos() : null;
          if (pos !== null && pos !== undefined) {
            const after = Math.min(pos + currentNode.nodeSize, editor.state.doc.content.size);
            let tr = editor.state.tr;
            if (after >= editor.state.doc.content.size) {
              const p = editor.schema.nodes.paragraph.create();
              tr = tr.insert(after, p);
              tr = tr.setSelection(TextSelection.near(tr.doc.resolve(after + 1), 1));
            } else {
              tr = tr.setSelection(TextSelection.near(tr.doc.resolve(after), 1));
            }
            editor.view.dispatch(tr);
            editor.commands.focus();
          }
        } else if (e.key === 'Tab') {
          e.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          textarea.value = `${textarea.value.slice(0, start)}  ${textarea.value.slice(end)}`;
          textarea.selectionStart = textarea.selectionEnd = start + 2;
          renderPreview(textarea.value);
          commitLatex(textarea.value);
        }
      });

      preview.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });

      preview.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setEditing(true);
      });

      setEditing(isEditing);

      return {
        dom: wrapper,
        update(updatedNode) {
          if (updatedNode.type.name !== 'blockMath') return false;
          currentNode = updatedNode;
          if (document.activeElement !== textarea) {
            textarea.value = updatedNode.attrs.latex || '';
          }
          renderPreview(updatedNode.attrs.latex);
          return true;
        },
        stopEvent(event) {
          return wrapper.contains(event.target);
        },
        ignoreMutation() {
          return true;
        },
        destroy() {
          isEditing = false;
          activeBlockMathViews.delete(flushRender);
          if (blockMathObserver) blockMathObserver.unobserve(wrapper);
          if (focusRafId !== null) {
            cancelAnimationFrame(focusRafId);
            focusRafId = null;
          }
          if (outsideListenerActive) {
            document.removeEventListener('mousedown', onOutsideClick, true);
            outsideListenerActive = false;
          }
        }
      };
    };
  }
});
