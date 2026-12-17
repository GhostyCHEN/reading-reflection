# DESIGN.md — 微信读书 · 深读共创与推书工坊

## Visual Identity & World
Inherits the established WeRead Web (`weread.qq.com`) and WeRead Reader visual language:
- **Brand Accent**: WeRead Azure `#1B88EE` (hover `#1374D0`, soft tint `rgba(27, 136, 238, 0.09)`).
- **Three Reader Surfaces**:
  - **纯白 (`light`)**: `#F3F5F8` shelf canvas, `#FFFFFF` reader sheet, `#1D2129` primary ink.
  - **羊皮纸 (`sepia`)**: `#E7DFCD` warm paper ground, `#F6F0E2` sheet, `#2A221A` warm ink.
  - **夜间 (`dark`)**: `#111317` outer canvas, `#191C22` reader sheet, `#389BFF` luminous blue.
- **Typography**:
  - Literary titles, book quotes, and WeChat Moments share cards: `"Songti SC"`, `"Source Han Serif SC"`, `"Noto Serif CJK SC"`, serif.
  - UI chrome, chat bubbles, and controls: `"PingFang SC"`, `"Hiragino Sans GB"`, system sans-serif; tabular numerals (`tabular-nums`) for reading dates, recommendation scores, and shelf counts.
- **Moments Share Card Templates (6 Bespoke Editorial Layouts, No QR)**:
  - `微信原生` (`weread`): WeRead native crisp white & `#1B88EE` azure.
  - `杂志对开` (`spread`): 680px wide 2-column asymmetric magazine spread.
  - `古籍笺纸` (`guji`): Rice paper `#F6EFE0` with Song woodblock double-border, vertical slip & 4-char cinnabar seal `#A63424`.
  - `撞色海报` (`poster`): Color-blocked dark theater hero with floating horizon cover bridge.
  - `图书档案` (`library`): Vintage library catalog grid table with crimson archive stamp.
  - `流光夜读` (`cinema`): Blurred book-cover aura with frosted dark reading sheet.
- **Recall-First Notes & Interactive SVG Mind Map (`#viewNotes`)**:
  - Sub-mode segmented switch (`文字笔记 | 思维导图`) inside `读书笔记` preserving the strict `100dvh` 4-tab single-screen layout without outer scrollbars.
  - Zero-dependency WeRead-styled SVG Mind Map adapting dynamically across `light`, `sepia`, and `dark` surfaces, with cubic Bézier branch curves, collapsible child count pills, zoom/pan controls, `@3x` PNG export, and zero-plugin Obsidian `.canvas` (JSON Canvas 1.0) & OFM `.md` export.
