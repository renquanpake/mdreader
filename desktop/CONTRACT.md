# mdreader 接口契约（冻结，改动须通知所有人）

栈：C# .NET 8 WinForms + WebView2（framework-dependent，单文件发布）
WebView2 用 `SetVirtualHostNameToFolderMapping("mdreader.local", assetsDir)` 加载页面，**不起 HTTP server**。

## 文件所有权（严禁碰别人的文件）

| 负责人 | 只许写这些 |
|---|---|
| A 宿主 | `mdreader.csproj`、`Program.cs`、`MainForm.cs`、`Bridge.cs`、`Vault/*.cs`、`build.ps1`、`install.ps1` |
| B 壳层 | `assets/index.html`、`assets/app.js`、`assets/style.css` |
| C 渲染 | `assets/preview.js`、`assets/vendor/**`（markdown-it、highlight、katex、mermaid） |
| D 编辑器 | `assets/editor.js`、`assets/vendor/codemirror/**` |

## 通信协议

JS → 宿主：
```js
window.chrome.webview.postMessage({ id: <递增int>, cmd: "<命令>", <参数> })
```

宿主 → JS（`window.chrome.webview.addEventListener('message', e => ...)`）：
```js
{ id: <回显>, ok: true|false, data: <任意>, error?: "<消息>" }
```

JS 侧封装（B 提供，其他人直接用）：
```js
window.api = (cmd, args = {}) => Promise<{ok, data, error}>
```

## 命令表（A 实现，B/C/D 消费）

| cmd | 参数 | data 返回 |
|---|---|---|
| `vault.info` | — | `{root, name, fileCount, writable:bool}` |
| `vault.tree` | `{dir?:rel}` | `[{name, path, isDir, children?:[...], mtime}]`（惰性：dir 省略=根，只返回一层） |
| `file.read` | `{path}` | `{path, content, mtime, size}` |
| `file.write` | `{path, content, baseMtime}` | `{path, mtime}` 或 `ok:false, error:"conflict", data:{diskMtime}` |
| `file.create` | `{path, content?}` | `{path}` |
| `file.rename` | `{path, newName}` | `{path, linksUpdated:int}` |
| `file.delete` | `{path}` | `{trashed:true}`（走回收站） |
| `file.reveal` | `{path}` | `{}`（资源管理器选中） |
| `search` | `{query, limit?}` | `[{path, title, matches:[{line, text}]}]` |
| `index.backlinks` | `{path}` | `[{path, title, line, text}]` |
| `index.tags` | — | `[{tag, count, paths:[...]}]` |
| `index.stats` | — | `{files, links, broken:[{from, target}]}` |
| `app.openExternal` | `{url}` | `{}` |
| `app.setWritable` | `{enabled:bool}` | `{writable}` |
| `app.config` | `{key?, value?}` | 配置读写（vault 根、主题、分栏宽度） |

约定：
- `path` 一律是相对 vault 根的 POSIX 风格路径，如 `工作日志/技术踩坑.md`
- 所有 `mtime` 为 Unix 毫秒整数
- 失败统一 `{ok:false, error:"<机器可读码>", data?:...}`

## 前端 DOM 契约（B 定义，C/D 挂载）

```html
<div id="app">
  <aside id="sidebar">
    <div id="sidebar-tabs">树 / 搜索 / 标签</div>
    <div id="sidebar-body"></div>
  </aside>
  <main id="main">
    <div id="tabbar"></div>
    <div id="panes">
      <div id="editor-host"></div>   <!-- D 挂 CodeMirror -->
      <div id="preview-host"></div>  <!-- C 挂预览 -->
    </div>
    <div id="backlinks" data-collapsed="true"></div>
  </main>
</div>
```

C 暴露：
```js
window.Preview = {
  mount(el),            // 初始化 markdown-it
  render(markdownStr),  // 渲染进 el，返回 Promise（mermaid 异步完成）
  setTheme('dark'|'light')
}
```
`render` 内负责：代码高亮、KaTeX 行内/块公式、` ```mermaid ` 懒加载（仅当日志内出现才 import）、图片相对路径改写为 `file:///` 或虚拟主机可访问形式、`[[wikilink]]` 渲染成 `<a data-wikilink="目标">`。

D 暴露：
```js
window.Editor = {
  mount(el, {onChange, onSave, onScroll}),
  load(path, content),
  getValue(),
  focus(),
  setTheme('dark'|'light')
}
```
`onChange(text)` 由 B 防抖 800ms 后调 `api('file.write')`。

## 构建

```powershell
cd D:\mdreader
dotnet publish -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -o dist
```
产物：`dist\mdreader.exe`（+ 少量 dll），需 .NET Desktop Runtime 8（本机已装）。

## 验收（M1）

1. `dotnet build` 零错误
2. 启动后显示 vault 树（默认根为首次运行选择的文件夹，不写死用户路径）
3. 点 `记忆库.md` → 右侧预览出现中文正文
4. 预览里点 `[[工作日志/INDEX]]` → 跳到对应文件
5. 控制台无 JS 报错

## 已知约束

- 首次运行**只读**（`writable=false`），需 UI 上手动开
- 写入必须 `tmp + rename` 原子替换
- 删除走回收站（`Microsoft.VisualBasic.FileIO.FileSystem.DeleteFile` 的 RecycleOption）
- vault 内 `.obsidian/` 目录**不显示**在树里

---

## 变更记录（2026-12-14 第二轮）

### 新增命令
```
file.createFolder {path}          -> {path}
   失败: exists | notfound（父目录不存在，不自动建）| invalid | forbidden | readonly

file.move {path, newPath}         -> {path, linksUpdated}
   失败: notfound | exists | invalid（原地/名字非法）| forbidden | readonly
```

### 配置键扩展
```
ui.fontSize   14-20      ui.lineWidth  600-1000
ui.theme      auto|dark|light
ui.sidebarW   180-480    ui.split      0.2-0.8
```
`app.config {key, value}` 返回 `{key, value, clamped?}`；`clamped:true` 时前端必须把 UI 拉回合法值。
落盘仍写老键：`theme` / `sidebarWidth` / `splitRatio`。

### 事件（宿主 push，前端监听）
```
{ event:"open",           data:{ path } }                     单实例转发 / argv 打开
{ event:"vault.changed",  data:{ path, kind, oldPath? } }     kind: changed|created|deleted|renamed
```

### 前端接口扩展
```js
Preview.setBasePath(path)                 // 每个标签激活时调用
Preview.configure({ vaultHost })          // 'https://vault.local/'
Editor.load(path, content, opts)          // opts: { preserveScroll?, preserveCursor? }
Editor.gotoLine(line)                     // 1-based
Editor.setReadOnly(bool) / destroy() / path()
Editor.onWikilinkClick(cb)                // cb({target, anchor, alias, path})
Editor.onDropImage(cb)                    // cb({files, pos, path}) -> 插入文本
Editor.onLargeFile(cb)                    // cb({active, size, limit, message})
```

### 调试开关
```
mdreader.exe --capture <png> <文件>        WebView2 原生截图后退出
mdreader.exe --diag  <文件>                输出 [diag] 布局数据
mdreader.exe --selftest                    临时 vault 跑 54 项命令自检
MDREADER_DEBUG_LOG=<path>                  落全部 [in]/[out]/[evt]/[warn]/[diag]
```

---

## 变更记录（2026-12-14 第三轮：瘦身 / 提速 / 全量测试）

### 文件所有权补充
| 负责人 | 只许写 |
|---|---|
| T 测试 | `tests/**`（只读产品代码） |

### 新增调试入口（A 实现）
```
mdreader.exe --rpc [vaultPath]
  stdin 每行一个 JSON: {cmd, ...参数}
  stdout 每行一个 JSON: {ok, data?, error?}
  不开窗；读到 EOF 退出 0。vault 取 MDREADER_VAULT 或第二个参数。
```

### 瘦身目标（产品逻辑行，不含 vendor/tests/html）
| 文件 | 基线 | 目标 | 硬上限 |
|---|---|---|---|
| assets\app.js | 3,076 | ≤1,450 | 1,550 |
| C# 合计 | 3,306 | ≤1,700 | 1,800 |
| assets\preview.js | 1,470 | ≤760 | 820 |
| assets\style.css | 1,416 | ≤720 | 800 |
| assets\editor.js | 749 | ≤520 | 570 |
| 合计 | 10,017 | ≤5,150 | 5,540 |

### 性能预算（写进测试，不许口头声称）
- 冷启动 → `file.read` 完成：基线 3,009ms，目标 ≤1,800ms
- 第二实例转发路径：基线 124ms，目标 ≤150ms（保持）
- 空状态不加载 `vendor/codemirror/cm.js`
- 视觉回归：`tests\pixel-diff.ps1` 与 `D:\temp\hostref` 参考图差异 ≤0.15%

### 视觉冻结项（不许变）
配色（`#f7f8f9` / `#16191c` / `#1c5f8d`；暗色 `#14171a` / `#6ea9d0`）、正文 16px / 行高 1.75、版心 720px、侧栏 248px、圆角/阴影。

---

## 变更记录（2026-12-15：单文件模式 / 文件优先）

### 行为
- 打开的文件在当前 vault 根内 → 正常库模式（不变）。
- 在库外 → 自动进入**单文件模式**：临时根 = 文件所在文件夹；只索引该层 `.md`；不递归、不开 FSW、不建全库反链。
- 单文件模式下搜索/标签/反链不可用（前端置灰），`[[链接]]` 只解析同目录；子目录路径一律 `forbidden`。
- 再次打开 vault 内的文件 → 自动切回正常库模式。
- 记住的正常 vault 根不变；单文件模式不写 `vaultRoot`。

### 契约新增
```
vault.info -> { root, name, fileCount, writable, singleFile:bool }

事件（宿主 push）
{ event:"root.before", data:{} }       切根前请前端把 dirty 标签按旧根落盘
{ event:"root.changed", data:{root,name,fileCount,singleFile,writable} }

命令
app.rootReady {} -> { ready:true }     前端落盘完成；宿主最多等 800ms
```

### 安全边界
- 单文件模式只允许根目录这一层；`子目录/x.md`、`../x.md`、绝对路径照旧拒绝。
- `.obsidian/.git` 等隐藏/受控目录的写入限制不变。
- 系统目录下打开单个文件允许（只读默认），但同目录之外的读取仍被拦。
