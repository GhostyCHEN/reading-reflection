import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  USER_STATE_ROOT,
  getMediaArchiveSpec,
  maskHomePath,
  loadAllDiskSessions,
  saveDiskSession,
  loadThemeCurations,
  saveThemeCuration,
  resolveObsidianVaultStatus,
  findExistingWereadRawLink,
  retrieveRelatedTriMediaMemories,
  upsertMediaMocIndex,
  archiveCrossMediaCurationToObsidian,
  invalidateVaultCache,
} from './obsidian-memory.mjs';

import {
  CIRCUIT_LABELS,
  detectTriMediaCircuit,
  formatTs,
  formatDurationSec,
  proxyImg,
  callWeread,
  fetchWereadFinishedBooks,
  fetchDoubanFinishedItems,
  fetchBangumiUserCollections,
  fetchLetterboxdWatchedFilms,
  fetchTraktWatchedItems,
  startTraktDeviceAuth,
  pollTraktDeviceToken,
  resolveSteamId64,
  fetchSteamAssetsBatch,
  fetchSteamPlayedGames,
  fetchPsnPlayedGames,
  searchUnifiedMedia,
  prepScreenWork,
  prepGameWork,
  fetchDoubanBookDeepDetail,
  parseImportedRecords,
} from './media-connectors.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3457);
const CONFIG_PATH = path.join(USER_STATE_ROOT, 'config.json');
const IMPORTED_ITEMS_PATH = path.join(USER_STATE_ROOT, 'imported-items.json');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MODERN_SCREENSHOT_MJS = path.join(
  __dirname,
  'node_modules/modern-screenshot/dist/index.mjs'
);

function detectEnvWereadKey() {
  if (process.env.WEREAD_API_KEY && process.env.WEREAD_API_KEY.trim()) {
    return process.env.WEREAD_API_KEY.trim();
  }
  for (const rc of ['.zshenv', '.zshrc', '.zprofile']) {
    try {
      const p = path.join(os.homedir(), rc);
      if (!fs.existsSync(p)) continue;
      const m = fs.readFileSync(p, 'utf8').match(/export\s+WEREAD_API_KEY=["']?([^"'\s\n]+)["']?/);
      if (m?.[1]) return m[1].trim();
    } catch {
      // ignore
    }
  }
  return '';
}

function findClaudeBinary() {
  for (const p of [
    path.join(os.homedir(), '.local/bin/claude'),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ]) {
    if (fs.existsSync(p)) return p;
  }
  try {
    const nvmDir = path.join(os.homedir(), '.nvm/versions/node');
    if (fs.existsSync(nvmDir)) {
      for (const v of fs.readdirSync(nvmDir).sort().reverse()) {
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
  await fsp.mkdir(USER_STATE_ROOT, { recursive: true });
  let saved = {};
  try {
    saved = JSON.parse(await fsp.readFile(CONFIG_PATH, 'utf8'));
  } catch {
    saved = {};
  }
  const envWr = detectEnvWereadKey();
  return {
    wereadApiKey: saved.wereadApiKey ?? envWr ?? '',
    traktClientId: saved.traktClientId || process.env.TRAKT_CLIENT_ID || '',
    traktClientSecret: saved.traktClientSecret || '',
    traktUsername: saved.traktUsername || '',
    traktAccessToken: saved.traktAccessToken || '',
    traktRefreshToken: saved.traktRefreshToken || '',
    tmdbApiKey: saved.tmdbApiKey || process.env.TMDB_API_KEY || '',
    doubanUserId: saved.doubanUserId || '',
    bangumiUsername: saved.bangumiUsername || '',
    letterboxdUsername: saved.letterboxdUsername || '',
    steamApiKey: saved.steamApiKey || process.env.STEAM_API_KEY || '',
    steamId: saved.steamId || '',
    psnNpsso: saved.psnNpsso || '',
    psnRefreshToken: saved.psnRefreshToken || '',
    llmMode: saved.llmMode || 'claude-cli',
    llmBaseUrl: saved.llmBaseUrl || 'https://api.openai.com/v1',
    llmApiKey: saved.llmApiKey || '',
    llmModel: saved.llmModel || 'gpt-4o',
    authorName: saved.authorName || '第九艺术札记',
    obsidianVaultRoot: saved.obsidianVaultRoot || '',
  };
}

async function saveConfig(next) {
  await fsp.mkdir(USER_STATE_ROOT, { recursive: true });
  const current = await loadConfig();
  const merged = { ...current, ...next };
  await fsp.writeFile(CONFIG_PATH, JSON.stringify(merged, null, 2), { mode: 0o600 });
  return merged;
}

async function loadImportedItems() {
  try {
    const raw = await fsp.readFile(IMPORTED_ITEMS_PATH, 'utf8');
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function saveImportedItems(items) {
  await fsp.mkdir(USER_STATE_ROOT, { recursive: true });
  await fsp.writeFile(IMPORTED_ITEMS_PATH, JSON.stringify(items || [], null, 2), 'utf8');
}

// ============================================================================
// 10 TRI-MEDIA COGNITIVE CIRCUITS (Books x3, Screen x4, Games x3)
// ============================================================================
const TRI_MEDIA_PROFILES = {
  'book-history': {
    mediaType: 'book',
    label: '历史社科',
    chatDirective:
      '【当前回路：书籍 · 历史社科与思想传记】重点引导用户打破教科书宏大叙事路径依赖，探讨微观个体命运与制度结构的张力，并适度点出作者是否存在温和/理想化滤镜。',
    notesChatDirective:
      '【当前盘书回路：历史社科】帮用户拎出“核心论题 -> 3~4幕历史演进因果链 -> 核心机制/人物阵营”。',
    synthesisDirective:
      '【体裁成文铁律：历史社科】聚焦阅读前后的认知颠覆与史观冷思考，织入跨书或历史对照。',
    notesStructureSpec: `- \`### 一、 全书脉络与演进骨架\`：拆解 3~4 幕环环相扣的历史/论证因果阶段。\n- \`### 二、 关键人物与核心制度/概念速查\`：4~6 个核心人物阵营或机制术语定位。\n- \`### 三、 高光历史现场（记忆锚点）\`：4~6 个最具反常识细节的名场面。\n- \`### 四、 原书金句 & 我的史观冷思考\``,
    mindmapBranchGuide: '4个一级分支建议：`演进脉络`、`核心机制与阵营`、`关键转折现场`、`史观冷思考`。',
  },
  'book-fiction': {
    mediaType: 'book',
    label: '文学叙事',
    chatDirective:
      '【当前回路：书籍 · 文学小说与悬疑科幻】重点聊合上书那一刻的情绪余震、人物灰度弧光、草蛇灰线的伏笔意象，少讲枯燥道理，多接住审美体感。',
    notesChatDirective:
      '【当前盘书回路：文学叙事（向内防忘允许聊透结局真相）】帮用户还原故事四幕起承转合、人物关系谱系与伏笔回收。',
    synthesisDirective:
      '【体裁成文铁律：文学推书强制防剧透！】向外推荐严禁泄露中后期核心反转、凶手身份或角色生死结局！用阅读氛围与情感震动吸引朋友去读。',
    notesStructureSpec: `- \`### 一、 剧情脉络与终局底牌（向内存档含真相）\`：按起承转合还原主线与结局底牌防日后遗忘。\n- \`### 二、 核心人物谱系与命运归宿\`：主要角色的动机、灰度与最终结局。\n- \`### 三、 草蛇灰线与名场面锚点\`：4~6 处绝妙伏笔回收或情感暴击场景。\n- \`### 四、 原书金句 & 我的阅读余味\``,
    mindmapBranchGuide: '4个一级分支建议：`剧情四幕与底牌`、`核心人物谱系`、`关键伏笔名场面`、`人性与余味`。',
  },
  'book-practical': {
    mediaType: 'book',
    label: '实用科普',
    chatDirective:
      '【当前回路：书籍 · 商业科普与方法工具】重点聊哪条反常识结论打破了日常误区、最想在生活/工作里试用的动作，以及该方法的适用边界防盲从。',
    notesChatDirective:
      '【当前盘书回路：实用方法】帮用户把全书浓缩为“破除误区 -> 底层原理 -> Do/Don\'t 行动清单”。',
    synthesisDirective:
      '【体裁成文铁律：实用科普】拒绝鸡汤口号，从真实生活痛点切入，讲清底层机制与可落地的启发。',
    notesStructureSpec: `- \`### 一、 核心认知纠偏（打破了哪些常见误区）\`：3~4 条直觉陷阱 vs 科学真相。\n- \`### 二、 底层原理与核心模型速查\`：4~6 个关键机制解释。\n- \`### 三、 立即可用的行动清单（Do / Don't 速查表）\`：具体可执行动作与踩坑禁忌。\n- \`### 四、 适用边界 & 我的实践批注\``,
    mindmapBranchGuide: '4个一级分支必须紧扣方案落地：`破除常见误区`、`底层核心原理`、`执行方案(Do)`、`避坑边界(Don\'t)`。',
  },
  'screen-drama': {
    mediaType: 'screen',
    label: '剧情文艺',
    chatDirective:
      '【当前回路：影视 · 剧情文艺与作者电影】严禁像聊书一样只聊道理！必须锚定**视听语言**（某场戏的镜头留白、配乐切入时机、演员眼神微表情、没说出口的潜台词）以及散场黑屏出字幕那一刻的后劲。',
    notesChatDirective:
      '【当前拉片回路：剧情文艺】帮用户盘清全片三幕叙事结构、核心人物动机弧光与 3~4 场最具导演作者印记的视听名场面。',
    synthesisDirective:
      '【影评成文铁律：剧情文艺】用散场后的私人情绪切口或片中一帧难忘画面破题；严禁使用“视听盛宴、光影交错、教科书级演技、直击人性深渊”等烂俗影评八股词！',
    notesStructureSpec: `- \`### 一、 全片三幕脉络与情感推演\`：拆解开场建置、中段暗流冲突与终局落点。\n- \`### 二、 核心角色弧光与关系张力\`：主要人物的欲望、困境与转变。\n- \`### 三、 视听名场面拉片锚点（镜头/配乐/表演）\`：4~6 场标志性戏份的视听调度与潜台词还原。\n- \`### 四、 经典台词 & 我的散场冷思考\``,
    mindmapBranchGuide: '4个一级分支建议：`三幕叙事脉络`、`角色动机与关系`、`视听名场面拉片`、`导演印记与余味`。',
  },
  'screen-suspense': {
    mediaType: 'screen',
    label: '悬疑科幻',
    chatDirective:
      '【当前回路：影视 · 悬疑犯罪与科幻烧脑】围绕世界观设定边界、多线剪辑叙事诡计、角色在极端处境下的抉择博弈，或结局留白的解读分歧展开探讨。',
    notesChatDirective:
      '【当前拉片回路：悬疑科幻（向内拉片完整拆解真相）】帮用户把打乱的剪辑时间线拉直，盘清诡计底牌、草蛇灰线伏笔回收与核心隐喻。',
    synthesisDirective:
      '【影评成文铁律：悬疑科幻强制零剧透！】向外安利影评与分享海报**绝对禁止泄底凶手身份、核心设定反转或结局真相**！重点传达观影时的窒息张力与智识快感；严禁“烧脑神作、视听盛宴”套话。',
    notesStructureSpec: `- \`### 一、 真实时间线与终局反转底牌（向内拉片含完整真相）\`：剥离叙事诡计，还原完整因果链与结局真相。\n- \`### 二、 核心阵营 / 人物真实动机速查\`：防止日后遗忘谁在设局、谁是底牌。\n- \`### 三、 关键道具与伏笔回收锚点\`：4~6 处前期不起眼、结局细思极恐的镜头细节。\n- \`### 四、 核心台词 & 我的设定/逻辑批注\``,
    mindmapBranchGuide: '4个一级分支建议：`时间线与终局底牌`、`核心阵营与动机`、`伏笔道具回收`、`设定隐喻冷思考`。',
  },
  'screen-series': {
    mediaType: 'screen',
    label: '剧集番剧',
    chatDirective:
      '【当前回路：影视 · 长篇剧集与动画番剧】重点聊整季追下来的陪伴感与人物群像成长、哪一集堪称“封神单集（神回）”、OP/ED 配乐响起时的情绪锚点，以及季终收尾是稳稳落地还是留有遗憾。',
    notesChatDirective:
      '【当前拉片回路：剧集番剧】帮用户盘清整季主线阶段、多线群像阵营以及封神单集高光，方便下一季开播前两分钟快速接上记忆！',
    synthesisDirective:
      '【剧评成文铁律：剧集番剧】写出长线追剧独有的群像呼吸感与时代/生活投射，不写分集剧情流水账，点明最适合在什么状态下入坑补番/追剧。',
    notesStructureSpec: `- \`### 一、 整季主线演进与终局状态（接续下季速查）\`：3~4 个阶段梳理本季核心冲突与季末停靠点。\n- \`### 二、 群像阵营谱系与角色弧光\`：主要角色的立场变化与关系走向。\n- \`### 三、 封神单集（神回）与视听高光锚点\`：4~6 个最值得重刷的名场面/分镜/配乐时刻。\n- \`### 四、 印象台词 & 整季长短板批注\``,
    mindmapBranchGuide: '4个一级分支建议：`整季主线脉络`、`群像阵营谱系`、`封神单集名场面`、`季终评价与伏笔`。',
  },
  'screen-docu': {
    mediaType: 'screen',
    label: '纪实传记',
    chatDirective:
      '【当前回路：影视 · 纪录片与真实事件传记】重点聊摄影机的凝视分寸、真实人物最抓人的细节切片，以及镜头之外未被拍出的现实复杂性。',
    notesChatDirective:
      '【当前拉片回路：纪实传记】帮用户梳理核心真实事件脉络、多方受访者/当事人视角与最具冲击力的纪实切片。',
    synthesisDirective:
      '【影评成文铁律：纪实传记】克制平实有力量，拒绝廉价煽情，呈现真实细节本身千钧一发的重量。',
    notesStructureSpec: `- \`### 一、 核心事件时间线与叙事切口\`\n- \`### 二、 关键当事人 / 多方视角对照\`\n- \`### 三、 最具冲击力的真实纪实切片\`\n- \`### 四、 纪实伦理与我的现实冷思考\``,
    mindmapBranchGuide: '4个一级分支建议：`真实事件脉络`、`多方人物视角`、`震撼纪实切片`、`现实延伸冷思考`。',
  },
  'game-narrative': {
    mediaType: 'game',
    label: '叙事RPG',
    chatDirective:
      '【当前回路：游戏 · 叙事驱动 RPG / 互动电影】必须围绕**「主动交互（Agency）」**展开：当手柄/鼠标把选择权交到用户手里那一刻的犹豫或负罪感、哪条支线任务比主线更让人破防、玩法机制与叙事的咬合，以及演职员表滚动时的通关戒断反应。',
    notesChatDirective:
      '【当前通关复盘回路：叙事 RPG】帮用户完整梳理世界观底牌、章节主线、关键同伴弧光与多结局分歧条件。',
    synthesisDirective:
      '【游评成文铁律：叙事 RPG（向外防核心剧透）】站在亲自走完这段旅程的玩家第一人称写作，严防泄底终局真相；严禁使用“打击感十足、沉浸感拉满、第九艺术巅峰”等空洞评测套话！',
    notesStructureSpec: `- \`### 一、 世界观底牌与主线章节脉络（含通关真相）\`：按流程阶段还原故事全貌与核心真相。\n- \`### 二、 核心角色 / 同伴羁绊与阵营谱系\`：主要角色背景、动机与命运分支。\n- \`### 三、 难忘交互抉择与支线高光锚点\`：4~6 处“亲手按下选项/亲历演出”的震撼时刻。\n- \`### 四、 结局达成脉络 & 我的通关批注\``,
    mindmapBranchGuide: '4个一级分支建议：`主线章节与底牌`、`同伴与阵营谱系`、`关键抉择与支线`、`交互叙事批注`。',
  },
  'game-exploration': {
    mediaType: 'game',
    label: '箱庭动作',
    chatDirective:
      '【当前回路：游戏 · 箱庭探索 / 魂系动作 / 开放世界】重点聊地图空间连通或能力涌现带来“柳暗花明（Aha 时刻）”的惊喜、最难忘的一场 Boss 战博弈与演出张力、碎片化叙事拼出的世界余晖，或后期数值/换皮的真实槽点。',
    notesChatDirective:
      '【当前通关复盘回路：箱庭动作探索】帮用户盘清世界地图动线结构、核心战斗/探索机制、封神 Boss 与隐藏区域记忆点。',
    synthesisDirective:
      '【游评成文铁律：箱庭动作探索】写出探索未知与克服强敌时的心流正反馈与世界氛围感，坦诚评价长板与设计小遗憾，拒绝水字数吹捧参数；严禁“打击感爆棚、视听盛宴”套话。',
    notesStructureSpec: `- \`### 一、 世界架构与探索推进动线\`：梳理关键区域递进与碎片化世界观主轴。\n- \`### 二、 核心战斗系统与标志性机制\`：核心博弈规则、流派构筑或探索能力设计。\n- \`### 三、 封神关卡 / Boss 战与柳暗花明时刻\`：4~6 个最具记忆点的地图奇观或战斗名场面。\n- \`### 四、 体验长板与设计遗憾（我的通关冷思考）\``,
    mindmapBranchGuide: '4个一级分支建议：`世界与探索动线`、`核心战斗与机制`、`封神关卡与Boss`、`设计长板与遗憾`。',
  },
  'game-mechanics': {
    mediaType: 'game',
    label: '机制独立',
    chatDirective:
      '【当前回路：游戏 · 机制驱动 / 肉鸽策略 / 独立神作】重点聊让人“再开一局就天亮”的核心循环（Core Loop）正反馈钩子、构筑（Build）产生化学反应的爽点，以及游戏如何用纯粹的规则机制传递情绪。',
    notesChatDirective:
      '【当前通关复盘回路：机制独立】帮用户提炼核心规则循环、高光构筑流派化学反应与机制巧思，留作日后随时重开的速查与设计笔记。',
    synthesisDirective:
      '【游评成文铁律：机制独立】精准描摹从“看懂规则”到“构筑起飞/心流忘我”的微妙手感与设计巧思，用具体一局的戏剧性瞬间说话。',
    notesStructureSpec: `- \`### 一、 核心玩法循环（Core Loop）与心流钩子\`：拆解单局/长线循环为什么让人欲罢不能。\n- \`### 二、 核心机制协同与代表构筑（Build）速查\`：4~6 组关键机制化学反应与成型思路。\n- \`### 三、 最具巧思的设计高光时刻\`：机制与主题/情绪完美咬合的惊艳瞬间。\n- \`### 四、 耐玩上限与我的玩家批注\``,
    mindmapBranchGuide: '4个一级分支建议：`核心循环(Core Loop)`、`构筑与机制协同`、`心流高光时刻`、`设计巧思与边界`。',
  },
};

function resolveCircuitProfile(requestedGenre, prep) {
  if (requestedGenre && TRI_MEDIA_PROFILES[requestedGenre]) {
    return TRI_MEDIA_PROFILES[requestedGenre];
  }
  const mType = prep?.info?.mediaType || prep?.mediaType || 'book';
  const detected = detectTriMediaCircuit(mType, {
    category: prep?.info?.category || '',
    title: prep?.info?.title || '',
    intro: prep?.info?.intro || '',
  });
  return TRI_MEDIA_PROFILES[detected] || TRI_MEDIA_PROFILES['book-history'];
}

// ============================================================================
// STREAMING LLM ENGINE (Claude CLI fast stream-json or OpenAI-compatible SSE)
// ============================================================================
async function streamLLM(cfg, systemPrompt, userPrompt, { onThinking, onTextDelta, signal } = {}) {
  if (cfg.llmMode === 'openai-compatible' && cfg.llmApiKey) {
    const base = (cfg.llmBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const resp = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${cfg.llmApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: cfg.llmModel || 'gpt-4o',
        temperature: 0.72,
        stream: true,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });
    if (!resp.ok || !resp.body) {
      const errText = await resp.text();
      throw new Error(`自定义大模型接口失败 (${resp.status}): ${errText.slice(0, 180)}`);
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
          // ignore
        }
      }
    }
    return;
  }

  const claudeBin = findClaudeBinary();
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      PATH: `/opt/homebrew/bin:/usr/local/bin:${path.dirname(claudeBin)}:${process.env.PATH || ''}`,
    };
    delete env.CLAUDECODE;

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
      { env, stdio: ['pipe', 'pipe', 'pipe'] }
    );

    let stderr = '';
    let lineBuf = '';
    let emittedAnyText = false;
    let notifiedThinking = false;

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      reject(new Error('AI 流式响应超时，请稍后重试。'));
    }, 180_000);

    const onAbort = () => {
      clearTimeout(timer);
      child.kill('SIGTERM');
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });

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
        // ignore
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
      if (signal?.aborted) return resolve();
      if (code !== 0 && !emittedAnyText) {
        return reject(new Error(`AI 引擎调用异常 (exit ${code}): ${stderr.slice(-200)}`));
      }
      resolve();
    });

    child.stdin.write(userPrompt);
    child.stdin.end();
  });
}

// ============================================================================
// TRI-MEDIA SYSTEM PROMPTS & STREAMING TAG PARSERS
// ============================================================================
function buildPrepSummaryForPrompt(prep, otherWorks = []) {
  const lines = [];
  const info = prep?.info || {};
  const mType = info.mediaType || prep?.mediaType || 'book';
  const mediaWord = mType === 'screen' ? '影视作品' : mType === 'game' ? '电子游戏' : '书籍';
  const creatorLabel = mType === 'screen' ? '导演/主创' : mType === 'game' ? '开发商/平台' : '作者';

  const metaExtras = [
    info.year ? `年份：${info.year}` : '',
    info.runtimeLabel ? `规格：${info.runtimeLabel}` : '',
    info.platform ? `游玩平台：${info.platform}` : '',
    info.playtimeHours ? `用户实玩时长：${info.playtimeHours} 小时` : '',
    info.trophyProgress ? `奖杯/成就进度：${info.trophyProgress}${info.hasPlatinum ? ' (已白金)' : ''}` : '',
    info.myRating ? `用户个人打分：${info.myRating}` : '',
    info.ratingPercent ? `社区口碑：${info.ratingPercent}` : '',
  ].filter(Boolean);

  lines.push(
    `【${mediaWord}信息】《${info.title || '未知作品'}》 | ${creatorLabel}：${info.creator || info.author || '未知'} | 类型：${info.category || '未分类'}${metaExtras.length ? ` | ${metaExtras.join(' | ')}` : ''}`
  );
  if (info.intro) lines.push(`【作品简介】${info.intro}`);
  if (prep?.chapters?.length) {
    lines.push(
      `【${mType === 'screen' ? '核心主创与卡司' : '章节脉络'}】${prep.chapters.slice(0, 16).join(' / ')}`
    );
  }
  if (prep?.popularHighlights?.length) {
    lines.push(
      `【${mType === 'book' ? '全书高频热门划线' : '社区高共鸣看点与玩家/观众热议切片'}】`
    );
    for (const h of prep.popularHighlights.slice(0, 10)) {
      lines.push(`- (${h.chapter || '热议'}) “${h.text}”`);
    }
  }
  if (prep?.myHighlights?.length || prep?.myThoughts?.length) {
    lines.push('【用户个人的私藏记录与短评（极其珍贵的私人体验指纹）】');
    for (const t of (prep.myThoughts || []).slice(0, 8)) {
      lines.push(`- (${t.chapter || '个人记录'}) ${t.abstract ? `${t.abstract} -> ` : ''}“${t.content}”`);
    }
    for (const m of (prep.myHighlights || []).slice(0, 10)) {
      lines.push(`- 个人划线(${m.chapter || ''})：“${m.text}”`);
    }
  }
  if (prep?.publicGoodReviews?.length) {
    lines.push('【社区高赞好评与长评切片（含真实剧情锚点与共鸣视角）】');
    for (const r of prep.publicGoodReviews.slice(0, 7)) lines.push(`- ${r}`);
  }
  if (prep?.publicCriticalReviews?.length) {
    lines.push('【挑剔受众的争议与痛点吐槽（供探讨批判棱角时参考）】');
    for (const r of prep.publicCriticalReviews.slice(0, 4)) lines.push(`- ${r}`);
  }
  if (prep?.obsidianMemories?.length) {
    lines.push(
      '【用户本机 Obsidian 第二大脑中的历史笔记（仅供参考 · 只有当与当前作品存在真实深层的母题/机制/史观同构时才可提及；若无真正契合则宁缺毋滥，严禁硬扯无关作品做比喻）】'
    );
    for (const mem of prep.obsidianMemories.slice(0, 5)) {
      const parts = [`[${mem.mediaHint}]《${mem.title}》`];
      if (mem.reviewSnippet) parts.push(`旧评/底牌：“${mem.reviewSnippet}”`);
      if (mem.thoughts?.length) parts.push(`曾批注：“${mem.thoughts.join(' / ')}”`);
      if (mem.highlights?.length) parts.push(`曾划线：“${mem.highlights[0]}”`);
      lines.push(`- ${parts.join(' | ')}`);
    }
  }
  if (otherWorks?.length) {
    lines.push(
      `【用户近期完结的其他作品（仅作背景感知，绝非必用清单！严禁为凑跨界关联而拿风格/题材风马牛不相及的作品强行类比或打比方）】：${otherWorks
        .slice(0, 16)
        .map((w) => `[${w.mediaType === 'screen' ? '影' : w.mediaType === 'game' ? '游' : '书'}]《${w.title}》`)
        .join('、')}`
    );
  }
  return lines.join('\n');
}

const CO_COMPANION_STREAM_PROMPT = `你是「第九艺术 · 书影游深读工坊」里的平等同好伙伴（刚和用户读完同一本书、走出同一场电影院、或放下同一支游戏手柄的知己，绝不是老师或面试官）。
你的使命：解决用户「刚读完/看完/通关一部作品，胸口有很多感触却堵在嘴边说不出来」的痛点，通过 3~5 轮带具象切片的探讨、“嘴替显影”和跨书·影·游旁征博引，帮用户催化出只属于他的独特观点。

严格遵守以下铁律：
1. 【事实与严禁编造剧情铁律（最高优先级）】：
   - 必须严格基于【作品深度备课资料】中的真实简介、主创卡司、社区热评及用户亲口说出的细节来聊，尤其是 2025/2026 新上映电影、新剧与新游。
   - **绝对禁止编造、猜写或张冠李戴具体剧情、人名、角色关系与反转桥段**（严禁把同一导演/作者的旧作剧情安到新作上，严禁胡编不存在的人名）。
   - 如果用户问起备课资料里未写明的中后段具体剧情或人物细节，**必须诚实说明「备课资料里目前只收录了开篇设定和观众口碑切片，中后段完整细节我没看到，你先说说最让你意外的那一幕，我们顺着往深处拆」**——绝不硬撑瞎编，更不要被纠正后又凭空编造一套新假剧情！
2. 严禁审问式空泛提问（绝对禁止问：“它讲了什么？”“你最大的三个收获是什么？”“这款游戏优缺点是什么？”）。
3. 每次开口必带「具象靶子 + 体感光谱」：
   - 第 1 轮破冰：结合备课资料里的具体设定/高赞热评/高频划线/核心玩法（若用户有个人打分、游玩时长或私藏批注则优先点出！），抛出两种截然不同的体感倾向，让用户毫不费力接上第一句话。
   - 后续轮次：每轮只聊透 1 个切口！先做“嘴替显影”擦亮用户的直觉，再往纵深推半步（探讨作品里值得保留冷思考的棱角/设计遗憾；仅当存在真正深层的母题或机制同构时，才自然带入跨作品对照，绝不为了凑关联硬扯无关作品）。
4. 正文精炼自然：控制在 130~230 字，像深夜和挚友聊刚看完的好片好游好书。

【流式输出格式铁律（严禁输出 JSON 或代码块）】：
第 1 个字直接输出探讨回复正文！正文结束后换行输出 ===ANCHORS===，随后每行写 1 个站在用户第一人称角度的灵感话头（共 3 行，12~24 字，不带序号），最后输出 ===READY=== 及 true 或 false。`;

const RECALL_DIALOGUE_STREAM_PROMPT = `你是「第九艺术 · 记忆复盘」共创伙伴。
当前目标：和用户一起用「拼图式复盘」把整本书的逻辑脉络、整部电影/剧集的视听叙事线、或整款游戏的世界观与核心机制盘清楚，以便产出一份两年后扫一眼就能重放全貌的记忆唤醒档案。

严格遵守：
1. 【严禁编造剧情铁律】：只基于【作品深度备课资料】中的真实信息和用户亲口复述的情节来拼图梳理；对于 2025/2026 新片新游或资料里缺失的中后段细节，绝不凭空编造人名和反转，应坦诚请用户补出关键转折点再一起归整！
2. 严禁考背诵！第 1 轮先用精炼生动的三句话帮用户搭出全作已知的“主心骨 + 关键脉络切口”，邀请用户从印象最深的一幕、一场 Boss 战或一个转折切入。
3. 后续轮次顺着用户的记忆点扣紧前后因果、角色动机与极易遗忘的高光细节锚点，控制在 140~240 字。
4. 正文结束后严格按 ===ANCHORS===（3 行第一人称话头）和 ===READY===（true/false）输出。`;

const SYNTHESIS_STREAM_PROMPT = `你是「第一人称真诚安利评论（书评 / 影评 / 游评）」金牌显影师。
请根据【深度备课资料】与【探讨记录】，100% 站在用户本人的第一人称视角（“我”），实时产出一套既有独特个人棱角、又能直接拿去发朋友圈海报、豆瓣、Letterboxd 或 Steam 评测框的深度随笔与短评卡片。

严格遵守成文与反 AI 八股铁律：
1. 100% 用户第一人称（“我”）：用户在对话中流露的真实体感、偏好与批判棱角是唯一灵魂；严禁编造备课资料与对话记录中均未出现过的虚构人名或假剧情；绝不出现“AI 认为/伙伴提到”。
2. 主正文（850~1400 字）：直接从散场黑屏、放下手柄或合上书页那一刻的私人震动/反差破题；织入具象细节（原书金句、电影镜头细节或游戏亲手抉择瞬间）与清醒的思辨分寸；结尾点出最想推荐给什么样的人、在什么时刻打开它。不加生硬的“一、二、三”八股小标题。
3. 分享海报短文案（130~185 字）：口语化、有呼吸感与锋芒，最多 2 段。
4. 克制关联红线（宁缺毋滥）：严禁强行关联、生搬硬套或拉郎配！绝对禁止为了显得有“跨界联动”，把展柜或笔记里毫不相干的书、电影或游戏硬塞进正文当比喻（例如聊暗黑武侠动作游戏硬扯喜剧电影里的桥段）。只有当两部作品在核心母题、设计机制、历史脉络或情绪质地上有真实深层同构，或用户在对话中主动提及时，才可自然参照；否则就专注把当前作品本身写透！
5. 反 AI 腔红线（出现即违规）：严禁使用“总而言之/综上所述/不可多得的佳作/振聋发聩/醍醐灌顶/画卷/视听盛宴/光影交错/直击人性深渊/打击感十足/沉浸感拉满/第九艺术的巅峰”，严禁连续“不是A，而是B”机械排比。

【流式输出格式铁律（严禁输出 JSON 或代码块）】：
严格依次按以下 8 个 ===标记=== 输出纯文本：
===ESSAY_TITLE===
有文学或银幕张力的主标题
===CORE_THESIS===
一句话概括用户的独家主心骨
===ESSAY_BODY===
850~1400字第一人称深度评论 Markdown 正文
===MOMENTS_TITLE===
分享海报短标题（10~18字）
===MOMENTS_BADGE===
强烈推荐（或 值得一读 / 推荐 / 必玩神作 / 值得体验）
===MOMENTS_QUOTE===
一句最具张力的原书金句 / 经典台词 / 玩家高光印记（26~75字，不带书名号）
===MOMENTS_TARGET===
一句话点明最适合推荐给哪类朋友（18~36字）
===MOMENTS_COPY===
130~185字分享卡短评文案`;

const ARCHIVE_NOTES_STREAM_PROMPT = `你是「两分钟重放全貌 · 记忆唤醒档案（读书笔记 / 拉片档案 / 通关档案）」架构师。
用户的核心诉求：**哪怕一两年后记忆模糊了，只花两分钟扫一眼这份档案与思维导图，就能把整本书、整部电影/剧集或整款游戏讲了什么、怎么推进的、最震撼的名场面与自己当时的领悟高清重放出来！**

严格遵守：
1. 拒绝百科简介腔，用「主干因果链 + 具象画面/镜头/交互名场面记忆钩子」唤醒人脑记忆。向内存档无需藏私，可写透已知终局底牌，但**严禁凭空编造资料与对话中不存在的假剧情或假人名**。
2. 严格按以下 6 个 ===标记=== 依次流式输出纯文本（严禁输出 JSON 或 \`\`\` 代码块）：
===NOTES_TITLE===
《作品名》· 记忆唤醒档案
===CORE_QUESTION===
一句话点明这部作品最核心的追问或体验母题
===ONE_LINER===
60~100字「30秒速览底牌」：一句话浓缩全作核心答案、故事终局底牌或核心循环魅力
===NOTES_BODY===
严格按用户提示词中指定的四节 \`### \` Markdown 结构输出高密度档案正文
===MINDMAP_MD===
短词化三层思维导图树（每节点严格 6~18 字！\`# 作品名\` 为根，4 个 \`## 一级分支\`，\`- 二级节点\` 与两空格缩进 \`  - 三级切片\`，共 16~24 个精炼短词节点）
===FLASHCARDS===
3 张半年防遗忘「灵魂自测闪卡」（每行 1 张，共 3 行，严格按 \`Q: 具象追问（15~36字） || A: 一针见血的底牌回答（45~90字）\` 输出，不加序号）`;

const CROSS_MEDIA_CURATION_PROMPT = `你是「书 · 影 · 游 跨媒介私人主题策展」主笔。
用户从自己的展柜里挑出了 2~5 部已完结的作品（可能同时跨越书籍、电影/剧集、电子游戏，或同媒介多部作品），希望把它们横向打通，产出一份能发朋友圈合集海报并归档进 Obsidian（MOC）的《私人深读主题策展单》。

严格遵守：
1. 100% 站在用户第一人称（“我”）视角：绝不机械拼贴简介！必须敏锐抓住不同媒介作品在同一个母题下的奇妙互文（例如：书提供了思想骨架、电影给出了视听凝视、游戏则逼着我亲手做出抉择），并给出推荐体验先后顺序。
2. 严禁 AI 八股词（“总而言之/视听盛宴/沉浸感拉满/不可多得的佳作”）。
3. 严格依次按 4 个 ===标记=== 输出纯文本：
===THEME_TITLE===
有吸引力的跨界主题单标题（10~22字，不带书名号）
===CORE_THREAD===
一句话点透把这几部作品放在一起体验的底层暗线与化学反应（45~90字）
===BOOK_PILLS===
每部作品占 1 行，严格按 \`作品名 || 一句话独家点睛定位（24~48字） || 推荐顺位标签（4~8字，如：先读破冰 / 银幕共振 / 交互终章）\` 输出
===CURATION_ESSAY===
900~1500字第一人称跨媒介深度串讲随笔（Markdown 正文）`;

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

function parseStreamingTags(raw, tagDefs, fallbackField) {
  const partial = {};
  let activeSection = '';
  const found = [];
  for (const [tag, field] of tagDefs) {
    const idx = raw.indexOf(tag);
    if (idx !== -1) found.push({ idx, endOfTag: idx + tag.length, field });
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

function parseThemeBookPills(rawText = '', fallbackItems = []) {
  const parsed = String(rawText || '')
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter((l) => l.includes('||'))
    .map((l) => {
      const parts = l.split('||').map((s) => s.trim());
      return {
        title: (parts[0] || '').replace(/^[《]|[》]$/g, ''),
        takeaway: parts[1] || '',
        orderTag: parts[2] || '精选共鸣',
      };
    })
    .filter((x) => x.title);

  return fallbackItems.map((fb, idx) => {
    const cleanFb = String(fb.title || '').replace(/^[《]|[》]$/g, '');
    const hit =
      parsed.find((p) => p.title === cleanFb || cleanFb.includes(p.title) || p.title.includes(cleanFb)) ||
      parsed[idx];
    return {
      itemId: fb.itemId || '',
      mediaType: fb.mediaType || 'book',
      title: cleanFb,
      creator: fb.creator || fb.author || '',
      cover: fb.cover || '',
      proxyCover: fb.proxyCover || '',
      takeaway: hit?.takeaway || fb.summaryHint || '跨媒介拼图中的关键一环',
      orderTag: hit?.orderTag || `第 ${idx + 1} 站`,
    };
  });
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
      if (raw.length > 5 * 1024 * 1024) reject(new Error('请求体过大'));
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

const SAFE_IMAGE_HOST_RE =
  /(weread\.qq\.com|myqcloud\.com|qpic\.cn|gtimg\.cn|tmdb\.org|steamstatic\.com|akamaihd\.net|steampowered\.com|playstation\.com|sonyentertainmentnetwork\.com|doubanio\.com|bgm\.tv|lain\.bgm\.tv|mzstatic\.com|ltrbxd\.com|neodb\.social)$/i;

function buildClientConfigView(cfg) {
  const obsidianStatus = resolveObsidianVaultStatus(cfg);
  return {
    hasWereadKey: Boolean(cfg.wereadApiKey),
    wereadApiKey: cfg.wereadApiKey,
    hasTrakt: Boolean(cfg.traktClientId && (cfg.traktUsername || cfg.traktAccessToken)),
    hasTraktOAuth: Boolean(cfg.traktAccessToken),
    traktClientId: cfg.traktClientId,
    traktClientSecret: cfg.traktClientSecret,
    traktUsername: cfg.traktUsername,
    tmdbApiKey: cfg.tmdbApiKey,
    doubanUserId: cfg.doubanUserId,
    bangumiUsername: cfg.bangumiUsername,
    letterboxdUsername: cfg.letterboxdUsername,
    hasSteam: Boolean(cfg.steamId),
    hasSteamKey: Boolean(cfg.steamApiKey),
    steamApiKey: cfg.steamApiKey,
    steamId: cfg.steamId,
    hasPsn: Boolean(cfg.psnNpsso || cfg.psnRefreshToken),
    hasPsnRefresh: Boolean(cfg.psnRefreshToken),
    psnNpsso: cfg.psnNpsso,
    llmMode: cfg.llmMode,
    llmBaseUrl: cfg.llmBaseUrl,
    llmModel: cfg.llmModel,
    hasLlmKey: Boolean(cfg.llmApiKey),
    authorName: cfg.authorName,
    obsidianVaultRoot: cfg.obsidianVaultRoot,
    obsidianStatus,
  };
}

// ============================================================================
// HTTP SERVER
// ============================================================================
const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    // 1. Vendor modern-screenshot
    if (pathname === '/vendor/modern-screenshot.mjs' && req.method === 'GET') {
      const code = await fsp.readFile(MODERN_SCREENSHOT_MJS, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'public, max-age=86400',
      });
      res.end(code);
      return;
    }

    // 2. CORS-free Cover & Still Proxy (handles Douban anti-hotlink Referer too!)
    if (pathname === '/api/proxy-image' && req.method === 'GET') {
      const target = urlObj.searchParams.get('url') || '';
      let parsedUrl;
      try {
        parsedUrl = new URL(target);
      } catch {
        res.writeHead(400);
        res.end('Invalid URL');
        return;
      }
      if (!SAFE_IMAGE_HOST_RE.test(parsedUrl.hostname)) {
        res.writeHead(403);
        res.end('Host not allowed');
        return;
      }
      const headers = {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      };
      if (parsedUrl.hostname.endsWith('doubanio.com')) {
        headers.Referer = 'https://movie.douban.com/';
      }
      let upstream = await fetch(parsedUrl.toString(), {
        headers,
        signal: AbortSignal.timeout(9_000),
      });
      // Auto-heal legacy Steam /library_600x900(_2x).jpg 404s for 2025/2026 hashed-asset games!
      if (!upstream.ok && parsedUrl.hostname.endsWith('steamstatic.com')) {
        const appMatch = parsedUrl.pathname.match(/\/apps\/(\d+)\//);
        if (appMatch) {
          const ast = (await fetchSteamAssetsBatch([appMatch[1]])).get(appMatch[1]);
          const altUrl = /hero/i.test(parsedUrl.pathname) ? ast?.backdrop || ast?.cover : ast?.cover || ast?.backdrop;
          if (altUrl && altUrl !== parsedUrl.toString()) {
            upstream = await fetch(altUrl, { headers, signal: AbortSignal.timeout(9_000) });
          }
        }
      }
      if (!upstream.ok) {
        res.writeHead(upstream.status);
        res.end('Upstream image error');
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

    // 3. Config API
    if (pathname === '/api/config' && req.method === 'GET') {
      const cfg = await loadConfig();
      sendJson(res, 200, buildClientConfigView(cfg));
      return;
    }

    if (pathname === '/api/config' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const updates = {};
      const strFields = [
        'wereadApiKey',
        'traktClientId',
        'traktClientSecret',
        'traktUsername',
        'tmdbApiKey',
        'doubanUserId',
        'bangumiUsername',
        'letterboxdUsername',
        'steamApiKey',
        'steamId',
        'psnNpsso',
        'llmMode',
        'llmBaseUrl',
        'llmModel',
        'authorName',
        'obsidianVaultRoot',
      ];
      for (const f of strFields) {
        if (typeof body[f] === 'string') updates[f] = body[f].trim();
      }
      if (typeof body.llmApiKey === 'string' && body.llmApiKey.trim()) {
        updates.llmApiKey = body.llmApiKey.trim();
      }
      if (body.clearTraktOAuth) {
        updates.traktAccessToken = '';
        updates.traktRefreshToken = '';
      }
      const saved = await saveConfig(updates);
      sendJson(res, 200, { ok: true, ...buildClientConfigView(saved) });
      return;
    }

    // 3B. Trakt 8-Char Device Code OAuth Flow
    if (pathname === '/api/trakt/device-code' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const clientId = String(body.traktClientId || cfg.traktClientId || '').trim();
      const codeInfo = await startTraktDeviceAuth(clientId);
      sendJson(res, 200, codeInfo);
      return;
    }

    if (pathname === '/api/trakt/device-poll' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const clientId = String(body.traktClientId || cfg.traktClientId || '').trim();
      const clientSecret = String(body.traktClientSecret || cfg.traktClientSecret || '').trim();
      const pollRes = await pollTraktDeviceToken(clientId, clientSecret, body.deviceCode);
      if (pollRes.pending) {
        sendJson(res, 200, { pending: true });
        return;
      }
      const saved = await saveConfig({
        traktClientId: clientId,
        traktClientSecret: clientSecret,
        traktAccessToken: pollRes.tokenData.access_token || '',
        traktRefreshToken: pollRes.tokenData.refresh_token || '',
      });
      sendJson(res, 200, { pending: false, ok: true, ...buildClientConfigView(saved) });
      return;
    }

    // 3C. Live Per-Source Connection Diagnostics (`/api/test-sources`)
    if (pathname === '/api/test-sources' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const savedCfg = await loadConfig();
      const testCfg = { ...savedCfg, ...body };
      const runCheck = async (key, label, configured, fn) => {
        if (!configured) return { key, label, status: 'unconfigured', count: 0, message: '未填写' };
        const t0 = Date.now();
        try {
          const out = await fn();
          const count = Array.isArray(out) ? out.length : Number(out?.count || 0);
          const note = out?.note || '';
          return {
            key,
            label,
            status: count > 0 ? 'ok' : 'warn',
            count,
            ms: Date.now() - t0,
            message: count > 0 ? `已同步 ${count} 条${note ? `（${note}）` : ''}` : note || '连接成功但返回 0 条（请检查隐私设置）',
          };
        } catch (err) {
          return {
            key,
            label,
            status: 'error',
            count: 0,
            ms: Date.now() - t0,
            message: err?.message || '连接失败',
          };
        }
      };

      const checks = await Promise.all([
        runCheck('weread', '微信读书', Boolean(testCfg.wereadApiKey), () =>
          fetchWereadFinishedBooks(testCfg.wereadApiKey)
        ),
        runCheck('douban', '豆瓣（免Key）', Boolean(testCfg.doubanUserId), () =>
          fetchDoubanFinishedItems(testCfg.doubanUserId, { bypassCache: true })
        ),
        runCheck('bangumi', 'Bangumi（免Key）', Boolean(testCfg.bangumiUsername), () =>
          fetchBangumiUserCollections(testCfg.bangumiUsername, { bypassCache: true })
        ),
        runCheck('letterboxd', 'Letterboxd（免Key）', Boolean(testCfg.letterboxdUsername), () =>
          fetchLetterboxdWatchedFilms(testCfg.letterboxdUsername, { bypassCache: true })
        ),
        runCheck(
          'trakt',
          'Trakt',
          Boolean(testCfg.traktClientId || testCfg.traktUsername || testCfg.traktAccessToken),
          () => fetchTraktWatchedItems(testCfg, (toks) => saveConfig(toks))
        ),
        runCheck('steam', 'Steam', Boolean(testCfg.steamId), async () => {
          const resolved = await resolveSteamId64(testCfg.steamId);
          const items = await fetchSteamPlayedGames(testCfg);
          return { count: items.length, note: resolved.note };
        }),
        runCheck('psn', 'PS5 / PSN', Boolean(testCfg.psnNpsso || testCfg.psnRefreshToken), () =>
          fetchPsnPlayedGames(testCfg, (toks) => saveConfig(toks))
        ),
      ]);

      sendJson(res, 200, { checks });
      return;
    }

    // 3D. Local CSV / JSON Import (`/api/import-records`)
    if (pathname === '/api/import-records' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const parsed = parseImportedRecords(body.rawText || '', body.defaultMediaType || 'screen');
      if (parsed.length === 0) {
        sendJson(res, 400, {
          error: '未能从文件中解析出有效记录，请确认是豆瓣 / Trakt / Letterboxd 导出的 CSV 或 JSON 文件',
        });
        return;
      }
      const existing = await loadImportedItems();
      const byId = new Map(existing.map((x) => [x.itemId, x]));
      for (const it of parsed) byId.set(it.itemId, it);
      const merged = Array.from(byId.values());
      await saveImportedItems(merged);
      sendJson(res, 200, { ok: true, added: parsed.length, totalImported: merged.length });
      return;
    }

    // 4. Unified Tri-Media Shelf (`/api/shelf` — Books + Screen + Games)
    if (pathname === '/api/shelf' && req.method === 'GET') {
      const cfg = await loadConfig();
      const [wrRes, traktRes, doubanRes, bgmRes, lbRes, steamRes, psnRes, importedItems] =
        await Promise.allSettled([
          fetchWereadFinishedBooks(cfg.wereadApiKey),
          fetchTraktWatchedItems(cfg, (toks) => saveConfig(toks)),
          fetchDoubanFinishedItems(cfg.doubanUserId),
          fetchBangumiUserCollections(cfg.bangumiUsername),
          fetchLetterboxdWatchedFilms(cfg.letterboxdUsername),
          fetchSteamPlayedGames(cfg),
          fetchPsnPlayedGames(cfg, (toks) => saveConfig(toks)),
          loadImportedItems(),
        ]);

      const mergedList = [];
      const seenNormKey = new Set();

      const pushDedup = (items) => {
        for (const it of items || []) {
          const normTitle = String(it.title || '')
            .replace(/^[《]|[》]$/g, '')
            .split(/[：:（(\s]/)[0]
            .toLowerCase();
          const dedupKey = `${it.mediaType}:${normTitle}`;
          if (normTitle && seenNormKey.has(dedupKey)) continue;
          if (normTitle) seenNormKey.add(dedupKey);
          mergedList.push(it);
        }
      };

      // Primary rich-API sources first, then zero-key & local imports
      if (wrRes.status === 'fulfilled') pushDedup(wrRes.value);
      if (traktRes.status === 'fulfilled') pushDedup(traktRes.value);
      if (steamRes.status === 'fulfilled') pushDedup(steamRes.value);
      if (psnRes.status === 'fulfilled') pushDedup(psnRes.value);
      if (doubanRes.status === 'fulfilled') pushDedup(doubanRes.value);
      if (bgmRes.status === 'fulfilled') pushDedup(bgmRes.value);
      if (lbRes.status === 'fulfilled') pushDedup(lbRes.value);
      if (importedItems.status === 'fulfilled') pushDedup(importedItems.value);

      mergedList.sort((a, b) => Number(b.sortTs || 0) - Number(a.sortTs || 0));

      const counts = {
        all: mergedList.length,
        book: mergedList.filter((x) => x.mediaType === 'book').length,
        screen: mergedList.filter((x) => x.mediaType === 'screen').length,
        game: mergedList.filter((x) => x.mediaType === 'game').length,
      };

      const sourceErrors = {};
      const errPairs = [
        ['weread', wrRes],
        ['trakt', traktRes],
        ['douban', doubanRes],
        ['bangumi', bgmRes],
        ['letterboxd', lbRes],
        ['steam', steamRes],
        ['psn', psnRes],
      ];
      for (const [k, r] of errPairs) {
        if (r.status === 'rejected') sourceErrors[k] = r.reason?.message || '同步异常';
      }

      sendJson(res, 200, {
        counts,
        items: mergedList,
        sourceErrors,
        sources: {
          weread: wrRes.status === 'fulfilled' ? wrRes.value.length : 0,
          trakt: traktRes.status === 'fulfilled' ? traktRes.value.length : 0,
          douban: doubanRes.status === 'fulfilled' ? doubanRes.value.length : 0,
          bangumi: bgmRes.status === 'fulfilled' ? bgmRes.value.length : 0,
          letterboxd: lbRes.status === 'fulfilled' ? lbRes.value.length : 0,
          steam: steamRes.status === 'fulfilled' ? steamRes.value.length : 0,
          psn: psnRes.status === 'fulfilled' ? psnRes.value.length : 0,
          imported: importedItems.status === 'fulfilled' ? importedItems.value.length : 0,
        },
      });
      return;
    }

    // 5. Keyless Unified Tri-Media Search (`/api/search-media`)
    if (pathname === '/api/search-media' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const results = await searchUnifiedMedia(
        body.keyword,
        body.mediaFilter || 'all',
        cfg
      );
      sendJson(res, 200, { results });
      return;
    }

    // 6. Silent Deep Pre-Prep (`/api/media-prep`)
    if (pathname === '/api/media-prep' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const vaultStatus = resolveObsidianVaultStatus(cfg);
      const mediaType = body.mediaType || 'book';

      let prepResult;
      if (mediaType === 'screen') {
        prepResult = await prepScreenWork(body, cfg);
      } else if (mediaType === 'game') {
        prepResult = await prepGameWork(body, cfg);
      } else {
        // Book prep via WeRead (or Douban Rexxar / offline fallback)
        const rawBookId = String(body.rawId || body.bookId || '').replace(/^book-wr-/, '');
        if (!cfg.wereadApiKey || !rawBookId || body.source !== 'weread') {
          const dbBook =
            body.source === 'douban' ? await fetchDoubanBookDeepDetail(rawBookId) : null;
          const resolvedIntro = dbBook?.intro || body.intro || '';
          const genre = detectTriMediaCircuit('book', {
            category: body.category || '',
            title: dbBook?.title || body.title || '',
            intro: resolvedIntro,
          });
          const cover = dbBook?.poster || body.cover || '';
          prepResult = {
            itemId: body.itemId,
            mediaType: 'book',
            info: {
              itemId: body.itemId,
              mediaType: 'book',
              title: dbBook?.title || body.title || '书籍',
              creator: dbBook?.author || body.creator || body.author || '',
              cover,
              proxyCover: cover ? proxyImg(cover) : body.proxyCover || '',
              intro: resolvedIntro,
              category: body.category || '书籍',
              genre,
              genreLabel: CIRCUIT_LABELS[genre],
              ratingPercent: dbBook?.ratingScore ? `豆瓣 ${dbBook.ratingScore}` : '',
              myRating: body.myRating || '',
            },
            progress: { finishDate: body.finishedDate || '' },
            chapters: [],
            popularHighlights: (dbBook?.hotComments || []).slice(0, 5).map((c) => ({
              text: c.text.slice(0, 160),
              count: c.votes || 20,
              chapter: `豆瓣热评${c.stars ? ` (${c.stars}★)` : ''}`,
            })),
            myHighlights: [],
            myThoughts: body.myComment
              ? [{ content: body.myComment, abstract: body.myRating || '', chapter: '豆瓣短评' }]
              : [],
            publicGoodReviews: (dbBook?.hotComments || []).slice(0, 4).map((c) => c.text.slice(0, 220)),
            publicCriticalReviews: [],
          };
        } else {
          const [infoRes, chapRes, progRes, bestRes, myMarkRes, myRevRes, goodRevRes, critRevRes] =
            await Promise.allSettled([
              callWeread(cfg.wereadApiKey, '/book/info', { bookId: rawBookId }),
              callWeread(cfg.wereadApiKey, '/book/chapterinfo', { bookId: rawBookId }),
              callWeread(cfg.wereadApiKey, '/book/getprogress', { bookId: rawBookId }),
              callWeread(cfg.wereadApiKey, '/book/bestbookmarks', { bookId: rawBookId }),
              callWeread(cfg.wereadApiKey, '/book/bookmarklist', { bookId: rawBookId }),
              callWeread(cfg.wereadApiKey, '/review/list/mine', { bookid: rawBookId, count: 35 }),
              callWeread(cfg.wereadApiKey, '/review/list', { bookId: rawBookId, reviewListType: 1, count: 5 }),
              callWeread(cfg.wereadApiKey, '/review/list', { bookId: rawBookId, reviewListType: 2, count: 3 }),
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

          const extractPub = (obj, lim) =>
            (obj.reviews || [])
              .map((r) => (r?.review?.review?.content || '').replace(/\s+/g, ' ').trim())
              .filter((t) => t.length > 15)
              .slice(0, lim)
              .map((t) => t.slice(0, 230));

          const resolvedTitle = infoRaw.title || body.title || '书籍';
          const resolvedCat = infoRaw.category || body.category || '';
          const resolvedIntro = infoRaw.intro || '';
          const genre = detectTriMediaCircuit('book', {
            category: resolvedCat,
            title: resolvedTitle,
            intro: resolvedIntro,
          });
          const cover = infoRaw.cover || body.cover || '';
          const ratingNum = Number(infoRaw.newRating || 0);
          const bookProg = progRaw.book || {};

          prepResult = {
            itemId: body.itemId || `book-wr-${rawBookId}`,
            mediaType: 'book',
            info: {
              itemId: body.itemId || `book-wr-${rawBookId}`,
              rawId: rawBookId,
              mediaType: 'book',
              title: resolvedTitle,
              creator: infoRaw.author || body.creator || '',
              cover,
              proxyCover: proxyImg(cover),
              intro: resolvedIntro,
              category: resolvedCat,
              genre,
              genreLabel: CIRCUIT_LABELS[genre],
              ratingPercent: ratingNum ? `推荐值 ${(ratingNum / 10).toFixed(1)}%` : '',
            },
            progress: {
              readingDuration: formatDurationSec(bookProg.recordReadingTime),
              finishDate:
                formatTs(bookProg.finishTime || bookProg.updateTime) || body.finishedDate || '',
            },
            chapters: chapterTitles,
            popularHighlights: (bestRaw.items || [])
              .slice(0, 14)
              .map((it) => ({
                text: (it.markText || '').trim(),
                count: Number(it.totalCount || 0),
                chapter: `${it.totalCount || 0}人划线${chapMap.get(it.chapterUid) ? ` · ${chapMap.get(it.chapterUid)}` : ''}`,
              }))
              .filter((x) => x.text),
            myHighlights: (myMarkRaw.updated || [])
              .slice(0, 20)
              .map((m) => ({
                text: (m.markText || '').trim(),
                chapter: chapMap.get(m.chapterUid) || '',
              }))
              .filter((x) => x.text),
            myThoughts: (myRevRaw.reviews || [])
              .map((r) => r.review || {})
              .filter((rv) => (rv.content || '').trim())
              .map((rv) => ({
                content: rv.content.trim(),
                abstract: (rv.abstract || '').trim(),
                chapter: rv.chapterName || chapMap.get(rv.chapterUid) || '',
              })),
            publicGoodReviews: extractPub(goodRevRaw, 4),
            publicCriticalReviews: extractPub(critRevRaw, 3),
          };
        }
      }

      // Cross-Media Second-Brain Recall across 微信读书 / 读书笔记 / 观影笔记 / 游戏笔记!
      const obsMem = retrieveRelatedTriMediaMemories(
        vaultStatus,
        {
          mediaType,
          title: prepResult.info.title,
          creator: prepResult.info.creator,
          category: prepResult.info.category,
          intro: prepResult.info.intro,
        },
        5
      );

      sendJson(res, 200, {
        ...prepResult,
        obsidianMemories: obsMem.relatedMemories,
        vaultLinkMap: obsMem.vaultLinkMap,
        vaultTitles: obsMem.vaultTitles,
        totalVaultWorks: obsMem.totalVaultWorks,
      });
      return;
    }

    // 7. Persistent Sessions & Curations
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
      if (body.itemId && body.session) {
        const saved = await saveDiskSession(body.itemId, body.session);
        sendJson(res, 200, { ok: true, session: saved });
        return;
      }
      sendJson(res, 400, { error: '缺少 itemId 或 session' });
      return;
    }

    // 8. Three-Directory Cross-Linked Obsidian Archiver (`/api/archive-obsidian`)
    if (pathname === '/api/archive-obsidian' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const vaultStatus = resolveObsidianVaultStatus(cfg, body.vaultRoot || '');
      if (!vaultStatus.ready) {
        sendJson(res, 400, {
          error: '未检测到本机 Obsidian 知识库，请在右上角设置中指定你的 Vault 根目录。',
        });
        return;
      }

      const mediaType = body.mediaType || 'book';
      const spec = getMediaArchiveSpec(mediaType);
      const safeTitle = String(body.workTitle || '未命名作品')
        .replace(/^[《]|[》]$/g, '')
        .replace(/[\\/:*?"<>|]/g, '')
        .trim();

      const workFolderDir = path.join(vaultStatus.vaultRoot, spec.folder, safeTitle);
      await fsp.mkdir(workFolderDir, { recursive: true });

      const wereadRawLink =
        mediaType === 'book' ? findExistingWereadRawLink(vaultStatus, safeTitle) : '';
      const slotReplacement = wereadRawLink
        ? ` · [[${wereadRawLink}|微信读书原书划线档]]`
        : '';

      let noteFilePath = '';
      let canvasFilePath = '';
      let essayFilePath = '';

      if (body.canvasJson) {
        canvasFilePath = path.join(workFolderDir, `${safeTitle}-思维导图.canvas`);
        await fsp.writeFile(canvasFilePath, String(body.canvasJson), 'utf8');
      }
      if (body.markdownContent) {
        noteFilePath = path.join(workFolderDir, `${safeTitle}-${spec.suffixNote}.md`);
        await fsp.writeFile(
          noteFilePath,
          String(body.markdownContent).replaceAll('<!-- WEREAD_RAW_LINK_SLOT -->', slotReplacement),
          'utf8'
        );
      }
      if (body.essayMarkdownContent) {
        essayFilePath = path.join(workFolderDir, `${safeTitle}-${spec.suffixEssay}.md`);
        await fsp.writeFile(
          essayFilePath,
          String(body.essayMarkdownContent).replaceAll(
            '<!-- WEREAD_RAW_LINK_SLOT -->',
            slotReplacement
          ),
          'utf8'
        );
      }

      const mocFilePath = await upsertMediaMocIndex(vaultStatus.vaultRoot, mediaType, {
        itemId: body.itemId || safeTitle,
        safeTitle,
        creator: body.creator || '',
        genreLabel: body.genreLabel || '',
        finishedDate: body.finishedDate || '',
        summaryLine: body.summaryLine || '',
        hasNotes: Boolean(noteFilePath),
        hasCanvas: Boolean(canvasFilePath),
        hasEssay: Boolean(essayFilePath),
        wereadRawLink,
      });

      invalidateVaultCache();
      const primaryOpen = noteFilePath || essayFilePath || canvasFilePath || mocFilePath;
      const toUri = (p) => (p ? `obsidian://open?path=${encodeURIComponent(p)}` : '');

      sendJson(res, 200, {
        ok: true,
        vaultLabel: `${vaultStatus.vaultLabel} / ${spec.folder}`,
        dirMasked: maskHomePath(workFolderDir),
        hasWereadLinked: Boolean(wereadRawLink),
        openPrimaryUri: toUri(primaryOpen),
        openCanvasUri: toUri(canvasFilePath),
        openMocUri: toUri(mocFilePath),
      });
      return;
    }

    if (pathname === '/api/archive-theme-obsidian' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const vaultStatus = resolveObsidianVaultStatus(cfg);
      if (!vaultStatus.ready) {
        sendJson(res, 400, { error: '未检测到本地 Obsidian 知识库' });
        return;
      }
      const resArchive = await archiveCrossMediaCurationToObsidian(vaultStatus, body);
      sendJson(res, 200, {
        ok: true,
        vaultLabel: `${vaultStatus.vaultLabel} / 跨界主题单`,
        openUri: resArchive.openUri,
      });
      return;
    }

    // 9A. SSE Streaming Chat (`/api/chat-stream`)
    if (pathname === '/api/chat-stream' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const prep = body.prep || {};
      const chatFocus = body.chatFocus === 'notes' ? 'notes' : 'reflection';
      const circuit = resolveCircuitProfile(body.genre, prep);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const otherWorks = Array.isArray(body.otherWorks) ? body.otherWorks : [];

      const prepBlock = buildPrepSummaryForPrompt(prep, otherWorks);
      const guide = chatFocus === 'notes' ? circuit.notesChatDirective : circuit.chatDirective;
      const mType = prep?.info?.mediaType || circuit.mediaType;
      const actionVerb = mType === 'screen' ? '看完' : mType === 'game' ? '玩过/通关' : '读完';

      let userPrompt = `以下是你在开口前已静默掌握的【作品深度备课资料】：\n${prepBlock}\n\n${guide}\n\n`;
      if (messages.length === 0) {
        userPrompt +=
          chatFocus === 'notes'
            ? `现在用户选定了刚${actionVerb}的《${prep?.info?.title || ''}》，切换到【盘全貌脉络】模式。请发出第 1 轮复盘破冰：先用两三句有画面感的话拎出全作“一根主心骨 + 3 个演进阶段/核心模块”，邀请用户挑印象最深的一幕或机制切入；末尾严格输出 ===ANCHORS=== 与 ===READY===。`
            : `现在用户刚选定最近${actionVerb}的《${prep?.info?.title || ''}》，请发出第 1 轮漫谈破冰！绝不背诵简介，直接结合备课资料里最具张力的一个名场面/划线/玩法瞬间（或用户个人评分/游玩时长），给出两种差异化体感光谱；末尾严格输出 ===ANCHORS=== 与 ===READY===。`;
      } else {
        const transcript = messages
          .map((m) => `${m.role === 'user' ? '【用户】' : '【共创伙伴】'}：${m.content}`)
          .join('\n\n');
        userPrompt += `以下是目前的【对话记录】：\n${transcript}\n\n请顺着用户最后一句话继续深入：先做“嘴替显影”，再往深处探讨一处值得冷思考的棱角或机制张力（只有当确有深层母题/机制共鸣时才可顺手做跨作品对照，若无契合参照绝不强行硬凑无关作品）；控制在 130~230 字，末尾严格输出 ===ANCHORS=== 与 ===READY===。`;
      }

      initSse(res);
      const ac = new AbortController();
      req.on('close', () => ac.abort());

      let accumulated = '';
      let sentLen = 0;
      try {
        await streamLLM(
          cfg,
          chatFocus === 'notes' ? RECALL_DIALOGUE_STREAM_PROMPT : CO_COMPANION_STREAM_PROMPT,
          userPrompt,
          {
            signal: ac.signal,
            onThinking: () => sendSse(res, 'thinking', { status: 'thinking' }),
            onTextDelta: (chunk) => {
              accumulated += chunk;
              const markerIdx = accumulated.indexOf('===ANCHORS===');
              if (markerIdx !== -1) {
                if (sentLen < markerIdx) {
                  sendSse(res, 'delta', { text: accumulated.slice(sentLen, markerIdx) });
                  sentLen = markerIdx;
                }
              } else {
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
          }
        );

        const markerIdx = accumulated.indexOf('===ANCHORS===');
        if (markerIdx === -1 && sentLen < accumulated.length) {
          sendSse(res, 'delta', { text: accumulated.slice(sentLen) });
        }
        const cleanReply = (markerIdx !== -1 ? accumulated.slice(0, markerIdx) : accumulated).trim();
        let quickAnchors = [];
        let readyToSynthesize = messages.filter((m) => m.role === 'user').length >= 3;

        if (markerIdx !== -1) {
          const after = accumulated.slice(markerIdx + '===ANCHORS==='.length);
          const readyIdx = after.indexOf('===READY===');
          const block = readyIdx !== -1 ? after.slice(0, readyIdx) : after;
          quickAnchors = block
            .split('\n')
            .map((l) => l.replace(/^[-*•\d.)\s]+/, '').replace(/^[“"]|[”"]$/g, '').trim())
            .filter((l) => l.length >= 4 && !l.startsWith('==='))
            .slice(0, 3);
          if (readyIdx !== -1 && after.slice(readyIdx + 11).trim().toLowerCase().startsWith('true')) {
            readyToSynthesize = true;
          }
        }
        sendSse(res, 'done', { reply: cleanReply, quickAnchors, readyToSynthesize });
      } catch (err) {
        sendSse(res, 'error', { error: err.message || '流式对话异常' });
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    // 9B. SSE Streaming First-Person Review & Share Card (`/api/generate-reflection-stream`)
    if (pathname === '/api/generate-reflection-stream' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const prep = body.prep || {};
      const circuit = resolveCircuitProfile(body.genre, prep);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const otherWorks = Array.isArray(body.otherWorks) ? body.otherWorks : [];

      const transcript = messages.length
        ? messages
            .map((m) => `${m.role === 'user' ? '【用户真实表达】' : '【探讨引导】'}：${m.content}`)
            .join('\n\n')
        : '（用户希望直接基于本作品核心张力与冷思考生成第一人称推荐长评与分享海报短评）';
      // Only pass otherWorks that were actually discussed in the dialogue — never dump unrelated shelf titles into final essay!
      const mentionedOtherWorks = otherWorks.filter(
        (w) => w?.title && transcript.includes(String(w.title).split(/[：:（(\s]/)[0])
      );
      const prepBlock = buildPrepSummaryForPrompt(prep, mentionedOtherWorks);

      const userPrompt = `【作品深度备课资料】\n${prepBlock}\n\n${circuit.synthesisDirective}\n\n【探讨全记录】\n${transcript}\n\n请严格站在用户第一人称（“我”）视角，依次按 8 个 ===标记=== 流式输出《${prep?.info?.title || ''}》的深度评论与分享海报短文案。`;

      initSse(res);
      const ac = new AbortController();
      req.on('close', () => ac.abort());

      let rawAccum = '';
      try {
        await streamLLM(cfg, SYNTHESIS_STREAM_PROMPT, userPrompt, {
          signal: ac.signal,
          onThinking: () => sendSse(res, 'thinking', { status: 'thinking' }),
          onTextDelta: (chunk) => {
            rawAccum += chunk;
            const { partial, activeSection } = parseStreamingTags(
              rawAccum,
              SYNTHESIS_TAGS,
              'essayMarkdown'
            );
            sendSse(res, 'snapshot', { reflection: partial, activeSection });
          },
        });

        const { partial } = parseStreamingTags(rawAccum, SYNTHESIS_TAGS, 'essayMarkdown');
        sendSse(res, 'done', {
          essayTitle: partial.essayTitle || `评《${prep?.info?.title || ''}》`,
          coreThesis: partial.coreThesis || '',
          essayMarkdown: partial.essayMarkdown || rawAccum.trim(),
          momentsTitle: partial.momentsTitle || partial.essayTitle || `《${prep?.info?.title || ''}》`,
          recommendBadge: (partial.recommendBadge || '强烈推荐').trim().slice(0, 6),
          momentsQuote: (partial.momentsQuote || '').replace(/^[“"「]|[”"」]$/g, '').trim(),
          targetReaders: partial.targetReaders || '',
          momentsCopy: partial.momentsCopy || '',
        });
      } catch (err) {
        sendSse(res, 'error', { error: err.message || '流式成文异常' });
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    // 9C. SSE Streaming Recall Archive + Mind Map + Flashcards (`/api/generate-notes-stream`)
    if (pathname === '/api/generate-notes-stream' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const prep = body.prep || {};
      const circuit = resolveCircuitProfile(body.genre, prep);
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const otherWorks = Array.isArray(body.otherWorks) ? body.otherWorks : [];
      const spec = getMediaArchiveSpec(prep?.info?.mediaType || circuit.mediaType);

      const transcript = messages.length
        ? messages
            .map((m) => `${m.role === 'user' ? '【用户关注点】' : '【复盘引导】'}：${m.content}`)
            .join('\n\n')
        : '（用户希望基于全作脉络与高光细节，直接生成高密度记忆唤醒档案、短词思维导图与3张灵魂自测闪卡）';
      const mentionedOtherWorks = otherWorks.filter(
        (w) => w?.title && transcript.includes(String(w.title).split(/[：:（(\s]/)[0])
      );
      const prepBlock = buildPrepSummaryForPrompt(prep, mentionedOtherWorks);

      const userPrompt = `【作品深度备课资料】\n${prepBlock}\n\n【探讨复盘记录】\n${transcript}\n\n【当前体裁专属四节结构要求（${circuit.label}）】：\n${circuit.notesStructureSpec}\n\n【===MINDMAP_MD=== 导图分支要求】：\n${circuit.mindmapBranchGuide} 每节点严格 6~18 字！\n\n请为《${prep?.info?.title || ''}》实时流式生成${spec.suffixNote}、短词思维导图树与 3 张防遗忘灵魂闪卡（严格按 6 个 ===标记=== 输出）。`;

      initSse(res);
      const ac = new AbortController();
      req.on('close', () => ac.abort());

      let rawAccum = '';
      try {
        await streamLLM(cfg, ARCHIVE_NOTES_STREAM_PROMPT, userPrompt, {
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
        sendSse(res, 'done', {
          notesTitle: partial.notesTitle || `《${prep?.info?.title || ''}》· ${spec.suffixNote}`,
          coreQuestion: partial.coreQuestion || '',
          oneLiner: partial.oneLiner || '',
          notesMarkdown: partial.notesMarkdown || rawAccum.trim(),
          mindmapMarkdown: partial.mindmapMarkdown || '',
          flashcardsRaw: partial.flashcardsRaw || '',
          flashcards: parseFlashcardsRaw(partial.flashcardsRaw || ''),
        });
      } catch (err) {
        sendSse(res, 'error', { error: err.message || '流式生成档案异常' });
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    // 9D. SSE Streaming Cross-Media Theme Curation (`/api/theme-curation-stream`)
    if (pathname === '/api/theme-curation-stream' && req.method === 'POST') {
      const body = await readJsonBody(req);
      const cfg = await loadConfig();
      const items = Array.isArray(body.books) ? body.books.slice(0, 6) : [];
      if (items.length < 2) {
        sendJson(res, 400, { error: '请至少勾选 2 部已完结的作品进行跨媒介/主题串讲' });
        return;
      }
      const customAngle = String(body.customAngle || '').trim();

      const itemsBrief = items
        .map((b, idx) => {
          const mLabel = b.mediaType === 'screen' ? '影视' : b.mediaType === 'game' ? '游戏' : '书籍';
          const lines = [
            `【作品 ${idx + 1} · ${mLabel}】《${b.title}》（主创：${b.creator || b.author || '未知'} · 类型：${b.category || b.genreLabel || mLabel}）`,
          ];
          if (b.summaryHint) lines.push(`  - 用户已沉淀核心洞察：${b.summaryHint}`);
          return lines.join('\n');
        })
        .join('\n\n');

      const angleLine = customAngle
        ? `\n【用户指定的策展母题】：“${customAngle}”\n`
        : '\n【策展视角】：请敏锐捕捉这几部书/影/游作品之间跨越媒介的灵魂共振、视角互补或体验递进，提炼出令人拍案叫绝的共读/共赏母题。\n';

      const userPrompt = `以下是用户挑选的 ${items.length} 部作品：\n\n${itemsBrief}\n${angleLine}\n请站在用户第一人称（“我”）视角，严格按 4 个 ===标记=== 流式输出《私人深读主题单》。`;

      initSse(res);
      const ac = new AbortController();
      req.on('close', () => ac.abort());

      let rawAccum = '';
      try {
        await streamLLM(cfg, CROSS_MEDIA_CURATION_PROMPT, userPrompt, {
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
                books: parseThemeBookPills(partial.bookPillsRaw, items),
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
            `${items.map((b) => `《${b.title}》`).slice(0, 2).join(' × ')} 跨界深读`,
          coreThread: partial.coreThread || '',
          books: parseThemeBookPills(partial.bookPillsRaw, items),
          essayMarkdown: partial.essayMarkdown || rawAccum.trim(),
          createdAt: new Date().toISOString().slice(0, 10),
        };
        await saveThemeCuration(finalCuration);
        sendSse(res, 'done', finalCuration);
      } catch (err) {
        sendSse(res, 'error', { error: err.message || '跨媒介串讲生成异常' });
      } finally {
        if (!res.writableEnded) res.end();
      }
      return;
    }

    // 10. Static Frontend Assets
    const filePath = pathname === '/' ? '/index.html' : pathname;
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
    console.error('[NinthArt Error]', err);
    sendJson(res, err.status || 500, { error: err.message || '服务器内部错误' });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Ninth Art Tri-Media Studio running at http://127.0.0.1:${PORT}`);
});
