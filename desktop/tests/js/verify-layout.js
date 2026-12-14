/* 新增验收（真 Chromium）：宽表格横向滚动不撑破页面 / 图片失败占位 / callout 视觉 */
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const ASSETS = 'D:/mdreader/assets';
const FIXTURE = path.join(__dirname, 'fixture');
fs.mkdirSync(FIXTURE, { recursive: true });
// 1x1 透明 PNG（有效的本地图片，用来验 max-width/lazy，不作为失败样本）
fs.writeFileSync(path.join(FIXTURE, 'ok.png'),
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64'));
const PROBE = path.join(ASSETS, '__probe_layout.html');
fs.writeFileSync(PROBE, `<!doctype html><meta charset=utf-8>
<link rel="stylesheet" href="style.css">
<body><div id="app"><main id="main"><div id="preview-host"></div></main></div>
<script src="preview.js"></script></body>`);

let fail = 0;
const chk = (c, n, extra) => { console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : '')); if (!c) fail++; };

const wide = [
  '| ' + Array.from({ length: 12 }, (_, i) => '列标题' + i).join(' | ') + ' |',
  '|' + Array.from({ length: 12 }, () => '---').join('|') + '|',
  ...Array.from({ length: 3 }, () =>
    '| ' + Array.from({ length: 12 }, () => '一段相当长的单元格内容用来把表格撑宽').join(' | ') + ' |')
].join('\n');

(async () => {
  const b = await puppeteer.launch({
    executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    headless: 'new', args: ['--allow-file-access-from-files']
  });
  const p = await b.newPage();
  await p.setViewport({ width: 900, height: 800 });
  const errs = [];
  p.on('pageerror', e => errs.push('pageerror: ' + e.message));
  await p.goto('file:///' + PROBE.replace(/\\/g, '/'), { waitUntil: 'load' });

  const r = await p.evaluate(async (md) => {
    window.Preview.mount(document.getElementById('preview-host'), {
      theme: 'light',
      vaultRoot: 'D:\\temp\\mdv\\fixture',
      basePath: 'note.md'
    });
    await window.Preview.render(md);
    await new Promise(r2 => setTimeout(r2, 800));   // 等图片加载/错误事件
    const wrap = document.querySelector('.table-wrap');
    const de = document.documentElement;
    const img = document.querySelector('.md-body img');
    const broken = document.querySelector('.img-broken');
    return {
      wrapScroll: wrap ? wrap.scrollWidth : -1,
      wrapClient: wrap ? wrap.clientWidth : -1,
      pageScroll: de.scrollWidth,
      pageClient: de.clientWidth,
      tableDisplay: getComputedStyle(document.querySelector('.table-wrap > table')).display,
      imgMaxWidth: img ? getComputedStyle(img).maxWidth : null,
      imgLazy: img ? img.getAttribute('loading') : null,
      imgWidth: img ? Math.round(img.getBoundingClientRect().width) : null,
      bodyWidth: Math.round(document.querySelector('.md-body').getBoundingClientRect().width),
      brokenText: broken ? broken.textContent : '',
      brokenAria: broken ? broken.getAttribute('aria-label') : '',
      brokenCount: document.querySelectorAll('.img-broken').length,
      callout: (() => {
        const el = document.querySelector('.callout-warning');
        if (!el) return null;
        const s = getComputedStyle(el);
        return { borderLeft: s.borderLeftWidth + ' ' + s.borderLeftColor, bg: s.backgroundColor };
      })(),
      fmOpen: (() => { const d = document.querySelector('details.frontmatter'); return d ? d.open : null; })()
    };
  }, '---\ntype: 笔记\ntags: [a, b]\n---\n\n' + wide +
  '\n\n![好图](ok.png)\n\n![不存在的图](definitely-missing-xyz.png)\n\n> [!warning] 注意\n> 这里要小心\n');

  console.log('=== 宽表格 ===');
  console.log('  table-wrap scrollWidth=' + r.wrapScroll + ' clientWidth=' + r.wrapClient +
    ' | documentElement scrollWidth=' + r.pageScroll + ' clientWidth=' + r.pageClient);
  chk(r.wrapScroll > r.wrapClient, 'table-wrap 自身可横向滚动（scrollWidth > clientWidth）');
  chk(r.pageScroll === r.pageClient, '页面没有被撑破（documentElement.scrollWidth == clientWidth）');
  chk(r.tableDisplay === 'block' || r.tableDisplay === 'table', '表格本身仍是表格/块（未破坏 B 的样式）', r.tableDisplay);

  console.log('\n=== 图片失败占位 ===');
  chk(r.brokenCount === 1 && /图片不存在/.test(r.brokenText), '不存在的图片 → 占位文案「图片不存在」', JSON.stringify(r.brokenText));
  chk(/图片不存在/.test(r.brokenAria), '占位框有 aria-label', r.brokenAria);
  chk(r.imgMaxWidth === '100%', 'img max-width:100%', r.imgMaxWidth);
  chk(r.imgLazy === 'lazy', 'img loading="lazy"', r.imgLazy);
  chk(r.imgWidth !== null && r.imgWidth <= r.bodyWidth, `图片不超出版心（${r.imgWidth} ≤ ${r.bodyWidth}）`);

  console.log('\n=== callout 视觉 ===');
  chk(!!r.callout, 'callout-warning 已渲染');
  chk(r.callout && parseFloat(r.callout.borderLeft) >= 3, 'callout 左侧色条 ≥3px', r.callout && r.callout.borderLeft);
  chk(r.callout && r.callout.bg !== 'rgba(0, 0, 0, 0)', 'callout 有底色', r.callout && r.callout.bg);

  console.log('\n=== frontmatter 折叠（含 style.css） ===');
  chk(r.fmOpen === false, 'details.open === false（和 Obsidian 一致，默认收起）', String(r.fmOpen));

  chk(errs.length === 0, '无页面脚本错误', JSON.stringify(errs.slice(0, 2)));

  await b.close();
  fs.unlinkSync(PROBE);
  console.log(fail ? `\n${fail} FAILED` : '\nNEW-LAYOUT ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e); try { fs.unlinkSync(PROBE); } catch (_) { } process.exit(2); });
