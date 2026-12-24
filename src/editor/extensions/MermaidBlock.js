import { Node, mergeAttributes } from '@tiptap/core';
import mermaid from 'mermaid';

let mermaidCounter = 0;
let currentMermaidTheme = 'default';
const pendingMermaidRenders = new Set();
const scheduledMermaidFlushes = new Set();
const activeMermaidViews = new Set();
const mermaidByDom = new WeakMap();
let mermaidObserver = null;
let mermaidObserverRoot = null;

function getMermaidObserver() {
  if (typeof IntersectionObserver === 'undefined' || typeof document === 'undefined') return null;
  const scroller = document.getElementById('editor-scroller') || null;
  if (mermaidObserver && mermaidObserverRoot === scroller) return mermaidObserver;
  if (mermaidObserver) {
    mermaidObserver.disconnect();
    mermaidObserver = null;
  }
  mermaidObserverRoot = scroller;
  mermaidObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const ctrl = mermaidByDom.get(entry.target);
        if (ctrl) ctrl.onVisible();
      }
    },
    { root: scroller, rootMargin: '600px 0px', threshold: 0 }
  );
  for (const ctrl of activeMermaidViews) {
    if (ctrl.dom && ctrl.dom.isConnected && !ctrl.hasRendered) {
      mermaidObserver.observe(ctrl.dom);
    }
  }
  return mermaidObserver;
}

export async function waitForPendingMermaidRenders() {
  for (const ctrl of Array.from(activeMermaidViews)) {
    try { ctrl.forceRenderIfDeferred(); } catch {}
  }
  for (const flush of Array.from(scheduledMermaidFlushes)) {
    try { flush(); } catch {}
  }
  if (pendingMermaidRenders.size === 0) return;
  await Promise.race([
    Promise.allSettled(Array.from(pendingMermaidRenders)),
    new Promise((r) => setTimeout(r, 4000))
  ]);
}

export function configureMermaidTheme(appTheme) {
  currentMermaidTheme = appTheme === 'night' ? 'dark' : 'default';
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: currentMermaidTheme,
    fontFamily: '"Segoe UI", "Microsoft YaHei", sans-serif'
  });
  for (const ctrl of activeMermaidViews) {
    ctrl.onThemeChanged();
  }
}

configureMermaidTheme('github');

export const MermaidBlock = Node.create({
  name: 'mermaidBlock',
  group: 'block',
  atom: true,
  selectable: true,
  defining: true,

  addAttributes() {
    return {
      code: {
        default: 'graph LR\n  A[开始] --> B[结束]',
        parseHTML: (el) => el.getAttribute('data-code') || el.textContent || '',
        renderHTML: (attrs) => ({ 'data-code': attrs.code })
      }
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="mermaid-block"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-type': 'mermaid-block', class: 'mermaid-block-node' }, HTMLAttributes)];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;
      let isEditing = false;
      let outsideListenerActive = false;
      let renderTimer = null;
      let renderSeq = 0;
      let destroyed = false;
      let lastScheduledCode = null;

      const wrapper = document.createElement('div');
      wrapper.className = 'mermaid-block-node';
      wrapper.contentEditable = 'false';

      const editorBox = document.createElement('div');
      editorBox.className = 'mermaid-editor-box hidden';
      editorBox.innerHTML = `
        <div class="mermaid-editor-header">
          <span>Mermaid 图表源码</span>
          <div style="display:flex;gap:8px;align-items:center;">
            <button type="button" class="mermaid-to-code-btn">转为普通代码块</button>
            <span class="block-math-hint">Ctrl+Enter 完成</span>
          </div>
        </div>
        <textarea class="mermaid-textarea" rows="5" spellcheck="false"></textarea>
      `;

      const textarea = editorBox.querySelector('textarea');
      const toCodeBtn = editorBox.querySelector('.mermaid-to-code-btn');
      const preview = document.createElement('div');
      preview.className = 'mermaid-preview';

      wrapper.appendChild(editorBox);
      wrapper.appendChild(preview);

      const autoResize = () => {
        textarea.style.height = 'auto';
        textarea.style.height = `${Math.max(84, textarea.scrollHeight)}px`;
      };

      let ctrl = null;

      const renderDiagram = async (code) => {
        if (ctrl && !ctrl.hasRendered) {
          ctrl.hasRendered = true;
          if (mermaidObserver) mermaidObserver.unobserve(wrapper);
        }
        const mySeq = ++renderSeq;
        const trimmed = (code || '').trim();
        if (!trimmed) {
          preview.innerHTML = '';
          const emptyEl = document.createElement('div');
          emptyEl.className = 'mermaid-empty';
          emptyEl.textContent = '点击编辑 Mermaid 图表代码';
          preview.appendChild(emptyEl);
          return;
        }
        const id = `marky-mermaid-${++mermaidCounter}`;
        const task = (async () => {
          try {
            const { svg } = await mermaid.render(id, trimmed);
            if (destroyed || mySeq !== renderSeq) return;
            preview.innerHTML = svg;
          } catch (err) {
            const temp = document.getElementById(`d${id}`);
            if (temp) temp.remove();
            if (destroyed || mySeq !== renderSeq) return;
            preview.innerHTML = '';
            const errEl = document.createElement('div');
            errEl.className = 'mermaid-error';
            errEl.textContent = `Mermaid 语法提示：${String(err?.message || err).slice(0, 180)}`;
            preview.appendChild(errEl);
          }
        })();
        pendingMermaidRenders.add(task);
        try {
          await task;
        } finally {
          pendingMermaidRenders.delete(task);
        }
      };

      let pendingFlush = null;

      const clearScheduledRender = () => {
        if (renderTimer) {
          clearTimeout(renderTimer);
          renderTimer = null;
        }
        if (pendingFlush) {
          scheduledMermaidFlushes.delete(pendingFlush);
          pendingFlush = null;
        }
      };

      const scheduleRender = (code) => {
        lastScheduledCode = code;
        clearScheduledRender();
        const runNow = () => {
          clearScheduledRender();
          if (!destroyed) renderDiagram(code);
        };
        pendingFlush = runNow;
        scheduledMermaidFlushes.add(runNow);
        renderTimer = setTimeout(runNow, 200);
      };

      const syncView = () => {
        editorBox.classList.toggle('hidden', !isEditing);
        wrapper.classList.toggle('is-editing', isEditing);
        textarea.value = currentNode.attrs.code || '';
        if (isEditing) {
          requestAnimationFrame(() => {
            autoResize();
            textarea.focus();
          });
        }
      };

      const commitCode = (val) => {
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos === null || pos === undefined) return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, {
            ...currentNode.attrs,
            code: val
          })
        );
      };

      toCodeBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos === null || pos === undefined) return;
        const codeText = currentNode.attrs.code || '';
        const cb = editor.schema.nodes.codeBlock?.create(
          { language: 'text' },
          codeText ? editor.schema.text(codeText) : null
        );
        if (cb) {
          editor.view.dispatch(editor.state.tr.replaceWith(pos, pos + currentNode.nodeSize, cb));
          editor.commands.focus();
        }
      });

      textarea.addEventListener('input', () => {
        autoResize();
        lastScheduledCode = textarea.value;
        commitCode(textarea.value);
        scheduleRender(textarea.value);
      });

      textarea.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
          e.preventDefault();
          isEditing = false;
          syncView();
          editor.commands.focus();
        } else if (e.key === 'Tab') {
          e.preventDefault();
          const start = textarea.selectionStart;
          const end = textarea.selectionEnd;
          textarea.value = `${textarea.value.slice(0, start)}  ${textarea.value.slice(end)}`;
          textarea.selectionStart = textarea.selectionEnd = start + 2;
          lastScheduledCode = textarea.value;
          commitCode(textarea.value);
          scheduleRender(textarea.value);
        }
      });

      const onOutsideClick = (e) => {
        if (isEditing && !wrapper.contains(e.target)) {
          setEditing(false);
        }
      };

      const setEditing = (next) => {
        isEditing = Boolean(next);
        if (isEditing && ctrl && !ctrl.hasRendered) {
          renderDiagram(currentNode.attrs.code);
        }
        if (isEditing && !outsideListenerActive) {
          document.addEventListener('mousedown', onOutsideClick, true);
          outsideListenerActive = true;
        } else if (!isEditing && outsideListenerActive) {
          document.removeEventListener('mousedown', onOutsideClick, true);
          outsideListenerActive = false;
        }
        syncView();
      };

      preview.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setEditing(true);
      });

      ctrl = {
        dom: wrapper,
        hasRendered: false,
        onVisible() {
          if (destroyed || this.hasRendered) return;
          renderDiagram(currentNode.attrs.code);
        },
        forceRenderIfDeferred() {
          if (destroyed || this.hasRendered) return;
          renderDiagram(currentNode.attrs.code);
        },
        onThemeChanged() {
          if (!destroyed && this.hasRendered) {
            renderDiagram(currentNode.attrs.code);
          }
        }
      };

      mermaidByDom.set(wrapper, ctrl);
      activeMermaidViews.add(ctrl);
      const obs = getMermaidObserver();
      if (obs) {
        preview.innerHTML = '<div class="mermaid-empty">Mermaid 图表加载中…</div>';
        obs.observe(wrapper);
      } else {
        ctrl.hasRendered = true;
        renderDiagram(currentNode.attrs.code);
      }

      return {
        dom: wrapper,
        update(updatedNode) {
          if (updatedNode.type.name !== 'mermaidBlock') return false;
          const newCode = updatedNode.attrs.code || '';
          const changed = newCode !== currentNode.attrs.code;
          currentNode = updatedNode;
          if (document.activeElement !== textarea) {
            textarea.value = newCode;
          }
          if (changed && newCode !== lastScheduledCode && ctrl.hasRendered) {
            clearScheduledRender();
            lastScheduledCode = newCode;
            renderDiagram(newCode);
          }
          return true;
        },
        stopEvent(event) {
          return wrapper.contains(event.target);
        },
        ignoreMutation() {
          return true;
        },
        destroy() {
          destroyed = true;
          clearScheduledRender();
          activeMermaidViews.delete(ctrl);
          if (mermaidObserver) mermaidObserver.unobserve(wrapper);
          if (outsideListenerActive) {
            document.removeEventListener('mousedown', onOutsideClick, true);
            outsideListenerActive = false;
          }
        }
      };
    };
  }
});
