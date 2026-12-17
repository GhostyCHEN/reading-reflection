# Reading Reflection (`reading-reflection`)

> **微信读书联动 · 掩卷漫谈深读共创 Skill + 微信读书风 Web 推书海报工坊**
>
> 专为解决一个最常见的阅读痛点：**刚合上一本书，胸口有千言万语，却堵在嘴边说不出来；想把这份好推荐给朋友，又不想写出千篇一律的 AI 内容梗概。**

兼容 **Claude Code**、**Antigravity**、**Codex**、**Cursor**、**Gemini CLI** 及 `.cc-switch` 等所有支持标准 `SKILL.md` 的 AI Agent 环境。

---

## 核心特性

1. **联动微信读书「最近刚读完」书单**
   - 协同腾讯官方 [`Tencent/WeChatReading`](https://github.com/Tencent/WeChatReading)（`weread-skills`），严格过滤书架中 `finishReading == 1` 的最近读完书籍（同样兼容纸质书与无 API Key 的离线共读）。
2. **开口前「静默深度备课」**
   - 发起第一轮探讨前，自动拉取全书 **Top 20 大众高赞热门划线**、正反读者争鸣与你个人的私藏划线/想法，拒绝空泛发问。
3. **「掩卷漫谈」替代「师生审问」**
   - 严禁“这本书讲了什么 / 你学到了哪三点”式考问；每次带着书内具体切口与感受光谱抛砖引玉，通过**嘴替显影 + 纵向批判深挖 + 横向跨书旁征博引**，催化出只属于你的独家视角。
4. **100% 第一人称推书读后感 + 严格去 AI 腔**
   - 站在用户第一人称（“我”）产出 **850~1500 字深度推荐向随笔** 与 **150 字朋友圈安利短文案**，内置反八股/反排比红线清单。
5. **拼图式盘书 &「记忆唤醒型」全书读书笔记（一眼重放全书）**
   - 支持切换至「盘全书脉络」一起梳理回顾整本书，产出遵循线索唤醒结构的五段式笔记（**30 秒速览底牌 + 3~4 幕演进骨架 + 关键人物/核心概念速查 + 具象画面记忆锚点 + 原书金句与我的批注**），半年后翻看也能在 2 分钟内完整唤回全书记忆。
6. **内置微信读书风 Web 交互工作台（100dvh 单屏 · SSE 实时流式输出）**
   - 支持在线修改与验证 `WEREAD_API_KEY`、三态阅读器主题（`纯白` / `羊皮纸` / `夜间`）、SSE 流式对话与实时铺文；
   - 内置 **6 套完全独立版式的朋友圈书评海报**（`微信原生` / `杂志对开` / `古籍笺纸` / `撞色海报` / `图书档案` / `流光夜读`），支持卡片上直点直改文字与 `@3x` 超清 PNG 一键下载。

---

## 快速安装

```bash
# 1. 安装前置微信读书官方 Skill
npx skills add Tencent/WeChatReading -g

# 2. 全局安装本 Skill（含 Web 交互工作台）
npx skills add GhostyCHEN/reading-reflection -g
```

### 配置微信读书 API Key（可选）

```bash
export WEREAD_API_KEY="wrk-你的微信读书密钥"
```
> 也可在启动 Web 工作台后，直接点击页面右上角 **「API Key」** 在线填入并一键校验保存。

---

## 使用方式

### 方式一：在任意 AI Agent 对话中直接唤醒

- *“聊聊我最近刚读完的书”*
- *“我刚读完《康熙的红票》，心里很有感触但说不出来，陪我聊聊写篇能推给朋友的读后感”*

### 方式二：启动微信读书风 Web 工作台与朋友圈海报工坊

对 AI 说 *“打开读后感 Web 页面”*，或直接运行内置启动脚本：

```bash
bash ~/.agents/skills/reading-reflection/scripts/launch-web.sh
```

随后在浏览器打开 **http://127.0.0.1:3456** 即可使用（默认自动调用本机 Claude Code 引擎流式生成，亦可在右上角设置中切换为任意 OpenAI 兼容 API）。

---

## 目录结构

```text
reading-reflection/
├── SKILL.md                          # Agent Skill 核心状态机与交互规范
├── references/
│   ├── co-reader-dialogue-guide.md   # 「掩卷漫谈」话术、嘴替显影与横向旁征博引指南
│   └── recommendation-frameworks.md  # 第一人称推书结构与反 AI 腔红线清单
├── scripts/
│   └── launch-web.sh                 # Web 工作台一键启动脚本
└── web/                              # 微信读书风格单屏 Web 工作台 & 6 版式海报工坊
    ├── server.mjs                    # Node.js 服务端（微信读书网关代理 + SSE 流式引擎）
    ├── DESIGN.md                     # 视觉与版式设计规范
    └── public/                       # 前端单屏视图与 @3x 截图导出引擎
```

## License

MIT
