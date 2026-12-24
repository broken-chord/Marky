import { Node, mergeAttributes, InputRule } from '@tiptap/core';
import katex from 'katex';

let activeInlinePopover = null;

function closeActiveInlinePopover(onlyOwner = null) {
  if (!activeInlinePopover) return;
  if (onlyOwner && activeInlinePopover.owner !== onlyOwner) return;
  activeInlinePopover.close();
  activeInlinePopover = null;
}

export const InlineMath = Node.create({
  name: 'inlineMath',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      latex: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-latex') || el.textContent || '',
        renderHTML: (attrs) => ({ 'data-latex': attrs.latex })
      },
      spaced: {
        default: false,
        parseHTML: (el) => el.getAttribute('data-spaced') === 'true',
        renderHTML: (attrs) => (attrs.spaced ? { 'data-spaced': 'true' } : {})
      }
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-type="inline-math"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ 'data-type': 'inline-math', class: 'inline-math-node' }, HTMLAttributes)];
  },

  addInputRules() {
    return [
      // Inline $$...$$ (mid-sentence or inside tables; standalone non-table paragraphs are handled by BlockMath)
      new InputRule({
        find: /(?:^|[^\\$])\$\$((?:\\.|[^$\\\n])+?)\$\$$/,
        handler: ({ state, range, match }) => {
          const full = match[0];
          const inner = match[1];
          if (!inner || !inner.trim() || full.includes('%leaf%')) return null;

          const startOffset = full.startsWith('$$') ? 0 : 1;
          const from = range.from + startOffset;
          const to = range.to;
          if (from < 0 || to > state.doc.content.size || from >= to) return null;

          const $from = state.doc.resolve(from);
          const $to = state.doc.resolve(to);
          if (!$from.sameParent($to)) return null;
          if (state.doc.textBetween(from, to, '\n', '\ufffc').includes('\ufffc')) return null;

          const codeType = state.schema.marks.code;
          if (codeType && state.doc.rangeHasMark(from, to, codeType)) return null;

          let inTable = false;
          for (let d = $from.depth; d > 0; d--) {
            const n = $from.node(d).type.name;
            if (n === 'tableCell' || n === 'tableHeader') {
              inTable = true;
              break;
            }
          }
          // Yield standalone paragraph $$...$$ outside tables to BlockMath
          if (
            !inTable &&
            $from.parent.type.name === 'paragraph' &&
            range.to === $from.end() &&
            state.doc.textBetween($from.start(), from, '\n', '\ufffc').trim() === '' &&
            !state.doc.textBetween($from.start(), to, '\n', '\ufffc').includes('\ufffc')
          ) {
            return null;
          }

          const node = this.type.create({
            latex: inner.trim(),
            spaced: false
          });
          state.tr.replaceWith(from, to, node);
        }
      }),
      // Standard single-dollar inline math: $x^2$ and Typora spaced $ x^2 $
      new InputRule({
        find: /(?:^|[^\\$])\$((?:\\.|[^$\\\n])+?)\$$/,
        handler: ({ state, range, match }) => {
          const full = match[0];
          const inner = match[1];
          if (!inner || !inner.trim() || full.includes('%leaf%')) return null;
          // Avoid currency false-positives like `$5,$` or `$100 and $`
          if (/^\d[\d.,\s]*[,，;；]$/.test(inner.trim())) return null;
          const startsSpace = /^\s/.test(inner);
          const endsSpace = /\s$/.test(inner);
          if (startsSpace !== endsSpace) return null;

          const startOffset = full.startsWith('$') ? 0 : 1;
          const from = range.from + startOffset;
          const to = range.to;
          if (from < 0 || to > state.doc.content.size || from >= to) return null;

          const $from = state.doc.resolve(from);
          const $to = state.doc.resolve(to);
          if (!$from.sameParent($to)) return null;
          if (state.doc.textBetween(from, to, '\n', '\ufffc').includes('\ufffc')) return null;

          const codeType = state.schema.marks.code;
          if (codeType && state.doc.rangeHasMark(from, to, codeType)) return null;

          const node = this.type.create({
            latex: inner.trim(),
            spaced: startsSpace && endsSpace
          });
          state.tr.replaceWith(from, to, node);
        }
      })
    ];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      const dom = document.createElement('span');
      dom.className = 'inline-math-node';
      dom.contentEditable = 'false';

      const renderFormula = (latex) => {
        if (!latex || !latex.trim()) {
          dom.innerHTML = '<span class="math-empty">公式</span>';
          return;
        }
        try {
          dom.innerHTML = katex.renderToString(latex, {
            displayMode: false,
            throwOnError: false,
            strict: false,
            trust: false
          });
        } catch {
          dom.textContent = `$${latex}$`;
        }
      };

      let currentNode = node;
      let lastRenderedLatex = null;
      let openRafId = null;
      const renderIfChanged = (latex) => {
        if (latex === lastRenderedLatex) return;
        lastRenderedLatex = latex;
        renderFormula(latex);
      };
      renderIfChanged(currentNode.attrs.latex);

      const openPopover = () => {
        closeActiveInlinePopover();

        const initialLatex = currentNode.attrs.latex || '';
        const pop = document.createElement('div');
        pop.className = 'math-inline-popover';
        pop.innerHTML = `
          <span class="math-delim">$</span>
          <input type="text" class="math-inline-input" spellcheck="false" placeholder="输入 LaTeX 公式..." />
          <span class="math-delim">$</span>
        `;
        document.body.appendChild(pop);

        const input = pop.querySelector('input');
        input.value = initialLatex;

        const rect = dom.getBoundingClientRect();
        const top = Math.min(window.innerHeight - 54, rect.bottom + 6);
        const left = Math.max(12, Math.min(window.innerWidth - 340, rect.left));
        pop.style.top = `${top}px`;
        pop.style.left = `${left}px`;

        const commit = (val) => {
          const pos = typeof getPos === 'function' ? getPos() : null;
          if (pos === null || pos === undefined) return;
          if (!val.trim()) {
            editor.chain().focus().deleteRange({ from: pos, to: pos + currentNode.nodeSize }).run();
            return;
          }
          if (val.trim() !== currentNode.attrs.latex) {
            editor.view.dispatch(
              editor.state.tr.setNodeMarkup(pos, undefined, {
                ...currentNode.attrs,
                latex: val.trim()
              })
            );
          }
        };

        // Preview live while typing WITHOUT mutating doc on every keystroke so Escape can truly cancel!
        input.addEventListener('input', () => {
          renderFormula(input.value);
        });

        const close = (refocusEditor = false) => {
          document.removeEventListener('mousedown', onDocDown, true);
          pop.remove();
          if (activeInlinePopover?.pop === pop) activeInlinePopover = null;
          if (refocusEditor) {
            const pos = typeof getPos === 'function' ? getPos() : null;
            if (pos !== null && pos !== undefined) {
              editor.chain().focus().setTextSelection(Math.min(pos + 1, editor.state.doc.content.size)).run();
            } else {
              editor.commands.focus();
            }
          }
        };

        input.addEventListener('keydown', (e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            commit(input.value);
            close(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            // True cancel: restore original formula preview and leave doc untouched
            renderFormula(initialLatex);
            if (!initialLatex) {
              commit('');
            }
            close(true);
          }
        });

        const onDocDown = (e) => {
          if (!pop.contains(e.target) && !dom.contains(e.target)) {
            commit(input.value);
            close(false);
          }
        };
        document.addEventListener('mousedown', onDocDown, true);

        activeInlinePopover = { owner: dom, pop, close };
        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
      };

      dom.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openPopover();
      });

      if (currentNode.attrs.latex === '' && editor.isFocused) {
        openRafId = requestAnimationFrame(() => {
          openRafId = null;
          openPopover();
        });
      }

      return {
        dom,
        update(updatedNode) {
          if (updatedNode.type.name !== 'inlineMath') return false;
          currentNode = updatedNode;
          renderIfChanged(updatedNode.attrs.latex);
          return true;
        },
        stopEvent(event) {
          return event.type === 'click' || event.type === 'mousedown';
        },
        ignoreMutation() {
          return true;
        },
        destroy() {
          if (openRafId !== null) {
            cancelAnimationFrame(openRafId);
            openRafId = null;
          }
          closeActiveInlinePopover(dom);
        }
      };
    };
  }
});
