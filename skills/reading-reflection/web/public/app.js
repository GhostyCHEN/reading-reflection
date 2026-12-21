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

const STORAGE_SESSIONS_KEY = 'weread_reflection_sessions_v1';
const STORAGE_THEME_KEY = 'weread_reflection_theme';
const STORAGE_SKIN_KEY = 'weread_reflection_card_skin';

let mindmapCtrl = null;

const state = {
  config: {
    hasWereadKey: false,
    maskedWereadKey: '',
    wereadApiKey: '',
    llmMode: 'claude-cli',
    llmBaseUrl: 'https://api.openai.com/v1',
    llmModel: 'gpt-4o',
    authorName: '掩卷札记',
    obsidianVaultDir: '',
    obsidianStatus: null,
  },
  finishedBooks: [],
  activeBook: null,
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
    for (const bid of Object.keys(SEED_SESSIONS)) {
      if (parsed[bid]) {
        merged[bid] = {
          ...SEED_SESSIONS[bid],
          ...parsed[bid],
          bookNotes: parsed[bid].bookNotes
            ? { ...(SEED_SESSIONS[bid].bookNotes || {}), ...parsed[bid].bookNotes }
            : SEED_SESSIONS[bid].bookNotes || null,
        };
      }
    }
    return merged;
  } catch {
    return { ...SEED_SESSIONS };
  }
}

function persistSessions(specificBookId = '') {
  try {
    localStorage.setItem(STORAGE_SESSIONS_KEY, JSON.stringify(state.sessions));
  } catch {
    // ignore storage quota errors
  }
  const targetBid = specificBookId || state.activeBook?.bookId;
  if (targetBid && state.sessions[targetBid]) {
    const sessPayload = {
      ...state.sessions[targetBid],
      bookMeta:
        state.activeBook && state.activeBook.bookId === targetBid
          ? {
              bookId: state.activeBook.bookId,
              title: state.activeBook.title,
              author: state.activeBook.author,
              category: state.activeBook.category,
              finishedDate: state.activeBook.finishedDate,
            }
          : state.sessions[targetBid].bookMeta || null,
    };
    fetch('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookId: targetBid, session: sessPayload }),
    }).catch(() => {});
  }
}

function getActiveSession() {
  if (!state.activeBook) return null;
  const bid = state.activeBook.bookId;
  if (!state.sessions[bid]) {
    state.sessions[bid] = {
      messages: [],
      quickAnchors: [],
      readyToSynthesize: false,
      reflection: null,
      bookNotes: null,
    };
  }
  return state.sessions[bid];
}

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const container = $('toastContainer');
  const el = document.createElement('div');
  el.className = 'toast-item';
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 2600);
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
      `<a class="toast-deep-link secondary" href="${escapeHtml(res.openMocUri)}">书单总索引</a>`
    );
  }

  el.innerHTML = `
    <span>${escapeHtml(summaryText)}</span>
    <span class="toast-action-links">${links.join('')}</span>
  `;
  container.appendChild(el);
  setTimeout(() => el.remove(), 8000);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineMd(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

function renderMarkdownProse(md, customEmptyMsg = '') {
  if (!md || !md.trim()) {
    const msg =
      customEmptyMsg ||
      '在「掩卷漫谈」后点击「生成读后感」，这里将呈现站在你第一人称视角的完整推书随笔。';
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
        const lis = lines
          .map((l) => `<li>${formatInlineMd(l.replace(/^[-*•]\s+/, ''))}</li>`)
          .join('');
        return `<ul>${lis}</ul>`;
      }
      if (lines.length > 0 && lines.every((l) => /^\d+[.)]\s+/.test(l))) {
        const lis = lines
          .map((l) => `<li>${formatInlineMd(l.replace(/^\d+[.)]\s+/, ''))}</li>`)
          .join('');
        return `<ol>${lis}</ol>`;
      }
      return `<p>${lines.map((l) => formatInlineMd(l)).join('<br/>')}</p>`;
    })
    .join('');
}

async function apiFetch(url, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (state.config.wereadApiKey) {
    headers['x-weread-key'] = state.config.wereadApiKey;
  }
  const resp = await fetch(url, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `请求失败 (${resp.status})`);
  }
  return data;
}

// View, Theme, and Card Skin Switchers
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
  const validModes = ['text', 'mindmap', 'flashcards'];
  state.notesMode = validModes.includes(mode) ? mode : 'text';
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

  if (isMindmap) {
    refreshMindmapStage(true);
  } else if (isFlashcards) {
    renderNotesFlashcardsStage();
  }
}

function renderNotesFlashcardsStage() {
  const wrap = $('flashcardsStageWrap');
  if (!wrap) return;
  const bookTitle = state.activeBook?.title || '';
  const notes = getActiveSession()?.bookNotes;
  const cards = resolveBookFlashcards(bookTitle, notes);
  wrap.innerHTML = renderFlashcardsDeckHtml(cards, bookTitle);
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
  const dlLabel = $('downloadCardBtnText');
  if (dlLabel) {
    dlLabel.textContent = isCarousel ? '下载套图(4张)' : '下载长图';
  }
  renderShareCard();
}

function getActiveMindmapTree() {
  const bookTitle = state.activeBook?.title || '选择书籍';
  const notes = getActiveSession()?.bookNotes;
  return parseMindmapTree(
    bookTitle,
    notes?.mindmapMarkdown || '',
    notes?.notesMarkdown || ''
  );
}

function refreshMindmapStage(autoFit = false) {
  if (!mindmapCtrl) return;
  const tree = getActiveMindmapTree();
  mindmapCtrl.setTree(tree, autoFit);
}

function setChatFocus(focus) {
  state.chatFocus = focus === 'notes' ? 'notes' : 'reflection';
  document.querySelectorAll('[data-chat-focus]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.chatFocus === state.chatFocus);
  });
  $('chatInput').placeholder =
    state.chatFocus === 'notes'
      ? '聊聊全书你印象最深的一幕、人物，或想一起串起来的脉络（Enter 发送）…'
      : '随便聊聊你的直觉，哪怕只是半句模糊的感受（Enter 发送）…';
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem(STORAGE_THEME_KEY, theme);
  document.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.setTheme === theme);
  });
  if (mindmapCtrl) {
    requestAnimationFrame(() => mindmapCtrl.redraw());
  }
}

const ALL_CARD_SKINS = [
  'weread',
  'spread',
  'guji',
  'poster',
  'library',
  'cinema',
];

function applyCardSkin(skin) {
  const validSkin = ALL_CARD_SKINS.includes(skin) ? skin : 'weread';
  state.cardSkin = validSkin;
  localStorage.setItem(STORAGE_SKIN_KEY, validSkin);
  document.querySelectorAll('[data-card-skin]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.cardSkin === validSkin);
  });
  renderShareCard();
}

function renderApiKeyStatus() {
  const dot = $('apiStatusDot');
  const txt = $('apiStatusText');
  if (state.config.hasWereadKey) {
    dot.classList.add('online');
    txt.textContent = 'API Key';
  } else {
    dot.classList.remove('online');
    txt.textContent = '配置 Key';
  }

  const obs = state.config.obsidianStatus;
  const hint = $('obsidianDetectHint');
  if (hint) {
    if (obs?.ready) {
      const modeTag = obs.isAutoDetected ? '已自动识别主力库' : '当前自定义归档目录';
      const wrTag = obs.hasWereadPlugin ? ' · 已联动「微信读书」目录自动双链' : '';
      hint.className = 'field-hint ok';
      hint.textContent = `✓ ${modeTag}：${obs.archiveDirMasked}${wrTag}`;
    } else {
      hint.className = 'field-hint';
      hint.textContent = '未检测到本机默认 Obsidian 库，可手动填入你的 Vault 文件夹路径';
    }
  }
}

// Bookshelf Modal Rendering
function renderShelfList() {
  const listEl = $('shelfList');
  const filter = ($('shelfFilterInput').value || '').trim().toLowerCase();
  const books = state.finishedBooks.filter((b) => {
    if (!filter) return true;
    return (
      b.title.toLowerCase().includes(filter) ||
      (b.author || '').toLowerCase().includes(filter)
    );
  });

  if (!state.config.hasWereadKey && books.length === 0) {
    listEl.innerHTML = `<p class="muted" style="grid-column:1/-1;text-align:center;padding:24px;">尚未配置微信读书 API Key，可点击右上角「配置 Key」，或在上方输入书名回车开启共读。</p>`;
    return;
  }

  if (books.length === 0) {
    listEl.innerHTML = `<p class="muted" style="grid-column:1/-1;text-align:center;padding:24px;">书架中未找到匹配项，可点击右侧「搜书城」检索全网书籍。</p>`;
    return;
  }

  listEl.innerHTML = books
    .map((b) => {
      const isActive =
        !state.isThemeSelectMode && state.activeBook && state.activeBook.bookId === b.bookId;
      const pickedIdx = state.themeSelectedIds.indexOf(b.bookId);
      const isPicked = state.isThemeSelectMode && pickedIdx !== -1;
      const hasOut =
        state.sessions[b.bookId]?.reflection || state.sessions[b.bookId]?.bookNotes;
      const doneMark = hasOut ? ' · 已沉淀' : '';
      const genreTag = b.genreLabel ? `${escapeHtml(b.genreLabel)} · ` : '';
      const checkNode = state.isThemeSelectMode
        ? `<span class="shelf-check-pill">${isPicked ? pickedIdx + 1 : ''}</span>`
        : '';
      return `
        <button type="button" class="shelf-card ${isActive ? 'active' : ''} ${state.isThemeSelectMode ? 'theme-selectable' : ''} ${isPicked ? 'theme-selected' : ''}" data-book-id="${escapeHtml(b.bookId)}" role="listitem">
          <div class="shelf-card-cover">
            ${
              b.proxyCover
                ? `<img src="${escapeHtml(b.proxyCover)}" alt="" loading="lazy" />`
                : `<div class="mini-cover-fallback">${escapeHtml(b.title.slice(0, 2))}</div>`
            }
          </div>
          <div class="shelf-card-body">
            <p class="shelf-card-title">${escapeHtml(b.title)}</p>
            <p class="shelf-card-sub">${genreTag}${escapeHtml(b.author)} · ${b.finishedDate ? `${escapeHtml(b.finishedDate)} 读完` : '已读完'}${doneMark}</p>
          </div>
          ${checkNode}
        </button>`;
    })
    .join('');

  listEl.querySelectorAll('.shelf-card').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bid = btn.dataset.bookId;
      if (state.isThemeSelectMode) {
        const idx = state.themeSelectedIds.indexOf(bid);
        if (idx !== -1) {
          state.themeSelectedIds.splice(idx, 1);
        } else if (state.themeSelectedIds.length >= 5) {
          showToast('单次主题串讲最多勾选 5 本书');
          return;
        } else {
          state.themeSelectedIds.push(bid);
        }
        updateThemePickerBar();
        renderShelfList();
        return;
      }
      const picked = state.finishedBooks.find((x) => x.bookId === bid);
      if (picked) {
        $('shelfModal').classList.add('hidden');
        selectBook(picked);
      }
    });
  });
}

function updateThemePickerBar() {
  const bar = $('themePickerBar');
  if (!bar) return;
  bar.classList.toggle('hidden', !state.isThemeSelectMode);
  $('toggleThemeModeBtn').classList.toggle('highlight-ready', state.isThemeSelectMode);
  $('toggleThemeModeBtn').textContent = state.isThemeSelectMode ? '退出串讲' : '主题串讲';
  const cnt = state.themeSelectedIds.length;
  $('themePickedCount').textContent =
    cnt === 0 ? '请勾选 2~5 本书' : `已选 ${cnt} 本${cnt < 2 ? '（还差 1 本）' : ''}`;
  $('startThemeCurationBtn').disabled = cnt < 2 || state.isGeneratingTheme;
  const histBtn = $('openHistoryThemeBtn');
  if (histBtn) {
    histBtn.classList.toggle('hidden', state.themeCurations.length === 0);
  }
}

async function loadShelf(autoSelectFirst = true) {
  $('shelfCountBadge').textContent = '同步中…';
  try {
    const data = await apiFetch('/api/shelf');
    state.finishedBooks = data.books || [];
    $('shelfCountBadge').textContent = `共 ${data.finishedCount} 本已读完`;
    renderShelfList();

    if (autoSelectFirst && state.finishedBooks.length > 0 && !state.activeBook) {
      await selectBook(state.finishedBooks[0]);
    }
  } catch (err) {
    $('shelfCountBadge').textContent = '未连接';
    renderShelfList();
    showToast(err.message);
  }
}

function getActiveGenre() {
  const session = getActiveSession();
  return (
    session?.genreOverride ||
    state.activePrep?.info?.genre ||
    state.activeBook?.genre ||
    'history-thought'
  );
}

function syncGenreSelectUI() {
  const sel = $('genreSelect');
  if (sel) sel.value = getActiveGenre();
}

// Select Book & Silent Pre-Reading Research
async function selectBook(bookMeta) {
  state.activeBook = bookMeta;
  state.activePrep = null;
  renderShelfList();
  syncGenreSelectUI();

  $('stageBookTitle').textContent = bookMeta.title;
  $('stageBookSub').textContent = [
    bookMeta.author,
    bookMeta.finishedDate ? `${bookMeta.finishedDate} 读完` : '最近读完',
    '点击切换书籍',
  ]
    .filter(Boolean)
    .join(' · ');

  if (bookMeta.proxyCover) {
    $('stageBookCover').src = bookMeta.proxyCover;
    $('stageBookCover').classList.remove('hidden');
    $('stageCoverFallback').classList.add('hidden');
  } else {
    $('stageBookCover').classList.add('hidden');
    $('stageCoverFallback').textContent = bookMeta.title.slice(0, 2);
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
    appendStatusPill('正在静默翻阅全书热门划线与争议点…');
  }

  try {
    const prep = await apiFetch('/api/book-prep', {
      method: 'POST',
      body: JSON.stringify({
        bookId: bookMeta.bookId,
        title: bookMeta.title,
        author: bookMeta.author,
        cover: bookMeta.cover,
        category: bookMeta.category,
        finishedDate: bookMeta.finishedDate,
      }),
    });
    if (!state.activeBook || state.activeBook.bookId !== bookMeta.bookId) return;
    state.activePrep = prep;
    renderBookHeaderPrep(prep);
    renderReflectionOutputs();

    if (needsOpening) {
      await triggerCoReaderTurn();
    }
  } catch (err) {
    removeStatusPill();
    showToast(err.message);
  }
}

function renderBookHeaderPrep(prep) {
  const info = prep.info || {};
  const prog = prep.progress || {};
  syncGenreSelectUI();
  const parts = [info.author];
  if (info.ratingPercent) parts.push(`推荐值 ${info.ratingPercent}`);
  if (prog.finishDate) parts.push(`${prog.finishDate} 读完`);
  $('stageBookSub').textContent = parts.filter(Boolean).join(' · ');

  const popCount = (prep.popularHighlights || []).length;
  const myCount = (prep.myHighlights || []).length + (prep.myThoughts || []).length;
  const obsCount = (prep.obsidianMemories || []).length;
  if (popCount > 0 || myCount > 0 || obsCount > 0) {
    $('toggleHighlightsBtn').classList.remove('hidden');
    const chips = [];
    if (popCount > 0) chips.push(`热门划线 (${popCount})`);
    if (myCount > 0) chips.push(`我的笔记 (${myCount})`);
    if (obsCount > 0) chips.push(`知识库旧书联动 (${obsCount})`);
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
      meta: `Obsidian 第二大脑旧书记忆 · 《${mem.title}》${mem.author ? ` (${mem.author})` : ''}`,
      quote: snippet,
      hook: `联想到我之前在《${mem.title}》里留下的笔记：“${snippet.slice(0, 48)}…”，和今天这本书放在一起看，我觉得`,
    });
  }
  for (const t of prep.myThoughts || []) {
    items.push({
      meta: `我的想法${t.chapter ? ` · ${t.chapter}` : ''}`,
      quote: t.abstract ? `“${t.abstract}” — ${t.content}` : t.content,
      hook: `重读我记下的想法：“${t.content}”，我现在觉得`,
    });
  }
  for (const m of prep.myHighlights || []) {
    items.push({
      meta: `我的划线${m.chapter ? ` · ${m.chapter}` : ''}`,
      quote: m.text,
      hook: `我当时专门划了这句：“${m.text.slice(0, 56)}”，触动我的是`,
    });
  }
  for (const h of prep.popularHighlights || []) {
    items.push({
      meta: `${h.count} 人划线${h.chapter ? ` · ${h.chapter}` : ''}`,
      quote: h.text,
      hook: `看到好多人划“${h.text.slice(0, 54)}…”，我读到这儿的感觉是`,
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
      const input = $('chatInput');
      input.value = it.hook;
      input.focus();
    });
  });
}

// Chat Stream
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
  const el = $('liveStatusPill');
  if (el) el.remove();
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
      const isUser = m.role === 'user';
      if (isUser) {
        return `
          <div class="msg-row user">
            <div class="msg-avatar user-avatar" title="${escapeHtml(readerLabel)}">${USER_READER_SVG}</div>
            <div class="msg-bubble">${escapeHtml(m.content)}</div>
            <button type="button" class="msg-edit-btn" data-edit-msg-idx="${idx}" title="修改这句话并从此处重新往下聊">修改重聊</button>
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
      if (state.isChatBusy) {
        state.activeStreamAbort?.abort();
      }
      const idx = Number(btn.dataset.editMsgIdx);
      const targetMsg = session.messages[idx];
      if (!targetMsg) return;
      $('chatInput').value = targetMsg.content;
      session.messages = session.messages.slice(0, idx);
      session.quickAnchors = [];
      persistSessions();
      renderChatStream();
      $('chatInput').focus();
      showToast('已撤回至该轮发言，修改后回车即可按新方向重聊');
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
    .map(
      (a, idx) =>
        `<button type="button" class="anchor-chip" data-idx="${idx}">${escapeHtml(a)}</button>`
    )
    .join('');

  list.querySelectorAll('.anchor-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = $('chatInput');
      input.value = anchors[Number(btn.dataset.idx)];
      input.focus();
    });
  });
}

function updateControlsAvailability() {
  const hasBook = Boolean(state.activeBook);
  const anyStreaming = state.isChatBusy || state.isSynthesizing || state.isGeneratingNotes;
  const session = getActiveSession();

  const sendBtn = $('sendChatBtn');
  if (anyStreaming) {
    sendBtn.disabled = false;
    sendBtn.className = 'btn btn-ghost';
    sendBtn.innerHTML = '<span>停止</span>';
  } else {
    sendBtn.disabled = !hasBook;
    sendBtn.className = 'btn btn-primary';
    sendBtn.innerHTML = '<span>发送</span>';
  }

  $('synthesizeBtn').disabled = !hasBook || anyStreaming;
  $('generateNotesBtn').disabled = !hasBook || anyStreaming;
  $('synthesizeBtn').classList.toggle(
    'highlight-ready',
    Boolean(session?.readyToSynthesize && !session?.reflection)
  );
}

async function fetchSse(url, payload, handlers = {}, signal = undefined) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (state.config.wereadApiKey) {
    headers['x-weread-key'] = state.config.wereadApiKey;
  }
  const resp = await fetch(url, {
    method: 'POST',
    headers,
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

  const processEventBlock = (block) => {
    if (!block.trim()) return;
    let eventName = 'message';
    const dataLines = [];
    for (const rawLine of block.split('\n')) {
      if (rawLine.startsWith('event:')) {
        eventName = rawLine.slice(6).trim();
      } else if (rawLine.startsWith('data:')) {
        dataLines.push(rawLine.slice(5).trim());
      }
    }
    if (!dataLines.length) return;
    let parsed = null;
    try {
      parsed = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }
    if (eventName === 'error') {
      throw new Error(parsed?.error || '流式生成中断');
    }
    handlers[eventName]?.(parsed);
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';
    for (const part of parts) {
      processEventBlock(part);
    }
  }
  if (buffer.trim()) {
    processEventBlock(buffer);
  }
}

async function triggerCoReaderTurn() {
  const session = getActiveSession();
  if (!state.activeBook || !session) return;
  state.isChatBusy = true;
  updateControlsAvailability();
  $('quickAnchorsBar').classList.add('hidden');
  appendStatusPill(
    session.messages.length === 0
      ? state.chatFocus === 'notes'
        ? '正在梳理全书主干脉络与演进骨架…'
        : '正在梳理第一个探讨切口…'
      : '正在顺着你的想法往深处推演…'
  );

  let liveBubble = null;
  let streamedReply = '';
  let completedPayload = null;
  const ac = new AbortController();
  state.activeStreamAbort = ac;

  try {
    const otherFinishedBooks = state.finishedBooks
      .filter((b) => b.bookId !== state.activeBook.bookId)
      .slice(0, 25)
      .map((b) => ({ title: b.title, author: b.author, category: b.category }));

    const streamContainer = $('chatStream');

    await fetchSse(
      '/api/chat-stream',
      {
        prep: state.activePrep || { info: state.activeBook },
        chatFocus: state.chatFocus,
        genre: getActiveGenre(),
        messages: session.messages,
        otherFinishedBooks,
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
    if (finalReply) {
      session.messages.push({ role: 'assistant', content: finalReply });
    }
    session.quickAnchors = completedPayload?.quickAnchors || [];
    if (completedPayload?.readyToSynthesize) session.readyToSynthesize = true;
    persistSessions();
    renderChatStream();
  } catch (err) {
    removeStatusPill();
    if (liveBubble) liveBubble.classList.remove('is-streaming');
    if (err.name === 'AbortError') {
      if (streamedReply.trim()) {
        session.messages.push({ role: 'assistant', content: `${streamedReply.trim()}（已手动停止）` });
        persistSessions();
        renderChatStream();
      }
      showToast('已停止当前生成');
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
  if (!text || !state.activeBook) return;
  const session = getActiveSession();
  session.messages.push({ role: 'user', content: text });
  session.quickAnchors = [];
  input.value = '';
  persistSessions();
  renderChatStream();
  await triggerCoReaderTurn();
}

// SSE Streaming Synthesis of First-Person Reflection & Moments Share Card
async function handleSynthesize() {
  const session = getActiveSession();
  if (!state.activeBook || !session || state.isSynthesizing) return;

  state.isSynthesizing = true;
  $('synthesizeBtnText').textContent = '流式成文中…';
  updateControlsAvailability();

  const customAuthor = normalizeAuthorSig(
    session.reflection?.customAuthor || state.config.authorName
  );
  session.reflection = {
    essayTitle: `正在提炼《${state.activeBook.title}》读后感…`,
    essayMarkdown: '正在站在你的第一人称视角组织篇章…',
    momentsTitle: '',
    momentsCopy: '',
    momentsQuote: state.activePrep?.popularHighlights?.[0]?.text || '',
    recommendBadge: '强烈推荐',
    targetReaders: '',
    customAuthor,
  };

  switchView('essay');
  const proseEl = $('essayRenderedView');
  const articleScrollEl = proseEl.closest('.essay-article');
  proseEl.classList.add('is-streaming');
  renderReflectionOutputs();

  const ac = new AbortController();
  state.activeStreamAbort = ac;

  try {
    const otherFinishedBooks = state.finishedBooks
      .filter((b) => b.bookId !== state.activeBook.bookId)
      .slice(0, 25)
      .map((b) => ({ title: b.title, author: b.author, category: b.category }));

    let finalData = null;

    await fetchSse(
      '/api/generate-reflection-stream',
      {
        prep: state.activePrep || { info: state.activeBook },
        genre: getActiveGenre(),
        messages: session.messages,
        otherFinishedBooks,
      },
      {
        snapshot: ({ reflection, activeSection }) => {
          if (!reflection) return;
          session.reflection = {
            ...session.reflection,
            ...reflection,
            customAuthor,
          };
          renderReflectionOutputs();
          if (
            articleScrollEl &&
            state.activeView === 'essay' &&
            (activeSection === 'essayMarkdown' || activeSection === 'essayTitle')
          ) {
            articleScrollEl.scrollTop = articleScrollEl.scrollHeight;
          }
        },
        done: (data) => {
          finalData = data;
        },
      },
      ac.signal
    );

    proseEl.classList.remove('is-streaming');
    if (finalData) {
      session.reflection = {
        ...finalData,
        customAuthor,
      };
    }
    persistSessions();
    renderShelfList();
    renderReflectionOutputs();
    showToast('深度长文与朋友圈卡片均已流式生成完毕！可切换「朋友圈卡」下载海报');
  } catch (err) {
    proseEl.classList.remove('is-streaming');
    if (err.name === 'AbortError') {
      persistSessions();
      showToast('已停止生成，保留当前已流式输出的内容');
    } else {
      showToast(err.message);
    }
  } finally {
    state.activeStreamAbort = null;
    proseEl.classList.remove('is-streaming');
    state.isSynthesizing = false;
    $('synthesizeBtnText').textContent = '生成读后感';
    updateControlsAvailability();
  }
}

// SSE Streaming Synthesis of Recall-First Full-Book Notes
async function handleGenerateNotes() {
  const session = getActiveSession();
  if (!state.activeBook || !session || state.isGeneratingNotes) return;

  state.isGeneratingNotes = true;
  $('generateNotesBtnText').textContent = '梳理中…';
  updateControlsAvailability();

  session.bookNotes = {
    notesTitle: `正在梳理《${state.activeBook.title}》全书脉络笔记…`,
    coreQuestion: '',
    oneLiner: '',
    notesMarkdown: '正在提炼全书演进骨架、关键人物/概念与高光记忆钩子…',
    mindmapMarkdown: '',
  };

  switchView('notes');
  const notesProseEl = $('notesRenderedView');
  const notesScrollEl = notesProseEl.closest('.essay-article');
  notesProseEl.classList.add('is-streaming');
  renderReflectionOutputs();

  const acNotes = new AbortController();
  state.activeStreamAbort = acNotes;

  try {
    const otherFinishedBooks = state.finishedBooks
      .filter((b) => b.bookId !== state.activeBook.bookId)
      .slice(0, 25)
      .map((b) => ({ title: b.title, author: b.author, category: b.category }));

    let finalNotes = null;

    await fetchSse(
      '/api/generate-notes-stream',
      {
        prep: state.activePrep || { info: state.activeBook },
        genre: getActiveGenre(),
        messages: session.messages,
        otherFinishedBooks,
      },
      {
        snapshot: ({ notes, activeSection }) => {
          if (!notes) return;
          session.bookNotes = {
            ...session.bookNotes,
            ...notes,
          };
          renderReflectionOutputs();
          if (
            notesScrollEl &&
            state.activeView === 'notes' &&
            state.notesMode === 'text' &&
            activeSection === 'notesMarkdown'
          ) {
            notesScrollEl.scrollTop = notesScrollEl.scrollHeight;
          }
        },
        done: (data) => {
          finalNotes = data;
        },
      },
      acNotes.signal
    );

    notesProseEl.classList.remove('is-streaming');
    if (finalNotes) {
      session.bookNotes = finalNotes;
    }
    persistSessions();
    renderShelfList();
    renderReflectionOutputs();
    showToast('读书笔记、思维导图与灵魂闪卡均已生成完毕');
  } catch (err) {
    notesProseEl.classList.remove('is-streaming');
    if (err.name === 'AbortError') {
      persistSessions();
      showToast('已停止梳理，保留当前已生成段落');
    } else {
      showToast(err.message);
    }
  } finally {
    state.activeStreamAbort = null;
    notesProseEl.classList.remove('is-streaming');
    state.isGeneratingNotes = false;
    $('generateNotesBtnText').textContent = '生成读书笔记';
    updateControlsAvailability();
  }
}

function normalizeAuthorSig(name) {
  if (!name || name === '微信读书书友') return '掩卷札记';
  return name;
}

function getShareCardViewModel() {
  const book = state.activeBook;
  const prepInfo = state.activePrep?.info || {};
  const session = getActiveSession();
  const ref = session?.reflection;

  const rawTitle = (book?.title || '选择书籍').replace(/^[《]|[》]$/g, '');
  const shortSlipTitle = rawTitle.split(/[：:—-]/)[0].trim() || rawTitle;
  const coverUrl = prepInfo.proxyCover || book?.proxyCover || '';
  const author = book?.author || '微信读书';
  const dateLabel =
    state.activePrep?.progress?.finishDate ||
    book?.finishedDate ||
    new Date().toISOString().slice(0, 10);
  const authorSig = normalizeAuthorSig(ref?.customAuthor || state.config.authorName);
  const badge = ref?.recommendBadge || '强烈推荐';

  const headline = ref
    ? ref.momentsTitle || ref.essayTitle || `读《${rawTitle}》`
    : book
      ? `读《${rawTitle}》的一点私人回响`
      : '把堵在嘴边的阅读震动，变成值得分享的独家洞察';

  const copyRaw = ref?.momentsCopy
    ? String(ref.momentsCopy)
    : book
      ? '在「掩卷漫谈」中聊两三句读完最直观的感受，点击「生成读后感」即可自动写出你的第一人称短评（也可直接点击此处手写修改）。'
      : '挑选一本最近刚读完的书，即可生成朋友圈推书海报。';

  const copyHtml = copyRaw
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p)}</p>`)
    .join('');

  const quote = (ref?.momentsQuote ?? state.activePrep?.popularHighlights?.[0]?.text ?? '').trim();
  const showQuote = $('toggleQuoteCheck').checked && Boolean(quote);
  const target = (ref?.targetReaders || '').trim();

  return {
    bookId: book?.bookId || '0000',
    rawTitle,
    shortSlipTitle,
    bookTitle: `《${rawTitle}》`,
    author,
    coverUrl,
    dateLabel,
    authorSig,
    badge,
    headline,
    copyRaw,
    copyHtml,
    quote,
    showQuote,
    target,
  };
}

function renderCoverBox(vm, extraClass = '') {
  const inner = vm.coverUrl
    ? `<img src="${escapeHtml(vm.coverUrl)}" alt="" crossorigin="anonymous" />`
    : `<div class="sc-cover-txt">${escapeHtml(vm.rawTitle.slice(0, 2))}</div>`;
  return `<div class="sc-book-3d ${extraClass}">${inner}</div>`;
}

function renderShareCard() {
  const card = $('momentsShareCard');
  if (!card) return;
  const vm = getShareCardViewModel();
  $('editCardBadge').value = vm.badge;

  const skin = ALL_CARD_SKINS.includes(state.cardSkin) ? state.cardSkin : 'weread';
  card.className = `share-card-root tpl-${skin}`;

  const chopChars = (vm.badge.length === 4 ? vm.badge : `私享${vm.badge}`).slice(0, 4).split('');

  if (skin === 'spread') {
    // ARCH 2: 杂志对开 (680px Wide 2-Column Asymmetric Spread)
    card.innerHTML = `
      <div class="sp-plinth">
        ${renderCoverBox(vm, 'sp-cover')}
        <h3 class="sp-book-title">${escapeHtml(vm.shortSlipTitle)}</h3>
        <p class="sp-book-author">${escapeHtml(vm.author)} 著</p>
        <span class="sp-seal">${escapeHtml(vm.badge)}</span>
        <div class="sp-date">${escapeHtml(vm.dateLabel)} 读完</div>
      </div>
      <div class="sp-page">
        <div>
          <h4 class="sp-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
          <div class="sp-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
          ${
            vm.showQuote
              ? `<blockquote class="sp-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">“${escapeHtml(vm.quote)}”</blockquote>`
              : ''
          }
        </div>
        <footer class="sp-colophon">
          <span contenteditable="true" spellcheck="false" data-edit-field="targetReaders">${escapeHtml(vm.target || '私人深读札记')}</span>
          <span contenteditable="true" spellcheck="false" data-edit-field="customAuthor">— ${escapeHtml(vm.authorSig)}</span>
        </footer>
      </div>`;
  } else if (skin === 'guji') {
    // ARCH 3: 古籍笺纸 (Song Woodblock Double-Border + Right Vertical Title Slip & 4-Char Red Chop)
    card.innerHTML = `
      <div class="gj-outer-frame">
        <div class="gj-inner-frame">
          <div class="gj-main">
            <div>
              <h4 class="gj-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
              <div class="gj-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
              ${
                vm.showQuote
                  ? `<blockquote class="gj-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">${escapeHtml(vm.quote)}</blockquote>`
                  : ''
              }
            </div>
            <footer class="gj-foot">
              <span contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${escapeHtml(vm.authorSig)} 读毕谨识</span>
              <span>${escapeHtml(vm.dateLabel)}</span>
            </footer>
          </div>
          <aside class="gj-slip-col">
            <div class="gj-title-slip">${escapeHtml(vm.shortSlipTitle)}</div>
            <div class="gj-author-vert">${escapeHtml(vm.author)} 撰</div>
            <div class="gj-red-chop" aria-label="${escapeHtml(vm.badge)}">
              <span>${escapeHtml(chopChars[0] || '强')}</span>
              <span>${escapeHtml(chopChars[1] || '烈')}</span>
              <span>${escapeHtml(chopChars[2] || '推')}</span>
              <span>${escapeHtml(chopChars[3] || '荐')}</span>
            </div>
          </aside>
        </div>
      </div>`;
  } else if (skin === 'poster') {
    // ARCH 4: 撞色海报 (Color-Blocked Dark Theater Top + Floating Horizon Cover Bridge)
    card.innerHTML = `
      <div class="po-hero">
        <div class="po-big-mark" aria-hidden="true">“</div>
        <h4 class="po-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
        ${
          vm.showQuote
            ? `<p class="po-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">${escapeHtml(vm.quote)}</p>`
            : ''
        }
      </div>
      <div class="po-bridge">
        ${renderCoverBox(vm, 'po-cover')}
        <div class="po-book-meta">
          <h3 class="po-book-title">${escapeHtml(vm.bookTitle)}</h3>
          <p class="po-book-author">${escapeHtml(vm.author)} 著 · ${escapeHtml(vm.dateLabel)} 读完</p>
        </div>
        <span class="po-seal">${escapeHtml(vm.badge)}</span>
      </div>
      <div class="po-body">
        <div class="po-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
        <footer class="po-foot">
          <span contenteditable="true" spellcheck="false" data-edit-field="targetReaders">${escapeHtml(vm.target || '微信读书 · 深读私享')}</span>
          <span contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${escapeHtml(vm.authorSig)}</span>
        </footer>
      </div>`;
  } else if (skin === 'library') {
    // ARCH 5: 图书档案 (Vintage Library Catalog Grid Table + Angled Crimson Rubber Stamp)
    card.innerHTML = `
      <div class="lb-top-strip">
        <span class="lb-code">ARCHIVE NO. WR-${escapeHtml(String(vm.bookId).slice(-6))}</span>
        <span class="lb-stamp">★ ${escapeHtml(vm.badge)}</span>
      </div>
      <table class="lb-table">
        <tr>
          <td class="lb-key">书名</td>
          <td class="lb-val">${escapeHtml(vm.bookTitle)}</td>
          <td class="lb-key">著者</td>
          <td class="lb-val">${escapeHtml(vm.author)}</td>
        </tr>
        <tr>
          <td class="lb-key">阅毕日</td>
          <td class="lb-val">${escapeHtml(vm.dateLabel)}</td>
          <td class="lb-key">适读</td>
          <td class="lb-val" contenteditable="true" spellcheck="false" data-edit-field="targetReaders">${escapeHtml(vm.target || '偏爱深度阅读的读者')}</td>
        </tr>
      </table>
      <div class="lb-mid">
        ${renderCoverBox(vm, 'lb-cover')}
        <div class="lb-notes">
          <h4 class="lb-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
          <div class="lb-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
        </div>
      </div>
      ${
        vm.showQuote
          ? `<blockquote class="lb-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">摘录：“${escapeHtml(vm.quote)}”</blockquote>`
          : ''
      }
      <footer class="lb-foot">
        <span>READER: <strong contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${escapeHtml(vm.authorSig)}</strong></span>
        <span>WEREAD LIBRARY CARD</span>
      </footer>`;
  } else if (skin === 'cinema') {
    // ARCH 6: 流光夜读 (Blurred Book-Cover Aura + Centered Cover Hero + Frosted Dark Sheet)
    const auraStyle = vm.coverUrl
      ? `style="background-image:url('${escapeHtml(vm.coverUrl)}')"`
      : 'style="background:radial-gradient(circle at 50% 20%, #2B4C7E, #11141C)"';
    card.innerHTML = `
      <div class="cn-aura" ${auraStyle}></div>
      <div class="cn-content">
        <div class="cn-hero">
          ${renderCoverBox(vm, 'cn-cover')}
          <h3 class="cn-book-title">${escapeHtml(vm.bookTitle)}</h3>
          <div class="cn-book-sub">
            <span>${escapeHtml(vm.author)} 著</span>
            <span class="cn-seal">${escapeHtml(vm.badge)}</span>
          </div>
        </div>
        <div class="cn-glass">
          <h4 class="cn-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
          <div class="cn-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
          ${
            vm.showQuote
              ? `<blockquote class="cn-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">“${escapeHtml(vm.quote)}”</blockquote>`
              : ''
          }
        </div>
        <footer class="cn-foot">
          <span contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${escapeHtml(vm.authorSig)}</span>
          <span>${escapeHtml(vm.dateLabel)} 夜读札记</span>
        </footer>
      </div>`;
  } else {
    // ARCH 1: 微信原生 (WeRead Classic Vertical White Card)
    card.innerHTML = `
      <div class="wr-head">
        ${renderCoverBox(vm, 'wr-cover')}
        <div style="min-width:0;flex:1;">
          <h3 class="wr-title">${escapeHtml(vm.bookTitle)}</h3>
          <p class="wr-author">${escapeHtml(vm.author)} 著</p>
          <div class="wr-badges">
            <span class="wr-tag">已读完</span>
            <span class="wr-seal">${escapeHtml(vm.badge)}</span>
          </div>
        </div>
      </div>
      <h4 class="wr-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${escapeHtml(vm.headline)}</h4>
      <div class="wr-copy" contenteditable="true" spellcheck="false" data-edit-field="momentsCopy">${vm.copyHtml}</div>
      ${
        vm.showQuote
          ? `<blockquote class="wr-quote" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">“${escapeHtml(vm.quote)}”</blockquote>`
          : ''
      }
      ${
        vm.target
          ? `<div class="wr-target"><strong>适读 · </strong><span contenteditable="true" spellcheck="false" data-edit-field="targetReaders">${escapeHtml(vm.target)}</span></div>`
          : ''
      }
      <footer class="wr-foot">
        <span><strong contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${escapeHtml(vm.authorSig)}</strong> · ${escapeHtml(vm.dateLabel)} 读完</span>
        <span>微信读书</span>
      </footer>`;
  }

  const carouselWrap = $('momentsCarouselWrap');
  if (carouselWrap) {
    const oneLiner = getActiveSession()?.bookNotes?.oneLiner || '';
    carouselWrap.innerHTML = renderCarouselSlidesHtml(vm, skin, oneLiner);
  }
}

// Render Moments Card, Full Essay, and Recall-First Book Notes
function renderReflectionOutputs() {
  const book = state.activeBook;
  const session = getActiveSession();
  const ref = session?.reflection;
  const notes = session?.bookNotes;

  renderShareCard();

  if (ref) {
    $('essayTitleView').textContent = ref.essayTitle || `读《${book?.title || ''}》`;
    $('essayRenderedView').innerHTML = renderMarkdownProse(ref.essayMarkdown);
    $('essayTitleInput').value = ref.essayTitle || '';
    $('essayMarkdownInput').value = ref.essayMarkdown || '';
  } else {
    $('essayTitleView').textContent = book ? `《${book.title}》读后感` : '尚未生成深度长文';
    $('essayRenderedView').innerHTML = renderMarkdownProse('');
  }

  const notesEmptyHint =
    '在「掩卷漫谈」中可切换至「盘全书脉络」一起回顾，或直接点击「生成读书笔记」，产出一份下次只花两分钟扫一眼就能完整回忆起全书讲了什么的记忆唤醒笔记与思维导图。';

  if (notes) {
    $('notesTitleView').textContent =
      notes.notesTitle || `《${book?.title || ''}》· 全书脉络与记忆唤醒笔记`;
    const hasQuickBox = Boolean(notes.coreQuestion || notes.oneLiner);
    $('notesQuickRecallBox').classList.toggle('hidden', !hasQuickBox);
    $('notesCoreQuestion').textContent = notes.coreQuestion || '—';
    $('notesOneLiner').textContent = notes.oneLiner || '—';
    $('notesRenderedView').innerHTML = renderMarkdownProse(notes.notesMarkdown, notesEmptyHint);

    $('notesTitleInput').value = notes.notesTitle || '';
    $('notesQuestionInput').value = notes.coreQuestion || '';
    $('notesOneLinerInput').value = notes.oneLiner || '';
    $('notesMarkdownInput').value = notes.notesMarkdown || '';
    $('notesMindmapInput').value = notes.mindmapMarkdown || '';
  } else {
    $('notesTitleView').textContent = book
      ? `《${book.title}》· 全书读书笔记`
      : '尚未生成全书读书笔记';
    $('notesQuickRecallBox').classList.add('hidden');
    $('notesRenderedView').innerHTML = renderMarkdownProse('', notesEmptyHint);
    $('notesMindmapInput').value = '';
  }

  if (mindmapCtrl) {
    const shouldAutoFit = state.activeView === 'notes' && state.notesMode === 'mindmap';
    refreshMindmapStage(shouldAutoFit);
  }
  if (state.notesMode === 'flashcards') {
    renderNotesFlashcardsStage();
  }
}

// Persist Direct Inline Edits Across All 6 Card Architectures & 3:4 Carousel Slides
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
      val = val.replace(/^摘录：/, '').replace(/^[“"]|[”"]$/g, '').trim();
    }
    if (field === 'customAuthor') {
      val = val
        .replace(/^—\s*/, '')
        .replace(/\s*读毕谨识$/, '')
        .replace(/\s*·\s*\d{4}-\d{2}-\d{2}\s*读毕$/, '')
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

  $('toggleQuoteCheck').addEventListener('change', () => {
    renderShareCard();
  });
}

function getCurrentMomentsCopyText() {
  const copyNode = $('momentsShareCard')?.querySelector('[data-edit-field="momentsCopy"]');
  if (copyNode) return copyNode.innerText.trim();
  return getActiveSession()?.reflection?.momentsCopy || '';
}

// 3x Retina PNG Screenshot Download (Single Long Card or 4-Card 3:4 Carousel Set)
async function handleDownloadMomentsPng() {
  const btn = $('downloadCardBtn');
  const prevHtml = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = '<span>导出中…</span>';

  try {
    if (document.fonts?.ready) await document.fonts.ready;
    const bookName = (state.activeBook?.title || '微信读书书评').replace(/[\\/:*?"<>|]/g, '');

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
        a.download = `微信读书套图-${bookName}-0${i + 1}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        await new Promise((r) => setTimeout(r, 170));
      }
      showToast('已连续下载 4 张 3:4 超清滑动套图（1020×1362）');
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
    a.download = `微信读书书评-${bookName}-${state.cardSkin}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast('已下载 3 倍超清朋友圈海报');
  } catch (err) {
    showToast(`导出失败：${err.message}`);
  } finally {
    $('momentsShareCard')?.classList.remove('is-exporting');
    btn.disabled = false;
    btn.innerHTML = prevHtml;
  }
}

// 30-Second Random Old-Book Memory Flashback inside Bookshelf Modal
function renderRandomShelfFlashback(forceShow = false) {
  const box = $('shelfFlashbackBox');
  if (!box) return;
  if (!forceShow && !box.classList.contains('hidden')) {
    box.classList.add('hidden');
    return;
  }

  const pool = [];
  for (const [bid, sess] of Object.entries(state.sessions)) {
    if (!sess?.bookNotes) continue;
    const shelfHit = state.finishedBooks.find((b) => b.bookId === bid);
    const title =
      shelfHit?.title ||
      sess.bookMeta?.title ||
      (bid === '3300220342' ? '康熙的红票：全球化中的清朝' : '');
    const cards = resolveBookFlashcards(title, sess.bookNotes);
    for (const c of cards) {
      pool.push({ key: `${bid}:${c.q}`, bookId: bid, title, q: c.q, a: c.a });
    }
  }

  box.classList.remove('hidden');
  if (pool.length === 0) {
    box.innerHTML = `<div class="muted" style="font-size:12.5px;">暂无已沉淀的书籍闪卡。为任意读完的书点击「生成读书笔记」后，这里即可随时随机抽查唤醒旧书记忆。</div>`;
    return;
  }

  const candidates = pool.length > 1 ? pool.filter((x) => x.key !== state.lastFlashbackKey) : pool;
  const picked = candidates[Math.floor(Math.random() * candidates.length)];
  state.lastFlashbackKey = picked.key;

  box.innerHTML = `
    <div class="fb-bar">
      <span><strong>30 秒旧书闪回</strong> · 来自《${escapeHtml(picked.title || '已读书籍')}》</span>
      <div style="display:flex;gap:8px;">
        <button type="button" id="nextFlashbackBtn" class="link-btn">换一张</button>
        <button type="button" id="closeFlashbackBtn" class="link-btn muted">收起</button>
      </div>
    </div>
    <button type="button" id="shelfFlashcardCard" class="flashcard-item">
      <div class="fc-head">
        <span class="fc-badge">记忆抽查</span>
        <span class="fc-toggle-hint">先默想答案 · 点击翻开底牌</span>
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
    const cardEl = e.currentTarget;
    cardEl.classList.toggle('revealed');
  });
}

// Multi-Book Theme Curation Modal & SSE Generator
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
  $('themeTitleView').textContent = cur.themeTitle || '正在提炼跨书共读母题…';
  $('themeThreadBox').classList.toggle('hidden', !Boolean(cur.coreThread));
  $('themeThreadText').textContent = cur.coreThread || '';
  $('themeEssayView').innerHTML = renderMarkdownProse(
    cur.essayMarkdown,
    '正在横向比对所选书目的核心脉络、互补视角与推荐阅读顺序…'
  );
  const sig = normalizeAuthorSig(state.config.authorName);
  $('themePosterCard').innerHTML = renderThemeCurationPosterHtml(cur, sig);
}

async function handleRunThemeCuration() {
  const selectedBooks = state.themeSelectedIds
    .map((bid) => state.finishedBooks.find((b) => b.bookId === bid))
    .filter(Boolean);
  if (selectedBooks.length < 2 || state.isGeneratingTheme) return;

  const customAngle = ($('themeAngleInput').value || '').trim();
  const booksPayload = selectedBooks.map((b) => {
    const sess = state.sessions[b.bookId];
    return {
      bookId: b.bookId,
      title: b.title,
      author: b.author,
      cover: b.cover,
      proxyCover: b.proxyCover,
      category: b.category,
      genreLabel: b.genreLabel,
      summaryHint:
        sess?.bookNotes?.oneLiner ||
        sess?.reflection?.coreThesis ||
        sess?.reflection?.momentsCopy ||
        '',
      quoteHint: sess?.reflection?.momentsQuote || '',
    };
  });

  $('shelfModal').classList.add('hidden');
  $('themeCurationModal').classList.remove('hidden');
  setThemeModalTab('essay');

  state.isGeneratingTheme = true;
  state.activeThemeCuration = {
    themeTitle: customAngle || '正在串联多书主题脉络…',
    coreThread: '',
    books: booksPayload,
    essayMarkdown: '',
  };
  const proseEl = $('themeEssayView');
  proseEl.classList.add('is-streaming');
  renderActiveThemeCuration();

  try {
    let finalCur = null;
    await fetchSse(
      '/api/theme-curation-stream',
      { books: booksPayload, customAngle },
      {
        snapshot: ({ curation }) => {
          if (!curation) return;
          state.activeThemeCuration = {
            ...state.activeThemeCuration,
            ...curation,
          };
          renderActiveThemeCuration();
        },
        done: (data) => {
          finalCur = data;
        },
      }
    );
    if (finalCur) {
      state.activeThemeCuration = finalCur;
      state.themeCurations = [
        finalCur,
        ...state.themeCurations.filter((c) => c.id !== finalCur.id),
      ];
    }
    renderActiveThemeCuration();
    showToast('多书主题串讲已生成！可切换「合集书单海报」或一键归档至 Obsidian');
  } catch (err) {
    showToast(err.message);
  } finally {
    proseEl.classList.remove('is-streaming');
    state.isGeneratingTheme = false;
    updateThemePickerBar();
  }
}

function bindEvents() {
  // View tabs
  document.querySelectorAll('.mode-tab').forEach((tab) => {
    tab.addEventListener('click', () => switchView(tab.dataset.view));
  });

  // Theme & card skin
  document.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => applyTheme(btn.dataset.setTheme));
  });
  document.querySelectorAll('[data-card-skin]').forEach((btn) => {
    btn.addEventListener('click', () => applyCardSkin(btn.dataset.cardSkin));
  });
  document.querySelectorAll('[data-moments-layout]').forEach((btn) => {
    btn.addEventListener('click', () => setMomentsLayout(btn.dataset.momentsLayout));
  });

  // Shelf 30-second flashback & Multi-book Theme Curation controls
  $('openFlashbackBtn').addEventListener('click', () => renderRandomShelfFlashback(false));
  $('toggleThemeModeBtn').addEventListener('click', () => {
    state.isThemeSelectMode = !state.isThemeSelectMode;
    if (!state.isThemeSelectMode) {
      state.themeSelectedIds = [];
    } else if (state.activeBook && state.themeSelectedIds.length === 0) {
      state.themeSelectedIds = [state.activeBook.bookId];
    }
    updateThemePickerBar();
    renderShelfList();
  });
  $('startThemeCurationBtn').addEventListener('click', handleRunThemeCuration);
  $('openHistoryThemeBtn').addEventListener('click', () => {
    if (state.themeCurations.length === 0) return;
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
    const plain = formatPlainBookReview(cur.themeTitle, cur.essayMarkdown);
    await navigator.clipboard.writeText(plain);
    showToast('已复制纯净版主题书单串讲长文');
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
      const safeName = (state.activeThemeCuration.themeTitle || '私人主题书单').replace(
        /[\\/:*?"<>|]/g,
        ''
      );
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `主题书单海报-${safeName}.png`;
      a.click();
      showToast('已下载 3 倍超清多书合集推荐海报');
    } catch (err) {
      showToast(`海报导出失败：${err.message}`);
    } finally {
      btn.disabled = false;
    }
  });

  $('archiveThemeObsidianBtn').addEventListener('click', async () => {
    const cur = state.activeThemeCuration;
    if (!cur?.essayMarkdown) {
      showToast('请等待主题书单生成完成');
      return;
    }
    const btn = $('archiveThemeObsidianBtn');
    btn.disabled = true;
    try {
      const res = await apiFetch('/api/archive-theme-obsidian', {
        method: 'POST',
        body: JSON.stringify(cur),
      });
      showObsidianArchiveToast({
        vaultLabel: `${res.vaultLabel} / 主题书单`,
        openPrimaryUri: res.openUri,
      });
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  // Bookshelf modal open/close
  const openShelf = () => {
    $('searchResultsBar').classList.add('hidden');
    $('shelfModal').classList.remove('hidden');
    $('shelfFilterInput').focus();
  };
  $('openShelfBtn').addEventListener('click', openShelf);
  $('bookBarPickerBtn').addEventListener('click', openShelf);
  $('closeShelfBtn').addEventListener('click', () => $('shelfModal').classList.add('hidden'));
  $('shelfModal').addEventListener('click', (e) => {
    if (e.target === $('shelfModal')) $('shelfModal').classList.add('hidden');
  });

  $('shelfFilterInput').addEventListener('input', renderShelfList);
  $('refreshShelfBtn').addEventListener('click', () => loadShelf(false));

  // Search bookstore inside shelf modal
  $('customBookForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const kw = $('shelfFilterInput').value.trim();
    if (!kw) return;
    const box = $('searchResultsBar');
    box.classList.remove('hidden');
    box.innerHTML = `<span class="muted">正在微信读书书城搜索「${escapeHtml(kw)}」…</span>`;

    try {
      const data = await apiFetch('/api/search-book', {
        method: 'POST',
        body: JSON.stringify({ keyword: kw }),
      });
      const results = data.results || [];
      if (results.length === 0) {
        box.innerHTML = `<span class="muted">未找到相关书籍</span>`;
        return;
      }
      box.innerHTML = results
        .map(
          (r, idx) => `
          <button type="button" class="shelf-card" data-sidx="${idx}">
            <div class="shelf-card-cover">
              ${r.proxyCover ? `<img src="${escapeHtml(r.proxyCover)}" alt="" />` : ''}
            </div>
            <div class="shelf-card-body">
              <p class="shelf-card-title">${escapeHtml(r.title)}</p>
              <p class="shelf-card-sub">${escapeHtml(r.author || '')} · 点击选择共读</p>
            </div>
          </button>`
        )
        .join('');

      box.querySelectorAll('.shelf-card').forEach((btn) => {
        btn.addEventListener('click', () => {
          const picked = results[Number(btn.dataset.sidx)];
          if (!picked) return;
          const entry = {
            ...picked,
            finishedDate: new Date().toISOString().slice(0, 10),
          };
          if (!state.finishedBooks.some((b) => b.bookId === entry.bookId)) {
            state.finishedBooks.unshift(entry);
          }
          $('shelfFilterInput').value = '';
          $('shelfModal').classList.add('hidden');
          selectBook(entry);
        });
      });
    } catch (err) {
      box.innerHTML = `<span style="color:#DC2626;">${escapeHtml(err.message)}</span>`;
    }
  });

  // Chat focus switcher (聊读后感 vs 盘全书脉络)
  document.querySelectorAll('[data-chat-focus]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextFocus = btn.dataset.chatFocus;
      if (nextFocus === state.chatFocus) return;
      setChatFocus(nextFocus);
      const session = getActiveSession();
      const userTurnCount = session
        ? session.messages.filter((m) => m.role === 'user').length
        : 0;
      if (state.activeBook && !state.isChatBusy && session && userTurnCount === 0) {
        session.messages = [];
        session.quickAnchors = [];
        persistSessions();
        renderChatStream();
        await triggerCoReaderTurn();
      } else {
        showToast(
          nextFocus === 'notes'
            ? '已切换为「盘全书脉络」，也可点右上角「重新开聊」从头串一遍全书'
            : '已切换为「聊读后感」探讨视角'
        );
      }
    });
  });

  // Genre circuit override selector
  const GENRE_HINTS = {
    'history-thought': '已切换为「历史社科」：聚焦因果演进与史观冷思考',
    'fiction-narrative': '已切换为「文学叙事」：推书强制防剧透，读书笔记保留终局底牌',
    'practical-method': '已切换为「实用科普」：读书笔记将生成 Do / Don\'t 行动清单',
  };
  $('genreSelect').addEventListener('change', async () => {
    const chosen = $('genreSelect').value;
    const session = getActiveSession();
    if (session) {
      session.genreOverride = chosen;
      persistSessions();
      const userTurnCount = session.messages.filter((m) => m.role === 'user').length;
      if (state.activeBook && !state.isChatBusy && userTurnCount === 0) {
        session.messages = [];
        session.quickAnchors = [];
        persistSessions();
        renderChatStream();
        showToast(GENRE_HINTS[chosen] || '已切换体裁策略');
        await triggerCoReaderTurn();
        return;
      }
    }
    showToast(GENRE_HINTS[chosen] || '已切换体裁策略');
  });

  // Highlights & restart chat
  $('toggleHighlightsBtn').addEventListener('click', () => {
    $('highlightsDrawer').classList.toggle('hidden');
  });
  $('restartChatBtn').addEventListener('click', async () => {
    if (!state.activeBook || state.isChatBusy) return;
    const bid = state.activeBook.bookId;
    const prev = state.sessions[bid] || {};
    state.sessions[bid] = {
      messages: [],
      quickAnchors: [],
      readyToSynthesize: false,
      genreOverride: prev.genreOverride || null,
      reflection: prev.reflection || null,
      bookNotes: prev.bookNotes || null,
    };
    persistSessions();
    renderChatStream();
    await triggerCoReaderTurn();
  });

  // Chat send, synthesize reflection, & generate recall-first book notes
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

  // Notes sub-mode toggle (文字笔记 vs 思维导图) & Mindmap interactive controls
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
      showToast('请先生成读书笔记与思维导图');
      return;
    }
    try {
      const dataUrl = await mindmapCtrl.exportPngDataUrl();
      if (!dataUrl) throw new Error('导图画布尚未就绪');
      const bookName = (state.activeBook?.title || '思维导图').replace(/[\\/:*?"<>|]/g, '');
      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = `${bookName}-思维导图.png`;
      a.click();
      showToast('已下载 3 倍高清思维导图 PNG');
    } catch (err) {
      showToast(`导图导出失败：${err.message}`);
    }
  });

  // Notes edit, copy, Obsidian JSON Canvas (.canvas) & OFM (.md) export
  $('toggleNotesEditBtn').addEventListener('click', () => {
    state.isEditingNotes = !state.isEditingNotes;
    $('notesRawEditorWrap').classList.toggle('hidden', !state.isEditingNotes);
    $('notesTitleView').classList.toggle('hidden', state.isEditingNotes);
    $('notesQuickRecallBox').classList.toggle(
      'hidden',
      state.isEditingNotes ||
        !Boolean(
          getActiveSession()?.bookNotes?.coreQuestion ||
            getActiveSession()?.bookNotes?.oneLiner
        )
    );
    $('notesRenderedView').classList.toggle('hidden', state.isEditingNotes);
    $('toggleNotesEditBtn').textContent = state.isEditingNotes ? '保存修改' : '编辑笔记';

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
      showToast('请先生成读书笔记');
      return;
    }
    const header = [
      `# ${notes.notesTitle || ''}`,
      notes.coreQuestion ? `\n**核心追问**：${notes.coreQuestion}` : '',
      notes.oneLiner ? `\n**三十秒底牌**：${notes.oneLiner}` : '',
      '\n',
    ]
      .filter(Boolean)
      .join('\n');
    await navigator.clipboard.writeText(`${header}\n${notes.notesMarkdown}`);
    showToast('已复制全书读书笔记 Markdown');
  });

  const buildBookMetaContext = () => {
    const session = getActiveSession();
    const notes = session?.bookNotes || null;
    const reflection = session?.reflection || null;
    const bookMeta = {
      ...(state.activeBook || {}),
      ...(state.activePrep?.info || {}),
      finishedDate:
        state.activePrep?.progress?.finishDate ||
        state.activeBook?.finishedDate ||
        new Date().toISOString().slice(0, 10),
    };
    const allTitles = [
      ...state.finishedBooks.map((b) => b.title),
      ...(state.activePrep?.vaultBookTitles || []),
    ];
    const shelfTitles = Array.from(new Set(allTitles));
    const tree = getActiveMindmapTree();
    const bookName = String(bookMeta.title || '读书笔记')
      .replace(/^[《]|[》]$/g, '')
      .replace(/[\\/:*?"<>|]/g, '')
      .trim();
    return { session, notes, reflection, bookMeta, shelfTitles, tree, bookName };
  };

  const getObsidianExportContext = () => {
    const ctx = buildBookMetaContext();
    if (!ctx.notes?.notesMarkdown && !ctx.notes?.mindmapMarkdown) {
      showToast('请先生成读书笔记');
      return null;
    }
    return ctx;
  };

  $('exportCanvasBtn').addEventListener('click', () => {
    const ctx = getObsidianExportContext();
    if (!ctx) return;
    const canvasJson = buildObsidianJsonCanvas(
      ctx.tree,
      ctx.bookMeta,
      ctx.notes,
      ctx.shelfTitles
    );
    const blob = new Blob([canvasJson], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ctx.bookName}-思维导图.canvas`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 Obsidian 原生 .canvas 思维导图白板（免插件双击即开）');
  });

  $('exportObsidianMdBtn').addEventListener('click', () => {
    const ctx = getObsidianExportContext();
    if (!ctx) return;
    const md = buildObsidianMarkdown({
      bookMeta: ctx.bookMeta,
      notesObj: ctx.notes,
      reflectionObj: ctx.reflection,
      prepHighlights: state.activePrep,
      tree: ctx.tree,
      shelfTitles: ctx.shelfTitles,
      includeCanvasEmbed: false,
    });
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ctx.bookName}-读书笔记.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出含属性、Callout、双链与 Mermaid 导图的 Obsidian .md 笔记');
  });

  const handleArchiveToObsidian = async () => {
    if (!state.activeBook) {
      showToast('请先选择一本已读完的书');
      return;
    }
    const ctx = buildBookMetaContext();
    const hasNotes = Boolean(ctx.notes?.notesMarkdown || ctx.notes?.mindmapMarkdown);
    const hasEssay = Boolean(ctx.reflection?.essayMarkdown);
    if (!hasNotes && !hasEssay) {
      showToast('请先生成「读书笔记」或「读后感」后再一键归档至 Obsidian');
      return;
    }
    if (state.config.obsidianStatus && !state.config.obsidianStatus.ready) {
      openSettings();
      $('obsidianVaultInput')?.focus();
      showToast('请先指定你的本地 Obsidian 知识库文件夹');
      return;
    }

    const archiveBtns = [
      $('globalArchiveObsidianBtn'),
      $('saveToVaultBtn'),
      $('archiveFromEssayBtn'),
    ].filter(Boolean);
    archiveBtns.forEach((b) => {
      b.disabled = true;
    });
    const prevTopLabel = $('globalArchiveBtnText')?.textContent || '归档 Obsidian';
    if ($('globalArchiveBtnText')) $('globalArchiveBtnText').textContent = '归档中…';

    try {
      const noteFileBase = `${ctx.bookName}-读书笔记`;
      const canvasFileBase = `${ctx.bookName}-思维导图.canvas`;
      const essayFileBase = `${ctx.bookName}-读后感`;

      const canvasJson = hasNotes
        ? buildObsidianJsonCanvas(ctx.tree, ctx.bookMeta, ctx.notes || {}, ctx.shelfTitles, {
            linkNoteName: noteFileBase,
            linkEssayName: hasEssay ? essayFileBase : '',
          })
        : '';

      const markdownContent = hasNotes
        ? buildObsidianMarkdown({
            bookMeta: ctx.bookMeta,
            notesObj: ctx.notes || {},
            reflectionObj: ctx.reflection,
            prepHighlights: state.activePrep,
            tree: ctx.tree,
            shelfTitles: ctx.shelfTitles,
            includeCanvasEmbed: true,
            separateEssayLink: hasEssay ? essayFileBase : '',
            mocLink: '深读归档书单',
          })
        : '';

      const essayMarkdownContent = hasEssay
        ? buildObsidianEssayMarkdown({
            bookMeta: ctx.bookMeta,
            reflectionObj: {
              ...ctx.reflection,
              momentsCopy: getCurrentMomentsCopyText() || ctx.reflection.momentsCopy,
            },
            shelfTitles: ctx.shelfTitles,
            noteLink: hasNotes ? noteFileBase : '',
            canvasLink: hasNotes ? canvasFileBase : '',
            mocLink: '深读归档书单',
          })
        : '';

      const res = await apiFetch('/api/archive-obsidian', {
        method: 'POST',
        body: JSON.stringify({
          bookId: ctx.bookMeta.bookId || '',
          bookTitle: ctx.bookName,
          author: ctx.bookMeta.author || '',
          genreLabel: ctx.bookMeta.genreLabel || '',
          finishedDate: ctx.bookMeta.finishedDate || '',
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
      archiveBtns.forEach((b) => {
        b.disabled = false;
      });
      if ($('globalArchiveBtnText')) $('globalArchiveBtnText').textContent = prevTopLabel;
    }
  };

  $('globalArchiveObsidianBtn').addEventListener('click', handleArchiveToObsidian);
  $('saveToVaultBtn').addEventListener('click', handleArchiveToObsidian);
  $('archiveFromEssayBtn').addEventListener('click', handleArchiveToObsidian);

  // Essay edit, copy, export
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
    const text = getCurrentMomentsCopyText();
    if (!text) return;
    await navigator.clipboard.writeText(text);
    showToast('已复制朋友圈短评文字');
  });

  $('copyCleanReviewBtn').addEventListener('click', async () => {
    const ref = getActiveSession()?.reflection;
    if (!ref?.essayMarkdown) {
      showToast('请先生成读后感');
      return;
    }
    const plain = formatPlainBookReview(ref.essayTitle, ref.essayMarkdown);
    await navigator.clipboard.writeText(plain);
    showToast('已复制纯净书评版（无 Markdown 符号，可直接粘贴至微信读书或豆瓣）');
  });

  $('copyEssayBtn').addEventListener('click', async () => {
    const ref = getActiveSession()?.reflection;
    if (!ref?.essayMarkdown) {
      showToast('请先生成读后感');
      return;
    }
    await navigator.clipboard.writeText(`# ${ref.essayTitle || ''}\n\n${ref.essayMarkdown}`);
    showToast('已复制全文');
  });

  $('exportMdBtn').addEventListener('click', () => {
    const ref = getActiveSession()?.reflection;
    if (!ref?.essayMarkdown) {
      showToast('请先生成读后感');
      return;
    }
    const bookName = (state.activeBook?.title || '读后感').replace(/[\\/:*?"<>|]/g, '');
    const md = `# ${ref.essayTitle || bookName}\n\n${ref.essayMarkdown}\n\n---\n\n### 朋友圈短文案\n\n${getCurrentMomentsCopyText()}\n`;
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${bookName}-读后感.md`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('已导出 .md 文件');
  });

  // Settings Modal
  const openSettings = () => {
    $('wereadKeyInput').value = state.config.wereadApiKey || '';
    $('authorSigInput').value = normalizeAuthorSig(state.config.authorName);
    $('obsidianVaultInput').value = state.config.obsidianVaultDir || '';
    renderApiKeyStatus();
    $('llmModeSelect').value = state.config.llmMode || 'claude-cli';
    $('llmBaseUrlInput').value = state.config.llmBaseUrl || 'https://api.openai.com/v1';
    $('llmModelInput').value = state.config.llmModel || 'gpt-4o';
    $('customLlmFields').classList.toggle('hidden', $('llmModeSelect').value !== 'openai-compatible');
    $('settingsFeedback').classList.add('hidden');
    $('settingsBackdrop').classList.remove('hidden');
  };
  const closeSettings = () => $('settingsBackdrop').classList.add('hidden');

  $('openSettingsBtn').addEventListener('click', openSettings);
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

  $('settingsForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const saveBtn = $('saveSettingsBtn');
    const fb = $('settingsFeedback');
    saveBtn.disabled = true;
    saveBtn.textContent = '验证中…';
    fb.classList.add('hidden');

    try {
      const newKey = $('wereadKeyInput').value.trim();
      const resp = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          wereadApiKey: newKey,
          authorName: $('authorSigInput').value.trim() || '掩卷札记',
          obsidianVaultDir: $('obsidianVaultInput').value.trim(),
          llmMode: $('llmModeSelect').value,
          llmBaseUrl: $('llmBaseUrlInput').value.trim(),
          llmModel: $('llmModelInput').value.trim(),
          llmApiKey: $('llmApiKeyInput').value.trim(),
          syncShellEnv: $('syncShellEnvCheck').checked,
          validate: Boolean(newKey),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || '保存失败');

      state.config = { ...state.config, ...data };
      renderApiKeyStatus();
      renderReflectionOutputs();

      fb.className = 'feedback ok';
      fb.textContent = data.verifyInfo
        ? `连接成功，已同步 ${data.verifyInfo.finishedCount} 本已读完书籍`
        : '设置已保存';
      fb.classList.remove('hidden');

      await loadShelf(true);
      setTimeout(closeSettings, 700);
    } catch (err) {
      fb.className = 'feedback err';
      fb.textContent = err.message;
      fb.classList.remove('hidden');
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '验证并保存';
    }
  });

  bindDirectCardEditing();
}

async function bootstrap() {
  mindmapCtrl = createMindmapController($('mindmapCanvas'));
  applyTheme(localStorage.getItem(STORAGE_THEME_KEY) || 'light');
  applyCardSkin(state.cardSkin);
  bindEvents();

  try {
    const [cfg, diskData] = await Promise.all([
      apiFetch('/api/config').catch(() => null),
      apiFetch('/api/sessions').catch(() => null),
    ]);
    if (cfg) {
      state.config = { ...state.config, ...cfg };
      renderApiKeyStatus();
    }
    if (diskData) {
      state.themeCurations = Array.isArray(diskData.curations) ? diskData.curations : [];
      const diskSessions = diskData.sessions || {};
      const unsyncedLocal = {};
      for (const [bid, localSess] of Object.entries(state.sessions)) {
        if (!diskSessions[bid] && localSess && (localSess.reflection || localSess.bookNotes || localSess.messages?.length)) {
          unsyncedLocal[bid] = localSess;
        }
      }
      for (const [bid, dSess] of Object.entries(diskSessions)) {
        const seedBase = SEED_SESSIONS[bid] || {};
        state.sessions[bid] = {
          ...seedBase,
          ...dSess,
          bookNotes: dSess.bookNotes
            ? { ...(seedBase.bookNotes || {}), ...dSess.bookNotes }
            : seedBase.bookNotes || null,
        };
      }
      if (Object.keys(unsyncedLocal).length > 0) {
        fetch('/api/sessions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ bulkSessions: unsyncedLocal }),
        }).catch(() => {});
      }
    }
  } catch {
    // ignore
  }

  if (state.config.hasWereadKey) {
    await loadShelf(true);
  } else {
    $('shelfCountBadge').textContent = '待配置';
    renderShelfList();
  }
}

bootstrap();
