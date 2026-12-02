// 配置与缓存存储模块：所有数据落在 E:\Software\GitHubReader\data
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.resolve(__dirname, '..', 'data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const BRIDGE_DIR = path.join(DATA_DIR, 'bridge');
const BRIDGE_IN = path.join(BRIDGE_DIR, 'requests');
const BRIDGE_OUT = path.join(BRIDGE_DIR, 'results');

fs.mkdirSync(CACHE_DIR, { recursive: true });
fs.mkdirSync(BRIDGE_IN, { recursive: true });
fs.mkdirSync(BRIDGE_OUT, { recursive: true });

const DEFAULT_CONFIG = {
  // OpenAI 兼容翻译接口预设
  provider: 'deepseek',
  baseURL: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  // GitHub 可选 token（提升限流到 5000 次/小时）
  githubToken: '',
  // 翻译开关
  autoTranslate: true,
  // 单次翻译最大字符数
  chunkSize: 3000,
  // 兴趣标签：每个标签带一个用于搜索的关键词
  interests: [
    { label: 'AI', query: 'artificial intelligence' },
    { label: '游戏', query: 'game' },
    { label: 'PC应用', query: 'desktop application' },
    { label: '游戏开发', query: 'game engine' },
    { label: '视频', query: 'video' },
    { label: '大模型', query: 'large language model' }
  ]
};

function readConfig() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) return { ...DEFAULT_CONFIG };
    const raw = fs.readFileSync(CONFIG_PATH, 'utf8');
    return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
  } catch (e) {
    return { ...DEFAULT_CONFIG };
  }
}

function writeConfig(cfg) {
  const merged = { ...readConfig(), ...cfg };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');
  return merged;
}

function cachePath(key) {
  const hash = crypto.createHash('sha256').update(key).digest('hex');
  return path.join(CACHE_DIR, hash + '.json');
}

// 读取缓存条目：{ etag, fetchedAt, data }
function readCache(key) {
  try {
    const p = cachePath(key);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return null;
  }
}

function writeCache(key, entry) {
  try {
    fs.writeFileSync(cachePath(key), JSON.stringify(entry), 'utf8');
  } catch (e) {
    /* 缓存写入失败不影响主流程 */
  }
}

// 翻译结果单独缓存，避免重复消耗 token
function translationCacheKey(text, targetLang) {
  return 'trans:' + crypto.createHash('sha256').update(targetLang + '|' + text).digest('hex');
}

module.exports = {
  DATA_DIR, CACHE_DIR, CONFIG_PATH, BRIDGE_DIR, BRIDGE_IN, BRIDGE_OUT,
  readConfig, writeConfig, readCache, writeCache, translationCacheKey,
  DEFAULT_CONFIG
};
