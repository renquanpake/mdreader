using System.Text.RegularExpressions;
namespace mdreader.Vault;

public sealed class Note {
    public string Rel = "";        // POSIX 相对路径，如 工作日志/技术踩坑.md
    public string Abs = "", Title = "", Content = "";
    public long Mtime, Size;
    public string[] Lines = Array.Empty<string>();
    public readonly List<string> Tags = new();
    public readonly List<string> Links = new();   // 原始目标串（未解析）
}
public sealed class VaultIndex {
    private static readonly string[] SkipDirNames =
        { ".obsidian", ".git", ".trash", "node_modules", ".venv", "$RECYCLE.BIN", "System Volume Information" };
    private static readonly Regex LinkRx = new(@"\[\[([^\[\]\r\n]+)\]\]", RegexOptions.Compiled);
    private static readonly Regex BodyTagRx = new(@"(?<![\p{L}\p{N}_#/])#([\p{L}\p{N}_\-/]+)", RegexOptions.Compiled);
    private static readonly Regex FmTagsRx = new(@"^\s*tags?\s*:\s*(.*)$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
    private static readonly Regex FmItemRx = new(@"^\s*-\s*(.+)$", RegexOptions.Compiled);
    private readonly Dictionary<string, Note> _byRel = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, List<string>> _byName = new(StringComparer.OrdinalIgnoreCase);
    public string Root { get; private set; }
    public string Name => Path.GetFileName(Root.TrimEnd('\\', '/'));
    public IEnumerable<Note> Notes => _byRel.Values;
    public int Count => _byRel.Count;
    public VaultIndex(string root) => Root = root;
    public void SetRoot(string root) { Root = root; Rebuild(); }
    /// <summary>单文件模式：只扫这一层 .md（不递归、不跟链接），最多 2000 篇。</summary>
    public void SetRootLoose(string root) { Root = root; RebuildLoose(); }
    public void RebuildLoose() {
        _byRel.Clear();
        _byName.Clear();
        if (!Directory.Exists(Root)) return;
        try {
            int n = 0;
            foreach (var f in Directory.GetFiles(Root, "*.md")) {
                if (n++ >= 2000) break;
                if (!Path.GetFileName(f).StartsWith('.')) AddFile(f); }
        } catch { /* 无权限就当空目录 */ } }

    // ---------- 扫描 ----------
    public void Rebuild() {
        _byRel.Clear();
        _byName.Clear();
        if (!Directory.Exists(Root)) return;
        var stack = new Stack<string>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { Root };
        stack.Push(Root);
        while (stack.Count > 0) {
            var dir = stack.Pop();
            try {
                foreach (var d in Directory.GetDirectories(dir)) {
                    // junction / symlink 一律不进：指到 C:\ 会全盘扫，指回自己会栈爆
                    if (IsSkipDir(Path.GetFileName(d)) || IsReparse(d) || !seen.Add(d)) continue;
                    stack.Push(d); }
                foreach (var f in Directory.GetFiles(dir, "*.md")) { if (!Path.GetFileName(f).StartsWith('.')) AddFile(f); }
} catch { /* 单目录无权限就跳过 */ } } }
    private static bool IsReparse(string path) {
        try { return (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0; }
        catch { return true; }   // 探测不了就当链接，宁缺勿扫
    }
    public static bool IsSkipDir(string name) =>
        name.StartsWith('.') || SkipDirNames.Contains(name, StringComparer.OrdinalIgnoreCase);
    /// <summary>
    /// 这个目录能不能当 vault 根：拒绝盘符根、用户目录本身/其祖先、系统目录、深度&lt;2。
    /// 返回拒绝原因，null = 可用。vault.local 映射与 app.config vaultRoot 共用这一套判据。
    /// </summary>
    public static string? UnsafeRootReason(string full) {
        var pathRoot = Path.GetPathRoot(full)?.TrimEnd('\\', '/') ?? "";
        if (pathRoot.Length > 0 && string.Equals(full, pathRoot, StringComparison.OrdinalIgnoreCase)) return "drive root";
        var profile = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).TrimEnd('\\', '/');
        if (profile.Length > 0) {
            if (string.Equals(full, profile, StringComparison.OrdinalIgnoreCase)) return "user profile";
            if (profile.StartsWith(full + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) return "ancestor of user profile"; }
        foreach (var sys in new[] {
                     Environment.GetFolderPath(Environment.SpecialFolder.Windows),
                     Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                     Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                     Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                 }) {
            var s = (sys ?? "").TrimEnd('\\', '/');
            if (s.Length == 0) continue;
            if (string.Equals(full, s, StringComparison.OrdinalIgnoreCase)) return "system dir";
            if (full.StartsWith(s + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase)) return "inside system dir"; }
        var depth = full[pathRoot.Length..].Split(new[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries).Length;
        return depth < 2 ? "too shallow" : null; }
    public void AddFile(string abs) {
        try {
            var name = Path.GetFileName(abs);
            if (name.StartsWith('.')) return;   // 与 Rebuild 的过滤保持一致
            var note = ParseNote(abs);
            _byRel[note.Rel] = note;
            var key = name[..^3];   // 去掉 .md
            if (!_byName.TryGetValue(key, out var list)) _byName[key] = list = new List<string>();
            if (!list.Contains(note.Rel, StringComparer.OrdinalIgnoreCase)) list.Add(note.Rel);
} catch { } }
    public Note? Get(string rel) => _byRel.TryGetValue(NormalizeRel(rel), out var n) ? n : null;
    public void Remove(string rel) {
        var norm = NormalizeRel(rel);
        if (!_byRel.Remove(norm, out _)) return;
        if (_byName.TryGetValue(Path.GetFileName(norm)[..^3], out var list))
            list.RemoveAll(p => p.Equals(norm, StringComparison.OrdinalIgnoreCase)); }
    public Note ParseNote(string abs) {
        var content = ReadText(abs);
        var fi = new FileInfo(abs);
        var note = new Note {
            Abs = abs, Rel = ToRel(abs), Mtime = AtomicFile.MtimeMs(fi.LastWriteTimeUtc), Size = fi.Length, Content = content,
        };
        ParseMeta(note);
        return note; }
    public static string ReadText(string abs) => TextEncoding.ReadAllText(abs);
    public string ToRel(string abs) => Path.GetRelativePath(Root, abs).Replace('\\', '/');
    public static string NormalizeRel(string? rel) => (rel ?? "").Replace('\\', '/').Trim('/');

    // ---------- wikilink 解析 ----------
    /// <summary>优先级：完整路径 &gt; 路径后缀 &gt; 文件名匹配。大小写不敏感，带不带 .md 等价。</summary>
    public Note? Resolve(string? target) { var list = ResolveAll(target); return list.Count > 0 ? list[0] : null; }
    public List<Note> ResolveAll(string? target) {
        var result = new List<Note>();
        var norm = NormalizeLinkTarget(target);
        if (norm.Length == 0) return result;
        if (_byRel.TryGetValue(norm + ".md", out var exact) || _byRel.TryGetValue(norm, out exact)) { result.Add(exact); return result; }
        var withMd = "/" + norm + ".md";
        foreach (var kv in _byRel) { if (kv.Key.EndsWith(withMd, StringComparison.OrdinalIgnoreCase)) result.Add(kv.Value); }
        if (result.Count > 0) return result;
        var name = norm.Contains('/') ? norm[(norm.LastIndexOf('/') + 1)..] : norm;
        if (_byName.TryGetValue(name, out var paths)) {
            foreach (var p in paths) { if (_byRel.TryGetValue(p, out var n)) result.Add(n); } }
        return result; }
    public static string NormalizeLinkTarget(string? target) {
        var t = (target ?? "").Trim().Trim('"', '\'').Replace('\\', '/');
        int hash = t.IndexOf('#');
        if (hash >= 0) t = t[..hash];
        int bar = t.IndexOf('|');
        if (bar >= 0) t = t[..bar];
        t = t.Trim();
        if (t.StartsWith("./")) t = t[2..];
        if (t.EndsWith(".md", StringComparison.OrdinalIgnoreCase)) t = t[..^3];
        return t.Trim('/'); }

    // ---------- 元数据解析 ----------
    private void ParseMeta(Note note) {
        var raw = note.Content.Replace("\r\n", "\n").Replace('\r', '\n');
        note.Lines = raw.Split('\n');
        int start = 0;
        if (note.Lines.Length > 1 && note.Lines[0].TrimEnd() == "---") {
            for (int i = 1; i < Math.Min(note.Lines.Length, 400); i++) {
                var l = note.Lines[i].TrimEnd();
                if (l != "---" && l != "...") continue;
                ParseFrontmatterTags(note, note.Lines, 1, i);
                start = i + 1;
                break; } }
        foreach (var line in note.Lines.Skip(start)) {
            var t = line.Trim();
            if (t.Length == 0) continue;
            if (t.StartsWith("# ")) note.Title = t[2..].Trim();
            break; }
        if (string.IsNullOrWhiteSpace(note.Title)) { var fn = Path.GetFileName(note.Rel); note.Title = fn.Length > 3 ? fn[..^3] : fn; }
        bool inFence = false;
        for (int i = start; i < note.Lines.Length; i++) {
            var line = note.Lines[i];
            var trim = line.TrimStart();
            if (trim.StartsWith("```") || trim.StartsWith("~~~")) { inFence = !inFence; continue; }
            if (inFence) continue;
            foreach (Match m in LinkRx.Matches(line)) {
                var target = m.Groups[1].Value;
                int bar = target.IndexOf('|');
                if (bar >= 0) target = target[..bar];
                int hash = target.IndexOf('#');
                if (hash >= 0) target = target[..hash];
                target = target.Trim();
                if (target.Length == 0 || target.StartsWith("http", StringComparison.OrdinalIgnoreCase) || IsAttachment(target)) continue;
                if (!note.Links.Contains(target, StringComparer.OrdinalIgnoreCase)) note.Links.Add(target); }
            // markdown 标题行（# 后跟空格/行尾）不算 tag，行首 #tag 要算
            int h = 0;
            while (h < trim.Length && trim[h] == '#') h++;
            if (h > 0 && (h == trim.Length || trim[h] == ' ')) continue;
            int cut = line.IndexOf('`', StringComparison.Ordinal);
            foreach (Match m in BodyTagRx.Matches(cut > 0 ? line[..cut] : line)) {
                var tag = m.Groups[1].Value.Trim('/').ToLowerInvariant();
                if (tag.Length == 0 || tag.All(char.IsDigit)) continue;
                if (!note.Tags.Contains(tag)) note.Tags.Add(tag); } }
        note.Tags.Sort(StringComparer.Ordinal); }
    private static void ParseFrontmatterTags(Note note, string[] lines, int from, int to) {
        for (int i = from; i < to; i++) {
            var m = FmTagsRx.Match(lines[i]);
            if (!m.Success) continue;
            var rest = m.Groups[1].Value.Trim();
            if (rest.Length == 0) {
                // YAML 列表形式
                for (int j = i + 1; j < to; j++) {
                    var mj = FmItemRx.Match(lines[j]);
                    if (!mj.Success) break;
                    AddTag(note, mj.Groups[1].Value); }
            } else if (rest.StartsWith('[')) { foreach (var part in rest.Trim('[', ']', ' ').Split(',')) AddTag(note, part); }
            else { foreach (var part in rest.Split(new[] { ',', ' ' }, StringSplitOptions.RemoveEmptyEntries)) AddTag(note, part); } } }
    private static void AddTag(Note note, string raw) {
        var t = raw.Trim().Trim('"', '\'', '#', ',', '[', ']').Trim();
        if (t.Length == 0) return;
        t = t.Replace(' ', '-').ToLowerInvariant();
        if (!note.Tags.Contains(t)) note.Tags.Add(t); }
    public static readonly string[] AttachmentExt =
        { ".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".pdf", ".mp4", ".mp3", ".wav", ".zip", ".canvas" };
    public static bool IsAttachment(string target) {
        var ext = Path.GetExtension(target);
        return ext.Length > 0 && AttachmentExt.Contains(ext, StringComparer.OrdinalIgnoreCase); } }
