const { contextBridge, ipcRenderer, webUtils } = require('electron');

function subscribe(channel, callback) {
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('marky', {
  // Initial window payload (file path, content, theme, settings)
  getInitialState: () => ipcRenderer.invoke('window:getInitialState'),

  // File operations
  openFileDialog: () => ipcRenderer.invoke('file:openDialog'),
  openFolderDialog: () => ipcRenderer.invoke('folder:openDialog'),
  readFile: (filePath, opts) => ipcRenderer.invoke('file:read', filePath, opts),
  commitFileBind: (bindToken) => ipcRenderer.invoke('file:commitBind', bindToken),
  saveFile: (payload) => ipcRenderer.invoke('file:save', payload),
  saveFileAs: (payload) => ipcRenderer.invoke('file:saveAs', payload),
  openInNewWindow: (filePath) => ipcRenderer.invoke('window:openFile', filePath),
  openNewWindow: () => ipcRenderer.invoke('window:new'),
  createFileInFolder: (payload) => ipcRenderer.invoke('file:createInFolder', payload),
  renameFile: (payload) => ipcRenderer.invoke('file:rename', payload),
  deleteFile: (filePath) => ipcRenderer.invoke('file:delete', filePath),
  revealInExplorer: (filePath) => ipcRenderer.invoke('file:reveal', filePath),
  listFolderTree: (folderPath) => ipcRenderer.invoke('folder:listTree', folderPath),
  listQuickOpen: (folderPath) => ipcRenderer.invoke('folder:quickOpen', folderPath),
  openRelativeFile: (payload) => ipcRenderer.invoke('file:openRelative', payload),
  saveDraft: (payload) => ipcRenderer.invoke('draft:save', payload),
  clearDraft: (docKey) => ipcRenderer.invoke('draft:clear', docKey),
  listDrafts: () => ipcRenderer.invoke('draft:list'),
  readDraft: (fileName) => ipcRenderer.invoke('draft:read', fileName),
  deleteDraft: (fileName) => ipcRenderer.invoke('draft:delete', fileName),

  // Images
  getPathForFile: (file) => {
    const filePath = webUtils.getPathForFile(file);
    if (filePath) ipcRenderer.send('file:dropped', filePath);
    return filePath;
  },
  getImageDataUrl: (payload) => ipcRenderer.invoke('image:getDataUrl', payload),
  copyImageToClipboard: (payload) => ipcRenderer.invoke('image:copyToClipboard', payload),
  revealImageInExplorer: (payload) => ipcRenderer.invoke('image:revealInExplorer', payload),
  savePastedImage: (payload) => ipcRenderer.invoke('image:saveBuffer', payload),
  copyImageToAssets: (payload) => ipcRenderer.invoke('image:copyFile', payload),
  chooseImageDialog: () => ipcRenderer.invoke('image:chooseDialog'),

  // Export & Print
  exportPDF: (payload) => ipcRenderer.invoke('export:pdf', payload),
  exportHTML: (payload) => ipcRenderer.invoke('export:html', payload),
  printDocument: () => ipcRenderer.invoke('export:print'),

  // Window state & preferences
  setDirty: (dirty) => ipcRenderer.send('window:setDirty', dirty),
  setTitle: (title) => ipcRenderer.send('window:setTitle', title),
  setTheme: (theme) => ipcRenderer.invoke('prefs:setTheme', theme),
  setAutoSave: (enabled) => ipcRenderer.invoke('prefs:setAutoSave', enabled),
  getPrefs: () => ipcRenderer.invoke('prefs:get'),
  savePrefs: (patch) => ipcRenderer.invoke('prefs:save', patch),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),

  // Context menu for editor
  showContextMenu: (info) => ipcRenderer.send('editor:contextMenu', info),

  // Events from main process
  onFileRenamed: (cb) => subscribe('file:renamed', cb),
  onFileDeleted: (cb) => subscribe('file:deleted', cb),
  onMenuCommand: (callback) => {
    const listener = (_event, cmd, arg) => callback(cmd, arg);
    ipcRenderer.on('menu:command', listener);
    return () => ipcRenderer.removeListener('menu:command', listener);
  },
  onThemeChanged: (callback) => {
    const listener = (_event, theme) => callback(theme);
    ipcRenderer.on('theme:changed', listener);
    return () => ipcRenderer.removeListener('theme:changed', listener);
  },
  onExternalFileChanged: (callback) => {
    const listener = (_event, filePath) => callback(filePath);
    ipcRenderer.on('file:externalChanged', listener);
    return () => ipcRenderer.removeListener('file:externalChanged', listener);
  },
  onRequestSaveBeforeClose: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('window:requestSaveBeforeClose', listener);
    return () => ipcRenderer.removeListener('window:requestSaveBeforeClose', listener);
  },
  confirmCloseReady: (savedOk) => ipcRenderer.send('window:confirmCloseReady', savedOk)
});
