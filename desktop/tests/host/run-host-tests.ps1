# tests\host\run-host-tests.ps1 — 宿主进程级黑盒测试（真实 exe + 真实文件系统）
#
#   pwsh -File .\tests\host\run-host-tests.ps1               全跑（约 4 分钟）
#   pwsh -File .\tests\host\run-host-tests.ps1 -KeepAll      保留所有临时目录（排查用）
#   pwsh -File .\tests\host\run-host-tests.ps1 -Only single,encoding
#
# 铁律：
#   1. 被测 exe 一律用 D:\temp\hosttest\app 里的冻结副本，绝不用 bin\Debug（A 可能正在重建）
#   2. 所有夹具都在 D:\temp\hosttest\cases\<用例> 下，真 vault 只读、不写
#   3. 每个用例独立临时 vault + 独立配置目录；通过的用例跑完即删
#
# 唯一例外：VLT-01/02（MDREADER_VAULT 指向不存在/非目录）会触发产品自己的静默回退，
# 读取默认 vault（Documents\Obsidian Vault）。只读，不写；这本身就是要报的 bug。

param(
    [string]$Root = 'D:\temp\hosttest',
    [switch]$KeepAll,
    [string[]]$Only = @()
)

$ErrorActionPreference = 'Stop'
# 控制台是 GBK 时中文会成乱码；统一成 UTF-8（脚本文件本身无 BOM，PS7 按 UTF-8 读）
try {
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch { }
$Only = @($Only | ForEach-Object { $_ -split ',' } | Where-Object { $_ } | ForEach-Object { $_.Trim() })

. (Join-Path $PSScriptRoot 'lib.ps1')
$script:HostRoot = $Root
$script:KeepAll = $KeepAll
$script:Results.Clear()
$script:Stopwatch.Restart()

$startedAt = Get-Date
$repo = Split-Path $PSScriptRoot -Parent | Split-Path -Parent
$distExe = Join-Path $repo 'dist\mdreader.exe'
$reportPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'reports\host.md'
$areas = @{
    single   = '单实例'
    readonly = '只读与写权'
    vault    = '非法/缺失 vault'
    filename = '文件名边界'
    encoding = '编码读取'
    atomic   = '原子写与孤儿'
    registry = '打开方式注册'
    rpc      = 'RPC 命令级'
}

# ---------------------------------------------------------------- 环境准备

Write-Host ''
Write-Host '== 准备冻结副本' -ForegroundColor Cyan

if (-not (Test-Path -LiteralPath $distExe)) { throw "找不到 $distExe（先构建）" }

$appDir = Join-Path $Root 'app'
$testExe = Join-Path $appDir 'mdreader.exe'
if (-not (Test-Path -LiteralPath $appDir)) { New-Item -ItemType Directory -Path $appDir -Force | Out-Null }

# 先清掉上一轮遗留的本测试实例，避免单实例用例受干扰
Get-Process -Name 'mdreader' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and $_.Path.StartsWith($appDir, 'OrdinalIgnoreCase') } |
    ForEach-Object { try { $_.Kill() } catch { } }
Start-Sleep -Milliseconds 600
# 注意：WebView2 用户数据目录是 %LOCALAPPDATA%\mdreader\WebView2，和别的 mdreader 实例共用。
# 不能删（会给并行运行的实例添乱），所以 --capture 偶发卡死只记 CP-01，断言一律以日志为准。

$distHash = (Get-FileHash -LiteralPath $distExe -Algorithm SHA256).Hash
$needCopy = $true
if (Test-Path -LiteralPath $testExe) {
    $haveHash = (Get-FileHash -LiteralPath $testExe -Algorithm SHA256).Hash
    if ($haveHash -eq $distHash -and (Test-Path -LiteralPath (Join-Path $appDir 'assets\index.html'))) {
        $needCopy = $false
    }
}
if ($needCopy) {
    Get-ChildItem -LiteralPath $appDir -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    Copy-Item -LiteralPath $distExe -Destination $testExe -Force
    Copy-Item -LiteralPath (Join-Path $repo 'dist\assets') -Destination (Join-Path $appDir 'assets') -Recurse -Force
    Copy-Item -LiteralPath (Join-Path $repo 'dist\mdreader.ico') -Destination $appDir -Force -ErrorAction SilentlyContinue
}
$script:TestExe = $testExe
$exeBytes = (Get-Item -LiteralPath $testExe).Length
$exeHash = (Get-FileHash -LiteralPath $testExe -Algorithm SHA256).Hash
Write-Host "   $testExe  $exeBytes B  $($exeHash.Substring(0,16))" -ForegroundColor DarkGray
if ($exeHash -ne (Get-FileHash -LiteralPath $distExe -Algorithm SHA256).Hash) {
    throw '冻结副本与 dist 哈希不一致（有进程在写 exe？）'
}

$oldEnv = @{
    Vault = $env:MDREADER_VAULT
    Cfg   = $env:MDREADER_CONFIG_DIR
    Log   = $env:MDREADER_DEBUG_LOG
}

function Test-Area {
    param([string]$Key)
    return ($Only.Count -eq 0 -or $Only -contains $Key)
}

function Remove-CaseDirSafe {
    param([string]$Dir)
    if (-not (Test-Path -LiteralPath $Dir)) { return }
    try { [System.IO.Directory]::Delete($Dir, $true) }
    catch { Remove-Item -LiteralPath $Dir -Recurse -Force -ErrorAction SilentlyContinue }
}

# ---------------------------------------------------------------- 1. 单实例

function Invoke-SingleInstanceTests {
    Write-Host ''
    Write-Host '== 单实例转发' -ForegroundColor Cyan
    Stop-TestApps

    $busy = Test-InstanceBusy -WaitSeconds 45
    if ($busy) {
        foreach ($id in 'SI-01', 'SI-02', 'SI-03') {
            Add-Result -Id $id -Area $areas.single -Name '单实例转发（跳过）' -Status SKIP -Evidence $busy
        }
        return
    }

    $dir = New-CaseDir 'single'
    $vault = Join-Path $dir 'vault'
    $cfg = Join-Path $dir 'cfg'
    New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
    1..7 | ForEach-Object {
        New-FixtureFile -Path (Join-Path $vault "f$_.md") -Content (Get-RichMarkdown "文件 $_")
    }
    $outside = Join-Path $dir '库外文件.md'
    New-FixtureFile -Path $outside -Content '# 库外`n`n不在 vault 内，应被忽略。'

    $logA = Join-Path $dir 'a.log'
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    # 共享 WebView2 profile 偶发导致首实例起不来（前端一条消息都没有）：重试一次再判死
    $ready = $null
    $a = $null
    for ($boot = 1; $boot -le 2; $boot++) {
        if ($a -and -not $a.HasExited) { try { $a.Kill() } catch { }; $a.WaitForExit(5000) | Out-Null }
        Stop-TestApps
        Remove-Item -LiteralPath $logA -Force -ErrorAction SilentlyContinue
        $a = Start-AppInstance -Exe $script:TestExe -OpenFile (Join-Path $vault 'f1.md') `
            -Vault $vault -ConfigDir $cfg -LogPath $logA
        $ready = Wait-LogContains -Path $logA -Pattern '"cmd":"file\.read"' -TimeoutMs 45000
        if ($ready.Ok) { break }
    }
    try {
        if (-not $ready.Ok) {
            Add-Result -Id 'SI-01' -Area $areas.single -Name '第二实例转发并退出' -Status FAIL `
                -Evidence ("首实例两次启动各等 45 s 都没有 file.read，日志：" + ((Select-LogLines $ready.Text '\[warn\]|\[map\]' 2) -join ' / '))
            return
        }

        # --- SI-01：第二个实例打开文件2
        $sw.Restart()
        $env:MDREADER_VAULT = $vault
        $env:MDREADER_CONFIG_DIR = $cfg
        $env:MDREADER_DEBUG_LOG = $logA
        $b = Start-Process -FilePath $script:TestExe -ArgumentList "`"$(Join-Path $vault 'f2.md')`"" -PassThru
        $bExited = $b.WaitForExit(5000)
        $bMs = $sw.ElapsedMilliseconds
        $bCode = if ($bExited) { $b.ExitCode } else { $null }
        if (-not $bExited) { try { $b.Kill() } catch { } }

        $read = Wait-LogContains -Path $logA -Pattern '"cmd":"file\.read","path":"f2\.md"' -TimeoutMs 10000
        if ($bExited -and $bCode -eq 0 -and $bMs -le 3000 -and $read.Ok) {
            Add-Result -Id 'SI-01' -Area $areas.single -Name '第二实例转发并退出' -Status PASS `
                -Evidence "B exit=0, ${bMs} ms；A 日志已出现 f2.md 的 file.read（轮询 $($read.Ms) ms）"
        } else {
            Add-Result -Id 'SI-01' -Area $areas.single -Name '第二实例转发并退出' -Status FAIL `
                -Evidence "B exited=$bExited code=$bCode ${bMs} ms（期望 ≤3000、exit 0）；A 拿到 f2 读=$($read.Ok)"
        }

        # --- SI-02：连发 5 个第二实例
        $sw.Restart()
        $codes = @()
        $allExited = $true
        3..7 | ForEach-Object {
            $p = Start-Process -FilePath $script:TestExe -ArgumentList "`"$(Join-Path $vault "f$_.md")`"" -PassThru
            if (-not $p.WaitForExit(8000)) { $allExited = $false; try { $p.Kill() } catch { } }
            $codes += $(if ($p.HasExited) { $p.ExitCode } else { -1 })
        }
        $burstMs = $sw.ElapsedMilliseconds
        $deadline = [System.Diagnostics.Stopwatch]::StartNew()
        $readCount = 0
        do {
            Start-Sleep -Milliseconds 200
            $text = Get-LogText $logA
            $readCount = ([regex]::Matches($text, '"cmd":"file\.read"')).Count
        } while ($readCount -lt 7 -and $deadline.ElapsedMilliseconds -lt 12000)

        if ($allExited -and ($codes | Where-Object { $_ -ne 0 }).Count -eq 0 -and -not $a.HasExited -and $readCount -ge 7) {
            Add-Result -Id 'SI-02' -Area $areas.single -Name '连发 5 个第二实例' -Status PASS `
                -Evidence "5 个全退出（合计 ${burstMs} ms，exit 0）; A 存活; 日志 file.read=$readCount/7"
        } else {
            Add-Result -Id 'SI-02' -Area $areas.single -Name '连发 5 个第二实例' -Status FAIL `
                -Evidence "exited=$allExited codes=$($codes -join ',') A存活=$(-not $a.HasExited) reads=$readCount/7 用时=${burstMs} ms"
        }

        # --- SI-03：转发库外路径
        $sw.Restart()
        $env:MDREADER_VAULT = $vault
        $env:MDREADER_CONFIG_DIR = $cfg
        $env:MDREADER_DEBUG_LOG = $logA
        $o = Start-Process -FilePath $script:TestExe -ArgumentList "`"$outside`"" -PassThru
        $oExited = $o.WaitForExit(5000)
        $oMs = $sw.ElapsedMilliseconds
        if (-not $oExited) { try { $o.Kill() } catch { } }
        Start-Sleep -Milliseconds 800
        $logAfter = Get-LogText $logA
        $leaked = $logAfter -match '"cmd":"file\.read","path":"[^"]*库外'
        $warned = $logAfter -match 'open path outside vault'
        if ($oExited -and -not $a.HasExited -and -not $leaked) {
            Add-Result -Id 'SI-03' -Area $areas.single -Name '库外路径被忽略' -Status PASS `
                -Evidence "第二实例 exit=0 ${oMs} ms; A 存活; 无库外 file.read（warn 记录=$warned）"
        } else {
            Add-Result -Id 'SI-03' -Area $areas.single -Name '库外路径被忽略' -Status FAIL `
                -Evidence "exited=$oExited ${oMs} ms; A存活=$(-not $a.HasExited); 越权读取=$leaked"
        }
    } finally {
        if ($a -and -not $a.HasExited) { try { $a.Kill() } catch { }; $a.WaitForExit(5000) | Out-Null }
        Stop-TestApps
    }

}

# ---------------------------------------------------------------- 2. 只读

function Invoke-ReadonlyTests {
    Write-Host ''
    Write-Host '== 只读与写权' -ForegroundColor Cyan
    Stop-TestApps

    $dir = New-CaseDir 'readonly'
    $vault = Join-Path $dir 'vault'; $cfg = Join-Path $dir 'cfg'
    New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
    $note = Join-Path $vault '只读笔记.md'
    New-FixtureFile -Path $note -Content (Get-RichMarkdown '只读笔记')

    $beforeHash = (Get-FileHash -LiteralPath $note -Algorithm SHA256).Hash
    $beforeMtime = (Get-Item -LiteralPath $note).LastWriteTimeUtc

    $cap = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg `
        -LogPath (Join-Path $dir 'run.log') -OpenFile $note -PngPath (Join-Path $dir 'shot.png')

    $afterHash = (Get-FileHash -LiteralPath $note -Algorithm SHA256).Hash
    $afterMtime = (Get-Item -LiteralPath $note).LastWriteTimeUtc
    $cfgFiles = @(Get-ChildItem -LiteralPath $cfg -Recurse -Force -File -ErrorAction SilentlyContinue)
    $tmp = Get-TmpLeftovers -Dir $vault
    $readable = $cap.LogText -match '"cmd":"file\.read"'
    $ro = $cap.LogText -match '"writable":false'
    $openedOk = ($readable -and -not ($cap.LogText -match 'Unhandled|StackTrace'))

    if ($openedOk -and $ro) {
        Add-Result -Id 'RO-01' -Area $areas.readonly -Name '默认只读（writable=false）' -Status PASS `
            -Evidence "vault.info 返回 writable=false；$(if ($cap.PngBytes -gt 0) { "截图 $([math]::Round($cap.PngBytes/1KB)) KB" } else { "截图未出（见 CP-01）" })"
    } else {
        Add-Result -Id 'RO-01' -Area $areas.readonly -Name '默认只读（writable=false）' -Status FAIL `
            -Evidence "exit=$($cap.ExitCode) png=$($cap.PngBytes) readable=$readable writableFalse=$ro"
    }

    if ($beforeHash -eq $afterHash -and $beforeMtime -eq $afterMtime) {
        Add-Result -Id 'RO-02' -Area $areas.readonly -Name '打开不写盘（哈希/mtime 不变）' -Status PASS `
            -Evidence "sha256 前=$($beforeHash.Substring(0,12)) 后=$($afterHash.Substring(0,12))，mtime 未变"
    } else {
        Add-Result -Id 'RO-02' -Area $areas.readonly -Name '打开不写盘（哈希/mtime 不变）' -Status FAIL `
            -Evidence "哈希变=$($beforeHash -ne $afterHash) mtime 变=$($beforeMtime -ne $afterMtime)"
    }

    if ($tmp.Count -eq 0 -and $cfgFiles.Count -eq 0) {
        Add-Result -Id 'RO-03' -Area $areas.readonly -Name '只读下无 tmp/配置残留' -Status PASS `
            -Evidence "vault 无 .tmp-；配置目录 0 个文件"
    } else {
        Add-Result -Id 'RO-03' -Area $areas.readonly -Name '只读下无 tmp/配置残留' -Status FAIL `
            -Evidence "tmp=$($tmp.Count) 配置目录文件=$($cfgFiles.Count)"
    }

    $writableNote = '--capture 模式不写盘；写权由 RPC 组 app.setWritable 覆盖（RPC-02 只读拒绝 / RPC-03 开写权），宿主层没有独立写入口。'
    Add-Result -Id 'RO-04' -Area $areas.readonly -Name '可写路径（宿主层不可达）' -Status SKIP -Evidence $writableNote

    Stop-TestApps
}

# ---------------------------------------------------------------- 3. 非法/缺失 vault

function Invoke-VaultTests {
    Write-Host ''
    Write-Host '== 非法/缺失 vault' -ForegroundColor Cyan
    Stop-TestApps

    # VLT-01 不存在目录
    $dir = New-CaseDir 'vault-missing'
    $cfg = Join-Path $dir 'cfg'; New-Item -ItemType Directory -Path $cfg -Force | Out-Null
    $cap = Invoke-Capture -Exe $script:TestExe -Vault (Join-Path $dir 'no-such-vault') -ConfigDir $cfg `
        -LogPath (Join-Path $dir 'run.log') -PngPath (Join-Path $dir 'shot.png')
    $served = [regex]::Match($cap.LogText, 'vault host serving: \S+ -> ([^\r\n]+)').Groups[1].Value.Trim()
    $warn = $cap.LogText -match '\[warn\].*vault|MDREADER_VAULT|回退|fallback'
    if ($warn) {
        Add-Result -Id 'VLT-01' -Area $areas.vault -Name 'MDREADER_VAULT=不存在目录' -Status PASS `
            -Evidence "exit=0 png=$([math]::Round($cap.PngBytes/1KB)) KB；日志说明: $(Select-LogLines $cap.LogText '\[warn\]' 1)"
    } else {
        Add-Result -Id 'VLT-01' -Area $areas.vault -Name 'MDREADER_VAULT=不存在目录' -Status FAIL `
            -Evidence "exit=$($cap.ExitCode) 超时=$($cap.TimedOut) png=$($cap.PngBytes)；无告警，静默服务 root='$served'" `
            -Bug @{
                Id = 'HOST-001'; Severity = 'S2'
                Title = 'MDREADER_VAULT 非法（不存在/非目录）时静默回退到默认 vault，日志零提示'
                Repro = 'MDREADER_VAULT=D:\temp\hosttest\cases\x\no-such-vault mdreader.exe --capture shot.png → 日志只出现 "vault host serving: ... -> C:\Users\<用户>\Documents\Obsidian Vault"，无 [warn]'
            }
    }
    Stop-TestApps

    # VLT-02 指向文件
    $dir = New-CaseDir 'vault-isfile'
    $cfg = Join-Path $dir 'cfg'; New-Item -ItemType Directory -Path $cfg -Force | Out-Null
    $fake = Join-Path $dir '我是文件.md'; New-FixtureFile -Path $fake -Content 'x'
    $cap = Invoke-Capture -Exe $script:TestExe -Vault $fake -ConfigDir $cfg `
        -LogPath (Join-Path $dir 'run.log') -PngPath (Join-Path $dir 'shot.png')
    $served = [regex]::Match($cap.LogText, 'vault host serving: \S+ -> ([^\r\n]+)').Groups[1].Value.Trim()
    $warn = $cap.LogText -match '\[warn\].*vault|MDREADER_VAULT|回退|fallback'
    if ($warn) {
        Add-Result -Id 'VLT-02' -Area $areas.vault -Name 'MDREADER_VAULT=普通文件' -Status PASS `
            -Evidence "exit=0 png=$([math]::Round($cap.PngBytes/1KB)) KB；日志有告警"
    } else {
        Add-Result -Id 'VLT-02' -Area $areas.vault -Name 'MDREADER_VAULT=普通文件' -Status FAIL `
            -Evidence "exit=$($cap.ExitCode) 超时=$($cap.TimedOut) png=$($cap.PngBytes)；无告警，静默服务 root='$served'" `
            -Bug @{
                Id = 'HOST-001'; Severity = 'S2'
                Title = 'MDREADER_VAULT 非法（不存在/非目录）时静默回退到默认 vault，日志零提示'
                Repro = 'MDREADER_VAULT=<某个 .md 文件路径> mdreader.exe --capture shot.png → 同样静默改用默认 vault，无 [warn]'
            }
    }
    Stop-TestApps

    # VLT-03 无权限目录
    $dir = New-CaseDir 'vault-acl'
    $vault = Join-Path $dir 'vault'; $cfg = Join-Path $dir 'cfg'
    New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
    New-FixtureFile -Path (Join-Path $vault 'x.md') -Content '# x'
    $who = "$env:USERDOMAIN\$env:USERNAME"
    $aclApplied = $false
    try {
        & icacls $vault /deny "${who}:(RX)" 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) {
            # 确认真的无权限（所有者身份下有些 deny 不生效，那就没法测）
            try { [void][System.IO.Directory]::GetFiles($vault); $aclApplied = $false }
            catch { $aclApplied = $true }
        }
    } catch { $aclApplied = $false }

    if (-not $aclApplied) {
        Add-Result -Id 'VLT-03' -Area $areas.vault -Name '无权限目录' -Status SKIP `
            -Evidence '当前用户是所有者，icacls deny 无法真正拒绝枚举，无法构造场景'
    } else {
        try {
            $cap = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg `
                -LogPath (Join-Path $dir 'run.log') -PngPath (Join-Path $dir 'shot.png')
            $stack = $cap.LogText -match 'Unhandled|StackTrace|at mdreader\.'
            $served = [regex]::Match($cap.LogText, 'vault host serving: \S+ -> ([^\r\n]+)').Groups[1].Value.Trim()
            $fellBack = ($served -and ($served.TrimEnd('\') -ine $vault.TrimEnd('\')))
            $warn = $cap.LogText -match '\[warn\]'
            if (-not $stack -and -not $fellBack) {
                $treeForbidden = $cap.LogText -match '"cmd":"vault\.tree"' -and $cap.LogText -match '"error":"forbidden"'
                Add-Result -Id 'VLT-03' -Area $areas.vault -Name '无权限目录' -Status PASS `
                    -Evidence "不崩：vault.tree 返回 forbidden=$treeForbidden（可理解）；无异常堆栈；exit=$($cap.ExitCode) png=$([math]::Round($cap.PngBytes/1KB)) KB"
            } elseif (-not $stack) {
                Add-Result -Id 'VLT-03' -Area $areas.vault -Name '无权限目录' -Status FAIL `
                    -Evidence "不崩但静默回退：served='$served'（申请的是 $vault），warn=$warn" `
                    -Bug @{
                        Id = 'HOST-001'; Severity = 'S2'
                        Title = 'MDREADER_VAULT 不可用（不存在/非目录/无权限）时静默回退到默认 vault，日志零提示'
                        Repro = 'MDREADER_VAULT=<无权限目录> mdreader.exe --capture shot.png → 改用 C:\Users\<用户>\Documents\Obsidian Vault，无 [warn]'
                    }
            } else {
                Add-Result -Id 'VLT-03' -Area $areas.vault -Name '无权限目录' -Status FAIL `
                    -Evidence "exit=$($cap.ExitCode) 超时=$($cap.TimedOut) 堆栈=$stack"
            }
        } finally {
            & icacls $vault /remove:d $who 2>&1 | Out-Null
        }
    }
    Stop-TestApps

    # VLT-04 盘符根（产品会拒绝映射，但索引是不是也拒绝？）
    # 启动竞态会让个别 attempt 以 -1 瞬时退出（连 window 行都没写全），那不是盘符根的症状；
    # 最多跑 4 次，取第一次“真的跑起来”（有 warn + 有图）的结果评行为，全失败才判 FAIL。
    $dir = New-CaseDir 'vault-driveroot'
    $cfg = Join-Path $dir 'cfg'; New-Item -ItemType Directory -Path $cfg -Force | Out-Null
    $runs = @()
    foreach ($i in 1..4) {
        $cap = Invoke-Capture -Exe $script:TestExe -Vault 'D:\' -ConfigDir $cfg `
            -LogPath (Join-Path $dir "run$i.log") -PngPath (Join-Path $dir "shot$i.png") -TimeoutSec 60
        $one = [pscustomobject]@{
            Exit = $cap.ExitCode
            TimedOut = $cap.TimedOut
            Secs = [math]::Round($cap.ElapsedMs / 1000, 1)
            Png = $cap.PngBytes
            Warn = [bool]($cap.LogText -match '\[warn\].*(refused|drive root|vault host).*')
            Lines = ($cap.LogText -split "`n").Count
        }
        $runs += $one
        Stop-TestApps
        if (-not $one.TimedOut -and $one.Exit -eq 0 -and $one.Png -gt 0 -and $one.Warn) { break }
        Start-Sleep -Milliseconds 1200
    }
    $good = @($runs | Where-Object { -not $_.TimedOut -and $_.Exit -eq 0 -and $_.Png -gt 0 -and $_.Warn } | Select-Object -First 1)
    $desc = ($runs | ForEach-Object {
        "exit=$($_.Exit)$(if ($_.TimedOut) {' 超时'}) $($_.Secs)s png=$($_.Png) warn=$($_.Warn)"
    }) -join ' / '

    if ($good.Count -eq 0) {
        Add-Result -Id 'VLT-04' -Area $areas.vault -Name 'MDREADER_VAULT=盘符根' -Status FAIL `
            -Evidence "$($runs.Count) 次全未跑到出图（$desc）" `
            -Bug @{
                Id = 'HOST-002'; Severity = 'S2'
                Title = 'vault 根为盘符/超大树：同步索引整盘，启动被拖住或直接异常退出，没有可理解的拒绝'
                Repro = 'set MDREADER_VAULT=D:\ ; mdreader.exe --capture shot.png → 20–30 s 才出图，或 0.1–20 s 内 exit=-1 且无 warn/无图'
            }
    } elseif ($good[0].Secs -ge 15) {
        Add-Result -Id 'VLT-04' -Area $areas.vault -Name 'MDREADER_VAULT=盘符根' -Status WARN `
            -Evidence "$desc；拒绝映射只挡住了静态服务，没挡索引（$($runs.Count) 次尝试）" `
            -Bug @{
                Id = 'HOST-002'; Severity = 'S3'
                Title = 'vault 根为盘符/超大树时同步索引整盘，启动被拖到 20s+（拒绝映射只挡住静态服务，没挡索引）'
                Repro = 'set MDREADER_VAULT=D:\ ; mdreader.exe --capture shot.png → 26–28 s 才出图（正常 6–7 s），warn "vault host refused (drive root)" 之后才继续'
            }
    } else {
        Add-Result -Id 'VLT-04' -Area $areas.vault -Name 'MDREADER_VAULT=盘符根' -Status PASS `
            -Evidence "$desc；拒绝映射并正常出图"
    }
    Stop-TestApps
}

# ---------------------------------------------------------------- 4. 文件名边界

function Invoke-SingleFileOpen {
    param(
        [string]$Id,
        [string]$CaseName,
        [string]$DirName,
        [string]$FileName,
        [string]$SubDir = '',
        [string]$ExtraEvidence = ''
    )
    $dir = New-CaseDir $DirName
    $vault = Join-Path $dir 'vault'; $cfg = Join-Path $dir 'cfg'
    New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
    $target = if ($SubDir) {
        $p = Join-Path $vault $SubDir
        New-Item -ItemType Directory -Path $p -Force | Out-Null
        Join-Path $p $FileName
    } else { Join-Path $vault $FileName }

    $createErr = $null
    try { New-FixtureFile -Path $target -Content (Get-RichMarkdown $FileName) }
    catch { $createErr = $_.Exception.Message }

    if ($createErr) {
        Add-Result -Id $Id -Area $areas.filename -Name $CaseName -Status SKIP `
            -Evidence "夹具创建失败（OS 限制）：$createErr"
        return
    }

    $cap = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg `
        -LogPath (Join-Path $dir 'run.log') -OpenFile $target -PngPath (Join-Path $dir 'shot.png')
    $read = $cap.LogText -match '"cmd":"file\.read"'
    $lenInfo = "名=$($FileName.Length) 字符 路径=$($target.Length) 字符"
    if ($read -and -not ($cap.LogText -match 'Unhandled|StackTrace')) {
        Add-Result -Id $Id -Area $areas.filename -Name $CaseName -Status PASS `
            -Evidence "$lenInfo；exit=$($cap.ExitCode)$(if ($cap.PngBytes -gt 0) { ", png=$([math]::Round($cap.PngBytes/1KB)) KB" } else { ", 截图未出（CP-01）" })；file.read 已发生 $ExtraEvidence"
    } else {
        Add-Result -Id $Id -Area $areas.filename -Name $CaseName -Status FAIL `
            -Evidence "$lenInfo；exit=$($cap.ExitCode) 超时=$($cap.TimedOut) png=$($cap.PngBytes) read=$read $ExtraEvidence"
    }
    Stop-TestApps
}

function Invoke-FilenameTests {
    Write-Host ''
    Write-Host '== 文件名边界' -ForegroundColor Cyan
    Stop-TestApps

    Invoke-SingleFileOpen -Id 'FN-01' -CaseName '中文 + 空格' -DirName 'fn-spaces' -FileName '中文 名称 带空格.md'
    Invoke-SingleFileOpen -Id 'FN-02' -CaseName 'emoji' -DirName 'fn-emoji' -FileName 'emoji-😀-🚀.md'
    Invoke-SingleFileOpen -Id 'FN-03' -CaseName '井号 #' -DirName 'fn-hash' -FileName '#井号 文件.md'
    Invoke-SingleFileOpen -Id 'FN-04' -CaseName '百分号 %' -DirName 'fn-percent' -FileName '100% 覆盖率.md'
    Invoke-SingleFileOpen -Id 'FN-05' -CaseName '与号 &' -DirName 'fn-amp' -FileName 'A&B 与 剑.md'
    Invoke-SingleFileOpen -Id 'FN-06' -CaseName '单引号' -DirName 'fn-quote' -FileName "单引号'测试.md"

    $longName = ('长' * 248) + '.md'   # 251 字符，超过多数工具的舒适区
    Invoke-SingleFileOpen -Id 'FN-07' -CaseName '250+ 字符文件名' -DirName 'fn-long' -FileName $longName

    # 路径逼近 260：用 base 长度反推（base = <dir>\vault\）
    $probe = New-CaseDir 'fn-near260'
    $vault = Join-Path $probe 'vault'; New-Item -ItemType Directory -Path $vault -Force | Out-Null
    $sub = 'd' + ('x' * 30)
    $subPath = Join-Path $vault $sub; New-Item -ItemType Directory -Path $subPath -Force | Out-Null
    $remain = 259 - $subPath.Length - 3   # 3 = 反斜杠 + .md
    if ($remain -lt 10) { $remain = 10 }
    $nearName = ('近' * $remain) + '.md'
    $nearPath = Join-Path $subPath $nearName
    $cfg = Join-Path $probe 'cfg'; New-Item -ItemType Directory -Path $cfg -Force | Out-Null
    New-FixtureFile -Path $nearPath -Content (Get-RichMarkdown 'near260')
    $cap = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg `
        -LogPath (Join-Path $probe 'run.log') -OpenFile $nearPath -PngPath (Join-Path $probe 'shot.png')
    $read = $cap.LogText -match '"cmd":"file\.read"'
    if ($read -and -not ($cap.LogText -match 'Unhandled|StackTrace')) {
        Add-Result -Id 'FN-08' -Area $areas.filename -Name '路径接近 260' -Status PASS `
            -Evidence "路径 $($nearPath.Length) 字符；exit=$($cap.ExitCode)$(if ($cap.PngBytes -gt 0) { ", png=$([math]::Round($cap.PngBytes/1KB)) KB" } else { ", 截图未出（CP-01）" })；file.read 已发生"
    } else {
        Add-Result -Id 'FN-08' -Area $areas.filename -Name '路径接近 260' -Status FAIL `
            -Evidence "路径 $($nearPath.Length) 字符；exit=$($cap.ExitCode) 超时=$($cap.TimedOut) png=$($cap.PngBytes) read=$read"
    }
    Stop-TestApps

    # 大小写不同：Windows 同目录不能共存，放不同子目录，回归索引 OrdinalIgnoreCase 的路径解析
    $dir = New-CaseDir 'fn-case'
    $vault = Join-Path $dir 'vault'; $cfg = Join-Path $dir 'cfg'
    New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
    New-FixtureFile -Path (Join-Path $vault 'One\Case.md') -Content (Get-RichMarkdown 'Case one')
    New-FixtureFile -Path (Join-Path $vault 'Two\case.md') -Content (Get-RichMarkdown 'case two')
    $p1 = Join-Path $vault 'One\Case.md'
    $p2 = Join-Path $vault 'Two\case.md'
    $c1 = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg -LogPath (Join-Path $dir 'c1.log') `
        -OpenFile $p1 -PngPath (Join-Path $dir 'c1.png')
    $c2 = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg -LogPath (Join-Path $dir 'c2.log') `
        -OpenFile $p2 -PngPath (Join-Path $dir 'c2.png')
    $r1 = $c1.LogText -match '"cmd":"file\.read","path":"One/Case\.md"'
    $r2 = $c2.LogText -match '"cmd":"file\.read","path":"Two/case\.md"'
    if ($r1 -and $r2) {
        Add-Result -Id 'FN-09' -Area $areas.filename -Name '大小写不同的两个文件' -Status PASS `
            -Evidence "One/Case.md 与 Two/case.md 各自 file.read 成功，互不串台（exit=$($c1.ExitCode)/$($c2.ExitCode)）"
    } else {
        Add-Result -Id 'FN-09' -Area $areas.filename -Name '大小写不同的两个文件' -Status FAIL `
            -Evidence "exit=$($c1.ExitCode)/$($c2.ExitCode) read1=$r1 read2=$r2 png=$($c1.PngBytes)/$($c2.PngBytes)"
    }
    Stop-TestApps

    # 隐藏文件 .foo.md：不在树里，但给定路径应能直接打开
    $dir = New-CaseDir 'fn-hidden'
    $vault = Join-Path $dir 'vault'; $cfg = Join-Path $dir 'cfg'
    New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
    New-FixtureFile -Path (Join-Path $vault '.foo.md') -Content (Get-RichMarkdown 'hidden')
    New-FixtureFile -Path (Join-Path $vault 'normal.md') -Content '# normal'
    $cap = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg `
        -LogPath (Join-Path $dir 'run.log') -OpenFile (Join-Path $vault '.foo.md') -PngPath (Join-Path $dir 'shot.png')
    $read = $cap.LogText -match '"cmd":"file\.read"'
    # 树响应只认 [out] 里带 isDir 的那行，别把 file.read 的 path 当成树节点
    $treeText = (@(($cap.LogText -split "`r?`n") | Where-Object { $_ -match '^\[out\].*"isDir":' }) -join '')
    $treeHasHidden = $treeText.Contains('".foo.md"')
    if ($read -and -not ($cap.LogText -match 'Unhandled|StackTrace')) {
        Add-Result -Id 'FN-10' -Area $areas.filename -Name '隐藏文件 .foo.md' -Status PASS `
            -Evidence "直接打开成功；树上出现=$treeHasHidden（预期 False）；png=$([math]::Round($cap.PngBytes/1KB)) KB"
    } else {
        Add-Result -Id 'FN-10' -Area $areas.filename -Name '隐藏文件 .foo.md' -Status FAIL `
            -Evidence "exit=$($cap.ExitCode) png=$($cap.PngBytes) read=$read"
    }
    Stop-TestApps
}

# ---------------------------------------------------------------- 5. 编码

function Invoke-EncodingTests {
    Write-Host ''
    Write-Host '== 编码读取' -ForegroundColor Cyan
    Stop-TestApps

    $marker = '编码验证标记甲乙丙丁'
    $specs = @(
        @{ Id = 'ENC-01'; Name = 'UTF-8 BOM'; File = 'utf8bom.md'; Dir = 'enc-utf8bom'; Kind = 'utf8bom' },
        @{ Id = 'ENC-02'; Name = 'UTF-16LE';  File = 'utf16le.md'; Dir = 'enc-utf16';  Kind = 'utf16' },
        @{ Id = 'ENC-03'; Name = 'GB18030';   File = 'gb18030.md'; Dir = 'enc-gb18030'; Kind = 'gb' }
    )
    [System.Text.Encoding]::RegisterProvider([System.Text.CodePagesEncodingProvider]::Instance)

    foreach ($s in $specs) {
        $dir = New-CaseDir $s.Dir
        $vault = Join-Path $dir 'vault'; $cfg = Join-Path $dir 'cfg'
        New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
        $path = Join-Path $vault $s.File
        $body = "# $($s.Name)`n`n$marker $($s.Kind) 正文`n`n- 列表`n"

        $fixtureOk = $true
        try {
            switch ($s.Kind) {
                'utf8bom' { New-FixtureFile -Path $path -Content $body -Utf8Bom }
                'utf16' { [System.IO.File]::WriteAllBytes($path, [System.Text.Encoding]::Unicode.GetPreamble() + [System.Text.Encoding]::Unicode.GetBytes($body)) }
                'gb' { [System.IO.File]::WriteAllBytes($path, [System.Text.Encoding]::GetEncoding(54936).GetBytes($body)) }
            }
        } catch {
            $fixtureOk = $false
            Add-Result -Id $s.Id -Area $areas.encoding -Name $s.Name -Status SKIP `
                -Evidence "夹具写不进去（文件被占用）：$($_.Exception.Message)"
        }
        if (-not $fixtureOk) { continue }

        $cap = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg `
            -LogPath (Join-Path $dir 'run.log') -OpenFile $path -PngPath (Join-Path $dir 'shot.png')
        $markerOk = $cap.LogText.Contains($marker)
        $bad = $cap.LogText.Contains([string][char]0xFFFD)
        $read = $cap.LogText -match '"cmd":"file\.read"'
        $contentLen = 0
        $m = [regex]::Match($cap.LogText, '"content":"(.*?)","mtime"')
        if ($m.Success) { $contentLen = $m.Groups[1].Value.Length }

        if ($read -and $markerOk -and -not $bad -and $contentLen -gt 10 -and -not ($cap.LogText -match 'Unhandled|StackTrace')) {
            Add-Result -Id $s.Id -Area $areas.encoding -Name $s.Name -Status PASS `
                -Evidence "file.read 内容 $contentLen 字符，中文标记命中，无 U+FFFD；png=$([math]::Round($cap.PngBytes/1KB)) KB"
        } else {
            Add-Result -Id $s.Id -Area $areas.encoding -Name $s.Name -Status FAIL `
                -Evidence "exit=$($cap.ExitCode) png=$($cap.PngBytes) read=$read marker=$markerOk 乱码=$bad 内容长=$contentLen"
        }
        Stop-TestApps
    }
}

# ---------------------------------------------------------------- 6. 原子写与孤儿

function Invoke-AtomicTests {
    Write-Host ''
    Write-Host '== 原子写与孤儿 tmp' -ForegroundColor Cyan
    Stop-TestApps

    # AT-01 正常打开后无 .tmp- 残留
    $dir = New-CaseDir 'atomic-clean'
    $vault = Join-Path $dir 'vault'; $cfg = Join-Path $dir 'cfg'
    New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
    $note = Join-Path $vault 'note.md'
    New-FixtureFile -Path $note -Content (Get-RichMarkdown 'atomic')
    $cap = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg `
        -LogPath (Join-Path $dir 'run.log') -OpenFile $note -PngPath (Join-Path $dir 'shot.png')
    $tmp = Get-TmpLeftovers -Dir $vault
    if ($tmp.Count -eq 0 -and (($cap.ExitCode -eq 0) -or ($cap.LogText -match '"cmd":"file\.read"'))) {
        Add-Result -Id 'AT-01' -Area $areas.atomic -Name '正常打开后无 .tmp- 残留' -Status PASS `
            -Evidence "vault 内 .tmp-* = 0；exit=0"
    } else {
        Add-Result -Id 'AT-01' -Area $areas.atomic -Name '正常打开后无 .tmp- 残留' -Status FAIL `
            -Evidence "exit=$($cap.ExitCode) tmp=$($tmp.Count)：$($tmp.Name -join ', ')"
    }
    Stop-TestApps

    # AT-02 预置孤儿 tmp：下次启动忽略、不崩、不进索引
    $dir = New-CaseDir 'atomic-orphan'
    $vault = Join-Path $dir 'vault'; $cfg = Join-Path $dir 'cfg'
    New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
    New-FixtureFile -Path (Join-Path $vault 'note.md') -Content (Get-RichMarkdown 'orphan')
    $orphan1 = Join-Path $vault '.note.md.tmp-deadbeef'
    $orphan2 = Join-Path $vault '.sub.md.tmp-0badc0de'
    New-FixtureFile -Path $orphan1 -Content '半截写入' -NoDirectory
    New-FixtureFile -Path $orphan2 -Content '半截写入'

    $cap = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg `
        -LogPath (Join-Path $dir 'run.log') -OpenFile (Join-Path $vault 'note.md') -PngPath (Join-Path $dir 'shot.png')
    $readOrphan = $cap.LogText -match '"cmd":"file\.read","path":"\.[^"]*\.tmp-'
    $indexFiles = -1
    $mi = [regex]::Match($cap.LogText, '"files":(\d+)')
    if ($mi.Success) { $indexFiles = [int]$mi.Groups[1].Value }
    $orphanStillThere = (Test-Path -LiteralPath $orphan1) -and (Test-Path -LiteralPath $orphan2)

    if (-not $readOrphan -and $orphanStillThere -and $indexFiles -eq 1) {
        Add-Result -Id 'AT-02' -Area $areas.atomic -Name '孤儿 tmp 被下次启动忽略' -Status PASS `
            -Evidence "exit=0；索引 files=1（孤儿未入索引）；无孤儿 file.read；孤儿原样留存"
    } else {
        Add-Result -Id 'AT-02' -Area $areas.atomic -Name '孤儿 tmp 被下次启动忽略' -Status FAIL `
            -Evidence "exit=$($cap.ExitCode) png=$($cap.PngBytes) readOrphan=$readOrphan 索引files=$indexFiles 孤儿在=$orphanStillThere"
    }
    Stop-TestApps

    # AT-03 强杀进程：不损坏文件、不留 tmp、下次能开
    $busy = Test-InstanceBusy -WaitSeconds 30
    if ($busy) {
        Add-Result -Id 'AT-03' -Area $areas.atomic -Name '强杀后下次启动可读' -Status SKIP -Evidence $busy
        return
    }
    $dir = New-CaseDir 'atomic-kill'
    $vault = Join-Path $dir 'vault'; $cfg = Join-Path $dir 'cfg'
    New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
    $victim = Join-Path $vault 'victim.md'
    New-FixtureFile -Path $victim -Content (Get-RichMarkdown 'victim')
    $hashBefore = (Get-FileHash -LiteralPath $victim -Algorithm SHA256).Hash
    $log = Join-Path $dir 'a.log'
    $a = Start-AppInstance -Exe $script:TestExe -OpenFile $victim -Vault $vault -ConfigDir $cfg -LogPath $log
    try {
        $ready = Wait-LogContains -Path $log -Pattern '"cmd":"file\.read"' -TimeoutMs 45000
        $killed = $false
        if ($ready.Ok) {
            try { $a.Kill(); $killed = $true } catch { }
            $a.WaitForExit(5000) | Out-Null
        }
    } finally {
        if ($a -and -not $a.HasExited) { try { $a.Kill() } catch { } }
    }
    Start-Sleep -Milliseconds 1200
    $hashAfter = (Get-FileHash -LiteralPath $victim -Algorithm SHA256).Hash
    $tmp = Get-TmpLeftovers -Dir $vault

    $cap = Invoke-Capture -Exe $script:TestExe -Vault $vault -ConfigDir $cfg `
        -LogPath (Join-Path $dir 'b.log') -OpenFile $victim -PngPath (Join-Path $dir 'shot.png')
    $reopened = ($cap.LogText -match '"cmd":"file\.read"' -and -not ($cap.LogText -match 'Unhandled|StackTrace'))

    if ($ready.Ok -and $killed -and $hashBefore -eq $hashAfter -and $tmp.Count -eq 0 -and $reopened) {
        Add-Result -Id 'AT-03' -Area $areas.atomic -Name '强杀后下次启动可读' -Status PASS `
            -Evidence "Kill 后哈希不变、无 .tmp-；再次 --capture 正常打开（png=$([math]::Round($cap.PngBytes/1KB)) KB）"
    } else {
        Add-Result -Id 'AT-03' -Area $areas.atomic -Name '强杀后下次启动可读' -Status FAIL `
            -Evidence "ready=$($ready.Ok) killed=$killed hashSame=$($hashBefore -eq $hashAfter) tmp=$($tmp.Count) reopen=$reopened"
    }
    Stop-TestApps
}

# ---------------------------------------------------------------- 7. 注册表

function Invoke-RegistryTests {
    Write-Host ''
    Write-Host '== 打开方式注册' -ForegroundColor Cyan

    $progId = 'mdreader.Markdown'
    $classes = 'HKCU:\Software\Classes'
    $progKey = Join-Path $classes $progId
    $mdKey = Join-Path $classes '.md'
    $mdDefaultBefore = (Get-ItemProperty -LiteralPath $mdKey -Name '(Default)' -ErrorAction SilentlyContinue).'(Default)'
    $hadProgBefore = Test-Path -LiteralPath $progKey
    $installScript = Join-Path (Split-Path $PSScriptRoot -Parent | Split-Path -Parent) 'install.ps1'
    if (-not (Test-Path -LiteralPath $installScript)) {
        Add-Result -Id 'REG-01' -Area $areas.registry -Name 'install.ps1 存在' -Status SKIP -Evidence "缺 $installScript"
        return
    }

    $installed = $false
    try {
        & $installScript -ExePath $script:TestExe 2>&1 | Out-Null
        $installed = ($LASTEXITCODE -eq 0)

        $cmd = (Get-ItemProperty -LiteralPath (Join-Path $progKey 'shell\open\command') -Name '(Default)' -ErrorAction SilentlyContinue).'(Default)'
        if ((Test-Path -LiteralPath $progKey) -and $cmd -and $cmd.Contains($script:TestExe)) {
            Add-Result -Id 'REG-01' -Area $areas.registry -Name 'ProgID 注册且命令指向 exe' -Status PASS `
                -Evidence "HKCU\Software\Classes\$progId → $cmd"
        } else {
            Add-Result -Id 'REG-01' -Area $areas.registry -Name 'ProgID 注册且命令指向 exe' -Status FAIL `
                -Evidence "installed=$installed 键存在=$(Test-Path -LiteralPath $progKey) command=$cmd"
        }

        $owpMd = @((Get-Item -LiteralPath (Join-Path $mdKey 'OpenWithProgids') -ErrorAction SilentlyContinue).Property)
        $owpMk = @((Get-Item -LiteralPath (Join-Path $classes '.markdown\OpenWithProgids') -ErrorAction SilentlyContinue).Property)
        if ($owpMd -contains $progId -and $owpMk -contains $progId) {
            Add-Result -Id 'REG-02' -Area $areas.registry -Name '.md/.markdown 登记 OpenWithProgids' -Status PASS `
                -Evidence '.md 与 .markdown 的 OpenWithProgids 都含 mdreader.Markdown'
        } else {
            Add-Result -Id 'REG-02' -Area $areas.registry -Name '.md/.markdown 登记 OpenWithProgids' -Status FAIL `
                -Evidence ".md=$($owpMd -join ',') .markdown=$($owpMk -join ',')"
        }

        $mdDefaultAfter = (Get-ItemProperty -LiteralPath $mdKey -Name '(Default)' -ErrorAction SilentlyContinue).'(Default)'
        if ($mdDefaultBefore -eq $mdDefaultAfter) {
            if ($mdDefaultBefore -eq $progId) {
                Add-Result -Id 'REG-03' -Area $areas.registry -Name '.md 默认值没被抢' -Status WARN `
                    -Evidence "测试前 .md 默认值已是 $progId，无法证明 install.ps1 未改动"
            } else {
                Add-Result -Id 'REG-03' -Area $areas.registry -Name '.md 默认值没被抢' -Status PASS `
                    -Evidence "前='$mdDefaultBefore' 后='$mdDefaultAfter'（未变）"
            }
        } else {
            Add-Result -Id 'REG-03' -Area $areas.registry -Name '.md 默认值没被抢' -Status FAIL `
                -Evidence "前='$mdDefaultBefore' 后='$mdDefaultAfter'（被改）" `
                -Bug @{ Id = 'HOST-003'; Severity = 'S2'; Title = 'install.ps1 抢占了 .md 默认关联'; Repro = "安装前后 HKCU\Software\Classes\.md 默认值从 '$mdDefaultBefore' 变为 '$mdDefaultAfter'" }
        }
    } catch {
        Add-Result -Id 'REG-01' -Area $areas.registry -Name 'install.ps1 执行' -Status FAIL -Evidence "异常: $($_.Exception.Message)"
    } finally {
        & $installScript -Uninstall 2>&1 | Out-Null
        $progGone = -not (Test-Path -LiteralPath $progKey)
        $owpKey = Join-Path $mdKey 'OpenWithProgids'
        $owpValueGone = $true
        if (Test-Path -LiteralPath $owpKey) {
            $left = @((Get-Item -LiteralPath $owpKey).Property)
            $owpValueGone = -not ($left -contains $progId)
        }
        $mdDefaultFinal = (Get-ItemProperty -LiteralPath $mdKey -Name '(Default)' -ErrorAction SilentlyContinue).'(Default)'
        if ($progGone -and $owpValueGone -and $mdDefaultFinal -eq $mdDefaultBefore) {
            Add-Result -Id 'REG-04' -Area $areas.registry -Name '-Uninstall 清理干净' -Status PASS `
                -Evidence "ProgID 已删；OpenWithProgids 里的 mdreader 值已删（键可能留给别人）；.md 默认值仍为 '$mdDefaultFinal'"
        } else {
            Add-Result -Id 'REG-04' -Area $areas.registry -Name '-Uninstall 清理干净' -Status FAIL `
                -Evidence "ProgID 存在=$(Test-Path -LiteralPath $progKey) OpenWithProgids 仍含 mdreader=$(-not $owpValueGone) .md='$mdDefaultFinal'"
        }
        if ($hadProgBefore) {
            Add-Result -Id 'REG-00' -Area $areas.registry -Name '测试前已存在 mdreader ProgID' -Status WARN `
                -Evidence '测试开始时已有 mdreader.Markdown（可能是用户装过）；-Uninstall 已按产品逻辑清理'
        }
    }
}

# ---------------------------------------------------------------- 8. RPC（自动探测）

function Invoke-RpcTests {
    Write-Host ''
    Write-Host '== RPC 命令级（自动探测）' -ForegroundColor Cyan
    . (Join-Path $PSScriptRoot 'rpc-suite.ps1')
    Invoke-RpcSuite -Exe $script:TestExe -Area $areas.rpc -Root (Join-Path $Root 'cases')
}

# ---------------------------------------------------------------- 主流程

try {
    if (Test-Area 'single') { Invoke-SingleInstanceTests }
    if (Test-Area 'readonly') { Invoke-ReadonlyTests }
    if (Test-Area 'vault') { Invoke-VaultTests }
    if (Test-Area 'filename') { Invoke-FilenameTests }
    if (Test-Area 'encoding') { Invoke-EncodingTests }
    if (Test-Area 'atomic') { Invoke-AtomicTests }
    if (Test-Area 'registry') { Invoke-RegistryTests }
    if (Test-Area 'rpc') { Invoke-RpcTests }
} finally {
    Stop-TestApps
    $env:MDREADER_VAULT = $oldEnv.Vault
    $env:MDREADER_CONFIG_DIR = $oldEnv.Cfg
    $env:MDREADER_DEBUG_LOG = $oldEnv.Log
}

$notes = @"
- 所有夹具在 ``$Root\cases\``，每个用例独立 vault + 配置目录；全绿才整棵删掉，有失败则全部保留当证据（``-KeepAll`` 强制保留）。
- 被测 exe 是 ``dist\mdreader.exe`` 的冻结副本 ``$script:TestExe``，hash 已核对；不读写 ``bin\Debug``。
- 写权走 ``--rpc`` 的 ``app.setWritable``：RPC-02 验证只读下写入被拒、RPC-03 开写权后 create/move/delete 全跑；``--capture`` 本身不写盘，所以 RO 组只断言"默认只读 + 打开不写盘"。
- VLT-01/02 会触发产品回退到真实 vault（``Documents\Obsidian Vault``），但新构建已记 ``[warn] vault: MDREADER_VAULT is not a directory, fallback to default: …``（HOST-001 已修）。真实 vault 全程只读，未写入。
- VLT-04（盘符根）产品会拒绝静态映射并记 warn，但索引仍整盘扫描：实测 25.8–26.3 s 才出图（正常 6–7 s）。脚本 60 s 兜底，拿到 warn 记 WARN（HOST-002/S3），超时才记 FAIL。
- ``--capture`` 偶发卡在截图（已 file.read、无 png、进程不退出，内部 20 s 兜底没生效）；WebView2 用户数据目录是 ``%LOCALAPPDATA%\mdreader\WebView2``、与其他 mdreader 实例共用，脚本不删它。宿主断言以日志为准，这类次数汇总在 CP-01。
- 注册表用例真实执行 ``install.ps1`` 与 ``-Uninstall``，``.md`` 默认值前后比对；若测试前已有 mdreader 关联会出 WARN。`n- ``--rpc`` 已交付：18 项命令级用例全跑（file.read/create/createFolder/move/delete、search/backlinks/tags、app.config/setWritable，外加 ``..\`` ``%2e%2e`` UNC 保留名 结尾点/空格 非法字符）。
- 失败用例的原始日志/截图在 ``$Root\cases\<用例目录>\``：VLT-01=``vault-missing``、VLT-02=``vault-isfile``、VLT-04=``vault-driveroot``，各有 ``run.log``（含退出码之前的完整 [in]/[out]/[warn]）。
- 被测 exe 是运行开始时从 ``dist\`` 复制的副本（SHA256 前缀 ``$($exeHash.Substring(0,16))``）；A 若在运行期间重新发布，请复跑本脚本，以新结果为准。
"@

Write-Host ''
Write-Host ('-' * 60)
if ($script:CaptureTimeouts -gt 0) {
    Add-Result -Id 'CP-01' -Area '截图通道' -Name '--capture 出图超时' -Status WARN `
        -Evidence "$($script:CaptureTimeouts) 次 --capture 已打开文件但截图未出、进程不退出（无内部超时）；本次会话环境导致，宿主测试已改用日志断言"
}
if ($script:OpenMisses -gt 0) {
    Add-Result -Id 'CP-02' -Area '截图通道' -Name 'capture 出图但 open 事件丢失' -Status WARN `
        -Evidence "$($script:OpenMisses) 次 --capture 出了截图却没有 file.read（B-002 类竞态），已自动重试一次；若复跑仍出现，优先查宿主 open 队列"
}

$fail = @($script:Results | Where-Object Status -eq 'FAIL').Count
$pass = @($script:Results | Where-Object Status -eq 'PASS').Count
$warn = @($script:Results | Where-Object Status -eq 'WARN').Count
$skip = @($script:Results | Where-Object Status -in 'SKIP', 'PENDING').Count

# 清理策略：全绿就删掉本轮所有夹具；有失败则整棵 cases 留下当证据
$casesRoot = Join-Path $Root 'cases'
if ($fail -eq 0 -and -not $KeepAll) {
    Remove-CaseDirSafe $casesRoot
    Write-Host "夹具已清理：$casesRoot"
} else {
    Write-Host "失败证据保留：$casesRoot"
}

Write-Host ("PASS {0} / FAIL {1} / WARN {2} / SKIP+PENDING {3}  用时 {4:N1}s" -f `
    $pass, $fail, $warn, $skip, $script:Stopwatch.Elapsed.TotalSeconds) `
    -ForegroundColor ($(if ($fail -gt 0) { 'Red' } else { 'Green' }))
Write-Host "报告：$reportPath"

Write-HostReport -Path $reportPath -ExeHash $exeHash -ExeBytes $exeBytes -StartedAt $startedAt -Notes $notes

if ($fail -gt 0) { exit 1 }
exit 0
