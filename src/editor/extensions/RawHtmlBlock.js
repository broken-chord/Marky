import { Node, mergeAttributes } from '@tiptap/core';
import { resolveImageDisplaySrc } from './TyporaImage.js';

const ALLOWED_TAGS = new Set([
  'A', 'ABBR', 'ASIDE', 'B', 'BLOCKQUOTE', 'BR', 'CAPTION', 'CENTER', 'CITE', 'CODE',
  'COL', 'COLGROUP', 'DD', 'DEL', 'DETAILS', 'DFN', 'DIV', 'DL', 'DT', 'EM', 'FIGCAPTION',
  'FIGURE', 'FONT', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HR', 'I', 'IMG', 'INS', 'KBD',
  'LI', 'MARK', 'OL', 'P', 'PRE', 'Q', 'RP', 'RT', 'RUBY', 'S', 'SAMP', 'SECTION',
  'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUMMARY', 'SUP', 'TABLE', 'TBODY', 'TD', 'TFOOT',
  'TH', 'THEAD', 'TIME', 'TR', 'U', 'UL', 'VAR'
]);

const DROP_WITH_CONTENT_TAGS = new Set([
  'SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'APPLET', 'TEMPLATE', 'NOSCRIPT',
  'SVG', 'MATH', 'LINK', 'META', 'BASE', 'FORM', 'INPUT', 'BUTTON', 'TEXTAREA', 'SELECT',
  'OPTION', 'DIALOG', 'AUDIO', 'VIDEO', 'SOURCE', 'TRACK', 'CANVAS', 'PORTAL'
]);

const GLOBAL_ATTRS = new Set(['title', 'dir', 'lang', 'align', 'style']);
const TAG_ATTRS = {
  A: new Set(['href', 'target']),
  IMG: new Set(['src', 'alt', 'width', 'height']),
  FONT: new Set(['color', 'size', 'face']),
  TD: new Set(['colspan', 'rowspan', 'valign', 'width']),
  TH: new Set(['colspan', 'rowspan', 'valign', 'width', 'scope']),
  COL: new Set(['span', 'width']),
  COLGROUP: new Set(['span']),
  DETAILS: new Set(['open']),
  OL: new Set(['start', 'type'])
};

const ALLOWED_CSS_PROPS = new Set([
  'color', 'background-color', 'font-size', 'font-weight', 'font-style',
  'text-align', 'text-decoration', 'vertical-align', 'width', 'max-width',
  'height', 'max-height', 'zoom', 'margin', 'margin-top', 'margin-bottom',
  'margin-left', 'margin-right', 'padding', 'padding-top', 'padding-bottom',
  'padding-left', 'padding-right', 'border', 'border-collapse', 'border-radius',
  'display', 'line-height', 'white-space'
]);

export function isSafeUri(val, allowImageData = false) {
  // Strip ASCII control characters & whitespace before protocol check to defeat java&#x09;script: obfuscation
  const cleaned = String(val || '').replace(/[\u0000-\u001f\u007f\s]+/g, '');
  if (!cleaned) return false;
  // Block protocol-relative (//host), UNC (\\host), and mixed slash/backslash (/\host, \/host) network paths
  if (/^[\\/]{2}/.test(cleaned)) return false;
  if (/^(?:#|\/|\.\.?\/|[a-zA-Z]:[\\/])/.test(cleaned)) return true;
  if (/^(?:https?:|mailto:|marky-local:)/i.test(cleaned)) return true;
  if (allowImageData && /^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,/i.test(cleaned)) return true;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(cleaned)) return true;
  return false;
}

export function sanitizeInlineStyle(rawStyle) {
  const safeDecls = [];
  for (const part of String(rawStyle || '').split(';')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const prop = part.slice(0, idx).trim().toLowerCase();
    const val = part.slice(idx + 1).trim();
    if (!ALLOWED_CSS_PROPS.has(prop) || !val) continue;
    // Block CSS url(), expression(), @import, and overlay/UI hijacking values
    if (/url\s*\(|expression\s*\(|javascript:|@import|behavior\s*:/i.test(val)) continue;
    if (prop === 'display' && !/^(?:block|inline|inline-block|table|table-cell|flex|none)$/i.test(val)) continue;
    safeDecls.push(`${prop}: ${val}`);
  }
  return safeDecls.join('; ');
}

function sanitizeNodeTree(sourceNode, targetDoc) {
  if (sourceNode.nodeType === 3) {
    return targetDoc.createTextNode(sourceNode.nodeValue || '');
  }
  if (sourceNode.nodeType !== 1) return null;

  const tag = sourceNode.tagName.toUpperCase();
  if (DROP_WITH_CONTENT_TAGS.has(tag)) return null;

  if (!ALLOWED_TAGS.has(tag)) {
    const frag = targetDoc.createDocumentFragment();
    for (const child of Array.from(sourceNode.childNodes)) {
      const cleanChild = sanitizeNodeTree(child, targetDoc);
      if (cleanChild) frag.appendChild(cleanChild);
    }
    return frag;
  }

  const cleanEl = targetDoc.createElement(tag.toLowerCase());
  const allowedForTag = TAG_ATTRS[tag];
  for (const attr of Array.from(sourceNode.attributes)) {
    const name = attr.name.toLowerCase();
    const val = attr.value;
    if (!GLOBAL_ATTRS.has(name) && !(allowedForTag && allowedForTag.has(name))) continue;

    if (name === 'style') {
      const safeCss = sanitizeInlineStyle(val);
      if (safeCss) cleanEl.setAttribute('style', safeCss);
      continue;
    }
    if (name === 'href') {
      if (isSafeUri(val, false)) {
        cleanEl.setAttribute('href', val.trim());
        cleanEl.setAttribute('rel', 'noopener noreferrer');
      }
      continue;
    }
    if (name === 'src' && tag === 'IMG') {
      const trimmed = val.trim();
      if (isSafeUri(trimmed, true)) {
        if (!/^(https?:|data:|blob:|marky-local:)/i.test(trimmed)) {
          cleanEl.setAttribute('data-raw-src', trimmed);
          cleanEl.setAttribute('src', resolveImageDisplaySrc(trimmed));
        } else {
          cleanEl.setAttribute('src', trimmed);
        }
        cleanEl.setAttribute('loading', 'lazy');
        cleanEl.setAttribute('decoding', 'async');
      }
      continue;
    }
    cleanEl.setAttribute(name, val);
  }

  for (const child of Array.from(sourceNode.childNodes)) {
    const cleanChild = sanitizeNodeTree(child, targetDoc);
    if (cleanChild) cleanEl.appendChild(cleanChild);
  }
  return cleanEl;
}

// Strict allowlist sanitizer for safe in-editor preview of preserved raw HTML blocks
export function sanitizePreviewHtml(rawHtml) {
  const parser = new DOMParser();
  const srcDoc = parser.parseFromString(rawHtml || '', 'text/html');
  const outDoc = document.implementation.createHTMLDocument('');
  for (const child of Array.from(srcDoc.body.childNodes)) {
    const clean = sanitizeNodeTree(child, outDoc);
    if (clean) outDoc.body.appendChild(clean);
  }
  return outDoc.body.innerHTML;
}

export const RawHtmlBlock = Node.create({
  name: 'rawHtmlBlock',
  group: 'block',
  atom: true,
  selectable: true,
  defining: true,

  addAttributes() {
    return {
      raw: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-html') || el.textContent || '',
        renderHTML: (attrs) => ({ 'data-html': attrs.raw })
      }
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="raw-html-block"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes({ 'data-type': 'raw-html-block', class: 'raw-html-block-node' }, HTMLAttributes)];
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;
      let isEditing = false;
      let lastRenderedRaw = null;
      let outsideListenerActive = false;

      const wrapper = document.createElement('div');
      wrapper.className = 'raw-html-block-node';
      wrapper.contentEditable = 'false';

      const editorBox = document.createElement('div');
      editorBox.className = 'raw-html-editor hidden';
      editorBox.innerHTML = `
        <div class="mermaid-editor-header">
          <span>HTML / 脚注原始块（无损保留）</span>
          <span class="block-math-hint">Ctrl+Enter 或点击外部完成</span>
        </div>
        <textarea class="mermaid-textarea" rows="4" spellcheck="false"></textarea>
      `;
      const textarea = editorBox.querySelector('textarea');

      const preview = document.createElement('div');
      preview.className = 'raw-html-preview';

      wrapper.appendChild(editorBox);
      wrapper.appendChild(preview);

      const renderPreview = (raw, force = false) => {
        if (!force && raw === lastRenderedRaw) return;
        lastRenderedRaw = raw;
        const trimmed = (raw || '').trim();
        if (!trimmed) {
          preview.innerHTML = '';
          const span = document.createElement('span');
          span.className = 'raw-html-comment';
          span.textContent = '（空 HTML 块）';
          preview.appendChild(span);
          return;
        }
        if (/^<!--[\s\S]*-->$/.test(trimmed)) {
          preview.innerHTML = '';
          const span = document.createElement('span');
          span.className = 'raw-html-comment';
          span.textContent = trimmed;
          preview.appendChild(span);
          return;
        }
        if (/^\[\^[^\]]+\]:/.test(trimmed)) {
          preview.innerHTML = '';
          const div = document.createElement('div');
          div.className = 'raw-footnote-def';
          div.textContent = trimmed;
          preview.appendChild(div);
          return;
        }
        preview.innerHTML = sanitizePreviewHtml(trimmed);
      };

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

      const syncView = () => {
        editorBox.classList.toggle('hidden', !isEditing);
        textarea.value = currentNode.attrs.raw || '';
        renderPreview(currentNode.attrs.raw);
        if (isEditing) {
          requestAnimationFrame(() => {
            textarea.style.height = 'auto';
            textarea.style.height = `${Math.max(72, textarea.scrollHeight)}px`;
            textarea.focus();
          });
        }
      };

      const commitRaw = (val) => {
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos === null || pos === undefined) return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, {
            ...currentNode.attrs,
            raw: val
          })
        );
      };

      textarea.addEventListener('input', () => {
        textarea.style.height = 'auto';
        textarea.style.height = `${Math.max(72, textarea.scrollHeight)}px`;
        commitRaw(textarea.value);
        renderPreview(textarea.value);
      });

      textarea.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
          e.preventDefault();
          setEditing(false);
          editor.commands.focus();
        }
      });

      preview.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        setEditing(true);
      });

      syncView();

      return {
        dom: wrapper,
        update(updatedNode) {
          if (updatedNode.type.name !== 'rawHtmlBlock') return false;
          const prevRaw = currentNode.attrs.raw;
          currentNode = updatedNode;
          if (document.activeElement !== textarea) {
            textarea.value = updatedNode.attrs.raw || '';
          }
          if (updatedNode.attrs.raw !== prevRaw) {
            renderPreview(updatedNode.attrs.raw);
          }
          return true;
        },
        stopEvent(event) {
          return isEditing || wrapper.contains(event.target);
        },
        ignoreMutation() {
          return true;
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
