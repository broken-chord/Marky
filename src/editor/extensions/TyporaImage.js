import Image from '@tiptap/extension-image';

let currentDocDir = '';

export function setCurrentDocumentDir(docPath) {
  const prev = currentDocDir;
  if (!docPath) {
    currentDocDir = '';
  } else {
    const idx = Math.max(docPath.lastIndexOf('\\'), docPath.lastIndexOf('/'));
    currentDocDir = idx >= 0 ? docPath.slice(0, idx) : '';
  }
  if (prev !== currentDocDir) {
    window.dispatchEvent(new CustomEvent('marky-doc-dir-changed'));
  }
}

export function resolveImageDisplaySrc(rawSrc) {
  const trimmed = String(rawSrc || '').trim();
  if (!trimmed) return '';
  // Block protocol-relative (//host), UNC (\\host), and mixed slash/backslash (/\host, \/host) network paths
  if (/^[\\/]{2}/.test(trimmed)) return '';
  if (/^(?:https?:|data:|blob:|marky-local:)/i.test(trimmed)) {
    return trimmed;
  }

  let decoded = trimmed;
  if (/^file:/i.test(trimmed)) {
    // Reject file:// URIs with remote host authorities (e.g. file://attacker.com/share/x.png)
    try {
      const parsed = new URL(trimmed);
      if (parsed.hostname && parsed.hostname.toLowerCase() !== 'localhost') return '';
      decoded = decodeURIComponent(parsed.pathname || '').replace(/^\/([a-zA-Z]:[\\/])/, '$1');
    } catch {
      return '';
    }
  } else {
    try {
      decoded = decodeURIComponent(trimmed);
    } catch {
      decoded = trimmed;
    }
  }

  // Strip query parameters on local paths (Windows filenames cannot contain '?'), keeping '#' for folders like C#
  decoded = decoded.split('?')[0];
  if (/^[\\/]{2}/.test(decoded)) return '';
  // Reject unknown/unsafe URI schemes (anything with a scheme prefix that is not a Windows drive letter)
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded) && !/^[a-zA-Z]:[\\/]/.test(decoded)) {
    return '';
  }

  if (/^[a-zA-Z]:[\\/]/.test(decoded)) {
    return `marky-local://file?path=${encodeURIComponent(decoded.replace(/\//g, '\\'))}`;
  }

  if (currentDocDir) {
    const cleanRel = decoded.replace(/^\.\//, '').replace(/\//g, '\\');
    const parts = currentDocDir.replace(/\//g, '\\').split('\\');
    for (const seg of cleanRel.split('\\')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') {
        if (parts.length > 1) parts.pop();
      } else {
        parts.push(seg);
      }
    }
    const full = parts.join('\\');
    return `marky-local://file?path=${encodeURIComponent(full)}`;
  }

  // Untitled document with unresolved local/relative image path: never leak raw path into file:// renderer
  return '';
}

function parseZoomFromEl(el) {
  const style = el.getAttribute('style') || '';
  const zm = style.match(/zoom\s*:\s*(\d+(?:\.\d+)?)%/i);
  if (zm) return Math.round(parseFloat(zm[1]));
  const dataZoom = el.getAttribute('data-zoom');
  if (dataZoom) return parseInt(dataZoom, 10) || null;
  return null;
}

function parseCssDimension(el, prop) {
  const attrVal = el.getAttribute(prop);
  if (attrVal) return attrVal.trim();
  const style = el.getAttribute('style') || '';
  const re = new RegExp(`${prop}\\s*:\\s*([^;]+)`, 'i');
  const m = style.match(re);
  return m ? m[1].trim() : null;
}

export const TyporaImage = Image.extend({
  inline: true,
  group: 'inline',
  draggable: true,

  addAttributes() {
    return {
      ...this.parent?.(),
      zoom: {
        default: null,
        parseHTML: (el) => parseZoomFromEl(el),
        renderHTML: (attrs) => {
          if (!attrs.zoom || attrs.zoom === 100) return {};
          return {
            'data-zoom': String(attrs.zoom),
            style: `zoom:${attrs.zoom}%;`
          };
        }
      },
      width: {
        default: null,
        parseHTML: (el) => parseCssDimension(el, 'width'),
        renderHTML: (attrs) => (attrs.width ? { width: attrs.width } : {})
      },
      height: {
        default: null,
        parseHTML: (el) => parseCssDimension(el, 'height'),
        renderHTML: (attrs) => (attrs.height ? { height: attrs.height } : {})
      }
    };
  },

  addNodeView() {
    return ({ node, editor, getPos }) => {
      let currentNode = node;

      const wrap = document.createElement('span');
      wrap.className = 'typora-image-wrap';
      wrap.contentEditable = 'false';

      const img = document.createElement('img');
      img.className = 'typora-image';
      img.loading = 'lazy';
      img.decoding = 'async';
      let lastResolvedSrc = '';

      const caption = document.createElement('span');
      caption.className = 'typora-image-broken hidden';

      const resizeHandle = document.createElement('span');
      resizeHandle.className = 'typora-image-resizer';
      resizeHandle.title = '拖动缩放图片大小';

      const zoomControls = document.createElement('span');
      zoomControls.className = 'typora-image-zoom-bar';
      for (const pct of [25, 50, 75, 100, 125, 150]) {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = `${pct}%`;
        b.dataset.zoom = String(pct);
        b.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          setZoom(pct);
        });
        zoomControls.appendChild(b);
      }

      const setZoom = (pct) => {
        const clamped = Math.max(10, Math.min(300, Math.round(pct)));
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos === null || pos === undefined) return;
        editor.view.dispatch(
          editor.state.tr.setNodeMarkup(pos, undefined, {
            ...currentNode.attrs,
            zoom: clamped === 100 ? null : clamped,
            width: null,
            height: null
          })
        );
      };

      let activeDragCleanup = null;

      resizeHandle.addEventListener('mousedown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (activeDragCleanup) activeDragCleanup();
        const startX = e.clientX;
        const naturalW = img.naturalWidth || img.getBoundingClientRect().width || 400;
        const startZoom = currentNode.attrs.zoom || 100;
        const startDisplayW = img.getBoundingClientRect().width || (naturalW * startZoom) / 100;
        // Clear explicit width/height during drag so zoom preview matches final committed markup
        img.style.width = '';
        img.style.height = '';

        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const newDisplayW = Math.max(40, startDisplayW + dx);
          const pct = Math.max(10, Math.min(300, Math.round((newDisplayW / startDisplayW) * startZoom)));
          img.style.zoom = `${pct}%`;
        };
        const cleanup = () => {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          activeDragCleanup = null;
        };
        const onUp = (ev) => {
          cleanup();
          const dx = ev.clientX - startX;
          const newDisplayW = Math.max(40, startDisplayW + dx);
          const pct = Math.max(10, Math.min(300, Math.round((newDisplayW / startDisplayW) * startZoom)));
          setZoom(pct);
        };
        activeDragCleanup = cleanup;
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
      });

      const updateImg = (n) => {
        const rawSrc = n.attrs.src || '';
        img.setAttribute('data-raw-src', rawSrc);
        const resolved = resolveImageDisplaySrc(rawSrc);
        if (resolved !== lastResolvedSrc) {
          lastResolvedSrc = resolved;
          caption.classList.add('hidden');
          img.classList.remove('hidden');
          img.src = resolved;
        }
        img.alt = n.attrs.alt || '';
        if (n.attrs.title) img.title = n.attrs.title;
        else img.removeAttribute('title');

        const zoom = n.attrs.zoom;
        img.style.zoom = zoom && zoom !== 100 ? `${zoom}%` : '';
        if (n.attrs.width) img.style.width = /^\d+$/.test(n.attrs.width) ? `${n.attrs.width}px` : n.attrs.width;
        else img.style.width = '';
        if (n.attrs.height) img.style.height = /^\d+$/.test(n.attrs.height) ? `${n.attrs.height}px` : n.attrs.height;
        else img.style.height = '';

        zoomControls.querySelectorAll('button').forEach((b) => {
          const val = parseInt(b.dataset.zoom, 10);
          b.classList.toggle('active', (zoom || 100) === val);
        });
      };

      img.addEventListener('error', () => {
        img.classList.add('hidden');
        caption.textContent = `🖼 图片未找到：${currentNode.attrs.src || '(空路径)'}`;
        caption.classList.remove('hidden');
      });

      img.addEventListener('click', (e) => {
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos !== null && pos !== undefined) {
          editor.commands.setNodeSelection(pos);
          editor.commands.focus();
        }
      });

      wrap.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const posAtMenu = typeof getPos === 'function' ? getPos() : null;
        if (posAtMenu !== null && posAtMenu !== undefined) {
          editor.commands.setNodeSelection(posAtMenu);
        }
        window.dispatchEvent(new CustomEvent('marky-image-contextmenu', {
          detail: {
            x: e.clientX,
            y: e.clientY,
            src: currentNode.attrs.src || '',
            alt: currentNode.attrs.alt || '',
            zoom: currentNode.attrs.zoom || 100,
            width: currentNode.attrs.width || null,
            height: currentNode.attrs.height || null,
            imgEl: img,
            setZoom,
            onEdit: (newSrc, newAlt, newZoom) => {
              const pos = typeof getPos === 'function' ? getPos() : null;
              if (pos !== null && pos !== undefined && editor.state.doc.nodeAt(pos) === currentNode) {
                editor.view.dispatch(
                  editor.state.tr.setNodeMarkup(pos, undefined, {
                    ...currentNode.attrs,
                    src: newSrc,
                    alt: newAlt,
                    zoom: newZoom && newZoom !== 100 ? newZoom : null
                  })
                );
              }
            },
            onDelete: () => {
              const pos = typeof getPos === 'function' ? getPos() : null;
              if (pos !== null && pos !== undefined && editor.state.doc.nodeAt(pos) === currentNode) {
                editor.view.dispatch(editor.state.tr.delete(pos, pos + currentNode.nodeSize));
                editor.commands.focus();
              }
            }
          }
        }));
      });

      wrap.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        window.dispatchEvent(new CustomEvent('marky-edit-image', {
          detail: {
            src: currentNode.attrs.src || '',
            alt: currentNode.attrs.alt || '',
            zoom: currentNode.attrs.zoom || 100,
            onUpdate: (newSrc, newAlt, newZoom) => {
              const pos = typeof getPos === 'function' ? getPos() : null;
              if (pos !== null && pos !== undefined && editor.state.doc.nodeAt(pos) === currentNode) {
                editor.view.dispatch(
                  editor.state.tr.setNodeMarkup(pos, undefined, {
                    ...currentNode.attrs,
                    src: newSrc,
                    alt: newAlt,
                    zoom: newZoom && newZoom !== 100 ? newZoom : null
                  })
                );
              }
            }
          }
        }));
      });

      const onDirChanged = () => {
        lastResolvedSrc = '';
        updateImg(currentNode);
      };
      window.addEventListener('marky-doc-dir-changed', onDirChanged);

      wrap.appendChild(img);
      wrap.appendChild(caption);
      wrap.appendChild(resizeHandle);
      wrap.appendChild(zoomControls);
      updateImg(currentNode);

      return {
        dom: wrap,
        update(updatedNode) {
          if (updatedNode.type.name !== 'image') return false;
          currentNode = updatedNode;
          updateImg(updatedNode);
          return true;
        },
        stopEvent(event) {
          return resizeHandle.contains(event.target) || zoomControls.contains(event.target);
        },
        destroy() {
          if (activeDragCleanup) activeDragCleanup();
          window.removeEventListener('marky-doc-dir-changed', onDirChanged);
        }
      };
    };
  }
});
