# mdreader 验收脚本

一键跑：`.\tests\run-tests.ps1`（约 40s）

| 步骤 | 内容 | 依据 |
|---|---|---|
| 1 | `dotnet build -c Debug`，检查 `error CS` | 0 错误 |
| 2 | `node --check` assets\app.js / editor.js / preview.js | 语法 |
| 3 | `mdreader.exe --selftest`：临时 vault 跑 createFolder / move / rename / app.config / window.json | 全部 PASS |
| 4 | `mdreader.exe --capture tests\out\shot.png 首页.md`：真启动 + 打开文件 + WebView2 截图（等 `file.read` 后再截，最长 20s） | PNG 有效、日志有 `[capture] opened=` |
| 5 | `node tests\js\topbar.js`（jsdom）：顶栏「只读模式 / 编辑中」互斥 | ALL PASS |
| 6 | 可选 `-WithVerify`：`tests\js\verify-ac.js`（C 的渲染回归，jsdom） | ALL PASS |

产物都在 `tests\out\`（截图、临时 vault、临时配置、日志），可随时删。

## 为什么用 --selftest 而不是往真 vault 写

`--selftest` 在 `%TEMP%\mdreader-selftest-*` 建自己的 vault + 配置目录，
通过 `MDREADER_VAULT` / `MDREADER_CONFIG_DIR` 环境变量隔离，跑完自删。
真 vault（`Documents\Obsidian Vault`）和 `%APPDATA%\mdreader` 全程不碰。

`--capture` / `--selftest` 都不占单实例锁、不起命名管道，可以随便并行跑。

## --capture 的等待策略

早先固定"导航后 2.5s 截图"，但 open 事件是导航后 350ms 盲推的：前端 JS 冷启动（解析 1.1MB cm.js）时
还没挂好 message 监听，push 会被丢掉 → 截出空状态。现在：

1. open 排队到前端**发来第一条消息**（= 监听已挂好）才推，没就绪每 250ms 重试，最多 15s；
2. 截图等 `file.read` 回来，且不早于导航后 3s；`file.read` 来得更晚就立刻截；
3. 硬超时 20s；
4. 日志里 `[capture] opened=<相对路径>` 证明截的是真的打开了文件的界面。

## C 的 verify-*.js

```powershell
.\tests\sync-verify.ps1              # 从 D:\temp\mdv 拷到 tests\js\
.\tests\run-tests.ps1 -WithVerify    # 只跑 verify-ac（jsdom，不写 assets）
```

`verify-bd / verify-css / verify-e / verify-sanitize / verify-dom / verify-layout` 会往
`assets\` 写 `__probe*.html` 探针、并且要 Chrome（puppeteer-core），所以**不进自动流程**，
手工跑：

```powershell
$env:NODE_PATH="D:\temp\mdv\node_modules"; node D:\mdreader\tests\js\verify-bd.js
```

跑完确认 `assets\__probe*.html` 已删（脚本自己删，被 kill 时会留）。

## 手工验收：窗口状态记忆

`run-tests.ps1` 不覆盖这一项（要真窗口交互）：

1. 正常启动 → 拖动/缩放到任意位置 → 关闭
2. 看 `%APPDATA%\mdreader\window.json`：`x/y/w/h` 是 DIP 值，`maximized` 是布尔
3. 再启动 → 回到同一位置；把窗口拖到副屏后拔掉副屏再启动 → 自动居中
