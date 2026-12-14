# mdreader — Obsidian 轻量替代

状态：规划定稿，未开工
创建：2026-12-14

## 1. 目标

用单 exe 替代 Obsidian，覆盖郭一岩的实际用法（约 100 篇笔记 + 247 处 wikilink）。
**不是"复刻 Obsidian"**——插件生态、移动端、Sync、图谱、Canvas 全部不做。

## 2. 已确认的决策（2026-12-14）

| 项 | 决定 |
|---|---|
| 编辑体验 | **分栏**：左 CodeMirror 6 源码可编辑，右实时预览 |
| 必须能力 | wikilink 跳转 + 反链面板、全文搜索、**多标签页** |
| 不做 | 图谱、Canvas、Bases、Dataview、文件嵌入、块引用、移动端、云同步、插件体系 |
| 关联方式 | 只注册"打开方式"（HKCU OpenWithProgids），**不抢 .md 默认** |
| 切换策略 | M1–M4 完成后**并行使用两周**，确认无痛点再卸载 Obsidian |

## 3. vault 实况（依据）

- 279 个 .md，其中真实笔记约 100 篇（其余 179 个在 `.obsidian` 里，是插件文档）
- `[[wikilink]]` 247 处 · Callout 12 处 · Dataview/Canvas/Bases/嵌入/块引用 全为 0
- 已装插件：`auto-librarian`、`copilot`（都不是笔记依赖）
- vault 体积 63 MB，其中 60+ MB 是 copilot 插件的 js 打包产物

## 4. 技术栈

- **Go 1.22+ + WebView2**（`webview/webview_go`），单 exe，零运行时依赖
- 资源全部 `go:embed`，启动时起 **127.0.0.1 随机端口**的内存 HTTP server，仅服务内嵌资源
- 前端：vanilla JS（不引框架）+ CodeMirror 6 + markdown-it + highlight.js + KaTeX + Mermaid（懒加载）
- 索引：Go 侧内存索引 + `fsnotify` 增量更新

### 体积/性能预算

| 指标 | 目标 |
|---|---|
| exe | 18–22 MB |
| 冷启动到可编辑 | ≤ 700 ms |
| 内存 | 130–160 MB |
| 首屏（2 MB 文档） | ≤ 1.2 s |
| 含 Mermaid 文档 | ≤ 2 s（异步替换，不阻塞正文） |

## 5. 目录结构

```
D:\mdreader\
├── main.go            窗口、单实例、argv 解析
├── server.go          内嵌资源 HTTP server（127.0.0.1:随机）
├── vault\
│   ├── index.go       索引结构：路径/标题/标签/出链/反链/mtime
│   ├── scan.go        启动全量扫描
│   ├── watch.go       fsnotify 增量
│   ├── link.go        wikilink 解析 + 重命名批量改写
│   └── search.go      trigram 倒排 + 子串
├── assets\
│   ├── index.html
│   ├── app.js         布局、标签页、路由
│   ├── editor.js      CodeMirror 6 封装 + 自动保存
│   ├── preview.js     markdown 渲染管线 + Mermaid 懒加载
│   ├── style.css      明暗主题 + 中文排版
│   └── vendor\        markdown-it / codemirror / highlight / katex / mermaid
├── build.ps1          go build -ldflags "-s -w" -trimpath
└── install.ps1        注册打开方式 + 卸载
```

## 6. 功能规格

### 布局
```
┌──────────┬────────────────────────────┐
│ 侧栏      │ 标签栏  [笔记A ×][笔记B ×]  │
│ 文件夹树  ├─────────────┬──────────────┤
│ 搜索      │ 源码编辑     │ 实时预览      │
│ 标签      │ (CodeMirror) │ (markdown-it)│
│ 反链      │             │              │
└──────────┴─────────────┴──────────────┘
```
侧栏三档可切：文件夹树 / 搜索 / 标签。反链面板在右侧底部可折叠。

### wikilink 规则
- 支持 `[[name]]` `[[name|别名]]` `[[name#标题]]` `[[文件夹/name]]`
- 解析优先级：完整路径 > 文件名唯一匹配 > 多匹配弹选择
- 大小写不敏感；带 `.md` 后缀视为同一目标
- 悬停显示目标文件前 3 行摘要（读索引缓存）
- **重命名文件时全库批量改写指向它的 wikilink**（先给 diff 预览再执行）

### 搜索
- 全库：标题权重 > 正文；支持 `"精确短语"` 和 `tag:xxx`
- 结果按文件聚合，点结果跳到对应行并把光标放上去
- 索引在内存，100 篇级别可以每次启动重建（< 200ms）

### 自动保存
- 输入防抖 800 ms + 失焦保存 + 关标签保存
- 保存前比对 mtime：文件被外部改过 → 弹冲突提示（保留我的 / 用磁盘的 / 看差异）
- Ctrl+S 立即保存

### 标签
- 解析 frontmatter `tags:` 与正文 `#tag`
- 侧栏按标签聚合，点标签 = 在搜索栏填入 `tag:xxx`

### 主题与排版
- 暗/亮跟随系统，可手动锁
- 中文：行高 1.75，段间距 0.8em，正文 16px，思源黑体/苹方→微软雅黑降级
- 代码块：等宽字体 + 高亮 + 行号可选

## 7. 里程碑

| # | 交付 | 验收标准 | 预估 |
|---|---|---|---|
| **M1** | 窗口 + vault 树 + 只读渲染 + wikilink 跳转 | 打开 vault 根，点树能看笔记，点 `[[链接]]` 能跳 | 3 h |
| **M2** | CodeMirror 编辑 + 分栏预览 + 自动保存 | 改一个字 → 1s 内落盘；预览实时同步 | 4 h |
| **M3** | 全文搜索 + 反链面板 + 标签 | 搜"记忆库"能定位；打开笔记能看到谁链接它 | 3 h |
| **M4** | 多标签页 + 重命名改写链接 + 图片附件 + 主题 | 开 3 个标签互不干扰；重命名后全库链接正确 | 3 h |
| **M5** | 打包 + install.ps1 + 真实 vault 跑两周 | 右键"打开方式"出现；两周内无数据事故 | 2 h |

合计 **15 h**，分 4 次交付（M1+M2 / M3+M4 / M5 / 并行验证期）。

## 8. 风险

1. **WebView2 运行时缺失**（极简 Windows）：启动检测 → 提示装 Edge WebView2 Runtime，不白屏
2. **分栏宽度在 1366×768 上挤**：允许 Ctrl+\ 折叠预览/侧栏
3. **Mermaid 1.9 MB**：只在文档出现 ` ```mermaid ` 时才 fetch
4. **自动保存写坏文件**：写临时文件 + 原子替换（rename），绝不原地覆盖
5. **重命名批量改写误伤**：先出 diff 清单，确认后才写
6. **数据安全**：M1–M5 期间 Obsidian 保持打开，vault 只做读取 + 新增文件

## 9. 数据安全铁律

- **不做任何自动迁移/格式转换**——原本的 md 原样读原样写
- 删除走 Windows 回收站（`SHFileOperation`），不直接 `os.Remove`
- 写入用 `tmp + rename` 原子替换
- 首次运行只读模式，需手动点"允许编辑"才开启写入
