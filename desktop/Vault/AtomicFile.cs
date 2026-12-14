namespace mdreader.Vault;

/// <summary>原子写入：同目录隐藏 tmp + File.Replace / File.Move，绝不原地覆盖；失败时清 tmp。</summary>
public static class AtomicFile {
    public static void Write(string absPath, string content) {
        var dir = Path.GetDirectoryName(absPath);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        var tmp = Path.Combine(dir ?? "", "." + Path.GetFileName(absPath) + ".tmp-" + Guid.NewGuid().ToString("N")[..8]);
        try {
            File.WriteAllBytes(tmp, TextEncoding.EncodeForWrite(absPath, content));
            if (!File.Exists(absPath)) File.Move(tmp, absPath);
            else Replace(tmp, absPath);
} catch (UnauthorizedAccessException ex) { throw new ApiError("readonly_file", new { message = ex.Message }); }
        finally { try { if (File.Exists(tmp)) File.Delete(tmp); } catch { } } }
    private static void Replace(string tmp, string absPath) {
        try { File.Replace(tmp, absPath, null, ignoreMetadataErrors: true); return; }
        catch (IOException) { File.Move(tmp, absPath, overwrite: true); return; }   // 目标被 Obsidian 独占
        catch (UnauthorizedAccessException) { }
        // 只读属性（attrib +R / Git / 同步工具）：清掉再试一次，仍失败由上层报 readonly_file
        var attrs = File.GetAttributes(absPath);
        if ((attrs & FileAttributes.ReadOnly) != 0) File.SetAttributes(absPath, attrs & ~FileAttributes.ReadOnly);
        File.Replace(tmp, absPath, null, ignoreMetadataErrors: true); }
    /// <summary>配置类小文件：tmp 带 GUID（两进程并行不互踩）+ Replace，失败返回 false 不抛。</summary>
    public static bool WriteJson(string path, object value, System.Text.Json.JsonSerializerOptions opts) {
        var tmp = path + ".tmp-" + Guid.NewGuid().ToString("N")[..8];
        try {
            var dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.WriteAllText(tmp, System.Text.Json.JsonSerializer.Serialize(value, opts));
            if (File.Exists(path)) File.Replace(tmp, path, null, true);
            else File.Move(tmp, path);
            return true;
} catch { return false; }
        finally { try { if (File.Exists(tmp)) File.Delete(tmp); } catch { } } }
    public static long MtimeMs(DateTime utc) => (long)(utc - DateTime.UnixEpoch).TotalMilliseconds;
    public static long MtimeMs(string absPath) => MtimeMs(File.GetLastWriteTimeUtc(absPath)); }
