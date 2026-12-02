// 内嵌 GitHub 浏览器：真实页面 + 本地模型整页翻译
const { WebContentsView, shell } = require('electron');
const path = require('path');

let view = null;
let hostWindow = null;
let currentUrl = 'https://github.com/';

// WebContentsView 位于原生窗口上层，不能被主页面的 CSS 悬浮层覆盖。
// 因此必须为顶部工具条和左侧导航真实预留空间。
const VIEW_LEFT = 232;
const VIEW_TOP = 164;

function normalizeGitHubUrl(raw) {
  let value = String(raw || '').trim() || 'https://github.com/';
  if (!/^https?:\/\//i.test(value)) value = 'https://' + value;
  const url = new URL(value);
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('只支持 HTTP/HTTPS 地址');
  if (host !== 'github.com' && !host.endsWith('.github.com')) throw new Error('请输入 GitHub 的地址（github.com）');
  return url.href;
}

function notifyNavigation() {
  if (!view || !hostWindow || hostWindow.isDestroyed()) return;
  const info = { url: view.webContents.getURL(), title: view.webContents.getTitle() };
  currentUrl = info.url || currentUrl;
  hostWindow.webContents.send('embed:navigated', info);
}

// 页面助手：系统主题、滚动翻译通知、中文表单提交前自动转英文
const PAGE_ASSIST_SCRIPT = `
(function(){
  const root = document.documentElement;
  root.setAttribute('data-color-mode', 'auto');
  root.setAttribute('data-light-theme', 'light');
  root.setAttribute('data-dark-theme', 'dark');
  if (window.__ghrPageAssistant || !window.__githubReader) return;
  window.__ghrPageAssistant = true;

  function toast(text, sticky) {
    let el = document.getElementById('ghr-page-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'ghr-page-toast';
      el.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;max-width:420px;padding:12px 16px;border-radius:10px;background:rgba(15,23,42,.94);color:#fff;font:14px/1.6 sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.25)';
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.display = 'block';
    clearTimeout(window.__ghrToastTimer);
    if (!sticky) window.__ghrToastTimer = setTimeout(function(){ el.style.display = 'none'; }, 2500);
  }

  function setFieldValue(field, value) {
    if (field.isContentEditable) {
      field.innerText = value;
    } else {
      const proto = field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      if (descriptor && descriptor.set) descriptor.set.call(field, value);
      else field.value = value;
    }
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  }

  document.addEventListener('submit', function(event){
    const form = event.target;
    if (!form || form.__ghrEnglishReady) {
      if (form) form.__ghrEnglishReady = false;
      return;
    }
    if (form.__ghrTranslating) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    const fields = Array.from(form.querySelectorAll('textarea, input, [contenteditable="true"]')).filter(function(field){
      if (field.disabled || field.readOnly) return false;
      if (field.tagName === 'INPUT') {
        const type = (field.getAttribute('type') || 'text').toLowerCase();
        if (!['text','search','url'].includes(type)) return false;
      }
      const value = field.isContentEditable ? field.innerText : field.value;
      return /[\u3400-\u9fff]/.test(value || '');
    });
    if (!fields.length) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    const submitter = event.submitter || null;
    const originals = fields.map(function(field){ return (field.isContentEditable ? field.innerText : field.value).trim(); });
    form.__ghrTranslating = true;
    toast('正在把中文转换成自然英文，转换后再继续提交…', true);
    window.__githubReader.translateChinese(originals).then(function(result){
      if (!result || !result.ok) throw new Error(result && result.error ? result.error : '转换失败');
      fields.forEach(function(field){
        const original = (field.isContentEditable ? field.innerText : field.value).trim();
        const english = result.data && result.data[original];
        if (english) setFieldValue(field, english);
      });
      form.__ghrEnglishReady = true;
      form.__ghrTranslating = false;
      toast('已转换成英文，正在继续提交');
      setTimeout(function(){
        if (typeof form.requestSubmit === 'function') form.requestSubmit(submitter || undefined);
        else form.submit();
      }, 80);
    }).catch(function(error){
      form.__ghrTranslating = false;
      toast('中文转英文失败，内容尚未提交。请检查本地模型后重试：' + error.message, true);
    });
  }, true);

  let scrollTimer = null;
  window.addEventListener('scroll', function(){
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(function(){ window.__githubReader.requestTranslation(); }, 900);
  }, true);
})()
`;

async function installPageAssistant() {
  if (!view || view.webContents.isDestroyed()) return;
  try { await view.webContents.executeJavaScript(PAGE_ASSIST_SCRIPT); } catch (e) {}
}

// 翻译用的 DOM 脚本：收集视口附近的英文文本节点
const COLLECT_SCRIPT = `
(function(){
  const SKIP = new Set(['SCRIPT','STYLE','CODE','PRE','TEXTAREA','INPUT','NOSCRIPT','SVG']);
  const seen = new Set();
  const texts = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node){
      if(!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      let p = node.parentElement;
      while(p){
        if(SKIP.has(p.tagName)) return NodeFilter.FILTER_REJECT;
        if(p.isContentEditable) return NodeFilter.FILTER_REJECT;
        if(p.getAttribute('translate')==='no') return NodeFilter.FILTER_REJECT;
        p = p.parentElement;
      }
      const t = node.nodeValue.trim();
      if(t.length < 3 || t.length > 500) return NodeFilter.FILTER_REJECT;
      if(!/[a-zA-Z]{3}/.test(t)) return NodeFilter.FILTER_REJECT;
      // 含中文的节点通常已经翻译过，避免再次翻译中英混合结果
      if(/[\u3400-\u9fff]/.test(t)) return NodeFilter.FILTER_REJECT;
      // 跳过纯 URL / 路径 / 哈希 / 纯数字
      if(/^[a-zA-Z0-9_\\-./:#@]+$/.test(t)) return NodeFilter.FILTER_REJECT;
      if(/^[\\d\\s.,%$#@!-]+$/.test(t)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const rect = {top:0,bottom:window.innerHeight*2};
  while(walker.nextNode()){
    const n = walker.currentNode;
    const t = n.nodeValue.trim();
    if(seen.has(t)) continue;
    const r = n.parentElement.getBoundingClientRect();
    // 只取视口附近（上 1 屏到下 2 屏），避免整页几千节点
    if(r.bottom < -window.innerHeight || r.top > rect.bottom) continue;
    seen.add(t);
    texts.push(t);
    if(texts.length >= 120) break;
  }
  if(texts.length < 120){
    const elements = document.body.querySelectorAll('[placeholder],[title],[aria-label],[alt]');
    for(const el of elements){
      const r = el.getBoundingClientRect();
      if(r.bottom < -window.innerHeight || r.top > rect.bottom) continue;
      for(const attr of ['placeholder','title','aria-label','alt']){
        const value = (el.getAttribute(attr) || '').trim();
        if(value.length < 3 || value.length > 500 || seen.has(value)) continue;
        if(!/[a-zA-Z]{3}/.test(value) || /[\u3400-\u9fff]/.test(value)) continue;
        if(/^[a-zA-Z0-9_\\-./:#@]+$/.test(value)) continue;
        seen.add(value);
        texts.push(value);
        if(texts.length >= 120) break;
      }
      if(texts.length >= 120) break;
    }
  }
  return texts;
})()
`;

// 翻译写回脚本：用原文映射替换文本节点
const APPLY_SCRIPT = (map) => `
(function(){
  const MAP = ${JSON.stringify(map)};
  const SKIP = new Set(['SCRIPT','STYLE','CODE','PRE','TEXTAREA','INPUT','NOSCRIPT','SVG']);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const targets = [];
  while(walker.nextNode()){
    const n = walker.currentNode;
    const t = n.nodeValue.trim();
    if(!MAP[t]) continue;
    let p = n.parentElement;
    let skip = false;
    while(p){
      if(SKIP.has(p.tagName)||p.isContentEditable||p.getAttribute('translate')==='no'){skip=true;break;}
      p = p.parentElement;
    }
    if(skip) continue;
    targets.push({node:n, text:MAP[t]});
  }
  targets.forEach(({node,text})=>{
    const orig = node.nodeValue;
    const lead = orig.match(/^\\s*/)[0];
    const trail = orig.match(/\\s*$/)[0];
    node.nodeValue = lead + text + trail;
    if(node.parentElement) node.parentElement.setAttribute('data-ghr-translated','1');
  });
  let attrCount = 0;
  document.body.querySelectorAll('[placeholder],[title],[aria-label],[alt]').forEach((el)=>{
    ['placeholder','title','aria-label','alt'].forEach((attr)=>{
      const original = (el.getAttribute(attr) || '').trim();
      if(MAP[original]){
        el.setAttribute(attr, MAP[original]);
        attrCount++;
      }
    });
  });
  return targets.length + attrCount;
})()
`;

function init(win) {
  hostWindow = win;
}

// 创建并附加内嵌视图
async function open(url) {
  if (!hostWindow) throw new Error('窗口未初始化');
  if (!view) {
    view = new WebContentsView({
      webPreferences: {
        partition: 'persist:github',
        preload: path.join(__dirname, 'github-preload.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        javascript: true
      }
    });
    hostWindow.contentView.addChildView(view);
    // 跟随系统代理
    try { await view.webContents.session.setProxy({ mode: 'system' }); } catch (e) {}
    view.webContents.on('did-navigate', notifyNavigation);
    view.webContents.on('did-navigate-in-page', () => {
      notifyNavigation();
      setTimeout(async () => {
        await installPageAssistant();
        if (hostWindow && !hostWindow.isDestroyed()) hostWindow.webContents.send('embed:ready', await getPageInfo());
      }, 500);
    });
    view.webContents.on('did-finish-load', async () => {
      await installPageAssistant();
      if (hostWindow && !hostWindow.isDestroyed()) hostWindow.webContents.send('embed:ready', await getPageInfo());
    });
    view.webContents.on('ipc-message', (event, channel) => {
      if (channel === 'embed:requestTranslation' && hostWindow && !hostWindow.isDestroyed()) {
        hostWindow.webContents.send('embed:auto-translate');
      }
    });
    // 新窗口：站内当前页打开，外链交给系统浏览器
    view.webContents.setWindowOpenHandler(({ url: u }) => {
      try {
        const target = normalizeGitHubUrl(u);
        view.webContents.loadURL(target);
      } catch (_) {
        if (/^https?:\/\//i.test(u)) shell.openExternal(u);
      }
      return { action: 'deny' };
    });
  }
  resize();
  currentUrl = normalizeGitHubUrl(url || currentUrl);
  await view.webContents.loadURL(currentUrl);
  notifyNavigation();
  return currentUrl;
}

function resize() {
  if (!view || !hostWindow || hostWindow.isDestroyed()) return;
  const [w, h] = hostWindow.getContentSize();
  view.setBounds({
    x: VIEW_LEFT,
    y: VIEW_TOP,
    width: Math.max(320, w - VIEW_LEFT),
    height: Math.max(240, h - VIEW_TOP)
  });
}

function setVisible(visible) {
  if (!view || !hostWindow || hostWindow.isDestroyed()) return;
  const attached = hostWindow.contentView.children.includes(view);
  if (visible && !attached) hostWindow.contentView.addChildView(view);
  if (!visible && attached) hostWindow.contentView.removeChildView(view);
  if (visible) resize();
}

function close() {
  if (view) {
    if (hostWindow && !hostWindow.isDestroyed() && hostWindow.contentView.children.includes(view)) {
      hostWindow.contentView.removeChildView(view);
    }
    if (!view.webContents.isDestroyed()) view.webContents.close();
    view = null;
  }
}

async function navigate(url) {
  if (!view) return open(url);
  currentUrl = normalizeGitHubUrl(url);
  await view.webContents.loadURL(currentUrl);
  notifyNavigation();
  return currentUrl;
}

function back() {
  if (!view) return;
  const history = view.webContents.navigationHistory;
  if (history.canGoBack()) history.goBack();
}
function forward() {
  if (!view) return;
  const history = view.webContents.navigationHistory;
  if (history.canGoForward()) history.goForward();
}
function reload() { if (view) view.webContents.reload(); }

async function getPageInfo() {
  if (!view) return null;
  return {
    url: view.webContents.getURL(),
    title: view.webContents.getTitle()
  };
}

async function getAccount() {
  if (!view) return { loggedIn: false, login: '' };
  try {
    return await view.webContents.executeJavaScript(`(function(){
      const meta = document.querySelector('meta[name="user-login"]');
      const login = meta && meta.content ? meta.content.trim() : '';
      return { loggedIn: !!login, login: login };
    })()`);
  } catch (e) {
    return { loggedIn: false, login: '' };
  }
}

// 收集页面英文文本节点
async function collectTexts() {
  if (!view) return [];
  try {
    return await view.webContents.executeJavaScript(COLLECT_SCRIPT);
  } catch (e) {
    throw new Error('读取页面文本失败：' + e.message);
  }
}

// 写回译文
async function applyTranslations(map) {
  if (!view || !map) return 0;
  try {
    return await view.webContents.executeJavaScript(APPLY_SCRIPT(map));
  } catch (e) {
    throw new Error('写回页面译文失败：' + e.message);
  }
}

module.exports = {
  init, open, close, resize, setVisible, navigate, back, forward, reload,
  getPageInfo, getAccount, collectTexts, applyTranslations,
  isOpen: () => !!view
};
