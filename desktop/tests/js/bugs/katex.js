/* bugs/katex.js — 公式重复输出回归（jsdom，真跑 preview.js）
 *
 * 缺陷（2026-12-14，见 tests/out/ref-c-stress.png 第一屏）：
 *   index.html 预加载了 vendor/katex.min.js，所以首次渲染时 window.katex 已存在；
 *   ensureKatex() 里 `if (window.katex) return` 提前返回，**katex.min.css 从未加载**。
 *   于是 .katex-mathml 不被隐藏，Edge 原生 MathML 与 katex-html 同时可见：
 *   `$E = mc^2$` 显示成 "E = mc²" 紧跟 "E = mc2"（公式渲染两遍）。
 * 修法：ensureKatex() 无论如何都 loadCss('katex.min.css')，再决定要不要 loadScript。
 *
 * 断言（本文件）：
 *   1) 行内/块级各自恰好 1 个 .katex；去掉 .katex 后不残留 "E = mc2" 这类降级文本
 *   2) 货币 $5 到 $10 不渲染成公式
 *   3) 非法公式只显示原文一次，不重复、不抛异常
 *   4) KaTeX 的样式表必须真的被注入（根因断言：href 指向 vendor/katex.min.css）
 *
 * 跑：
 *   $env:NODE_PATH='D:\temp\mdv\node_modules'
 *   node tests\js\bugs\katex.js
 *   （可选 MDREADER_ROOT 覆盖被测根目录，默认 D:/mdreader）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = (process.env.MDREADER_ROOT || 'D:/mdreader').replace(/\\/g, '/');
const VENDOR = path.join(ROOT, 'assets/vendor');
const PREVIEW = fs.readFileSync(ROOT + '/assets/preview.js', 'utf8');
const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js'];

let fail = 0;
const chk = (c, n, extra) => {
  console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '   ' + extra : ''));
  if (!c) fail++;
};

/* preloadKatex=true 复刻 index.html：katex.min.js 已在全局，CSS 未加载 */
function makeEnv(preloadKatex) {
  const dom = new JSDOM('<!doctype html><body><div id="h"></div>', {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://mdreader.local/index.html'
  });
  const w = dom.window;
  for (const f of LIBS) {
    if (!preloadKatex && f === 'katex.min.js') continue;
    w.eval(fs.readFileSync(path.join(VENDOR, f), 'utf8'));
  }
  w.eval(PREVIEW);
  const head = w.document.head, orig = head.appendChild.bind(head);
  head.appendChild = (node) => {
    const r = orig(node);
    if (node.tagName === 'SCRIPT') setTimeout(() => node.onerror && node.onerror(), 0);
    else if (node.tagName === 'LINK') setTimeout(() => node.onload && node.onload(), 0);
    return r;
  };
  return { w, host: w.document.getElementById('h') };
}

/* 去掉 .katex 之后的纯文本（重复的降级文本只能藏在这里） */
function textWithoutKatex(host) {
  const root = host.querySelector('.md-body') || host;
  const clone = root.cloneNode(true);
  [].forEach.call(clone.querySelectorAll('.katex'), (n) => n.remove());
  return clone.textContent.replace(/\s+/g, ' ').trim();
}

(async () => {
  console.log('目标产品: ' + ROOT + '（katex.min.js 预加载，模拟 index.html）');
  const { w, host } = makeEnv(true);
  w.Preview.mount(host, { theme: 'dark' });
  const render = (md) => w.Preview.render(md);

  console.log('\n=== 1. 行内公式只有一份 ===');
  await render('$E = mc^2$');
  const kIn = host.querySelectorAll('.katex');
  chk(kIn.length === 1, '行内 $E = mc^2$ → 恰好 1 个 .katex 节点', '实际=' + kIn.length);
  chk(kIn.length === 0 || kIn[0].querySelector('.katex-html, .katex-mathml'),
    '.katex 内部结构完整（katex-html / katex-mathml 至少一个）');
  const tIn = textWithoutKatex(host);
  chk(!/E\s*=\s*mc2/i.test(tIn), '去掉 .katex 后不残留 "E = mc2" 降级文本', JSON.stringify(tIn));
  chk(tIn === '', '去掉 .katex 后整段只剩空白', JSON.stringify(tIn));

  console.log('\n=== 2. 块级公式只有一份 ===');
  await render('块级：\n\n$$\n\\int_0^1 x dx\n$$\n');
  chk(host.querySelectorAll('.katex').length === 1, '块级 $$...$$ → 恰好 1 个 .katex',
    '实际=' + host.querySelectorAll('.katex').length);
  chk(host.querySelectorAll('.math-block').length === 1, '块级占位 .math-block 只有 1 个');
  const tBlk = textWithoutKatex(host);
  chk(!/int_0\^1|∫/i.test(tBlk), '去掉 .katex 后不残留块级公式源码', JSON.stringify(tBlk));
  chk(/^块级：$/.test(tBlk), '块级：去掉 .katex 后只剩正文「块级：」', JSON.stringify(tBlk));

  console.log('\n=== 3. 行内 + 块级混排：两条公式各一份 ===');
  await render('$E = mc^2$\n\n块级：\n\n$$\n\\int_0^1 x dx\n$$\n');
  chk(host.querySelectorAll('.katex').length === 2, '行内 1 + 块级 1 = 2 个 .katex',
    '实际=' + host.querySelectorAll('.katex').length);
  const tMix = textWithoutKatex(host);
  chk(tMix === '块级：', '去掉 .katex 后只剩「块级：」，无重复文本', JSON.stringify(tMix));

  console.log('\n=== 4. 货币不误判（反例必须保持） ===');
  await render('价格 $5 到 $10');
  chk(host.querySelectorAll('.katex').length === 0, '价格 $5 到 $10 → 0 个公式',
    '实际=' + host.querySelectorAll('.katex').length);
  chk(/\$5 到 \$10/.test(host.textContent), '货币原文完整保留', JSON.stringify(host.textContent));
  await render('单价 $5');
  chk(host.querySelectorAll('.katex,.math-inline').length === 0, '单价 $5 → 0 个公式');
  await render('成本 $1,200 元');
  chk(host.querySelectorAll('.katex,.math-inline').length === 0, '千分位 $1,200 → 0 个公式');

  console.log('\n=== 5. 非法公式：原文一次，不抛异常 ===');
  let threw = null;
  try { await render('$\\frac{1}{$'); } catch (e) { threw = e; }
  chk(!threw, '非法公式不抛异常', threw && threw.message);
  const rawCount = (host.textContent.match(/\\frac\{1\}\{/g) || []).length;
  chk(rawCount === 1, '非法公式原文只出现 1 次（不重复输出）', '实际=' + rawCount);
  chk(host.querySelectorAll('.math-inline').length === 1, '占位节点仍只有 1 个');
  chk(host.textContent.trim() === '$\\frac{1}{$' || /\\frac\{1\}\{/.test(host.textContent),
    '非法公式内容可见（不空白）', JSON.stringify(host.textContent));

  console.log('\n=== 6. 根因：KaTeX 样式表必须真的注入 ===');
  const link = w.document.getElementById('preview-katex-css');
  chk(!!link, '已注入 <link id="preview-katex-css">');
  chk(!!link && /vendor\/katex\.min\.css$/.test(link.getAttribute('href') || ''),
    'href = vendor/katex.min.css', link && link.getAttribute('href'));
  chk(!w.document.getElementById('preview-katex-css') || !!w.document.querySelector('link#preview-katex-css[rel=stylesheet]'),
    'link 带 rel=stylesheet');

  console.log('\n=== 7. 未预加载 katex.min.js 的环境同样要注入 CSS ===');
  const env2 = makeEnv(false);
  env2.w.Preview.mount(env2.host, { theme: 'dark' });
  await env2.w.Preview.render('$a^2$');
  const link2 = env2.w.document.getElementById('preview-katex-css');
  chk(!!link2, '无预加载时也注入 katex.min.css');
  chk(env2.host.querySelectorAll('.math-inline').length === 1, '（jsdom 不加载外部 JS，故只校验占位）');

  console.log(fail ? `\n${fail} FAILED` : '\nKATEX ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('异常:', e && e.stack || e); process.exit(2); });
