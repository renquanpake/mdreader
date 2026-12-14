using System.Text;
namespace mdreader.Vault;

/// <summary>
/// 编码保持：原文件有 BOM 就保留，GB18030 按原编码回写，新文件 UTF-8 无 BOM。
/// 原编码装不下的字符绝不静默变 "?"：整文件转 UTF-8（无 BOM）并 [warn]。
/// </summary>
public static class TextEncoding {
    private static readonly UTF8Encoding Utf8 = new(false);
    private static readonly UTF8Encoding Utf8Strict = new(false, throwOnInvalidBytes: true);
    private static readonly byte[] NoBom = Array.Empty<byte>();
    private static Encoding? _gbk;
    static TextEncoding() { try { Encoding.RegisterProvider(CodePagesEncodingProvider.Instance); } catch { } }
    /// <summary>GB18030（GBK 超集）；系统缺代码页时退回 UTF-8。</summary>
    public static Encoding Gbk {
        get {
            if (_gbk is not null) return _gbk;
            try { _gbk = Encoding.GetEncoding(54936); } catch { _gbk = Utf8; }
            return _gbk; } }
    public static readonly byte[] BomUtf8 = { 0xEF, 0xBB, 0xBF };
    public static readonly byte[] BomUtf16Le = { 0xFF, 0xFE };
    public static readonly byte[] BomUtf16Be = { 0xFE, 0xFF };
    /// <summary>返回 (编解码用的 Encoding, 写回时前置的 BOM, 解码要跳过的头字节数)。</summary>
    public static (Encoding enc, byte[] bom, int skip) Detect(byte[] all) {
        if (all.Length >= 3 && all[0] == 0xEF && all[1] == 0xBB && all[2] == 0xBF) return (Utf8, BomUtf8, 3);
        if (all.Length >= 2 && all[0] == 0xFF && all[1] == 0xFE) return (Encoding.Unicode, BomUtf16Le, 2);
        if (all.Length >= 2 && all[0] == 0xFE && all[1] == 0xFF) return (Encoding.BigEndianUnicode, BomUtf16Be, 2);
        // 无 BOM 的 UTF-16：ASCII 段是「字符 + NUL」，全是合法 UTF-8 字节，只能靠 NUL 分布认
        if (SniffUtf16(all) is { } u16) return (u16, NoBom, 0);
        try { Utf8Strict.GetString(all); return (Utf8, NoBom, 0); }   // 合法 UTF-8
        catch (DecoderFallbackException) { }
        try {
            var probe = Encoding.GetEncoding(Gbk.CodePage, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
            probe.GetString(all);
            return (Gbk, NoBom, 0);
} catch { }
        return (Utf8, NoBom, 0); }
    /// <summary>前 4KB NUL 占比 &gt;25% 且集中在同奇偶位 → UTF-16（LE 的奇数位是 NUL）。</summary>
    private static Encoding? SniffUtf16(byte[] all) {
        int n = Math.Min(all.Length, 4096);
        if (n < 4) return null;
        int zeros = 0, even = 0, odd = 0;
        for (int i = 0; i < n; i++) {
            if (all[i] != 0) continue;
            zeros++;
            if (i % 2 == 0) even++; else odd++; }
        if (zeros * 4 <= n) return null;
        if (odd * 10 >= zeros * 7) return Encoding.Unicode;
        if (even * 10 >= zeros * 7) return Encoding.BigEndianUnicode;
        return null; }
    public static string Decode(byte[] all) { var (enc, _, skip) = Detect(all); return enc.GetString(all, skip, all.Length - skip); }
    public static string ReadAllText(string absPath) {
        using var fs = new FileStream(absPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
        using var ms = new MemoryStream();
        fs.CopyTo(ms);
        return Decode(ms.ToArray()); }
    /// <summary>按现有编码编码；文件不存在则 UTF-8 无 BOM。无 BOM 的 UTF-16 与装不下的内容统一改写 UTF-8。</summary>
    public static byte[] EncodeForWrite(string absPath, string content) {
        Encoding enc = Utf8;
        byte[] bom = NoBom;
        try { if (File.Exists(absPath)) (enc, bom, _) = Detect(File.ReadAllBytes(absPath)); } catch { }
        var scrubbed = Scrub(content);
        var utf8 = Utf8.GetBytes(scrubbed);
        if (bom.Length == 0 && enc.CodePage is 1200 or 1201) {
            Diag.Warn("encoding: bomless UTF-16 rewritten as UTF-8 (" + absPath + ")"); return utf8; }
        if (enc.CodePage == 65001) return Concat(bom, utf8);
        try {
            var strict = Encoding.GetEncoding(enc.CodePage, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
            return Concat(bom, strict.GetBytes(content));
} catch (Exception) {
            Diag.Warn("encoding: " + enc.WebName + " cannot encode content, rewritten as UTF-8 (" + absPath + ")");
            return utf8; } }
    private static byte[] Concat(byte[] head, byte[] body) {
        if (head.Length == 0) return body;
        var all = new byte[head.Length + body.Length];
        Buffer.BlockCopy(head, 0, all, 0, head.Length);
        Buffer.BlockCopy(body, 0, all, head.Length, body.Length);
        return all; }
    /// <summary>孤立代理（半个 emoji）换成 U+FFFD，避免编码器静默替换成别的字节。</summary>
    private static string Scrub(string s) {
        StringBuilder? sb = null;
        for (int i = 0; i < s.Length; i++) {
            var c = s[i];
            if (char.IsHighSurrogate(c) && i + 1 < s.Length && char.IsLowSurrogate(s[i + 1])) {
                sb?.Append(c).Append(s[i + 1]);
                i++;
                continue; }
            bool lone = char.IsHighSurrogate(c) || char.IsLowSurrogate(c);
            if (lone && sb is null) {
                Diag.Warn("encoding: lone surrogate in content, replaced with U+FFFD");
                sb = new StringBuilder(s.Length).Append(s, 0, i); }
            if (sb is not null) sb.Append(lone ? '\uFFFD' : c); }
        return sb?.ToString() ?? s; } }
