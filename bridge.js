// 桥接模块：把 AI 任务交给 WorkBuddy 会话处理，用户无需自购密钥
// 请求写在 data/bridge/requests，结果写在 data/bridge/results
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

function writeRequest(type, payload) {
  const id = Date.now() + '-' + crypto.randomBytes(4).toString('hex');
  const req = { id, type, payload, createdAt: Date.now(), status: 'pending' };
  fs.writeFileSync(path.join(store.BRIDGE_IN, id + '.json'), JSON.stringify(req, null, 2), 'utf8');
  return id;
}

function readResult(id) {
  try {
    const p = path.join(store.BRIDGE_OUT, id + '.json');
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    return null;
  }
}

function pendingCount() {
  try {
    return fs.readdirSync(store.BRIDGE_IN).filter((f) => f.endsWith('.json')).length;
  } catch (e) {
    return 0;
  }
}

// 等待结果，最多等 timeoutMs
function waitResult(id, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const r = readResult(id);
      if (r) {
        clearInterval(timer);
        if (r.error) reject(new Error(r.error));
        else resolve(r.result);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error('等待 WorkBuddy 处理超时。请在 WorkBuddy 对话里说「处理阅读器的待办」，然后重试。'));
      }
    }, 500);
  });
}

// 从结果目录清理已处理文件
function clearResults() {
  try {
    fs.readdirSync(store.BRIDGE_OUT).filter((f) => f.endsWith('.json'))
      .forEach((f) => fs.unlinkSync(path.join(store.BRIDGE_OUT, f)));
  } catch (e) {}
}

module.exports = { writeRequest, readResult, pendingCount, waitResult, clearResults };
