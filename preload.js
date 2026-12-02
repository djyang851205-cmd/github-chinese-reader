// 预加载桥接：渲染进程通过 window.api 安全调用主进程能力
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (cfg) => ipcRenderer.invoke('config:set', cfg),
  testTranslation: () => ipcRenderer.invoke('config:testTranslation'),

  searchRepos: (q, page) => ipcRenderer.invoke('gh:searchRepos', q, page),
  getRepo: (owner, repo) => ipcRenderer.invoke('gh:getRepo', owner, repo),
  getReadme: (owner, repo) => ipcRenderer.invoke('gh:getReadme', owner, repo),
  getTree: (owner, repo, branch) => ipcRenderer.invoke('gh:getTree', owner, repo, branch),
  getFile: (owner, repo, path) => ipcRenderer.invoke('gh:getFile', owner, repo, path),
  getIssues: (owner, repo, state, page) => ipcRenderer.invoke('gh:getIssues', owner, repo, state, page),
  rateLimit: () => ipcRenderer.invoke('gh:rateLimit'),
  getTrending: (since) => ipcRenderer.invoke('gh:getTrending', since),
  getHotIssues: (days) => ipcRenderer.invoke('gh:getHotIssues', days),

  translateMarkdown: (text) => ipcRenderer.invoke('tr:markdown', text),
  translateBatch: (items) => ipcRenderer.invoke('tr:batch', items),
  askAboutPage: (question, context) => ipcRenderer.invoke('tr:ask', question, context),

  bridgePending: () => ipcRenderer.invoke('bridge:pending'),
  bridgeWait: (id) => ipcRenderer.invoke('bridge:wait', id),

  // 内嵌 GitHub 浏览器
  embedOpen: (url) => ipcRenderer.invoke('embed:open', url),
  embedClose: () => ipcRenderer.invoke('embed:close'),
  embedVisible: (visible) => ipcRenderer.invoke('embed:visible', visible),
  embedNavigate: (url) => ipcRenderer.invoke('embed:navigate', url),
  embedBack: () => ipcRenderer.invoke('embed:back'),
  embedForward: () => ipcRenderer.invoke('embed:forward'),
  embedReload: () => ipcRenderer.invoke('embed:reload'),
  embedInfo: () => ipcRenderer.invoke('embed:info'),
  embedAccount: () => ipcRenderer.invoke('embed:account'),
  embedCollect: () => ipcRenderer.invoke('embed:collect'),
  embedApply: (map) => ipcRenderer.invoke('embed:apply', map),
  onEmbedNavigate: (callback) => {
    const listener = (event, info) => callback(info);
    ipcRenderer.on('embed:navigated', listener);
    return () => ipcRenderer.removeListener('embed:navigated', listener);
  },
  onEmbedReady: (callback) => {
    ipcRenderer.on('embed:ready', (event, info) => callback(info));
  },
  onEmbedAutoTranslate: (callback) => {
    ipcRenderer.on('embed:auto-translate', () => callback());
  },

  recommendRank: (kind, items) => ipcRenderer.invoke('rec:rank', kind, items),
  recommendSearch: (query) => ipcRenderer.invoke('rec:search', query),
  recommendInterest: (label) => ipcRenderer.invoke('rec:interest', label),
  recommendClick: (info) => ipcRenderer.invoke('rec:click', info),
  recommendReset: () => ipcRenderer.invoke('rec:reset'),

  deployPrepare: (url) => ipcRenderer.invoke('deploy:prepare', url),
  deployRun: (url, target, overwrite) => ipcRenderer.invoke('deploy:run', url, target, overwrite === true),
  deployShow: (target) => ipcRenderer.invoke('deploy:show', target),

  openExternal: (url) => ipcRenderer.send('open-external', url)
});
