import { domToPng } from '/vendor/modern-screenshot.mjs';
import { SEED_SESSIONS } from '/seed-session.js';
import {
  parseMindmapTree,
  createMindmapController,
  buildObsidianJsonCanvas,
  buildObsidianMarkdown,
  buildObsidianEssayMarkdown,
  resolveBookFlashcards,
} from '/mindmap.js';
import {
  formatPlainBookReview,
  renderCarouselSlidesHtml,
  renderFlashcardsDeckHtml,
  renderThemeCurationPosterHtml,
} from '/studio-extras.js';

const STORAGE_SESSIONS_KEY = 'ninth_art_sessions_v1';
const STORAGE_THEME_KEY = 'ninth_art_theme';
const STORAGE_SKIN_KEY = 'ninth_art_card_skin';

let mindmapCtrl = null;
let traktPollTimer = null;

const MEDIA_UI_LEXICON = {
  book: {
    badgeText: '书籍',
    badgeClass: 'm-book',
    tabChat: '掩卷漫谈',
    tabNotes: '读书笔记',
    tabMoments: '朋友圈卡',
    tabEssay: '深度读后感',
    focusReflect: '聊读后感',
    focusNotes: '盘全书脉络',
    btnNotes: '生成读书笔记',
    btnSynth: '生成读后感',
    finishVerb: '读完',
    creatorPrefix: '著',
    noteFileSuffix: '读书笔记',
    essayFileSuffix: '读后感',
    mocFile: '读书笔记/深读归档书单',
    circuits: [
      ['book-history', '历史社科'],
      ['book-fiction', '文学叙事'],
      ['book-practical', '实用科普'],
    ],
  },
  screen: {
    badgeText: '影视',
    badgeClass: 'm-screen',
    tabChat: '散场漫谈',
    tabNotes: '拉片档案',
    tabMoments: '银幕海报',
    tabEssay: '深度影评',
    focusReflect: '聊私人影评',
    focusNotes: '拉片盘剧情',
    btnNotes: '生成拉片档案',
    btnSynth: '生成深度影评',
    finishVerb: '观毕',
    creatorPrefix: '执导',
    noteFileSuffix: '拉片档案',
    essayFileSuffix: '个人影评',
    mocFile: '观影笔记/深读观影总表',
    circuits: [
      ['screen-drama', '剧情文艺'],
      ['screen-suspense', '悬疑科幻'],
      ['screen-series', '剧集番剧'],
      ['screen-docu', '纪实传记'],
    ],
  },
  game: {
    badgeText: '游戏',
    badgeClass: 'm-game',
    tabChat: '通关漫谈',
    tabNotes: '通关档案',
    tabMoments: '通关海报',
    tabEssay: '深度游评',
    focusReflect: '聊通关体感',
    focusNotes: '盘世界与机制',
    btnNotes: '生成通关档案',
    btnSynth: '生成深度游评',
    finishVerb: '通关',
    creatorPrefix: '出品',
    noteFileSuffix: '通关档案',
    essayFileSuffix: '个人游评',
    mocFile: '游戏笔记/深读游戏总表',
    circuits: [
      ['game-narrative', '叙事RPG'],
      ['game-exploration', '箱庭动作'],
      ['game-mechanics', '机制独立'],
    ],
  },
};

const state = {
  config: {
    hasWereadKey: false,
    hasTrakt: false,
    hasTraktOAuth: false,
    hasSteam: false,
    hasPsn: false,
    wereadApiKey: '',
    traktClientId: '',
    traktClientSecret: '',
    traktUsername: '',
    tmdbApiKey: '',
    doubanUserId: '',
    bangumiUsername: '',
    letterboxdUsername: '',
    steamApiKey: '',
    steamId: '',
    hasSteamKey: false,
    psnNpsso: '',
    hasPsnRefresh: false,
    llmMode: 'claude-cli',
    llmBaseUrl: 'https://api.openai.com/v1',
    llmModel: 'gpt-4o',
    authorName: '第九艺术札记',
    obsidianVaultRoot: '',
    obsidianStatus: null,
  },
  shelfItems: [],
  shelfCounts: { all: 0, book: 0, screen: 0, game: 0 },
  mediaFilter: 'all',
  activeWork: null,
  activePrep: null,
  sessions: loadStoredSessions(),
  activeView: 'chat',
  notesMode: 'text',
  momentsLayout: 'single',
  chatFocus: 'reflection',
  isChatBusy: false,
  isSynthesizing: false,
  isGeneratingNotes: false,
  isEditingEssay: false,
  isEditingNotes: false,
  activeStreamAbort: null,
  isThemeSelectMode: false,
  themeSelectedIds: [],
  themeCurations: [],
  activeThemeCuration: null,
  isGeneratingTheme: false,
  lastFlashbackKey: '',
  cardSkin: localStorage.getItem(STORAGE_SKIN_KEY) || 'weread',
};

function loadStoredSessions() {
  try {
    const raw = localStorage.getItem(STORAGE_SESSIONS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    const merged = { ...SEED_SESSIONS, ...parsed };
    for (const id of Object.keys(SEED_SESSIONS)) {
      if (parsed[id]) {
        merged[id] = {
          ...SEED_SESSIONS[id],
          ...parsed[id],
          bookNotes: parsed[id].bookNotes
            ? { ...(SEED_SESSIONS[id].bookNotes || {}), ...parsed[id].bookNotes }
            : SEED_SESSIONS[id].bookNotes || null,
        };
      }
    }
    return merged;
  } catch {
    return { ...SEED_SESSIONS };
  }
}

function persistSessions(specificId = '') {
  try {
    localStorage.setItem(STORAGE_SESSIONS_KEY, JSON.stringify(state.sessions));
  } catch {
    // ignore
  }
  const targetId = specificId || state.activeWork?.itemId;
  if (targetId && state.sessions[targetId]) {
    const sessPayload = {
      ...state.sessions[targetId],
      workMeta:
        state.activeWork && state.activeWork.itemId === targetId
          ? {
              itemId: state.activeWork.itemId,
              mediaType: state.activeWork.mediaType,
              title: state.activeWork.title,
              creator: state.activeWork.creator,
              category: state.activeWork.category,
              finishedDate: state.activeWork.finishedDate,
            }
          : state.sessions[targetId].workMeta || null,
    };
    fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ itemId: targetId, session: sessPayload }),
    }).catch(() => {});
  }
}

function getActiveSession() {
  if (!state.activeWork) return null;
  const id = state.activeWork.itemId;
  if (!state.sessions[id]) {
    state.sessions[id] = {
      messages: [],
      quickAnchors: [],
      readyToSynthesize: false,
      reflection: null,
      bookNotes: null,
    };
  }
  return state.sessions[id];
}

function getActiveLexicon() {
  const mType = state.activeWork?.mediaType || 'book';
  return MEDIA_UI_LEXICON[mType] || MEDIA_UI_LEXICON.book;
}

function getEffectiveWorkMeta() {
  const work = state.activeWork || {};
  const prepInfo = state.activePrep?.info || {};
  const ov = getActiveSession()?.workOverrides || {};
  const merged = { ...work, ...prepInfo };
  for (const [k, v] of Object.entries(ov)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      merged[k] = v;
    }
  }
  return merged;
}

function updateActiveHeaderSubtitle() {
  const info = getEffectiveWorkMeta();
  const prog = state.activePrep?.progress || {};
  const lex = getActiveLexicon();
  const parts = [
    info.creator,
    info.platform || '',
    info.playtimeHours ? `实玩 ${info.playtimeHours}h` : '',
    info.trophyProgress ? `奖杯 ${info.trophyProgress}` : '',
    info.runtimeLabel || '',
    info.myRating ? `我的评分 ${info.myRating}` : info.ratingPercent || '',
    prog.finishDate || info.finishedDate ? `${prog.finishDate || info.finishedDate} ${lex.finishVerb}` : '',
  ].filter(Boolean);
  $('stageBookSub').textContent = parts.join(' · ') || '点击切换作品';
}

function switchSettingsTab(tabName) {
  document.querySelectorAll('[data-settings-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.settingsTab === tabName);
  });
  document.querySelectorAll('[data-settings-pane]').forEach((pane) => {
    pane.classList.toggle('hidden', pane.dataset.settingsPane !== tabName);
  });
}

function openSettings(defaultTab = 'screen') {
  const c = state.config;
  $('traktUsernameInput').value = c.traktUsername || '';
  $('traktClientIdInput').value = c.traktClientId || '';
  $('traktClientSecretInput').value = c.traktClientSecret || '';
  $('tmdbKeyInput').value = c.tmdbApiKey || '';
  $('doubanIdInput').value = c.doubanUserId || '';
  $('bangumiUsernameInput').value = c.bangumiUsername || '';
  $('letterboxdUsernameInput').value = c.letterboxdUsername || '';
  $('steamIdInput').value = c.steamId || '';
  $('steamKeyInput').value = c.steamApiKey || '';
  $('psnNpssoInput').value = c.psnNpsso || '';
  $('wereadKeyInput').value = c.wereadApiKey || '';
  $('authorSigInput').value = normalizeAuthorSig(c.authorName);
  $('obsidianVaultInput').value = c.obsidianVaultRoot || '';
  $('llmModeSelect').value = c.llmMode || 'claude-cli';
  $('llmBaseUrlInput').value = c.llmBaseUrl || 'https://api.openai.com/v1';
  $('llmModelInput').value = c.llmModel || 'gpt-4o';
  $('customLlmFields').classList.toggle('hidden', $('llmModeSelect').value !== 'openai-compatible');
  $('settingsFeedback').classList.add('hidden');
  $('sourceDiagList').classList.add('hidden');
  $('traktDeviceBox').classList.add('hidden');
  renderDataSourceStatus();
  switchSettingsTab(typeof defaultTab === 'string' ? defaultTab : 'screen');
  $('settingsBackdrop').classList.remove('hidden');
}

function closeSettings() {
  if (traktPollTimer) {
    clearInterval(traktPollTimer);
    traktPollTimer = null;
  }
  $('settingsBackdrop').classList.add('hidden');
}

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg) {
  const container = $('toastContainer');
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 2700);
}

function showObsidianArchiveToast(res) {
  const container = $('toastContainer');
  const el = document.createElement('div');
  el.className = 'toast-action-card';
  const linkedNote = res.hasWereadLinked ? ' · 已双链微信读书源档' : '';
  const summaryText = `已归档至 ${res.vaultLabel || 'Obsidian'}${linkedNote}`;

  const links = [];
  if (res.openPrimaryUri) {
    links.push(
      `<a class="toast-deep-link" href="${escapeHtml(res.openPrimaryUri)}">在 Obsidian 打开</a>`
    );
  }
  if (res.openCanvasUri) {
    links.push(
      `<a class="toast-deep-link secondary" href="${escapeHtml(res.openCanvasUri)}">导图白板</a>`
    );
  }
  if (res.openMocUri) {
    links.push(
      `<a class="toast-deep-link secondary" href="${escapeHtml(res.openMocUri)}">分类总表</a>`
    );
  }

  el.innerHTML = `
    <span>${escapeHtml(summaryText)}</span>
    <span class="toast-action-links">${links.join('')}</span>
  `;
  container.appendChild(el);
  setTimeout(() => el.remove(), 8000);
}

function formatInlineMd(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

function renderMarkdownProse(md, customEmptyMsg = '') {
  if (!md || !md.trim()) {
    const msg =
      customEmptyMsg ||
      '在漫谈后点击「生成深度长评」，这里将呈现站在你第一人称视角的完整评论随笔。';
    return `<p class="muted">${escapeHtml(msg)}</p>`;
  }
  return md
    .trim()
    .split(/\n{2,}/)
    .map((block) => {
      const trimmed = block.trim();
      if (trimmed.startsWith('>')) {
        const inner = trimmed
          .split('\n')
          .map((line) => formatInlineMd(line.replace(/^>\s?/, '')))
          .join('<br/>');
        return `<blockquote><p>${inner}</p></blockquote>`;
      }
      if (/^#{1,4}\s+/.test(trimmed)) {
        return `<h3>${formatInlineMd(trimmed.replace(/^#{1,4}\s+/, ''))}</h3>`;
      }
      const lines = trimmed.split('\n').map((l) => l.trim()).filter(Boolean);
      if (lines.length > 0 && lines.every((l) => /^[-*•]\s+/.test(l))) {
        return `<ul>${lines.map((l) => `<li>${formatInlineMd(l.replace(/^[-*•]\s+/, ''))}</li>`).join('')}</ul>`;
      }
      if (lines.length > 0 && lines.every((l) => /^\d+[.)]\s+/.test(l))) {
        return `<ol>${lines.map((l) => `<li>${formatInlineMd(l.replace(/^\d+[.)]\s+/, ''))}</li>`).join('')}</ol>`;
      }
      return `<p>${lines.map((l) => formatInlineMd(l)).join('<br/>')}</p>`;
    })
    .join('');
}

async function apiFetch(url, options = {}) {
  const resp = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || `请求失败 (${resp.status})`);
  return data;
}

// ============================================================================
// MEDIA-ADAPTIVE UI MORPHING (Books / Screen / Games)
// ============================================================================
function morphUiForActiveMedia() {
  const lex = getActiveLexicon();
  const badge = $('stageMediaBadge');
  badge.textContent = lex.badgeText;
  badge.className = `media-pill-badge ${lex.badgeClass}`;

  $('tabBtnChat').textContent = lex.tabChat;
  $('tabBtnNotes').textContent = lex.tabNotes;
  $('tabBtnMoments').textContent = lex.tabMoments;
  $('tabBtnEssay').textContent = lex.tabEssay;

  $('focusReflectionPill').textContent = lex.focusReflect;
  $('focusNotesPill').textContent = lex.focusNotes;
  if (!state.isGeneratingNotes) $('generateNotesBtnText').textContent = lex.btnNotes;
  if (!state.isSynthesizing) $('synthesizeBtnText').textContent = lex.btnSynth;

  const sel = $('genreSelect');
  const desired = getActiveGenre();
  sel.innerHTML = lex.circuits
    .map(([val, label]) => `<option value="${val}">${label}</option>`)
    .join('');
  if (lex.circuits.some(([v]) => v === desired)) {
    sel.value = desired;
  }
}

function getActiveGenre() {
  const session = getActiveSession();
  const lex = getActiveLexicon();
  const cand =
    session?.genreOverride ||
    state.activePrep?.info?.genre ||
    state.activeWork?.genre ||
    lex.circuits[0][0];
  return lex.circuits.some(([v]) => v === cand) ? cand : lex.circuits[0][0];
}

function switchView(view) {
  state.activeView = view;
  document.querySelectorAll('.mode-tab').forEach((tab) => {
    const active = tab.dataset.view === view;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });
  $('viewChat').classList.toggle('hidden', view !== 'chat');
  $('viewNotes').classList.toggle('hidden', view !== 'notes');
  $('viewMoments').classList.toggle('hidden', view !== 'moments');
  $('viewEssay').classList.toggle('hidden', view !== 'essay');

  if (view === 'notes' && state.notesMode === 'mindmap') {
    refreshMindmapStage(true);
  }
}

function setNotesMode(mode) {
  const valid = ['text', 'mindmap', 'flashcards'];
  state.notesMode = valid.includes(mode) ? mode : 'text';
  const isMindmap = state.notesMode === 'mindmap';
  const isFlashcards = state.notesMode === 'flashcards';
  const isText = state.notesMode === 'text';

  document.querySelectorAll('[data-notes-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.notesMode === state.notesMode);
  });
  $('notesArticleWrap').classList.toggle('hidden', !isText);
  $('mindmapStageWrap').classList.toggle('hidden', !isMindmap);
  $('flashcardsStageWrap').classList.toggle('hidden', !isFlashcards);
  $('toggleNotesEditBtn').classList.toggle('hidden', !isText);
  $('expandMindmapBtn').classList.toggle('hidden', !isMindmap);
  $('exportMindmapPngBtn').classList.toggle('hidden', !isMindmap);

  if (isMindmap) refreshMindmapStage(true);
  else if (isFlashcards) renderNotesFlashcardsStage();
}

function getActiveMindmapTree() {
  const title = state.activeWork?.title || '作品导图';
  const notes = getActiveSession()?.bookNotes;
  return parseMindmapTree(title, notes?.mindmapMarkdown || '', notes?.notesMarkdown || '');
}

function refreshMindmapStage(autoFit = false) {
  if (!mindmapCtrl) return;
  mindmapCtrl.setTree(getActiveMindmapTree(), autoFit);
}

function renderNotesFlashcardsStage() {
  const wrap = $('flashcardsStageWrap');
  if (!wrap) return;
  const title = state.activeWork?.title || '';
  const notes = getActiveSession()?.bookNotes;
  const cards = resolveBookFlashcards(title, notes);
  wrap.innerHTML = renderFlashcardsDeckHtml(cards, title);
  wrap.querySelectorAll('.flashcard-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = !btn.classList.contains('revealed');
      btn.classList.toggle('revealed', next);
      btn.setAttribute('aria-expanded', String(next));
      const hint = btn.querySelector('.fc-toggle-hint');
      if (hint) hint.textContent = next ? '点击收起底牌' : '点击揭晓底牌';
    });
  });
}

function setMomentsLayout(layout) {
  state.momentsLayout = layout === 'carousel' ? 'carousel' : 'single';
  const isCarousel = state.momentsLayout === 'carousel';
  document.querySelectorAll('[data-moments-layout]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.momentsLayout === state.momentsLayout);
  });
  $('momentsShareCard').classList.toggle('hidden', isCarousel);
  $('momentsCarouselWrap').classList.toggle('hidden', !isCarousel);
  $('downloadCardBtnText').textContent = isCarousel ? '下载套图(4张)' : '下载长图';
  renderShareCard();
}

function setChatFocus(focus) {
  state.chatFocus = focus === 'notes' ? 'notes' : 'reflection';
  document.querySelectorAll('[data-chat-focus]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.chatFocus === state.chatFocus);
  });
  $('chatInput').placeholder =
    state.chatFocus === 'notes'
      ? '聊聊你印象最深的一幕、一场 Boss 战，或想一起串起来的脉络（Enter 发送）…'
      : '随便聊聊你的直觉，哪怕只是半句模糊的后劲（Enter 发送）…';
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem(STORAGE_THEME_KEY, theme);
  document.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.setTheme === theme);
  });
  if (mindmapCtrl) requestAnimationFrame(() => mindmapCtrl.redraw());
}

const ALL_CARD_SKINS = ['weread', 'spread', 'guji', 'poster', 'library', 'cinema'];

function applyCardSkin(skin) {
  const validSkin = ALL_CARD_SKINS.includes(skin) ? skin : 'weread';
  state.cardSkin = validSkin;
  localStorage.setItem(STORAGE_SKIN_KEY, validSkin);
  document.querySelectorAll('[data-card-skin]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cardSkin === validSkin);
  });
  renderShareCard();
}

function renderDataSourceStatus() {
  const c = state.config;
  const connectedCount = [
    c.hasWereadKey || Boolean(c.doubanUserId) || Boolean(c.bangumiUsername),
    c.hasTrakt || Boolean(c.doubanUserId) || Boolean(c.bangumiUsername) || Boolean(c.letterboxdUsername),
    c.hasSteam || c.hasPsn || Boolean(c.doubanUserId) || Boolean(c.bangumiUsername),
  ].filter(Boolean).length;

  $('apiStatusDot').classList.toggle('online', connectedCount > 0);
  $('apiStatusText').textContent = connectedCount > 0 ? `数据源 (${connectedCount}/3)` : '配置源';

  const obs = c.obsidianStatus;
  const hint = $('obsidianDetectHint');
  if (hint) {
    if (obs?.ready) {
      hint.className = 'field-hint ok';
      hint.textContent = `✓ 已就绪：${obs.directoriesMasked}`;
    } else {
      hint.className = 'field-hint';
      hint.textContent = '未检测到默认 Obsidian 库，可手动填入你的 Vault 根目录';
    }
  }

  const traktBadge = $('traktAuthBadge');
  if (traktBadge) {
    traktBadge.textContent = c.hasTraktOAuth
      ? '✓ 已完成设备码授权（24h 到期自动续期）'
      : '填好 Client ID 后点此授权（支持 2025+ PKCE 应用）';
    traktBadge.className = c.hasTraktOAuth ? 'field-hint ok' : 'field-hint';
  }
  const psnHint = $('psnAuthHint');
  if (psnHint && c.hasPsnRefresh) {
    psnHint.className = 'field-hint ok';
    psnHint.textContent = '✓ 已缓存 2 个月长效 PSN Refresh Token，后续免重复取 npsso。';
  }
  renderShelfSourceStrip();
}

function renderShelfSourceStrip() {
  const strip = $('shelfSourceStrip');
  if (!strip) return;
  const c = state.config;
  const sources = [
    { label: '微信读书', connected: Boolean(c.hasWereadKey), tab: 'book' },
    { label: '豆瓣(免Key)', connected: Boolean(c.doubanUserId), tab: 'screen' },
    { label: 'Bangumi(免Key)', connected: Boolean(c.bangumiUsername), tab: 'screen' },
    { label: 'Letterboxd', connected: Boolean(c.letterboxdUsername), tab: 'screen' },
    { label: 'Trakt', connected: Boolean(c.hasTrakt || c.hasTraktOAuth), tab: 'screen' },
    { label: 'Steam', connected: Boolean(c.hasSteam), tab: 'game' },
    { label: 'PS5', connected: Boolean(c.hasPsn), tab: 'game' },
  ];
  strip.innerHTML = sources
    .map(
      (s) => `
      <button type="button" class="src-badge-btn ${s.connected ? 'connected' : ''}" data-jump-tab="${s.tab}" title="${s.connected ? '已配置 · 点击管理' : '未配置 · 点击快速填入'}">
        <span class="src-dot"></span>
        <span>${escapeHtml(s.label)}</span>
      </button>`
    )
    .join('');

  strip.querySelectorAll('[data-jump-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('shelfModal').classList.add('hidden');
      openSettings(btn.dataset.jumpTab);
    });
  });
}

// ============================================================================
// UNIFIED TRI-MEDIA SHOWCASE MODAL (All / Books / Screen / Games)
// ============================================================================
function updateMediaFilterPills() {
  const c = state.shelfCounts;
  $('filterPillAll').textContent = `全部 (${c.all})`;
  $('filterPillBook').textContent = `书籍 (${c.book})`;
  $('filterPillScreen').textContent = `影视 (${c.screen})`;
  $('filterPillGame').textContent = `游戏 (${c.game})`;
  document.querySelectorAll('[data-media-filter]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mediaFilter === state.mediaFilter);
  });
}

function renderShelfList() {
  updateMediaFilterPills();
  const listEl = $('shelfList');
  const filterKw = ($('shelfFilterInput').value || '').trim().toLowerCase();

  const items = state.shelfItems.filter((it) => {
    if (state.mediaFilter !== 'all' && it.mediaType !== state.mediaFilter) return false;
    if (!filterKw) return true;
    return (
      it.title.toLowerCase().includes(filterKw) ||
      (it.creator || '').toLowerCase().includes(filterKw) ||
      (it.sourceLabel || '').toLowerCase().includes(filterKw)
    );
  });

  if (items.length === 0) {
    const quickSamples =
      state.mediaFilter === 'screen'
        ? ['星际穿越', '沙丘2', '银翼杀手2049', '千与千寻']
        : state.mediaFilter === 'game'
          ? ['黑神话：悟空', '塞尔达传说 王国之泪', '极乐迪斯科', '艾尔登法环']
          : [];
    const emptyGuide =
      state.mediaFilter === 'screen'
        ? '尚未同步影视记录：点击上方状态徽章可配置 Trakt / 豆瓣，或点下方片名直接免配置体验散场漫谈：'
        : state.mediaFilter === 'game'
          ? '尚未同步游戏记录：点击上方状态徽章可配置 Steam / PS5 / 豆瓣，或点下方游戏名直接免配置体验通关漫谈：'
          : '未找到匹配作品，可点击右侧「全网检索」直接搜索书、影、游开启共创。';
    const sampleHtml =
      !filterKw && quickSamples.length
        ? `<div class="quick-sample-row">${quickSamples
            .map(
              (name) =>
                `<button type="button" class="anchor-chip quick-sample-btn" data-sample-kw="${escapeHtml(name)}">试试《${escapeHtml(name)}》</button>`
            )
            .join('')}</div>`
        : '';
    listEl.innerHTML = `<div class="quick-sample-wrap"><p class="muted" style="margin:0;">${escapeHtml(emptyGuide)}</p>${sampleHtml}</div>`;
    listEl.querySelectorAll('.quick-sample-btn').forEach((btn) => {
      btn.addEventListener('click', () => runQuickMediaSearch(btn.dataset.sampleKw, state.mediaFilter));
    });
    return;
  }

  listEl.innerHTML = items
    .map((it) => {
      const isActive =
        !state.isThemeSelectMode && state.activeWork && state.activeWork.itemId === it.itemId;
      const pickedIdx = state.themeSelectedIds.indexOf(it.itemId);
      const isPicked = state.isThemeSelectMode && pickedIdx !== -1;
      const hasOut =
        state.sessions[it.itemId]?.reflection || state.sessions[it.itemId]?.bookNotes;
      const doneMark = hasOut ? ' · 已沉淀' : '';
      const lex = MEDIA_UI_LEXICON[it.mediaType] || MEDIA_UI_LEXICON.book;
      const metaTail = it.badgeMeta || (it.finishedDate ? `${it.finishedDate} ${lex.finishVerb}` : it.sourceLabel);
      const checkNode = state.isThemeSelectMode
        ? `<span class="shelf-check-pill">${isPicked ? pickedIdx + 1 : ''}</span>`
        : '';

      return `
        <button type="button" class="shelf-card ${isActive ? 'active' : ''} ${state.isThemeSelectMode ? 'theme-selectable' : ''} ${isPicked ? 'theme-selected' : ''}" data-item-id="${escapeHtml(it.itemId)}" role="listitem">
          <div class="shelf-card-cover">
            ${
              it.proxyCover
                ? `<img src="${escapeHtml(it.proxyCover)}" alt="" loading="lazy" />`
                : `<div class="mini-cover-fallback">${escapeHtml(it.title.slice(0, 2))}</div>`
            }
          </div>
          <div class="shelf-card-body">
            <p class="shelf-card-title"><span class="media-pill-badge ${lex.badgeClass}" style="margin-right:5px;">${lex.badgeText}</span>${escapeHtml(it.title)}</p>
            <p class="shelf-card-sub">${escapeHtml(it.creator || '')} · ${escapeHtml(metaTail)}${doneMark}</p>
          </div>
          ${checkNode}
        </button>`;
    })
    .join('');

  listEl.querySelectorAll('.shelf-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.itemId;
      if (state.isThemeSelectMode) {
        const idx = state.themeSelectedIds.indexOf(id);
        if (idx !== -1) state.themeSelectedIds.splice(idx, 1);
        else if (state.themeSelectedIds.length >= 5) {
          showToast('单次跨界串讲最多勾选 5 部作品');
          return;
        } else {
          state.themeSelectedIds.push(id);
        }
        updateThemePickerBar();
        renderShelfList();
        return;
      }
      const picked = state.shelfItems.find((x) => x.itemId === id);
      if (picked) {
        $('shelfModal').classList.add('hidden');
        selectWork(picked);
      }
    });
  });
}

function updateThemePickerBar() {
  const bar = $('themePickerBar');
  if (!bar) return;
  bar.classList.toggle('hidden', !state.isThemeSelectMode);
  $('toggleThemeModeBtn').classList.toggle('highlight-ready', state.isThemeSelectMode);
  $('toggleThemeModeBtn').textContent = state.isThemeSelectMode ? '退出串讲' : '跨界串讲';
  const cnt = state.themeSelectedIds.length;
  $('themePickedCount').textContent =
    cnt === 0 ? '请勾选 2~5 部作品（可书+影+游混选）' : `已选 ${cnt} 部${cnt < 2 ? '（还差 1 部）' : ''}`;
  $('startThemeCurationBtn').disabled = cnt < 2 || state.isGeneratingTheme;
  $('openHistoryThemeBtn').classList.toggle('hidden', state.themeCurations.length === 0);
}

async function runQuickMediaSearch(keyword, mediaFilter = 'all') {
  const kw = String(keyword || '').trim();
  if (!kw) return;
  $('shelfFilterInput').value = kw;
  const box = $('searchResultsBar');
  box.classList.remove('hidden');
  box.innerHTML = `<span class="muted">正在免配置检索「${escapeHtml(kw)}」…</span>`;
  try {
    const data = await apiFetch('/api/search-media', {
      method: 'POST',
      body: JSON.stringify({ keyword: kw, mediaFilter }),
    });
    const results = data.results || [];
    if (results.length === 0) {
      box.innerHTML = `<span class="muted">暂未搜到「${escapeHtml(kw)}」，请换个关键词重试</span>`;
      return;
    }
    const picked = results[0];
    const entry = {
      ...picked,
      finishedDate: new Date().toISOString().slice(0, 10),
      sortTs: Date.now(),
    };
    if (!state.shelfItems.some((x) => x.itemId === entry.itemId)) {
      state.shelfItems.unshift(entry);
      state.shelfCounts.all++;
      state.shelfCounts[entry.mediaType] = (state.shelfCounts[entry.mediaType] || 0) + 1;
    }
    $('shelfFilterInput').value = '';
    box.classList.add('hidden');
    $('shelfModal').classList.add('hidden');
    showToast(`已从全网匹配《${entry.title}》`);
    await selectWork(entry);
  } catch (err) {
    box.innerHTML = `<span style="color:#DC2626;">${escapeHtml(err.message)}</span>`;
  }
}

async function loadShelf(autoSelectFirst = true) {
  $('shelfCountBadge').textContent = '同步中…';
  try {
    const data = await apiFetch('/api/shelf');
    state.shelfItems = data.items || [];
    state.shelfCounts = data.counts || { all: state.shelfItems.length, book: 0, screen: 0, game: 0 };
    state.lastSourceErrors = data.sourceErrors || {};
    $('shelfCountBadge').textContent = `共 ${state.shelfCounts.all} 部完结作品`;
    renderShelfList();

    if (autoSelectFirst && state.shelfItems.length > 0 && !state.activeWork) {
      await selectWork(state.shelfItems[0]);
    }
    return data;
  } catch (err) {
    $('shelfCountBadge').textContent = '离线模式';
    renderShelfList();
    showToast(err.message);
    return null;
  }
}

// ============================================================================
// SELECT WORK & SILENT TRI-MEDIA PRE-PREP
// ============================================================================
async function selectWork(workMeta) {
  state.activeWork = workMeta;
  state.activePrep = null;
  morphUiForActiveMedia();
  renderShelfList();

  const lex = getActiveLexicon();
  $('stageBookTitle').textContent = workMeta.title;
  $('stageBookSub').textContent = [
    workMeta.creator,
    workMeta.badgeMeta || (workMeta.finishedDate ? `${workMeta.finishedDate} ${lex.finishVerb}` : workMeta.sourceLabel),
    '点击切换作品',
  ]
    .filter(Boolean)
    .join(' · ');

  if (workMeta.proxyCover) {
    const imgEl = $('stageBookCover');
    imgEl.onerror = () => {
      imgEl.classList.add('hidden');
      $('stageCoverFallback').textContent = workMeta.title.slice(0, 2);
      $('stageCoverFallback').classList.remove('hidden');
    };
    imgEl.src = workMeta.proxyCover;
    imgEl.classList.remove('hidden');
    $('stageCoverFallback').classList.add('hidden');
  } else {
    $('stageBookCover').classList.add('hidden');
    $('stageCoverFallback').textContent = workMeta.title.slice(0, 2);
    $('stageCoverFallback').classList.remove('hidden');
  }

  $('highlightsDrawer').classList.add('hidden');
  $('restartChatBtn').classList.remove('hidden');
  updateControlsAvailability();

  const session = getActiveSession();
  renderChatStream();
  renderReflectionOutputs();

  const needsOpening = session.messages.length === 0;
  if (needsOpening) {
    switchView('chat');
    const prepHint =
      workMeta.mediaType === 'screen'
        ? '正在静默拉取导演卡司、社区口碑分歧与 Obsidian 跨界记忆…'
        : workMeta.mediaType === 'game'
          ? '正在静默调取玩家走心长评、设计痛点与 Obsidian 跨界记忆…'
          : '正在静默翻阅全书高赞划线与 Obsidian 跨界记忆…';
    appendStatusPill(prepHint);
  }

  try {
    const prep = await apiFetch('/api/media-prep', {
      method: 'POST',
      body: JSON.stringify(workMeta),
    });
    if (!state.activeWork || state.activeWork.itemId !== workMeta.itemId) return;
    state.activePrep = prep;
    // Backfill enriched cover/backdrop/creator onto activeWork (also heals broken legacy Steam covers)
    if (
      prep.info?.proxyCover &&
      (!state.activeWork.proxyCover || prep.info.proxyCover !== state.activeWork.proxyCover)
    ) {
      state.activeWork.cover = prep.info.cover;
      state.activeWork.proxyCover = prep.info.proxyCover;
      const imgEl = $('stageBookCover');
      imgEl.src = prep.info.proxyCover;
      imgEl.classList.remove('hidden');
      $('stageCoverFallback').classList.add('hidden');
    }
    if (prep.info?.proxyBackdrop) {
      state.activeWork.backdrop = prep.info.backdrop;
      state.activeWork.proxyBackdrop = prep.info.proxyBackdrop;
    }
    renderWorkHeaderPrep(prep);
    renderReflectionOutputs();

    if (needsOpening) {
      await triggerCompanionTurn();
    }
  } catch (err) {
    removeStatusPill();
    showToast(err.message);
  }
}

function renderWorkHeaderPrep(prep) {
  morphUiForActiveMedia();
  updateActiveHeaderSubtitle();

  const popCount = (prep.popularHighlights || []).length;
  const myCount = (prep.myHighlights || []).length + (prep.myThoughts || []).length;
  const obsCount = (prep.obsidianMemories || []).length;

  if (popCount > 0 || myCount > 0 || obsCount > 0) {
    $('toggleHighlightsBtn').classList.remove('hidden');
    const chips = [];
    if (popCount > 0) chips.push(`高共鸣切片 (${popCount})`);
    if (myCount > 0) chips.push(`个人记录 (${myCount})`);
    if (obsCount > 0) chips.push(`第二大脑跨界 (${obsCount})`);
    $('highlightsChipLabel').textContent = chips.join(' · ');
    renderHighlightsList(prep);
  } else {
    $('toggleHighlightsBtn').classList.add('hidden');
  }
}

function renderHighlightsList(prep) {
  const items = [];
  for (const mem of prep.obsidianMemories || []) {
    const snippet =
      mem.reviewSnippet ||
      (mem.thoughts?.length ? `曾批注：“${mem.thoughts[0]}”` : '') ||
      (mem.highlights?.length ? `曾划线：“${mem.highlights[0]}”` : '');
    if (!snippet) continue;
    items.push({
      isObsidian: true,
      meta: `Obsidian 第二大脑 · [${mem.mediaHint}]《${mem.title}》`,
      quote: snippet,
      hook: `联想到我之前在《${mem.title}》留下的笔记：“${snippet.slice(0, 48)}…”，和这部作品对照起来，我觉得`,
    });
  }
  for (const t of prep.myThoughts || []) {
    items.push({
      meta: `我的记录${t.chapter ? ` · ${t.chapter}` : ''}`,
      quote: t.abstract ? `${t.abstract} — ${t.content}` : t.content,
      hook: `重看我当时的记录：“${t.content}”，现在回想起来`,
    });
  }
  for (const m of prep.myHighlights || []) {
    items.push({
      meta: `我的划线${m.chapter ? ` · ${m.chapter}` : ''}`,
      quote: m.text,
      hook: `我当时专门划了这句：“${m.text.slice(0, 54)}”，最触动我的是`,
    });
  }
  for (const h of prep.popularHighlights || []) {
    items.push({
      meta: h.chapter || '社区高共鸣',
      quote: h.text,
      hook: `关于“${h.text.slice(0, 52)}…”，我的真实体感其实是`,
    });
  }

  const list = $('popularHighlightsList');
  list.innerHTML = items
    .map(
      (it, idx) => `
      <button type="button" class="hl-item ${it.isObsidian ? 'obsidian-mem' : ''}" data-idx="${idx}">
        <p class="hl-quote">${escapeHtml(it.quote)}</p>
        <span class="hl-meta">${escapeHtml(it.meta)} · 点击作为话头</span>
      </button>`
    )
    .join('');

  list.querySelectorAll('.hl-item').forEach((btn) => {
    btn.addEventListener('click', () => {
      const it = items[Number(btn.dataset.idx)];
      if (!it) return;
      $('highlightsDrawer').classList.add('hidden');
      $('chatInput').value = it.hook;
      $('chatInput').focus();
    });
  });
}

// ============================================================================
// STREAMING CHAT WITH STOP & EDIT-RETRY
// ============================================================================
function appendStatusPill(text) {
  removeStatusPill();
  const stream = $('chatStream');
  const el = document.createElement('div');
  el.id = 'liveStatusPill';
  el.className = 'status-pill';
  el.innerHTML = `<span class="pulse-dot"></span><span>${escapeHtml(text)}</span>`;
  stream.appendChild(el);
  stream.scrollTop = stream.scrollHeight;
}

function removeStatusPill() {
  $('liveStatusPill')?.remove();
}

const BOOK_SPARK_SVG = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
  <path d="M3.5 5.8C5.6 5.1 7.8 5.5 10 6.8V15.6C7.8 14.4 5.6 14.1 3.5 14.7V5.8Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>
  <path d="M16.5 9.2V14.7C14.4 14.1 12.2 14.4 10 15.6V6.8C11.1 6.1 12.2 5.7 13.3 5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M15.8 3.2L16.4 4.9L18.1 5.5L16.4 6.1L15.8 7.8L15.2 6.1L13.5 5.5L15.2 4.9L15.8 3.2Z" fill="currentColor"/>
</svg>`;

const USER_READER_SVG = `<svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
  <circle cx="10" cy="6.8" r="3.1" stroke="currentColor" stroke-width="1.55" />
  <path d="M4.4 16.3C5 13.5 7.2 11.8 10 11.8C12.8 11.8 15 13.5 15.6 16.3" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" />
</svg>`;

function renderChatStream() {
  const stream = $('chatStream');
  const session = getActiveSession();
  if (!session || session.messages.length === 0) {
    stream.innerHTML = '';
    $('quickAnchorsBar').classList.add('hidden');
    return;
  }

  const readerLabel = normalizeAuthorSig(state.config.authorName);
  stream.innerHTML = session.messages
    .map((m, idx) => {
      if (m.role === 'user') {
        return `
          <div class="msg-row user">
            <div class="msg-avatar user-avatar" title="${escapeHtml(readerLabel)}">${USER_READER_SVG}</div>
            <div class="msg-bubble">${escapeHtml(m.content)}</div>
            <button type="button" class="msg-edit-btn" data-edit-msg-idx="${idx}">修改重聊</button>
          </div>`;
      }
      return `
        <div class="msg-row peer">
          <div class="msg-avatar" aria-hidden="true">${BOOK_SPARK_SVG}</div>
          <div class="msg-bubble">${escapeHtml(m.content)}</div>
        </div>`;
    })
    .join('');

  stream.querySelectorAll('.msg-edit-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (state.isChatBusy) state.activeStreamAbort?.abort();
      const idx = Number(btn.dataset.editMsgIdx);
      const targetMsg = session.messages[idx];
      if (!targetMsg) return;
      $('chatInput').value = targetMsg.content;
      session.messages = session.messages.slice(0, idx);
      session.quickAnchors = [];
      persistSessions();
      renderChatStream();
      $('chatInput').focus();
      showToast('已撤回至该轮发言，修改后回车即可重聊');
    });
  });

  stream.scrollTop = stream.scrollHeight;
  renderQuickAnchors(session.quickAnchors || []);
  updateControlsAvailability();
}

function renderQuickAnchors(anchors) {
  const bar = $('quickAnchorsBar');
  const list = $('quickAnchorsList');
  if (!anchors || anchors.length === 0 || state.isChatBusy) {
    bar.classList.add('hidden');
    return;
  }
  bar.classList.remove('hidden');
  list.innerHTML = anchors
    .map((a, idx) => `<button type="button" class="anchor-chip" data-idx="${idx}">${escapeHtml(a)}</button>`)
    .join('');
  list.querySelectorAll('.anchor-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      $('chatInput').value = anchors[Number(btn.dataset.idx)];
      $('chatInput').focus();
    });
  });
}

function updateControlsAvailability() {
  const hasWork = Boolean(state.activeWork);
  const anyStreaming = state.isChatBusy || state.isSynthesizing || state.isGeneratingNotes;
  const session = getActiveSession();

  const sendBtn = $('sendChatBtn');
  if (anyStreaming) {
    sendBtn.disabled = false;
    sendBtn.className = 'btn btn-ghost';
    sendBtn.innerHTML = '<span>停止</span>';
  } else {
    sendBtn.disabled = !hasWork;
    sendBtn.className = 'btn btn-primary';
    sendBtn.innerHTML = '<span>发送</span>';
  }

  $('synthesizeBtn').disabled = !hasWork || anyStreaming;
  $('generateNotesBtn').disabled = !hasWork || anyStreaming;
  $('synthesizeBtn').classList.toggle(
    'highlight-ready',
    Boolean(session?.readyToSynthesize && !session?.reflection)
  );
}

async function fetchSse(url, payload, handlers = {}, signal = undefined) {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify(payload),
    signal,
  });
  if (!resp.ok || !resp.body) {
    const errData = await resp.json().catch(() => ({}));
    throw new Error(errData.error || `流式连接失败 (${resp.status})`);
  }
  const reader = resp.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  const processBlock = (block) => {
    if (!block.trim()) return;
    let eventName = 'message';
    const dataLines = [];
    for (const rawLine of block.split('\n')) {
      if (rawLine.startsWith('event:')) eventName = rawLine.slice(6).trim();
      else if (rawLine.startsWith('data:')) dataLines.push(rawLine.slice(5).trim());
    }
    if (!dataLines.length) return;
    let parsed = null;
    try {
      parsed = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }
    if (eventName === 'error') throw new Error(parsed?.error || '流式生成中断');
    handlers[eventName]?.(parsed);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) processBlock(part);
  }
  if (buffer.trim()) processBlock(buffer);
}

function getOtherFinishedWorks() {
  if (!state.activeWork) return [];
  return state.shelfItems
    .filter((w) => w.itemId !== state.activeWork.itemId)
    .slice(0, 24)
    .map((w) => ({
      mediaType: w.mediaType,
      title: w.title,
      creator: w.creator,
      category: w.category,
    }));
}

async function triggerCompanionTurn() {
  const session = getActiveSession();
  if (!state.activeWork || !session) return;
  state.isChatBusy = true;
  updateControlsAvailability();
  $('quickAnchorsBar').classList.add('hidden');
  appendStatusPill(
    session.messages.length === 0 ? '正在梳理第一个探讨切口…' : '正在顺着你的体感往深处推演…'
  );

  let liveBubble = null;
  let streamedReply = '';
  let completedPayload = null;
  const ac = new AbortController();
  state.activeStreamAbort = ac;

  try {
    const streamContainer = $('chatStream');
    await fetchSse(
      '/api/chat-stream',
      {
        prep: state.activePrep || { info: state.activeWork },
        chatFocus: state.chatFocus,
        genre: getActiveGenre(),
        messages: session.messages,
        otherWorks: getOtherFinishedWorks(),
      },
      {
        delta: ({ text }) => {
          if (!text) return;
          if (!liveBubble) {
            removeStatusPill();
            const row = document.createElement('div');
            row.className = 'msg-row peer';
            row.innerHTML = `<div class="msg-avatar" aria-hidden="true">${BOOK_SPARK_SVG}</div><div class="msg-bubble is-streaming"></div>`;
            streamContainer.appendChild(row);
            liveBubble = row.querySelector('.msg-bubble');
          }
          streamedReply += text;
          liveBubble.textContent = streamedReply;
          streamContainer.scrollTop = streamContainer.scrollHeight;
        },
        done: (data) => {
          completedPayload = data;
        },
      },
      ac.signal
    );

    removeStatusPill();
    const finalReply = (completedPayload?.reply || streamedReply).trim();
    if (finalReply) session.messages.push({ role: 'assistant', content: finalReply });
    session.quickAnchors = completedPayload?.quickAnchors || [];
    if (completedPayload?.readyToSynthesize) session.readyToSynthesize = true;
    persistSessions();
    renderChatStream();
  } catch (err) {
    removeStatusPill();
    if (liveBubble) liveBubble.classList.remove('is-streaming');
    if (err.name === 'AbortError') {
      if (streamedReply.trim()) {
        session.messages.push({ role: 'assistant', content: `${streamedReply.trim()}（已停止）` });
        persistSessions();
        renderChatStream();
      }
      showToast('已停止生成');
    } else {
      showToast(err.message);
    }
  } finally {
    state.activeStreamAbort = null;
    state.isChatBusy = false;
    updateControlsAvailability();
  }
}

async function handleSendUserMessage() {
  if (state.isChatBusy || state.isSynthesizing || state.isGeneratingNotes) {
    state.activeStreamAbort?.abort();
    return;
  }
  const input = $('chatInput');
  const text = input.value.trim();
  if (!text || !state.activeWork) return;
  const session = getActiveSession();
  session.messages.push({ role: 'user', content: text });
  session.quickAnchors = [];
  input.value = '';
  persistSessions();
  renderChatStream();
  await triggerCompanionTurn();
}

async function handleSynthesize() {
  const session = getActiveSession();
  if (!state.activeWork || !session || state.isSynthesizing) return;
  const lex = getActiveLexicon();

  state.isSynthesizing = true;
  $('synthesizeBtnText').textContent = '流式成文中…';
  updateControlsAvailability();

  const customAuthor = normalizeAuthorSig(
    session.reflection?.customAuthor || state.config.authorName
  );
  session.reflection = {
    essayTitle: `正在提炼《${state.activeWork.title}》第一人称评论…`,
    essayMarkdown: '正在站在你的视角组织篇章…',
    momentsTitle: '',
    momentsCopy: '',
    momentsQuote: state.activePrep?.popularHighlights?.[0]?.text || '',
    recommendBadge: state.activeWork.mediaType === 'game' ? '必玩神作' : '强烈推荐',
    targetReaders: '',
    customAuthor,
  };

  switchView('essay');
  const proseEl = $('essayRenderedView');
  const scrollEl = proseEl.closest('.essay-article');
  proseEl.classList.add('is-streaming');
  renderReflectionOutputs();

  const ac = new AbortController();
  state.activeStreamAbort = ac;

  try {
    let finalData = null;
    await fetchSse(
      '/api/generate-reflection-stream',
      {
        prep: state.activePrep || { info: state.activeWork },
        genre: getActiveGenre(),
        messages: session.messages,
        otherWorks: getOtherFinishedWorks(),
      },
      {
        snapshot: ({ reflection, activeSection }) => {
          if (!reflection) return;
          session.reflection = { ...session.reflection, ...reflection, customAuthor };
          renderReflectionOutputs();
          if (
            scrollEl &&
            state.activeView === 'essay' &&
            (activeSection === 'essayMarkdown' || activeSection === 'essayTitle')
          ) {
            scrollEl.scrollTop = scrollEl.scrollHeight;
          }
        },
        done: (data) => {
          finalData = data;
        },
      },
      ac.signal
    );

    if (finalData) session.reflection = { ...finalData, customAuthor };
    persistSessions();
    renderShelfList();
    renderReflectionOutputs();
    showToast(`${lex.tabEssay}与分享海报均已生成完毕`);
  } catch (err) {
    if (err.name === 'AbortError') {
      persistSessions();
      showToast('已停止生成，保留当前段落');
    } else {
      showToast(err.message);
    }
  } finally {
    state.activeStreamAbort = null;
    proseEl.classList.remove('is-streaming');
    state.isSynthesizing = false;
    $('synthesizeBtnText').textContent = lex.btnSynth;
    updateControlsAvailability();
  }
}

async function handleGenerateNotes() {
  const session = getActiveSession();
  if (!state.activeWork || !session || state.isGeneratingNotes) return;
  const lex = getActiveLexicon();

  state.isGeneratingNotes = true;
  $('generateNotesBtnText').textContent = '梳理中…';
  updateControlsAvailability();

  session.bookNotes = {
    notesTitle: `正在梳理《${state.activeWork.title}》${lex.tabNotes}…`,
    coreQuestion: '',
    oneLiner: '',
    notesMarkdown: '正在提炼核心脉络骨架、关键角色/机制与高光记忆锚点…',
    mindmapMarkdown: '',
  };

  switchView('notes');
  const proseEl = $('notesRenderedView');
  const scrollEl = proseEl.closest('.essay-article');
  proseEl.classList.add('is-streaming');
  renderReflectionOutputs();

  const ac = new AbortController();
  state.activeStreamAbort = ac;

  try {
    let finalNotes = null;
    await fetchSse(
      '/api/generate-notes-stream',
      {
        prep: state.activePrep || { info: state.activeWork },
        genre: getActiveGenre(),
        messages: session.messages,
        otherWorks: getOtherFinishedWorks(),
      },
      {
        snapshot: ({ notes, activeSection }) => {
          if (!notes) return;
          session.bookNotes = { ...session.bookNotes, ...notes };
          renderReflectionOutputs();
          if (
            scrollEl &&
            state.activeView === 'notes' &&
            state.notesMode === 'text' &&
            activeSection === 'notesMarkdown'
          ) {
            scrollEl.scrollTop = scrollEl.scrollHeight;
          }
        },
        done: (data) => {
          finalNotes = data;
        },
      },
      ac.signal
    );

    if (finalNotes) session.bookNotes = finalNotes;
    persistSessions();
    renderShelfList();
    renderReflectionOutputs();
    showToast(`${lex.tabNotes}、思维导图与 3 张灵魂闪卡已全部生成`);
  } catch (err) {
    if (err.name === 'AbortError') {
      persistSessions();
      showToast('已停止梳理');
    } else {
      showToast(err.message);
    }
  } finally {
    state.activeStreamAbort = null;
    proseEl.classList.remove('is-streaming');
    state.isGeneratingNotes = false;
    $('generateNotesBtnText').textContent = lex.btnNotes;
    updateControlsAvailability();
  }
}

// ============================================================================
// MEDIA-ADAPTIVE SHARE POSTERS (Ticket Stub / Game Plaque / Book Card + 3:4 Set)
// ============================================================================
function normalizeAuthorSig(name) {
  if (!name || name === '微信读书书友') return '第九艺术札记';
  return name;
}

function getShareCardViewModel() {
  const work = state.activeWork;
  const eff = getEffectiveWorkMeta();
  const session = getActiveSession();
  const ref = session?.reflection;
  const lex = getActiveLexicon();
  const mType = work?.mediaType || 'book';

  const rawTitle = (work?.title || '选择作品').replace(/^[《]|[》]$/g, '');
  const shortSlipTitle = rawTitle.split(/[：:—-]/)[0].trim() || rawTitle;
  const coverUrl = eff.proxyCover || work?.proxyCover || '';
  const backdropUrl = eff.proxyBackdrop || work?.proxyBackdrop || coverUrl;
  const creator = eff.creator || work?.creator || '第九艺术';
  const dateLabel =
    state.activePrep?.progress?.finishDate ||
    work?.finishedDate ||
    new Date().toISOString().slice(0, 10);
  const authorSig = normalizeAuthorSig(ref?.customAuthor || state.config.authorName);
  const badge = ref?.recommendBadge || (mType === 'game' ? '必玩神作' : '强烈推荐');

  const headline = ref
    ? ref.momentsTitle || ref.essayTitle || `评《${rawTitle}》`
    : work
      ? `《${rawTitle}》的一点私人回响`
      : '把银幕、书页与手柄留下的震动，凝成独家记忆';

  const copyRaw = ref?.momentsCopy
    ? String(ref.momentsCopy)
    : work
      ? `在「${lex.tabChat}」中聊两三句最直观的感受，点击「${lex.btnSynth}」即可生成第一人称短评（也可直接在卡片上点击改字）。`
      : '从展柜选择一部最近读完、看完或通关的作品即可生成分享海报。';

  const copyHtml = copyRaw
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p)}</p>`)
    .join('');

  const quote = (ref?.momentsQuote ?? state.activePrep?.popularHighlights?.[0]?.text ?? '').trim();
  const showQuote = $('toggleQuoteCheck').checked && Boolean(quote);
  const target = (ref?.targetReaders || '').trim();

  // Build media-specific ticket stub / completion plaque metadata
  let specLeft = '';
  let specRight = '';
  const platformName = String(eff.platform || '').trim();
  const playtimeHours = eff.playtimeHours ? String(eff.playtimeHours).trim() : '';
  const trophyProgress = String(eff.trophyProgress || '').trim();

  if (mType === 'screen') {
    specLeft = [
      'CINEMA TICKET',
      eff.year || '',
      eff.runtimeLabel || '院线 / 流媒体',
    ]
      .filter(Boolean)
      .join(' · ');
    specRight = eff.myRating || eff.ratingPercent || `${dateLabel} 观毕`;
  } else if (mType === 'game') {
    specLeft = [
      platformName || 'GAME CLEAR',
      playtimeHours ? `实玩 ${playtimeHours}h` : '已体验',
    ]
      .filter(Boolean)
      .join(' · ');
    const hasPlatMark = Boolean(eff.hasPlatinum) || /白金|100%/.test(trophyProgress);
    specRight = trophyProgress
      ? `${hasPlatMark && !trophyProgress.includes('白金') ? '白金 · ' : ''}成就 ${trophyProgress}`
      : `${dateLabel} 通关`;
  }

  return {
    itemId: work?.itemId || '0000',
    mediaType: mType,
    lex,
    rawTitle,
    shortSlipTitle,
    bookTitle: `《${rawTitle}》`,
    author: creator,
    coverUrl,
    backdropUrl,
    dateLabel,
    authorSig,
    badge,
    headline,
    copyRaw,
    copyHtml,
    quote,
    showQuote,
    target,
    platformName,
    playtimeHours,
    specLeft,
    specRight,
  };
}

function renderCoverBox(vm, extraClass = '') {
  const inner = vm.coverUrl
    ? `<img src="${escapeHtml(vm.coverUrl)}" alt="" crossorigin="anonymous" />`
    : `<div class="sc-cover-txt">${escapeHtml(vm.rawTitle.slice(0, 2))}</div>`;
  return `<div class="sc-book-3d ${extraClass}">${inner}</div>`;
}

function getPlatformChipClass(platformStr) {
  const p = String(platformStr || '').toLowerCase();
  if (p.includes('ps') || p.includes('playstation')) return 'plat-ps5';
  if (p.includes('switch') || p.includes('ns') || p.includes('nintendo')) return 'plat-switch';
  if (p.includes('steam') || p.includes('pc')) return 'plat-steam';
  if (p.includes('xbox')) return 'plat-xbox';
  return '';
}

function renderMediaSpecStrip(vm) {
  if (!vm.specLeft && !vm.specRight) return '';
  if (vm.mediaType === 'screen') {
    return `
      <div class="media-spec-strip is-screen">
        <span><strong>${escapeHtml(vm.specLeft)}</strong></span>
        <span>${escapeHtml(vm.specRight)}</span>
      </div>`;
  }
  if (vm.mediaType === 'game') {
    const plat = vm.platformName || 'GAME';
    const platCls = getPlatformChipClass(plat);
    const hrsTxt = vm.playtimeHours ? `实玩 ${vm.playtimeHours}h` : '通关印记';
    return `
      <div class="media-spec-strip is-game">
        <span><span class="plat-chip ${platCls}">${escapeHtml(plat)}</span><strong>${escapeHtml(hrsTxt)}</strong></span>
        <span>${escapeHtml(vm.specRight)}</span>
      </div>`;
  }
  return `
    <div class="media-spec-strip">
      <span><strong>${escapeHtml(vm.specLeft)}</strong></span>
      <span>${escapeHtml(vm.specRight)}</span>
    </div>`;
}

function renderStampEditorBar() {
  const bar = $('stampEditorBar');
  if (!bar) return;
  const work = state.activeWork;
  if (!work || (work.mediaType !== 'game' && work.mediaType !== 'screen')) {
    bar.classList.add('hidden');
    bar.innerHTML = '';
    bar.dataset.workId = '';
    return;
  }
  if (bar.dataset.workId === work.itemId && document.activeElement && bar.contains(document.activeElement)) {
    return;
  }
  bar.dataset.workId = work.itemId;

  const eff = getEffectiveWorkMeta();
  const applyOverride = (field, rawVal) => {
    const session = getActiveSession();
    if (!session) return;
    if (!session.workOverrides) session.workOverrides = {};
    session.workOverrides[field] = String(rawVal || '').trim();
    persistSessions();
    updateActiveHeaderSubtitle();
    renderShareCard();
  };

  bar.classList.remove('hidden');
  if (work.mediaType === 'game') {
    const curPlat = eff.platform || 'Switch';
    const options = ['PS5', 'Switch', 'Steam', 'PC', 'Xbox'];
    if (curPlat && !options.includes(curPlat)) options.unshift(curPlat);
    bar.innerHTML = `
      <span class="stamp-label">通关铭牌：</span>
      <select id="stampPlatformInput" class="stamp-mini-input" aria-label="游玩平台">
        ${options.map((p) => `<option value="${escapeHtml(p)}" ${p === curPlat ? 'selected' : ''}>${escapeHtml(p)}</option>`).join('')}
      </select>
      <span class="stamp-label">时长(h)</span>
      <input id="stampHoursInput" type="number" step="0.5" min="0" class="stamp-mini-input" style="width:76px;" placeholder="如 68" value="${escapeHtml(eff.playtimeHours || '')}" />
      <span class="stamp-label">成就/奖杯</span>
      <input id="stampTrophyInput" type="text" class="stamp-mini-input wide" placeholder="如 100% 白金 / 全收集" value="${escapeHtml(eff.trophyProgress || '')}" />
    `;
    $('stampPlatformInput').addEventListener('change', (e) => applyOverride('platform', e.target.value));
    $('stampHoursInput').addEventListener('input', (e) => applyOverride('playtimeHours', e.target.value));
    $('stampTrophyInput').addEventListener('input', (e) => applyOverride('trophyProgress', e.target.value));
  } else {
    bar.innerHTML = `
      <span class="stamp-label">电影票根：</span>
      <span class="stamp-label">评分</span>
      <input id="stampRatingInput" type="text" class="stamp-mini-input" placeholder="如 9.5/10" value="${escapeHtml(eff.myRating || '')}" />
      <span class="stamp-label">规格/时长</span>
      <input id="stampRuntimeInput" type="text" class="stamp-mini-input wide" placeholder="如 IMAX · 169 分钟" value="${escapeHtml(eff.runtimeLabel || '')}" />
    `;
    $('stampRatingInput').addEventListener('input', (e) => applyOverride('myRating', e.target.value));
    $('stampRuntimeInput').addEventListener('input', (e) => applyOverride('runtimeLabel', e.target.value));
  }
}

function renderShareCard() {
  const card = $('momentsShareCard');
  if (!card) return;
  const vm = getShareCardViewModel();
  if ([...$('editCardBadge').options].some((o) => o.value === vm.badge)) {
    $('editCardBadge').value = vm.badge;
  }

  const skin = ALL_CARD_SKINS.includes(state.cardSkin) ? state.cardSkin : 'weread';
  card.className = `share-card-root tpl-${skin}`;
  const chopChars = (vm.badge.length === 4 ? vm.badge : `私享${vm.badge}`).slice(0, 4).split('');
  const specStrip = renderMediaSpecStrip(vm);
  const stillBanner =
    (vm.mediaType === 'screen' || vm.mediaType === 'game') &&
    vm.backdropUrl &&
    vm.backdropUrl !== vm.coverUrl
      ? `<div class="widescreen-still-banner"><img src="${escapeHtml(vm.backdropUrl)}" alt="" crossorigin="anonymous" /></div>`
      : '';

  if (skin === 'spread') {
    card.innerHTML = `
      <div class="sp-plinth">
        ${renderCoverBox(vm, 'sp-cover')}
        <h3 class="sp-book-title">${escapeHtml(vm.shortSlipTitle)}</h3>
        <p class="sp-book-author">${escapeHtml(vm.author)} ${vm.lex.creatorPrefix}</p>
        <span class="sp-seal">${escapeHtml(vm.badge)}</span>
        <div class="sp-date">${escapeHtml(vm.dateLabel)} ${vm.lex.finishVerb}</div>
      </div>
      <div class="sp-page">
        <div>
          <h4 class="sp-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
          ${specStrip}
          <div class="sp-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
          ${vm.showQuote ? `<blockquote class="sp-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">“${escapeHtml(vm.quote)}”</blockquote>` : ''}
        </div>
        <footer class="sp-colophon">
          <span contenteditable="true" spellcheck="false" data-edit-field="targetReaders">${escapeHtml(vm.target || '第九艺术私享札记')}</span>
          <span contenteditable="true" spellcheck="false" data-edit-field="customAuthor">— ${escapeHtml(vm.authorSig)}</span>
        </footer>
      </div>`;
  } else if (skin === 'guji') {
    card.innerHTML = `
      <div class="gj-outer-frame">
        <div class="gj-inner-frame">
          <div class="gj-main">
            <div>
              <h4 class="gj-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
              <div class="gj-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
              ${vm.showQuote ? `<blockquote class="gj-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">${escapeHtml(vm.quote)}</blockquote>` : ''}
            </div>
            <footer class="gj-foot">
              <span contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${escapeHtml(vm.authorSig)} 谨识</span>
              <span>${escapeHtml(vm.dateLabel)}</span>
            </footer>
          </div>
          <aside class="gj-slip-col">
            <div class="gj-title-slip">${escapeHtml(vm.shortSlipTitle)}</div>
            <div class="gj-author-vert">${escapeHtml(vm.author)}</div>
            <div class="gj-red-chop">
              <span>${escapeHtml(chopChars[0] || '强')}</span>
              <span>${escapeHtml(chopChars[1] || '烈')}</span>
              <span>${escapeHtml(chopChars[2] || '推')}</span>
              <span>${escapeHtml(chopChars[3] || '荐')}</span>
            </div>
          </aside>
        </div>
      </div>`;
  } else if (skin === 'poster') {
    card.innerHTML = `
      <div class="po-hero">
        ${stillBanner}
        <div class="po-big-mark" aria-hidden="true">“</div>
        <h4 class="po-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
        ${vm.showQuote ? `<p class="po-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">${escapeHtml(vm.quote)}</p>` : ''}
      </div>
      <div class="po-bridge">
        ${renderCoverBox(vm, 'po-cover')}
        <div class="po-book-meta">
          <h3 class="po-book-title">${escapeHtml(vm.bookTitle)}</h3>
          <p class="po-book-author">${escapeHtml(vm.author)} · ${escapeHtml(vm.dateLabel)} ${vm.lex.finishVerb}</p>
        </div>
        <span class="po-seal">${escapeHtml(vm.badge)}</span>
      </div>
      <div class="po-body">
        ${specStrip}
        <div class="po-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
        <footer class="po-foot">
          <span contenteditable="true" spellcheck="false" data-edit-field="targetReaders">${escapeHtml(vm.target || '第九艺术 · 深读私享')}</span>
          <span contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${escapeHtml(vm.authorSig)}</span>
        </footer>
      </div>`;
  } else if (skin === 'library') {
    const codePrefix = vm.mediaType === 'screen' ? 'CINE' : vm.mediaType === 'game' ? 'GAME' : 'BOOK';
    const roleLabel = vm.mediaType === 'screen' ? '导演' : vm.mediaType === 'game' ? '出品' : '著者';
    card.innerHTML = `
      <div class="lb-top-strip">
        <span class="lb-code">ARCHIVE NO. ${codePrefix}-${escapeHtml(String(vm.itemId).slice(-6).toUpperCase())}</span>
        <span class="lb-stamp">★ ${escapeHtml(vm.badge)}</span>
      </div>
      <table class="lb-table">
        <tr>
          <td class="lb-key">作品</td>
          <td class="lb-val">${escapeHtml(vm.bookTitle)}</td>
          <td class="lb-key">${roleLabel}</td>
          <td class="lb-val">${escapeHtml(vm.author)}</td>
        </tr>
        <tr>
          <td class="lb-key">${vm.lex.finishVerb}日</td>
          <td class="lb-val">${escapeHtml(vm.dateLabel)}</td>
          <td class="lb-key">记录</td>
          <td class="lb-val">${escapeHtml(vm.specRight || vm.lex.badgeText)}</td>
        </tr>
      </table>
      <div class="lb-mid">
        ${renderCoverBox(vm, 'lb-cover')}
        <div class="lb-notes">
          <h4 class="lb-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
          <div class="lb-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
        </div>
      </div>
      ${vm.showQuote ? `<blockquote class="lb-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">印记：“${escapeHtml(vm.quote)}”</blockquote>` : ''}
      <footer class="lb-foot">
        <span>CURATOR: <strong contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${escapeHtml(vm.authorSig)}</strong></span>
        <span>NINTH ART ARCHIVE</span>
      </footer>`;
  } else if (skin === 'cinema') {
    const auraImg = vm.backdropUrl || vm.coverUrl;
    const auraStyle = auraImg
      ? `style="background-image:url('${escapeHtml(auraImg)}')"`
      : 'style="background:radial-gradient(circle at 50% 20%, #2B4C7E, #11141C)"';
    card.innerHTML = `
      <div class="cn-aura" ${auraStyle}></div>
      <div class="cn-content">
        <div class="cn-hero">
          ${renderCoverBox(vm, 'cn-cover')}
          <h3 class="cn-book-title">${escapeHtml(vm.bookTitle)}</h3>
          <div class="cn-book-sub">
            <span>${escapeHtml(vm.author)}</span>
            <span class="cn-seal">${escapeHtml(vm.badge)}</span>
          </div>
        </div>
        <div class="cn-glass">
          <h4 class="cn-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
          ${specStrip}
          <div class="cn-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
          ${vm.showQuote ? `<blockquote class="cn-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">“${escapeHtml(vm.quote)}”</blockquote>` : ''}
        </div>
        <footer class="cn-foot">
          <span contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${escapeHtml(vm.authorSig)}</span>
          <span>${escapeHtml(vm.dateLabel)} · 第九艺术札记</span>
        </footer>
      </div>`;
  } else {
    card.innerHTML = `
      ${stillBanner}
      <div class="wr-head">
        ${renderCoverBox(vm, 'wr-cover')}
        <div style="min-width:0;flex:1;">
          <h3 class="wr-title">${escapeHtml(vm.bookTitle)}</h3>
          <p class="wr-author">${escapeHtml(vm.author)} ${vm.lex.creatorPrefix}</p>
          <div class="wr-badges">
            <span class="wr-tag">已${vm.lex.finishVerb}</span>
            <span class="wr-seal">${escapeHtml(vm.badge)}</span>
          </div>
        </div>
      </div>
      ${specStrip}
      <h4 class="wr-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
      <div class="wr-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
      ${vm.showQuote ? `<blockquote class="wr-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">“${escapeHtml(vm.quote)}”</blockquote>` : ''}
      ${vm.target ? `<div class="wr-target"><strong>推荐给 · </strong><span contenteditable="true" spellcheck="false" data-edit-field="targetReaders">${escapeHtml(vm.target)}</span></div>` : ''}
      <footer class="wr-foot">
        <span><strong contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${escapeHtml(vm.authorSig)}</strong> · ${escapeHtml(vm.dateLabel)} ${vm.lex.finishVerb}</span>
        <span>第九艺术 · ${vm.lex.badgeText}</span>
      </footer>`;
  }

  const carouselWrap = $('momentsCarouselWrap');
  if (carouselWrap) {
    const oneLiner = getActiveSession()?.bookNotes?.oneLiner || '';
    carouselWrap.innerHTML = renderCarouselSlidesHtml(vm, skin, oneLiner);
  }
}

function renderReflectionOutputs() {
  const work = state.activeWork;
  const session = getActiveSession();
  const ref = session?.reflection;
  const notes = session?.bookNotes;
  const lex = getActiveLexicon();

  renderShareCard();
  renderStampEditorBar();

  if (ref) {
    $('essayTitleView').textContent = ref.essayTitle || `评《${work?.title || ''}》`;
    $('essayRenderedView').innerHTML = renderMarkdownProse(ref.essayMarkdown);
    $('essayTitleInput').value = ref.essayTitle || '';
    $('essayMarkdownInput').value = ref.essayMarkdown || '';
  } else {
    $('essayTitleView').textContent = work ? `《${work.title}》${lex.tabEssay}` : '尚未生成深度评论';
    $('essayRenderedView').innerHTML = renderMarkdownProse('');
  }

  const notesEmptyHint = `点击「${lex.btnNotes}」，将同源产出一份两年后花两分钟扫一眼就能完整重放全貌的${lex.tabNotes}、短词思维导图与 3 张防遗忘自测闪卡。`;

  if (notes) {
    $('notesTitleView').textContent = notes.notesTitle || `《${work?.title || ''}》· ${lex.tabNotes}`;
    const hasQuick = Boolean(notes.coreQuestion || notes.oneLiner);
    $('notesQuickRecallBox').classList.toggle('hidden', !hasQuick);
    $('notesCoreQuestion').textContent = notes.coreQuestion || '—';
    $('notesOneLiner').textContent = notes.oneLiner || '—';
    $('notesRenderedView').innerHTML = renderMarkdownProse(notes.notesMarkdown, notesEmptyHint);

    $('notesTitleInput').value = notes.notesTitle || '';
    $('notesQuestionInput').value = notes.coreQuestion || '';
    $('notesOneLinerInput').value = notes.oneLiner || '';
    $('notesMarkdownInput').value = notes.notesMarkdown || '';
    $('notesMindmapInput').value = notes.mindmapMarkdown || '';
  } else {
    $('notesTitleView').textContent = work ? `《${work.title}》· ${lex.tabNotes}` : '尚未生成记忆档案';
    $('notesQuickRecallBox').classList.add('hidden');
    $('notesRenderedView').innerHTML = renderMarkdownProse('', notesEmptyHint);
    $('notesMindmapInput').value = '';
  }

  if (mindmapCtrl) {
    refreshMindmapStage(state.activeView === 'notes' && state.notesMode === 'mindmap');
  }
  if (state.notesMode === 'flashcards') {
    renderNotesFlashcardsStage();
  }
}

function bindDirectCardEditing() {
  const onEditableBlur = (e) => {
    const el = e.target.closest('[data-edit-field]');
    if (!el) return;
    const field = el.dataset.editField;
    const session = getActiveSession();
    if (!session) return;
    if (!session.reflection) session.reflection = {};
    let val = el.innerText.trim();
    if (field === 'momentsQuote') {
      val = val.replace(/^印记：/, '').replace(/^[“"]|[”"]$/g, '').trim();
    }
    if (field === 'customAuthor') {
      val = val
        .replace(/^—\s*/, '')
        .replace(/\s*谨识$/, '')
        .replace(/\s*·\s*\d{4}-\d{2}-\d{2}.*$/, '')
        .trim();
    }
    session.reflection[field] = val;
    persistSessions();
  };

  $('momentsShareCard')?.addEventListener('blur', onEditableBlur, true);
  $('momentsCarouselWrap')?.addEventListener('blur', onEditableBlur, true);

  $('editCardBadge').addEventListener('change', () => {
    const val = $('editCardBadge').value;
    const session = getActiveSession();
    if (session) {
      if (!session.reflection) session.reflection = {};
      session.reflection.recommendBadge = val;
      persistSessions();
    }
    renderShareCard();
  });

  $('toggleQuoteCheck').addEventListener('change', renderShareCard);
}

function getCurrentMomentsCopyText() {
  const copyNode = $('momentsShareCard')?.querySelector('[data-edit-field="momentsCopy"]');
  if (copyNode) return copyNode.innerText.trim();
  return getActiveSession()?.reflection?.momentsCopy || '';
}

async function handleDownloadMomentsPng() {
  const btn = $('downloadCardBtn');
  const prevHtml = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span>导出中…</span>';

  try {
    if (document.fonts?.ready) await document.fonts.ready;
    const workName = (state.activeWork?.title || '第九艺术海报').replace(/[\\/:*?"<>|]/g, '');

    if (state.momentsLayout === 'carousel') {
      const wrap = $('momentsCarouselWrap');
      if (document.activeElement && wrap.contains(document.activeElement)) {
        document.activeElement.blur();
      }
      const slides = Array.from(wrap.querySelectorAll('.xhs-slide'));
      for (let i = 0; i < slides.length; i++) {
        const slide = slides[i];
        const imgs = Array.from(slide.querySelectorAll('img'));
        await Promise.all(imgs.map((img) => img.decode().catch(() => {})));
        const bg = getComputedStyle(slide).backgroundColor;
        const dataUrl = await domToPng(slide, {
          scale: 3,
          backgroundColor: bg,
          style: { boxShadow: 'none', margin: '0' },
        });
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = `第九艺术套图-${workName}-0${i + 1}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        await new Promise((r) => setTimeout(r, 170));
      }
      showToast('已下载 4 张 3:4 超清滑动套图');
      return;
    }

    const card = $('momentsShareCard');
    if (document.activeElement && card.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    const imgs = Array.from(card.querySelectorAll('img'));
    await Promise.all(imgs.map((img) => img.decode().catch(() => {})));

    card.classList.add('is-exporting');
    const bg = getComputedStyle(card).backgroundColor;
    const dataUrl = await domToPng(card, {
      scale: 3,
      backgroundColor: bg,
      style: { boxShadow: 'none', margin: '0' },
    });
    card.classList.remove('is-exporting');

    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `第九艺术-${workName}-${state.cardSkin}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast('已下载 3 倍超清分享海报');
  } catch (err) {
    showToast(`导出失败：${err.message}`);
  } finally {
    $('momentsShareCard')?.classList.remove('is-exporting');
    btn.disabled = false;
    btn.innerHTML = prevHtml;
  }
}

// ============================================================================
// 30-SECOND FLASHBACK & CROSS-MEDIA THEME CURATION
// ============================================================================
function renderRandomShelfFlashback(forceShow = false) {
  const box = $('shelfFlashbackBox');
  if (!box) return;
  if (!forceShow && !box.classList.contains('hidden')) {
    box.classList.add('hidden');
    return;
  }

  const pool = [];
  for (const [id, sess] of Object.entries(state.sessions)) {
    if (!sess?.bookNotes) continue;
    const hit = state.shelfItems.find((w) => w.itemId === id);
    const title =
      hit?.title ||
      sess.workMeta?.title ||
      sess.bookMeta?.title ||
      (id.includes('3300220342') ? '康熙的红票：全球化中的清朝' : '');
    const cards = resolveBookFlashcards(title, sess.bookNotes);
    for (const c of cards) {
      pool.push({ key: `${id}:${c.q}`, title, q: c.q, a: c.a });
    }
  }

  box.classList.remove('hidden');
  if (pool.length === 0) {
    box.innerHTML = `<div class="muted" style="font-size:12.5px;">暂无已沉淀的作品闪卡。生成任意作品的记忆档案后，即可在此随机抽查唤醒记忆。</div>`;
    return;
  }

  const cands = pool.length > 1 ? pool.filter((x) => x.key !== state.lastFlashbackKey) : pool;
  const picked = cands[Math.floor(Math.random() * cands.length)];
  state.lastFlashbackKey = picked.key;

  box.innerHTML = `
    <div class="fb-bar">
      <span><strong>30 秒记忆闪回</strong> · 《${escapeHtml(picked.title || '已沉淀作品')}》</span>
      <div style="display:flex;gap:8px;">
        <button type="button" id="nextFlashbackBtn" class="link-btn">换一张</button>
        <button type="button" id="closeFlashbackBtn" class="link-btn muted">收起</button>
      </div>
    </div>
    <button type="button" id="shelfFlashcardCard" class="flashcard-item">
      <div class="fc-head">
        <span class="fc-badge">灵魂抽查</span>
        <span class="fc-toggle-hint">先默想 3 秒 · 点击翻开底牌</span>
      </div>
      <p class="fc-question">${escapeHtml(picked.q)}</p>
      <div class="fc-answer-wrap">
        <div class="fc-divider"></div>
        <p class="fc-answer">${escapeHtml(picked.a)}</p>
      </div>
    </button>
  `;

  $('nextFlashbackBtn')?.addEventListener('click', () => renderRandomShelfFlashback(true));
  $('closeFlashbackBtn')?.addEventListener('click', () => box.classList.add('hidden'));
  $('shelfFlashcardCard')?.addEventListener('click', (e) => {
    e.currentTarget.classList.toggle('revealed');
  });
}

function setThemeModalTab(tab) {
  const isPoster = tab === 'poster';
  document.querySelectorAll('[data-theme-tab]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.themeTab === tab);
  });
  $('themeEssayPane').classList.toggle('hidden', isPoster);
  $('themePosterPane').classList.toggle('hidden', !isPoster);
}

function renderActiveThemeCuration() {
  const cur = state.activeThemeCuration;
  if (!cur) return;
  $('themeTitleView').textContent = cur.themeTitle || '正在捕捉跨媒介共鸣暗线…';
  $('themeThreadBox').classList.toggle('hidden', !Boolean(cur.coreThread));
  $('themeThreadText').textContent = cur.coreThread || '';
  $('themeEssayView').innerHTML = renderMarkdownProse(
    cur.essayMarkdown,
    '正在横向比对所选书·影·游作品的内在互文与体验顺位…'
  );
  const sig = normalizeAuthorSig(state.config.authorName);
  $('themePosterCard').innerHTML = renderThemeCurationPosterHtml(
    {
      ...cur,
      books: (cur.books || []).map((b) => ({ ...b, author: b.creator || b.author })),
    },
    sig
  );
}

async function handleRunThemeCuration() {
  const selected = state.themeSelectedIds
    .map((id) => state.shelfItems.find((w) => w.itemId === id))
    .filter(Boolean);
  if (selected.length < 2 || state.isGeneratingTheme) return;

  const customAngle = ($('themeAngleInput').value || '').trim();
  const payloadItems = selected.map((w) => {
    const sess = state.sessions[w.itemId];
    return {
      itemId: w.itemId,
      mediaType: w.mediaType,
      title: w.title,
      creator: w.creator,
      cover: w.cover,
      proxyCover: w.proxyCover,
      category: w.category,
      genreLabel: w.genreLabel,
      summaryHint:
        sess?.bookNotes?.oneLiner ||
        sess?.reflection?.coreThesis ||
        sess?.reflection?.momentsCopy ||
        '',
    };
  });

  $('shelfModal').classList.add('hidden');
  $('themeCurationModal').classList.remove('hidden');
  setThemeModalTab('essay');

  state.isGeneratingTheme = true;
  state.activeThemeCuration = {
    themeTitle: customAngle || '正在串联跨媒介脉络…',
    coreThread: '',
    books: payloadItems,
    essayMarkdown: '',
  };
  const proseEl = $('themeEssayView');
  proseEl.classList.add('is-streaming');
  renderActiveThemeCuration();

  try {
    let finalCur = null;
    await fetchSse(
      '/api/theme-curation-stream',
      { books: payloadItems, customAngle },
      {
        snapshot: ({ curation }) => {
          if (!curation) return;
          state.activeThemeCuration = { ...state.activeThemeCuration, ...curation };
          renderActiveThemeCuration();
        },
        done: (data) => {
          finalCur = data;
        },
      }
    );
    if (finalCur) {
      state.activeThemeCuration = finalCur;
      state.themeCurations = [finalCur, ...state.themeCurations.filter((c) => c.id !== finalCur.id)];
    }
    renderActiveThemeCuration();
    showToast('跨媒介主题策展单已生成完毕');
  } catch (err) {
    showToast(err.message);
  } finally {
    proseEl.classList.remove('is-streaming');
    state.isGeneratingTheme = false;
    updateThemePickerBar();
  }
}

// ============================================================================
// EVENT BINDINGS & TABBED SETTINGS
// ============================================================================
function bindEvents() {
  document.querySelectorAll('.mode-tab').forEach((tab) => {
    tab.addEventListener('click', () => switchView(tab.dataset.view));
  });
  document.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => applyTheme(btn.dataset.setTheme));
  });
  document.querySelectorAll('[data-card-skin]').forEach((btn) => {
    btn.addEventListener('click', () => applyCardSkin(btn.dataset.cardSkin));
  });
  document.querySelectorAll('[data-moments-layout]').forEach((btn) => {
    btn.addEventListener('click', () => setMomentsLayout(btn.dataset.momentsLayout));
  });

  // Showcase modal & media filter pills
  const openShelf = () => {
    $('searchResultsBar').classList.add('hidden');
    renderShelfSourceStrip();
    $('shelfModal').classList.remove('hidden');
    $('shelfFilterInput').focus();
  };
  $('openShelfBtn').addEventListener('click', openShelf);
  $('bookBarPickerBtn').addEventListener('click', openShelf);
  $('closeShelfBtn').addEventListener('click', () => $('shelfModal').classList.add('hidden'));
  $('shelfModal').addEventListener('click', (e) => {
    if (e.target === $('shelfModal')) $('shelfModal').classList.add('hidden');
  });

  // Global keyboard shortcuts: Cmd/Ctrl+K toggles Showcase; Esc closes active modal
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if ($('shelfModal').classList.contains('hidden')) openShelf();
      else $('shelfModal').classList.add('hidden');
      return;
    }
    if (e.key === 'Escape') {
      if (!$('settingsBackdrop').classList.contains('hidden')) {
        closeSettings();
      } else if (!$('themeCurationModal').classList.contains('hidden')) {
        $('themeCurationModal').classList.add('hidden');
      } else if (!$('shelfModal').classList.contains('hidden')) {
        $('shelfModal').classList.add('hidden');
      }
    }
  });

  document.querySelectorAll('[data-media-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mediaFilter = btn.dataset.mediaFilter;
      renderShelfList();
    });
  });

  $('shelfFilterInput').addEventListener('input', renderShelfList);
  $('refreshShelfBtn').addEventListener('click', () => loadShelf(false));

  // Keyless Unified Multi-Media Search
  $('customBookForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const kw = $('shelfFilterInput').value.trim();
    if (!kw) return;
    const box = $('searchResultsBar');
    box.classList.remove('hidden');
    box.innerHTML = `<span class="muted">正在跨库检索「${escapeHtml(kw)}」（微信读书 / TMDB·iTunes·Bangumi 影视 / Steam·Switch·主机游戏）…</span>`;

    try {
      const data = await apiFetch('/api/search-media', {
        method: 'POST',
        body: JSON.stringify({ keyword: kw, mediaFilter: state.mediaFilter }),
      });
      const results = data.results || [];
      if (results.length === 0) {
        box.innerHTML = `<span class="muted">未找到相关作品</span>`;
        return;
      }
      box.innerHTML = results
        .map((r, idx) => {
          const lex = MEDIA_UI_LEXICON[r.mediaType] || MEDIA_UI_LEXICON.book;
          return `
            <button type="button" class="shelf-card" data-sidx="${idx}">
              <div class="shelf-card-cover">
                ${r.proxyCover ? `<img src="${escapeHtml(r.proxyCover)}" alt="" />` : `<div class="mini-cover-fallback">${escapeHtml(r.title.slice(0, 2))}</div>`}
              </div>
              <div class="shelf-card-body">
                <p class="shelf-card-title"><span class="media-pill-badge ${lex.badgeClass}" style="margin-right:5px;">${lex.badgeText}</span>${escapeHtml(r.title)}</p>
                <p class="shelf-card-sub">${escapeHtml(r.creator || '')} · ${escapeHtml(r.sourceLabel || '')} · 点击开启深聊</p>
              </div>
            </button>`;
        })
        .join('');

      box.querySelectorAll('.shelf-card').forEach((btn) => {
        btn.addEventListener('click', () => {
          const picked = results[Number(btn.dataset.sidx)];
          if (!picked) return;
          const entry = {
            ...picked,
            finishedDate: new Date().toISOString().slice(0, 10),
            sortTs: Date.now(),
          };
          if (!state.shelfItems.some((x) => x.itemId === entry.itemId)) {
            state.shelfItems.unshift(entry);
            state.shelfCounts.all++;
            state.shelfCounts[entry.mediaType] = (state.shelfCounts[entry.mediaType] || 0) + 1;
          }
          $('shelfFilterInput').value = '';
          $('shelfModal').classList.add('hidden');
          selectWork(entry);
        });
      });
    } catch (err) {
      box.innerHTML = `<span style="color:#DC2626;">${escapeHtml(err.message)}</span>`;
    }
  });

  // Flashback & Cross-Media Theme Curation
  $('openFlashbackBtn').addEventListener('click', () => renderRandomShelfFlashback(false));
  $('toggleThemeModeBtn').addEventListener('click', () => {
    state.isThemeSelectMode = !state.isThemeSelectMode;
    if (!state.isThemeSelectMode) state.themeSelectedIds = [];
    else if (state.activeWork && state.themeSelectedIds.length === 0) {
      state.themeSelectedIds = [state.activeWork.itemId];
    }
    updateThemePickerBar();
    renderShelfList();
  });
  $('startThemeCurationBtn').addEventListener('click', handleRunThemeCuration);
  $('openHistoryThemeBtn').addEventListener('click', () => {
    if (!state.themeCurations.length) return;
    state.activeThemeCuration = state.themeCurations[0];
    $('shelfModal').classList.add('hidden');
    $('themeCurationModal').classList.remove('hidden');
    setThemeModalTab('essay');
    renderActiveThemeCuration();
  });
  document.querySelectorAll('[data-theme-tab]').forEach((btn) => {
    btn.addEventListener('click', () => setThemeModalTab(btn.dataset.themeTab));
  });
  $('closeThemeModalBtn').addEventListener('click', () =>
    $('themeCurationModal').classList.add('hidden')
  );
  $('themeCurationModal').addEventListener('click', (e) => {
    if (e.target === $('themeCurationModal')) $('themeCurationModal').classList.add('hidden');
  });

  $('copyThemeCleanBtn').addEventListener('click', async () => {
    const cur = state.activeThemeCuration;
    if (!cur?.essayMarkdown) return;
    await navigator.clipboard.writeText(formatPlainBookReview(cur.themeTitle, cur.essayMarkdown));
    showToast('已复制纯净版跨界串讲长文');
  });

  $('downloadThemePosterBtn').addEventListener('click', async () => {
    if (!state.activeThemeCuration) return;
    setThemeModalTab('poster');
    const card = $('themePosterCard');
    const btn = $('downloadThemePosterBtn');
    btn.disabled = true;
    try {
      await new Promise((r) => requestAnimationFrame(r));
      if (document.fonts?.ready) await document.fonts.ready;
      const imgs = Array.from(card.querySelectorAll('img'));
      await Promise.all(imgs.map((img) => img.decode().catch(() => {})));
      const dataUrl = await domToPng(card, {
        scale: 3,
        backgroundColor: '#FFFFFF',
        style: { boxShadow: 'none', margin: '0' },
      });
      const safeName = (state.activeThemeCuration.themeTitle || '跨媒介主题单').replace(
        /[\\/:*?"<>|]/g,
        ''
      );
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `第九艺术策展-${safeName}.png`;
      a.click();
      showToast('已下载 3 倍超清跨界合集海报');
    } catch (err) {
      showToast(`海报导出失败：${err.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  $('archiveThemeObsidianBtn').addEventListener('click', async () => {
    const cur = state.activeThemeCuration;
    if (!cur?.essayMarkdown) return;
    const btn = $('archiveThemeObsidianBtn');
    btn.disabled = true;
    try {
      const res = await apiFetch('/api/archive-theme-obsidian', {
        method: 'POST',
        body: JSON.stringify(cur),
      });
      showObsidianArchiveToast({
        vaultLabel: res.vaultLabel,
        openPrimaryUri: res.openUri,
      });
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  // Chat focus & Genre selector
  document.querySelectorAll('[data-chat-focus]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (btn.dataset.chatFocus === state.chatFocus) return;
      setChatFocus(btn.dataset.chatFocus);
      const session = getActiveSession();
      const userTurns = session ? session.messages.filter((m) => m.role === 'user').length : 0;
      if (state.activeWork && !state.isChatBusy && session && userTurns === 0) {
        session.messages = [];
        session.quickAnchors = [];
        persistSessions();
        renderChatStream();
        await triggerCompanionTurn();
      }
    });
  });

  $('genreSelect').addEventListener('change', async () => {
    const chosen = $('genreSelect').value;
    const session = getActiveSession();
    if (session) {
      session.genreOverride = chosen;
      persistSessions();
      const userTurns = session.messages.filter((m) => m.role === 'user').length;
      if (state.activeWork && !state.isChatBusy && userTurns === 0) {
        session.messages = [];
        session.quickAnchors = [];
        persistSessions();
        renderChatStream();
        await triggerCompanionTurn();
        return;
      }
    }
    showToast('已切换体裁认知回路');
  });

  $('toggleHighlightsBtn').addEventListener('click', () =>
    $('highlightsDrawer').classList.toggle('hidden')
  );
  $('restartChatBtn').addEventListener('click', async () => {
    if (!state.activeWork || state.isChatBusy) return;
    const id = state.activeWork.itemId;
    const prev = state.sessions[id] || {};
    state.sessions[id] = {
      messages: [],
      quickAnchors: [],
      readyToSynthesize: false,
      genreOverride: prev.genreOverride || null,
      workOverrides: prev.workOverrides || null,
      reflection: prev.reflection || null,
      bookNotes: prev.bookNotes || null,
    };
    persistSessions();
    renderChatStream();
    await triggerCompanionTurn();
  });

  $('sendChatBtn').addEventListener('click', handleSendUserMessage);
  $('chatInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      handleSendUserMessage();
    }
  });
  $('synthesizeBtn').addEventListener('click', handleSynthesize);
  $('repolishBtn').addEventListener('click', handleSynthesize);
  $('generateNotesBtn').addEventListener('click', handleGenerateNotes);
  $('regenerateNotesBtn').addEventListener('click', handleGenerateNotes);

  // Notes, Mindmap & Obsidian 3-Directory Archiver
  document.querySelectorAll('[data-notes-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setNotesMode(btn.dataset.notesMode));
  });
  $('mindmapZoomInBtn').addEventListener('click', () => mindmapCtrl?.zoomIn());
  $('mindmapZoomOutBtn').addEventListener('click', () => mindmapCtrl?.zoomOut());
  $('mindmapFitBtn').addEventListener('click', () => mindmapCtrl?.fitToView());
  $('expandMindmapBtn').addEventListener('click', () => mindmapCtrl?.expandAll());

  $('exportMindmapPngBtn').addEventListener('click', async () => {
    const notes = getActiveSession()?.bookNotes;
    if (!notes?.notesMarkdown && !notes?.mindmapMarkdown) {
      showToast('请先生成记忆档案');
      return;
    }
    const dataUrl = await mindmapCtrl.exportPngDataUrl();
    const name = (state.activeWork?.title || '思维导图').replace(/[\\/:*?"<>|]/g, '');
    const a = document.createElement('a');
    a.href = dataUrl;
    a.download = `${name}-思维导图.png`;
    a.click();
    showToast('已下载 3 倍高清思维导图 PNG');
  });

  $('toggleNotesEditBtn').addEventListener('click', () => {
    state.isEditingNotes = !state.isEditingNotes;
    $('notesRawEditorWrap').classList.toggle('hidden', !state.isEditingNotes);
    $('notesTitleView').classList.toggle('hidden', state.isEditingNotes);
    $('notesQuickRecallBox').classList.toggle('hidden', state.isEditingNotes);
    $('notesRenderedView').classList.toggle('hidden', state.isEditingNotes);
    $('toggleNotesEditBtn').textContent = state.isEditingNotes ? '保存修改' : '编辑档案';

    if (!state.isEditingNotes) {
      const session = getActiveSession();
      if (session) {
        if (!session.bookNotes) session.bookNotes = {};
        session.bookNotes.notesTitle = $('notesTitleInput').value.trim();
        session.bookNotes.coreQuestion = $('notesQuestionInput').value.trim();
        session.bookNotes.oneLiner = $('notesOneLinerInput').value.trim();
        session.bookNotes.notesMarkdown = $('notesMarkdownInput').value;
        session.bookNotes.mindmapMarkdown = $('notesMindmapInput').value;
        persistSessions();
        renderReflectionOutputs();
      }
    }
  });

  $('copyNotesBtn').addEventListener('click', async () => {
    const notes = getActiveSession()?.bookNotes;
    if (!notes?.notesMarkdown) {
      showToast('请先生成记忆档案');
      return;
    }
    await navigator.clipboard.writeText(
      `# ${notes.notesTitle || ''}\n\n- 核心母题：${notes.coreQuestion || ''}\n- 三十秒底牌：${notes.oneLiner || ''}\n\n${notes.notesMarkdown}`
    );
    showToast('已复制档案 Markdown');
  });

  const buildWorkContext = () => {
    const session = getActiveSession();
    const notes = session?.bookNotes || null;
    const reflection = session?.reflection || null;
    const lex = getActiveLexicon();
    const workMeta = {
      ...getEffectiveWorkMeta(),
      finishedDate:
        state.activePrep?.progress?.finishDate ||
        state.activeWork?.finishedDate ||
        new Date().toISOString().slice(0, 10),
    };
    const vaultLinkMap = state.activePrep?.vaultLinkMap || {};
    const shelfTitles = Array.from(
      new Set([
        ...state.shelfItems.map((w) => w.title),
        ...(state.activePrep?.vaultTitles || []),
      ])
    );
    const tree = getActiveMindmapTree();
    const workName = String(workMeta.title || '未命名')
      .replace(/^[《]|[》]$/g, '')
      .replace(/[\\/:*?"<>|]/g, '')
      .trim();
    return { session, notes, reflection, lex, workMeta, vaultLinkMap, shelfTitles, tree, workName };
  };

  $('exportCanvasBtn').addEventListener('click', () => {
    const ctx = buildWorkContext();
    if (!ctx.notes?.notesMarkdown && !ctx.notes?.mindmapMarkdown) {
      showToast('请先生成记忆档案');
      return;
    }
    const canvasJson = buildObsidianJsonCanvas(
      ctx.tree,
      ctx.workMeta,
      ctx.notes,
      ctx.shelfTitles
    );
    const blob = new Blob([canvasJson], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ctx.workName}-思维导图.canvas`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已下载 Obsidian 原生 .canvas 白板');
  });

  $('exportObsidianMdBtn').addEventListener('click', () => {
    const ctx = buildWorkContext();
    if (!ctx.notes?.notesMarkdown) {
      showToast('请先生成记忆档案');
      return;
    }
    const md = buildObsidianMarkdown({
      bookMeta: ctx.workMeta,
      notesObj: ctx.notes,
      reflectionObj: ctx.reflection,
      prepHighlights: state.activePrep,
      tree: ctx.tree,
      shelfTitles: ctx.shelfTitles,
      vaultLinkMap: ctx.vaultLinkMap,
      includeCanvasEmbed: false,
    });
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ctx.workName}-${ctx.lex.noteFileSuffix}.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(`已下载 ${ctx.lex.noteFileSuffix} .md`);
  });

  const handleArchiveToObsidian = async () => {
    if (!state.activeWork) {
      showToast('请先选择一部作品');
      return;
    }
    const ctx = buildWorkContext();
    const hasNotes = Boolean(ctx.notes?.notesMarkdown || ctx.notes?.mindmapMarkdown);
    const hasEssay = Boolean(ctx.reflection?.essayMarkdown);
    if (!hasNotes && !hasEssay) {
      showToast(`请先生成「${ctx.lex.tabNotes}」或「${ctx.lex.tabEssay}」后再归档`);
      return;
    }
    if (state.config.obsidianStatus && !state.config.obsidianStatus.ready) {
      openSettings('general');
      $('obsidianVaultInput')?.focus();
      showToast('请先填写你的本地 Obsidian Vault 根目录');
      return;
    }

    const btns = [$('globalArchiveObsidianBtn'), $('saveToVaultBtn'), $('archiveFromEssayBtn')].filter(Boolean);
    btns.forEach((b) => { b.disabled = true; });
    if ($('globalArchiveBtnText')) $('globalArchiveBtnText').textContent = '归档中…';

    try {
      const noteBase = `${ctx.workName}-${ctx.lex.noteFileSuffix}`;
      const canvasBase = `${ctx.workName}-思维导图.canvas`;
      const essayBase = `${ctx.workName}-${ctx.lex.essayFileSuffix}`;

      const canvasJson = hasNotes
        ? buildObsidianJsonCanvas(ctx.tree, ctx.workMeta, ctx.notes || {}, ctx.shelfTitles, {
            linkNoteName: noteBase,
            linkEssayName: hasEssay ? essayBase : '',
          })
        : '';

      const markdownContent = hasNotes
        ? buildObsidianMarkdown({
            bookMeta: ctx.workMeta,
            notesObj: ctx.notes || {},
            reflectionObj: ctx.reflection,
            prepHighlights: state.activePrep,
            tree: ctx.tree,
            shelfTitles: ctx.shelfTitles,
            vaultLinkMap: ctx.vaultLinkMap,
            includeCanvasEmbed: true,
            separateEssayLink: hasEssay ? essayBase : '',
            mocLink: ctx.lex.mocFile,
          })
        : '';

      const essayMarkdownContent = hasEssay
        ? buildObsidianEssayMarkdown({
            bookMeta: ctx.workMeta,
            reflectionObj: {
              ...ctx.reflection,
              momentsCopy: getCurrentMomentsCopyText() || ctx.reflection.momentsCopy,
            },
            shelfTitles: ctx.shelfTitles,
            vaultLinkMap: ctx.vaultLinkMap,
            noteLink: hasNotes ? noteBase : '',
            canvasLink: hasNotes ? canvasBase : '',
            mocLink: ctx.lex.mocFile,
          })
        : '';

      const res = await apiFetch('/api/archive-obsidian', {
        method: 'POST',
        body: JSON.stringify({
          itemId: ctx.workMeta.itemId || '',
          mediaType: ctx.workMeta.mediaType || 'book',
          workTitle: ctx.workName,
          creator: ctx.workMeta.creator || '',
          genreLabel: ctx.workMeta.genreLabel || '',
          finishedDate: ctx.workMeta.finishedDate || '',
          summaryLine: ctx.notes?.oneLiner || ctx.reflection?.momentsTitle || '',
          canvasJson,
          markdownContent,
          essayMarkdownContent,
        }),
      });
      showObsidianArchiveToast(res);
    } catch (err) {
      showToast(err.message);
    } finally {
      btns.forEach((b) => { b.disabled = false; });
      if ($('globalArchiveBtnText')) $('globalArchiveBtnText').textContent = '归档 Obsidian';
    }
  };

  $('globalArchiveObsidianBtn').addEventListener('click', handleArchiveToObsidian);
  $('saveToVaultBtn').addEventListener('click', handleArchiveToObsidian);
  $('archiveFromEssayBtn').addEventListener('click', handleArchiveToObsidian);

  // Essay Edit & Copy
  $('toggleEssayEditBtn').addEventListener('click', () => {
    state.isEditingEssay = !state.isEditingEssay;
    $('essayRawEditorWrap').classList.toggle('hidden', !state.isEditingEssay);
    $('essayTitleView').classList.toggle('hidden', state.isEditingEssay);
    $('essayRenderedView').classList.toggle('hidden', state.isEditingEssay);
    $('toggleEssayEditBtn').textContent = state.isEditingEssay ? '保存修改' : '编辑正文';

    if (!state.isEditingEssay) {
      const session = getActiveSession();
      if (session) {
        if (!session.reflection) session.reflection = {};
        session.reflection.essayTitle = $('essayTitleInput').value.trim();
        session.reflection.essayMarkdown = $('essayMarkdownInput').value;
        persistSessions();
        renderReflectionOutputs();
      }
    }
  });

  $('downloadCardBtn').addEventListener('click', handleDownloadMomentsPng);
  $('copyMomentsTextBtn').addEventListener('click', async () => {
    const txt = getCurrentMomentsCopyText();
    if (!txt) return;
    await navigator.clipboard.writeText(txt);
    showToast('已复制海报短评文案');
  });

  $('copyCleanReviewBtn').addEventListener('click', async () => {
    const ref = getActiveSession()?.reflection;
    if (!ref?.essayMarkdown) {
      showToast('请先生成深度长评');
      return;
    }
    const plain = formatPlainBookReview(ref.essayTitle, ref.essayMarkdown);
    await navigator.clipboard.writeText(plain);
    const dest =
      state.activeWork?.mediaType === 'game'
        ? 'Steam 评测框 / 小黑盒 / 豆瓣'
        : state.activeWork?.mediaType === 'screen'
          ? '豆瓣 / Letterboxd / Trakt'
          : '微信读书 / 豆瓣书评';
    showToast(`已复制纯净版（可直接粘贴至 ${dest}）`);
  });

  $('copyEssayBtn').addEventListener('click', async () => {
    const ref = getActiveSession()?.reflection;
    if (!ref?.essayMarkdown) return;
    await navigator.clipboard.writeText(`# ${ref.essayTitle || ''}\n\n${ref.essayMarkdown}`);
    showToast('已复制 Markdown 全文');
  });

  $('exportMdBtn').addEventListener('click', () => {
    const ref = getActiveSession()?.reflection;
    if (!ref?.essayMarkdown) return;
    const lex = getActiveLexicon();
    const name = (state.activeWork?.title || '评论').replace(/[\\/:*?"<>|]/g, '');
    const md = `# ${ref.essayTitle || name}\n\n${ref.essayMarkdown}\n\n---\n\n### 短评文案\n\n${getCurrentMomentsCopyText()}\n`;
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${name}-${lex.essayFileSuffix}.md`;
    a.click();
    URL.revokeObjectURL(url);
  });

  // Tabbed Settings Modal + Trakt 8-char Device Code Flow
  document.querySelectorAll('[data-settings-tab]').forEach((btn) => {
    btn.addEventListener('click', () => switchSettingsTab(btn.dataset.settingsTab));
  });

  $('openSettingsBtn').addEventListener('click', () => openSettings('screen'));
  $('closeSettingsBtn').addEventListener('click', closeSettings);
  $('cancelSettingsBtn').addEventListener('click', closeSettings);
  $('settingsBackdrop').addEventListener('click', (e) => {
    if (e.target === $('settingsBackdrop')) closeSettings();
  });

  $('toggleKeyVisBtn').addEventListener('click', () => {
    const inp = $('wereadKeyInput');
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    $('toggleKeyVisBtn').textContent = show ? '隐藏' : '显示';
  });

  $('llmModeSelect').addEventListener('change', () => {
    $('customLlmFields').classList.toggle(
      'hidden',
      $('llmModeSelect').value !== 'openai-compatible'
    );
  });

  $('traktDeviceAuthBtn').addEventListener('click', async () => {
    const cid = $('traktClientIdInput').value.trim();
    const csec = $('traktClientSecretInput').value.trim();
    if (!cid) {
      showToast('请先填入 Trakt Client ID');
      return;
    }
    const box = $('traktDeviceBox');
    box.classList.remove('hidden');
    box.innerHTML = '<span>正在请求 Trakt 激活码…</span>';
    try {
      const codeData = await apiFetch('/api/trakt/device-code', {
        method: 'POST',
        body: JSON.stringify({ traktClientId: cid }),
      });
      box.innerHTML = `
        <span>打开 <a href="${escapeHtml(codeData.verification_url || 'https://trakt.tv/activate')}" target="_blank" rel="noopener" style="color:var(--blue-ink);font-weight:600;">trakt.tv/activate</a> 输入验证码：</span>
        <span class="device-code-strong">${escapeHtml(codeData.user_code)}</span>
      `;
      if (traktPollTimer) clearInterval(traktPollTimer);
      traktPollTimer = setInterval(async () => {
        try {
          const poll = await apiFetch('/api/trakt/device-poll', {
            method: 'POST',
            body: JSON.stringify({
              traktClientId: cid,
              traktClientSecret: csec,
              deviceCode: codeData.device_code,
            }),
          });
          if (!poll.pending && poll.ok) {
            clearInterval(traktPollTimer);
            traktPollTimer = null;
            state.config = { ...state.config, ...poll };
            renderDataSourceStatus();
            box.innerHTML = '<span style="color:var(--ok);font-weight:600;">✓ Trakt 设备码授权成功！</span>';
          }
        } catch (pollErr) {
          clearInterval(traktPollTimer);
          traktPollTimer = null;
          box.innerHTML = `<span style="color:#DC2626;">${escapeHtml(pollErr.message)}</span>`;
        }
      }, (Number(codeData.interval) || 5) * 1000);
    } catch (err) {
      box.innerHTML = `<span style="color:#DC2626;">${escapeHtml(err.message)}</span>`;
    }
  });

  const collectSettingsPayload = () => ({
    traktUsername: $('traktUsernameInput').value.trim(),
    traktClientId: $('traktClientIdInput').value.trim(),
    traktClientSecret: $('traktClientSecretInput').value.trim(),
    tmdbApiKey: $('tmdbKeyInput').value.trim(),
    doubanUserId: $('doubanIdInput').value.trim(),
    bangumiUsername: $('bangumiUsernameInput').value.trim(),
    letterboxdUsername: $('letterboxdUsernameInput').value.trim(),
    steamId: $('steamIdInput').value.trim(),
    steamApiKey: $('steamKeyInput').value.trim(),
    psnNpsso: $('psnNpssoInput').value.trim(),
    wereadApiKey: $('wereadKeyInput').value.trim(),
    authorName: $('authorSigInput').value.trim() || '第九艺术札记',
    obsidianVaultRoot: $('obsidianVaultInput').value.trim(),
    llmMode: $('llmModeSelect').value,
    llmBaseUrl: $('llmBaseUrlInput').value.trim(),
    llmModel: $('llmModelInput').value.trim(),
    llmApiKey: $('llmApiKeyInput').value.trim(),
  });

  $('testSourcesBtn').addEventListener('click', async () => {
    const btn = $('testSourcesBtn');
    const diagBox = $('sourceDiagList');
    btn.disabled = true;
    btn.textContent = '逐源实测中…';
    diagBox.classList.remove('hidden');
    diagBox.innerHTML = '<div class="muted">正在实时检测已填数据源连通性与授权状态…</div>';
    try {
      const { checks } = await apiFetch('/api/test-sources', {
        method: 'POST',
        body: JSON.stringify(collectSettingsPayload()),
      });
      const activeChecks = (checks || []).filter((c) => c.status !== 'unconfigured');
      if (activeChecks.length === 0) {
        diagBox.innerHTML = '<div class="muted">当前尚未填写任何数据源，建议先填免 Key 的「豆瓣 ID」或「Bangumi 用户名」。</div>';
      } else {
        diagBox.innerHTML = activeChecks
          .map(
            (c) => `
            <div class="diag-row is-${escapeHtml(c.status)}">
              <span class="diag-name">${escapeHtml(c.label)}</span>
              <span class="diag-msg">${escapeHtml(c.message)}</span>
            </div>`
          )
          .join('');
      }
    } catch (err) {
      diagBox.innerHTML = `<div style="color:#DC2626;">${escapeHtml(err.message)}</div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = '测试各源连接';
    }
  });

  $('importRecordsBtn').addEventListener('click', async () => {
    const inp = $('importFileInput');
    const file = inp?.files?.[0];
    if (!file) {
      showToast('请先选择本地 CSV 或 JSON 导出文件');
      return;
    }
    const btn = $('importRecordsBtn');
    btn.disabled = true;
    btn.textContent = '导入中…';
    try {
      const rawText = await file.text();
      const res = await apiFetch('/api/import-records', {
        method: 'POST',
        body: JSON.stringify({
          rawText,
          defaultMediaType: $('importDefaultType').value,
        }),
      });
      await loadShelf(true);
      showToast(`已成功导入 ${res.added} 条记录到三栖展柜`);
      inp.value = '';
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = '导入';
    }
  });

  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = $('saveSettingsBtn');
    const fb = $('settingsFeedback');
    saveBtn.disabled = true;
    saveBtn.textContent = '保存并同步中…';
    fb.classList.add('hidden');

    try {
      const data = await apiFetch('/api/config', {
        method: 'POST',
        body: JSON.stringify(collectSettingsPayload()),
      });
      state.config = { ...state.config, ...data };
      renderDataSourceStatus();
      renderReflectionOutputs();

      fb.className = 'feedback ok';
      fb.textContent = '设置已保存，正在刷新三栖展柜…';
      fb.classList.remove('hidden');

      const shelfRes = await loadShelf(true);
      const c = state.shelfCounts;
      const errEntries = Object.entries(shelfRes?.sourceErrors || {});
      if (errEntries.length > 0) {
        fb.className = 'feedback err';
        fb.textContent = `已同步 书籍 ${c.book} · 影视 ${c.screen} · 游戏 ${c.game}；部分源异常：${errEntries.map(([k, m]) => `${k}: ${m}`).join('；')}`;
      } else {
        fb.className = 'feedback ok';
        fb.textContent = `✓ 已保存并同步：书籍 ${c.book} · 影视 ${c.screen} · 游戏 ${c.game}`;
        setTimeout(closeSettings, 950);
      }
    } catch (err) {
      fb.className = 'feedback err';
      fb.textContent = err.message;
      fb.classList.remove('hidden');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '保存并同步展柜';
    }
  });

  bindDirectCardEditing();
}

async function bootstrap() {
  mindmapCtrl = createMindmapController($('mindmapCanvas'));
  applyTheme(localStorage.getItem(STORAGE_THEME_KEY) || 'light');
  applyCardSkin(state.cardSkin);
  morphUiForActiveMedia();
  bindEvents();

  try {
    const [cfg, diskData] = await Promise.all([
      apiFetch('/api/config').catch(() => null),
      apiFetch('/api/sessions').catch(() => null),
    ]);
    if (cfg) {
      state.config = { ...state.config, ...cfg };
      renderDataSourceStatus();
    }
    if (diskData) {
      state.themeCurations = Array.isArray(diskData.curations) ? diskData.curations : [];
      for (const [id, dSess] of Object.entries(diskData.sessions || {})) {
        const seedBase = SEED_SESSIONS[id] || {};
        state.sessions[id] = {
          ...seedBase,
          ...dSess,
          bookNotes: dSess.bookNotes
            ? { ...(seedBase.bookNotes || {}), ...dSess.bookNotes }
            : seedBase.bookNotes || null,
        };
      }
    }
  } catch {
    // ignore
  }

  await loadShelf(true);
}

bootstrap();
