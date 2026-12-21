// Modular helpers for Plain WeRead/Douban Review Copy, 3:4 Multi-Slide Carousels,
// Interactive Recall Flashcards, and Multi-Book Theme Curation Posters.

function esc(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ============================================================================
// 1. WEREAD / DOUBAN PLAIN-TEXT BOOK REVIEW FORMATTER (Strips Markdown noise)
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
          .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => `《${alias || target}》`);
        const hasQuotes = /^[“"「]/.test(stripped);
        return hasQuotes ? `    ${stripped}` : `    “${stripped}”`;
      }
      return trimmed
        .replace(/^#{1,6}\s+/, '')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(/\*(.+?)\*/g, '$1')
        .replace(/`(.+?)`/g, '$1')
        .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target, alias) => `《${alias || target}》`)
        .replace(/^[-*•]\s+/gm, '· ');
    })
    .filter(Boolean)
    .join('\n\n');

  return cleanTitle ? `《${cleanTitle.replace(/^[《]|[》]$/g, '')}》\n\n${body}` : body;
}

// ============================================================================
// 2. 3:4 MULTI-SLIDE CAROUSEL RENDERER (Xiaohongshu / Moments 4-Card Set)
// ============================================================================
function splitCopyForSlides(copyRaw) {
  const paras = String(copyRaw || '')
    .split(/\n+/)
    .map((p) => p.trim())
    .filter(Boolean);

  if (paras.length >= 2) {
    return [paras[0], paras.slice(1).join('\n\n')];
  }
  const single = paras[0] || '';
  if (single.length <= 75) {
    return [single, '合上书页之后，那些具体的人与微小的抉择依然在脑海里回响。'];
  }
  // Split near midpoint sentence boundary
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

export function renderCarouselSlidesHtml(vm, skin = 'weread', oneLiner = '') {
  const [part1, part2] = splitCopyForSlides(vm.copyRaw);
  const coverInner = vm.coverUrl
    ? `<img src="${esc(vm.coverUrl)}" alt="" crossorigin="anonymous" />`
    : `<div class="sc-cover-txt">${esc(vm.rawTitle.slice(0, 2))}</div>`;

  const paletteClass = `slide-skin-${esc(skin)}`;
  const quoteText = vm.quote || oneLiner || '真正的好书，不是给你标准答案，而是替你推开一扇从未留意过的侧门。';
  const targetText = vm.target || '推荐给偏爱深度阅读、不满足于宏大套话的读者';
  const takeawayText =
    oneLiner || '读完最大的收获，是把曾经习以为常的刻板印象重新放在显微镜下审视了一遍。';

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
          <p class="xhs-book-meta">${esc(vm.bookTitle)} · ${esc(vm.author)} 著</p>
        </div>
        <h3 class="xhs-main-headline" contenteditable="true" spellcheck="false" data-edit-field="momentsTitle">${esc(vm.headline)}</h3>
        <footer class="xhs-foot">
          <span>${esc(vm.authorSig)} · 深读私享</span>
          <span>滑动看核心洞察 →</span>
        </footer>
      </article>

      <!-- Slide 2: Core Reading Angle -->
      <article class="xhs-slide ${paletteClass}" data-slide-index="2">
        <header class="xhs-top">
          <span class="xhs-section-label">初读体感与破壁切口</span>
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

      <!-- Slide 3: Original Book Highlight & Cold Reflection -->
      <article class="xhs-slide ${paletteClass}" data-slide-index="3">
        <header class="xhs-top">
          <span class="xhs-section-label">原书高光与掩卷冷思考</span>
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
          <span>${esc(vm.author)} 著</span>
          <span>03</span>
        </footer>
      </article>

      <!-- Slide 4: Target Readers & 30-Second Bottom Line -->
      <article class="xhs-slide ${paletteClass}" data-slide-index="4">
        <header class="xhs-top">
          <span class="xhs-section-label">一句话底牌与适读人群</span>
          <span class="xhs-folio">04 / 04</span>
        </header>
        <div class="xhs-center-prose">
          <div class="xhs-card-block">
            <div class="xhs-block-title">全书核心底牌</div>
            <p class="xhs-block-text" contenteditable="true" spellcheck="false">${esc(takeawayText)}</p>
          </div>
          <div class="xhs-card-block accent">
            <div class="xhs-block-title">最想推荐给谁读</div>
            <p class="xhs-block-text" contenteditable="true" spellcheck="false" data-edit-field="targetReaders">${esc(targetText)}</p>
          </div>
        </div>
        <footer class="xhs-foot">
          <span contenteditable="true" spellcheck="false" data-edit-field="customAuthor">${esc(vm.authorSig)} · ${esc(vm.dateLabel)} 读毕</span>
          <span>微信读书 · 深读</span>
        </footer>
      </article>
    </div>
  `;
}

// ============================================================================
// 3. INTERACTIVE RECALL FLASHCARDS RENDERER
// ============================================================================
export function renderFlashcardsDeckHtml(cards = [], bookTitle = '') {
  if (!cards.length) {
    return `<div class="flashcards-empty muted">点击「生成读书笔记」后，这里将自动提炼 3 张防遗忘「灵魂自测闪卡」（点击卡片即可翻转揭晓底牌，归档 Obsidian 时自动兼容 Spaced Repetition）。</div>`;
  }
  const cleanBook = String(bookTitle || '').replace(/^[《]|[》]$/g, '');
  const cardsHtml = cards
    .map(
      (c, idx) => `
      <button type="button" class="flashcard-item" data-fc-idx="${idx}" aria-expanded="false">
        <div class="fc-head">
          <span class="fc-badge">灵魂追问 0${idx + 1}</span>
          <span class="fc-book">${esc(cleanBook ? `《${cleanBook}》` : '')}</span>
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
        <p class="fc-deck-sub">先在心里默想 3 秒你的答案，再点击卡片翻开底牌；归档 Obsidian 时自动附带折叠自测框与 <code>#flashcards</code> 双冒号语法。</p>
      </div>
    </div>
    <div class="flashcards-grid">${cardsHtml}</div>
  `;
}

// ============================================================================
// 4. MULTI-BOOK THEME CURATION POSTER RENDERER (@3x Exportable)
// ============================================================================
export function renderThemeCurationPosterHtml(curation, authorSig = '掩卷札记') {
  const books = Array.isArray(curation?.books) ? curation.books : [];
  const dateStr = curation?.createdAt || new Date().toISOString().slice(0, 10);

  const booksHtml = books
    .map((b, idx) => {
      const coverNode = b.proxyCover
        ? `<img src="${esc(b.proxyCover)}" alt="" crossorigin="anonymous" />`
        : `<div class="sc-cover-txt">${esc((b.title || '书').slice(0, 2))}</div>`;
      return `
        <div class="tc-book-row">
          <div class="sc-book-3d tc-book-cover">${coverNode}</div>
          <div class="tc-book-info">
            <div class="tc-book-top">
              <span class="tc-order-pill">${esc(b.orderTag || `0${idx + 1}`)}</span>
              <h4 class="tc-book-name">《${esc(b.title)}》</h4>
              <span class="tc-book-author">${esc(b.author || '')}</span>
            </div>
            <p class="tc-book-takeaway" contenteditable="true" spellcheck="false">${esc(b.takeaway || '')}</p>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div class="tc-poster-head">
      <h3 class="tc-poster-title" contenteditable="true" spellcheck="false">${esc(curation?.themeTitle || '近期深读主题书单')}</h3>
      <p class="tc-poster-meta">私人深读主题书单 · 共 ${books.length} 本横向串讲</p>
      ${
        curation?.coreThread
          ? `<p class="tc-poster-thread" contenteditable="true" spellcheck="false">${esc(curation.coreThread)}</p>`
          : ''
      }
    </div>
    <div class="tc-books-list">${booksHtml}</div>
    <footer class="tc-poster-foot">
      <span>${esc(authorSig)} · ${esc(dateStr)} 整理共读</span>
      <span>微信读书 · 深读私享</span>
    </footer>
  `;
}
