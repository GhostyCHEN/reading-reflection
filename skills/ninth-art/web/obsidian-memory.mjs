import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export const USER_STATE_ROOT = path.join(os.homedir(), '.ninth-art');
export const SHARED_SESSIONS_DIR = path.join(USER_STATE_ROOT, 'sessions');
export const CURATIONS_FILE = path.join(USER_STATE_ROOT, 'theme-curations.json');
export const VAULT_INDEX_CACHE_FILE = path.join(USER_STATE_ROOT, 'obsidian-vault-index.json');
const LEGACY_WEREAD_SESSIONS_DIR = path.join(os.homedir(), '.weread-reflection/sessions');

const MEDIA_DIR_MAP = {
  book: { folder: '读书笔记', mocFile: '深读归档书单.md', mocTitle: '深读归档书单（书籍总索引）', suffixNote: '读书笔记', suffixEssay: '读后感' },
  screen: { folder: '观影笔记', mocFile: '深读观影总表.md', mocTitle: '深读观影总表（影视总索引）', suffixNote: '拉片档案', suffixEssay: '个人影评' },
  game: { folder: '游戏笔记', mocFile: '深读游戏总表.md', mocTitle: '深读游戏总表（游戏总索引）', suffixNote: '通关档案', suffixEssay: '个人游评' },
};

export function getMediaArchiveSpec(mediaType = 'book') {
  return MEDIA_DIR_MAP[mediaType] || MEDIA_DIR_MAP.book;
}

export function maskHomePath(absPath) {
  if (!absPath) return '';
  const home = os.homedir();
  return absPath.startsWith(home) ? `~${absPath.slice(home.length)}` : absPath;
}

function safeFileId(id) {
  return String(id || '')
    .replace(/[^A-Za-z0-9\u4e00-\u9fa5_-]/g, '_')
    .slice(0, 90);
}

// ============================================================================
// 1. PERSISTENT SESSIONS (Auto-inherits existing ~/.weread-reflection sessions!)
// ============================================================================
export async function loadAllDiskSessions() {
  const sessions = {};

  // First inherit legacy reading-reflection sessions if present
  try {
    if (fs.existsSync(LEGACY_WEREAD_SESSIONS_DIR)) {
      const legacyFiles = await fsp.readdir(LEGACY_WEREAD_SESSIONS_DIR);
      for (const f of legacyFiles) {
        if (!f.endsWith('.json')) continue;
        try {
          const parsed = JSON.parse(
            await fsp.readFile(path.join(LEGACY_WEREAD_SESSIONS_DIR, f), 'utf8')
          );
          const rawBid = String(parsed?.bookId || f.replace(/\.json$/i, ''));
          const unifiedKey = rawBid.startsWith('book-') ? rawBid : `book-wr-${rawBid}`;
          sessions[unifiedKey] = { ...parsed, itemId: unifiedKey };
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore
  }

  // Overlay ninth-art sessions
  try {
    await fsp.mkdir(SHARED_SESSIONS_DIR, { recursive: true });
    const files = await fsp.readdir(SHARED_SESSIONS_DIR);
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(await fsp.readFile(path.join(SHARED_SESSIONS_DIR, f), 'utf8'));
        const id = parsed?.itemId || parsed?.bookId || f.replace(/\.json$/i, '');
        if (id) sessions[String(id)] = parsed;
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }

  return sessions;
}

export async function saveDiskSession(itemId, sessionPayload = {}) {
  if (!itemId) return null;
  await fsp.mkdir(SHARED_SESSIONS_DIR, { recursive: true });
  const targetFile = path.join(SHARED_SESSIONS_DIR, `${safeFileId(itemId)}.json`);
  const record = {
    ...sessionPayload,
    itemId: String(itemId),
    updatedAt: new Date().toISOString(),
  };
  await fsp.writeFile(targetFile, JSON.stringify(record, null, 2), 'utf8');
  return record;
}

export async function loadThemeCurations() {
  try {
    const raw = await fsp.readFile(CURATIONS_FILE, 'utf8');
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export async function saveThemeCuration(curation) {
  await fsp.mkdir(USER_STATE_ROOT, { recursive: true });
  const list = await loadThemeCurations();
  const next = [
    { ...curation, updatedAt: new Date().toISOString() },
    ...list.filter((c) => c.id !== curation.id),
  ].slice(0, 35);
  await fsp.writeFile(CURATIONS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

// ============================================================================
// 2. OBSIDIAN PRIMARY VAULT AUTO-DETECTION (3 Sibling Folders: 读书笔记 / 观影笔记 / 游戏笔记)
// ============================================================================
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
    return Object.entries(parsed?.vaults || {})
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

export function resolveObsidianVaultStatus(cfg = {}, overrideVaultRoot = '') {
  const rawCustom = String(overrideVaultRoot || cfg.obsidianVaultRoot || '').trim();
  const knownVaults = detectLocalObsidianVaults();

  let vaultRoot = '';
  let isAutoDetected = false;

  if (rawCustom) {
    vaultRoot = rawCustom.startsWith('~/')
      ? path.join(os.homedir(), rawCustom.slice(2))
      : rawCustom;
  } else if (knownVaults.length > 0) {
    isAutoDetected = true;
    vaultRoot = knownVaults[0].path;
  }

  if (!vaultRoot) {
    return {
      ready: false,
      isAutoDetected: false,
      vaultRoot: '',
      vaultRootMasked: '',
      vaultLabel: '',
      wereadPluginDir: '',
      hasWereadPlugin: false,
    };
  }

  let wereadPluginDir = '';
  for (const cand of ['微信读书', 'WeRead']) {
    try {
      if (fs.statSync(path.join(vaultRoot, cand)).isDirectory()) {
        wereadPluginDir = cand;
        break;
      }
    } catch {
      // ignore
    }
  }

  const isIcloud = vaultRoot.includes('iCloud~md~obsidian');
  const baseName = path.basename(vaultRoot);
  const vaultLabel =
    isIcloud && baseName === 'Documents' ? 'iCloud Obsidian 主库' : baseName || 'Obsidian';

  return {
    ready: true,
    isAutoDetected,
    vaultRoot,
    vaultRootMasked: maskHomePath(vaultRoot),
    vaultLabel,
    wereadPluginDir,
    hasWereadPlugin: Boolean(wereadPluginDir),
    directoriesMasked: `${maskHomePath(vaultRoot)}/{读书笔记, 观影笔记, 游戏笔记}`,
  };
}

export function findExistingWereadRawLink(vaultStatus, safeTitle) {
  if (!vaultStatus?.vaultRoot || !vaultStatus?.wereadPluginDir) return '';
  const dir = path.join(vaultStatus.vaultRoot, vaultStatus.wereadPluginDir);
  try {
    if (fs.existsSync(path.join(dir, `${safeTitle}.md`))) {
      return `${vaultStatus.wereadPluginDir}/${safeTitle}`;
    }
    const shortPrefix = safeTitle.split(/[：:（(]/)[0].trim();
    if (shortPrefix.length >= 2) {
      const hit = fs
        .readdirSync(dir)
        .find(
          (f) =>
            f.endsWith('.md') &&
            f.replace(/\.md$/i, '').split(/[：:（(]/)[0].trim() === shortPrefix
        );
      if (hit) return `${vaultStatus.wereadPluginDir}/${hit.replace(/\.md$/i, '')}`;
    }
  } catch {
    // ignore
  }
  return '';
}

// ============================================================================
// 3. TRI-MEDIA SECOND-BRAIN MEMORY SCANNER (<50ms with iCloud dataless skip)
// ============================================================================
let vaultIndexCache = {
  vaultRoot: '',
  expiresAt: 0,
  entries: [],
  vaultLinkMap: {},
};

function parseVaultNoteMarkdown(rawText, fallbackTitle, relLinkTarget, folderMediaHint) {
  let title = fallbackTitle;
  let creator = '';
  let category = '';
  let intro = '';
  let mediaHint = folderMediaHint;

  const fmMatch = rawText.match(/^---\n([\s\S]*?)\n---/);
  if (fmMatch) {
    const fm = fmMatch[1];
    const getFm = (k) => {
      const m = fm.match(new RegExp(`^${k}:\\s*["']?([^"'\\n]+)["']?`, 'm'));
      return m ? m[1].trim() : '';
    };
    title = getFm('title') || getFm('book') || title;
    creator = getFm('author') || getFm('director') || getFm('developer');
    category = getFm('category') || getFm('genre');
    if (getFm('media_type')) mediaHint = getFm('media_type');
  }

  const catLine = rawText.match(/^>\s*-\s*分类[：:]\s*(.+)$/m);
  if (catLine && !category) category = catLine[1].trim();
  const introLine = rawText.match(/^>\s*-\s*简介[：:]\s*(.+)$/m);
  if (introLine) intro = introLine[1].trim().slice(0, 260);

  const highlights = [];
  const thoughts = [];
  let reviewSnippet = '';

  const lines = rawText.split('\n');
  let inReviewSection = false;
  const reviewLines = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^#\s*本书评论/.test(trimmed) || /^##\s*附：我的第一人称/.test(trimmed)) {
      inReviewSection = true;
      continue;
    }
    if (inReviewSection) {
      if (!trimmed || trimmed.startsWith('## 书评') || trimmed.startsWith('^') || trimmed.startsWith('⏱')) {
        continue;
      }
      const cleaned = trimmed.replace(/\s*\^[A-Za-z0-9-]+$/, '').trim();
      if (cleaned.length >= 12 && reviewLines.length < 3) reviewLines.push(cleaned);
      continue;
    }
    if (trimmed.startsWith('> 📌')) {
      const hl = trimmed.replace(/^>\s*📌\s*/, '').replace(/\s*\^[A-Za-z0-9-]+$/, '').trim();
      if (hl.length >= 10 && highlights.length < 4) highlights.push(hl.slice(0, 140));
    } else if (trimmed.includes('💭')) {
      const th = trimmed.replace(/^[-*>\s]*💭\s*/, '').replace(/\s*\^[A-Za-z0-9-]+$/, '').trim();
      if (th.length >= 4 && thoughts.length < 4) thoughts.push(th.slice(0, 140));
    }
  }

  if (reviewLines.length > 0) {
    reviewSnippet = reviewLines.join(' ').slice(0, 230);
  } else {
    const oneLinerMatch = rawText.match(/一句话底牌\*\*[：:]\s*(.+)$/m);
    if (oneLinerMatch) reviewSnippet = oneLinerMatch[1].trim().slice(0, 220);
  }

  return {
    title,
    creator,
    category,
    intro,
    mediaHint,
    linkTarget: relLinkTarget,
    highlights,
    thoughts,
    reviewSnippet,
  };
}

export function scanTriMediaVaultIndex(vaultStatus) {
  if (!vaultStatus?.ready || !vaultStatus?.vaultRoot) {
    return { entries: [], vaultLinkMap: {}, vaultTitles: [] };
  }
  const now = Date.now();
  if (vaultIndexCache.vaultRoot === vaultStatus.vaultRoot && now < vaultIndexCache.expiresAt) {
    return {
      entries: vaultIndexCache.entries,
      vaultLinkMap: vaultIndexCache.vaultLinkMap,
      vaultTitles: Object.keys(vaultIndexCache.vaultLinkMap),
    };
  }

  if (!vaultIndexCache.entries.length && fs.existsSync(VAULT_INDEX_CACHE_FILE)) {
    try {
      const cached = JSON.parse(fs.readFileSync(VAULT_INDEX_CACHE_FILE, 'utf8'));
      if (
        cached?.vaultRoot === vaultStatus.vaultRoot &&
        Array.isArray(cached.entries) &&
        now - Number(cached.savedAt || 0) < 10 * 60_000
      ) {
        vaultIndexCache = {
          vaultRoot: vaultStatus.vaultRoot,
          expiresAt: now + 5 * 60_000,
          entries: cached.entries,
          vaultLinkMap: cached.vaultLinkMap || {},
        };
        return {
          entries: vaultIndexCache.entries,
          vaultLinkMap: vaultIndexCache.vaultLinkMap,
          vaultTitles: Object.keys(vaultIndexCache.vaultLinkMap),
        };
      }
    } catch {
      // rebuild below
    }
  }

  const entries = [];
  const vaultLinkMap = {};
  const SKIP_FILES = new Set(['深读归档书单.md', '深读观影总表.md', '深读游戏总表.md']);

  const scanDir = (absDir, relPrefix, mediaHint, maxDepth = 2, depth = 0) => {
    if (depth > maxDepth || !fs.existsSync(absDir)) return;
    let items = [];
    try {
      items = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (it.name.startsWith('.') || it.name === '主题书单') continue;
      const fullPath = path.join(absDir, it.name);
      const relPath = relPrefix ? `${relPrefix}/${it.name}` : it.name;
      if (it.isDirectory()) {
        scanDir(fullPath, relPath, mediaHint, maxDepth, depth + 1);
      } else if (it.isFile() && it.name.endsWith('.md') && !SKIP_FILES.has(it.name)) {
        try {
          const baseTitle = it.name.replace(/\.md$/i, '');
          const linkTarget = relPath.replace(/\.md$/i, '');
          const cleanWorkName = baseTitle
            .replace(/-(?:读书笔记|拉片档案|通关档案|读后感|个人影评|个人游评)$/, '')
            .trim();
          const shortKey = cleanWorkName.split(/[：:（(]/)[0].trim();

          // Prefer deep archive notes over raw WeRead sync files as wikilink targets
          const isDeepNote = /-(?:读书笔记|拉片档案|通关档案)$/.test(baseTitle) || relPrefix.startsWith('读书笔记') || relPrefix.startsWith('观影笔记') || relPrefix.startsWith('游戏笔记');
          if (cleanWorkName.length >= 2 && (!vaultLinkMap[cleanWorkName] || isDeepNote)) {
            vaultLinkMap[cleanWorkName] = linkTarget;
          }
          if (shortKey.length >= 2 && (!vaultLinkMap[shortKey] || isDeepNote)) {
            vaultLinkMap[shortKey] = linkTarget;
          }

          const stat = fs.statSync(fullPath);
          if (stat.size > 512 * 1024) continue;

          // Skip synchronous iCloud download on dataless placeholder files
          if (process.platform === 'darwin' && stat.size > 0 && stat.blocks === 0) {
            entries.push({
              title: cleanWorkName,
              creator: '',
              category: '',
              intro: '',
              mediaHint,
              linkTarget,
              highlights: [],
              thoughts: [],
              reviewSnippet: '',
            });
            continue;
          }

          const raw = fs.readFileSync(fullPath, 'utf8');
          const parsed = parseVaultNoteMarkdown(raw, cleanWorkName, linkTarget, mediaHint);
          entries.push(parsed);
        } catch {
          // ignore
        }
      }
    }
  };

  if (vaultStatus.wereadPluginDir) {
    scanDir(
      path.join(vaultStatus.vaultRoot, vaultStatus.wereadPluginDir),
      vaultStatus.wereadPluginDir,
      '书籍',
      1
    );
  }
  scanDir(path.join(vaultStatus.vaultRoot, '读书笔记'), '读书笔记', '书籍', 2);
  scanDir(path.join(vaultStatus.vaultRoot, '观影笔记'), '观影笔记', '影视', 2);
  scanDir(path.join(vaultStatus.vaultRoot, '游戏笔记'), '游戏笔记', '游戏', 2);

  vaultIndexCache = {
    vaultRoot: vaultStatus.vaultRoot,
    expiresAt: now + 5 * 60_000,
    entries,
    vaultLinkMap,
  };

  fsp
    .mkdir(USER_STATE_ROOT, { recursive: true })
    .then(() =>
      fsp.writeFile(
        VAULT_INDEX_CACHE_FILE,
        JSON.stringify({
          vaultRoot: vaultStatus.vaultRoot,
          savedAt: now,
          entries,
          vaultLinkMap,
        }),
        'utf8'
      )
    )
    .catch(() => {});

  return {
    entries,
    vaultLinkMap,
    vaultTitles: Object.keys(vaultLinkMap),
  };
}

export function invalidateVaultCache() {
  vaultIndexCache.expiresAt = 0;
}

function extractBigrams(text) {
  const clean = String(text || '')
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ')
    .trim();
  const tokens = new Set();
  for (const part of clean.split(/\s+/)) {
    if (!part) continue;
    if (/^[a-z0-9]{3,}$/.test(part)) tokens.add(part);
    else {
      for (let i = 0; i < part.length - 1; i++) {
        const bg = part.slice(i, i + 2);
        if (!/^(本书|本片|游戏|作者|导演|玩家|我们|一个|可以|通过|以及|故事|世界)$/.test(bg)) {
          tokens.add(bg);
        }
      }
    }
  }
  return tokens;
}

export function retrieveRelatedTriMediaMemories(vaultStatus, currentWork = {}, limit = 5) {
  const { entries, vaultLinkMap, vaultTitles } = scanTriMediaVaultIndex(vaultStatus);
  if (!entries.length) {
    return { relatedMemories: [], vaultLinkMap: {}, vaultTitles: [], totalVaultWorks: 0 };
  }

  const curTitle = String(currentWork.title || '').replace(/^[《]|[》]$/g, '').trim();
  const curShort = curTitle.split(/[：:（(]/)[0].trim();
  const curCreator = String(currentWork.creator || '').trim();
  const queryBigrams = extractBigrams(
    `${curTitle} ${currentWork.category || ''} ${currentWork.intro || ''}`
  );

  const byTitle = new Map();
  for (const e of entries) {
    const normTitle = e.title.replace(/-(?:读书笔记|拉片档案|通关档案|读后感|个人影评|个人游评)$/, '').trim();
    const normShort = normTitle.split(/[：:（(]/)[0].trim();
    if (normTitle === curTitle || (curShort.length >= 2 && normShort === curShort)) {
      // Wait: if current work is a movie adaptation of a book in vault (e.g. different mediaHint!), KEEP IT with huge adaptation bonus!
      const curMediaLabel =
        currentWork.mediaType === 'screen' ? '影视' : currentWork.mediaType === 'game' ? '游戏' : '书籍';
      if (!e.mediaHint || e.mediaHint === curMediaLabel) continue;
    }

    let score = 0;
    if (curCreator && e.creator && e.creator === curCreator) score += 20;
    if (curShort.length >= 2 && normShort === curShort) score += 25; // Cross-media adaptation match!

    const candBigrams = extractBigrams(
      `${normTitle} ${e.category || ''} ${e.intro || ''} ${e.reviewSnippet || ''}`
    );
    let overlap = 0;
    for (const bg of queryBigrams) {
      if (candBigrams.has(bg)) overlap++;
    }
    score += Math.min(24, overlap * 2);

    if (e.reviewSnippet) score += 7;
    if (e.thoughts.length > 0) score += 6;
    if (e.highlights.length > 0) score += 3;

    const hasPersonal = e.thoughts.length > 0 || Boolean(e.reviewSnippet) || e.highlights.length > 0;
    if (!hasPersonal && score < 8) continue;

    const prev = byTitle.get(`${e.mediaHint}:${normTitle}`);
    if (!prev || score > prev.score) {
      byTitle.set(`${e.mediaHint}:${normTitle}`, {
        score,
        mediaHint: e.mediaHint || '知识库',
        title: normTitle,
        creator: e.creator || '',
        linkTarget: e.linkTarget,
        thoughts: e.thoughts.slice(0, 2),
        highlights: e.highlights.slice(0, 2),
        reviewSnippet: e.reviewSnippet || '',
      });
    }
  }

  const relatedMemories = Array.from(byTitle.values())
    .filter((x) => x.score >= 5)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return {
    relatedMemories,
    vaultLinkMap,
    vaultTitles,
    totalVaultWorks: vaultTitles.length,
  };
}

// ============================================================================
// 4. THREE-DIRECTORY OBSIDIAN ARCHIVER + MOC UPDATER
// ============================================================================
export async function upsertMediaMocIndex(vaultRoot, mediaType, item) {
  const spec = getMediaArchiveSpec(mediaType);
  const mediaBaseDir = path.join(vaultRoot, spec.folder);
  await fsp.mkdir(mediaBaseDir, { recursive: true });
  const mocPath = path.join(mediaBaseDir, spec.mocFile);
  const today = new Date().toISOString().slice(0, 10);

  const markerKey = safeFileId(item.itemId || item.safeTitle);
  const startTag = `<!-- WORK_START:${markerKey} -->`;
  const endTag = `<!-- WORK_END:${markerKey} -->`;

  const links = [];
  if (item.hasNotes) {
    links.push(`[[${spec.folder}/${item.safeTitle}/${item.safeTitle}-${spec.suffixNote}|${spec.suffixNote}]]`);
  }
  if (item.hasCanvas) {
    links.push(`[[${spec.folder}/${item.safeTitle}/${item.safeTitle}-思维导图.canvas|导图白板]]`);
  }
  if (item.hasEssay) {
    links.push(`[[${spec.folder}/${item.safeTitle}/${item.safeTitle}-${spec.suffixEssay}|${spec.suffixEssay}]]`);
  }
  if (item.wereadRawLink) {
    links.push(`[[${item.wereadRawLink}|微信读书原书划线档]]`);
  }

  const creatorRole = mediaType === 'screen' ? '导演/主创' : mediaType === 'game' ? '开发/平台' : '作者';
  const blockLines = [
    startTag,
    `### 《${item.safeTitle}》`,
    `- **${creatorRole}**：${item.creator || '—'} · **类型**：${item.genreLabel || '深读'} · **完结**：${item.finishedDate || today} · **归档**：${today}`,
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
      `doc_type: ninth-art-${mediaType}-moc`,
      `updated_at: ${today}`,
      'tags:',
      `  - ${spec.folder}`,
      '  - 第九艺术',
      '  - MOC',
      '---',
      '',
      `# ${spec.mocTitle}`,
      '',
      '> [!info] 跨目录知识图谱导航',
      '> [[读书笔记/深读归档书单|读书笔记总表]] · [[观影笔记/深读观影总表|观影笔记总表]] · [[游戏笔记/深读游戏总表|游戏笔记总表]]',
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
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const blockRegex = new RegExp(`${escRe(startTag)}[\\s\\S]*?${escRe(endTag)}`, 'm');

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

export async function archiveCrossMediaCurationToObsidian(vaultStatus, payload = {}) {
  const safeTheme = String(payload.themeTitle || '跨媒介深读主题单')
    .replace(/[\\/:*?"<>|]/g, '')
    .trim()
    .slice(0, 60);

  const themeDir = path.join(vaultStatus.vaultRoot, '读书笔记/主题书单');
  await fsp.mkdir(themeDir, { recursive: true });
  const filePath = path.join(themeDir, `${safeTheme}.md`);
  const today = new Date().toISOString().slice(0, 10);

  const { vaultLinkMap } = scanTriMediaVaultIndex(vaultStatus);
  const items = Array.isArray(payload.books) ? payload.books : [];

  const rows = items.map((b, idx) => {
    const cleanT = String(b.title || '')
      .replace(/^[《]|[》]$/g, '')
      .replace(/[\\/:*?"<>|]/g, '')
      .trim();
    const mLabel = b.mediaType === 'screen' ? '影视' : b.mediaType === 'game' ? '游戏' : '书籍';
    const targetLink = vaultLinkMap[cleanT] || vaultLinkMap[cleanT.split(/[：:（(]/)[0].trim()];
    const titleCell = targetLink ? `[[${targetLink}|《${cleanT}》]]` : `《${cleanT}》`;
    return `| ${idx + 1} | ${mLabel} | ${titleCell} | ${b.creator || b.author || '—'} | ${b.takeaway || '—'} |`;
  });

  const md = [
    '---',
    'doc_type: ninth-art-cross-media-curation',
    `title: "${safeTheme.replace(/"/g, '\\"')}"`,
    `item_count: ${items.length}`,
    `created_at: ${today}`,
    'tags:',
    '  - 跨媒介策展',
    '  - 第九艺术',
    '  - MOC',
    '---',
    '',
    `# ${safeTheme}`,
    '',
    '> [!abstract] 书 · 影 · 游 跨界共鸣暗线',
    payload.coreThread ? `> ${payload.coreThread}` : '> 跨媒介深读主题串讲',
    '> - **三维总表**：[[读书笔记/深读归档书单|读书总表]] · [[观影笔记/深读观影总表|观影总表]] · [[游戏笔记/深读游戏总表|游戏总表]]',
    '',
    '## 入选作品矩阵',
    '',
    '| # | 媒介 | 作品（双链直达） | 作者 / 导演 / 工作室 | 一句话独特定位 |',
    '| :-: | :-: | --- | --- | --- |',
    ...rows,
    '',
    '## 跨媒介横向深度串讲',
    '',
    String(payload.essayMarkdown || '').trim(),
    '',
  ].join('\n');

  await fsp.writeFile(filePath, md, 'utf8');
  invalidateVaultCache();
  return {
    filePath,
    openUri: `obsidian://open?path=${encodeURIComponent(filePath)}`,
  };
}
