# mdreader 构建脚本
# 用法: .\build.ps1            (Release publish -> dist\mdreader.exe)
#       .\build.ps1 -Debug     (仅 dotnet build -c Debug)
param(
    [switch]$Debug,
    [string]$OutDir = "dist"
)

$ErrorActionPreference = "Stop"
Set-Location -Path $PSScriptRoot

if ($Debug) {
    dotnet build -c Debug
    if ($LASTEXITCODE -ne 0) { throw "build 失败" }
    Write-Host "输出: $PSScriptRoot\bin\Debug\net8.0-windows\mdreader.exe" -ForegroundColor Green
    return
}

# 安全闸：-OutDir 只许是本仓库下面的非空子目录，绝不许把 -OutDir . / C:\ 之类的目录递归删掉
if ([string]::IsNullOrWhiteSpace($OutDir)) { throw "-OutDir 不能为空" }
$outFull = [IO.Path]::GetFullPath($OutDir, $PSScriptRoot).TrimEnd('\', '/')
$rootFull = $PSScriptRoot.TrimEnd('\', '/')
if ($outFull -eq $rootFull -or -not $outFull.StartsWith($rootFull + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw "-OutDir 必须在 $rootFull 内部且不是它本身：$outFull"
}
if (Split-Path $outFull -Leaf -ErrorAction SilentlyContinue | Where-Object { $_ -in @('bin', 'obj', '.git', 'assets', 'tests') }) {
    throw "-OutDir 不能指向受保护的子目录：$outFull"
}
$OutDir = $outFull

# 清掉旧产物，避免残留 dll 让发布结果不可信
if (Test-Path $OutDir) { Remove-Item $OutDir -Recurse -Force }

# 关键：清 obj 里的发布清单缓存。只删 $OutDir 不够——MSBuild 会复用旧的文件清单，
# 导致后加进 assets 的大文件（mermaid.min.js / codemirror）永远不被拷贝。
Remove-Item (Join-Path $PSScriptRoot "obj\Release") -Recurse -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $PSScriptRoot "bin\Release") -Recurse -Force -ErrorAction SilentlyContinue

dotnet publish -c Release -r win-x64 --self-contained false `
    -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -o $OutDir
if ($LASTEXITCODE -ne 0) { throw "publish 失败" }

$exe = Join-Path $OutDir "mdreader.exe"
if (-not (Test-Path $exe)) { throw "没有产物 $exe" }

# 文件关联图标：由 exe 自己画（--make-icon），避免 pwsh 里 System.Drawing 依赖不确定
$ico = Join-Path $OutDir "mdreader.ico"
$iconProc = Start-Process -FilePath $exe -ArgumentList "--make-icon", "`"$ico`"" -Wait -PassThru -NoNewWindow
if ($iconProc.ExitCode -ne 0 -or -not (Test-Path $ico)) { throw "图标生成失败: $ico" }

# 清掉引用程序集的 xml 文档（csproj 里已用 AllowedReferenceRelatedFileExtensions 关掉，这里兜底）
Get-ChildItem -Path $OutDir -File -Filter *.xml -ErrorAction SilentlyContinue | Remove-Item -Force

$size = [math]::Round((Get-Item $exe).Length / 1MB, 1)
$icoSize = if (Test-Path $ico) { (Get-Item $ico).Length } else { 0 }
Write-Host ""
Write-Host ("产物: $exe  ({0} MB)" -f $size) -ForegroundColor Green
Write-Host ("图标: $ico  ({0} bytes)" -f $icoSize)
Write-Host "依赖: .NET Desktop Runtime 8 + WebView2 Runtime（本机均已安装）"
Write-Host "安装右键「打开方式」: .\install.ps1"
