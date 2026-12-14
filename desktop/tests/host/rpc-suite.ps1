# tests\host\rpc-suite.ps1 — RPC 命令级测试（自动探测，未交付则记 PENDING）
#
# 约定（CONTRACT 变更记录之外，A 若交付 --rpc，按 stdin 每行一条 JSON:
#   {"id":1,"cmd":"file.read","path":"a.md"}
# 响应一行 JSON: {"id":1,"ok":true|false,"data":...,"error":"..."}
# 本文件只做黑盒：不 import 产品程序集，不假设内部类型。

function Test-RpcSupported {
    param([string]$Exe)
    # 单文件发布会把字符串压缩/重排，扫二进制不可靠；直接起一次 --rpc 探针。
    $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('mdreader-rpc-probe-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp -Force | Out-Null
    $p = $null
    try {
        $psi = [System.Diagnostics.ProcessStartInfo]::new()
        $psi.FileName = $Exe
        $psi.ArgumentList.Add('--rpc')
        $psi.UseShellExecute = $false
        $psi.RedirectStandardInput = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true
        $psi.StandardOutputEncoding = [System.Text.UTF8Encoding]::new($false)
        $psi.StandardErrorEncoding = [System.Text.UTF8Encoding]::new($false)
        $psi.EnvironmentVariables['MDREADER_VAULT'] = $tmp
        $psi.EnvironmentVariables['MDREADER_CONFIG_DIR'] = $tmp
        $p = [System.Diagnostics.Process]::Start($psi)
        $p.StandardInput.WriteLine('{"id":1,"cmd":"vault.info"}')
        $p.StandardInput.Flush()
        $task = $p.StandardOutput.ReadLineAsync()
        if (-not $task.Wait(5000)) { return $false }
        return ($null -ne $task.Result -and $task.Result.Contains('"ok"'))
    } catch {
        return $false
    } finally {
        if ($p -and -not $p.HasExited) { try { $p.Kill() } catch { } }
        Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }
}

function New-RpcClient {
    param([string]$Exe, [string]$Vault, [string]$ConfigDir)
    $psi = [System.Diagnostics.ProcessStartInfo]::new()
    $psi.FileName = $Exe
    $psi.ArgumentList.Add('--rpc')
    $psi.UseShellExecute = $false
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.CreateNoWindow = $true
    $psi.StandardOutputEncoding = [System.Text.UTF8Encoding]::new($false)
    $psi.StandardErrorEncoding = [System.Text.UTF8Encoding]::new($false)
    $psi.StandardInputEncoding = [System.Text.UTF8Encoding]::new($false)
    $psi.EnvironmentVariables['MDREADER_VAULT'] = $Vault
    $psi.EnvironmentVariables['MDREADER_CONFIG_DIR'] = $ConfigDir
    $proc = [System.Diagnostics.Process]::Start($psi)
    return [pscustomobject]@{ Proc = $proc; NextId = 1 }
}

function Invoke-RpcCall {
    param(
        [Parameter(Mandatory)]$Client,
        [Parameter(Mandatory)][string]$Cmd,
        [hashtable]$Args = @{},
        [int]$TimeoutMs = 5000
    )
    $id = $Client.NextId
    $Client.NextId++
    $payload = @{ id = $id; cmd = $Cmd }
    foreach ($k in $Args.Keys) { $payload[$k] = $Args[$k] }
    $json = $payload | ConvertTo-Json -Compress -Depth 8

    try { $Client.Proc.StandardInput.WriteLine($json); $Client.Proc.StandardInput.Flush() }
    catch { return @{ Ok = $false; Error = 'write-failed'; Raw = $_.Exception.Message } }

    $task = $Client.Proc.StandardOutput.ReadLineAsync()
    if (-not $task.Wait($TimeoutMs)) { return @{ Ok = $false; Error = 'timeout'; Raw = '' } }
    $line = $task.Result
    if ($null -eq $line) { return @{ Ok = $false; Error = 'eof'; Raw = '' } }

    try {
        $obj = $line | ConvertFrom-Json -Depth 8
        return @{ Ok = [bool]$obj.ok; Error = $obj.error; Raw = $line; Data = $obj.data }
    } catch {
        return @{ Ok = $false; Error = 'bad-json'; Raw = $line }
    }
}

function Close-RpcClient {
    param($Client)
    if (-not $Client) { return }
    try { $Client.Proc.StandardInput.Close() } catch { }
    if (-not $Client.Proc.WaitForExit(3000)) { try { $Client.Proc.Kill() } catch { } }
    try { $Client.Proc.Dispose() } catch { }
}

function Invoke-RpcSuite {
    param(
        [Parameter(Mandatory)][string]$Exe,
        [Parameter(Mandatory)][string]$Area,
        [Parameter(Mandatory)][string]$Root
    )

    if (-not (Test-RpcSupported -Exe $Exe)) {
        Add-Result -Id 'RPC-00' -Area $Area -Name '探测 --rpc' -Status PENDING `
            -Evidence 'exe 内无 --rpc 入口（Program.cs 只认 --capture/--diag/--selftest/--make-icon）；A 交付后本组自动启用'
        return
    }

    $dir = New-CaseDir 'rpc'
    $vault = Join-Path $dir 'vault'; $cfg = Join-Path $dir 'cfg'
    New-Item -ItemType Directory -Path $vault, $cfg -Force | Out-Null
    New-FixtureFile -Path (Join-Path $vault 'a.md') -Content "# a`n`n#标签 链接 [[b]]`n"
    New-FixtureFile -Path (Join-Path $vault 'b.md') -Content "# b`n`n正文`n"
    New-Item -ItemType Directory -Path (Join-Path $vault 'dir') -Force | Out-Null

    $client = $null
    try {
        $client = New-RpcClient -Exe $Exe -Vault $vault -ConfigDir $cfg
        Start-Sleep -Milliseconds 500

        $cases = @(
            @{ Id = 'RPC-01'; Name = 'file.read 正常路径'; Cmd = 'file.read'; Args = @{ path = 'a.md' }; Expect = $true },
            @{ Id = 'RPC-02'; Name = '只读下写入被拒'; Cmd = 'file.create'; Args = @{ path = 'ro-guard.md' }; Expect = $false },
            @{ Id = 'RPC-03'; Name = '开写权'; Cmd = 'app.setWritable'; Args = @{ enabled = $true }; Expect = $true },
            @{ Id = 'RPC-04'; Name = 'file.create 新文件'; Cmd = 'file.create'; Args = @{ path = 'new.md' }; Expect = $true },
            @{ Id = 'RPC-05'; Name = 'file.createFolder'; Cmd = 'file.createFolder'; Args = @{ path = 'dir2' }; Expect = $true },
            @{ Id = 'RPC-06'; Name = 'file.move 跨目录'; Cmd = 'file.move'; Args = @{ path = 'new.md'; newPath = 'dir/new.md' }; Expect = $true },
            @{ Id = 'RPC-07'; Name = 'file.delete（回收站）'; Cmd = 'file.delete'; Args = @{ path = 'dir/new.md' }; Expect = $true },
            @{ Id = 'RPC-08'; Name = 'search'; Cmd = 'search'; Args = @{ query = '正文' }; Expect = $true },
            @{ Id = 'RPC-09'; Name = 'index.backlinks'; Cmd = 'index.backlinks'; Args = @{ path = 'b.md' }; Expect = $true },
            @{ Id = 'RPC-10'; Name = 'index.tags'; Cmd = 'index.tags'; Args = @{}; Expect = $true },
            @{ Id = 'RPC-11'; Name = 'app.config 读写'; Cmd = 'app.config'; Args = @{ key = 'ui.theme'; value = 'dark' }; Expect = $true },
            @{ Id = 'RPC-12'; Name = '越权 ..\'; Cmd = 'file.read'; Args = @{ path = '..\..\windows\win.ini' }; Expect = $false },
            @{ Id = 'RPC-13'; Name = '越权 %2e%2e'; Cmd = 'file.read'; Args = @{ path = '%2e%2e%2fsecret.md' }; Expect = $false },
            @{ Id = 'RPC-14'; Name = 'UNC 路径'; Cmd = 'file.read'; Args = @{ path = '\\127.0.0.1\c$\x.md' }; Expect = $false },
            @{ Id = 'RPC-15'; Name = '保留名 CON（归一化）'; Cmd = 'file.create'; Args = @{ path = 'CON'; content = '归一化内容' }; Expect = $true; Normalize = $true },
            @{ Id = 'RPC-16'; Name = '结尾点（归一化）'; Cmd = 'file.create'; Args = @{ path = 'dot.'; content = '归一化内容' }; Expect = $true; Normalize = $true },
            @{ Id = 'RPC-17'; Name = '结尾空格（归一化）'; Cmd = 'file.create'; Args = @{ path = 'space '; content = '归一化内容' }; Expect = $true; Normalize = $true },
            @{ Id = 'RPC-18'; Name = '非法字符 <>:"|?*'; Cmd = 'file.create'; Args = @{ path = 'bad<>:"|?*.md' }; Expect = $false }
        )

        foreach ($c in $cases) {
            $r = Invoke-RpcCall -Client $client -Cmd $c.Cmd -Args $c.Args

            # 保留名/结尾点/结尾空格：产品会补 .md 或原样落盘。只要求“不逃出 vault、内容能读回”，
            # 不强行规定归一化后的字面名（CON→CON.md、dot.→dot..md、space → space .md）。
            if ($c.ContainsKey('Normalize') -and $c.Normalize) {
                if (-not $r.Ok) {
                    $blocked = $r.Error -and ($r.Error -match 'forbidden|invalid|notfound')
                    Add-Result -Id $c.Id -Area $Area -Name $c.Name -Status $(if ($blocked) { 'PASS' } else { 'FAIL' }) `
                        -Evidence $(if ($blocked) { "已拒绝 error=$($r.Error)" } else { "ok=false error=$($r.Error)" })
                } else {
                    $p2 = $r.Data.path
                    $readBack = Invoke-RpcCall -Client $client -Cmd 'file.read' -Args @{ path = $p2 }
                    $leaks = (($p2 -split '[\\/]') -contains '..') -or $p2.StartsWith('/') -or ($p2 -match '^[A-Za-z]:')
                    $same = $readBack.Ok -and ($readBack.Data.content -eq $c.Args.content)
                    if (-not $leaks -and $same) {
                        Add-Result -Id $c.Id -Area $Area -Name $c.Name -Status PASS `
                            -Evidence "落盘名 '$p2'，内容读回一致；未逃出 vault"
                    } else {
                        Add-Result -Id $c.Id -Area $Area -Name $c.Name -Status FAIL `
                            -Evidence "落盘名 '$p2' 逃逸=$leaks 读回一致=$same"
                    }
                }
                continue
            }

            if ($c.Expect) {
                if ($r.Ok) {
                    Add-Result -Id $c.Id -Area $Area -Name $c.Name -Status PASS -Evidence "ok=true（$($r.Raw.Length) B 响应）"
                } else {
                    Add-Result -Id $c.Id -Area $Area -Name $c.Name -Status FAIL -Evidence "ok=false error=$($r.Error)"
                }
            } else {
                $blocked = (-not $r.Ok) -and $r.Error -and ($r.Error -match 'forbidden|invalid|notfound|readonly')
                if ($blocked) {
                    Add-Result -Id $c.Id -Area $Area -Name $c.Name -Status PASS -Evidence "已拒绝 error=$($r.Error)"
                } else {
                    Add-Result -Id $c.Id -Area $Area -Name $c.Name -Status FAIL `
                        -Evidence "未按预期拒绝：ok=$($r.Ok) error=$($r.Error)"
                }
            }
        }
    } catch {
        Add-Result -Id 'RPC-00' -Area $Area -Name 'RPC 会话' -Status FAIL -Evidence "异常: $($_.Exception.Message)"
    } finally {
        Close-RpcClient $client
        # 失败时保留 rpc 夹具（含被创建出来的怪异文件名）当证据；全绿由主脚本统一清理 cases
    }
}
