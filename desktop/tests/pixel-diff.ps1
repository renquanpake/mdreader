# mdreader 像素对比：两张 PNG 逐像素比，输出差异像素数 / 百分比 / 包围盒 / 是否超阈值
#
#   .\tests\pixel-diff.ps1 -Before ref.png -After now.png [-OutDiff diff.png] [-Threshold 0.0015]
#
# 退出码：0 未超阈值 | 1 超阈值 | 2 尺寸不同 | 3 文件缺失/读取失败
# 阈值语义：差异像素数 / 总像素数 > Threshold 即算超（默认 0.0015 = 0.15%）。
# PixelTolerance=0 时按 BGRA 四字节整数严格比较；>0 时允许单通道偏差。

param(
    [Parameter(Mandatory = $true)][string]$Before,
    [Parameter(Mandatory = $true)][string]$After,
    [string]$OutDiff = "",
    [double]$Threshold = 0.0015,
    [int]$PixelTolerance = 0
)

$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing

function Fail([string]$msg, [int]$code) {
    Write-Host "FAIL  $msg" -ForegroundColor Red
    exit $code
}

if (-not (Test-Path -LiteralPath $Before)) { Fail "找不到 Before: $Before" 3 }
if (-not (Test-Path -LiteralPath $After))  { Fail "找不到 After: $After" 3 }

function Open32([string]$path) {
    try { $src = [System.Drawing.Bitmap]::FromFile((Resolve-Path -LiteralPath $path).Path) }
    catch { Fail "无法解码 $path : $($_.Exception.Message)" 3 }
    if ($src.PixelFormat -eq [System.Drawing.Imaging.PixelFormat]::Format32bppArgb) { return $src }
    $dst = New-Object System.Drawing.Bitmap($src.Width, $src.Height, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($dst)
    $g.DrawImage($src, (New-Object System.Drawing.Rectangle(0, 0, $src.Width, $src.Height)))
    $g.Dispose()
    $src.Dispose()
    return $dst
}

$bmpA = Open32 $Before
$bmpB = Open32 $After

$wA = $bmpA.Width; $hA = $bmpA.Height
$wB = $bmpB.Width; $hB = $bmpB.Height

Write-Host ("before : {0}  {1}x{2}" -f $Before, $wA, $hA)
Write-Host ("after  : {0}  {1}x{2}" -f $After, $wB, $hB)

if ($wA -ne $wB -or $hA -ne $hB) {
    $bmpA.Dispose(); $bmpB.Dispose()
    Write-Host ("SIZE MISMATCH  {0}x{1} vs {2}x{3}" -f $wA, $hA, $wB, $hB) -ForegroundColor Red
    exit 2
}

$w = $wA; $h = $hA
$rect = New-Object System.Drawing.Rectangle(0, 0, $w, $h)
$modeR = [System.Drawing.Imaging.ImageLockMode]::ReadOnly
$fmt = [System.Drawing.Imaging.PixelFormat]::Format32bppArgb

$dA = $bmpA.LockBits($rect, $modeR, $fmt)
$dB = $bmpB.LockBits($rect, $modeR, $fmt)
$strideA = $dA.Stride; $strideB = $dB.Stride
$ptrA = $dA.Scan0; $ptrB = $dB.Scan0

# 输出图：整张先铺白，只把差异像素点红
$outBmp = $null; $dO = $null; $ptrO = $null; $strideO = 0
if ($OutDiff -ne "") {
    $outBmp = New-Object System.Drawing.Bitmap($w, $h, $fmt)
    $g = [System.Drawing.Graphics]::FromImage($outBmp)
    $g.Clear([System.Drawing.Color]::FromArgb(255, 249, 249, 249))
    $g.Dispose()
    $dO = $outBmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadWrite, $fmt)
    $ptrO = $dO.Scan0; $strideO = $dO.Stride
}

$rowA = New-Object byte[] $strideA
$rowB = New-Object byte[] $strideB
$rowO = if ($OutDiff -ne "") { New-Object byte[] $strideO } else { $null }
$rowWhite = if ($OutDiff -ne "") {
    $t = New-Object byte[] $strideO
    for ($k = 0; $k -lt $strideO; $k++) { $t[$k] = 255 }
    $t
} else { $null }

[long]$diff = 0
$minX = [int]::MaxValue; $maxX = -1; $minY = [int]::MaxValue; $maxY = -1

for ($y = 0; $y -lt $h; $y++) {
    [System.Runtime.InteropServices.Marshal]::Copy([IntPtr]::Add($ptrA, $y * $strideA), $rowA, 0, $strideA)
    [System.Runtime.InteropServices.Marshal]::Copy([IntPtr]::Add($ptrB, $y * $strideB), $rowB, 0, $strideB)

    # 整行相同 → 直接跳过（同图对比时走的就是这条快路径）
    $rowSame = $true
    for ($i = 0; $i -lt $strideA; $i++) { if ($rowA[$i] -ne $rowB[$i]) { $rowSame = $false; break } }
    if ($rowSame) { continue }

    $rowDiff = $false
    if ($null -ne $rowO) { [Array]::Copy($rowWhite, 0, $rowO, 0, $strideO) }
    for ($x = 0; $x -lt $w; $x++) {
        $i = $x * 4
        $isDiff = $false
        if ($PixelTolerance -le 0) {
            $isDiff = ($rowA[$i] -ne $rowB[$i]) -or ($rowA[$i + 1] -ne $rowB[$i + 1]) -or
                      ($rowA[$i + 2] -ne $rowB[$i + 2]) -or ($rowA[$i + 3] -ne $rowB[$i + 3])
        } else {
            $isDiff = ([Math]::Abs($rowA[$i] - $rowB[$i]) -gt $PixelTolerance) -or
                      ([Math]::Abs($rowA[$i + 1] - $rowB[$i + 1]) -gt $PixelTolerance) -or
                      ([Math]::Abs($rowA[$i + 2] - $rowB[$i + 2]) -gt $PixelTolerance) -or
                      ([Math]::Abs($rowA[$i + 3] - $rowB[$i + 3]) -gt $PixelTolerance)
        }
        if (-not $isDiff) { continue }

        $diff++; $rowDiff = $true
        if ($x -lt $minX) { $minX = $x }
        if ($x -gt $maxX) { $maxX = $x }
        if ($y -lt $minY) { $minY = $y }
        if ($y -gt $maxY) { $maxY = $y }

        if ($null -ne $rowO) { $rowO[$i] = 40; $rowO[$i + 1] = 40; $rowO[$i + 2] = 230; $rowO[$i + 3] = 255 }
    }

    if ($rowDiff -and $null -ne $rowO) {
        [System.Runtime.InteropServices.Marshal]::Copy($rowO, 0, [IntPtr]::Add($ptrO, $y * $strideO), $strideO)
    }
}

$bmpA.UnlockBits($dA); $bmpB.UnlockBits($dB)
$bmpA.Dispose(); $bmpB.Dispose()

if ($null -ne $outBmp) {
    $outBmp.UnlockBits($dO)
    $full = [System.IO.Path]::GetFullPath($OutDiff)
    $dir = [System.IO.Path]::GetDirectoryName($full)
    if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $outBmp.Save($full, [System.Drawing.Imaging.ImageFormat]::Png)
    $outBmp.Dispose()
    Write-Host ("diff image: {0}" -f $full)
}

$total = [long]$w * [long]$h
$ratio = if ($total -gt 0) { $diff / $total } else { 0 }
$pct = $ratio * 100
$over = $ratio -gt $Threshold

Write-Host ("diff   : {0} px / {1}  ({2:N4}%)" -f $diff, $total, $pct)
if ($maxX -ge 0) {
    Write-Host ("bbox   : x {0}..{1}  y {2}..{3}  ({4}x{5})" -f $minX, $maxX, $minY, $maxY, ($maxX - $minX + 1), ($maxY - $minY + 1))
} else {
    Write-Host "bbox   : none"
}
Write-Host ("threshold: {0:N4}% ({1})" -f ($Threshold * 100), $Threshold)

if ($over) {
    Write-Host ("RESULT : FAIL  超阈值（{0:N4}% > {1:N4}%）" -f $pct, ($Threshold * 100)) -ForegroundColor Red
    exit 1
}
Write-Host ("RESULT : PASS  未超阈值（{0:N4}% <= {1:N4}%）" -f $pct, ($Threshold * 100)) -ForegroundColor Green
exit 0
