# mdreader 安装脚本：注册 HKCU 的「打开方式」，不抢 .md 默认程序
# 用法: .\install.ps1            安装
#       .\install.ps1 -Uninstall 卸载
param(
    [switch]$Uninstall,
    [string]$ExePath = (Join-Path $PSScriptRoot "dist\mdreader.exe")
)

$ErrorActionPreference = "Stop"
$ProgId = "mdreader.Markdown"
$Hkcu = "HKCU:\Software\Classes"

function Remove-KeyIfExists([string]$Path) {
    if (Test-Path $Path) { Remove-Item $Path -Recurse -Force }
}

if ($Uninstall) {
    Remove-KeyIfExists "$Hkcu\$ProgId"
    Remove-KeyIfExists "HKCU:\Software\mdreader"
    # 只删自己登记的值，绝不整键递归删：OpenWithProgids 里还有 VS Code / Typora 等别人的登记
    foreach ($ext in @(".md", ".markdown")) {
        $progids = "$Hkcu\$ext\OpenWithProgids"
        if (Test-Path $progids) {
            Remove-ItemProperty -Path $progids -Name $ProgId -Force -ErrorAction SilentlyContinue
        }
        $owList = "$Hkcu\$ext\OpenWithList\mdreader.exe"
        if (Test-Path $owList) { Remove-Item $owList -Force -ErrorAction SilentlyContinue }
    }
    Write-Host "已卸载（未改动 .md 默认关联，也没动别人的「打开方式」）" -ForegroundColor Green
    return
}

if (-not (Test-Path $ExePath)) {
    throw "找不到 $ExePath，先跑 .\build.ps1"
}
$ExePath = (Resolve-Path $ExePath).Path
$ExeDir = Split-Path $ExePath -Parent

# 图标：优先用 dist\mdreader.ico（build.ps1 生成），没有就现生成一次
$IcoPath = Join-Path $ExeDir "mdreader.ico"
if (-not (Test-Path $IcoPath)) {
    try {
        $p = Start-Process -FilePath $ExePath -ArgumentList "--make-icon", "`"$IcoPath`"" -Wait -PassThru -NoNewWindow
        if ($p.ExitCode -ne 0) { $IcoPath = $null }
    } catch { $IcoPath = $null }
}
$IconValue = if ($IcoPath -and (Test-Path $IcoPath)) { "`"$IcoPath`",0" } else { "`"$ExePath`",0" }

# ProgID
New-Item -Path "$Hkcu\$ProgId" -Force | Out-Null
Set-ItemProperty -Path "$Hkcu\$ProgId" -Name "(Default)" -Value "Markdown 笔记 (mdreader)"
New-Item -Path "$Hkcu\$ProgId\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "$Hkcu\$ProgId\DefaultIcon" -Name "(Default)" -Value $IconValue
New-Item -Path "$Hkcu\$ProgId\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "$Hkcu\$ProgId\shell\open\command" -Name "(Default)" -Value "`"$ExePath`" `"%1`""

# 只在 OpenWithProgids 里登记，不写 .md 的默认值
foreach ($ext in @(".md", ".markdown")) {
    New-Item -Path "$Hkcu\$ext\OpenWithProgids" -Force | Out-Null
    New-ItemProperty -Path "$Hkcu\$ext\OpenWithProgids" -Name $ProgId -Value "" -PropertyType Binary -Force | Out-Null
}

# 卸载信息
New-Item -Path "HKCU:\Software\mdreader" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\mdreader" -Name "InstallPath" -Value $ExePath

Write-Host "已注册右键「打开方式」→ Markdown 笔记 (mdreader)" -ForegroundColor Green
Write-Host "未修改 .md 默认关联（Obsidian 仍保持默认）"
Write-Host "卸载: .\install.ps1 -Uninstall"
