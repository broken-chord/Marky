const { app, BrowserWindow, Menu, dialog, ipcMain, shell, protocol, net, clipboard, nativeImage, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { pathToFileURL, fileURLToPath } = require('node:url');
const {
  APP_NAME,
  APP_USER_MODEL_ID,
  LEGACY_APP_NAME,
  PROTOCOL_SCHEME,
  LEGACY_PROTOCOL_SCHEME,
  DOCUMENT_EXTENSIONS,
  DOCUMENT_EXT_RE: DOCUMENT_EXT,
  IMAGE_EXTENSIONS,
  IMAGE_TYPES,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_BYTES: IMAGE_LIMIT,
  MAX_EXPORT_IMAGE_BYTES
} = require('./appMeta.cjs');
const { migrateLegacyProfile } = require('./migration.cjs');

// Register custom scheme for loading local images reliably (no Fetch/CORS exposure needed for <img>)
protocol.registerSchemesAsPrivileged([
  {
    scheme: PROTOCOL_SCHEME,
    privileges: {
      standard: true,
      secure: true
    }
  }
]);

const isDev = !app.isPackaged && process.env.MARKY_DEV === '1';
const PREFS_FILE = path.join(app.getPath('userData'), 'preferences.json');
const DEFAULT_PREFS = {
  theme: 'github',
  sidebarVisible: true,
  sidebarTab: 'outline',
  sidebarWidth: 250,
  recentFiles: [],
  autoSave: true,
  fontSize: 16
};

let prefs = { ...DEFAULT_PREFS };
const windowStates = new Map();

const DRAFTS_DIR = path.join(app.getPath('userData'), 'draftsRecover');
const TEMP_ASSETS = path.join(app.getPath('userData'), 'temp-assets');
const closedFiles = [];
const deleting = new Set();
const activeSaveTargets = new Set();
let appQuitting = false;
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
const randomSuffix = () => crypto.randomBytes(8).toString('hex');
const zhCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
const TRANSIENT_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function spinWaitMs(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { /* short bounded retry pause for Windows Defender/Indexer transient file locks */ }
}

function atomicWrite(target, data, expectedHash = undefined) {
  // Preserve symlinks by resolving the real target when target already exists as a symlink
  let realTarget = target;
  try {
    if (fs.lstatSync(target).isSymbolicLink()) {
      realTarget = fs.realpathSync(target);
    }
  } catch {}
  const dir = path.dirname(realTarget);
  const tmp = path.join(dir, '.' + path.basename(realTarget) + '.marky.tmp.' +
    process.pid + '.' + Date.now() + '.' + randomSuffix());
  let created = false;
  try {
    const fd = fs.openSync(tmp, 'wx', 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const retryDelays = [25, 60, 120, 240];
    for (let attempt = 0; ; attempt++) {
      // Check after flushing (and before every retry) so external edits during a lock are never clobbered.
      if (expectedHash !== undefined) {
        const current = diskHash(realTarget);
        if (current !== expectedHash) {
          throw Object.assign(new Error('文件已在外部更改'), { conflict: true, diskHash: current });
        }
      }
      try {
        fs.renameSync(tmp, realTarget);
        break;
      } catch (renameErr) {
        if (attempt < retryDelays.length && TRANSIENT_FS_CODES.has(renameErr.code)) {
          spinWaitMs(retryDelays[attempt]);
          continue;
        }
        throw renameErr;
      }
    }
  } catch (err) {
    if (created) {
      try { fs.unlinkSync(tmp); } catch (cleanup) { console.warn('Temporary file cleanup:', cleanup); }
    }
    throw err;
  }
}

function validPrefs(patch) {
  const out = {};
  if (!patch || typeof patch !== 'object') return out;
  if (['github', 'night', 'newsprint', 'pixyll', 'whitey'].includes(patch.theme)) out.theme = patch.theme;
  if (['files', 'outline'].includes(patch.sidebarTab)) out.sidebarTab = patch.sidebarTab;
  for (const key of ['sidebarVisible', 'autoSave']) {
    if (typeof patch[key] === 'boolean') out[key] = patch[key];
  }
  for (const [key, min, max] of [['sidebarWidth', 180, 480], ['fontSize', 12, 28]]) {
    if (Number.isFinite(patch[key])) out[key] = Math.max(min, Math.min(max, Math.round(patch[key])));
  }
  return out;
}

// Keep authority in the main process. Neither nested frames nor an unexpected
// navigation should inherit the document's filesystem permissions.
function owner(event) {
  const win = BrowserWindow.fromWebContents(event.sender);
  const st = win && windowStates.get(win.id);
  const frame = event.senderFrame;
  if (!st || st.win !== win || win.isDestroyed() || win.webContents !== event.sender ||
      !frame || frame !== event.sender.mainFrame) return null;
  try {
    const url = new URL(frame.url);
    url.hash = '';
    const expected = isDev ? 'http://localhost:5173/' :
      pathToFileURL(path.join(__dirname, '..', 'dist', 'index.html')).href;
    return url.href === expected ? st : null;
  } catch { return null; }
}

function handle(channel, fn) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!owner(event)) throw new Error('Unauthorized IPC sender');
    return fn(event, ...args);
  });
}

function listen(channel, fn) {
  ipcMain.on(channel, (event, ...args) => {
    if (owner(event)) fn(event, ...args);
  });
}

function broadcast(channel, payload) {
  for (const { win } of windowStates.values()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
}

function validName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 255 &&
    name === name.trim() && !name.includes('..') && !/[<>:"/\\|?*\x00-\x1f\x7f]|[. ]$/.test(name) &&
    !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i.test(name);
}

function localPath(p) {
  if (typeof p !== 'string' || !path.isAbsolute(p) || /[\0-\x1f]/.test(p)) return false;
  if (/^[\\/]{2}[?.][\\/]/.test(p) || p.slice(path.parse(p).root.length).includes(':')) return false;
  // Block UNC network shares (\\server\share) and drive-relative paths on Windows to prevent SMB/NTLM leakage
  if (process.platform === 'win32' && !/^[a-zA-Z]:[\\/]/.test(p)) return false;
  return true;
}

function inside(root, file) {
  const rel = path.relative(root, file);
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

// Check lexical containment first, then resolve junctions/symlinks. For a new
// file the parent must already exist and be inside the same canonical root.
function authorized(root, file) {
  if (!root || !localPath(file) || !inside(root, file)) return false;
  try {
    const base = fs.realpathSync(root);
    const target = fs.existsSync(file) ? fs.realpathSync(file) :
      path.join(fs.realpathSync(path.dirname(file)), path.basename(file));
    return inside(base, target);
  } catch { return false; }
}

function sameFile(a, b) {
  return !!a && !!b && normalizePathKey(a) === normalizePathKey(b);
}

function permittedDocument(st, file) {
  if (!localPath(file) || !DOCUMENT_EXT.test(file)) return false;
  return sameFile(st.filePath, file) || authorized(st.folderPath, file) ||
    st.grants.has(normalizePathKey(file)) || prefs.recentFiles.some(p => sameFile(p, file));
}

function grantFile(st, file) {
  if (!localPath(file)) return;
  if (st.grants.size >= 256) st.grants.delete(st.grants.values().next().value);
  st.grants.add(normalizePathKey(file));
}

function focusOther(st, file) {
  const other = findWindowByFilePath(file);
  if (!other || other === st) return false;
  if (other.win.isMinimized()) other.win.restore();
  other.win.focus();
  return true;
}

function readDocument(file) {
  const stat = fs.statSync(file);
  if (!stat.isFile()) {
    throw new Error('目标不是有效文件');
  }
  if (stat.size > MAX_DOCUMENT_BYTES) {
    throw new Error(`文件过大（超过 ${Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB），无法直接打开`);
  }
  const bytes = fs.readFileSync(file);
  const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  if (content.includes('\0')) throw new Error('文件可能是二进制文件或不是 UTF-8 文本');
  return { content, fileHash: hash(bytes), eol: content.match(/\r?\n/)?.[0] || '\n' };
}

function diskHash(file) {
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > MAX_DOCUMENT_BYTES) return '__TOO_LARGE__';
    return hash(fs.readFileSync(file));
  } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

function bindDocument(st, file, data, folder = st.folderPath) {
  const changed = st.filePath !== file;
  st.filePath = file;
  st.folderPath = folder || path.dirname(file);
  st.fileHash = data.fileHash;
  st.eol = data.eol;
  st.bom = data.content.startsWith('\uFEFF');
  st.readError = null;
  if (changed || !st.watcher) watchFileForState(st);
  if (changed) addRecentFile(file);
}

function draftPath(docKey) {
  if (typeof docKey !== 'string' || !docKey.trim()) throw new Error('Invalid draft key');
  return path.join(DRAFTS_DIR, hash(docKey) + '.json');
}

function loadPrefs() {
  try {
    if (fs.existsSync(PREFS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8'));
      prefs = { ...DEFAULT_PREFS, ...validPrefs(parsed), recentFiles: Array.isArray(parsed.recentFiles)
        ? parsed.recentFiles.filter(localPath).slice(0, 15) : [] };
    }
  } catch {
    prefs = { ...DEFAULT_PREFS };
  }
}

function persistPrefs() {
  try {
    fs.mkdirSync(path.dirname(PREFS_FILE), { recursive: true });
    atomicWrite(PREFS_FILE, JSON.stringify(prefs, null, 2));
  } catch (err) {
    console.error('Failed to save prefs:', err);
  }
}

function updateWindowsJumpList() {
  if (process.platform !== 'win32') return;
  try {
    const exePath = process.execPath;
    const icoPath = path.join(__dirname, '..', 'assets', 'icon.ico');
    const iconLocation = fs.existsSync(icoPath) ? icoPath : exePath;

    const removed = new Set();
    for (const item of app.getJumpListSettings().removedItems || []) {
      for (const value of [item.path, item.description, item.args]) {
        if (value) removed.add(normalizePathKey(value.replace(/^"|"$/g, '')));
      }
    }
    const recentItems = (prefs.recentFiles || [])
      .filter((fp) => {
        try { return !removed.has(normalizePathKey(fp)) && fs.existsSync(fp); } catch { return false; }
      })
      .slice(0, 12)
      .map((fp) => ({
        type: 'task',
        title: path.basename(fp),
        description: fp,
        program: exePath,
        args: `"${fp}"`,
        iconPath: iconLocation,
        iconIndex: 0
      }));

    const categories = [];
    if (recentItems.length > 0) {
      categories.push({
        type: 'custom',
        name: '最近',
        items: recentItems
      });
    }
    categories.push({
      type: 'tasks',
      items: [
        {
          type: 'task',
          title: '新建',
          description: `新建空白 ${APP_NAME} 窗口`,
          program: exePath,
          args: '--new-window',
          iconPath: iconLocation,
          iconIndex: 0
        }
      ]
    });

    const status = app.setJumpList(categories);
    if (status !== 'ok') console.warn('JumpList update failed:', status);
  } catch (err) {
    console.error('Failed to update Windows JumpList:', err);
  }
}

function addRecentFile(filePath) {
  if (!filePath) return;
  const norm = path.resolve(filePath);
  prefs.recentFiles = [
    norm,
    ...(prefs.recentFiles || []).filter((p) => p.toLowerCase() !== norm.toLowerCase())
  ].slice(0, 15);
  persistPrefs();
  try {
    app.addRecentDocument(norm);
  } catch {}
  updateWindowsJumpList();
  buildApplicationMenu();
}

function normalizePathKey(filePath) {
  if (!filePath) return '';
  try { return fs.realpathSync(filePath).toLowerCase(); }
  catch { return path.resolve(filePath).toLowerCase(); }
}

function extractFilePathsFromArgv(argv, workingDirectory) {
  const candidates = [];
  // In packaged app: argv[0] is Marky.exe, args start at index 1.
  // In dev/electron .: argv[0] is electron.exe, argv[1] might be '.' or script path.
  const startIdx = app.isPackaged ? 1 : 2;
  for (let i = startIdx; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg || arg.startsWith('-')) continue;
    if (arg === '.' || arg === './') continue;
    let resolved = arg;
    if (!path.isAbsolute(resolved) && workingDirectory) {
      resolved = path.resolve(workingDirectory, resolved);
    } else {
      resolved = path.resolve(resolved);
    }
    try {
      if (!DOCUMENT_EXT.test(resolved)) continue;
      if (fs.existsSync(resolved)) {
        if (fs.statSync(resolved).isFile()) candidates.push(resolved);
      } else {
        candidates.push(resolved);
      }
    } catch {
      // ignore invalid path arguments
    }
  }
  return candidates;
}

function findWindowByFilePath(filePath) {
  const targetKey = normalizePathKey(filePath);
  if (!targetKey) return null;
  for (const state of windowStates.values()) {
    if (state.filePath && normalizePathKey(state.filePath) === targetKey && !state.win.isDestroyed()) {
      return state;
    }
  }
  return null;
}

function watchFileForState(st) {
  clearTimeout(st.watchTimer);
  st.watcher?.close();
  st.watcher = null;
  const file = st.filePath;
  if (!file) return;
  // Watch the directory so an atomic replacement cannot strand us on the old inode.
  const check = () => {
    if (st.win.isDestroyed() || st.filePath !== file) return;
    if (st.selfWriteUntil && Date.now() < st.selfWriteUntil) {
      try {
        if (diskHash(file) === st.fileHash) return;
      } catch {}
    }
    try {
      if (diskHash(file) === st.fileHash) return;
    } catch { /* A locked or unreadable file still requires renderer attention. */ }
    st.win.webContents.send('file:externalChanged', file);
  };
  try {
    st.watcher = fs.watch(path.dirname(file), { persistent: false }, (type, name) => {
      if (type !== 'change' && type !== 'rename') return;
      if (name && String(name).toLowerCase() !== path.basename(file).toLowerCase()) return;
      clearTimeout(st.watchTimer);
      st.watchTimer = setTimeout(check, 300);
    });
    st.watcher.on('error', err => {
      console.warn('File watcher:', err.message);
      st.watcher?.close();
      st.watcher = null;
      check();
    });
  } catch (err) { console.warn('File watcher:', err.message); }
}

function createEditorWindow(filePath = null, options = {}) {
  const { initialContent = null, displayName = null, isGuide = false } = options || {};
  if (filePath) {
    const existing = findWindowByFilePath(filePath);
    if (existing) {
      if (existing.win.isMinimized()) existing.win.restore();
      existing.win.focus();
      return existing.win;
    }
  } else if (isGuide) {
    for (const existing of windowStates.values()) {
      if (existing.isGuide && !existing.win.isDestroyed()) {
        if (existing.win.isMinimized()) existing.win.restore();
        existing.win.focus();
        return existing.win;
      }
    }
  }

  // Cascade new windows slightly like Windows Typora
  const offset = (windowStates.size % 8) * 28;
  const focused = BrowserWindow.getFocusedWindow();
  let x, y;
  if (focused && !focused.isDestroyed()) {
    const bounds = focused.getBounds();
    x = bounds.x + 28;
    y = bounds.y + 28;
  }

  const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
  const win = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 640,
    minHeight: 460,
    x: x ?? (120 + offset),
    y: y ?? (80 + offset),
    title: filePath
      ? `${path.basename(filePath)} - ${APP_NAME}`
      : `${displayName || 'Untitled'} - ${APP_NAME}`,
    backgroundColor: prefs.theme === 'night' ? '#363B40' : '#FFFFFF',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false
    }
  });

  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-redirect', event => event.preventDefault());
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const resolvedPath = filePath ? path.resolve(filePath) : null;
  const state = {
    win,
    filePath: resolvedPath,
    folderPath: resolvedPath ? path.dirname(resolvedPath) : null,
    initialContent: !resolvedPath && typeof initialContent === 'string' ? initialContent : null,
    displayName: !resolvedPath && displayName ? String(displayName) : null,
    isGuide: !resolvedPath && !!isGuide,
    dirty: false,
    watcher: null,
    watchTimer: null,
    grants: new Set(),
    fileHash: null,
    readError: null,
    eol: '\n',
    bom: false,
    saving: false,
    selfWriteUntil: 0,
    closingSave: false,
    closingSaveTimer: null,
    closingDialogOpen: false,
    forceClosing: false,
    draftKeys: new Set(),
    pendingBinds: new Map()
  };
  windowStates.set(win.id, state);

  win.webContents.on('render-process-gone', () => {
    clearTimeout(state.closingSaveTimer);
    state.closingSave = false;
    state.closingDialogOpen = false;
  });

  if (resolvedPath) {
    addRecentFile(resolvedPath);
  }

  win.once('ready-to-show', () => {
    win.show();
    win.focus();
  });

  const promptClose = async (st) => {
    if (st.closingDialogOpen || st.closingSave || win.isDestroyed()) return;
    st.closingDialogOpen = true;
    try {
      const displayName = st.filePath ? path.basename(st.filePath) : '未命名文档';
      const opts = {
        type: 'question',
        buttons: ['保存', '不保存', '取消'],
        defaultId: 0,
        cancelId: 2,
        title: APP_NAME,
        message: `是否保存对“${displayName}”的更改？`,
        detail: '如果不保存，你最近的修改将会丢失。'
      };
      const choice = typeof dialog.showMessageBox === 'function'
        ? (await dialog.showMessageBox(win, opts)).response
        : dialog.showMessageBoxSync(win, opts);

      if (win.isDestroyed()) return;
      if (choice === 0) {
        if (st.closingSave) return;
        st.closingSave = true;
        clearTimeout(st.closingSaveTimer);
        st.closingSaveTimer = setTimeout(() => {
          st.closingSave = false;
        }, 20000);
        win.webContents.send('window:requestSaveBeforeClose');
      } else if (choice === 1) {
        for (const dk of st.draftKeys) {
          try { fs.rmSync(draftPath(dk), { force: true }); } catch {}
        }
        st.draftKeys.clear();
        st.forceClosing = true;
        win.close();
      } else {
        appQuitting = false;
      }
    } finally {
      st.closingDialogOpen = false;
    }
  };

  win.on('close', (event) => {
    const st = windowStates.get(win.id);
    if (!st || st.forceClosing || !st.dirty) return;
    event.preventDefault();
    if (st.closingSave || st.closingDialogOpen) return;
    promptClose(st);
  });

  win.on('closed', () => {
    const st = windowStates.get(win.id);
    if (st?.filePath) {
      closedFiles.push(st.filePath);
      if (closedFiles.length > 40) closedFiles.shift();
    }
    clearTimeout(st?.watchTimer);
    clearTimeout(st?.closingSaveTimer);
    if (st?.watcher) {
      try { st.watcher.close(); } catch {}
    }
    windowStates.delete(win.id);
    if (appQuitting && windowStates.size === 0) {
      app.quit();
    }
  });

  if (isDev) {
    win.loadURL('http://localhost:5173');
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  return win;
}

function sendMenuCmd(cmd, arg) {
  const win = BrowserWindow.getFocusedWindow();
  if (win && !win.isDestroyed()) {
    win.webContents.send('menu:command', cmd, arg);
  }
}

function setGlobalTheme(theme) {
  prefs.theme = theme;
  persistPrefs();
  for (const st of windowStates.values()) {
    if (!st.win.isDestroyed()) {
      st.win.webContents.send('theme:changed', theme);
    }
  }
  buildApplicationMenu();
}

function setGlobalAutoSave(enabled) {
  prefs.autoSave = !!enabled;
  persistPrefs();
  for (const st of windowStates.values()) {
    if (!st.win.isDestroyed()) {
      st.win.webContents.send('menu:command', 'prefs:autoSave', prefs.autoSave);
    }
  }
  buildApplicationMenu();
}

function buildApplicationMenu() {
  const recentSubmenu = (prefs.recentFiles || []).length
    ? [
        ...prefs.recentFiles.map((fp) => ({
          label: `${path.basename(fp)}  (${path.dirname(fp)})`.replace(/&/g, '&&'),
          click: () => {
            if (fs.existsSync(fp)) {
              createEditorWindow(fp);
            } else {
              dialog.showMessageBox({
                type: 'warning',
                title: '文件不存在',
                message: `找不到文件：${fp}`
              });
            }
          }
        })),
        { type: 'separator' },
        {
          label: '清空最近打开记录',
          click: () => {
            prefs.recentFiles = [];
            persistPrefs();
            try { app.clearRecentDocuments(); } catch {}
            updateWindowsJumpList();
            buildApplicationMenu();
          }
        }
      ]
    : [{ label: '（无最近文件）', enabled: false }];

  const themes = [
    { id: 'github', label: 'GitHub（默认）' },
    { id: 'night', label: 'Night（深色护眼）' },
    { id: 'newsprint', label: 'Newsprint（书卷纸）' },
    { id: 'pixyll', label: 'Pixyll（学术简洁）' },
    { id: 'whitey', label: 'Whitey（纯净白）' }
  ];

  const template = [
    {
      label: '文件(&F)',
      submenu: [
        {
          label: '新建窗口',
          accelerator: 'CmdOrCtrl+N',
          click: () => createEditorWindow(null)
        },
        {
          label: '打开...',
          accelerator: 'CmdOrCtrl+O',
          click: () => sendMenuCmd('file:open')
        },
        {
          label: '快速打开...', accelerator: 'CmdOrCtrl+P',
          click: () => sendMenuCmd('file:quickOpen')
        },
        {
          label: '重新打开关闭的文件', accelerator: 'CmdOrCtrl+Shift+T',
          click: () => {
            while (closedFiles.length) {
              const file = closedFiles.pop();
              if (fs.existsSync(file)) { createEditorWindow(file); break; }
            }
          }
        },
        {
          label: '恢复草稿目录',
          click: async () => {
            try {
              fs.mkdirSync(DRAFTS_DIR, { recursive: true });
              const error = await shell.openPath(DRAFTS_DIR);
              if (error) dialog.showErrorBox('无法打开草稿目录', error);
            } catch (err) { dialog.showErrorBox('无法打开草稿目录', err.message); }
          }
        },
        {
          label: '打开文件夹...',
          click: () => sendMenuCmd('folder:open')
        },
        {
          label: '最近打开的文件',
          submenu: recentSubmenu
        },
        { type: 'separator' },
        {
          label: '保存',
          accelerator: 'CmdOrCtrl+S',
          click: () => sendMenuCmd('file:save')
        },
        {
          label: '另存为...',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => sendMenuCmd('file:saveAs')
        },
        {
          label: '自动保存',
          type: 'checkbox',
          checked: !!prefs.autoSave,
          click: (item) => setGlobalAutoSave(item.checked)
        },
        { type: 'separator' },
        {
          label: '导出',
          submenu: [
            {
              label: 'PDF (.pdf)...',
              accelerator: 'CmdOrCtrl+Shift+E',
              click: () => sendMenuCmd('export:pdf')
            },
            {
              label: 'HTML (.html)...',
              click: () => sendMenuCmd('export:html')
            }
          ]
        },
        {
          label: '打印...',
          accelerator: 'CmdOrCtrl+Shift+P',
          click: () => sendMenuCmd('export:print')
        },
        { type: 'separator' },
        {
          label: '在文件资源管理器中显示',
          click: () => sendMenuCmd('file:reveal')
        },
        { type: 'separator' },
        {
          label: '关闭窗口',
          accelerator: 'CmdOrCtrl+W',
          role: 'close'
        }
      ]
    },
    {
      label: '编辑(&E)',
      submenu: [
        { label: '撤销', accelerator: 'CmdOrCtrl+Z', click: () => sendMenuCmd('edit:undo') },
        { label: '重做', accelerator: 'CmdOrCtrl+Y', click: () => sendMenuCmd('edit:redo') },
        { type: 'separator' },
        { label: '剪切', accelerator: 'CmdOrCtrl+X', role: 'cut' },
        { label: '复制', accelerator: 'CmdOrCtrl+C', role: 'copy' },
        { label: '粘贴', accelerator: 'CmdOrCtrl+V', role: 'paste' },
        { label: '复制为纯 Markdown', accelerator: 'CmdOrCtrl+Shift+C', click: () => sendMenuCmd('edit:copyMarkdown') },
        { label: '粘贴为纯文本', accelerator: 'CmdOrCtrl+Shift+V', click: () => sendMenuCmd('edit:pastePlain') },
        { label: '全选', accelerator: 'CmdOrCtrl+A', role: 'selectAll' },
        { type: 'separator' },
        { label: '查找...', accelerator: 'CmdOrCtrl+F', click: () => sendMenuCmd('edit:find') },
        { label: '查找下一个', accelerator: 'F3', click: () => sendMenuCmd('edit:findNext') },
        { label: '查找上一个', accelerator: 'Shift+F3', click: () => sendMenuCmd('edit:findPrev') },
        { label: '查找和替换...', accelerator: 'CmdOrCtrl+H', click: () => sendMenuCmd('edit:replace') }
      ]
    },
    {
      label: '段落(&P)',
      submenu: [
        { label: '一级标题', accelerator: 'CmdOrCtrl+1', click: () => sendMenuCmd('block:heading', 1) },
        { label: '二级标题', accelerator: 'CmdOrCtrl+2', click: () => sendMenuCmd('block:heading', 2) },
        { label: '三级标题', accelerator: 'CmdOrCtrl+3', click: () => sendMenuCmd('block:heading', 3) },
        { label: '四级标题', accelerator: 'CmdOrCtrl+4', click: () => sendMenuCmd('block:heading', 4) },
        { label: '五级标题', accelerator: 'CmdOrCtrl+5', click: () => sendMenuCmd('block:heading', 5) },
        { label: '六级标题', accelerator: 'CmdOrCtrl+6', click: () => sendMenuCmd('block:heading', 6) },
        { label: '段落正文', accelerator: 'CmdOrCtrl+0', click: () => sendMenuCmd('block:paragraph') },
        { type: 'separator' },
        { label: '目录 [TOC]', click: () => sendMenuCmd('insert:toc') },
        { label: '插入表格...', accelerator: 'CmdOrCtrl+T', click: () => sendMenuCmd('insert:table') },
        { label: '代码块', accelerator: 'CmdOrCtrl+Shift+K', click: () => sendMenuCmd('insert:codeBlock') },
        { label: '分支树结构 (格式化 / 插入)', accelerator: 'CmdOrCtrl+Shift+B', click: () => sendMenuCmd('format:branchTree') },
        { label: '还原分支树为缩进文本', click: () => sendMenuCmd('format:unformatBranchTree') },
        { label: '公式块 (LaTeX)', accelerator: 'CmdOrCtrl+Shift+M', click: () => sendMenuCmd('insert:mathBlock') },
        { label: 'Mermaid 图表', click: () => sendMenuCmd('insert:mermaid') },
        { label: '引用', accelerator: 'CmdOrCtrl+Shift+Q', click: () => sendMenuCmd('block:blockquote') },
        { type: 'separator' },
        { label: '有序列表', accelerator: 'CmdOrCtrl+Shift+[', click: () => sendMenuCmd('block:orderedList') },
        { label: '无序列表', accelerator: 'CmdOrCtrl+Shift+]', click: () => sendMenuCmd('block:bulletList') },
        { label: '任务列表', click: () => sendMenuCmd('block:taskList') },
        { label: '水平分割线', click: () => sendMenuCmd('insert:hr') }
      ]
    },
    {
      label: '格式(&O)',
      submenu: [
        { label: '加粗', accelerator: 'CmdOrCtrl+B', click: () => sendMenuCmd('format:bold') },
        { label: '斜体', accelerator: 'CmdOrCtrl+I', click: () => sendMenuCmd('format:italic') },
        { label: '下划线', accelerator: 'CmdOrCtrl+U', click: () => sendMenuCmd('format:underline') },
        { label: '行内代码', accelerator: 'CmdOrCtrl+Shift+`', click: () => sendMenuCmd('format:code') },
        { label: '删除线', accelerator: 'Alt+Shift+5', click: () => sendMenuCmd('format:strike') },
        { label: '高亮荧光', click: () => sendMenuCmd('format:highlight') },
        { label: '上标', click: () => sendMenuCmd('format:superscript') },
        { label: '下标', click: () => sendMenuCmd('format:subscript') },
        { type: 'separator' },
        {
          label: '文字颜色',
          submenu: [
            { label: '红色 (#D32F2F)', accelerator: 'CmdOrCtrl+Alt+1', click: () => sendMenuCmd('format:color', '#D32F2F') },
            { label: '蓝色 (#1976D2)', accelerator: 'CmdOrCtrl+Alt+2', click: () => sendMenuCmd('format:color', '#1976D2') },
            { label: '绿色 (#2E7D32)', accelerator: 'CmdOrCtrl+Alt+3', click: () => sendMenuCmd('format:color', '#2E7D32') },
            { label: '紫色 (#7B1FA2)', accelerator: 'CmdOrCtrl+Alt+4', click: () => sendMenuCmd('format:color', '#7B1FA2') },
            { label: '橙色 (#E65100)', click: () => sendMenuCmd('format:color', '#E65100') },
            { label: '金色 (#B7791F)', click: () => sendMenuCmd('format:color', '#B7791F') },
            { type: 'separator' },
            { label: '清除文字颜色', accelerator: 'CmdOrCtrl+Alt+0', click: () => sendMenuCmd('format:clearColor') }
          ]
        },
        { type: 'separator' },
        { label: '行内公式 ($...$)', click: () => sendMenuCmd('insert:inlineMath') },
        { label: '超链接...', accelerator: 'CmdOrCtrl+K', click: () => sendMenuCmd('insert:link') },
        { label: '插入图片...', accelerator: 'CmdOrCtrl+Shift+I', click: () => sendMenuCmd('insert:image') },
        { type: 'separator' },
        { label: '清除格式', accelerator: 'CmdOrCtrl+\\', click: () => sendMenuCmd('format:clear') }
      ]
    },
    {
      label: '视图(&V)',
      submenu: [
        { label: '显示/隐藏侧边栏', accelerator: 'CmdOrCtrl+Shift+L', click: () => sendMenuCmd('view:toggleSidebar') },
        { label: '大纲视图', accelerator: 'CmdOrCtrl+Shift+1', click: () => sendMenuCmd('view:outline') },
        { label: '文件树视图', accelerator: 'CmdOrCtrl+Shift+2', click: () => sendMenuCmd('view:files') },
        { type: 'separator' },
        { label: '源代码模式', accelerator: 'CmdOrCtrl+/', click: () => sendMenuCmd('view:toggleSource') },
        { label: '专注模式', accelerator: 'F8', click: () => sendMenuCmd('view:toggleFocus') },
        { label: '打字机模式', accelerator: 'F9', click: () => sendMenuCmd('view:toggleTypewriter') },
        { type: 'separator' },
        { label: '放大', accelerator: 'CmdOrCtrl+=', click: () => sendMenuCmd('view:zoomIn') },
        { label: '缩小', accelerator: 'CmdOrCtrl+-', click: () => sendMenuCmd('view:zoomOut') },
        { label: '恢复默认字号', accelerator: 'CmdOrCtrl+Shift+0', click: () => sendMenuCmd('view:zoomReset') },
        { type: 'separator' },
        { label: '切换全屏', accelerator: 'F11', role: 'togglefullscreen' },
        { label: '开发者工具', accelerator: 'F12', role: 'toggleDevTools' }
      ]
    },
    {
      label: '主题(&T)',
      submenu: themes.map((t) => ({
        label: t.label,
        type: 'radio',
        checked: prefs.theme === t.id,
        click: () => setGlobalTheme(t.id)
      }))
    },
    {
      label: '帮助(&H)',
      submenu: [
        {
          label: '使用说明（Markdown 语法手册）',
          click: () => openUsageGuideWindow()
        },
        {
          label: '快捷键速查',
          click: () => sendMenuCmd('help:shortcuts')
        },
        { type: 'separator' },
        {
          label: `关于 ${APP_NAME}`,
          click: async () => {
            const ver = typeof app.getVersion === 'function' ? app.getVersion() : '1.0.0';
            const opts = {
              type: 'info',
              title: `关于 ${APP_NAME}`,
              message: `${APP_NAME} ${ver}`,
              detail:
                '轻量本地多窗口所见即所得 Markdown 编辑器。\n' +
                '纯本地运行与存储，支持公式、代码块、表格、Mermaid、大纲折叠与 Ctrl+Alt+1~4 文字颜色。\n\n' +
                '如需查看完整 Markdown 语法与操作说明，可点击下方「打开使用说明」。',
              buttons: ['打开使用说明', '确定'],
              defaultId: 0,
              cancelId: 1
            };
            const res = typeof dialog.showMessageBox === 'function'
              ? await dialog.showMessageBox(opts)
              : { response: dialog.showMessageBoxSync(opts) };
            if (res?.response === 0) {
              openUsageGuideWindow();
            }
          }
        }
      ]
    }
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openUsageGuideWindow() {
  const guidePath = path.join(__dirname, '..', 'docs', 'Marky使用说明.md');
  try {
    const content = fs.readFileSync(guidePath, 'utf8');
    createEditorWindow(null, {
      initialContent: content,
      displayName: 'Marky使用说明.md',
      isGuide: true
    });
  } catch (err) {
    dialog.showMessageBox({
      type: 'warning',
      title: '无法打开使用说明',
      message: '未找到内置使用说明文档',
      detail: `${guidePath}\n${err.message}`
    });
  }
}

function pruneStaleDrafts() {
  try {
    if (!fs.existsSync(DRAFTS_DIR)) return;
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const entry of fs.readdirSync(DRAFTS_DIR, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      const full = path.join(DRAFTS_DIR, entry.name);
      try {
        if (fs.statSync(full).mtimeMs < cutoff) fs.rmSync(full, { force: true });
      } catch {}
    }
  } catch {}
}

// Single-instance lock so double-clicking multiple .md files spawns independent windows in one lightweight process
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  let resolveReady;
  const appReadyPromise = new Promise(resolve => { resolveReady = resolve; });

  app.on('before-quit', () => {
    appQuitting = true;
  });

  app.on('second-instance', async (_event, argv, workingDirectory) => {
    await appReadyPromise;
    const files = extractFilePathsFromArgv(argv, workingDirectory);
    if (files.length > 0) {
      for (const fp of files) {
        createEditorWindow(fp);
      }
    } else {
      createEditorWindow(null);
    }
  });

  app.whenReady().then(() => {
    if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') {
      app.setAppUserModelId(APP_USER_MODEL_ID);
    }
    if (session?.defaultSession) {
      if (typeof session.defaultSession.setPermissionRequestHandler === 'function') {
        session.defaultSession.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
      }
      if (typeof session.defaultSession.setPermissionCheckHandler === 'function') {
        session.defaultSession.setPermissionCheckHandler(() => false);
      }
    }
    try {
      const legacyUserData = path.join(app.getPath('appData'), LEGACY_APP_NAME);
      migrateLegacyProfile({
        legacyDir: legacyUserData,
        targetDir: app.getPath('userData'),
        defaultPrefs: DEFAULT_PREFS,
        validPrefs,
        localPath,
        atomicWrite
      });
    } catch (err) {
      console.warn('Legacy profile migration skipped:', err.message);
    }
    loadPrefs();
    pruneStaleDrafts();
    updateWindowsJumpList();
    buildApplicationMenu();

    // Serve local image files asynchronously via marky-local://file?path=<encodedPath>
    protocol.handle(PROTOCOL_SCHEME, async request => {
      try {
        const url = new URL(request.url);
        const file = url.searchParams.get('path');
        const resolved = request.method === 'GET' && url.host === 'file'
          ? await resolveAllowedImageAsync(file)
          : null;
        if (!resolved) {
          return new Response('Not found', { status: 404 });
        }
        const response = await net.fetch(pathToFileURL(resolved).href);
        const headers = new Headers(response.headers);
        headers.set('Content-Type', imageMime(resolved));
        headers.set('Cache-Control', 'private, max-age=30');
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
        return new Response(response.body, { status: response.status, headers });
      } catch { return new Response('Not found', { status: 404 }); }
    });

    resolveReady();

    const initialFiles = extractFilePathsFromArgv(process.argv, process.cwd());
    if (initialFiles.length > 0) {
      for (const fp of initialFiles) {
        createEditorWindow(fp);
      }
    } else {
      createEditorWindow(null);
    }
  });
}

app.on('window-all-closed', () => {
  app.quit();
});

// ================= IPC HANDLERS =================

listen('file:dropped', (event, file) => grantFile(owner(event), file));

handle('window:getInitialState', event => {
  const st = owner(event);
  const filePath = st.filePath;
  let exists = false;
  let content = '';
  if (filePath) {
    try {
      const data = readDocument(filePath);
      bindDocument(st, filePath, data);
      content = data.content;
      exists = true;
    } catch (err) {
      if (err.code !== 'ENOENT') {
        exists = fs.existsSync(filePath);
        st.readError = err.message;
        // Mirror the renderer's detached buffer. Its next Save must use a dialog.
        st.filePath = null;
        st.fileHash = null;
        watchFileForState(st);
        content = null;
      }
    }
  } else if (typeof st.initialContent === 'string') {
    content = st.initialContent;
    st.initialContent = null;
  }
  return { filePath, folderPath: st.folderPath, content, exists, readError: st.readError,
    fileHash: st.fileHash, eol: st.eol, displayName: st.displayName || null, isGuide: !!st.isGuide,
    prefs: { ...prefs } };
});

const DRAFT_FILE_RE = /^[a-f0-9]{64}\.json$/;
const MAX_DRAFT_FILE_BYTES = MAX_DOCUMENT_BYTES * 2 + 8192;

handle('draft:save', (event, payload = {}) => {
  const st = owner(event);
  try {
    const { docKey, filePath = null, content } = payload || {};
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) {
      throw new Error('Invalid draft');
    }
    if (filePath != null && !localPath(filePath)) throw new Error('Invalid draft path');
    const serialized = JSON.stringify({ docKey, filePath, content, savedAt: Date.now() });
    if (Buffer.byteLength(serialized, 'utf8') > MAX_DRAFT_FILE_BYTES) {
      throw new Error('Draft exceeds serialized limit');
    }
    fs.mkdirSync(DRAFTS_DIR, { recursive: true });
    atomicWrite(draftPath(docKey), serialized);
    st.draftKeys.add(docKey);
    return { ok: true, saved: true };
  } catch (err) { return { ok: false, saved: false, error: err.message }; }
});

handle('draft:clear', (event, docKey) => {
  const st = owner(event);
  try {
    fs.rmSync(draftPath(docKey), { force: true });
    st.draftKeys.delete(docKey);
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});

handle('draft:list', () => {
  try {
    if (!fs.existsSync(DRAFTS_DIR)) return [];
    const activeKeys = new Set();
    for (const st of windowStates.values()) {
      for (const k of st.draftKeys) activeKeys.add(k);
    }
    const drafts = [];
    for (const entry of fs.readdirSync(DRAFTS_DIR, { withFileTypes: true })) {
      if (!entry.isFile() || !DRAFT_FILE_RE.test(entry.name)) continue;
      const full = path.join(DRAFTS_DIR, entry.name);
      try {
        const stat = fs.statSync(full);
        if (stat.size > MAX_DRAFT_FILE_BYTES) continue;
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        if (parsed && typeof parsed.content === 'string' && Buffer.byteLength(parsed.content, 'utf8') <= MAX_DOCUMENT_BYTES) {
          if (parsed.docKey && activeKeys.has(parsed.docKey)) continue;
          drafts.push({
            fileName: entry.name,
            docKey: parsed.docKey || '',
            filePath: parsed.filePath || null,
            savedAt: Number(parsed.savedAt) || stat.mtimeMs,
            size: parsed.content.length
          });
        }
      } catch {}
    }
    drafts.sort((a, b) => b.savedAt - a.savedAt);
    return drafts.slice(0, 30);
  } catch { return []; }
});

handle('draft:read', (_event, fileName) => {
  try {
    if (typeof fileName !== 'string' || !DRAFT_FILE_RE.test(fileName)) throw new Error('无效的草稿标识');
    const full = path.join(DRAFTS_DIR, fileName);
    const stat = fs.lstatSync(full);
    if (!stat.isFile() || stat.size > MAX_DRAFT_FILE_BYTES) throw new Error('草稿不存在或超出大小限制');
    const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
    if (!parsed || typeof parsed.content !== 'string' || Buffer.byteLength(parsed.content, 'utf8') > MAX_DOCUMENT_BYTES) {
      throw new Error('草稿格式无效');
    }
    return { ok: true, fileName, docKey: parsed.docKey || '', filePath: parsed.filePath || null, content: parsed.content, savedAt: parsed.savedAt || 0 };
  } catch (err) { return { ok: false, error: err.message }; }
});

handle('draft:delete', (_event, fileName) => {
  try {
    if (typeof fileName !== 'string' || !DRAFT_FILE_RE.test(fileName)) return { ok: false };
    fs.rmSync(path.join(DRAFTS_DIR, fileName), { force: true });
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});

handle('file:openDialog', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: '打开 Markdown 文件',
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Markdown 文件', extensions: DOCUMENT_EXTENSIONS },
      { name: '所有文件', extensions: ['*'] }
    ]
  });
  if (res.canceled || res.filePaths.length === 0) return null;

  const state = win ? windowStates.get(win.id) : null;
  const first = path.resolve(res.filePaths[0]);
  // Extra selected files open in their own new windows
  for (let i = 1; i < res.filePaths.length; i++) {
    createEditorWindow(res.filePaths[i]);
  }

  // If current window is clean and untitled, reuse it; otherwise open in new window (or return if clean)
  if (state && !state.filePath && !state.dirty) {
    if (focusOther(state, first)) return { reusedCurrent: false, focusedExistingWindow: true };
    try {
      const data = readDocument(first);
      bindDocument(state, first, data, path.dirname(first));
      return { reusedCurrent: true, filePath: first, folderPath: state.folderPath, ...data };
    } catch (err) {
      dialog.showErrorBox('打开失败', err.message);
      return { reusedCurrent: false, error: err.message };
    }
  } else {
    createEditorWindow(first);
    return { reusedCurrent: false, filePath: first };
  }
});

handle('folder:openDialog', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: '选择笔记文件夹（打开后左侧文件树将显示其中所有 .md 文件）',
    buttonLabel: '选择此文件夹',
    properties: ['openDirectory']
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const folderPath = path.resolve(res.filePaths[0]);
  const state = win ? windowStates.get(win.id) : null;
  if (state) state.folderPath = folderPath;
  return folderPath;
});

handle('file:read', (event, filePath, opts = null) => {
  const st = owner(event);
  try {
    if (!localPath(filePath)) throw new Error('无效的文件路径');
    const file = path.resolve(filePath);
    if (focusOther(st, file)) return { ok: false, focusedExistingWindow: true };
    if (!permittedDocument(st, file)) throw new Error('未授权的文件路径');
    const data = readDocument(file);
    if (opts && opts.deferBind) {
      const bindToken = randomSuffix();
      if (st.pendingBinds.size >= 16) {
        st.pendingBinds.delete(st.pendingBinds.keys().next().value);
      }
      st.pendingBinds.set(bindToken, { file, data });
      return { ok: true, filePath: file, bindToken, ...data };
    }
    st.pendingBinds.clear();
    bindDocument(st, file, data);
    return { ok: true, filePath: file, ...data };
  } catch (err) { return { ok: false, error: err.message }; }
});

handle('file:commitBind', (event, bindToken) => {
  const st = owner(event);
  if (typeof bindToken !== 'string' || !st.pendingBinds.has(bindToken)) {
    return { ok: false, error: '无效的文档切换令牌' };
  }
  const entry = st.pendingBinds.get(bindToken);
  st.pendingBinds.clear();
  if (focusOther(st, entry.file)) return { ok: false, focusedExistingWindow: true };
  bindDocument(st, entry.file, entry.data);
  return { ok: true, filePath: entry.file };
});

async function saveDocument(event, payload = {}, saveAs) {
  const st = owner(event);
  if (st.saving) return { saved: false, busy: true, error: '正在保存中，请稍候' };
  const { content, expectedHash, forceOverwrite } = payload || {};
  const original = st.filePath;
  const supplied = saveAs ? payload?.currentFilePath : payload?.filePath;
  st.saving = true;
  let targetKey = null;
  try {
    if (typeof content !== 'string') {
      throw new Error('保存内容无效');
    }
    if (
      !saveAs &&
      ((supplied == null) !== (original == null) ||
        (supplied != null && (!localPath(supplied) || !sameFile(original, supplied))))
    ) {
      throw new Error('保存路径与当前文档不符');
    }
    let target = original;
    if (saveAs || !target) {
      const res = await dialog.showSaveDialog(st.win, {
        title: saveAs ? '另存为' : '保存 Markdown 文件',
        defaultPath: original || (st.folderPath ? path.join(st.folderPath, 'Untitled.md') : 'Untitled.md'),
        filters: [{ name: 'Markdown 文件', extensions: ['md'] }, { name: '所有文件', extensions: ['*'] }]
      });
      if (res.canceled || !res.filePath) return { saved: false };
      if (st.win.isDestroyed() || st.filePath !== original) throw new Error('当前文档已更改');
      target = path.resolve(res.filePath);
    }
    if (focusOther(st, target)) {
      return { saved: false, focusedExistingWindow: true, error: '该文件已在其他窗口中打开' };
    }
    targetKey = normalizePathKey(target);
    if (deleting.has(targetKey)) throw new Error('文件正在删除');
    if (activeSaveTargets.has(targetKey)) throw new Error('该文件正在保存中');
    activeSaveTargets.add(targetKey);
    const guarded = sameFile(target, original) && forceOverwrite !== true;
    if (guarded && st.readError) throw new Error(st.readError);
    const eol = st.fileHash ? st.eol : content.match(/\r?\n/)?.[0] || '\n';
    let output = content.replace(/\r?\n/g, eol);
    if (st.bom && !output.startsWith('\uFEFF')) output = '\uFEFF' + output;
    const fileHash = hash(output);
    st.selfWriteUntil = Date.now() + 1500;
    atomicWrite(target, output, guarded ? (expectedHash || st.fileHash) : undefined);
    bindDocument(st, target, { fileHash, content: output, eol }, saveAs ? path.dirname(target) : st.folderPath);
    return { saved: true, filePath: target, folderPath: st.folderPath, fileHash, eol };
  } catch (err) {
    if (err.conflict) return { saved: false, conflict: true, diskHash: err.diskHash };
    if (err.code === 'ENOENT') {
      return { saved: false, missingDir: true, error: '原文件所在目录已不存在或被移动，请使用“另存为”保存到新位置' };
    }
    if (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS' || err.code === 'EBUSY') {
      return { saved: false, error: '文件为只读或正被其他程序占用，请稍后重试或使用“另存为”' };
    }
    return { saved: false, error: err.message };
  } finally {
    if (targetKey) activeSaveTargets.delete(targetKey);
    st.saving = false;
  }
}

handle('file:save', (event, payload) => saveDocument(event, payload, false));
handle('file:saveAs', (event, payload) => saveDocument(event, payload, true));

handle('window:openFile', (event, filePath) => {
  if (!permittedDocument(owner(event), filePath)) return false;
  createEditorWindow(filePath);
  return true;
});

handle('file:openRelative', (event, payload = {}) => {
  const st = owner(event);
  try {
    const { href } = payload || {};
    if (!st.filePath || typeof href !== 'string') throw new Error('请先保存当前文档');
    const rawPart = href.split(/[?#]/, 1)[0];
    let rel = rawPart;
    try { rel = decodeURIComponent(rawPart); } catch { rel = rawPart; }
    if (!DOCUMENT_EXT.test(rel) || path.isAbsolute(rel) || /[:\0]/.test(rel)) {
      throw new Error('无效的相对文档路径');
    }
    const filePath = path.resolve(path.dirname(st.filePath), rel);
    const real = fs.realpathSync(filePath);
    if (!fs.statSync(real).isFile() || !DOCUMENT_EXT.test(real)) {
      throw new Error('文档不存在');
    }
    createEditorWindow(filePath);
    return { ok: true, filePath };
  } catch (err) { return { ok: false, error: err.message }; }
});

handle('window:new', () => {
  createEditorWindow(null);
  return true;
});

function canManage(st, file) {
  return localPath(file) && DOCUMENT_EXT.test(file) &&
    (sameFile(st.filePath, file) || authorized(st.folderPath, file));
}

handle('file:createInFolder', (event, payload = {}) => {
  try {
    const st = owner(event);
    const { folderPath, fileName } = payload || {};
    if (!validName(fileName) || !authorized(st.folderPath, folderPath)) throw new Error('无效的文件名或目录');
    const finalName = DOCUMENT_EXT.test(fileName) ? fileName : fileName + '.md';
    if (!validName(finalName)) throw new Error('文件名过长或无效');
    const target = path.resolve(folderPath, finalName);
    if (!authorized(folderPath, target)) throw new Error('无效的目标路径');
    fs.writeFileSync(target, '', { flag: 'wx' });
    return { created: true, filePath: target };
  } catch (err) { return { created: false, error: err.message }; }
});

function updateRecentPath(oldPath, newPath) {
  prefs.recentFiles = prefs.recentFiles.filter(p => !sameFile(p, oldPath));
  if (newPath) addRecentFile(newPath);
  else { persistPrefs(); updateWindowsJumpList(); buildApplicationMenu(); }
}

handle('file:rename', (event, payload = {}) => {
  try {
    const { oldPath, newName } = payload || {};
    if (!validName(newName) || !DOCUMENT_EXT.test(newName) || !canManage(owner(event), oldPath) ||
        !fs.lstatSync(oldPath).isFile() || deleting.has(normalizePathKey(oldPath))) {
      throw new Error('无效的文件名或目录');
    }
    const dir = path.dirname(oldPath);
    const target = path.resolve(dir, newName);
    const isCaseOnlyRename = sameFile(oldPath, target) && path.basename(oldPath) !== newName;
    if (!authorized(dir, target)) {
      throw new Error('目标路径无效');
    }
    if (!isCaseOnlyRename) {
      let targetExists = false;
      try { fs.lstatSync(target); targetExists = true; } catch {}
      if (targetExists || findWindowByFilePath(target)) {
        throw new Error('目标路径无效或文件已存在');
      }
    }
    fs.renameSync(oldPath, target);
    for (const st of windowStates.values()) {
      if (sameFile(st.filePath, oldPath)) {
        st.filePath = target;
        watchFileForState(st);
      }
      st.pendingBinds.clear();
      st.grants.delete(normalizePathKey(oldPath));
    }
    updateRecentPath(oldPath, target);
    broadcast('file:renamed', { oldPath, newPath: target });
    return { renamed: true, filePath: target };
  } catch (err) { return { renamed: false, error: err.message }; }
});

handle('file:delete', async (event, filePath) => {
  const st = owner(event);
  let key;
  let acquired = false;
  try {
    if (!canManage(st, filePath) || !fs.lstatSync(filePath).isFile()) throw new Error('未授权的文件路径');
    filePath = path.resolve(filePath);
    key = normalizePathKey(filePath);
    if (deleting.has(key) || activeSaveTargets.has(key)) return { deleted: false };
    deleting.add(key);
    acquired = true;
    const opts = {
      type: 'warning', buttons: ['移到回收站', '取消'], defaultId: 1, cancelId: 1,
      title: '删除文件', message: '确定将此文件移到回收站吗？', detail: filePath
    };
    const choice = typeof dialog.showMessageBox === 'function'
      ? (await dialog.showMessageBox(st.win, opts)).response
      : dialog.showMessageBoxSync(st.win, opts);
    if (choice !== 0) return { deleted: false };
    await shell.trashItem(filePath);
    for (const current of windowStates.values()) {
      if (sameFile(current.filePath, filePath)) {
        Object.assign(current, { filePath: null, fileHash: null, readError: null, bom: false, eol: '\n', dirty: true });
        watchFileForState(current);
      }
      current.pendingBinds.clear();
      current.grants.delete(key);
    }
    updateRecentPath(filePath, null);
    broadcast('file:deleted', filePath);
    return { deleted: true };
  } catch (err) { return { deleted: false, error: err.message }; }
  finally { if (acquired) deleting.delete(key); }
});

handle('file:reveal', (event, filePath) => {
  if (permittedDocument(owner(event), filePath) && fs.existsSync(filePath)) {
    shell.showItemInFolder(filePath);
    return true;
  }
  return false;
});

const SKIP_TREE_DIRS = new Set([
  'node_modules', 'dist', 'build', 'target', 'venv', '__pycache__',
  '$recycle.bin', 'system volume information', 'windows', 'program files', 'program files (x86)'
]);
const MAX_TREE_ENTRIES = 5000;
const MAX_TREE_DIRS = 1200;

function naturalCompare(a, b) {
  return zhCollator.compare(String(a), String(b));
}

async function buildTreeAsync(dirPath, depth = 0, budget = { entries: 0, dirs: 0 }) {
  if (depth > 6 || budget.entries >= MAX_TREE_ENTRIES || budget.dirs >= MAX_TREE_DIRS) return [];
  budget.dirs++;
  let entries;
  try {
    entries = await fs.promises.readdir(dirPath, { withFileTypes: true });
  } catch {
    return [];
  }
  const folders = [];
  const files = [];
  for (const entry of entries) {
    if (budget.entries >= MAX_TREE_ENTRIES) break;
    const lower = entry.name.toLowerCase();
    if (entry.name.startsWith('.') || lower.endsWith('.assets') || SKIP_TREE_DIRS.has(lower)) continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      budget.entries++;
      const children = await buildTreeAsync(fullPath, depth + 1, budget);
      folders.push({
        name: entry.name,
        path: fullPath,
        isDirectory: true,
        children
      });
    } else if (entry.isFile() && DOCUMENT_EXT.test(entry.name)) {
      budget.entries++;
      files.push({
        name: entry.name,
        path: fullPath,
        isDirectory: false
      });
    }
  }
  folders.sort((a, b) => naturalCompare(a.name, b.name));
  files.sort((a, b) => naturalCompare(a.name, b.name));
  return [...folders, ...files];
}

handle('folder:listTree', async (event, folderPath) => {
  if (!authorized(owner(event).folderPath, folderPath)) return [];
  return buildTreeAsync(folderPath);
});

handle('folder:quickOpen', async (event, folderPath) => {
  const st = owner(event);
  const result = new Map();
  function add(file, source) {
    const key = path.resolve(file).toLowerCase();
    if (!result.has(key)) result.set(key, { name: path.basename(file), path: file, source });
  }
  for (const file of prefs.recentFiles) {
    if (DOCUMENT_EXT.test(file) && fs.existsSync(file)) add(file, 'recent');
  }
  function collect(nodes) {
    for (const node of nodes) {
      if (node.isDirectory) collect(node.children);
      else add(node.path, 'folder');
    }
  }
  if (authorized(st.folderPath, folderPath)) collect(await buildTreeAsync(folderPath));
  return [...result.values()];
});

function imageMime(file) {
  return IMAGE_TYPES.get(path.extname(file).slice(1).toLowerCase());
}

function isLocalDrivePath(p) {
  if (!localPath(p)) return false;
  if (process.platform === 'win32') return /^[a-zA-Z]:[\\/]/.test(p);
  return true;
}

function allowedImage(file) {
  if (!isLocalDrivePath(file) || !imageMime(file)) return false;
  try {
    const resolved = fs.realpathSync(file);
    return isLocalDrivePath(resolved) && fs.statSync(resolved).isFile() &&
      imageMime(resolved) === imageMime(file);
  } catch {
    return false;
  }
}

async function resolveAllowedImageAsync(file) {
  if (!isLocalDrivePath(file) || !imageMime(file)) return null;
  try {
    const resolved = await fs.promises.realpath(file);
    if (!isLocalDrivePath(resolved) || imageMime(resolved) !== imageMime(file)) return null;
    const stat = await fs.promises.stat(resolved);
    return stat.isFile() && stat.size <= IMAGE_LIMIT ? resolved : null;
  } catch {
    return null;
  }
}

function imageInDocumentRoots(file) {
  if (!allowedImage(file)) return false;
  const roots = new Set([TEMP_ASSETS]);
  for (const st of windowStates.values()) {
    if (st.filePath) roots.add(path.dirname(st.filePath));
    if (st.folderPath) roots.add(st.folderPath);
  }
  return [...roots].some(root => authorized(root, file));
}

function resolveLocalImagePath(st, rawSrc) {
  if (typeof rawSrc !== 'string' || !rawSrc) return null;
  let file = null;
  if (new RegExp(`^(?:${PROTOCOL_SCHEME}|${LEGACY_PROTOCOL_SCHEME}):`, 'i').test(rawSrc)) {
    const url = new URL(rawSrc);
    if (url.host === 'file') file = url.searchParams.get('path');
  } else if (/^file:/i.test(rawSrc)) {
    file = fileURLToPath(rawSrc);
  } else if (!/^(?:https?|data|blob):/i.test(rawSrc)) {
    const beforeQuery = rawSrc.split('?')[0];
    let src = beforeQuery;
    try { src = decodeURIComponent(beforeQuery); } catch { src = beforeQuery; }
    if (path.isAbsolute(src)) file = path.resolve(src);
    else if (st?.filePath && !src.includes(':')) file = path.resolve(path.dirname(st.filePath), src);
    // Support #fragment (e.g. img.png#dark) without breaking local directories containing '#' (e.g. C#)
    if (file && file.includes('#') && !fs.existsSync(file)) {
      const stripped = file.split('#')[0];
      if (fs.existsSync(stripped)) file = stripped;
    }
  }
  return file;
}

handle('image:getDataUrl', (event, payload = {}) => {
  try {
    const st = owner(event);
    const { rawSrc } = payload || {};
    const file = resolveLocalImagePath(st, rawSrc);
    if (!allowedImage(file)) throw new Error('未授权的图片路径');
    if (fs.statSync(file).size > MAX_EXPORT_IMAGE_BYTES) throw new Error('图片超过 15 MB');
    const data = fs.readFileSync(file);
    if (data.length > MAX_EXPORT_IMAGE_BYTES) throw new Error('图片超过 15 MB');
    return { ok: true, dataUrl: 'data:' + imageMime(file) + ';base64,' + data.toString('base64') };
  } catch (err) { return { ok: false, error: err.message }; }
});

handle('image:copyToClipboard', (event, { rawSrc, fallbackDataUrl } = {}) => {
  try {
    const st = owner(event);
    let img = null;
    const file = resolveLocalImagePath(st, rawSrc);
    if (file && allowedImage(file)) {
      const real = fs.realpathSync(file);
      if (fs.statSync(real).size <= IMAGE_LIMIT) {
        const fromDisk = nativeImage.createFromPath(real);
        if (fromDisk && !fromDisk.isEmpty()) img = fromDisk;
      }
    }
    if (!img && typeof fallbackDataUrl === 'string' &&
        /^data:image\/(?:png|jpeg|jpg|bmp);base64,[A-Za-z0-9+/]+=*$/i.test(fallbackDataUrl) &&
        fallbackDataUrl.length <= Math.ceil(IMAGE_LIMIT / 3) * 4 + 64) {
      const fromData = nativeImage.createFromDataURL(fallbackDataUrl);
      if (fromData && !fromData.isEmpty()) img = fromData;
    }
    if (!img || img.isEmpty()) {
      throw new Error('无法读取图片内容到剪贴板');
    }
    // Write pure bitmap image format so WeChat / QQ / Word / PPT / Marky all paste the actual image cleanly
    clipboard.writeImage(img);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

handle('image:revealInExplorer', (event, { rawSrc } = {}) => {
  try {
    const st = owner(event);
    const file = resolveLocalImagePath(st, rawSrc);
    if (!allowedImage(file)) return false;
    shell.showItemInFolder(fs.realpathSync(file));
    return true;
  } catch {
    return false;
  }
});

function storeImage(st, fileName, data) {
  const docPath = st.filePath;
  const root = docPath ? path.dirname(docPath) : app.getPath('userData');
  const dir = docPath ? path.join(root, path.parse(docPath).name + '.assets') : TEMP_ASSETS;
  fs.mkdirSync(dir, { recursive: true });
  if (!authorized(root, dir) || fs.lstatSync(dir).isSymbolicLink()) throw new Error('图片目录无效');
  const absPath = path.join(dir, fileName);
  fs.writeFileSync(absPath, data, { flag: 'wx' });
  return { absPath, markdownSrc: docPath ? './' + path.basename(dir) + '/' + fileName : absPath };
}

handle('image:saveBuffer', (event, payload = {}) => {
  try {
    const { base64Data, ext: rawExt = 'png' } = payload || {};
    const ext = typeof rawExt === 'string' ? rawExt.toLowerCase() : '';
    if (!IMAGE_TYPES.has(ext) || ext === 'ico' ||
        typeof base64Data !== 'string' || !base64Data || base64Data.length > Math.ceil(IMAGE_LIMIT / 3) * 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(base64Data)) throw new Error('图片格式无效或超过 25 MB');
    const bytes = Buffer.from(base64Data, 'base64');
    if (!bytes.length || bytes.length > IMAGE_LIMIT) throw new Error('图片大小无效');
    return storeImage(owner(event), 'image-' + Date.now() + '-' + randomSuffix() + '.' + ext, bytes);
  } catch (err) { return { ok: false, error: err.message }; }
});

handle('image:copyFile', (event, payload = {}) => {
  try {
    const st = owner(event);
    const { sourcePath } = payload || {};
    if (!localPath(sourcePath) || !imageMime(sourcePath) ||
        (!st.grants.has(normalizePathKey(sourcePath)) && !imageInDocumentRoots(sourcePath))) {
      throw new Error('未授权的图片路径');
    }
    const real = fs.realpathSync(sourcePath);
    const stat = fs.statSync(real);
    if (!stat.isFile() || stat.size > IMAGE_LIMIT || imageMime(real) !== imageMime(sourcePath)) {
      throw new Error('图片大小或类型无效');
    }
    const { name, ext } = path.parse(sourcePath);
    const safeStem = (name || 'image').replace(/[^\w\u4e00-\u9fff.-]+/g, '_').slice(0, 64);
    const bytes = fs.readFileSync(real);
    if (bytes.length > IMAGE_LIMIT) throw new Error('图片超过 25 MB');
    return storeImage(st, safeStem + '-' + randomSuffix() + ext.toLowerCase(), bytes);
  } catch (err) { return { ok: false, error: err.message }; }
});

handle('image:chooseDialog', async (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const res = await dialog.showOpenDialog(win, {
    title: '选择图片',
    properties: ['openFile'],
    filters: [{ name: '图片文件', extensions: IMAGE_EXTENSIONS }]
  });
  if (win.isDestroyed() || res.canceled || !res.filePaths[0]) return null;
  grantFile(owner(event), res.filePaths[0]);
  return res.filePaths[0];
});

// Export PDF
handle('export:pdf', async (event, payload = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const state = win ? windowStates.get(win.id) : null;
  const baseDir = state?.filePath ? path.dirname(state.filePath) : app.getPath('documents');
  const rawName = typeof payload?.suggestedName === 'string' && payload.suggestedName ? path.basename(payload.suggestedName) : '';
  const defaultName = rawName || (state?.filePath ? `${path.basename(state.filePath, path.extname(state.filePath))}.pdf` : 'Untitled.pdf');

  const res = await dialog.showSaveDialog(win, {
    title: '导出为 PDF',
    defaultPath: path.join(baseDir, defaultName),
    filters: [{ name: 'PDF 文档', extensions: ['pdf'] }]
  });
  if (win.isDestroyed() || res.canceled || !res.filePath) return { exported: false };

  try {
    const pdfBuffer = await win.webContents.printToPDF({
      printBackground: true,
      pageSize: 'A4',
      margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 }
    });
    atomicWrite(res.filePath, pdfBuffer);
    return { exported: true, filePath: res.filePath };
  } catch (err) {
    dialog.showErrorBox('导出 PDF 失败', err.message || String(err));
    return { exported: false, error: err.message };
  }
});

// Export HTML
handle('export:html', async (event, payload = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const state = win ? windowStates.get(win.id) : null;
  const { htmlContent, suggestedName } = payload || {};
  if (typeof htmlContent !== 'string') return { exported: false, error: 'HTML 内容无效' };
  const baseDir = state?.filePath ? path.dirname(state.filePath) : app.getPath('documents');
  const rawName = typeof suggestedName === 'string' && suggestedName ? path.basename(suggestedName) : '';
  const defaultName = rawName || (state?.filePath ? `${path.basename(state.filePath, path.extname(state.filePath))}.html` : 'Untitled.html');

  const res = await dialog.showSaveDialog(win, {
    title: '导出为 HTML',
    defaultPath: path.join(baseDir, defaultName),
    filters: [{ name: 'HTML 文件', extensions: ['html'] }]
  });
  if (win.isDestroyed() || res.canceled || !res.filePath) return { exported: false };

  try {
    atomicWrite(res.filePath, htmlContent);
    return { exported: true, filePath: res.filePath };
  } catch (err) {
    dialog.showErrorBox('导出 HTML 失败', err.message || String(err));
    return { exported: false, error: err.message };
  }
});

handle('export:print', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win || win.isDestroyed()) return { printed: false };
  return new Promise((resolve) => {
    try {
      win.webContents.print({ printBackground: true }, (success, failureReason) => {
        resolve({ printed: Boolean(success), failureReason: failureReason || null });
      });
    } catch (err) {
      resolve({ printed: false, failureReason: err?.message || String(err) });
    }
  });
});

// Window state & prefs
listen('window:setDirty', (event, dirty) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const state = win ? windowStates.get(win.id) : null;
  if (state && typeof dirty === 'boolean') state.dirty = dirty;
});

listen('window:setTitle', (event, title) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed() && typeof title === 'string') win.setTitle(title);
});

listen('window:confirmCloseReady', (event, savedOk) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  const state = win ? windowStates.get(win.id) : null;
  if (!state?.closingSave) return;
  clearTimeout(state.closingSaveTimer);
  state.closingSave = false;
  if (savedOk === true && !state.dirty) {
    state.forceClosing = true;
    win.close();
  }
});

handle('prefs:get', () => ({ ...prefs }));

handle('prefs:save', (_event, patch) => {
  prefs = { ...prefs, ...validPrefs(patch) };
  persistPrefs();
  return { ...prefs };
});

handle('prefs:setTheme', (_event, theme) => {
  if (!validPrefs({ theme }).theme) return prefs.theme;
  setGlobalTheme(theme);
  return theme;
});

handle('prefs:setAutoSave', (_event, enabled) => {
  if (typeof enabled !== 'boolean') return prefs.autoSave;
  setGlobalAutoSave(enabled);
  return prefs.autoSave;
});

handle('shell:openExternal', async (_event, url) => {
  try {
    if (typeof url !== 'string' || url.length > 8192 || /[\x00-\x1f\x7f]/.test(url)) return false;
    const target = new URL(url);
    if (!['https:', 'http:', 'mailto:'].includes(target.protocol)) return false;
    await shell.openExternal(target.href);
    return true;
  } catch { return false; }
});

// Native Right-Click Context Menu in Editor (includes Color Picker + Typora Paragraph/Format actions!)
listen('editor:contextMenu', (event, info = {}) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!win) return;
  const send = (cmd, arg) => win.webContents.send('menu:command', cmd, arg);

  const menuTemplate = [
    { label: '剪切', role: 'cut' },
    { label: '复制', role: 'copy' },
    { label: '粘贴', role: 'paste' },
    { label: '复制为纯 Markdown', click: () => send('edit:copyMarkdown') },
    { type: 'separator' },
    {
      label: '文字颜色',
      submenu: [
        { label: '红色 (Ctrl+Alt+1)', click: () => send('format:color', '#D32F2F') },
        { label: '蓝色 (Ctrl+Alt+2)', click: () => send('format:color', '#1976D2') },
        { label: '绿色 (Ctrl+Alt+3)', click: () => send('format:color', '#2E7D32') },
        { label: '紫色 (Ctrl+Alt+4)', click: () => send('format:color', '#7B1FA2') },
        { label: '橙色', click: () => send('format:color', '#E65100') },
        { label: '金色', click: () => send('format:color', '#B7791F') },
        { type: 'separator' },
        { label: '清除颜色 (Ctrl+Alt+0)', click: () => send('format:clearColor') }
      ]
    },
    {
      label: '格式',
      submenu: [
        { label: '加粗 (Ctrl+B)', click: () => send('format:bold') },
        { label: '斜体 (Ctrl+I)', click: () => send('format:italic') },
        { label: '下划线 (Ctrl+U)', click: () => send('format:underline') },
        { label: '行内代码', click: () => send('format:code') },
        { label: '删除线', click: () => send('format:strike') },
        { label: '高亮荧光', click: () => send('format:highlight') },
        { label: '超链接 (Ctrl+K)', click: () => send('insert:link') }
      ]
    },
    {
      label: '插入',
      submenu: [
        { label: '表格 (Ctrl+T)', click: () => send('insert:table') },
        { label: '代码块 (Ctrl+Shift+K)', click: () => send('insert:codeBlock') },
        { label: '公式块 (Ctrl+Shift+M)', click: () => send('insert:mathBlock') },
        { label: '行内公式 ($...$)', click: () => send('insert:inlineMath') },
        { label: 'Mermaid 图表', click: () => send('insert:mermaid') },
        { label: '图片 (Ctrl+Shift+I)', click: () => send('insert:image') },
        { label: '水平分割线', click: () => send('insert:hr') }
      ]
    }
  ];

  if (info.inTable) {
    menuTemplate.push(
      { type: 'separator' },
      {
        label: '表格操作',
        submenu: [
          { label: '在上方插入行', click: () => send('table:addRowBefore') },
          { label: '在下方插入行', click: () => send('table:addRowAfter') },
          { label: '删除当前行', click: () => send('table:deleteRow') },
          { type: 'separator' },
          { label: '在左侧插入列', click: () => send('table:addColBefore') },
          { label: '在右侧插入列', click: () => send('table:addColAfter') },
          { label: '删除当前列', click: () => send('table:deleteCol') },
          { type: 'separator' },
          { label: '删除整个表格', click: () => send('table:deleteTable') }
        ]
      }
    );
  }

  Menu.buildFromTemplate(menuTemplate).popup({ window: win });
});
