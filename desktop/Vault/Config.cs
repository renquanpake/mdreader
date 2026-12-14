using System.Text.Json;
using System.Text.Json.Nodes;
namespace mdreader.Vault;

/// <summary>%APPDATA%\mdreader\config.json：任意 key/value（vaultRoot / theme / sidebarWidth…），坏文件当空。</summary>
public sealed class AppConfig {
    private static readonly JsonSerializerOptions WriteOpts = new() { WriteIndented = true };
    private readonly JsonObject _doc;
    public string VaultRoot { get; private set; }
    public static string Dir {
        get {
            // 测试/隔离用：MDREADER_CONFIG_DIR 覆盖配置目录，避免跑测试污染真配置
            var over = Environment.GetEnvironmentVariable("MDREADER_CONFIG_DIR");
            if (!string.IsNullOrWhiteSpace(over)) return Path.GetFullPath(over);
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "mdreader"); } }
    public static string FilePath => Path.Combine(Dir, "config.json");
    public AppConfig() { _doc = Load(); VaultRoot = ResolveRoot(); }
    private static JsonObject Load() {
        try { if (JsonNode.Parse(File.ReadAllText(FilePath)) is JsonObject o) return o; }
        catch { /* 坏配置当空 */ }
        return new JsonObject(); }
    private string ResolveRoot() {
        var env = Environment.GetEnvironmentVariable("MDREADER_VAULT");
        if (!string.IsNullOrWhiteSpace(env)) {
            if (Directory.Exists(env)) return Path.GetFullPath(env);
            Diag.Warn("vault: MDREADER_VAULT is not a directory, fallback to default: " + env); }
        try {
            if (_doc["vaultRoot"] is JsonNode n) {
                var s = n.GetValue<string>();
                if (!string.IsNullOrWhiteSpace(s) && Directory.Exists(s)) return Path.GetFullPath(s); }
} catch { }
        var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        var docs = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        // MyDocuments 可能被 OneDrive 重定向到 OneDrive\文档，所以物理路径先试
        foreach (var c in new[] {
                     Path.Combine(profile, "Documents", "Obsidian Vault"), Path.Combine(docs, "Obsidian Vault"),
                     Path.Combine(profile, "OneDrive", "Documents", "Obsidian Vault"), Path.Combine(profile, "OneDrive", "文档", "Obsidian Vault"),
                 }) { if (Directory.Exists(c)) return Path.GetFullPath(c); }
        return Path.GetFullPath(Path.Combine(profile, "Documents", "Obsidian Vault")); }
    public JsonNode? Get(string key) => _doc.TryGetPropertyValue(key, out var v) ? v?.DeepClone() : null;
    public JsonObject All() => (JsonObject)_doc.DeepClone();
    public void Set(string key, JsonElement value) => _doc[key] = JsonNode.Parse(value.GetRawText());
    public void Set(string key, string value) => _doc[key] = JsonValue.Create(value);
    public void SetRoot(string root) { VaultRoot = Path.GetFullPath(root); _doc["vaultRoot"] = JsonValue.Create(VaultRoot); }
    public bool Save() => AtomicFile.WriteJson(FilePath, _doc, WriteOpts); }
