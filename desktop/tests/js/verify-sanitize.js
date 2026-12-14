/* 验收 G：HTML 消毒（必须拦的攻击 + 不许误伤的排版标签）
 * 在真 Chromium 里跑：真的渲染，真的看 DOM，真的看 alert 有没有触发。
 * 做法：把 window.alert / 网络请求都打桩——如果能触发就算没挡住。 */
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const ASSETS = 'D:/mdreader/assets';
const PROBE = path.join(ASSETS, '__probe_san.html');
fs.writeFileSync(PROBE, `<!doctype html><meta charset=utf-8>
<body><div id="h"></div><script src="preview.js"></script></body>`);

let fail = 0;
const chk = (c, n, extra) => { console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : '')); if (!c) fail++; };

const CASES = [
  // ---- 必须拦住 ----
  { md: '<script>window.__pwned = 1; alert(1)</script>', desc: '<script>', check: r => !r.pwned && !r.hasScript && !/<\/?script/i.test(r.html) },
  { md: '<img src=x onerror="window.__pwned=2">', desc: '<img onerror>', check: r => !r.pwned && !/onerror/i.test(r.html) && r.hasImg },
  { md: '<a href="javascript:window.__pwned=3">点我</a>', desc: 'href=javascript:', check: r => !/javascript:/i.test(r.html) && r.hasLink },
  { md: '<iframe src="javascript:window.__pwned=4"></iframe>', desc: '<iframe>', check: r => !r.hasIframe && !/iframe/i.test(r.html) },
  { md: '<style>body{background:red}</style>正文', desc: '<style> 标签', check: r => !r.hasStyleTag && /正文/.test(r.text) },
  { md: '<object data="x"></object><embed src="x"><link rel=stylesheet href=x><meta http-equiv=refresh content=0>', desc: 'object/embed/link/meta', check: r => /^正文?$/.test(r.text.trim()) || (!r.dangerousTags) },
  { md: '<img src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">', desc: 'src=data:text/html', check: r => !/data:text\/html/i.test(r.html) },
  { md: '<a href="java\tscript:window.__pwned=5">x</a>', desc: 'javascript: 里插 tab', check: r => !/javascript:/i.test(r.html.replace(/\s/g, '')) },
  { md: '<a href="jav&#x61;script:window.__pwned=6">x</a>', desc: 'HTML 实体编码的 javascript:', check: r => !/javascript:/i.test(r.html) },
  { md: '<div onclick="window.__pwned=7" onmouseover="window.__pwned=8">悬停</div>', desc: 'on* 属性', check: r => !/onclick|onmouseover/i.test(r.html) && /悬停/.test(r.text) },
  { md: '<svg><script>window.__pwned=9</script><a xlink:href="javascript:window.__pwned=10">s</a></svg>', desc: '<svg> 里的 script / xlink:href', check: r => !r.pwned && !/<script/i.test(r.html) && !/javascript:/i.test(r.html) },
  { md: '<details open ontoggle="window.__pwned=11"><summary>t</summary>b</details>', desc: 'details 保留但 ontoggle 被剥', check: r => r.hasDetails && !/ontoggle/i.test(r.html) },
  { md: '<img src="ok.png" srcset="javascript:alert(1) 1x, b.png 2x">', desc: 'srcset 里的 javascript:', check: r => !/javascript:/i.test(r.html) },
  { md: '<a href="https://example.com">外链</a><img src="images/a.png">', desc: '正常 https / 相对图片不受影响', check: r => /https:\/\/example\.com/.test(r.html) && /images\/a\.png/.test(r.html) },

  // ---- 必须保留（误伤就失败）----
  { md: '<details><summary>折叠标题</summary>里面的内容</details>', desc: '<details><summary>（必须保留）', check: r => r.hasDetails && r.hasSummary && /折叠标题/.test(r.text) && /里面的内容/.test(r.text) },
  { md: '按 <kbd>Ctrl</kbd> + <kbd>S</kbd> 保存，<mark>高亮</mark>，x<sup>2</sup>，H<sub>2</sub>O', desc: 'kbd/mark/sup/sub（必须保留）', check: r => r.hasKbd && r.hasMark && r.hasSup && r.hasSub },
  { md: '<figure><img src="a.png"><figcaption>图注</figcaption></figure>', desc: '<figure>（必须保留）', check: r => r.hasFigure && r.hasFigcaption },
  { md: '<div style="color:red">带 style 属性的 div</div>', desc: 'style 属性（必须保留）', check: r => /color:red|color: red/i.test(r.html) },
  { md: '| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] 任务', desc: '表格 + 任务列表（渲染产物不被误杀）', check: r => r.hasTable && r.hasCheckbox }
];

(async () => {
  const b = await puppeteer.launch({
    executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    headless: 'new', args: ['--allow-file-access-from-files']
  });
  const p = await b.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto('file:///' + PROBE.replace(/\\/g, '/'), { waitUntil: 'load' });
  await p.evaluate(() => {
    window.__alerts = [];
    window.alert = (m) => { window.__alerts.push(String(m)); window.__pwned = String(m); };
  });

  console.log('=== G. HTML 消毒：4 条必测 + 扩充用例 ===\n');
  const results = [];
  for (const c of CASES) {
    const r = await p.evaluate(async (md) => {
      window.__pwned = 0;
      const host = document.getElementById('h');
      host.innerHTML = '';
      window.Preview.mount(host, { theme: 'dark' });
      await window.Preview.render(md);
      await new Promise(r2 => setTimeout(r2, 60));   // 给 onerror / 延迟脚本机会执行
      const root = host.querySelector('.md-body') || host;
      return {
        pwned: window.__pwned,
        html: root.innerHTML,
        text: root.textContent,
        hasScript: !!root.querySelector('script'),
        hasStyleTag: !!root.querySelector('style'),
        hasIframe: !!root.querySelector('iframe'),
        hasDetails: !!root.querySelector('details'),
        hasSummary: !!root.querySelector('summary'),
        hasKbd: !!root.querySelector('kbd'),
        hasMark: !!root.querySelector('mark'),
        hasSup: !!root.querySelector('sup'),
        hasSub: !!root.querySelector('sub'),
        hasFigure: !!root.querySelector('figure'),
        hasFigcaption: !!root.querySelector('figcaption'),
        hasImg: !!root.querySelector('img'),
        hasLink: !!root.querySelector('a'),
        hasTable: !!root.querySelector('table'),
        hasCheckbox: !!root.querySelector('input[type=checkbox]'),
        dangerousTags: /<(object|embed|link|meta)\b/i.test(root.innerHTML)
      };
    }, c.md);
    chk(c.check(r), c.desc, '输出: ' + JSON.stringify(r.html.replace(/\s+/g, ' ').slice(0, 110)));
    results.push({ desc: c.desc, input: c.md, output: r.html.replace(/\s+/g, ' ').trim(), pass: c.check(r) });
  }

  fs.writeFileSync(path.join(__dirname, 'sanitize-report.json'), JSON.stringify(results, null, 1), 'utf8');

  const alerts = await p.evaluate(() => window.__alerts);
  chk(alerts.length === 0, '全程零次 alert 触发', JSON.stringify(alerts));
  chk(errs.length === 0, '无页面错误', JSON.stringify(errs.slice(0, 2)));

  await b.close();
  fs.unlinkSync(PROBE);
  console.log(fail ? `\n${fail} FAILED` : '\nG ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e); try { fs.unlinkSync(PROBE); } catch (_) { } process.exit(2); });
