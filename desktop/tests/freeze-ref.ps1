# 冻结视觉/性能参考基线
#
#   .\tests\freeze-ref.ps1
#   .\tests\freeze-ref.ps1 -Dist D:\mdreader\dist -HostRef D:\temp\hostref
#
# 做的事：
#   1. 把 dist\ 整体镜像到 hostref\（此刻的稳定产物）
#   2. 用 hostref 的 exe 截三张参考图到 tests\out\ref-*.png
#      a) 记忆库.md（真实 vault）  b) 空状态（不传文件）  c) 压力笔记（临时 vault）
#   3. 对 a) 和 c) 跑 --diag，输出 tests\out\ref-diag.txt
#   4. 写 tests\out\ref-manifest.txt（尺寸/字节/SHA256）
#
# 为什么用 hostref 而不是 dist：dist 随时可能被下一次 publish 覆盖，参考图必须钉在
# 一份不再变动的产物上。窗口尺寸也钉死（cfg\window.json），不随当前窗口记忆漂移。

param(
    [string]$Dist = "D:\mdreader\dist",
    [string]$HostRef = "D:\temp\hostref",
    [string]$StressVault = "D:\temp\refvault",
    [string]$OutDir = (Join-Path $PSScriptRoot "out")
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

$repo = Split-Path $PSScriptRoot -Parent
$realVault = $env:MDREADER_VAULT
if ([string]::IsNullOrWhiteSpace($realVault)) {
    $p = [Environment]::GetFolderPath("UserProfile")
    foreach ($cand in @((Join-Path $p "Documents\Obsidian Vault"),
                        (Join-Path ([Environment]::GetFolderPath("MyDocuments")) "Obsidian Vault"))) {
        if (Test-Path -LiteralPath $cand) { $realVault = $cand; break }
    }
}

$noteA = Join-Path $realVault "记忆库.md"
$noteC = Join-Path $StressVault "压力测试.md"
$cfgDir = Join-Path $HostRef "cfg"

if (-not (Test-Path -LiteralPath $Dist)) { throw "找不到 dist: $Dist" }
if (-not (Test-Path -LiteralPath $noteA)) { throw "找不到真实 vault 笔记: $noteA" }
if (-not (Test-Path -LiteralPath $noteC)) { throw "找不到压力笔记: $noteC（先建 $StressVault）" }

New-Item -ItemType Directory -Path $OutDir -Force | Out-Null

# ---------------------------------------------------------------- 1. 镜像产物
Write-Host "== 镜像 $Dist -> $HostRef"
$rc = & robocopy $Dist $HostRef /MIR /NFL /NDL /NJH /NJS /NP
if ($LASTEXITCODE -ge 8) { throw "robocopy 失败（退出码 $LASTEXITCODE）" }
$exe = Join-Path $HostRef "mdreader.exe"
if (-not (Test-Path -LiteralPath $exe)) { throw "hostref 里没有 mdreader.exe" }

# 窗口尺寸钉死，参考图不随别人的窗口记忆漂移
New-Item -ItemType Directory -Path $cfgDir -Force | Out-Null
$winJson = '{"x":0,"y":0,"w":1280,"h":840,"maximized":false}'
[System.IO.File]::WriteAllText((Join-Path $cfgDir "window.json"), $winJson, (New-Object System.Text.UTF8Encoding($false)))

$env:MDREADER_CONFIG_DIR = $cfgDir

# ---------------------------------------------------------------- 2. 截图
function Capture([string]$png, [string]$file, [string]$vault, [string]$tag, [switch]$Diag) {
    Remove-Item -LiteralPath $png -Force -ErrorAction SilentlyContinue
    $log = Join-Path $OutDir ("ref-capture-{0}.log" -f $tag)
    Remove-Item -LiteralPath $log -Force -ErrorAction SilentlyContinue
    $env:MDREADER_DEBUG_LOG = $log
    if ($vault) { $env:MDREADER_VAULT = $vault } else { Remove-Item Env:\MDREADER_VAULT -ErrorAction SilentlyContinue }

    $cliArgs = @("--capture", "`"$png`"")
    if ($Diag) { $cliArgs += "--diag" }
    if ($file) { $cliArgs += "`"$file`"" }

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath $exe -ArgumentList $cliArgs -PassThru
    if (-not $p.WaitForExit(60000)) { try { $p.Kill() } catch { }; throw "$tag 截图超时" }
    $sw.Stop()

    if (-not (Test-Path -LiteralPath $png)) { throw "$tag 没有产出 $png（看 $log）" }
    $bytes = (Get-Item -LiteralPath $png).Length
    if ($bytes -lt 5000) { throw "$tag 截图只有 $bytes 字节（看 $log）" }
    Write-Host ("  {0,-10} {1,8:N0} B  {2:N0} ms  {3}" -f $tag, $bytes, $sw.Elapsed.TotalMilliseconds, $png)
    return [pscustomobject]@{ Tag = $tag; Png = $png; Log = $log; Ms = $sw.Elapsed.TotalMilliseconds }
}

Write-Host "== 截图（hostref exe）"
$refA = Capture (Join-Path $OutDir "ref-a-vault.png") $noteA $realVault "a-vault" -Diag
$refB = Capture (Join-Path $OutDir "ref-b-empty.png") $null $realVault "b-empty"
$refC = Capture (Join-Path $OutDir "ref-c-stress.png") $noteC $StressVault "c-stress" -Diag

# ---------------------------------------------------------------- 3. diag 汇总
$diagFile = Join-Path $OutDir "ref-diag.txt"
$sb = New-Object System.Text.StringBuilder
[void]$sb.AppendLine("# mdreader 参考 diag（hostref exe，窗口 1280x840 DIP 钉死）")
[void]$sb.AppendLine("# 生成：tests\freeze-ref.ps1   日期：$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')")
foreach ($r in @($refA, $refC)) {
    [void]$sb.AppendLine("")
    [void]$sb.AppendLine("## $($r.Tag)  $($r.Png)")
    if (Test-Path -LiteralPath $r.Log) {
        $diagLines = Get-Content -LiteralPath $r.Log -Encoding utf8 | Where-Object { $_ -match '^\[diag(-win)?\]' }
        if ($diagLines) { foreach ($l in $diagLines) { [void]$sb.AppendLine($l) } }
        else { [void]$sb.AppendLine("(日志里没有 [diag] 行)") }
    } else {
        [void]$sb.AppendLine("(没有日志 $($r.Log))")
    }
}
[System.IO.File]::WriteAllText($diagFile, $sb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
Write-Host "  diag -> $diagFile"

# ---------------------------------------------------------------- 4. manifest
$manifest = Join-Path $OutDir "ref-manifest.txt"
$mb = New-Object System.Text.StringBuilder
[void]$mb.AppendLine("# mdreader 参考基线清单")
[void]$mb.AppendLine("# 生成：tests\freeze-ref.ps1   日期：$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')")
[void]$mb.AppendLine("# hostref=$HostRef")
[void]$mb.AppendLine("# 真实 vault=$realVault")
[void]$mb.AppendLine("# 压力 vault=$StressVault")
[void]$mb.AppendLine("")
[void]$mb.AppendLine("## 参考图")
[void]$mb.AppendLine(("{0,-18} {1,-12} {2,10} {3}" -f "文件", "尺寸", "字节", "SHA256"))
foreach ($r in @($refA, $refB, $refC)) {
    $img = [System.Drawing.Image]::FromFile($r.Png)
    $dims = "{0}x{1}" -f $img.Width, $img.Height
    $img.Dispose()
    $sha = (Get-FileHash -LiteralPath $r.Png -Algorithm SHA256).Hash
    [void]$mb.AppendLine(("{0,-18} {1,-12} {2,10:N0} {3}" -f (Split-Path $r.Png -Leaf), $dims, (Get-Item -LiteralPath $r.Png).Length, $sha))
}
[void]$mb.AppendLine("")
[void]$mb.AppendLine("## 其余产物")
foreach ($f in @($diagFile)) {
    $sha = (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash
    [void]$mb.AppendLine(("{0,-24} {1,10:N0} {2}" -f (Split-Path $f -Leaf), (Get-Item -LiteralPath $f).Length, $sha))
}
[void]$mb.AppendLine("")
[void]$mb.AppendLine("## hostref 全部文件 SHA256")
$hostFiles = @(Get-ChildItem -LiteralPath $HostRef -Recurse -File | Where-Object { $_.FullName -notlike "$cfgDir*" } | Sort-Object FullName)
foreach ($f in $hostFiles) {
    $rel = $f.FullName.Substring($HostRef.Length + 1)
    $sha = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash
    [void]$mb.AppendLine(("{0,-52} {1,10:N0} {2}" -f $rel, $f.Length, $sha))
}
[System.IO.File]::WriteAllText($manifest, $mb.ToString(), (New-Object System.Text.UTF8Encoding($false)))
Write-Host "  manifest -> $manifest"

Remove-Item Env:\MDREADER_DEBUG_LOG -ErrorAction SilentlyContinue
Remove-Item Env:\MDREADER_VAULT -ErrorAction SilentlyContinue
Remove-Item Env:\MDREADER_CONFIG_DIR -ErrorAction SilentlyContinue
Write-Host ""
Write-Host "DONE  3 张参考图 + diag + manifest 都在 $OutDir" -ForegroundColor Green
exit 0
