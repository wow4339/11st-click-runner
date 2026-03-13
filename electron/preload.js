const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('runnerApi', {
  getStartupState: () => ipcRenderer.invoke('app:get-startup-state'),
  prepareNaver: (payload) => ipcRenderer.invoke('app:prepare-naver', payload),
  recheckNaver: () => ipcRenderer.invoke('app:recheck-naver'),
  previewExecutionPlan: (payload) => ipcRenderer.invoke('app:preview-execution-plan', payload),
  start: (payload) => ipcRenderer.invoke('app:start', payload),
  resume: (payload) => ipcRenderer.invoke('app:resume', payload),
  saveResult: (payload) => ipcRenderer.invoke('app:save-result', payload),
  saveLog: (payload) => ipcRenderer.invoke('app:save-log', payload),
  stop: () => ipcRenderer.invoke('app:stop'),
  resetProgress: () => ipcRenderer.invoke('app:reset-progress'),
  chooseOutputDirectory: () => ipcRenderer.invoke('app:choose-output-directory'),
  chooseExcelFile: () => ipcRenderer.invoke('app:choose-excel-file'),
  downloadGuideFile: () => ipcRenderer.invoke('app:download-guide-file'),
  downloadTemplateFile: () => ipcRenderer.invoke('app:download-template-file'),
  onLog: (callback) => ipcRenderer.on('runner:log', (_event, payload) => callback(payload)),
  onProgress: (callback) => ipcRenderer.on('runner:progress', (_event, payload) => callback(payload)),
  onState: (callback) => ipcRenderer.on('runner:state', (_event, payload) => callback(payload)),
  onBatchProgress: (callback) => ipcRenderer.on('runner:batch-progress', (_event, payload) => callback(payload)),
  onItemProgress: (callback) => ipcRenderer.on('runner:item-progress', (_event, payload) => callback(payload)),
});
