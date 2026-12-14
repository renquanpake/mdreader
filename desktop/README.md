# mdreader（桌面版）

Windows 上的 Markdown 阅读器 / 编辑器：双击 `.md` 就能看，点一下就能改。
C# .NET 8 WinForms + WebView2，单文件发布，不需要 Node、不需要 Obsidian。

## 功能

- 左侧文件树 + 中间源码编辑 + 右侧实时预览
- Markdown：表格（宽表内部滚动）、代码高亮、KaTeX 公式、Mermaid、脚注、任务列表、8 类 callout
- frontmatter 折叠成「属性」面板
- 多标签、`Ctrl+P` 命令面板、`Ctrl+Shift+F` 搜索、反链、标签
- `[[wikilink]]` 点击跳转；重命名/移动自动改写链接
- 自动保存（800ms 防抖）+ 冲突检测 + 关窗口前落盘
- 默认只读，顶栏一键切换「编辑中」
- **单文件模式**：双击任意目录里的 `.md` 都能打开；库外文件自动以所在文件夹为临时根，只解析同目录链接，不扫描全盘

不做：插件、移动端、Sync、图谱、Canvas、Dataview、文件嵌入、块引用。

## 运行要求

- Windows 10/11
- [.NET Desktop Runtime 8](https://dotnet.microsoft.com/download/dotnet/8.0)
- [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)（Win11 一般自带）

## 构建

```powershell
cd desktop
.\build.ps1          # 发布到 dist\
```

产物：

```
dist\mdreader.exe     ~1.3 MB
dist\assets\          ~5.2 MB
```

## 使用

```powershell
# 直接打开一个文件
.\dist\mdreader.exe "C:\path\to\note.md"

# 注册右键「打开方式」（不抢 .md 默认关联）
.\install.ps1
.\install.ps1 -Uninstall
```

## 测试

```powershell
.\tests\run-all.ps1        # 需要 Node（jsdom/playwright）
.\tests\run-tests.ps1      # 构建 + 截图 + 命令自检
```

## 目录

```
assets\        前端：index.html / app.js / preview.js / editor.js / style.css + vendor
Vault\         索引、搜索、链接、原子写、文件监听、配置
Bridge.cs      前端 ↔ 宿主命令通道
MainForm.cs    WebView2 宿主、窗口、截图、单实例
tests\         jsdom / Playwright / 宿主黑盒
```

## 许可

个人项目，未授权请勿分发。第三方组件许可见 [THIRD_PARTY.md](THIRD_PARTY.md)。
