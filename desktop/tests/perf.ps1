# mdreader 性能测量：冷启动 ×N + 第二实例转发热路径 ×N
#
#   .\tests\perf.ps1 -Exe D:\mdreader\dist\mdreader.exe
#   .\tests\perf.ps1 -Exe ... -Runs 3 -Vault "C:\path\to\vault"
#
# 冷启动定义：进程启动 → 调试日志出现 file.read（= 文件内容已到前端）
# 热路径定义：常驻实例已在，第二实例带另一个文件启动 → 该进程自身退出耗时（单实例转发）
# 退出码：0 测完 | 2 参数/exe 问题 | 3 冷启动在超时内没等到 file.read

param(
    [Parameter(Mandatory = $true)][string]$Exe,
    [string]$Vault = "",
    [string]$FileA = "",
    [string]$FileB = "",
    [int]$Runs = 5,
    [int]$TimeoutSec = 30,
    [int]$ForwardTimeoutSec = 10,
    [switch]$NoKillExisting
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $Exe)) { Write-Host "FAIL 找不到 exe: $Exe" -ForegroundColor Red; exit 2 }
$Exe = (Resolve-Path -LiteralPath $Exe).Path

if ($Vault -eq "") {
    $Vault = $env:MDREADER_VAULT
    if ([string]::IsNullOrWhiteSpace($Vault)) {
        $profileDir = [Environment]::GetFolderPath("UserProfile")
        $cands = @(
            (Join-Path $profileDir "Documents\Obsidian Vault"),
            (Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Obsidian Vault"),
            (Join-Path $profileDir "OneDrive\Documents\Obsidian Vault")
        )
        foreach ($cand in $cands) {
            if (Test-Path -LiteralPath $cand) { $Vault = $cand; break }
        }
        if ([string]::IsNullOrWhiteSpace($Vault)) { $Vault = $cands[0] }
    }
}
if (-not (Test-Path -LiteralPath $Vault)) { Write-Host "FAIL 找不到 vault: $Vault" -ForegroundColor Red; exit 2 }

function Resolve-Note([string]$name) {
    foreach ($cand in @($name, (Join-Path $name "INDEX.md"), "$name.md")) {
        $p = Join-Path $Vault $cand
        if (Test-Path -LiteralPath $p -PathType Leaf) { return (Resolve-Path -LiteralPath $p).Path }
    }
    return $null
}

$fileA = if ($FileA -ne "") { $FileA } else { Resolve-Note "记忆库.md" }
if (-not $fileA) { $fileA = Get-ChildItem -LiteralPath $Vault -Filter *.md -File -Recurse | Select-Object -First 1 -ExpandProperty FullName }
$fileB = if ($FileB -ne "") { $FileB } else { Resolve-Note "工作日志\INDEX.md" }
if (-not $fileB -or $fileB -eq $fileA) {
    $fileB = Get-ChildItem -LiteralPath $Vault -Filter *.md -File -Recurse |
             Where-Object { $_.FullName -ne $fileA } | Select-Object -First 1 -ExpandProperty FullName
}
if (-not $fileA -or -not $fileB) { Write-Host "FAIL vault 里找不到两个 md 文件" -ForegroundColor Red; exit 2 }
$fileA = (Resolve-Path -LiteralPath $fileA).Path
$fileB = (Resolve-Path -LiteralPath $fileB).Path

$work = "D:\temp\perf"
New-Item -ItemType Directory -Path $work -Force | Out-Null
$cfgDir = Join-Path $work "cfg"
if (Test-Path -LiteralPath $cfgDir) { Remove-Item -LiteralPath $cfgDir -Recurse -Force }
New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null

# 单实例是 Global\ 互斥体：残留实例会让冷启动秒退、测量变味
$stale = @(Get-Process -Name mdreader -ErrorAction SilentlyContinue)
if ($stale.Count -gt 0) {
    if ($NoKillExisting) {
        Write-Host "WARN 已有 $($stale.Count) 个 mdreader 在跑，冷启动数据会失真" -ForegroundColor Yellow
    } else {
        Write-Host "注意：关闭已有 $($stale.Count) 个 mdreader 实例（单实例锁会污染测量）" -ForegroundColor Yellow
        $stale | ForEach-Object { try { $_.Kill(); $_.WaitForExit(3000) | Out-Null } catch { } }
        Start-Sleep -Milliseconds 700
    }
}

$env:MDREADER_VAULT = $Vault
$env:MDREADER_CONFIG_DIR = $cfgDir

function Median([double[]]$vals) {
    $s = @($vals | Sort-Object)
    $n = $s.Count
    if ($n -eq 0) { return 0 }
    if ($n % 2 -eq 1) { return [double]$s[[int](($n - 1) / 2)] }
    return ([double]$s[$n / 2 - 1] + [double]$s[$n / 2]) / 2
}
function Stats([double[]]$vals) {
    $s = @($vals | Sort-Object)
    return [pscustomobject]@{ Min = $s[0]; Median = (Median $vals); Max = $s[$s.Count - 1] }
}

Write-Host ""
Write-Host "perf  exe=$Exe"
Write-Host "      vault=$Vault"
Write-Host "      A=$fileA"
Write-Host "      B=$fileB"
Write-Host "      runs=$Runs  timeout=${TimeoutSec}s"
Write-Host ""

# ---------------------------------------------------------------- 冷启动
$cold = New-Object System.Collections.Generic.List[double]
for ($i = 1; $i -le $Runs; $i++) {
    $log = Join-Path $work ("cold-{0}.log" -f $i)
    Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue
    $env:MDREADER_DEBUG_LOG = $log

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath $Exe -ArgumentList "`"$fileA`"" -PassThru
    $deadline = $TimeoutSec * 1000
    $hit = $false
    while ($sw.ElapsedMilliseconds -lt $deadline) {
        if (Test-Path -LiteralPath $log) {
            $txt = Get-Content -LiteralPath $log -Raw -ErrorAction SilentlyContinue
            if ($txt -and $txt -match 'file\.read') { $hit = $true; break }
        }
        if ($p.HasExited) { break }
        Start-Sleep -Milliseconds 25
    }
    $ms = $sw.Elapsed.TotalMilliseconds
    $sw.Stop()

    if (-not $hit) {
        try { if (-not $p.HasExited) { $p.Kill() } } catch { }
        Write-Host ("  cold #{0} FAIL  {1}ms 内日志没有 file.read（进程已退出={2}）" -f $i, $deadline, $p.HasExited) -ForegroundColor Red
        exit 3
    }

    $cold.Add($ms)
    Write-Host ("  cold #{0}  {1,8:N1} ms" -f $i, $ms)

    try { if (-not $p.HasExited) { $p.Kill() } } catch { }
    try { $p.WaitForExit(5000) | Out-Null } catch { }
    Start-Sleep -Milliseconds 600
}

$c = Stats $cold.ToArray()
Write-Host ""
Write-Host ("冷启动   min {0:N0} / median {1:N0} / max {2:N0} ms   (n={3})" -f $c.Min, $c.Median, $c.Max, $cold.Count)

# ---------------------------------------------------------------- 热路径
$resident = Start-Process -FilePath $Exe -ArgumentList "`"$fileA`"" -PassThru
Start-Sleep -Seconds 6
if ($resident.HasExited) {
    Write-Host "FAIL 常驻实例启动后自己退出了，热路径测不了" -ForegroundColor Red
    exit 2
}

$hot = New-Object System.Collections.Generic.List[double]
for ($i = 1; $i -le $Runs; $i++) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $p2 = Start-Process -FilePath $Exe -ArgumentList "`"$fileB`"" -PassThru
    $ok = $p2.WaitForExit($ForwardTimeoutSec * 1000)
    $ms = $sw.Elapsed.TotalMilliseconds
    $sw.Stop()
    if (-not $ok) {
        try { $p2.Kill() } catch { }
        Write-Host ("  hot  #{0} TIMEOUT >{1}s" -f $i, $ForwardTimeoutSec) -ForegroundColor Red
        continue
    }
    $hot.Add($ms)
    Write-Host ("  hot  #{0}  {1,8:N1} ms  (exit={2})" -f $i, $ms, $p2.ExitCode)
    Start-Sleep -Milliseconds 300
}

try { if (-not $resident.HasExited) { $resident.Kill() } } catch { }
try { $resident.WaitForExit(5000) | Out-Null } catch { }

Write-Host ""
if ($hot.Count -gt 0) {
    $h = Stats $hot.ToArray()
    Write-Host ("热路径   min {0:N0} / median {1:N0} / max {2:N0} ms   (n={3})" -f $h.Min, $h.Median, $h.Max, $hot.Count)
} else {
    Write-Host "热路径   没有有效样本" -ForegroundColor Yellow
}

Remove-Item Env:\MDREADER_DEBUG_LOG -ErrorAction SilentlyContinue
Remove-Item Env:\MDREADER_VAULT -ErrorAction SilentlyContinue
Remove-Item Env:\MDREADER_CONFIG_DIR -ErrorAction SilentlyContinue
exit 0
