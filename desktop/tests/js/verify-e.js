/* 验收 E：vendor 清单 + 完全离线运行（拦截一切非 file:// 请求，仍要渲染成功） */
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const ASSETS = 'D:/mdreader/assets';
const VENDOR = path.join(ASSETS, 'vendor');
let fail = 0;
const chk = (c, n, extra) => { console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : '')); if (!c) fail++; };

/* ---------- 清单 ---------- */
console.log('=== E1. vendor 清单 ===');
const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else files.push({ rel: path.relative(VENDOR, p).replace(/\\/g, '/'), size: fs.statSync(p).size });
  }
})(VENDOR);
const mine = files.filter(f => !f.rel.startsWith('codemirror/'));
const other = files.filter(f => f.rel.startsWith('codemirror/'));
for (const f of mine) console.log(`  ${(f.size / 1024).toFixed(1).padStart(8)} KB  ${f.rel}`);
console.log(`  --- 合计（不含 codemirror/，那是 D 的）: ${(mine.reduce((a, b) => a + b.size, 0) / 1048576).toFixed(2)} MB / ${mine.length} 个文件`);
if (other.length) console.log(`  --- codemirror/（D 的，未动）: ${(other.reduce((a, b) => a + b.size, 0) / 1048576).toFixed(2)} MB`);

/* ---------- CSS 无外链 ---------- */
console.log('\n=== E2. CSS 里没有外链（字体必须本地） ===');
for (const f of mine.filter(f => f.rel.endsWith('.css'))) {
  const css = fs.readFileSync(path.join(VENDOR, f.rel), 'utf8');
  const urls = [...css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map(m => m[1]);
  const ext = urls.filter(u => /^(https?:)?\/\//.test(u) || /^data:/.test(u) === false && /^https?:/.test(u));
  const imports = [...css.matchAll(/@import[^;]+/g)].map(m => m[0]);
  chk(ext.length === 0, `${f.rel} 无 http(s) 引用`, ext.slice(0, 3).join(','));
  chk(imports.length === 0, `${f.rel} 无 @import`, imports.slice(0, 2).join(','));
  // katex 的 url() 必须都能找到实体文件
  const missing = urls.filter(u => !/^data:/.test(u))
    .map(u => path.resolve(path.dirname(path.join(VENDOR, f.rel)), u))
    .filter(p2 => !fs.existsSync(p2));
  if (urls.length) chk(missing.length === 0, `${f.rel} 的 ${urls.length} 个 url() 全部有本地文件`, missing.slice(0, 2).join(','));
}

/* ---------- 离线渲染 ---------- */
console.log('\n=== E3. 全离线渲染（拦截一切网络请求） ===');
const PROBE = path.join(ASSETS, '__probe_offline.html');
fs.writeFileSync(PROBE, `<!doctype html><meta charset=utf-8>
<body style="background:#1b2029;color:#d7dae0"><div id="h"></div>
<script src="preview.js"></script></body>`);

(async () => {
  const b = await puppeteer.launch({
    executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    headless: 'new', args: ['--allow-file-access-from-files']
  });
  const p = await b.newPage();
  const blocked = [];
  const loaded = [];
  await p.setRequestInterception(true);
  p.on('request', req => {
    const u = req.url();
    if (/^(file|data|blob|about):/.test(u)) { loaded.push(u.split('/').pop()); req.continue(); }
    else { blocked.push(u); req.abort(); }
  });
  const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && !/net::ERR/.test(m.text())) errs.push('console: ' + m.text()); });

  await p.goto('file:///' + PROBE.replace(/\\/g, '/'), { waitUntil: 'load' });
  await p.evaluate(async () => {
    window.Preview.mount(document.getElementById('h'), {
      theme: 'dark',
      vaultRoot: 'C:\\vault',
      basePath: '工作日志/技术踩坑.md'
    });
    await window.Preview.render([
      '# 离线验收',
      '',
      '公式 $\\frac{a}{b} = c^2$，链接 [[记忆库|记忆]]。',
      '',
      '$$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$$',
      '',
      '- [x] 任务',
      '- [ ] 待办',
      '',
      '| 列 A | 列 B |',
      '|---|---|',
      '| 1 | 2 |',
      '',
      '```python',
      'def f(x):',
      '    return x',
      '```',
      '',
      '```mermaid',
      'sequenceDiagram',
      '  甲->>乙: 你好',
      '  乙-->>甲: 收到',
      '```'
    ].join('\n'));
    for (let i = 0; i < 200; i++) {
      if (document.querySelector('.mermaid-src svg') && document.querySelector('.katex')) break;
      await new Promise(r => setTimeout(r, 50));
    }
  });

  const r = await p.evaluate(() => ({
    katex: document.querySelectorAll('.katex').length,
    katexFont: (() => {
      // 真检查字体是否可用：量一个字符宽度变化太脆，这里查 document.fonts
      return document.fonts ? document.fonts.check('16px KaTeX_Main') : null;
    })(),
    hljs: !!document.querySelector('.hljs-keyword'),
    mermaidSvg: !!document.querySelector('.mermaid-src svg'),
    wiki: !!document.querySelector('[data-wikilink]'),
    task: !!document.querySelector('input[type=checkbox]'),
    table: !!document.querySelector('table')
  }));

  chk(blocked.length === 0, '零网络请求（全部 file:// 本地加载）', blocked.slice(0, 3).join(','));
  chk(r.katex > 0, 'KaTeX 排版');
  chk(r.katexFont === true, 'KaTeX 字体 document.fonts.check 通过', String(r.katexFont));
  chk(r.hljs, 'hljs 高亮');
  chk(r.mermaidSvg, 'mermaid 出 SVG');
  chk(r.wiki, 'wikilink');
  chk(r.task, '任务列表');
  chk(r.table, '表格');
  chk(errs.length === 0, '无页面错误', JSON.stringify(errs.slice(0, 2)));
  console.log('  实际加载的本地资源:', loaded.filter(x => x.endsWith('.js') || x.endsWith('.css')).join(', '));

  await b.close();
  fs.unlinkSync(PROBE);
  console.log(fail ? `\n${fail} FAILED` : '\nE ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e); try { fs.unlinkSync(PROBE); } catch (_) { } process.exit(2); });
