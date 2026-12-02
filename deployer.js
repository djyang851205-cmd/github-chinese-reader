// GitHub 项目部署模块：只执行固定的克隆和依赖安装命令，不启动项目服务。
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const DEPLOY_ROOT = 'E:\\Software';
const LOG_ROOT = 'D:\\WB-Cache\\logs';
const NPM_CACHE = 'D:\\WB-Cache\\temp\\npm';
const ELECTRON_CACHE = 'D:\\WB-Cache\\temp\\electron';
const PIP_CACHE = 'D:\\WB-Cache\\temp\\pip';
const CLONE_TIMEOUT = 5 * 60 * 1000;
const VENV_TIMEOUT = 3 * 60 * 1000;
const INSTALL_TIMEOUT = 15 * 60 * 1000;
const MAX_OUTPUT_SIZE = 10 * 1024 * 1024;
const DEPLOY_WARNING = '安装依赖可能运行项目提供的脚本，请只部署你信任的项目。';

// 创建带统一标记的错误，避免外层重复翻译已经处理过的中文错误。
function makeError(message, cause, logPath) {
  const error = new Error(message, cause ? { cause } : undefined);
  error.deployerLocalized = true;
  if (logPath) error.logPath = logPath;
  return error;
}

// 文件系统错误只保留必要的系统代码，向调用方提供明确的中文提示。
function fileSystemErrorText(error) {
  const messages = {
    EACCES: '权限不足',
    EPERM: '操作不被允许',
    ENOSPC: '磁盘空间不足',
    EROFS: '文件系统为只读',
    ENOENT: '文件或目录不存在',
    ENOTDIR: '路径中的某一级不是目录'
  };
  const reason = messages[error && error.code] || '文件系统操作失败';
  return error && error.code ? `${reason}（${error.code}）` : reason;
}

// 仓库名同时作为 Windows 目录名使用，需要去掉系统不允许的字符和保留名称。
function safeRepoName(repo) {
  let name = repo
    .replace(/\.git$/i, '')
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/[. ]+$/g, '')
    .slice(0, 100)
    .replace(/[. ]+$/g, '');

  if (!name || name === '.' || name === '..') {
    throw makeError('仓库名称无法转换为安全目录名。');
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    name = `_${name}`;
  }
  return name;
}

function decodePathSegment(segment, label) {
  try {
    return decodeURIComponent(segment);
  } catch (error) {
    throw makeError(`${label}包含无效的 URL 编码。`, error);
  }
}

// 解析并规范化 GitHub 地址，丢弃子页面、查询参数和锚点。
function prepare(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw makeError('请输入有效的 GitHub 仓库地址。');
  }

  const input = rawUrl.trim();
  if (/[\\\x00-\x1F\x7F]/.test(input)) {
    throw makeError('仓库地址包含非法字符。');
  }

  let parsed;
  try {
    parsed = new URL(input);
  } catch (error) {
    throw makeError('仓库地址格式不正确，请输入 https://github.com/owner/repo。', error);
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw makeError('只支持 HTTP 或 HTTPS 的 GitHub 仓库地址。');
  }
  if (parsed.hostname.toLowerCase() !== 'github.com' || parsed.port) {
    throw makeError('只支持 github.com 上的仓库地址。');
  }
  if (parsed.username || parsed.password) {
    throw makeError('仓库地址不能包含用户名或密码。');
  }

  const segments = parsed.pathname.split('/');
  if (segments.length < 3 || !segments[1] || !segments[2]) {
    throw makeError('地址必须包含仓库所有者和仓库名称。');
  }

  const owner = decodePathSegment(segments[1], '仓库所有者');
  let repo = decodePathSegment(segments[2], '仓库名称').replace(/\.git$/i, '');

  // 限制为 GitHub 常见且不会引起路径歧义的仓库标识字符。
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner)) {
    throw makeError('仓库所有者名称不合法。');
  }
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === '.' || repo === '..') {
    throw makeError('仓库名称不合法。');
  }

  const safeName = safeRepoName(repo);
  const url = `https://github.com/${owner}/${repo}`;
  const target = path.win32.join(DEPLOY_ROOT, safeName);

  return {
    url,
    owner,
    repo,
    target,
    steps: [
      `浅克隆 ${url} 到 ${target}`,
      '检测 package.json，存在时执行 npm install 安装 Node.js 依赖',
      '检测 requirements.txt，存在时创建 .venv 并安装 Python 依赖',
      '静态或未知项目只克隆，不猜测或执行启动命令'
    ],
    warning: DEPLOY_WARNING
  };
}

// 目标必须是 E:\Software 的直接子目录，拒绝任何穿越片段。
// 只有主进程收到第二次明确确认时才允许已存在的普通目录，且校验发生在移入回收站之前。
function validateTarget(targetPath, allowExisting = false) {
  if (typeof targetPath !== 'string' || !targetPath.trim()) {
    throw makeError('请提供目标目录。');
  }

  const input = targetPath.trim();
  if (/[\x00-\x1F\x7F]/.test(input)) {
    throw makeError('目标目录包含非法控制字符。');
  }
  if (/(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(input)) {
    throw makeError('目标目录不能包含路径穿越片段。');
  }
  if (!path.win32.isAbsolute(input)) {
    throw makeError('目标目录必须是绝对路径。');
  }

  const target = path.win32.resolve(input);
  if (path.win32.dirname(target).toLowerCase() !== DEPLOY_ROOT.toLowerCase()) {
    throw makeError('目标目录必须位于 E:\\Software\\ 的直接子目录。');
  }

  const name = path.win32.basename(target);
  if (!name || /[<>:"/\\|?*]/.test(name) || /[. ]$/.test(name)) {
    throw makeError('目标目录名称包含 Windows 不允许的字符。');
  }
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) {
    throw makeError('目标目录不能使用 Windows 保留名称。');
  }

  let existing;
  try {
    existing = fs.lstatSync(target);
  } catch (error) {
    if (error.code === 'ENOENT') return target;
    throw makeError(`无法检查目标目录：${fileSystemErrorText(error)}。`, error);
  }

  if (allowExisting) {
    if (existing.isDirectory() && !existing.isSymbolicLink()) return target;
    throw makeError('只能覆盖普通文件夹，不能覆盖文件或链接。');
  }
  if (existing.isDirectory()) {
    throw makeError('目标目录已经存在，请使用一个新的目录。');
  }
  throw makeError('目标路径已被文件或链接占用，请使用新的目录。');
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

// 每个部署任务使用独立日志，命令输出和错误都会追加到同一文件。
function createLogger() {
  const logPath = path.win32.join(LOG_ROOT, `GitHubReader-deploy-${timestamp()}.log`);
  try {
    fs.mkdirSync(LOG_ROOT, { recursive: true });
    fs.writeFileSync(logPath, `[${new Date().toISOString()}] 开始部署\n`, 'utf8');
  } catch (error) {
    throw makeError(`无法创建部署日志：${fileSystemErrorText(error)}。`, error);
  }

  const write = (text) => {
    fs.appendFileSync(logPath, text, 'utf8');
  };
  const safeWrite = (text) => {
    try {
      write(text);
    } catch (error) {
      // 记录原始错误时不能再让日志写入错误覆盖它。
    }
  };
  return { logPath, write, safeWrite };
}

function printableCommand(command, args) {
  return [command, ...args].map((part) => JSON.stringify(part)).join(' ');
}

// stderr 可能很长，错误对象只保留末尾摘要，完整内容仍写入日志。
function stderrSummary(stderr, fallback) {
  const text = String(stderr || fallback || '').trim();
  if (!text) return '';
  const limit = 4000;
  return text.length > limit ? `……${text.slice(-limit)}` : text;
}

function commandError(label, command, args, error, stdout, stderr, timeout, logPath) {
  let reason;
  if (error.code === 'ENOENT') {
    reason = `未找到 ${command}，请确认对应工具已安装并加入 PATH`;
  } else if (error.killed && !error.code) {
    reason = `执行超过 ${Math.round(timeout / 60000)} 分钟，已终止`;
  } else if (typeof error.code === 'number') {
    reason = `命令退出码为 ${error.code}`;
  } else if (error.code === 'EACCES' || error.code === 'EPERM') {
    reason = '系统拒绝执行命令，请检查权限';
  } else if (error.code === 'ERR_OUT_OF_RANGE') {
    reason = '命令输出超过允许的大小';
  } else {
    reason = '命令未能正常完成';
  }

  const summary = stderrSummary(stderr, error.message);
  const message = `${label}失败：${reason}${summary ? `；工具错误摘要：${summary}` : '。'}`;
  const wrapped = makeError(message, error, logPath);
  wrapped.stderrSummary = stderrSummary(stderr);
  return wrapped;
}

// 外部命令均通过参数数组执行；npm.cmd 在 Windows 上必须经 cmd 启动，参数固定且不含用户输入。
function execute(command, args, options) {
  const { cwd, env, timeout, label, logger, shell: useShell } = options;
  logger.write(`\n[${new Date().toISOString()}] ${label}\n${printableCommand(command, args)}\n`);

  return new Promise((resolve, reject) => {
    execFile(command, args, {
      cwd,
      env,
      shell: useShell === true,
      windowsHide: true,
      timeout,
      maxBuffer: MAX_OUTPUT_SIZE,
      encoding: 'utf8'
    }, (error, stdout, stderr) => {
      try {
        if (stdout) logger.write(`\n[stdout]\n${stdout}\n`);
        if (stderr) logger.write(`\n[stderr]\n${stderr}\n`);
        if (error) {
          reject(commandError(label, command, args, error, stdout, stderr, timeout, logger.logPath));
          return;
        }
        logger.write(`\n[完成] ${label}\n`);
        resolve({ stdout, stderr });
      } catch (logError) {
        reject(makeError(`写入部署日志失败：${fileSystemErrorText(logError)}。`, logError, logger.logPath));
      }
    });
  });
}

function isFile(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
    throw error;
  }
}

// 只读取 scripts.dev/start 作为提示，不读取或生成其他可执行命令。
function nodeStartCommand(packagePath) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  } catch (error) {
    throw makeError('读取 package.json 失败：文件不是有效的 JSON 或无法读取。', error);
  }

  const scripts = data && data.scripts;
  if (scripts && typeof scripts.dev === 'string' && scripts.dev.trim()) return 'npm run dev';
  if (scripts && typeof scripts.start === 'string' && scripts.start.trim()) return 'npm start';
  return '';
}

// git 走系统代理时可能遇到瞬时断连；这些错误重试通常可以恢复。
function isTransientCloneError(error) {
  const text = `${error && error.stderrSummary ? error.stderrSummary : ''}\n${error && error.message ? error.message : ''}`;
  return /Empty reply from server|Connection (?:reset|was reset|closed|refused|aborted)|timed out|Timeout|Failed to connect|SSL_ERROR|RPC failed|HTTP 2 stream|curl \(\d+\)/i.test(text);
}

function removePartialClone(target, existedBefore) {
  if (existedBefore) return;
  try {
    const stats = fs.lstatSync(target);
    if (stats.isDirectory() && !stats.isSymbolicLink()) fs.rmSync(target, { recursive: true, force: true });
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function cloneWithRetry(info, target, logger) {
  const existedBefore = fs.existsSync(target);
  const maxAttempts = 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await execute('git', ['clone', '--depth', '1', info.url, target], {
        timeout: CLONE_TIMEOUT,
        label: `克隆仓库（第 ${attempt}/${maxAttempts} 次）`,
        logger,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      });
    } catch (error) {
      if (attempt === maxAttempts || !isTransientCloneError(error)) throw error;
      logger.write(`\n[重试] 克隆出现瞬时网络错误，1 秒后自动重试。\n`);
      removePartialClone(target, existedBefore);
      await wait(1000);
    }
  }
}

/**
 * 克隆仓库并按依赖清单安装依赖。
 * @returns {Promise<{path: string, type: string, message: string, startCommand: string, logPath: string}>}
 */
async function run(rawUrl, targetPath) {
  let logger = null;
  try {
    const info = prepare(rawUrl);
    const target = validateTarget(targetPath);
    logger = createLogger();
    logger.write(`仓库：${info.url}\n目标：${target}\n警告：${DEPLOY_WARNING}\n`);

    await cloneWithRetry(info, target, logger);

    const packagePath = path.win32.join(target, 'package.json');
    const requirementsPath = path.win32.join(target, 'requirements.txt');
    const hasPackage = isFile(packagePath);
    const hasRequirements = isFile(requirementsPath);
    let startCommand = '';

    if (hasPackage) {
      fs.mkdirSync(NPM_CACHE, { recursive: true });
      fs.mkdirSync(ELECTRON_CACHE, { recursive: true });
      await execute(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install'], {
        cwd: target,
        timeout: INSTALL_TIMEOUT,
        label: '安装 Node.js 依赖',
        logger,
        shell: process.platform === 'win32',
        env: {
          ...process.env,
          NPM_CONFIG_CACHE: NPM_CACHE,
          ELECTRON_CACHE,
          ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/'
        }
      });
      startCommand = nodeStartCommand(packagePath);

      // npm 中断恢复时可能跳过 Electron 的 postinstall，这里补齐运行文件。
      const electronInstall = path.win32.join(target, 'node_modules', 'electron', 'install.js');
      const electronPathTxt = path.win32.join(target, 'node_modules', 'electron', 'path.txt');
      if (isFile(electronInstall) && !isFile(electronPathTxt)) {
        await execute('node', ['node_modules\\electron\\install.js'], {
          cwd: target,
          timeout: INSTALL_TIMEOUT,
          label: '补装 Electron 运行文件',
          logger,
          env: {
            ...process.env,
            ELECTRON_CACHE,
            ELECTRON_MIRROR: 'https://npmmirror.com/mirrors/electron/'
          }
        });
      }
    }

    if (hasRequirements) {
      fs.mkdirSync(PIP_CACHE, { recursive: true });
      const venvPath = path.win32.join(target, '.venv');
      await execute(process.platform === 'win32' ? 'python' : 'python3', ['-m', 'venv', venvPath], {
        cwd: target,
        timeout: VENV_TIMEOUT,
        label: '创建 Python 虚拟环境',
        logger,
        env: { ...process.env, PIP_CACHE_DIR: PIP_CACHE }
      });

      const venvPython = process.platform === 'win32'
        ? path.win32.join(venvPath, 'Scripts', 'python.exe')
        : path.win32.join(venvPath, 'bin', 'python');
      await execute(venvPython, ['-m', 'pip', 'install', '-r', requirementsPath], {
        cwd: target,
        timeout: INSTALL_TIMEOUT,
        label: '安装 Python 依赖',
        logger,
        env: { ...process.env, PIP_CACHE_DIR: PIP_CACHE }
      });
    }

    const type = hasPackage && hasRequirements
      ? 'mixed'
      : hasPackage
        ? 'node'
        : hasRequirements
          ? 'python'
          : 'static';
    const installText = type === 'mixed'
      ? '已安装 Node.js 和 Python 依赖'
      : type === 'node'
        ? '已安装 Node.js 依赖'
        : type === 'python'
          ? '已创建 .venv 并安装 Python 依赖'
          : '未检测到依赖清单，仅完成克隆';
    const startText = startCommand ? `提示启动命令为 ${startCommand}，仅供参考且未执行。` : '未自动启动任何服务。';
    const message = `部署完成：${installText}。${startText}`;
    const result = { path: target, type, message, startCommand, logPath: logger.logPath };

    logger.write(`\n[部署成功]\n${JSON.stringify(result, null, 2)}\n`);
    return result;
  } catch (error) {
    if (logger) {
      logger.safeWrite(`\n[部署失败]\n${error.message || String(error)}\n`);
      if (!error.logPath) error.logPath = logger.logPath;
    }
    if (error && error.deployerLocalized) throw error;
    throw makeError(`部署失败：${fileSystemErrorText(error)}。`, error, logger && logger.logPath);
  }
}

module.exports = { prepare, run, validateTarget };
