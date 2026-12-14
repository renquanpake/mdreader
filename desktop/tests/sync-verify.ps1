# 把 C（渲染层）的 verify-*.js 从工作目录拷进 tests\js\，供 run-tests -WithVerify 调用。
# 源目录默认 D:\temp\mdv（C 的调试目录），可用 -Src 覆盖。
# 注意：verify-bd / verify-css / verify-e / verify-sanitize 会往 assets\ 写 __probe*.html 临时探针，
#       跑它们等于改别人的文件——只手工跑、跑完确认探针已删。
param(
    [string]$Src = "D:\temp\mdv"
)

$ErrorActionPreference = "Stop"
$dst = Join-Path $PSScriptRoot "js"
New-Item -ItemType Directory -Path $dst -Force | Out-Null

$files = Get-ChildItem -Path $Src -Filter "verify-*.js" -File
if (-not $files) { throw "在 $Src 找不到 verify-*.js" }

foreach ($f in $files) {
    Copy-Item $f.FullName (Join-Path $dst $f.Name) -Force
    Write-Host ("拷贝 {0} ({1} bytes)" -f $f.Name, $f.Length)
}

Write-Host ""
Write-Host "下一步：.\tests\run-tests.ps1 -WithVerify   # 只跑 verify-ac（jsdom，不写 assets）"
Write-Host "其它 verify-* 需要 Chrome + D:\temp\mdv\node_modules，手工跑："
Write-Host '  $env:NODE_PATH="D:\temp\mdv\node_modules"; node D:\mdreader\tests\js\verify-bd.js'
