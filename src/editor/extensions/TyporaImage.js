import Image from '@tiptap/extension-image';

let currentDocDir = '';

// ==================== Viewport-Virtualized Image Pool & Memory Budget ====================
// Prevents massive image-heavy notes (e.g. 500+ PNG screenshots = 150+ MB on disk / 3+ GB decoded)
// from decoding all bitmaps at once and freezing the system.
const MAX_CONCURRENT_IMAGE_LOADS = 4;
const MAX_LOADED_IMAGES = 48;
const MAX_DIM_CACHE_ENTRIES = 2000;

const activeImageViews = new Set();
const loadedImageLru = new Set();
const pendingLoadQueue = [];
const pendingLoadSet = new Set();
const imageDimCache = new Map(); // resolvedSrc -> { w, h, displayH, displayW }

let activeLoadCount = 0;
let evictionSuspendedCount = 0;
let sharedObserver = null;
let sharedObserverRoot = null;
const viewByElement = new WeakMap();

function rememberImageDims(src, dims) {
  if (!src || !dims) return;
  if (imageDimCache.has(src)) imageDimCache.delete(src);
  else if (imageDimCache.size >= MAX_DIM_CACHE_ENTRIES) {
    const oldest = imageDimCache.keys().next().value;
    if (oldest !== undefined) imageDimCache.delete(oldest);
  }
  imageDimCache.set(src, dims);
}

function getSharedImageObserver() {
  if (typeof IntersectionObserver === 'undefined' || typeof document === 'undefined') return null;
  const scroller = document.getElementById('editor-scroller') || null;
  if (sharedObserver && sharedObserverRoot === scroller) return sharedObserver;
  if (sharedObserver) {
    sharedObserver.disconnect();
    sharedObserver = null;
  }
  sharedObserverRoot = scroller;
  sharedObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const ctrl = viewByElement.get(entry.target);
        if (ctrl) ctrl.onIntersect(entry.isIntersecting);
      }
    },
    {
      root: scroller,
      rootMargin: '900px 0px',
      threshold: 0
    }
  );
  // Re-observe any active views if scroller root initialized late
  for (const ctrl of activeImageViews) {
    if (ctrl.wrap && ctrl.wrap.isConnected) {
      sharedObserver.observe(ctrl.wrap);
    }
  }
  return sharedObserver;
}

function removeFromPendingQueue(ctrl) {
  if (!pendingLoadSet.has(ctrl)) return;
  pendingLoadSet.delete(ctrl);
  const idx = pendingLoadQueue.indexOf(ctrl);
  if (idx >= 0) pendingLoadQueue.splice(idx, 1);
}

function enqueueImageLoad(ctrl) {
  if (ctrl.destroyed || ctrl.state === 'loading' || ctrl.state === 'loaded') return;
  if (pendingLoadSet.has(ctrl)) {
    // Bump to end (LIFO priority so the user's current viewport loads first after fast jumps)
    const idx = pendingLoadQueue.indexOf(ctrl);
    if (idx >= 0) {
      pendingLoadQueue.splice(idx, 1);
      pendingLoadQueue.push(ctrl);
    }
    return;
  }
  pendingLoadSet.add(ctrl);
  pendingLoadQueue.push(ctrl);
  ctrl.setState('queued');
  pumpImageQueue();
}

function pumpImageQueue() {
  const limit = evictionSuspendedCount > 0 ? 8 : MAX_CONCURRENT_IMAGE_LOADS;
  while (activeLoadCount < limit && pendingLoadQueue.length > 0) {
    // LIFO: prioritize the most recently entered viewport images (e.g. after jumping via Outline)
    const ctrl = pendingLoadQueue.pop();
    pendingLoadSet.delete(ctrl);
    if (!ctrl || ctrl.destroyed) continue;
    if (evictionSuspendedCount === 0 && !ctrl.isIntersecting && typeof IntersectionObserver !== 'undefined') {
      ctrl.setState(ctrl.wasEverLoaded ? 'evicted' : 'pending');
      continue;
    }
    ctrl.startLoad();
  }
}

function touchLoadedImage(ctrl) {
  loadedImageLru.delete(ctrl);
  loadedImageLru.add(ctrl);
  enforceImageMemoryBudget();
}

function enforceImageMemoryBudget() {
  if (evictionSuspendedCount > 0 || loadedImageLru.size <= MAX_LOADED_IMAGES) return;
  for (const ctrl of Array.from(loadedImageLru)) {
    if (loadedImageLru.size <= MAX_LOADED_IMAGES) break;
    if (ctrl.isIntersecting || ctrl.state !== 'loaded') continue;
    ctrl.evictBitmap();
    loadedImageLru.delete(ctrl);
  }
}

export async function ensureAllImagesLoaded({ timeoutMs = 15000 } = {}) {
  evictionSuspendedCount++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseAllImagesHold();
  };
  try {
    const views = Array.from(activeImageViews);
    const waiters = [];
    for (const ctrl of views) {
      if (ctrl.destroyed || !ctrl.resolvedSrc) continue;
      if (ctrl.state === 'loaded' || ctrl.state === 'error') continue;
      waiters.push(ctrl.waitUntilSettled());
      enqueueImageLoad(ctrl);
    }
    pumpImageQueue();
    if (waiters.length > 0) {
      await Promise.race([
        Promise.allSettled(waiters),
        new Promise((r) => setTimeout(r, timeoutMs))
      ]);
    }
    return release;
  } catch (err) {
    release();
    throw err;
  }
}

export function releaseAllImagesHold() {
  evictionSuspendedCount = Math.max(0, evictionSuspendedCount - 1);
  if (evictionSuspendedCount === 0) {
    // Prune any off-screen images that were queued only for export/print before enforcing budget
    if (typeof IntersectionObserver !== 'undefined') {
      for (let i = pendingLoadQueue.length - 1; i >= 0; i--) {
        const ctrl = pendingLoadQueue[i];
        if (!ctrl.isIntersecting) {
          pendingLoadQueue.splice(i, 1);
          pendingLoadSet.delete(ctrl);
          if (!ctrl.destroyed && ctrl.state === 'queued') {
            ctrl.setState(ctrl.wasEverLoaded ? 'evicted' : 'pending');
          }
          ctrl.notifySettled?.();
        }
      }
    }
    enforceImageMemoryBudget();
  }
}

export function getImagePoolStats() {
  return {
    activeViews: activeImageViews.size,
    loadedInMemory: loadedImageLru.size,
    queued: pendingLoadQueue.length,
    loading: activeLoadCount,
    maxLoadedBudget: MAX_LOADED_IMAGES,
    maxConcurrency: MAX_CONCURRENT_IMAGE_LOADS
  };
}

export function setCurrentDocumentDir(docPath) {
  const prev = currentDocDir;
  if (!docPath) {
    currentDocDir = '';
  } else {
    const idx = Math.max(docPath.lastIndexOf('\\'), docPath.lastIndexOf('/'));
    currentDocDir = idx >= 0 ? docPath.slice(0, idx) : '';
  }
  if (prev !== currentDocDir) {
    for (const ctrl of activeImageViews) {
      ctrl.onDocDirChanged();
    }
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
      let loadToken = 0;
      let activeDragCleanup = null;
      let controlsBuilt = false;
      let resizeHandle = null;
      let zoomControls = null;
      let caption = null;
      let settleResolvers = [];

      const wrap = document.createElement('span');
      wrap.className = 'typora-image-wrap';
      wrap.contentEditable = 'false';

      const img = document.createElement('img');
      img.className = 'typora-image';
      img.decoding = 'async';
      wrap.appendChild(img);

      const notifySettled = () => {
        if (settleResolvers.length === 0) return;
        const list = settleResolvers;
        settleResolvers = [];
        for (const fn of list) fn();
      };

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

      const syncZoomButtons = () => {
        if (!zoomControls) return;
        const zoom = currentNode.attrs.zoom || 100;
        zoomControls.querySelectorAll('button').forEach((b) => {
          b.classList.toggle('active', zoom === parseInt(b.dataset.zoom, 10));
        });
      };

      // Lazily build hover resize handle & 6 zoom buttons ONLY when the user actually hovers/interacts
      // with this image — avoids creating 5,000+ idle DOM nodes on image-heavy documents!
      const ensureHoverControls = () => {
        if (controlsBuilt) return;
        controlsBuilt = true;

        resizeHandle = document.createElement('span');
        resizeHandle.className = 'typora-image-resizer';
        resizeHandle.title = '拖动缩放图片大小';
        resizeHandle.addEventListener('mousedown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (activeDragCleanup) activeDragCleanup();
          const startX = e.clientX;
          const naturalW = img.naturalWidth || img.getBoundingClientRect().width || 400;
          const startZoom = currentNode.attrs.zoom || 100;
          const startDisplayW = img.getBoundingClientRect().width || (naturalW * startZoom) / 100;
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

        zoomControls = document.createElement('span');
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

        wrap.appendChild(resizeHandle);
        wrap.appendChild(zoomControls);
        syncZoomButtons();
      };

      const ensureCaption = () => {
        if (caption) return caption;
        caption = document.createElement('span');
        caption.className = 'typora-image-broken hidden';
        wrap.appendChild(caption);
        return caption;
      };

      const dimCacheKey = (resolvedSrc, attrs) =>
        `${resolvedSrc}|z:${attrs.zoom || 100}|w:${attrs.width || ''}|h:${attrs.height || ''}`;

      const parsePixelAttr = (val) => {
        if (!val) return 0;
        const m = String(val).trim().match(/^(\d+(?:\.\d+)?)(?:px)?$/i);
        return m ? Math.round(parseFloat(m[1])) : 0;
      };

      const applyPlaceholderSize = (resolvedSrc, attrs) => {
        const key = resolvedSrc ? dimCacheKey(resolvedSrc, attrs) : '';
        const cached = key ? imageDimCache.get(key) : null;
        if (cached && cached.displayH > 0) {
          wrap.style.minHeight = `${cached.displayH}px`;
          wrap.style.minWidth = `${Math.max(12, cached.displayW || 120)}px`;
          return;
        }
        const hAttr = parsePixelAttr(attrs.height);
        const wAttr = parsePixelAttr(attrs.width);
        wrap.style.minHeight = hAttr > 0 ? `${hAttr}px` : '140px';
        wrap.style.minWidth = wAttr > 0 ? `${wAttr}px` : '220px';
      };

      const clearPlaceholderSize = () => {
        wrap.style.minHeight = '';
        wrap.style.minWidth = '';
      };

      const ctrl = {
        wrap,
        destroyed: false,
        isIntersecting: false,
        wasEverLoaded: false,
        state: 'pending', // 'pending' | 'queued' | 'loading' | 'loaded' | 'evicted' | 'error'
        resolvedSrc: '',
        notifySettled,

        setState(next) {
          this.state = next;
          wrap.dataset.imgState = next;
        },

        waitUntilSettled() {
          if (this.state === 'loaded' || this.state === 'error' || this.destroyed) {
            return Promise.resolve();
          }
          return new Promise((resolve) => settleResolvers.push(resolve));
        },

        startLoad() {
          if (this.destroyed) return;
          if (!this.resolvedSrc) {
            this.markError();
            return;
          }
          const myToken = ++loadToken;
          activeLoadCount++;
          this.setState('loading');
          if (caption) caption.classList.add('hidden');
          img.classList.remove('hidden');

          const finish = (ok) => {
            if (myToken !== loadToken) return;
            activeLoadCount = Math.max(0, activeLoadCount - 1);
            if (this.destroyed) {
              pumpImageQueue();
              notifySettled();
              return;
            }
            if (ok) {
              this.wasEverLoaded = true;
              clearPlaceholderSize();
              this.setState('loaded');
              const rect = img.getBoundingClientRect();
              if (rect.width > 0 && rect.height > 0) {
                rememberImageDims(dimCacheKey(this.resolvedSrc, currentNode.attrs), {
                  w: img.naturalWidth || 0,
                  h: img.naturalHeight || 0,
                  displayW: Math.round(rect.width),
                  displayH: Math.round(rect.height)
                });
              }
              touchLoadedImage(this);
            } else {
              this.markError();
            }
            notifySettled();
            pumpImageQueue();
          };

          img.onload = () => {
            if (myToken !== loadToken || this.destroyed) return;
            if (typeof img.decode === 'function') {
              img.decode().catch(() => {}).finally(() => finish(true));
            } else {
              finish(true);
            }
          };
          img.onerror = () => finish(false);
          img.src = this.resolvedSrc;
        },

        markError() {
          clearPlaceholderSize();
          img.classList.add('hidden');
          const cap = ensureCaption();
          cap.textContent = `🖼 图片未找到：${currentNode.attrs.src || '(空路径)'}`;
          cap.classList.remove('hidden');
          this.setState('error');
          notifySettled();
        },

        evictBitmap() {
          if (this.state !== 'loaded' || this.destroyed) return;
          const rect = img.getBoundingClientRect();
          const key = dimCacheKey(this.resolvedSrc, currentNode.attrs);
          const prev = imageDimCache.get(key);
          const lockedH = Math.max(12, Math.round(rect.height) || prev?.displayH || 140);
          const lockedW = Math.max(12, Math.round(rect.width) || prev?.displayW || 220);
          if (rect.width > 0 && rect.height > 0) {
            rememberImageDims(key, {
              w: img.naturalWidth || 0,
              h: img.naturalHeight || 0,
              displayW: lockedW,
              displayH: lockedH
            });
          }
          wrap.style.minHeight = `${lockedH}px`;
          wrap.style.minWidth = `${lockedW}px`;
          loadToken++;
          img.onload = null;
          img.onerror = null;
          img.removeAttribute('src');
          this.setState('evicted');
        },

        onIntersect(intersecting) {
          this.isIntersecting = intersecting;
          if (this.destroyed) return;
          if (intersecting) {
            if (this.state === 'pending' || this.state === 'evicted') {
              enqueueImageLoad(this);
            } else if (this.state === 'loaded') {
              touchLoadedImage(this);
            }
          } else if (this.state === 'queued' && evictionSuspendedCount === 0) {
            removeFromPendingQueue(this);
            this.setState(this.wasEverLoaded ? 'evicted' : 'pending');
          }
        },

        onDocDirChanged() {
          // Naturally re-resolves relative paths without forcing reload on https/data/blob/absolute paths
          updateImg(currentNode);
        }
      };

      const updateImg = (n) => {
        const rawSrc = n.attrs.src || '';
        img.setAttribute('data-raw-src', rawSrc);
        const resolved = resolveImageDisplaySrc(rawSrc);

        img.alt = n.attrs.alt || '';
        if (n.attrs.title) img.title = n.attrs.title;
        else img.removeAttribute('title');

        const zoom = n.attrs.zoom;
        img.style.zoom = zoom && zoom !== 100 ? `${zoom}%` : '';
        if (n.attrs.width) img.style.width = /^\d+$/.test(n.attrs.width) ? `${n.attrs.width}px` : n.attrs.width;
        else img.style.width = '';
        if (n.attrs.height) img.style.height = /^\d+$/.test(n.attrs.height) ? `${n.attrs.height}px` : n.attrs.height;
        else img.style.height = '';
        syncZoomButtons();

        if (resolved !== ctrl.resolvedSrc) {
          const wasLoading = ctrl.state === 'loading';
          loadToken++;
          img.onload = null;
          img.onerror = null;
          removeFromPendingQueue(ctrl);
          loadedImageLru.delete(ctrl);
          ctrl.resolvedSrc = resolved;
          ctrl.wasEverLoaded = false;
          if (wasLoading) {
            activeLoadCount = Math.max(0, activeLoadCount - 1);
          }

          if (!resolved) {
            ctrl.markError();
            if (wasLoading) pumpImageQueue();
            return;
          }

          if (caption) caption.classList.add('hidden');
          img.classList.remove('hidden');
          img.removeAttribute('src');
          applyPlaceholderSize(resolved, n.attrs);
          ctrl.setState('pending');

          const obs = getSharedImageObserver();
          if (!obs || ctrl.isIntersecting || evictionSuspendedCount > 0) {
            enqueueImageLoad(ctrl);
          } else if (wasLoading) {
            pumpImageQueue();
          }
        } else if (ctrl.state === 'pending' || ctrl.state === 'evicted') {
          applyPlaceholderSize(resolved, n.attrs);
        }
      };

      wrap.addEventListener('mouseenter', ensureHoverControls, { passive: true });

      wrap.addEventListener('click', (e) => {
        if (resizeHandle?.contains(e.target) || zoomControls?.contains(e.target)) return;
        ensureHoverControls();
        const pos = typeof getPos === 'function' ? getPos() : null;
        if (pos !== null && pos !== undefined) {
          editor.commands.setNodeSelection(pos);
          editor.commands.focus();
        }
      });

      wrap.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        ensureHoverControls();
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
        ensureHoverControls();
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

      viewByElement.set(wrap, ctrl);
      activeImageViews.add(ctrl);
      const obs = getSharedImageObserver();
      if (obs) obs.observe(wrap);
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
          return Boolean(
            (resizeHandle && resizeHandle.contains(event.target)) ||
            (zoomControls && zoomControls.contains(event.target))
          );
        },
        ignoreMutation() {
          return true;
        },
        destroy() {
          ctrl.destroyed = true;
          if (activeDragCleanup) activeDragCleanup();
          if (ctrl.state === 'loading') {
            loadToken++;
            activeLoadCount = Math.max(0, activeLoadCount - 1);
            pumpImageQueue();
          }
          removeFromPendingQueue(ctrl);
          loadedImageLru.delete(ctrl);
          activeImageViews.delete(ctrl);
          if (sharedObserver) sharedObserver.unobserve(wrap);
          img.onload = null;
          img.onerror = null;
          img.removeAttribute('src');
          notifySettled();
        }
      };
    };
  }
});
