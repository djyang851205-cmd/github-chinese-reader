// 真实 GitHub 页面的最小安全桥接：只暴露翻译和滚动通知，不开放 Node 能力
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('__githubReader', {
  translateChinese: (texts) => ipcRenderer.invoke('embed:translateChinese', texts),
  requestTranslation: () => ipcRenderer.send('embed:requestTranslation')
});
