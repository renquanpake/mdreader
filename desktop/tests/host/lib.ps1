# tests\host\lib.ps1 — 宿主进程级黑盒测试公共库
# 约定：只读产品代码；只写 tests\host\*.ps1、tests\reports\host.md、D:\temp\hosttest\**
# 所有用例的子进程都用冻结副本 <Root>\app\mdreader.exe，不碰 bin\Debug（A 可能正在重建）

if ($PSVersionTable.PSVersion.Major -lt 7) {
    throw "需要 PowerShell 7+（当前 $($PSVersionTable.PSVersion)）。用 pwsh 跑。"
}

$script:HostRoot = 'D:\temp\hosttest'
$script:TestExe = $null
$script:Results = [System.Collections.Generic.List[object]]::new()
$script:KeepAll = $false
$script:CaptureTimeouts = 0
$script:OpenMisses = 0
$script:Stopwatch = [System.Diagnostics.Stopwatch]::StartNew()

# ---------------------------------------------------------------- 目录 / 夹具

function New-CaseDir {
    param([string]$Name)
    $dir = Join-Path (Join-Path $script:HostRoot 'cases') $Name
    if (Test-Path -LiteralPath $dir) {
        # 长路径（>260）也要能删
        Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction SilentlyContinue
    }
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    return $dir
}

function New-FixtureFile {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][AllowEmptyString()][string]$Content,
        [switch]$Utf8Bom,
        [switch]$NoDirectory
    )
    if (-not $NoDirectory) {
        $parent = Split-Path -Parent $Path
        if ($parent -and -not (Test-Path -LiteralPath $parent)) {
            New-Item -ItemType Directory -Path $parent -Force | Out-Null
        }
    }
    $enc = if ($Utf8Bom) { [System.Text.UTF8Encoding]::new($true) } else { [System.Text.UTF8Encoding]::new($false) }
    # 并行跑着的实例/杀毒/索引器偶尔会短暂占用刚创建的条目，重试几次再放弃
    $lastErr = $null
    for ($i = 0; $i -lt 4; $i++) {
        try {
            [System.IO.File]::WriteAllText($Path, $Content, $enc)
            return
        } catch {
            $lastErr = $_
            Start-Sleep -Milliseconds 250
        }
    }
    throw $lastErr
}

# 一段足够撑起截图的正文（三栏布局 + 预览都有内容）
function Get-RichMarkdown {
    param([string]$Title = '夹具')
    @"
# $Title

宿主进程级黑盒测试夹具。中文正文用于确认 WebView2 渲染与 file.read 都真的跑到了。

## 二级标题

- 列表项一：中文、标点、全角字符
- 列表项二：``inline code`` 与 `$a^2+b^2=c^2$`

```js
const marker = '$Title';
console.log(marker);
```

> 引用块内容，用来占出不同高度的版面。

结尾段落：$(('测试正文。' * 24))
"@
}

# ---------------------------------------------------------------- 日志

function Get-LogText {
    param([string]$Path)
    for ($i = 0; $i -lt 12; $i++) {
        if (Test-Path -LiteralPath $Path) {
            try {
                return [System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)
            } catch {
                Start-Sleep -Milliseconds 60
            }
        } else {
            Start-Sleep -Milliseconds 60
        }
    }
    return ''
}

function Wait-LogContains {
    param(
        [string]$Path,
        [string]$Pattern,
        [int]$TimeoutMs = 15000
    )
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    do {
        $text = Get-LogText $Path
        if ($text -match $Pattern) {
            return @{ Ok = $true; Text = $text; Ms = $sw.ElapsedMilliseconds }
        }
        Start-Sleep -Milliseconds 120
    } while ($sw.ElapsedMilliseconds -lt $TimeoutMs)
    return @{ Ok = $false; Text = (Get-LogText $Path); Ms = $sw.ElapsedMilliseconds }
}

function Select-LogLines {
    param([string]$Text, [string]$Pattern, [int]$Max = 6)
    if (-not $Text) { return @() }
    return @(($Text -split "`r?`n") | Where-Object { $_ -match $Pattern } | Select-Object -First $Max)
}

# ---------------------------------------------------------------- 子进程

# 启动实例（非捕获）：用于单实例 / 强杀场景。返回 Process。
function Start-AppInstance {
    param(
        [Parameter(Mandatory)][string]$Exe,
        [string]$OpenFile,
        [Parameter(Mandatory)][string]$Vault,
        [Parameter(Mandatory)][string]$ConfigDir,
        [Parameter(Mandatory)][string]$LogPath
    )
    $env:MDREADER_VAULT = $Vault
    $env:MDREADER_CONFIG_DIR = $ConfigDir
    $env:MDREADER_DEBUG_LOG = $LogPath
    $argList = @()
    if ($OpenFile) { $argList += "`"$OpenFile`"" }
    return Start-Process -FilePath $Exe -ArgumentList $argList -PassThru
}

# --capture 模式：不占单实例锁、不起管道，跑完自己退出。
# 返回值见 Invoke-CaptureOnce；基础设施性失败（exit=-1/没出图且没超时）自动重试一次，
# 免得把 WebView2 启动竞态当成产品 bug。
function Invoke-Capture {
    param(
        [Parameter(Mandatory)][string]$Exe,
        [Parameter(Mandatory)][string]$Vault,
        [Parameter(Mandatory)][string]$ConfigDir,
        [Parameter(Mandatory)][string]$LogPath,
        [string]$OpenFile,
        [Parameter(Mandatory)][string]$PngPath,
        [int]$TimeoutSec = 45
    )
    $attempt = 0
    $retried = $false
    $openRetried = $false
    while ($true) {
        $attempt++
        $r = Invoke-CaptureOnce -Exe $Exe -Vault $Vault -ConfigDir $ConfigDir -LogPath $LogPath `
            -OpenFile $OpenFile -PngPath $PngPath -TimeoutSec $TimeoutSec
        if ($r.TimedOut -and $r.PngBytes -eq 0) { $script:CaptureTimeouts++ }

        # 出了图但一次 file.read 都没有 = open 事件丢了（B-002 类）；记一次并重试
        $openMissed = [bool]($OpenFile -and $r.PngBytes -gt 0 -and $r.LogText -notmatch '"cmd":"file\.read"')
        if ($openMissed -and -not $openRetried) {
            $script:OpenMisses++
            $openRetried = $true
            $retried = $true
            Start-Sleep -Milliseconds 400
            continue
        }

        if ($r.TimedOut -or $r.PngBytes -gt 0 -or $r.ExitCode -eq 0 -or $attempt -ge 2) {
            $r['Retried'] = $retried
            return $r
        }
        $retried = $true
        Start-Sleep -Milliseconds 500
    }
}

function Invoke-CaptureOnce {
    param(
        [Parameter(Mandatory)][string]$Exe,
        [Parameter(Mandatory)][string]$Vault,
        [Parameter(Mandatory)][string]$ConfigDir,
        [Parameter(Mandatory)][string]$LogPath,
        [string]$OpenFile,
        [Parameter(Mandatory)][string]$PngPath,
        [int]$TimeoutSec = 45
    )
    Remove-Item -LiteralPath $PngPath -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $LogPath -Force -ErrorAction SilentlyContinue

    $env:MDREADER_VAULT = $Vault
    $env:MDREADER_CONFIG_DIR = $ConfigDir
    $env:MDREADER_DEBUG_LOG = $LogPath

    $argList = @('--capture', "`"$PngPath`"")
    if ($OpenFile) { $argList += "`"$OpenFile`"" }

    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $proc = $null
    $timedOut = $false
    try {
        $proc = Start-Process -FilePath $Exe -ArgumentList $argList -PassThru
        if (-not $proc.WaitForExit($TimeoutSec * 1000)) {
            $timedOut = $true
            try { $proc.Kill() } catch { }
            if (-not $proc.WaitForExit(5000)) { }
        }
    } catch {
        return @{ ExitCode = -999; TimedOut = $true; ElapsedMs = $sw.ElapsedMilliseconds
                  PngBytes = 0; PngValid = $false; Log = $LogPath; LogText = Get-LogText $LogPath
                  Error = $_.Exception.Message }
    }

    $pngBytes = 0
    $pngValid = $false
    if (Test-Path -LiteralPath $PngPath) {
        try {
            $pngBytes = (Get-Item -LiteralPath $PngPath).Length
            $head = [System.IO.File]::ReadAllBytes($PngPath)
            $pngValid = ($head.Length -gt 8 -and $head[0] -eq 0x89 -and $head[1] -eq 0x50 -and $head[2] -eq 0x4E -and $head[3] -eq 0x47)
        } catch { }
    }

    $exitCode = -999
    try { $exitCode = $proc.ExitCode } catch { }
    return @{
        ExitCode  = $exitCode
        TimedOut  = $timedOut
        ElapsedMs = $sw.ElapsedMilliseconds
        PngBytes  = $pngBytes
        PngValid  = $pngValid
        Log       = $LogPath
        LogText   = Get-LogText $LogPath
        Error     = $null
    }
}

function Stop-TestApps {
    param([string]$Exe = $script:TestExe)
    if (-not $Exe) { return }
    $appDir = Split-Path -Parent $Exe
    try {
        Get-Process -Name 'mdreader' -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -and ($_.Path -ieq $Exe) } |
            ForEach-Object {
                try { $_.Kill() } catch { }
                try { $_.WaitForExit(5000) | Out-Null } catch { }
            }
    } catch { }
    # 按命令行兜底：同一副本被任何方式拉起、且命令行沾到本测试根目录的都算残留
    try {
        Get-CimInstance Win32_Process -Filter "Name='mdreader.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -and $_.CommandLine.Contains($script:HostRoot) } |
            ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch { } }
    } catch { }
    # WebView2 子进程会跟着父进程退出，但强杀后可能留残余；按 user-data-dir 精确定位再清
    try {
        Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -and $_.CommandLine.Contains($appDir) } |
            ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch { } }
    } catch { }
    # 共享 profile（%LOCALAPPDATA%\mdreader\WebView2）的孤儿渲染进程会锁死后续启动。
    # 只有确认没有“正常窗口实例”在跑时才清（有实例时那些进程是它的，不能动）。
    try {
        $live = @(Get-CimInstance Win32_Process -Filter "Name='mdreader.exe'" -ErrorAction SilentlyContinue |
            Where-Object { $_.CommandLine -and ($_.CommandLine -notmatch '--capture|--selftest|--make-icon|--rpc') })
        if ($live.Count -eq 0) {
            $cut = (Get-Date).AddSeconds(-20)   # 只清 20s 前的孤儿，别打断刚退出实例的子进程
            Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -ErrorAction SilentlyContinue |
                Where-Object { $_.CommandLine -and $_.CommandLine -like '*mdreader\WebView2*' -and $_.CreationDate -and $_.CreationDate -lt $cut } |
                ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch { } }
        }
    } catch { }
}

function Test-InstanceBusy {
    param([int]$WaitSeconds = 0)
    $deadline = [System.Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        # 只有真正占着单实例锁的进程才算阻塞：--capture/--selftest 不占锁，不该挡测试
        $blockers = @()
        try {
            $blockers = @(Get-CimInstance Win32_Process -Filter "Name='mdreader.exe'" -ErrorAction SilentlyContinue |
                Where-Object { $_.CommandLine -and ($_.CommandLine -notmatch '--capture|--selftest|--make-icon') })
        } catch { }
        if ($blockers.Count -gt 0) {
            if ($deadline.Elapsed.TotalSeconds -lt $WaitSeconds) {
                Start-Sleep -Seconds 2
                continue
            }
            return "已有非捕获模式 mdreader 在运行（pid=$($blockers[0].ProcessId)），管道可能被它占用"
        }

        $createdNew = $false
    try {
        $m = [System.Threading.Mutex]::new($true, 'Global\mdreader-single-instance-8f3a', [ref]$createdNew)
        $m.Dispose()
    } catch { return $null }
    if (-not $createdNew) {
        if ($deadline.Elapsed.TotalSeconds -lt $WaitSeconds) { Start-Sleep -Seconds 2; continue }
        return '单实例 mutex 已被占用（可能是其他会话的实例）'
    }

    # mutex 抢到但管道已经有人监听：第二实例会被那个进程接走，照样没法测
    try {
        $pc = [System.IO.Pipes.NamedPipeClientStream]::new('.', "mdreader-$env:USERNAME", [System.IO.Pipes.PipeDirection]::Out)
        $pc.Connect(300)
        $pc.Dispose()
        if ($deadline.Elapsed.TotalSeconds -lt $WaitSeconds) { Start-Sleep -Seconds 2; continue }
        return '命名管道 mdreader-<user> 已被其他实例监听'
    } catch { }
    return $null
    }
}

function Get-TmpLeftovers {
    param([string]$Dir)
    if (-not (Test-Path -LiteralPath $Dir)) { return @() }
    return @(Get-ChildItem -LiteralPath $Dir -Recurse -Force -File -ErrorAction SilentlyContinue |
             Where-Object { $_.Name -like '.*.tmp-*' })
}

# ---------------------------------------------------------------- 结果 / 报告

function Add-Result {
    param(
        [Parameter(Mandatory)][string]$Id,
        [Parameter(Mandatory)][string]$Area,
        [Parameter(Mandatory)][string]$Name,
        [Parameter(Mandatory)][ValidateSet('PASS', 'FAIL', 'SKIP', 'PENDING', 'WARN')][string]$Status,
        [string]$Evidence = '',
        [hashtable]$Bug = $null,
        [string]$Detail = ''
    )
    $script:Results.Add([pscustomobject]@{
        Id = $Id; Area = $Area; Name = $Name; Status = $Status
        Evidence = $Evidence; Bug = $Bug; Detail = $Detail
    })
    $color = switch ($Status) {
        'PASS'    { 'Green' }
        'FAIL'    { 'Red' }
        'WARN'    { 'Yellow' }
        'SKIP'    { 'DarkGray' }
        'PENDING' { 'DarkYellow' }
    }
    Write-Host ('  {0,-7} {1,-7} {2}  {3}' -f $Status, $Id, $Name, $Evidence) -ForegroundColor $color
}

function Format-MdCell {
    param([string]$s)
    if ($null -eq $s) { return '' }
    return ($s -replace '\|', '\|' -replace "`r?`n", ' ').Trim()
}

function Write-HostReport {
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][string]$ExeHash,
        [Parameter(Mandatory)][long]$ExeBytes,
        [Parameter(Mandatory)][datetime]$StartedAt,
        [string]$Notes = ''
    )
    $all = $script:Results
    $count = @{}
    foreach ($s in 'PASS', 'FAIL', 'WARN', 'SKIP', 'PENDING') {
        $count[$s] = @($all | Where-Object Status -eq $s).Count
    }

    $sb = [System.Text.StringBuilder]::new()
    $nl = "`n"
    [void]$sb.AppendLine('# mdreader 宿主进程级黑盒测试报告')
    [void]$sb.AppendLine()
    [void]$sb.AppendLine("> 自动生成：``tests\host\run-host-tests.ps1``。别手改，重跑覆盖。")
    [void]$sb.AppendLine("> 被测对象：冻结副本 ``$script:TestExe``（不碰 bin\Debug，避免与并行构建冲突）。")
    [void]$sb.AppendLine()
    [void]$sb.AppendLine('## 环境')
    [void]$sb.AppendLine()
    [void]$sb.AppendLine('| 项 | 值 |')
    [void]$sb.AppendLine('|---|---|')
    [void]$sb.AppendLine("| 开始时间 | $($StartedAt.ToString('yyyy-MM-dd HH:mm:ss')) |")
    [void]$sb.AppendLine("| 耗时 | $([math]::Round($script:Stopwatch.Elapsed.TotalSeconds, 1)) s |")
    [void]$sb.AppendLine("| exe | ``dist\mdreader.exe`` 副本，$ExeBytes B |")
    [void]$sb.AppendLine("| SHA256 | ``$ExeHash`` |")
    [void]$sb.AppendLine("| PowerShell | $($PSVersionTable.PSVersion) / $($PSVersionTable.OS) |")
    [void]$sb.AppendLine("| 临时根目录 | ``$($script:HostRoot)`` |")
    [void]$sb.AppendLine()
    [void]$sb.AppendLine('## 汇总')
    [void]$sb.AppendLine()
    [void]$sb.AppendLine("**PASS $($count['PASS']) / FAIL $($count['FAIL']) / WARN $($count['WARN']) / SKIP $($count['SKIP']) / PENDING $($count['PENDING'])**（共 $($all.Count) 项）")
    [void]$sb.AppendLine()
    [void]$sb.AppendLine('## 用例表')
    [void]$sb.AppendLine()
    [void]$sb.AppendLine('| 用例 | 结果 | 证据 |')
    [void]$sb.AppendLine('|---|---|---|')
    foreach ($r in $all) {
        [void]$sb.AppendLine("| $($r.Id) $($r.Name) | **$($r.Status)** | $(Format-MdCell $r.Evidence) |")
    }
    [void]$sb.AppendLine()

    $bugs = @($all | Where-Object { $_.Status -in 'FAIL', 'WARN' -and $_.Bug } |
              Group-Object { $_.Bug.Id } | ForEach-Object { $_.Group[0] })
    [void]$sb.AppendLine('## Bug / 告警清单')
    [void]$sb.AppendLine()
    if ($bugs.Count -eq 0) {
        [void]$sb.AppendLine('本轮无失败用例。')
    } else {
        [void]$sb.AppendLine('| ID | 严重度 | 标题 | 复现 | 关联用例 |')
        [void]$sb.AppendLine('|---|---|---|---|---|')
        foreach ($r in $bugs) {
            $cases = @($all | Where-Object { $_.Bug -and $_.Bug.Id -eq $r.Bug.Id } | ForEach-Object { $_.Id }) -join ', '
            [void]$sb.AppendLine("| $($r.Bug.Id) | $($r.Bug.Severity) | $(Format-MdCell $r.Bug.Title) | $(Format-MdCell $r.Bug.Repro) | $cases |")
        }
    }
    [void]$sb.AppendLine()

    $others = @($all | Where-Object { $_.Status -in 'SKIP', 'PENDING', 'WARN' })
    if ($others.Count -gt 0) {
        [void]$sb.AppendLine('## 跳过 / 待启用 / 告警')
        [void]$sb.AppendLine()
        foreach ($r in $others) {
            [void]$sb.AppendLine("- **$($r.Id) $($r.Status)**：$($r.Evidence)")
        }
        [void]$sb.AppendLine()
    }

    if ($Notes) {
        [void]$sb.AppendLine('## 说明')
        [void]$sb.AppendLine()
        [void]$sb.AppendLine($Notes)
        [void]$sb.AppendLine()
    }

    $loc = @(Get-ChildItem -Path (Join-Path $PSScriptRoot '*.ps1') -File | ForEach-Object {
        "$($_.Name) $((Get-Content -LiteralPath $_.FullName).Count) 行"
    })
    [void]$sb.AppendLine('## 脚本体量')
    [void]$sb.AppendLine()
    [void]$sb.AppendLine('| 文件 | 行数 |')
    [void]$sb.AppendLine('|---|---|')
    foreach ($l in $loc) {
        $parts = $l -split ' '
        [void]$sb.AppendLine("| $($parts[0]) | $($parts[1]) |")
    }
    $total = 0
    foreach ($l in $loc) { $total += [int](($l -split ' ')[1]) }
    [void]$sb.AppendLine("| **合计** | **$total** |")
    [void]$sb.AppendLine()

    $parent = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    [System.IO.File]::WriteAllText($Path, $sb.ToString(), [System.Text.UTF8Encoding]::new($false))
}
