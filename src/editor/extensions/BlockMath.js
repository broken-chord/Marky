import { Node, mergeAttributes, InputRule } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import katex from 'katex';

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
      new InputRule({
        find: /^\$\$\s$/,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          for (let d = $from.depth; d > 0; d--) {
            const n = $from.node(d).type.name;
            if (n === 'tableCell' || n === 'tableHeader') return null;
          }
          const node = this.type.create({ latex: '' });
          state.tr.replaceRangeWith(range.from - 1, range.to, node);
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

      const renderPreview = (latex) => {
        if (latex === lastRenderedLatex) return;
        lastRenderedLatex = latex;
        if (!latex || !latex.trim()) {
          preview.innerHTML = '<span class="math-empty">点击输入 LaTeX 公式块</span>';
          return;
        }
        try {
          preview.innerHTML = katex.renderToString(latex, {
            displayMode: true,
            throwOnError: false,
            strict: false,
            trust: false
          });
        } catch (err) {
          preview.innerHTML = '';
          const span = document.createElement('span');
          span.className = 'math-error';
          span.textContent = String(err?.message || err);
          preview.appendChild(span);
        }
      };

      const syncView = () => {
        editorBox.classList.toggle('hidden', !isEditing);
        wrapper.classList.toggle('is-editing', isEditing);
        textarea.value = currentNode.attrs.latex || '';
        renderPreview(currentNode.attrs.latex);
        if (isEditing) {
          requestAnimationFrame(() => {
            autoResize();
            textarea.focus();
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

      const onOutsideClick = (e) => {
        if (isEditing && !wrapper.contains(e.target)) {
          setEditing(false);
        }
      };

      const setEditing = (next) => {
        isEditing = Boolean(next);
        if (isEditing && !outsideListenerActive) {
          document.addEventListener('mousedown', onOutsideClick, true);
          outsideListenerActive = true;
        } else if (!isEditing && outsideListenerActive) {
          document.removeEventListener('mousedown', onOutsideClick, true);
          outsideListenerActive = false;
        }
        syncView();
      };

      textarea.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
          e.preventDefault();
          setEditing(false);
          const pos = typeof getPos === 'function' ? getPos() : null;
          if (pos !== null && pos !== undefined) {
            const after = Math.min(pos + currentNode.nodeSize, editor.state.doc.content.size);
            const sel = TextSelection.near(editor.state.doc.resolve(after), 1);
            editor.view.dispatch(editor.state.tr.setSelection(sel));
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
        destroy() {
          if (outsideListenerActive) {
            document.removeEventListener('mousedown', onOutsideClick, true);
            outsideListenerActive = false;
          }
        }
      };
    };
  }
});
