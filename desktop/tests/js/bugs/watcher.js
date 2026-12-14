/* 文件监听（vault.changed）headless 验证
 *
 * 被测产品：D:/temp/mdreader-snapshot-pre（可用 MDREADER_ROOT 覆盖）
 * 手法：直接向 window 派发宿主 message（{id:0, ok:true, event:'vault.changed', data:{...}}），
 *       与 Bridge.cs 的 Push() 载荷逐字段一致。
 *
 * 断言清单：
 *   1  kind=changed 且是当前文件、非自己保存 → 内容刷新
 *   2  自己刚保存的 changed 被回声抑制：不重载、不跳滚动
 *   3  kind=created / deleted / renamed 对树的更新
 *   4  活动文件被删除 → 标签关闭，不得继续显示可编辑旧内容
 *   5  后台文件变更不影响当前标签滚动位置
 *
 * 跑法：
 *   $env:NODE_PATH='D:\temp\mdv\node_modules'; node tests\js\bugs\watcher.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { JSDOM } = require('jsdom');

const ROOT = process.env.MDREADER_ROOT || 'D:/temp/mdreader-snapshot-pre';
const ASSETS = path.join(ROOT, 'assets');

let fail = 0;
let total = 0;
const chk = (cond, name, extra) => {
  total++;
  if (!cond) fail++;
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (extra ? '   ' + extra : ''));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const section = (t) => console.log('\n=== ' + t + ' ===');

function polyfill(w) {
  const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() { return {}; } });
  const rects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
  [w.Node, w.Text, w.Element, w.DocumentFragment, w.Range, w.Text.prototype, w.Range.prototype]
    .forEach((C) => { try { C.getClientRects = rects; C.getBoundingClientRect = rect; } catch (e) { /* 忽略 */ } });
  if (!w.Element.prototype.scrollIntoView) w.Element.prototype.scrollIntoView = function () {};
}

function makeHost(w, files) {
  const store = new Map();
  let clock = 1700000000000;
  Object.keys(files).forEach((p) => { store.set(p, { content: files[p], mtime: ++clock }); });

  const listeners = [];
  const writes = [];
  const treeRequests = [];

  const host = {
    writes: writes,
    treeRequests: treeRequests,
    store: store,
    /* 宿主时钟前进一格，模拟磁盘 mtime 变化 */
    touch(p, content) {
      const f = store.get(p);
      if (!f) return null;
      if (content != null) f.content = content;
      f.mtime = ++clock;
      return f;
    },
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    removeEventListener(type, fn) {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    postMessage(msg) { setTimeout(() => handle(msg), 0); },
    /* 宿主 push：完全照 Bridge.cs 的 { id:0, ok:true, event, data } 形状 */
    push(event, data) {
      listeners.slice().forEach((fn) => fn({ data: { id: 0, ok: true, event: event, data: data } }));
    },
  };

  function send(id, payload) {
    listeners.slice().forEach((fn) => fn({ data: Object.assign({ id: id, ok: true }, payload) }));
  }
  function sendFail(id, error, extra) {
    listeners.slice().forEach((fn) => fn({ data: Object.assign({ id: id, ok: false, error: error }, extra || {}) }));
  }

  function tree(dir) {
    const prefix = dir ? String(dir).replace(/\/$/, '') + '/' : '';
    const out = [];
    const seen = {};
    store.forEach((v, p) => {
      if (p.indexOf(prefix) !== 0) return;
      const rest = p.slice(prefix.length);
      const i = rest.indexOf('/');
      if (i < 0) out.push({ name: rest, path: p, isDir: false, mtime: v.mtime });
      else {
        const name = rest.slice(0, i);
        if (seen[name]) return;
        seen[name] = 1;
        out.push({ name: name, path: prefix + name, isDir: true, mtime: 0 });
      }
    });
    return out;
  }

  function handle(msg) {
    const id = msg.id;
    switch (msg.cmd) {
      case 'vault.info':
        send(id, { data: { root: 'C:/vault', name: 'vault', fileCount: store.size, writable: true } });
        return;
      case 'vault.tree': {
        const dir = msg.dir || '';
        treeRequests.push(dir);
        send(id, { data: tree(dir) });
        return;
      }
      case 'file.read': {
        const f = store.get(msg.path);
        if (!f) { sendFail(id, 'notfound'); return; }
        send(id, { data: { path: msg.path, content: f.content, mtime: f.mtime, size: f.content.length } });
        return;
      }
      case 'file.write': {
        const f = store.get(msg.path);
        if (!f) { sendFail(id, 'notfound'); return; }
        if (msg.baseMtime != null && msg.baseMtime !== f.mtime) {
          sendFail(id, 'conflict', { data: { diskMtime: f.mtime } });
          return;
        }
        f.content = String(msg.content == null ? '' : msg.content);
        f.mtime = ++clock;
        writes.push({ path: msg.path, content: f.content, mtime: f.mtime });
        send(id, { data: { path: msg.path, mtime: f.mtime } });
        return;
      }
      case 'file.create':
        store.set(msg.path, { content: msg.content || '', mtime: ++clock });
        send(id, { data: { path: msg.path } });
        return;
      case 'file.delete':
        store.delete(msg.path);
        send(id, { data: { trashed: true } });
        return;
      case 'app.config': send(id, { data: {} }); return;
      case 'index.backlinks': send(id, { data: [] }); return;
      case 'index.tags': send(id, { data: [] }); return;
      case 'index.stats': send(id, { data: { files: store.size, links: 0, broken: [] } }); return;
      case 'search': send(id, { data: [] }); return;
      case 'app.setWritable': send(id, { data: { writable: msg.enabled !== false } }); return;
      default: send(id, { data: {} });
    }
  }

  w.chrome = { webview: host };
  return host;
}

const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js', path.join('codemirror', 'cm.js')];

function boot(files) {
  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  const dom = new JSDOM(html, {
    url: 'https://mdreader.local/index.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  polyfill(w);

  const head = w.document.head;
  const origAppend = head.appendChild.bind(head);
  head.appendChild = (node) => {
    const r = origAppend(node);
    if (node.tagName === 'SCRIPT') setTimeout(() => node.onerror && node.onerror(), 0);
    else if (node.tagName === 'LINK') setTimeout(() => node.onload && node.onload(), 0);
    return r;
  };

  const host = makeHost(w, files);
  for (const f of LIBS) w.eval(fs.readFileSync(path.join(ASSETS, 'vendor', f), 'utf8'));
  w.eval(fs.readFileSync(path.join(ASSETS, 'preview.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ASSETS, 'editor.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(ASSETS, 'app.js'), 'utf8'));

  const counts = { render: 0, load: 0, destroy: 0, mount: 0 };
  const pr = w.Preview.render;
  w.Preview.render = function () { counts.render++; return pr.apply(this, arguments); };
  const el = w.Editor.load;
  w.Editor.load = function () { counts.load++; return el.apply(this, arguments); };
  const ed = w.Editor.destroy;
  w.Editor.destroy = function () { counts.destroy++; return ed.apply(this, arguments); };
  const em = w.Editor.mount;
  w.Editor.mount = function () { counts.mount++; return em.apply(this, arguments); };

  return { w: w, host: host, counts: counts, dom: dom };
}

const editorText = (w) => { try { return w.Editor.getValue(); } catch (e) { return '<throw>'; } };
const previewText = (w) => (w.document.querySelector('#preview-host').textContent || '').trim();
const tabHitByPath = (w, p) => w.document.querySelector('#tabbar .tab[data-path="' + p + '"] .tab-hit');
const scroller = (w) => w.document.querySelector('#editor-host .cm-scroller');
const treeRow = (w, p) => w.document.querySelector('#sidebar-body .tree-row[data-path="' + p + '"]');
const treeFilePaths = (w) => Array.from(w.document.querySelectorAll('#sidebar-body .tree-file > .tree-row'))
  .map((r) => r.dataset.path);

const VAULT = {
  'A.md': '# A 标题\n\nA 正文段落。\n',
  'B.md': '# B 标题\n\nB 正文段落。\n',
  'C.md': '# C 标题\n\nC 正文段落。\n',
  '子目录/深.md': '# 深\n\n子目录正文。\n',
};

(async function main() {
  console.log('产品快照: ' + ROOT);
  for (const f of ['assets/app.js', 'assets/editor.js', 'assets/preview.js']) {
    const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, f))).digest('hex').slice(0, 16);
    console.log('  ' + f + '  sha256:' + h);
  }

  const env = boot(VAULT);
  const w = env.w;
  const host = env.host;
  const counts = env.counts;
  const shell = w.mdreaderShell;
  const doc = w.document;

  await sleep(200);
  chk(!!shell, 'app.js 启动');
  chk(!!treeRow(w, 'A.md'), '侧栏树已渲染出 A.md');
  chk(!!treeRow(w, '子目录'), '侧栏树已渲染出 子目录/');

  /* ============================================================ */
  section('1. changed（当前文件、非自己保存）→ 内容刷新');
  await shell.openFile('A.md');
  await sleep(200);
  chk(shell.state.active && shell.state.active.path === 'A.md', 'A 是活动标签');
  chk(shell.state.active.dirty === false, 'A 不是 dirty（不会被当成冲突）');
  const mtimeBefore = shell.state.active.mtime;
  host.touch('A.md', '# A 外部改过\n\n这是磁盘上的新内容。\n');
  host.push('vault.changed', { path: 'A.md', kind: 'changed' });
  await sleep(300);
  chk(editorText(w).indexOf('外部改过') >= 0, '编辑器内容已刷新', JSON.stringify(editorText(w).slice(0, 24)));
  chk(previewText(w).indexOf('磁盘上的新内容') >= 0, '预览内容已刷新', JSON.stringify(previewText(w).slice(0, 24)));
  chk(shell.state.active.mtime !== mtimeBefore, 'tab.mtime 跟进磁盘 mtime',
    mtimeBefore + ' -> ' + shell.state.active.mtime);
  chk(shell.state.active.dirty === false, '刷新后仍不是 dirty');

  /* 后端目录树跟着刷新（changed 也会 refreshTreeAt） */
  chk(treeFilePaths(w).length >= 3, '树里文件条目仍在', String(treeFilePaths(w).length));

  /* ============================================================ */
  section('2. 自己刚保存的 changed（回声）→ 不重载、不跳滚动');
  await sleep(50);
  scroller(w).scrollTop = 250;
  w.Editor.view.dispatch({ changes: { from: 0, insert: '自己写的\n' } });
  await sleep(60);
  chk(shell.state.active.dirty === true, '改动后 dirty');
  const loadsBefore = counts.load;
  const rendersBefore = counts.render;
  /* Ctrl+S → saveActive → file.write → 宿主更新，随后宿主（若抑制失效）会回推 changed */
  doc.dispatchEvent(new w.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true, cancelable: true }));
  await sleep(250);
  chk(host.writes.length >= 1, 'Ctrl+S 已写盘', host.writes.length + ' 次');
  chk(shell.state.active.dirty === false, '保存后 dirty 清掉');
  const savedContent = host.store.get('A.md').content;
  scroller(w).scrollTop = 250;

  host.push('vault.changed', { path: 'A.md', kind: 'changed' });   // 内容与刚写的一致
  await sleep(300);
  chk(counts.load === loadsBefore, '回声事件没有触发 Editor.load', 'load ' + loadsBefore + ' -> ' + counts.load);
  chk(counts.render === rendersBefore, '回声事件没有重复渲染预览', 'render ' + rendersBefore + ' -> ' + counts.render);
  chk(scroller(w).scrollTop === 250, '滚动位置没被跳回文首', '实际 ' + scroller(w).scrollTop);
  chk(editorText(w) === savedContent, '编辑器内容与刚保存的一致');

  /* 对照：内容真变了就必须重载（否则"抑制"就是吞更新） */
  const loadsBefore2 = counts.load;
  host.touch('A.md', '# A 又一次外部改动\n\n第三次内容。\n');
  host.push('vault.changed', { path: 'A.md', kind: 'changed' });
  await sleep(300);
  chk(counts.load === loadsBefore2 + 1, '内容真变时正好重载一次', 'load +' + (counts.load - loadsBefore2));
  chk(editorText(w).indexOf('又一次外部改动') >= 0, '对照场景内容已刷新');

  /* ============================================================ */
  section('3. created / deleted / renamed 对树的更新');
  await sleep(100);
  /* --- created --- */
  host.store.set('新笔记.md', { content: '# 新\n', mtime: Date.now() });
  host.push('vault.changed', { path: '新笔记.md', kind: 'created' });
  await sleep(350);
  chk(!!treeRow(w, '新笔记.md'), 'created 后树里出现 新笔记.md');
  chk(treeFilePaths(w).indexOf('新笔记.md') >= 0, 'created 条目在文件列表里');

  /* --- renamed（同目录）--- */
  const f = host.store.get('新笔记.md');
  host.store.delete('新笔记.md');
  host.store.set('改名后.md', f);
  host.push('vault.changed', { path: '改名后.md', kind: 'renamed', oldPath: '新笔记.md' });
  await sleep(350);
  chk(!treeRow(w, '新笔记.md'), 'renamed 后旧名从树里消失');
  chk(!!treeRow(w, '改名后.md'), 'renamed 后新名出现在树里');

  /* --- renamed（跨目录）：先把目标目录展开并缓存 --- */
  const dirRow = treeRow(w, '子目录');
  dirRow.click();
  await sleep(300);
  chk(treeFilePaths(w).indexOf('子目录/深.md') >= 0, '展开 子目录 后看到 深.md');
  const g = host.store.get('改名后.md');
  host.store.delete('改名后.md');
  host.store.set('子目录/搬进去.md', g);
  host.push('vault.changed', { path: '子目录/搬进去.md', kind: 'renamed', oldPath: '改名后.md' });
  await sleep(400);
  chk(!treeRow(w, '改名后.md'), '跨目录 renamed 后根目录旧名消失');
  chk(treeFilePaths(w).indexOf('子目录/搬进去.md') >= 0,
    '跨目录 renamed 后目标目录列表同步', '目标目录现有: ' + treeFilePaths(w).filter((p) => p.indexOf('子目录/') === 0).join(','));

  /* --- renamed：已打开的标签跟着改 --- */
  await shell.openFile('子目录/搬进去.md');
  await sleep(200);
  const h = host.store.get('子目录/搬进去.md');
  host.store.delete('子目录/搬进去.md');
  host.store.set('子目录/再改名.md', h);
  host.push('vault.changed', { path: '子目录/再改名.md', kind: 'renamed', oldPath: '子目录/搬进去.md' });
  await sleep(400);
  chk(shell.state.tabs.some((t) => t.path === '子目录/再改名.md'), '打开中的标签 path 跟着改名',
    shell.state.tabs.map((t) => t.path).join(','));
  chk(!shell.state.tabs.some((t) => t.path === '子目录/搬进去.md'), '旧 path 不再存在于 tabs');
  chk(doc.title.indexOf('再改名') >= 0, '文档标题跟着改名', JSON.stringify(doc.title));

  /* --- deleted --- */
  host.store.delete('子目录/深.md');
  host.push('vault.changed', { path: '子目录/深.md', kind: 'deleted' });
  await sleep(400);
  chk(treeFilePaths(w).indexOf('子目录/深.md') < 0, 'deleted 后深.md 从树里消失',
    treeFilePaths(w).filter((p) => p.indexOf('子目录/') === 0).join(',') || '(目录下已空)');

  /* ============================================================ */
  section('4. 活动文件被删除 → 标签关闭，不留可编辑旧内容');
  /* 先保证有 2 个标签，验证「删活动页后切到邻居」 */
  await shell.openFile('B.md');
  await sleep(200);
  tabHitByPath(w, '子目录/再改名.md').click();
  await sleep(250);
  chk(shell.state.active.path === '子目录/再改名.md', '活动标签是即将被删的文件');
  const oldBody = editorText(w);
  chk(oldBody.length > 0, '删除前编辑器有旧内容');

  host.store.delete('子目录/再改名.md');
  host.push('vault.changed', { path: '子目录/再改名.md', kind: 'deleted' });
  await sleep(400);
  chk(!shell.state.tabs.some((t) => t.path === '子目录/再改名.md'), '被删文件的标签已关闭',
    shell.state.tabs.map((t) => t.path).join(','));
  chk(shell.state.active && shell.state.active.path !== '子目录/再改名.md', '活动标签切到别的文件',
    shell.state.active && shell.state.active.path);
  chk(editorText(w).indexOf('子目录正文') < 0, '编辑器不再显示被删文件的正文',
    JSON.stringify(editorText(w).slice(0, 24)));
  chk(w.Editor.path() !== '子目录/再改名.md', 'Editor.path() 不再是已删路径', String(w.Editor.path()));

  /* 只剩一个标签时被删 → 空状态 */
  const stray = shell.state.tabs.filter((t) => t.path !== shell.state.active.path)[0];
  if (stray) {
    doc.querySelector('#tabbar .tab[data-path="' + stray.path + '"] .tab-close').click();
    await sleep(250);
  }
  chk(shell.state.tabs.length === 1, '先关到只剩 1 个标签', String(shell.state.tabs.length));
  const only = shell.state.active.path;
  host.store.delete(only);
  host.push('vault.changed', { path: only, kind: 'deleted' });
  await sleep(400);
  chk(shell.state.tabs.length === 0, '最后一个标签也被删 → tabs 清空', String(shell.state.tabs.length));
  chk(shell.state.active === null, 'state.active = null');
  chk(editorText(w) === '', '编辑器清空，不留可编辑旧内容', JSON.stringify(editorText(w).slice(0, 20)));
  chk(previewText(w) === '', '预览清空');

  /* ============================================================ */
  section('5. 后台文件变更不影响当前标签滚动位置');
  await shell.openFile('A.md');
  await sleep(200);
  await shell.openFile('C.md');
  await sleep(250);
  tabHitByPath(w, 'A.md').click();
  await sleep(250);
  chk(shell.state.active.path === 'A.md', '回到 A');
  scroller(w).scrollTop = 320;
  const beforeScroll = scroller(w).scrollTop;
  const beforeText = editorText(w);
  const loadsBefore3 = counts.load;

  host.touch('C.md', '# C 后台被改\n\nC 的新内容。\n');
  host.push('vault.changed', { path: 'C.md', kind: 'changed' });
  await sleep(400);

  chk(scroller(w).scrollTop === beforeScroll, 'A 的滚动位置不变', beforeScroll + ' -> ' + scroller(w).scrollTop);
  chk(editorText(w) === beforeText, 'A 的编辑器内容不变');
  chk(counts.load === loadsBefore3, '后台变更没有重载当前编辑器', 'load +' + (counts.load - loadsBefore3));
  const cTab = shell.state.tabs.filter((t) => t.path === 'C.md')[0];
  chk(cTab && cTab.content.indexOf('后台被改') >= 0, 'C 标签的内存内容跟着更新', cTab ? 'ok' : '无 C 标签');
  chk(!cTab || cTab.dirty === false, 'C 标签没被误标 dirty');

  console.log('');
  console.log('计数：render=' + counts.render + ' load=' + counts.load +
    ' mount=' + counts.mount + ' destroy=' + counts.destroy);
  console.log(fail === 0 ? 'WATCHER ALL PASS (' + total + ' 项)' : fail + '/' + total + ' FAILED');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
