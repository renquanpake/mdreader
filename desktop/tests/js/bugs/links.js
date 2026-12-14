/* wikilink 边界回归（jsdom，真跑 preview.js；第 8 节真跑 app.js）
 *
 * 目的：把 [[wikilink]] 解析里"预想会出错"的地方全钉成用例。
 *   1 基本形态        [[a]] / 别名 / 锚点 / 别名+锚点 / .md / 空锚点 / #本页
 *   2 畸形            [[]] / [[|x]] / 未闭合 / 多余 ]] / 目标含换行 / 目标含强调
 *   3 嵌套与相邻      [[a]][[b]] / [[a [[b]] c]] / 注释夹在中间 / 外层强调
 *   4 代码内          围栏 / 行内 / 四反引号 / 混合文档
 *   5 转义            \[[a]] / \\[[a]]
 *   6 字符与路径      大小写 / 空格 / 中文 / emoji / # 多个 / \ vs / / 引号
 *   7 重复与自引用    同一目标多次 / 重复 render 不累积 / 200 链接压力
 *   8 断链灰显（app）  .wikilink.new + aria-label，存在性覆盖，点击行为
 *   9 锚点级断链      ——已知限制（BASELINE §7.1），记为 SKIP
 *
 * 与 tests/js/verify-dom.js 的分工：那边测"正常 frontmatter/callout/表格/图片/脚注/围栏"，
 * 这里只测 wikilink 解析的边界，不重复它的 fixture。
 *
 * 跑：
 *   $env:NODE_PATH='D:\temp\mdv\node_modules'
 *   $env:MDREADER_ROOT='D:\temp\mdreader-snapshot-pre'   # 可选，默认就是这个
 *   node tests\js\bugs\links.js
 *
 * 结果语义：
 *   PASS / FAIL      契约级断言，FAIL → exit 1
 *   KNOWN OK         「预想会错且确实错了」的已知缺陷（见 reports/links-frontmatter.md），
 *                     不计入失败，但一旦行为变化（意外通过）会报 KNOWN BAD → exit 1
 *   SKIP             已知限制，只打印不判定
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = process.env.MDREADER_ROOT || 'D:/temp/mdreader-snapshot-pre';
const VENDOR = path.join(ROOT, 'assets/vendor');
const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js'];

let fail = 0, knownBad = 0, passN = 0, knownN = 0, skipN = 0;
const chk = (cond, name, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (extra ? '   ' + extra : ''));
  if (cond) passN++; else fail++;
};
/* 已知缺陷探针：cond 应当为 false（缺陷仍在）。仍未修 → KNOWN OK；忽然站起来了 → KNOWN BAD */
const known = (cond, name, bugId, extra) => {
  if (!cond) {
    console.log('  KNOWN OK   ' + name + '   [' + bugId + ' 未修]' + (extra ? '   ' + extra : ''));
    knownN++;
  } else {
    console.log('  KNOWN BAD  ' + name + '   [' + bugId + ' 疑似已修 → 改成普通断言]' + (extra ? '   ' + extra : ''));
    knownBad++;
  }
};
const skip = (name, why) => { console.log('  SKIP       ' + name + '   [' + why + ']'); skipN++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/* 轮询等待：不同版本 app.js 的 openFile 解析时机不同（有的要等编辑器模块），不写死 sleep */
const waitFor = async (fn, ms = 2000) => {
  const t = Date.now();
  while (Date.now() - t < ms) { if (fn()) return true; await sleep(40); }
  return !!fn();
};

/* ---------- 预览环境（preview.js 单跑） ---------- */
function makePreviewEnv() {
  const dom = new JSDOM('<!doctype html><body><div id="h"></div>', {
    runScripts: 'dangerously', pretendToBeVisual: true,
    url: 'https://mdreader.local/index.html'
  });
  const w = dom.window;
  for (const f of LIBS) w.eval(fs.readFileSync(path.join(VENDOR, f), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'assets/preview.js'), 'utf8'));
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

/* ---------- 整壳环境（index.html + vendor + preview.js + app.js + 假宿主） ---------- */
const VAULT_TREE = [
  { name: 'notes', path: 'notes', isDir: true, mtime: 0 },
  { name: 'target.md', path: 'target.md', isDir: false, mtime: 0 }
];
const EXISTING = { 'notes/src.md': true, 'target.md': true };   // file.read 只认这两个

function makeShellEnv(state) {
  const html = fs.readFileSync(path.join(ROOT, 'assets/index.html'), 'utf8');
  const dom = new JSDOM(html, {
    url: 'https://mdreader.local/index.html', runScripts: 'outside-only', pretendToBeVisual: true
  });
  const w = dom.window;
  const head = w.document.head;
  const orig = head.appendChild.bind(head);
  head.appendChild = (node) => {
    const r = orig(node);
    if (node.tagName === 'SCRIPT') setTimeout(() => node.onerror && node.onerror(), 0);
    else if (node.tagName === 'LINK') setTimeout(() => node.onload && node.onload(), 0);
    return r;
  };
  const errs = [];
  w.addEventListener('error', (e) => errs.push(String(e.message || e)));
  w.addEventListener('unhandledrejection', (e) => errs.push('rejection: ' + String((e.reason && e.reason.message) || e.reason)));

  /* 假宿主：按 cmd 回包 */
  const listeners = [];
  const reply = (msg, data) => listeners.slice().forEach((fn) => fn({ data: Object.assign({ id: msg.id, ok: true }, data) }));
  const reject = (msg, error) => listeners.slice().forEach((fn) => fn({ data: { id: msg.id, ok: false, error: error } }));
  w.chrome = { webview: {
    addEventListener(t, fn) { if (t === 'message') listeners.push(fn); },
    removeEventListener(t, fn) { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
    postMessage(msg) {
      const cmd = msg.cmd;
      if (cmd === 'vault.info') return reply(msg, { data: { root: 'C:/vault', name: 'vault', fileCount: 3, writable: false } });
      if (cmd === 'vault.tree') return reply(msg, { data: VAULT_TREE });
      if (cmd === 'app.config') return reply(msg, { data: {} });
      if (cmd === 'index.stats') return reply(msg, { data: { files: 3, links: 9, broken: state.broken } });
      if (cmd === 'index.tags') return reply(msg, { data: [] });
      if (cmd === 'index.backlinks') return reply(msg, { data: [] });
      if (cmd === 'search') return reply(msg, { data: [] });
      if (cmd === 'file.read') {
        if (!EXISTING[msg.path]) return reject(msg, 'notfound');
        return reply(msg, { data: { path: msg.path, content: state.contents[msg.path] || '', mtime: 1, size: 10 } });
      }
      return reply(msg, { data: {} });
    }
  } };
  for (const f of LIBS) w.eval(fs.readFileSync(path.join(VENDOR, f), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'assets/preview.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ROOT, 'assets/app.js'), 'utf8'));
  return { w, errs };
}

(async () => {
  const t0 = Date.now();
  const { w, host } = makePreviewEnv();
  w.Preview.mount(host, { vaultHost: 'https://vault.local/', basePath: 'x.md' });

  const anchors = () => [...host.querySelectorAll('a[data-wikilink]')];
  const one = async (md) => { await w.Preview.render(md); return anchors(); };
  const attr = (a, n) => (a ? a.getAttribute(n) : null);

  /* ============ 1. 基本形态 ============ */
  console.log('=== 1. 基本形态 ===');
  let a = await one('[[a]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === 'a' && attr(a[0], 'data-file') === 'a'
    && a[0].textContent === 'a', '[[a]] → 一个链接，目标 a', '实际=' + JSON.stringify(a.map((x) => x.outerHTML)));
  chk(a[0] && !a[0].hasAttribute('data-anchor'), '[[a]] 不带 data-anchor');
  chk(a[0] && a[0].classList.contains('wikilink'), '[[a]] 带 .wikilink 类');

  a = await one('[[a|别名]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === 'a' && a[0].textContent === '别名',
    '[[a|别名]] → 目标 a、显示别名');
  chk(!/别名/.test(attr(a[0], 'data-wikilink') || ''), '别名不污染 data-wikilink');

  a = await one('[[a#标题]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === 'a#标题' && attr(a[0], 'data-anchor') === '标题'
    && attr(a[0], 'data-file') === 'a', '[[a#标题]] → 锚点拆进 data-anchor');
  chk(a[0] && a[0].textContent === '标题', '[[a#标题]] 无别名时显示锚点文字');

  a = await one('[[a#标题|别名]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === 'a#标题' && attr(a[0], 'data-anchor') === '标题'
    && a[0].textContent === '别名', '[[a#标题|别名]] → 锚点 + 别名各就各位');

  a = await one('[[a.md]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === 'a.md' && attr(a[0], 'data-file') === 'a.md',
    '[[a.md]] → .md 后缀原样保留（由 app 解析时剥离）');

  a = await one('[[a#]]');
  chk(a.length === 1 && attr(a[0], 'data-file') === 'a' && !a[0].hasAttribute('data-anchor')
    && a[0].textContent === 'a', '[[a#]] → 空锚点不生成 data-anchor，显示文件名');

  a = await one('[[#本页]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === '#本页' && attr(a[0], 'data-file') === ''
    && attr(a[0], 'data-anchor') === '本页', '[[#本页]] → 本页锚点，data-file 为空');

  a = await one('[[a|]]');
  chk(a.length === 1 && a[0].textContent === 'a', '[[a|]] → 空别名回退成目标名');

  a = await one('[[a|b|c]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === 'a' && a[0].textContent === 'b|c',
    '[[a|b|c]] → 只在第一个 | 切分，别名可含 |');

  a = await one('[[ 前导 空格 ]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === '前导 空格', '[[ 目标 ]] 两端空格被裁掉，内部空格保留');

  /* ============ 2. 畸形输入 ============ */
  console.log('\n=== 2. 畸形输入（不许崩，也不许造出空链接）===');
  const malformed = [
    ['[[]]', '空 [[]]'],
    ['[[|x]]', '空目标 [[|x]]'],
    ['[[a', '未闭合 [[a'],
    ['[[a]]]]', '多余括号 [[a]]]]'],
    ['[[a\nb]]', '目标里带换行'],
    ['[[a *b*]]', '目标里带强调'],
    ['[[a]]]>', '结尾多符号']
  ];
  for (const [md, label] of malformed) {
    await w.Preview.render(md);
    const got = host.querySelectorAll('a[data-wikilink]');
    if (label === '多余括号 [[a]]]]' || label === '结尾多符号') {
      chk(got.length === 1, label + ' → 只解析出 1 个链接', '实际=' + got.length);
    } else {
      chk(got.length === 0, label + ' → 不生成链接（保持原文）', '实际=' + got.length);
    }
  }
  await w.Preview.render('[[a]]]]');
  chk(/\]\]/.test(host.textContent), '多余 ]] 作为文本保留，不吞内容', JSON.stringify(host.textContent));
  await w.Preview.render('[[]]');
  chk(host.textContent.indexOf('[[]]') >= 0, '空 [[]] 原文完整显示（不吞括号）', JSON.stringify(host.textContent));

  /* ============ 3. 嵌套与相邻 ============ */
  console.log('\n=== 3. 嵌套与相邻 ===');
  a = await one('[[a]][[b]]');
  chk(a.length === 2 && attr(a[0], 'data-wikilink') === 'a' && attr(a[1], 'data-wikilink') === 'b',
    '相邻 [[a]][[b]] → 两个独立链接，中间不串字');

  a = await one('[[a [[b]] c]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === 'b', '嵌套 [[a [[b]] c]] → 只认内层 b',
    '实际=' + JSON.stringify(a.map((x) => attr(x, 'data-wikilink'))));
  chk(!host.querySelector('a[data-wikilink] a[data-wikilink]'), '嵌套时不会生成 <a> 套 <a>（非法 DOM）');
  chk(/\[\[a /.test(host.textContent) && /c\]\]/.test(host.textContent), '嵌套时外层残留文本仍在，不丢字');

  a = await one('[[a]]<!--注释-->[[b]]');
  chk(a.length === 2, '注释夹在两个链接之间 → 仍是 2 个链接');

  a = await one('***[[a]]***');
  chk(a.length === 1 && a[0].parentNode && /^(EM|STRONG)$/.test(a[0].parentNode.tagName),
    '外层强调 ***[[a]]*** → 链接嵌在强调里');

  /* ============ 4. 代码内 ============ */
  console.log('\n=== 4. 代码块 / 行内代码内不得变成链接 ===');
  await w.Preview.render('```\n[[a]]\n```');
  chk(host.querySelectorAll('a[data-wikilink]').length === 0, '围栏代码块里的 [[a]] 不渲染成链接');
  chk(/\[\[a\]\]/.test((host.querySelector('.code-block code') || {}).textContent || ''),
    '围栏代码块里的 [[a]] 原样留在 <code> 里');

  await w.Preview.render('`[[a]]`');
  chk(host.querySelectorAll('a[data-wikilink]').length === 0, '行内代码里的 [[a]] 不渲染成链接');
  chk(/\[\[a\]\]/.test((host.querySelector('code') || {}).textContent || ''), '行内代码内容完整');

  await w.Preview.render('````md\n```\n[[a]]\n```\n````');
  chk(host.querySelectorAll('a[data-wikilink]').length === 0, '四反引号围栏内（演示用）也不出链接');

  await w.Preview.render('正文 [[a]]\n\n```\n[[b]]\n```\n\n`[[c]]` 结束');
  const mix = host.querySelectorAll('a[data-wikilink]');
  chk(mix.length === 1 && attr(mix[0], 'data-wikilink') === 'a', '混合文档：只有正文那个变成链接',
    '实际=' + JSON.stringify([...mix].map((x) => attr(x, 'data-wikilink'))));

  /* ============ 5. 转义 ============ */
  console.log('\n=== 5. 转义 ===');
  a = await one('\\[[a]]');
  chk(a.length === 0, '\\[[a]] 保持字面（不生成链接）',
    '实际=' + JSON.stringify(a.map((x) => attr(x, 'data-wikilink'))));
  chk(host.textContent.indexOf('[[') >= 0, '\\[[a]] 保留可见的 [[',
    JSON.stringify(host.textContent));

  a = await one('\\\\[[a]]');
  chk(a.length === 1, '\\\\[[a]]（转义的反斜杠 + 真链接）→ 仍生成链接');
  chk((host.textContent || '').indexOf('\\') === 0, '\\\\[[a]] 前面留一个反斜杠', JSON.stringify(host.textContent));

  /* ============ 6. 字符与路径 ============ */
  console.log('\n=== 6. 大小写 / 空格 / 中文 / emoji / # / 路径分隔符 ===');
  a = await one('[[A]] 和 [[a]]');
  chk(a.length === 2 && attr(a[0], 'data-wikilink') === 'A' && attr(a[1], 'data-wikilink') === 'a',
    '大小写不同视为不同目标（data-wikilink 原样保留）');

  a = await one('[[ 带 空格 的 中文 文件名 ]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === '带 空格 的 中文 文件名', '中文 + 内部空格目标');

  a = await one('[[🚀 火箭 🛰]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === '🚀 火箭 🛰', 'emoji 目标原样保留');

  a = await one('[[目录/子目录/文件]]');
  chk(attr(a[0], 'data-wikilink') === '目录/子目录/文件', 'POSIX 分隔符路径原样（不转义、不截断）');

  a = await one('[[目录\\子目录\\文件]]');
  chk(attr(a[0], 'data-wikilink') === '目录\\子目录\\文件', 'Windows 反斜杠路径原样进 data-wikilink（app 负责归一）');

  a = await one('[[a#b#c]]');
  chk(attr(a[0], 'data-file') === 'a' && attr(a[0], 'data-anchor') === 'b#c',
    '多个 # → 只按第一个切（文件名 a、锚点 b#c）');

  a = await one('[[a"b]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === 'a"b', '目标含双引号 → 属性正确转义、取回仍是 a"b');

  a = await one('# 标题里的 [[a]]');
  chk(a.length === 1, '标题里的 wikilink 也渲染');
  a = await one('| A | B |\n|---|---|\n| [[a]] | x |');
  chk(a.length === 1, '表格单元格里的 wikilink 也渲染');
  a = await one('- [[a]]\n- [[b]]');
  chk(a.length === 2, '列表里的 wikilink 也渲染');

  /* ============ 7. 重复 / 自引用 / 压力 ============ */
  console.log('\n=== 7. 重复、自引用、循环、压力 ===');
  a = await one('[[a]] [[a]] [[a|a2]] [[a#h]]');
  chk(a.length === 4, '同一目标出现 4 次 → 4 个独立链接（不合并、不去重）');
  chk(a.filter((x) => x.textContent === 'a2').length === 1, '同目标不同别名各自保留');

  a = await one('[[notes/x.md]]');
  chk(a.length === 1 && attr(a[0], 'data-wikilink') === 'notes/x.md', '自链接（指向当前文件）正常渲染、不报错');

  await w.Preview.render('[[a]]');
  await w.Preview.render('[[a]]');
  chk(host.querySelectorAll('a[data-wikilink]').length === 1, '连续两次 render 同一内容 → 不累积（DOM 被重置）');

  const many = ('[[n]] ').repeat(200);
  const t1 = Date.now();
  await w.Preview.render(many);
  const n200 = host.querySelectorAll('a[data-wikilink]').length;
  chk(n200 === 200, '200 个 [[n]] → 200 个链接', '实际=' + n200);
  chk(Date.now() - t1 < 3000, '200 个链接渲染 < 3s', (Date.now() - t1) + 'ms');

  const tPrev = Date.now();
  console.log('  （preview 段耗时 ' + (Date.now() - t0) + 'ms）');

  /* ============ 8. 断链灰显（app 级，真跑 app.js） ============ */
  console.log('\n=== 8. 断链灰显 .wikilink.new + aria-label ===');
  const shellState = {
    broken: [
      { from: 'notes/src.md', target: '不存在' },
      { from: 'notes/src.md', target: 'dir/other' },
      { from: 'notes/src.md', target: 'target' },      // 索引说断，但树里有 target.md → 不许误灰
      { from: 'notes/src.md', target: ' 不存在 ' }      // 带空格的同一目标
    ],
    contents: {
      'notes/src.md': [
        '[[不存在]]',
        '[[不存在|别名]]',
        '[[target]]',
        '[[target.md]]',
        '[[dir/other]]',
        '[[notes/src.md]]',
        '[[target#不存在的标题]]'
      ].join('\n'),
      'target.md': '# 目标\n\n[[notes/src.md]]'
    }
  };
  const env = makeShellEnv(shellState);
  const sw = env.w, sd = sw.document;
  await waitFor(() => !!sw.mdreaderShell, 2000);
  chk(!!sw.mdreaderShell, 'app.js 启动');
  chk(sw.mdreaderShell && sw.mdreaderShell.state.previewReady === true, '预览接管成功（previewReady）');

  /* 不 await openFile：有的版本它会一直等编辑器模块，但预览/断链标注已经跑完 */
  sw.mdreaderShell.openFile('notes/src.md');
  const rendered = await waitFor(() => sd.querySelectorAll('#preview-host a[data-wikilink]').length >= 7, 3000);
  chk(rendered, '打开 notes/src.md 后 7 个 wikilink 全部渲染', '实际=' + sd.querySelectorAll('#preview-host a[data-wikilink]').length);

  const byText = {};
  [...sd.querySelectorAll('#preview-host a[data-wikilink]')].forEach((el) => {
    const key = el.getAttribute('data-wikilink');
    (byText[key] = byText[key] || []).push(el);
  });
  const clsOf = (k, i) => {
    const el = (byText[k] || [])[i || 0];
    return el ? el.className : '<缺失>';
  };
  const ariaOf = (k, i) => {
    const el = (byText[k] || [])[i || 0];
    return el ? el.getAttribute('aria-label') : null;
  };

  chk(!!byText['不存在'], '渲染出 [[不存在]] 链接');
  chk(/\bnew\b/.test(clsOf('不存在')), '断链 [[不存在]] 加 .wikilink.new', clsOf('不存在'));
  chk(!!ariaOf('不存在') && /不存在/.test(ariaOf('不存在')), '断链带 aria-label（且含链接文字）',
    JSON.stringify(ariaOf('不存在')));

  const aliased = (byText['不存在'] || []).filter((el) => el.textContent === '别名')[0];
  chk(aliased && /\bnew\b/.test(aliased.className), '断链的别名形态同样灰显（[[不存在|别名]]）');
  chk(aliased && !!aliased.getAttribute('aria-label'), '断链别名形态也有 aria-label', JSON.stringify(aliased && aliased.getAttribute('aria-label')));

  chk(!/\bnew\b/.test(clsOf('target')), '索引报断但文件存在（[[target]] + target.md）→ 不灰显（防误灰）');
  chk(ariaOf('target') === null, '存在的链接不带 aria-label', JSON.stringify(ariaOf('target')));
  chk(!/\bnew\b/.test(clsOf('target.md')), '带后缀 [[target.md]] 且文件存在 → 不灰显');
  chk(/\bnew\b/.test(clsOf('dir/other')), '路径形态断链 [[dir/other]] 灰显');
  chk(!/\bnew\b/.test(clsOf('notes/src.md')), '自链接 [[notes/src.md]] 不灰显');

  /* 锚点级断链：文件在、标题不在 */
  const anchorLink = byText['target#不存在的标题'] && byText['target#不存在的标题'][0];
  chk(!!anchorLink && anchorLink.getAttribute('data-anchor') === '不存在的标题', '锚点链接拆出了 data-anchor');
  skip('锚点级断链（[[target#不存在的标题]] 不灰显）',
    'BASELINE §7.1 已知限制：断链判定只到文件粒度 → 记 S4，见报告 L-003');

  /* 点击行为：存在的链接 → 开第二个标签；断链 → 只提示，不开标签 */
  const tabs = () => sw.mdreaderShell.state.tabs.map((t) => t.path);
  const beforeTabs = tabs().slice();
  const deadEl = (byText['不存在'] || [])[0];
  if (deadEl) deadEl.click();
  await waitFor(() => /找不到链接目标/.test(sd.getElementById('status').textContent || ''), 1200);
  chk(tabs().length === beforeTabs.length, '点断链不凭空开标签（只提示）', JSON.stringify(tabs()));
  chk(/找不到链接目标/.test(sd.getElementById('status').textContent || ''), '点断链给出「找不到链接目标」提示',
    JSON.stringify(sd.getElementById('status').textContent));

  const selfEl = (byText['notes/src.md'] || [])[0];
  if (selfEl) selfEl.click();
  await waitFor(() => sw.mdreaderShell.state.active && sw.mdreaderShell.state.active.path === 'notes/src.md', 1500);
  chk(tabs().filter((p) => p === 'notes/src.md').length === 1, '点自链接 → 不重复开同一文件', JSON.stringify(tabs()));
  chk(sw.mdreaderShell.state.active && sw.mdreaderShell.state.active.path === 'notes/src.md',
    '点自链接后活动标签仍是自身', sw.mdreaderShell.state.active && sw.mdreaderShell.state.active.path);

  /* 自链接点击后 DOM 会重渲染，旧元素已脱离文档 → 用实时选择器重取 */
  const liveEl2q = [...sd.querySelectorAll('#preview-host a[data-wikilink="target"]')][0];
  if (liveEl2q) liveEl2q.click();
  await waitFor(() => tabs().indexOf('target.md') >= 0 && sw.mdreaderShell.state.active
    && sw.mdreaderShell.state.active.path === 'target.md', 2000);
  chk(tabs().indexOf('target.md') >= 0, '点存在的 [[target]] → 打开 target.md', JSON.stringify(tabs()));

  /* 从 target.md 里点回 [[notes/src.md]]，再点回去：验证不会陷入循环/报错 */
  const backEl = [...sd.querySelectorAll('#preview-host a[data-wikilink="notes/src.md"]')][0];
  if (backEl) backEl.click();
  await waitFor(() => sw.mdreaderShell.state.active && sw.mdreaderShell.state.active.path === 'notes/src.md', 2000);
  chk(sw.mdreaderShell.state.active && sw.mdreaderShell.state.active.path === 'notes/src.md',
    'target.md 里的 [[notes/src.md]] 点回来 → 活动标签切回 src',
    sw.mdreaderShell.state.active && sw.mdreaderShell.state.active.path);
  const liveEl2 = [...sd.querySelectorAll('#preview-host a[data-wikilink="target"]')][0];
  if (liveEl2) liveEl2.click();
  await waitFor(() => sw.mdreaderShell.state.active && sw.mdreaderShell.state.active.path === 'target.md', 2000);
  chk(tabs().length === 2, 'A→B→A→B 往返后标签数仍是 2（无循环爆炸）', JSON.stringify(tabs()));
  chk(env.errs.length === 0, 'app 级全程无未捕获异常', env.errs.slice(0, 2).join(' | '));

  console.log('\n总计 ' + (passN + fail + knownN + knownBad) + ' 条：PASS ' + passN +
    ' / FAIL ' + fail + ' / KNOWN OK ' + knownN + ' / KNOWN BAD ' + knownBad + ' / SKIP ' + skipN +
    '，总耗时 ' + (Date.now() - t0) + 'ms');
  const bad = fail + knownBad;
  console.log(bad === 0 ? 'LINKS ALL PASS' : bad + ' 条需要处理（FAIL/KNOWN BAD）');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error('异常:', e && e.stack || e); process.exit(2); });
