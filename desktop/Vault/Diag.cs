namespace mdreader.Vault;

/// <summary>库内层不依赖 Bridge，但 [warn] 要进同一个日志：Bridge 在静态构造里注入 Sink。</summary>
public static class Diag {
    public static Action<string>? Sink;
    public static void Warn(string message) { try { Sink?.Invoke(message); } catch { } } }
