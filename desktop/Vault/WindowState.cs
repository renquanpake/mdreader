using System.Text.Json;
using System.Text.Json.Serialization;
namespace mdreader.Vault;

/// <summary>窗口几何（DIP）：换 DPI 的显示器上也还原同样的视觉大小。%APPDATA%\mdreader\window.json，坏了当没有。</summary>
public sealed class WindowSnapshot {
    [JsonPropertyName("x")] public int X { get; set; }
    [JsonPropertyName("y")] public int Y { get; set; }
    [JsonPropertyName("w")] public int W { get; set; }
    [JsonPropertyName("h")] public int H { get; set; }
    [JsonPropertyName("maximized")] public bool Maximized { get; set; }
    public override string ToString() => $"({X},{Y} {W}x{H} max={Maximized})"; }
public static class WindowStateStore {
    private static readonly JsonSerializerOptions JsonOpts = new() { WriteIndented = true };
    public static string FilePath => Path.Combine(AppConfig.Dir, "window.json");
    public static WindowSnapshot? Load() {
        try {
            if (!File.Exists(FilePath)) return null;
            var snap = JsonSerializer.Deserialize<WindowSnapshot>(File.ReadAllText(FilePath));
            return snap is { W: > 0, H: > 0 } ? snap : null;   // 零尺寸/坏文件 → 走默认布局
} catch { return null; } }
    public static bool Save(WindowSnapshot snap) => AtomicFile.WriteJson(FilePath, snap, JsonOpts); }
