import 'katex/dist/katex.min.css';
import './styles/themes.css';
import './styles/app.css';

import { EditorState, TextSelection } from '@tiptap/pm/state';
import { DOMParser as PMDOMParser } from '@tiptap/pm/model';
import {
  createTyporaEditor,
  applyTextColor,
  clearTextColor,
  setTableColumnAlignment,
  setFindHighlights
} from './editor/createEditor.js';
import { createSourceEditor } from './editor/sourceEditor.js';
import { configureMermaidTheme, waitForPendingMermaidRenders } from './editor/extensions/MermaidBlock.js';
import { flushAllBlockMathRenders } from './editor/extensions/BlockMath.js';
import { setCurrentDocumentDir, ensureAllImagesLoaded } from './editor/extensions/TyporaImage.js';
import { formatActiveCodeBlockAsTree, unformatActiveCodeBlockTree } from './editor/extensions/CodeBlockView.js';
import { formatBranchTreeText, listNodeToBranchTree } from './editor/branchTree.js';
import { buildOutlineTree, createOutlineCollapseState } from './editor/outlineTree.js';
import { markdownToHtml } from './markdown/parser.js';
import { docToMarkdown } from './markdown/serializer.js';
import { APP_NAME, PROTOCOL_SCHEME, DOCUMENT_EXT_RE, IMAGE_EXT_RE } from './shared/appMeta.js';

// ==================== App State ====================
let editor = null;
let sourceEditor = null;
let currentFilePath = null;
let currentDisplayName = null;
let currentFolderPath = null;
let currentFrontmatter = null;
let currentFileHash = null;
let currentEol = '\n';
let originalRawSource = '';
let hasWysiwygEdited = false;
let currentTheme = 'github';

// Revision-based dirty & save coordination (fixes D02, D03, D06, D07)
let docSessionId = 1;
let lastWysiwygSessionId = 1;
let docRevision = 0;
let savedRevision = 0;
let isDirty = false;
let isSourceMode = false;
let sourceEditedSinceToggle = false;
let suppressDirty = false;
let autoSaveEnabled = true;
let autoSavePausedForConflict = false;
let autoSaveTimer = null;
let draftTimer = null;
let isSaving = false;
let pendingSaveAfterCurrent = false;
let editorFontSize = 16;

let fileTreeData = [];
const expandedFolders = new Set();
let outlineHeadings = [];
let outlineTree = { roots: [], nodes: [] };
const outlineCollapseState = createOutlineCollapseState();
let lastOutlineFingerprint = '';
let outlineItemDomMap = new Map();
let prevActiveOutlineEl = null;
let prevAncestorOutlineEl = null;
let lastFocusedBlockEl = null;
let lastActiveOutlineIdx = -1;
let lastHighlightedOutlineIdx = -1;
let fileSwitchSeq = 0;
let outlineWordDebounce = null;
let wordCountCache = { revision: -1, mode: null, totalWords: 0, chars: 0, charsNoSpace: 0, lines: 0, readMins: 1 };
let findMatches = [];
let findIndex = -1;
let findCaseSensitive = false;
let findInputDebounce = null;
let activeModalCancel = null;
let statusTimer = null;
let lastColorActionTs = 0;
let draftDocKey = `win-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

// ==================== DOM References ====================
const sidebarEl = document.getElementById('sidebar');
const sidebarResizer = document.getElementById('sidebar-resizer');
const tabFiles = document.getElementById('tab-files');
const tabOutline = document.getElementById('tab-outline');
const panelFiles = document.getElementById('panel-files');
const panelOutline = document.getElementById('panel-outline');
const folderNameEl = document.getElementById('folder-name');
const fileTreeEl = document.getElementById('file-tree');
const filesSearchEl = document.getElementById('files-search');
const outlineListEl = document.getElementById('outline-list');
const btnOutlineLocate = document.getElementById('btn-outline-locate');
const btnOutlineExpandAll = document.getElementById('btn-outline-expand-all');
const btnOutlineDefaultFold = document.getElementById('btn-outline-default-fold');
const btnOutlineCollapseAll = document.getElementById('btn-outline-collapse-all');

const noticeBanner = document.getElementById('notice-banner');
const noticeBannerText = document.getElementById('notice-banner-text');
const noticeBannerActions = document.getElementById('notice-banner-actions');

const writeEl = document.getElementById('write');
const sourceEditorEl = document.getElementById('source-editor');
const scrollerEl = document.getElementById('editor-scroller');

const contextMenuEl = document.getElementById('context-menu');
const tableToolbar = document.getElementById('table-toolbar');

const findBar = document.getElementById('find-bar');
const findInput = document.getElementById('find-input');
const findCount = document.getElementById('find-count');
const findPrevBtn = document.getElementById('find-prev');
const findNextBtn = document.getElementById('find-next');
const findCaseBtn = document.getElementById('find-case');
const findToggleReplaceBtn = document.getElementById('find-toggle-replace');
const findCloseBtn = document.getElementById('find-close');
const replaceRow = document.getElementById('replace-row');
const replaceInput = document.getElementById('replace-input');
const replaceOneBtn = document.getElementById('replace-one');
const replaceAllBtn = document.getElementById('replace-all');

const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
const btnToggleSource = document.getElementById('btn-toggle-source');
const btnAutoSave = document.getElementById('btn-auto-save');
const statusMessageEl = document.getElementById('status-message');
const btnWordCount = document.getElementById('btn-word-count');
const wordCountPopover = document.getElementById('word-count-popover');

const quickOpenBackdrop = document.getElementById('quick-open-backdrop');
const quickOpenInput = document.getElementById('quick-open-input');
const quickOpenList = document.getElementById('quick-open-list');

const modalBackdrop = document.getElementById('modal-backdrop');
const modalTitle = document.getElementById('modal-title');
const modalBody = document.getElementById('modal-body');
const modalCancel = document.getElementById('modal-cancel');
const modalOk = document.getElementById('modal-ok');

// ==================== Helpers ====================
function getBaseName(p) {
  if (!p) return 'Untitled';
  const idx = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return idx >= 0 ? p.slice(idx + 1) : p;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatNowTime() {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function showStatus(msg, duration = 2600) {
  statusMessageEl.textContent = msg;
  if (statusTimer) clearTimeout(statusTimer);
  if (duration > 0) {
    statusTimer = setTimeout(() => {
      statusMessageEl.textContent = '';
    }, duration);
  }
}

function showNoticeBanner(text, buttons = []) {
  noticeBannerText.textContent = text;
  noticeBannerActions.innerHTML = '';
  for (const b of buttons) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = b.label;
    btn.addEventListener('click', () => {
      hideNoticeBanner();
      b.onClick?.();
    });
    noticeBannerActions.appendChild(btn);
  }
  noticeBanner.classList.remove('hidden');
}

function hideNoticeBanner() {
  noticeBanner.classList.add('hidden');
  noticeBannerActions.innerHTML = '';
}

function updateWindowTitle() {
  const name = currentFilePath ? getBaseName(currentFilePath) : (currentDisplayName || 'Untitled');
  const title = `${isDirty ? '• ' : ''}${name} - ${APP_NAME}`;
  document.title = title;
  window.marky?.setTitle(title);
  window.marky?.setDirty(isDirty);
}

function updateAutoSaveButton() {
  if (!btnAutoSave) return;
  btnAutoSave.textContent = autoSaveEnabled ? '自动保存: 开' : '自动保存: 关';
  btnAutoSave.classList.toggle('active', autoSaveEnabled);
}

const pendingRecoveredDraftFiles = new Set();

function flushPendingRecoveredDrafts() {
  for (const fileName of pendingRecoveredDraftFiles) {
    window.marky?.deleteDraft?.(fileName);
  }
  pendingRecoveredDraftFiles.clear();
}

async function persistDraftNow() {
  if (!isDirty) return false;
  try {
    const res = await window.marky?.saveDraft?.({
      docKey: draftDocKey,
      filePath: currentFilePath,
      content: getCurrentMarkdown()
    });
    if (res?.ok) {
      flushPendingRecoveredDrafts();
      return true;
    }
    if (res && res.ok === false) {
      console.warn('Draft backup failed:', res.error);
    }
  } catch (err) {
    console.warn('Draft backup error:', err);
  }
  return false;
}

function scheduleDraftBackup() {
  if (draftTimer) clearTimeout(draftTimer);
  draftTimer = setTimeout(() => {
    draftTimer = null;
    persistDraftNow();
  }, 4000);
}

function scheduleAutoSave() {
  if (!autoSaveEnabled || autoSavePausedForConflict || !currentFilePath || !isDirty) return;
  if (autoSaveTimer) clearTimeout(autoSaveTimer);
  autoSaveTimer = setTimeout(() => {
    autoSaveTimer = null;
    if (autoSaveEnabled && !autoSavePausedForConflict && currentFilePath && isDirty) {
      saveCurrentFile({ isAuto: true });
    }
  }, 1200);
}

function markDirty(dirty) {
  if (dirty) {
    docRevision++;
    isDirty = true;
    updateWindowTitle();
    scheduleAutoSave();
    scheduleDraftBackup();
  } else {
    if (autoSaveTimer) {
      clearTimeout(autoSaveTimer);
      autoSaveTimer = null;
    }
    if (draftTimer) {
      clearTimeout(draftTimer);
      draftTimer = null;
    }
    savedRevision = docRevision;
    isDirty = false;
    updateWindowTitle();
    window.marky?.clearDraft?.(draftDocKey);
    flushPendingRecoveredDrafts();
  }
}

function getCurrentMarkdown() {
  if (isSourceMode && sourceEditor) {
    return sourceEditor.getValue();
  }
  if (!hasWysiwygEdited && !isDirty && originalRawSource) {
    return originalRawSource;
  }
  if (!editor) return originalRawSource || '';
  return docToMarkdown(editor.state.doc, currentFrontmatter, currentEol);
}

// Replace ProseMirror doc with a brand-new EditorState so Undo history NEVER leaks across files (fixes D04!)
// Uses detached DOMParser document so parsing never triggers eager media fetches in the active DOM
function resetWysiwygDocument(html) {
  if (!editor) return;
  const parsedDoc = new DOMParser().parseFromString(html || '<p></p>', 'text/html');
  const newDoc = PMDOMParser.fromSchema(editor.schema).parse(parsedDoc.body);
  const freshState = EditorState.create({
    doc: newDoc,
    plugins: editor.state.plugins
  });
  editor.view.updateState(freshState);
}

function loadMarkdownIntoEditor(
  markdownText,
  { keepDirty = false, resetScroll = false, resetHistory = true, forceResetWysiwyg = false, fileHash = undefined, eol = undefined } = {}
) {
  const prevSuppress = suppressDirty;
  suppressDirty = true;
  try {
    if (resetHistory) {
      docSessionId++;
      originalRawSource = markdownText;
      hasWysiwygEdited = false;
      sourceEditedSinceToggle = false;
      autoSavePausedForConflict = false;
      outlineCollapseState.resetDefault();
      lastOutlineFingerprint = '';
      lastActiveOutlineIdx = -1;
      lastHighlightedOutlineIdx = -1;
      lastFocusedBlockEl = null;
      wordCountCache.revision = -1;
      hideNoticeBanner();
    }
    if (fileHash !== undefined) currentFileHash = fileHash;
    if (eol !== undefined) currentEol = eol || '\n';

    if (isSourceMode && sourceEditor) {
      if (resetHistory) {
        sourceEditor.resetDocument(markdownText);
      } else {
        sourceEditor.setValue(markdownText);
      }
      // Invalidate hidden WYSIWYG state whenever Source buffer is replaced (including draft recovery in Source mode)
      lastWysiwygSessionId = -1;
    } else if (editor) {
      const { frontmatter, html } = markdownToHtml(markdownText);
      currentFrontmatter = frontmatter;
      if (resetHistory || forceResetWysiwyg || lastWysiwygSessionId !== docSessionId) {
        resetWysiwygDocument(html);
        lastWysiwygSessionId = docSessionId;
      } else {
        editor.commands.setContent(html, false);
      }
    }
  } finally {
    suppressDirty = prevSuppress;
  }

  if (!keepDirty) {
    docRevision++;
    savedRevision = docRevision;
    isDirty = false;
    updateWindowTitle();
  }
  if (resetScroll) {
    scrollerEl.scrollTop = 0;
  }
  window.dispatchEvent(new CustomEvent('marky-doc-loaded'));
  refreshOutline();
  const loadSession = docSessionId;
  const deferWordCount = () => {
    if (loadSession === docSessionId) refreshWordCount();
  };
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(deferWordCount, { timeout: 180 });
  } else {
    setTimeout(deferWordCount, 40);
  }
  if (!findBar.classList.contains('hidden')) {
    computeFindMatches(false);
  }
}

function applyTheme(theme) {
  currentTheme = theme || 'github';
  document.body.setAttribute('data-theme', currentTheme);
  configureMermaidTheme(currentTheme);
  window.dispatchEvent(new CustomEvent('marky-theme-updated', { detail: currentTheme }));
}

function applyFontSize(size) {
  editorFontSize = Math.max(12, Math.min(28, size));
  document.documentElement.style.setProperty('--editor-font-size', `${editorFontSize}px`);
  window.marky?.savePrefs({ fontSize: editorFontSize });
}

function scheduleOutlineAndWordRefresh() {
  if (outlineWordDebounce) clearTimeout(outlineWordDebounce);
  outlineWordDebounce = setTimeout(() => {
    outlineWordDebounce = null;
    refreshOutline();
    refreshWordCount();
    if (!findBar.classList.contains('hidden')) {
      computeFindMatches(false);
    }
  }, 150);
}

// ==================== Trailing Paragraph Click Protection ====================
function ensureTrailingParagraphAndFocus() {
  if (!editor || isSourceMode) return;
  const { state, view } = editor;
  const lastNode = state.doc.lastChild;
  if (lastNode && lastNode.type.name === 'paragraph' && lastNode.content.size === 0) {
    const pos = state.doc.content.size - 1;
    view.dispatch(state.tr.setSelection(TextSelection.create(state.doc, pos)));
    editor.commands.focus();
    return;
  }
  const endPos = state.doc.content.size;
  const p = state.schema.nodes.paragraph.create();
  const tr = state.tr.insert(endPos, p);
  tr.setSelection(TextSelection.near(tr.doc.resolve(endPos + 1), 1));
  view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
}

// ==================== Sidebar: Tabs, Outline (WYSIWYG + Source), File Tree ====================
function setSidebarVisible(visible, persist = true) {
  sidebarEl.classList.toggle('collapsed', !visible);
  btnToggleSidebar.classList.toggle('active', visible);
  if (persist) window.marky?.savePrefs({ sidebarVisible: visible });
}

function switchSidebarTab(tab, persist = true) {
  const isFiles = tab === 'files';
  tabFiles.classList.toggle('active', isFiles);
  tabOutline.classList.toggle('active', !isFiles);
  panelFiles.classList.toggle('hidden', !isFiles);
  panelOutline.classList.toggle('hidden', isFiles);
  if (persist) window.marky?.savePrefs({ sidebarTab: tab });
}

function parseSourceHeadings(mdText) {
  const lines = String(mdText || '').split('\n');
  const headings = [];
  let fenceChar = null;
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const ch = fenceMatch[1][0];
      if (!fenceChar) fenceChar = ch;
      else if (fenceChar === ch) fenceChar = null;
    } else if (!fenceChar) {
      const m = line.match(/^\s{0,3}(#{1,6})\s+(.+)$/);
      if (m) {
        headings.push({
          level: m[1].length,
          text: m[2].replace(/\s+#+$/, '').trim(),
          sourcePos: offset
        });
      }
    }
    offset += line.length + 1;
  }
  return headings;
}

function jumpToOutlineNode(node) {
  if (!node) return;
  if (isSourceMode && sourceEditor && typeof node.sourcePos === 'number') {
    const pos = Math.min(node.sourcePos, sourceEditor.view.state.doc.length);
    sourceEditor.view.dispatch({
      selection: { anchor: pos },
      scrollIntoView: true
    });
    sourceEditor.focus();
  } else if (editor && typeof node.pos === 'number') {
    editor.chain().focus().setTextSelection(node.pos + 1).run();
    try {
      const domAt = editor.view.domAtPos(node.pos + 1);
      const el = domAt.node.nodeType === 1 ? domAt.node : domAt.node.parentElement;
      el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch {}
  }
  setActiveOutlineIndex(node.idx);
}

function openOutlineContextMenu(x, y, node) {
  contextMenuEl.innerHTML = '';
  const addItem = (label, onClick) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'cm-item';
    btn.textContent = label;
    btn.addEventListener('click', () => {
      hideContextMenu();
      onClick();
    });
    contextMenuEl.appendChild(btn);
  };
  const addSep = () => {
    const sep = document.createElement('div');
    sep.className = 'cm-sep';
    contextMenuEl.appendChild(sep);
  };

  if (node && node.children.length > 0) {
    const collapsed = outlineCollapseState.isCollapsed(node);
    addItem(collapsed ? '展开当前标题' : '折叠当前标题', () => {
      outlineCollapseState.toggle(node);
      renderOutlineTree();
    });
    addItem('展开当前分支（含所有子级）', () => {
      outlineCollapseState.setBranch(node, false);
      renderOutlineTree();
    });
    addItem('折叠当前分支（含所有子级）', () => {
      outlineCollapseState.setBranch(node, true);
      renderOutlineTree();
    });
    addSep();
  }

  addItem('展开全部大纲', () => {
    outlineCollapseState.expandAll(outlineTree.nodes);
    renderOutlineTree();
  });
  addItem('默认折叠（折叠三级及以下）', () => {
    outlineCollapseState.resetDefault();
    renderOutlineTree();
  });
  addItem('全部折叠大纲', () => {
    outlineCollapseState.collapseAll(outlineTree.nodes);
    renderOutlineTree();
  });
  addSep();
  addItem('定位并展开当前章节', () => locateActiveOutlineHeading());

  positionContextMenu(x, y);
}

function locateActiveOutlineHeading() {
  if (outlineTree.nodes.length === 0) return;
  const targetIdx = lastActiveOutlineIdx >= 0 ? lastActiveOutlineIdx : 0;
  const node = outlineTree.nodes[targetIdx];
  if (!node) return;
  if (outlineCollapseState.revealNode(node)) {
    renderOutlineTree();
  }
  setActiveOutlineIndex(targetIdx, { forceScroll: true });
}

function renderOutlineTree() {
  outlineItemDomMap = new Map();
  prevActiveOutlineEl = null;
  prevAncestorOutlineEl = null;

  if (outlineTree.nodes.length === 0) {
    outlineListEl.innerHTML = '<div class="outline-empty">暂无标题大纲</div>';
    return;
  }

  const frag = document.createDocumentFragment();
  const buildNodeDom = (node, container) => {
    const hasChildren = node.children.length > 0;
    const collapsed = outlineCollapseState.isCollapsed(node);

    const item = document.createElement('div');
    item.className = `outline-item level-${node.level}`;
    item.dataset.idx = String(node.idx);
    item.style.paddingLeft = `${4 + node.depth * 14}px`;
    item.title = node.text;

    if (hasChildren) {
      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = `outline-toggle${collapsed ? '' : ' expanded'}`;
      toggleBtn.dataset.toggleIdx = String(node.idx);
      toggleBtn.title = collapsed ? '展开子标题' : '折叠子标题';
      toggleBtn.setAttribute('aria-label', collapsed ? '展开子标题' : '折叠子标题');
      toggleBtn.setAttribute('aria-expanded', String(!collapsed));
      toggleBtn.innerHTML =
        '<svg viewBox="0 0 12 12" width="10" height="10"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M4.25 2.5L7.75 6L4.25 9.5"/></svg>';
      item.appendChild(toggleBtn);
    } else {
      const spacer = document.createElement('span');
      spacer.className = 'outline-toggle-spacer';
      item.appendChild(spacer);
    }

    const label = document.createElement('span');
    label.className = 'outline-label';
    label.textContent = node.text;
    item.appendChild(label);

    outlineItemDomMap.set(node.idx, item);
    container.appendChild(item);

    if (hasChildren) {
      const childrenWrap = document.createElement('div');
      childrenWrap.className = `outline-children${collapsed ? ' collapsed' : ''}`;
      for (const child of node.children) {
        buildNodeDom(child, childrenWrap);
      }
      container.appendChild(childrenWrap);
    }
  };

  for (const root of outlineTree.roots) {
    buildNodeDom(root, frag);
  }

  outlineListEl.innerHTML = '';
  outlineListEl.appendChild(frag);
  applyActiveOutlineHighlight(lastActiveOutlineIdx);
}

function refreshOutline() {
  outlineHeadings = [];
  if (isSourceMode && sourceEditor) {
    outlineHeadings = parseSourceHeadings(sourceEditor.getValue());
  } else if (editor) {
    editor.state.doc.descendants((node, pos) => {
      if (node.type.name === 'heading') {
        outlineHeadings.push({
          level: node.attrs.level,
          text: node.textContent.trim() || '（空标题）',
          pos
        });
        return false;
      }
      if (node.isTextblock || node.isAtom) return false;
    });
  }

  // Skip full outline DOM rebuild during body-only edits when heading structure hasn't changed
  const fingerprint = outlineHeadings.map((h) => `${h.level}:${h.text}`).join('\u0001');
  if (fingerprint === lastOutlineFingerprint && outlineTree.nodes.length === outlineHeadings.length) {
    for (let i = 0; i < outlineHeadings.length; i++) {
      outlineTree.nodes[i].pos = outlineHeadings[i].pos;
      outlineTree.nodes[i].sourcePos = outlineHeadings[i].sourcePos;
    }
    updateActiveOutlineFromCursor();
    return;
  }

  lastOutlineFingerprint = fingerprint;
  outlineTree = buildOutlineTree(outlineHeadings);
  outlineCollapseState.prune(outlineTree.nodes);
  renderOutlineTree();
  updateActiveOutlineFromCursor();
}

function applyActiveOutlineHighlight(activeIdx, { forceScroll = false } = {}) {
  const visibleIdx = outlineCollapseState.findVisibleActiveIdx(outlineTree.nodes, activeIdx);
  const isAncestorHighlight = visibleIdx >= 0 && visibleIdx !== activeIdx;
  const shouldScroll = forceScroll || visibleIdx !== lastHighlightedOutlineIdx;
  lastHighlightedOutlineIdx = visibleIdx;

  const nextActiveEl = !isAncestorHighlight && activeIdx >= 0 ? outlineItemDomMap.get(activeIdx) || null : null;
  const nextAncestorEl = isAncestorHighlight && visibleIdx >= 0 ? outlineItemDomMap.get(visibleIdx) || null : null;

  if (prevActiveOutlineEl && prevActiveOutlineEl !== nextActiveEl) {
    prevActiveOutlineEl.classList.remove('active');
  }
  if (prevAncestorOutlineEl && prevAncestorOutlineEl !== nextAncestorEl) {
    prevAncestorOutlineEl.classList.remove('ancestor-active');
  }

  if (nextActiveEl) nextActiveEl.classList.add('active');
  if (nextAncestorEl) nextAncestorEl.classList.add('ancestor-active');

  prevActiveOutlineEl = nextActiveEl;
  prevAncestorOutlineEl = nextAncestorEl;

  const targetEl = nextActiveEl || nextAncestorEl;
  if (shouldScroll && targetEl && (!panelOutline.classList.contains('hidden') || forceScroll)) {
    targetEl.scrollIntoView({ block: 'nearest' });
  }
}

function setActiveOutlineIndex(activeIdx, opts = {}) {
  lastActiveOutlineIdx = activeIdx;
  applyActiveOutlineHighlight(activeIdx, opts);
}

function updateActiveOutlineFromCursor() {
  if (outlineHeadings.length === 0) return;
  if (isSourceMode && sourceEditor) {
    const pos = sourceEditor.view.state.selection.main.from;
    let activeIdx = 0;
    for (let i = 0; i < outlineHeadings.length; i++) {
      if ((outlineHeadings[i].sourcePos ?? 0) <= pos) activeIdx = i;
      else break;
    }
    setActiveOutlineIndex(activeIdx);
    return;
  }
  if (!editor) return;
  const cursorPos = editor.state.selection.from;
  let activeIdx = 0;
  for (let i = 0; i < outlineHeadings.length; i++) {
    if (outlineHeadings[i].pos <= cursorPos) activeIdx = i;
    else break;
  }
  setActiveOutlineIndex(activeIdx);
}

function updateActiveOutlineFromScroll() {
  if (!editor || isSourceMode || outlineHeadings.length === 0) return;
  if (scrollerEl.scrollTop + scrollerEl.clientHeight >= scrollerEl.scrollHeight - 8) {
    setActiveOutlineIndex(outlineHeadings.length - 1);
    return;
  }
  const scrollerTop = scrollerEl.getBoundingClientRect().top;
  const threshold = scrollerTop + 90;
  const count = outlineHeadings.length;

  // Binary search using ProseMirror nodeDOM(pos) directly so headings inside RawHtmlBlock never desync indices
  let lo = 0;
  let hi = count - 1;
  let activeIdx = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const h = outlineHeadings[mid];
    let el = null;
    try {
      const dom = typeof h.pos === 'number' ? editor.view.nodeDOM(h.pos) : null;
      el = dom && dom.nodeType === 1 ? dom : dom?.parentElement || null;
    } catch {}
    if (!el) {
      hi = mid - 1;
      continue;
    }
    if (el.getBoundingClientRect().top <= threshold) {
      activeIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  setActiveOutlineIndex(activeIdx);
}

async function refreshFileTree() {
  if (!currentFolderPath) {
    folderNameEl.textContent = '未打开文件夹';
    fileTreeEl.innerHTML = '<div class="outline-empty">点击上方文件图标打开 .md，或点击文件夹图标加载整个目录</div>';
    return;
  }
  folderNameEl.textContent = getBaseName(currentFolderPath);
  folderNameEl.title = currentFolderPath;
  fileTreeData = await window.marky.listFolderTree(currentFolderPath);
  renderFileTree(filesSearchEl.value.trim().toLowerCase());
}

async function switchCurrentWindowToFile(targetPath) {
  if (currentFilePath && targetPath.toLowerCase() === currentFilePath.toLowerCase()) return;

  const mySwitchSeq = ++fileSwitchSeq;
  const startSession = docSessionId;
  const startRevision = docRevision;

  // Abort file switch if dirty document cannot be saved
  if (isDirty) {
    if (autoSaveEnabled && !autoSavePausedForConflict && currentFilePath) {
      const savedOk = await saveCurrentFile({ isAuto: true });
      if (mySwitchSeq !== fileSwitchSeq) return;
      if (!savedOk || isDirty) {
        showStatus('当前文档尚未保存成功，已取消切换以防修改丢失', 4000);
        return;
      }
    } else {
      await window.marky.openInNewWindow(targetPath);
      return;
    }
  }

  const data = await window.marky.readFile(targetPath, { deferBind: true });
  if (mySwitchSeq !== fileSwitchSeq) return;
  if (startSession === docSessionId && isDirty && docRevision !== startRevision) {
    showStatus('切换过程中检测到新的编辑，已保留当前文档', 3500);
    return;
  }
  if (!data || data.focusedExistingWindow) return;
  if (data.ok === false) {
    showStatus(`无法打开文件：${data.error || '读取失败'}`, 4000);
    return;
  }

  if (data.bindToken) {
    const wasEditable = editor ? editor.isEditable : true;
    const prevSuppress = suppressDirty;
    suppressDirty = true;
    if (editor && wasEditable) editor.setEditable(false, false);
    try {
      // Re-verify before committing main-process binding so main & renderer never desync
      if (mySwitchSeq !== fileSwitchSeq) return;
      if (startSession === docSessionId && isDirty && docRevision !== startRevision) return;
      const bound = await window.marky.commitFileBind(data.bindToken);
      if (!bound?.ok) return;
      if (mySwitchSeq !== fileSwitchSeq) return;
      currentFilePath = data.filePath;
      setCurrentDocumentDir(currentFilePath);
      loadMarkdownIntoEditor(data.content, {
        resetScroll: true,
        resetHistory: true,
        fileHash: data.fileHash,
        eol: data.eol
      });
    } finally {
      if (editor && wasEditable) editor.setEditable(true, false);
      suppressDirty = prevSuppress;
    }
  } else {
    currentFilePath = data.filePath;
    setCurrentDocumentDir(currentFilePath);
    loadMarkdownIntoEditor(data.content, {
      resetScroll: true,
      resetHistory: true,
      fileHash: data.fileHash,
      eol: data.eol
    });
  }
  renderFileTree(filesSearchEl.value.trim().toLowerCase());
  checkAndOfferCrashDraft(currentFilePath, data.content);
}

function renderFileTree(query = '') {
  fileTreeEl.innerHTML = '';

  const renderNodes = (nodes, container) => {
    let rendered = 0;
    for (const node of nodes) {
      if (node.isDirectory) {
        const subContainer = document.createElement('div');
        subContainer.className = 'tree-folder-children';
        const childCount = renderNodes(node.children || [], subContainer);
        if (query && childCount === 0 && !node.name.toLowerCase().includes(query)) {
          continue;
        }
        const folderKey = node.path.toLowerCase();
        const isExpanded = !!query || expandedFolders.has(folderKey);
        const row = document.createElement('div');
        row.className = 'tree-item';
        row.innerHTML = `<span class="tree-icon">${isExpanded ? '▾' : '▸'}</span><span>${escapeHtml(node.name)}</span>`;
        if (!isExpanded) subContainer.classList.add('collapsed');

        row.addEventListener('click', () => {
          const collapsed = subContainer.classList.toggle('collapsed');
          row.querySelector('.tree-icon').textContent = collapsed ? '▸' : '▾';
          if (collapsed) expandedFolders.delete(folderKey);
          else expandedFolders.add(folderKey);
        });
        container.appendChild(row);
        container.appendChild(subContainer);
        rendered++;
      } else {
        if (query && !node.name.toLowerCase().includes(query)) continue;
        const row = document.createElement('div');
        const isCurrent = currentFilePath && node.path.toLowerCase() === currentFilePath.toLowerCase();
        row.className = `tree-item${isCurrent ? ' active' : ''}`;
        row.title = `${node.path}\n单击切换，Ctrl+单击或中键在新窗口打开`;
        row.innerHTML = `<span class="tree-icon">📄</span><span>${escapeHtml(node.name)}</span>`;

        // Clean single-click vs Ctrl/middle-click handling without double-click race (fixes F56)
        row.addEventListener('click', async (e) => {
          if (e.ctrlKey || e.metaKey) {
            await window.marky.openInNewWindow(node.path);
          } else {
            await switchCurrentWindowToFile(node.path);
          }
        });
        row.addEventListener('auxclick', async (e) => {
          if (e.button === 1) {
            e.preventDefault();
            await window.marky.openInNewWindow(node.path);
          }
        });
        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          e.stopPropagation();
          openFileTreeContextMenu(e.clientX, e.clientY, node);
        });
        container.appendChild(row);
        rendered++;
      }
    }
    return rendered;
  };

  const count = renderNodes(fileTreeData, fileTreeEl);
  if (count === 0) {
    fileTreeEl.innerHTML = '<div class="outline-empty">没有找到 Markdown 文件</div>';
  }
}

// ==================== Quick Open Modal (Ctrl+P) ====================
let quickOpenItems = [];
let quickOpenSelectedIdx = 0;

function fuzzyScore(text, query) {
  if (!query) return 1;
  const hay = text.toLowerCase();
  const q = query.toLowerCase();
  const idx = hay.indexOf(q);
  if (idx !== -1) return 1000 - idx;
  let qi = 0;
  let score = 0;
  for (let i = 0; i < hay.length && qi < q.length; i++) {
    if (hay[i] === q[qi]) {
      score += 10;
      qi++;
    }
  }
  return qi === q.length ? score : -1;
}

function renderQuickOpenList() {
  const q = quickOpenInput.value.trim();
  const filtered = quickOpenItems
    .map((item) => ({ item, score: fuzzyScore(`${item.name} ${item.path}`, q) }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 30);

  if (quickOpenSelectedIdx >= filtered.length) quickOpenSelectedIdx = 0;
  quickOpenList.innerHTML = '';

  if (filtered.length === 0) {
    quickOpenList.innerHTML = '<div class="outline-empty">无匹配文件</div>';
    return;
  }

  filtered.forEach(({ item }, idx) => {
    const row = document.createElement('div');
    row.className = `quick-open-item${idx === quickOpenSelectedIdx ? ' selected' : ''}`;
    row.innerHTML = `<span>${escapeHtml(item.name)}</span><span class="qo-path">${escapeHtml(item.path)}</span>`;
    row.addEventListener('click', () => {
      closeQuickOpen();
      window.marky.openInNewWindow(item.path);
    });
    quickOpenList.appendChild(row);
  });

  quickOpenList._filtered = filtered.map((x) => x.item);
}

async function openQuickOpen() {
  quickOpenItems = (await window.marky.listQuickOpen?.(currentFolderPath)) || [];
  quickOpenSelectedIdx = 0;
  quickOpenInput.value = '';
  quickOpenBackdrop.classList.remove('hidden');
  renderQuickOpenList();
  requestAnimationFrame(() => quickOpenInput.focus());
}

function closeQuickOpen() {
  quickOpenBackdrop.classList.add('hidden');
  if (isSourceMode) sourceEditor?.focus();
  else editor?.commands.focus();
}

// ==================== Custom Right-Click Context Menu ====================
function hideContextMenu() {
  contextMenuEl.classList.add('hidden');
  contextMenuEl.innerHTML = '';
}

function positionContextMenu(x, y) {
  contextMenuEl.classList.remove('hidden');
  const rect = contextMenuEl.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - rect.width - 8, x));
  const top = Math.max(8, Math.min(window.innerHeight - rect.height - 8, y));
  contextMenuEl.style.left = `${left}px`;
  contextMenuEl.style.top = `${top}px`;
}

function openEditorContextMenu(x, y) {
  contextMenuEl.innerHTML = '';

  const headingRow = document.createElement('div');
  headingRow.className = 'cm-row-bar';
  const headingBtns = [
    { label: 'H1', title: '一级标题 (Ctrl+1)', cmd: 'block:heading', arg: 1 },
    { label: 'H2', title: '二级标题 (Ctrl+2)', cmd: 'block:heading', arg: 2 },
    { label: 'H3', title: '三级标题 (Ctrl+3)', cmd: 'block:heading', arg: 3 },
    { label: 'H4', title: '四级标题 (Ctrl+4)', cmd: 'block:heading', arg: 4 },
    { label: '正文', title: '段落正文 (Ctrl+0)', cmd: 'block:paragraph' },
    { label: '引用', title: '引用块 (Ctrl+Shift+Q)', cmd: 'block:blockquote' },
    { label: '列表', title: '无序列表', cmd: 'block:bulletList' }
  ];
  for (const hb of headingBtns) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'st-btn';
    b.textContent = hb.label;
    b.title = hb.title;
    b.addEventListener('click', () => {
      hideContextMenu();
      executeCommand(hb.cmd, hb.arg);
    });
    headingRow.appendChild(b);
  }
  contextMenuEl.appendChild(headingRow);

  const quickRow = document.createElement('div');
  quickRow.className = 'cm-row-bar';
  const formatBtns = [
    { label: '<b>B</b>', title: '加粗 (Ctrl+B)', cmd: 'format:bold' },
    { label: '<i>I</i>', title: '斜体 (Ctrl+I)', cmd: 'format:italic' },
    { label: '<u>U</u>', title: '下划线 (Ctrl+U)', cmd: 'format:underline' },
    { label: '&lt;/&gt;', title: '行内代码 (`...`)', cmd: 'format:code' },
    { label: 'H', title: '高亮 (==...==)', cmd: 'format:highlight' },
    { label: '<s>S</s>', title: '删除线 (~~...~~)', cmd: 'format:strike' },
    { label: 'x²', title: '上标 (^...^)', cmd: 'format:superscript' },
    { label: 'x₂', title: '下标 (~...~)', cmd: 'format:subscript' }
  ];
  for (const fb of formatBtns) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'st-btn';
    b.innerHTML = fb.label;
    b.title = fb.title;
    b.addEventListener('click', () => {
      hideContextMenu();
      executeCommand(fb.cmd);
    });
    quickRow.appendChild(b);
  }
  contextMenuEl.appendChild(quickRow);

  if (!editor?.isActive('codeBlock')) {
    const colorRow = document.createElement('div');
    colorRow.className = 'cm-row-bar';
    const colors = [
      { hex: '#D32F2F', title: '红色 (Ctrl+Alt+1)' },
      { hex: '#1976D2', title: '蓝色 (Ctrl+Alt+2)' },
      { hex: '#2E7D32', title: '绿色 (Ctrl+Alt+3)' },
      { hex: '#7B1FA2', title: '紫色 (Ctrl+Alt+4)' },
      { hex: '#E65100', title: '橙色' },
      { hex: '#B7791F', title: '金色' }
    ];
    for (const c of colors) {
      const sw = document.createElement('button');
      sw.type = 'button';
      sw.className = 'st-color';
      sw.style.setProperty('--swatch', c.hex);
      sw.title = c.title;
      sw.addEventListener('click', () => {
        hideContextMenu();
        executeCommand('format:color', c.hex);
      });
      colorRow.appendChild(sw);
    }
    const pickerLabel = document.createElement('label');
    pickerLabel.className = 'st-color-picker';
    pickerLabel.title = '自定义文字颜色';
    const pickerInput = document.createElement('input');
    pickerInput.type = 'color';
    pickerInput.value = '#D32F2F';
    pickerInput.addEventListener('change', () => {
      executeCommand('format:color', pickerInput.value);
      hideContextMenu();
    });
    pickerLabel.appendChild(pickerInput);
    pickerLabel.appendChild(document.createTextNode('+'));
    colorRow.appendChild(pickerLabel);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'st-btn';
    clearBtn.textContent = '✕';
    clearBtn.title = '清除文字颜色 (Ctrl+Alt+0)';
    clearBtn.addEventListener('click', () => {
      hideContextMenu();
      executeCommand('format:clearColor');
    });
    colorRow.appendChild(clearBtn);
    contextMenuEl.appendChild(colorRow);
  }

  const addDivider = () => {
    const d = document.createElement('div');
    d.className = 'cm-divider';
    contextMenuEl.appendChild(d);
  };

  const addItem = (label, shortcut, onClick, danger = false) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cm-item${danger ? ' danger' : ''}`;
    btn.innerHTML = `<span>${escapeHtml(label)}</span>${shortcut ? `<span class="cm-shortcut">${escapeHtml(shortcut)}</span>` : ''}`;
    btn.addEventListener('click', () => {
      hideContextMenu();
      onClick();
    });
    contextMenuEl.appendChild(btn);
  };

  addDivider();
  addItem('剪切', 'Ctrl+X', () => document.execCommand('cut'));
  addItem('复制', 'Ctrl+C', () => document.execCommand('copy'));
  addItem('粘贴为纯文本', 'Ctrl+Shift+V', () => executeCommand('edit:pastePlain'));
  addItem('复制为 Markdown', 'Ctrl+Shift+C', () => executeCommand('edit:copyMarkdown'));

  addDivider();
  addItem('插入目录 [TOC]', '', () => executeCommand('insert:toc'));
  addItem('插入表格', 'Ctrl+T', () => executeCommand('insert:table'));
  addItem('插入代码块', 'Ctrl+Shift+K', () => executeCommand('insert:codeBlock'));
  if (!editor?.isActive('codeBlock')) {
    addItem('插入分支树结构 (```tree)', 'Ctrl+Shift+B', () => executeCommand('format:branchTree'));
  }
  addItem('插入公式块 ($$)', 'Ctrl+Shift+M', () => executeCommand('insert:mathBlock'));
  addItem('插入行内公式 ($)', '', () => executeCommand('insert:inlineMath'));
  addItem('插入 Mermaid 图表', '', () => executeCommand('insert:mermaid'));
  addItem('插入超链接', 'Ctrl+K', () => executeCommand('insert:link'));
  addItem('插入图片', 'Ctrl+Shift+I', () => executeCommand('insert:image'));

  if (editor?.isActive('codeBlock')) {
    addDivider();
    addItem('格式化为分支树', 'Ctrl+Shift+B', () => executeCommand('format:branchTree'));
    addItem('还原分支树为缩进文本', '', () => executeCommand('format:unformatBranchTree'));
  }

  if (editor?.isActive('table')) {
    addDivider();
    addItem('在下方插入行', 'Ctrl+Enter', () => executeCommand('table:addRowAfter'));
    addItem('在右侧插入列', '', () => executeCommand('table:addColAfter'));
    addItem('删除当前行', 'Ctrl+Shift+Bksp', () => executeCommand('table:deleteRow'));
    addItem('删除当前列', '', () => executeCommand('table:deleteCol'));
    addItem('删除整个表格', '', () => executeCommand('table:deleteTable'), true);
  }

  positionContextMenu(x, y);
}

function captureImageElementAsPngDataUrl(imgEl) {
  if (!imgEl || !imgEl.complete || !imgEl.naturalWidth || !imgEl.naturalHeight) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = imgEl.naturalWidth;
    canvas.height = imgEl.naturalHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(imgEl, 0, 0);
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

async function copyImageNodeToClipboard({ src, imgEl }) {
  const needsCanvasFallback =
    !src ||
    /^(https?:|data:|blob:)/i.test(src) ||
    /\.(webp|svg|avif)(?:\?.*)?$/i.test(src);

  let fallbackDataUrl = needsCanvasFallback ? captureImageElementAsPngDataUrl(imgEl) : null;
  let res = await window.marky?.copyImageToClipboard?.({ rawSrc: src, fallbackDataUrl });
  if (!res?.ok && !fallbackDataUrl && imgEl) {
    fallbackDataUrl = captureImageElementAsPngDataUrl(imgEl);
    if (fallbackDataUrl) {
      res = await window.marky?.copyImageToClipboard?.({ rawSrc: src, fallbackDataUrl });
    }
  }
  if (res?.ok) {
    showStatus('已复制图片到剪贴板（可直接粘贴转发）', 2500);
  } else {
    showStatus(`复制图片失败：${res?.error || '未找到图片文件'}`, 3500);
  }
}

function formatImageMarkdown({ src, alt, zoom, width, height }) {
  const safeSrc = String(src || '');
  const safeAlt = String(alt || '');
  if ((zoom && zoom !== 100) || width || height) {
    const attrs = [`src="${escapeHtml(safeSrc)}"`];
    if (safeAlt) attrs.push(`alt="${escapeHtml(safeAlt)}"`);
    if (width) attrs.push(`width="${escapeHtml(String(width))}"`);
    if (height) attrs.push(`height="${escapeHtml(String(height))}"`);
    if (zoom && zoom !== 100) attrs.push(`style="zoom:${Number(zoom) || 100}%;"`);
    return `<img ${attrs.join(' ')} />`;
  }
  const escapedAlt = safeAlt.replace(/([[\]\\])/g, '\\$1');
  const dest = /[\s()<>]/.test(safeSrc) ? `<${safeSrc.replace(/[<>]/g, '')}>` : safeSrc;
  return `![${escapedAlt}](${dest})`;
}

function openImageContextMenu({ x, y, src, alt, zoom, width, height, imgEl, setZoom, onEdit, onDelete }) {
  contextMenuEl.innerHTML = '';

  const addItem = (text, fn, { shortcut = '', danger = false } = {}) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cm-item${danger ? ' danger' : ''}`;
    btn.innerHTML = `<span>${escapeHtml(text)}</span>${shortcut ? `<span class="cm-shortcut">${escapeHtml(shortcut)}</span>` : ''}`;
    btn.addEventListener('click', () => {
      hideContextMenu();
      fn();
    });
    contextMenuEl.appendChild(btn);
  };

  const addDivider = () => {
    const d = document.createElement('div');
    d.className = 'cm-divider';
    contextMenuEl.appendChild(d);
  };

  addItem('复制图片', () => copyImageNodeToClipboard({ src, imgEl }), { shortcut: 'Ctrl+C' });
  addItem('复制图片为 Markdown', async () => {
    await navigator.clipboard.writeText(formatImageMarkdown({ src, alt, zoom, width, height }));
    showStatus('已复制图片 Markdown 源码');
  });
  addItem('复制图片路径', async () => {
    await navigator.clipboard.writeText(src || '');
    showStatus('已复制图片路径');
  });
  if (src && !/^(https?:|data:|blob:)/i.test(src)) {
    addItem('在文件资源管理器中打开', async () => {
      const ok = await window.marky?.revealImageInExplorer?.({ rawSrc: src });
      if (!ok) showStatus('未找到该本地图片文件', 3000);
    });
  }

  addDivider();

  const label = document.createElement('div');
  label.className = 'cm-section-label';
  label.textContent = `缩放图片（当前 ${zoom || 100}%）`;
  contextMenuEl.appendChild(label);

  const zoomRow = document.createElement('div');
  zoomRow.className = 'cm-row-bar';
  for (const pct of [25, 50, 75, 100, 125, 150, 200]) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'st-btn';
    b.textContent = `${pct}%`;
    if ((zoom || 100) === pct) {
      b.style.background = 'var(--accent-color)';
      b.style.color = '#ffffff';
    }
    b.addEventListener('click', () => {
      hideContextMenu();
      setZoom(pct);
    });
    zoomRow.appendChild(b);
  }
  contextMenuEl.appendChild(zoomRow);

  addDivider();

  addItem('自定义缩放比例 / 编辑路径...', async () => {
    const res = await openModal({
      title: '图片设置与缩放',
      fields: [
        { name: 'zoom', label: '缩放比例 (%)，默认 100', type: 'number', value: String(zoom || 100) },
        { name: 'src', label: '图片路径 / URL', value: src },
        { name: 'alt', label: '替代文字 (Alt)', value: alt }
      ]
    });
    if (res) {
      const z = Math.max(10, Math.min(300, parseInt(res.zoom, 10) || 100));
      onEdit(res.src.trim(), res.alt.trim(), z);
    }
  });
  addItem('重置为原始大小 (100%)', () => setZoom(100));

  if (typeof onDelete === 'function') {
    addDivider();
    addItem('删除图片', () => onDelete(), { danger: true });
  }

  positionContextMenu(x, y);
}

function openFileTreeContextMenu(x, y, fileNode) {
  contextMenuEl.innerHTML = '';

  const addItem = (text, fn, danger = false) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `cm-item${danger ? ' danger' : ''}`;
    btn.textContent = text;
    btn.addEventListener('click', () => {
      hideContextMenu();
      fn();
    });
    contextMenuEl.appendChild(btn);
  };

  addItem('在新窗口中打开', () => window.marky.openInNewWindow(fileNode.path));
  addItem('在文件资源管理器中显示', () => window.marky.revealInExplorer(fileNode.path));

  const div = document.createElement('div');
  div.className = 'cm-divider';
  contextMenuEl.appendChild(div);

  addItem('重命名...', async () => {
    const res = await openModal({
      title: '重命名文件',
      fields: [{ name: 'name', label: '新文件名', value: fileNode.name }]
    });
    if (res?.name?.trim() && res.name.trim() !== fileNode.name) {
      const r = await window.marky.renameFile({ oldPath: fileNode.path, newName: res.name.trim() });
      if (r?.renamed) {
        await refreshFileTree();
        showStatus(`已重命名为 ${res.name.trim()}`);
      } else if (r?.error) {
        showStatus(r.error, 4000);
      }
    }
  });

  addItem('移到回收站', async () => {
    const r = await window.marky.deleteFile(fileNode.path);
    if (r?.deleted) {
      await refreshFileTree();
      showStatus(`已将 ${fileNode.name} 移到回收站`);
    }
  }, true);

  positionContextMenu(x, y);
}

// ==================== Selection-Aware Cached Word Count (fixes F59 + Perf) ====================
function countTextWords(text) {
  const cjk = (text.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) || []).length;
  const latin = (text.replace(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g, ' ').match(/[A-Za-z0-9_'-]+/g) || []).length;
  return cjk + latin;
}

function refreshWordCount({ selectionOnly = false } = {}) {
  let selText = '';

  if (isSourceMode && sourceEditor) {
    const sel = sourceEditor.view.state.selection.main;
    if (sel.from !== sel.to) {
      selText = sourceEditor.view.state.sliceDoc(sel.from, sel.to);
    }
  } else if (editor) {
    const { from, to } = editor.state.selection;
    if (from !== to) {
      selText = editor.state.doc.textBetween(from, to, '\n', ' ');
    }
  }

  // On selection-only updates (every keystroke/arrow key), reuse cached document totals;
  // debounced scheduleOutlineAndWordRefresh() recomputes full-doc totals 150ms after typing pauses.
  const cacheHit = selectionOnly && wordCountCache.revision >= 0 && wordCountCache.mode === isSourceMode;
  if (!cacheHit) {
    let fullText = '';
    if (isSourceMode && sourceEditor) {
      fullText = sourceEditor.getValue();
    } else if (editor) {
      fullText = editor.state.doc.textBetween(0, editor.state.doc.content.size, '\n', ' ');
    }

    const totalWords = countTextWords(fullText);
    const chars = fullText.length;
    const charsNoSpace = fullText.replace(/\s/g, '').length;
    const lines = fullText ? fullText.split(/\r?\n/).length : 0;
    const readMins = Math.max(1, Math.ceil(totalWords / 300));
    wordCountCache = {
      revision: docRevision,
      mode: isSourceMode,
      totalWords,
      chars,
      charsNoSpace,
      lines,
      readMins
    };

    document.getElementById('wc-words').textContent = String(totalWords);
    document.getElementById('wc-chars').textContent = String(chars);
    document.getElementById('wc-chars-no-space').textContent = String(charsNoSpace);
    document.getElementById('wc-lines').textContent = String(lines);
    document.getElementById('wc-read-time').textContent = `${readMins} 分钟`;
  }

  if (selText) {
    const selWords = countTextWords(selText);
    btnWordCount.textContent = `选中 ${selWords} / ${wordCountCache.totalWords} 词`;
  } else {
    btnWordCount.textContent = `${wordCountCache.totalWords} 词`;
  }
}

// ==================== Source Mode Toggle (Ctrl+/) ====================
function toggleSourceMode() {
  if (!editor) return;
  hideContextMenu();
  if (!isSourceMode) {
    // F01: If untouched since open, show 100% untouched original raw Markdown!
    const md = !hasWysiwygEdited && !isDirty && originalRawSource
      ? originalRawSource
      : docToMarkdown(editor.state.doc, currentFrontmatter, currentEol);

    isSourceMode = true;
    sourceEditedSinceToggle = false;
    writeEl.classList.add('hidden');
    sourceEditorEl.classList.remove('hidden');
    tableToolbar.classList.add('hidden');
    btnToggleSource.classList.add('active');

    if (!sourceEditor) {
      sourceEditor = createSourceEditor({
        element: sourceEditorEl,
        initialDoc: md,
        onChange: () => {
          if (!suppressDirty) {
            sourceEditedSinceToggle = true;
            markDirty(true);
            scheduleOutlineAndWordRefresh();
          }
        }
      });
    } else {
      sourceEditor.resetDocument(md);
    }
    sourceEditor.focus();
    lastOutlineFingerprint = '';
    wordCountCache.revision = -1;
    refreshOutline();
    refreshWordCount();
    if (!findBar.classList.contains('hidden')) computeFindMatches(false);
    showStatus('已切换到源代码模式 (Ctrl+/ 返回)', 1800);
  } else {
    const md = sourceEditor ? sourceEditor.getValue() : '';
    isSourceMode = false;
    sourceEditorEl.classList.add('hidden');
    writeEl.classList.remove('hidden');
    btnToggleSource.classList.remove('active');
    const wasDirty = isDirty;
    if (!wasDirty) originalRawSource = md;

    if (!sourceEditedSinceToggle && lastWysiwygSessionId === docSessionId) {
      // Untouched Source mode: skip costly WYSIWYG re-parse and image rebuild!
      lastOutlineFingerprint = '';
      wordCountCache.revision = -1;
      refreshOutline();
      refreshWordCount();
      if (!findBar.classList.contains('hidden')) computeFindMatches(false);
    } else {
      loadMarkdownIntoEditor(md, { keepDirty: wasDirty, resetHistory: false, forceResetWysiwyg: true });
    }
    sourceEditedSinceToggle = false;
    editor.commands.focus();
    showStatus('已返回所见即所得模式', 1500);
  }
}

function showConflictBanner(targetPath, message, { allowSaveAs = false } = {}) {
  const sessionAtBanner = docSessionId;
  const actions = [
    {
      label: '重新加载磁盘版本',
      onClick: async () => {
        const revBefore = docRevision;
        const data = await window.marky.readFile(targetPath);
        if (sessionAtBanner !== docSessionId || docRevision !== revBefore || !data?.ok) return;
        loadMarkdownIntoEditor(data.content, {
          resetHistory: true,
          fileHash: data.fileHash,
          eol: data.eol
        });
        showStatus('已重新加载磁盘最新版本');
      }
    },
    {
      label: '用我的版本覆盖磁盘文件',
      onClick: () => {
        autoSavePausedForConflict = false;
        saveCurrentFile({ isAuto: false, forceOverwrite: true });
      }
    },
    allowSaveAs
      ? { label: '另存为新文件', onClick: () => saveCurrentFileAs() }
      : {
          label: '暂不覆盖，继续编辑',
          onClick: () => {
            showStatus('自动保存已保持暂停，完成后可按 Ctrl+S 或另存为决定是否覆盖', 4500);
          }
        }
  ];
  showNoticeBanner(message, actions);
}

// ==================== Revision-Safe Save / Save As / Conflict Handling ====================
async function saveCurrentFile({ isAuto = false, forceOverwrite = false } = {}) {
  if (isAuto && !currentFilePath) return false;
  if (autoSaveTimer) {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = null;
  }
  if (isSaving) {
    pendingSaveAfterCurrent = true;
    return false;
  }

  isSaving = true;
  const saveSession = docSessionId;
  const revisionAtStart = docRevision;
  try {
    const contentAtSaveStart = getCurrentMarkdown();
    const res = await window.marky.saveFile({
      filePath: currentFilePath,
      content: contentAtSaveStart,
      expectedHash: currentFileHash,
      forceOverwrite
    });

    // Guard against document switch during async dialog
    if (saveSession !== docSessionId) return false;

    if (res?.conflict) {
      autoSavePausedForConflict = true;
      showConflictBanner(
        currentFilePath,
        '该文件已在外部被其他程序修改，已暂停自动保存以免覆盖外部更改。',
        { allowSaveAs: true }
      );
      return false;
    }

    if (res?.saved) {
      currentFilePath = res.filePath;
      currentFileHash = res.fileHash || currentFileHash;
      autoSavePausedForConflict = false;
      hideNoticeBanner();
      if (!currentFolderPath && res.folderPath) {
        currentFolderPath = res.folderPath;
        refreshFileTree();
      }
      setCurrentDocumentDir(currentFilePath);

      // D03 FIX: Only clear dirty if NO newer edits occurred while saving; otherwise explicitly re-sync dirty=true!
      if (docRevision === revisionAtStart) {
        originalRawSource = contentAtSaveStart;
        hasWysiwygEdited = false;
        markDirty(false);
      } else {
        window.marky?.setDirty(true);
        scheduleAutoSave();
      }
      const t = formatNowTime();
      showStatus(isAuto ? `已自动保存 (${t})` : `已保存：${getBaseName(currentFilePath)} (${t})`);
      return docRevision === revisionAtStart;
    }
    if (res?.missingDir) {
      autoSavePausedForConflict = true;
      showNoticeBanner(res.error || '原文件所在目录已不存在或被移动，请另存为到新位置。', [
        { label: '另存为新位置', onClick: () => saveCurrentFileAs() },
        { label: '知道了', onClick: () => {} }
      ]);
      return false;
    }
    if (res?.error) {
      showStatus(`保存失败：${res.error}`, 4500);
    }
    return false;
  } catch (err) {
    showStatus(`保存失败：${err?.message || err}`, 4000);
    return false;
  } finally {
    isSaving = false;
    if (pendingSaveAfterCurrent) {
      pendingSaveAfterCurrent = false;
      if (isDirty && currentFilePath && !autoSavePausedForConflict) {
        saveCurrentFile({ isAuto: true });
      }
    }
  }
}

async function saveCurrentFileAs({ forceOverwrite = false } = {}) {
  if (isSaving) return false;
  isSaving = true;
  const saveSession = docSessionId;
  const revisionAtStart = docRevision;
  try {
    const content = getCurrentMarkdown();
    const res = await window.marky.saveFileAs({
      content,
      currentFilePath,
      expectedHash: currentFileHash,
      forceOverwrite
    });
    if (saveSession !== docSessionId) return false;
    if (res?.conflict) {
      showNoticeBanner('目标文件在外部已被修改，未覆盖原文件。', [
        {
          label: '确认覆盖目标文件',
          onClick: () => saveCurrentFileAs({ forceOverwrite: true })
        },
        { label: '取消', onClick: () => {} }
      ]);
      return false;
    }
    if (res?.saved) {
      currentFilePath = res.filePath;
      currentFolderPath = res.folderPath;
      currentFileHash = res.fileHash || currentFileHash;
      autoSavePausedForConflict = false;
      hideNoticeBanner();
      setCurrentDocumentDir(currentFilePath);
      if (docRevision === revisionAtStart) {
        originalRawSource = content;
        hasWysiwygEdited = false;
        markDirty(false);
      } else {
        window.marky?.setDirty(true);
      }
      refreshFileTree();
      showStatus(`已另存为：${getBaseName(currentFilePath)} (${formatNowTime()})`);
      return true;
    }
    if (res?.error) {
      showStatus(`另存为失败：${res.error}`, 4500);
    }
    return false;
  } finally {
    isSaving = false;
    if (pendingSaveAfterCurrent) {
      pendingSaveAfterCurrent = false;
      if (isDirty && currentFilePath && !autoSavePausedForConflict) {
        saveCurrentFile({ isAuto: true });
      }
    }
  }
}

async function openFileViaDialog() {
  const res = await window.marky.openFileDialog();
  if (res?.reusedCurrent) {
    currentFilePath = res.filePath;
    currentFolderPath = res.folderPath;
    setCurrentDocumentDir(currentFilePath);
    loadMarkdownIntoEditor(res.content, {
      resetScroll: true,
      resetHistory: true,
      fileHash: res.fileHash,
      eol: res.eol
    });
    refreshFileTree();
  }
}

async function openFolderViaDialog() {
  const folder = await window.marky.openFolderDialog();
  if (folder) {
    currentFolderPath = folder;
    setSidebarVisible(true);
    switchSidebarTab('files');
    await refreshFileTree();
  }
}

// ==================== Portable HTML & Ready PDF / Print Export (Fixes F02, F47-F51) ====================
async function waitForRenderReady({ loadAllImages = true } = {}) {
  try {
    await document.fonts?.ready;
  } catch {}
  flushAllBlockMathRenders();
  await waitForPendingMermaidRenders();
  let releaseHold = null;
  if (loadAllImages) {
    releaseHold = await ensureAllImagesLoaded({ timeoutMs: 15000 });
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return releaseHold;
}

async function runWithRenderedWysiwyg(fn, { loadAllImages = true } = {}) {
  if (!isSourceMode) {
    let releaseHold = null;
    try {
      releaseHold = await waitForRenderReady({ loadAllImages });
      return await fn();
    } finally {
      releaseHold?.();
    }
  }
  const preservedSource = sourceEditor.getValue();
  const prevSuppress = suppressDirty;
  suppressDirty = true;
  try {
    const { frontmatter, html } = markdownToHtml(preservedSource);
    currentFrontmatter = frontmatter;
    resetWysiwygDocument(html);
    sourceEditorEl.classList.add('hidden');
    writeEl.classList.remove('hidden');
  } finally {
    suppressDirty = prevSuppress;
  }

  let releaseHold = null;
  try {
    releaseHold = await waitForRenderReady({ loadAllImages });
    return await fn();
  } finally {
    releaseHold?.();
    writeEl.classList.add('hidden');
    sourceEditorEl.classList.remove('hidden');
  }
}

async function handleExportPDF() {
  hideContextMenu();
  tableToolbar.classList.add('hidden');
  const stem = getBaseName(currentFilePath).replace(/\.[^.]+$/, '');
  const res = await runWithRenderedWysiwyg(() =>
    window.marky.exportPDF({ suggestedName: `${stem}.pdf` })
  );
  if (res?.exported) {
    showStatus(`PDF 已导出：${getBaseName(res.filePath)}`, 3500);
  }
}

async function handleExportHTML() {
  hideContextMenu();
  const title = getBaseName(currentFilePath).replace(/\.[^.]+$/, '');

  const htmlContent = await runWithRenderedWysiwyg(async () => {
    const cssChunks = [];
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        for (const rule of Array.from(sheet.cssRules)) {
          cssChunks.push(rule.cssText);
        }
      } catch {}
    }

    const clone = writeEl.cloneNode(true);
    // Strip interactive editor-only UI, syntax widgets & editable flags (fixes F49)
    clone
      .querySelectorAll(
        '.code-copy-btn, .code-lang-footer, .typora-image-resizer, .typora-image-zoom-bar, .block-math-editor, .mermaid-editor-box, .raw-html-editor, .md-syntax-marker, .md-code-empty-pill, .md-mark-empty-pill, .md-toc-tooltip'
      )
      .forEach((el) => el.remove());
    clone.querySelectorAll('[contenteditable]').forEach((el) => el.removeAttribute('contenteditable'));
    clone.querySelectorAll('.is-active-heading').forEach((el) => {
      el.classList.remove('is-active-heading');
      el.removeAttribute('data-heading-label');
    });
    clone.querySelectorAll('.marky-find-match').forEach((el) => {
      el.classList.remove('marky-find-match', 'marky-find-match-active');
    });
    // Strip unsafe link protocols from exported portable HTML
    clone.querySelectorAll('a[href]').forEach((a) => {
      const cleaned = String(a.getAttribute('href') || '').replace(/[\u0000-\u001f\u007f]+/g, '').trim();
      if (/^(?:javascript|vbscript):|^data:text\/html/i.test(cleaned)) {
        a.removeAttribute('href');
      }
    });

    // Assign stable heading IDs and link exported TOC items to real #anchors
    const headingEls = Array.from(clone.querySelectorAll('h1, h2, h3, h4, h5, h6'));
    headingEls.forEach((h, i) => {
      h.id = `marky-h-${i + 1}`;
    });
    clone.querySelectorAll('.md-toc').forEach((tocEl) => {
      const links = Array.from(tocEl.querySelectorAll('a.md-toc-inner'));
      links.forEach((a, i) => {
        if (headingEls[i]) a.setAttribute('href', `#${headingEls[i].id}`);
      });
    });

    // Strip virtualized placeholder attributes/sizing from cloned image wrappers so exported HTML renders cleanly
    clone.querySelectorAll('.typora-image-wrap').forEach((wrapEl) => {
      wrapEl.removeAttribute('data-img-state');
      wrapEl.style.minHeight = '';
      wrapEl.style.minWidth = '';
    });

    // Convert marky-local:// images to embedded base64 data URIs and always strip private local path attributes
    const imgEls = Array.from(clone.querySelectorAll('img'));
    const localPrefix = `${PROTOCOL_SCHEME}://`;
    let missingImageCount = 0;
    for (const imgEl of imgEls) {
      const src = imgEl.getAttribute('src') || '';
      const rawSrc = imgEl.getAttribute('data-raw-src') || src;
      imgEl.removeAttribute('data-raw-src');
      if (src.startsWith(localPrefix) || (rawSrc && !/^(https?:|data:)/i.test(rawSrc))) {
        const res = await window.marky.getImageDataUrl?.({ rawSrc, docPath: currentFilePath });
        if (res?.ok && res.dataUrl) {
          imgEl.setAttribute('src', res.dataUrl);
          imgEl.classList.remove('hidden');
          imgEl.closest?.('.typora-image-wrap')?.querySelector('.typora-image-broken')?.remove();
        } else {
          missingImageCount++;
          imgEl.setAttribute('src', '');
          imgEl.setAttribute('data-export-missing', 'true');
        }
      } else if (!src && rawSrc) {
        imgEl.setAttribute('src', rawSrc);
        imgEl.classList.remove('hidden');
      }
    }
    if (missingImageCount > 0) {
      showStatus(`提示：有 ${missingImageCount} 张本地图片未能嵌入导出的 HTML`, 4500);
    }

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    ${cssChunks.join('\n')}
    html, body { height: auto !important; overflow: auto !important; }
    .typora-write { padding: 36px 48px 80px !important; }
  </style>
</head>
<body data-theme="${escapeHtml(currentTheme)}">
  ${clone.outerHTML}
</body>
</html>`;
  }, { loadAllImages: false });

  const res = await window.marky.exportHTML({
    htmlContent,
    suggestedName: `${title}.html`
  });
  if (res?.exported) {
    showStatus(`HTML 已导出：${getBaseName(res.filePath)}`, 3500);
  }
}

async function handlePrintDocument() {
  hideContextMenu();
  tableToolbar.classList.add('hidden');
  await runWithRenderedWysiwyg(() => window.marky.printDocument());
}

// ==================== Table Toolbar & Modes ====================
function positionTableToolbar() {
  if (!editor || isSourceMode || !editor.isActive('table')) {
    tableToolbar.classList.add('hidden');
    return;
  }
  try {
    const { from } = editor.state.selection;
    const domNode = editor.view.domAtPos(from).node;
    const tableEl = (domNode.nodeType === 1 ? domNode : domNode.parentElement)?.closest('table');
    if (tableEl) {
      const rect = tableEl.getBoundingClientRect();
      tableToolbar.classList.remove('hidden');
      const tbWidth = tableToolbar.offsetWidth || 440;
      const left = Math.max(12, Math.min(window.innerWidth - tbWidth - 12, rect.right - tbWidth));
      const top = Math.min(window.innerHeight - 66, rect.bottom + 6);
      tableToolbar.style.left = `${left}px`;
      tableToolbar.style.top = `${top}px`;
    } else {
      tableToolbar.classList.add('hidden');
    }
  } catch {
    tableToolbar.classList.add('hidden');
  }
}

function updateEditorOverlays() {
  if (!editor || isSourceMode) {
    tableToolbar.classList.add('hidden');
    return;
  }

  const { from } = editor.state.selection;
  positionTableToolbar();

  if (document.body.classList.contains('focus-mode')) {
    if (lastFocusedBlockEl) {
      lastFocusedBlockEl.classList.remove('has-focus');
      lastFocusedBlockEl = null;
    }
    try {
      const domNode = editor.view.domAtPos(from).node;
      let el = domNode.nodeType === 1 ? domNode : domNode.parentElement;
      while (el && el.parentElement && !el.parentElement.classList.contains('typora-editor-body')) {
        el = el.parentElement;
      }
      if (el) {
        el.classList.add('has-focus');
        lastFocusedBlockEl = el;
      }
    } catch {}
  }

  if (document.body.classList.contains('typewriter-mode')) {
    try {
      const coords = editor.view.coordsAtPos(from);
      const scrollerRect = scrollerEl.getBoundingClientRect();
      const targetY = scrollerRect.top + scrollerRect.height * 0.45;
      const delta = coords.top - targetY;
      if (Math.abs(delta) > 36) {
        scrollerEl.scrollTop += delta;
      }
    } catch {}
  }

  updateActiveOutlineFromCursor();
  refreshWordCount({ selectionOnly: true });
}

// ==================== Safe, Cross-Mark, Unicode-Accurate Find & Replace (Fixes F03, F04, F05, F07) ====================
function escapeRegex(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function openFindBar(showReplace = false) {
  findBar.classList.remove('hidden');
  replaceRow.classList.toggle('hidden', !showReplace);
  let selected = '';
  if (isSourceMode && sourceEditor) {
    const sel = sourceEditor.view.state.selection.main;
    if (sel.from !== sel.to) selected = sourceEditor.view.state.sliceDoc(sel.from, sel.to);
  } else if (editor) {
    selected = editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, ' ');
  }
  if (selected && !selected.includes('\n')) {
    findInput.value = selected;
  }
  findInput.focus();
  findInput.select();
  computeFindMatches(true);
}

function closeFindBar() {
  if (findInputDebounce) {
    clearTimeout(findInputDebounce);
    findInputDebounce = null;
  }
  findBar.classList.add('hidden');
  findMatches = [];
  findIndex = -1;
  findCount.textContent = '0/0';
  setFindHighlights(editor, [], -1);
  if (isSourceMode) sourceEditor?.focus();
  else editor?.commands.focus();
}

function computeFindMatches(jumpToFirst = true, preferPos = null) {
  const prevPos =
    preferPos !== null
      ? preferPos
      : findIndex >= 0 && findIndex < findMatches.length
        ? findMatches[findIndex].from
        : null;
  const query = findInput.value;
  findMatches = [];
  findIndex = -1;
  if (!query) {
    findCount.textContent = '0/0';
    setFindHighlights(editor, [], -1);
    return;
  }

  // Regex matching on original string avoids Unicode toLowerCase() length-expansion bugs (fixes F04!)
  const re = new RegExp(escapeRegex(query), findCaseSensitive ? 'g' : 'gi');

  if (isSourceMode && sourceEditor) {
    const docStr = sourceEditor.getValue();
    let m;
    while ((m = re.exec(docStr)) !== null) {
      if (m[0].length === 0) break;
      findMatches.push({ from: m.index, to: m.index + m[0].length });
    }
  } else if (editor) {
    // Search per textblock across mark boundaries (e.g. matching "关键字private") with exact PM position map (fixes F05!)
    editor.state.doc.descendants((node, pos) => {
      if (!node.isTextblock) return;
      const chars = [];
      const posMap = [];
      let offset = 0;
      node.forEach((child) => {
        if (child.isText) {
          for (let i = 0; i < child.text.length; i++) {
            chars.push(child.text[i]);
            posMap.push(pos + 1 + offset + i);
          }
        } else {
          // Non-text inline atom breaks literal match
          chars.push('\uFFFC');
          posMap.push(-1);
        }
        offset += child.nodeSize;
      });
      const blockStr = chars.join('');
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(blockStr)) !== null) {
        if (m[0].length === 0) break;
        const startPos = posMap[m.index];
        const endPos = posMap[m.index + m[0].length - 1];
        if (startPos >= 0 && endPos >= 0) {
          findMatches.push({ from: startPos, to: endPos + 1 });
        }
      }
      return false;
    });
  }

  if (findMatches.length > 0) {
    if (prevPos !== null) {
      const nextIdx = findMatches.findIndex((m) => m.from >= prevPos);
      findIndex = nextIdx >= 0 ? nextIdx : 0;
    } else {
      findIndex = 0;
    }
    if (!isSourceMode) {
      setFindHighlights(editor, findMatches, findIndex);
    }
    if (jumpToFirst) selectCurrentMatch(false);
  } else if (!isSourceMode) {
    setFindHighlights(editor, [], -1);
  }
  updateFindCounter();
}

function updateFindCounter() {
  findCount.textContent = findMatches.length === 0 ? '0/0' : `${findIndex + 1}/${findMatches.length}`;
}

function selectCurrentMatch(stealFocus = false) {
  if (findIndex < 0 || findIndex >= findMatches.length) return;
  const m = findMatches[findIndex];
  if (isSourceMode && sourceEditor) {
    sourceEditor.view.dispatch({
      selection: { anchor: m.from, head: m.to },
      scrollIntoView: true
    });
    if (stealFocus) sourceEditor.focus();
  } else if (editor) {
    setFindHighlights(editor, findMatches, findIndex);
    editor.commands.setTextSelection({ from: m.from, to: m.to });
    try {
      const domAt = editor.view.domAtPos(m.from);
      const el = domAt.node.nodeType === 1 ? domAt.node : domAt.node.parentElement;
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {}
    if (stealFocus) editor.commands.focus();
  }
  updateFindCounter();
}

function stepFind(delta) {
  if (findMatches.length === 0) {
    computeFindMatches(true);
    return;
  }
  findIndex = (findIndex + delta + findMatches.length) % findMatches.length;
  selectCurrentMatch(false);
}

function replaceCurrentMatch() {
  if (findIndex < 0 || findIndex >= findMatches.length) return;
  const query = findInput.value;
  if (!query) return;
  const m = findMatches[findIndex];
  const rep = replaceInput.value;

  // Verify the target range still matches query (guards against stale indices after manual edits)
  let currentSlice = '';
  if (isSourceMode && sourceEditor) {
    const docLen = sourceEditor.view.state.doc.length;
    if (m.to <= docLen) currentSlice = sourceEditor.view.state.sliceDoc(m.from, m.to);
  } else if (editor) {
    const docSize = editor.state.doc.content.size;
    if (m.to <= docSize) currentSlice = editor.state.doc.textBetween(m.from, m.to, '', '\uFFFC');
  }
  const matchesStill = findCaseSensitive
    ? currentSlice === query
    : currentSlice.toLowerCase() === query.toLowerCase();
  if (!matchesStill) {
    computeFindMatches(true);
    return;
  }

  const nextSearchFrom = m.from + rep.length;

  if (isSourceMode && sourceEditor) {
    sourceEditor.view.dispatch({ changes: { from: m.from, to: m.to, insert: rep } });
  } else if (editor) {
    editor.view.dispatch(editor.state.tr.insertText(rep, m.from, m.to));
  }
  // Advance strictly past replaced range so replacing "cat" with "big cat" never loops! (fixes F07)
  computeFindMatches(true, nextSearchFrom);
}

function replaceAllMatches() {
  computeFindMatches(false);
  if (findMatches.length === 0) return;
  const rep = replaceInput.value;
  const count = findMatches.length;
  if (isSourceMode && sourceEditor) {
    const changes = findMatches.map((m) => ({ from: m.from, to: m.to, insert: rep }));
    sourceEditor.view.dispatch({ changes });
  } else if (editor) {
    let tr = editor.state.tr;
    for (let i = findMatches.length - 1; i >= 0; i--) {
      const m = findMatches[i];
      tr = tr.insertText(rep, m.from, m.to);
    }
    editor.view.dispatch(tr);
  }
  computeFindMatches(false);
  showStatus(`已替换 ${count} 处`);
}

// ==================== Modal Helper ====================
function openModal({ title, fields = [], htmlContent = null, okText = '确定', showCancel = true }) {
  if (activeModalCancel) {
    const prevCancel = activeModalCancel;
    activeModalCancel = null;
    prevCancel();
  }
  return new Promise((resolve) => {
    modalTitle.textContent = title;
    modalBody.innerHTML = '';
    modalOk.textContent = okText;
    modalCancel.classList.toggle('hidden', !showCancel);

    const inputs = {};
    if (htmlContent) {
      modalBody.innerHTML = htmlContent;
    } else {
      for (const f of fields) {
        const wrap = document.createElement('div');
        wrap.className = 'modal-field';
        const label = document.createElement('label');
        label.textContent = f.label;
        const input = document.createElement('input');
        input.type = f.type || 'text';
        input.value = f.value ?? '';
        input.placeholder = f.placeholder || '';
        wrap.appendChild(label);
        wrap.appendChild(input);
        modalBody.appendChild(wrap);
        inputs[f.name] = input;
      }
    }

    let settled = false;
    const cleanup = (result) => {
      if (settled) return;
      settled = true;
      if (activeModalCancel === cancelThis) activeModalCancel = null;
      modalBackdrop.classList.add('hidden');
      modalOk.onclick = null;
      modalCancel.onclick = null;
      document.removeEventListener('keydown', onKey);
      resolve(result);
    };
    const cancelThis = () => cleanup(null);
    activeModalCancel = cancelThis;

    const submit = () => {
      const values = {};
      for (const [k, inp] of Object.entries(inputs)) {
        values[k] = inp.value;
      }
      cleanup(values);
    };

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cleanup(null);
      } else if (e.key === 'Enter' && !htmlContent) {
        e.preventDefault();
        submit();
      }
    };

    modalOk.onclick = submit;
    modalCancel.onclick = cancelThis;
    document.addEventListener('keydown', onKey);
    modalBackdrop.classList.remove('hidden');

    const firstInput = Object.values(inputs)[0];
    if (firstInput) {
      requestAnimationFrame(() => {
        firstInput.focus();
        firstInput.select();
      });
    }
  });
}

// ==================== Image Paste & Drag-Drop (Fixes F34, F35, F36, F37) ====================
function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      resolve(dataUrl.split(',')[1] || '');
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function handlePasteImageFile(file, dropPos = null) {
  const targetSession = docSessionId;
  const base64Data = await readFileAsBase64(file);
  if (!base64Data || targetSession !== docSessionId) return;

  const rawExt = (file.type?.split('/')[1] || 'png').toLowerCase();
  const ext = rawExt === 'jpeg' ? 'jpg' : rawExt === 'svg+xml' ? 'svg' : rawExt;
  const saved = await window.marky.savePastedImage({
    docPath: currentFilePath,
    base64Data,
    ext
  });
  if (targetSession !== docSessionId || !saved?.markdownSrc || !editor) return;

  if (dropPos !== null) {
    const safePos = Math.max(0, Math.min(dropPos, editor.state.doc.content.size));
    editor.chain().focus().setTextSelection(safePos).setImage({ src: saved.markdownSrc, alt: 'image' }).run();
  } else {
    editor.chain().focus().setImage({ src: saved.markdownSrc, alt: 'image' }).run();
  }
  showStatus(`图片已保存到 ${saved.markdownSrc}`);
}

async function handleDropFiles(files, dropPos = null) {
  const targetSession = docSessionId;
  let insertPos = dropPos;

  for (const file of files) {
    if (targetSession !== docSessionId) return;
    // F34 FIX: Use Electron 35 webUtils.getPathForFile exposed via preload
    let filePath = '';
    try {
      filePath = window.marky?.getPathForFile?.(file) || '';
    } catch {
      filePath = '';
    }

    if (DOCUMENT_EXT_RE.test(file.name) && filePath) {
      await window.marky.openInNewWindow(filePath);
    } else if (file.type?.startsWith('image/') || IMAGE_EXT_RE.test(file.name)) {
      if (filePath) {
        const saved = await window.marky.copyImageToAssets({ docPath: currentFilePath, sourcePath: filePath });
        if (targetSession !== docSessionId) return;
        if (saved?.markdownSrc && editor) {
          if (insertPos !== null) {
            const safePos = Math.max(0, Math.min(insertPos, editor.state.doc.content.size));
            editor.chain().focus().setTextSelection(safePos).setImage({ src: saved.markdownSrc, alt: file.name }).run();
            insertPos = editor.state.selection.to;
          } else {
            editor.chain().focus().setImage({ src: saved.markdownSrc, alt: file.name }).run();
          }
          showStatus(`已插入图片：${file.name}`);
        }
      } else {
        await handlePasteImageFile(file, insertPos);
        if (editor && insertPos !== null) insertPos = editor.state.selection.to;
      }
    }
  }
}

// ==================== Link Ctrl+Click (External, #Heading, Relative .md) ====================
function handleLinkActivate(href) {
  if (!href) return;
  if (href.startsWith('#')) {
    const targetSlug = decodeURIComponent(href.slice(1)).trim().toLowerCase();
    const match = outlineHeadings.find((h) => h.text.toLowerCase() === targetSlug || h.text.toLowerCase().replace(/\s+/g, '-') === targetSlug);
    if (match && typeof match.pos === 'number' && editor) {
      editor.chain().focus().setTextSelection(match.pos + 1).run();
      try {
        const domAt = editor.view.domAtPos(match.pos + 1);
        const el = domAt.node.nodeType === 1 ? domAt.node : domAt.node.parentElement;
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      } catch {}
    }
    return;
  }
  if (/^(https?:\/\/|mailto:)/i.test(href)) {
    window.marky?.openExternal(href);
    return;
  }
  if (DOCUMENT_EXT_RE.test(href.split('#')[0])) {
    const cleanHref = href.split('#')[0];
    window.marky?.openRelativeFile?.({ docPath: currentFilePath, href: cleanHref }).then((res) => {
      if (res && res.ok === false && res.error) {
        showStatus(`无法打开链接文件：${res.error}`, 4000);
      }
    });
  }
}

// ==================== Focus Guard for Global Inputs (Fixes F18) ====================
function isTypingInUiInput() {
  const active = document.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return false;
}

// ==================== Menu & Shortcut Command Dispatcher ====================
async function executeCommand(cmd, arg) {
  if (cmd === 'prefs:autoSave') {
    autoSaveEnabled = !!arg;
    updateAutoSaveButton();
    if (autoSaveEnabled && isDirty && currentFilePath && !autoSavePausedForConflict) {
      saveCurrentFile({ isAuto: true });
    }
    showStatus(autoSaveEnabled ? '已开启自动保存（仍可随时 Ctrl+S 手动保存）' : '已关闭自动保存');
    return;
  }

  switch (cmd) {
    case 'file:open':
      return openFileViaDialog();
    case 'file:quickOpen':
      return openQuickOpen();
    case 'folder:open':
      return openFolderViaDialog();
    case 'file:save':
      return saveCurrentFile({ isAuto: false });
    case 'file:saveAs':
      return saveCurrentFileAs();
    case 'file:reveal':
      if (currentFilePath) return window.marky.revealInExplorer(currentFilePath);
      showStatus('当前文档尚未保存');
      return;
    case 'export:pdf':
      return handleExportPDF();
    case 'export:html':
      return handleExportHTML();
    case 'export:print':
      return handlePrintDocument();

    case 'edit:undo':
      if (isTypingInUiInput()) {
        document.execCommand('undo');
        return;
      }
      if (isSourceMode && sourceEditor) return sourceEditor.undo();
      return editor?.chain().focus().undo().run();
    case 'edit:redo':
      if (isTypingInUiInput()) {
        document.execCommand('redo');
        return;
      }
      if (isSourceMode && sourceEditor) return sourceEditor.redo();
      return editor?.chain().focus().redo().run();
    case 'edit:find':
      return openFindBar(false);
    case 'edit:replace':
      return openFindBar(true);
    case 'edit:findNext':
      if (findBar.classList.contains('hidden')) return openFindBar(false);
      return stepFind(1);
    case 'edit:findPrev':
      if (findBar.classList.contains('hidden')) return openFindBar(false);
      return stepFind(-1);
    case 'edit:pastePlain': {
      try {
        const text = await navigator.clipboard.readText();
        if (!text) return;
        if (isTypingInUiInput()) {
          const el = document.activeElement;
          if (el && typeof el.selectionStart === 'number') {
            const s = el.selectionStart;
            const e = el.selectionEnd;
            el.value = el.value.slice(0, s) + text + el.value.slice(e);
            el.selectionStart = el.selectionEnd = s + text.length;
            el.dispatchEvent(new Event('input', { bubbles: true }));
          }
          return;
        }
        if (isSourceMode && sourceEditor) {
          const sel = sourceEditor.view.state.selection.main;
          sourceEditor.view.dispatch({ changes: { from: sel.from, to: sel.to, insert: text } });
        } else if (editor) {
          editor.view.dispatch(editor.state.tr.insertText(text));
          editor.commands.focus();
        }
      } catch {}
      return;
    }
    case 'edit:copyMarkdown': {
      // F11 FIX: Copy selected slice as Markdown if selection is non-empty; else copy whole doc!
      let md = '';
      if (isSourceMode && sourceEditor) {
        const sel = sourceEditor.view.state.selection.main;
        md = sel.from !== sel.to
          ? sourceEditor.view.state.sliceDoc(sel.from, sel.to)
          : sourceEditor.getValue();
      } else if (editor) {
        const { from, to } = editor.state.selection;
        if (from !== to) {
          try {
            const slice = editor.state.doc.slice(from, to);
            const tempDoc = editor.schema.topNodeType.create(null, slice.content);
            md = docToMarkdown(tempDoc, null, currentEol).trim();
          } catch {
            // Partial selection inside list/table/blockquote cell: wrap inline content in a paragraph or fall back to plain text
            try {
              const slice = editor.state.doc.slice(from, to);
              const wrapped = editor.schema.nodes.paragraph.create(null, slice.content);
              const tempDoc = editor.schema.topNodeType.create(null, wrapped);
              md = docToMarkdown(tempDoc, null, currentEol).trim();
            } catch {
              md = editor.state.doc.textBetween(from, to, '\n', ' ').trim();
            }
          }
        } else {
          md = getCurrentMarkdown();
        }
      }
      await navigator.clipboard.writeText(md);
      showStatus(editor && !isSourceMode && editor.state.selection.from !== editor.state.selection.to
        ? '已复制选中内容为 Markdown'
        : '已复制整篇文档的 Markdown 源码');
      return;
    }

    case 'view:toggleSidebar':
      return setSidebarVisible(sidebarEl.classList.contains('collapsed'));
    case 'view:outline':
      setSidebarVisible(true);
      return switchSidebarTab('outline');
    case 'view:files':
      setSidebarVisible(true);
      return switchSidebarTab('files');
    case 'view:toggleSource':
      return toggleSourceMode();
    case 'view:toggleFocus':
      document.body.classList.toggle('focus-mode');
      updateEditorOverlays();
      showStatus(document.body.classList.contains('focus-mode') ? '已开启专注模式 (F8)' : '已关闭专注模式');
      return;
    case 'view:toggleTypewriter':
      document.body.classList.toggle('typewriter-mode');
      updateEditorOverlays();
      showStatus(document.body.classList.contains('typewriter-mode') ? '已开启打字机模式 (F9)' : '已关闭打字机模式');
      return;
    case 'view:zoomIn':
      return applyFontSize(editorFontSize + 1);
    case 'view:zoomOut':
      return applyFontSize(editorFontSize - 1);
    case 'view:zoomReset':
      return applyFontSize(16);

    case 'help:shortcuts':
      return openModal({
        title: `${APP_NAME} 常用快捷键与源码语法（对齐 Typora）`,
        showCancel: false,
        okText: '知道了',
        htmlContent: `
          <table class="shortcuts-table">
            <tr><td>快速打开 / 新建 / 打开 / 保存</td><td>Ctrl+P / N / O / S</td></tr>
            <tr><td>重新打开关闭的文件 / 全屏</td><td>Ctrl+Shift+T / F11</td></tr>
            <tr><td>导出 PDF / 打印</td><td>Ctrl+Shift+E / Ctrl+Shift+P</td></tr>
            <tr><td>文字颜色：红 / 蓝 / 绿 / 紫 / 清除</td><td>Ctrl+Alt+1 / 2 / 3 / 4 / 0</td></tr>
            <tr><td>1~6 级标题 / 段落正文</td><td>Ctrl + 1~6 / Ctrl + 0</td></tr>
            <tr><td>表格内增行 / 删行 / 跳出表格</td><td>Ctrl+Enter / Ctrl+Shift+Bksp / Ctrl+Shift+Enter</td></tr>
            <tr><td>加粗 / 斜体 / 下划线 / 代码 / 删除线</td><td>Ctrl+B / I / U / Shift+\` / Alt+Shift+5</td></tr>
            <tr><td>源码输入：代码 / 高亮 / 上标 / 下标</td><td>\`\` 或 \`code\` / ==高亮== / ^上标^ / ~下标~</td></tr>
            <tr><td>插入目录 / 管道建表 / 代码块 / 公式块</td><td>[TOC]回车 / |a|b|回车 / \`\`\`语言回车 / $$回车</td></tr>
            <tr><td>分支树结构（格式化 / 实时 \`\`\`tree）</td><td>Ctrl+Shift+B / \`\`\`tree回车（Tab降级 / Shift+Tab升级）</td></tr>
            <tr><td>源代码模式 / 侧边栏 / 纯文本粘贴</td><td>Ctrl+/ 、Ctrl+Shift+L 、Ctrl+Shift+V</td></tr>
            <tr><td>查找 / 替换 / 下一个 / 专注 / 打字机</td><td>Ctrl+F / H / F3 / F8 / F9</td></tr>
          </table>
        `
      });

    case 'format:color': {
      if (isTypingInUiInput()) return;
      const now = Date.now();
      if (now - lastColorActionTs < 80) return;
      lastColorActionTs = now;
      if (isSourceMode && sourceEditor) {
        sourceEditor.applyColorTag(arg);
      } else {
        applyTextColor(editor, arg);
      }
      return;
    }

    case 'format:clearColor': {
      if (isTypingInUiInput()) return;
      if (isSourceMode && sourceEditor) {
        sourceEditor.clearColorTag();
      } else {
        clearTextColor(editor);
      }
      return;
    }
  }

  if (isSourceMode || !editor || isTypingInUiInput()) return;

  switch (cmd) {
    case 'block:heading':
      editor.chain().focus().toggleHeading({ level: Number(arg) || 1 }).run();
      break;
    case 'block:paragraph':
      editor.chain().focus().setParagraph().run();
      break;
    case 'block:blockquote':
      editor.chain().focus().toggleBlockquote().run();
      break;
    case 'block:orderedList':
      editor.chain().focus().toggleOrderedList().run();
      break;
    case 'block:bulletList':
      editor.chain().focus().toggleBulletList().run();
      break;
    case 'block:taskList':
      editor.chain().focus().toggleTaskList().run();
      break;

    case 'insert:toc':
      editor.chain().focus().insertContent([{ type: 'tocBlock' }, { type: 'paragraph' }]).run();
      break;
    case 'insert:hr':
      editor.chain().focus().setHorizontalRule().run();
      break;
    case 'insert:codeBlock':
      editor.chain().focus().toggleCodeBlock().run();
      break;
    case 'format:branchTree': {
      // 1. Inside a code block: format/re-format indented lines into Unicode branch tree
      if (editor.isActive('codeBlock')) {
        if (formatActiveCodeBlockAsTree(editor)) {
          showStatus('已整理为分支树结构（语言选 tree 后按回车/Tab 可实时自动连线）', 3200);
        }
        break;
      }
      // 2. Inside a list: convert the outermost list cleanly into a ```tree code block
      const { state, view } = editor;
      const { $from, from, to, empty } = state.selection;
      let outerListDepth = -1;
      for (let d = 1; d <= $from.depth; d++) {
        const name = $from.node(d).type.name;
        if (name === 'bulletList' || name === 'orderedList' || name === 'taskList') {
          outerListDepth = d;
          break;
        }
      }
      if (outerListDepth > 0 && !editor.isActive('table')) {
        const listNode = $from.node(outerListDepth);
        const treeText = listNodeToBranchTree(listNode);
        const listStart = $from.before(outerListDepth);
        const listEnd = $from.after(outerListDepth);
        const codeNode = state.schema.nodes.codeBlock.create(
          { language: 'tree' },
          treeText ? state.schema.text(treeText) : null
        );
        const trailingP = state.schema.nodes.paragraph.create();
        const tr = state.tr.replaceWith(listStart, listEnd, [codeNode, trailingP]);
        tr.setSelection(TextSelection.near(tr.doc.resolve(listStart + 1), 1));
        view.dispatch(tr.scrollIntoView());
        editor.commands.focus();
        showStatus('已将列表转换为分支树结构', 2800);
        break;
      }
      // 3. Non-empty text selection outside table: convert selected lines to ```tree code block (schema-safe)
      if (!empty && !editor.isActive('table')) {
        const rawSel = state.doc.textBetween(from, to, '\n', ' ');
        const formatted = formatBranchTreeText(rawSel).text;
        editor
          .chain()
          .focus()
          .insertContent([
            {
              type: 'codeBlock',
              attrs: { language: 'tree' },
              content: formatted ? [{ type: 'text', text: formatted }] : []
            },
            { type: 'paragraph' }
          ])
          .run();
        showStatus('已将选中文本整理为分支树结构', 2800);
        break;
      }
      // 4. Empty cursor on normal block: insert a live ```tree code block deterministically with cursor inside it
      if (!editor.isActive('table')) {
        const codeNode = state.schema.nodes.codeBlock.create({ language: 'tree' });
        const trailingP = state.schema.nodes.paragraph.create();
        const isEmptyPara = $from.parent.type.name === 'paragraph' && $from.parent.content.size === 0;
        const parentContainer = $from.depth >= 2 ? $from.node($from.depth - 1).type.name : 'doc';
        const isFirstInListItem =
          (parentContainer === 'listItem' || parentContainer === 'taskItem') &&
          $from.index($from.depth - 1) === 0;
        if (isEmptyPara && !isFirstInListItem) {
          const pStart = $from.before($from.depth);
          const pEnd = $from.after($from.depth);
          const tr = state.tr.replaceWith(pStart, pEnd, [codeNode, trailingP]);
          tr.setSelection(TextSelection.near(tr.doc.resolve(pStart + 1), 1));
          view.dispatch(tr.scrollIntoView());
        } else {
          const insertPos = $from.depth === 0 ? $from.pos : $from.after(1);
          const tr = state.tr.insert(insertPos, [codeNode, trailingP]);
          tr.setSelection(TextSelection.near(tr.doc.resolve(insertPos + 1), 1));
          view.dispatch(tr.scrollIntoView());
        }
        editor.commands.focus();
        showStatus('已插入实时分支树：输入根节点后回车生成分支，Tab 降级 / Shift+Tab 升级', 4200);
      }
      break;
    }
    case 'format:unformatBranchTree':
      if (editor.isActive('codeBlock') && unformatActiveCodeBlockTree(editor)) {
        showStatus('已还原为纯缩进文本', 2200);
      }
      break;
    case 'insert:mathBlock':
      editor.chain().focus().insertContent([{ type: 'blockMath', attrs: { latex: '' } }, { type: 'paragraph' }]).run();
      break;
    case 'insert:inlineMath':
      editor.chain().focus().insertContent({ type: 'inlineMath', attrs: { latex: '' } }).run();
      break;
    case 'insert:mermaid':
      editor.chain().focus().insertContent([
        { type: 'mermaidBlock', attrs: { code: 'graph LR\n  A[输入] --> B[处理]\n  B --> C[输出]' } },
        { type: 'paragraph' }
      ]).run();
      break;
    case 'insert:table': {
      const res = await openModal({
        title: '插入表格',
        fields: [
          { name: 'rows', label: '行数（含表头）', type: 'number', value: '3' },
          { name: 'cols', label: '列数', type: 'number', value: '3' }
        ]
      });
      if (res) {
        const rows = Math.max(2, Math.min(30, parseInt(res.rows, 10) || 3));
        const cols = Math.max(1, Math.min(15, parseInt(res.cols, 10) || 3));
        editor.chain().focus().insertTable({ rows, cols, withHeaderRow: true }).run();
      }
      break;
    }
    case 'insert:link': {
      const attrs = editor.getAttributes('link') || {};
      const res = await openModal({
        title: '插入 / 编辑超链接',
        fields: [
          { name: 'href', label: '链接地址 (URL / #标题 / ./其他文件.md)', value: attrs.href || '', placeholder: 'https://...' },
          { name: 'title', label: '悬停标题（可选）', value: attrs.title || '', placeholder: '' }
        ]
      });
      if (res !== null) {
        const href = res.href.trim();
        const cleanedHref = href.replace(/[\u0000-\u001f\u007f]+/g, '');
        if (/^(?:javascript|vbscript):|^data:text\/html/i.test(cleanedHref)) {
          showStatus('已阻止不安全的链接协议', 3000);
          break;
        }
        const title = res.title.trim() || null;
        if (!href) {
          editor.chain().focus().unsetLink().run();
        } else if (editor.state.selection.empty && !editor.isActive('link')) {
          editor
            .chain()
            .focus()
            .insertContent({
              type: 'text',
              text: title || href,
              marks: [{ type: 'link', attrs: { href, title } }]
            })
            .run();
        } else {
          editor.chain().focus().extendMarkRange('link').setLink({ href, title }).run();
        }
      }
      break;
    }
    case 'insert:image': {
      const targetSession = docSessionId;
      const chosen = await window.marky.chooseImageDialog();
      if (chosen && targetSession === docSessionId) {
        const copied = await window.marky.copyImageToAssets({ docPath: currentFilePath, sourcePath: chosen });
        if (copied?.markdownSrc && targetSession === docSessionId) {
          editor.chain().focus().setImage({ src: copied.markdownSrc, alt: getBaseName(chosen) }).run();
        }
      }
      break;
    }

    case 'format:bold':
      editor.chain().focus().toggleBold().run();
      break;
    case 'format:italic':
      editor.chain().focus().toggleItalic().run();
      break;
    case 'format:underline':
      editor.chain().focus().toggleUnderline().run();
      break;
    case 'format:code':
      editor.chain().focus().toggleCode().run();
      break;
    case 'format:strike':
      editor.chain().focus().toggleStrike().run();
      break;
    case 'format:highlight':
      editor.chain().focus().toggleHighlight().run();
      break;
    case 'format:superscript':
      editor.chain().focus().toggleSuperscript().run();
      break;
    case 'format:subscript':
      editor.chain().focus().toggleSubscript().run();
      break;
    case 'format:clear':
      editor.chain().focus().unsetAllMarks().run();
      break;

    case 'table:addRowBefore':
      editor.chain().focus().addRowBefore().run();
      break;
    case 'table:addRowAfter':
      editor.chain().focus().addRowAfter().run();
      break;
    case 'table:deleteRow':
      editor.chain().focus().deleteRow().run();
      break;
    case 'table:addColBefore':
      editor.chain().focus().addColumnBefore().run();
      break;
    case 'table:addColAfter':
      editor.chain().focus().addColumnAfter().run();
      break;
    case 'table:deleteCol':
      editor.chain().focus().deleteColumn().run();
      break;
    case 'table:alignLeft':
      setTableColumnAlignment(editor, 'left');
      break;
    case 'table:alignCenter':
      setTableColumnAlignment(editor, 'center');
      break;
    case 'table:alignRight':
      setTableColumnAlignment(editor, 'right');
      break;
    case 'table:deleteTable':
      editor.chain().focus().deleteTable().run();
      break;
  }
}

// ==================== Event Wiring ====================
function wireUIEvents() {
  tabFiles.addEventListener('click', () => switchSidebarTab('files'));
  tabOutline.addEventListener('click', () => switchSidebarTab('outline'));
  btnToggleSidebar.addEventListener('click', () => executeCommand('view:toggleSidebar'));
  btnToggleSource.addEventListener('click', () => executeCommand('view:toggleSource'));
  btnAutoSave?.addEventListener('click', () => {
    window.marky?.setAutoSave(!autoSaveEnabled);
  });

  window.addEventListener('blur', () => {
    if (autoSaveEnabled && !autoSavePausedForConflict && isDirty && currentFilePath) {
      saveCurrentFile({ isAuto: true });
    }
  });

  document.getElementById('btn-open-file').addEventListener('click', openFileViaDialog);
  document.getElementById('btn-open-folder').addEventListener('click', openFolderViaDialog);
  document.getElementById('btn-refresh-files').addEventListener('click', refreshFileTree);
  document.getElementById('btn-new-file-in-folder').addEventListener('click', async () => {
    if (!currentFolderPath) {
      await openFolderViaDialog();
      if (!currentFolderPath) return;
    }
    const res = await openModal({
      title: '新建 Markdown 文件',
      fields: [{ name: 'name', label: '文件名（自动补全 .md）', placeholder: '例如：期末复习笔记.md' }]
    });
    if (res?.name?.trim()) {
      const created = await window.marky.createFileInFolder({
        folderPath: currentFolderPath,
        fileName: res.name.trim()
      });
      if (created?.created) {
        await refreshFileTree();
        await window.marky.openInNewWindow(created.filePath);
      } else if (created?.error) {
        showStatus(created.error, 4000);
      }
    }
  });
  filesSearchEl.addEventListener('input', () => {
    renderFileTree(filesSearchEl.value.trim().toLowerCase());
  });

  // Sidebar drag resize
  let resizing = false;
  sidebarResizer.addEventListener('mousedown', (e) => {
    resizing = true;
    sidebarResizer.classList.add('dragging');
    e.preventDefault();
  });
  document.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    const w = Math.max(180, Math.min(480, e.clientX));
    sidebarEl.style.width = `${w}px`;
  });
  document.addEventListener('mouseup', () => {
    if (!resizing) return;
    resizing = false;
    sidebarResizer.classList.remove('dragging');
    window.marky?.savePrefs({ sidebarWidth: parseInt(sidebarEl.style.width, 10) || 250 });
  });

  // Clicking below the last block always creates/focuses a trailing paragraph
  scrollerEl.addEventListener('mousedown', (e) => {
    if (isSourceMode || !editor || e.button !== 0) return;
    const pm = writeEl.querySelector('.ProseMirror');
    if (!pm) return;
    const lastChild = pm.lastElementChild;
    if (!lastChild) {
      editor.commands.focus();
      return;
    }
    const lastRect = lastChild.getBoundingClientRect();
    if (e.clientY > lastRect.bottom + 2) {
      e.preventDefault();
      ensureTrailingParagraphAndFocus();
    }
  });

  // Footer quick color dots
  document.querySelectorAll('.fq-dot').forEach((btn) => {
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => {
      executeCommand('format:color', btn.getAttribute('data-color'));
    });
  });

  // Table toolbar
  tableToolbar.addEventListener('mousedown', (e) => e.preventDefault());
  tableToolbar.querySelectorAll('button').forEach((btn) => {
    btn.addEventListener('click', () => {
      executeCommand(`table:${btn.getAttribute('data-tcmd')}`);
    });
  });

  // Word count popover
  btnWordCount.addEventListener('click', (e) => {
    e.stopPropagation();
    wordCountPopover.classList.toggle('hidden');
  });

  // Quick Open events
  quickOpenInput.addEventListener('input', () => {
    quickOpenSelectedIdx = 0;
    renderQuickOpenList();
  });
  quickOpenInput.addEventListener('keydown', (e) => {
    const list = quickOpenList._filtered || [];
    if (e.key === 'Escape') {
      e.preventDefault();
      closeQuickOpen();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (list.length) quickOpenSelectedIdx = (quickOpenSelectedIdx + 1) % list.length;
      renderQuickOpenList();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (list.length) quickOpenSelectedIdx = (quickOpenSelectedIdx - 1 + list.length) % list.length;
      renderQuickOpenList();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = list[quickOpenSelectedIdx];
      closeQuickOpen();
      if (target) window.marky.openInNewWindow(target.path);
    }
  });
  quickOpenBackdrop.addEventListener('mousedown', (e) => {
    if (e.target === quickOpenBackdrop) closeQuickOpen();
  });

  document.addEventListener('mousedown', (e) => {
    if (!wordCountPopover.classList.contains('hidden') && !wordCountPopover.contains(e.target) && e.target !== btnWordCount) {
      wordCountPopover.classList.add('hidden');
    }
    if (!contextMenuEl.classList.contains('hidden') && !contextMenuEl.contains(e.target)) {
      hideContextMenu();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !contextMenuEl.classList.contains('hidden')) {
      hideContextMenu();
    }
  });

  // Find & Replace bar (IME-safe + debounced for large documents)
  findInput.addEventListener('input', (e) => {
    if (e.isComposing) return;
    if (findInputDebounce) clearTimeout(findInputDebounce);
    findInputDebounce = setTimeout(() => {
      findInputDebounce = null;
      computeFindMatches(true);
    }, 80);
  });
  findInput.addEventListener('compositionend', () => {
    if (findInputDebounce) {
      clearTimeout(findInputDebounce);
      findInputDebounce = null;
    }
    computeFindMatches(true);
  });
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      stepFind(e.shiftKey ? -1 : 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeFindBar();
    }
  });
  replaceInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      replaceCurrentMatch();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeFindBar();
    }
  });
  findPrevBtn.addEventListener('click', () => stepFind(-1));
  findNextBtn.addEventListener('click', () => stepFind(1));
  findCaseBtn.addEventListener('click', () => {
    findCaseSensitive = !findCaseSensitive;
    findCaseBtn.classList.toggle('active', findCaseSensitive);
    computeFindMatches(true);
  });
  findToggleReplaceBtn.addEventListener('click', () => {
    replaceRow.classList.toggle('hidden');
    if (!replaceRow.classList.contains('hidden')) replaceInput.focus();
  });
  findCloseBtn.addEventListener('click', closeFindBar);
  replaceOneBtn.addEventListener('click', replaceCurrentMatch);
  replaceAllBtn.addEventListener('click', replaceAllMatches);

  // Outline toolbar buttons (Locate / Expand All / Default Fold / Collapse All)
  btnOutlineLocate?.addEventListener('click', () => locateActiveOutlineHeading());
  btnOutlineExpandAll?.addEventListener('click', () => {
    outlineCollapseState.expandAll(outlineTree.nodes);
    renderOutlineTree();
  });
  btnOutlineDefaultFold?.addEventListener('click', () => {
    outlineCollapseState.resetDefault();
    renderOutlineTree();
  });
  btnOutlineCollapseAll?.addEventListener('click', () => {
    outlineCollapseState.collapseAll(outlineTree.nodes);
    renderOutlineTree();
  });
  // Delegated outline click & contextmenu handlers (O(1) listeners even with 500+ headings)
  outlineListEl.addEventListener('click', (e) => {
    const toggleBtn = e.target?.closest?.('.outline-toggle');
    if (toggleBtn) {
      e.preventDefault();
      e.stopPropagation();
      const idx = Number(toggleBtn.dataset.toggleIdx);
      const node = outlineTree.nodes[idx];
      if (node) {
        outlineCollapseState.toggle(node);
        renderOutlineTree();
      }
      return;
    }
    const itemEl = e.target?.closest?.('.outline-item');
    if (itemEl) {
      const idx = Number(itemEl.dataset.idx);
      const node = outlineTree.nodes[idx];
      if (node) jumpToOutlineNode(node);
    }
  });
  outlineListEl.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const itemEl = e.target?.closest?.('.outline-item');
    const node = itemEl ? outlineTree.nodes[Number(itemEl.dataset.idx)] || null : null;
    openOutlineContextMenu(e.clientX, e.clientY, node);
  });

  // Image modals & context menu
  window.addEventListener('marky-edit-image', async (e) => {
    const { src, alt, zoom, onUpdate } = e.detail;
    const res = await openModal({
      title: '图片设置与缩放',
      fields: [
        { name: 'zoom', label: '缩放比例 (%)，默认 100', type: 'number', value: String(zoom || 100) },
        { name: 'src', label: '图片路径 / URL', value: src },
        { name: 'alt', label: '替代文字 (Alt)', value: alt }
      ]
    });
    if (res) {
      const z = Math.max(10, Math.min(300, parseInt(res.zoom, 10) || 100));
      onUpdate(res.src.trim(), res.alt.trim(), z);
    }
  });
  window.addEventListener('marky-image-contextmenu', (e) => {
    openImageContextMenu(e.detail);
  });

  writeEl.addEventListener('contextmenu', (e) => {
    if (e.target?.closest?.('.typora-image-wrap')) return;
    e.preventDefault();
    openEditorContextMenu(e.clientX, e.clientY);
  });

  let scrollRaf = null;
  scrollerEl.addEventListener(
    'scroll',
    () => {
      if (!contextMenuEl.classList.contains('hidden')) {
        hideContextMenu();
      }
      if (!tableToolbar.classList.contains('hidden')) {
        positionTableToolbar();
      }
      if (!scrollRaf) {
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = null;
          updateActiveOutlineFromScroll();
        });
      }
    },
    { passive: true }
  );

  // Guarded numpad fallback for Ctrl+Alt+1..4/0 (ONLY when editor has focus, never inside inputs! Fixes F17 & F18)
  window.addEventListener('keydown', (e) => {
    if (isTypingInUiInput()) return;
    if (e.ctrlKey && e.altKey && !e.shiftKey) {
      const map = {
        Numpad1: '#D32F2F',
        Numpad2: '#1976D2',
        Numpad3: '#2E7D32',
        Numpad4: '#7B1FA2'
      };
      if (map[e.code]) {
        e.preventDefault();
        executeCommand('format:color', map[e.code]);
      } else if (e.code === 'Numpad0') {
        e.preventDefault();
        executeCommand('format:clearColor');
      }
    }
  }, true);
}

// ==================== Bootstrap ====================
async function bootstrap() {
  wireUIEvents();

  editor = createTyporaEditor({
    element: writeEl,
    onUpdate: () => {
      if (!suppressDirty) {
        hasWysiwygEdited = true;
        markDirty(true);
        scheduleOutlineAndWordRefresh();
      }
    },
    onSelectionUpdate: () => {
      updateEditorOverlays();
    },
    onPasteImage: handlePasteImageFile,
    onCopyImage: copyImageNodeToClipboard,
    onDropFiles: handleDropFiles,
    onLinkActivate: handleLinkActivate
  });

  window.marky.onMenuCommand((cmd, arg) => executeCommand(cmd, arg));
  window.marky.onThemeChanged((theme) => applyTheme(theme));

  // D06 FIX: Session-aware external change handling (never overwrites newer edits or switched files!)
  window.marky.onExternalFileChanged(async (changedPath) => {
    if (!currentFilePath || changedPath.toLowerCase() !== currentFilePath.toLowerCase()) return;
    const sessionSnapshot = docSessionId;
    if (!isDirty) {
      const data = await window.marky.readFile(changedPath);
      if (sessionSnapshot !== docSessionId || isDirty || !data?.ok) return;
      loadMarkdownIntoEditor(data.content, {
        resetHistory: true,
        fileHash: data.fileHash,
        eol: data.eol
      });
      showStatus('检测到外部修改，已自动刷新内容');
    } else {
      autoSavePausedForConflict = true;
      showConflictBanner(
        changedPath,
        '该文件在外部被修改，当前有未保存内容，已暂停自动保存。',
        { allowSaveAs: false }
      );
    }
  });

  // D10 FIX: Coordinate cross-window rename & deletion
  window.marky.onFileRenamed?.(({ oldPath, newPath }) => {
    if (currentFilePath && currentFilePath.toLowerCase() === oldPath.toLowerCase()) {
      currentFilePath = newPath;
      setCurrentDocumentDir(currentFilePath);
      updateWindowTitle();
    }
    refreshFileTree();
  });

  window.marky.onFileDeleted?.((deletedPath) => {
    if (currentFilePath && currentFilePath.toLowerCase() === deletedPath.toLowerCase()) {
      currentFilePath = null;
      currentFileHash = null;
      markDirty(true);
      showNoticeBanner('当前文件已被移到回收站，已转为未命名缓冲，如需保留请按 Ctrl+S 另存为。', [
        { label: '另存为', onClick: () => saveCurrentFileAs() },
        { label: '知道了', onClick: () => {} }
      ]);
    }
    refreshFileTree();
  });

  // D03 FIX: Close guard only confirms close if latest revision is truly saved
  window.marky.onRequestSaveBeforeClose(async () => {
    const ok = await saveCurrentFile({ isAuto: false });
    window.marky.confirmCloseReady(ok && savedRevision === docRevision);
  });

  const init = await window.marky.getInitialState();
  const p = init.prefs || {};
  autoSaveEnabled = p.autoSave !== false;
  updateAutoSaveButton();
  applyTheme(p.theme || 'github');
  if (p.fontSize) applyFontSize(p.fontSize);
  if (p.sidebarWidth) sidebarEl.style.width = `${p.sidebarWidth}px`;
  setSidebarVisible(p.sidebarVisible !== false, false);
  switchSidebarTab(p.sidebarTab || 'outline', false);

  if (init.readError) {
    // D09 FIX: Do not attach path to empty buffer on read error!
    currentFilePath = null;
    currentFolderPath = init.folderPath || null;
    updateWindowTitle();
    showNoticeBanner(`无法读取文件（${init.readError}），为防止误覆盖原文件已断开保存关联。`, [
      { label: '知道了', onClick: () => {} }
    ]);
  } else {
    currentFilePath = init.filePath || null;
    currentDisplayName = init.displayName || null;
    currentFolderPath = init.folderPath || null;
    currentFileHash = init.fileHash || null;
    currentEol = init.eol || '\n';
    setCurrentDocumentDir(currentFilePath);

    if (init.content) {
      loadMarkdownIntoEditor(init.content, {
        resetHistory: true,
        fileHash: init.fileHash,
        eol: init.eol
      });
    } else {
      updateWindowTitle();
      refreshOutline();
      refreshWordCount();
    }
  }

  await refreshFileTree();
  if (!init.readError && !init.isGuide) {
    await checkAndOfferCrashDraft(currentFilePath, init.content || '');
  }
}

// ==================== Crash-Draft Recovery UI ====================
async function checkAndOfferCrashDraft(filePath, diskContent = '') {
  if (!window.marky?.listDrafts || !window.marky?.readDraft) return;
  const sessionAtStart = docSessionId;
  try {
    const drafts = await window.marky.listDrafts();
    if (sessionAtStart !== docSessionId || !Array.isArray(drafts) || drafts.length === 0) return;

    const targetLower = filePath ? filePath.toLowerCase() : null;
    const matched = drafts.find((d) => {
      if (!d || d.docKey === draftDocKey || pendingRecoveredDraftFiles.has(d.fileName)) return false;
      if (targetLower) {
        return typeof d.filePath === 'string' && d.filePath.toLowerCase() === targetLower;
      }
      // Empty startup window: offer latest orphan untitled crash draft
      return !d.filePath && !diskContent;
    });
    if (!matched) return;

    const draft = await window.marky.readDraft(matched.fileName);
    if (sessionAtStart !== docSessionId || !draft?.ok || typeof draft.content !== 'string') return;

    const normDraft = draft.content.replace(/\r\n/g, '\n');
    const normDisk = String(diskContent || '').replace(/\r\n/g, '\n');
    // Compare against disk BEFORE discarding empty drafts so clearing a non-empty file before a crash is still recoverable!
    if (normDraft === normDisk || (!targetLower && !draft.content.trim())) {
      window.marky.deleteDraft?.(matched.fileName);
      return;
    }

    const timeLabel = draft.savedAt ? new Date(draft.savedAt).toLocaleString('zh-CN') : '上次会话';
    const labelPrefix = targetLower ? '发现该文档有未保存的恢复草稿' : '发现上次未保存的未命名草稿';
    showNoticeBanner(`${labelPrefix}（${timeLabel}），是否恢复？`, [
      {
        label: '恢复草稿',
        onClick: () => {
          if (sessionAtStart !== docSessionId) return;
          loadMarkdownIntoEditor(draft.content, { keepDirty: true, resetHistory: false, forceResetWysiwyg: true });
          hasWysiwygEdited = true;
          // Keep original crash draft on disk until a replacement draft or file save succeeds!
          pendingRecoveredDraftFiles.add(matched.fileName);
          markDirty(true);
          persistDraftNow();
          showStatus('已恢复上次未保存的草稿，请按 Ctrl+S 保存', 4500);
        }
      },
      {
        label: '丢弃草稿',
        onClick: () => {
          window.marky.deleteDraft?.(matched.fileName);
          showStatus('已丢弃旧草稿', 2000);
        }
      }
    ]);
  } catch (err) {
    console.warn('Crash draft check failed:', err);
  }
}

bootstrap();
