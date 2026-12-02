// 渲染进程：交互逻辑 + 轻量 Markdown 渲染
const $ = (id) => document.getElementById(id);
const state = { config: null, repo: null, tab: 'readme', tree: null, branch: 'main' };

function show(id) { $(id).classList.remove('hidden'); }
function hide(id) { $(id).classList.add('hidden'); }
function loading(on, text) {
  if (on) { $('loadingText').textContent = text || '正在加载...'; show('loading'); }
  else hide('loading');
}

function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- 轻量 Markdown 渲染 ----------
function renderMarkdown(md) {
  if (!md) return '<p class="empty">这个项目没有介绍文档。</p>';
  const lines = md.split('\n');
  let html = '', i = 0;
  let inCode = false, codeBuf = [], inList = false;

  const inline = (s) => {
    let out = escapeHtml(s);
    out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
    out = out.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img alt="$1" src="$2">');
    out = out.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" class="ext-link">$1</a>');
    out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    out = out.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
    return out;
  };
  const closeList = () => { if (inList) { html += '</ul>'; inList = false; } };

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      closeList();
      if (!inCode) { inCode = true; codeBuf = []; }
      else { html += '<pre><code>' + escapeHtml(codeBuf.join('\n')) + '</code></pre>'; inCode = false; }
      i++; continue;
    }
    if (inCode) { codeBuf.push(line); i++; continue; }
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) { closeList(); const lv = h[1].length; html += `<h${lv}>${inline(h[2])}</h${lv}>`; i++; continue; }
    if (/^\s*[-*+]\s+/.test(line)) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += '<li>' + inline(line.replace(/^\s*[-*+]\s+/, '')) + '</li>'; i++; continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      if (!inList) { html += '<ul>'; inList = true; }
      html += '<li>' + inline(line.replace(/^\s*\d+\.\s+/, '')) + '</li>'; i++; continue;
    }
    if (/^>\s?/.test(line)) { closeList(); html += '<blockquote>' + inline(line.replace(/^>\s?/, '')) + '</blockquote>'; i++; continue; }
    if (line.trim() === '') { closeList(); i++; continue; }
    closeList();
    html += '<p>' + inline(line) + '</p>';
    i++;
  }
  closeList();
  if (inCode) html += '<pre><code>' + escapeHtml(codeBuf.join('\n')) + '</code></pre>';
  // 外部链接交给系统浏览器
  html = html.replace(/<a /g, '<a target="_blank" ');
  return html;
}

// ---------- 限制文本长度 ----------
function clip(s, n) { s = s || ''; return s.length > n ? s.slice(0, n) + '…' : s; }

// ---------- 配置 ----------
const PRESETS = {
  local: { baseURL: 'http://127.0.0.1:52741/v1', model: 'local_model', apiKey: 'local-model' },
  deepseek: { baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: '' },
  qwen: { baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', apiKey: '' },
  kimi: { baseURL: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k', apiKey: '' },
  custom: { baseURL: '', model: '', apiKey: '' }
};

async function loadConfig() {
  state.config = await window.api.getConfig();
  $('cfgProvider').value = state.config.provider || 'deepseek';
  $('cfgBaseURL').value = state.config.baseURL || '';
  $('cfgModel').value = state.config.model || '';
  $('cfgApiKey').value = state.config.apiKey || '';
  $('cfgGithubToken').value = state.config.githubToken || '';
  $('cfgAutoTranslate').checked = state.config.autoTranslate !== false;
  const ready = !!state.config.apiKey;
  $('welcomeHint').textContent = ready ? '本地翻译已就绪' : '翻译服务尚未配置';
  renderInterests();
}

// ---------- 兴趣标签 ----------
function renderInterests() {
  const list = state.config.interests || [];
  const box = $('interestList');
  if (!box) return;
  box.innerHTML = list.map((it, idx) =>
    `<div class="interest-tag" data-idx="${idx}"><span class="dot"></span><span class="label">${escapeHtml(it.label)}</span><span class="del" data-del="${idx}" title="删除">×</span></div>`
  ).join('') || '<div class="interest-empty">还没有兴趣标签，在下面加一个</div>';

  box.querySelectorAll('.interest-tag').forEach((tag) => {
    tag.addEventListener('click', (e) => {
      if (e.target.classList.contains('del')) {
        e.stopPropagation();
        const i = parseInt(e.target.dataset.del, 10);
        state.config.interests.splice(i, 1);
        window.api.setConfig({ interests: state.config.interests });
        renderInterests();
        return;
      }
      const it = state.config.interests[parseInt(tag.dataset.idx, 10)];
      if (it) {
        window.api.recommendInterest(it.label);
        $('searchInput').value = it.query;
        doSearch();
      }
    });
  });
}

$('addInterestBtn').addEventListener('click', async () => {
  const input = $('interestInput');
  const label = input.value.trim();
  if (!label) return;
  if (!state.config.interests) state.config.interests = [];
  state.config.interests.push({ label, query: label });
  await window.api.setConfig({ interests: state.config.interests });
  input.value = '';
  renderInterests();
});
$('interestInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('addInterestBtn').click();
});

$('cfgProvider').addEventListener('change', (e) => {
  const p = PRESETS[e.target.value];
  if (p && e.target.value !== 'custom') {
    $('cfgBaseURL').value = p.baseURL;
    $('cfgModel').value = p.model;
    if (p.apiKey) $('cfgApiKey').value = p.apiKey;
  }
});

function currentFormConfig() {
  return {
    provider: $('cfgProvider').value,
    baseURL: $('cfgBaseURL').value.trim(),
    model: $('cfgModel').value.trim(),
    apiKey: $('cfgApiKey').value.trim(),
    githubToken: $('cfgGithubToken').value.trim(),
    autoTranslate: $('cfgAutoTranslate').checked
  };
}

$('saveSettings').addEventListener('click', async () => {
  const msg = $('settingsMsg');
  state.config = await window.api.setConfig(currentFormConfig());
  msg.textContent = '已保存'; msg.className = 'msg ok';
  $('welcomeHint').textContent = state.config.apiKey ? '本地翻译已就绪' : '翻译服务尚未配置';
});

$('testSettings').addEventListener('click', async () => {
  const msg = $('settingsMsg');
  msg.textContent = '正在测试...'; msg.className = 'msg';
  await window.api.setConfig(currentFormConfig());
  const r = await window.api.testTranslation();
  if (r.ok) { msg.textContent = '连接成功：' + r.result; msg.className = 'msg ok'; }
  else { msg.textContent = '连接失败：' + r.error; msg.className = 'msg err'; }
});

$('settingsBtn').addEventListener('click', async () => {
  const p = $('settingsPanel');
  const opening = p.classList.contains('hidden');
  p.classList.toggle('hidden', !opening);
  if (browseActive) await window.api.embedVisible(!opening);
});
function closeSettingsPanel() {
  hide('settingsPanel');
  if (browseActive) window.api.embedVisible(true);
}
$('closeSettings').addEventListener('click', closeSettingsPanel);
$('settingsBackBottom').addEventListener('click', closeSettingsPanel);
$('resetRecommend').addEventListener('click', async () => {
  await window.api.recommendReset();
  $('settingsMsg').textContent = '推荐偏好已重置，点击记录和展示记录已清空';
  $('settingsMsg').className = 'msg ok';
});

// ---------- 搜索：始终显示本地项目卡片 ----------
async function doSearch(page = 1) {
  const q = $('searchInput').value.trim();
  if (!q) return;
  await closeBrowseView(false);
  window.api.recommendSearch(q);
  hide('welcomeView'); hide('repoView'); hide('discoverView'); hide('embedView'); show('searchView');
  loading(true, '正在搜索项目...');
  const r = await window.api.searchRepos(q, page);
  loading(false);
  if (!r.ok) { $('searchView').innerHTML = '<div class="empty">' + escapeHtml(r.error) + '</div>'; return; }
  const items = (r.data && r.data.items) || [];
  let html = '<div class="page-head"><h2>搜索结果：' + escapeHtml(q) + '</h2><span class="hint">本地结果 · 自动翻译</span></div>';
  if (r.error) html += transBanner(r.error);
  if (!items.length) html += '<div class="empty">没有找到相关项目，换个关键词试试。</div>';

  items.forEach((it) => {
    const updated = (it.updated_at || '').slice(0, 10);
    html += `<div class="card" data-owner="${escapeHtml(it.owner.login)}" data-repo="${escapeHtml(it.name)}">
      <h3>${escapeHtml(it.full_name)}</h3>
      <div class="card-meta">
        <span>⭐ ${(it.stargazers_count || 0).toLocaleString()} 人收藏</span>
        ${it.forks_count != null ? `<span>🍴 ${it.forks_count.toLocaleString()} 次复制</span>` : ''}
        <span>${escapeHtml(it.language || '未标注语言')}</span>
        ${updated ? `<span>${escapeHtml(updated)} 更新</span>` : ''}
      </div>
      <div class="card-desc search-desc" data-orig="${escapeHtml(it.description || '')}">${escapeHtml(clip(it.description || '（这个项目没有写介绍）', 180))}</div>
    </div>`;
  });
  html += '<div id="searchStatus" class="rank-status"></div>';
  $('searchView').innerHTML = html;
  $('searchView').querySelectorAll('.card').forEach((card) => {
    card.addEventListener('click', () => openRepo(card.dataset.owner, card.dataset.repo));
  });
  translateSearchDescs(items);
}

// 后台翻译搜索结果简介
async function translateSearchDescs(items) {
  const cfg = state.config || await window.api.getConfig();
  if (!cfg.apiKey) return;
  const texts = items.map((it) => it.description || '').filter((t) => /[a-zA-Z]{4}/.test(t));
  if (!texts.length) return;
  const statusEl = $('searchStatus');
  if (statusEl) statusEl.textContent = '后台翻译中...';
  const t = await window.api.translateBatch(texts);
  if (t.ok) {
    document.querySelectorAll('.search-desc').forEach((el) => {
      const orig = el.dataset.orig || '';
      const tr = t.data[orig];
      if (tr) el.textContent = clip(tr, 200);
    });
  }
  if (statusEl) statusEl.textContent = '';
}

function transBanner(msg) {
  return '<div class="trans-banner"><span class="dot"></span><span>' + escapeHtml(msg) + '</span></div>';
}

// 统一翻译调用：有密钥直接翻，无密钥走 WorkBuddy 桥接
async function doBatch(texts) {
  const r = await window.api.translateBatch(texts);
  if (r.bridge) { bridgeNotice(r); return null; }
  return r.ok ? r.data : {};
}
async function doMarkdown(text) {
  const r = await window.api.translateMarkdown(text);
  if (r.bridge) { bridgeNotice(r); return null; }
  return r.ok ? r.data : null;
}

// 桥接提示：告诉用户切到 WorkBuddy 说一句话，无需密钥
function bridgeNotice(r, hostEl) {
  const tip = document.createElement('div');
  tip.className = 'bridge-notice';
  tip.innerHTML =
    '<div class="bridge-icon">🤝</div>' +
    '<div class="bridge-body">' +
    '<b>已交给 WorkBuddy 处理，不用买密钥</b>' +
    '<p>切到 WorkBuddy 对话，发一句「<b>处理阅读器的待办</b>」，我就会翻译好写回来。这个页面会自动显示结果。</p>' +
    '<button class="btn btn-primary bridge-copy">复制这句话</button>' +
    '</div>';
  tip.querySelector('.bridge-copy').addEventListener('click', () => {
    navigator.clipboard.writeText('处理阅读器的待办').then(() => {
      tip.querySelector('.bridge-copy').textContent = '已复制 ✓';
    });
  });
  (hostEl || $('content')).prepend(tip);
  // 后台等待结果
  if (r.requestId) {
    window.api.bridgeWait(r.requestId).then((res) => {
      tip.remove();
      if (res.ok) {
        location.reload();
      }
    }).catch(() => {
      tip.querySelector('.bridge-body p').textContent = '还没收到结果。切到 WorkBuddy 说「处理阅读器的待办」即可。';
    });
  }
  return tip;
}

$('searchBtn').addEventListener('click', () => doSearch(1));
$('searchInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(1); });
document.querySelectorAll('.side-item[data-query]').forEach((b) => {
  b.addEventListener('click', () => { $('searchInput').value = b.dataset.query; doSearch(); });
});
$('homeBtn').addEventListener('click', async () => {
  await closeBrowseView();
  hide('searchView'); hide('discoverView'); hide('repoView'); hide('embedView'); show('welcomeView');
});

// ---------- 自由浏览 GitHub ----------
let browseActive = false;
let browseReturnView = 'welcomeView';
let repoReturnView = 'welcomeView';
const LOCAL_VIEW_IDS = ['welcomeView', 'searchView', 'discoverView', 'repoView', 'embedView'];

function currentLocalView() {
  return LOCAL_VIEW_IDS.find((id) => !$(id).classList.contains('hidden')) || 'welcomeView';
}
function restoreBrowseReturnView() {
  LOCAL_VIEW_IDS.forEach(hide);
  show(browseReturnView);
}

// restore=false 用于马上进入另一个本地页面，避免中间闪回旧页面。
function closeBrowseView(restore = true) {
  if (!browseActive) return Promise.resolve();
  browseActive = false;
  $('browseBar').classList.add('hidden');
  setBrowseStatus('');
  if (restore) restoreBrowseReturnView();
  return window.api.embedClose();
}

window.api.onEmbedNavigate((info) => {
  if (!browseActive || !info) return;
  $('browseUrl').value = info.url || '';
  setBrowseStatus('');
});

async function openRealBrowser(url) {
  // 真实页面一律交给系统默认浏览器；阅读器保留当前本地页面。
  if (browseActive) await closeBrowseView(false);
  window.api.openExternal(url);
}

$('browseBtn').addEventListener('click', () => openRealBrowser('https://github.com/'));
$('welcomeBrowse').addEventListener('click', () => openRealBrowser('https://github.com/'));
$('welcomeTrending').addEventListener('click', () => loadDiscover('trending', 'daily'));

$('browseClose').addEventListener('click', async () => {
  await closeBrowseView();
});

$('browseGo').addEventListener('click', doBrowseGo);
$('browseUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') doBrowseGo(); });

async function doBrowseGo() {
  let url = $('browseUrl').value.trim();
  if (!url) return;
  setBrowseStatus('正在打开...');
  const r = await window.api.embedNavigate(url);
  if (r.ok) { setBrowseStatus(''); refreshBrowseUrl(); }
  else setBrowseStatus('打开失败：' + r.error);
}

$('browseBack').addEventListener('click', async () => { await window.api.embedBack(); refreshBrowseUrl(); });
$('browseForward').addEventListener('click', async () => { await window.api.embedForward(); refreshBrowseUrl(); });
$('browseReload').addEventListener('click', async () => { await window.api.embedReload(); setBrowseStatus('已刷新'); setTimeout(() => setBrowseStatus(''), 1500); });

async function refreshBrowseUrl() {
  const info = await window.api.embedInfo();
  if (info) $('browseUrl').value = info.url || '';
}

async function refreshBrowseAccount() {
  const account = await window.api.embedAccount();
  $('browseAccount').textContent = account && account.loggedIn ? '账户：' + account.login : '登录';
  $('browseAccount').title = account && account.loggedIn ? '管理我的 GitHub 账户和仓库' : '登录后管理仓库、发布项目和参与讨论';
}

$('browseAccount').addEventListener('click', async () => {
  const account = await window.api.embedAccount();
  await window.api.embedNavigate(account && account.loggedIn
    ? 'https://github.com/settings/profile'
    : 'https://github.com/login');
});

$('browseDeploy').addEventListener('click', async () => {
  const info = await window.api.embedInfo();
  if (!info || !info.url) { setBrowseStatus('请先打开一个 GitHub 仓库'); return; }
  showDeployDialog(info.url);
});

function setBrowseStatus(t) { $('browseStatus').textContent = t; }

let browseTranslating = false;
let browseTranslateAgain = false;

// 页面加载和滚动后自动调用；手动按钮也走同一函数。
async function translateCurrentPage(silent = false) {
  if (!browseActive) return;
  if (browseTranslating) {
    if (silent) browseTranslateAgain = true;
    return;
  }
  const cfg = state.config || await window.api.getConfig();
  if (!cfg.apiKey) {
    if (!silent) setBrowseStatus('翻译需要本地模型服务（端口 52741）');
    return;
  }
  browseTranslating = true;
  $('browseTranslate').disabled = true;
  try {
    const before = await window.api.embedInfo();
    if (!silent) setBrowseStatus('正在读取页面内容...');
    const r = await window.api.embedCollect();
    if (!r.ok) { if (!silent) setBrowseStatus('读取失败：' + r.error); return; }
    if (!r.texts || !r.texts.length) {
      if (!silent) setBrowseStatus('当前可见内容已经是中文或无需翻译');
      return;
    }
    setBrowseStatus((silent ? '自动翻译 ' : '正在翻译 ') + r.texts.length + ' 段内容...');
    const t = await window.api.translateBatch(r.texts);
    if (!t.ok) { setBrowseStatus('翻译失败：' + t.error); return; }
    const current = await window.api.embedInfo();
    if (before && current && before.url !== current.url) {
      if (!silent) setBrowseStatus('页面已切换，请在新页面重新点击翻译');
      return;
    }
    const changed = {};
    Object.entries(t.data || {}).forEach(([orig, translated]) => {
      if (translated && translated.trim() && translated.trim() !== orig.trim()) changed[orig] = translated;
    });
    if (!Object.keys(changed).length) {
      if (!silent) setBrowseStatus('当前可见内容无需翻译');
      return;
    }
    const a = await window.api.embedApply(changed);
    if (a.ok && a.count > 0) setBrowseStatus((silent ? '已自动翻译 ' : '已翻译 ') + a.count + ' 处');
    else if (!silent) setBrowseStatus(a.ok ? '页面内容已变化，请重新点击翻译' : '写回失败：' + a.error);
  } catch (err) {
    if (!silent) setBrowseStatus('翻译失败：' + err.message);
  } finally {
    browseTranslating = false;
    $('browseTranslate').disabled = false;
    if (browseTranslateAgain) {
      browseTranslateAgain = false;
      setTimeout(() => translateCurrentPage(true), 400);
    }
  }
}

$('browseTranslate').addEventListener('click', () => translateCurrentPage(false));
window.api.onEmbedReady(async () => {
  if (!browseActive) return;
  refreshBrowseUrl();
  refreshBrowseAccount();
  const cfg = state.config || await window.api.getConfig();
  if (cfg.autoTranslate) setTimeout(() => translateCurrentPage(true), 350);
});
window.api.onEmbedAutoTranslate(async () => {
  const cfg = state.config || await window.api.getConfig();
  if (browseActive && cfg.autoTranslate) translateCurrentPage(true);
});

// ---------- 热门推荐 ----------
$('trendingBtn').addEventListener('click', () => loadDiscover('trending', 'daily'));
$('hotIssuesBtn').addEventListener('click', () => loadDiscover('issues', 30));

const RANK_PAGE = 10;
let discoverState = null;

async function loadDiscover(kind, param) {
  closeBrowseView(false);
  hide('welcomeView'); hide('searchView'); hide('repoView'); hide('embedView'); show('discoverView');
  $('discoverView').innerHTML = '<div class="trans-banner"><span class="dot"></span>正在获取排行榜...</div>';
  const r = kind === 'trending'
    ? await window.api.getTrending(param)
    : await window.api.getHotIssues(param);
  if (!r.ok) { $('discoverView').innerHTML = '<div class="empty">' + escapeHtml(r.error) + '</div>'; return; }

  const sourceItems = (r.data || []).slice(0, 50);
  const ranked = await window.api.recommendRank(kind, sourceItems);
  const items = (ranked.ok ? ranked.data : sourceItems).slice(0, 50);
  discoverState = {
    kind, items, shown: 0, transMap: {}, translating: new Set(),
    config: state.config || await window.api.getConfig()
  };
  $('discoverView').innerHTML =
    `<div class="page-head"><h2>${kind === 'trending' ? '🔥 上升最快的项目' : '💬 讨论最热的问题'}</h2><span class="hint">最多 50 条 · 每页 10 条 · 已按你的兴趣排序</span></div>` +
    (r.error ? transBanner(r.error) : '') +
    (items.length ? '<div id="rankList" class="rank-list"></div><div id="rankStatus" class="rank-status"></div><button id="moreRank" class="btn btn-secondary rank-more">加载更多</button>'
                  : '<div class="empty">暂时没有拿到数据，稍后再试。</div>');
  const more = $('moreRank');
  if (more) more.addEventListener('click', renderMoreRank);
  // 首屏立即渲染，翻译后台进行
  renderMoreRank();
}

async function renderMoreRank() {
  const s = discoverState;
  if (!s) return;
  const btn = $('moreRank');

  const end = Math.min(s.shown + RANK_PAGE, s.items.length);
  const slice = s.items.slice(s.shown, end);
  const list = $('rankList');
  if (!list) return;

  // 立即渲染卡片（原文先显示，后续翻译就地替换）
  const newCards = [];
  slice.forEach((it, idx) => {
    const rank = s.shown + idx + 1;
    const card = document.createElement('div');
    card.className = 'card rank-card' + (rank <= 3 ? ' rank-top' : '');
    card.dataset.rank = rank;
    if (s.kind === 'trending') {
      const parts = it.full_name.split('/');
      card.dataset.owner = parts[0];
      card.dataset.repo = parts[1];
      card.dataset.descKey = it.description || '';
      card.innerHTML =
        `<div class="rank-num">${rank}</div>
         <div class="rank-body">
           <h3>${escapeHtml(it.full_name)}</h3>
           ${it.recommendReason ? `<div class="rec-reason">${escapeHtml(it.recommendReason)}</div>` : ''}
           <div class="card-meta">
             <span>⭐ 共 ${it.stargazers_count.toLocaleString()}</span>
             ${it.stars_today ? `<span>📈 近期新增 ${it.stars_today.toLocaleString()}</span>` : ''}
           </div>
           <div class="card-desc rank-desc" data-orig="${escapeHtml(it.description || '')}">${escapeHtml(clip(it.description || '（无介绍）', 160))}</div>
         </div>`;
      card.addEventListener('click', () => {
        window.api.recommendClick({ kind: s.kind, item: it });
        openRepo(card.dataset.owner, card.dataset.repo);
      });
    } else {
      card.dataset.url = it.url;
      card.dataset.titleKey = it.title || '';
      card.className += ' issue-item';
      card.innerHTML =
        `<div class="rank-num">${rank}</div>
         <div class="rank-body">
           <div class="issue-title rank-title" data-orig="${escapeHtml(it.title || '')}">${escapeHtml(it.title || '')} <span class="issue-tag">💬 ${it.comments} 条</span></div>
           ${it.recommendReason ? `<div class="rec-reason">${escapeHtml(it.recommendReason)}</div>` : ''}
           <div class="card-meta"><span>📦 ${escapeHtml(it.repo)}</span><span>#${it.number}</span><span>🕒 ${escapeHtml((it.updated_at || '').slice(0, 10))}</span></div>
         </div>`;
      card.addEventListener('click', () => {
        window.api.recommendClick({ kind: s.kind, item: it });
        openRealBrowser(it.url);
      });
    }
    list.appendChild(card);
    newCards.push(card);
  });

  s.shown = end;
  if (btn) {
    if (s.shown >= s.items.length) { btn.textContent = '已全部显示（前 50 名）'; btn.disabled = true; }
    else { btn.disabled = false; btn.textContent = `加载更多（还有 ${s.items.length - s.shown} 条）`; }
  }

  // 后台翻译当前页
  translateRankCards(s, newCards);
  // 后台预翻译下一页
  prefetchNextPage(s);
}

// 翻译一组卡片：逐条后台替换，不阻塞显示
async function translateRankCards(s, cards) {
  const keyField = s.kind === 'trending' ? 'descKey' : 'titleKey';
  const texts = cards.map((c) => c.dataset[keyField] || '').filter((t) => /[a-zA-Z]{4}/.test(t));
  const need = texts.filter((t) => !(t in s.transMap));
  if (!need.length || !s.config.apiKey) return;

  const statusEl = $('rankStatus');
  if (statusEl) statusEl.textContent = '后台翻译中 ' + need.length + ' 条...';
  try {
    const t = await window.api.translateBatch(need);
    if (t.ok) {
      Object.assign(s.transMap, t.data);
      applyRankTranslations(s);
    }
  } finally {
    if (statusEl) statusEl.textContent = '';
  }
}

// 把已翻译结果应用到当前列表里（固定行高，不整页重排）
function applyRankTranslations(s) {
  const list = $('rankList');
  if (!list) return;
  const selector = s.kind === 'trending' ? '.rank-desc' : '.rank-title';
  list.querySelectorAll(selector).forEach((el) => {
    const orig = el.dataset.orig || '';
    const tr = s.transMap[orig];
    if (tr && el.dataset.translated !== '1') {
      const suffix = s.kind === 'trending' ? '' : (el.querySelector('.issue-tag') ? ' ' + el.querySelector('.issue-tag').outerHTML : '');
      el.innerHTML = escapeHtml(clip(tr, 200)) + suffix;
      el.dataset.translated = '1';
    }
  });
}

// 预翻译下一页（后台静默，不显示状态）
function prefetchNextPage(s) {
  if (s.shown >= s.items.length || !s.config.apiKey) return;
  const nextSlice = s.items.slice(s.shown, Math.min(s.shown + RANK_PAGE, s.items.length));
  const keyField = s.kind === 'trending' ? 'description' : 'title';
  const texts = nextSlice.map((it) => it[keyField] || '').filter((t) => /[a-zA-Z]{4}/.test(t));
  const need = texts.filter((t) => !(t in s.transMap));
  if (!need.length) return;
  window.api.translateBatch(need).then((t) => {
    if (t.ok) {
      Object.assign(s.transMap, t.data);
      applyRankTranslations(s);
    }
  }).catch(() => {});
}

// ---------- 仓库详情 ----------
async function openRepo(owner, repo) {
  repoReturnView = currentLocalView();
  closeBrowseView(false);
  hide('welcomeView'); hide('searchView'); hide('discoverView'); hide('embedView'); show('repoView');
  state.repo = { owner, repo };
  state.tab = 'readme';
  loading(true, '正在读取项目信息...');
  const r = await window.api.getRepo(owner, repo);
  loading(false);
  if (!r.ok) { $('repoView').innerHTML = '<div class="empty">' + escapeHtml(r.error) + '</div>'; return; }
  const info = r.data;
  state.branch = info.default_branch || 'main';
  let errBanner = r.error ? transBanner(r.error) : '';

  // 简介先显示原文，翻译后台替换
  let desc = info.description || '（这个项目没有写介绍）';
  const descOrig = info.description || '';

  $('repoView').innerHTML = `
    ${errBanner}
    <div class="page-head">
      <button class="btn btn-ghost back-btn" id="backBtn">← 返回</button>
      <h2>${escapeHtml(info.full_name)}</h2>
      <button class="btn btn-secondary" id="repoRealBtn">打开真实页面</button>
      <button class="btn btn-primary" id="repoDeployBtn">部署到本地</button>
    </div>
    <div class="card" style="cursor:default">
      <div class="card-meta">
        <span>⭐ ${info.stargazers_count.toLocaleString()} 人收藏</span>
        <span>🍴 ${info.forks_count.toLocaleString()} 次复制</span>
        <span>📝 ${escapeHtml(info.language || '未标注语言')}</span>
        <span>🌿 默认分支：${escapeHtml(state.branch)}</span>
      </div>
      <div class="card-desc repo-desc" data-orig="${escapeHtml(descOrig)}" style="font-size:18px;margin-top:14px">${escapeHtml(desc)}</div>
    </div>
    <div class="tabs">
      <button class="tab active" data-tab="readme">📖 项目介绍</button>
      <button class="tab" data-tab="files">📁 文件列表</button>
      <button class="tab" data-tab="issues">💬 问题讨论</button>
      <button class="tab" data-tab="embed">📄 页面阅读与问答</button>
    </div>
    <div id="tabContent"></div>`;

  $('backBtn').addEventListener('click', () => {
    hide('repoView');
    show(repoReturnView);
  });
  $('repoRealBtn').addEventListener('click', () => openRealBrowser('https://github.com/' + owner + '/' + repo));
  $('repoDeployBtn').addEventListener('click', () => showDeployDialog('https://github.com/' + owner + '/' + repo));
  $('repoView').querySelectorAll('.tab').forEach((t) => {
    t.addEventListener('click', () => {
      state.tab = t.dataset.tab;
      $('repoView').querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x === t));
      loadTab();
    });
  });
  loadTab();
  // 后台翻译简介
  if (/[a-zA-Z]{4}/.test(descOrig)) {
    window.api.translateBatch([descOrig]).then((t) => {
      if (t.ok) {
        const el = document.querySelector('.repo-desc');
        if (el) el.textContent = t.data[descOrig] || descOrig;
      }
    });
  }
}

// ---------- 嵌入式阅读 + 页面问答 ----------
function openEmbed(owner, repo) {
  hide('welcomeView'); hide('searchView'); hide('discoverView'); hide('repoView'); show('embedView');
  state.repo = { owner, repo };
  state.embedContext = '';
  $('embedView').innerHTML = `
    <div class="page-head">
      <button class="btn btn-ghost back-btn" id="embedBack">← 返回</button>
      <h2>页面阅读：${escapeHtml(owner + '/' + repo)}</h2>
    </div>
    <div class="embed-toolbar">
      <input type="text" id="embedUrl" placeholder="输入 GitHub 项目地址，如 https://github.com/owner/repo" value="https://github.com/${escapeHtml(owner + '/' + repo)}">
      <button class="btn btn-primary" id="embedOpen">打开</button>
      <button class="btn btn-secondary" id="embedCopyCtx">复制内容给 WorkBuddy</button>
    </div>
    <div id="embedPage" class="trans-banner"><span class="dot"></span>正在读取项目内容...</div>
    <div class="chat-box">
      <div class="chat-msg"><div class="who">页面问答</div><div class="text">针对当前页面内容提问，例如"这个项目是做什么的""怎么安装"。</div></div>
      <div id="chatHistory"></div>
      <div class="interest-add" style="margin-top:12px">
        <input type="text" id="chatInput" placeholder="输入你的问题">
        <button class="btn btn-primary" id="chatSend">提问</button>
      </div>
      <div id="chatMsg" class="msg"></div>
    </div>`;

  $('embedBack').addEventListener('click', () => {
    hide('embedView'); show('repoView');
  });
  $('embedOpen').addEventListener('click', () => parseAndLoadEmbed());
  $('embedUrl').addEventListener('keydown', (e) => { if (e.key === 'Enter') parseAndLoadEmbed(); });
  $('chatSend').addEventListener('click', doChat);
  $('chatInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') doChat(); });
  $('embedCopyCtx').addEventListener('click', () => {
    const text = '我在 GitHub 阅读器里看这个项目：' + (state.embedContext || '').slice(0, 4000);
    navigator.clipboard.writeText(text).then(() => {
      $('chatMsg').textContent = '已复制，切到 WorkBuddy 对话粘贴即可让我处理（含本地部署）。';
      $('chatMsg').className = 'msg ok';
    });
  });
  loadEmbedContent(owner, repo);
}

function parseAndLoadEmbed() {
  const raw = $('embedUrl').value.trim();
  const m = raw.match(/github\.com\/([^/]+)\/([^/#?]+)/i);
  if (!m) { $('chatMsg').textContent = '地址格式不对，请粘贴 GitHub 项目地址。'; $('chatMsg').className = 'msg err'; return; }
  openEmbed(m[1], m[2].replace(/\.git$/, ''));
}

async function loadEmbedContent(owner, repo) {
  const box = $('embedPage');
  const [readme, repoInfo] = await Promise.all([
    window.api.getReadme(owner, repo),
    window.api.getRepo(owner, repo)
  ]);
  let text = readme.ok ? (readme.data || '') : '';
  let info = repoInfo.ok ? repoInfo.data : {};
  const header = '# ' + (info.full_name || owner + '/' + repo) + '\n\n' +
    (info.description || '') + '\n\n---\n\n';
  const full = header + text;
  state.embedContext = full;
  const cfg = state.config || await window.api.getConfig();
  let display = full;
  if (cfg.autoTranslate) {
    const r = await window.api.translateMarkdown(full);
    if (r.ok) display = r.data;
    else if (r.bridge) {
      box.className = 'trans-banner';
      box.innerHTML = '<span class="dot"></span>已提交给 WorkBuddy 翻译，先显示原文。';
    } else {
      box.innerHTML = transBanner('翻译失败，显示原文：' + r.error);
    }
  }
  box.className = 'markdown-body';
  box.innerHTML = renderMarkdown(display);
  bindExternalLinks(box);
  const pending = await window.api.bridgePending();
  if (pending > 0) {
    const r = { requestId: null };
    bridgeNotice(r, $('embedView'));
  }
}

async function doChat() {
  const q = $('chatInput').value.trim();
  if (!q) return;
  const msg = $('chatMsg');
  if (!state.embedContext) { msg.textContent = '请先打开一个项目页面。'; msg.className = 'msg err'; return; }
  const cfg = state.config || await window.api.getConfig();
  if (!cfg.apiKey) {
    msg.textContent = '页面问答需要翻译服务。也可以在设置里填一次密钥，或用右上角「复制内容给 WorkBuddy」切到对话里问我。';
    msg.className = 'msg err';
    return;
  }
  $('chatInput').value = '';
  const history = $('chatHistory');
  history.insertAdjacentHTML('beforeend', `<div class="chat-msg question"><div class="who">我</div><div class="text">${escapeHtml(q)}</div></div>`);
  history.insertAdjacentHTML('beforeend', '<div class="chat-msg answer"><div class="who">助手</div><div class="text">思考中...</div></div>');
  msg.textContent = '';
  const r = await window.api.askAboutPage(q, state.embedContext);
  const answers = history.querySelectorAll('.chat-msg.answer .text');
  const last = answers[answers.length - 1];
  if (r.ok) last.textContent = r.data;
  else { last.textContent = '回答失败：' + r.error; msg.textContent = '回答失败：' + r.error; msg.className = 'msg err'; }
}

async function loadTab() {
  const { owner, repo } = state.repo;
  if (state.tab === 'readme') return loadReadme(owner, repo);
  if (state.tab === 'files') return loadFiles(owner, repo);
  if (state.tab === 'issues') return loadIssues(owner, repo);
  if (state.tab === 'embed') return openEmbed(owner, repo);
}

async function loadReadme(owner, repo) {
  const box = $('tabContent');
  box.innerHTML = '<div class="trans-banner"><span class="dot"></span>正在读取并翻译项目介绍，长文档需要一点时间...</div>';
  const r = await window.api.getReadme(owner, repo);
  if (!r.ok) { box.innerHTML = '<div class="empty">' + escapeHtml(r.error) + '</div>'; return; }
  let text = r.data || '';
  // 去掉 README 顶部的图片徽章行（通常是纯装饰）
  text = text.replace(/^\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)\s*$/gm, '');

  const cfg = state.config || await window.api.getConfig();
  let display = text;
  if (cfg.autoTranslate && cfg.apiKey) {
    const t = await window.api.translateMarkdown(text);
    if (t.ok) display = t.data;
    else box.innerHTML = transBanner('翻译失败，显示原文：' + t.error);
  } else if (!cfg.apiKey) {
    box.innerHTML = transBanner('还没配置翻译服务，当前显示原文。点右上角「设置」填一次密钥即可翻译。');
  }
  box.innerHTML += '<article class="markdown-body">' + renderMarkdown(display) + '</article>';
  bindExternalLinks(box);
}

function bindExternalLinks(root) {
  root.querySelectorAll('a.ext-link').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      const href = a.getAttribute('href');
      if (href && /^https?:\/\//.test(href)) window.api.openExternal(href);
    });
  });
}

async function loadFiles(owner, repo) {
  const box = $('tabContent');
  box.innerHTML = '<div class="trans-banner"><span class="dot"></span>正在读取文件列表...</div>';
  const r = await window.api.getTree(owner, repo, state.branch);
  if (!r.ok) { box.innerHTML = '<div class="empty">' + escapeHtml(r.error) + '</div>'; return; }
  const tree = (r.data.tree || []).filter((x) => x.type === 'blob');
  state.tree = tree;
  let html = r.error ? transBanner(r.error) : '';
  html += '<div class="trans-banner"><span class="dot"></span>共 ' + tree.length + ' 个文件。点文件名查看内容，代码和命令会保持原文不翻译。</div>';
  html += '<div class="file-list">';
  tree.slice(0, 300).forEach((f) => {
    html += `<div class="file-row" data-path="${escapeHtml(f.path)}">
      <span class="file-icon">📄</span>
      <span class="file-name">${escapeHtml(f.path)}</span>
      <span class="file-note">${f.size != null ? (f.size / 1024).toFixed(1) + ' KB' : ''}</span>
    </div>`;
  });
  html += '</div>';
  if (tree.length > 300) html += '<p class="hint">文件太多，这里只显示前 300 个。</p>';
  box.innerHTML = html;
  box.querySelectorAll('.file-row').forEach((row) => {
    row.addEventListener('click', () => openFile(owner, repo, row.dataset.path));
  });
}

async function openFile(owner, repo, filePath) {
  const box = $('tabContent');
  loading(true, '正在读取文件...');
  const r = await window.api.getFile(owner, repo, filePath);
  loading(false);
  if (!r.ok) { box.innerHTML = '<div class="empty">' + escapeHtml(r.error) + '</div>'; return; }
  let text = r.data || '';
  const cfg = state.config || await window.api.getConfig();
  let display = text;
  if (cfg.autoTranslate && cfg.apiKey && /\.(md|txt|rst)$/i.test(filePath)) {
    box.innerHTML = transBanner('正在翻译文档内容...');
    const t = await window.api.translateMarkdown(text);
    if (t.ok) display = t.data;
  }
  const isMarkdown = /\.(md|markdown)$/i.test(filePath);
  box.innerHTML = `
    <div class="page-head">
      <button class="btn btn-ghost back-btn" id="backToFileList">← 返回文件列表</button>
      <h2 style="font-size:20px;word-break:break-all">${escapeHtml(filePath)}</h2>
    </div>` + (isMarkdown
      ? '<article class="markdown-body">' + renderMarkdown(display) + '</article>'
      : '<article class="markdown-body"><pre><code>' + escapeHtml(text) + '</code></pre></article>');
  bindExternalLinks(box);
  $('backToFileList').addEventListener('click', loadFiles);
}

async function loadIssues(owner, repo) {
  const box = $('tabContent');
  box.innerHTML = '<div class="trans-banner"><span class="dot"></span>正在读取问题讨论...</div>';
  const r = await window.api.getIssues(owner, repo, 'open', 1);
  if (!r.ok) { box.innerHTML = '<div class="empty">' + escapeHtml(r.error) + '</div>'; return; }
  const issues = (r.data || []).filter((x) => !x.pull_request);
  let html = r.error ? transBanner(r.error) : '';
  if (!issues.length) html += '<div class="empty">这个问题列表目前是空的。</div>';
  const titles = issues.map((it) => it.title || '');
  let tmap = {};
  if (titles.some((s) => /[a-zA-Z]{3}/.test(s))) {
    box.innerHTML += '<div class="trans-banner"><span class="dot"></span>正在翻译标题...</div>';
    const t = await window.api.translateBatch(titles);
    if (t.ok) tmap = t.data;
  }
  issues.forEach((it) => {
    const title = tmap[it.title] || it.title;
    html += `<div class="card issue-item" data-url="${escapeHtml(it.html_url)}">
      <div class="issue-title">${escapeHtml(title)} <span class="issue-tag">#${it.number} 开放中</span></div>
      <div class="card-meta"><span>👤 ${escapeHtml(it.user ? it.user.login : '')}</span><span>💬 ${it.comments} 条讨论</span><span>🕒 ${escapeHtml(it.updated_at.slice(0, 10))}</span></div>
    </div>`;
  });
  box.innerHTML = html;
  box.querySelectorAll('.issue-item').forEach((c) => {
    c.addEventListener('click', () => window.api.openExternal(c.dataset.url));
  });
}

// ---------- 本地部署确认 ----------
let deployPlan = null;
let deployRunning = false;
let deployedPath = '';

function closeDeployDialog() {
  if (deployRunning) return;
  hide('deployDialog');
  if (browseActive && $('settingsPanel').classList.contains('hidden')) window.api.embedVisible(true);
}

function resetDeployOverwrite() {
  hide('deployOverwrite');
  $('deployOverwritePath').textContent = '';
  $('deployOverwriteAck').checked = false;
  $('deployOverwriteAck').disabled = false;
}

function requireDeployOverwrite(targetPath) {
  $('deployOverwritePath').textContent = targetPath;
  $('deployOverwriteAck').checked = false;
  show('deployOverwrite');
  $('deployConfirm').textContent = '覆盖并重新部署';
  $('deployConfirm').disabled = true;
}

async function showDeployDialog(url) {
  if (browseActive) await window.api.embedVisible(false);
  deployPlan = null;
  deployedPath = '';
  resetDeployOverwrite();
  show('deployDialog');
  hide('deployOpenFolder');
  $('deployConfirm').classList.remove('hidden');
  $('deployConfirm').textContent = '确认并开始部署';
  $('deployCancel').textContent = '取消';
  $('deployConfirm').disabled = true;
  $('deployRepo').textContent = url;
  $('deployTarget').value = '';
  $('deployTarget').disabled = false;
  $('deploySteps').innerHTML = '';
  $('deployWarning').textContent = '';
  $('deployResult').textContent = '正在生成部署方案...';
  $('deployResult').className = 'deploy-result';
  const r = await window.api.deployPrepare(url);
  if (!r.ok) {
    $('deployResult').textContent = r.error + '。请先打开仓库首页，再点击部署。';
    $('deployResult').className = 'deploy-result error';
    return;
  }
  deployPlan = r.data;
  $('deployRepo').textContent = deployPlan.owner + ' / ' + deployPlan.repo;
  $('deployTarget').value = deployPlan.target;
  $('deploySteps').innerHTML = deployPlan.steps.map((step) => '<li>' + escapeHtml(step) + '</li>').join('');
  $('deployWarning').textContent = deployPlan.warning;
  $('deployResult').textContent = '请确认目录和步骤。只有点击“确认并开始部署”后才会执行。';
  $('deployConfirm').disabled = false;
}

$('deployTarget').addEventListener('input', () => {
  if (deployRunning || $('deployOverwrite').classList.contains('hidden')) return;
  resetDeployOverwrite();
  $('deployConfirm').textContent = '确认并开始部署';
  $('deployConfirm').disabled = !deployPlan;
  $('deployResult').textContent = '安装目录已更改，请重新检查后再部署。';
  $('deployResult').className = 'deploy-result';
});

$('deployOverwriteAck').addEventListener('change', () => {
  if (!deployRunning) $('deployConfirm').disabled = !$('deployOverwriteAck').checked;
});

$('deployConfirm').addEventListener('click', async () => {
  if (!deployPlan || deployRunning) return;
  const overwrite = !$('deployOverwrite').classList.contains('hidden');
  if (overwrite && !$('deployOverwriteAck').checked) return;
  const target = $('deployTarget').value.trim();
  deployRunning = true;
  $('deployConfirm').disabled = true;
  $('deployConfirm').textContent = overwrite ? '正在移走旧目录并重新部署...' : '正在检查目录并部署...';
  $('deployCancel').disabled = true;
  $('deployCancelTop').disabled = true;
  $('deployTarget').disabled = true;
  $('deployOverwriteAck').disabled = true;
  $('deployResult').textContent = overwrite
    ? '正在将旧目录移入 Windows 回收站，然后克隆项目并安装检测到的依赖。'
    : '正在检查安装目录。若目录不存在，将克隆项目并安装检测到的依赖。';
  $('deployResult').className = 'deploy-result';
  let r;
  try {
    r = await window.api.deployRun(deployPlan.url, target, overwrite);
  } catch (err) {
    r = { ok: false, error: err.message || String(err) };
  }
  deployRunning = false;
  $('deployCancel').disabled = false;
  $('deployCancelTop').disabled = false;
  $('deployTarget').disabled = false;
  $('deployOverwriteAck').disabled = false;
  $('deployCancel').textContent = '关闭';
  if (r.exists) {
    requireDeployOverwrite(r.path || target);
    $('deployResult').textContent = '检测到目录已存在，尚未移动或覆盖。请核对上方完整路径；勾选确认后，再点击“覆盖并重新部署”。';
    $('deployResult').className = 'deploy-result error';
    return;
  }
  if (r.ok) {
    deployedPath = r.data.path;
    const replacedNote = r.replaced ? '\n原目录已移入 Windows 回收站，可从回收站恢复。' : '';
    $('deployResult').textContent = r.data.message + replacedNote + '\n安装目录：' + r.data.path + '\n日志：' + r.data.logPath;
    $('deployResult').className = 'deploy-result success';
    resetDeployOverwrite();
    show('deployOpenFolder');
    $('deployConfirm').classList.add('hidden');
  } else {
    $('deployResult').textContent = r.error + (r.logPath ? '\n日志：' + r.logPath : '');
    $('deployResult').className = 'deploy-result error';
    $('deployConfirm').textContent = overwrite ? '覆盖并重新部署' : '确认并开始部署';
    $('deployConfirm').disabled = overwrite && !$('deployOverwriteAck').checked;
  }
});

$('deployOpenFolder').addEventListener('click', async () => {
  if (!deployedPath) return;
  const r = await window.api.deployShow(deployedPath);
  if (!r.ok || r.error) {
    $('deployResult').textContent += '\n打开目录失败：' + (r.error || '未知错误');
    $('deployResult').className = 'deploy-result error';
  }
});
$('deployCancel').addEventListener('click', closeDeployDialog);
$('deployCancelTop').addEventListener('click', closeDeployDialog);

// ---------- 启动 ----------
loadConfig();
