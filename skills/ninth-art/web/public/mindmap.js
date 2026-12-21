// Zero-dependency Interactive WeRead SVG Mind Map + Obsidian JSON Canvas 1.0 & OFM Exporters

const BRANCH_PALETTE = [
  { stroke: '#1B88EE', soft: 'rgba(27, 136, 238, 0.12)', canvasColor: '5' },
  { stroke: '#17A05D', soft: 'rgba(23, 160, 93, 0.12)', canvasColor: '4' },
  { stroke: '#D97706', soft: 'rgba(217, 119, 6, 0.12)', canvasColor: '2' },
  { stroke: '#7C3AED', soft: 'rgba(124, 58, 237, 0.12)', canvasColor: '6' },
  { stroke: '#DC4C3E', soft: 'rgba(220, 76, 62, 0.12)', canvasColor: '1' },
];

function stripMdFormatting(str) {
  return String(str || '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`(.+?)`/g, '$1')
    .replace(/^[【\[](.+?)[】\]]$/, '$1')
    .trim();
}

function truncateNodeLabel(str, maxLen = 24) {
  const clean = stripMdFormatting(str);
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

export function parseMindmapTree(bookTitle, mindmapMd = '', fallbackNotesMd = '') {
  const cleanBook = String(bookTitle || '全书导图').replace(/^[《]|[》]$/g, '');
  const root = {
    id: 'root',
    label: `《${cleanBook}》`,
    depth: 0,
    branchIdx: 0,
    children: [],
  };

  let nodeSeq = 1;
  const source = (mindmapMd || '').trim();

  if (source) {
    const lines = source.split('\n');
    let currentL1 = null;
    let currentL2 = null;

    for (const rawLine of lines) {
      if (!rawLine.trim()) continue;
      const h1 = rawLine.match(/^#\s+(.+)/);
      if (h1) {
        root.label = truncateNodeLabel(h1[1], 22);
        continue;
      }
      const h2 = rawLine.match(/^#{2,3}\s+(.+)/);
      if (h2) {
        const bIdx = root.children.length % BRANCH_PALETTE.length;
        currentL1 = {
          id: `n-${nodeSeq++}`,
          label: truncateNodeLabel(h2[1], 18),
          depth: 1,
          branchIdx: bIdx,
          children: [],
        };
        root.children.push(currentL1);
        currentL2 = null;
        continue;
      }
      const bullet = rawLine.match(/^(\s*)[-*•]\s+(.+)/);
      if (bullet) {
        const indent = bullet[1].length;
        const text = truncateNodeLabel(bullet[2], 22);
        if (!text) continue;
        if (!currentL1) {
          const bIdx = root.children.length % BRANCH_PALETTE.length;
          currentL1 = {
            id: `n-${nodeSeq++}`,
            label: text,
            depth: 1,
            branchIdx: bIdx,
            children: [],
          };
          root.children.push(currentL1);
          currentL2 = null;
        } else if (indent >= 2 && currentL2) {
          currentL2.children.push({
            id: `n-${nodeSeq++}`,
            label: text,
            depth: 3,
            branchIdx: currentL1.branchIdx,
            children: [],
          });
        } else {
          currentL2 = {
            id: `n-${nodeSeq++}`,
            label: text,
            depth: 2,
            branchIdx: currentL1.branchIdx,
            children: [],
          };
          currentL1.children.push(currentL2);
        }
      }
    }
  }

  // Fallback: derive concise mind map from structured notesMarkdown if mindmapMd is empty
  if (root.children.length === 0 && fallbackNotesMd) {
    const lines = fallbackNotesMd.split('\n');
    let currentL1 = null;
    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed) continue;
      const h3 = trimmed.match(/^#{2,4}\s*(?:[一二三四五六\d]+[、.．]\s*)?(.+)/);
      if (h3) {
        const bIdx = root.children.length % BRANCH_PALETTE.length;
        const shortHeading = h3[1].replace(/[（(].*?[）)]/g, '').trim();
        currentL1 = {
          id: `n-${nodeSeq++}`,
          label: truncateNodeLabel(shortHeading, 16),
          depth: 1,
          branchIdx: bIdx,
          children: [],
        };
        root.children.push(currentL1);
        continue;
      }
      const bMatch = trimmed.match(/^[-*•]\s+(.+)/);
      if (bMatch && currentL1) {
        const body = bMatch[1];
        const boldPair = body.match(/^\*\*[【\[](.+?)[】\]]\*\*[：:]\s*(.+)/) ||
                         body.match(/^\*\*(.+?)\*\*[：:]\s*(.+)/);
        if (boldPair) {
          const l2 = {
            id: `n-${nodeSeq++}`,
            label: truncateNodeLabel(boldPair[1], 16),
            depth: 2,
            branchIdx: currentL1.branchIdx,
            children: [],
          };
          const firstClause = boldPair[2].split(/[；;。！!]/)[0].trim();
          if (firstClause) {
            l2.children.push({
              id: `n-${nodeSeq++}`,
              label: truncateNodeLabel(firstClause, 20),
              depth: 3,
              branchIdx: currentL1.branchIdx,
              children: [],
            });
          }
          currentL1.children.push(l2);
        } else {
          currentL1.children.push({
            id: `n-${nodeSeq++}`,
            label: truncateNodeLabel(body.split(/[；;。]/)[0], 20),
            depth: 2,
            branchIdx: currentL1.branchIdx,
            children: [],
          });
        }
      }
    }
  }

  return root;
}

function estimateTextWidth(str, fontSize) {
  let w = 0;
  for (const ch of String(str || '')) {
    w += ch.charCodeAt(0) > 255 ? fontSize * 1.02 : fontSize * 0.58;
  }
  return Math.ceil(w);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function createSvgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

export function createMindmapController(stageEl) {
  let currentTree = null;
  const collapsedIds = new Set();
  let scale = 1;
  let panX = 32;
  let panY = 32;
  let isDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let lastBounds = { width: 800, height: 460 };

  const svg = createSvgEl('svg', {
    class: 'mindmap-svg',
    width: '100%',
    height: '100%',
  });
  const viewportG = createSvgEl('g', { class: 'mindmap-viewport' });
  const edgesG = createSvgEl('g', { class: 'mindmap-edges' });
  const nodesG = createSvgEl('g', { class: 'mindmap-nodes' });
  viewportG.appendChild(edgesG);
  viewportG.appendChild(nodesG);
  svg.appendChild(viewportG);
  stageEl.innerHTML = '';
  stageEl.appendChild(svg);

  function applyTransform() {
    viewportG.setAttribute('transform', `translate(${panX}, ${panY}) scale(${scale})`);
  }

  function layoutTree(root) {
    const LEVEL_GAP_X = 56;
    const LEAF_GAP_Y = 14;
    const BRANCH_GAP_Y = 24;

    function prepare(node) {
      const fontSize = node.depth === 0 ? 15 : node.depth === 1 ? 13.5 : 12.5;
      const padX = node.depth === 0 ? 18 : 13;
      const height = node.depth === 0 ? 40 : node.depth === 1 ? 33 : 29;
      const hasToggle = node.depth > 0 && node.children.length > 0;
      const toggleExtra = hasToggle ? 20 : 0;
      const width = Math.max(76, estimateTextWidth(node.label, fontSize) + padX * 2 + toggleExtra);

      const isCollapsed = collapsedIds.has(node.id);
      const visibleChildren = isCollapsed ? [] : node.children.map(prepare);

      let subtreeHeight = height;
      if (visibleChildren.length > 0) {
        const gap = node.depth === 0 ? BRANCH_GAP_Y : LEAF_GAP_Y;
        subtreeHeight = visibleChildren.reduce((acc, c) => acc + c.subtreeHeight, 0) +
          gap * (visibleChildren.length - 1);
        subtreeHeight = Math.max(height, subtreeHeight);
      }

      return {
        raw: node,
        id: node.id,
        label: node.label,
        depth: node.depth,
        branchIdx: node.branchIdx,
        fontSize,
        width,
        height,
        subtreeHeight,
        totalChildCount: node.children.length,
        isCollapsed,
        children: visibleChildren,
        x: 0,
        y: 0,
      };
    }

    const laidRoot = prepare(root);

    function assignCoords(n, x, topY) {
      n.x = x;
      n.y = topY + (n.subtreeHeight - n.height) / 2;

      if (n.children.length > 0) {
        const gap = n.depth === 0 ? BRANCH_GAP_Y : LEAF_GAP_Y;
        const childrenSpan =
          n.children.reduce((acc, c) => acc + c.subtreeHeight, 0) +
          gap * (n.children.length - 1);
        let curY = topY + (n.subtreeHeight - childrenSpan) / 2;
        const childX = x + n.width + LEVEL_GAP_X;
        for (const child of n.children) {
          assignCoords(child, childX, curY);
          curY += child.subtreeHeight + gap;
        }
      }
    }

    assignCoords(laidRoot, 0, 0);

    let maxX = 0;
    let maxY = 0;
    function measureBounds(n) {
      maxX = Math.max(maxX, n.x + n.width);
      maxY = Math.max(maxY, n.y + n.height);
      n.children.forEach(measureBounds);
    }
    measureBounds(laidRoot);
    lastBounds = { width: Math.max(320, maxX), height: Math.max(200, maxY) };
    return laidRoot;
  }

  function draw() {
    if (!currentTree) return;
    edgesG.innerHTML = '';
    nodesG.innerHTML = '';

    const theme = document.documentElement.getAttribute('data-theme') || 'light';
    const isDark = theme === 'dark';
    const isSepia = theme === 'sepia';
    const cardFill = isDark ? '#232730' : isSepia ? '#FBF6EA' : '#FFFFFF';
    const cardBorder = isDark ? '#363C49' : isSepia ? '#D8CEB8' : '#E2E7EF';
    const inkColor = isDark ? '#ECEFF4' : isSepia ? '#2A221A' : '#1D2129';

    const laidRoot = layoutTree(currentTree);

    function walk(n) {
      const palette = BRANCH_PALETTE[n.branchIdx % BRANCH_PALETTE.length];

      // Draw edges to visible children
      for (const child of n.children) {
        const cPal = BRANCH_PALETTE[child.branchIdx % BRANCH_PALETTE.length];
        const x1 = n.x + n.width;
        const y1 = n.y + n.height / 2;
        const x2 = child.x;
        const y2 = child.y + child.height / 2;
        const mx = x1 + (x2 - x1) * 0.48;
        const path = createSvgEl('path', {
          d: `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`,
          fill: 'none',
          stroke: cPal.stroke,
          'stroke-width': child.depth === 1 ? '2.2' : '1.65',
          'stroke-opacity': isDark ? '0.82' : '0.72',
          'stroke-linecap': 'round',
        });
        edgesG.appendChild(path);
      }

      // Draw node group
      const g = createSvgEl('g', {
        class: `mm-node depth-${n.depth}`,
        transform: `translate(${n.x}, ${n.y})`,
      });

      const isRoot = n.depth === 0;
      const isL1 = n.depth === 1;
      const fill = isRoot ? '#1B88EE' : isL1 ? palette.soft : cardFill;
      const stroke = isRoot ? '#1B88EE' : isL1 ? palette.stroke : cardBorder;
      const textFill = isRoot ? '#FFFFFF' : inkColor;

      const rect = createSvgEl('rect', {
        width: n.width,
        height: n.height,
        rx: isRoot ? 11 : 8,
        fill,
        stroke,
        'stroke-width': isRoot || isL1 ? '1.5' : '1',
      });
      g.appendChild(rect);

      const textEl = createSvgEl('text', {
        x: isRoot ? 18 : 13,
        y: n.height / 2,
        'dominant-baseline': 'central',
        fill: textFill,
        'font-size': n.fontSize,
        'font-weight': isRoot || isL1 ? '600' : '400',
        'font-family': '"PingFang SC", "Hiragino Sans GB", -apple-system, sans-serif',
      });
      textEl.textContent = n.label;
      g.appendChild(textEl);

      // Collapse/expand indicator for branch nodes
      if (n.depth > 0 && n.totalChildCount > 0) {
        g.style.cursor = 'pointer';
        const cx = n.width - 13;
        const cy = n.height / 2;
        const badgeCircle = createSvgEl('circle', {
          cx,
          cy,
          r: 7.5,
          fill: n.isCollapsed ? palette.stroke : 'transparent',
          stroke: palette.stroke,
          'stroke-width': '1.25',
        });
        g.appendChild(badgeCircle);

        const badgeTxt = createSvgEl('text', {
          x: cx,
          y: cy,
          'text-anchor': 'middle',
          'dominant-baseline': 'central',
          fill: n.isCollapsed ? '#FFFFFF' : palette.stroke,
          'font-size': n.isCollapsed ? '9.5' : '11',
          'font-weight': '700',
        });
        badgeTxt.textContent = n.isCollapsed ? String(n.totalChildCount) : '−';
        g.appendChild(badgeTxt);

        g.addEventListener('click', (e) => {
          e.stopPropagation();
          if (collapsedIds.has(n.id)) {
            collapsedIds.delete(n.id);
          } else {
            collapsedIds.add(n.id);
          }
          draw();
        });
      }

      nodesG.appendChild(g);
      n.children.forEach(walk);
    }

    walk(laidRoot);
    applyTransform();
  }

  function fitToView() {
    const rect = stageEl.getBoundingClientRect();
    const availW = Math.max(300, rect.width - 48);
    const availH = Math.max(220, rect.height - 48);
    const fitScale = Math.min(1.12, availW / lastBounds.width, availH / lastBounds.height);
    scale = Math.max(0.42, Number(fitScale.toFixed(3)));
    panX = Math.round((rect.width - lastBounds.width * scale) / 2);
    panY = Math.round((rect.height - lastBounds.height * scale) / 2);
    applyTransform();
  }

  // Pan & Wheel Zoom bindings
  svg.addEventListener('mousedown', (e) => {
    if (e.target.closest('.mm-node')) return;
    isDragging = true;
    dragStartX = e.clientX - panX;
    dragStartY = e.clientY - panY;
    svg.style.cursor = 'grabbing';
  });

  window.addEventListener('mousemove', (e) => {
    if (!isDragging) return;
    panX = e.clientX - dragStartX;
    panY = e.clientY - dragStartY;
    applyTransform();
  });

  window.addEventListener('mouseup', () => {
    if (isDragging) {
      isDragging = false;
      svg.style.cursor = 'grab';
    }
  });

  svg.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.1 : 0.91;
      const nextScale = Math.min(2.4, Math.max(0.38, scale * factor));
      const rect = svg.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      panX = mx - ((mx - panX) / scale) * nextScale;
      panY = my - ((my - panY) / scale) * nextScale;
      scale = nextScale;
      applyTransform();
    },
    { passive: false }
  );

  async function exportPngDataUrl() {
    if (!currentTree) return '';
    const theme = document.documentElement.getAttribute('data-theme') || 'light';
    const bg = theme === 'dark' ? '#191C22' : theme === 'sepia' ? '#F6F0E2' : '#FFFFFF';
    const pad = 44;
    const outW = lastBounds.width + pad * 2;
    const outH = lastBounds.height + pad * 2;

    const cloneSvg = svg.cloneNode(true);
    cloneSvg.setAttribute('xmlns', SVG_NS);
    cloneSvg.setAttribute('width', String(outW));
    cloneSvg.setAttribute('height', String(outH));
    cloneSvg.setAttribute('viewBox', `0 0 ${outW} ${outH}`);

    const bgRect = createSvgEl('rect', {
      x: 0,
      y: 0,
      width: outW,
      height: outH,
      fill: bg,
    });
    cloneSvg.insertBefore(bgRect, cloneSvg.firstChild);
    const vp = cloneSvg.querySelector('.mindmap-viewport');
    if (vp) vp.setAttribute('transform', `translate(${pad}, ${pad}) scale(1)`);

    const xml = new XMLSerializer().serializeToString(cloneSvg);
    const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;

    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = reject;
      img.src = svgUrl;
    });

    const dpr = 3;
    const canvas = document.createElement('canvas');
    canvas.width = outW * dpr;
    canvas.height = outH * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, 0, 0, outW, outH);
    return canvas.toDataURL('image/png');
  }

  return {
    setTree(tree, autoFit = true) {
      currentTree = tree;
      draw();
      if (autoFit) {
        requestAnimationFrame(() => fitToView());
      }
    },
    redraw() {
      draw();
    },
    fitToView,
    zoomIn() {
      scale = Math.min(2.4, scale * 1.18);
      applyTransform();
    },
    zoomOut() {
      scale = Math.max(0.38, scale / 1.18);
      applyTransform();
    },
    expandAll() {
      collapsedIds.clear();
      draw();
      fitToView();
    },
    exportPngDataUrl,
  };
}

// ============================================================================
// OBSIDIAN JSON CANVAS 1.0 EXPORTER (`.canvas`) — Zero-Plugin Native Whiteboard
// ============================================================================
function makeHex16(used) {
  const hex = '0123456789abcdef';
  while (true) {
    let id = '';
    for (let i = 0; i < 16; i++) {
      id += hex[Math.floor(Math.random() * 16)];
    }
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
}

function snap20(val) {
  return Math.round(val / 20) * 20;
}

export function injectObsidianWikilinks(
  text,
  currentWorkTitle,
  shelfTitles = [],
  vaultLinkMap = {}
) {
  let out = String(text || '');
  const curClean = String(currentWorkTitle || '')
    .replace(/^[《]|[》]$/g, '')
    .split(/[（(：:]/)[0]
    .trim();

  const allCandidates = new Set([
    ...shelfTitles.map((t) => String(t || '').replace(/^[《]|[》]$/g, '').split(/[（(：:]/)[0].trim()),
    ...Object.keys(vaultLinkMap || {}),
  ]);

  // Sort longer titles first so specific titles match before substrings
  const sorted = Array.from(allCandidates)
    .filter((t) => t.length >= 2 && t !== curClean)
    .sort((a, b) => b.length - a.length);

  for (const title of sorted) {
    const exactTarget = vaultLinkMap?.[title];
    const replacement = exactTarget ? `[[${exactTarget}|《${title}》]]` : `[[${title}]]`;
    out = out.replaceAll(`《${title}》`, replacement);
  }
  return out;
}

export function buildObsidianJsonCanvas(
  tree,
  bookMeta = {},
  notesObj = {},
  shelfTitles = [],
  options = {}
) {
  const usedIds = new Set();
  const nodes = [];
  const edges = [];

  const GAP_Y = 40;
  const BRANCH_GAP_Y = 60;
  const COL_X = [0, 420, 740, 1080];

  function measureCanvasSubtree(n) {
    const isRoot = n.depth === 0;
    const width = isRoot ? 340 : n.depth === 1 ? 230 : 260;
    const navLinks = [];
    if (isRoot && options.linkNoteName) {
      navLinks.push(`[[${options.linkNoteName}|全书读书笔记]]`);
    }
    if (isRoot && options.linkEssayName) {
      navLinks.push(`[[${options.linkEssayName}|个人读后感]]`);
    }
    const navSuffix = navLinks.length ? `\n\n${navLinks.join(' · ')}` : '';
    const textBody = isRoot
      ? `# ${n.label}\n\n${notesObj.oneLiner ? notesObj.oneLiner.slice(0, 95) : `${bookMeta.author || ''} 著`}${navSuffix}`
      : n.depth === 1
        ? `### ${n.label}`
        : injectObsidianWikilinks(n.label, bookMeta.title, shelfTitles);
    const height = isRoot ? (navSuffix ? 190 : 160) : textBody.length > 18 ? 90 : 72;

    const kids = n.children.map(measureCanvasSubtree);
    let spanH = height;
    if (kids.length > 0) {
      const gap = isRoot ? BRANCH_GAP_Y : GAP_Y;
      const kidsSum = kids.reduce((acc, c) => acc + c.spanH, 0) + gap * (kids.length - 1);
      spanH = Math.max(height, kidsSum);
    }

    return {
      canvasId: makeHex16(usedIds),
      depth: n.depth,
      branchIdx: n.branchIdx,
      width,
      height,
      spanH,
      text: textBody,
      children: kids,
    };
  }

  const rootLayout = measureCanvasSubtree(tree);

  function emitCanvasNodes(n, topY) {
    const x = COL_X[Math.min(n.depth, COL_X.length - 1)];
    const y = snap20(topY + (n.spanH - n.height) / 2);
    const pal = BRANCH_PALETTE[n.branchIdx % BRANCH_PALETTE.length];

    const nodePayload = {
      id: n.canvasId,
      type: 'text',
      x,
      y,
      width: n.width,
      height: n.height,
      color: n.depth === 0 ? '5' : pal.canvasColor,
      text: n.text,
    };
    nodes.push(nodePayload);

    if (n.children.length > 0) {
      const gap = n.depth === 0 ? BRANCH_GAP_Y : GAP_Y;
      const kidsSpan =
        n.children.reduce((acc, c) => acc + c.spanH, 0) + gap * (n.children.length - 1);
      let curY = topY + (n.spanH - kidsSpan) / 2;
      for (const child of n.children) {
        emitCanvasNodes(child, curY);
        const cPal = BRANCH_PALETTE[child.branchIdx % BRANCH_PALETTE.length];
        edges.push({
          id: makeHex16(usedIds),
          fromNode: n.canvasId,
          fromSide: 'right',
          toNode: child.canvasId,
          toSide: 'left',
          toEnd: 'arrow',
          color: cPal.canvasColor,
        });
        curY += child.spanH + gap;
      }
    }
  }

  emitCanvasNodes(rootLayout, -Math.round(rootLayout.spanH / 2));
  return JSON.stringify({ nodes, edges }, null, 2);
}

// ============================================================================
// OBSIDIAN FLAVORED MARKDOWN EXPORTER (`.md`) — Frontmatter + Callout + Mermaid
// ============================================================================
function buildMermaidMindmapBlock(tree) {
  const safeMermaid = (s) =>
    String(s || '')
      .replace(/[()[\]{}"'`]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  const lines = ['```mermaid', 'mindmap', `  root((${safeMermaid(tree.label)}))`];
  for (const l1 of tree.children) {
    lines.push(`    ${safeMermaid(l1.label)}`);
    for (const l2 of l1.children) {
      lines.push(`      ${safeMermaid(l2.label)}`);
      for (const l3 of l2.children) {
        lines.push(`        ${safeMermaid(l3.label)}`);
      }
    }
  }
  lines.push('```');
  return lines.join('\n');
}

export function resolveBookFlashcards(bookTitle, notesObj = {}) {
  const cleanBook = String(bookTitle || '本书').replace(/^[《]|[》]$/g, '');
  if (Array.isArray(notesObj?.flashcards) && notesObj.flashcards.length > 0) {
    return notesObj.flashcards.filter((c) => c && c.q && c.a).slice(0, 5);
  }
  if (notesObj?.flashcardsRaw) {
    const parsed = String(notesObj.flashcardsRaw)
      .split('\n')
      .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
      .filter((l) => l.includes('||'))
      .map((l) => {
        const [qPart, ...aRest] = l.split('||');
        const q = qPart.replace(/^(?:Q|问|问题)[：:\s]*/i, '').trim();
        const a = aRest.join('||').replace(/^(?:A|答|答案)[：:\s]*/i, '').trim();
        return q && a ? { q, a } : null;
      })
      .filter(Boolean);
    if (parsed.length > 0) return parsed.slice(0, 5);
  }

  // Fallback: derive up to 3 high-signal recall cards from existing notes structure
  const derived = [];
  if (notesObj?.coreQuestion && notesObj?.oneLiner) {
    derived.push({
      q: notesObj.coreQuestion,
      a: notesObj.oneLiner,
    });
  }
  const md = String(notesObj?.notesMarkdown || '');
  const boldBullets = [...md.matchAll(/^[-*]\s+\*\*【?([^】*]{3,28})】?\*\*[：:]\s*(.+)$/gm)];
  for (const m of boldBullets) {
    if (derived.length >= 3) break;
    derived.push({
      q: `《${cleanBook}》中的「${m[1].trim()}」背后揭示了什么关键细节或深意？`,
      a: m[2].replace(/\*\*(.+?)\*\*/g, '$1').trim(),
    });
  }
  return derived.slice(0, 3);
}

export function buildObsidianMarkdown({
  bookMeta = {},
  notesObj = {},
  reflectionObj = null,
  prepHighlights = null,
  tree,
  shelfTitles = [],
  vaultLinkMap = {},
  includeCanvasEmbed = false,
  separateEssayLink = '',
  wereadRawLink = '',
  mocLink = '',
}) {
  const mType = bookMeta.mediaType || 'book';
  const noteKindLabel =
    mType === 'screen' ? '拉片档案' : mType === 'game' ? '通关档案' : '读书笔记';
  const tagPrimary =
    mType === 'screen' ? '观影笔记' : mType === 'game' ? '游戏笔记' : '读书笔记';
  const creatorKey =
    mType === 'screen' ? 'director' : mType === 'game' ? 'developer' : 'author';
  const creatorVal = String(bookMeta.creator || bookMeta.author || '').replace(/"/g, '\\"');

  const cleanTitle = String(bookMeta.title || noteKindLabel)
    .replace(/^[《]|[》]$/g, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .trim();
  const today = new Date().toISOString().slice(0, 10);
  const finishDate = bookMeta.finishedDate || today;
  const genreTag = bookMeta.genreLabel || '第九艺术';
  const coverUrl = String(bookMeta.cover || '').startsWith('http') ? bookMeta.cover : '';

  const fmLines = [
    '---',
    `doc_type: ninth-art-${mType}-notes`,
    `media_type: ${mType}`,
    bookMeta.itemId ? `item_id: "${String(bookMeta.itemId).replace(/"/g, '\\"')}"` : '',
    `title: "${cleanTitle.replace(/"/g, '\\"')}"`,
    `${creatorKey}: "${creatorVal}"`,
    bookMeta.year ? `year: "${bookMeta.year}"` : '',
    bookMeta.platform ? `platform: "${String(bookMeta.platform).replace(/"/g, '\\"')}"` : '',
    bookMeta.playtimeHours ? `playtime_hours: ${bookMeta.playtimeHours}` : '',
    bookMeta.trophyProgress ? `trophy_progress: "${bookMeta.trophyProgress}"` : '',
    bookMeta.imdbId ? `imdb_id: "${bookMeta.imdbId}"` : '',
    bookMeta.tmdbId ? `tmdb_id: "${bookMeta.tmdbId}"` : '',
    bookMeta.myRating ? `my_rating: "${String(bookMeta.myRating).replace(/"/g, '\\"')}"` : '',
    coverUrl ? `cover: "${coverUrl}"` : '',
    `category: "${String(bookMeta.category || genreTag).replace(/"/g, '\\"')}"`,
    `genre: "${genreTag}"`,
    `finished_date: ${finishDate}`,
    `archived_date: ${today}`,
    'tags:',
    `  - ${tagPrimary}`,
    '  - 第九艺术',
    `  - ${genreTag}`,
    '---',
    '',
  ].filter(Boolean);

  const hubLinks = [];
  if (mocLink) hubLinks.push(`[[${mocLink}|${tagPrimary}总表]]`);
  if (includeCanvasEmbed) hubLinks.push(`[[${cleanTitle}-思维导图.canvas|思维导图白板]]`);
  if (separateEssayLink) hubLinks.push(`[[${separateEssayLink}|第一人称深度评论]]`);
  if (wereadRawLink) hubLinks.push(`[[${wereadRawLink}|微信读书原书划线档]]`);
  const slotToken =
    mType === 'book' && !wereadRawLink && includeCanvasEmbed
      ? '<!-- WEREAD_RAW_LINK_SLOT -->'
      : '';
  const hubLine =
    hubLinks.length || slotToken
      ? `> - **关联知识节点**：${hubLinks.join(' · ')}${slotToken}`
      : '';

  const calloutLines = [`> [!abstract] 三十秒${noteKindLabel}速览`];
  if (coverUrl) {
    calloutLines.push(`> - ![${cleanTitle}|140](${coverUrl})`);
  }
  if (notesObj.coreQuestion) {
    calloutLines.push(`> - **核心母题**：${notesObj.coreQuestion}`);
  }
  if (notesObj.oneLiner) {
    calloutLines.push(`> - **一句话底牌**：${notesObj.oneLiner}`);
  }
  if (hubLine) {
    calloutLines.push(hubLine);
  }

  const mermaidSection = tree
    ? `\n> [!info]+ 结构思维导图（Obsidian 原生 Mermaid 预览）\n${buildMermaidMindmapBlock(tree)
        .split('\n')
        .map((l) => `> ${l}`)
        .join('\n')}\n`
    : '';

  const canvasEmbedLine = includeCanvasEmbed
    ? `\n## 思维导图白板\n\n![[${cleanTitle}-思维导图.canvas]]\n`
    : '';

  const linkedNotesBody = notesObj.notesMarkdown
    ? injectObsidianWikilinks(notesObj.notesMarkdown, cleanTitle, shelfTitles, vaultLinkMap)
    : '*（暂未生成结构化档案，可在工坊中一键生成后再次归档更新）*';

  let highlightsAppendix = '';
  const myThoughts = prepHighlights?.myThoughts || [];
  const myHl = prepHighlights?.myHighlights || [];
  const popHl = (prepHighlights?.popularHighlights || []).slice(0, 6);
  if (myThoughts.length || myHl.length || popHl.length) {
    const hlLines = ['\n> [!quote]- 高光切片与私人批注'];
    for (const t of myThoughts.slice(0, 8)) {
      hlLines.push(
        `> - **个人记录**${t.chapter ? `（${t.chapter}）` : ''}：${t.content}${
          t.abstract ? ` —— *“${t.abstract}”*` : ''
        }`
      );
    }
    for (const m of myHl.slice(0, 8)) {
      hlLines.push(`> - **私藏划线**${m.chapter ? `（${m.chapter}）` : ''}：“${m.text}”`);
    }
    for (const p of popHl) {
      hlLines.push(`> - **${p.chapter || '高共鸣'}**：“${p.text}”`);
    }
    highlightsAppendix = `${hlLines.join('\n')}\n`;
  }

  const flashcards = resolveBookFlashcards(cleanTitle, notesObj);
  let flashcardsAppendix = '';
  if (flashcards.length > 0) {
    const fcLines = [
      '\n## 灵魂自测闪卡（半年防遗忘 · 兼容 Spaced Repetition）',
      '',
      '#flashcards',
      '',
    ];
    flashcards.forEach((fc, idx) => {
      fcLines.push(`> [!question]- 自测追问 ${idx + 1}：${fc.q}`);
      fcLines.push(
        `> ${injectObsidianWikilinks(fc.a, cleanTitle, shelfTitles, vaultLinkMap)}`
      );
      fcLines.push('');
      fcLines.push(`${fc.q} :: ${fc.a.replace(/\n+/g, ' ')}`);
      fcLines.push('');
    });
    flashcardsAppendix = fcLines.join('\n');
  }

  const reflectionAppendix =
    !separateEssayLink && reflectionObj?.essayMarkdown
      ? `\n---\n\n## 附：我的第一人称评论\n\n### ${reflectionObj.essayTitle || ''}\n\n${injectObsidianWikilinks(
          reflectionObj.essayMarkdown,
          cleanTitle,
          shelfTitles,
          vaultLinkMap
        )}\n`
      : '';

  return `${fmLines.join('\n')}\n# 《${cleanTitle}》${noteKindLabel}\n\n${calloutLines.join('\n')}\n${canvasEmbedLine}${mermaidSection}\n${linkedNotesBody}\n${flashcardsAppendix}${highlightsAppendix}${reflectionAppendix}`;
}

export function buildObsidianEssayMarkdown({
  bookMeta = {},
  reflectionObj = {},
  shelfTitles = [],
  vaultLinkMap = {},
  noteLink = '',
  canvasLink = '',
  wereadRawLink = '',
  mocLink = '',
}) {
  const mType = bookMeta.mediaType || 'book';
  const essayKindLabel =
    mType === 'screen' ? '个人影评' : mType === 'game' ? '个人游评' : '读后感';
  const cleanTitle = String(bookMeta.title || essayKindLabel)
    .replace(/^[《]|[》]$/g, '')
    .replace(/[\\/:*?"<>|]/g, '')
    .trim();
  const today = new Date().toISOString().slice(0, 10);
  const finishDate = bookMeta.finishedDate || today;
  const genreTag = bookMeta.genreLabel || '第九艺术';
  const coverUrl = String(bookMeta.cover || '').startsWith('http') ? bookMeta.cover : '';

  const fmLines = [
    '---',
    `doc_type: ninth-art-${mType}-essay`,
    `media_type: ${mType}`,
    `title: "${(reflectionObj.essayTitle || `评《${cleanTitle}》`).replace(/"/g, '\\"')}"`,
    `work: "${cleanTitle.replace(/"/g, '\\"')}"`,
    `creator: "${String(bookMeta.creator || bookMeta.author || '').replace(/"/g, '\\"')}"`,
    coverUrl ? `cover: "${coverUrl}"` : '',
    `genre: "${genreTag}"`,
    `recommend: "${String(reflectionObj.recommendBadge || '强烈推荐').replace(/"/g, '\\"')}"`,
    `finished_date: ${finishDate}`,
    `archived_date: ${today}`,
    'tags:',
    `  - ${essayKindLabel}`,
    '  - 第九艺术',
    `  - ${genreTag}`,
    '---',
    '',
  ].filter(Boolean);

  const navLinks = [];
  if (mocLink) navLinks.push(`[[${mocLink}|总表索引]]`);
  if (noteLink) navLinks.push(`[[${noteLink}|记忆唤醒档案]]`);
  if (canvasLink) navLinks.push(`[[${canvasLink}|思维导图白板]]`);
  if (wereadRawLink) navLinks.push(`[[${wereadRawLink}|微信读书原书划线档]]`);
  const essaySlot =
    mType === 'book' && !wereadRawLink && noteLink ? '<!-- WEREAD_RAW_LINK_SLOT -->' : '';

  const momentsCallout = ['> [!tip] 分享海报短评与适读/适玩画像'];
  if (reflectionObj.momentsTitle) {
    momentsCallout.push(`> **${reflectionObj.momentsTitle}**`);
  }
  if (reflectionObj.momentsCopy) {
    for (const p of String(reflectionObj.momentsCopy).split(/\n+/).filter(Boolean)) {
      momentsCallout.push(`> ${p.trim()}`);
    }
  }
  if (reflectionObj.momentsQuote) {
    momentsCallout.push(`> \n> *摘录：“${reflectionObj.momentsQuote}”*`);
  }
  if (reflectionObj.targetReaders) {
    momentsCallout.push(`> - **推荐给**：${reflectionObj.targetReaders}`);
  }
  if (navLinks.length || essaySlot) {
    momentsCallout.push(`> - **关联知识节点**：${navLinks.join(' · ')}${essaySlot}`);
  }

  const body = injectObsidianWikilinks(
    reflectionObj.essayMarkdown || '',
    cleanTitle,
    shelfTitles,
    vaultLinkMap
  );

  return `${fmLines.join('\n')}\n# ${reflectionObj.essayTitle || `评《${cleanTitle}》`}\n\n${momentsCallout.join('\n')}\n\n${body}\n`;
}
