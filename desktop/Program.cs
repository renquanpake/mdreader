using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.Json;
using System.Threading;
using mdreader.Vault;
namespace mdreader;

internal static class Program {
    /// <summary>进程启动时刻，[perf] 日志都相对它算。</summary>
    internal static readonly Stopwatch Clock = Stopwatch.StartNew();
    /// <summary>互斥与管道都按用户隔离：快速切用户 / RDP 多会话时不能互相误判。</summary>
    private static readonly string UserKey = CurrentUserSid();
    private static readonly string MutexName = @"Local\mdreader-single-instance-8f3a-" + UserKey;
    private static readonly string PipeName = "mdreader-" + UserKey;
    private static Mutex? _mutex;
    private static SingleInstancePipe? _pipe;
    [STAThread]
    private static void Main(string[] args) {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        // 生成文件关联图标：--make-icon <ico>，由 build.ps1 调，不弹窗不占锁
        if (ParsePathArg(args, "--make-icon") is { } iconPath) {
            try { Console.WriteLine($"icon written: {iconPath} ({IconGen.Write(iconPath)} bytes)"); }
            catch (Exception ex) { Console.Error.WriteLine("make-icon failed: " + ex.Message); Environment.ExitCode = 1; }
            return; }
        // 宿主层自测：--selftest（临时 vault，不碰真 vault，不用 WebView2）
        if (args.Any(a => string.Equals(a, "--selftest", StringComparison.OrdinalIgnoreCase))) { Environment.ExitCode = SelfTest.Run(); return; }

        // --rpc：不开窗，从 stdin 逐行读 {cmd,...}，每行回一行 {ok,data,error}（黑盒单测入口）
        var rpcAt = Array.FindIndex(args, a => string.Equals(a, "--rpc", StringComparison.OrdinalIgnoreCase));
        if (rpcAt >= 0) { Environment.ExitCode = RunRpc(args, rpcAt); return; }
        var diag = args.Any(a => string.Equals(a, "--diag", StringComparison.OrdinalIgnoreCase));
        var openPath = ParseOpenPath(args);
        var capturePath = ParsePathArg(args, "--capture");
        // 抓图模式是脚本用途：不占单实例锁、不起管道、不弹任何对话框
        if (capturePath is not null) { Application.Run(new MainForm(openPath, capturePath, diag)); return; }
        _mutex = new Mutex(true, MutexName, out bool isFirst);
        if (!isFirst) {
            // 已有实例：转发路径后退出；连不上才提示（说明首实例卡死）
            if (!SingleInstancePipe.TrySend(PipeName, openPath ?? ""))
                MessageBox.Show("mdreader 已在运行，但无法把文件转交给它。", "mdreader",
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
            return; }
        var form = new MainForm(openPath, null, diag);
        _pipe = new SingleInstancePipe(PipeName);
        _pipe.MessageReceived += payload => form.OnSecondInstance(payload);
        _pipe.Start();
        try { Application.Run(form); }
        finally {
            _pipe.Dispose();
            _pipe = null;
            try { _mutex.ReleaseMutex(); } catch { }
            _mutex.Dispose(); } }
    /// <summary>SID 优先（同名不同账号也不会撞），取不到退回用户名。</summary>
    private static string CurrentUserSid() {
        try {
            using var id = System.Security.Principal.WindowsIdentity.GetCurrent();
            if (id.User?.Value is { Length: > 0 } sid) return sid;
        } catch { }
        return Environment.UserName; }
    /// <summary>
    /// --rpc [vaultPath]：stdin 每行 {cmd, ...参数}，stdout 每行 {ok, data?, error?}，EOF 退出 0。
    /// vault 取 MDREADER_VAULT，其次第二个参数。
    /// </summary>
    private static int RunRpc(string[] args, int at) {
        if (string.IsNullOrWhiteSpace(Environment.GetEnvironmentVariable("MDREADER_VAULT")) &&
            at + 1 < args.Length && Directory.Exists(args[at + 1]))
            Environment.SetEnvironmentVariable("MDREADER_VAULT", Path.GetFullPath(args[at + 1]));
        var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        using var bridge = new Bridge(null, new AppConfig());
        string? line;
        while ((line = stdin.ReadLine()) is not null) {
            if (line.Trim().Length == 0) continue;
            object reply;
            try { reply = new { ok = true, data = bridge.InvokeJson(line) }; }
            catch (ApiError ex) { reply = new { ok = false, error = ex.Code, data = ex.Payload }; }
            catch (JsonException ex) { reply = new { ok = false, error = "invalid", data = new { message = ex.Message } }; }
            catch (Exception ex) { reply = new { ok = false, error = "io", data = new { message = ex.Message } }; }
            stdout.WriteLine(Bridge.ToJson(reply)); }
        return 0; }
    private static string? ParseOpenPath(string[] args) {
        for (int i = 0; i < args.Length; i++) {
            var a = args[i];
            if (string.IsNullOrWhiteSpace(a)) continue;
            if (a.StartsWith('-')) {
                if (FlagTakesValue(a) && !a.Contains('=')) i++;   // 带值参数的下一项不是要打开的文件
                continue; }
            try { var full = Path.GetFullPath(a); if (File.Exists(full)) return full; }
            catch { /* 忽略非法路径 */ } }
        return null; }
    private static bool FlagTakesValue(string arg) => arg.StartsWith("--capture", StringComparison.OrdinalIgnoreCase) || arg.StartsWith("--make-icon", StringComparison.OrdinalIgnoreCase);
    /// <summary>--name &lt;path&gt; / --name=&lt;path&gt; 取值；没有值返回 null。</summary>
    private static string? ParsePathArg(string[] args, string name) {
        for (int i = 0; i < args.Length; i++) {
            var a = args[i];
            if (!a.StartsWith(name, StringComparison.OrdinalIgnoreCase)) continue;
            string? value = null;
            int eq = a.IndexOf('=');
            if (eq > 0) value = a[(eq + 1)..];
            else if (i + 1 < args.Length && !args[i + 1].StartsWith("-")) value = args[i + 1];
            if (string.IsNullOrWhiteSpace(value)) return null;
            try { return Path.GetFullPath(value.Trim('"')); } catch { return null; } }
        return null; } }
/// <summary>
/// 单实例 IPC：首实例监听命名管道，后续实例每次连接发一行 UTF-8 路径。
/// 服务端按连接循环重建 stream（MaxAllowedServerInstances = 1），保证用完即弃。
/// </summary>
internal sealed class SingleInstancePipe : IDisposable {
    private readonly string _name;
    private readonly CancellationTokenSource _cts = new();
    /// <summary>收到转发路径（可能为空串 = 只把窗口叫到前台）。在后台线程触发。</summary>
    public event Action<string>? MessageReceived;
    public SingleInstancePipe(string name) => _name = name;
    public void Start() => _ = Task.Run(ServeLoopAsync);
    private async Task ServeLoopAsync() {
        while (!_cts.IsCancellationRequested) {
            try {
                using var server = new NamedPipeServerStream(
                    _name, PipeDirection.In, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous,
                    inBufferSize: 4096, outBufferSize: 4096);
                await server.WaitForConnectionAsync(_cts.Token);
                using var reader = new StreamReader(server, new UTF8Encoding(false));
                MessageReceived?.Invoke(await reader.ReadLineAsync() ?? "");
} catch (OperationCanceledException) { return; }
            catch { await Task.Delay(200); } } }
    /// <summary>客户端侧：尝试把 payload 交给首实例。失败返回 false（首实例不在或卡死）。</summary>
    public static bool TrySend(string name, string payload, int attempts = 3, int perAttemptMs = 700) {
        for (int i = 0; i < attempts; i++) {
            try {
                using var client = new NamedPipeClientStream(".", name, PipeDirection.Out);
                client.Connect(perAttemptMs);
                using var writer = new StreamWriter(client, new UTF8Encoding(false));
                writer.WriteLine(payload);
                writer.Flush();
                return true;
} catch { Thread.Sleep(150); } }
        return false; }
    public void Dispose() {
        try { _cts.Cancel(); } catch { }
        _cts.Dispose(); } }
