# mdreader 回归一键：语法检查 → jsdom/浏览器 JS 测试 → 宿主黑盒测试
#
#   .\tests\run-all.ps1
#   .\tests\run-all.ps1 -SkipHost      # 只跑前端那两段
#
# 顺序：node --check ×3 → tests\js\*.js → tests\js\bugs\*.js → tests\host\*.ps1
# 缺失的目录整段跳过；任一用例失败 → 退出码 1。

param(
    [string]$NodeModules = "D:\temp\mdv\node_modules",
    [switch]$SkipHost
)

$ErrorActionPreference = "Continue"
$repo = Split-Path $PSScriptRoot -Parent

$script:pass = 0
$script:fail = 0
$script:skipped = 0
$script:failNames = New-Object System.Collections.Generic.List[string]

function Section([string]$name) {
    Write-Host ""
    Write-Host "== $name" -ForegroundColor Cyan
}
function Good([string]$msg) {
    Write-Host "  PASS  $msg" -ForegroundColor Green
    $script:pass++
}
function Bad([string]$msg) {
    Write-Host "  FAIL  $msg" -ForegroundColor Red
    $script:fail++
    $script:failNames.Add($msg)
}
function Skip([string]$msg) {
    Write-Host "  SKIP  $msg" -ForegroundColor DarkGray
    $script:skipped++
}
function Note([string]$msg) { Write-Host "        $msg" -ForegroundColor DarkGray }

function Tail([string[]]$lines, [int]$n) {
    $nonEmpty = @($lines | Where-Object { -not [string]::IsNullOrWhiteSpace($_) })
    if ($nonEmpty.Count -eq 0) { return @() }
    return @($nonEmpty | Select-Object -Last $n)
}

# NODE_PATH 统一，否则 jsdom / puppeteer-core 找不到
if (Test-Path -LiteralPath $NodeModules) {
    $env:NODE_PATH = $NodeModules
    Write-Host "NODE_PATH=$env:NODE_PATH"
} else {
    Write-Host "WARN NODE_PATH 不存在：$NodeModules（JS 测试大概率 require 失败）" -ForegroundColor Yellow
}

# ---------------------------------------------------------------- 1. node --check
Section "node --check 前端三文件"
foreach ($f in @("assets\app.js", "assets\editor.js", "assets\preview.js")) {
    $full = Join-Path $repo $f
    if (-not (Test-Path -LiteralPath $full)) { Bad "$f 不存在"; continue }
    $out = & node --check $full 2>&1
    if ($LASTEXITCODE -eq 0) { Good $f }
    else {
        Bad "$f 语法错误"
        Tail $out 6 | ForEach-Object { Note $_ }
    }
}

# ---------------------------------------------------------------- 2/3. JS 测试
function Run-JsTests([string]$dir, [string]$label) {
    if (-not (Test-Path -LiteralPath $dir)) { Skip "$label（目录不存在：$dir）"; return }
    $files = @(Get-ChildItem -LiteralPath $dir -Filter *.js -File | Sort-Object Name)
    if ($files.Count -eq 0) { Skip "$label（没有 .js）"; return }
    Section "$label（$($files.Count) 个）"
    foreach ($file in $files) {
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $out = & node $file.FullName 2>&1
        $code = $LASTEXITCODE
        $sw.Stop()
        $secs = [math]::Round($sw.Elapsed.TotalSeconds, 1)
        if ($code -eq 0) {
            Good ("{0}  ({1}s)" -f $file.Name, $secs)
            Tail $out 1 | ForEach-Object { Note $_ }
        } else {
            Bad ("{0}  退出码 {1}  ({2}s)" -f $file.Name, $code, $secs)
            Tail $out 12 | ForEach-Object { Note $_ }
        }
    }
}

Run-JsTests (Join-Path $PSScriptRoot "js") "tests\js"
Run-JsTests (Join-Path (Join-Path $PSScriptRoot "js") "bugs") "tests\js\bugs"

# ---------------------------------------------------------------- 4. 宿主黑盒
if ($SkipHost) {
    Skip "tests\host（-SkipHost）"
} else {
    $hostDir = Join-Path $PSScriptRoot "host"
    if (-not (Test-Path -LiteralPath $hostDir)) {
        Skip "tests\host（目录不存在）"
    } else {
        $scripts = @(Get-ChildItem -LiteralPath $hostDir -Filter *.ps1 -File | Sort-Object Name)
        if ($scripts.Count -eq 0) { Skip "tests\host（没有 .ps1）" } else {
            Section "tests\host（$($scripts.Count) 个）"
            $pwsh = (Get-Command pwsh -ErrorAction SilentlyContinue)
            foreach ($s in $scripts) {
                $sw = [System.Diagnostics.Stopwatch]::StartNew()
                if ($pwsh) {
                    $out = & $pwsh.Source -NoProfile -NonInteractive -File $s.FullName 2>&1
                } else {
                    $out = & $s.FullName 2>&1
                }
                $code = $LASTEXITCODE
                if ($null -eq $code) { $code = 0 }
                $sw.Stop()
                $secs = [math]::Round($sw.Elapsed.TotalSeconds, 1)
                if ($code -eq 0) {
                    Good ("{0}  ({1}s)" -f $s.Name, $secs)
                    Tail $out 1 | ForEach-Object { Note $_ }
                } else {
                    Bad ("{0}  退出码 {1}  ({2}s)" -f $s.Name, $code, $secs)
                    Tail $out 12 | ForEach-Object { Note $_ }
                }
            }
        }
    }
}

# ---------------------------------------------------------------- 汇总
Write-Host ""
Write-Host ("-" * 60)
Write-Host ("PASS {0}  FAIL {1}  SKIP {2}" -f $script:pass, $script:fail, $script:skipped)
if ($script:fail -gt 0) {
    Write-Host "失败项：" -ForegroundColor Red
    $script:failNames | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red }
    exit 1
}
Write-Host "ALL PASS" -ForegroundColor Green
exit 0
