/* 标签页状态机 headless 验证（jsdom + 真 app.js / editor.js / preview.js）
 *
 * 被测产品：D:/temp/mdreader-snapshot-pre（可用 MDREADER_ROOT 覆盖）
 * 说明：app.js 与线上 D:/mdreader/assets/app.js 哈希相同，结论同样适用于线上；
 *       editor.js / preview.js 线上仍在改，故固定用快照跑，保证可复现。
 *
 * 断言清单：
 *   1  同一文件打开两次不产生两个标签
 *   2  打开 20 个后第 21 个被拒绝，上限生效且不崩
 *   3  关闭活动标签 → 激活相邻标签
 *   4  关闭最后一个 → 空状态且编辑器/预览清空
 *   5  Ctrl+Tab / Ctrl+Shift+Tab 环绕
 *   6  每标签滚动位置与光标独立（切回恢复）
 *   7  未保存内容在关标签前落盘
 *   8  连点同一文件 10 次不产生重复标签 / 重复渲染
 *   9  打开 A→B→A 快速切换，最终内容与标题属于 A
 *
 * 跑法：
 *   $env:NODE_PATH='D:\temp\mdv\node_modules'; node tests\js\bugs\tabs.js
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

/* ---------- 1. jsdom 垫片：CodeMirror 测量要用 Range.getClientRects ---------- */
function polyfill(w) {
  const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() { return {}; } });
  const rects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
  [w.Node, w.Text, w.Element, w.DocumentFragment, w.Range, w.Text.prototype, w.Range.prototype]
    .forEach((C) => { try { C.getClientRects = rects; C.getBoundingClientRect = rect; } catch (e) { /* 忽略 */ } });
  if (!w.Element.prototype.scrollIntoView) w.Element.prototype.scrollIntoView = function () {};
}

/* ---------- 2. 假宿主：vault.tree / file.read / file.write … ---------- */
function makeHost(w, files) {
  const store = new Map();
  let clock = 1700000000000;
  Object.keys(files).forEach((p) => { store.set(p, { content: files[p], mtime: ++clock }); });

  const listeners = [];
  const writes = [];
  const treeRequests = [];
  const reads = [];

  const host = {
    writes: writes,
    reads: reads,
    treeRequests: treeRequests,
    store: store,
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    removeEventListener(type, fn) {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    postMessage(msg) {
      /* 异步回包，贴近 WebView2 真实 IPC 时序 */
      setTimeout(() => handle(msg), 0);
    },
    push(event, data) {
      listeners.slice().forEach((fn) => fn({ data: { id: 0, ok: true, event: event, data: data } }));
    },
  };

  function send(id, payload) {
    const ev = Object.assign({ id: id, ok: true }, payload);
    listeners.slice().forEach((fn) => fn({ data: ev }));
  }
  function sendFail(id, error, extra) {
    const ev = Object.assign({ id: id, ok: false, error: error }, extra || {});
    listeners.slice().forEach((fn) => fn({ data: ev }));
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
        reads.push(msg.path);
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
      case 'file.rename': {
        const f = store.get(msg.path);
        if (!f) { sendFail(id, 'notfound'); return; }
        const dir = msg.path.indexOf('/') >= 0 ? msg.path.slice(0, msg.path.lastIndexOf('/') + 1) : '';
        const np = dir + msg.newName;
        store.delete(msg.path);
        store.set(np, f);
        send(id, { data: { path: np, linksUpdated: 0 } });
        return;
      }
      case 'app.config':
        send(id, { data: {} });
        return;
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

/* ---------- 3. 起环境 ---------- */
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

  /* 阻断 vendor 的 <script>/<link> 网络加载（我们自己 eval） */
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

  /* 渲染 / 载入计数（真实实现外套一层，不改行为） */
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

/* ---------- 4. 小工具 ---------- */
const tabEls = (w) => Array.from(w.document.querySelectorAll('#tabbar .tab'));
const activeTabEl = (w) => w.document.querySelector('#tabbar .tab.is-active');
const tabHitByPath = (w, p) => w.document.querySelector('#tabbar .tab[data-path="' + p + '"] .tab-hit');
const editorText = (w) => { try { return w.Editor.getValue(); } catch (e) { return '<throw>'; } };
const previewText = (w) => (w.document.querySelector('#preview-host').textContent || '').trim();
const closeActiveViaKey = (w) => w.document.dispatchEvent(new w.KeyboardEvent('keydown',
  { key: 'w', ctrlKey: true, bubbles: true, cancelable: true }));
const ctrlTab = (w, shift) => w.document.dispatchEvent(new w.KeyboardEvent('keydown',
  { key: 'Tab', ctrlKey: true, shiftKey: !!shift, bubbles: true, cancelable: true }));

const VAULT = {
  'A.md': '# A 标题\n\nA 正文段落。\n',
  'B.md': '# B 标题\n\nB 正文段落。\n',
  'C.md': '# C 标题\n\nC 正文段落。\n',
  '子目录/深.md': '# 深\n\n子目录正文。\n',
};
for (let i = 1; i <= 22; i++) VAULT['n' + String(i).padStart(2, '0') + '.md'] = '# N' + i + '\n\n第 ' + i + ' 篇\n';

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
  chk(!!shell, 'app.js 启动，window.mdreaderShell 存在');
  chk(!!w.Editor && !w.Editor.isFallback, '真 CodeMirror 挂载成功（非 textarea 降级）');
  chk(shell.state.writable === true, '宿主 writable=true 已生效');

  const closeAll = async () => {
    let guard = 0;
    while (shell.state.tabs.length && guard++ < 40) {
      const x = activeTabEl(w);
      const btn = x && x.querySelector('.tab-close');
      if (btn) btn.click();
      else break;
      await sleep(40);
    }
    await sleep(80);
  };

  /* ============================================================ */
  section('1. 同一文件打开两次 → 只有一个标签');
  await shell.openFile('A.md');
  await sleep(120);
  await shell.openFile('A.md');
  await sleep(120);
  chk(shell.state.tabs.length === 1, 'state.tabs 长度 = 1', '实际 ' + shell.state.tabs.length);
  chk(tabEls(w).length === 1, '#tabbar 里只有 1 个 .tab', '实际 ' + tabEls(w).length);
  const again = shell.openFile('A.md');
  chk(!!again && typeof again.then === 'function', 'openFile 返回 thenable（可 await）');
  await again;
  await sleep(80);
  chk(shell.state.tabs.length === 1, '第三次打开仍只有 1 个标签', '实际 ' + shell.state.tabs.length);

  /* ============================================================ */
  section('2. 打开 20 个后第 21 个');
  await closeAll();
  const paths = [];
  for (let i = 1; i <= 20; i++) paths.push('n' + String(i).padStart(2, '0') + '.md');
  for (const p of paths) { await shell.openFile(p); await sleep(12); }
  chk(shell.state.tabs.length === 20, '20 个全部打开', '实际 ' + shell.state.tabs.length);
  const before21 = tabEls(w).length;
  const ret21 = await shell.openFile('n21.md');
  await sleep(150);
  chk(ret21 === null, '第 21 个 openFile 返回 null（拒绝）', '实际 ' + JSON.stringify(ret21 && ret21.path));
  chk(shell.state.tabs.length === 20, '上限生效：仍为 20 个', '实际 ' + shell.state.tabs.length);
  chk(tabEls(w).length === before21, '标签栏 DOM 数量未增长', before21 + ' -> ' + tabEls(w).length);
  chk(shell.state.tabs.every((t) => t.path !== 'n21.md'), 'n21.md 没混进 tabs');
  chk(!w.Editor.isFallback && !!w.Editor.view, '第 21 个被拒后编辑器实例仍健康（未崩）');
  const st = doc.getElementById('status');
  chk(/最多同时打开/.test(st.textContent || '') || /最多/.test(st.textContent || ''), '状态栏提示达到上限',
    JSON.stringify((st.textContent || '').slice(0, 40)));

  /* 上限检查在 await 之前 → 并发打开时每个调用都看到「还没满」 */
  await closeAll();
  for (let i = 1; i <= 18; i++) { await shell.openFile('n' + String(i).padStart(2, '0') + '.md'); await sleep(8); }
  chk(shell.state.tabs.length === 18, '先摆 18 个标签', String(shell.state.tabs.length));
  await Promise.all(['n19.md', 'n20.md', 'n21.md', 'n22.md', 'n23.md'].map((p) => shell.openFile(p)));
  await sleep(400);
  chk(shell.state.tabs.length <= 20, '并发打开 5 个也不突破 20 上限', '实际 ' + shell.state.tabs.length);

  /* ============================================================ */
  section('3. 关闭活动标签 → 激活相邻标签');
  await closeAll();
  await shell.openFile('A.md'); await sleep(60);
  await shell.openFile('B.md'); await sleep(60);
  await shell.openFile('C.md'); await sleep(60);
  tabHitByPath(w, 'B.md').click();
  await sleep(120);
  chk(shell.state.active && shell.state.active.path === 'B.md', '当前活动 B');
  const bx = doc.querySelector('#tabbar .tab[data-path="B.md"] .tab-close');
  bx.click();
  await sleep(200);
  chk(shell.state.tabs.length === 2, '关掉后剩 2 个标签', '实际 ' + shell.state.tabs.length);
  chk(shell.state.active && shell.state.active.path === 'C.md', '活动标签落到相邻的 C',
    '实际 ' + (shell.state.active && shell.state.active.path));
  chk(activeTabEl(w) && activeTabEl(w).dataset.path === 'C.md', 'DOM 上 is-active 也是 C');
  chk(editorText(w).indexOf('C 正文') >= 0, '编辑器内容已切到 C');
  chk(previewText(w).indexOf('C 正文') >= 0, '预览内容已切到 C');

  /* 关中间项（非活动）不改变活动标签 */
  tabHitByPath(w, 'A.md').click(); await sleep(80);
  doc.querySelector('#tabbar .tab[data-path="C.md"] .tab-close').click();
  await sleep(150);
  chk(shell.state.active && shell.state.active.path === 'A.md', '关非活动标签，活动仍是 A');

  /* ============================================================ */
  section('4. 关闭最后一个 → 空状态且编辑器/预览清空');
  await closeAll();
  await shell.openFile('A.md'); await sleep(120);
  chk(editorText(w).length > 0, '开 A 后编辑器有内容');
  doc.querySelector('#tabbar .tab[data-path="A.md"] .tab-close').click();
  await sleep(250);
  chk(shell.state.tabs.length === 0, 'tabs 清空');
  chk(shell.state.active === null, 'state.active = null');
  chk(tabEls(w).length === 0, '标签栏无 .tab 节点');
  chk(editorText(w) === '', '编辑器内容已清空', JSON.stringify(editorText(w).slice(0, 20)));
  chk(previewText(w) === '', '预览内容已清空', JSON.stringify(previewText(w).slice(0, 20)));
  chk(doc.getElementById('panes').classList.contains('is-empty'), '#panes 带 is-empty');
  chk(!!doc.querySelector('.empty-hint'), '空状态提示存在');
  chk(doc.title === 'mdreader', '文档标题回到 mdreader', JSON.stringify(doc.title));

  /* ============================================================ */
  section('5. Ctrl+Tab / Ctrl+Shift+Tab 环绕');
  await closeAll();
  await shell.openFile('A.md'); await sleep(60);
  await shell.openFile('B.md'); await sleep(60);
  await shell.openFile('C.md'); await sleep(80);
  const order = () => shell.state.tabs.map((t) => t.path).join(',');
  chk(order() === 'A.md,B.md,C.md', '标签顺序 A,B,C', order());
  tabHitByPath(w, 'A.md').click(); await sleep(120);
  ctrlTab(w); await sleep(150);
  chk(shell.state.active.path === 'B.md', 'Ctrl+Tab: A → B', shell.state.active.path);
  ctrlTab(w); await sleep(150);
  chk(shell.state.active.path === 'C.md', 'Ctrl+Tab: B → C', shell.state.active.path);
  ctrlTab(w); await sleep(150);
  chk(shell.state.active.path === 'A.md', 'Ctrl+Tab 从尾绕回首（C → A）', shell.state.active.path);
  ctrlTab(w, true); await sleep(150);
  chk(shell.state.active.path === 'C.md', 'Ctrl+Shift+Tab 从头绕到尾（A → C）', shell.state.active.path);
  ctrlTab(w, true); await sleep(150);
  chk(shell.state.active.path === 'B.md', 'Ctrl+Shift+Tab: C → B', shell.state.active.path);
  chk(order() === 'A.md,B.md,C.md', '环绕不改变标签顺序', order());

  /* ============================================================ */
  section('6. 每标签滚动位置与光标独立');
  await closeAll();
  await shell.openFile('A.md'); await sleep(150);
  const scroller = () => doc.querySelector('#editor-host .cm-scroller');
  chk(!!scroller(), '存在 .cm-scroller');
  scroller().scrollTop = 380;
  shell.state.active.scroll = 0;                       // 清掉，验证是从 DOM 现读
  try { w.Editor.view.dispatch({ selection: { anchor: 6 } }); } catch (e) { /* 忽略 */ }
  const anchorA = w.Editor.view.state.selection.main.anchor;

  await shell.openFile('B.md'); await sleep(200);
  scroller().scrollTop = 90;
  try { w.Editor.view.dispatch({ selection: { anchor: 2 } }); } catch (e) { /* 忽略 */ }
  const tabA = shell.state.tabs.filter((t) => t.path === 'A.md')[0];
  chk(tabA && tabA.scroll === 380, '切走时记下 A 的滚动 380', '实际 ' + (tabA && tabA.scroll));

  tabHitByPath(w, 'A.md').click();
  await sleep(300);                                     // restoreScroll 走 rAF
  chk(scroller().scrollTop === 380, '切回 A 恢复滚动 380', '实际 ' + scroller().scrollTop);
  const anchorBack = w.Editor.view.state.selection.main.anchor;
  chk(anchorBack === anchorA, '切回 A 恢复光标位置 ' + anchorA, '实际 ' + anchorBack);

  /* ============================================================ */
  section('7. 未保存内容在关标签前落盘');
  await closeAll();
  await shell.openFile('A.md'); await sleep(150);
  const writesBefore = host.writes.length;
  w.Editor.view.dispatch({ changes: { from: 0, insert: '未保存标记XYZ\n' } });
  await sleep(60);
  chk(shell.state.active.dirty === true, '改完标记为 dirty');
  chk(host.writes.length === writesBefore, '800ms 防抖未到，尚未落盘', String(host.writes.length));
  closeActiveViaKey(w);                                 // Ctrl+W
  await sleep(300);
  const wrote = host.writes.slice(writesBefore).filter((x) => x.path === 'A.md');
  chk(wrote.length >= 1, '关标签时触发 file.write', wrote.length + ' 次');
  chk(wrote.length >= 1 && wrote[0].content.indexOf('未保存标记XYZ') === 0,
    '落盘内容含未保存改动', JSON.stringify((wrote[0] && wrote[0].content || '').slice(0, 24)));
  chk(shell.state.tabs.length === 0, '最后一个标签已关');
  chk(host.store.get('A.md').content.indexOf('未保存标记XYZ') === 0, '宿主端文件已是新内容');

  /* ============================================================ */
  section('8. 连点同一文件 10 次');
  await closeAll();
  host.reads.length = 0;
  const r0 = counts.render;
  const ps = [];
  for (let i = 0; i < 10; i++) ps.push(shell.openFile('B.md'));
  await Promise.all(ps);
  await sleep(400);
  const dup = shell.state.tabs.filter((t) => t.path === 'B.md').length;
  chk(dup === 1, '连点 10 次只留 1 个 B 标签', '实际 ' + dup + ' 个，file.read ' + host.reads.length + ' 次');
  chk(tabEls(w).length === 1, '标签栏只有 1 个 .tab', '实际 ' + tabEls(w).length);
  chk(counts.render - r0 <= 1, '预览未被重复渲染', 'render +' + (counts.render - r0));

  /* ============================================================ */
  section('9. A→B→A 快速切换，最终属于 A');
  await closeAll();
  await sleep(100);
  await Promise.all([shell.openFile('A.md'), shell.openFile('B.md'), shell.openFile('A.md')]);
  await sleep(400);
  const act = shell.state.active;
  chk(!!act && act.path === 'A.md', '最终活动标签是 A', act && act.path);
  chk(editorText(w).indexOf('A 正文') >= 0, '编辑器内容是 A 的', JSON.stringify(editorText(w).slice(0, 20)));
  chk(previewText(w).indexOf('A 正文') >= 0, '预览内容是 A 的', JSON.stringify(previewText(w).slice(0, 20)));
  chk(/A\.md/.test(doc.title), '文档标题指向 A', JSON.stringify(doc.title));
  const aTabs = shell.state.tabs.filter((t) => t.path === 'A.md').length;
  chk(aTabs === 1, 'A 只有一个标签', '实际 ' + aTabs);
  chk(activeTabEl(w) && activeTabEl(w).dataset.path === 'A.md', 'DOM 高亮在 A');

  console.log('');
  console.log('计数：render=' + counts.render + ' load=' + counts.load +
    ' mount=' + counts.mount + ' destroy=' + counts.destroy);
  console.log(fail === 0 ? 'TABS ALL PASS (' + total + ' 项)' : fail + '/' + total + ' FAILED');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
