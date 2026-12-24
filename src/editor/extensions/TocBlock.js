import { Node, mergeAttributes, InputRule } from '@tiptap/core';

export const TocBlock = Node.create({
  name: 'tocBlock',
  group: 'block',
  atom: true,
  selectable: true,
  defining: true,

  parseHTML() {
    return [{ tag: 'div[data-type="toc-block"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-type': 'toc-block', class: 'md-toc' }, HTMLAttributes)];
  },

  addInputRules() {
    return [
      new InputRule({
        find: /^\[toc\]\s$/i,
        handler: ({ state, range }) => {
          const $from = state.doc.resolve(range.from);
          for (let d = $from.depth; d > 0; d--) {
            const n = $from.node(d).type.name;
            if (n === 'tableCell' || n === 'tableHeader') return null;
          }
          const toc = this.type.create();
          const p = state.schema.nodes.paragraph.create();
          state.tr.replaceRangeWith(range.from - 1, range.to, toc);
          const insertPos = Math.min(range.from - 1 + toc.nodeSize, state.tr.doc.content.size);
          state.tr.insert(insertPos, p);
        }
      })
    ];
  },

  addNodeView() {
    return ({ editor }) => {
      // Pure Typora borderless transparent TOC (exact match to Typora GitHub theme!)
      const container = document.createElement('div');
      container.className = 'md-toc';
      container.contentEditable = 'false';

      const tooltip = document.createElement('span');
      tooltip.className = 'md-toc-tooltip';
      tooltip.textContent = '目录 [TOC]';

      const list = document.createElement('div');
      list.className = 'md-toc-content';

      container.appendChild(tooltip);
      container.appendChild(list);

      let lastFingerprint = null;
      let tocTimer = null;

      const renderToc = (force = false) => {
        const headings = [];
        editor.state.doc.descendants((n, pos) => {
          if (n.type.name === 'heading') {
            headings.push({
              level: n.attrs.level || 1,
              text: n.textContent.trim() || '（空标题）',
              pos
            });
            return false;
          }
          if (n.isTextblock || n.isAtom) return false;
        });

        // Skip expensive DOM rebuild on large docs (e.g. 300+ headings) when headings didn't change
        const fingerprint = headings.map((h) => `${h.level}:${h.text}`).join('\u0000');
        if (!force && fingerprint === lastFingerprint) return;
        lastFingerprint = fingerprint;

        if (headings.length === 0) {
          list.innerHTML = '<div class="md-toc-empty">暂无目录内容（添加标题后自动生成）</div>';
          return;
        }

        const minLevel = Math.min(...headings.map((h) => h.level));
        const frag = document.createDocumentFragment();
        for (const h of headings) {
          const depth = h.level - minLevel;
          const row = document.createElement('div');
          row.className = `md-toc-item md-toc-h${h.level}${depth === 0 ? ' md-toc-top' : ''}`;
          row.style.marginLeft = `${depth * 2}em`;

          const link = document.createElement('a');
          link.className = 'md-toc-inner';
          link.textContent = h.text;
          link.href = '#';
          link.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            // Resolve latest position dynamically by heading index so debounced clicks stay exact
            let targetPos = h.pos;
            let seen = 0;
            const targetIdx = headings.indexOf(h);
            editor.state.doc.descendants((n, p) => {
              if (n.type.name === 'heading') {
                if (seen === targetIdx) targetPos = p;
                seen++;
              }
            });
            const safePos = Math.min(Math.max(1, targetPos + 1), Math.max(1, editor.state.doc.content.size));
            editor.chain().focus().setTextSelection(safePos).run();
            try {
              const domAt = editor.view.domAtPos(safePos);
              const el = domAt.node.nodeType === 1 ? domAt.node : domAt.node.parentElement;
              el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            } catch {}
          });

          row.appendChild(link);
          frag.appendChild(row);
        }
        list.innerHTML = '';
        list.appendChild(frag);
      };

      const scheduleToc = () => {
        if (tocTimer) clearTimeout(tocTimer);
        tocTimer = setTimeout(() => {
          tocTimer = null;
          renderToc(false);
        }, 250);
      };

      const onTransaction = ({ transaction }) => {
        if (transaction.docChanged) {
          scheduleToc();
        }
      };
      const onDocLoaded = () => {
        if (tocTimer) {
          clearTimeout(tocTimer);
          tocTimer = null;
        }
        renderToc(false);
      };

      editor.on('transaction', onTransaction);
      window.addEventListener('marky-doc-loaded', onDocLoaded);
      renderToc(true);

      return {
        dom: container,
        update(updatedNode) {
          if (updatedNode.type.name !== 'tocBlock') return false;
          renderToc(false);
          return true;
        },
        stopEvent(event) {
          return container.contains(event.target);
        },
        destroy() {
          if (tocTimer) clearTimeout(tocTimer);
          editor.off('transaction', onTransaction);
          window.removeEventListener('marky-doc-loaded', onDocLoaded);
        }
      };
    };
  }
});
