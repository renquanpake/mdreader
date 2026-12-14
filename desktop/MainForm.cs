using System.Diagnostics;
using System.Drawing;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using mdreader.Vault;
namespace mdreader;

public sealed class MainForm : Form {
    private const string HostName = Bridge.AppHostName;
    private const int CaptureSettleMs = 3000;   // 打开文件后至少等这么久，让渲染稳定
    private readonly WebView2 _webView;
    private readonly Label _overlay;
    private readonly System.Windows.Forms.Timer _poll;
    private readonly System.Windows.Forms.Timer _openTimer;     // 前端就绪后把排队的 open 推过去
    private readonly System.Windows.Forms.Timer _diagTimer;     // 导航后 1.5s 打一次布局诊断（--diag 才跑）
    private readonly System.Windows.Forms.Timer _captureTimer;  // --capture：基线 3s（file.read 更晚则即时截）
    private System.Windows.Forms.Timer? _captureDeadline;       // --capture：最多等 20s，别卡死
    private readonly string _assetsDir;
    private readonly string? _initialFile;
    private string _vaultRoot = "";          // 用户配置的正常 vault 根（单文件模式结束后可切回）
    private readonly string? _capturePath;   // --capture <png>
    private readonly bool _diag;             // --diag
    private Bridge? _bridge;
    private bool _mapped;
    private bool _vaultHostBlocked;   // vault 根不安全/不存在时，vault.local 一律 403
    private bool _restoredMaximized;
    // 首实例没加载完成前，第二实例转来的路径先排队
    private readonly Queue<string?> _pendingOpens = new();
    private readonly object _pendingLock = new();
    private bool _navDone;
    private bool _jsAlive;        // 前端发过至少一条消息 = 它的 message 监听已挂好
    private int _openRetries;
    private bool _diagDone, _captureStarted, _captureOpenLogged;
    private long _navDoneAtMs;
    public MainForm(string? openPath) : this(openPath, null, false) { }
    public MainForm(string? openPath, string? capturePath, bool diag = false) {
        Text = "mdreader";
        StartPosition = FormStartPosition.Manual;
        MinimumSize = new Size(720, 480);
        Size = new Size(1280, 840);   // 首选值，OnLoad 里按实际工作区再定
        BackColor = Color.FromArgb(24, 24, 26); KeyPreview = true;
        _assetsDir = Path.Combine(AppContext.BaseDirectory, "assets");
        _initialFile = openPath; _capturePath = capturePath; _diag = diag;
        _webView = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(24, 24, 26) };
        Controls.Add(_webView);
        _overlay = new Label {
            Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, ForeColor = Color.FromArgb(180, 180, 185),
            BackColor = Color.FromArgb(24, 24, 26), Font = new Font("Microsoft YaHei UI", 11f), Text = "正在启动 WebView2…",
        };
        Controls.Add(_overlay);
        _overlay.BringToFront();
        _poll = new System.Windows.Forms.Timer { Interval = 800 };
        _poll.Tick += (_, _) => TryNavigate();
        _openTimer = OneShot(350, FlushPendingOpens);
        _diagTimer = OneShot(1500, () => _ = RunLayoutDiagAsync());
        _captureTimer = OneShot(CaptureSettleMs, () => _ = CaptureAndExitAsync());
        Load += async (_, _) => {
            if (_capturePath is not null) {
                // 抓图模式：最多等 20s，assets 没就绪也照样抓了退出，绝不卡死
                _captureDeadline = OneShot(20000, () => _ = CaptureAndExitAsync());
                _captureDeadline.Start(); }
            Bridge.LogPerf("form load");
            await InitAsync();
        };
        FormClosed += (_, _) => {
            foreach (var t in new[] { _poll, _openTimer, _diagTimer, _captureTimer, _captureDeadline }) { try { t?.Stop(); t?.Dispose(); } catch { } }
            try { _bridge?.Dispose(); } catch { }
            try { _webView.Dispose(); } catch { }
        };
        // 命令行带路径启动（含"双击打开"）：与第二实例转发共用同一条队列，保证只出一条 open
        if (!string.IsNullOrEmpty(_initialFile)) Enqueue(_initialFile);
        Bridge.LogPerf("form ctor"); }
    /// <summary>触发一次就自停的定时器。</summary>
    private static System.Windows.Forms.Timer OneShot(int ms, Action tick) {
        var t = new System.Windows.Forms.Timer { Interval = ms };
        t.Tick += (_, _) => { t.Stop(); tick(); };
        return t; }
    private void Enqueue(string? absPath) { lock (_pendingLock) _pendingOpens.Enqueue(string.IsNullOrEmpty(absPath) ? null : absPath); }
    /// <summary>第二实例通过命名管道送来的路径（空串 = 只把窗口叫出来）。任意线程调用。</summary>
    public void OnSecondInstance(string? absPath) {
        if (IsDisposed || !IsHandleCreated) { Enqueue(absPath); return; }
        try { BeginInvoke(new Action(() => HandleOpenRequest(absPath))); }
        catch { /* 窗口正在关闭 */ } }
    private void HandleOpenRequest(string? absPath) {
        if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
        Activate();
        if (string.IsNullOrEmpty(absPath) || _bridge is null || !_navDone) {
            Enqueue(absPath);
            FlushPendingOpens();
            return; }
        var rel = TryRelToVault(absPath);
        if (rel is null && AdoptFor(absPath ?? "")) rel = TryRelToVault(absPath);
        if (rel is not null) _bridge.Push("open", new { path = rel });   // 库外路径会切到单文件模式
    }
    /// <summary>前端第一次发消息 = 监听已挂好，把排队的 open 立刻推过去。</summary>
    private void OnFrontendAlive() { _jsAlive = true; FlushPendingOpens(); }
    private void FlushPendingOpens() {
        if (_bridge is null || !_navDone) return;
        // 前端还没发过消息 → 它的监听可能没挂好，此刻 push 会静默丢掉（--capture 就是空状态）：短间隔重试
        if (!_jsAlive) {
            if (++_openRetries > 60) {
                Bridge.LogWarn("open: frontend never reported ready, giving up after " + _openRetries + " tries");
                _openRetries = 0;
                return; }
            _openTimer.Interval = 250;
            _openTimer.Start();
            return; }
        _openRetries = 0;
        _openTimer.Interval = 350;
        List<string?> batch;
        lock (_pendingLock) {
            if (_pendingOpens.Count == 0) return;
            batch = _pendingOpens.ToList();
            _pendingOpens.Clear(); }
        foreach (var p in batch) {
            if (p is null) continue;
            var rel = TryRelToVault(p);
            if (rel is null && AdoptFor(p)) rel = TryRelToVault(p);
            if (rel is null) continue;
            Bridge.LogInfo("open push " + rel);
            _bridge.Push("open", new { path = rel }); } }
    /// <summary>
    /// --capture：收到 file.read 说明文件真的打开了。基线 3s 之后才截（渲染稳定）；
    /// read 来得晚就这一刻立刻截，别死等。导航没完成（_navDoneAtMs==0）一律交给定时器。
    /// </summary>
    private void OnCaptureFileRead(string rel) {
        if (_capturePath is null || _captureStarted) return;
        if (!_captureOpenLogged) { _captureOpenLogged = true; Bridge.LogCapture("opened=" + rel); }
        if (_navDoneAtMs == 0 || Environment.TickCount64 - _navDoneAtMs < CaptureSettleMs) return;
        _captureTimer.Stop();
        _ = CaptureAndExitAsync(); }
    /// <summary>
    /// 优先还原上次几何（window.json，存 DIP）；位置落在工作区外就居中。
    /// 没有记录 / 抓图模式 → 1280×840（DIP），工作区放不下取 85%，始终居中；按 DeviceDpi 折算物理像素。
    /// </summary>
    protected override void OnLoad(EventArgs e) {
        base.OnLoad(e);
        var wa = Screen.FromControl(this).WorkingArea;
        var scale = DeviceDpi / 96.0;
        int minW = (int)(720 * scale), minH = (int)(480 * scale);
        MinimumSize = new Size(minW, minH);
        var restored = _capturePath is null ? RestoreFromSnapshot(scale, minW, minH) : null;
        if (restored is { } rr) {
            Bounds = rr;
            if (_restoredMaximized) WindowState = FormWindowState.Maximized;
            Bridge.LogInfo($"window: restored {rr.Width}x{rr.Height} at {rr.X},{rr.Y} " +
                           $"max={_restoredMaximized} dpi={DeviceDpi} workarea={wa.Width}x{wa.Height}");
            return; }
        int prefW = (int)(1280 * scale), prefH = (int)(840 * scale);
        bool tight = wa.Width < prefW || wa.Height < prefH;
        int w = Math.Min(Math.Max(tight ? (int)(wa.Width * 0.85) : prefW, minW), wa.Width);
        int h = Math.Min(Math.Max(tight ? (int)(wa.Height * 0.85) : prefH, minH), wa.Height);
        Bounds = new Rectangle(wa.Left + (wa.Width - w) / 2, wa.Top + (wa.Height - h) / 2, w, h);
        Bridge.LogInfo($"window: {Width}x{Height} dpi={DeviceDpi} workarea={wa.Width}x{wa.Height} at {Location.X},{Location.Y}"); }
    /// <summary>读出上次几何（DIP→当前 DPI 物理像素）。不可信就返回 null 走默认布局。</summary>
    private Rectangle? RestoreFromSnapshot(double scale, int minW, int minH) {
        var snap = WindowStateStore.Load();
        if (snap is null) return null;
        _restoredMaximized = snap.Maximized;
        var rect = new Rectangle((int)Math.Round(snap.X * scale), (int)Math.Round(snap.Y * scale),
            Math.Max((int)Math.Round(snap.W * scale), minW), Math.Max((int)Math.Round(snap.H * scale), minH));
        // 找覆盖面积最大的工作区：跨屏残留 / 拔了副屏都能救回来
        Rectangle target = Rectangle.Empty;
        long bestArea = 0;
        foreach (var s in Screen.AllScreens) {
            var inter = Rectangle.Intersect(s.WorkingArea, rect);
            long area = inter.Width > 0 && inter.Height > 0 ? (long)inter.Width * inter.Height : 0;
            if (area <= bestArea) continue;
            bestArea = area;
            target = s.WorkingArea; }
        if (target.IsEmpty || bestArea * 10 < (long)rect.Width * rect.Height * 4) {
            // 露出不到 40%：当它没位置信息，居中到主屏
            var wa = (Screen.PrimaryScreen ?? Screen.FromControl(this)).WorkingArea;
            rect.Width = Math.Min(rect.Width, wa.Width);
            rect.Height = Math.Min(rect.Height, wa.Height);
            rect.X = wa.Left + (wa.Width - rect.Width) / 2;
            rect.Y = wa.Top + (wa.Height - rect.Height) / 2;
            Bridge.LogInfo("window: saved position off-screen, centered");
            return rect; }
        // 部分在屏外：先缩到工作区内，再推进来
        rect.Width = Math.Min(rect.Width, target.Width);
        rect.Height = Math.Min(rect.Height, target.Height);
        if (rect.Right > target.Right) rect.X = target.Right - rect.Width;
        if (rect.Bottom > target.Bottom) rect.Y = target.Bottom - rect.Height;
        if (rect.X < target.Left) rect.X = target.Left;
        if (rect.Y < target.Top) rect.Y = target.Top;
        return rect; }
    protected override void OnFormClosing(FormClosingEventArgs e) {
        base.OnFormClosing(e);
        if (_capturePath is not null) return;   // 抓图模式不留痕迹
        // 关闭握手：请前端把 dirty 标签落盘（B 侧 app.closing → flushAll → app.flushed），最多等 800ms
        if (_bridge is not null && _bridge.HasMessaged && e.CloseReason != CloseReason.WindowsShutDown && _bridge.BeginClose()) {
            e.Cancel = true;   // 只取消这一次；Close() 再进来时 BeginClose 已 false，直接放行
            long waited = _bridge.WaitFlush(Application.DoEvents);
            Bridge.LogClose($"flushed={(_bridge.Flushed ? "true" : "false")} waited={waited}");
            Close();
            return;
        }
        // 最大化/最小化时 Bounds 不是用户期望的还原位置，用 RestoreBounds
        var b = WindowState == FormWindowState.Normal ? Bounds : RestoreBounds;
        var scale = DeviceDpi / 96.0;
        var snap = new WindowSnapshot {
            X = (int)Math.Round(b.X / scale), Y = (int)Math.Round(b.Y / scale),
            W = (int)Math.Round(b.Width / scale), H = (int)Math.Round(b.Height / scale), Maximized = WindowState == FormWindowState.Maximized,
        };
        if (WindowStateStore.Save(snap))
            Bridge.LogInfo($"window: saved {snap} dpi={DeviceDpi} bounds={b} -> {WindowStateStore.FilePath}"); }

    // ---------- WebView2 ----------
    private async Task InitAsync() {
        try {
            var userData = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "mdreader", "WebView2");
            Directory.CreateDirectory(userData);
            // 试过 --disable-features=CalculateNativeWinOcclusion / --no-first-run 等启动参数：本机实测反而更慢
            // （wvReady 182ms → 365ms），所以保持默认环境参数。
            var env = await CoreWebView2Environment.CreateAsync(null, userData);
            Bridge.LogPerf("webview env");
            await _webView.EnsureCoreWebView2Async(env);
            Bridge.LogPerf("webview ready");
            var core = _webView.CoreWebView2;
            core.Settings.IsStatusBarEnabled = false; core.Settings.AreDefaultContextMenusEnabled = true;
            core.Settings.AreDevToolsEnabled = true; core.Settings.IsZoomControlEnabled = true;
            core.Settings.AreBrowserAcceleratorKeysEnabled = true;
            // 索引延到 Navigate 之后建：Chromium 加载期间顺手扫盘，别挡住首帧
            var cfg = new AppConfig();
            _vaultRoot = cfg.VaultRoot;
            var rootOverride = cfg.VaultRoot;
            var single = false;
            var initialAbs = SafeFullPath(_initialFile);
            if (initialAbs is not null && !IsInside(cfg.VaultRoot, initialAbs)) {
                var dir = Path.GetDirectoryName(initialAbs);
                if (!string.IsNullOrEmpty(dir)) { rootOverride = dir; single = true; Bridge.LogInfo("single-file root: " + dir); } }
            _bridge = new Bridge(_webView, cfg, buildIndex: false, rootOverride, single);
            core.WebMessageReceived += _bridge.OnMessage;
            _bridge.FirstMessage += OnFrontendAlive;
            _bridge.FileRead += OnCaptureFileRead;
            _bridge.VaultRootChanged += r => PrepareVaultHost(r);
            PrepareVaultHost(_bridge.Index.Root);
            // vault.local 的请求拦截兜底：映射能建立时走原生，换根后由这里按新根读盘
            core.AddWebResourceRequestedFilter("https://" + Bridge.VaultHostName + "/*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += OnVaultResourceRequested;
            core.WebResourceRequested += (_, e) => {
                if (e.Request.Uri.Contains("favicon", StringComparison.OrdinalIgnoreCase))
                    e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(), 204, "No Content", "");
            };
            core.NavigationCompleted += (_, e) => {
                if (!e.IsSuccess) { _overlay.Text = "页面加载失败：" + e.WebErrorStatus; return; }
                Bridge.LogPerf("navigation completed");
                _navDone = true;
                _navDoneAtMs = Environment.TickCount64;
                _openTimer.Start();   // 350ms 后推排队的 open（前端没就绪会自动重试）
                if (_diag && !_diagDone) _diagTimer.Start();
                if (_capturePath is not null) _captureTimer.Start();
            };
            // 只许留在应用页面：预览里点相对链接不能把编辑器导航走，也不能让别的页面拿到桥
            core.NavigationStarting += (_, e) => {
                if (IsAppUri(e.Uri)) return;
                e.Cancel = true;
                Bridge.LogWarn("navigation blocked: " + e.Uri);
                TryOpenExternal(e.Uri);
            };
            core.NewWindowRequested += (_, e) => {
                e.Handled = true;
                Bridge.LogWarn("new window blocked: " + e.Uri);
                TryOpenExternal(e.Uri);
            };
            // 索引默认延到 Navigate 之后建：Chromium 加载期间顺手扫盘，别挡住首帧。
            // MDREADER_EAGER_INDEX=1 可恢复"先建索引再导航"，供冷启动 A/B 对照。
            bool eager = Environment.GetEnvironmentVariable("MDREADER_EAGER_INDEX") == "1";
            if (eager) _bridge.EnsureIndex();
            TryNavigate();
            if (!eager) _bridge.EnsureIndex();
            _bridge.StartWatcher();
            Bridge.LogPerf("watcher started");
} catch (WebView2RuntimeNotFoundException) { _overlay.Text = "未检测到 WebView2 运行时。\r\n请安装 Microsoft Edge WebView2 Runtime（Evergreen）。"; }
        catch (Exception ex) { _overlay.Text = "WebView2 初始化失败：\r\n" + ex.Message; } }
    /// <summary>应用自己的页面（mdreader.local）之外的导航一律拦下。</summary>
    private static bool IsAppUri(string? uri) =>
        Uri.TryCreate(uri, UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttps &&
        string.Equals(u.Host, HostName, StringComparison.OrdinalIgnoreCase);
    /// <summary>拦下来的导航：只有 http/https/mailto 交给系统浏览器，其余丢弃。</summary>
    private static void TryOpenExternal(string? uri) {
        try { Bridge.OpenUrl(uri); }
        catch (Exception ex) { Bridge.LogWarn("blocked uri not opened: " + uri + " (" + ex.Message + ")"); } }
    /// <summary>assets 可能由别的 agent 稍后落盘，所以轮询等待而不是直接崩。</summary>
    private void TryNavigate() {
        if (_mapped || _webView.CoreWebView2 is null) return;
        var indexHtml = Path.Combine(_assetsDir, "index.html");
        if (!File.Exists(indexHtml)) {
            _overlay.Visible = true;
            _overlay.BringToFront();
            _overlay.Text = "assets 未就绪：\r\n" + _assetsDir + "\r\n\r\n等待 index.html 出现后自动加载…";
            if (!_poll.Enabled) _poll.Start();
            return; }
        try {
            _webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                HostName, _assetsDir, CoreWebView2HostResourceAccessKind.Allow);
            var url = "https://" + HostName + "/index.html";
            var rel = TryRelToVault(_initialFile);
            if (rel is not null) url += "?open=" + Uri.EscapeDataString(rel);
            _webView.CoreWebView2.Navigate(url);
            Bridge.LogPerf("navigation started");
            _mapped = true;
            _poll.Stop();
            _overlay.Visible = false;
} catch (Exception ex) {
            _overlay.Text = "虚拟主机映射失败：" + ex.Message;
            if (!_poll.Enabled) _poll.Start();   // 映射失败也重试，别永远卡在 overlay
        } }
    /// <summary>导航后 1.5s 采样一次布局数据，只写日志，不做任何布局干预。</summary>
    private async Task RunLayoutDiagAsync() {
        var core = _webView.CoreWebView2;
        if (core is null || _diagDone) return;
        _diagDone = true;
        try {
            var wa = Screen.FromControl(this).WorkingArea;
            var b = _webView.Bounds;
            Bridge.LogDiagWin($"dpi={DeviceDpi} client={ClientSize.Width}x{ClientSize.Height} " +
                              $"webview={b.X},{b.Y} {b.Width}x{b.Height} " +
                              $"workarea={wa.X},{wa.Y} {wa.Width}x{wa.Height} form={Width}x{Height}");
            var raw = await core.ExecuteScriptAsync(DiagScript);
            var text = raw;   // ExecuteScriptAsync 会把 JS 字符串结果再 JSON 编码一层，剥掉外层引号
            try { text = JsonSerializer.Deserialize<string>(raw) ?? raw; } catch { }
            Bridge.LogDiag(text);
        } catch (Exception ex) { Bridge.LogWarn("diag failed: " + ex.Message); } }
    private const string DiagScript = """
        JSON.stringify({
          innerW: window.innerWidth, innerH: window.innerHeight,
          clientW: document.documentElement.clientWidth, dpr: window.devicePixelRatio,
          outerW: window.outerWidth, screenW: window.screen.width,
          sidebar: document.getElementById('sidebar')?.getBoundingClientRect().width,
          editor: document.getElementById('editor-host')?.getBoundingClientRect().width,
          preview: document.getElementById('preview-host')?.getBoundingClientRect().width,
          bodyScrollW: document.documentElement.scrollWidth,
          appVar: getComputedStyle(document.getElementById('app')).getPropertyValue('--split'),
          appVarSidebar: getComputedStyle(document.getElementById('app')).getPropertyValue('--sidebar-w')
        })
        """;
    /// <summary>--capture：WebView2 原生截图（绕开 PrintWindow 对 DirectComposition 的失真），写完立即退出。</summary>
    private async Task CaptureAndExitAsync() {
        if (_captureStarted || _capturePath is null) return;
        _captureStarted = true;
        _captureTimer.Stop();
        _captureDeadline?.Stop();
        int exitCode = 1;
        try {
            var core = _webView.CoreWebView2 ?? throw new InvalidOperationException("webview not ready");
            using var ms = new MemoryStream();
            await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, ms);
            var full = Path.GetFullPath(_capturePath);
            var dir = Path.GetDirectoryName(full);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllBytes(full, ms.ToArray());
            Bridge.LogCapture($"written={full} bytes={ms.Length}");
            exitCode = 0;   // 只有真写出图才算成功，CI 才不会是假绿
} catch (Exception ex) { Bridge.LogWarn("capture failed: " + ex.Message); }
        finally { Environment.Exit(exitCode); }
    }

    // ---------- vault.local 虚拟主机 ----------
    /// <summary>
    /// 校验 vault 根能否作为只读虚拟主机暴露。实际发文件走 OnVaultResourceRequested
    /// （WebView2 对同一 host 二次映射不生效，且映射会绕过请求拦截、无法跟随 vaultRoot 变化）。
    /// </summary>
    private bool PrepareVaultHost(string? root) {
        var full = SafeFullPath(root);
        if (full is null || !Directory.Exists(full)) {
            _vaultHostBlocked = true;
            Bridge.LogWarn("vault host disabled: invalid root " + (root ?? "<null>"));
            return false;
        }
        // 单文件模式的临时根通常是普通文件夹；即便在系统目录下，Bridge 也只允许同目录读写
        var unsafeReason = _bridge is { SingleFile: true } ? null : VaultIndex.UnsafeRootReason(full);
        if (unsafeReason is not null) {
            _vaultHostBlocked = true;
            Bridge.LogWarn("vault host refused (" + unsafeReason + "): " + full);
            return false;
        }
        _vaultHostBlocked = false;
        Bridge.LogInfo("vault host serving: https://" + Bridge.VaultHostName + "/ -> " + full);
        return true;
    }
    private static string? SafeFullPath(string? path) {
        if (string.IsNullOrWhiteSpace(path)) return null;
        try { return Path.GetFullPath(path).TrimEnd('\\', '/'); } catch { return null; }
    }
    /// <summary>vault 主机上不许按真 MIME 发出去的类型（会变成可执行页面/脚本）。</summary>
    private static readonly string[] UnsafeExtensions =
        { ".html", ".htm", ".xhtml", ".svg", ".xml", ".js", ".mjs", ".json" };
    /// <summary>
    /// 映射与实际 vault 根不一致时（换根后原生映射不跟随）由这里按当前根读盘返回。
    /// 只读、受限路径、不带 CORS 头 → 跨源 fetch 仍被浏览器拦。
    /// </summary>
    private void OnVaultResourceRequested(object? sender, CoreWebView2WebResourceRequestedEventArgs e) {
        var core = _webView.CoreWebView2;
        if (core is null || _bridge is null) return;
        var prefix = "https://" + Bridge.VaultHostName + "/";
        var uri = e.Request.Uri;
        if (!uri.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return;
        Bridge.LogInfo("vault req: " + uri + " blocked=" + _vaultHostBlocked + " root=" + _bridge.Index.Root);
        if (_vaultHostBlocked) {
            e.Response = core.Environment.CreateWebResourceResponse(null, 403, "Forbidden", "");
            return;
        }
        var rel = uri[prefix.Length..];
        var cut = rel.IndexOfAny(new[] { '?', '#' });
        if (cut >= 0) rel = rel[..cut];
        try { rel = Uri.UnescapeDataString(rel); } catch { }
        var abs = _bridge.TryResolveFile(rel);
        if (abs is null) {
            e.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "");
            return;
        }
        try {
            var bytes = File.ReadAllBytes(abs);
            var ext = Path.GetExtension(abs).ToLowerInvariant();
            var headers = UnsafeExtensions.Contains(ext)
                ? "Content-Type: text/plain; charset=utf-8\r\nContent-Disposition: attachment\r\n" +
                  "X-Content-Type-Options: nosniff\r\nCache-Control: no-cache\r\n"
                : "Content-Type: " + ContentTypeFor(ext) + "\r\nCache-Control: no-cache\r\n";
            e.Response = core.Environment.CreateWebResourceResponse(new MemoryStream(bytes), 200, "OK", headers);
} catch (Exception ex) {
            Bridge.LogWarn("vault host read failed: " + abs + " (" + ex.Message + ")");
            e.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "");
        }
    }
    private static string ContentTypeFor(string ext) => ext switch {
        ".png" => "image/png", ".jpg" or ".jpeg" => "image/jpeg", ".gif" => "image/gif",
        ".webp" => "image/webp", ".bmp" => "image/bmp", ".ico" => "image/x-icon",
        ".pdf" => "application/pdf", ".mp4" => "video/mp4", ".webm" => "video/webm",
        ".mp3" => "audio/mpeg", ".wav" => "audio/wav", ".css" => "text/css",
        ".woff" => "font/woff", ".woff2" => "font/woff2", ".ttf" => "font/ttf",
        ".md" => "text/markdown", ".txt" => "text/plain",
        _ => "application/octet-stream",
    };
    private static bool IsInside(string root, string abs) {
        try {
            var r = Path.GetFullPath(root).TrimEnd('\\', '/');
            var f = Path.GetFullPath(abs);
            return string.Equals(f, r, StringComparison.OrdinalIgnoreCase) ||
                   f.StartsWith(r + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase); }
        catch { return false; } }
    /// <summary>打开库外文件：临时把它的文件夹当根；又落回库内则恢复正常 vault。</summary>
    private bool AdoptFor(string absPath) {
        if (_bridge is null) return false;
        var full = SafeFullPath(absPath);
        if (full is null) return false;
        // 切根会改变所有相对路径：先请前端把 dirty 标签按旧根落盘（最多等 800ms）
        if (_bridge.HasMessaged) {
            _bridge.ResetRootReady();
            _bridge.Push("root.before", new { });
            var sw = Stopwatch.StartNew();
            while (!_bridge.RootReady && sw.ElapsedMilliseconds < 800) { Application.DoEvents(); Thread.Sleep(5); } }
        if (IsInside(_vaultRoot, full)) {
            if (!_bridge.SingleFile) return false;
            _bridge.RestoreVaultRoot(_vaultRoot);
            PrepareVaultHost(_bridge.Index.Root);
            PushRoot();
            return true; }
        var dir = Path.GetDirectoryName(full);
        if (string.IsNullOrEmpty(dir) || !Directory.Exists(dir)) return false;
        _bridge.SetLooseRoot(dir);
        PrepareVaultHost(_bridge.Index.Root);
        PushRoot();
        return true; }
    private void PushRoot() {
        if (_bridge is null) return;
        _bridge.Push("root.changed", new {
            root = _bridge.Index.Root, name = _bridge.Index.Name, fileCount = _bridge.Index.Count,
            singleFile = _bridge.SingleFile, writable = _bridge.Writable }); }
    /// <summary>绝对路径 → vault 相对路径；不在库内返回 null（并记 warn）。</summary>
    private string? TryRelToVault(string? absPath) {
        if (string.IsNullOrWhiteSpace(absPath) || _bridge is null) return null;
        try {
            var root = Path.GetFullPath(_bridge.Index.Root).TrimEnd('\\', '/');
            var full = Path.GetFullPath(absPath);
            if (!full.StartsWith(root + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) {
                Bridge.LogWarn("open path outside vault: " + absPath);
                return null;
            }
            return Path.GetRelativePath(root, full).Replace('\\', '/');
} catch (Exception ex) {
            Bridge.LogWarn("open path resolve failed: " + absPath + " (" + ex.Message + ")");
            return null;
        }
    }
}
