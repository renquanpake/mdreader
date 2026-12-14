/* 验收 F：与 B 的 style.css 共存——排版参数必须由 style.css 决定，
 * C 注入的样式不许改字号/行高/段距（用 computed style 实测，不靠读代码）。 */
const path = require('path');
const fs = require('fs');
const puppeteer = require('puppeteer-core');

const ASSETS = 'D:/mdreader/assets';
const PROBE = path.join(ASSETS, '__probe_css.html');
fs.writeFileSync(PROBE, `<!doctype html><meta charset=utf-8>
<link rel="stylesheet" href="style.css">
<body><div id="app"><main id="main"><div id="preview-host"></div></main></div>
<script src="preview.js"></script></body>`);

let fail = 0;
const chk = (c, n, extra) => { console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : '')); if (!c) fail++; };

(async () => {
  const b = await puppeteer.launch({
    executablePath: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    headless: 'new', args: ['--allow-file-access-from-files']
  });
  const p = await b.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto('file:///' + PROBE.replace(/\\/g, '/'), { waitUntil: 'load' });

  const r = await p.evaluate(async () => {
    window.Preview.mount(document.getElementById('preview-host'), { theme: 'dark' });
    await window.Preview.render([
      '# 标题一', '', '第一段正文，含行内 `code` 片段。', '', '第二段正文。', '',
      '## 标题二', '', '> 引用块', '',
      '| A | B |', '|---|---|', '| 1 | 2 |', '',
      '```js', 'const a = 1;', '```', '',
      '- 列表项', ''
    ].join('\n'));
    const cs = (sel, prop) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el)[prop] : null;
    };
    const root = document.querySelector('.md-body');
    return {
      bodyFontSize: cs('.md-body p', 'fontSize'),
      bodyLineHeight: cs('.md-body p', 'lineHeight'),
      paraMarginBottom: cs('.md-body p', 'marginBottom'),
      h1FontSize: cs('.md-body h1', 'fontSize'),
      h1MarginTop: cs('.md-body h1', 'marginTop'),
      bodyFontFamily: cs('.md-body', 'fontFamily').slice(0, 40),
      // 结构类：这些应该由 C 提供（即使 style.css 没有）
      tdBorder: cs('.md-body td', 'borderTopWidth'),
      thBg: cs('.md-body th', 'backgroundColor'),
      preBg: cs('.md-body pre', 'backgroundColor'),
      inlineCodeBg: cs('.md-body p code', 'backgroundColor'),
      copyBtn: !!document.querySelector('.md-body .copy-btn'),
      // C 不该给正文加任何行内样式
      rootInlineStyle: root ? root.getAttribute('style') : 'NO-ROOT'
    };
  });

  console.log('=== F. 与 style.css 共存（实测 computed style） ===');
  console.log('  ' + JSON.stringify(r));
  chk(r.bodyFontSize === '16px', `正文字号 = style.css 的 16px`, r.bodyFontSize);
  chk(parseFloat(r.bodyLineHeight) / 16 > 1.7 && parseFloat(r.bodyLineHeight) / 16 < 1.8,
    `正文行高 ≈ 1.75（style.css）`, r.bodyLineHeight);
  chk(Math.abs(parseFloat(r.paraMarginBottom) - 12.8) < 0.6, `段距 = 0.8em ≈ 12.8px（style.css）`, r.paraMarginBottom);
  chk(parseFloat(r.h1FontSize) / 16 > 1.6 && parseFloat(r.h1FontSize) / 16 < 1.7,
    `h1 字号 ≈ 1.65em（style.css，不是 C 的 1.9em）`, r.h1FontSize);
  chk(r.h1MarginTop !== '0px', `h1 上边距来自 style.css`, r.h1MarginTop);
  chk(r.rootInlineStyle === null || r.rootInlineStyle === '', 'C 没往 .md-body 上写行内样式（不覆盖主题变量）', String(r.rootInlineStyle));
  chk(r.tdBorder === '1px', 'C 提供：表格边框', r.tdBorder);
  chk(r.thBg !== 'rgba(0, 0, 0, 0)', 'C 提供：表头背景', r.thBg);
  chk(r.preBg !== 'rgba(0, 0, 0, 0)', 'C 提供：代码块背景', r.preBg);
  chk(r.inlineCodeBg !== 'rgba(0, 0, 0, 0)', 'C 提供：行内代码背景', r.inlineCodeBg);
  chk(r.copyBtn, 'C 提供：复制按钮');
  chk(errs.length === 0, '无页面错误', JSON.stringify(errs.slice(0, 2)));

  await b.close();
  fs.unlinkSync(PROBE);
  console.log(fail ? `\n${fail} FAILED` : '\nF ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e); try { fs.unlinkSync(PROBE); } catch (_) { } process.exit(2); });
