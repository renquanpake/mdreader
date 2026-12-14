using System.Diagnostics;
using System.Text.Encodings.Web;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using mdreader.Vault;
using VB = Microsoft.VisualBasic.FileIO;
namespace mdreader;

/// <summary>一条应答：{id, ok, data?, error?}。data/error 为 null 时不落键。</summary>
public sealed record Reply(long id, bool ok, object? data = null, string? error = null);
/// <summary>CONTRACT.md 里全部 cmd 的宿主实现。文件操作在调用线程同步执行。</summary>
public sealed class Bridge : IDisposable
{
    /// <summary>全局序列化设置：中文不转义、null 属性不落键。</summary>
    public static readonly JsonSerializerOptions Json = new() {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping, DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };
    public const string VaultHostName = "vault.local";   // vault 静态资源（只读、DenyCors）
    public const string AppHostName = "mdreader.local";  // 应用页面 = 唯一可信的消息来源
    private static readonly string? LogPath = Environment.GetEnvironmentVariable("MDREADER_DEBUG_LOG");
    private static readonly TimeSpan SuppressWindow = TimeSpan.FromSeconds(1);
    private readonly WebView2? _webView;   // --selftest / --rpc 里没有窗口
    private readonly AppConfig _cfg;
    private readonly SynchronizationContext? _ui;
    private readonly Dictionary<string, DateTime> _suppress = new(StringComparer.OrdinalIgnoreCase);
    private VaultIndex _index;
    private VaultWatcher? _watcher;
    private bool _writable;   // 默认只读，不持久化
    /// <summary>单文件模式：临时根 = 文件所在文件夹，只允许同目录读写，不建全库索引、不开监听。</summary>
    public bool SingleFile { get; private set; }
    public bool Writable => _writable;
    /// <summary>切根前的前端落盘回执（切库会换相对路径语义，必须先存旧根）。</summary>
    public bool RootReady { get; private set; }
    public void ResetRootReady() => RootReady = false;
    /// <summary>vault 根变化（app.config 改 vaultRoot）时触发，宿主层据此重做虚拟主机映射。</summary>
    public event Action<string>? VaultRootChanged;
    /// <summary>每次 file.read 成功后触发（vault 相对路径）。--capture 靠它确认文件真打开了。</summary>
    public event Action<string>? FileRead;
    /// <summary>前端发来第一条消息：JS 已跑起来、监听已挂好，此刻 push 才丢不了。</summary>
    public event Action? FirstMessage;
    public bool HasMessaged { get; private set; }
    public AppConfig Config => _cfg;
    public VaultIndex Index => _index;
    /// <param name="buildIndex">false = 先把首页导航起来，Chromium 加载期间再建索引（冷启动提速）。</param>
    public Bridge(WebView2? webView, AppConfig cfg, bool buildIndex = true, string? rootOverride = null, bool singleFile = false) {
        _webView = webView;
        _cfg = cfg;
        _ui = SynchronizationContext.Current;   // 构造于 UI 线程，watcher 事件回投到这里
        SingleFile = singleFile;
        _index = new VaultIndex(RealRoot(rootOverride ?? cfg.VaultRoot));
        if (buildIndex) EnsureIndex(); }
    static Bridge() => Diag.Sink = LogWarn;
    /// <summary>vault 根先解成真实路径：根自身是 junction 时 Resolve 与 ToRel 才不会各说各话。</summary>
    private static string RealRoot(string root) {
        try { return RealPath(Path.GetFullPath(root).TrimEnd('\\', '/')); } catch { return root; } }
    /// <summary>建索引；失败只当空库，绝不拖垮启动。</summary>
    public void EnsureIndex() {
        try { if (SingleFile) _index.RebuildLoose(); else _index.Rebuild(); } catch { }
        LogPerf("index ready files=" + _index.Count); }
    /// <summary>打开库外文件：把它的文件夹当临时根，只索引同目录 .md，不开监听。</summary>
    public void SetLooseRoot(string dir) {
        SingleFile = true;
        try { _watcher?.Dispose(); } catch { }
        _watcher = null;
        _index.SetRootLoose(RealRoot(dir));
        LogPerf("loose root " + _index.Root + " files=" + _index.Count);
        VaultRootChanged?.Invoke(_index.Root); }
    /// <summary>从单文件模式回到正常 vault（打开的文件又落回库内时）。</summary>
    public void RestoreVaultRoot(string root) {
        SingleFile = false;
        _index.SetRoot(RealRoot(root));
        StartWatcher();
        LogPerf("vault root " + _index.Root + " files=" + _index.Count);
        VaultRootChanged?.Invoke(_index.Root); }
    public void Dispose() { try { _watcher?.Dispose(); } catch { } _watcher = null; }

    // ---------- 日志 ----------
    private static void Log(string dir, string? text) {
        if (LogPath is null || text is null) return;
        try { File.AppendAllText(LogPath, "[" + dir + "] " + text + "\r\n"); } catch { } }
    public static void LogWarn(string m) => Log("warn", m);
    public static void LogInfo(string m) => Log("map", m);
    public static void LogDiag(string m) => Log("diag", m);
    public static void LogDiagWin(string m) => Log("diag-win", m);
    public static void LogCapture(string m) => Log("capture", m);
    public static void LogClose(string m) => Log("close", m);
    /// <summary>[perf] 冷启动计时（相对进程启动），只在 MDREADER_DEBUG_LOG 时落盘。</summary>
    public static void LogPerf(string stage) => Log("perf", Program.Clock.ElapsedMilliseconds + "ms " + stage);
    public static string ToJson(object? value) => JsonSerializer.Serialize(value, Json);

    // ---------- 收发 ----------
    /// <summary>消息来源必须是 https://mdreader.local/：vault 里的 html/svg 也能 postMessage，不能给它全量文件权。</summary>
    public static bool IsTrustedSource(string? source) =>
        Uri.TryCreate(source, UriKind.Absolute, out var u) && u.Scheme == Uri.UriSchemeHttps &&
        string.Equals(u.Host, AppHostName, StringComparison.OrdinalIgnoreCase);
    public void OnMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e) {
        if (!IsTrustedSource(e.Source)) { LogWarn("message dropped: untrusted source " + (e.Source ?? "<null>")); return; }
        string json;
        try { json = e.TryGetWebMessageAsString(); } catch (ArgumentException) { json = e.WebMessageAsJson; }
        if (!HasMessaged) {
            HasMessaged = true;
            LogPerf("first message");
            try { FirstMessage?.Invoke(); } catch { }   // 前端已就绪：排队中的 open 可以推了
        }
        long id = 0;
        try {
            Log("in", json);
            using var doc = JsonDocument.Parse(json);
            var root = doc.RootElement;
            if (root.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.Number) id = idEl.GetInt64();
            Post(new Reply(id, true, Dispatch(Cmd(root), root))); }
        catch (ApiError ex) { Post(new Reply(id, false, ex.Payload, ex.Code)); }
        catch (Exception ex) { Post(new Reply(id, false, new { message = ex.Message }, "io")); } }
    private void Send(string dir, object payload) {
        try {
            var text = JsonSerializer.Serialize(payload, Json);
            Log(dir, text);
            _webView?.CoreWebView2?.PostWebMessageAsJson(text); }
        catch { } }
    private void Post(object payload) => Send("out", payload);
    /// <summary>宿主主动推给前端：{ id:0, ok:true, event, data }，日志里标 [evt]。</summary>
    public void Push(string evt, object? data) => Send("evt", new { id = 0, ok = true, @event = evt, data });

    // ---------- 关闭握手 ----------
    private bool _flushed, _closeStarted;
    /// <summary>前端回过 app.flushed（dirty 标签已全部落盘）。</summary>
    public bool Flushed => _flushed;
    /// <summary>关闭握手只取消一次：第二次返回 false，调用方直接放行，绝不卡死。</summary>
    public bool BeginClose() { if (_closeStarted) return false; return _closeStarted = true; }
    /// <summary>推 app.closing 后最多等 timeoutMs（pump 让 UI 线程继续跑消息循环），返回实际等待毫秒。</summary>
    public long WaitFlush(Action pump, int timeoutMs = 800) {
        var sw = Stopwatch.StartNew();
        try { Push("app.closing", new { }); } catch { }
        while (!_flushed && sw.ElapsedMilliseconds < timeoutMs) { pump(); Thread.Sleep(10); }
        return sw.ElapsedMilliseconds;
    }

    // ---------- 文件监听 ----------
    public void StartWatcher() {
        if (SingleFile) return;   // 单文件模式不监听整个文件夹
        try {
            _watcher?.Dispose();
            _watcher = new VaultWatcher();
            _watcher.Batch += OnVaultBatch;
            _watcher.Start(_index.Root, _ui); }
        catch (Exception ex) { LogWarn("watcher start failed: " + ex.Message); } }
    /// <summary>写入后 1s 内忽略该路径的 watcher 事件，避免自己保存触发一次前端刷新。</summary>
    private void Suppress(string absPath) { lock (_suppress) _suppress[Path.GetFullPath(absPath)] = DateTime.UtcNow + SuppressWindow; }
    private bool IsSuppressed(string absPath) {
        var key = Path.GetFullPath(absPath);
        lock (_suppress) {
            if (!_suppress.TryGetValue(key, out var until)) return false;
            if (DateTime.UtcNow < until) return true;
            _suppress.Remove(key);
            return false; } }
    private void OnVaultBatch(List<VaultEvent> events) {
        foreach (var e in events) {
            try {
                var abs = Path.Combine(_index.Root, e.Path.Replace('/', '\\'));
                string? oldAbs = e.OldPath is null ? null : Path.Combine(_index.Root, e.OldPath.Replace('/', '\\'));
                // 自己刚写的：跳过索引与通知（索引已在写盘时更新过）
                if (IsSuppressed(abs) || (oldAbs is not null && IsSuppressed(oldAbs))) continue;
                switch (e.Kind) {
                    case "deleted": _index.Remove(e.Path); break;
                    case "renamed":
                        if (e.OldPath is { Length: > 0 }) _index.Remove(e.OldPath);
                        if (File.Exists(abs)) _index.AddFile(abs);
                        break;
                    default:   // changed / created
                        if (File.Exists(abs)) _index.AddFile(abs);
                        else { _index.Remove(e.Path); e.Kind = "deleted"; }
                        break; }
                Push("vault.changed", new { path = e.Path, kind = e.Kind, oldPath = e.OldPath }); }
            catch { } } }

    // ---------- 分发 ----------
    private static string Cmd(JsonElement a) =>
        a.TryGetProperty("cmd", out var c) && c.ValueKind == JsonValueKind.String ? c.GetString() ?? "" : "";
    /// <summary>--selftest / --rpc 内部用：cmd + 参数 JSON 直接分发（不是公开契约）。</summary>
    internal object? Invoke(string cmd, string argsJson = "{}") {
        using var doc = JsonDocument.Parse(argsJson);
        return Dispatch(cmd, doc.RootElement); }
    /// <summary>--rpc 内部用：整行 {cmd, ...参数} 直接分发。</summary>
    internal object? InvokeJson(string line) { using var doc = JsonDocument.Parse(line); return Dispatch(Cmd(doc.RootElement), doc.RootElement); }
    private object? Dispatch(string cmd, JsonElement a) {
        string? S(string n) => a.TryGetProperty(n, out var el) && el.ValueKind == JsonValueKind.String ? el.GetString() : null;
        long? N(string n) => a.TryGetProperty(n, out var el) && el.ValueKind == JsonValueKind.Number ? el.GetInt64() : null;
        bool? B(string n) => a.TryGetProperty(n, out var el) && el.ValueKind is JsonValueKind.True or JsonValueKind.False
            ? el.GetBoolean() : null;
        // content 必须显式给出：漏字段不能把整篇笔记写成 0 字节
        string Content() => a.TryGetProperty("content", out var el) && el.ValueKind == JsonValueKind.String
            ? el.GetString() ?? "" : throw new ApiError("invalid", "content required");
        switch (cmd) {
            case "vault.info": return new { root = _index.Root, name = _index.Name, fileCount = _index.Count, writable = _writable, singleFile = SingleFile };
            case "vault.tree": return Tree(S("dir"));
            case "file.read": return Read(S("path"));
            case "file.write": return Write(S("path"), Content(), N("baseMtime"), B("force") == true);
            case "file.create": return Create(S("path"), S("content"));
            case "file.createFolder": return CreateFolder(S("path"));
            case "file.move": return Move(S("path"), S("newPath"));
            case "file.rename": return Rename(S("path"), S("newName"));
            case "file.delete": return Delete(S("path"));
            case "file.reveal":
                Process.Start(new ProcessStartInfo("explorer.exe", "/select,\"" + ResolveExisting(S("path")) + "\"") { UseShellExecute = true });
                return new { };
            case "file.url": return FileUrl(S("path"));
            case "search": return Search.Run(_index, S("query"), (int)(N("limit") ?? 50));
            case "index.backlinks": return Backlinks(S("path"));
            case "index.tags": return Tags();
            case "index.stats": return Stats();
            case "app.openExternal": OpenUrl(S("url")); return new { };
            case "app.setWritable":
                if (B("enabled") is not { } enabled) throw new ApiError("invalid", "enabled required");
                _writable = enabled;
                return new { writable = _writable };
            case "app.config": return ConfigCmd(a, S("key"));
            case "index.rebuild": _index.Rebuild(); return new { fileCount = _index.Count };
            case "app.flushed": _flushed = true; return new { flushed = true };
            case "app.rootReady": RootReady = true; return new { ready = true };
            default: throw new ApiError("unknown_cmd", cmd); } }

    // ---------- 路径 ----------
    private string Root => _index.Root;
    /// <summary>相对路径 → 绝对路径；越界一律 forbidden。</summary>
    private string Resolve(string? relPath) {
        var rel = VaultIndex.NormalizeRel(relPath);
        if (rel.Contains(':')) throw new ApiError("forbidden", "absolute path not allowed");
        var rootFull = RealPath(Path.GetFullPath(Root).TrimEnd('\\', '/'));
        var full = rel.Length == 0 ? rootFull
            : RealPath(Path.GetFullPath(Path.Combine(rootFull, rel.Replace('/', '\\'))).TrimEnd('\\', '/'));
        if (!string.Equals(full, rootFull, StringComparison.OrdinalIgnoreCase) &&
            !full.StartsWith(rootFull + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
            throw new ApiError("forbidden", "path escapes vault root");
        // 单文件模式：只允许根目录这一层，子目录（含 ../ 链接目标）一律拒绝
        if (SingleFile && !string.Equals(full, rootFull, StringComparison.OrdinalIgnoreCase) &&
            !string.Equals(Path.GetDirectoryName(full), rootFull, StringComparison.OrdinalIgnoreCase))
            throw new ApiError("forbidden", "single-file mode: subfolder blocked");
        return full; }
    /// <summary>逐段解析 junction/symlink：防 vault 里放一个指向 C:\Windows 的链接绕过前缀比较。</summary>
    private static string RealPath(string full) {
        try {
            var root = Path.GetPathRoot(full) ?? "";
            if (root.Length == 0) return full;
            var cur = root;
            foreach (var part in full[root.Length..].Split(new[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries)) {
                cur = Path.Combine(cur, part);
                try {
                    if (!Directory.Exists(cur) && !File.Exists(cur)) continue;
                    FileSystemInfo info = Directory.Exists(cur) ? new DirectoryInfo(cur) : new FileInfo(cur);
                    if ((info.Attributes & FileAttributes.ReparsePoint) != 0 && info.ResolveLinkTarget(true) is { } t)
                        cur = t.FullName.TrimEnd('\\', '/'); }
                catch { /* 解不开就按原样继续，最终有前缀比较兜底 */ } }
            return cur; }
        catch { return full; } }
    private string ResolveExisting(string? relPath) {
        var abs = Resolve(relPath);
        if (!File.Exists(abs) && !Directory.Exists(abs)) throw new ApiError("notfound", relPath);
        return abs; }
    /// <summary>给虚拟主机 / file.url 用的只读解析：失败返回 null 并记日志，不抛。</summary>
    public string? TryResolveFile(string relPath) {
        try { var abs = Resolve(relPath); return File.Exists(abs) ? abs : null; }
        catch (ApiError ex) { LogWarn("vault host request rejected (" + ex.Code + "): " + relPath); return null; }
        catch (Exception ex) { LogWarn("vault host request failed: " + relPath + " (" + ex.Message + ")"); return null; } }
    private void RequireWritable() { if (!_writable) throw new ApiError("readonly", "vault is read-only"); }
    /// <summary>所有写命令共用：.obsidian / .git / .hg / .svn 及隐藏项一概不许落盘。</summary>
    private static void GuardWritePath(string rel) {
        foreach (var seg in rel.Split('/'))
            if (seg.Length > 0 && VaultIndex.IsSkipDir(seg)) throw new ApiError("forbidden", "cannot write into " + seg); }
    /// <summary>写操作统一前置：只读 → 路径非空 → 受控目录。</summary>
    private string PrepWrite(string? path) {
        RequireWritable();
        var rel = VaultIndex.NormalizeRel(path);
        if (rel.Length == 0) throw new ApiError("invalid", "path required");
        GuardWritePath(rel);
        return rel; }

    // ---------- vault.tree ----------
    private sealed record TreeEntry(string name, string path, bool isDir, long mtime);
    private object? Tree(string? dirRel) {
        var abs = Resolve(dirRel);
        if (!Directory.Exists(abs)) {
            if (VaultIndex.NormalizeRel(dirRel).Length == 0) return new List<TreeEntry>();   // vault 根不存在 → 空树
            throw new ApiError("notfound", dirRel); }
        var list = new List<TreeEntry>();
        try {
            if (!SingleFile) foreach (var d in Directory.GetDirectories(abs)) {
                var n = Path.GetFileName(d);
                if (VaultIndex.IsSkipDir(n)) continue;
                list.Add(new TreeEntry(n, _index.ToRel(d), true, AtomicFile.MtimeMs(Directory.GetLastWriteTimeUtc(d)))); }
            foreach (var f in Directory.GetFiles(abs, "*.md")) {
                var n = Path.GetFileName(f);
                if (n.StartsWith('.')) continue;
                list.Add(new TreeEntry(n, _index.ToRel(f), false, AtomicFile.MtimeMs(File.GetLastWriteTimeUtc(f)))); } }
        catch (UnauthorizedAccessException) { throw new ApiError("forbidden", dirRel); }
        return list.OrderByDescending(e => e.isDir).ThenBy(e => e.name, StringComparer.OrdinalIgnoreCase).ToList(); }

    // ---------- 读写 ----------
    private object? Read(string? path) {
        var rel = VaultIndex.NormalizeRel(path);
        if (rel.Length == 0) throw new ApiError("invalid", "path required");
        var abs = ResolveExisting(rel);
        if (Directory.Exists(abs)) throw new ApiError("invalid", "path is a directory");
        var content = VaultIndex.ReadText(abs);
        var fi = new FileInfo(abs);
        var relOut = _index.ToRel(abs);
        var result = new { path = relOut, content, mtime = AtomicFile.MtimeMs(fi.LastWriteTimeUtc), size = fi.Length };
        try { FileRead?.Invoke(relOut); } catch { }
        return result; }
    private object? FileUrl(string? path) {
        var rel = VaultIndex.NormalizeRel(path);
        if (rel.Length == 0) throw new ApiError("invalid", "path required");
        var abs = ResolveExisting(rel);
        if (Directory.Exists(abs)) throw new ApiError("invalid", "path is a directory");
        var escaped = string.Join("/", _index.ToRel(abs).Split('/').Select(Uri.EscapeDataString));
        return new { url = "https://" + VaultHostName + "/" + escaped }; }
    private object? Write(string? path, string content, long? baseMtime, bool force) {
        var rel = PrepWrite(path);
        var abs = Resolve(rel);
        if (!File.Exists(abs)) throw new ApiError("notfound", rel);
        // baseMtime 整段缺失 = 调用方漏字段：要么显式 force，要么不写（0 仍当"新文件无期望"）
        if (baseMtime is null && !force) throw new ApiError("invalid", "baseMtime required (or force:true)");
        var diskMtime = AtomicFile.MtimeMs(abs);
        if (baseMtime is { } bm && bm > 0 && diskMtime != bm) throw new ApiError("conflict", new { diskMtime });
        // 内容没变就不动磁盘（避免自动保存反复刷新 mtime）
        if (VaultIndex.ReadText(abs) == content) return new { path = rel, mtime = diskMtime };
        AtomicFile.Write(abs, content);
        Suppress(abs);
        _index.AddFile(abs);
        return new { path = rel, mtime = AtomicFile.MtimeMs(abs) }; }
    private object? Create(string? path, string? content) {
        var rel = PrepWrite(path);
        if (!rel.EndsWith(".md", StringComparison.OrdinalIgnoreCase)) rel += ".md";
        var abs = Resolve(rel);
        if (File.Exists(abs)) throw new ApiError("exists", rel);
        AtomicFile.Write(abs, content ?? "");
        Suppress(abs);
        _index.AddFile(abs);
        return new { path = rel }; }
    /// <summary>校验裸文件名（不含目录分隔符/非法字符），返回补好 .md 的名字。</summary>
    private static string NormalizeFileName(string? raw) {
        var name = (raw ?? "").Trim();
        if (name.Length == 0) throw new ApiError("invalid", "newName required");
        if (name.Contains('/') || name.Contains('\\')) throw new ApiError("invalid", "newName must be a plain file name");
        foreach (var ch in Path.GetInvalidFileNameChars())
            if (name.Contains(ch)) throw new ApiError("invalid", "newName contains invalid char");
        return name.EndsWith(".md", StringComparison.OrdinalIgnoreCase) ? name : name + ".md"; }
    private object? CreateFolder(string? path) {
        var rel = PrepWrite(path);
        var abs = Resolve(rel);   // 越界/绝对路径在这里抛 forbidden
        if (Directory.Exists(abs) || File.Exists(abs)) throw new ApiError("exists", rel);
        var parent = Path.GetDirectoryName(abs);
        if (parent is null || !Directory.Exists(parent)) throw new ApiError("notfound", rel);   // 不当 mkdir -p 用
        try { Directory.CreateDirectory(abs); }
        catch (Exception ex) { throw new ApiError("io", new { message = ex.Message }); }
        return new { path = rel }; }
    /// <summary>file.move：可以换目录也可以只改名。</summary>
    private object? Move(string? path, string? newPath) {
        var oldRel = PrepWrite(path);
        var newRel = VaultIndex.NormalizeRel(newPath);
        if (newRel.Length == 0) throw new ApiError("invalid", "newPath required");
        var slash = newRel.LastIndexOf('/');
        var name = NormalizeFileName(slash >= 0 ? newRel[(slash + 1)..] : newRel);
        newRel = slash >= 0 ? newRel[..(slash + 1)] + name : name;
        GuardWritePath(newRel);
        if (string.Equals(oldRel, newRel, StringComparison.OrdinalIgnoreCase))
            throw new ApiError("invalid", "path and newPath are the same");
        return MoveCore(oldRel, newRel); }
    private object? Rename(string? path, string? newName) {
        var rel = PrepWrite(path);
        GuardWritePath(rel);   // .obsidian / .git 之类不许改名
        var name = NormalizeFileName(newName);
        var dir = rel.Contains('/') ? rel[..rel.LastIndexOf('/')] : "";
        return MoveCore(rel, dir.Length == 0 ? name : dir + "/" + name); }
    /// <summary>移动/改名：先动磁盘，成功后再改全库 wikilink；改写失败把文件挪回去。</summary>
    private object? MoveCore(string oldRel, string newRel) {
        var oldAbs = Resolve(oldRel);
        if (!File.Exists(oldAbs)) throw new ApiError("notfound", oldRel);
        var newAbs = Resolve(newRel);
        if (File.Exists(newAbs) || Directory.Exists(newAbs)) throw new ApiError("exists", newRel);
        var newDir = Path.GetDirectoryName(newAbs);
        if (newDir is null || !Directory.Exists(newDir)) throw new ApiError("notfound", newRel);
        try { File.Move(oldAbs, newAbs); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { throw new ApiError("io", new { message = ex.Message }); }
        Suppress(oldAbs);
        Suppress(newAbs);
        // 索引此刻还是旧状态：改写要靠它把 [[旧名]] 解析到旧路径，改完再重建
        int linksUpdated;
        List<string> rewritten;
        try { (linksUpdated, rewritten) = Link.RewriteLinks(_index, oldRel, newRel); }
        catch (Exception ex) {
            try { File.Move(newAbs, oldAbs); } catch { }   // 链接一条没落盘，把文件挪回去保持一致
            Suppress(oldAbs);
            throw new ApiError("io", new { message = ex.Message, moved = false }); }
        foreach (var p in rewritten) Suppress(p);   // 批量改写会碰很多文件，别让前端跟着刷
        _index.Rebuild();
        return new { path = newRel, linksUpdated }; }
    private object? Delete(string? path) {
        RequireWritable();
        var rel = VaultIndex.NormalizeRel(path);
        GuardWritePath(rel);
        var abs = Resolve(rel);
        if (!File.Exists(abs)) throw new ApiError("notfound", rel);
        VB.FileSystem.DeleteFile(abs, VB.UIOption.OnlyErrorDialogs, VB.RecycleOption.SendToRecycleBin);
        Suppress(abs);
        _index.Remove(rel);
        return new { trashed = true }; }

    // ---------- 索引查询 ----------
    private object? Backlinks(string? path) {
        var rel = VaultIndex.NormalizeRel(path);
        var target = _index.Get(rel);
        if (target is null) throw new ApiError("notfound", rel);
        var list = new List<object>();
        var seenLines = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var note in _index.Notes) {
            for (int i = 0; i < note.Lines.Length; i++) {
                var line = note.Lines[i];
                if (!line.Contains("[[", StringComparison.Ordinal)) continue;
                foreach (var t in Link.ExtractTargets(line)) {
                    var hit = _index.Resolve(t);
                    if (hit is null || !hit.Rel.Equals(target.Rel, StringComparison.OrdinalIgnoreCase)) continue;
                    if (!seenLines.Add(note.Rel + "\u0001" + i)) break;   // 同一行多个指向同一目标只报一行
                    list.Add(new { path = note.Rel, title = note.Title, line = i + 1, text = line.Length > 400 ? line[..400] : line }); } } }
        return list; }
    private object? Tags() {
        var map = new Dictionary<string, List<string>>(StringComparer.OrdinalIgnoreCase);
        foreach (var note in _index.Notes)
            foreach (var tag in note.Tags) {
                if (!map.TryGetValue(tag, out var paths)) map[tag] = paths = new List<string>();
                if (!paths.Contains(note.Rel)) paths.Add(note.Rel); }
        return map.OrderByDescending(kv => kv.Value.Count).ThenBy(kv => kv.Key, StringComparer.OrdinalIgnoreCase)
            .Select(kv => new { tag = kv.Key, count = kv.Value.Count, paths = kv.Value }).ToList(); }
    private object? Stats() {
        int links = 0;
        var broken = new List<object>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var note in _index.Notes)
            foreach (var t in note.Links) {
                links++;
                if (_index.Resolve(t) is not null) continue;
                if (!seen.Add(note.Rel + "\u0001" + t)) continue;
                broken.Add(new { from = note.Rel, target = t }); }
        return new { files = _index.Count, links, broken }; }
    /// <summary>只放行 http/https/mailto，其余抛 invalid。宿主导航拦截也走这里。</summary>
    public static void OpenUrl(string? url) {
        var u = url ?? "";
        if (!(u.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
              u.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
              u.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase)))
            throw new ApiError("invalid", "unsupported url scheme");
        Process.Start(new ProcessStartInfo(u) { UseShellExecute = true }); }

    // ---------- 配置 ----------
    private enum SettingKind { Int, Number, Enum }
    /// <summary>Canonical = 落盘用的键：ui.* 是前端别名，落盘仍写老名字（theme/sidebarWidth/splitRatio）。</summary>
    private sealed record SettingSpec(string Canonical, SettingKind Kind, double Min, double Max, string[]? Allowed = null);
    private static readonly SettingSpec ThemeSpec = new("theme", SettingKind.Enum, 0, 0, new[] { "auto", "dark", "light" });
    private static readonly Dictionary<string, SettingSpec> SettingSpecs = new(StringComparer.OrdinalIgnoreCase) {
        ["ui.fontSize"] = new("ui.fontSize", SettingKind.Int, 14, 20), ["ui.lineWidth"] = new("ui.lineWidth", SettingKind.Int, 600, 1000),
        ["ui.theme"] = ThemeSpec, ["theme"] = ThemeSpec,
        ["ui.sidebarW"] = new("sidebarWidth", SettingKind.Number, 180, 480), ["sidebarWidth"] = new("sidebarWidth", SettingKind.Number, 180, 480),
        ["ui.split"] = new("splitRatio", SettingKind.Number, 0.2, 0.8), ["splitRatio"] = new("splitRatio", SettingKind.Number, 0.2, 0.8),
    };
    /// <summary>按 spec 夹紧/校验：类型不对或枚举非法 → invalid；越界夹紧并回报 clamped=true。</summary>
    private static JsonElement NormalizeSetting(SettingSpec spec, JsonElement v, out bool clamped) {
        clamped = false;
        if (spec.Kind == SettingKind.Enum) {
            var s = v.ValueKind == JsonValueKind.String ? (v.GetString() ?? "").Trim().ToLowerInvariant() : "";
            if (spec.Allowed is null || !spec.Allowed.Contains(s))
                throw new ApiError("invalid", "theme must be one of " + string.Join("|", spec.Allowed ?? Array.Empty<string>()));
            return JsonSerializer.SerializeToElement(s); }
        if (v.ValueKind != JsonValueKind.Number) throw new ApiError("invalid", "value must be a number");
        var d = v.GetDouble();
        if (double.IsNaN(d) || double.IsInfinity(d)) throw new ApiError("invalid", "value must be finite");
        if (spec.Kind == SettingKind.Int) {
            var i = (int)Math.Round(d);
            var c = (int)Math.Clamp(i, (int)spec.Min, (int)spec.Max);
            clamped = c != i;
            return JsonSerializer.SerializeToElement(c); }
        double dd = Math.Clamp(d, spec.Min, spec.Max);
        clamped = dd != d;
        return JsonSerializer.SerializeToElement(dd); }
    private static Dictionary<string, object?> CfgOut(string key, JsonNode? value, bool clamped = false) {
        var d = new Dictionary<string, object?> { ["key"] = key, ["value"] = value };
        if (clamped) d["clamped"] = true;   // 前端据此把 UI 拉回合法值
        return d; }
    private object? ConfigCmd(JsonElement a, string? key) {
        if (string.IsNullOrEmpty(key)) return _cfg.All();
        var spec = SettingSpecs.TryGetValue(key, out var s) ? s : null;
        var canon = spec?.Canonical ?? key;
        // 只有 key：读单值（ui.* 读到的是同一份值）
        if (!a.TryGetProperty("value", out var v)) return CfgOut(key, _cfg.Get(canon));
        if (key.Equals("vaultRoot", StringComparison.OrdinalIgnoreCase)) {
            var val = v.ValueKind == JsonValueKind.String ? v.GetString() : null;
            if (string.IsNullOrWhiteSpace(val)) throw new ApiError("invalid", "vaultRoot must be a path");
            if (!Directory.Exists(val)) throw new ApiError("notfound", val);
            // 拒绝盘符根 / 用户目录 / 系统目录 / 过浅路径，且要真能列出内容
            var full = Path.GetFullPath(val).TrimEnd('\\', '/');
            var reason = VaultIndex.UnsafeRootReason(full);
            if (reason is not null) throw new ApiError("forbidden", "unsafe vault root: " + reason);
            try { using var probe = Directory.EnumerateFileSystemEntries(full).GetEnumerator(); probe.MoveNext(); }
            catch (Exception ex) { throw new ApiError("forbidden", "vault root not readable: " + ex.Message); }
            _cfg.SetRoot(full);
            SingleFile = false;
            _index.SetRoot(RealRoot(full));
            StartWatcher();
            VaultRootChanged?.Invoke(_index.Root); }
        else if (spec is not null) {
            var normalized = NormalizeSetting(spec, v, out bool clamped);
            _cfg.Set(canon, normalized);
            if (!_cfg.Save()) throw new ApiError("io", "config save failed");
            return CfgOut(key, _cfg.Get(canon), clamped); }
        else _cfg.Set(key, v);
        if (!_cfg.Save()) throw new ApiError("io", "config save failed");
        return CfgOut(key, _cfg.Get(canon)); } }
public sealed class ApiError : Exception
{
    public string Code { get; }
    public object? Payload { get; }
    public ApiError(string code, object? payload = null) : base(code) { Code = code; Payload = payload; } }
