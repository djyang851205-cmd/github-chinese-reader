// 个性化推荐模块：记录兴趣、点击与曝光，行为数据独立于用户配置。
const fs = require('fs');
const path = require('path');
const store = require('./store');

const DATA_PATH = path.resolve(__dirname, '..', 'data', 'recommendations.json');
const MAX_IMPRESSIONS = 3;
const MAX_RECENT_CLICKS = 20;
const SEARCH_WEIGHT = 0.5;
const CLICK_WEIGHT = 1;
const EXPLICIT_INTEREST_WEIGHT = 3;

// 使用无原型对象，避免异常数据中的特殊键影响内部状态。
function emptyState() {
  return {
    version: 1,
    interests: Object.create(null),
    items: Object.create(null),
    recentClicks: []
  };
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asText(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function normalize(value) {
  return asText(value).normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

function interestKey(label) {
  return normalize(label);
}

function safeCount(value) {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function safeWeight(value) {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

// 文件损坏或字段不完整时逐字段回退，不让推荐功能影响主程序。
function loadState() {
  const clean = emptyState();
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_PATH, 'utf8'));
    if (!isObject(parsed)) return clean;

    if (isObject(parsed.interests)) {
      for (const [key, value] of Object.entries(parsed.interests)) {
        if (!isObject(value)) continue;
        const label = asText(value.label).trim();
        if (!label || !key) continue;
        clean.interests[key] = {
          label,
          query: asText(value.query).trim(),
          weight: safeWeight(value.weight)
        };
      }
    }

    if (isObject(parsed.items)) {
      for (const [key, value] of Object.entries(parsed.items)) {
        if (!isObject(value) || !key) continue;
        clean.items[key] = {
          impressions: safeCount(value.impressions),
          clicks: safeCount(value.clicks)
        };
      }
    }

    if (Array.isArray(parsed.recentClicks)) {
      clean.recentClicks = parsed.recentClicks.slice(0, MAX_RECENT_CLICKS)
        .filter(isObject)
        .map((entry) => ({
          text: asText(entry.text),
          clickedAt: Number.isFinite(entry.clickedAt) ? entry.clickedAt : 0
        }))
        .filter((entry) => entry.text.trim());
    }
    return clean;
  } catch (_) {
    return emptyState();
  }
}

let state = loadState();

// 先写同目录临时文件再重命名，避免中途失败留下半个 JSON 文件。
function saveState() {
  let tempPath = '';
  try {
    fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
    tempPath = `${DATA_PATH}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(state, null, 2), 'utf8');
    fs.renameSync(tempPath, DATA_PATH);
  } catch (_) {
    if (tempPath) {
      try { fs.unlinkSync(tempPath); } catch (_) { /* 写入失败时保留内存状态 */ }
    }
  }
}

function readConfigInterests() {
  try {
    const config = store.readConfig();
    if (!Array.isArray(config.interests)) return [];
    return config.interests.map((interest) => {
      if (typeof interest === 'string') {
        const label = interest.trim();
        return { label, query: label, weight: 1 };
      }
      if (!isObject(interest)) return null;
      const label = asText(interest.label).trim();
      if (!label) return null;
      return { label, query: asText(interest.query).trim(), weight: 1 };
    }).filter(Boolean);
  } catch (_) {
    return [];
  }
}

// 配置提供基础权重，历史行为在相同标签上累加权重。
function getInterests() {
  const combined = new Map();
  for (const interest of readConfigInterests()) {
    const key = interestKey(interest.label);
    if (!key) continue;
    const existing = combined.get(key);
    if (existing) {
      existing.weight += interest.weight;
      if (!existing.query && interest.query) existing.query = interest.query;
    } else {
      combined.set(key, { ...interest });
    }
  }

  for (const [key, saved] of Object.entries(state.interests)) {
    const existing = combined.get(key);
    if (existing) {
      existing.weight += saved.weight;
      if (!existing.query && saved.query) existing.query = saved.query;
    } else {
      combined.set(key, { label: saved.label, query: saved.query, weight: saved.weight });
    }
  }
  return [...combined.values()];
}

function addInterestWeight(interest, amount) {
  const key = interestKey(interest.label);
  if (!key) return;
  const existing = state.interests[key];
  if (existing) {
    existing.weight = safeWeight(existing.weight) + amount;
    if (!existing.query && interest.query) existing.query = interest.query;
  } else {
    state.interests[key] = {
      label: interest.label,
      query: interest.query || interest.label,
      weight: amount
    };
  }
}

function isAsciiWordChar(char) {
  return !!char && /[a-z0-9_]/.test(char);
}

// 英文按词边界匹配，避免 AI 误中 said；中文等文本按子串匹配。
function containsTerm(text, term) {
  const haystack = normalize(text);
  const needle = normalize(term);
  if (!haystack || !needle) return false;

  let start = haystack.indexOf(needle);
  while (start !== -1) {
    const end = start + needle.length;
    const leftOk = !isAsciiWordChar(needle[0]) || !isAsciiWordChar(haystack[start - 1]);
    const rightOk = !isAsciiWordChar(needle[needle.length - 1]) || !isAsciiWordChar(haystack[end]);
    if (leftOk && rightOk) return true;
    start = haystack.indexOf(needle, start + 1);
  }
  return false;
}

function matchesInterest(text, interest) {
  return containsTerm(text, interest.label) || containsTerm(text, interest.query);
}

function matchedInterests(text, interests) {
  return interests.filter((interest) => matchesInterest(text, interest));
}

function itemKey(kind, id) {
  return `${kind}:${id}`;
}

function describeItem(kind, item) {
  const source = isObject(item) ? item : {};
  if (kind === 'trending') {
    return {
      id: asText(source.full_name).trim(),
      text: [source.full_name, source.description, source.language].map(asText).filter(Boolean).join(' ')
    };
  }
  if (kind === 'issues') {
    return {
      id: asText(source.url).trim(),
      text: [source.title, source.repo].map(asText).filter(Boolean).join(' ')
    };
  }
  return { id: '', text: '' };
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'for', 'in', 'of', 'on', 'the', 'to', 'with',
  'github', 'com', 'http', 'https', 'repo', 'repository'
]);

// 英文提取单词，中文提取单字，用于最近点击内容的轻量相似度计算。
function tokenize(text) {
  const tokens = normalize(text).match(/[a-z0-9]+|[\u3400-\u9fff]/g) || [];
  return new Set(tokens.filter((token) => {
    if (/^[\u3400-\u9fff]$/.test(token)) return true;
    return token.length > 1 && !STOP_WORDS.has(token);
  }));
}

function similarity(left, right) {
  const a = tokenize(left);
  const b = tokenize(right);
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const token of a) if (b.has(token)) common += 1;
  if (!common) return 0;
  return common / Math.min(a.size, b.size);
}

function recentClickSimilarity(text) {
  let highest = 0;
  for (const click of state.recentClicks) {
    highest = Math.max(highest, similarity(text, click.text));
  }
  return highest;
}

function makeReason(matches, clicked, similar) {
  const reasons = [];
  if (matches.length) {
    const strongest = [...matches].sort((a, b) => b.weight - a.weight)[0];
    reasons.push(`符合你对 ${strongest.label} 的兴趣`);
  }
  if (clicked || similar) reasons.push('你点过类似内容');
  return reasons.join('；');
}

// 对趋势仓库或 Issue 排序；只复制返回对象，不修改输入对象和数组。
function rank(kind, items) {
  if (!Array.isArray(items)) return [];
  if (kind !== 'trending' && kind !== 'issues') {
    return items.map((item) => ({ ...(isObject(item) ? item : {}), recommendReason: '' }));
  }

  const interests = getInterests();
  const candidates = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = isObject(items[index]) ? items[index] : {};
    const descriptor = describeItem(kind, item);
    const key = descriptor.id ? itemKey(kind, descriptor.id) : '';
    const stats = key ? state.items[key] : null;

    // 第三次曝光仍可展示；达到三次且从未点击后，从下一次开始过滤。
    if (stats && stats.impressions >= MAX_IMPRESSIONS && stats.clicks === 0) continue;

    const matches = matchedInterests(descriptor.text, interests);
    const interestScore = matches.reduce((sum, interest) => sum + interest.weight, 0);
    const clickCount = stats ? stats.clicks : 0;
    const clickSimilarity = recentClickSimilarity(descriptor.text);
    const clicked = clickCount > 0;
    const similar = clickSimilarity >= 0.2;

    candidates.push({
      item,
      key,
      index,
      score: 1 / (index + 1) + clickCount * 6 + clickSimilarity * 4 + interestScore,
      recommendReason: makeReason(matches, clicked, similar)
    });
  }

  // 同分时按原顺序排列，保证没有行为数据时结果稳定。
  candidates.sort((a, b) => b.score - a.score || a.index - b.index);
  const result = candidates.map((candidate) => ({
    ...candidate.item,
    recommendReason: candidate.recommendReason
  }));

  // 只有最终实际返回的项目才增加曝光，每次 rank 最多增加一次。
  let changed = false;
  for (const candidate of candidates) {
    if (!candidate.key) continue;
    const stats = state.items[candidate.key] || { impressions: 0, clicks: 0 };
    stats.impressions += 1;
    state.items[candidate.key] = stats;
    changed = true;
  }
  if (changed) saveState();
  return result;
}

// 搜索只强化查询中已经出现过的兴趣，不把每次搜索都变成新兴趣。
function recordSearch(query) {
  const text = asText(query).trim();
  if (!text) return;
  const matches = matchedInterests(text, getInterests());
  if (!matches.length) return;
  for (const interest of matches) addInterestWeight(interest, SEARCH_WEIGHT);
  saveState();
}

// 用户显式选择兴趣时给予最高单次权重；新标签也会纳入后续匹配。
function recordInterest(label) {
  const value = asText(label).trim();
  if (!value) return;
  const key = interestKey(value);
  const existing = getInterests().find((interest) => interestKey(interest.label) === key);
  addInterestWeight(existing || { label: value, query: value }, EXPLICIT_INTEREST_WEIGHT);
  saveState();
}

// 同时兼容 { kind, id, text }、{ kind, item } 以及原始仓库/Issue 对象。
function describeClick(info) {
  if (!isObject(info)) return { kind: '', id: '', text: '' };
  const item = isObject(info.item) ? info.item : info;
  let kind = info.kind === 'trending' || info.kind === 'issues' ? info.kind : '';
  if (!kind) {
    if (asText(item.full_name).trim()) kind = 'trending';
    else if (asText(item.url).trim()) kind = 'issues';
  }
  const descriptor = describeItem(kind, item);
  const id = asText(info.id).trim() || descriptor.id;
  const text = asText(info.text).trim() || descriptor.text || id;
  return { kind, id, text };
}

function recordClick(info) {
  const click = describeClick(info);
  if (!click.text) return;

  if (click.kind && click.id) {
    const key = itemKey(click.kind, click.id);
    const stats = state.items[key] || { impressions: 0, clicks: 0 };
    stats.clicks += 1;
    state.items[key] = stats;
  }

  const matches = matchedInterests(click.text, getInterests());
  for (const interest of matches) addInterestWeight(interest, CLICK_WEIGHT);

  state.recentClicks.unshift({ text: click.text, clickedAt: Date.now() });
  state.recentClicks = state.recentClicks.slice(0, MAX_RECENT_CLICKS);
  saveState();
}

// 仅清空推荐行为；store.js 中的用户配置保持不变。
function reset() {
  state = emptyState();
  saveState();
}

module.exports = { rank, recordSearch, recordInterest, recordClick, reset };
