# mdreader

Markdown reader with two targets:

- [`app/`](app) — Android (Kotlin)
- [`desktop/`](desktop) — Windows desktop (.NET 8 + WebView2)

## Desktop

Double-click any `.md` to read it. Built with C# WinForms + WebView2, single-file publish, no Node or Obsidian required.

```powershell
cd desktop
.\build.ps1
.\dist\mdreader.exe "note.md"
```

See [desktop/README.md](desktop/README.md) for features, requirements and tests.
