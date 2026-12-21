// Tri-Media Helpers for Plain Review Copy, 3:4 Multi-Slide Carousels,
// Interactive Recall Flashcards, and Cross-Media Theme Curation Posters.

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ============================================================================
// 1. MULTI-PLATFORM PLAIN-TEXT REVIEW FORMATTER (WeRead / Douban / Steam / 小黑盒)
// ============================================================================
export function formatPlainBookReview(title, markdown) {
  const cleanTitle = String(title || '')
    .replace(/^#+\s*/, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .trim();

  const body = String(markdown || '')
    .split(/\n{2,}/)
    .map((block) => {
      const trimmed = block.trim();
      if (!trimmed) return '';
      if (trimmed.startsWith('>')) {
        const quoteBody = trimmed
          .split('\n')
          .map((l) => l.replace(/^>\s?/, '').trim())
          .filter(Boolean)
          .join('\n');
        const stripped = quoteBody
          .replace(/\*\*(.+?)\*\*/g, '$1')
          .replace(/\*(.+?)\*/g, '$1')
          .replace(/`(.+?)`/g, '$1')
          .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) =>
            alias ? (alias.startsWith('《') ? alias : `《${alias}》`) : `《${target}》`
          );
        const hasQuotes = /^[“"「]/.test(stripped);
        return hasQuotes ? `    ${stripped}` : `    “${stripped}”`;
      }
      return trimmed
        .replace(/^#{1,6}\s+/, '')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/\*(.+?)\*/g, '$1')
        .replace(/`(.+?)`/g, '$1')
        .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) =>
          alias ? (alias.startsWith('《') ? alias : `《${alias}》`) : `《${target}》`
        )
        .replace(/^[-*•]\s+/gm, '· ');
    })
    .filter(Boolean)
    .join('\n\n');

  return cleanTitle ? `《${cleanTitle.replace(/^[《]|[》]$/g, '')}》\n\n${body}` : body;
}

// ============================================================================
// 2. TRI-MEDIA 3:4 MULTI-SLIDE CAROUSEL RENDERER (Xiaohongshu / Moments 4-Card Set)
// ============================================================================
function splitCopyForSlides(copyRaw, mediaType = 'book') {
  const paras = String(copyRaw || '')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (paras.length >= 2) {
    return [paras[0], paras.slice(1).join('\n\n')];
  }
  const single = paras[0] || '';
  if (single.length <= 75) {
    const fallbackSecond =
      mediaType === 'screen'
        ? '字幕缓缓升起的那几分钟里，有些镜头与配乐依然停留在脑海里挥之不去。'
        : mediaType === 'game'
          ? '放下手柄之后，那些亲手按下的抉择与探索瞬间依然在心里留有余震。'
          : '合上书页之后，那些具体的人与微小的抉择依然在脑海里回响。';
    return [single, fallbackSecond];
  }
  const mid = Math.floor(single.length / 2);
  const punct = [single.indexOf('。', mid - 25), single.indexOf('；', mid - 20)].filter(
    (idx) => idx > 15 && idx < single.length - 15
  );
  if (punct.length > 0) {
    const cut = punct[0] + 1;
    return [single.slice(0, cut).trim(), single.slice(cut).trim()];
  }
  return [single, ''];
}

const SLIDE_COPY_BY_MEDIA = {
  book: {
    brand: '第九艺术 · 书籍',
    s2Header: '初读体感与破壁切口',
    s3Header: '原书高光与掩卷冷思考',
    s4BottomTitle: '全书核心底牌',
    s4TargetTitle: '最想推荐给谁读',
    finishSuffix: '读毕',
    defaultQuote: '真正的好书，不是给你标准答案，而是替你推开一扇从未留意过的侧门。',
    defaultTarget: '推荐给偏爱深度阅读、不满足于宏大套话的读者',
    defaultTakeaway: '读完最大的收获，是把曾经习以为常的刻板印象重新放在显微镜下审视了一遍。',
  },
  screen: {
    brand: '第九艺术 · 影视',
    s2Header: '散场体感与银幕切口',
    s3Header: '经典台词与视听冷思考',
    s4BottomTitle: '全片核心底牌',
    s4TargetTitle: '最想推荐给谁看',
    finishSuffix: '观毕',
    defaultQuote: '真正让人走不出放映厅的作品，从来不是靠台词讲大道理，而是留在眼神与留白里。',
    defaultTarget: '推荐给愿意关掉倍速、沉浸在视听氛围里的影迷',
    defaultTakeaway: '看完全片最抓人的不是剧情本身，而是镜头背后那种克制又锋利的凝视。',
  },
  game: {
    brand: '第九艺术 · 游戏',
    s2Header: '通关体感与交互切口',
    s3Header: '高光抉择与机制冷思考',
    s4BottomTitle: '全流程核心底牌',
    s4TargetTitle: '最想推荐给谁玩',
    finishSuffix: '通关',
    defaultQuote: '只有在手柄真正握在自己手里的那一刻，规则、探索与叙事才完成了最后的共振。',
    defaultTarget: '推荐给享受沉浸探索与独特机制巧思的玩家',
    defaultTakeaway: '打完演职员表才意识到，它用纯正的交互规则完成了一场电影和文字无法替代的体验。',
  },
};

export function renderCarouselSlidesHtml(vm, skin = 'weread', oneLiner = '') {
  const mType = vm.mediaType || 'book';
  const copySpec = SLIDE_COPY_BY_MEDIA[mType] || SLIDE_COPY_BY_MEDIA.book;
  const [part1, part2] = splitCopyForSlides(vm.copyRaw, mType);
  const coverInner = vm.coverUrl
    ? `<img src="${esc(vm.coverUrl)}" alt="" crossorigin="anonymous" />`
    : `<div class="sc-cover-txt">${esc(vm.rawTitle.slice(0, 2))}</div>`;

  const paletteClass = `slide-skin-${esc(skin)}`;
  const quoteText = vm.quote || oneLiner || copySpec.defaultQuote;
  const targetText = vm.target || copySpec.defaultTarget;
  const takeawayText = oneLiner || copySpec.defaultTakeaway;
  const specBadge = [vm.specLeft, vm.specRight].filter(Boolean).join(' · ');

  return `
    <div class="carousel-strip">
      <!-- Slide 1: Cover Hero & Hook Title -->
      <article class="xhs-slide ${paletteClass}" data-slide-index="1">
        <header class="xhs-top">
          <span class="xhs-tag">${esc(vm.badge)}</span>
          <span class="xhs-folio">01 / 04</span>
        </header>
        <div class="xhs-cover-hero">
          <div class="sc-book-3d xhs-cover-box">${coverInner}</div>
          <p class="xhs-book-meta">${esc(vm.bookTitle)} · ${esc(vm.author)}</p>
          ${specBadge ? `<span class="xhs-spec-chip">${esc(specBadge)}</span>` : ''}
        </div>
        <h3 class="xhs-main-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${esc(vm.headline)}</h3>
        <footer class="xhs-foot">
          <span>${esc(vm.authorSig)}</span>
          <span>滑动看深度体会 →</span>
        </footer>
      </article>

      <!-- Slide 2: Core Opening Angle -->
      <article class="xhs-slide ${paletteClass}" data-slide-index="2">
        <header class="xhs-top">
          <span class="xhs-section-label">${copySpec.s2Header}</span>
          <span class="xhs-folio">02 / 04</span>
        </header>
        <div class="xhs-center-prose">
          <div class="xhs-deco-quote" aria-hidden="true">“</div>
          <div class="xhs-prose-body" contenteditable="true" spellcheck="false">${esc(part1)}</div>
        </div>
        <footer class="xhs-foot">
          <span>${esc(vm.bookTitle)}</span>
          <span>02</span>
        </footer>
      </article>

      <!-- Slide 3: Highlight Quote & Cold Reflection -->
      <article class="xhs-slide ${paletteClass}" data-slide-index="3">
        <header class="xhs-top">
          <span class="xhs-section-label">${copySpec.s3Header}</span>
          <span class="xhs-folio">03 / 04</span>
        </header>
        <div class="xhs-center-prose">
          <blockquote class="xhs-quote-box" contenteditable="true" spellcheck="false" data-edit-field="momentsQuote">“${esc(quoteText)}”</blockquote>
          ${
            part2
              ? `<div class="xhs-prose-sub" contenteditable="true" spellcheck="false">${esc(part2)}</div>`
              : ''
          }
        </div>
        <footer class="xhs-foot">
          <span>${esc(vm.author)}</span>
          <span>03</span>
        </footer>
      </article>

      <!-- Slide 4: Target Audience & 30-Second Bottom Line -->
      <article class="xhs-slide ${paletteClass}" data-slide-index="4">
        <header class="xhs-top">
          <span class="xhs-section-label">核心底牌与推荐画像</span>
          <span class="xhs-folio">04 / 04</span>
        </header>
        <div class="xhs-center-prose">
          <div class="xhs-card-block">
            <div class="xhs-block-title">${copySpec.s4BottomTitle}</div>
            <p class="xhs-block-text" contenteditable="true" spellcheck="false">${esc(takeawayText)}</p>
          </div>
          <div class="xhs-card-block accent">
            <div class="xhs-block-title">${copySpec.s4TargetTitle}</div>
            <p class="xhs-block-text" contenteditable="true" spellcheck="false" data-edit-field="targetReaders">${esc(targetText)}</p>
          </div>
        </div>
        <footer class="xhs-foot">
          <span contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${esc(vm.authorSig)} · ${esc(vm.dateLabel)} ${copySpec.finishSuffix}</span>
          <span>${copySpec.brand}</span>
        </footer>
      </article>
    </div>
  `;
}

// ============================================================================
// 3. INTERACTIVE RECALL FLASHCARDS RENDERER
// ============================================================================
export function renderFlashcardsDeckHtml(cards = [], workTitle = '') {
  if (!cards.length) {
    return `<div class="flashcards-empty muted">点击生成记忆档案后，这里将自动提炼 3 张半年防遗忘「灵魂自测闪卡」（点击卡片即可翻牌揭晓底牌，归档 Obsidian 时自动兼容 Spaced Repetition）。</div>`;
  }
  const cleanWork = String(workTitle || '').replace(/^[《]|[》]$/g, '');
  const cardsHtml = cards
    .map(
      (c, idx) => `
      <button type="button" class="flashcard-item" data-fc-idx="${idx}" aria-expanded="false">
        <div class="fc-head">
          <span class="fc-badge">灵魂追问 0${idx + 1}</span>
          <span class="fc-book">${esc(cleanWork ? `《${cleanWork}》` : '')}</span>
          <span class="fc-toggle-hint">点击揭晓底牌</span>
        </div>
        <p class="fc-question">${esc(c.q)}</p>
        <div class="fc-answer-wrap">
          <div class="fc-divider"></div>
          <p class="fc-answer">${esc(c.a)}</p>
        </div>
      </button>
    `
    )
    .join('');

  return `
    <div class="flashcards-deck-head">
      <div>
        <h3 class="fc-deck-title">半年防遗忘 · 30 秒灵魂自测闪卡</h3>
        <p class="fc-deck-sub">先在心里默想 3 秒答案，再点击卡片翻开底牌；归档 Obsidian 时自动附带折叠框与 <code>#flashcards</code> 语法。</p>
      </div>
    </div>
    <div class="flashcards-grid">${cardsHtml}</div>
  `;
}

// ============================================================================
// 4. CROSS-MEDIA THEME CURATION POSTER RENDERER (@3x Exportable)
// ============================================================================
export function renderThemeCurationPosterHtml(curation, authorSig = '第九艺术札记') {
  const items = Array.isArray(curation?.books) ? curation.books : [];
  const dateStr = curation?.createdAt || new Date().toISOString().slice(0, 10);

  const mediaTypes = new Set(items.map((x) => x.mediaType || 'book'));
  const collectionSubtitle =
    mediaTypes.size > 1
      ? `书 · 影 · 游 跨媒介私人策展单 · 共 ${items.length} 部横向串讲`
      : mediaTypes.has('screen')
        ? `私人深读主题片单 · 共 ${items.length} 部影视串讲`
        : mediaTypes.has('game')
          ? `私人通关主题游单 · 共 ${items.length} 款游戏串讲`
          : `私人深读主题书单 · 共 ${items.length} 本横向串讲`;

  const itemsHtml = items
    .map((b, idx) => {
      const mType = b.mediaType || 'book';
      const mLabel = mType === 'screen' ? '影' : mType === 'game' ? '游' : '书';
      const mCls = `m-${mType}`;
      const coverNode = b.proxyCover
        ? `<img src="${esc(b.proxyCover)}" alt="" crossorigin="anonymous" />`
        : `<div class="sc-cover-txt">${esc((b.title || '艺').slice(0, 2))}</div>`;
      return `
        <div class="tc-book-row">
          <div class="sc-book-3d tc-book-cover">${coverNode}</div>
          <div class="tc-book-info">
            <div class="tc-book-top">
              <span class="media-pill-badge ${mCls}">${mLabel}</span>
              <span class="tc-order-pill">${esc(b.orderTag || `0${idx + 1}`)}</span>
              <h4 class="tc-book-name">《${esc(b.title)}》</h4>
              <span class="tc-book-author">${esc(b.creator || b.author || '')}</span>
            </div>
            <p class="tc-book-takeaway" contenteditable="true" spellcheck="false">${esc(b.takeaway || '')}</p>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="tc-poster-head">
      <h3 class="tc-poster-title" contenteditable="true" spellcheck="false">${esc(curation?.themeTitle || '私人跨媒介主题单')}</h3>
      <p class="tc-poster-meta">${collectionSubtitle}</p>
      ${
        curation?.coreThread
          ? `<p class="tc-poster-thread" contenteditable="true" spellcheck="false">${esc(curation.coreThread)}</p>`
          : ''
      }
    </div>
    <div class="tc-books-list">${itemsHtml}</div>
    <footer class="tc-poster-foot">
      <span>${esc(authorSig)} · ${esc(dateStr)} 整理策展</span>
      <span>第九艺术 · 书影游私享</span>
    </footer>
  `;
}
