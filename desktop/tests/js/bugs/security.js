/* bugs/security.js — 前端安全的对抗性测试（jsdom，真跑 app.js / preview.js）
 *
 * 覆盖：
 *   1. 静态审计：不存在 eval / new Function；用户内容不得未经消毒进 innerHTML
 *   2. frontmatter 键名 __proto__ / constructor / prototype 不得污染 Object.prototype
 *   3. 搜索 / 命令面板 / 树 的文件名与标题注入 <img onerror> 不得执行、不得变节点
 *   4. 端到端：打开恶意 md，预览 DOM 里不出现危险节点/属性
 *   5. localStorage 抛异常时启动不崩
 *   6. window.api 收到畸形回包（null / 非对象 / 循环引用）不崩
 *
 * 运行：$env:NODE_PATH='D:\temp\mdv\node_modules'; node tests\js\bugs\security.js
 * ROOT 可用环境变量覆盖（默认产品快照 D:\temp\mdreader-snapshot-pre）。
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const SNAPSHOT = 'D:/temp/mdreader-snapshot-pre';
const ROOT = (process.env.ROOT || (fs.existsSync(SNAPSHOT + '/assets/app.js') ? SNAPSHOT : 'D:/mdreader')).replace(/\\/g, '/');
const ASSETS = ROOT + '/assets';
const VENDOR = ASSETS + '/vendor';
const SRC = {
  app: fs.readFileSync(ASSETS + '/app.js', 'utf8'),
  editor: fs.readFileSync(ASSETS + '/editor.js', 'utf8'),
  preview: fs.readFileSync(ASSETS + '/preview.js', 'utf8')
};
const HTML = fs.readFileSync(ASSETS + '/index.html', 'utf8').replace(/<script[\s\S]*?<\/script>/gi, '');
const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js'];

let fail = 0;
const chk = (c, n, extra) => {
  console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : ''));
  if (!c) fail++;
};
const tick = (ms) => new Promise(r => setTimeout(r, ms || 0));

/* 把未处理的 Promise 拒绝收集起来（Node 15+ 默认会直接终止进程，先接管） */
const REJ = [];
process.on('unhandledRejection', e => { REJ.push(String((e && e.message) || e)); });
const rejMark = () => REJ.length;
const rejSince = (n) => REJ.slice(n);

const EVIL = '<img src=x onerror="window.__x=1"><script>window.__x=2</script>';
const EVIL_MD = [
  '# 标题', '', '正文一段。', '',
  '<img src=x onerror="window.__x=1">',
  '<script>window.__x=2</script>',
  '<iframe src="javascript:window.__x=3"></iframe>',
  '<a href="javascript:window.__x=4">链接</a>',
  '<div onclick="window.__x=5">点击</div>',
  '<details open ontoggle="window.__x=6"><summary>s</summary>b</details>'
].join('\n');

/* 启动一个壳层实例；reply(msg) 决定宿主怎么回包 */
function makeApp(opts) {
  opts = opts || {};
  const dom = new JSDOM(HTML, {
    runScripts: 'outside-only', pretendToBeVisual: true, url: 'https://mdreader.local/index.html'
  });
  const w = dom.window;
  const errors = [];

  if (opts.realPreview) {
    for (const f of LIBS) w.eval(fs.readFileSync(path.join(VENDOR, f), 'utf8'));
    w.eval(SRC.preview);
    const head = w.document.head;
    const orig = head.appendChild.bind(head);
    head.appendChild = (node) => {
      const r = orig(node);
      if (node.tagName === 'SCRIPT') setTimeout(() => node.onerror && node.onerror(), 0);
      else if (node.tagName === 'LINK') setTimeout(() => node.onload && node.onload(), 0);
      return r;
    };
  } else {
    w.Preview = {
      mount() {}, render() { return Promise.resolve(); }, setTheme() {},
      configure() {}, setBasePath() {}
    };
  }
  w.Editor = {
    mount() { return true; }, load() {}, getValue() { return ''; }, focus() {},
    setTheme() {}, setReadOnly() {}, destroy() {}, path() { return ''; }, gotoLine() {},
    onWikilinkClick() {}, onDropImage() {}, onLargeFile() {}
  };

  if (opts.storageThrows) {
    Object.defineProperty(w, 'localStorage', {
      configurable: true,
      get() { throw new Error('storage denied'); }
    });
  }

  const listeners = [];
  w.chrome = {
    webview: {
      addEventListener(t, f) { listeners.push(f); },
      postMessage(msg) {
        setTimeout(() => {
          let reply;
          try { reply = opts.reply(msg); } catch (e) { reply = { id: msg.id, ok: false, error: 'host-throw' }; }
          listeners.forEach(f => f({ data: reply }));
        }, 0);
      }
    }
  };
  w.addEventListener('error', e => errors.push(String(e.message || e)));
  w.eval(SRC.app);
  return { w, dom, listeners, errors, rejMark: rejMark() };
}

function baseReply(msg) {
  switch (msg.cmd) {
    case 'vault.info': return { id: msg.id, ok: true, data: { root: 'C:/v', name: 'v', fileCount: 1, writable: false } };
    case 'app.config': return { id: msg.id, ok: true, data: {} };
    case 'vault.tree': return { id: msg.id, ok: true, data: [{ name: 'a.md', path: 'a.md', isDir: false, mtime: 1 }] };
    case 'index.stats': return { id: msg.id, ok: true, data: { broken: [] } };
    case 'file.read': return { id: msg.id, ok: true, data: { path: 'a.md', content: '# 正常', mtime: 1, size: 6 } };
    case 'search': return { id: msg.id, ok: true, data: [{ path: 'a.md', title: 'a', matches: [{ line: 1, text: 'x' }] }] };
    default: return { id: msg.id, ok: true, data: [] };
  }
}

function openSearchTab(w) {
  const tab = w.document.querySelector('#sidebar-tabs .stab[data-tab="search"]');
  if (!tab) return null;
  tab.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  return w.document.getElementById('search-input');
}

async function typeSearch(w, text) {
  const input = openSearchTab(w);
  if (!input) return null;
  await tick(30);
  input.value = text;
  input.dispatchEvent(new w.Event('input', { bubbles: true }));
  await tick(700);                 // 300ms 防抖 + 一次 IPC 往返
  return input;
}

const badNodesIn = (root) => {
  const tagHits = [...root.querySelectorAll('script,iframe,object,embed,link,meta,base,style')].map(e => e.tagName);
  const onHits = [];
  root.querySelectorAll('*').forEach(el => {
    for (const a of el.attributes) if (/^on/i.test(a.name)) onHits.push(el.tagName + '@' + a.name);
  });
  return { tagHits, onHits };
};

(async () => {
  console.log('目标产品: ' + ROOT);

  /* ================= 1. 静态审计 ================= */
  console.log('\n=== 1. 静态审计（eval / new Function / innerHTML） ===');

  const evalHits = [], fnHits = [];
  for (const [name, src] of Object.entries(SRC)) {
    if (/(^|[^\w.$])eval\s*\(/.test(src)) evalHits.push(name);
    if (/new\s+Function\s*\(/.test(src) || /(^|[^\w.$])Function\s*\(\s*['"]/.test(src)) fnHits.push(name);
  }
  chk(evalHits.length === 0, '不存在 eval(...) 处理用户内容', evalHits.join(','));
  chk(fnHits.length === 0, '不存在 new Function(...) 处理用户内容', fnHits.join(','));

  const appSinks = SRC.app.match(/\.innerHTML\s*=\s*[^;]+/g) || [];
  chk(appSinks.length === 0, 'app.js 零 innerHTML 赋值（全走 textContent / createElement）', '实际=' + appSinks.length);

  const editorSinks = SRC.editor.match(/\.innerHTML\s*=\s*[^;]+/g) || [];
  chk(editorSinks.every(s => /\.innerHTML\s*=\s*(''|"")\s*$/.test(s)),
    'editor.js 的 innerHTML 只用于清空', JSON.stringify(editorSinks));

  chk(/S\.root\.innerHTML\s*=\s*fmHtml\s*\+\s*sanitizeHtml\(html\)/.test(SRC.preview),
    'preview.js 正文落 DOM 前必过 sanitizeHtml(html)');
  chk(/body\s*=\s*S\.md\s*\?\s*sanitizeHtml\(S\.md\.renderInline\(/.test(SRC.preview),
    '脚注正文（第二处 innerHTML 汇）先消毒再拼');
  const previewSinks = SRC.preview.match(/\.innerHTML\s*=\s*[^;]+/g) || [];
  chk(previewSinks.length > 0 && previewSinks.length <= 12, 'preview.js innerHTML 汇数量受控（改动需人工复核）', '实际=' + previewSinks.length);

  /* ================= 2. frontmatter 原型污染 ================= */
  console.log('\n=== 2. frontmatter 键名不得污染 Object.prototype ===');
  {
    const app = makeApp({ realPreview: true, reply: baseReply });
    await tick(250);
    const host = app.w.document.getElementById('preview-host');
    const docs = [
      '---\n__proto__: {polluted: true}\nconstructor: x\nprototype: y\n---\n\n正文',
      '---\n__proto__:\n  polluted: true\n---\n\n正文',
      '---\ntags: [__proto__, constructor, prototype]\n---\n\n正文'
    ];
    for (const md of docs) {
      await app.w.Preview.render(md);
      await tick(30);
    }
    const clean = ({}).polluted === undefined &&
      Object.prototype.polluted === undefined &&
      typeof ({}).toString === 'function' &&
      typeof Object.prototype.hasOwnProperty === 'function' &&
      JSON.stringify({ a: 1 }) === '{"a":1}';
    chk(clean, 'Object.prototype 未被污染（polluted/toString 完好）',
      'prototype.polluted=' + String(Object.prototype.polluted));
    chk(typeof app.w.api === 'function', 'window.api 未被 DOM/原型链替换');
    chk(!!host.querySelector('.frontmatter') || !!host.querySelector('.md-body'), 'frontmatter 文档正常渲染，无异常');
    const errs = app.errors.concat(rejSince(app.rejMark));
    chk(errs.length === 0, '原型类键名不触发异常', errs.slice(0, 2).join(' | '));
  }

  /* ================= 3. 搜索 / 命令面板 / 树 注入 ================= */
  console.log('\n=== 3. 文件名/标题注入 <img onerror> ===');
  {
    const app = makeApp({
      reply: (m) => {
        if (m.cmd === 'search') {
          return { id: m.id, ok: true, data: [{ path: EVIL + '.md', title: EVIL, matches: [{ line: 1, text: EVIL }] }] };
        }
        if (m.cmd === 'vault.tree') {
          return { id: m.id, ok: true, data: [{ name: EVIL + '.md', path: EVIL + '.md', isDir: false, mtime: 1 }] };
        }
        return baseReply(m);
      }
    });
    await tick(300);
    const w = app.w;

    /* 3.1 树 */
    const tree = w.document.querySelector('.tree-name');
    chk(!!tree && tree.textContent.indexOf('<img') === 0, '树上文件名按纯文本显示（不是节点）',
      tree ? JSON.stringify(tree.textContent.slice(0, 30)) : '无 tree');
    chk(w.document.querySelectorAll('#sidebar-body img, #sidebar-body script').length === 0,
      '树里没有生成 img/script 元素');

    /* 3.2 搜索结果 */
    await typeSearch(w, 'x');
    const results = w.document.querySelector('.search-results');
    chk(!!results && results.textContent.indexOf('<img') >= 0, '搜索标题/正文按纯文本显示',
      results ? JSON.stringify(results.textContent.slice(0, 40)) : '无结果');
    const bad1 = badNodesIn(results || w.document.createElement('div'));
    chk(bad1.tagHits.length === 0 && bad1.onHits.length === 0, '搜索结果无危险节点/属性',
      JSON.stringify(bad1));

    /* 3.3 命令面板 */
    w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true }));
    await tick(500);
    const pal = w.document.getElementById('palette-list');
    chk(!!pal && pal.textContent.indexOf('<img') >= 0, '命令面板文件名按纯文本显示',
      pal ? JSON.stringify(pal.textContent.slice(-60)) : '无面板');
    const bad2 = badNodesIn(pal || w.document.createElement('div'));
    chk(bad2.tagHits.length === 0 && bad2.onHits.length === 0, '命令面板无危险节点/属性', JSON.stringify(bad2));

    chk(w.__x === undefined, '全程未执行注入脚本（window.__x 未定义）');
  }

  /* ================= 4. 端到端：打开恶意文件 ================= */
  console.log('\n=== 4. 端到端：打开恶意 md，预览不产生危险节点 ===');
  {
    const app = makeApp({
      realPreview: true,
      reply: (m) => {
        if (m.cmd === 'vault.tree') {
          return { id: m.id, ok: true, data: [{ name: 'evil.md', path: 'evil.md', isDir: false, mtime: 1 }] };
        }
        if (m.cmd === 'file.read') {
          return { id: m.id, ok: true, data: { path: 'evil.md', content: EVIL_MD, mtime: 1, size: EVIL_MD.length } };
        }
        return baseReply(m);
      }
    });
    await tick(300);
    const w = app.w;
    const row = w.document.querySelector('.tree-row');
    chk(!!row, '树里能点开文件');
    if (row) row.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    await tick(900);
    const host = w.document.getElementById('preview-host');
    const bad = badNodesIn(host);
    chk(bad.tagHits.length === 0, '预览里没有 script/iframe/object/embed/link/meta/base/style', bad.tagHits.join(','));
    chk(bad.onHits.length === 0, '预览里没有 on* 属性', bad.onHits.join(','));
    chk(!/javascript:/i.test(host.innerHTML), '预览 HTML 里没有 javascript:');
    chk(/正文一段/.test(host.textContent), '正文仍然渲染出来');
    chk(w.__x === undefined, '注入脚本未执行（window.__x 未定义）');
    chk(!!host.querySelector('.md-body'), '渲染进入 .md-body');
  }

  /* ================= 5. localStorage 抛异常 ================= */
  console.log('\n=== 5. localStorage 抛异常时启动不崩 ===');
  {
    const app = makeApp({ storageThrows: true, reply: baseReply });
    await tick(350);
    chk(app.w.document.querySelectorAll('.tree-row').length > 0, '树正常渲染（启动完成）');
    const errs = app.errors.concat(rejSince(app.rejMark));
    chk(errs.length === 0, '无未捕获异常 / 未处理拒绝', errs.slice(0, 2).join(' | '));
    chk(!!app.w.document.documentElement.dataset.theme, '主题仍被设上（降级可用）',
      app.w.document.documentElement.dataset.theme);
  }

  /* ================= 6. 畸形回包 ================= */
  console.log('\n=== 6. window.api 畸形回包 ===');

  {
    const app = makeApp({ reply: baseReply });
    await tick(250);
    const circ = {}; circ.self = circ;
    let threw = null;
    try {
      for (const d of [null, 42, 'str', { id: 'x' }, { id: 999, ok: true, data: circ }, circ]) {
        app.listeners.forEach(f => f({ data: d }));
      }
      app.listeners.forEach(f => f(null));
      app.listeners.forEach(f => f());
    } catch (e) { threw = e.message; }
    chk(threw === null, '消息层：null/数字/字符串/循环引用事件不抛异常', threw || '');
    const r = await app.w.api('vault.info', {});
    chk(r && r.ok === true, '畸形消息之后正常 api 仍能 resolve', JSON.stringify(r && r.ok));
  }

  {
    const app = makeApp({ reply: (m) => m.cmd === 'app.config' ? { id: m.id, ok: true, data: null } : baseReply(m) });
    await tick(350);
    chk(app.w.document.querySelectorAll('.tree-row').length > 0, 'app.config 回 null：启动继续');
    chk(rejSince(app.rejMark).length === 0, 'app.config 回 null：无未处理拒绝');
  }

  /* 6.1 非对象 / 循环引用：vault.tree */
  for (const [label, data] of [
    ['{}（非数组）', {}],
    ['循环引用对象', (() => { const c = { dir: '' }; c.self = c; return c; })()]
  ]) {
    const app = makeApp({ reply: (m) => m.cmd === 'vault.tree' ? { id: m.id, ok: true, data } : baseReply(m) });
    await tick(400);
    const rej = rejSince(app.rejMark);
    const shown = app.w.document.querySelectorAll('.tree-err').length > 0 ||
      app.w.document.querySelectorAll('.tree-row').length > 0;
    chk(rej.length === 0 && shown, 'vault.tree 回 ' + label + '：不崩（有降级提示）',
      rej.length ? rej[0] : '（侧栏无任何提示，仅空列表）');
    chk(rej.length === 0, 'vault.tree 回 ' + label + '：无未处理拒绝', rej.slice(0, 1).join(''));
  }

  /* 6.2 非数组 / 数组含 null：search */
  for (const [label, data] of [
    ['字符串', 'garbage'],
    ['[null]', [null]],
    ['{}（非数组）', {}]
  ]) {
    const app = makeApp({ reply: (m) => m.cmd === 'search' ? { id: m.id, ok: true, data } : baseReply(m) });
    await tick(300);
    await typeSearch(app.w, 'x');
    const rej = rejSince(app.rejMark);
    const meta = app.w.document.querySelector('.search-meta');
    const metaText = meta ? meta.textContent : '';
    chk(rej.length === 0, 'search 回 ' + label + '：无未处理拒绝', rej.slice(0, 1).join(''));
    chk(rej.length === 0 && /没有匹配结果|搜索失败/.test(metaText),
      'search 回 ' + label + '：有可见降级提示', '实际 meta=' + JSON.stringify(metaText));
  }

  console.log('\n目标: ' + ROOT);
  console.log(fail === 0 ? '\nSECURITY ALL PASS' : `\nSECURITY: ${fail} FAILED`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e); process.exit(2); });
