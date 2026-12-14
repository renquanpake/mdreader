namespace mdreader.Vault;

public sealed class VaultEvent {
    public string Path { get; set; } = "";
    public string Kind { get; set; } = "";   // changed | created | deleted | renamed
    public string? OldPath { get; set; } }
/// <summary>
/// vault 监听：FileSystemWatcher + 300ms 抖动合并，批量事件回投 UI 线程。
/// 只关心 .md，跳过 .obsidian / .git / node_modules。
/// </summary>
public sealed class VaultWatcher : IDisposable {
    private const int DebounceMs = 300;
    private readonly object _lock = new();
    private readonly Dictionary<string, VaultEvent> _pending = new(StringComparer.OrdinalIgnoreCase);
    private readonly System.Threading.Timer _timer;
    private FileSystemWatcher? _fsw;
    private SynchronizationContext? _ctx;
    private string _root = "";
    private bool _disposed;
    public event Action<List<VaultEvent>>? Batch;
    public VaultWatcher() => _timer = new System.Threading.Timer(Flush, null, Timeout.Infinite, Timeout.Infinite);
    public void Start(string root, SynchronizationContext? ctx) {
        Stop();
        _root = Path.GetFullPath(root).TrimEnd('\\', '/');
        _ctx = ctx;
        if (!Directory.Exists(_root)) return;
        var fsw = new FileSystemWatcher(_root) {
            IncludeSubdirectories = true, Filter = "*.md", InternalBufferSize = 64 * 1024,   // Obsidian 批量写时不至于溢出
            NotifyFilter = NotifyFilters.FileName | NotifyFilters.DirectoryName |
                           NotifyFilters.LastWrite | NotifyFilters.Size | NotifyFilters.CreationTime,
        };
        fsw.Changed += (_, e) => Enqueue(e.FullPath, "changed", null); fsw.Created += (_, e) => Enqueue(e.FullPath, "created", null);
        fsw.Deleted += (_, e) => Enqueue(e.FullPath, "deleted", null); fsw.Renamed += (_, e) => Enqueue(e.FullPath, "renamed", e.OldFullPath);
        fsw.EnableRaisingEvents = true;
        _fsw = fsw; }
    public void Stop() {
        if (_fsw is not null) {
            try { _fsw.EnableRaisingEvents = false; _fsw.Dispose(); } catch { }
            _fsw = null; }
        lock (_lock) _pending.Clear(); }
    private void Enqueue(string fullPath, string kind, string? oldFull) {
        if (_disposed) return;
        try {
            if (!fullPath.EndsWith(".md", StringComparison.OrdinalIgnoreCase)) return;
            var rel = Path.GetRelativePath(_root, fullPath).Replace('\\', '/');
            if (rel.StartsWith("..") || IsIgnored(rel)) return;
            string? oldRel = null;
            if (!string.IsNullOrEmpty(oldFull)) {
                oldRel = Path.GetRelativePath(_root, oldFull).Replace('\\', '/');
                if (oldRel.StartsWith("..") || IsIgnored(oldRel)) return; }
            lock (_lock) {
                // 同路径合并：created 后跟 changed 保持 created，其余取最新
                if (_pending.TryGetValue(rel, out var cur)) {
                    if (!(cur.Kind == "created" && kind != "deleted")) cur.Kind = kind;
                    cur.OldPath = oldRel ?? cur.OldPath;
} else _pending[rel] = new VaultEvent { Path = rel, Kind = kind, OldPath = oldRel }; }
            _timer.Change(DebounceMs, Timeout.Infinite);
} catch { } }
    private void Flush(object? _) {
        List<VaultEvent> batch;
        lock (_lock) {
            if (_pending.Count == 0) return;
            batch = _pending.Values.ToList();
            _pending.Clear(); }
        var handler = Batch;
        if (handler is null) return;
        if (_ctx is not null) _ctx.Post(_ => handler(batch), null);
        else handler(batch); }
    public static bool IsIgnored(string relPosix) {
        foreach (var seg in relPosix.Split('/')) { if (seg.Length > 0 && VaultIndex.IsSkipDir(seg)) return true; }
        return false; }
    public void Dispose() {
        _disposed = true;
        Stop();
        _timer.Dispose(); } }
