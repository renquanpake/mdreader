/* 新增验收（jsdom，真跑 preview.js）：
 *   1 frontmatter 折叠属性面板  2 callout 8 类  3 任务列表只读  4 脚注
 *   5 表格外包 table-wrap（结构）
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const VENDOR = 'D:/mdreader/assets/vendor';
const PREVIEW = fs.readFileSync('D:/mdreader/assets/preview.js', 'utf8');

let fail = 0;
const chk = (c, n, extra) => {
  console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : ''));
  if (!c) fail++;
};

const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js'];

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

const FM_MD = [
  '---',
  'created: 2026-12-14 20:45:42',
  'type: 工作日志',
  'tags: [工程管理, 学习]',
  'source: "[[记忆库]]"',
  'aliases:',
  '  - 日志',
  '  - 备忘',
  '---',
  '',
  '# 正文标题',
  '',
  '第一段。'
].join('\n');

const CALLOUTS = ['note', 'info', 'tip', 'warning', 'danger', 'success', 'quote', 'todo'];

(async () => {
  const env = makeEnv();
  const { w, host } = env;
  w.Preview.mount(host, { vaultHost: 'https://vault.local/', basePath: '工作日志/技术踩坑.md' });
  const errs = [];
  w.addEventListener('error', e => errs.push(String(e.message || e)));

  /* ---------- 1. frontmatter ---------- */
  console.log('=== 1. frontmatter 属性面板 ===');
  await w.Preview.render(FM_MD);
  const det = host.querySelector('details.frontmatter');
  chk(!!det, '存在 <details class="frontmatter">');
  chk(det && det.open === false, 'details.open === false（默认折叠）', det ? 'open=' + det.open : '无');
  const rows = det ? det.querySelectorAll('.fm-table tr') : [];
  chk(rows.length === 5, '属性条目数 = 5（created/type/tags/source/aliases）', '实际=' + rows.length);
  const sum = det ? det.querySelector('summary').textContent : '';
  chk(/属性（5）/.test(sum), 'summary 文案 = 属性（N）', JSON.stringify(sum));
  const tagCells = det ? det.querySelectorAll('.fm-table tr') : [];
  let chipCount = 0;
  for (const tr of tagCells) {
    if (/tags/.test(tr.querySelector('th').textContent)) chipCount = tr.querySelectorAll('.fm-chip').length;
  }
  chk(chipCount === 2, 'tags 数组 → 2 个 tag chip', '实际=' + chipCount);
  const fmLink = det ? det.querySelector('a[data-wikilink]') : null;
  chk(!!fmLink && fmLink.getAttribute('data-wikilink') === '记忆库', '属性值里的 [[记忆库]] 是可点 wikilink');
  chk(!/created:\s*2026/.test(host.textContent.replace(det ? det.textContent : '', '')), 'frontmatter 不再当正文引用块渲染');
  chk(/正文标题/.test(host.textContent), '正文照常渲染');
  chk(!/class="md-frontmatter"/.test(host.innerHTML), '没有落到原文兜底块');

  /* 解析不出来：只有开头一个 --- */
  await w.Preview.render('---\ncreated: 2026-01-01\n没有闭合栅栏\n\n# 后面是正文');
  chk(!!host.querySelector('.md-body'), '只有开头 --- 时不抛异常');
  chk(/created: 2026-01-01/.test(host.textContent), '内容一字不丢（按原文显示）');
  chk(!host.querySelector('details.frontmatter'), '不误判成属性面板');

  /* 有栅栏但内容解析不出键值 → 原文块 */
  await w.Preview.render('---\n就是一段没有冒号的自由文本\n---\n\n正文');
  chk(!!host.querySelector('.md-frontmatter'), '解析不出 key:value 时按原文块显示');
  chk(/就是一段没有冒号的自由文本/.test(host.textContent), '原文内容可见');

  /* ---------- 2. callout ---------- */
  console.log('\n=== 2. callout 8 类 ===');
  const mdCall = CALLOUTS.map(t => `> [!${t}] ${t} 标题\n> ${t} 正文内容`).join('\n\n');
  await w.Preview.render(mdCall);
  for (const t of CALLOUTS) {
    const el = host.querySelector('.callout-' + t);
    chk(!!el && el.classList.contains('callout'), `callout-${t} 的 class`, el ? el.className : '缺失');
    if (el) {
      chk(/正文内容/.test(el.textContent), `callout-${t} 正文保留`);
      chk(!!el.querySelector('.callout-icon'), `callout-${t} 有图标`);
      chk(/标题/.test((el.querySelector('.callout-title-text') || {}).textContent || ''), `callout-${t} 标题提取`);
    }
  }
  chk(host.querySelectorAll('.callout').length === 8, '8 个 callout 全部生成');
  chk(!host.querySelector('blockquote'), '原 blockquote 被替换（不再是引用块）');
  // 普通引用不受影响
  await w.Preview.render('> 普通引用\n> 第二行');
  chk(!!host.querySelector('blockquote') && !host.querySelector('.callout'), '普通 > 引用不受影响');

  /* ---------- 3. 任务列表 ---------- */
  console.log('\n=== 3. 任务列表（只读 checkbox） ===');
  await w.Preview.render('- [x] 已完成项\n- [ ] 未完成项');
  const boxes = host.querySelectorAll('input[type=checkbox]');
  chk(boxes.length === 2, '两个 checkbox', '实际=' + boxes.length);
  chk([].every.call(boxes, b => b.disabled === true), '全部 disabled（不可点）');
  const labels = [].map.call(boxes, b => b.getAttribute('aria-label'));
  chk(labels.indexOf('已完成') >= 0 && labels.indexOf('未完成') >= 0, 'aria-label 标注状态', JSON.stringify(labels));

  /* ---------- 4. 脚注 ---------- */
  console.log('\n=== 4. 脚注 ===');
  await w.Preview.render([
    '正文用了脚注[^1]，再来一个[^2]，重复引用[^1]。',
    '',
    '[^1]: 第一条脚注，含 [[记忆库]] 链接。',
    '[^2]: 第二条脚注，含 `code`。'
  ].join('\n'));
  const sup = host.querySelectorAll('sup.footnote-ref');
  chk(sup.length === 3, '[^1] [^2] [^1] → 3 个上标', '实际=' + sup.length);
  chk(sup[0] && sup[0].textContent.trim() === '1', '第一个上标编号 1');
  chk(sup[2] && sup[2].textContent.trim() === '1', '重复引用编号仍是 1');
  const sec = host.querySelector('section.footnotes');
  chk(!!sec, '文末有 section.footnotes');
  chk(sec && sec.querySelectorAll('ol > li').length === 2, '脚注列表 2 条');
  chk(sec && /第一条脚注/.test(sec.textContent) && /第二条脚注/.test(sec.textContent), '脚注正文内容正确');
  chk(sec && !!sec.querySelector('a[data-wikilink="记忆库"]'), '脚注里的 wikilink 也可点');
  chk(sec && !!sec.querySelector('code'), '脚注里的行内代码渲染');
  chk(sec && sec.querySelectorAll('.footnote-backref').length === 3, '回链 3 个（含重复引用）');
  chk(!/\[\^1\]:/.test(host.textContent), '定义行不残留在正文');
  // 无定义的引用保持原文
  await w.Preview.render('孤引用[^99] 保留原文。');
  chk(/\[\^99\]/.test(host.textContent), '无定义引用保持原文，不报错');

  /* ---------- 5. 表格结构 ---------- */
  console.log('\n=== 5. 表格滚动壳（结构） ===');
  await w.Preview.render('| A | B |\n|---|---|\n| 1 | 2 |');
  const wrap = host.querySelector('.table-wrap');
  chk(!!wrap && wrap.querySelector('table'), 'table 外包 .table-wrap');
  chk(wrap && wrap.getAttribute('tabindex') === '0', 'wrap 可键盘滚动（tabindex=0）');
  chk(!host.querySelector('table').parentNode.classList.contains('md-body'), 'table 不再是 .md-body 直接子元素');

  /* ---------- 6. 图片 ---------- */
  console.log('\n=== 6. 图片路径 / 懒加载 ===');
  await w.Preview.render('![截图](images/a.png)');
  const img = host.querySelector('img');
  chk(img && img.getAttribute('src') === 'https://vault.local/%E5%B7%A5%E4%BD%9C%E6%97%A5%E5%BF%97/images/a.png',
    '相对图片 → https://vault.local/<相对路径>', img ? img.getAttribute('src') : '无');
  chk(img && img.getAttribute('loading') === 'lazy', 'loading=lazy');
  chk(img && img.getAttribute('alt') === '截图', 'alt 保留');

  chk(errs.length === 0, '全程无未捕获异常', errs.slice(0, 2).join(' | '));

  /* ---------- 7. 围栏代码块边界（回归：代码块首行不许是 ```） ---------- */
  console.log('\n=== 7. 围栏代码块边界 ===');
  const codeOf = () => {
    const el = host.querySelector('.code-block code');
    return el ? el.textContent : null;
  };

  // 7.1 带语言标记
  await w.Preview.render('```js\nconst a = 1;\nconst b = 2;\n```');
  chk(codeOf() === 'const a = 1;\nconst b = 2;\n',
    '```js 代码块内容 = 纯代码（不含围栏行）', JSON.stringify(codeOf()));
  chk(/language-js/.test(host.querySelector('.code-block code').className), '语言标记落成 language-js');

  // 7.2 不带语言标记
  await w.Preview.render('```\nplain text\n```');
  chk(codeOf() === 'plain text\n', '无语言围栏内容正确', JSON.stringify(codeOf()));

  // 7.3 四反引号围栏（内容里可以有 ```）
  await w.Preview.render('````js\nconst a = 1;\n```\nconsole.log("内层三反引号");\n````');
  chk(codeOf() === 'const a = 1;\n```\nconsole.log("内层三反引号");\n',
    '四反引号围栏：内层三反引号保留为内容', JSON.stringify(codeOf()));

  // 7.4 围栏里演示 markdown（四反引号包三反引号）：绝不能被"还原"逻辑吃掉
  await w.Preview.render('````md\n```js\nconst a = 1;\n```\n````');
  chk(codeOf() === '```js\nconst a = 1;\n```\n',
    '围栏内再出现三反引号：原样保留（不误判）', JSON.stringify(codeOf()));

  // 7.5 缩进 4 空格 / tab 写的围栏（Obsidian 能认，CommonMark 会当缩进代码）
  await w.Preview.render('    ```js\n    const a = 1;\n    ```');
  chk(codeOf() === 'const a = 1;\n', '4 空格缩进的 ```js 还原成真围栏', JSON.stringify(codeOf()));
  await w.Preview.render('\t```js\n\tconst a = 1;\n\t```');
  chk(codeOf() === 'const a = 1;\n', 'tab 缩进的 ```js 还原成真围栏', JSON.stringify(codeOf()));

  // 7.6 行首 BOM
  await w.Preview.render('\uFEFF```js\nconst a = 1;\n```');
  chk(codeOf() === 'const a = 1;\n', '行首 BOM 不影响围栏识别', JSON.stringify(codeOf()));

  // 7.7 普通缩进代码块不受影响
  await w.Preview.render('    indented code\n    second line');
  chk(codeOf() === 'indented code\nsecond line\n', '普通缩进代码块内容不变', JSON.stringify(codeOf()));

  // 7.8 首行永远不是围栏（对上面所有渲染结果的总断言）
  await w.Preview.render('```js\nconst a = 1;\nconst b = 2;\n```');
  chk(!/^[\s`~]*(`{3,}|~{3,})/.test((codeOf() || '').split('\n')[0]),
    '代码块首行不是围栏标记');

  console.log(fail === 0 ? '\nNEW-DOM ALL PASS' : `\n${fail} FAILED`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e); process.exit(2); });
