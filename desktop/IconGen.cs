using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
namespace mdreader;

/// <summary>
/// 生成 dist\mdreader.ico（DefaultIcon 用）：多尺寸 PNG 载荷，避免 System.Drawing 存 .ico 的 alpha 失真。
/// 图形：圆角方块 + 白色 M，32px 下能认出来就够，不做美术。
/// </summary>
internal static class IconGen {
    private static readonly int[] Sizes = { 16, 32, 48 };
    public static int Write(string path) {
        var full = Path.GetFullPath(path);
        var dir = Path.GetDirectoryName(full);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        var pngs = Sizes.Select(Render).ToArray();
        using var fs = File.Create(full);
        using var w = new BinaryWriter(fs);
        w.Write((ushort)0);              // reserved
        w.Write((ushort)1);              // 1 = icon
        w.Write((ushort)Sizes.Length);
        int offset = 6 + 16 * Sizes.Length;
        for (int i = 0; i < Sizes.Length; i++) {
            int s = Sizes[i];
            w.Write((byte)s); w.Write((byte)s);          // width / height
            w.Write((byte)0); w.Write((byte)0);          // palette / reserved
            w.Write((ushort)1); w.Write((ushort)32);     // planes / bpp
            w.Write(pngs[i].Length); w.Write(offset);    // length / offset
            offset += pngs[i].Length; }
        foreach (var p in pngs) w.Write(p);
        fs.Flush();
        return (int)fs.Length; }
    private static byte[] Render(int size) {
        using var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            g.Clear(Color.Transparent);
            using var path = RoundRect(new RectangleF(0, 0, size, size), size * 0.22f);
            using var brush = new LinearGradientBrush(new RectangleF(0, 0, size, size),
                Color.FromArgb(255, 0x3B, 0x6E, 0xE8), Color.FromArgb(255, 0x1B, 0x3A, 0x7F), 90f);
            g.FillPath(brush, path);
            using var font = new Font("Segoe UI", size * 0.52f, FontStyle.Bold, GraphicsUnit.Pixel);
            using var fmt = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
            g.DrawString("M", font, Brushes.White, new RectangleF(0, size * 0.02f, size, size), fmt); }
        using var ms = new MemoryStream();
        bmp.Save(ms, ImageFormat.Png);
        return ms.ToArray(); }
    private static GraphicsPath RoundRect(RectangleF r, float radius) {
        var p = new GraphicsPath();
        float d = radius * 2;
        p.AddArc(r.X, r.Y, d, d, 180, 90);
        p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure();
        return p; } }
