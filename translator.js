// 翻译框架：OpenAI 兼容接口，代码块/命令/标识符保护，结果缓存，批量翻译
const https = require('https');
const http = require('http');
const store = require('./store');

const SYSTEM_PROMPT = `你是一位专业的中英文技术文档翻译家。把用户提供的英文内容翻译成中文，规则严格遵守：
1. 只输出译文，不要解释、不要加前言后缀。
2. 保留原文的 Markdown 结构（标题层级、列表符号、链接语法、表格）。
3. 代码块（\`\`\` 包裹）和行内代码（\` 包裹）里的内容原样保留，绝不翻译。
4. 命令行、变量名、函数名、文件路径、包名、命令参数原样保留。
5. 专有名词（项目名、公司名、技术名如 React、Docker、API）保留英文，可在首次出现时用「中文（English）」形式。
6. 译文要通顺自然，符合中文技术文档习惯。
7. 不要逐字硬翻，不要补充原文没有的功能、背景或评价；宣传语用简洁日常中文表达。`;

// 把文本按 Markdown 代码块切分，代码块不送翻译
function splitByCodeBlocks(text) {
  const parts = [];
  const re = /```[\s\S]*?```/g;
  let last = 0, m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) parts.push({ type: 'text', value: text.slice(last, m.index) });
    parts.push({ type: 'code', value: m[0] });
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push({ type: 'text', value: text.slice(last) });
  return parts;
}

// 按长度切分文本段，保护行内代码不被切断
function chunkText(text, maxLen) {
  if (text.length <= maxLen) return [text];
  const lines = text.split('\n');
  const chunks = [];
  let cur = '';
  for (const line of lines) {
    if ((cur + '\n' + line).length > maxLen && cur) {
      chunks.push(cur);
      cur = line;
    } else {
      cur = cur ? cur + '\n' + line : line;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

function callLLM(messages, cfg) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(cfg.baseURL.replace(/\/+$/, '') + '/chat/completions'); }
    catch (e) { return reject(new Error('接口地址格式不正确：' + cfg.baseURL)); }

    const lib = url.protocol === 'http:' ? http : https;
    const payload = JSON.stringify({
      model: cfg.model,
      messages,
      temperature: 0.2,
      stream: false
    });
    const req = lib.request({
      hostname: url.hostname,
      port: url.port || (url.protocol === 'https:' ? 443 : 80),
      path: url.pathname + url.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + cfg.apiKey,
        'Content-Length': Buffer.byteLength(payload)
      },
      timeout: 120000
    }, (res) => {
      let chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode < 200 || res.statusCode >= 300) {
          let msg = '翻译接口返回 HTTP ' + res.statusCode;
          try {
            const j = JSON.parse(body);
            if (j.error && j.error.message) msg += '：' + j.error.message;
          } catch (_) { msg += '：' + body.slice(0, 200); }
          return reject(new Error(msg));
        }
        try {
          const j = JSON.parse(body);
          const content = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
          if (!content) return reject(new Error('翻译接口没有返回内容'));
          resolve(content);
        } catch (e) {
          reject(new Error('翻译接口返回格式无法解析'));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('翻译请求超时，请稍后重试')));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

// 翻译单段文本（带缓存）
async function translateText(text) {
  if (!text || !text.trim()) return text;
  const cfg = store.readConfig();
  const key = store.translationCacheKey(text, 'zh-CN-v2');
  const cached = store.readCache(key);
  if (cached && cached.data) return cached.data;

  const result = await callLLM([
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: text }
  ], cfg);

  store.writeCache(key, { fetchedAt: Date.now(), data: result });
  return result;
}

// 翻译整篇 Markdown：代码块剔除，正文分段翻译后拼回
async function translateMarkdown(text, onProgress) {
  const segments = splitByCodeBlocks(text);
  const out = [];
  const textSegments = segments.filter((s) => s.type === 'text' && s.value.trim());
  const total = textSegments.length;
  let done = 0;

  for (const seg of segments) {
    if (seg.type === 'code') {
      out.push(seg.value);
      continue;
    }
    if (!seg.value.trim()) {
      out.push(seg.value);
      continue;
    }
    const cfg = store.readConfig();
    const pieces = chunkText(seg.value, cfg.chunkSize);
    let translated = '';
    for (const piece of pieces) {
      translated += (translated ? '\n\n' : '') + await translateText(piece);
    }
    // 模型常会吞掉段首段尾换行，补回以保证 Markdown 结构
    const leading = /^\n/.test(seg.value) ? '\n' : '';
    const trailing = /\n$/.test(seg.value) ? '\n' : '';
    out.push(leading + translated.trim() + trailing);
    done++;
    if (onProgress) onProgress(done, total);
  }
  // 代码块前后强制空行，避免与正文挤在一起
  return out.map((part, i) => {
    if (part.startsWith('```') && i > 0 && !out[i - 1].endsWith('\n\n')) return '\n' + part;
    return part;
  }).join('');
}

// 翻译短文本数组（ Issue 标题、仓库描述等），一次请求批量翻译
async function translateBatch(items) {
  const cfg = store.readConfig();
  const unique = [...new Set(items.filter((x) => x && x.trim()))];
  const resultMap = {};

  const need = [];
  for (const it of unique) {
    const key = store.translationCacheKey(it, 'zh-CN-plain-v2');
    const cached = store.readCache(key);
    if (cached && cached.data) resultMap[it] = cached.data;
    else need.push(it);
  }
  if (!need.length) return resultMap;

  // 每 20 条一批，用编号行发送，要求按编号返回
  const batchSize = 20;
  for (let i = 0; i < need.length; i += batchSize) {
    const batch = need.slice(i, i + batchSize);
    const numbered = batch.map((s, idx) => (idx + 1) + '. ' + s).join('\n');
    const prompt = '把下面的条目逐条翻译成中文。保持编号，每行一条，只输出译文，不要解释。要用日常口语“说人话”：简短、直白，一看就知道它是做什么的；项目介绍优先说成“这是一个用来……的工具/项目”。不要逐字硬翻，不要添加原文没有的信息。\n\n' + numbered;
    const out = await callLLM([
      { role: 'system', content: '你是中文技术内容编辑。输出简洁自然的日常中文，保留必要的技术名、项目名和代码，不写官话，不啰嗦。' },
      { role: 'user', content: prompt }
    ], cfg);
    const lines = out.split('\n').map((l) => l.trim()).filter(Boolean);
    batch.forEach((orig, idx) => {
      const line = lines[idx] || '';
      const cleaned = line.replace(/^\d+[\.、)]\s*/, '').trim() || orig;
      resultMap[orig] = cleaned;
      store.writeCache(store.translationCacheKey(orig, 'zh-CN-plain-v2'), { fetchedAt: Date.now(), data: cleaned });
    });
  }
  return resultMap;
}

// 中文输入转自然英文：用于 GitHub 搜索、评论和发布表单，逐字段处理以保留多行内容
async function translateToEnglishBatch(items) {
  const cfg = store.readConfig();
  if (!cfg.apiKey) throw new Error('本地模型服务尚未配置');
  const resultMap = {};
  for (const original of [...new Set((items || []).filter((x) => x && x.trim()))]) {
    const key = store.translationCacheKey(original, 'en-US-natural-v1');
    const cached = store.readCache(key);
    if (cached && cached.data) {
      resultMap[original] = cached.data;
      continue;
    }
    const out = await callLLM([
      {
        role: 'system',
        content: '你是 GitHub 英文表达助手。把用户的中文转成自然、简洁、地道的美式英语。搜索词输出常用英文关键词；评论和说明输出清楚礼貌的英文；仓库名输出简短的小写英文 kebab-case。保留代码、命令、路径和技术名，不解释，不加引号。'
      },
      { role: 'user', content: original }
    ], cfg);
    const english = out.trim().replace(/^['"]+|['"]+$/g, '');
    resultMap[original] = english;
    store.writeCache(key, { fetchedAt: Date.now(), data: english });
  }
  return resultMap;
}

// 基于页面上下文的问答
async function askAboutPage(question, context) {
  const cfg = store.readConfig();
  const clippedContext = context && context.length > 12000 ? context.slice(0, 12000) : (context || '');
  const out = await callLLM([
    {
      role: 'system',
      content: '你是 GitHub 中文学习助手。用户看不懂英文，请你根据提供的页面内容，用清楚的中文回答问题。回答要具体、分点、易懂。代码和命令保持原文。如果页面内容里没有答案，就明确说没有，不要编造。'
    },
    { role: 'user', content: '【页面内容】\n' + clippedContext + '\n\n【我的问题】\n' + question }
  ], cfg);
  return out.trim();
}

// 测试接口连通性
async function testConnection() {
  const cfg = store.readConfig();
  const out = await callLLM([
    { role: 'user', content: '只回复两个字：正常' }
  ], cfg);
  return out.trim();
}

module.exports = { translateText, translateMarkdown, translateBatch, translateToEnglishBatch, askAboutPage, testConnection };
