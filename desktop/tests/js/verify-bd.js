/* 验收 B：mermaid 懒加载不阻塞首屏（真 Chromium，按"画完第一帧"计时）
 * 验收 D：>500KB 大文档实测耗时 */
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const ASSETS = 'D:/mdreader/assets';
const PROBE = path.join(ASSETS, '__probe_timing.html');
fs.writeFileSync(PROBE, `<!doctype html><meta charset=utf-8>
<body style="background:#1b2029;color:#d7dae0"><div id="h"></div>
<script src="preview.js"></script></body>`);

let fail = 0;
const chk = (c, n, extra) => { console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : '')); if (!c) fail++; };
const show = o => JSON.stringify(o, (k, v) => typeof v === 'number' ? Math.round(v * 10) / 10 : v);

/* 页面里复用的计时工具（字符串注入，避免闭包丢失） */
const HELPERS = `
  window.__t0 = 0;
  window.__marks = {};
  window.__watchScripts = function () {
    var head = document.head, orig = head.appendChild.bind(head);
    head.appendChild = function (n) {
      var r = orig(n);
      if (n.tagName === 'SCRIPT' && /mermaid/.test(n.src)) {
        window.__marks.mermaidScriptAt = performance.now() - window.__t0;
        n.addEventListener('load', function () { window.__marks.mermaidLoaded = performance.now() - window.__t0; });
      }
      return r;
    };
  };
  window.__waitPaint = async function (sel) {
    var frames = 0;
    var end = Date.now() + 20000;
    while (!document.querySelector(sel)) {
      if (++frames > 600 || Date.now() > end) throw new Error('等不到 ' + sel);
      await new Promise(function (r) { requestAnimationFrame(r); });
    }
    await new Promise(function (r) { requestAnimationFrame(r); });  // 再等一帧 = 真的画上去了
    return performance.now() - window.__t0;
  };
  window.__waitFor = async function (sel, ms) {
    var end = Date.now() + ms;
    while (!document.querySelector(sel) && Date.now() < end) await new Promise(function (r) { setTimeout(r, 30); });
    return !!document.querySelector(sel);
  };
`;

(async () => {
  const b = await puppeteer.launch({
    executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    headless: 'new', args: ['--allow-file-access-from-files']
  });
  const p = await b.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  await p.goto('file:///' + PROBE.replace(/\\/g, '/'), { waitUntil: 'load' });
  await p.evaluate(HELPERS);

  /* ---------------- B. 小文档时序 ---------------- */
  console.log('=== B. 小文档（约 3KB，含公式+ mermaid） ===');
  const md = [
    '# 时序探针',
    '',
    '正文段落，含 $a^2+b^2=c^2$。',
    '',
    ...Array.from({ length: 40 }, (_, i) => `第 ${i} 段正文内容，用来把首屏撑起来。`),
    '',
    '```mermaid',
    'graph TD; A-->B; B-->C;',
    '```'
  ].join('\n');

  const bres = await p.evaluate(async (m) => {
    window.__t0 = performance.now();
    window.__watchScripts();
    window.Preview.mount(document.getElementById('h'), { theme: 'dark' });
    const rp = window.Preview.render(m);          // 不 await：先测首屏
    const text = await window.__waitPaint('.md-body p');
    await rp;
    const renderResolved = performance.now() - window.__t0;
    const hasSvg = await window.__waitFor('.mermaid-src svg', 8000);
    return Object.assign({}, window.__marks, {
      text: text, renderResolved: renderResolved,
      svgFinal: performance.now() - window.__t0, hasSvg: hasSvg
    });
  }, md);

  console.log('  打点(ms):', show(bres));
  chk(bres.text > 0, '正文首帧时间', bres.text.toFixed(1) + 'ms');
  chk(bres.text < bres.mermaidScriptAt, `正文先于 mermaid 库注入（${bres.text.toFixed(1)} < ${bres.mermaidScriptAt.toFixed(1)}ms）`);
  chk(bres.text < bres.svgFinal, `正文先于 SVG 完成（${bres.text.toFixed(1)} < ${bres.svgFinal.toFixed(1)}ms）`);
  chk(bres.hasSvg, 'SVG 最终出现');

  /* ---------------- D. 大文档 ---------------- */
  console.log('\n=== D. 大文档（>500KB） ===');
  const bigMd = [
    '# 大文档',
    '',
    '公式 $E=mc^2$ 与代码：',
    '',
    '```js',
    'const a = 1;',
    '```',
    '',
    '```mermaid',
    'graph LR; X-->Y;',
    '```',
    '',
    ...Array.from({ length: 9000 }, (_, i) => `第 ${i} 行：这是一段用于压测的中文正文，重复填充到 500KB 以上。`)
  ].join('\n\n');   // 段落间空行 = 真的 9000 个 <p>，不是被合并成一个大段落
  console.log('  文档大小:', (Buffer.byteLength(bigMd) / 1024).toFixed(0), 'KB（UTF-8 字节，preview.js 阈值为 500KB 字节）');

  const dres = await p.evaluate(async (m) => {
    var host = document.createElement('div');
    host.id = 'h2';
    document.body.appendChild(host);
    var old = document.getElementById('h');
    if (old && old.parentNode) old.parentNode.removeChild(old);
    window.__t0 = performance.now();
    window.__marks = {};
    window.__watchScripts();
    window.Preview.mount(host, { theme: 'dark' });
    const rp = window.Preview.render(m);
    const text = await window.__waitPaint('.md-body p');
    const hljsApplied = !!document.querySelector('.md-body .hljs-keyword');
    await rp;
    const renderResolved = performance.now() - window.__t0;
    const hasSvg = await window.__waitFor('.mermaid-src svg', 15000);
    const hasKatex = await window.__waitFor('.md-body .katex', 15000);
    return {
      text: text, hljsApplied: hljsApplied, renderResolved: renderResolved,
      katexDone: performance.now() - window.__t0, hasSvg: hasSvg, hasKatex: hasKatex,
      katexAt: window.__marks.mermaidScriptAt || null,
      nodes: document.querySelectorAll('.md-body *').length
    };
  }, bigMd);
  console.log('  打点(ms):', show(dres));

  chk(dres.text < 600, `正文首帧 ${Math.round(dres.text)}ms（阈值 600ms，781KB/9000 段落）`);
  chk(dres.nodes > 9000, `真的渲染了 ${dres.nodes} 个节点（确认不是合并成一大段）`);
  chk(dres.hljsApplied === false, '>300KB 跳过高亮（避免 hljs 卡顿）');
  chk(dres.hasKatex, '公式最终排版完成');
  chk(dres.hasSvg, 'mermaid 最终完成');
  chk(dres.renderResolved >= dres.text, `render 返回 ${Math.round(dres.renderResolved)}ms（正文先出，重活延后）`);
  chk(errs.length === 0, 'console/page 无 error', JSON.stringify(errs.slice(0, 3)));

  await b.close();
  fs.unlinkSync(PROBE);
  console.log(fail ? `\n${fail} FAILED` : '\nB+D ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e); try { fs.unlinkSync(PROBE); } catch (_) { } process.exit(2); });
