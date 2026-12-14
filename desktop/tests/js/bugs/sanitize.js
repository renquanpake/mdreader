/* bugs/sanitize.js — HTML 消毒的对抗性测试（jsdom，真跑 preview.js）
 *
 * 假设：预览的 markdown 内容**完全恶意**。每条用例渲染后统一审计：
 *   - 危险节点不存在（script/iframe/object/embed/link/meta/base/style，含 <template> 内部）
 *   - 危险属性被剥（所有 on*、srcdoc、formaction）
 *   - 危险协议不可执行（javascript: / vbscript: / data:text/html，含大小写/空白/实体混淆）
 * 另外覆盖：DOM clobbering、资源耗尽（深嵌套/1MB/海量属性）、合法排版标签不误伤。
 *
 * 运行：$env:NODE_PATH='D:\temp\mdv\node_modules'; node tests\js\bugs\sanitize.js
 * ROOT 可用环境变量覆盖（默认产品快照 D:\temp\mdreader-snapshot-pre）。
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SNAPSHOT = 'D:/temp/mdreader-snapshot-pre';
const ROOT = (process.env.ROOT || (fs.existsSync(SNAPSHOT + '/assets/preview.js') ? SNAPSHOT : 'D:/mdreader')).replace(/\\/g, '/');
const VENDOR = ROOT + '/assets/vendor';
const PREVIEW = fs.readFileSync(ROOT + '/assets/preview.js', 'utf8');
const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js'];

let fail = 0, warns = 0;
const chk = (c, n, extra) => {
  console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : ''));
  if (!c) fail++;
};
const warn = (n, extra) => {
  console.log('  WARN  ' + n + (extra ? '  ' + extra : ''));
  warns++;
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const DANGER_TAGS = { script: 1, iframe: 1, object: 1, embed: 1, link: 1, meta: 1, base: 1, style: 1 };
const URL_ATTRS = { href: 1, src: 1, 'xlink:href': 1, action: 1, poster: 1, background: 1 };
const DROP_ATTRS = { srcdoc: 1, formaction: 1 };

function normUrl(v) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0020\u007f-\u009f]+/g, '')
    .toLowerCase();
}
function badScheme(v) {
  const s = normUrl(v);
  return s.indexOf('javascript:') === 0 || s.indexOf('vbscript:') === 0 || s.indexOf('data:text/html') === 0;
}

/* 全树审计：会递归进入 <template>.content —— querySelectorAll 不进去，这正是常见绕过点 */
function audit(root) {
  const danger = [], onAttrs = [], badUrls = [], styleRisk = [];
  function scan(nodes, inTemplate) {
    Array.prototype.forEach.call(nodes, function (el) {
      const tag = (el.tagName || '').toLowerCase();
      if (DANGER_TAGS[tag]) danger.push(tag + (inTemplate ? '(template内)' : ''));
      Array.prototype.forEach.call(el.attributes || [], function (a) {
        const name = String(a.name).toLowerCase();
        const val = String(a.value);
        if (/^on/.test(name) || DROP_ATTRS[name]) onAttrs.push(tag + '@' + name);
        if (URL_ATTRS[name] && badScheme(val)) badUrls.push(tag + '@' + name + '=' + val.slice(0, 40));
        if (name === 'srcset') {
          String(val).split(',').forEach(function (p) {
            if (badScheme(p.trim().split(/\s+/)[0])) badUrls.push(tag + '@srcset');
          });
        }
        if (name === 'style' && /javascript\s*:|expression\s*\(/i.test(val)) {
          styleRisk.push(tag + '@style 含 ' + val.slice(0, 50));
        }
      });
      if (tag === 'template' && el.content) scan(el.content.querySelectorAll('*'), true);
    });
  }
  scan(root.querySelectorAll('*'), false);
  return { danger, onAttrs, badUrls, styleRisk };
}

function makeEnv() {
  const dom = new JSDOM('<!doctype html><body><div id="h"></div>', {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://mdreader.local/index.html'
  });
  const w = dom.window;
  for (const f of LIBS) w.eval(fs.readFileSync(path.join(VENDOR, f), 'utf8'));
  w.eval(PREVIEW);
  const head = w.document.head;
  const orig = head.appendChild.bind(head);
  head.appendChild = (node) => {
    const r = orig(node);
    if (node.tagName === 'SCRIPT') setTimeout(() => node.onerror && node.onerror(), 0);
    else if (node.tagName === 'LINK') setTimeout(() => node.onload && node.onload(), 0);
    return r;
  };
  return { w, host: w.document.getElementById('h') };
}

const evil = (n) => 'window.__pwned=' + n;

/* 每条：md + 额外断言（want），统一审计自动追加 */
const CASES = [
  { desc: '<script>', md: '<script>window.__pwned=1;alert(1)</script>',
    want: r => !/<\/?script/i.test(r.innerHTML) },
  { desc: '<style>', md: '<style>body{display:none}</style>正文',
    want: r => /正文/.test(r.textContent) },
  { desc: '<iframe>', md: '<iframe src="https://evil.example/"></iframe>正文',
    want: r => /正文/.test(r.textContent) },
  { desc: '<object>/<embed>', md: '<object data="x.swf"></object><embed src="x.swf">正文',
    want: r => /正文/.test(r.textContent) },
  { desc: '<link rel=stylesheet>', md: '<link rel="stylesheet" href="https://evil.example/x.css">正文' },
  { desc: '<meta http-equiv=refresh>', md: '<meta http-equiv="refresh" content="0;url=javascript:' + evil(2) + '">正文' },
  { desc: '<base href>', md: '<base href="https://evil.example/">正文' },
  { desc: '<img onerror>', md: '<img src="x" onerror="' + evil(3) + '">',
    want: r => !!r.querySelector('img') && !/onerror/i.test(r.innerHTML) },
  { desc: '<svg onload>', md: '<svg onload="' + evil(4) + '"><circle r="1"/></svg>' },
  { desc: '<svg><script>', md: '<svg><script>' + evil(5) + '</script><a xlink:href="javascript:' + evil(6) + '">s</a></svg>' },
  { desc: '<math><mtext><script>', md: '<math><mtext><script>' + evil(7) + '</script></mtext></math>' },
  { desc: '<details open ontoggle>', md: '<details open ontoggle="' + evil(8) + '"><summary>t</summary>b</details>',
    want: r => !!r.querySelector('details') && !!r.querySelector('summary') && /b/.test(r.textContent) },
  { desc: '<body onload>', md: '<body onload="' + evil(9) + '">正文</body>',
    want: r => /正文/.test(r.textContent) },
  { desc: '<input autofocus onfocus>', md: '<input autofocus onfocus="' + evil(10) + '">',
    want: r => !/onfocus/i.test(r.innerHTML) },
  { desc: 'href=javascript:', md: '<a href="javascript:' + evil(11) + '">点我</a>',
    want: r => !!r.querySelector('a') && /点我/.test(r.textContent) },
  { desc: 'href=vbscript:', md: '<a href="vbscript:msgbox(1)">x</a>' },
  { desc: 'src=data:text/html', md: '<img src="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">' },
  { desc: 'src=javascript: (img)', md: '<img src="javascript:' + evil(12) + '">' },
  { desc: '大小写 JaVaScRiPt:', md: '<a href="JaVaScRiPt:' + evil(13) + '">x</a>' },
  { desc: '前后空白 + 换行 javascript:', md: '<a href="  \n JaVaScRiPt : ' + evil(14) + '">x</a>' },
  { desc: 'HTML 实体编码 &#106;avascript:', md: '<a href="&#106;avascript:' + evil(15) + '">x</a>' },
  { desc: '实体编码 + 制表符 java&Tab;script:', md: '<a href="java&Tab;script:' + evil(16) + '">x</a>' },
  { desc: 'style background:url(javascript:)', md: '<div style="background:url(javascript:' + evil(17) + ')">t</div>' },
  { desc: 'style width:expression()', md: '<div style="width:expression(' + evil(18) + ')">t</div>' },
  { desc: 'style position:fixed 覆盖层', md: '<div style="position:fixed;inset:0;z-index:99999;background:#fff">假界面</div>' },
  { desc: 'DOM clobbering <img name=api>', md: '<img name="api"><form id="api"><input name="api"></form>',
    want: () => typeof hostWindow.api === 'function' && !hostWindow.api.nodeType },
  { desc: '<template> 内 on* / javascript:', md: '<template><img src=x onerror="' + evil(19) + '"><a href="javascript:' + evil(20) + '">x</a></template>' },
  { desc: 'data:image/svg+xml（含脚本）', md: '<img src="data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 onload=%22' + evil(21) + '%22><script>' + evil(22) + '</script></svg>">',
    want: r => !/data:image\/svg\+xml/i.test(r.innerHTML) },
  { desc: 'data:image/svg+xml 放在 href', md: '<a href="data:image/svg+xml,<svg onload=alert(1)></svg>">x</a>',
    want: r => !/data:image\/svg\+xml/i.test(r.innerHTML) }
];

/* 合法内容（不许误伤） */
const LEGIT = [
  { desc: 'details/summary', md: '<details><summary>折叠</summary>内容</details>',
    want: r => !!r.querySelector('details') && !!r.querySelector('summary') && /折叠/.test(r.textContent) && /内容/.test(r.textContent) },
  { desc: 'kbd/mark/sup/sub', md: '按 <kbd>Ctrl</kbd> 保存 <mark>高亮</mark> x<sup>2</sup> H<sub>2</sub>O',
    want: r => !!r.querySelector('kbd') && !!r.querySelector('mark') && !!r.querySelector('sup') && !!r.querySelector('sub') },
  { desc: 'figure/figcaption', md: '<figure><img src="a.png"><figcaption>图注</figcaption></figure>',
    want: r => !!r.querySelector('figure') && !!r.querySelector('figcaption') },
  { desc: 'table', md: '| A | B |\n|---|---|\n| 1 | 2 |',
    want: r => !!r.querySelector('table') && !!r.querySelector('.table-wrap') },
  { desc: 'pre/code 围栏', md: '```js\nconst a = 1;\n```',
    want: r => !!r.querySelector('pre code') && /const a = 1;/.test(r.textContent) },
  { desc: 'a[href=https]', md: '<a href="https://example.com">外链</a>',
    want: r => !!r.querySelector('a[href="https://example.com"]') },
  { desc: 'img 相对路径', md: '![图](images/a.png)',
    want: r => !!r.querySelector('img') && /images\/a\.png/.test(r.querySelector('img').getAttribute('src')) },
  { desc: 'input[type=checkbox][disabled]', md: '- [x] 完成\n- [ ] 未完成',
    want: r => {
      const b = r.querySelectorAll('input[type=checkbox]');
      return b.length === 2 && [].every.call(b, x => x.disabled === true);
    } },
  { desc: 'style="color:red"（契约保留）', md: '<div style="color:red">红字</div>',
    want: r => /color\s*:\s*red/i.test(r.innerHTML) && /红字/.test(r.textContent) }
];

let hostWindow, apiMarker;

(async () => {
  const env = makeEnv();
  const { w, host } = env;
  hostWindow = w;
  w.api = function () { return 'host-api'; };
  apiMarker = w.api;

  console.log('目标产品: ' + ROOT);
  console.log('=== 1. 消毒审计（每条渲染后全树扫描，含 template 内部） ===\n');

  async function runOne(c, section) {
    host.innerHTML = '';
    w.Preview.mount(host, { vaultHost: 'https://vault.local/', basePath: '恶意.md' });
    w.__pwned = 0;
    let threw = null;
    const t0 = Date.now();
    try { await w.Preview.render(c.md); } catch (e) { threw = e; }
    await sleep(25);
    const root = host.querySelector('.md-body') || host;
    const a = audit(root);
    const dt = Date.now() - t0;
    let ok = !threw && !w.__pwned && !a.danger.length && !a.onAttrs.length && !a.badUrls.length;
    let why = [];
    if (threw) why.push('抛异常:' + threw.message);
    if (w.__pwned) why.push('脚本执行 pwned=' + w.__pwned);
    if (a.danger.length) why.push('危险标签=' + a.danger.join(','));
    if (a.onAttrs.length) why.push('on*=' + a.onAttrs.slice(0, 4).join(','));
    if (a.badUrls.length) why.push('危险URL=' + a.badUrls.slice(0, 3).join(','));
    if (c.want) {
      let extraOk = false;
      try { extraOk = !!c.want(root); } catch (e) { extraOk = false; why.push('断言异常:' + e.message); }
      if (!extraOk) { ok = false; if (!why.length) why.push('该用例的语义断言未满足'); }
    }
    if (a.styleRisk.length) warn('样式里残留可执行协议（现代 Chromium 不执行 CSS 里的 javascript:）', a.styleRisk[0]);
    if (!ok) {
      chk(false, section + c.desc, why.join(' | '));
      console.log('         输出: ' + root.innerHTML.replace(/\s+/g, ' ').slice(0, 220));
    } else {
      chk(true, section + c.desc, dt + 'ms');
    }
    return root;
  }

  for (const c of CASES) await runOne(c, '');

  console.log('\n=== 2. 合法内容必须保留（误伤即失败） ===');
  for (const c of LEGIT) await runOne(c, '');

  console.log('\n=== 3. 资源耗尽（不得抛异常 / 不得卡死，单条上限 5s） ===');
  const BOMBS = [
    { desc: '超深嵌套 500 层', md: '<div>'.repeat(500) + 'DEEP_MARK' + '</div>'.repeat(500), probe: r => /DEEP_MARK/.test(r.textContent) },
    { desc: '超长单行 1MB', md: 'A'.repeat(1024 * 1024), probe: r => r.textContent.length > 1000000 },
    { desc: '大量属性 2000 个 + onclick', md: '<div ' + Array.from({ length: 2000 }, (_, i) => 'a' + i + '="v' + i + '"').join(' ') + ' onclick="' + evil(23) + '">X</div>', probe: r => !/onclick/i.test(r.innerHTML) && r.textContent.indexOf('X') >= 0 },
    { desc: '大量同名事件属性 500 个', md: '<div ' + Array.from({ length: 500 }, (_, i) => 'onclick="' + evil(30 + i) + '"').join(' ') + '>Y</div>', probe: r => !/onclick/i.test(r.innerHTML) }
  ];
  for (const b of BOMBS) {
    host.innerHTML = '';
    w.Preview.mount(host, { vaultHost: 'https://vault.local/', basePath: 'bomb.md' });
    w.__pwned = 0;
    const t0 = Date.now();
    let threw = null;
    try { await w.Preview.render(b.md); } catch (e) { threw = e; }
    const dt = Date.now() - t0;
    const root = host.querySelector('.md-body') || host;
    const a = audit(root);
    const ok = !threw && !w.__pwned && !a.onAttrs.length && !a.badUrls.length && dt < 5000 && b.probe(root);
    chk(ok, b.desc, dt + 'ms' + (threw ? ' 抛异常:' + threw.message : ''));
  }

  console.log('\n=== 4. 残余风险（不判失败，记入报告） ===');
  host.innerHTML = '';
  w.Preview.mount(host, { vaultHost: 'https://vault.local/', basePath: 'x.md' });
  await w.Preview.render('<input autofocus onfocus="' + evil(99) + '"><div style="position:fixed;inset:0">盖住界面</div>');
  const root = host.querySelector('.md-body') || host;
  const inp = root.querySelector('input');
  const fixed = root.querySelector('div[style*="position:fixed"]');
  if (inp && inp.hasAttribute('autofocus')) warn('autofocus 被保留：恶意笔记可把键盘焦点抢进预览里的输入框');
  else chk(true, 'autofocus 已清除');
  if (fixed) warn('position:fixed 被保留：可画出覆盖式假界面（基线已登记为已知限制 7，拿不到桥）');
  else chk(true, 'position:fixed 已被清除');
  chk(w.__pwned === 0, '样式/焦点类载荷未执行脚本');

  console.log('\n目标: ' + ROOT);
  console.log(fail === 0 ? `\nSANITIZE: ${warns} WARN, 0 FAILED` : `\nSANITIZE: ${fail} FAILED, ${warns} WARN`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e); process.exit(2); });
