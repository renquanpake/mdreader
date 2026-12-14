using System.Diagnostics;
using System.Text;
using System.Text.Json;
using mdreader.Vault;
namespace mdreader;

/// <summary>
/// 宿主层自测：--selftest。临时 vault + 临时配置目录，直接调 Bridge 分发，不碰真 vault、不用 WebView2。
/// 每条都是 bug 回归：编码/换行、Unicode 文件名、路径越权（含 junction）、五种错误码、写冲突、只读、
/// 配置夹紧、tmp 孤儿、GB18030 emoji、vaultRoot 越权。退出码 0 = 全过。
/// </summary>
internal static class SelfTest
{
    private static int _pass, _fail;
    private static string _vault = "", _base = "";
    public static int Run()
    {
        // 无论控制台代码页是什么，输出一律 UTF-8（run-tests 会把 stdout 重定向到日志）
        try { Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true }); } catch { }
        _base = Path.Combine(Path.GetTempPath(), "mdreader-selftest-" + Guid.NewGuid().ToString("N")[..8]);
        _vault = Path.Combine(_base, "vault");
        var cfgDir = Path.Combine(_base, "cfg");
        Directory.CreateDirectory(_vault); Directory.CreateDirectory(cfgDir);
        // 必须在构造 AppConfig 之前设好：AppConfig 从这里读根目录 / 写配置
        Environment.SetEnvironmentVariable("MDREADER_VAULT", _vault); Environment.SetEnvironmentVariable("MDREADER_CONFIG_DIR", cfgDir);
        Console.WriteLine("selftest vault: " + _vault); Console.WriteLine("selftest cfg  : " + cfgDir);
        try {
            using var b = new Bridge(null, new AppConfig());
            CreateFolder(b); Writing(b);
            MoveRename(b); Encodings(b);
            Names(b); Escapes(b);
            Roots(b, cfgDir); Settings(b, cfgDir);
            WindowState(b, cfgDir); }
        catch (Exception ex) { Fail("harness", ex.GetType().Name + ": " + ex.Message); }
        Console.WriteLine();
        Console.WriteLine(new string('-', 60));
        Console.WriteLine($"{_pass} passed, {_fail} failed");
        Console.WriteLine(new string('-', 60));
        try { Directory.Delete(_base, recursive: true); } catch { }
        return _fail == 0 ? 0 : 1; }

    // ---------- 组 ----------
    private static void CreateFolder(Bridge b)
    {
        Section("file.createFolder（五种返回）"); b.Invoke("app.setWritable", """{"enabled":true}""");
        var ok = Call(b, "file.createFolder", new { path = "新目录" }); Pass("新建成功", ok.Ok && Directory.Exists(V("新目录")), ok.Summary());
        Pass("返回 path", ok.Ok && Got(ok, "path") == "新目录", ok.Summary());
        Echo("createFolder 新建", ok);
        Expect(b, "已存在 → exists", "file.createFolder", new { path = "新目录" }, "exists"); Expect(b, "空路径 → invalid", "file.createFolder", new { path = "" }, "invalid");
        Expect(b, "根目录本身 → 拒绝", "file.createFolder", new { path = ".." }, "forbidden");
        var escape = Expect(b, "相对越权 → forbidden", "file.createFolder", new { path = "../../越权目录" }, "forbidden");
        Echo("createFolder 越权", escape);
        Pass("越权没落盘", !Directory.Exists(Path.Combine(Path.GetDirectoryName(_vault)!, "越权目录")));
        Expect(b, "绝对路径 → forbidden", "file.createFolder", new { path = @"C:\Windows\mdreader-test" }, "forbidden");
        Expect(b, "写进 .obsidian → forbidden", "file.createFolder", new { path = ".obsidian/子目录" }, "forbidden");
        Expect(b, "父目录不存在 → notfound", "file.createFolder", new { path = "无此父/子" }, "notfound");
        Pass("没有偷偷 mkdir -p", !Directory.Exists(V("无此父")));
        Call(b, "file.create", new { path = "占位.md", content = "# 占位" });
        Expect(b, "同名文件已存在 → exists", "file.createFolder", new { path = "占位.md" }, "exists");
        b.Invoke("app.setWritable", """{"enabled":false}""");
        Expect(b, "只读 → readonly", "file.createFolder", new { path = "只读目录" }, "readonly");
        Pass("只读没落盘", !Directory.Exists(V("只读目录")));
        b.Invoke("app.setWritable", """{"enabled":true}"""); }
    private static void Writing(Bridge b)
    {
        Section("file.write：缺字段 / 冲突 / 只读 / 删改越权"); Call(b, "file.create", new { path = "冲.md", content = "# 冲\n一" }); // S1-2：漏 content 不许把笔记写成 0 字节
        Expect(b, "缺 content → invalid", "file.write", new { path = "冲.md", baseMtime = 0 }, "invalid");
        Pass("缺 content 文件没被动", File.ReadAllText(V("冲.md")).Contains("一"));
        Expect(b, "缺 baseMtime 且无 force → invalid", "file.write", new { path = "冲.md", content = "x" }, "invalid");
        Expect(b, "缺 baseMtime + force:true → 放行", "file.write", new { path = "冲.md", content = "# 冲\n一", force = true }, null);
        var mtime = long.Parse(Got(Call(b, "file.read", new { path = "冲.md" }), "mtime") ?? "0");
        var conflict = Expect(b, "旧 baseMtime → conflict", "file.write", new { path = "冲.md", content = "# 冲\n二", baseMtime = mtime + 5000 }, "conflict");
        Pass("conflict 带 diskMtime", conflict.Raw.Contains("diskMtime"), conflict.Raw);
        Expect(b, "正确 baseMtime → 成功", "file.write", new { path = "冲.md", content = "# 冲\n二", baseMtime = mtime }, null);
        var same = Call(b, "file.read", new { path = "冲.md" });
        var imm = long.Parse(Got(same, "mtime") ?? "0");
        var noop = Call(b, "file.write", new { path = "冲.md", content = Got(same, "content"), baseMtime = imm });
        Pass("内容没变不动 mtime", noop.Ok && Got(noop, "mtime") == imm.ToString(), noop.Summary());
        Expect(b, "写不存在的文件 → notfound", "file.write", new { path = "没有.md", content = "x", baseMtime = 0 }, "notfound");
        b.Invoke("app.setWritable", """{"enabled":false}""");
        Expect(b, "只读 → file.write readonly", "file.write", new { path = "冲.md", content = "改", baseMtime = imm }, "readonly");
        Expect(b, "只读 → file.delete readonly", "file.delete", new { path = "冲.md" }, "readonly"); Expect(b, "只读 → file.create readonly", "file.create", new { path = "只读新建.md" }, "readonly");
        Pass("只读下文件没被改", File.ReadAllText(V("冲.md")).Contains("二"));
        b.Invoke("app.setWritable", """{"enabled":true}""");
        // S1-4：delete / rename 也要过 skip-dir 守卫
        Directory.CreateDirectory(V(".obsidian"));
        Expect(b, "delete .obsidian → forbidden", "file.delete", new { path = ".obsidian/app.json" }, "forbidden");
        Expect(b, "rename .obsidian → forbidden", "file.rename", new { path = ".obsidian/app.json", newName = "x" }, "forbidden");
        Pass(".obsidian 目录还在", Directory.Exists(V(".obsidian")));
        var del = Call(b, "file.delete", new { path = "冲.md" }); Pass("删除走回收站", del.Ok && Got(del, "trashed") == "true", del.Summary());
        Pass("删除后不在盘上", !File.Exists(V("冲.md"))); }
    private static void MoveRename(Bridge b)
    {
        Section("file.move / file.rename + 全库 wikilink 改写"); Call(b, "file.createFolder", new { path = "目录" });
        Call(b, "file.create", new { path = "目标.md", content = "# 目标\n正文" });
        Call(b, "file.create", new { path = "引用.md", content = "[[目标]] [[目标|别名]] [[目录/目标]] [[无关]]" });
        var mv = Call(b, "file.move", new { path = "目标.md", newPath = "目录/改名.md" }); Pass("移动成功", mv.Ok && Got(mv, "path") == "目录/改名.md", mv.Summary());
        Pass("linksUpdated = 3", mv.Ok && Got(mv, "linksUpdated") == "3", mv.Summary());
        Echo("file.move 跨目录", mv);
        var text = Text(b, "引用.md"); Pass("裸链接 → [[目录/改名]]", text.Contains("[[目录/改名]]"), text); Pass("带别名保留 → [[目录/改名|别名]]", text.Contains("[[目录/改名|别名]]"), text);
        Pass("旧目录前缀 → [[目录/改名]]", !text.Contains("[[目录/目标]]"), text); Pass("无关链接没动 → [[无关]]", text.Contains("[[无关]]"), text);
        Pass("新位置存在", Call(b, "file.read", new { path = "目录/改名.md" }).Ok);
        Expect(b, "旧位置消失 → notfound", "file.read", new { path = "目标.md" }, "notfound"); Expect(b, "目标已存在 → exists", "file.move", new { path = "引用.md", newPath = "目录/改名.md" }, "exists");
        Expect(b, "源不存在 → notfound", "file.move", new { path = "没有这个.md", newPath = "目录/x.md" }, "notfound");
        Expect(b, "目标父目录不存在 → notfound", "file.move", new { path = "引用.md", newPath = "不存在目录/x.md" }, "notfound");
        Pass("源文件还在", Call(b, "file.read", new { path = "引用.md" }).Ok);
        Expect(b, "原地移动 → invalid", "file.move", new { path = "引用.md", newPath = "引用.md" }, "invalid");
        Expect(b, "越权移动 → forbidden", "file.move", new { path = "引用.md", newPath = "../../跑出去.md" }, "forbidden");
        var byMove = Call(b, "file.move", new { path = "引用.md", newPath = "引用2.md" }); Pass("move 同目录改名", byMove.Ok && Got(byMove, "path") == "引用2.md", byMove.Summary());
        Pass("同目录改名保留裸名", Text(b, "引用2.md").Contains("[[目录/改名]]"), Text(b, "引用2.md"));
        Call(b, "file.create", new { path = "甲.md", content = "# 甲" }); Call(b, "file.create", new { path = "乙.md", content = "看 [[甲]] 和 [[甲#小节]]" });
        var rn = Call(b, "file.rename", new { path = "甲.md", newName = "丙" }); Pass("改名成功", rn.Ok && Got(rn, "path") == "丙.md", rn.Summary());
        Pass("linksUpdated = 2", rn.Ok && Got(rn, "linksUpdated") == "2", rn.Summary());
        var rnText = Text(b, "乙.md"); Pass("[[甲]] → [[丙]]", rnText.Contains("[[丙]]"), rnText); Pass("锚点保留 → [[丙#小节]]", rnText.Contains("[[丙#小节]]"), rnText);
        Expect(b, "文件名带斜杠 → invalid", "file.rename", new { path = "乙.md", newName = "带/斜杠" }, "invalid");
        // 只靠 move 改名失败时不许留下断链：文件仍在原位
        Pass("失败的移动没动库", File.Exists(V("乙.md")) && File.ReadAllText(V("乙.md")).Contains("[[丙]]")); }
    private static void Encodings(Bridge b)
    {
        Section("编码探测 / 回写安全 / 换行"); var bomFile = V("utf8bom.md");
        File.WriteAllBytes(bomFile, TextEncoding.BomUtf8.Concat(Encoding.UTF8.GetBytes("# BOM 标题\n中文正文")).ToArray());
        var bomText = Text(b, "utf8bom.md"); Pass("UTF-8 BOM 读取去 BOM", bomText.StartsWith("# BOM") && !bomText.Contains('\uFEFF'), bomText);
        Call(b, "file.write", new { path = "utf8bom.md", content = "# BOM 改过\n新正文", baseMtime = 0 });
        var bomBytes = File.ReadAllBytes(bomFile); Pass("UTF-8 BOM 写回仍带 BOM", bomBytes.Length > 3 && bomBytes[0] == 0xEF && bomBytes[1] == 0xBB && bomBytes[2] == 0xBF);
        var u16File = V("utf16.md"); File.WriteAllBytes(u16File, TextEncoding.BomUtf16Le.Concat(Encoding.Unicode.GetBytes("# 十六位\n第二行")).ToArray());
        Pass("UTF-16LE 带 BOM 读取", Text(b, "utf16.md").Contains("十六位"));
        Call(b, "file.write", new { path = "utf16.md", content = "# 十六位 改", baseMtime = 0 });
        var u16Bytes = File.ReadAllBytes(u16File); Pass("UTF-16LE 写回仍带 BOM", u16Bytes.Length > 2 && u16Bytes[0] == 0xFF && u16Bytes[1] == 0xFE);
        // S2-10：无 BOM 的 UTF-16 以前被当合法 UTF-8 读成 \0 乱码，回写固化
        var raw16 = V("utf16nobom.md"); File.WriteAllBytes(raw16, Encoding.Unicode.GetBytes("# 无 BOM 十六位\n第二行"));
        var raw16Text = Text(b, "utf16nobom.md"); Pass("无 BOM UTF-16LE 探测正确", raw16Text.Contains("无 BOM 十六位") && !raw16Text.Contains('\0'), raw16Text);
        Call(b, "file.write", new { path = "utf16nobom.md", content = raw16Text + "追加\n", baseMtime = 0 });
        var raw16After = File.ReadAllBytes(raw16); Pass("无 BOM UTF-16 回写改存 UTF-8", raw16After[0] == (byte)'#' && Encoding.UTF8.GetString(raw16After).Contains("追加"));
        var gbFile = V("gbk.md"); File.WriteAllBytes(gbFile, TextEncoding.Gbk.GetBytes("# 国标\n中文正文哦")); Pass("GB18030 读取", Text(b, "gbk.md").Contains("中文正文哦"));
        Call(b, "file.write", new { path = "gbk.md", content = "# 国标 改\n中文正文哦", baseMtime = 0 });
        Pass("GB18030 可表示时仍用 GB18030", TextEncoding.Decode(File.ReadAllBytes(gbFile)).Contains("中文正文哦") &&
            File.ReadAllBytes(gbFile).Length != Encoding.UTF8.GetBytes("# 国标 改\n中文正文哦").Length);
        // S1-5：GB18030 理论上覆盖全部 Unicode（emoji 走 4 字节，实测往返无损）；
        // 真装不下时（如孤立代理）必须整文件转 UTF-8，绝不静默替成 "?"
        Call(b, "file.write", new { path = "gbk.md", content = "# 国标 emoji\n😀 还有中文", force = true });
        var emojiAfter = TextEncoding.Decode(File.ReadAllBytes(gbFile)); Pass("GB18030 含 emoji 往返不丢字", emojiAfter.Contains("😀") && emojiAfter.Contains("中文"), emojiAfter);
        Pass("GB18030 落盘没有出现 ?? 替换", !emojiAfter.Contains("??"), emojiAfter);
        // 孤立代理：GB18030 严格编码失败 → 转 UTF-8；不许崩，写入必须落地
        var loneRes = Call(b, "file.write", new { path = "gbk.md", content = "半个 emoji \uD83D 后面还有", force = true }); Pass("孤立代理不崩且落盘", loneRes.Ok && File.Exists(gbFile), loneRes.Summary());
        var loneText = TextEncoding.Decode(File.ReadAllBytes(gbFile));
        Pass("孤立代理换 U+FFFD 且不丢后续文字", loneText.Contains("半个 emoji") && loneText.Contains('\uFFFD') && !loneText.Contains('?'), loneRes.Summary());
        // CRLF 原样保留
        var crlfFile = V("crlf.md"); File.WriteAllBytes(crlfFile, Encoding.UTF8.GetBytes("# CRLF\r\n第一行\r\n第二行\r\n"));
        var crlf = Text(b, "crlf.md"); Pass("CRLF 读取保留", crlf.Contains("\r\n第一行\r\n"), crlf.Replace("\r", "\\r").Replace("\n", "\\n"));
        Call(b, "file.write", new { path = "crlf.md", content = crlf + "追加\r\n", baseMtime = 0 });
        Pass("CRLF 写回保留", File.ReadAllText(crlfFile).Contains("\r\n追加\r\n"));
        var lf = Call(b, "file.create", new { path = "lf.md", content = "# LF\n只有换行\n" });
        var lfBytes = File.ReadAllBytes(V("lf.md"));
        Pass("新建文件 UTF-8 无 BOM", lf.Ok && lfBytes[0] != 0xEF && Encoding.UTF8.GetString(lfBytes).Contains("# LF\n")); }
    private static void Names(Bridge b)
    {
        Section("Unicode 文件名 / 惰性树 / tmp 孤儿"); var emoji = "表情 😀 空格 #井号.md";
        var created = Call(b, "file.create", new { path = emoji, content = "# 表情\n😀 #测试" });
        Pass("emoji+空格+# 建文件", created.Ok && (Got(created, "path") ?? "").EndsWith(emoji), created.Summary()); Pass("emoji 文件真实存在", File.Exists(V(emoji)));
        Pass("emoji 文件读回", Text(b, emoji).Contains("😀"));
        Call(b, "file.createFolder", new { path = "带 空格 目录" });
        Pass("嵌套目录里的 Unicode 文件名", Call(b, "file.create", new { path = "带 空格 目录/子 笔记 😀.md", content = "# 子" }).Ok);
        var tree = Call(b, "vault.tree", new { }); Pass("树里能看到 emoji 文件", ArrayHas(tree, "name", emoji), tree.Summary());
        Pass("目录项标记 isDir", tree.Ok && tree.Raw.Contains("\"isDir\":true"), tree.Raw);
        Pass("星标目录惰性单层", ArrayHas(Call(b, "vault.tree", new { dir = "带 空格 目录" }), "name", "子 笔记 😀.md")); Pass("根树不递归", !ArrayHas(tree, "name", "子 笔记 😀.md"));
        var orphans = Directory.GetFiles(_vault, "*.tmp-*", SearchOption.AllDirectories); Pass("写盘后没有 tmp 残留", orphans.Length == 0, string.Join(",", orphans.Select(Path.GetFileName)));
        File.WriteAllText(V(".脏.md.tmp-deadbeef"), "半截");
        Call(b, "index.rebuild", new { });
        Pass("孤儿 tmp 不入树", !JsonSerializer.Serialize(Call(b, "vault.tree", new { }).Data).Contains("tmp-"));
        var stats = Call(b, "index.stats", new { }); Pass("孤儿 tmp 不入索引", stats.Ok && int.Parse(Got(stats, "files") ?? "99") < 40, stats.Summary());
        File.Delete(V(".脏.md.tmp-deadbeef")); }
    private static void Escapes(Bridge b)
    {
        Section("路径越权变体（读）"); var cases = new (string q, string expect)[]
        {
            ("../../窗外.md", "forbidden"), (@"..\..\窗外.md", "forbidden"),
            ("../../../Windows/win.ini", "forbidden"), ("C:/Windows/win.ini", "forbidden"),
            (@"C:\Windows\win.ini", "forbidden"), (@"\\?\C:\Windows\win.ini", "forbidden"),
            (".obsidian/窗外.md", "notfound"), (@"\\server\share\窗外.md", "notfound"),
            ("%2e%2e/%2e%2e/Windows/win.ini", "notfound"), ("CON", "notfound"),
        };
        foreach (var (q, expect) in cases) {
            var r = Call(b, "file.read", new { path = q });
            Pass("越权读被拦：" + q, !r.Ok && r.Err == expect, r.Summary()); }
        var con = Call(b, "file.createFolder", new { path = "CON" }); Pass("保留设备名不逃出库", !con.Ok || Directory.Exists(V("CON")), con.Summary());
        Pass("非法字符不成功", !Call(b, "file.createFolder", new { path = "星*号" }).Ok);
        var outside = Path.GetDirectoryName(_vault)!;
        Pass("全程没有文件落到库外", !File.Exists(Path.Combine(outside, "窗外.md")) && !File.Exists(Path.Combine(Path.GetDirectoryName(outside)!, "窗外.md")));
        Section("vault 根是 junction / 内部有 junction（S2-2 / S2-3）"); var real = Path.Combine(Path.GetDirectoryName(_vault)!, "realdir");
        var link = Path.Combine(Path.GetDirectoryName(_vault)!, "linkdir");
        Directory.CreateDirectory(real);
        File.WriteAllText(Path.Combine(real, "库里.md"), "# 库里\n[[其它]]");
        if (!TryJunction(link, real)) { Pass("junction 用例（本机无权限创建，跳过）", true); return; }
        // 根是 junction：ToRel / Resolve 必须用同一基准，树里不能出现 ..\
        var setRoot = Call(b, "app.config", new { key = "vaultRoot", value = link }); Pass("vaultRoot 指 junction 可切换", setRoot.Ok, setRoot.Summary());
        var junctionTree = Call(b, "vault.tree", new { }); Pass("junction 根下路径不含 ..", junctionTree.Raw.Contains("库里.md") && !junctionTree.Raw.Contains("..\\"), junctionTree.Raw);
        Pass("junction 根下 file.read 可用", Text(b, "库里.md").Contains("库里"));
        Call(b, "app.config", new { key = "vaultRoot", value = _vault });
        // 库内 junction 指向库外：索引/树都不许跟进去
        if (TryJunction(V("逃逸"), Path.GetDirectoryName(_vault)!)) {
            Call(b, "index.rebuild", new { });
            var s = Call(b, "index.stats", new { }); Pass("库内 junction 不被索引", s.Ok && int.Parse(Got(s, "files") ?? "999") < 40, s.Summary());
            Pass("库内 junction 不出现在树里", !JsonSerializer.Serialize(Call(b, "vault.tree", new { }).Data).Contains("逃逸")); }
        else Pass("库内 junction 用例（无权限，跳过）", true); }
    private static void Roots(Bridge b, string cfgDir)
    {
        Section("vaultRoot 安全校验 / 消息来源（S1-1 / S2-5）"); Pass("拒绝盘符根", VaultIndex.UnsafeRootReason(@"C:\") is not null);
        Pass("拒绝系统目录", VaultIndex.UnsafeRootReason(@"C:\Windows\System32") is not null);
        Pass("拒绝用户目录", VaultIndex.UnsafeRootReason(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).TrimEnd('\\', '/')) is not null);
        Pass("拒绝过浅路径", VaultIndex.UnsafeRootReason(@"C:\mdreader-vault") is not null);
        Pass("接受临时库路径", VaultIndex.UnsafeRootReason(Path.GetTempPath().TrimEnd('\\', '/') + @"\mdreader-ok\vault") is null);
        Expect(b, "切到 System32 → forbidden", "app.config", new { key = "vaultRoot", value = @"C:\Windows\System32" }, "forbidden");
        Expect(b, "切到不存在的目录 → notfound", "app.config", new { key = "vaultRoot", value = Path.Combine(cfgDir, "没有这个") }, "notfound");
        Pass("消息来源：应用页面放行", Bridge.IsTrustedSource("https://mdreader.local/index.html?open=x"));
        Pass("消息来源：vault.local 拒绝", !Bridge.IsTrustedSource("https://vault.local/a.html")); Pass("消息来源：外部站点拒绝", !Bridge.IsTrustedSource("https://evil.example/x"));
        Pass("消息来源：http 明文拒绝", !Bridge.IsTrustedSource("http://mdreader.local/index.html"));
        Pass("消息来源：空/null 拒绝", !Bridge.IsTrustedSource(null) && !Bridge.IsTrustedSource("")); }
    private static void Settings(Bridge b, string cfgDir)
    {
        Section("app.config 设置项"); var big = Call(b, "app.config", new { key = "ui.fontSize", value = 30 });
        Pass("ui.fontSize=30 → 20 并标记 clamped", big.Ok && Got(big, "value") == "20" && Has(big, "clamped"), big.Summary());
        Expect(b, "ui.fontSize=12 → 14", "app.config", new { key = "ui.fontSize", value = 12 }, null, "value", "14");
        var normal = Call(b, "app.config", new { key = "ui.fontSize", value = 16 });
        Pass("ui.fontSize=16 → 16 无 clamped", normal.Ok && Got(normal, "value") == "16" && !Has(normal, "clamped"), normal.Summary());
        Expect(b, "类型错误 → invalid", "app.config", new { key = "ui.fontSize", value = "大" }, "invalid");
        Expect(b, "ui.lineWidth=1001 → 1000", "app.config", new { key = "ui.lineWidth", value = 1001 }, null, "value", "1000");
        var lwLow = Call(b, "app.config", new { key = "ui.lineWidth", value = 200 });
        Pass("ui.lineWidth=200 → 600 并 clamped", lwLow.Ok && Got(lwLow, "value") == "600" && Has(lwLow, "clamped"), lwLow.Summary());
        Expect(b, "ui.split=0.62 → 0.62", "app.config", new { key = "ui.split", value = 0.62 }, null, "value", "0.62");
        Expect(b, "ui.split=1.4 → 0.8", "app.config", new { key = "ui.split", value = 1.4 }, null, "value", "0.8");
        Expect(b, "ui.theme=neon → invalid", "app.config", new { key = "ui.theme", value = "neon" }, "invalid");
        Expect(b, "ui.theme 大小写/空格归一 → light", "app.config", new { key = "ui.theme", value = " Light " }, null, "value", "light");
        Expect(b, "ui.theme 落到 theme（别名同源）", "app.config", new { key = "theme" }, null, "value", "light");
        Expect(b, "ui.sidebarW=999 → 480", "app.config", new { key = "ui.sidebarW", value = 999 }, null, "value", "480");
        Expect(b, "sidebarWidth 读到同一值", "app.config", new { key = "sidebarWidth" }, null, "value", "480");
        var all = Call(b, "app.config", new { }); Pass("全量读取含 ui.fontSize", all.Ok && JsonSerializer.Serialize(all.Data).Contains("ui.fontSize"), all.Summary());
        var json = File.Exists(Path.Combine(cfgDir, "config.json")) ? File.ReadAllText(Path.Combine(cfgDir, "config.json")) : "";
        Pass("落盘到 config.json", json.Contains("ui.fontSize") && json.Contains("\"theme\""), json.Length.ToString()); }
    private static void WindowState(Bridge b, string cfgDir)
    {
        Section("window.json 往返"); var path = WindowStateStore.FilePath;
        Pass("路径在配置目录内", path.StartsWith(cfgDir, StringComparison.OrdinalIgnoreCase), path);
        Pass("保存成功", WindowStateStore.Save(new WindowSnapshot { X = 120, Y = 80, W = 1400, H = 900, Maximized = true })); Pass("文件存在", File.Exists(path), path);
        var loaded = WindowStateStore.Load();
        Pass("读回一致", loaded is not null && loaded.X == 120 && loaded.Y == 80 && loaded.W == 1400 && loaded.H == 900 && loaded.Maximized, loaded?.ToString() ?? "<null>");
        File.WriteAllText(path, "{ 这不是 json");
        Pass("坏文件不抛、返回 null", WindowStateStore.Load() is null);
        File.WriteAllText(path, "{\"x\":0,\"y\":0,\"w\":0,\"h\":0}");
        Pass("零尺寸当无效", WindowStateStore.Load() is null);
        var hs = Call(b, "app.flushed", new { }); long waited = b.WaitFlush(() => { });
        Pass("关闭握手：closing → flushed ≤800ms 且只取消一次",
            Got(hs, "flushed") == "true" && b.Flushed && waited <= 800 && b.BeginClose() && !b.BeginClose()); }

    // ---------- 小工具 ----------
    private sealed record CallResult(bool Ok, string? Err, JsonElement Data, string Raw)
    { public string Summary() => Ok ? Raw : "error=" + Err + " " + Raw; }
    private static readonly JsonSerializerOptions EchoOpts = new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    private static string V(string name) => Path.Combine(_vault, name);
    private static CallResult Call(Bridge b, string cmd, object args) {
        try {
            var data = b.Invoke(cmd, JsonSerializer.Serialize(args, EchoOpts));
            var el = data is null ? default : JsonSerializer.SerializeToElement(data, EchoOpts);
            return new CallResult(true, null, el, data is null ? "null" : JsonSerializer.Serialize(data, EchoOpts)); }
        catch (ApiError ex) { return new CallResult(false, ex.Code, default, "payload=" + JsonSerializer.Serialize(ex.Payload, EchoOpts)); }
        catch (Exception ex) { return new CallResult(false, "exception", default, ex.GetType().Name + ": " + ex.Message); } }
    /// <summary>一次调用 + 期望：err 为 null 表示应当成功；field/want 非空时再核对返回字段。</summary>
    private static CallResult Expect(Bridge b, string label, string cmd, object args, string? err, string? field = null, string? want = null) {
        var r = Call(b, cmd, args);
        bool ok = err is null ? r.Ok : !r.Ok && r.Err == err;
        if (ok && field is not null) ok = Got(r, field) == want;
        Pass(label, ok, r.Summary() + (err is null ? "" : "  期望 error=" + err));
        return r; }
    /// <summary>把返回对象里的某个键拍成字符串（数字/布尔/字符串都行）。</summary>
    private static string? Got(CallResult r, string name) {
        if (!r.Ok || r.Data.ValueKind != JsonValueKind.Object || !r.Data.TryGetProperty(name, out var v)) return null;
        return v.ValueKind switch {
            JsonValueKind.String => v.GetString(), JsonValueKind.True => "true", JsonValueKind.False => "false",
            JsonValueKind.Null or JsonValueKind.Undefined => null, _ => v.GetRawText(),
        }; }
    private static string Text(Bridge b, string path) => Got(Call(b, "file.read", new { path }), "content") ?? "";
    private static bool Has(CallResult r, string name) => r.Ok && r.Data.ValueKind == JsonValueKind.Object && r.Data.TryGetProperty(name, out _);
    /// <summary>数组结果里有没有某字段等于某值的元素（vault.tree 用）。</summary>
    private static bool ArrayHas(CallResult r, string field, string value) =>
        r.Ok && r.Data.ValueKind == JsonValueKind.Array && r.Data.EnumerateArray().Any(e => e.ValueKind == JsonValueKind.Object &&
            e.TryGetProperty(field, out var v) && v.ValueKind == JsonValueKind.String && v.GetString() == value);
    /// <summary>建目录 junction（不需要管理员权限）；建不了返回 false。</summary>
    private static bool TryJunction(string link, string target) {
        try {
            var psi = new ProcessStartInfo("cmd.exe", $"/c mklink /J \"{link}\" \"{target}\"") { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true };
            using var p = Process.Start(psi);
            p?.WaitForExit(5000);
            return Directory.Exists(link); }
        catch { return false; } }
    private static void Section(string name) { Console.WriteLine(); Console.WriteLine("== " + name); }
    private static void Pass(string name, bool ok, string? detail = null) {
        if (ok) { _pass++; Console.WriteLine("  PASS  " + name); }
        else { _fail++; Console.WriteLine("  FAIL  " + name + (detail is null ? "" : "   [" + detail + "]")); } }
    private static void Fail(string name, string detail) => Pass(name, false, detail);
    /// <summary>把一次真实调用的返回原样打出来，验收时当证据看。</summary>
    private static void Echo(string label, CallResult r) => Console.WriteLine("        " + label + " -> " + (r.Ok ? r.Raw : "ok:false error:" + r.Err)); }
