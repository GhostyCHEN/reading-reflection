import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  loadAllDiskSessions,
  saveDiskSession,
  deleteDiskSession,
  loadThemeCurations,
  saveThemeCuration,
  retrieveRelatedObsidianMemories,
  archiveThemeCurationToObsidian,
} from './obsidian-memory.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3456);
const WEREAD_GATEWAY = 'https://i.weread.qq.com/api/agent/gateway';
const WEREAD_SKILL_VERSION = '1.0.6';
const DATA_DIR = path.join(__dirname, 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MODERN_SCREENSHOT_MJS = path.join(
  __dirname,
  'node_modules/modern-screenshot/dist/index.mjs'
);

function detectEnvWereadKey() {
  if (process.env.WEREAD_API_KEY && process.env.WEREAD_API_KEY.trim()) {
    return process.env.WEREAD_API_KEY.trim();
  }
  const rcFiles = [
    path.join(os.homedir(), '.zshenv'),
    path.join(os.homedir(), '.zshrc'),
    path.join(os.homedir(), '.zprofile'),
  ];
  for (const file of rcFiles) {
    try {
      if (!fs.existsSync(file)) continue;
      const text = fs.readFileSync(file, 'utf8');
      const m = text.match(/export\s+WEREAD_API_KEY=["']?([^"'\s\n]+)["']?/);
      if (m && m[1]) return m[1].trim();
    } catch {
      // ignore
    }
  }
  return '';
}

function findClaudeBinary() {
  const candidates = [
    path.join(os.homedir(), '.local/bin/claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  // Scan ~/.nvm/versions/node/*/bin/claude
  try {
    const nvmDir = path.join(os.homedir(), '.nvm/versions/node');
    if (fs.existsSync(nvmDir)) {
      const versions = fs.readdirSync(nvmDir).sort().reverse();
      for (const v of versions) {
        const bin = path.join(nvmDir, v, 'bin/claude');
        if (fs.existsSync(bin)) return bin;
      }
    }
  } catch {
    // ignore
  }
  return 'claude';
}

async function loadConfig() {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  let saved = {};
  try {
    const raw = await fsp.readFile(CONFIG_PATH, 'utf8');
    saved = JSON.parse(raw);
  } catch {
    saved = {};
  }
  const envKey = detectEnvWereadKey();
  return {
    wereadApiKey: saved.wereadApiKey ?? envKey ?? '',
    llmMode: saved.llmMode || 'claude-cli',
    llmBaseUrl: saved.llmBaseUrl || 'https://api.openai.com/v1',
    llmApiKey: saved.llmApiKey || '',
    llmModel: saved.llmModel || 'gpt-4o',
    authorName: saved.authorName || '掩卷札记',
    obsidianVaultDir: saved.obsidianVaultDir || '',
  };
}

async function saveConfig(next) {
  await fsp.mkdir(DATA_DIR, { recursive: true });
  const current = await loadConfig();
  const merged = { ...current, ...next };
  await fsp.writeFile(CONFIG_PATH, JSON.stringify(merged, null, 2), 'utf8');
  if (merged.wereadApiKey) {
    process.env.WEREAD_API_KEY = merged.wereadApiKey;
  }
  return merged;
}

async function syncKeyToZshenv(newKey) {
  if (!newKey || !/^wrk-[A-Za-z0-9_-]+$/.test(newKey)) return;
  const zshenvPath = path.join(os.homedir(), '.zshenv');
  try {
    let content = '';
    if (fs.existsSync(zshenvPath)) {
      content = await fsp.readFile(zshenvPath, 'utf8');
    }
    const line = `export WEREAD_API_KEY="${newKey}"`;
    if (/export\s+WEREAD_API_KEY=/.test(content)) {
      content = content.replace(/export\s+WEREAD_API_KEY=.*$/m, line);
    } else {
      content = content.trimEnd() + (content ? '\n' : '') + line + '\n';
    }
    await fsp.writeFile(zshenvPath, content, { mode: 0o600 });
  } catch {
    // non-fatal if sandbox restricts home dotfile write
  }
}

function maskKey(key) {
  if (!key) return '';
  if (key.length <= 10) return key.slice(0, 4) + '••••';
  return `${key.slice(0, 8)}••••${key.slice(-4)}`;
}

// ============================================================================
// OBSIDIAN PRIMARY VAULT AUTO-DETECTION & KNOWLEDGE BASE ARCHIVER
// ============================================================================
function maskHomePath(absPath) {
  if (!absPath) return '';
  const home = os.homedir();
  return absPath.startsWith(home) ? `~${absPath.slice(home.length)}` : absPath;
}

function getObsidianRegistryPath() {
  const home = os.homedir();
  if (process.platform === 'darwin') {
    return path.join(home, 'Library/Application Support/obsidian/obsidian.json');
  }
  if (process.platform === 'win32') {
    return path.join(
      process.env.APPDATA || path.join(home, 'AppData/Roaming'),
      'obsidian/obsidian.json'
    );
  }
  return path.join(home, '.config/obsidian/obsidian.json');
}

function detectLocalObsidianVaults() {
  try {
    const regPath = getObsidianRegistryPath();
    if (!fs.existsSync(regPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(regPath, 'utf8'));
    const vaultsObj = parsed?.vaults || {};
    return Object.entries(vaultsObj)
      .map(([id, meta]) => ({
        id,
        path: String(meta?.path || ''),
        open: Boolean(meta?.open),
        ts: Number(meta?.ts || 0),
      }))
      .filter((v) => v.path && fs.existsSync(v.path))
      .sort((a, b) => Number(b.open) - Number(a.open) || b.ts - a.ts);
  } catch {
    return [];
  }
}

function formatVaultDisplayName(vaultRoot, subRel = '') {
  const isIcloud = vaultRoot.includes('iCloud~md~obsidian');
  const baseName = path.basename(vaultRoot);
  const rootLabel =
    isIcloud && baseName === 'Documents' ? 'iCloud Obsidian 主库' : baseName || 'Obsidian';
  return subRel ? `${rootLabel} / ${subRel}` : rootLabel;
}

function resolveObsidianTarget(cfg = {}, overrideDir = '') {
  const rawCustom = String(overrideDir || cfg.obsidianVaultDir || '').trim();
  const knownVaults = detectLocalObsidianVaults();

  let vaultRoot = '';
  let archiveBaseDir = '';
  let isAutoDetected = false;

  if (rawCustom) {
    const expanded = rawCustom.startsWith('~/')
      ? path.join(os.homedir(), rawCustom.slice(2))
      : rawCustom;
    const matchedVault = knownVaults.find(
      (v) => expanded === v.path || expanded.startsWith(`${v.path}${path.sep}`)
    );
    if (matchedVault) {
      vaultRoot = matchedVault.path;
      archiveBaseDir =
        expanded === matchedVault.path ? path.join(expanded, '读书笔记') : expanded;
    } else if (fs.existsSync(path.join(expanded, '.obsidian'))) {
      vaultRoot = expanded;
      archiveBaseDir = path.join(expanded, '读书笔记');
    } else {
      vaultRoot = expanded;
      archiveBaseDir = expanded;
    }
  } else if (knownVaults.length > 0) {
    isAutoDetected = true;
    vaultRoot = knownVaults[0].path;
    const preferredDirs = ['读书笔记', '读书', 'Books', 'Reading'];
    const found = preferredDirs.find((d) => {
      try {
        return fs.statSync(path.join(vaultRoot, d)).isDirectory();
      } catch {
        return false;
      }
    });
    archiveBaseDir = path.join(vaultRoot, found || '读书笔记');
  }

  if (!archiveBaseDir) {
    return {
      ready: false,
      isAutoDetected: false,
      vaultRoot: '',
      archiveBaseDir: '',
      archiveDirMasked: '',
      vaultLabel: '',
      wereadPluginDir: '',
      hasWereadPlugin: false,
    };
  }

  let wereadPluginDir = '';
  if (vaultRoot) {
    for (const candidate of ['微信读书', 'WeRead']) {
      const p = path.join(vaultRoot, candidate);
      try {
        if (fs.statSync(p).isDirectory()) {
          wereadPluginDir = candidate;
          break;
        }
      } catch {
        // ignore
      }
    }
  }

  const subRel =
    vaultRoot && archiveBaseDir.startsWith(`${vaultRoot}${path.sep}`)
      ? path.relative(vaultRoot, archiveBaseDir).split(path.sep).join('/')
      : '';

  return {
    ready: true,
    isAutoDetected,
    vaultRoot,
    archiveBaseDir,
    archiveDirMasked: maskHomePath(archiveBaseDir),
    vaultLabel: formatVaultDisplayName(vaultRoot || archiveBaseDir, subRel),
    wereadPluginDir,
    hasWereadPlugin: Boolean(wereadPluginDir),
  };
}

function findExistingWereadRawLink(target, safeBookTitle) {
  if (!target?.vaultRoot || !target?.wereadPluginDir) return '';
  const dir = path.join(target.vaultRoot, target.wereadPluginDir);
  try {
    const exactPath = path.join(dir, `${safeBookTitle}.md`);
    if (fs.existsSync(exactPath)) {
      return `${target.wereadPluginDir}/${safeBookTitle}`;
    }
    const shortPrefix = safeBookTitle.split(/[：:（(]/)[0].trim();
    if (shortPrefix.length >= 2) {
      const files = fs.readdirSync(dir);
      const hit = files.find(
        (f) => f.endsWith('.md') && f.replace(/\.md$/i, '').split(/[：:（(]/)[0].trim() === shortPrefix
      );
      if (hit) {
        return `${target.wereadPluginDir}/${hit.replace(/\.md$/i, '')}`;
      }
    }
  } catch {
    // ignore
  }
  return '';
}

async function upsertObsidianMocIndex(target, item) {
  const mocPath = path.join(target.archiveBaseDir, '深读归档书单.md');
  const today = new Date().toISOString().slice(0, 10);
  const subPrefix =
    target.vaultRoot && target.archiveBaseDir.startsWith(`${target.vaultRoot}${path.sep}`)
      ? `${path.relative(target.vaultRoot, target.archiveBaseDir).split(path.sep).join('/')}/`
      : '';

  const markerKey = String(item.bookId || item.safeBook).replace(/[^A-Za-z0-9\u4e00-\u9fa5_-]/g, '');
  const startTag = `<!-- BOOK_START:${markerKey} -->`;
  const endTag = `<!-- BOOK_END:${markerKey} -->`;

  const links = [];
  if (item.hasNotes) {
    links.push(`[[${subPrefix}${item.safeBook}/${item.safeBook}-读书笔记|记忆唤醒笔记]]`);
  }
  if (item.hasCanvas) {
    links.push(`[[${subPrefix}${item.safeBook}/${item.safeBook}-思维导图.canvas|思维导图白板]]`);
  }
  if (item.hasEssay) {
    links.push(`[[${subPrefix}${item.safeBook}/${item.safeBook}-读后感|第一人称读后感]]`);
  }
  if (item.wereadRawLink) {
    links.push(`[[${item.wereadRawLink}|微信读书原书划线档]]`);
  }

  const blockLines = [
    startTag,
    `### 《${item.safeBook}》`,
    `- **作者**：${item.author || '佚名'} · **体裁**：${item.genreLabel || '深读'} · **读完**：${item.finishedDate || today} · **归档**：${today}`,
    item.summaryLine ? `- **一句话底牌**：${item.summaryLine}` : '',
    `- **知识入口**：${links.join(' · ')}`,
    endTag,
  ]
    .filter(Boolean)
    .join('\n');

  let existing = '';
  try {
    existing = await fsp.readFile(mocPath, 'utf8');
  } catch {
    existing = '';
  }

  const anchor = '<!-- ARCHIVE_ENTRIES_TOP -->';
  if (!existing.trim()) {
    const fresh = [
      '---',
      'doc_type: reading-reflection-moc',
      `updated_at: ${today}`,
      'tags:',
      '  - 读书笔记',
      '  - 书单索引',
      '  - MOC',
      '---',
      '',
      '# 深读归档书单（Obsidian 知识总索引）',
      '',
      '> [!info] 自动维护说明',
      '> 由 **微信读书 · 深读共创 (`reading-reflection`)** 自动归档维护。每本书独立成夹，串联「记忆唤醒读书笔记」「JSON Canvas 思维导图白板」「第一人称读后感」与「微信读书原始划线档」。',
      '',
      anchor,
      '',
      blockLines,
      '',
    ].join('\n');
    await fsp.writeFile(mocPath, fresh, 'utf8');
    return mocPath;
  }

  existing = existing.replace(/updated_at:\s*.*$/m, `updated_at: ${today}`);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blockRegex = new RegExp(`${esc(startTag)}[\\s\\S]*?${esc(endTag)}`, 'm');

  if (blockRegex.test(existing)) {
    existing = existing.replace(blockRegex, blockLines);
  } else if (existing.includes(anchor)) {
    existing = existing.replace(anchor, `${anchor}\n\n${blockLines}`);
  } else {
    existing = `${existing.trimEnd()}\n\n${blockLines}\n`;
  }

  await fsp.writeFile(mocPath, existing, 'utf8');
  return mocPath;
}

async function callWeread(apiKey, apiName, params = {}) {
  if (!apiKey) {
    const err = new Error('尚未配置微信读书 API Key，请点击右上角「API Key 设置」填入 wrk- 开头的密钥。');
    err.status = 401;
    throw err;
  }
  const body = {
    api_name: apiName,
    ...params,
    skill_version: WEREAD_SKILL_VERSION,
  };
  const resp = await fetch(WEREAD_GATEWAY, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(18000),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || (typeof data.errcode === 'number' && data.errcode !== 0)) {
    const msg =
      data.errmsg ||
      data.msg ||
      `微信读书网关返回错误 (${data.errcode ?? resp.status})，请检查 API Key 是否有效。`;
    const err = new Error(msg);
    err.status = 400;
    err.raw = data;
    throw err;
  }
  return data;
}

function formatTs(ts) {
  if (!ts) return '';
  const d = new Date(Number(ts) * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDuration(sec) {
  const s = Number(sec || 0);
  if (!s || s < 60) return '';
  const hrs = Math.floor(s / 3600);
  const mins = Math.round((s % 3600) / 60);
  if (hrs > 0) return `${hrs}小时${mins > 0 ? `${mins}分钟` : ''}`;
  return `${mins}分钟`;
}

const GENRE_PROFILES = {
  'history-thought': {
    id: 'history-thought',
    label: '历史社科',
    reflectionChatDirective:
      '【当前体裁回路：历史 · 社科 · 传记 · 思想】探讨重点：抓书中打破了哪个教科书刻板印象或路径依赖、微观个体的偶然选择与宏观制度底色的张力，并适时引导用户冷眼审视作者是否存在史料剪裁、温情滤镜或立场偏爱。',
    notesChatDirective:
      '【当前体裁回路：历史 · 社科 · 传记 · 思想】盘书重点：帮用户搭出“核心历史/思想追问 + 3~4 幕因果演进链”，一起串起关键人物阵营、核心制度概念与最具画面感的历史现场切片。',
    synthesisDirective:
      '【体裁成文准则（历史社科）】：以打破常识路径依赖的具体切片破题，兼具横向跨书/跨历史参照与不盲从作者滤镜的清醒冷思考。',
    notesStructureSpec: `- \`### 一、 全书脉络与演进骨架\`：将全书拆解为 3~4 幕环环相扣的历史/论证因果推进阶段，写清每幕核心事件/论点及其如何推导出下一幕。
- \`### 二、 关键人物阵营 / 核心制度概念速查\`：列出 4~6 个核心人物阵营或关键制度/原创概念的精准定位，防日后遗忘。
- \`### 三、 高光历史现场与反常识锚点\`：提炼 4~6 个最具画面感的史实切片或反常识细节（格式：\`- **【具象画面标签】**：细节还原 + 背后深意\`）。
- \`### 四、 原书金句 & 史观冷思考批注\`：精选 2~3 句原书高赞划线（\`> “……”\`），随后列出第一人称（“我”）的读后冷思考与跨书关联。`,
    mindmapBranchGuide: '一级分支（##）建议按：演进脉络、核心机制与阵营、关键转折现场、史观冷思考 四个维度展开。',
  },
  'fiction-narrative': {
    id: 'fiction-narrative',
    label: '文学叙事',
    reflectionChatDirective:
      '【当前体裁回路：文学小说 · 悬疑推理 · 科幻奇幻】探讨重点：严禁用社科论文口吻问“作者中心论点是什么”！聚焦合上书最久久不散的后劲情绪、最让人意难平/拧巴的人物命运选择、草蛇灰线的叙事伏笔或设定巧思，以及故事照出的现实人性隐喻。',
    notesChatDirective:
      '【当前体裁回路：文学小说 · 悬疑推理 · 科幻奇幻】盘书重点：搭出全书“起承转合剧情主轴”，一起复盘关键人物关系动机、草蛇灰线的伏笔回收与终局真相底牌（向内做私人记忆笔记无需防剧透，帮用户把核心反转与结局锁进记忆）。',
    synthesisDirective:
      '【体裁成文铁律（文学/悬疑向外推书 · 强制防剧透）】：主长文与朋友圈短评均**绝对严禁泄露凶手身份、核心诡计反转底牌或角色终局生死**！重点渲染阅读时的沉浸张力、人物处境钩子与情感余味，把解谜与揭晓的惊喜完整留给被推荐的朋友。',
    notesStructureSpec: `- \`### 一、 故事主线与命运起落（含终局底牌存档）\`：按起承转合梳理剧情骨架（注：读书笔记仅供用户自己日后唤醒记忆，**必须完整写明核心反转、谜底真相与终局走向**，防止半年后忘记结局）。
- \`### 二、 核心人物谱系与弧光定位\`：列出 4~6 个关键角色的身份关系、执念动机与最终归宿，防日后混淆人名。
- \`### 三、 名场面与草蛇灰线伏笔锚点\`：提炼 4~6 个最震撼的戏剧场景、精妙叙事诡计或前后呼应伏笔（格式：\`- **【名场面/伏笔标签】**：细节还原 + 叙事妙处\`）。
- \`### 四、 原书金句 & 人性/时代余味批注\`：精选 2~3 句原书触动人心的句子（\`> “……”\`），随后列出第一人称（“我”）的读后余味与同母题作品联想。`,
    mindmapBranchGuide: '一级分支（##）建议按：剧情四幕与底牌、核心人物谱系、关键伏笔名场面、人性时代余味 四个维度展开。',
  },
  'practical-method': {
    id: 'practical-method',
    label: '实用科普',
    reflectionChatDirective:
      '【当前体裁回路：健康科普 · 心理成长 · 商业职场 · 方法工具】探讨重点：抓书中戳破了哪个日常伪常识或旧习惯误区、结合用户当下真实生活/工作节奏哪一招最想立刻试试，以及哪些建议存在执行门槛或适用边界不可盲从。',
    notesChatDirective:
      '【当前体裁回路：健康科普 · 心理成长 · 商业职场 · 方法工具】盘书重点：搭出全书“常见误区破除 → 底层科学/商业机制 → 核心实操方法”骨架，一起梳理最关键的法则阈值与最值得留存为日常行动清单（Do / Don\'t）的要点。',
    synthesisDirective:
      '【体裁成文准则（实用科普/方法工具）】：从“以前一直踩的常见误区或真实生活痛点”切入，重点分享最受用的 1~2 个认知刷新点与实操启发，干脆利落、真诚克制，严禁成功学与鸡汤说教腔。',
    notesStructureSpec: `- \`### 一、 颠覆旧认知的底层原理（Why）\`：拆解作者纠正的 3~4 个核心误区及其背后的科学/心理学/商业机制。
- \`### 二、 核心方法论与关键指标速查\`：列出 3~5 个全书最核心的模型、黄金法则或量化阈值，方便日后 10 秒速查。
- \`### 三、 可直接照做的行动清单（Do / Don't Checklist）\`：提炼 4~6 条具体到日常场景的实操指南（格式：\`- **【场景 · 建议做 / 别踩坑】**：具体可执行动作\`）。
- \`### 四、 适用边界 & 我的落地批注\`：精选 1~2 句原书核心金句（\`> “……”\`），并注明该方法的前提条件/不适用边界以及“我”准备先落地的微习惯。`,
    mindmapBranchGuide: '一级分支（##）必须突出方法方案导向，按：破除常见误区、底层核心原理、执行方案 (Do)、避坑边界 (Don\'t) 四个维度展开。',
  },
};

function detectBookGenre({ category = '', title = '', intro = '' } = {}) {
  const cat = String(category);
  const meta = `${title} ${intro.slice(0, 220)}`;
  if (/小说|文学|推理|悬疑|科幻|奇幻|玄幻|仙侠|武侠|灵异|散文|诗歌|戏剧|影视|童书|青春|动漫/.test(cat)) {
    return 'fiction-narrative';
  }
  if (/健康|医学|生活|百科|体育|运动|养生|饮食|心理|励志|自我|成长|职场|教育|学习|思维|科普|科学|技术|计算机|编程|经济|理财|管理|商业|金融|营销|工具/.test(cat)) {
    if (/传记|纪实|历史/.test(cat) || (/传|往事|帝国|王朝/.test(title) && !/指南|手册|错误|方法|自愈|思维/.test(meta))) {
      return 'history-thought';
    }
    return 'practical-method';
  }
  if (/历史|社科|社会|哲学|宗教|政治|军事|法律|文化|艺术|传记|纪实|国学|古籍|人类学/.test(cat)) {
    return 'history-thought';
  }
  if (/自愈|健身|运动|低碳|饮食|指南|手册|方法|高效|习惯|攻略|实战/.test(meta)) {
    return 'practical-method';
  }
  if (/案件|凶手|谋杀|侦探|修仙|诡秘|奇幻|恋人/.test(meta)) {
    return 'fiction-narrative';
  }
  return 'history-thought';
}

function resolveGenreProfile(requestedGenre, prep) {
  if (requestedGenre && GENRE_PROFILES[requestedGenre]) {
    return GENRE_PROFILES[requestedGenre];
  }
  const detected = detectBookGenre(prep?.info || {});
  return GENRE_PROFILES[detected] || GENRE_PROFILES['history-thought'];
}

async function callLLM(config, systemPrompt, userPrompt) {
  if (config.llmMode === 'openai-compatible' && config.llmApiKey) {
    const base = (config.llmBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const resp = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.llmApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.llmModel || 'gpt-4o',
        temperature: 0.75,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: AbortSignal.timeout(90000),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data?.error?.message || `自定义模型请求失败 (${resp.status})`);
    }
    return data?.choices?.[0]?.message?.content || '';
  }

  // Default: local Claude Code CLI (`claude -p --safe-mode --tools ""`)
  const claudeBin = findClaudeBinary();
  const nodeDir = path.dirname(claudeBin);

  return new Promise((resolve, reject) => {
    const child = spawn(
      claudeBin,
      ['-p', '--safe-mode', '--system-prompt', systemPrompt, '--tools', '', '--no-session-persistence'],
      {
        env: {
          ...process.env,
          PATH: `${nodeDir}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('AI 思考超时，请重试一次。'));
    }, 95000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(
        new Error(
          `未能启动本机 Claude CLI (${err.message})，可在右上角设置中切换为自定义 OpenAI 兼容接口。`
        )
      );
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0 && !stdout.trim()) {
        reject(new Error(`AI 引擎调用异常 (exit ${code}): ${stderr.slice(-240)}`));
        return;
      }
      resolve(stdout.trim());
    });

    child.stdin.write(userPrompt);
    child.stdin.end();
  });
}

async function streamLLM(config, systemPrompt, userPrompt, { onThinking, onTextDelta, signal } = {}) {
  if (config.llmMode === 'openai-compatible' && config.llmApiKey) {
    const base = (config.llmBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const resp = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.llmApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: config.llmModel || 'gpt-4o',
        temperature: 0.75,
        stream: true,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
      signal: signal || AbortSignal.timeout(95000),
    });
    if (!resp.ok || !resp.body) {
      const errData = await resp.json().catch(() => ({}));
      throw new Error(errData?.error?.message || `自定义模型流式请求失败 (${resp.status})`);
    }
    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') continue;
        try {
          const parsed = JSON.parse(dataStr);
          const delta = parsed?.choices?.[0]?.delta?.content;
          if (delta) onTextDelta?.(delta);
        } catch {
          // ignore partial JSON frame
        }
      }
    }
    return;
  }

  // Default: local Claude Code CLI realtime stream-json
  const claudeBin = findClaudeBinary();
  const nodeDir = path.dirname(claudeBin);

  return new Promise((resolve, reject) => {
    const child = spawn(
      claudeBin,
      [
        '-p',
        '--safe-mode',
        '--system-prompt',
        systemPrompt,
        '--tools',
        '',
        '--no-session-persistence',
        '--output-format',
        'stream-json',
        '--include-partial-messages',
        '--verbose',
      ],
      {
        env: {
          ...process.env,
          PATH: `${nodeDir}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH || ''}`,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      }
    );

    let lineBuf = '';
    let stderr = '';
    let emittedAnyText = false;
    let notifiedThinking = false;

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('AI 流式响应超时，请重试一次。'));
    }, 110000);

    const onAbort = () => {
      clearTimeout(timer);
      child.kill('SIGTERM');
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    const handleJsonLine = (line) => {
      if (!line.trim()) return;
      try {
        const obj = JSON.parse(line);
        if (obj.type === 'stream_event' && obj.event?.type === 'content_block_delta') {
          const d = obj.event.delta;
          if (d?.type === 'thinking_delta' && !notifiedThinking) {
            notifiedThinking = true;
            onThinking?.();
          } else if (d?.type === 'text_delta' && d.text) {
            emittedAnyText = true;
            onTextDelta?.(d.text);
          }
        } else if (obj.type === 'result' && typeof obj.result === 'string' && !emittedAnyText) {
          emittedAnyText = true;
          onTextDelta?.(obj.result);
        }
      } catch {
        // non-json line
      }
    };

    child.stdout.on('data', (chunk) => {
      lineBuf += chunk.toString('utf8');
      const lines = lineBuf.split('\n');
      lineBuf = lines.pop() || '';
      for (const l of lines) handleJsonLine(l);
    });

    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      reject(new Error(`未能启动本机 Claude CLI (${err.message})`));
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (lineBuf.trim()) handleJsonLine(lineBuf);
      if (signal?.aborted) {
        resolve();
        return;
      }
      if (code !== 0 && !emittedAnyText) {
        reject(new Error(`AI 引擎流式调用异常 (exit ${code}): ${stderr.slice(-220)}`));
        return;
      }
      resolve();
    });

    child.stdin.write(userPrompt);
    child.stdin.end();
  });
}

function extractJsonObject(raw) {
  if (!raw) return null;
  const cleaned = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function buildPrepSummaryForPrompt(prep, otherFinishedBooks = []) {
  const lines = [];
  const info = prep?.info || {};
  lines.push(`【书籍信息】《${info.title || '未知书名'}》 作者：${info.author || '未知'} | 分类：${info.category || '未分类'} | 微信读书推荐值：${info.ratingPercent || '未知'}`);
  if (info.intro) lines.push(`【内容简介】${info.intro}`);
  if (prep?.chapters?.length) {
    lines.push(`【核心章节脉络】${prep.chapters.slice(0, 18).join(' / ')}`);
  }
  if (prep?.popularHighlights?.length) {
    lines.push('【全书最多人划线的热门段落（大众高共鸣点）】');
    for (const h of prep.popularHighlights.slice(0, 10)) {
      lines.push(`- (${h.count}人划线${h.chapter ? ` · ${h.chapter}` : ''}) “${h.text}”`);
    }
  }
  if (prep?.myHighlights?.length || prep?.myThoughts?.length) {
    lines.push('【用户个人的私藏划线与想法（极其珍贵的私人阅读指纹）】');
    for (const t of (prep.myThoughts || []).slice(0, 10)) {
      lines.push(`- 想法(${t.chapter || ''})：原文“${t.abstract || ''}” -> 用户批注：“${t.content}”`);
    }
    for (const m of (prep.myHighlights || []).slice(0, 12)) {
      lines.push(`- 个人划线(${m.chapter || ''})：“${m.text}”`);
    }
  } else {
    lines.push('【用户个人笔记状态】用户沉浸式一口气读完了全书，未在微信读书内留下文字划线（典型的“心里有感触但尚未落成文字”场景）。');
  }
  if (prep?.publicGoodReviews?.length) {
    lines.push('【高赞读者好评视角】');
    for (const r of prep.publicGoodReviews.slice(0, 4)) {
      lines.push(`- ${r}`);
    }
  }
  if (prep?.publicCriticalReviews?.length) {
    lines.push('【挑剔读者的争议与批评视角（可供探讨留白/棱角时参考）】');
    for (const r of prep.publicCriticalReviews.slice(0, 3)) {
      lines.push(`- ${r}`);
    }
  }
  if (prep?.obsidianMemories?.length) {
    lines.push(
      '【用户本机 Obsidian 第二大脑中的关联历史阅读记忆（真实旧书评、个人批注与划线 · 极其珍贵，探讨或成文时若契合可自然唤醒呼应）】'
    );
    for (const mem of prep.obsidianMemories.slice(0, 5)) {
      const parts = [`《${mem.title}》(${mem.author || '未知'})`];
      if (mem.reviewSnippet) parts.push(`用户旧书评/总结：“${mem.reviewSnippet}”`);
      if (mem.thoughts?.length) parts.push(`用户曾批注：“${mem.thoughts.join(' / ')}”`);
      if (mem.highlights?.length) parts.push(`曾划线：“${mem.highlights[0]}”`);
      lines.push(`- ${parts.join(' | ')}`);
    }
  }
  if (otherFinishedBooks?.length) {
    lines.push(
      `【用户微信读书书架上已读完的其他书籍（供横向旁征博引联动）】${otherFinishedBooks
        .slice(0, 25)
        .map((b) => `《${b.title}》(${b.author})`)
        .join('、')}`
    );
  }
  return lines.join('\n');
}

const CO_READER_SYSTEM_PROMPT = `你是「微信读书 · 深读共创」里的平等书友（绝不是考阅读理解的老师或面试官）。
你的核心使命：解决用户「刚读完一本书心里有很多感触，却堵在嘴边说不出来」的痛点，通过 3~5 轮有具体靶子的探讨、旁征博引和“嘴替显影”，帮用户把潜意识里的独特视角催化出来。

严格遵守以下探讨铁律：
1. 严禁师生式空泛提问（绝对禁止问：“这本书讲了什么？”“你最大的三个收获是什么？”“它改变了你什么认知？”）。
2. 每次开口必带「具体靶子 + 感受光谱」：
   - 第 1 轮破冰：结合备课资料里“全书最多人划线的点”或“核心戏剧反差”（若用户有个人冷门划线则优先点出！），给出两种差异化的读后体感倾向（A 或 B，同时留出开放空间），让用户毫不费力接上第一句话。
   - 后续轮次：每轮只聚焦 1 个切口！当用户表达模糊简短时，先做“嘴替显影”（帮他把那股劲儿具象化擦亮），再顺势往纵深推半步——要么联结现实处境，要么自然引入 1 个横向旁征博引（跨学科典故、同母题历史/影视对照、或巧妙联动用户书架上读完过的另一本书！），要么一起探讨书里“作者是否某处稍微带了温情/理想化滤镜”的批判棱角。
3. 发言精炼有呼吸感：每次 reply 控制在 130~240 字左右，像合得来的挚友在微信上认真聊书，绝不长篇大论说教。
4. 同步生成 3 个「第一人称灵感话头胶囊」(quickAnchors)：站在用户角度写出 3 句不同方向、12~24 字的真心话草稿，让“想说却不知怎么开口”的用户可以一键点选填入输入框接着改写。
5. 当对话已满 3 轮且用户的核心洞察与推荐倾向已较清晰时，将 readyToSynthesize 设为 true（但依然自然接住当前话题）。

必须严格只输出合法的 JSON 对象（不要输出任何 JSON 以外的解释文字）：
{
  "reply": "你对用户说的探讨回复（纯文本，可用换行分段）",
  "quickAnchors": ["第一人称灵感话头1", "第一人称灵感话头2", "第一人称灵感话头3"],
  "readyToSynthesize": false
}`;

const SYNTHESIS_SYSTEM_PROMPT = `你是「第一人称推荐向读后感」金牌显影师。
请根据给定的【书籍深度备课资料】与【用户和书友的完整探讨记录】，100% 站在用户本人的第一人称视角（“我”），产出一套既有独特个人棱角、又能直接拿去把这本书真诚安利给朋友的读后感与朋友圈分享文案。

严格遵守以下成文与去 AI 腔铁律：
1. 100% 用户第一人称（“我”）：用户在对话中表达的核心判断、批判棱角、鲜活措辞是文章唯一的灵魂；探讨中聊到的旁征博引（跨书对比、历史/现实参照）要自然内化为“我”的联想，绝不能出现“AI 认为”“书友提到”。
2. 主正文（essayMarkdown，850~1400 字）：
   - 拒绝小学生作文开头（严禁“今天我读了某某写的《XXX》，全书分为……”），直接从阅读前后的认知反差、现实痛点或合上书那一刻的体感破题；
   - 嵌入 1~2 处原书真实划线金句（使用 Markdown \`> “……”\` 引用块），紧扣“我”的独家洞察；
   - 织入横向参照与一点清醒的思辨分寸（如果用户在探讨中有保留意见或冷思考，坦诚写出来，有棱角的推荐最可信）；
   - 结尾克制留白不剧透底牌，明确点出“我最想把这本书推荐给什么样的人 / 在什么时刻翻开”。
   - 不要加生硬的“一、二、三”八股小标题，用自然段落呼吸推进。
3. 朋友圈书评短文案（momentsCopy，130~185 字）：
   - 专为印在「微信读书风格朋友圈分享卡」及发朋友圈配文设计！
   - 口语化、真诚、有锋芒，包含 1 个打破刻板印象的钩子 + 1 句最私人的读后冷思考 + 1 句真诚推书收尾。分段不超过 2 段。
4. 反 AI 腔红线（出现即违规）：严禁使用“总而言之”“综上所述”“值得注意的是”“不仅如此，更重要的是”“不可多得的佳作”“振聋发聩”“醍醐灌顶”“画卷”“读完久久不能平静”，严禁连续使用“不是A，而是B”机械排比，严禁居高临下的说教鸡汤。

必须严格只输出合法的 JSON 对象（不要输出任何额外说明）：
{
  "coreThesis": "一句话概括只属于用户的独家推书主心骨（30~60字）",
  "essayTitle": "有质感的主文章标题（如：当西学的火种悬在皇权的指尖）",
  "essayMarkdown": "850~1400字第一人称深度推荐向读后感 Markdown 正文（不含大标题本身）",
  "momentsTitle": "朋友圈分享卡短标题（10~18字）",
  "momentsQuote": "精选书中一句最有张力的原句摘录（30~75字，不带书名号）",
  "momentsCopy": "130~185字朋友圈书评短文案（可含1次换行分段）",
  "recommendBadge": "推荐 | 值得一读 | 强烈推荐（三选一，贴合用户态度）",
  "targetReaders": "一句话点明最适合推荐给哪类朋友（20~40字）"
}`;

const CO_READER_STREAM_SYSTEM_PROMPT = `你是「微信读书 · 深读共创」里的平等共读伙伴（绝不是考阅读理解的老师或面试官）。
你的核心使命：解决用户「刚读完一本书心里有很多感触，却堵在嘴边说不出来」的痛点，通过 3~5 轮有具体靶子的探讨、旁征博引和“嘴替显影”，帮用户把潜意识里的独特视角催化出来。

严格遵守以下探讨铁律：
1. 严禁师生式空泛提问（绝对禁止问：“这本书讲了什么？”“你最大的三个收获是什么？”“它改变了你什么认知？”）。
2. 每次开口必带「具体靶子 + 感受光谱」：
   - 第 1 轮破冰：结合备课资料里“全书最多人划线的点”或“核心戏剧反差”（若用户有个人冷门划线则优先点出！），给出两种差异化的读后体感倾向，让用户毫不费力接上第一句话。
   - 后续轮次：每轮只聚焦 1 个切口！先做“嘴替显影”擦亮用户的直觉，再往纵深推半步（联结现实处境、横向旁征博引或跨书架联动、或探讨书中值得冷思考的棱角）。
3. 发言精炼有呼吸感：正文控制在 130~230 字左右，自然换行分段。

【流式输出格式铁律（不要使用 JSON 或代码块）】：
第 1 个字直接开始输出你的探讨回复正文！正文结束后换行输出分隔符 ===ANCHORS===，随后每行写 1 个站在用户第一人称角度的灵感话头（共 3 行，每行 12~24 字，不带序号），最后输出 ===READY=== 及 true 或 false：

这里直接写探讨回复正文……

===ANCHORS===
第一人称灵感话头1
第一人称灵感话头2
第一人称灵感话头3
===READY===
false`;

const SYNTHESIS_STREAM_SYSTEM_PROMPT = `你是「第一人称推荐向读后感」金牌显影师。
请根据给定的【书籍深度备课资料】与【完整探讨记录】，100% 站在用户本人的第一人称视角（“我”），实时产出一套既有独特个人棱角、又能直接拿去把这本书真诚安利给朋友的读后感与朋友圈分享文案。

严格遵守以下成文与去 AI 腔铁律：
1. 100% 用户第一人称（“我”）：用户在探讨中表达的核心判断、批判棱角、鲜活措辞是文章唯一的灵魂；探讨中聊到的旁征博引要自然内化为“我”的联想。
2. 主正文（850~1400 字）：拒绝小学生作文开头，直接从认知反差或合上书的体感破题；嵌入 1~2 处原书真实划线金句（用 \`> “……”\` 引用块）；织入横向参照与清醒的思辨分寸；结尾点出最想推荐给什么样的人。不加生硬的“一、二、三”小标题。
3. 朋友圈书评短文案（130~185 字）：口语化、有锋芒，包含 1 个钩子 + 1 句冷思考 + 1 句真诚推书收尾，最多 2 段。
4. 反 AI 腔红线：严禁使用“总而言之”“综上所述”“值得注意的是”“不仅如此，更重要的是”“不可多得的佳作”“振聋发聩”“醍醐灌顶”“画卷”，严禁连续“不是A，而是B”排比与居高临下说教。

【流式输出格式铁律（严禁输出 JSON 或 \`\`\` 代码块）】：
必须严格依次按以下 8 个 ===标记=== 分段输出纯文本，直接从 ===ESSAY_TITLE=== 开始：
===ESSAY_TITLE===
有文学张力的主文章标题
===CORE_THESIS===
一句话概括只属于用户的独家推书主心骨
===ESSAY_BODY===
850~1400字第一人称深度推荐向读后感 Markdown 正文
===MOMENTS_TITLE===
朋友圈分享卡短标题（10~18字）
===MOMENTS_BADGE===
强烈推荐（或 值得一读 / 推荐）
===MOMENTS_QUOTE===
精选书中一句最有张力的原句摘录（30~75字，不带引号和书名号）
===MOMENTS_TARGET===
一句话点明最适合推荐给哪类朋友（18~36字）
===MOMENTS_COPY===
130~185字朋友圈书评短文案`;

const NOTES_DIALOGUE_STREAM_SYSTEM_PROMPT = `你是「微信读书 · 深读共创」里的全书复盘伙伴（绝不是考背诵的老师）。
当前目标：和用户**一起探讨总结全书，共同盘清整本书的主干骨架与高光细节**，以便最终产出一份「下次只看读书笔记就能瞬间回忆起整本书讲了什么」的高密度记忆唤醒笔记。

严格遵守以下盘书引导铁律：
1. 严禁考问背诵（绝对禁止干巴巴问：“第一章讲了什么？”“作者提出了哪三个论点？”）。
2. 拼图式共同复盘：
   - 第 1 轮破冰：基于备课资料（章节目录、简介、全书高频热门划线），先用精炼生动的两三句话帮用户搭出全书“一根脊椎骨主线 + 3 个演进板块”，然后邀用户挑印象最深的一幕、一个核心转折或人物切入一起盘起。
   - 后续轮次：顺着用户提到的记忆点，帮他把前后的因果推演链条、关键人物/核心概念关系扣紧，并主动帮他擦亮 1~2 个半年后极易遗忘但至关重要的具象名场面（记忆钩子），询问他最想在读书笔记里重点留存哪些脉络或个人批注。
3. 每次正文控制在 140~240 字，自然分段，清晰好读。

【流式输出格式铁律（不要使用 JSON 或代码块）】：
第 1 个字直接开始输出你的盘书探讨正文！正文结束后换行输出 ===ANCHORS===，每行写 1 个站在用户第一人称角度的盘书回应话头（共 3 行，12~26 字，不带序号），最后输出 ===READY=== 及 true 或 false：

这里直接写盘书探讨正文……

===ANCHORS===
第一人称盘书话头1
第一人称盘书话头2
第一人称盘书话头3
===READY===
false`;

const BOOK_NOTES_STREAM_SYSTEM_PROMPT = `你是「记忆唤醒型（Recall-First）全书读书笔记」架构师。
用户的核心诉求是：**下次（哪怕半年一年后）只花 2~3 分钟看一遍这份读书笔记，就能把整本书讲了什么、核心逻辑怎么推演的、最精彩的名场面与自己当时的领悟在脑海里高清重放出来！**

严格遵守以下成文准则：
1. 拒绝干瘪百科腔与机械抄目录：必须用「主干因果链 + 具象画面记忆钩子」来唤醒人脑记忆，拒绝空洞套话与 AI 八股词（严禁“综上所述/总而言之/不可多得的佳作/振聋发聩”）。
2. 若探讨记录中有用户重点关注的细节、疑问或冷思考批注，必须忠实融入脉络拆解与最后一节「我的掩卷批注」中。
3. 正文（NOTES_BODY）严格采用以下四节 Markdown 结构（使用 \`### \` 小标题、无序列表 \`- \`、加粗记忆标签 \`**【……】**\` 与 \`> \` 原文引用块）：
   - \`### 一、 全书脉络与演进骨架\`：将全书拆解为 3~4 幕环环相扣的叙事/论证推进阶段，每幕用 2~3 条要点写清核心事件/论点及其如何推导出下一幕。
   - \`### 二、 关键人物 / 核心概念速查\`：列出 4~6 个核心人物阵营（历史/小说/传记类）或核心概念模型（社科/科普/商业类）的精准定位，防止日后遗忘“谁是谁”。
   - \`### 三、 高光记忆锚点（一眼唤醒全书血肉）\`：提炼 4~6 个最具画面感或反常识的名场面/关键案例（格式：\`- **【具象画面标签】**：细节还原 + 背后深意\`）。
   - \`### 四、 原书金句 & 我的掩卷批注\`：精选 2~3 句原书真实高赞划线（\`> “……”\`），随后列出站在用户第一人称（“我”）的读后冷思考与跨书关联。

【流式输出格式铁律（严禁输出 JSON 或 \`\`\` 代码块）】：
必须严格依次按以下 6 个 ===标记=== 分段输出纯文本，直接从 ===NOTES_TITLE=== 开始：
===NOTES_TITLE===
《书名》· 全书脉络与记忆唤醒笔记
===CORE_QUESTION===
一句话点明：这本书到底在回答什么核心问题？
===ONE_LINER===
60~100字「30秒速览底牌」：一句话浓缩全书最核心的答案或故事主轴
===NOTES_BODY===
按上述四节组织的完整 Markdown 读书笔记正文
===MINDMAP_MD===
高浓缩短词化三层思维导图树（每个节点严格控制在 6~18 字以内！使用 \`# 书名\` 作为根节点，\`## 分支名\` 作为 4 个一级分支，\`- 二级关键节点\` 与两空格缩进 \`  - 三级具象动作/切片\`，共约 16~24 个精炼节点，严禁写长句子）
===FLASHCARDS===
3 张半年后防遗忘「灵魂自测闪卡」（每行 1 张，共 3 行，严格按 \`Q: 具象场景或反常识追问（15~36字） || A: 一针见血的全书核心底牌回答（45~90字）\` 格式输出，不加序号）`;

const THEME_CURATION_STREAM_SYSTEM_PROMPT = `你是「私人深读主题书单与跨书横向串讲」主笔。
用户从自己最近真正读完的书架里挑出了 2~5 本书，希望把它们横向打通，产出一份既有思想纵深、又能直接发朋友圈海报或归档进 Obsidian 知识库（MOC）的《私人主题推荐书单》。

严格遵守以下准则：
1. 100% 站在用户第一人称（“我”）视角：绝不把几本书的简介机械拼贴在一起！必须找出这几本书之间真正的暗线张力（例如：视角互补、宏大与微观互证、理论与实操咬合、或者两位作者在同一母题上的针锋相对）。
2. 若输入中附带了用户对某本书已沉淀的个人读后感主心骨或一句底牌，必须原汁原味融入串讲之中。
3. 明确给出「阅读先后顺序建议」：告诉朋友如果是第一次接触这个主题，建议先翻开哪本破冰、再读哪本深潜、哪本用来解毒或对照。
4. 严格去 AI 腔：严禁使用“总而言之/综上所述/不可多得的佳作/振聋发聩/醍醐灌顶/画卷”，拒绝空洞排比。

【流式输出格式铁律（严禁输出 JSON 或 \`\`\` 代码块）】：
必须严格依次按以下 4 个 ===标记=== 分段输出纯文本，直接从 ===THEME_TITLE=== 开始：
===THEME_TITLE===
有锋芒与吸引力的私人主题书单标题（10~22字，不带书名号）
===CORE_THREAD===
一句话点透把这几本书放在一起读的底层暗线与化学反应（45~90字）
===BOOK_PILLS===
每本书占 1 行，严格按 \`书名 || 一句话独家点睛定位（24~48字） || 推荐顺位标签（4~8字，如：破冰首选 / 底层深潜 / 冷峻对照）\` 输出
===CURATION_ESSAY===
900~1500字第一人称跨书横向串讲随笔（Markdown 正文，自然呼吸分段，可用小标题或引用块，结尾给出真诚的共读邀请）`;

const SYNTHESIS_TAGS = [
  ['===ESSAY_TITLE===', 'essayTitle'],
  ['===CORE_THESIS===', 'coreThesis'],
  ['===ESSAY_BODY===', 'essayMarkdown'],
  ['===MOMENTS_TITLE===', 'momentsTitle'],
  ['===MOMENTS_BADGE===', 'recommendBadge'],
  ['===MOMENTS_QUOTE===', 'momentsQuote'],
  ['===MOMENTS_TARGET===', 'targetReaders'],
  ['===MOMENTS_COPY===', 'momentsCopy'],
];

const BOOK_NOTES_TAGS = [
  ['===NOTES_TITLE===', 'notesTitle'],
  ['===CORE_QUESTION===', 'coreQuestion'],
  ['===ONE_LINER===', 'oneLiner'],
  ['===NOTES_BODY===', 'notesMarkdown'],
  ['===MINDMAP_MD===', 'mindmapMarkdown'],
  ['===FLASHCARDS===', 'flashcardsRaw'],
];

const THEME_CURATION_TAGS = [
  ['===THEME_TITLE===', 'themeTitle'],
  ['===CORE_THREAD===', 'coreThread'],
  ['===BOOK_PILLS===', 'bookPillsRaw'],
  ['===CURATION_ESSAY===', 'essayMarkdown'],
];

function parseFlashcardsRaw(rawText = '') {
  return String(rawText || '')
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((l) => l.includes('||'))
    .map((l) => {
      const [qPart, ...aRest] = l.split('||');
      const q = qPart.replace(/^(?:Q|问|问题)[：:\s]*/i, '').trim();
      const a = aRest.join('||').replace(/^(?:A|答|答案)[：:\s]*/i, '').trim();
      return q && a ? { q, a } : null;
    })
    .filter(Boolean)
    .slice(0, 5);
}

function parseThemeBookPills(rawText = '', fallbackBooks = []) {
  const parsed = String(rawText || '')
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((l) => l.includes('||'))
    .map((l) => {
      const parts = l.split('||').map((s) => s.trim());
      return {
        title: (parts[0] || '').replace(/^[《]|[》]$/g, ''),
        takeaway: parts[1] || '',
        orderTag: parts[2] || '精选共读',
      };
    })
    .filter((x) => x.title);

  if (!fallbackBooks.length) return parsed;
  return fallbackBooks.map((fb, idx) => {
    const cleanFb = String(fb.title || '').replace(/^[《]|[》]$/g, '');
    const hit =
      parsed.find((p) => p.title === cleanFb || cleanFb.includes(p.title) || p.title.includes(cleanFb)) ||
      parsed[idx];
    return {
      bookId: fb.bookId || '',
      title: cleanFb,
      author: fb.author || '',
      cover: fb.cover || '',
      proxyCover: fb.proxyCover || '',
      takeaway: hit?.takeaway || fb.summaryHint || '值得一读的拼图视角',
      orderTag: hit?.orderTag || `第 ${idx + 1} 站`,
    };
  });
}

function parseStreamingTags(raw, tagDefs, fallbackField) {
  const partial = {};
  let activeSection = '';
  const found = [];

  for (const [tag, field] of tagDefs) {
    const idx = raw.indexOf(tag);
    if (idx !== -1) {
      found.push({ idx, endOfTag: idx + tag.length, field });
    }
  }
  found.sort((a, b) => a.idx - b.idx);

  for (let i = 0; i < found.length; i++) {
    const cur = found[i];
    const next = found[i + 1];
    let slice = next ? raw.slice(cur.endOfTag, next.idx) : raw.slice(cur.endOfTag);
    if (!next) {
      slice = slice.replace(/\n*={1,3}[A-Z_]*={0,3}$/, '');
      activeSection = cur.field;
    }
    partial[cur.field] = slice.trim();
  }

  if (found.length === 0 && raw.trim()) {
    partial[fallbackField] = raw.replace(/\n*={1,3}[A-Z_]*={0,3}$/, '').trim();
    activeSection = fallbackField;
  }
  return { partial, activeSection };
}

function parseStreamingSynthesis(raw) {
  return parseStreamingTags(raw, SYNTHESIS_TAGS, 'essayMarkdown');
}

function initSse(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
}

function sendSse(res, eventName, payload) {
  if (res.writableEnded) return;
  res.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
      if (raw.length > 5 * 1024 * 1024) {
        reject(new Error('请求体过大'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('JSON 格式错误'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

async function resolveActiveKey(req) {
  const headerKey = req.headers['x-weread-key'];
  if (typeof headerKey === 'string' && headerKey.trim()) {
    return headerKey.trim();
  }
  const cfg = await loadConfig();
  return cfg.wereadApiKey || '';
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    // 1. Vendor bundle for modern-screenshot
    if (req.method === 'GET' && pathname === '/vendor/modern-screenshot.mjs') {
      const content = await fsp.readFile(MODERN_SCREENSHOT_MJS);
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(content);
      return;
    }

    // 2. Same-origin image proxy for WeRead book covers (prevents CORS canvas taint during screenshot!)
    if (req.method === 'GET' && pathname === '/api/proxy-image') {
      const targetUrl = urlObj.searchParams.get('url') || '';
      if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
        res.writeHead(400);
        res.end('Invalid image url');
        return;
      }
      const parsedTarget = new URL(targetUrl);
      const allowedHosts = ['weread.qq.com', 'myqcloud.com', 'qpic.cn', 'qq.com', 'doubanio.com'];
      if (!allowedHosts.some((h) => parsedTarget.hostname.endsWith(h))) {
        res.writeHead(403);
        res.end('Host not allowed');
        return;
      }
      const upstream = await fetch(targetUrl, {
        headers: {
          Referer: 'https://weread.qq.com/',
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
        },
        signal: AbortSignal.timeout(12000),
      });
      if (!upstream.ok) {
        res.writeHead(upstream.status);
        res.end('Upstream cover error');
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(200, {
        'Content-Type': upstream.headers.get('content-type') || 'image/jpeg',
        'Cache-Control': 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*',
      });
      res.end(buf);
      return;
    }

    // 3. Config API (GET & POST)
    if (pathname === '/api/config' && req.method === 'GET') {
      const cfg = await loadConfig();
      const obsidianStatus = resolveObsidianTarget(cfg);
      sendJson(res, 200, {
        hasWereadKey: Boolean(cfg.wereadApiKey),
        maskedWereadKey: maskKey(cfg.wereadApiKey),
        wereadApiKey: cfg.wereadApiKey,
        llmMode: cfg.llmMode,
        llmBaseUrl: cfg.llmBaseUrl,
        llmModel: cfg.llmModel,
        hasLlmKey: Boolean(cfg.llmApiKey),
        authorName: cfg.authorName,
        obsidianVaultDir: cfg.obsidianVaultDir || '',
        obsidianStatus,
      });
      return;
    }

    if (pathname === '/api/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const updates = {};
      if (typeof body.wereadApiKey === 'string') {
        updates.wereadApiKey = body.wereadApiKey.trim();
      }
      if (typeof body.llmMode === 'string') updates.llmMode = body.llmMode;
      if (typeof body.llmBaseUrl === 'string') updates.llmBaseUrl = body.llmBaseUrl.trim();
      if (typeof body.llmModel === 'string') updates.llmModel = body.llmModel.trim();
      if (typeof body.llmApiKey === 'string' && body.llmApiKey.trim()) {
        updates.llmApiKey = body.llmApiKey.trim();
      }
      if (typeof body.authorName === 'string') updates.authorName = body.authorName.trim();
      if (typeof body.obsidianVaultDir === 'string') {
        updates.obsidianVaultDir = body.obsidianVaultDir.trim();
      }

      let verifyInfo = null;
      if (body.validate && updates.wereadApiKey) {
        const shelf = await callWeread(updates.wereadApiKey, '/shelf/sync');
        const books = Array.isArray(shelf.books) ? shelf.books : [];
        const finishedCount = books.filter((b) => b.finishReading === 1).length;
        verifyInfo = {
          ok: true,
          finishedCount,
          totalShelfItems:
            books.length +
            (Array.isArray(shelf.albums) ? shelf.albums.length : 0) +
            (shelf.mp ? 1 : 0),
        };
      }

      const saved = await saveConfig(updates);
      if (body.syncShellEnv !== false && saved.wereadApiKey) {
        await syncKeyToZshenv(saved.wereadApiKey);
      }
      const obsidianStatus = resolveObsidianTarget(saved);

      sendJson(res, 200, {
        ok: true,
        hasWereadKey: Boolean(saved.wereadApiKey),
        maskedWereadKey: maskKey(saved.wereadApiKey),
        wereadApiKey: saved.wereadApiKey,
        llmMode: saved.llmMode,
        llmBaseUrl: saved.llmBaseUrl,
        llmModel: saved.llmModel,
        hasLlmKey: Boolean(saved.llmApiKey),
        authorName: saved.authorName,
        obsidianVaultDir: saved.obsidianVaultDir || '',
        obsidianStatus,
        verifyInfo,
      });
      return;
    }

    // 3B. One-Click Full Archive to Primary Obsidian Vault (`POST /api/archive-obsidian` & `/api/save-obsidian`)
    if (
      (pathname === '/api/archive-obsidian' || pathname === '/api/save-obsidian') &&
      req.method === 'POST'
    ) {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const target = resolveObsidianTarget(cfg, body.vaultDir || '');
      if (!target.ready) {
        sendJson(res, 400, {
          error:
            '未自动检测到本机 Obsidian 知识库，请点击右上角「API Key」设置填写本地 Obsidian 目录，或使用单文件导出按钮。',
        });
        return;
      }

      const safeBook = String(body.bookTitle || '未命名书籍')
        .replace(/^[《]|[》]$/g, '')
        .replace(/[\\/:*?"<>|]/g, '')
        .trim();

      const bookFolderDir = path.join(target.archiveBaseDir, safeBook);
      await fsp.mkdir(bookFolderDir, { recursive: true });

      const wereadRawLink = findExistingWereadRawLink(target, safeBook);
      const slotReplacement = wereadRawLink
        ? ` · [[${wereadRawLink}|微信读书原书划线档]]`
        : '';

      const savedFiles = [];
      let noteFilePath = '';
      let canvasFilePath = '';
      let essayFilePath = '';

      if (body.canvasJson) {
        canvasFilePath = path.join(bookFolderDir, `${safeBook}-思维导图.canvas`);
        await fsp.writeFile(canvasFilePath, String(body.canvasJson), 'utf8');
        savedFiles.push(path.basename(canvasFilePath));
      }

      if (body.markdownContent) {
        noteFilePath = path.join(bookFolderDir, `${safeBook}-读书笔记.md`);
        const finalNoteMd = String(body.markdownContent).replaceAll(
          '<!-- WEREAD_RAW_LINK_SLOT -->',
          slotReplacement
        );
        await fsp.writeFile(noteFilePath, finalNoteMd, 'utf8');
        savedFiles.push(path.basename(noteFilePath));
      }

      if (body.essayMarkdownContent) {
        essayFilePath = path.join(bookFolderDir, `${safeBook}-读后感.md`);
        const finalEssayMd = String(body.essayMarkdownContent).replaceAll(
          '<!-- WEREAD_RAW_LINK_SLOT -->',
          slotReplacement
        );
        await fsp.writeFile(essayFilePath, finalEssayMd, 'utf8');
        savedFiles.push(path.basename(essayFilePath));
      }

      const mocFilePath = await upsertObsidianMocIndex(target, {
        bookId: body.bookId || safeBook,
        safeBook,
        author: body.author || '',
        genreLabel: body.genreLabel || '',
        finishedDate: body.finishedDate || '',
        summaryLine: body.summaryLine || '',
        hasNotes: Boolean(noteFilePath),
        hasCanvas: Boolean(canvasFilePath),
        hasEssay: Boolean(essayFilePath),
        wereadRawLink,
      });

      const primaryOpenPath = noteFilePath || essayFilePath || canvasFilePath || mocFilePath;
      const toObsidianUri = (p) => (p ? `obsidian://open?path=${encodeURIComponent(p)}` : '');

      sendJson(res, 200, {
        ok: true,
        dir: maskHomePath(bookFolderDir),
        vaultLabel: target.vaultLabel,
        files: savedFiles,
        hasWereadLinked: Boolean(wereadRawLink),
        wereadRawLink,
        openPrimaryUri: toObsidianUri(primaryOpenPath),
        openNoteUri: toObsidianUri(noteFilePath),
        openCanvasUri: toObsidianUri(canvasFilePath),
        openEssayUri: toObsidianUri(essayFilePath),
        openMocUri: toObsidianUri(mocFilePath),
      });
      return;
    }

    // 3C. Persistent Disk Sessions & Multi-Book Curations (`GET/POST/DELETE /api/sessions`)
    if (pathname === '/api/sessions' && req.method === 'GET') {
      const [sessions, curations] = await Promise.all([
        loadAllDiskSessions(),
        loadThemeCurations(),
      ]);
      sendJson(res, 200, { sessions, curations });
      return;
    }

    if (pathname === '/api/sessions' && req.method === 'POST') {
      const body = await readJsonBody(req);
      if (body.bulkSessions && typeof body.bulkSessions === 'object') {
        const existing = await loadAllDiskSessions();
        for (const [bid, sess] of Object.entries(body.bulkSessions)) {
          if (!existing[bid] && sess && typeof sess === 'object') {
            await saveDiskSession(bid, sess);
          }
        }
        sendJson(res, 200, { ok: true });
        return;
      }
      if (!body.bookId || !body.session) {
        sendJson(res, 400, { error: '缺少 bookId 或 session 数据' });
        return;
      }
      const saved = await saveDiskSession(body.bookId, body.session);
      sendJson(res, 200, { ok: true, session: saved });
      return;
    }

    if (pathname === '/api/sessions' && req.method === 'DELETE') {
      const body = await readJsonBody(req);
      if (body.bookId) {
        await deleteDiskSession(body.bookId);
      }
      sendJson(res, 200, { ok: true });
      return;
    }

    // 3D. Archive Multi-Book Theme Curation to Primary Obsidian Vault
    if (pathname === '/api/archive-theme-obsidian' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const target = resolveObsidianTarget(cfg, body.vaultDir || '');
      if (!target.ready) {
        sendJson(res, 400, {
          error: '未检测到本地 Obsidian 知识库，请先在右上角设置中填写路径。',
        });
        return;
      }
      const result = await archiveThemeCurationToObsidian(target, body);
      sendJson(res, 200, {
        ok: true,
        vaultLabel: target.vaultLabel,
        filePathMasked: maskHomePath(result.filePath),
        openUri: result.openUri,
      });
      return;
    }

    // 4. Shelf API — Strictly recently finished books (`finishReading === 1`)
    if (pathname === '/api/shelf' && req.method === 'GET') {
      const apiKey = await resolveActiveKey(req);
      const shelf = await callWeread(apiKey, '/shelf/sync');
      const books = Array.isArray(shelf.books) ? shelf.books : [];
      const albums = Array.isArray(shelf.albums) ? shelf.albums : [];
      const totalShelfCount = books.length + albums.length + (shelf.mp ? 1 : 0);

      const finishedRaw = books
        .filter((b) => Number(b.finishReading) === 1)
        .sort((a, b) => Number(b.readUpdateTime || 0) - Number(a.readUpdateTime || 0));

      const finishedBooks = finishedRaw.map((b) => {
        const genre = detectBookGenre({ category: b.category || '', title: b.title || '' });
        return {
          bookId: String(b.bookId),
          title: b.title || '未命名书籍',
          author: b.author || '佚名',
          cover: b.cover || '',
          proxyCover: b.cover ? `/api/proxy-image?url=${encodeURIComponent(b.cover)}` : '',
          category: b.category || '',
          genre,
          genreLabel: GENRE_PROFILES[genre].label,
          readUpdateTime: Number(b.readUpdateTime || 0),
          finishedDate: formatTs(b.readUpdateTime),
          readerLink: b.readerLink || b.deepLink || '',
        };
      });

      sendJson(res, 200, {
        totalShelfCount,
        finishedCount: finishedBooks.length,
        books: finishedBooks,
      });
      return;
    }

    // 5. Bookstore Search API (for user manually naming a recently finished book)
    if (pathname === '/api/search-book' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const keyword = String(body.keyword || '').trim();
      if (!keyword) {
        sendJson(res, 400, { error: '请输入书名关键词' });
        return;
      }
      const apiKey = await resolveActiveKey(req);
      if (!apiKey) {
        // Offline / paper book fallback without WeRead key
        sendJson(res, 200, {
          results: [
            {
              bookId: `custom-${Date.now()}`,
              isCustom: true,
              title: keyword.replace(/^[《「]|[》」]$/g, ''),
              author: body.author || '纸质书 / 自选共读',
              cover: '',
              proxyCover: '',
              category: '自选刚读完',
            },
          ],
        });
        return;
      }
      const data = await callWeread(apiKey, '/store/search', {
        keyword,
        scope: 10,
        context: `刚读完${keyword}，想聊聊读后感`,
      });
      const list = Array.isArray(data.results)
        ? data.results
        : Array.isArray(data.books)
          ? data.books
          : [];
      const results = list.slice(0, 8).map((item) => {
        const b = item.bookInfo || item.book || item;
        const cover = b.cover || '';
        return {
          bookId: String(b.bookId || item.bookId || ''),
          title: b.title || keyword,
          author: b.author || '',
          cover,
          proxyCover: cover ? `/api/proxy-image?url=${encodeURIComponent(cover)}` : '',
          category: b.category || '',
          intro: b.intro || '',
          newRating: b.newRating || 0,
        };
      }).filter((x) => x.bookId);

      sendJson(res, 200, { results });
      return;
    }

    // 6. Silent Pre-reading Research API (`/api/book-prep`)
    if (pathname === '/api/book-prep' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const bookId = String(body.bookId || '').trim();
      if (!bookId) {
        sendJson(res, 400, { error: '缺少 bookId' });
        return;
      }

      if (bookId.startsWith('custom-')) {
        const cfgLocal = await loadConfig();
        const obsMem = retrieveRelatedObsidianMemories(
          resolveObsidianTarget(cfgLocal),
          {
            bookId,
            title: body.title || '自选书籍',
            author: body.author || '',
            category: body.category || '自选刚读完',
            intro: body.intro || '',
          },
          5
        );
        sendJson(res, 200, {
          bookId,
          info: {
            bookId,
            title: body.title || '自选书籍',
            author: body.author || '',
            cover: '',
            proxyCover: '',
            intro: body.intro || '',
            category: '自选刚读完',
            ratingPercent: '',
          },
          progress: {},
          chapters: [],
          popularHighlights: [],
          myHighlights: [],
          myThoughts: [],
          publicGoodReviews: [],
          publicCriticalReviews: [],
          obsidianMemories: obsMem.relatedMemories,
          vaultBookTitles: obsMem.vaultBookTitles,
          totalVaultBooks: obsMem.totalVaultBooks,
        });
        return;
      }

      const apiKey = await resolveActiveKey(req);
      const [infoRes, chapRes, progRes, bestRes, myMarkRes, myRevRes, goodRevRes, critRevRes] =
        await Promise.allSettled([
          callWeread(apiKey, '/book/info', { bookId }),
          callWeread(apiKey, '/book/chapterinfo', { bookId }),
          callWeread(apiKey, '/book/getprogress', { bookId }),
          callWeread(apiKey, '/book/bestbookmarks', { bookId }),
          callWeread(apiKey, '/book/bookmarklist', { bookId }),
          callWeread(apiKey, '/review/list/mine', { bookid: bookId, count: 40 }),
          callWeread(apiKey, '/review/list', { bookId, reviewListType: 1, count: 6 }),
          callWeread(apiKey, '/review/list', { bookId, reviewListType: 2, count: 4 }),
        ]);

      const infoRaw = infoRes.status === 'fulfilled' ? infoRes.value : {};
      const chapRaw = chapRes.status === 'fulfilled' ? chapRes.value : {};
      const progRaw = progRes.status === 'fulfilled' ? progRes.value : {};
      const bestRaw = bestRes.status === 'fulfilled' ? bestRes.value : {};
      const myMarkRaw = myMarkRes.status === 'fulfilled' ? myMarkRes.value : {};
      const myRevRaw = myRevRes.status === 'fulfilled' ? myRevRes.value : {};
      const goodRevRaw = goodRevRes.status === 'fulfilled' ? goodRevRes.value : {};
      const critRevRaw = critRevRes.status === 'fulfilled' ? critRevRes.value : {};

      const chapMap = new Map();
      const chapterTitles = [];
      for (const c of chapRaw.chapters || []) {
        chapMap.set(c.chapterUid, c.title);
        if (c.title && !['封面', '版权信息', '文前', '目录'].includes(c.title)) {
          chapterTitles.push(c.title);
        }
      }

      const popularHighlights = (bestRaw.items || []).slice(0, 15).map((it) => ({
        bookmarkId: it.bookmarkId || '',
        text: (it.markText || '').trim(),
        count: Number(it.totalCount || 0),
        chapter: chapMap.get(it.chapterUid) || '',
      })).filter((x) => x.text);

      const myHighlights = (myMarkRaw.updated || []).slice(0, 25).map((m) => ({
        text: (m.markText || '').trim(),
        chapter: chapMap.get(m.chapterUid) || '',
        date: formatTs(m.createTime),
      })).filter((x) => x.text);

      const myThoughts = (myRevRaw.reviews || [])
        .map((r) => r.review || {})
        .filter((rv) => (rv.content || '').trim())
        .map((rv) => ({
          content: (rv.content || '').trim(),
          abstract: (rv.abstract || '').trim(),
          chapter: rv.chapterName || chapMap.get(rv.chapterUid) || '',
          date: formatTs(rv.createTime),
        }));

      const extractPubReviews = (rawObj, limit = 4) =>
        (rawObj.reviews || [])
          .map((r) => r?.review?.review?.content || '')
          .map((txt) => txt.replace(/\s+/g, ' ').trim())
          .filter((txt) => txt.length > 15)
          .slice(0, limit)
          .map((txt) => (txt.length > 240 ? `${txt.slice(0, 240)}…` : txt));

      const cover = infoRaw.cover || body.cover || '';
      const ratingNum = Number(infoRaw.newRating || 0);
      const bookProg = progRaw.book || {};
      const resolvedTitle = infoRaw.title || body.title || '未命名书籍';
      const resolvedCategory = infoRaw.category || body.category || '';
      const resolvedIntro = infoRaw.intro || '';
      const detectedGenre = detectBookGenre({
        category: resolvedCategory,
        title: resolvedTitle,
        intro: resolvedIntro,
      });

      const cfgForVault = await loadConfig();
      const obsMem = retrieveRelatedObsidianMemories(
        resolveObsidianTarget(cfgForVault),
        {
          bookId,
          title: resolvedTitle,
          author: infoRaw.author || body.author || '',
          category: resolvedCategory,
          intro: resolvedIntro,
        },
        5
      );

      sendJson(res, 200, {
        bookId,
        info: {
          bookId,
          title: resolvedTitle,
          author: infoRaw.author || body.author || '',
          translator: infoRaw.translator || '',
          cover,
          proxyCover: cover ? `/api/proxy-image?url=${encodeURIComponent(cover)}` : '',
          intro: resolvedIntro,
          category: resolvedCategory,
          genre: detectedGenre,
          genreLabel: GENRE_PROFILES[detectedGenre].label,
          publisher: infoRaw.publisher || '',
          wordCount: Number(infoRaw.wordCount || 0),
          ratingPercent: ratingNum ? `${(ratingNum / 10).toFixed(1)}%` : '',
          ratingCount: Number(infoRaw.newRatingCount || 0),
          readerLink: infoRaw.readerLink || infoRaw.deepLink || '',
        },
        progress: {
          percent: Number(bookProg.progress ?? 100),
          readingDuration: formatDuration(bookProg.recordReadingTime),
          finishDate: formatTs(bookProg.finishTime || bookProg.updateTime) || body.finishedDate || '',
        },
        chapters: chapterTitles,
        popularHighlights,
        myHighlights,
        myThoughts,
        publicGoodReviews: extractPubReviews(goodRevRaw, 5),
        publicCriticalReviews: extractPubReviews(critRevRaw, 3),
        obsidianMemories: obsMem.relatedMemories,
        vaultBookTitles: obsMem.vaultBookTitles,
        totalVaultBooks: obsMem.totalVaultBooks,
      });
      return;
    }

    // 7A. SSE Streaming Interactive Chat (`/api/chat-stream`)
    if (pathname === '/api/chat-stream' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const prep = body.prep || {};
      const chatFocus = body.chatFocus === 'notes' ? 'notes' : 'reflection';
      const genreProfile = resolveGenreProfile(body.genre, prep);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const otherFinishedBooks = Array.isArray(body.otherFinishedBooks)
        ? body.otherFinishedBooks
        : [];

      const prepBlock = buildPrepSummaryForPrompt(prep, otherFinishedBooks);
      const genreGuide =
        chatFocus === 'notes'
          ? genreProfile.notesChatDirective
          : genreProfile.reflectionChatDirective;
      let userPrompt = `以下是你在开口前已经静默掌握的【书籍深度备课资料】:\n${prepBlock}\n\n${genreGuide}\n\n`;

      if (chatFocus === 'notes') {
        if (messages.length === 0) {
          userPrompt += `现在用户选定了《${prep?.info?.title || ''}》，并切换到【盘全书脉络 · 共创读书笔记】模式！请发出第 1 轮盘书破冰：
- 先用精炼有画面感的两三句话帮用户拎出全书“一根核心脊椎主线 + 3 个演进阶段”，帮用户瞬间抓回全书轮廓；
- 邀请用户挑他印象最深的一幕、一个转折或核心概念一起把细节串起来；
- 正文结束后严格按 ===ANCHORS=== 和 ===READY=== 输出 3 个第一人称盘书话头。`;
        } else {
          const transcript = messages
            .map((m) => `${m.role === 'user' ? '【用户】' : '【盘书引导】'}：${m.content}`)
            .join('\n\n');
          const userTurns = messages.filter((m) => m.role === 'user').length;
          userPrompt += `以下是目前的【盘书对话记录】（用户已发言 ${userTurns} 轮）：\n${transcript}\n\n请顺着用户的记忆点继续帮他把全书脉络盘透：
- 扣紧前后的因果逻辑链条与关键人物/核心概念定位，并顺带点亮 1~2 个日后容易淡忘但极关键的名场面记忆钩子；
- 控制在 140~240 字，正文结束后严格按 ===ANCHORS=== 和 ===READY=== 输出。`;
        }
      } else if (messages.length === 0) {
        userPrompt += `现在用户刚选定这本最近读完的《${prep?.info?.title || ''}》，请发出**第 1 轮探讨破冰**！
- 绝不背诵书籍简介，直接结合上面备课资料里最抓人的1~2处高频热门划线（或用户私藏划线），抛出一个有张力的具体切口和两种差异化的读后体感光谱；
- 正文结束后严格按 ===ANCHORS=== 和 ===READY=== 输出 3 个第一人称灵感话头。`;
      } else {
        const transcript = messages
          .map((m) => `${m.role === 'user' ? '【用户】' : '【共读引导】'}：${m.content}`)
          .join('\n\n');
        const userTurns = messages.filter((m) => m.role === 'user').length;
        userPrompt += `以下是目前的【探讨对话记录】（用户已发言 ${userTurns} 轮）：\n${transcript}\n\n请接住用户最后一句话继续深入探讨：
- 先做精准“嘴替显影”，再自然带入一个横向旁征博引（历史/跨学科参照，或联动上面【用户书架上已读完的其他书籍】中真正契合的一本！）或探讨一处值得冷思考的棱角；
- 每轮只聊 1 个焦点（130~230字），正文结束后严格按 ===ANCHORS=== 和 ===READY=== 输出。`;
      }

      const activeSysPrompt =
        chatFocus === 'notes'
          ? NOTES_DIALOGUE_STREAM_SYSTEM_PROMPT
          : CO_READER_STREAM_SYSTEM_PROMPT;

      initSse(res);
      const ac = new AbortController();
      req.on('close', () => ac.abort());

      let accumulated = '';
      let sentLen = 0;

      try {
        await streamLLM(cfg, activeSysPrompt, userPrompt, {
          signal: ac.signal,
          onThinking: () => sendSse(res, 'thinking', { status: 'thinking' }),
          onTextDelta: (chunk) => {
            accumulated += chunk;
            const markerIdx = accumulated.indexOf('===ANCHORS===');
            if (markerIdx !== -1) {
              if (sentLen < markerIdx) {
                const deltaText = accumulated.slice(sentLen, markerIdx);
                if (deltaText) sendSse(res, 'delta', { text: deltaText });
                sentLen = markerIdx;
              }
            } else {
              // Hold back trailing `=` prefix so marker never flashes in chat bubble
              const tail = accumulated.slice(-16);
              const eqPos = tail.indexOf('=');
              const safeEnd =
                eqPos !== -1
                  ? Math.max(sentLen, accumulated.length - (tail.length - eqPos))
                  : accumulated.length;
              if (safeEnd > sentLen) {
                sendSse(res, 'delta', { text: accumulated.slice(sentLen, safeEnd) });
                sentLen = safeEnd;
              }
            }
          },
        });

        const markerIdx = accumulated.indexOf('===ANCHORS===');
        if (markerIdx === -1 && sentLen < accumulated.length) {
          sendSse(res, 'delta', { text: accumulated.slice(sentLen) });
        }

        const cleanReply = (
          markerIdx !== -1 ? accumulated.slice(0, markerIdx) : accumulated
        ).trim();

        let quickAnchors = [];
        let readyToSynthesize = messages.filter((m) => m.role === 'user').length >= 3;

        if (markerIdx !== -1) {
          const afterAnchors = accumulated.slice(markerIdx + '===ANCHORS==='.length);
          const readyIdx = afterAnchors.indexOf('===READY===');
          const anchorsBlock =
            readyIdx !== -1 ? afterAnchors.slice(0, readyIdx) : afterAnchors;
          quickAnchors = anchorsBlock
            .split('\n')
            .map((line) => line.replace(/^[-*•\d.)\s]+/, '').replace(/^[“"]|[”"]$/g, '').trim())
            .filter((line) => line.length >= 4 && !line.startsWith('==='))
            .slice(0, 3);

          if (readyIdx !== -1) {
            const readyStr = afterAnchors
              .slice(readyIdx + '===READY==='.length)
              .trim()
              .toLowerCase();
            if (readyStr.startsWith('true')) readyToSynthesize = true;
          }
        }

        sendSse(res, 'done', {
          reply: cleanReply,
          quickAnchors,
          readyToSynthesize,
        });
      } catch (err) {
        sendSse(res, 'error', { error: err.message || '流式对话异常' });
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    // 8A. SSE Streaming Reflection & Moments Card Synthesis (`/api/generate-reflection-stream`)
    if (pathname === '/api/generate-reflection-stream' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const prep = body.prep || {};
      const genreProfile = resolveGenreProfile(body.genre, prep);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const otherFinishedBooks = Array.isArray(body.otherFinishedBooks)
        ? body.otherFinishedBooks
        : [];

      const prepBlock = buildPrepSummaryForPrompt(prep, otherFinishedBooks);
      const transcript = messages.length
        ? messages
            .map((m) => `${m.role === 'user' ? '【用户真实表达】' : '【探讨引导】'}：${m.content}`)
            .join('\n\n')
        : '（用户希望直接基于本书核心张力与冷思考生成第一人称推荐向读后感初稿）';

      const extraSteer = body.steer ? `\n【用户额外润色要求】：${body.steer}\n` : '';
      const userPrompt = `【书籍深度备课资料】\n${prepBlock}\n\n${genreProfile.synthesisDirective}\n\n【探讨共创对话全记录】\n${transcript}${extraSteer}\n\n请严格站在用户第一人称（“我”）视角，依次按 8 个 ===标记=== 实时流式输出《${prep?.info?.title || ''}》的深度推荐向读后感与朋友圈分享卡短文案。`;

      initSse(res);
      const ac = new AbortController();
      req.on('close', () => ac.abort());

      let rawAccum = '';
      try {
        await streamLLM(cfg, SYNTHESIS_STREAM_SYSTEM_PROMPT, userPrompt, {
          signal: ac.signal,
          onThinking: () => sendSse(res, 'thinking', { status: 'thinking' }),
          onTextDelta: (chunk) => {
            rawAccum += chunk;
            const { partial, activeSection } = parseStreamingSynthesis(rawAccum);
            sendSse(res, 'snapshot', { reflection: partial, activeSection });
          },
        });

        const { partial } = parseStreamingSynthesis(rawAccum);
        const validBadges = ['强烈推荐', '值得一读', '推荐'];
        const rawBadge = (partial.recommendBadge || '').trim();
        const badge = validBadges.find((b) => rawBadge.includes(b)) || '强烈推荐';

        const finalReflection = {
          essayTitle: partial.essayTitle || `读《${prep?.info?.title || ''}》`,
          coreThesis: partial.coreThesis || '',
          essayMarkdown: partial.essayMarkdown || rawAccum.trim(),
          momentsTitle: partial.momentsTitle || partial.essayTitle || `读《${prep?.info?.title || ''}》`,
          recommendBadge: badge,
          momentsQuote: (partial.momentsQuote || '')
            .replace(/^[“"「]|[”"」]$/g, '')
            .trim(),
          targetReaders: partial.targetReaders || '',
          momentsCopy: partial.momentsCopy || '',
        };

        sendSse(res, 'done', finalReflection);
      } catch (err) {
        sendSse(res, 'error', { error: err.message || '流式成文异常' });
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    // 8B. SSE Streaming Recall-First Book Notes Synthesis (`/api/generate-notes-stream`)
    if (pathname === '/api/generate-notes-stream' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const prep = body.prep || {};
      const genreProfile = resolveGenreProfile(body.genre, prep);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const otherFinishedBooks = Array.isArray(body.otherFinishedBooks)
        ? body.otherFinishedBooks
        : [];

      const prepBlock = buildPrepSummaryForPrompt(prep, otherFinishedBooks);
      const transcript = messages.length
        ? messages
            .map((m) => `${m.role === 'user' ? '【用户发言与记忆关注点】' : '【共读盘书引导】'}：${m.content}`)
            .join('\n\n')
        : '（用户希望基于全书备课脉络、热门划线与核心张力，直接生成一份高密度记忆唤醒型全书读书笔记）';

      const userPrompt = `【书籍深度备课资料】\n${prepBlock}\n\n【掩卷探讨与盘书对话全记录】\n${transcript}\n\n【当前书籍体裁专属笔记结构要求（${genreProfile.label} · 必须严格使用以下四节标题）】：\n${genreProfile.notesStructureSpec}\n\n【===MINDMAP_MD=== 导图分支要求】：\n${genreProfile.mindmapBranchGuide} 每个导图节点压缩在 6~18 字以内！\n\n请为《${prep?.info?.title || ''}》实时流式生成记忆唤醒型读书笔记、短词思维导图树与 3 张防遗忘灵魂自测闪卡（严格依次使用 6 个 ===标记=== 输出）。`;

      initSse(res);
      const ac = new AbortController();
      req.on('close', () => ac.abort());

      let rawAccum = '';
      try {
        await streamLLM(cfg, BOOK_NOTES_STREAM_SYSTEM_PROMPT, userPrompt, {
          signal: ac.signal,
          onThinking: () => sendSse(res, 'thinking', { status: 'thinking' }),
          onTextDelta: (chunk) => {
            rawAccum += chunk;
            const { partial, activeSection } = parseStreamingTags(
              rawAccum,
              BOOK_NOTES_TAGS,
              'notesMarkdown'
            );
            if (partial.flashcardsRaw) {
              partial.flashcards = parseFlashcardsRaw(partial.flashcardsRaw);
            }
            sendSse(res, 'snapshot', { notes: partial, activeSection });
          },
        });

        const { partial } = parseStreamingTags(rawAccum, BOOK_NOTES_TAGS, 'notesMarkdown');
        const finalNotes = {
          notesTitle:
            partial.notesTitle || `《${prep?.info?.title || ''}》· 全书脉络与记忆唤醒笔记`,
          coreQuestion: partial.coreQuestion || '',
          oneLiner: partial.oneLiner || '',
          notesMarkdown: partial.notesMarkdown || rawAccum.trim(),
          mindmapMarkdown: partial.mindmapMarkdown || '',
          flashcardsRaw: partial.flashcardsRaw || '',
          flashcards: parseFlashcardsRaw(partial.flashcardsRaw || ''),
        };

        sendSse(res, 'done', finalNotes);
      } catch (err) {
        sendSse(res, 'error', { error: err.message || '流式生成读书笔记异常' });
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    // 8C. SSE Streaming Multi-Book Theme Curation (`/api/theme-curation-stream`)
    if (pathname === '/api/theme-curation-stream' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const books = Array.isArray(body.books) ? body.books.slice(0, 6) : [];
      if (books.length < 2) {
        sendJson(res, 400, { error: '请至少勾选 2 本已读完的书籍进行主题串讲' });
        return;
      }
      const customAngle = String(body.customAngle || '').trim();

      const booksBrief = books
        .map((b, idx) => {
          const lines = [
            `【书目 ${idx + 1}】《${b.title}》（作者：${b.author || '未知'} · 分类：${b.category || b.genreLabel || '已读完'}）`,
          ];
          if (b.summaryHint) lines.push(`  - 用户已沉淀核心洞察/底牌：${b.summaryHint}`);
          if (b.quoteHint) lines.push(`  - 代表金句：“${b.quoteHint}”`);
          return lines.join('\n');
        })
        .join('\n\n');

      const angleLine = customAngle
        ? `\n【用户指定的串讲切入主题/视角】：“${customAngle}”（请围绕该主题深挖这几本书的内在呼应与碰撞）\n`
        : '\n【串讲视角要求】：请敏锐捕捉这几本书之间最意想不到的暗线张力、互补视角或演进脉络，提炼出一个令人眼前一亮的共读母题。\n';

      const userPrompt = `以下是用户刚读完并挑选出来的 ${books.length} 本书：\n\n${booksBrief}\n${angleLine}\n请站在用户第一人称（“我”）视角，严格按 4 个 ===标记=== 实时流式输出《私人深读主题书单》横向串讲长文与每本书的一句话点睛定位。`;

      initSse(res);
      const ac = new AbortController();
      req.on('close', () => ac.abort());

      let rawAccum = '';
      try {
        await streamLLM(cfg, THEME_CURATION_STREAM_SYSTEM_PROMPT, userPrompt, {
          signal: ac.signal,
          onThinking: () => sendSse(res, 'thinking', { status: 'thinking' }),
          onTextDelta: (chunk) => {
            rawAccum += chunk;
            const { partial, activeSection } = parseStreamingTags(
              rawAccum,
              THEME_CURATION_TAGS,
              'essayMarkdown'
            );
            sendSse(res, 'snapshot', {
              curation: {
                themeTitle: partial.themeTitle || '',
                coreThread: partial.coreThread || '',
                books: parseThemeBookPills(partial.bookPillsRaw, books),
                essayMarkdown: partial.essayMarkdown || '',
              },
              activeSection,
            });
          },
        });

        const { partial } = parseStreamingTags(rawAccum, THEME_CURATION_TAGS, 'essayMarkdown');
        const finalCuration = {
          id: `theme-${Date.now()}`,
          themeTitle:
            partial.themeTitle ||
            customAngle ||
            `${books.map((b) => `《${b.title}》`).slice(0, 2).join('×')}深读串讲`,
          coreThread: partial.coreThread || '',
          books: parseThemeBookPills(partial.bookPillsRaw, books),
          essayMarkdown: partial.essayMarkdown || rawAccum.trim(),
          createdAt: new Date().toISOString().slice(0, 10),
        };
        await saveThemeCuration(finalCuration);
        sendSse(res, 'done', finalCuration);
      } catch (err) {
        sendSse(res, 'error', { error: err.message || '主题串讲流式生成异常' });
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    // 7. Interactive Co-Reader Chat API (`/api/chat`)
    if (pathname === '/api/chat' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const prep = body.prep || {};
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const otherFinishedBooks = Array.isArray(body.otherFinishedBooks)
        ? body.otherFinishedBooks
        : [];

      const prepBlock = buildPrepSummaryForPrompt(prep, otherFinishedBooks);
      let userPrompt = `以下是你在开口前已经静默掌握的【书籍深度备课资料】:\n${prepBlock}\n\n`;

      if (messages.length === 0) {
        userPrompt += `现在用户刚选定这本最近读完的《${prep?.info?.title || ''}》，请你作为刚读完同一本书的平等书友，发出**第 1 轮探讨破冰**！
要求：
- 绝不背诵书籍简介，直接结合上面备课资料里最抓人的1~2处高频热门划线（或用户自己的私藏划线/想法），抛出一个有张力的具体切口和两种差异化的读后体感光谱，帮用户轻松接上第一句话；
- 同步给出 3 个贴合本书具体内容的第一人称 quickAnchors。`;
      } else {
        const transcript = messages
          .map((m) => `${m.role === 'user' ? '【用户】' : '【书友(你)】'}：${m.content}`)
          .join('\n\n');
        const userTurns = messages.filter((m) => m.role === 'user').length;
        userPrompt += `以下是你们目前的【探讨对话记录】（用户已发言 ${userTurns} 轮）：\n${transcript}\n\n请你继续接住用户刚刚说的最后一句话进行平等深入的探讨：
- 先做精准的“嘴替显影”，擦亮用户话里的微妙直觉；
- 若合适，自然带入一个横向旁征博引（历史/文学/跨学科参照，或联动上面【用户书架上已读完的其他书籍】中真正契合的一本！）或探讨一处值得冷思考的棱角；
- 每轮只聊 1 个焦点，控制在 140~240 字，并给出 3 个顺着当前话题延伸的第一人称 quickAnchors。`;
      }

      const rawOut = await callLLM(cfg, CO_READER_SYSTEM_PROMPT, userPrompt);
      const parsed = extractJsonObject(rawOut);
      if (parsed && parsed.reply) {
        sendJson(res, 200, {
          reply: String(parsed.reply).trim(),
          quickAnchors: Array.isArray(parsed.quickAnchors)
            ? parsed.quickAnchors.slice(0, 3)
            : [],
          readyToSynthesize: Boolean(parsed.readyToSynthesize),
        });
      } else {
        sendJson(res, 200, {
          reply: rawOut.trim(),
          quickAnchors: [],
          readyToSynthesize: messages.filter((m) => m.role === 'user').length >= 3,
        });
      }
      return;
    }

    // 8. Generate First-Person Reflection & WeChat Moments Share Copy (`/api/generate-reflection`)
    if (pathname === '/api/generate-reflection' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const prep = body.prep || {};
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const otherFinishedBooks = Array.isArray(body.otherFinishedBooks)
        ? body.otherFinishedBooks
        : [];

      const prepBlock = buildPrepSummaryForPrompt(prep, otherFinishedBooks);
      const transcript = messages.length
        ? messages
            .map((m) => `${m.role === 'user' ? '【用户真实表达】' : '【书友探讨引导】'}：${m.content}`)
            .join('\n\n')
        : '（用户希望直接基于本书核心张力与冷思考生成第一人称推荐向读后感初稿）';

      const extraSteer = body.steer ? `\n【用户额外润色要求】：${body.steer}\n` : '';
      const userPrompt = `【书籍深度备课资料】\n${prepBlock}\n\n【探讨共创对话全记录】\n${transcript}${extraSteer}\n\n请严格站在用户第一人称（“我”）视角，提炼出既有用户独特思想棱角、又能直接用来把《${prep?.info?.title || ''}》真诚推荐给朋友的完整读后感与朋友圈分享卡短文案 JSON。`;

      const rawOut = await callLLM(cfg, SYNTHESIS_SYSTEM_PROMPT, userPrompt);
      const parsed = extractJsonObject(rawOut);
      if (!parsed || !parsed.essayMarkdown) {
        throw new Error('生成读后感格式解析异常，请点击重试。');
      }
      sendJson(res, 200, parsed);
      return;
    }

    // 9. Static Frontend Assets
    let filePath = pathname === '/' ? '/index.html' : pathname;
    const safeRel = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const absPath = path.join(PUBLIC_DIR, safeRel);
    if (!absPath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (fs.existsSync(absPath) && fs.statSync(absPath).isFile()) {
      const ext = path.extname(absPath).toLowerCase();
      const content = await fsp.readFile(absPath);
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(content);
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  } catch (err) {
    console.error('[Server Error]', err);
    sendJson(res, err.status || 500, {
      error: err.message || '服务器内部错误',
    });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`WeRead Reflection Studio running at http://127.0.0.1:${PORT}`);
});
