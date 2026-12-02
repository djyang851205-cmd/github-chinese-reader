// Electron 主进程
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const github = require('./github');
const translator = require('./translator');
const store = require('./store');
const bridge = require('./bridge');
const embedded = require('./embedded');
const recommender = require('./recommender');
const deployer = require('./deployer');

let win = null;

// 登录状态和程序数据留在软件数据目录；临时缓存统一放 D 盘。
const electronDataDir = path.join(__dirname, '..', 'data', 'electron');
const electronCacheDir = 'D:\\WB-Cache\\temp\\GitHubReader\\electron';
fs.mkdirSync(electronDataDir, { recursive: true });
fs.mkdirSync(electronCacheDir, { recursive: true });
app.setPath('userData', electronDataDir);
app.setPath('cache', electronCacheDir);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.quit();

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 640,
    title: 'GitHub 中文阅读器',
    backgroundColor: '#f5f7fa',
    icon: path.join(__dirname, 'github.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  embedded.init(win);
  win.on('resize', () => embedded.resize());
  // 外部链接用系统浏览器打开
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) shell.openExternal(url);
    return { action: 'deny' };
  });
}

// 首次运行自动在桌面创建中文快捷方式（不写系统脚本）
function ensureShortcut() {
  try {
    const desktop = app.getPath('desktop');
    const linkPath = path.join(desktop, 'GitHub中文阅读器.lnk');
    const exePath = app.getPath('exe');
    const iconPath = path.join(__dirname, 'github.ico');
    shell.writeShortcutLink(linkPath, fs.existsSync(linkPath) ? 'update' : 'create', {
      target: exePath,
      args: '"' + __dirname + '"',
      cwd: __dirname,
      icon: iconPath,
      description: 'GitHub 中文阅读器 - 看不懂英文也能逛 GitHub'
    });
  } catch (e) {
    /* 快捷方式创建失败不影响程序运行 */
  }
}

if (gotSingleInstanceLock) {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  app.whenReady().then(() => {
    ensureShortcut();
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------- 外部链接 ----------
ipcMain.on('open-external', (e, url) => {
  try {
    const target = new URL(url);
    if (target.protocol === 'https:' || target.protocol === 'http:') shell.openExternal(target.href);
  } catch (_) { /* 忽略非法地址 */ }
});

// ---------- IPC：配置 ----------
ipcMain.handle('config:get', () => store.readConfig());
ipcMain.handle('config:set', (e, cfg) => store.writeConfig(cfg));
ipcMain.handle('config:testTranslation', async () => {
  try { return { ok: true, result: await translator.testConnection() }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// ---------- IPC：GitHub ----------
ipcMain.handle('gh:searchRepos', async (e, query, page) => {
  try { return { ok: true, ...await github.searchRepos(query, page) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('gh:getRepo', async (e, owner, repo) => {
  try { return { ok: true, ...await github.getRepo(owner, repo) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('gh:getReadme', async (e, owner, repo) => {
  try { return { ok: true, ...await github.getReadme(owner, repo) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('gh:getTree', async (e, owner, repo, branch) => {
  try { return { ok: true, ...await github.getTree(owner, repo, branch) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('gh:getFile', async (e, owner, repo, filePath) => {
  try { return { ok: true, ...await github.getFile(owner, repo, filePath) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('gh:getIssues', async (e, owner, repo, state, page) => {
  try { return { ok: true, ...await github.getIssues(owner, repo, state, page) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('gh:rateLimit', () => github.getRateLimit());
ipcMain.handle('gh:getTrending', async (e, since) => {
  try { return { ok: true, ...await github.getTrending(since) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('gh:getHotIssues', async (e, days) => {
  try { return { ok: true, ...await github.getHotIssues(days) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// ---------- IPC：翻译 ----------
ipcMain.handle('tr:markdown', async (e, text) => {
  try {
    const cfg = store.readConfig();
    if (!cfg.apiKey) {
      const id = bridge.writeRequest('translate_markdown', { text });
      return { ok: false, bridge: true, requestId: id, error: '已提交给 WorkBuddy 处理' };
    }
    return { ok: true, data: await translator.translateMarkdown(text) };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('tr:batch', async (e, items) => {
  try {
    const cfg = store.readConfig();
    if (!cfg.apiKey) {
      const id = bridge.writeRequest('translate_batch', { items });
      return { ok: false, bridge: true, requestId: id, error: '已提交给 WorkBuddy 处理' };
    }
    return { ok: true, data: await translator.translateBatch(items) };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('tr:ask', async (e, question, context) => {
  try {
    const cfg = store.readConfig();
    if (!cfg.apiKey) {
      const id = bridge.writeRequest('ask', { question, context });
      return { ok: false, bridge: true, requestId: id, error: '已提交给 WorkBuddy 处理' };
    }
    return { ok: true, data: await translator.askAboutPage(question, context) };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('bridge:pending', () => bridge.pendingCount());
ipcMain.handle('bridge:wait', async (e, id) => {
  try { return { ok: true, data: await bridge.waitResult(id) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// ---------- IPC：内嵌 GitHub 浏览器 ----------
ipcMain.handle('embed:open', async (e, url) => {
  try { return { ok: true, url: await embedded.open(url) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('embed:close', () => { embedded.close(); return { ok: true }; });
ipcMain.handle('embed:visible', (e, visible) => { embedded.setVisible(!!visible); return { ok: true }; });
ipcMain.handle('embed:navigate', async (e, url) => {
  try { return { ok: true, url: await embedded.navigate(url) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('embed:back', () => { embedded.back(); return { ok: true }; });
ipcMain.handle('embed:forward', () => { embedded.forward(); return { ok: true }; });
ipcMain.handle('embed:reload', () => { embedded.reload(); return { ok: true }; });
ipcMain.handle('embed:info', async () => embedded.getPageInfo());
ipcMain.handle('embed:account', async () => embedded.getAccount());
ipcMain.handle('embed:translateChinese', async (e, texts) => {
  try { return { ok: true, data: await translator.translateToEnglishBatch(texts) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('embed:collect', async () => {
  try { return { ok: true, texts: await embedded.collectTexts() }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('embed:apply', async (e, map) => {
  try { return { ok: true, count: await embedded.applyTranslations(map) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// ---------- 本地个性化推荐 ----------
ipcMain.handle('rec:rank', (e, kind, items) => {
  try { return { ok: true, data: recommender.rank(kind, items) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('rec:search', (e, query) => { recommender.recordSearch(query); return { ok: true }; });
ipcMain.handle('rec:interest', (e, label) => { recommender.recordInterest(label); return { ok: true }; });
ipcMain.handle('rec:click', (e, info) => { recommender.recordClick(info); return { ok: true }; });
ipcMain.handle('rec:reset', () => { recommender.reset(); return { ok: true }; });

// ---------- 本地部署：先准备并展示计划，用户确认后才执行 ----------
ipcMain.handle('deploy:prepare', async (e, url) => {
  try { return { ok: true, data: deployer.prepare(url) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('deploy:run', async (e, url, target, overwrite) => {
  try {
    const targetPath = path.win32.resolve(String(target || ''));
    let existing = null;
    try { existing = fs.lstatSync(targetPath); }
    catch (err) { if (err.code !== 'ENOENT') throw err; }
    if (existing) {
      // 无论是否已确认，都先完成全部路径和目录类型校验，再考虑移动旧目录。
      deployer.validateTarget(targetPath, true);
      if (overwrite !== true) return { ok: false, exists: true, path: targetPath, error: '安装目录已经存在，需要再次确认覆盖。' };
      // 用户已在部署窗口完成第二次确认；旧目录进入回收站，可恢复。
      await shell.trashItem(targetPath);
    }
    return { ok: true, data: await deployer.run(url, targetPath), replaced: !!existing };
  } catch (err) {
    return { ok: false, error: err.message, logPath: err.logPath || '' };
  }
});
ipcMain.handle('deploy:show', async (e, target) => {
  try {
    const targetPath = path.win32.resolve(String(target || ''));
    if (path.win32.dirname(targetPath).toLowerCase() !== 'e:\\software') throw new Error('只能打开 E:\\Software 下的部署目录');
    return { ok: true, error: await shell.openPath(targetPath) };
  } catch (err) { return { ok: false, error: err.message }; }
});
