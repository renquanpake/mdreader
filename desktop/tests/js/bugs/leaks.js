/* 资源泄漏 headless 验证：监听器 / 定时器 / 编辑器实例 / 预览 DOM / 未处理 rejection
 *
 * 被测产品：D:/temp/mdreader-snapshot-pre（可用 MDREADER_ROOT 覆盖）
 *
 * 两套环境，各自解决一个问题：
 *   A 桩环境：Editor / Preview 用契约级桩（不打桩就没法数 destroy 次数），
 *            专测 app.js 自己的接线是否漏监听器 / 漏定时器 / 漏销毁。
 *            100 次开关、50 次主题切换都跑在这里 —— 快、稳定、可归因。
 *   B 真环境：真 CodeMirror + 真 preview.js，专测「真 destroy 是否清空宿主」
 *            与「真渲染 100 次 DOM 是否暴涨」。
 *
 * 断言清单：
 *   1  100 次开关标签前后 window/document 监听器数量不变
 *   2  100 次开关标签前后挂起的 setTimeout / setInterval 不增长
 *   3  关闭标签（切到邻居）时 Editor.destroy 被调用；真环境下宿主被清空
 *   4  预览渲染 100 次后 DOM 节点数不单调暴涨
 *   5  连续 50 次切换主题不新增监听器、不堆积样式表
 *   6  全流程无未捕获 Promise rejection / 无未捕获 window error
 *
 * 跑法：
 *   $env:NODE_PATH='D:\temp\mdv\node_modules'; node tests\js\bugs\leaks.js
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

/* ---------- jsdom 垫片（真 CM 需要） ---------- */
function polyfill(w) {
  const rect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON() { return {}; } });
  const rects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] });
  [w.Node, w.Text, w.Element, w.DocumentFragment, w.Range, w.Text.prototype, w.Range.prototype]
    .forEach((C) => { try { C.getClientRects = rects; C.getBoundingClientRect = rect; } catch (e) { /* 忽略 */ } });
  if (!w.Element.prototype.scrollIntoView) w.Element.prototype.scrollIntoView = function () {};
}

/* ---------- 打桩：window/document 监听器 + 定时器 + 未捕获错误 ---------- */
function makeProbe() {
  return { win: {}, doc: {}, timers: new Set(), intervals: new Set(), rejects: [], errors: [] };
}

function instrument(w, probe) {
  const count = (bucket, type, d) => {
    const k = String(type);
    bucket[k] = Math.max(0, (bucket[k] || 0) + d);
  };

  const addW = w.addEventListener.bind(w);
  const remW = w.removeEventListener.bind(w);
  w.addEventListener = function (type, fn, opts) { count(probe.win, type, 1); return addW(type, fn, opts); };
  w.removeEventListener = function (type, fn, opts) { count(probe.win, type, -1); return remW(type, fn, opts); };

  const d = w.document;
  const addD = d.addEventListener.bind(d);
  const remD = d.removeEventListener.bind(d);
  d.addEventListener = function (type, fn, opts) { count(probe.doc, type, 1); return addD(type, fn, opts); };
  d.removeEventListener = function (type, fn, opts) { count(probe.doc, type, -1); return remD(type, fn, opts); };

  const st = w.setTimeout.bind(w);
  const ct = w.clearTimeout.bind(w);
  const si = w.setInterval.bind(w);
  const ci = w.clearInterval.bind(w);

  w.setTimeout = function (fn, ms) {
    const args = Array.prototype.slice.call(arguments, 2);
    let id = 0;
    if (typeof fn === 'function') {
      id = st(function () { probe.timers.delete(id); fn.apply(null, args); }, ms);
    } else {
      id = st(fn, ms);
    }
    probe.timers.add(id);
    return id;
  };
  w.clearTimeout = function (id) { probe.timers.delete(id); return ct(id); };
  w.setInterval = function (fn, ms) {
    const id = si(fn, ms);
    probe.intervals.add(id);
    return id;
  };
  w.clearInterval = function (id) { probe.intervals.delete(id); return ci(id); };

  addW('unhandledrejection', function (e) {
    probe.rejects.push(String((e && e.reason && (e.reason.message || e.reason)) || 'unknown'));
  });
  addW('error', function (e) { probe.errors.push(String((e && e.message) || 'unknown')); });
}

const sum = (o) => Object.keys(o).reduce((a, k) => a + o[k], 0);

/* ---------- 假宿主（IPD 同前两个测试文件） ---------- */
function makeHost(w, files) {
  const store = new Map();
  let clock = 1700000000000;
  Object.keys(files).forEach((p) => { store.set(p, { content: files[p], mtime: ++clock }); });
  const listeners = [];
  const host = {
    store: store,
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    removeEventListener(type, fn) {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    postMessage(msg) { setTimeout(() => handle(msg), 0); },
    push(event, data) {
      listeners.slice().forEach((fn) => fn({ data: { id: 0, ok: true, event: event, data: data } }));
    },
  };
  function send(id, payload) {
    listeners.slice().forEach((fn) => fn({ data: Object.assign({ id: id, ok: true }, payload) }));
  }
  function sendFail(id, error) {
    listeners.slice().forEach((fn) => fn({ data: { id: id, ok: false, error: error } }));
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
      case 'vault.info': send(id, { data: { root: 'C:/vault', name: 'vault', fileCount: store.size, writable: false } }); return;
      case 'vault.tree': send(id, { data: tree(msg.dir || '') }); return;
      case 'file.read': {
        const f = store.get(msg.path);
        if (!f) { sendFail(id, 'notfound'); return; }
        send(id, { data: { path: msg.path, content: f.content, mtime: f.mtime, size: f.content.length } });
        return;
      }
      case 'file.write': {
        const f = store.get(msg.path);
        if (!f) { sendFail(id, 'notfound'); return; }
        f.mtime = ++clock;
        send(id, { data: { path: msg.path, mtime: f.mtime } });
        return;
      }
      case 'app.config': send(id, { data: {} }); return;
      case 'index.backlinks': send(id, { data: [] }); return;
      case 'index.tags': send(id, { data: [] }); return;
      case 'index.stats': send(id, { data: { files: store.size, links: 0, broken: [] } }); return;
      case 'search': send(id, { data: [] }); return;
      default: send(id, { data: {} });
    }
  }
  w.chrome = { webview: host };
  return host;
}

const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js', path.join('codemirror', 'cm.js')];

const editorStubCounts = () => ({ mount: 0, load: 0, destroy: 0, theme: 0, ro: 0, cleared: 0 });
const previewStubCounts = () => ({ mount: 0, render: 0, theme: 0 });

function bootStubs(files) {
  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  const dom = new JSDOM(html, {
    url: 'https://mdreader.local/index.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  polyfill(w);
  const probe = makeProbe();
  instrument(w, probe);

  const head = w.document.head;
  const origAppend = head.appendChild.bind(head);
  head.appendChild = (node) => {
    const r = origAppend(node);
    if (node.tagName === 'SCRIPT') setTimeout(() => node.onerror && node.onerror(), 0);
    else if (node.tagName === 'LINK') setTimeout(() => node.onload && node.onload(), 0);
    return r;
  };

  const host = makeHost(w, files);

  /* ---- Editor 桩：契约 window.Editor 全量实现 ---- */
  const ec = editorStubCounts();
  let value = '';
  w.Editor = {
    mount(el) {
      ec.mount++;
      el.innerHTML = '<div class="cm-editor"><div class="cm-scroller"></div></div>';
    },
    load(p, c) { ec.load++; value = c == null ? '' : String(c); },
    getValue() { return value; },
    focus() {},
    setTheme() { ec.theme++; },
    setReadOnly() { ec.ro++; },
    destroy() {
      ec.destroy++;
      const h = w.document.getElementById('editor-host');
      if (h) { h.innerHTML = ''; if (!h.firstChild) ec.cleared++; }
      value = '';
    },
    path() { return ''; },
    gotoLine() {},
    onWikilinkClick() {},
    onDropImage() {},
    onLargeFile() {},
    isLargeFile() { return false; }
  };

  /* ---- Preview 桩 ---- */
  const pc = previewStubCounts();
  w.Preview = {
    mount(el) { pc.mount++; this.el = el; },
    render(md) { pc.render++; if (this.el) this.el.textContent = String(md == null ? '' : md); return Promise.resolve(); },
    setTheme() { pc.theme++; },
    setBasePath() {}
  };

  w.eval(fs.readFileSync(path.join(ASSETS, 'app.js'), 'utf8'));
  return { w: w, probe: probe, host: host, ec: ec, pc: pc, real: false };
}

function bootReal(files) {
  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  const dom = new JSDOM(html, {
    url: 'https://mdreader.local/index.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  polyfill(w);
  const probe = makeProbe();
  instrument(w, probe);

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

  const rc = { mount: 0, load: 0, destroy: 0, render: 0 };
  const em = w.Editor.mount;
  w.Editor.mount = function () { rc.mount++; return em.apply(this, arguments); };
  const el = w.Editor.load;
  w.Editor.load = function () { rc.load++; return el.apply(this, arguments); };
  const ed = w.Editor.destroy;
  w.Editor.destroy = function () { rc.destroy++; return ed.apply(this, arguments); };
  const pr = w.Preview.render;
  w.Preview.render = function () { rc.render++; return pr.apply(this, arguments); };
  return { w: w, probe: probe, host: host, rc: rc, real: true };
}

const tabEls = (w) => Array.from(w.document.querySelectorAll('#tabbar .tab'));
const activeClose = (w) => {
  const el = w.document.querySelector('#tabbar .tab.is-active .tab-close');
  if (el) { el.click(); return true; }
  return false;
};
const previewNodes = (w) => w.document.querySelectorAll('#preview-host *').length;
const styleLinks = (w) => w.document.querySelectorAll('link[rel="stylesheet"], style').length;

const VAULT = {
  'A.md': '# A\n\nA 正文。\n',
  'B.md': '# B\n\nB 正文。\n',
  'C.md': '# C\n\nC 正文。\n',
};

(async function main() {
  console.log('产品快照: ' + ROOT);
  for (const f of ['assets/app.js', 'assets/editor.js', 'assets/preview.js']) {
    const h = crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, f))).digest('hex').slice(0, 16);
    console.log('  ' + f + '  sha256:' + h);
  }

  /* ============================================================
     A. 桩环境：app.js 自己的接线
     ============================================================ */
  console.log('\n---------- A. 桩环境（Editor / Preview 打桩） ----------');
  const A = bootStubs(VAULT);
  const wa = A.w;
  const shellA = wa.mdreaderShell;
  await sleep(400);
  chk(!!shellA, '[桩] app.js 启动');
  chk(A.ec.mount === 0, '[桩] 空状态不挂载编辑器（懒加载）', String(A.ec.mount));

  await sleep(3000);
  const baseA = {
    win: sum(A.probe.win), doc: sum(A.probe.doc),
    timers: A.probe.timers.size, intervals: A.probe.intervals.size,
    winDetail: JSON.stringify(A.probe.win), docDetail: JSON.stringify(A.probe.doc),
  };
  console.log('  [桩] 基线: window 监听 ' + baseA.win + ' / document 监听 ' + baseA.doc +
    ' / 挂起 setTimeout ' + baseA.timers + ' / setInterval ' + baseA.intervals);
  chk(baseA.intervals === 0, '[桩] 启动后没有常驻 setInterval', String(baseA.intervals));

  section('1+2+3. 100 次开关标签（桩环境）');
  const t0 = Date.now();
  for (let i = 0; i < 100; i++) {
    await shellA.openFile('A.md');
    await sleep(4);
    await shellA.openFile('B.md');
    await sleep(4);
    activeClose(wa);          // 关活动 B → 切回 A：应调用 destroy
    await sleep(8);
    activeClose(wa);          // 关最后一个 A → 空状态
    await sleep(8);
  }
  console.log('  100 轮耗时 ' + (Date.now() - t0) + ' ms；destroy=' + A.ec.destroy +
    ' mount=' + A.ec.mount + ' load=' + A.ec.load);
  await sleep(3000);

  chk(A.ec.destroy >= 100, '[桩] 关标签时 Editor.destroy 被调用（≥100 次）', '实际 ' + A.ec.destroy);
  chk(A.ec.mount - A.ec.destroy <= 1, '[桩] mount / destroy 配对，存活实例 ≤1',
    'mount ' + A.ec.mount + ' / destroy ' + A.ec.destroy);
  chk(A.ec.cleared >= 100, '[桩] destroy 后编辑器宿主被清空（≥100 次）', '实际 ' + A.ec.cleared);
  chk(sum(A.probe.win) === baseA.win, '[桩] window 监听器数量不增长', baseA.win + ' -> ' + sum(A.probe.win));
  chk(sum(A.probe.doc) === baseA.doc, '[桩] document 监听器数量不增长', baseA.doc + ' -> ' + sum(A.probe.doc));
  chk(A.probe.timers.size <= baseA.timers, '[桩] 挂起 setTimeout 不增长', baseA.timers + ' -> ' + A.probe.timers.size);
  chk(A.probe.intervals.size === 0, '[桩] 没有新增 setInterval', String(A.probe.intervals.size));
  chk(tabEls(wa).length === 0, '[桩] 100 轮后标签栏干净', String(tabEls(wa).length));
  chk(shellA.state.tabs.length === 0, '[桩] 100 轮后 state.tabs 为空', String(shellA.state.tabs.length));
  chk(wa.document.querySelector('#editor-host').textContent === '', '[桩] 编辑器宿主无残余文本');

  section('5. 连续 50 次切换主题（桩环境）');
  const winBefore = sum(A.probe.win);
  const docBefore = sum(A.probe.doc);
  const themeBtn = wa.document.getElementById('btn-theme');
  chk(!!themeBtn, '[桩] #btn-theme 存在');
  await shellA.openFile('A.md');
  await sleep(60);
  const themeCalls = { p: A.pc.theme, e: A.ec.theme };
  for (let i = 0; i < 50; i++) themeBtn.click();
  await sleep(600);
  console.log('  主题切换 50 次：window ' + winBefore + ' -> ' + sum(A.probe.win) +
    ' / document ' + docBefore + ' -> ' + sum(A.probe.doc) +
    ' / Preview.setTheme +' + (A.pc.theme - themeCalls.p) +
    ' / Editor.setTheme +' + (A.ec.theme - themeCalls.e));
  chk(sum(A.probe.win) === winBefore, '[桩] 50 次主题切换不新增 window 监听器', winBefore + ' -> ' + sum(A.probe.win));
  chk(sum(A.probe.doc) === docBefore, '[桩] 50 次主题切换不新增 document 监听器', docBefore + ' -> ' + sum(A.probe.doc));
  chk(A.pc.theme - themeCalls.p === 50, '[桩] 每次切换都恰好下发 1 次 Preview.setTheme',
    '实际 +' + (A.pc.theme - themeCalls.p));
  chk(A.ec.theme - themeCalls.e === 50, '[桩] 每次切换都恰好下发 1 次 Editor.setTheme',
    '实际 +' + (A.ec.theme - themeCalls.e));

  chk(A.probe.rejects.length === 0, '[桩] 无未捕获 Promise rejection',
    A.probe.rejects.length + ' 次 ' + JSON.stringify(A.probe.rejects.slice(0, 3)));
  chk(A.probe.errors.length === 0, '[桩] 无未捕获异常',
    A.probe.errors.length + ' 次 ' + JSON.stringify(A.probe.errors.slice(0, 3)));

  /* ============================================================
     B. 真环境：真 CodeMirror / 真 preview.js
     ============================================================ */
  console.log('\n---------- B. 真环境（真 CodeMirror + 真 preview.js） ----------');
  const B = bootReal(VAULT);
  const wb = B.w;
  const shellB = wb.mdreaderShell;
  await sleep(400);
  chk(!!shellB, '[真] app.js 启动');
  chk(!!wb.Editor && !wb.Editor.isFallback, '[真] CodeMirror 挂载成功（非 textarea 降级）');

  section('3. 真 destroy 是否清空宿主（10 轮）');
  const d0 = B.rc.destroy;
  for (let i = 0; i < 10; i++) {
    await shellB.openFile('A.md');
    await sleep(30);
    await shellB.openFile('B.md');
    await sleep(30);
    activeClose(wb);
    await sleep(60);
  }
  console.log('  10 轮后 mount=' + B.rc.mount + ' destroy=' + B.rc.destroy);
  chk(B.rc.destroy - d0 >= 10, '[真] 切标签时 Editor.destroy 真被调用', 'destroy +' + (B.rc.destroy - d0));
  chk(wb.document.querySelectorAll('#editor-host .cm-editor').length <= 1,
    '[真] 宿主里最多 1 个 CM 实例（无残留）',
    String(wb.document.querySelectorAll('#editor-host .cm-editor').length));
  chk(wb.Editor.path() === (shellB.state.active && shellB.state.active.path),
    '[真] Editor.path() 与活动标签一致', String(wb.Editor.path()) + ' vs ' + (shellB.state.active && shellB.state.active.path));

  section('4. 预览渲染 100 次后 DOM 节点数（真环境）');
  await shellB.openFile('C.md');
  await sleep(100);
  const samples = [];
  for (let i = 0; i < 100; i++) {
    await wb.Preview.render('# C\n\n同一段内容。\n\n- 列表 1\n- 列表 2\n');
    if (i === 0 || i === 9 || i === 49 || i === 99) samples.push({ i: i + 1, nodes: previewNodes(wb) });
  }
  await sleep(200);
  console.log('  节点数采样: ' + samples.map((s) => s.i + '→' + s.nodes).join('  '));
  const first = samples[0].nodes;
  const last = samples[samples.length - 1].nodes;
  chk(last <= first + 5, '[真] 100 次渲染后节点数不暴涨', first + ' -> ' + last);
  chk(samples.every((s) => s.nodes <= first + 5), '[真] 每个采样点都在基线附近', samples.map((s) => s.nodes).join(','));
  chk(wb.document.querySelectorAll('#preview-host .md-body').length === 1, '[真] 预览只有一个根 .md-body',
    String(wb.document.querySelectorAll('#preview-host .md-body').length));
  chk(styleLinks(wb) <= 6, '[真] 样式表数量有界', String(styleLinks(wb)));

  section('6. 未捕获 rejection（真环境收尾）');
  wb.chrome.webview.push('vault.changed', { path: 'C.md', kind: 'changed' });
  await shellB.openFile('A.md');
  await sleep(300);
  activeClose(wb);
  await sleep(800);
  console.log('  unhandledrejection: ' + (B.probe.rejects.length ? JSON.stringify(B.probe.rejects.slice(0, 5)) : '0 次'));
  console.log('  window error: ' + (B.probe.errors.length ? JSON.stringify(B.probe.errors.slice(0, 5)) : '0 次'));
  chk(B.probe.rejects.length === 0, '[真] 无未捕获 Promise rejection', B.probe.rejects.length + ' 次');
  chk(B.probe.errors.length === 0, '[真] 无未捕获异常（window error）', B.probe.errors.length + ' 次');

  console.log('');
  console.log('[桩] 监听器明细 window=' + baseA.winDetail);
  console.log('[桩] 监听器明细 document=' + baseA.docDetail);
  console.log('[真] 计数 mount=' + B.rc.mount + ' destroy=' + B.rc.destroy +
    ' load=' + B.rc.load + ' render=' + B.rc.render);
  console.log(fail === 0 ? 'LEAKS ALL PASS (' + total + ' 项)' : fail + '/' + total + ' FAILED');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
