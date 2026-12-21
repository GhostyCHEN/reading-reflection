# Reading Reflection & Ninth Art (`GhostyCHEN/reading-reflection`)

> **深读与声光记忆共创 Agent Skills 套件（附单屏自适应 Web 海报工坊 & Obsidian 第二大脑一键归档）**
>
> 专为解决一个最普遍的文化体验痛点：**刚合上一本书、走出电影放映厅、或放下通关的游戏手柄，胸口有千言万语却堵在嘴边说不出来；想真诚推荐给朋友，又讨厌千篇一律的 AI 八股梗概；半年后再想起来，细节却已模糊。**

兼容 **Claude Code**、**Antigravity**、**Codex**、**Cursor**、**Gemini CLI** 及 `.cc-switch` 等所有支持标准 `SKILL.md` 的 AI Agent 环境。

---

## 本仓库包含两款通用 Skill（按需选用）

| Skill 名称 | 适用范围 | Web 工坊端口 | 推荐人群 |
| :--- | :--- | :---: | :--- |
| **[`ninth-art`](skills/ninth-art/)** *(旗舰三栖版)* | **📚 书籍 + 🎬 影视 + 🎮 游戏**（微信读书 / Trakt × TMDB / 豆瓣 RSS / Steam / PS5 PSN / Switch） | `3457` | 同时看书、观影追剧、玩 PC/主机游戏，希望在 Obsidian 打通**书·影·游跨目录双向图谱** |
| **[`reading-reflection`](skills/reading-reflection/)** *(纯粹读书版)* | **📚 专注微信读书与纸质书** | `3456` | 仅需微信读书书架联动、推书朋友圈海报与全书读书笔记 |

---

## 快速安装

```bash
# 前置（可选）：安装腾讯微信读书官方 Skill
npx skills add Tencent/WeChatReading -g

# 方式 A：安装旗舰「书·影·游」三栖版 ninth-art
npx skills add GhostyCHEN/reading-reflection --skill ninth-art -g

# 方式 B：安装纯粹微信读书版 reading-reflection
npx skills add GhostyCHEN/reading-reflection --skill reading-reflection -g

# 或一次性全局安装两款 Skill
npx skills add GhostyCHEN/reading-reflection -g
```

---

## 核心亮点

### 1. `ninth-art` —— 第九艺术 · 书影游三栖深读与记忆工坊
- **全平台完结记录同步 + 免配置中文直搜**：
  - **📚 书籍**：微信读书网关（自动继承 `WEREAD_API_KEY` 与历史会话）+ 豆瓣「读过」；
  - **🎬 影视**：**Trakt API v2**（公开主页免登录 / 8 位设备码 OAuth）× **TMDB (`zh-CN`)** 高清海报剧照 + **豆瓣 RSS「看过」**（免 Key 拉星级与短评）+ 国内高速免 Key 中文影视检索；
  - **🎮 游戏**：**Steam Web API**（游玩小时数、成就进度 + 免 Key Steam 商店简体中文封面与玩家真实长评/差评痛点）+ **PS5 (`psn-api` NPSSO)**（同步 PS5 游玩时长与白金奖杯完成度）+ **Switch / 主机免 Key 接入**（豆瓣「玩过」同步 + Bangumi 中文游戏库秒搜）。
- **三大媒介 × 十大体裁认知回路**：拒绝拿读书模板硬套电影与游戏——影视聚焦镜头留白、声画调度与散场后劲；游戏聚焦主动交互抉择（Agency）、核心循环（Core Loop）与关卡心流；悬疑推理作品向外严防泄底剧透，向内完整存档真相底牌。
- **媒介自适应海报工坊（6 版式长图 + `3:4` 四张滑动套图）**：单屏 `100dvh` 界面随书/影/游智能切换术语，海报自动嵌入 **3D 书封 / 院线银幕票根 / 游戏通关成就铭牌** 与 `16:9` 宽银幕剧照，支持 `@3x` 超清导出与多平台纯享版复制（微信读书 / 豆瓣 / Letterboxd / Steam 评测 / 小黑盒）。
- **Obsidian 三目录分治 + 全库跨媒介自动 `[[双链]]`**：自动识别本机 `obsidian.json` 主力库，按媒介分归 `读书笔记/`、`观影笔记/`、`游戏笔记/`（生成 `.md` 档案 + 免插件 JSON Canvas 1.0 `.canvas` 白板 + 3 张 `#flashcards` 灵魂自测闪卡 + 分类总表 MOC），并支持把 **「1 本书 + 1 部电影 + 1 款游戏」** 混选生成跨媒介主题策展海报与 MOC。

```bash
# 启动 ninth-art 三栖 Web 工坊（http://127.0.0.1:3457）
bash ~/.agents/skills/ninth-art/scripts/launch-web.sh
```

### 2. `reading-reflection` —— 微信读书 · 掩卷漫谈与推书海报工坊
- 联动微信读书 `finishReading == 1` 最近读完书单，开口前静默拉取全书 Top 20 高赞划线与读者争鸣；
- 三大体裁回路（`历史社科 / 文学叙事 / 实用科普`），SSE 实时流式对话、第一人称推书随笔、6 套独立版式朋友圈书评海报 & `3:4` 滑动套图、五段式记忆唤醒读书笔记、交互式 SVG 思维导图、3 张灵魂自测闪卡与一键归档主力 Obsidian 库。

```bash
# 启动 reading-reflection 读书 Web 工坊（http://127.0.0.1:3456）
bash ~/.agents/skills/reading-reflection/scripts/launch-web.sh
```

---

## 目录结构

```text
reading-reflection/
├── README.md
└── skills/
    ├── ninth-art/            # 旗舰版：书 · 影 · 游 三栖深读共创 Skill & Web 工坊 (port 3457)
    │   ├── SKILL.md
    │   ├── references/
    │   ├── scripts/launch-web.sh
    │   └── web/
    └── reading-reflection/   # 纯粹版：微信读书深读共创 Skill & Web 工坊 (port 3456)
        ├── SKILL.md
        ├── references/
        ├── scripts/launch-web.sh
        └── web/
```

## License

MIT
