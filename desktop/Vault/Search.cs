namespace mdreader.Vault;

public sealed class LineHit { public int line { get; set; } public string text { get; set; } = ""; }
public sealed class SearchFileResult {
    public string path { get; set; } = "";
    public string title { get; set; } = "";
    public List<LineHit> matches { get; set; } = new();
    internal int score; }
/// <summary>内存搜索：子串（大小写不敏感）+ 标题加权 + tag:xxx + "精确短语"。百篇量级线性扫足够快。</summary>
public static class Search {
    public static List<SearchFileResult> Run(VaultIndex index, string? query, int limit) {
        if (limit <= 0) limit = 50;
        var (terms, phrases, tags) = ParseQuery(query);
        if (terms.Count == 0 && phrases.Count == 0 && tags.Count == 0) return new List<SearchFileResult>();
        var results = new List<SearchFileResult>();
        var needles = terms.Concat(phrases).ToList();
        bool hasText = needles.Count > 0;
        foreach (var note in index.Notes) {
            if (tags.Count > 0 && !tags.All(t => note.Tags.Contains(t))) continue;   // tag 过滤：全命中才算
            var titleLower = note.Title.ToLowerInvariant();
            var body = note.Content.ToLowerInvariant();
            if (hasText) {
                // 普通词命中标题或正文都算；精确短语只认正文
                if (!terms.All(t => body.Contains(t, StringComparison.Ordinal) || titleLower.Contains(t, StringComparison.Ordinal))) continue;
                if (!phrases.All(p => body.Contains(p, StringComparison.Ordinal))) continue; }
            var res = new SearchFileResult { path = note.Rel, title = note.Title };
            int score = 0;
            if (hasText) {
                foreach (var t in needles) { if (titleLower.Contains(t, StringComparison.Ordinal)) score += 20; }
                if (phrases.Count > 0 && phrases.All(p => titleLower.Contains(p, StringComparison.Ordinal))) score += 20; }
            for (int i = 0; i < note.Lines.Length; i++) {
                var line = note.Lines[i];
                if (line.Length == 0) continue;
                var lower = line.ToLowerInvariant();
                bool hit = needles.Count > 0
                    ? needles.Any(n => lower.Contains(n, StringComparison.Ordinal))
                    : tags.Any(t => lower.Contains(t, StringComparison.Ordinal));
                if (!hit) continue;
                if (res.matches.Count >= 12) { score += 1; continue; }
                res.matches.Add(new LineHit { line = i + 1, text = line.Length > 400 ? line[..400] : line });
                score += 2; }
            // 只有 tag 过滤、正文没有 #tag 字样的也出现在结果里
            if (res.matches.Count == 0 && tags.Count > 0 && !hasText) {
                res.matches.Add(new LineHit { line = 1, text = "tags: " + string.Join(", ", tags) });
                score += 1; }
            res.score = score == 0 ? 1 : score;
            results.Add(res); }
        return results.OrderByDescending(r => r.score)
            .ThenBy(r => r.path, StringComparer.OrdinalIgnoreCase)
            .Take(limit).ToList(); }
    /// <summary>解析 "精确短语"、tag:xxx、普通子串（全部转小写）。</summary>
    public static (List<string> terms, List<string> phrases, List<string> tags) ParseQuery(string? query) {
        var terms = new List<string>();
        var phrases = new List<string>();
        var tags = new List<string>();
        var s = query ?? "";
        int i = 0;
        while (i < s.Length) {
            if (char.IsWhiteSpace(s[i])) { i++; continue; }
            if (s[i] == '"') {
                int end = s.IndexOf('"', i + 1);
                if (end < 0) end = s.Length;
                var phrase = s[(i + 1)..end].Trim();
                i = Math.Min(end + 1, s.Length);
                if (phrase.Length > 0) phrases.Add(phrase.ToLowerInvariant());
                continue; }
            int j = i;
            while (j < s.Length && !char.IsWhiteSpace(s[j])) j++;
            var token = s[i..j];
            i = j;
            if (token.StartsWith("tag:", StringComparison.OrdinalIgnoreCase)) {
                var tag = token[4..].Trim().Trim('#').ToLowerInvariant();
                if (tag.Length > 0 && !tags.Contains(tag)) tags.Add(tag);
                continue; }
            foreach (var part in token.Split(' ', StringSplitOptions.RemoveEmptyEntries)) {
                var p = part.ToLowerInvariant();
                if (p.Length > 0 && !terms.Contains(p)) terms.Add(p); } }
        return (terms, phrases, tags); } }
