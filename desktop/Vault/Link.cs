using System.Text.RegularExpressions;
namespace mdreader.Vault;

/// <summary>
/// wikilink 文本解析 + 改名/移动时全库改写。
/// 支持 [[name]] [[name|alias]] [[name#head]] [[dir/name]]，大小写不敏感。
/// </summary>
public static class Link {
    // 1=目标主体（可含目录，不含 # 和 |） 2=可选 #锚点 3=可选 |别名
    private static readonly Regex WlRx = new(@"\[\[([^\[\]\|#\r\n]+)(#[^\[\]\|\r\n]*)?(\|[^\[\]\r\n]*)?\]\]",
        RegexOptions.Compiled);
    /// <summary>从一行文本里抽出所有 wikilink 目标（已去掉别名和锚点）。</summary>
    public static List<string> ExtractTargets(string line) {
        var list = new List<string>();
        foreach (Match m in WlRx.Matches(line)) {
            var t = m.Groups[1].Value.Trim();
            if (t.Length == 0 || t.StartsWith("http", StringComparison.OrdinalIgnoreCase)) continue;
            if (VaultIndex.IsAttachment(t)) continue;
            list.Add(t); }
        return list; }
    /// <summary>
    /// 把库里所有指向 oldRel 的 wikilink 改写成指向 newRel：同目录改名保留原写法（裸名/目录前缀），
    /// 跨目录移动写完整新路径；#锚点、|别名、.md 后缀原样保留。返回改写的链接处数。
    /// 全部算完再统一落盘，中途失败把已写的还原（不留改了一半的库）。
    /// </summary>
    public static (int count, List<string> written) RewriteLinks(VaultIndex index, string oldRel, string newRel) {
        var newBase = newRel.Contains('/') ? newRel[(newRel.LastIndexOf('/') + 1)..] : newRel;
        if (newBase.EndsWith(".md", StringComparison.OrdinalIgnoreCase)) newBase = newBase[..^3];
        var newRelNoExt = VaultIndex.NormalizeLinkTarget(newRel);
        var oldDir = oldRel.Contains('/') ? oldRel[..oldRel.LastIndexOf('/')] : "";
        var newDir = newRel.Contains('/') ? newRel[..newRel.LastIndexOf('/')] : "";
        var dirChanged = !string.Equals(oldDir, newDir, StringComparison.OrdinalIgnoreCase);
        int changed = 0;
        var pending = new List<(string abs, string original, string replaced)>();
        foreach (var note in index.Notes.ToList()) {
            if (note.Rel.Equals(oldRel, StringComparison.OrdinalIgnoreCase)) continue;   // 被移动的笔记自己不参与
            var content = note.Content;
            bool touched = false;
            var replaced = WlRx.Replace(content, m => {
                var body = m.Groups[1].Value;
                var anchor = m.Groups[2].Success ? m.Groups[2].Value : "";
                var alias = m.Groups[3].Success ? m.Groups[3].Value : "";
                var target = index.Resolve(body);
                if (target is null || !target.Rel.Equals(oldRel, StringComparison.OrdinalIgnoreCase)) return m.Value;
                bool hadMd = body.TrimEnd().EndsWith(".md", StringComparison.OrdinalIgnoreCase);
                string newBody;
                if (dirChanged) newBody = newRelNoExt + (hadMd ? ".md" : "");   // 旧前缀已不新鲜：写完整新路径
                else if (body.Contains('/'))
                    newBody = body[..(body.LastIndexOf('/') + 1)] + newBase + (hadMd ? ".md" : "");   // 保留目录前缀只换名字
                else {
                    var candidates = index.ResolveAll(newBase);   // 裸名歧义时才退回完整路径
                    newBody = candidates.Count > 1 && newRelNoExt.Contains('/')
                        ? newRelNoExt + (hadMd ? ".md" : "") : newBase + (hadMd ? ".md" : ""); }
                touched = true;
                changed++;
                return "[[" + newBody + anchor + alias + "]]";
            });
            if (touched && replaced != content) pending.Add((note.Abs, content, replaced)); }
        var written = new List<string>();
        try { foreach (var (abs, _, replaced) in pending) { AtomicFile.Write(abs, replaced); written.Add(abs); } }
        catch {
            foreach (var (abs, original, _) in pending.Take(written.Count)) {
                try { AtomicFile.Write(abs, original); } catch { } }
            throw; }
        return (changed, written); } }
