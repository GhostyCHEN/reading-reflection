// Unified Tri-Media Connectors for Ninth Art Studio:
// 1. Books: WeRead Agent Gateway + Douban RSS ("读过")
// 2. Screen (Movies/TV/Anime): Trakt API v2 + TMDB (zh-CN) + Douban RSS ("看过") + Bangumi / iTunes CN keyless fallback
// 3. Games (PC/PS5/Switch): Steam Web API & Store CN (keyless details/reviews) + PS5 PSN (psn-api) + Douban RSS ("玩过") + Bangumi Games (keyless Switch/console search)

const WEREAD_GATEWAY = 'https://i.weread.qq.com/api/agent/gateway';
const WEREAD_SKILL_VERSION = '1.0.6';
const BGM_UA = 'GhostyCHEN/ninth-art-skill (https://github.com/GhostyCHEN)';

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
// 2. DOUBAN PUBLIC RSS CONNECTOR (Keyless! Covers 看过 / 玩过 / 读过)
// ============================================================================
const DOUBAN_STAR_MAP = {
  力荐: '★★★★★ 10',
  推荐: '★★★★☆ 8',
  还行: '★★★☆☆ 6',
  较差: '★★☆☆☆ 4',
  很差: '★☆☆☆☆ 2',
};

export async function fetchDoubanFinishedItems(doubanUserId) {
  const uid = String(doubanUserId || '').trim();
  if (!uid) return [];
  const cacheKey = `douban:${uid}`;
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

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

export async function startTraktDeviceAuth(clientId) {
  if (!clientId) throw new Error('请先填入 Trakt Client ID');
  const resp = await fetch('https://api.trakt.tv/oauth/device/code', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'trakt-api-key': clientId,
      'trakt-api-version': '2',
    },
    body: JSON.stringify({ client_id: clientId }),
    signal: AbortSignal.timeout(8_000),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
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
    headers: {
      'Content-Type': 'application/json',
      'trakt-api-key': clientId,
      'trakt-api-version': '2',
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8_000),
  });
  if (resp.status === 400) {
    return { pending: true };
  }
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error_description || `授权失败 (${resp.status})`);
  }
  return { pending: false, tokenData: data };
}

export async function fetchTraktWatchedItems(cfg = {}) {
  const clientId = String(cfg.traktClientId || '').trim();
  const username = String(cfg.traktUsername || '').trim();
  const token = String(cfg.traktAccessToken || '').trim();
  if (!clientId || (!username && !token)) return [];

  const headers = {
    'Content-Type': 'application/json',
    'trakt-api-version': '2',
    'trakt-api-key': clientId,
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const basePrefix = token ? 'https://api.trakt.tv/sync' : `https://api.trakt.tv/users/${encodeURIComponent(username)}`;
  const moviesUrl = token
    ? `${basePrefix}/history/movies?limit=18`
    : `${basePrefix}/history/movies?limit=18`;
  const showsUrl = `${basePrefix}/watched/shows?extended=noseasons`;
  const ratingsUrl = `${basePrefix}/ratings`;

  const [movRes, showRes, ratRes] = await Promise.allSettled([
    fetch(moviesUrl, { headers, signal: AbortSignal.timeout(8_500) }).then((r) => (r.ok ? r.json() : [])),
    fetch(showsUrl, { headers, signal: AbortSignal.timeout(8_500) }).then((r) => (r.ok ? r.json() : [])),
    fetch(ratingsUrl, { headers, signal: AbortSignal.timeout(7_000) }).then((r) => (r.ok ? r.json() : [])),
  ]);

  const ratingsMap = new Map();
  if (ratRes.status === 'fulfilled' && Array.isArray(ratRes.value)) {
    for (const r of ratRes.value) {
      const mId = r.movie?.ids?.trakt || r.show?.ids?.trakt;
      if (mId && r.rating) ratingsMap.set(`${r.type}:${mId}`, r.rating);
    }
  }

  const rawItems = [];
  const seenKeys = new Set();

  if (movRes.status === 'fulfilled' && Array.isArray(movRes.value)) {
    for (const entry of movRes.value) {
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

  if (showRes.status === 'fulfilled' && Array.isArray(showRes.value)) {
    const sortedShows = [...showRes.value]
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
// 4. GAMES CONNECTOR — Steam Web API & Store CN + PS5 (psn-api) + Bangumi
// ============================================================================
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
  const steamId = String(cfg.steamId || '').trim();
  if (!key || !steamId) return [];

  const recentUrl = `https://api.steampowered.com/IPlayerService/GetRecentlyPlayedGames/v1/?key=${encodeURIComponent(key)}&steamid=${encodeURIComponent(steamId)}&count=15`;
  const ownedUrl = `https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${encodeURIComponent(key)}&steamid=${encodeURIComponent(steamId)}&include_appinfo=1&include_played_free_games=1`;

  const [recRes, ownRes] = await Promise.allSettled([
    fetch(recentUrl, { signal: AbortSignal.timeout(8_000) }).then((r) => (r.ok ? r.json() : {})),
    fetch(ownedUrl, { signal: AbortSignal.timeout(8_000) }).then((r) => (r.ok ? r.json() : {})),
  ]);

  const byAppId = new Map();
  const recGames = recRes.status === 'fulfilled' ? recRes.value?.response?.games || [] : [];
  const ownGames = ownRes.status === 'fulfilled' ? ownRes.value?.response?.games || [] : [];

  for (const g of recGames) {
    byAppId.set(g.appid, { ...g, isRecent: true });
  }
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

  const picked = Array.from(byAppId.values()).slice(0, 16);
  const enriched = await Promise.all(
    picked.map(async (g) => {
      const appid = g.appid;
      const cn = await fetchSteamChineseTitleQuick(appid);
      const hours = Math.round((Number(g.playtime_forever || 0) / 60) * 10) / 10;
      const cover = `https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900_2x.jpg`;
      const backdrop =
        cn?.headerImg ||
        `https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/${appid}/library_hero.jpg`;
      const title = cn?.name || g.name || `Steam #${appid}`;
      const category = cn?.genres || 'PC 游戏';
      const genre = detectTriMediaCircuit('game', {
        category,
        title,
        intro: cn?.shortDesc || '',
      });
      const lastTs = Number(g.rtime_last_played || 0) * 1000 || Date.now();
      return {
        itemId: `game-steam-${appid}`,
        rawId: String(appid),
        steamAppId: String(appid),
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

export async function fetchPsnPlayedGames(cfg = {}, onRefreshedTokens = null) {
  const npsso = String(cfg.psnNpsso || '').trim();
  const savedRefresh = String(cfg.psnRefreshToken || '').trim();
  if (!npsso && !savedRefresh) return [];

  let psn;
  try {
    psn = await import('psn-api');
  } catch {
    return [];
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
    const code = await psn.exchangeNpssoForAccessCode(npsso);
    auth = await psn.exchangeAccessCodeForAuthTokens(code);
    if (auth?.refreshToken && onRefreshedTokens) {
      await onRefreshedTokens({ psnRefreshToken: auth.refreshToken });
    }
  }
  if (!auth?.accessToken) return [];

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

        for (const s of (steamResp.items || []).slice(0, 4)) {
          const appid = s.id;
          const cover = `https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900_2x.jpg`;
          const backdrop = `https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/${appid}/library_hero.jpg`;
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

export async function prepScreenWork(body = {}, cfg = {}) {
  const title = body.title || '未命名影视';
  const kind = body.traktKind === 'show' ? 'show' : 'movie';
  let tmdbMeta = null;

  if (body.tmdbId && cfg.tmdbApiKey) {
    tmdbMeta = await fetchTmdbLocalizedMeta(kind, body.tmdbId, cfg.tmdbApiKey);
  } else if (cfg.tmdbApiKey) {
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
          tmdbMeta = await fetchTmdbLocalizedMeta(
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

  // Pull Trakt high-liked reviews or Bangumi tags/summary for silent prep
  const publicGoodReviews = [];
  const publicCriticalReviews = [];
  const popularHighlights = [];

  if (body.traktSlug && cfg.traktClientId) {
    try {
      const ep = kind === 'show' ? 'shows' : 'movies';
      const r = await fetch(
        `https://api.trakt.tv/${ep}/${encodeURIComponent(body.traktSlug)}/comments/likes?limit=6`,
        {
          headers: {
            'Content-Type': 'application/json',
            'trakt-api-version': '2',
            'trakt-api-key': cfg.traktClientId,
          },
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

  // Search Bangumi subject and hydrate full Chinese details + characters
  let bgmId = body.bgmId || '';
  if (!bgmId) {
    const bgmHits = await searchBangumiSubjects(title, [2, 6]);
    if (bgmHits[0]?.id) bgmId = String(bgmHits[0].id);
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
  if (bgmFull?.characters?.length && !tmdbMeta?.cast?.length) {
    popularHighlights.push({
      text: `核心出场角色：${bgmFull.characters.join('、')}`,
      count: 95,
      chapter: '角色谱系',
    });
  }
  if (tmdbMeta?.cast?.length) {
    popularHighlights.push({
      text: `核心主创与角色：${tmdbMeta.director ? `导演 ${tmdbMeta.director} | ` : ''}${tmdbMeta.cast.join('、')}`,
      count: 99,
      chapter: '演职员谱系',
    });
  }

  const cover = tmdbMeta?.poster || body.cover || bgmFull?.poster || '';
  const backdrop = tmdbMeta?.backdrop || body.backdrop || cover;
  const intro = tmdbMeta?.overview || body.intro || bgmFull?.summary || '';
  const category = tmdbMeta?.genres || body.category || '影视';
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
      title: tmdbMeta?.title || title,
      creator: tmdbMeta?.director || bgmFull?.director || body.creator || '',
      year: tmdbMeta?.year || bgmFull?.date?.slice(0, 4) || body.year || '',
      runtimeLabel: tmdbMeta?.runtimeLabel || body.runtimeLabel || '',
      cover,
      proxyCover: proxyImg(cover),
      backdrop,
      proxyBackdrop: proxyImg(backdrop),
      intro,
      category,
      genre,
      genreLabel: CIRCUIT_LABELS[genre],
      ratingPercent: tmdbMeta?.voteAverage
        ? `TMDB ${tmdbMeta.voteAverage}`
        : bgmFull?.ratingScore
          ? `评分 ${bgmFull.ratingScore}`
          : '',
      myRating: body.myRating || '',
      tmdbId: body.tmdbId || '',
      imdbId: body.imdbId || '',
    },
    progress: {
      finishDate: body.finishedDate || new Date().toISOString().slice(0, 10),
    },
    chapters: tmdbMeta?.cast?.length ? tmdbMeta.cast : bgmFull?.characters || [],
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

  const cover =
    body.cover ||
    (appid
      ? `https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/${appid}/library_600x900_2x.jpg`
      : bgmFull?.poster || '');
  const backdrop =
    body.backdrop ||
    steamDetail?.headerImg ||
    (appid
      ? `https://shared.cloudflare.steamstatic.com/store_item_assets/steam/apps/${appid}/library_hero.jpg`
      : cover);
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
