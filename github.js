// GitHub 数据抓取模块：REST API + ETag 条件请求 + 本地缓存 + 限流统计
const https = require('https');
const { execFile } = require('child_process');
const store = require('./store');

const API_BASE = 'https://api.github.com';
const USER_AGENT = 'GitHubReaderCN/1.0';

let rateLimit = { limit: 60, remaining: 60, reset: 0 };

function getRateLimit() {
  return { ...rateLimit };
}

// 底层请求：返回 { status, headers, body }
function request(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const cfg = store.readConfig();
    const headers = {
      'User-Agent': USER_AGENT,
      'Accept': opts.accept || 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    if (cfg.githubToken) headers['Authorization'] = 'Bearer ' + cfg.githubToken;
    if (opts.etag) headers['If-None-Match'] = opts.etag;

    const req = https.get(url, { headers, timeout: 15000 }, (res) => {
      let chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        const lim = res.headers['x-ratelimit-limit'];
        const rem = res.headers['x-ratelimit-remaining'];
        const reset = res.headers['x-ratelimit-reset'];
        if (lim) rateLimit.limit = parseInt(lim, 10);
        if (rem) rateLimit.remaining = parseInt(rem, 10);
        if (reset) rateLimit.reset = parseInt(reset, 10);
        resolve({ status: res.statusCode, headers: res.headers, body });
      });
    });
    req.on('timeout', () => req.destroy(new Error('请求超时，请检查网络')));
    req.on('error', reject);
  });
}

// 带缓存的 GET：命中 304 直接用本地数据
async function cachedGet(key, url, accept) {
  const entry = store.readCache(key);
  let res;
  try {
    res = await request(url, { etag: entry && entry.etag, accept });
  } catch (e) {
    if (entry) return { data: entry.data, fromCache: true, error: e.message };
    throw e;
  }

  if (res.status === 304 && entry) {
    entry.fetchedAt = Date.now();
    store.writeCache(key, entry);
    return { data: entry.data, fromCache: true };
  }

  if (res.status === 403 || res.status === 429) {
    const msg = rateLimit.remaining === 0
      ? 'GitHub 接口请求次数已用完（每小时 ' + rateLimit.limit + ' 次），请稍后再试，或在设置中填入个人令牌提升到 5000 次/小时。'
      : 'GitHub 接口暂时拒绝访问，请稍后再试。';
    if (entry) return { data: entry.data, fromCache: true, error: msg };
    throw new Error(msg);
  }

  if (res.status < 200 || res.status >= 300) {
    let msg = 'GitHub 请求失败（HTTP ' + res.status + '）';
    try {
      const j = JSON.parse(res.body);
      if (j.message) msg += '：' + j.message;
    } catch (_) {}
    if (entry) return { data: entry.data, fromCache: true, error: msg };
    throw new Error(msg);
  }

  let data;
  if (accept === 'application/vnd.github.raw') {
    data = res.body;
  } else {
    try { data = JSON.parse(res.body); } catch (_) { data = res.body; }
  }
  store.writeCache(key, { etag: res.headers.etag, fetchedAt: Date.now(), data });
  return { data, fromCache: false };
}

// 网页搜索只负责提取数据，结果仍在阅读器本地渲染，不跳转到真实网页。
function fetchSearchPage(query, page) {
  return new Promise((resolve, reject) => {
    const url = 'https://github.com/search?q=' + encodeURIComponent(query) + '&type=repositories&p=' + page;
    // curl 继承系统代理环境；固定参数执行，不经过 shell。
    execFile('curl', [
      '-sS', '-L', '--max-time', '20', '-A', USER_AGENT,
      '-H', 'Accept-Language: zh-CN,zh;q=0.9,en;q=0.8', url
    ], { timeout: 25000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error('GitHub 网页搜索失败：' + String(stderr || error.message).slice(0, 200)));
        return;
      }
      resolve(stdout);
    });
  });
}

function stripSearchHighlight(value) {
  return String(value || '').replace(/<[^>]+>/g, '').trim();
}

function parseSearchPage(html) {
  const match = html.match(/<script type="application\/json" data-target="react-app.embeddedData">([\s\S]*?)<\/script>/);
  if (!match) throw new Error('没有识别到网页搜索结果');
  const embedded = JSON.parse(match[1]);
  const results = embedded.payload && embedded.payload.blackbirdSearchRoute && embedded.payload.blackbirdSearchRoute.results;
  if (!Array.isArray(results)) throw new Error('网页搜索结果格式发生变化');
  const items = results.map((entry) => {
    const repository = entry.repo && entry.repo.repository ? entry.repo.repository : {};
    const fullName = repository.owner_login && repository.name
      ? repository.owner_login + '/' + repository.name
      : stripSearchHighlight(entry.hl_name);
    const parts = fullName.split('/');
    return {
      name: repository.name || parts[1] || fullName,
      full_name: fullName,
      owner: { login: repository.owner_login || parts[0] },
      description: stripSearchHighlight(entry.hl_trunc_description),
      stargazers_count: entry.followers || 0,
      forks_count: null,
      language: entry.language || '',
      updated_at: repository.updated_at || '',
      html_url: 'https://github.com/' + fullName,
      topics: entry.topics || []
    };
  }).filter((item) => item.owner.login && item.name);
  return items;
}

async function searchReposWeb(query, page = 1) {
  const key = 'websearch:' + query + ':' + page;
  const cached = store.readCache(key);
  if (cached && Date.now() - cached.fetchedAt < 5 * 60 * 1000) {
    return { data: cached.data, fromCache: true };
  }
  const html = await fetchSearchPage(query, page);
  const items = parseSearchPage(html);
  const data = { items };
  store.writeCache(key, { fetchedAt: Date.now(), data });
  return { data, fromCache: false, error: '公共接口暂不可用，已在本地显示网页搜索结果' };
}

// 搜索仓库：优先公共接口；接口失败或额度用完时提取网页数据，但仍显示本地卡片。
async function searchRepos(query, page = 1) {
  const q = encodeURIComponent(query);
  const key = 'search:' + q + ':' + page;
  const url = API_BASE + '/search/repositories?q=' + q + '&sort=stars&order=desc&per_page=20&page=' + page;
  try {
    const result = await cachedGet(key, url);
    if (result.error && /次数|拒绝|HTTP 403|HTTP 429/.test(result.error)) {
      try { return await searchReposWeb(query, page); } catch (_) { return result; }
    }
    return result;
  } catch (_) {
    return searchReposWeb(query, page);
  }
}

// 仓库详情
async function getRepo(owner, repo) {
  return cachedGet('repo:' + owner + '/' + repo, API_BASE + '/repos/' + owner + '/' + repo);
}

// README（原始文本）
async function getReadme(owner, repo) {
  return cachedGet('readme:' + owner + '/' + repo,
    API_BASE + '/repos/' + owner + '/' + repo + '/readme',
    'application/vnd.github.raw');
}

// 文件树（递归）
async function getTree(owner, repo, branch) {
  return cachedGet('tree:' + owner + '/' + repo + ':' + branch,
    API_BASE + '/repos/' + owner + '/' + repo + '/git/trees/' + encodeURIComponent(branch) + '?recursive=1');
}

// 文件内容（文本）
async function getFile(owner, repo, path) {
  const k = 'file:' + owner + '/' + repo + ':' + path;
  const url = API_BASE + '/repos/' + owner + '/' + repo + '/contents/' +
    path.split('/').map(encodeURIComponent).join('/');
  const r = await cachedGet(k, url, 'application/vnd.github.raw');
  return r;
}

// Issue 列表
async function getIssues(owner, repo, state = 'open', page = 1) {
  return cachedGet('issues:' + owner + '/' + repo + ':' + state + ':' + page,
    API_BASE + '/repos/' + owner + '/' + repo + '/issues?state=' + state + '&per_page=20&page=' + page +
    '&sort=updated&direction=desc');
}

// 单个周期的 trending 抓取
function fetchTrendingPeriod(period) {
  return new Promise((resolve, reject) => {
    https.get('https://github.com/trending?since=' + period, {
      headers: { 'User-Agent': USER_AGENT, 'Accept-Language': 'en-US,en;q=0.9' },
      timeout: 6000
    }, (res) => {
      let buf = [];
      res.on('data', (c) => buf.push(c));
      res.on('end', () => {
        const html = Buffer.concat(buf).toString('utf8');
        const items = [];
        const articleRe = /<article\b[^>]*class="[^"]*Box-row[^"]*"[\s\S]*?<\/article>/g;
        let m;
        while ((m = articleRe.exec(html)) !== null) {
          const block = m[0];
          const nameMatch = block.match(/<h2[^>]*>[\s\S]*?<a[^>]*href="\/([^"/]+\/[^"#?]+)"/);
          if (!nameMatch) continue;
          const full = nameMatch[1].trim();
          const descMatch = block.match(/<p[^>]*class="[^"]*col-9[^"]*"[^>]*>([\s\S]*?)<\/p>/);
          let desc = '';
          if (descMatch) desc = descMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
          const starMatch = block.match(/([\d,]+)\s*stars\s*(?:today|this week|this month)/i);
          const totalMatch = block.match(/href="\/[^"/]+\/[^"/]+\/stargazers"[^>]*>([\s\S]*?)<\/a>/);
          let total = 0;
          if (totalMatch) {
            const t = totalMatch[1].replace(/<[^>]+>/g, '').replace(/,/g, '').trim();
            total = parseInt(t, 10) || 0;
          }
          items.push({
            full_name: full,
            description: desc,
            stars_today: starMatch ? parseInt(starMatch[1].replace(/,/g, ''), 10) : 0,
            stargazers_count: total,
            url: 'https://github.com/' + full,
            period
          });
        }
        resolve(items);
      });
    }).on('timeout', function () { this.destroy(new Error('trending ' + period + ' 请求超时')); })
      .on('error', reject);
  });
}

// 上升最快的项目：trending 与 API 兜底并行，谁先返回用谁
async function getTrending(since = 'daily') {
  const key = 'trending:all';
  const cached = store.readCache(key);
  if (cached && cached.data && Date.now() - cached.fetchedAt < 6 * 3600 * 1000) {
    return { data: cached.data, fromCache: true };
  }

  // API 兜底：新仓高星 + 近期活跃高星
  const sinceDate = new Date(Date.now() - 14 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const apiFetch = async () => {
    const [a, b] = await Promise.all([
      cachedGet(key + ':new', API_BASE + '/search/repositories?q=created:>' + sinceDate + ' stars:>200&sort=stars&order=desc&per_page=50'),
      cachedGet(key + ':hot', API_BASE + '/search/repositories?q=stars:>1000+pushed:>' + sinceDate + '&sort=stars&order=desc&per_page=50')
    ]);
    const seen = new Set();
    const items = [];
    for (const r of [a, b]) {
      if (!r || !r.data) continue;
      const list = r.data.items || r.data || [];
      for (const it of list) {
        if (seen.has(it.full_name)) continue;
        seen.add(it.full_name);
        items.push({
          full_name: it.full_name,
          description: it.description || '',
          stars_today: 0,
          stargazers_count: it.stargazers_count || 0,
          url: it.html_url,
          fallback: true
        });
        if (items.length >= 50) break;
      }
      if (items.length >= 50) break;
    }
    return items;
  };

  // trending 页面抓取（可选数据源）
  const trendingFetch = async () => {
    const periods = ['daily', 'weekly', 'monthly'];
    const results = await Promise.allSettled(periods.map(fetchTrendingPeriod));
    const merged = [];
    for (const r of results) {
      if (r.status === 'fulfilled') merged.push(...r.value);
    }
    if (!merged.length) return null;
    const seen = new Set();
    const unique = [];
    for (const it of merged) {
      if (seen.has(it.full_name)) continue;
      seen.add(it.full_name);
      unique.push(it);
      if (unique.length >= 50) break;
    }
    return unique;
  };

  // 并行：优先取 trending（更贴合"上升最快"），失败则用 API
  let result = null;
  let usedFallback = false;
  try {
    result = await Promise.race([
      trendingFetch().then((r) => { if (r && r.length >= 10) return r; return null; }),
      apiFetch().then((r) => { usedFallback = true; return r; })
    ]);
  } catch (e) {
    /* 继续兜底 */
  }
  if (!result || !result.length) {
    result = await apiFetch();
    usedFallback = true;
  }
  store.writeCache(key, { fetchedAt: Date.now(), data: result });
  return {
    data: result,
    fromCache: false,
    error: usedFallback ? '已用「近期高星项目」排行（趋势页暂不可用）' : undefined
  };
}

// 讨论最热的 Issue：按评论数排序
async function getHotIssues(periodDays = 30) {
  const key = 'hotissues:' + periodDays;
  const cached = store.readCache(key);
  if (cached && cached.data && Date.now() - cached.fetchedAt < 3600 * 1000) {
    return { data: cached.data, fromCache: true };
  }
  const since = new Date(Date.now() - periodDays * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const r = await cachedGet(key,
    API_BASE + '/search/issues?q=is:issue+comments:>100+created:>' + since +
    '&sort=comments&order=desc&per_page=50');
  const items = (r.data.items || []).map((it) => ({
    title: it.title,
    repo: it.repository_url ? it.repository_url.replace(API_BASE + '/repos/', '') : '',
    number: it.number,
    comments: it.comments,
    url: it.html_url,
    updated_at: it.updated_at
  }));
  return { data: items, fromCache: r.fromCache, error: r.error };
}

module.exports = {
  searchRepos, searchReposWeb, parseSearchPage, getRepo, getReadme, getTree, getFile, getIssues,
  getTrending, getHotIssues, getRateLimit
};
