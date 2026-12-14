# mdreader 一键验收：构建 + 截图 + 前端语法 + 宿主命令冒烟
#   .\tests\run-tests.ps1                全部跑（约 40s）
#   .\tests\run-tests.ps1 -SkipBuild     跳过 dotnet build
#   .\tests\run-tests.ps1 -WithVerify    额外跑 C 的 verify-ac.js（jsdom，不需要 Chrome）
#
# 冒烟一律用临时 vault + 临时配置目录（tests\out\），不碰真 vault、不写 %APPDATA%。

param(
    [switch]$SkipBuild,
    [switch]$WithVerify,
    [string]$OutDir = (Join-Path $PSScriptRoot "out")
)

$ErrorActionPreference = "Stop"
$repo = Split-Path $PSScriptRoot -Parent
Set-Location $repo

$fail = 0
function Step([string]$name) { Write-Host ""; Write-Host "== $name" -ForegroundColor Cyan }
function Ok([string]$msg) { Write-Host "  PASS  $msg" -ForegroundColor Green }
function Bad([string]$msg) { Write-Host "  FAIL  $msg" -ForegroundColor Red; $script:fail++ }
function Note([string]$msg) { Write-Host "        $msg" -ForegroundColor DarkGray }

New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
$exe = Join-Path $repo "bin\Debug\net8.0-windows\mdreader.exe"

# ---------------------------------------------------------------- 1. build
if (-not $SkipBuild) {
    Step "dotnet build"
    $log = & dotnet build -c Debug -v m 2>&1
    $log | Select-Object -Last 6 | ForEach-Object { Note $_ }
    if ($LASTEXITCODE -ne 0) { Bad "dotnet build 失败"; exit 1 }
    $errs = ($log | Select-String -Pattern ": error CS").Count
    if ($errs -gt 0) { Bad "编译错误 $errs 处"; exit 1 }
    Ok "dotnet build 0 错误"
} else {
    Step "dotnet build（跳过）"
}

if (-not (Test-Path $exe)) { Bad "找不到 $exe"; exit 1 }

# ------------------------------------------------- 2. 前端文件语法（node --check）
Step "node --check 前端三文件"
foreach ($f in @("assets\app.js", "assets\editor.js", "assets\preview.js")) {
    $full = Join-Path $repo $f
    & node --check $full 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { Ok $f } else { Bad "$f 语法错误" }
}

# ------------------------------------------------- 3. 宿主层冒烟（--selftest）
Step "宿主命令冒烟（--selftest，临时 vault）"
$selftestOut = Join-Path $OutDir "selftest.log"
Remove-Item $selftestOut -Force -ErrorAction SilentlyContinue
$st = Start-Process -FilePath $exe -ArgumentList "--selftest" -Wait -PassThru -NoNewWindow `
    -RedirectStandardOutput $selftestOut -RedirectStandardError ($selftestOut + ".err")
$selftestText = if (Test-Path $selftestOut) { Get-Content $selftestOut -Raw } else { "" }

# 只打失败行和汇总行，别把 50 多行 PASS 全刷出来
$show = ($selftestText -split "`r?`n") | Where-Object { $_ -match "FAIL|passed," }
foreach ($line in $show) { Note $line.Trim() }

if ($st.ExitCode -eq 0) { Ok "selftest 全过（退出码 0）" } else { Bad "selftest 有失败（退出码 $($st.ExitCode)）" }
if ($selftestText -match "\b0 failed\b") { Ok "0 failed" } else { Bad "selftest 汇总不是 0 failed" }

# ------------------------------------------------- 4. 渲染截图（--capture）
Step "启动 + 截图（--capture）"
$tv = Join-Path $OutDir "vault"
$cfg = Join-Path $OutDir "cfg"
Remove-Item $tv -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item $cfg -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Path $tv -Force | Out-Null
New-Item -ItemType Directory -Path $cfg -Force | Out-Null

@'
# 首页

链接：[[第二篇]]，行内公式 $a^2+b^2=c^2$。

```js
const a = 1;
console.log(a);
```
'@ | Set-Content -Path (Join-Path $tv "首页.md") -Encoding utf8

@'
# 第二篇

#测试 中文正文，反链指向首页。
'@ | Set-Content -Path (Join-Path $tv "第二篇.md") -Encoding utf8

$png = Join-Path $OutDir "shot.png"
Remove-Item $png -Force -ErrorAction SilentlyContinue

$env:MDREADER_VAULT = $tv
$env:MDREADER_CONFIG_DIR = $cfg
$env:MDREADER_DEBUG_LOG = Join-Path $OutDir "capture.log"
Remove-Item $env:MDREADER_DEBUG_LOG -Force -ErrorAction SilentlyContinue

$proc = Start-Process -FilePath $exe -ArgumentList "--capture", "`"$png`"", "`"$(Join-Path $tv '首页.md')`"" -Wait -PassThru -NoNewWindow
if (Test-Path $png) {
    $bytes = [System.IO.File]::ReadAllBytes($png)
    $isPng = $bytes.Length -gt 8 -and $bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50
    if ($isPng -and $bytes.Length -gt 5000) {
        Ok ("截图 {0} KB → {1}" -f [math]::Round($bytes.Length / 1KB), $png)
    } else {
        Bad ("截图异常：{0} bytes，PNG={1}" -f $bytes.Length, $isPng)
    }
} else {
    Bad "没有截图产物（WebView2 未就绪？看 $env:MDREADER_DEBUG_LOG）"
}
if (Test-Path $env:MDREADER_DEBUG_LOG) {
    $capLog = Get-Content $env:MDREADER_DEBUG_LOG -Raw -Encoding utf8
    if ($capLog -match '\[capture\] opened=') { Ok "截图前文件已打开（日志有 [capture] opened=）" }
    else { Bad "截图前没有打开文件（缺 [capture] opened=）" }
    ($capLog -split "`r?`n" | Select-String -Pattern '\[capture\]' | Select-Object -First 4) | ForEach-Object { Note $_.Line }
}
Remove-Item Env:\MDREADER_DEBUG_LOG -ErrorAction SilentlyContinue

# ------------------------------------------------- 5. 顶栏写权按钮互斥（jsdom）
Step "顶栏状态互斥（jsdom：只读模式 / 编辑中 不许并存）"
$topbar = Join-Path $PSScriptRoot "js\topbar.js"
if (-not (Test-Path $topbar)) {
    Bad "缺 $topbar"
} else {
    $env:NODE_PATH = "D:\temp\mdv\node_modules"
    $tbOut = & node $topbar 2>&1
    $tbOut | Where-Object { $_ -match 'writable=|TOPBAR|FAIL' } | ForEach-Object { Note $_ }
    if ($LASTEXITCODE -eq 0) { Ok "顶栏按钮互斥" } else { Bad "topbar.js 有失败" }
    Remove-Item Env:\NODE_PATH -ErrorAction SilentlyContinue
}

# ------------------------------------------------- 6. C 的渲染回归（可选）
if ($WithVerify) {
    Step "C 渲染回归 verify-ac.js（jsdom）"
    $script = Join-Path $PSScriptRoot "js\verify-ac.js"
    if (-not (Test-Path $script)) {
        Bad "缺 $script（先跑一次 tests\sync-verify.ps1）"
    } else {
        $env:NODE_PATH = "D:\temp\mdv\node_modules"
        & node $script 2>&1 | Select-Object -Last 4 | ForEach-Object { Note $_ }
        if ($LASTEXITCODE -eq 0) { Ok "verify-ac 全过" } else { Bad "verify-ac 有失败" }
        Remove-Item Env:\NODE_PATH -ErrorAction SilentlyContinue
    }
} else {
    Step "C 渲染回归（跳过，加 -WithVerify 跑）"
}

# ---------------------------------------------------------------- 汇总
Write-Host ""
Write-Host (("-" * 60))
if ($fail -eq 0) {
    Write-Host "ALL PASS" -ForegroundColor Green
    exit 0
} else {
    Write-Host "$fail 项失败" -ForegroundColor Red
    exit 1
}
