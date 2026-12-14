# mdreader 代码量统计：产品逻辑行（vendor / 测试 / obj / bin 不计）
#
#   .\tests\linecount.ps1            # 默认预算 5200 行
#   .\tests\linecount.ps1 -Budget 5200
#
# 统计范围：assets\app.js editor.js preview.js style.css + 根目录 *.cs + Vault\*.cs
# 退出码：0 在预算内 | 1 超预算

param(
    [int]$Budget = 5200
)

$ErrorActionPreference = "Stop"
$repo = Split-Path $PSScriptRoot -Parent

$groups = [ordered]@{
    "assets" = @("app.js", "editor.js", "preview.js", "style.css")
    "root-cs" = @()
    "vault-cs" = @()
}

$targets = New-Object System.Collections.Generic.List[object]

foreach ($n in $groups["assets"]) {
    $p = Join-Path (Join-Path $repo "assets") $n
    if (Test-Path -LiteralPath $p) { $targets.Add([pscustomobject]@{ Group = "assets"; Path = $p }) }
    else { Write-Host "WARN 缺 assets\$n" -ForegroundColor Yellow }
}

Get-ChildItem -LiteralPath $repo -Filter *.cs -File -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch '\\(obj|bin|tests|vendor)\\' } |
    Sort-Object Name |
    ForEach-Object { $targets.Add([pscustomobject]@{ Group = "root-cs"; Path = $_.FullName }) }

$vaultDir = Join-Path $repo "Vault"
if (Test-Path -LiteralPath $vaultDir) {
    Get-ChildItem -LiteralPath $vaultDir -Filter *.cs -File -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -notmatch '\\(obj|bin|tests|vendor)\\' } |
        Sort-Object Name |
        ForEach-Object { $targets.Add([pscustomobject]@{ Group = "vault-cs"; Path = $_.FullName }) }
}

if ($targets.Count -eq 0) { Write-Host "FAIL 没找到任何待统计文件（repo=$repo）" -ForegroundColor Red; exit 1 }

$sumGroup = @{}
$total = 0

Write-Host ""
Write-Host "mdreader 逻辑代码行  (repo=$repo)"
Write-Host ""
Write-Host ("{0,-46} {1,8}" -f "文件", "行数")
Write-Host ("{0} {1}" -f ("-" * 46), ("-" * 8))

foreach ($t in $targets) {
    $lines = [System.IO.File]::ReadAllLines($t.Path).Count
    $rel = $t.Path.Substring($repo.Length + 1)
    Write-Host ("{0,-46} {1,8}" -f $rel, $lines)
    $total += $lines
    if (-not $sumGroup.ContainsKey($t.Group)) { $sumGroup[$t.Group] = 0 }
    $sumGroup[$t.Group] += $lines
}

Write-Host ("{0} {1}" -f ("-" * 46), ("-" * 8))
foreach ($k in @("assets", "root-cs", "vault-cs")) {
    if ($sumGroup.ContainsKey($k)) { Write-Host ("{0,-46} {1,8}" -f ("小计 " + $k), $sumGroup[$k]) }
}
Write-Host ("{0,-46} {1,8}" -f "合计", $total) -ForegroundColor Cyan
Write-Host ""

if ($total -gt $Budget) {
    Write-Host ("FAIL 超出预算：{0} > {1}（多 {2} 行）" -f $total, $Budget, ($total - $Budget)) -ForegroundColor Red
    exit 1
}
Write-Host ("PASS 在预算内：{0} <= {1}（余 {2} 行）" -f $total, $Budget, ($Budget - $total)) -ForegroundColor Green
exit 0
