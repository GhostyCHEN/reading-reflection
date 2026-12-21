import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

// Canonical machine-wide persistent storage shared between CLI Skill & Web Studio
// Lives in ~/.weread-reflection/ (outside the Git repository, zero secret/data leak risk)
export const USER_STATE_ROOT = path.join(os.homedir(), '.weread-reflection');
export const SHARED_SESSIONS_DIR = path.join(USER_STATE_ROOT, 'sessions');
export const CURATIONS_FILE = path.join(USER_STATE_ROOT, 'theme-curations.json');
export const VAULT_INDEX_CACHE_FILE = path.join(USER_STATE_ROOT, 'obsidian-vault-index.json');

function safeFileId(id) {
  return String(id || '')
    .replace(/[^A-Za-z0-9\u4e00-\u9fa5_-]/g, '_')
    .slice(0, 80);
}

// ============================================================================
// 1. PERSISTENT SESSIONS (CLI <-> Web Seamless Handoff)
// ============================================================================
export async function loadAllDiskSessions() {
  try {
    await fsp.mkdir(SHARED_SESSIONS_DIR, { recursive: true });
    const files = await fsp.readdir(SHARED_SESSIONS_DIR);
    const sessions = {};
    for (const f of files) {
      if (!f.endsWith('.json')) continue;
      try {
        const raw = await fsp.readFile(path.join(SHARED_SESSIONS_DIR, f), 'utf8');
        const parsed = JSON.parse(raw);
        const bid = parsed?.bookId || f.replace(/\.json$/i, '');
        if (bid) sessions[String(bid)] = parsed;
      } catch {
        // skip corrupted file
      }
    }
    return sessions;
  } catch {
    return {};
  }
}

export async function saveDiskSession(bookId, sessionPayload = {}) {
  if (!bookId) return null;
  await fsp.mkdir(SHARED_SESSIONS_DIR, { recursive: true });
  const fileId = safeFileId(bookId);
  const targetFile = path.join(SHARED_SESSIONS_DIR, `${fileId}.json`);
  const record = {
    ...sessionPayload,
    bookId: String(bookId),
    updatedAt: new Date().toISOString(),
  };
  await fsp.writeFile(targetFile, JSON.stringify(record, null, 2), 'utf8');
  return record;
}

export async function deleteDiskSession(bookId) {
  if (!bookId) return;
  const fileId = safeFileId(bookId);
  const targetFile = path.join(SHARED_SESSIONS_DIR, `${fileId}.json`);
  try {
    await fsp.unlink(targetFile);
  } catch {
    // ignore if absent
  }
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
  ].slice(0, 30);
  await fsp.writeFile(CURATIONS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

// ============================================================================
// 2. OBSIDIAN VAULT SECOND-BRAIN MEMORY SCANNER (144+ WeRead & Book Notes)
// ============================================================================
let vaultIndexCache = {
  vaultRoot: '',
  expiresAt: 0,
  entries: [],
  vaultBookTitles: [],
};

function parseWereadPluginMarkdown(rawText, fallbackTitle, relLinkTarget) {
  let title = fallbackTitle;
  let author = '';
  let category = '';
  let intro = '';
  let bookId = '';

  const fmMatch = rawText.match(/^---\n([\s\S]*?)\n---/);
  if (fmMatch) {
    const fm = fmMatch[1];
    const getFm = (k) => {
      const m = fm.match(new RegExp(`^${k}:\\s*["']?([^"'\\n]+)["']?`, 'm'));
      return m ? m[1].trim() : '';
    };
    title = getFm('title') || title;
    author = getFm('author');
    category = getFm('category') || getFm('genre');
    bookId = getFm('bookId');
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
    if (/^#\s*本书评论/.test(trimmed) || /^##\s*附：我的第一人称读后感/.test(trimmed)) {
      inReviewSection = true;
      continue;
    }
    if (inReviewSection) {
      if (
        !trimmed ||
        trimmed.startsWith('## 书评') ||
        trimmed.startsWith('^') ||
        trimmed.startsWith('⏱')
      ) {
        continue;
      }
      const cleaned = trimmed.replace(/\s*\^[A-Za-z0-9-]+$/, '').trim();
      if (cleaned.length >= 12 && reviewLines.length < 4) {
        reviewLines.push(cleaned);
      }
      continue;
    }

    if (trimmed.startsWith('> 📌')) {
      const hl = trimmed
        .replace(/^>\s*📌\s*/, '')
        .replace(/\s*\^[A-Za-z0-9-]+$/, '')
        .trim();
      if (hl.length >= 10 && highlights.length < 5) {
        highlights.push(hl.slice(0, 140));
      }
    } else if (trimmed.includes('💭')) {
      const th = trimmed
        .replace(/^[-*>\s]*💭\s*/, '')
        .replace(/\s*\^[A-Za-z0-9-]+$/, '')
        .trim();
      if (th.length >= 4 && thoughts.length < 5) {
        thoughts.push(th.slice(0, 140));
      }
    }
  }

  if (reviewLines.length > 0) {
    reviewSnippet = reviewLines.join(' ').slice(0, 240);
  } else {
    // Check if it's a custom reading note in 读书笔记/
    const oneLinerMatch = rawText.match(/一句话底牌\*\*[：:]\s*(.+)$/m);
    if (oneLinerMatch) {
      reviewSnippet = oneLinerMatch[1].trim().slice(0, 220);
    }
  }

  return {
    bookId,
    title,
    author,
    category,
    intro,
    linkTarget: relLinkTarget,
    highlights,
    thoughts,
    reviewSnippet,
  };
}

export function scanVaultReadingIndex(target) {
  if (!target?.ready || !target?.vaultRoot) {
    return { entries: [], vaultBookTitles: [] };
  }
  const now = Date.now();
  if (vaultIndexCache.vaultRoot === target.vaultRoot && now < vaultIndexCache.expiresAt) {
    return {
      entries: vaultIndexCache.entries,
      vaultBookTitles: vaultIndexCache.vaultBookTitles,
    };
  }

  // Try warm disk cache first (valid for 10 minutes) so cold restarts respond in <5ms
  if (!vaultIndexCache.entries.length && fs.existsSync(VAULT_INDEX_CACHE_FILE)) {
    try {
      const cached = JSON.parse(fs.readFileSync(VAULT_INDEX_CACHE_FILE, 'utf8'));
      if (
        cached?.vaultRoot === target.vaultRoot &&
        Array.isArray(cached.entries) &&
        now - Number(cached.savedAt || 0) < 10 * 60_000
      ) {
        vaultIndexCache = {
          vaultRoot: target.vaultRoot,
          expiresAt: now + 5 * 60_000,
          entries: cached.entries,
          vaultBookTitles: cached.vaultBookTitles || [],
        };
        return {
          entries: vaultIndexCache.entries,
          vaultBookTitles: vaultIndexCache.vaultBookTitles,
        };
      }
    } catch {
      // rebuild index below
    }
  }

  const entries = [];
  const titleSet = new Set();

  const scanMarkdownDir = (absDir, relPrefix, maxDepth = 2, depth = 0) => {
    if (depth > maxDepth || !fs.existsSync(absDir)) return;
    let items = [];
    try {
      items = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (it.name.startsWith('.')) continue;
      const fullPath = path.join(absDir, it.name);
      const relPath = relPrefix ? `${relPrefix}/${it.name}` : it.name;
      if (it.isDirectory()) {
        scanMarkdownDir(fullPath, relPath, maxDepth, depth + 1);
      } else if (
        it.isFile() &&
        it.name.endsWith('.md') &&
        it.name !== '深读归档书单.md' &&
        !it.name.startsWith('主题书单-')
      ) {
        try {
          const baseTitle = it.name.replace(/\.md$/i, '');
          const linkTarget = relPath.replace(/\.md$/i, '');
          const cleanBase = baseTitle.replace(/-(?:读书笔记|读后感)$/, '').trim();
          if (cleanBase.length >= 2) titleSet.add(cleanBase);

          const stat = fs.statSync(fullPath);
          if (stat.size > 512 * 1024) continue;

          // Skip synchronous iCloud download on evicted/dataless placeholder files (st_blocks === 0)
          const isDatalessIcloud =
            process.platform === 'darwin' && stat.size > 0 && stat.blocks === 0;
          if (isDatalessIcloud) {
            entries.push({
              bookId: '',
              title: cleanBase,
              author: '',
              category: '',
              intro: '',
              linkTarget,
              highlights: [],
              thoughts: [],
              reviewSnippet: '',
            });
            continue;
          }

          const raw = fs.readFileSync(fullPath, 'utf8');
          const parsed = parseWereadPluginMarkdown(raw, baseTitle, linkTarget);
          entries.push(parsed);
          const cleanName = parsed.title.replace(/-(?:读书笔记|读后感)$/, '').trim();
          if (cleanName.length >= 2) titleSet.add(cleanName);
        } catch {
          // ignore unreadable file
        }
      }
    }
  };

  if (target.wereadPluginDir) {
    scanMarkdownDir(
      path.join(target.vaultRoot, target.wereadPluginDir),
      target.wereadPluginDir,
      1
    );
  }
  if (target.archiveBaseDir) {
    const relArchive = target.archiveBaseDir.startsWith(`${target.vaultRoot}${path.sep}`)
      ? path.relative(target.vaultRoot, target.archiveBaseDir).split(path.sep).join('/')
      : '';
    scanMarkdownDir(target.archiveBaseDir, relArchive, 2);
  }

  const vaultBookTitles = Array.from(titleSet);
  vaultIndexCache = {
    vaultRoot: target.vaultRoot,
    expiresAt: now + 5 * 60_000,
    entries,
    vaultBookTitles,
  };

  // Persist index cache asynchronously for instant future startups
  fsp
    .mkdir(USER_STATE_ROOT, { recursive: true })
    .then(() =>
      fsp.writeFile(
        VAULT_INDEX_CACHE_FILE,
        JSON.stringify({
          vaultRoot: target.vaultRoot,
          savedAt: now,
          entries,
          vaultBookTitles,
        }),
        'utf8'
      )
    )
    .catch(() => {});

  return { entries, vaultBookTitles };
}

function extractBigrams(text) {
  const clean = String(text || '')
    .toLowerCase()
    .replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ')
    .trim();
  const tokens = new Set();
  for (const part of clean.split(/\s+/)) {
    if (!part) continue;
    if (/^[a-z0-9]{3,}$/.test(part)) {
      tokens.add(part);
    } else {
      for (let i = 0; i < part.length - 1; i++) {
        const bg = part.slice(i, i + 2);
        if (!/^(本书|作者|我们|一个|可以|通过|以及|介绍|内容|历史|研究)$/.test(bg)) {
          tokens.add(bg);
        }
      }
    }
  }
  return tokens;
}

export function retrieveRelatedObsidianMemories(target, currentBook = {}, limit = 5) {
  const { entries, vaultBookTitles } = scanVaultReadingIndex(target);
  if (!entries.length) {
    return { relatedMemories: [], vaultBookTitles: [], totalVaultBooks: 0 };
  }

  const curTitle = String(currentBook.title || '')
    .replace(/^[《]|[》]$/g, '')
    .trim();
  const curShort = curTitle.split(/[：:（(]/)[0].trim();
  const curId = String(currentBook.bookId || '');
  const curAuthor = String(currentBook.author || '').trim();
  const curCatTop = String(currentBook.category || '').split(/[-/]/)[0].trim();
  const queryBigrams = extractBigrams(
    `${curTitle} ${currentBook.category || ''} ${currentBook.intro || ''}`
  );

  // Deduplicate by normalized book title (prefer entry with richer thoughts/reviews)
  const byTitle = new Map();
  for (const e of entries) {
    const normTitle = e.title.replace(/-(?:读书笔记|读后感)$/, '').trim();
    const normShort = normTitle.split(/[：:（(]/)[0].trim();
    if (
      (curId && e.bookId === curId) ||
      normTitle === curTitle ||
      (curShort.length >= 2 && normShort === curShort)
    ) {
      continue;
    }

    let score = 0;
    if (curAuthor && e.author && e.author === curAuthor) score += 20;
    const entryCatTop = String(e.category || '').split(/[-/]/)[0].trim();
    if (curCatTop && entryCatTop && curCatTop === entryCatTop) score += 9;

    const candBigrams = extractBigrams(
      `${normTitle} ${e.category || ''} ${e.intro || ''} ${e.reviewSnippet || ''}`
    );
    let overlap = 0;
    for (const bg of queryBigrams) {
      if (candBigrams.has(bg)) overlap++;
    }
    score += Math.min(22, overlap * 2);

    // Reward entries where the user actually highlighted or wrote personal thoughts/reviews
    const hasPersonalNotes =
      e.thoughts.length > 0 || Boolean(e.reviewSnippet) || e.highlights.length > 0;
    if (e.reviewSnippet) score += 7;
    if (e.thoughts.length > 0) score += 6;
    if (e.highlights.length > 0) score += 3;

    if (!hasPersonalNotes && score < 8) continue;

    const prev = byTitle.get(normTitle);
    if (!prev || score > prev.score) {
      byTitle.set(normTitle, {
        score,
        title: normTitle,
        author: e.author || '',
        category: e.category || '',
        linkTarget: e.linkTarget,
        thoughts: e.thoughts.slice(0, 2),
        highlights: e.highlights.slice(0, 2),
        reviewSnippet: e.reviewSnippet || '',
      });
    }
  }

  const ranked = Array.from(byTitle.values())
    .filter((x) => x.score >= 4)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return {
    relatedMemories: ranked,
    vaultBookTitles,
    totalVaultBooks: vaultBookTitles.length,
  };
}

// ============================================================================
// 3. MULTI-BOOK THEME CURATION ARCHIVER TO OBSIDIAN
// ============================================================================
export async function archiveThemeCurationToObsidian(target, payload = {}) {
  const safeTheme = String(payload.themeTitle || '近期深读主题书单')
    .replace(/[\\/:*?"<>|]/g, '')
    .trim()
    .slice(0, 60);

  const themeDir = path.join(target.archiveBaseDir, '主题书单');
  await fsp.mkdir(themeDir, { recursive: true });
  const filePath = path.join(themeDir, `${safeTheme}.md`);
  const today = new Date().toISOString().slice(0, 10);

  const books = Array.isArray(payload.books) ? payload.books : [];
  const subPrefix =
    target.vaultRoot && target.archiveBaseDir.startsWith(`${target.vaultRoot}${path.sep}`)
      ? `${path.relative(target.vaultRoot, target.archiveBaseDir).split(path.sep).join('/')}/`
      : '';

  const bookRows = books.map((b, idx) => {
    const cleanB = String(b.title || '')
      .replace(/^[《]|[》]$/g, '')
      .replace(/[\\/:*?"<>|]/g, '')
      .trim();
    const hasArchiveNote = fs.existsSync(
      path.join(target.archiveBaseDir, cleanB, `${cleanB}-读书笔记.md`)
    );
    const hasWereadNote =
      target.wereadPluginDir &&
      fs.existsSync(path.join(target.vaultRoot, target.wereadPluginDir, `${cleanB}.md`));
    const linkExpr = hasArchiveNote
      ? `[[${subPrefix}${cleanB}/${cleanB}-读书笔记|《${cleanB}》]]`
      : hasWereadNote
        ? `[[${target.wereadPluginDir}/${cleanB}|《${cleanB}》]]`
        : `《${cleanB}》`;
    return `| ${idx + 1} | ${linkExpr} | ${b.author || '—'} | ${b.takeaway || '—'} |`;
  });

  const md = [
    '---',
    'doc_type: reading-reflection-theme-curation',
    `title: "${safeTheme.replace(/"/g, '\\"')}"`,
    `book_count: ${books.length}`,
    `created_at: ${today}`,
    'tags:',
    '  - 主题书单',
    '  - 读书综述',
    '  - MOC',
    '---',
    '',
    `# ${safeTheme}`,
    '',
    '> [!abstract] 主题串讲核心脉络',
    payload.coreThread ? `> ${payload.coreThread}` : '> 多书横向对比与私人推荐书单',
    `> - **关联总表**：[[${subPrefix}深读归档书单|深读归档书单]]`,
    '',
    '## 入选书目与定位对照',
    '',
    '| # | 书名（双链直达） | 作者 | 一句话独特定位 |',
    '| :-: | --- | --- | --- |',
    ...bookRows,
    '',
    '## 跨书横向深度串讲',
    '',
    String(payload.essayMarkdown || '').trim(),
    '',
  ].join('\n');

  await fsp.writeFile(filePath, md, 'utf8');
  return {
    filePath,
    openUri: `obsidian://open?path=${encodeURIComponent(filePath)}`,
  };
}
