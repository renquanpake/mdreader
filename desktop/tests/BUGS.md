# mdreader Bug 登记表

> 原则：**每个已修 bug 必须有对应单元测试**；每个预想 bug 必须有探测用例。
> 测试文件位置：`tests/js/bugs/*.js`（前端）、`tests/host/*.ps1`（宿主黑盒）、`SelfTest.cs`（命令级）。
> 本文件由主会话维护，子 agent 只写 `tests/reports/*.md`，不改这里。

## 已修 bug（回归测试必须常驻）

| ID | 症状 | 根因 | 回归测试 |
|---|---|---|---|
| B-001 | 围栏代码块第一行显示 ` ```js ` | 4 空格/tab 缩进或行首 BOM 让 markdown-it 判成 `code_block` | `tests/js/verify-dom.js` 第 7 节 + `bugs/encoding.js` |
| B-002 | `--capture` 截图是空状态 | 宿主导航后盲推 `open`，前端解析 cm.js 时监听未挂好 | `tests/run-tests.ps1` 第 4 步（`[capture] opened=`） |
| B-003 | 顶栏「开启编辑」「只读模式」并存 | 两个元素各管一半状态 | `tests/js/topbar.js` |
| B-004 | 截图排查了一轮旧版前端 | `dist\assets` 未随源码更新 | `tests/linecount.ps1` + `run-all.ps1` 哈希核对 |
| B-005 | 路径越权（`..`、绝对路径、`.obsidian`、junction） | 只做字符串前缀比较 | `SelfTest.cs` 路径组 + `tests/host/*.ps1` |
| B-006 | 自动保存覆盖外部修改 | 无 baseMtime 校验 | `SelfTest.cs` conflict 组 |
| B-007 | 大文件卡死 | 2MB+ 仍全量高亮 | `tests/js/bugs/largefile.js` |

## 预想 bug 矩阵（必须有探测）

| 类别 | 探测点 | 负责测试 |
|---|---|---|
| 链接解析 | 别名/锚点/嵌套/未闭合/代码块内/大小写/`.md` 后缀/空格与 `#` | `bugs/links.js` |
| frontmatter | 未闭合/CRLF/嵌套/数组/引号/日期/正文里的 `---`/BOM | `bugs/frontmatter.js` |
| XSS | svg onload/mathml/iframe srcdoc/meta refresh/base/form/`javascript:`/`data:text/html`/CSS expression/DOM clobbering | `bugs/sanitize.js` + `bugs/security.js` |
| 编码 | UTF-8 BOM/UTF-16/GB18030/非法字节/NUL/CRLF/孤立 CR/超长单行/emoji | `bugs/encoding.js` |
| 大文件 | 空文件/2MB 边界/2MB+1/纯空白 | `bugs/largefile.js` |
| 输入法 | composition 中不触发 onChange / 结束后补发 / 撤销不被切碎 | `bugs/ime.js`（无法模拟则标 manual） |
| 布局 | 320/390/768/900/1024/1266/1920/长 URL/宽表/大图/字号 20/DPI 150% | `bugs/layout.js` + `--diag` |
| 无障碍 | tab 顺序/焦点陷阱/aria/skip link/对比度 | `bugs/a11y.js` |
| 命令面板 | 空查询/无结果/方向键环绕/Enter/Esc/焦点归还/IME/1000 文件 | `bugs/palette.js` |
| 设置 | 越界夹紧并回滚 UI/主题持久化/恢复默认/侧栏开关 | `bugs/settings.js` |
| 搜索 | 正则特殊字符/短语/`tag:`/空查询/高亮注入 | `bugs/search.js` |
| 标签页 | 重复打开/20 上限/关活动页/关最后一页/滚动恢复/Ctrl+Tab 环绕 | `bugs/tabs.js` |
| 文件监听 | changed/created/deleted/renamed/回声抑制/活动文件被删 | `bugs/watcher.js` |
| 泄漏 | 开关 100 标签后监听器/定时器数量稳定、CM 实例销毁 | `bugs/leaks.js` |
| 宿主进程 | 单实例转发/只读/非法 vault/Unicode 名/长路径/孤儿 tmp | `tests/host/*.ps1` |
| 并发 | 保存中切标签/保存中关标签/渲染中切文件/连点写权 | `reports/audit-frontend.md` |

## 严重度定义

- **S1** 丢数据 / 越权 / 可执行脚本
- **S2** 功能不可用 / 卡死 / 崩溃
- **S3** 视觉错位 / 状态不一致 / 可感知性能退化
- **S4** 边角体验 / 提示文案

---

## 本轮扫描结果（2026-12-14，14 agent 并行）

> 明细见 `tests\reports\` 下各报告；此表只做索引与状态跟踪。
> 状态：`待修` / `已派` / `已修` / `已知限制` / `不修`

### S1（丢数据 / 越权 / 可执行脚本）

| ID | 问题 | 报告 | 负责人 | 状态 |
|---|---|---|---|---|
| H-01 | postMessage 不校验来源 + 导航无拦截，vault 内 .html 可调桥 | audit-host §S1 | A | 已派 |
| H-02 | file.write 缺 content 时 `?? ""` 清空笔记 | audit-host §S1 | A | 已派 |
| H-03 | file.move 先改链接后移文件，失败即全库断链 | audit-host §S1 | A | 已派 |
| H-04 | GB18030 回写静默毁 emoji；无 BOM UTF-16 误判 | audit-host §S1 | A | 已派 |
| H-05 | Delete/Rename 缺写权限守卫，可改 .obsidian/.git | audit-host §S1 | A | 已派 |
| H-06 | vaultRoot 只查 Directory.Exists，可切到 System32 | audit-host §S1 | A | 已派 |
| F-001 | splitFrontmatter 正则 /m，吞掉匹配点之前的正文 | links-frontmatter | C | 已派 |
| A1 | 切标签竞态：A 的内容被自动保存进 B 的文件 | audit-frontend §A1 | B | 已派 |
| A2 | 关窗口无 beforeunload，800ms 内输入丢失 | audit-frontend §A2 | A+B | 已派 |
| A3 | 关标签不 await 保存，只读 dirty 无声丢弃 | audit-frontend §A3 | B | 已派 |
| A4 | 切只读前 saveActive 不 await | audit-frontend §A4 | B | 已派 |
| A5 | silentReload 覆盖读取窗口内的按键 | audit-frontend §A5 | B | 已派 |
| SEC-01 | `<template>` 内部绕过消毒 | security | C | 已派 |

### S2

| ID | 问题 | 报告 | 负责人 | 状态 |
|---|---|---|---|---|
| SEC-02 | `ml:` 协议未拦 | security | C | 已派 |
| SEC-03 | vault.tree 畸形回包 → 侧栏白屏 | security | B | 已派 |
| SEC-04 | search 畸形回包 → 卡「搜索中…」 | security | B | 已派 |
| PAL-01 | 命令面板 IME 组合期 Enter 误执行 | palette-settings-search | B | 已派 |
| B2 | 手写外链导航走整个 WebView | audit-frontend §B2 | B+A | 已派 |
| B3 | 笔记内 id 劫持 document.querySelector | audit-frontend §B3 | B+C | 已派 |
| B1 | 编辑器 double-mount 泄漏 | audit-frontend §B1 | B | 已派 |
| C13 | 只读态 Ctrl+H 仍可改内容 | audit-frontend §C13 | C | 待派（C 收尾后） |
| C16 | Mermaid 异步重画竞态 | audit-frontend §C16 | C | 待派 |
| KATEX-01 | 行内公式同时输出公式与降级原文 | harness 报告 §6 | C | 已派 |

### S3/S4 摘要

| ID | 问题 | 负责人 | 状态 |
|---|---|---|---|
| PAL-02 | 拼音搜索无效 | — | 已知限制（不引拼音库） |
| PAL-03 | 可写态仍列「开启编辑」 | B | 已派 |
| SET-01 | 恢复默认后侧栏 checkbox 不回弹 | B | 已派 |
| SET-02 | 滑杆无节流，200 次拖动 200 次 IPC | B | 已派 |
| SEC-05 | autofocus 抢焦点 / position:fixed 假界面 | C | autofocus 已派；fixed 已知限制 |
| C7 | 字号被内联样式覆盖 | C | 待派 |
| C11 | 无打印样式 | C | 待派 |
| C12 | z-index 层级倒挂 | C | 待派 |
| C14 | 脚注污染行内代码 | C | 待派 |
| C15 | 嵌套 `<a>` | C | 待派 |
| 其余 | 见 audit-host / audit-frontend / links-frontmatter 报告 | A/B/C | 记录，不本轮修 |

### 已修（回归必须常驻）

| ID | 修复 | 回归测试 |
|---|---|---|
| B-001 | 缩进围栏 / BOM 还原 | verify-dom §7 + bugs/encoding.js |
| B-002 | capture 丢 open | run-tests §4 |
| B-003 | 写权按钮并存 | topbar.js |
| — | 以上本轮新增修复在各自报告里标注 | — |

### 追加：编码 / 大文件（T3）

| ID | 级别 | 问题 | 报告 | 负责人 | 状态 |
|---|---|---|---|---|---|
| E-01 | S2 | 图片 src 双百分号编码：`图片/截图.png` → `%25E5…`，中文 vault 图片全挂（resolveAsset 二次 encodeURI） | encoding.md | C | 待派（C 收尾后） |
| E-04 | S3 | 大文件阈值单位不一致：preview 按字节、Editor 按字符，纯中文时实际阈值放大到 6MB | encoding.md | D | 待派（D 收尾后） |
| E-02 | S4 | frontmatter 之后的 BOM 让 `# 标题` 失效 | encoding.md | C | 待派 |
| E-03 | S4 | 孤立 CR 换行时 frontmatter 认不出 | encoding.md | C | 待派 |

稳健项：1MB 单行 24ms、5MB 单行 270ms、200 链接 32ms、1000 列表项 49ms、IME 组合期零回调。
风险提示 O-01：87,845 段 / 4.8MB 在 jsdom 已 2,092ms，真机布局可能破 3s，需补真机大文档用例。
