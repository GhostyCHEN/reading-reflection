// Unified Tri-Media Connectors for Ninth Art Studio:
// 1. Books: WeRead Agent Gateway + Douban RSS ("读过")
// 2. Screen (Movies/TV/Anime): Trakt API v2 + TMDB (zh-CN) + Douban RSS ("看过") + Bangumi / iTunes CN keyless fallback
// 3. Games (PC/PS5/Switch): Steam Web API & Store CN (keyless details/reviews) + PS5 PSN (psn-api) + Douban RSS ("玩过") + Bangumi Games (keyless Switch/console search)

const WEREAD_GATEWAY = 'https://i.weread.qq.com/api/agent/gateway';
const WEREAD_SKILL_VERSION = '1.0.6';
const BGM_UA = 'GhostyCHEN/ninth-art-skill (https://github.com/GhostyCHEN)';
const TRAKT_UA = 'NinthArtStudio/1.2 (+https://github.com/GhostyCHEN/reading-reflection)';
const STEAM_ID64_BASE = 76561197960265728n;

const metaMemCache = new Map();

function cacheGet(key) {
  const hit = metaMemCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.exp) {
    metaMemCache.delete(key);
    return null;
  }
  return hit.val;
}

function cacheSet(key, val, ttlMs = 15 * 60_000) {
  metaMemCache.set(key, { val, exp: Date.now() + ttlMs });
  return val;
}

export function formatTs(unixSec) {
  if (!unixSec) return '';
  const ms = unixSec > 1e12 ? unixSec : unixSec * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().slice(0, 10);
}

export function formatDurationSec(seconds) {
  const s = Number(seconds || 0);
  if (s <= 0) return '';
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h > 0 ? `${h}小时${m > 0 ? `${m}分钟` : ''}` : `${m}分钟`;
}

function parseIsoDurationHours(iso = '') {
  // e.g. "PT48H30M12S" from PSN getUserPlayedGames
  const m = String(iso || '').match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/i);
  if (!m) return 0;
  const h = Number(m[1] || 0);
  const min = Number(m[2] || 0);
  const sec = Number(m[3] || 0);
  return Math.round((h + min / 60 + sec / 3600) * 10) / 10;
}

function stripHtml(html = '') {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function proxyImg(url) {
  if (!url || !/^https?:\/\//i.test(url)) return '';
  return `/api/proxy-image?url=${encodeURIComponent(url)}`;
}

// ============================================================================
// GENRE CIRCUIT AUTO-DETECTION (3 Media x 10 Circuits)
// ============================================================================
export function detectTriMediaCircuit(mediaType, { category = '', title = '', intro = '' } = {}) {
  const blob = `${category} ${title} ${intro}`.toLowerCase();
  if (mediaType === 'screen') {
    if (/(纪录|传记|真实事件|documentary|biography)/i.test(blob)) return 'screen-docu';
    if (/(剧集|动画|番剧|第[一二三四五六七八九十\d]+季|season|series|anime|tv)/i.test(blob)) {
      if (/(悬疑|科幻|推理|犯罪|烧脑|thriller|mystery|sci-fi)/i.test(blob)) return 'screen-suspense';
      return 'screen-series';
    }
    if (/(悬疑|犯罪|科幻|推理|惊悚|反转|烧脑|mystery|thriller|sci-fi|crime)/i.test(blob)) {
      return 'screen-suspense';
    }
    return 'screen-drama';
  }

  if (mediaType === 'game') {
    if (/(卡牌|肉鸽|roguelike|roguelite|策略|模拟|经营|消除|节奏|休闲|独立|puzzle|deck|balatro)/i.test(blob)) {
      if (!/(剧情丰富|角色扮演|crpg|互动电影)/i.test(blob)) return 'game-mechanics';
    }
    if (/(动作|魂|开放世界|类银河恶魔城|箱庭|冒险|黑神话|塞尔达|法环|只狼|血源|怪物猎人|action|souls|open world)/i.test(blob)) {
      return 'game-exploration';
    }
    return 'game-narrative';
  }

  // Default: book
  if (/(小说|文学|推理|悬疑|科幻|奇幻|故事|武侠|言情|戏剧)/i.test(blob)) {
    return 'book-fiction';
  }
  if (/(医学|健康|养生|心理|职场|商业|管理|理财|效率|工具|方法|指南|编程|计算机|技术|科普|健身)/i.test(blob)) {
    return 'book-practical';
  }
  return 'book-history';
}

export const CIRCUIT_LABELS = {
  'book-history': '历史社科',
  'book-fiction': '文学叙事',
  'book-practical': '实用科普',
  'screen-drama': '剧情文艺',
  'screen-suspense': '悬疑科幻',
  'screen-series': '剧集番剧',
  'screen-docu': '纪实传记',
  'game-narrative': '叙事RPG',
  'game-exploration': '箱庭动作',
  'game-mechanics': '机制独立',
};

// ============================================================================
// 1. BOOKS CONNECTOR — WeRead Official Agent Gateway
// ============================================================================
export async function callWeread(apiKey, apiName, params = {}) {
  if (!apiKey) {
    const err = new Error('尚未配置微信读书 API Key');
    err.status = 401;
    throw err;
  }
  const resp = await fetch(WEREAD_GATEWAY, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      api_name: apiName,
      ...params,
      skill_version: WEREAD_SKILL_VERSION,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || (typeof data.errcode === 'number' && data.errcode !== 0)) {
    const err = new Error(data.errmsg || `微信读书接口返回错误 (${resp.status})`);
    err.status = resp.status === 401 ? 401 : 400;
    throw err;
  }
  return data;
}

export async function fetchWereadFinishedBooks(apiKey) {
  if (!apiKey) return [];
  const shelf = await callWeread(apiKey, '/shelf/sync');
  const books = Array.isArray(shelf.books) ? shelf.books : [];
  return books
    .filter((b) => Number(b.finishReading) === 1)
    .sort((a, b) => Number(b.readUpdateTime || 0) - Number(a.readUpdateTime || 0))
    .map((b) => {
      const genre = detectTriMediaCircuit('book', {
        category: b.category || '',
        title: b.title || '',
      });
      const cover = b.cover || '';
      return {
        itemId: `book-wr-${b.bookId}`,
        rawId: String(b.bookId),
        mediaType: 'book',
        source: 'weread',
        sourceLabel: '微信读书',
        title: b.title || '未命名书籍',
        creator: b.author || '佚名',
        cover,
        proxyCover: proxyImg(cover),
        backdrop: '',
        proxyBackdrop: '',
        category: b.category || '书籍',
        genre,
        genreLabel: CIRCUIT_LABELS[genre],
        finishedDate: formatTs(b.readUpdateTime),
        sortTs: Number(b.readUpdateTime || 0) * 1000,
        badgeMeta: '',
      };
    });
}

// ============================================================================
// 2. DOUBAN REXXAR + RSS CONNECTOR (Keyless! Covers 看过 / 玩过 / 读过)
// ============================================================================
const DOUBAN_STAR_MAP = {
  力荐: '★★★★★ 10',
  推荐: '★★★★☆ 8',
  还行: '★★★☆☆ 6',
  较差: '★★☆☆☆ 4',
  很差: '★☆☆☆☆ 2',
};

function extractDoubanUid(rawInput = '') {
  const s = String(rawInput || '').trim();
  if (!s) return '';
  const m = s.match(/douban\.com\/people\/([^/?#\s]+)/i);
  return m ? m[1] : s.replace(/^@/, '');
}

async function fetchDoubanRexxarCategory(uid, dbType, mediaType) {
  const url = `https://m.douban.com/rexxar/api/v2/user/${encodeURIComponent(uid)}/interests?type=${dbType}&status=done&count=20&start=0`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      Referer: `https://m.douban.com/mine/${dbType}`,
      Accept: 'application/json',
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (!resp.ok) {
    throw new Error(`豆瓣 Rexxar 接口返回 ${resp.status}`);
  }
  const data = await resp.json();
  const list = Array.isArray(data.interests) ? data.interests : [];
  return list
    .map((it) => {
      const sub = it.subject || {};
      const title = String(sub.title || '').trim();
      if (!title) return null;
      const subjectId = String(sub.id || it.id || Date.now());
      const cover = sub.pic?.large || sub.pic?.normal || sub.cover_url || '';
      const stars = Number(it.rating?.value || it.rating?.star_count || 0);
      const starStr = stars > 0 ? `${'★'.repeat(Math.min(5, Math.round(stars)))} ${stars * 2}/10` : '';
      const myComment = String(it.comment || '').trim();
      const createTime = String(it.create_time || '');
      const ts = Date.parse(createTime.replace(' ', 'T')) || Date.now();
      const finishedDate = createTime ? createTime.slice(0, 10) : new Date(ts).toISOString().slice(0, 10);
      const year = String(sub.year || '');
      const directors = (sub.directors || []).map((d) => d.name).filter(Boolean).slice(0, 2).join(' / ');
      const authors = (sub.author || []).slice(0, 2).join(' / ');
      const platforms = (it.platforms || sub.platforms || [])
        .map((p) => (typeof p === 'string' ? p : p?.name || ''))
        .filter(Boolean)
        .join(' / ');
      const creator =
        mediaType === 'screen'
          ? directors || (year ? `${year} 上映` : '豆瓣看过')
          : mediaType === 'game'
            ? platforms || '主机 / 豆瓣玩过'
            : authors || '豆瓣读过';
      const genresText = (sub.genres || []).join(' / ');
      const genre = detectTriMediaCircuit(mediaType, {
        category: `${genresText} ${sub.card_subtitle || ''}`,
        title,
      });

      return {
        itemId: `${mediaType}-douban-${subjectId}`,
        rawId: subjectId,
        mediaType,
        source: 'douban',
        sourceLabel: '豆瓣',
        title,
        year,
        creator,
        platform: mediaType === 'game' ? platforms || '' : '',
        cover,
        proxyCover: proxyImg(cover),
        backdrop: '',
        proxyBackdrop: '',
        category: genresText || (mediaType === 'screen' ? '影视' : mediaType === 'game' ? '游戏' : '书籍'),
        genre,
        genreLabel: CIRCUIT_LABELS[genre],
        finishedDate,
        sortTs: ts,
        myRating: starStr,
        myComment,
        externalLink: sub.url || `https://www.douban.com/subject/${subjectId}/`,
        badgeMeta: [starStr ? `豆瓣 ${stars}★` : '豆瓣已标', platforms || year].filter(Boolean).join(' · '),
      };
    })
    .filter(Boolean);
}

async function fetchDoubanRssFallback(uid) {
  const url = `https://www.douban.com/feed/people/${encodeURIComponent(uid)}/interests`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)',
      Accept: 'application/rss+xml, application/xml, text/xml',
    },
    signal: AbortSignal.timeout(8_000),
  });
  if (!resp.ok) return [];
  const xml = await resp.text();
  const itemBlocks = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
  const results = [];

  for (const block of itemBlocks) {
    const rawTitle = (
      block.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>/) ||
      block.match(/<title>([\s\S]*?)<\/title>/) ||
      []
    )[1]?.trim();
    if (!rawTitle) continue;

    let mediaType = '';
    let cleanTitle = '';
    if (rawTitle.startsWith('看过')) {
      mediaType = 'screen';
      cleanTitle = rawTitle.slice(2).trim();
    } else if (rawTitle.startsWith('玩过')) {
      mediaType = 'game';
      cleanTitle = rawTitle.slice(2).trim();
    } else if (rawTitle.startsWith('读过')) {
      mediaType = 'book';
      cleanTitle = rawTitle.slice(2).trim();
    } else {
      continue;
    }

    const link = (block.match(/<link>([^<]+)<\/link>/) || [])[1]?.trim() || '';
    const subjectId = (link.match(/subject\/(\d+)/) || [])[1] || `${Date.now()}-${results.length}`;
    const pubDateStr = (block.match(/<pubDate>([^<]+)<\/pubDate>/) || [])[1] || '';
    const pubTs = Date.parse(pubDateStr) || Date.now();
    const desc = (
      block.match(/<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/) ||
      block.match(/<description>([\s\S]*?)<\/description>/) ||
      []
    )[1] || '';

    const cover = (desc.match(/<img[^>]+src=["']([^"']+)["']/i) || [])[1] || '';
    const starWord = (desc.match(/推荐:\s*([^\s<]+)/) || [])[1] || '';
    const myRating = DOUBAN_STAR_MAP[starWord] || starWord;
    const commentMatch = desc.match(/备注:\s*([\s\S]*?)(?:<\/p>|$)/i);
    const myComment = commentMatch ? stripHtml(commentMatch[1]) : '';

    const genre = detectTriMediaCircuit(mediaType, { title: cleanTitle });
    results.push({
      itemId: `${mediaType}-douban-${subjectId}`,
      rawId: subjectId,
      mediaType,
      source: 'douban',
      sourceLabel: '豆瓣',
      title: cleanTitle,
      creator: mediaType === 'game' ? '主机 / 豆瓣标记' : '豆瓣标记',
      cover,
      proxyCover: proxyImg(cover),
      backdrop: '',
      proxyBackdrop: '',
      category: mediaType === 'screen' ? '影视' : mediaType === 'game' ? '游戏' : '书籍',
      genre,
      genreLabel: CIRCUIT_LABELS[genre],
      finishedDate: new Date(pubTs).toISOString().slice(0, 10),
      sortTs: pubTs,
      myRating,
      myComment,
      externalLink: link,
      badgeMeta: myRating ? `豆瓣 ${starWord}` : '豆瓣已标',
    });
  }
  return results;
}

export async function fetchDoubanFinishedItems(doubanUserId, { bypassCache = false } = {}) {
  const uid = extractDoubanUid(doubanUserId);
  if (!uid) return [];
  const cacheKey = `douban:${uid}`;
  if (!bypassCache) {
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
  }

  // Primary: Douban mobile Rexxar API (fast, keyless, fetches movie + game + book cleanly!)
  const [movRes, gameRes, bookRes] = await Promise.allSettled([
    fetchDoubanRexxarCategory(uid, 'movie', 'screen'),
    fetchDoubanRexxarCategory(uid, 'game', 'game'),
    fetchDoubanRexxarCategory(uid, 'book', 'book'),
  ]);

  let results = [
    ...(movRes.status === 'fulfilled' ? movRes.value : []),
    ...(gameRes.status === 'fulfilled' ? gameRes.value : []),
    ...(bookRes.status === 'fulfilled' ? bookRes.value : []),
  ];

  // Fallback to Douban public RSS if Rexxar returned empty
  if (results.length === 0) {
    const rssItems = await fetchDoubanRssFallback(uid).catch(() => []);
    if (rssItems.length > 0) {
      results = rssItems;
    } else if (movRes.status === 'rejected' && gameRes.status === 'rejected' && bookRes.status === 'rejected') {
      throw new Error(`无法读取豆瓣用户「${uid}」（请确认主页 ID 正确且动态未设为仅自己可见）`);
    }
  }

  results.sort((a, b) => Number(b.sortTs || 0) - Number(a.sortTs || 0));
  return cacheSet(cacheKey, results, 5 * 60_000);
}

// ============================================================================
// 2B. BANGUMI OFFICIAL v0 USER COLLECTIONS (Keyless! Covers 书籍 + 影视/番剧 + 游戏)
// ============================================================================
export async function fetchBangumiUserCollections(bangumiUsername, { bypassCache = false } = {}) {
  const raw = String(bangumiUsername || '').trim();
  if (!raw) return [];
  const uid = (raw.match(/bgm\.tv\/user\/([^/?#\s]+)/i) || [])[1] || raw.replace(/^@/, '');
  const cacheKey = `bgm-user:${uid}`;
  if (!bypassCache) {
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
  }

  // type=2 means "看过/玩过/读过" (completed)
  const url = `https://api.bgm.tv/v0/users/${encodeURIComponent(uid)}/collections?type=2&limit=40`;
  const resp = await fetch(url, {
    headers: { 'User-Agent': BGM_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(9_000),
  });
  if (resp.status === 404) {
    throw new Error(`未找到 Bangumi 用户「${uid}」（请填个人主页 URL 中 /user/ 后的用户名）`);
  }
  if (!resp.ok) {
    throw new Error(`Bangumi 接口返回错误 (${resp.status})`);
  }
  const data = await resp.json();
  const rows = Array.isArray(data.data) ? data.data : [];
  const normalizeHttps = (u) => String(u || '').replace(/^http:\/\/lain\.bgm\.tv/i, 'https://lain.bgm.tv');

  const results = rows
    .map((row) => {
      const sub = row.subject || {};
      const st = Number(row.subject_type || sub.type || 0);
      // 1=Book, 2=Anime, 4=Game, 6=Real(Movie/TV); skip 3=Music
      if (![1, 2, 4, 6].includes(st)) return null;
      const mediaType = st === 1 ? 'book' : st === 4 ? 'game' : 'screen';
      const title = sub.name_cn || sub.name || '未命名作品';
      const cover = normalizeHttps(sub.images?.large || sub.images?.common || sub.images?.medium || '');
      const ts = Date.parse(row.updated_at || '') || Date.now();
      const finishedDate = row.updated_at ? String(row.updated_at).slice(0, 10) : new Date(ts).toISOString().slice(0, 10);
      const myRating = Number(row.rate || 0) > 0 ? `${row.rate}/10` : '';
      const category = st === 1 ? '书籍' : st === 4 ? '电子游戏' : st === 2 ? '动画番剧' : '影视剧集';
      const genre = detectTriMediaCircuit(mediaType, {
        category: `${category} ${(row.tags || []).join(' ')}`,
        title,
        intro: sub.short_summary || '',
      });
      return {
        itemId: `${mediaType}-bgm-${row.subject_id || sub.id}`,
        rawId: String(row.subject_id || sub.id),
        bgmId: String(row.subject_id || sub.id),
        mediaType,
        source: 'bangumi',
        sourceLabel: 'Bangumi',
        title,
        originalTitle: sub.name || '',
        year: String(sub.date || '').slice(0, 4),
        creator: sub.date ? `${String(sub.date).slice(0, 4)} · Bangumi` : 'Bangumi',
        cover,
        proxyCover: proxyImg(cover),
        backdrop: cover,
        proxyBackdrop: proxyImg(cover),
        intro: sub.short_summary || '',
        category,
        genre,
        genreLabel: CIRCUIT_LABELS[genre],
        finishedDate,
        sortTs: ts,
        myRating,
        myComment: String(row.comment || '').trim(),
        badgeMeta: [myRating ? `BGM ${myRating}` : 'BGM 完结', String(sub.date || '').slice(0, 4)]
          .filter(Boolean)
          .join(' · '),
      };
    })
    .filter(Boolean);

  return cacheSet(cacheKey, results, 5 * 60_000);
}

// ============================================================================
// 2C. LETTERBOXD PUBLIC RSS CONNECTOR (Keyless! Covers Movies + Ratings + Reviews)
// ============================================================================
export async function fetchLetterboxdWatchedFilms(letterboxdUsername, { bypassCache = false } = {}) {
  const raw = String(letterboxdUsername || '').trim();
  if (!raw) return [];
  const uid = (raw.match(/letterboxd\.com\/([^/?#\s]+)/i) || [])[1] || raw.replace(/^@/, '');
  const cacheKey = `letterboxd:${uid}`;
  if (!bypassCache) {
    const cached = cacheGet(cacheKey);
    if (cached) return cached;
  }

  const resp = await fetch(`https://letterboxd.com/${encodeURIComponent(uid)}/rss/`, {
    headers: { 'User-Agent': TRAKT_UA, Accept: 'application/rss+xml, application/xml, text/xml' },
    signal: AbortSignal.timeout(9_000),
  });
  if (resp.status === 404) {
    throw new Error(`未找到 Letterboxd 用户「${uid}」`);
  }
  if (!resp.ok) {
    throw new Error(`Letterboxd RSS 返回 ${resp.status}`);
  }
  const xml = await resp.text();
  const blocks = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
  const results = [];

  for (const b of blocks.slice(0, 24)) {
    const filmTitle = (b.match(/<letterboxd:filmTitle>([^<]+)<\/letterboxd:filmTitle>/) || [])[1]?.trim();
    if (!filmTitle) continue;
    const year = (b.match(/<letterboxd:filmYear>([^<]+)<\/letterboxd:filmYear>/) || [])[1]?.trim() || '';
    const ratingNum = (b.match(/<letterboxd:memberRating>([^<]+)<\/letterboxd:memberRating>/) || [])[1]?.trim() || '';
    const watchedDate = (b.match(/<letterboxd:watchedDate>([^<]+)<\/letterboxd:watchedDate>/) || [])[1]?.trim() || '';
    const tmdbId = (b.match(/<tmdb:movieId>([^<]+)<\/tmdb:movieId>/) || [])[1]?.trim() || '';
    const pubDate = (b.match(/<pubDate>([^<]+)<\/pubDate>/) || [])[1] || '';
    const desc = (
      b.match(/<description><!\[CDATA\[([\s\S]*?)\]\]><\/description>/) ||
      b.match(/<description>([\s\S]*?)<\/description>/) ||
      []
    )[1] || '';
    const cover = (desc.match(/<img[^>]+src=["']([^"']+)["']/i) || [])[1] || '';
    const reviewTxt = stripHtml(desc.replace(/<p>\s*<img[^>]+>\s*<\/p>/i, '')).replace(/^Watched on .*$/i, '').trim();
    const ts = Date.parse(watchedDate || pubDate) || Date.now();
    const myRating = ratingNum ? `${ratingNum}/5★` : '';
    const genre = detectTriMediaCircuit('screen', { title: filmTitle });

    results.push({
      itemId: `screen-lb-${tmdbId || `${filmTitle}-${year}`}`,
      rawId: tmdbId || filmTitle,
      tmdbId,
      mediaType: 'screen',
      source: 'letterboxd',
      sourceLabel: 'Letterboxd',
      title: stripHtml(filmTitle),
      originalTitle: stripHtml(filmTitle),
      year,
      creator: year ? `${year} · Letterboxd` : 'Letterboxd',
      cover,
      proxyCover: proxyImg(cover),
      backdrop: '',
      proxyBackdrop: '',
      category: '电影',
      genre,
      genreLabel: CIRCUIT_LABELS[genre],
      finishedDate: watchedDate || new Date(ts).toISOString().slice(0, 10),
      sortTs: ts,
      myRating,
      myComment: reviewTxt,
      badgeMeta: [myRating ? `★ ${myRating}` : 'Letterboxd', year].filter(Boolean).join(' · '),
    });
  }

  return cacheSet(cacheKey, results, 5 * 60_000);
}

// ============================================================================
// 3. SCREEN CONNECTOR — Trakt API v2 + TMDB (zh-CN) + Bangumi / iTunes Fallback
// ============================================================================
function tmdbHeadersAndUrl(endpointPath, params = {}, tmdbKey = '') {
  const key = String(tmdbKey || '').trim();
  const url = new URL(`https://api.themoviedb.org/3${endpointPath}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  }
  const headers = { Accept: 'application/json' };
  if (key.length > 45) {
    headers.Authorization = `Bearer ${key}`;
  } else if (key) {
    url.searchParams.set('api_key', key);
  }
  return { url: url.toString(), headers };
}

export async function fetchTmdbLocalizedMeta(kind, tmdbId, tmdbKey) {
  if (!tmdbId || !tmdbKey) return null;
  const cacheKey = `tmdb:${kind}:${tmdbId}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  try {
    const mediaPath = kind === 'show' ? `/tv/${tmdbId}` : `/movie/${tmdbId}`;
    const { url, headers } = tmdbHeadersAndUrl(
      mediaPath,
      { language: 'zh-CN', append_to_response: 'credits' },
      tmdbKey
    );
    const resp = await fetch(url, { headers, signal: AbortSignal.timeout(6_500) });
    if (!resp.ok) return null;
    const d = await resp.json();

    const director =
      kind === 'show'
        ? (d.created_by || []).map((c) => c.name).slice(0, 2).join(' / ')
        : (d.credits?.crew || [])
            .filter((c) => c.job === 'Director')
            .map((c) => c.name)
            .slice(0, 2)
            .join(' / ');
    const cast = (d.credits?.cast || []).slice(0, 6).map((c) => `${c.name}${c.character ? `(饰 ${c.character})` : ''}`);
    const poster = d.poster_path ? `https://image.tmdb.org/t/p/w500${d.poster_path}` : '';
    const backdrop = d.backdrop_path ? `https://image.tmdb.org/t/p/w1280${d.backdrop_path}` : '';
    const runtimeLabel =
      kind === 'show'
        ? d.number_of_seasons
          ? `共 ${d.number_of_seasons} 季 · ${d.number_of_episodes || ''} 集`
          : ''
        : d.runtime
          ? `${d.runtime} 分钟`
          : '';

    return cacheSet(cacheKey, {
      title: d.title || d.name || '',
      originalTitle: d.original_title || d.original_name || '',
      overview: d.overview || '',
      director,
      cast,
      genres: (d.genres || []).map((g) => g.name).join(' / '),
      poster,
      backdrop,
      runtimeLabel,
      year: (d.release_date || d.first_air_date || '').slice(0, 4),
      voteAverage: d.vote_average ? `${Number(d.vote_average).toFixed(1)}` : '',
    });
  } catch {
    return null;
  }
}

async function searchDoubanMovieSuggest(queryTitle) {
  const q = String(queryTitle || '').trim();
  if (!q) return [];
  const cacheKey = `douban-suggest:${q}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  try {
    const resp = await fetch(
      `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(q)}`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
          Referer: 'https://movie.douban.com/',
        },
        signal: AbortSignal.timeout(5_000),
      }
    );
    if (!resp.ok) return [];
    const arr = await resp.json();
    const list = (Array.isArray(arr) ? arr : [])
      .filter((x) => x && x.title && x.type !== 'celebrity')
      .map((x) => ({
        doubanId: String(x.id || ''),
        title: x.title,
        originalTitle: x.sub_title || '',
        year: x.year || '',
        episode: x.episode || '',
        isShow: Boolean(x.episode) || x.type === 'tv',
        poster: String(x.img || '').replace('/s_ratio_poster/', '/l/'),
      }));
    return cacheSet(cacheKey, list, 15 * 60_000);
  } catch {
    return [];
  }
}

async function fetchItunesMovieFallback(queryTitle, year = '') {
  // Prefer Douban Chinese theatrical poster & title first (fast in Mainland China!)
  const dbHits = await searchDoubanMovieSuggest(queryTitle);
  if (dbHits.length > 0) {
    const matched =
      (year && dbHits.find((h) => String(h.year) === String(year))) || dbHits[0];
    return {
      title: matched.title,
      director: matched.year ? `${matched.year} 上映` : '',
      poster: matched.poster,
      overview: matched.originalTitle ? `原名：${matched.originalTitle}` : '',
      genres: matched.isShow ? '剧集' : '电影',
      runtimeLabel: matched.episode ? `共 ${matched.episode} 集` : '',
      year: matched.year,
    };
  }

  const q = `${queryTitle} ${year}`.trim();
  if (!q) return null;
  const cacheKey = `itunes:${q}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(queryTitle)}&country=CN&media=movie&limit=3`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (!resp.ok) return null;
    const data = await resp.json();
    const hit = (data.results || [])[0];
    if (!hit) return null;
    const hiResCover = (hit.artworkUrl100 || '').replace(/100x100bb/i, '600x900bb');
    return cacheSet(cacheKey, {
      title: hit.trackCensoredName || hit.trackName || queryTitle,
      director: hit.artistName || '',
      poster: hiResCover,
      overview: hit.longDescription || hit.shortDescription || '',
      genres: hit.primaryGenreName || '电影',
      runtimeLabel: hit.trackTimeMillis ? `${Math.round(hit.trackTimeMillis / 60000)} 分钟` : '',
    });
  } catch {
    return null;
  }
}

function extractTraktUsername(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/trakt\.tv\/users\/([^/?#\s]+)/i);
  return m ? m[1] : s.replace(/^@/, '');
}

function buildTraktHeaders(clientId, accessToken = '') {
  const h = {
    'Content-Type': 'application/json',
    'User-Agent': TRAKT_UA,
    'trakt-api-version': '2',
    'trakt-api-key': clientId,
  };
  if (accessToken) h.Authorization = `Bearer ${accessToken}`;
  return h;
}

export async function startTraktDeviceAuth(clientId) {
  if (!clientId) throw new Error('请先填入 Trakt Client ID（在 trakt.tv/oauth/applications 创建）');
  const resp = await fetch('https://api.trakt.tv/oauth/device/code', {
    method: 'POST',
    headers: buildTraktHeaders(clientId),
    body: JSON.stringify({ client_id: clientId }),
    signal: AbortSignal.timeout(9_000),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 403) {
      throw new Error('Trakt 返回 403（请检查 Client ID 是否有效，或当前网络出口被 Trakt Cloudflare 拦截）');
    }
    throw new Error(data.error_description || `Trakt 设备码获取失败 (${resp.status})`);
  }
  return data;
}

export async function pollTraktDeviceToken(clientId, clientSecret, deviceCode) {
  const payload = {
    code: deviceCode,
    client_id: clientId,
  };
  if (clientSecret) payload.client_secret = clientSecret;

  const resp = await fetch('https://api.trakt.tv/oauth/device/token', {
    method: 'POST',
    headers: buildTraktHeaders(clientId),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(9_000),
  });
  if (resp.status === 400) {
    return { pending: true };
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 401 && !clientSecret) {
      throw new Error('旧版 Trakt 应用需同时填入 Client Secret（2025 后新建的 PKCE 应用留空即可）');
    }
    throw new Error(data.error_description || `授权失败 (${resp.status})`);
  }
  return { pending: false, tokenData: data };
}

async function refreshTraktAccessToken(cfg, onRefreshed = null) {
  const clientId = String(cfg.traktClientId || '').trim();
  const refreshToken = String(cfg.traktRefreshToken || '').trim();
  if (!clientId || !refreshToken) return null;
  const payload = {
    refresh_token: refreshToken,
    client_id: clientId,
    redirect_uri: 'urn:ietf:wg:oauth:2.0:oob',
    grant_type: 'refresh_token',
  };
  if (cfg.traktClientSecret) payload.client_secret = cfg.traktClientSecret;
  const resp = await fetch('https://api.trakt.tv/oauth/token', {
    method: 'POST',
    headers: buildTraktHeaders(clientId),
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(9_000),
  });
  if (!resp.ok) return null;
  const data = await resp.json().catch(() => null);
  if (!data?.access_token) return null;
  if (onRefreshed) {
    await onRefreshed({
      traktAccessToken: data.access_token,
      traktRefreshToken: data.refresh_token || refreshToken,
    });
  }
  return data.access_token;
}

export async function fetchTraktWatchedItems(cfg = {}, onRefreshed = null) {
  const clientId = String(cfg.traktClientId || '').trim();
  const username = extractTraktUsername(cfg.traktUsername);
  let token = String(cfg.traktAccessToken || '').trim();
  if (!clientId) {
    if (username) {
      throw new Error('Trakt 官方 API 需同时填写 Client ID（可改用上方免 Key 的豆瓣 / Bangumi / Letterboxd，或导入 Trakt CSV/JSON）');
    }
    return [];
  }
  if (!username && !token) return [];

  const doFetch = async (activeToken) => {
    const headers = buildTraktHeaders(clientId, activeToken);
    const basePrefix = activeToken
      ? 'https://api.trakt.tv/sync'
      : `https://api.trakt.tv/users/${encodeURIComponent(username)}`;
    const moviesUrl = `${basePrefix}/history/movies?limit=18`;
    const showsUrl = `${basePrefix}/watched/shows?extended=noseasons`;
    const ratingsUrl = `${basePrefix}/ratings`;

    const [movResp, showResp, ratResp] = await Promise.all([
      fetch(moviesUrl, { headers, signal: AbortSignal.timeout(8_500) }),
      fetch(showsUrl, { headers, signal: AbortSignal.timeout(8_500) }),
      fetch(ratingsUrl, { headers, signal: AbortSignal.timeout(7_000) }).catch(() => null),
    ]);
    return { movResp, showResp, ratResp };
  };

  let { movResp, showResp, ratResp } = await doFetch(token);

  // Auto-refresh 24-hour Trakt access token (March 2025 Trakt OAuth policy!)
  if (token && movResp.status === 401 && cfg.traktRefreshToken) {
    const fresh = await refreshTraktAccessToken(cfg, onRefreshed);
    if (fresh) {
      token = fresh;
      ({ movResp, showResp, ratResp } = await doFetch(token));
    }
  }

  if (!movResp.ok && !showResp.ok) {
    const st = movResp.status || showResp.status;
    if (st === 401) throw new Error('Trakt 授权已过期或账号为私密状态，请重新完成设备码授权');
    if (st === 403) throw new Error('Trakt 返回 403（请确认 Client ID 正确，或当前网络被 Cloudflare 拦截）');
    if (st === 404) throw new Error(`未找到 Trakt 公开用户「${username}」`);
    throw new Error(`Trakt 接口返回 ${st}`);
  }

  const movData = movResp.ok ? await movResp.json().catch(() => []) : [];
  const showData = showResp.ok ? await showResp.json().catch(() => []) : [];
  const ratData = ratResp?.ok ? await ratResp.json().catch(() => []) : [];

  const ratingsMap = new Map();
  if (Array.isArray(ratData)) {
    for (const r of ratData) {
      const mId = r.movie?.ids?.trakt || r.show?.ids?.trakt;
      if (mId && r.rating) ratingsMap.set(`${r.type}:${mId}`, r.rating);
    }
  }

  const rawItems = [];
  const seenKeys = new Set();

  if (Array.isArray(movData)) {
    for (const entry of movData) {
      const mv = entry.movie;
      if (!mv?.ids?.trakt) continue;
      const key = `movie:${mv.ids.trakt}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      rawItems.push({
        kind: 'movie',
        traktId: mv.ids.trakt,
        slug: mv.ids.slug || String(mv.ids.trakt),
        tmdbId: mv.ids.tmdb || '',
        imdbId: mv.ids.imdb || '',
        enTitle: mv.title || 'Untitled',
        year: mv.year || '',
        watchedAt: entry.watched_at || '',
        myRating: ratingsMap.get(key) ? `${ratingsMap.get(key)}/10` : '',
      });
    }
  }

  if (Array.isArray(showData)) {
    const sortedShows = [...showData]
      .sort((a, b) => Date.parse(b.last_watched_at || '') - Date.parse(a.last_watched_at || ''))
      .slice(0, 10);
    for (const entry of sortedShows) {
      const sh = entry.show;
      if (!sh?.ids?.trakt) continue;
      const key = `show:${sh.ids.trakt}`;
      rawItems.push({
        kind: 'show',
        traktId: sh.ids.trakt,
        slug: sh.ids.slug || String(sh.ids.trakt),
        tmdbId: sh.ids.tmdb || '',
        imdbId: sh.ids.imdb || '',
        enTitle: sh.title || 'Untitled Show',
        year: sh.year || '',
        watchedAt: entry.last_watched_at || '',
        plays: entry.plays || 0,
        myRating: ratingsMap.get(key) ? `${ratingsMap.get(key)}/10` : '',
      });
    }
  }

  // Enrich top 18 with TMDB zh-CN (or iTunes fallback) in parallel
  const topSlice = rawItems.slice(0, 18);
  const enriched = await Promise.all(
    topSlice.map(async (it) => {
      let zh = await fetchTmdbLocalizedMeta(it.kind, it.tmdbId, cfg.tmdbApiKey);
      if (!zh) {
        zh = await fetchItunesMovieFallback(it.enTitle, it.year);
      }
      const title = zh?.title || it.enTitle;
      const category = zh?.genres || (it.kind === 'show' ? '剧集' : '电影');
      const genre = detectTriMediaCircuit('screen', {
        category: `${it.kind === 'show' ? '剧集 ' : ''}${category}`,
        title,
        intro: zh?.overview || '',
      });
      const ts = Date.parse(it.watchedAt) || Date.now();
      return {
        itemId: `screen-trakt-${it.kind}-${it.traktId}`,
        rawId: String(it.traktId),
        traktSlug: it.slug,
        traktKind: it.kind,
        tmdbId: it.tmdbId ? String(it.tmdbId) : '',
        imdbId: it.imdbId || '',
        mediaType: 'screen',
        source: 'trakt',
        sourceLabel: 'Trakt',
        title,
        originalTitle: it.enTitle,
        year: zh?.year || String(it.year || ''),
        creator: zh?.director || (it.year ? `${it.year} 上映` : 'Trakt 同步'),
        cover: zh?.poster || '',
        proxyCover: proxyImg(zh?.poster || ''),
        backdrop: zh?.backdrop || '',
        proxyBackdrop: proxyImg(zh?.backdrop || ''),
        category,
        genre,
        genreLabel: CIRCUIT_LABELS[genre],
        runtimeLabel: zh?.runtimeLabel || '',
        myRating: it.myRating,
        finishedDate: it.watchedAt ? it.watchedAt.slice(0, 10) : '',
        sortTs: ts,
        badgeMeta: [it.myRating ? `★ ${it.myRating}` : '', zh?.runtimeLabel || '']
          .filter(Boolean)
          .join(' · '),
      };
    })
  );

  return enriched;
}

// ============================================================================
// 4. GAMES CONNECTOR — Steam Smart ID Resolver + Keyless XML + Web API + PS5
// ============================================================================
export async function resolveSteamId64(rawInput = '') {
  const s = String(rawInput || '').trim();
  if (!s) return { steamId64: '', note: '' };

  // 1) Full profile URL with /profiles/<id64>
  const profMatch = s.match(/steamcommunity\.com\/profiles\/(\d{17})/i);
  if (profMatch) return { steamId64: profMatch[1], note: '已从主页链接提取 SteamID64' };

  // 2) Full custom URL with /id/<vanity>
  const vanityMatch = s.match(/steamcommunity\.com\/id\/([^/?#\s]+)/i);
  const vanityName = vanityMatch ? vanityMatch[1] : !/^\d+$/.test(s) ? s.replace(/^@/, '') : '';

  // 3) Already 17-digit SteamID64
  if (/^7656119\d{10}$/.test(s)) {
    return { steamId64: s, note: '17位 SteamID64' };
  }

  // 4) 6~11 digit Steam Friend Code (AccountID) -> exact SteamID64 math!
  if (/^\d{5,11}$/.test(s)) {
    const id64 = String(STEAM_ID64_BASE + BigInt(s));
    return { steamId64: id64, note: `已将好友代码 ${s} 自动换算为 ${id64}` };
  }

  // 5) Custom Vanity ID -> keyless XML lookup!
  if (vanityName) {
    const resp = await fetch(
      `https://steamcommunity.com/id/${encodeURIComponent(vanityName)}/?xml=1`,
      {
        headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' },
        signal: AbortSignal.timeout(7_500),
      }
    );
    if (resp.ok) {
      const xml = await resp.text();
      const id64 = (xml.match(/<steamID64>(\d{17})<\/steamID64>/) || [])[1];
      if (id64) return { steamId64: id64, note: `已从个性名 ${vanityName} 解析为 ${id64}` };
    }
    throw new Error(`无法解析 Steam 个性名「${vanityName}」，请填 9 位好友代码或 17 位 SteamID64`);
  }

  throw new Error(`无法识别 Steam ID「${s}」`);
}

async function fetchSteamKeylessProfileGames(steamId64) {
  const resp = await fetch(`https://steamcommunity.com/profiles/${steamId64}/?xml=1`, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' },
    signal: AbortSignal.timeout(8_000),
  });
  if (!resp.ok) throw new Error(`Steam 公开主页返回 ${resp.status}`);
  const xml = await resp.text();
  if (xml.includes('<error>')) {
    throw new Error(`未找到 Steam 账号 ${steamId64}`);
  }
  const privacy = (xml.match(/<privacyState>([^<]+)<\/privacyState>/) || [])[1] || '';
  const blocks = [...xml.matchAll(/<mostPlayedGame>([\s\S]*?)<\/mostPlayedGame>/g)].map((m) => m[1]);
  const games = [];
  for (const b of blocks) {
    const name = (b.match(/<gameName><!\[CDATA\[([\s\S]*?)\]\]><\/gameName>/) || b.match(/<gameName>([^<]+)<\/gameName>/) || [])[1]?.trim();
    const link = (b.match(/<gameLink><!\[CDATA\[([\s\S]*?)\]\]><\/gameLink>/) || b.match(/<gameLink>([^<]+)<\/gameLink>/) || [])[1] || '';
    const appid = (link.match(/\/app\/(\d+)/) || [])[1] || '';
    const hrsStr = (b.match(/<hoursOnRecord>([^<]+)<\/hoursOnRecord>/) || b.match(/<hoursPlayed>([^<]+)<\/hoursPlayed>/) || [])[1] || '0';
    const hrs = Number(String(hrsStr).replace(/,/g, '')) || 0;
    if (!name) continue;
    games.push({ appid, name, playtime_forever: Math.round(hrs * 60), rtime_last_played: Math.floor(Date.now() / 1000) });
  }
  return { games, privacy };
}

export async function fetchSteamAssetsBatch(appids = []) {
  const uniqueIds = Array.from(
    new Set(appids.map((id) => Number(id)).filter((n) => Number.isFinite(n) && n > 0))
  );
  const result = new Map();
  const missing = [];
  for (const id of uniqueIds) {
    const hit = cacheGet(`steam-assets:${id}`);
    if (hit) result.set(String(id), hit);
    else missing.push(id);
  }
  if (missing.length === 0) return result;

  try {
    const input = encodeURIComponent(
      JSON.stringify({
        ids: missing.slice(0, 30).map((appid) => ({ appid })),
        context: { language: 'schinese', country_code: 'CN' },
        data_request: { include_assets: true },
      })
    );
    const resp = await fetch(
      `https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${input}`,
      { signal: AbortSignal.timeout(7_000) }
    );
    if (!resp.ok) return result;
    const json = await resp.json();
    const base = 'https://shared.akamai.steamstatic.com/store_item_assets/';
    for (const item of json?.response?.store_items || []) {
      const id = String(item.appid || item.id || '');
      const a = item.assets || {};
      const fmt = a.asset_url_format || (id ? `steam/apps/${id}/\${FILENAME}` : '');
      const build = (file) => (file && fmt ? base + fmt.replace('${FILENAME}', file) : '');
      const cover =
        build(a.library_capsule_2x) ||
        build(a.library_capsule) ||
        build(a.hero_capsule_2x) ||
        build(a.header_2x) ||
        build(a.header) ||
        build(a.main_capsule_2x) ||
        build(a.main_capsule);
      const backdrop =
        build(a.library_hero_2x) ||
        build(a.library_hero) ||
        build(a.header_2x) ||
        build(a.header) ||
        cover;
      if (id && (cover || backdrop)) {
        const entry = { cover, backdrop };
        cacheSet(`steam-assets:${id}`, entry, 30 * 60_000);
        result.set(id, entry);
      }
    }
  } catch {
    // ignore
  }
  return result;
}

async function fetchSteamChineseTitleQuick(appid) {
  const cacheKey = `steam-title:${appid}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  try {
    const resp = await fetch(
      `https://store.steampowered.com/api/appdetails?appids=${appid}&l=schinese`,
      { signal: AbortSignal.timeout(5_000) }
    );
    if (!resp.ok) return null;
    const json = await resp.json();
    const d = json?.[String(appid)]?.data;
    if (!d) return null;
    return cacheSet(cacheKey, {
      name: d.name || '',
      developers: (d.developers || []).join(' / '),
      genres: (d.genres || []).map((g) => g.description).join(' / '),
      shortDesc: stripHtml(d.short_description || ''),
      headerImg: d.header_image || '',
    });
  } catch {
    return null;
  }
}

export async function fetchSteamPlayedGames(cfg = {}) {
  const key = String(cfg.steamApiKey || '').trim();
  const rawId = String(cfg.steamId || '').trim();
  if (!rawId) return [];

  const { steamId64 } = await resolveSteamId64(rawId);
  if (!steamId64) return [];

  let picked = [];

  if (key) {
    const recentUrl = `https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v1/?key=${encodeURIComponent(key)}&steamid=${encodeURIComponent(steamId64)}&count=15`;
    const ownedUrl = `https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(key)}&steamid=${encodeURIComponent(steamId64)}&include_appinfo=1&include_played_free_games=1`;

    const [recResp, ownResp] = await Promise.all([
      fetch(recentUrl, { signal: AbortSignal.timeout(8_500) }),
      fetch(ownedUrl, { signal: AbortSignal.timeout(8_500) }),
    ]);

    if (recResp.status === 403 || ownResp.status === 403) {
      throw new Error('Steam Web API Key 无效（返回 403），请检查或清空 Key 改用免 Key 模式');
    }

    const recJson = recResp.ok ? await recResp.json().catch(() => ({})) : {};
    const ownJson = ownResp.ok ? await ownResp.json().catch(() => ({})) : {};

    const byAppId = new Map();
    const recGames = recJson?.response?.games || [];
    const ownGames = ownJson?.response?.games || [];

    for (const g of recGames) byAppId.set(g.appid, { ...g, isRecent: true });
    const sortedOwned = [...ownGames]
      .filter((g) => Number(g.playtime_forever || 0) >= 60)
      .sort(
        (a, b) =>
          Number(b.rtime_last_played || 0) - Number(a.rtime_last_played || 0) ||
          Number(b.playtime_forever || 0) - Number(a.playtime_forever || 0)
      )
      .slice(0, 18);

    for (const g of sortedOwned) {
      if (!byAppId.has(g.appid)) byAppId.set(g.appid, g);
      else byAppId.set(g.appid, { ...g, ...byAppId.get(g.appid) });
    }

    picked = Array.from(byAppId.values()).slice(0, 16);
    if (picked.length === 0) {
      throw new Error(`Steam 账号 ${steamId64} 返回 0 款游戏：请在 Steam「隐私设置」中将【游戏详情】设为公开`);
    }
  } else {
    // Keyless mode! Fetch recent 2-week games from public profile XML (works with Friend Code / Vanity / ID64!)
    const { games, privacy } = await fetchSteamKeylessProfileGames(steamId64);
    picked = games;
    if (picked.length === 0) {
      if (privacy && privacy !== 'public') {
        throw new Error(`Steam 账号 ${steamId64} 隐私状态为「${privacy}」，请先在 Steam 隐私设置中公开【个人资料】和【游戏详情】`);
      }
      throw new Error(`已解析 SteamID64=${steamId64}，免 Key 模式仅能读取近两周游玩；如需同步全量历史游戏请填入 Steam Web API Key`);
    }
  }

  const assetsMap = await fetchSteamAssetsBatch(picked.map((g) => g.appid));

  const enriched = await Promise.all(
    picked.map(async (g) => {
      const appid = g.appid;
      const cn = appid ? await fetchSteamChineseTitleQuick(appid) : null;
      const ast = appid ? assetsMap.get(String(appid)) : null;
      const hours = Math.round((Number(g.playtime_forever || 0) / 60) * 10) / 10;
      const cover =
        ast?.cover ||
        cn?.headerImg ||
        (appid
          ? `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900_2x.jpg`
          : '');
      const backdrop =
        ast?.backdrop ||
        cn?.headerImg ||
        (appid
          ? `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/library_hero.jpg`
          : '');
      const title = cn?.name || g.name || `Steam #${appid}`;
      const category = cn?.genres || 'PC 游戏';
      const genre = detectTriMediaCircuit('game', {
        category,
        title,
        intro: cn?.shortDesc || '',
      });
      const lastTs = Number(g.rtime_last_played || 0) * 1000 || Date.now();
      return {
        itemId: `game-steam-${appid || title}`,
        rawId: String(appid || title),
        steamAppId: String(appid || ''),
        mediaType: 'game',
        platform: 'Steam',
        source: 'steam',
        sourceLabel: 'Steam',
        title,
        creator: cn?.developers || 'Steam',
        cover,
        proxyCover: proxyImg(cover),
        backdrop,
        proxyBackdrop: proxyImg(backdrop),
        category,
        genre,
        genreLabel: CIRCUIT_LABELS[genre],
        playtimeHours: hours,
        finishedDate: g.rtime_last_played ? formatTs(g.rtime_last_played) : '',
        sortTs: lastTs,
        badgeMeta: hours > 0 ? `Steam · ${hours}h` : 'Steam',
      };
    })
  );

  return enriched;
}

function cleanNpssoToken(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  // Auto-unwrap if user pasted full JSON {"npsso":"xxxx"} or Cookie header "npsso=xxxx;"
  try {
    const j = JSON.parse(s);
    if (j?.npsso) return String(j.npsso).trim();
  } catch {
    // not JSON
  }
  const m = s.match(/["']?npsso["']?\s*[:=]\s*["']?([A-Za-z0-9_-]{40,80})["']?/i);
  if (m) return m[1];
  return s.replace(/^["']|["']$/g, '');
}

export async function fetchPsnPlayedGames(cfg = {}, onRefreshedTokens = null) {
  const npsso = cleanNpssoToken(cfg.psnNpsso);
  const savedRefresh = String(cfg.psnRefreshToken || '').trim();
  if (!npsso && !savedRefresh) return [];

  let psn;
  try {
    psn = await import('psn-api');
  } catch {
    throw new Error('缺少 psn-api 依赖，请在 web 目录执行 npm install');
  }

  let auth = null;
  if (savedRefresh) {
    try {
      auth = await psn.exchangeRefreshTokenForAuthTokens(savedRefresh);
    } catch {
      auth = null;
    }
  }
  if (!auth && npsso) {
    try {
      const code = await psn.exchangeNpssoForAccessCode(npsso);
      auth = await psn.exchangeAccessCodeForAuthTokens(code);
      if (auth?.refreshToken && onRefreshedTokens) {
        await onRefreshedTokens({ psnRefreshToken: auth.refreshToken });
      }
    } catch (err) {
      throw new Error(
        `PSN NPSSO 令牌无效或已过期（${err?.message || 'auth failed'}）。请用无痕窗口登录 playstation.com 后从 F12 → Application → Cookies 复制最新 64 位 npsso`
      );
    }
  }
  if (!auth?.accessToken) throw new Error('PSN 授权失败，请重新获取 64 位 npsso');

  const [playedRes, trophyRes] = await Promise.allSettled([
    psn.getUserPlayedGames(auth, 'me', { limit: 20 }),
    psn.getUserTitles(auth, 'me', { limit: 40 }),
  ]);

  const trophyByTitle = new Map();
  if (trophyRes.status === 'fulfilled') {
    for (const t of trophyRes.value?.trophyTitles || []) {
      const norm = String(t.trophyTitleName || '')
        .replace(/[™®]/g, '')
        .trim()
        .toLowerCase();
      trophyByTitle.set(norm, {
        progress: Number(t.progress || 0),
        hasPlatinum: Number(t.earnedTrophies?.platinum || 0) > 0,
        iconUrl: t.trophyTitleIconUrl || '',
        platform: t.trophyTitlePlatform || 'PS5',
      });
    }
  }

  const titles = playedRes.status === 'fulfilled' ? playedRes.value?.titles || [] : [];
  return titles.slice(0, 18).map((g) => {
    const cleanName = String(g.name || 'PS5 游戏').replace(/[™®]/g, '').trim();
    const tr = trophyByTitle.get(cleanName.toLowerCase());
    const hours = parseIsoDurationHours(g.playDuration);
    const platLabel = String(g.category || tr?.platform || 'PS5').includes('ps4') ? 'PS4' : 'PS5';
    const cover = g.localizedImageUrl || g.imageUrl || tr?.iconUrl || '';
    const genre = detectTriMediaCircuit('game', { title: cleanName });
    const lastTs = Date.parse(g.lastPlayedDateTime || '') || Date.now();
    const trophyBadge = tr
      ? `${tr.hasPlatinum ? '白金 · ' : ''}奖杯 ${tr.progress}%`
      : '';

    return {
      itemId: `game-psn-${g.titleId || cleanName}`,
      rawId: String(g.titleId || cleanName),
      mediaType: 'game',
      platform: platLabel,
      source: 'psn',
      sourceLabel: platLabel,
      title: cleanName,
      creator: platLabel,
      cover,
      proxyCover: proxyImg(cover),
      backdrop: cover,
      proxyBackdrop: proxyImg(cover),
      category: `${platLabel} 主机游戏`,
      genre,
      genreLabel: CIRCUIT_LABELS[genre],
      playtimeHours: hours,
      trophyProgress: tr ? `${tr.progress}%` : '',
      hasPlatinum: Boolean(tr?.hasPlatinum),
      finishedDate: g.lastPlayedDateTime ? g.lastPlayedDateTime.slice(0, 10) : '',
      sortTs: lastTs,
      badgeMeta: [platLabel, hours > 0 ? `${hours}h` : '', trophyBadge]
        .filter(Boolean)
        .join(' · '),
    };
  });
}

// ============================================================================
// 5. KEYLESS MULTI-MEDIA SEARCH (Books / Screen / Games inc. Nintendo Switch!)
// ============================================================================
async function searchBangumiSubjects(keyword, types = [2, 4, 6]) {
  const normalizeHttps = (u) => String(u || '').replace(/^http:\/\/lain\.bgm\.tv/i, 'https://lain.bgm.tv');
  try {
    const resp = await fetch('https://api.bgm.tv/v0/search/subjects?limit=8', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': BGM_UA,
      },
      body: JSON.stringify({
        keyword,
        filter: { type: types },
      }),
      signal: AbortSignal.timeout(4_500),
    });
    if (resp.ok) {
      const data = await resp.json();
      if (Array.isArray(data.data) && data.data.length > 0) {
        return data.data.map((it) => ({
          ...it,
          images: it.images
            ? {
                ...it.images,
                large: normalizeHttps(it.images.large),
                common: normalizeHttps(it.images.common),
              }
            : {},
        }));
      }
    }
  } catch {
    // fallback to fast CDN GET endpoint below
  }

  try {
    const primaryType = types.length === 1 ? `&type=${types[0]}` : '';
    const r2 = await fetch(
      `https://api.bgm.tv/search/subject/${encodeURIComponent(keyword)}?responseGroup=small${primaryType}`,
      {
        headers: { 'User-Agent': BGM_UA },
        signal: AbortSignal.timeout(5_000),
      }
    );
    if (!r2.ok) return [];
    const d2 = await r2.json();
    return (Array.isArray(d2.list) ? d2.list : [])
      .filter((it) => types.includes(Number(it.type)))
      .map((it) => ({
        ...it,
        images: it.images
          ? {
              ...it.images,
              large: normalizeHttps(it.images.large),
              common: normalizeHttps(it.images.common),
            }
          : {},
      }));
  } catch {
    return [];
  }
}

export async function searchUnifiedMedia(keyword, mediaFilter = 'all', cfg = {}) {
  const kw = String(keyword || '').trim();
  if (!kw) return [];

  const tasks = [];

  // A. Books search
  if (mediaFilter === 'all' || mediaFilter === 'book') {
    tasks.push(
      (async () => {
        if (!cfg.wereadApiKey) {
          const bgmBooks = await searchBangumiSubjects(kw, [1]);
          return bgmBooks.slice(0, 4).map((b) => {
            const title = b.name_cn || b.name;
            const cover = b.images?.large || b.images?.common || '';
            const genre = detectTriMediaCircuit('book', { title, intro: b.summary });
            return {
              itemId: `book-bgm-${b.id}`,
              rawId: String(b.id),
              mediaType: 'book',
              source: 'custom',
              sourceLabel: '书籍检索',
              title,
              creator: b.date || '书籍',
              cover,
              proxyCover: proxyImg(cover),
              category: '书籍',
              genre,
              genreLabel: CIRCUIT_LABELS[genre],
            };
          });
        }
        const data = await callWeread(cfg.wereadApiKey, '/store/search', {
          keyword: kw,
          scope: 10,
          context: `刚读完${kw}，想聊聊读后感`,
        });
        return (data.results || []).slice(0, 5).map((r) => {
          const b = r.bookInfo || r;
          const title = b.title || kw;
          const cover = b.cover || '';
          const genre = detectTriMediaCircuit('book', {
            category: b.category || '',
            title,
            intro: b.intro || '',
          });
          return {
            itemId: `book-wr-${b.bookId}`,
            rawId: String(b.bookId),
            mediaType: 'book',
            source: 'weread',
            sourceLabel: '微信读书',
            title,
            creator: b.author || '未知',
            cover,
            proxyCover: proxyImg(cover),
            category: b.category || '书籍',
            genre,
            genreLabel: CIRCUIT_LABELS[genre],
          };
        });
      })()
    );
  }

  // B. Screen search (TMDB zh-CN if key present + Bangumi Anime/TV + iTunes CN Movies keyless!)
  if (mediaFilter === 'all' || mediaFilter === 'screen') {
    tasks.push(
      (async () => {
        const out = [];
        if (cfg.tmdbApiKey) {
          const { url, headers } = tmdbHeadersAndUrl(
            '/search/multi',
            { query: kw, language: 'zh-CN' },
            cfg.tmdbApiKey
          );
          const r = await fetch(url, { headers, signal: AbortSignal.timeout(6_500) });
          if (r.ok) {
            const d = await r.json();
            for (const item of (d.results || []).filter((x) => x.media_type === 'movie' || x.media_type === 'tv').slice(0, 5)) {
              const isShow = item.media_type === 'tv';
              const title = item.title || item.name || kw;
              const poster = item.poster_path ? `https://image.tmdb.org/t/p/w500${item.poster_path}` : '';
              const backdrop = item.backdrop_path ? `https://image.tmdb.org/t/p/w1280${item.backdrop_path}` : '';
              const year = (item.release_date || item.first_air_date || '').slice(0, 4);
              const genre = detectTriMediaCircuit('screen', {
                category: isShow ? '剧集' : '电影',
                title,
                intro: item.overview || '',
              });
              out.push({
                itemId: `screen-tmdb-${item.media_type}-${item.id}`,
                rawId: String(item.id),
                tmdbId: String(item.id),
                traktKind: isShow ? 'show' : 'movie',
                mediaType: 'screen',
                source: 'tmdb',
                sourceLabel: isShow ? '剧集' : '电影',
                title,
                creator: year ? `${year} · ${isShow ? '剧集' : '电影'}` : isShow ? '剧集' : '电影',
                cover: poster,
                proxyCover: proxyImg(poster),
                backdrop,
                proxyBackdrop: proxyImg(backdrop),
                category: isShow ? '剧集' : '电影',
                genre,
                genreLabel: CIRCUIT_LABELS[genre],
              });
            }
          }
        }

        if (out.length === 0) {
          const [doubanHits, itunesRes, bgmRes] = await Promise.all([
            searchDoubanMovieSuggest(kw),
            fetch(
              `https://itunes.apple.com/search?term=${encodeURIComponent(kw)}&country=CN&media=movie&limit=3`,
              { signal: AbortSignal.timeout(4_500) }
            )
              .then((r) => (r.ok ? r.json() : { results: [] }))
              .catch(() => ({ results: [] })),
            searchBangumiSubjects(kw, [2, 6]),
          ]);

          for (const db of doubanHits.slice(0, 4)) {
            const genre = detectTriMediaCircuit('screen', {
              category: db.isShow ? '剧集' : '电影',
              title: db.title,
            });
            out.push({
              itemId: `screen-douban-${db.doubanId}`,
              rawId: db.doubanId,
              mediaType: 'screen',
              traktKind: db.isShow ? 'show' : 'movie',
              source: 'douban',
              sourceLabel: db.isShow ? '剧集' : '电影',
              title: db.title,
              year: db.year,
              runtimeLabel: db.episode ? `共 ${db.episode} 集` : '',
              creator: [db.year, db.originalTitle].filter(Boolean).join(' · ') || '影视',
              cover: db.poster,
              proxyCover: proxyImg(db.poster),
              category: db.isShow ? '剧集' : '电影',
              genre,
              genreLabel: CIRCUIT_LABELS[genre],
            });
          }

          for (const hit of (itunesRes.results || []).slice(0, 3)) {
            const cover = (hit.artworkUrl100 || '').replace(/100x100bb/i, '600x900bb');
            const title = hit.trackCensoredName || hit.trackName || kw;
            const genre = detectTriMediaCircuit('screen', {
              category: hit.primaryGenreName || '电影',
              title,
              intro: hit.longDescription || '',
            });
            out.push({
              itemId: `screen-itunes-${hit.trackId}`,
              rawId: String(hit.trackId),
              mediaType: 'screen',
              source: 'itunes',
              sourceLabel: '电影',
              title,
              creator: hit.artistName || '导演',
              cover,
              proxyCover: proxyImg(cover),
              category: hit.primaryGenreName || '电影',
              genre,
              genreLabel: CIRCUIT_LABELS[genre],
              intro: hit.longDescription || '',
            });
          }

          for (const b of bgmRes.slice(0, 4)) {
            const title = b.name_cn || b.name || kw;
            const cover = b.images?.large || b.images?.common || '';
            const isAnime = b.type === 2;
            const genre = detectTriMediaCircuit('screen', {
              category: isAnime ? '动画番剧' : '剧集影视',
              title,
              intro: b.summary || '',
            });
            out.push({
              itemId: `screen-bgm-${b.id}`,
              rawId: String(b.id),
              bgmId: String(b.id),
              mediaType: 'screen',
              source: 'bangumi',
              sourceLabel: isAnime ? '动画番剧' : '影视剧集',
              title,
              creator: b.date ? `${b.date.slice(0, 4)} 首播` : isAnime ? '动画' : '剧集',
              cover,
              proxyCover: proxyImg(cover),
              category: isAnime ? '动画番剧' : '影视剧集',
              genre,
              genreLabel: CIRCUIT_LABELS[genre],
              intro: b.summary || '',
            });
          }
        }
        return out;
      })()
    );
  }

  // C. Games search (Steam Store CN keyless + Bangumi Console/Switch Games keyless!)
  if (mediaFilter === 'all' || mediaFilter === 'game') {
    tasks.push(
      (async () => {
        const [steamResp, bgmGames] = await Promise.all([
          fetch(
            `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(kw)}&l=schinese&cc=CN`,
            { signal: AbortSignal.timeout(5_500) }
          )
            .then((r) => (r.ok ? r.json() : { items: [] }))
            .catch(() => ({ items: [] })),
          searchBangumiSubjects(kw, [4]),
        ]);

        const out = [];
        const seenNames = new Set();

        const steamSlice = (steamResp.items || []).slice(0, 4);
        const searchAssets = await fetchSteamAssetsBatch(steamSlice.map((s) => s.id));

        for (const s of steamSlice) {
          const appid = s.id;
          const ast = searchAssets.get(String(appid));
          const cover =
            ast?.cover ||
            s.tiny_image ||
            `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900_2x.jpg`;
          const backdrop =
            ast?.backdrop ||
            s.tiny_image ||
            `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appid}/library_hero.jpg`;
          const genre = detectTriMediaCircuit('game', { title: s.name });
          seenNames.add(s.name.toLowerCase());
          out.push({
            itemId: `game-steam-${appid}`,
            rawId: String(appid),
            steamAppId: String(appid),
            mediaType: 'game',
            platform: 'PC / 主机',
            source: 'steam',
            sourceLabel: '游戏',
            title: s.name,
            creator: 'Steam / 多平台',
            cover,
            proxyCover: proxyImg(cover),
            backdrop,
            proxyBackdrop: proxyImg(backdrop),
            category: '电子游戏',
            genre,
            genreLabel: CIRCUIT_LABELS[genre],
          });
        }

        // Bangumi catches Nintendo Switch & PS5 exclusives (e.g. 塞尔达传说 王国之泪, 血源诅咒, 异度神剑3)!
        for (const b of bgmGames.slice(0, 4)) {
          const title = b.name_cn || b.name || kw;
          if (seenNames.has(title.toLowerCase())) continue;
          const cover = b.images?.large || b.images?.common || '';
          const plat =
            (b.infobox || []).find((x) => x.key === '平台')?.value || 'Switch / PS5 / 主机';
          const flatPlat = Array.isArray(plat)
            ? plat.map((p) => p.v).slice(0, 2).join(' / ')
            : String(plat);
          const dev =
            (b.infobox || []).find((x) => x.key === '开发')?.value ||
            (b.date ? `${b.date.slice(0, 4)} 发售` : '主机游戏');
          const genre = detectTriMediaCircuit('game', {
            category: (b.tags || []).map((t) => t.name).join(' '),
            title,
            intro: b.summary || '',
          });
          out.push({
            itemId: `game-bgm-${b.id}`,
            rawId: String(b.id),
            bgmId: String(b.id),
            mediaType: 'game',
            platform: flatPlat || 'Switch / PS5',
            source: 'bangumi',
            sourceLabel: '主机/Switch',
            title,
            creator: typeof dev === 'string' ? dev : '主机游戏',
            cover,
            proxyCover: proxyImg(cover),
            backdrop: cover,
            proxyBackdrop: proxyImg(cover),
            category: (b.tags || []).slice(0, 3).map((t) => t.name).join(' / ') || '主机游戏',
            genre,
            genreLabel: CIRCUIT_LABELS[genre],
            intro: b.summary || '',
          });
        }

        return out;
      })()
    );
  }

  const settled = await Promise.allSettled(tasks);
  const allResults = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : []));

  // Offline / brand-new release guarantee: never leave user empty-handed
  if (allResults.length === 0) {
    const fallbackType = mediaFilter === 'all' ? 'screen' : mediaFilter;
    const genre = detectTriMediaCircuit(fallbackType, { title: kw });
    allResults.push({
      itemId: `${fallbackType}-custom-${Date.now()}`,
      rawId: `custom-${Date.now()}`,
      mediaType: fallbackType,
      platform: fallbackType === 'game' ? 'Switch / PS5 / PC' : '',
      source: 'custom',
      sourceLabel: '自选完结',
      title: kw.replace(/^[《「]|[》」]$/g, ''),
      creator:
        fallbackType === 'screen' ? '自选观影' : fallbackType === 'game' ? '自选通关' : '自选共读',
      cover: '',
      proxyCover: '',
      category: CIRCUIT_LABELS[genre],
      genre,
      genreLabel: CIRCUIT_LABELS[genre],
    });
  }
  return allResults;
}

// ============================================================================
// 6. SILENT DEEP PRE-PREP FOR SCREEN & GAMES (Community Highlights & Controversies)
// ============================================================================
async function fetchBangumiFullDetail(bgmId) {
  if (!bgmId) return null;
  const cacheKey = `bgm-full:${bgmId}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  try {
    const [subRes, charRes] = await Promise.allSettled([
      fetch(`https://api.bgm.tv/v0/subjects/${bgmId}`, {
        headers: { 'User-Agent': BGM_UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(5_000),
      }).then((r) => (r.ok ? r.json() : null)),
      fetch(`https://api.bgm.tv/v0/subjects/${bgmId}/characters`, {
        headers: { 'User-Agent': BGM_UA, Accept: 'application/json' },
        signal: AbortSignal.timeout(4_500),
      }).then((r) => (r.ok ? r.json() : [])),
    ]);
    const sub = subRes.status === 'fulfilled' ? subRes.value : null;
    if (!sub) return null;
    const chars =
      charRes.status === 'fulfilled' && Array.isArray(charRes.value)
        ? charRes.value
            .slice(0, 8)
            .map((c) => `${c.name}${c.relation ? `(${c.relation})` : ''}`)
        : [];

    const getInfo = (keys) => {
      const hit = (sub.infobox || []).find((x) => keys.includes(x.key));
      if (!hit) return '';
      return Array.isArray(hit.value)
        ? hit.value.map((v) => v.v).filter(Boolean).slice(0, 3).join(' / ')
        : String(hit.value || '');
    };

    const normalizeHttps = (u) =>
      String(u || '').replace(/^http:\/\/lain\.bgm\.tv/i, 'https://lain.bgm.tv');

    return cacheSet(cacheKey, {
      id: sub.id,
      title: sub.name_cn || sub.name || '',
      summary: sub.summary || '',
      date: sub.date || '',
      director: getInfo(['导演', '监督', '总导演']),
      developer: getInfo(['开发', '游戏开发', '制作']),
      platform: getInfo(['平台']),
      ratingScore: sub.rating?.score ? String(sub.rating.score) : '',
      ratingTotal: Number(sub.rating?.total || 0),
      tags: (sub.tags || []).slice(0, 10),
      characters: chars,
      poster: normalizeHttps(sub.images?.large || sub.images?.common || ''),
    });
  } catch {
    return null;
  }
}

async function fetchDoubanScreenDeepDetail(title, explicitDoubanId = '', isShow = false) {
  let dbId = String(explicitDoubanId || '').trim();
  let sugIsShow = Boolean(isShow);
  if (!dbId && title) {
    const hits = await searchDoubanMovieSuggest(title);
    const norm = String(title).replace(/[《》\s·:：-]/g, '').toLowerCase();
    const matched =
      hits.find((h) => String(h.title || '').replace(/[《》\s·:：-]/g, '').toLowerCase() === norm) ||
      hits.find((h) => String(h.title || '').toLowerCase().includes(String(title).toLowerCase().slice(0, 3))) ||
      hits[0];
    if (matched?.doubanId) {
      dbId = matched.doubanId;
      sugIsShow = matched.isShow;
    }
  }
  if (!dbId || !/^\d+$/.test(dbId)) return null;

  const cacheKey = `douban-screen-deep:${dbId}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const mkHdr = (kindPath) => ({
    'User-Agent':
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    Referer: `https://m.douban.com/${kindPath}/subject/${dbId}/`,
    Accept: 'application/json',
  });

  const primaryKind = sugIsShow ? 'tv' : 'movie';
  const fallbackKind = sugIsShow ? 'movie' : 'tv';

  let kindPath = primaryKind;
  let det = null;
  try {
    const r = await fetch(`https://m.douban.com/rexxar/api/v2/${primaryKind}/${dbId}`, {
      headers: mkHdr(primaryKind),
      signal: AbortSignal.timeout(6_500),
    });
    if (r.ok) {
      det = await r.json();
    } else {
      const r2 = await fetch(`https://m.douban.com/rexxar/api/v2/${fallbackKind}/${dbId}`, {
        headers: mkHdr(fallbackKind),
        signal: AbortSignal.timeout(6_500),
      });
      if (r2.ok) {
        kindPath = fallbackKind;
        det = await r2.json();
      }
    }
  } catch {
    return null;
  }
  if (!det || !det.title) return null;

  const [intRes, revRes] = await Promise.allSettled([
    fetch(
      `https://m.douban.com/rexxar/api/v2/${kindPath}/${dbId}/interests?count=8&order_by=hot&status=done`,
      { headers: mkHdr(kindPath), signal: AbortSignal.timeout(6_500) }
    ).then((r) => (r.ok ? r.json() : {})),
    fetch(
      `https://m.douban.com/rexxar/api/v2/${kindPath}/${dbId}/reviews?count=4&order_by=hot`,
      { headers: mkHdr(kindPath), signal: AbortSignal.timeout(6_500) }
    ).then((r) => (r.ok ? r.json() : {})),
  ]);

  const interests = intRes.status === 'fulfilled' ? intRes.value?.interests || [] : [];
  const reviews = revRes.status === 'fulfilled' ? revRes.value?.reviews || [] : [];

  const hotComments = interests
    .map((it) => ({
      text: String(it.comment || '').replace(/\s+/g, ' ').trim(),
      votes: Number(it.vote_count || 0),
      stars: Number(it.rating?.value || 0),
    }))
    .filter((x) => x.text.length >= 12);

  const longReviews = reviews
    .map((rv) => ({
      title: String(rv.title || '').trim(),
      stars: Number(rv.rating?.value || 0),
      abstract: String(rv.abstract || '').replace(/\s+/g, ' ').trim(),
    }))
    .filter((x) => x.abstract.length >= 25);

  const directors = (det.directors || []).map((d) => d.name).filter(Boolean).slice(0, 2).join(' / ');
  const actors = (det.actors || []).map((a) => a.name).filter(Boolean).slice(0, 8);
  const runtimeLabel =
    (det.durations || [])[0] ||
    (det.episodes_count ? `共 ${det.episodes_count} 集` : '');
  const poster = det.pic?.large || det.pic?.normal || det.cover_url || '';

  return cacheSet(cacheKey, {
    doubanId: dbId,
    title: det.title || '',
    originalTitle: det.original_title || '',
    year: String(det.year || ''),
    director: directors,
    actors,
    genres: (det.genres || []).join(' / '),
    runtimeLabel,
    ratingScore: det.rating?.value ? String(Number(det.rating.value).toFixed(1)) : '',
    ratingCount: Number(det.rating?.count || 0),
    intro: String(det.intro || '').trim(),
    poster,
    hotComments,
    longReviews,
  });
}

export async function fetchDoubanBookDeepDetail(doubanId = '') {
  const id = String(doubanId || '').trim();
  if (!id || !/^\d+$/.test(id)) return null;
  const cacheKey = `douban-book-deep:${id}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;
  try {
    const hdr = {
      'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15',
      Referer: `https://m.douban.com/book/subject/${id}/`,
      Accept: 'application/json',
    };
    const [detRes, intRes] = await Promise.allSettled([
      fetch(`https://m.douban.com/rexxar/api/v2/book/${id}`, { headers: hdr, signal: AbortSignal.timeout(6_000) }).then((r) => (r.ok ? r.json() : null)),
      fetch(`https://m.douban.com/rexxar/api/v2/book/${id}/interests?count=6&order_by=hot&status=done`, { headers: hdr, signal: AbortSignal.timeout(6_000) }).then((r) => (r.ok ? r.json() : {})),
    ]);
    const det = detRes.status === 'fulfilled' ? detRes.value : null;
    if (!det?.title) return null;
    const hotComments = (intRes.status === 'fulfilled' ? intRes.value?.interests || [] : [])
      .map((it) => ({
        text: String(it.comment || '').replace(/\s+/g, ' ').trim(),
        votes: Number(it.vote_count || 0),
        stars: Number(it.rating?.value || 0),
      }))
      .filter((x) => x.text.length >= 12);
    return cacheSet(cacheKey, {
      title: det.title,
      author: (det.author || []).slice(0, 2).join(' / '),
      intro: String(det.intro || '').trim(),
      ratingScore: det.rating?.value ? String(Number(det.rating.value).toFixed(1)) : '',
      poster: det.pic?.large || det.pic?.normal || '',
      hotComments,
    });
  } catch {
    return null;
  }
}

export async function prepScreenWork(body = {}, cfg = {}) {
  const title = body.title || '未命名影视';
  const kind = body.traktKind === 'show' ? 'show' : 'movie';
  const explicitDoubanId = body.source === 'douban' ? body.rawId : body.doubanId || '';

  // Run TMDB (if key present), Douban Rexxar deep detail (keyless, rich CN plot + hot reviews!), and Trakt comments in parallel
  const [tmdbMeta, dbDeep] = await Promise.all([
    (async () => {
      if (body.tmdbId && cfg.tmdbApiKey) {
        return fetchTmdbLocalizedMeta(kind, body.tmdbId, cfg.tmdbApiKey);
      }
      if (cfg.tmdbApiKey) {
        const { url, headers } = tmdbHeadersAndUrl(
          '/search/multi',
          { query: title, language: 'zh-CN' },
          cfg.tmdbApiKey
        );
        try {
          const r = await fetch(url, { headers, signal: AbortSignal.timeout(5_500) });
          if (r.ok) {
            const d = await r.json();
            const hit = (d.results || []).find((x) => x.media_type === 'movie' || x.media_type === 'tv');
            if (hit) {
              return fetchTmdbLocalizedMeta(
                hit.media_type === 'tv' ? 'show' : 'movie',
                hit.id,
                cfg.tmdbApiKey
              );
            }
          }
        } catch {
          // ignore
        }
      }
      return null;
    })(),
    fetchDoubanScreenDeepDetail(title, explicitDoubanId, kind === 'show'),
  ]);

  const publicGoodReviews = [];
  const publicCriticalReviews = [];
  const popularHighlights = [];

  if (body.traktSlug && cfg.traktClientId) {
    try {
      const ep = kind === 'show' ? 'shows' : 'movies';
      const r = await fetch(
        `https://api.trakt.tv/${ep}/${encodeURIComponent(body.traktSlug)}/comments/likes?limit=6`,
        {
          headers: buildTraktHeaders(cfg.traktClientId),
          signal: AbortSignal.timeout(6_000),
        }
      );
      if (r.ok) {
        const comments = await r.json();
        for (const c of (comments || []).slice(0, 6)) {
          const text = String(c.comment || '').replace(/\s+/g, ' ').trim();
          if (text.length < 20) continue;
          if (c.user_rating && c.user_rating <= 6) {
            publicCriticalReviews.push(`(${c.user_rating}/10) ${text.slice(0, 220)}`);
          } else {
            publicGoodReviews.push(
              `${c.likes ? `[${c.likes}赞] ` : ''}${text.slice(0, 220)}`
            );
          }
        }
      }
    } catch {
      // ignore
    }
  }

  // Hydrate Douban Rexxar real hot short comments & long review plot anchors!
  if (dbDeep) {
    for (const c of (dbDeep.hotComments || []).slice(0, 6)) {
      const tag = `${c.stars ? `${c.stars}★ ` : ''}${c.votes ? `${c.votes}赞` : '豆瓣热评'}`.trim();
      if (popularHighlights.length < 5) {
        popularHighlights.push({
          text: c.text.slice(0, 180),
          count: c.votes || 50,
          chapter: `豆瓣热评 (${tag})`,
        });
      }
      if ((c.stars > 0 && c.stars <= 3) || /(遗憾|可惜|套路|漏洞|生硬|注水|仓促|差强人意|不如)/.test(c.text)) {
        if (publicCriticalReviews.length < 4) {
          publicCriticalReviews.push(`[豆瓣 ${tag}] ${c.text.slice(0, 240)}`);
        }
      } else if (publicGoodReviews.length < 5) {
        publicGoodReviews.push(`[豆瓣 ${tag}] ${c.text.slice(0, 240)}`);
      }
    }
    for (const rv of (dbDeep.longReviews || []).slice(0, 3)) {
      publicGoodReviews.push(`[豆瓣长评《${rv.title}》] ${rv.abstract.slice(0, 280)}`);
    }
  }

  // Only query Bangumi if exact/verified title match (prevents cross-contaminating live-action movies with unrelated anime!)
  let bgmId = body.bgmId || '';
  if (!bgmId && !dbDeep?.intro) {
    const bgmHits = await searchBangumiSubjects(title, [2, 6]);
    const normTitle = String(title).replace(/[《》\s·:：-]/g, '').toLowerCase();
    const matched = bgmHits.find((h) => {
      const n1 = String(h.name_cn || '').replace(/[《》\s·:：-]/g, '').toLowerCase();
      const n2 = String(h.name || '').replace(/[《》\s·:：-]/g, '').toLowerCase();
      return (n1 && (n1 === normTitle || n1.includes(normTitle) || normTitle.includes(n1))) || (n2 && n2 === normTitle);
    });
    if (matched?.id) bgmId = String(matched.id);
  }
  const bgmFull = bgmId ? await fetchBangumiFullDetail(bgmId) : null;

  const bgmTags = (bgmFull?.tags || []).slice(0, 8).map((t) => `${t.name}(${t.count})`);
  if (bgmTags.length) {
    popularHighlights.push({
      text: `观众高频共鸣标签：${bgmTags.join(' · ')}`,
      count: bgmFull?.ratingTotal || 100,
      chapter: bgmFull?.ratingScore ? `社区均分 ${bgmFull.ratingScore}` : '社区印象',
    });
  }
  const castList = tmdbMeta?.cast?.length
    ? tmdbMeta.cast
    : dbDeep?.actors?.length
      ? dbDeep.actors
      : bgmFull?.characters || [];
  const directorStr = tmdbMeta?.director || dbDeep?.director || bgmFull?.director || body.creator || '';
  if (castList.length) {
    popularHighlights.push({
      text: `核心主创与主演：${directorStr ? `导演 ${directorStr} | ` : ''}${castList.slice(0, 8).join('、')}`,
      count: 99,
      chapter: '演职员谱系',
    });
  }

  const cover = tmdbMeta?.poster || dbDeep?.poster || body.cover || bgmFull?.poster || '';
  const backdrop = tmdbMeta?.backdrop || body.backdrop || cover;
  const intro = dbDeep?.intro || tmdbMeta?.overview || body.intro || bgmFull?.summary || '';
  const category = dbDeep?.genres || tmdbMeta?.genres || body.category || '影视';
  const genre = detectTriMediaCircuit('screen', { category, title, intro });

  const myThoughts = [];
  if (body.myComment) {
    myThoughts.push({
      content: body.myComment,
      abstract: body.myRating ? `我的评分：${body.myRating}` : '观后短评',
      chapter: body.sourceLabel || '个人记录',
    });
  }

  return {
    itemId: body.itemId,
    mediaType: 'screen',
    info: {
      itemId: body.itemId,
      mediaType: 'screen',
      title: dbDeep?.title || tmdbMeta?.title || title,
      originalTitle: dbDeep?.originalTitle || tmdbMeta?.originalTitle || body.originalTitle || '',
      creator: directorStr,
      year: dbDeep?.year || tmdbMeta?.year || bgmFull?.date?.slice(0, 4) || body.year || '',
      runtimeLabel: dbDeep?.runtimeLabel || tmdbMeta?.runtimeLabel || body.runtimeLabel || '',
      cover,
      proxyCover: proxyImg(cover),
      backdrop,
      proxyBackdrop: proxyImg(backdrop),
      intro,
      category,
      genre,
      genreLabel: CIRCUIT_LABELS[genre],
      ratingPercent: dbDeep?.ratingScore
        ? `豆瓣 ${dbDeep.ratingScore}`
        : tmdbMeta?.voteAverage
          ? `TMDB ${tmdbMeta.voteAverage}`
          : bgmFull?.ratingScore
            ? `评分 ${bgmFull.ratingScore}`
            : '',
      myRating: body.myRating || '',
      doubanId: dbDeep?.doubanId || explicitDoubanId,
      tmdbId: body.tmdbId || '',
      imdbId: body.imdbId || '',
    },
    progress: {
      finishDate: body.finishedDate || new Date().toISOString().slice(0, 10),
    },
    chapters: castList,
    popularHighlights,
    myHighlights: [],
    myThoughts,
    publicGoodReviews,
    publicCriticalReviews,
  };
}

export async function prepGameWork(body = {}, cfg = {}) {
  const title = body.title || '未命名游戏';
  let appid = body.steamAppId || '';

  // Even for PS5/Switch games, try matching Steam AppID so we can pull real Simplified Chinese player reviews!
  if (!appid) {
    try {
      const sr = await fetch(
        `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(title)}&l=schinese&cc=CN`,
        { signal: AbortSignal.timeout(5_000) }
      );
      if (sr.ok) {
        const sd = await sr.json();
        const first = (sd.items || [])[0];
        if (first && (first.name.includes(title.slice(0, 3)) || title.includes(first.name.slice(0, 3)))) {
          appid = String(first.id);
        }
      }
    } catch {
      // ignore
    }
  }

  let steamDetail = null;
  const publicGoodReviews = [];
  const publicCriticalReviews = [];
  const popularHighlights = [];

  if (appid) {
    const [detRes, posRevRes, negRevRes] = await Promise.allSettled([
      fetchSteamChineseTitleQuick(appid),
      fetch(
        `https://store.steampowered.com/appreviews/${appid}?json=1&language=schinese&review_type=positive&filter=all&num_per_page=6`,
        { signal: AbortSignal.timeout(6_000) }
      ).then((r) => (r.ok ? r.json() : {})),
      fetch(
        `https://store.steampowered.com/appreviews/${appid}?json=1&language=schinese&review_type=negative&filter=all&num_per_page=4`,
        { signal: AbortSignal.timeout(6_000) }
      ).then((r) => (r.ok ? r.json() : {})),
    ]);

    if (detRes.status === 'fulfilled') steamDetail = detRes.value;

    if (posRevRes.status === 'fulfilled') {
      for (const rv of (posRevRes.value?.reviews || []).slice(0, 5)) {
        const txt = String(rv.review || '').replace(/\s+/g, ' ').trim();
        if (txt.length < 16) continue;
        const hrs = Math.round((Number(rv.author?.playtime_forever || 0) / 60) * 10) / 10;
        publicGoodReviews.push(`(游玩 ${hrs}h 玩家好评) “${txt.slice(0, 220)}”`);
        if (popularHighlights.length < 4) {
          popularHighlights.push({
            text: txt.slice(0, 150),
            count: Number(rv.votes_up || 10),
            chapter: `Steam 玩家高共鸣 (${hrs}h)`,
          });
        }
      }
    }

    if (negRevRes.status === 'fulfilled') {
      for (const rv of (negRevRes.value?.reviews || []).slice(0, 3)) {
        const txt = String(rv.review || '').replace(/\s+/g, ' ').trim();
        if (txt.length < 16) continue;
        const hrs = Math.round((Number(rv.author?.playtime_forever || 0) / 60) * 10) / 10;
        publicCriticalReviews.push(`(游玩 ${hrs}h 玩家痛点吐槽) “${txt.slice(0, 200)}”`);
      }
    }
  }

  // Hydrate full Bangumi Game detail + characters (essential for Nintendo Switch / PS5 exclusives!)
  let bgmId = body.bgmId || '';
  if (!bgmId) {
    const bgmGames = await searchBangumiSubjects(title, [4]);
    if (bgmGames[0]?.id) bgmId = String(bgmGames[0].id);
  }
  const bgmFull = bgmId ? await fetchBangumiFullDetail(bgmId) : null;

  if (bgmFull?.tags?.length) {
    popularHighlights.unshift({
      text: `玩家核心标签：${bgmFull.tags.slice(0, 8).map((t) => t.name).join(' · ')}`,
      count: bgmFull.ratingTotal || 80,
      chapter: bgmFull.ratingScore ? `Bangumi ${bgmFull.ratingScore} 分` : '游戏基因',
    });
  }
  if (bgmFull?.characters?.length) {
    popularHighlights.push({
      text: `主要角色谱系：${bgmFull.characters.join('、')}`,
      count: 90,
      chapter: '角色表',
    });
  }

  const steamAsset = appid ? (await fetchSteamAssetsBatch([appid])).get(String(appid)) : null;
  const bodyCoverIsLegacy = /library_600x900(_2x)?\.jpg$/i.test(String(body.cover || ''));
  const cover =
    steamAsset?.cover ||
    (!bodyCoverIsLegacy ? body.cover : '') ||
    steamDetail?.headerImg ||
    bgmFull?.poster ||
    '';
  const backdrop =
    steamAsset?.backdrop ||
    steamDetail?.headerImg ||
    body.backdrop ||
    cover;
  const intro = steamDetail?.shortDesc || body.intro || bgmFull?.summary || '';
  const category = steamDetail?.genres || body.category || '电子游戏';
  const developer =
    steamDetail?.developers ||
    bgmFull?.developer ||
    body.creator ||
    '游戏工作室';
  const genre = detectTriMediaCircuit('game', { category, title, intro });

  const myThoughts = [];
  if (body.myComment) {
    myThoughts.push({
      content: body.myComment,
      abstract: body.myRating || '',
      chapter: body.platform || '通关短评',
    });
  }

  return {
    itemId: body.itemId,
    mediaType: 'game',
    info: {
      itemId: body.itemId,
      mediaType: 'game',
      title: steamDetail?.name || title,
      creator: typeof developer === 'string' ? developer : String(body.creator || ''),
      platform: body.platform || bgmFull?.platform || (appid ? 'Steam / PC' : 'Switch / PS5'),
      playtimeHours: body.playtimeHours || 0,
      trophyProgress: body.trophyProgress || '',
      hasPlatinum: Boolean(body.hasPlatinum),
      cover,
      proxyCover: proxyImg(cover),
      backdrop,
      proxyBackdrop: proxyImg(backdrop),
      intro,
      category,
      genre,
      genreLabel: CIRCUIT_LABELS[genre],
      ratingPercent: bgmFull?.ratingScore ? `玩家评分 ${bgmFull.ratingScore}` : '',
    },
    progress: {
      finishDate: body.finishedDate || new Date().toISOString().slice(0, 10),
    },
    chapters: bgmFull?.characters || [],
    popularHighlights,
    myHighlights: [],
    myThoughts,
    publicGoodReviews,
    publicCriticalReviews,
  };
}

// ============================================================================
// 7. LOCAL CSV / JSON RECORD IMPORTER (Trakt / Douban / Letterboxd / Custom)
// ============================================================================
function splitCsvLine(line = '') {
  const cols = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cols.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur.trim());
  return cols;
}

export function parseImportedRecords(rawText = '', defaultMediaType = 'screen') {
  const text = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!text) return [];
  const rawRows = [];

  if (text.startsWith('[') || text.startsWith('{')) {
    const parsed = JSON.parse(text);
    const arr = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed.items)
        ? parsed.items
        : Array.isArray(parsed.movies)
          ? parsed.movies
          : Array.isArray(parsed.games)
            ? parsed.games
            : [];
    for (const row of arr) {
      if (!row || typeof row !== 'object') continue;
      // Support Trakt JSON export shape ({ movie: { title, year }, watched_at }) or flat objects
      const inner = row.movie || row.show || row.game || row.book || row;
      const title = String(inner.title || inner.name || row.title || row.标题 || '').trim();
      if (!title) continue;
      const inferredType = row.game || row.platform || row.playtimeHours
        ? 'game'
        : row.book || row.author
          ? 'book'
          : row.movie || row.show
            ? 'screen'
            : row.mediaType || defaultMediaType;
      rawRows.push({
        mediaType: ['book', 'screen', 'game'].includes(inferredType) ? inferredType : defaultMediaType,
        title,
        year: String(inner.year || row.year || ''),
        creator: String(inner.creator || inner.director || inner.author || row.creator || ''),
        platform: String(row.platform || ''),
        playtimeHours: Number(row.playtimeHours || row.hours || 0) || 0,
        myRating: String(row.rating || row.myRating || row.评分 || ''),
        myComment: String(row.comment || row.myComment || row.review || row.短评 || ''),
        finishedDate: String(row.watched_at || row.finishedDate || row.date || row.标记时间 || '').slice(0, 10),
      });
    }
  } else {
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) return [];
    const headers = splitCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/\s+/g, ''));
    const idxOf = (cands) => headers.findIndex((h) => cands.some((c) => h.includes(c)));
    const iTitle = idxOf(['title', 'name', '标题', '片名', '书名', '游戏名']);
    if (iTitle === -1) return [];
    const iYear = idxOf(['year', '年份']);
    const iDate = idxOf(['watcheddate', 'date', '时间', '日期', 'watched_at']);
    const iRating = idxOf(['rating', '评分', '星级']);
    const iComment = idxOf(['comment', 'review', '短评', '备注', '评价']);
    const iType = idxOf(['type', 'media', '分类', '类型']);
    const iPlatform = idxOf(['platform', '平台']);
    const iHours = idxOf(['hours', 'playtime', '时长']);

    for (const line of lines.slice(1)) {
      const cols = splitCsvLine(line);
      const title = (cols[iTitle] || '').trim();
      if (!title) continue;
      const typeVal = (iType !== -1 ? cols[iType] || '' : '').toLowerCase();
      let mType = defaultMediaType;
      if (/(game|游戏|ps5|switch|steam)/i.test(typeVal)) mType = 'game';
      else if (/(book|书|读)/i.test(typeVal)) mType = 'book';
      else if (/(movie|show|tv|影|剧|番)/i.test(typeVal)) mType = 'screen';

      rawRows.push({
        mediaType: mType,
        title,
        year: iYear !== -1 ? cols[iYear] || '' : '',
        creator: '',
        platform: iPlatform !== -1 ? cols[iPlatform] || '' : '',
        playtimeHours: iHours !== -1 ? Number(cols[iHours]) || 0 : 0,
        myRating: iRating !== -1 ? cols[iRating] || '' : '',
        myComment: iComment !== -1 ? cols[iComment] || '' : '',
        finishedDate: (iDate !== -1 ? cols[iDate] || '' : '').slice(0, 10),
      });
    }
  }

  return rawRows.slice(0, 120).map((r, idx) => {
    const genre = detectTriMediaCircuit(r.mediaType, { title: r.title });
    const ts = Date.parse(r.finishedDate || '') || Date.now() - idx * 1000;
    const slug = r.title.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 32) || String(idx);
    return {
      itemId: `${r.mediaType}-import-${slug}-${r.year || idx}`,
      rawId: `${slug}-${idx}`,
      mediaType: r.mediaType,
      source: 'import',
      sourceLabel: '本地导入',
      title: r.title,
      year: r.year,
      creator: r.creator || (r.year ? `${r.year} · 本地导入` : '本地导入'),
      platform: r.platform || '',
      playtimeHours: r.playtimeHours || 0,
      cover: '',
      proxyCover: '',
      backdrop: '',
      proxyBackdrop: '',
      category: r.mediaType === 'game' ? '电子游戏' : r.mediaType === 'book' ? '书籍' : '影视',
      genre,
      genreLabel: CIRCUIT_LABELS[genre],
      finishedDate: r.finishedDate || new Date(ts).toISOString().slice(0, 10),
      sortTs: ts,
      myRating: r.myRating,
      myComment: r.myComment,
      badgeMeta: [r.myRating ? `★ ${r.myRating}` : '', r.platform || '', r.playtimeHours ? `${r.playtimeHours}h` : '']
        .filter(Boolean)
        .join(' · ') || '本地导入',
    };
  });
}
