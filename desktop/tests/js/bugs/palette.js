/* bugs/palette.js — 命令面板（Ctrl+P）行为测试，jsdom，真跑 assets/app.js
 *
 * 探测点（对应 tests/BUGS.md「命令面板」行）：
 *   空查询内置命令 / 中文·英文模糊匹配 / 无结果空态 / ↑↓ 环绕 / Enter / Esc 焦点归还 /
 *   IME 组合期不误触发 / 1000 文件过滤耗时 / 文件名注入不执行 / 打开不存在文件的错误路径
 *
 * 需要 jsdom：
 *   $env:NODE_PATH="D:\temp\mdv\node_modules"; node tests\js\bugs\palette.js
 * 只读产品代码，不改 assets/**。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

/* 产品快照（D:/mdreader/assets/app.js 正在被并行改写，快照是本轮被测的冻结版本） */
const ROOT = process.env.MDREADER_ROOT || 'D:/temp/mdreader-snapshot-pre';
const HTML = fs.readFileSync(path.join(ROOT, 'assets/index.html'), 'utf8');
const APP = fs.readFileSync(path.join(ROOT, 'assets/app.js'), 'utf8');

let fail = 0;
const chk = (c, n, extra) => {
  console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : ''));
  if (!c) fail++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 假宿主：按 cmd 直接回包，统计 postMessage ---------- */
function makeHost(w, cfg) {
  cfg = cfg || {};
  const listeners = [];
  const files = (cfg.files || []).slice();
  const missing = cfg.missing || {};
  const store = Object.assign({}, cfg.config || {});
  const stats = { posts: [], readCalls: [], configWrites: [] };

  function treeOf(dir) {
    const pre = dir ? dir.replace(/\/$/, '') + '/' : '';
    const dirs = new Set();
    const rows = [];
    files.forEach((p) => {
      if (p.indexOf(pre) !== 0) return;
      const rest = p.slice(pre.length);
      const i = rest.indexOf('/');
      if (i >= 0) dirs.add(rest.slice(0, i));
      else rows.push({ name: rest, path: pre + rest, isDir: false, mtime: 1 });
    });
    Array.from(dirs).sort().forEach((d) => rows.unshift({ name: d, path: pre + d, isDir: true, mtime: 1 }));
    return rows;
  }

  const host = {
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    removeEventListener(type, fn) {
      if (type !== 'message') return;
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    postMessage(msg) {
      stats.posts.push(msg);
      const reply = (obj) => {
        const ev = { data: Object.assign({ id: msg.id, ok: true }, obj) };
        listeners.slice().forEach((fn) => fn(ev));
      };
      switch (msg.cmd) {
        case 'vault.info':
          reply({ data: { root: 'C:/vault', name: 'vault', fileCount: files.length, writable: cfg.writable === true } });
          return;
        case 'vault.tree':
          reply({ data: treeOf(msg.dir || '') });
          return;
        case 'app.config': {
          if (msg.key == null) { reply({ data: store }); return; }
          if (msg.value === undefined) { reply({ data: store[msg.key] }); return; }
          const ranges = { 'ui.fontSize': [14, 20], 'ui.lineWidth': [600, 1000], 'ui.sidebarW': [180, 480], 'ui.split': [0.2, 0.8] };
          const k = String(msg.key);
          if (ranges[k]) {
            const r = ranges[k];
            const v = Number(msg.value);
            if (!isFinite(v)) { reply({ ok: false, error: 'invalid' }); return; }
            const clamped = v < r[0] ? r[0] : (v > r[1] ? r[1] : v);
            store[k] = clamped;
            stats.configWrites.push({ key: k, value: v, stored: clamped });
            const out = { key: k, value: clamped };
            if (clamped !== v) out.clamped = true;
            reply({ data: out });
            return;
          }
          store[k] = msg.value;
          reply({ data: { key: k, value: msg.value } });
          return;
        }
        case 'index.stats': reply({ data: { files: files.length, links: 0, broken: [] } }); return;
        case 'index.tags': reply({ data: [] }); return;
        case 'index.backlinks': reply({ data: [] }); return;
        case 'file.read':
          stats.readCalls.push(msg.path);
          if (missing[msg.path]) { reply({ ok: false, error: missing[msg.path] }); return; }
          reply({ data: { path: msg.path, content: '# ' + msg.path + '\n', mtime: 1, size: 10 } });
          return;
        case 'file.write': reply({ data: { path: msg.path, mtime: 2 } }); return;
        case 'search': reply({ data: [] }); return;
        default: reply({ data: {} });
      }
    },
  };
  w.chrome = { webview: host };
  return { stats, store };
}

async function boot(cfg) {
  const dom = new JSDOM(HTML, {
    url: 'https://mdreader.local/index.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  const errors = [];
  w.addEventListener('error', (e) => errors.push('window.error: ' + (e && (e.message || e))));
  w.addEventListener('unhandledrejection', (e) => errors.push('unhandledrejection: ' + (e && e.reason)));
  const host = makeHost(w, cfg);
  w.eval(APP);
  await sleep(cfg && cfg.bootWait ? cfg.bootWait : 250);
  return { w, dom, host, errors };
}

function ctrlP(w) {
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', {
    key: 'p', ctrlKey: true, bubbles: true, cancelable: true,
  }));
}
function key(w, el, k, extra) {
  const ev = new w.KeyboardEvent('keydown', Object.assign({ key: k, bubbles: true, cancelable: true }, extra || {}));
  el.dispatchEvent(ev);
  return ev;
}
function rows(w) {
  return Array.from(w.document.querySelectorAll('#palette-list .palette-item'));
}
function kinds(w) {
  return rows(w).map((r) => (r.querySelector('.palette-kind') || {}).textContent);
}
function titles(w) {
  return rows(w).map((r) => (r.querySelector('.palette-title') || {}).textContent);
}
function selIdx(w) {
  return rows(w).findIndex((r) => r.classList.contains('is-sel'));
}
function type(w, value) {
  const pin = w.document.getElementById('palette-input');
  pin.value = value;
  pin.dispatchEvent(new w.Event('input', { bubbles: true }));
}

(async function main() {
  /* ================= 1. 打不开就全废：Ctrl+P + 空查询 ================= */
  console.log('=== 1. Ctrl+P 打开 / 空查询显示内置命令 ===');
  let env = await boot({ files: ['记忆库.md', '工作日志/技术踩坑.md', '工作日志/INDEX.md', '会议记录.md'] });
  let w = env.w;
  let doc = w.document;
  const layer = doc.getElementById('palette-layer');
  const input = doc.getElementById('palette-input');

  chk(layer.hidden === true, '初始命令面板隐藏');
  ctrlP(w);
  await sleep(120);
  chk(layer.hidden === false, 'Ctrl+P 后面板可见');
  chk(doc.activeElement === input, '焦点落在 #palette-input');
  chk(input.value === '', '空查询');
  const cmdKinds = kinds(w);
  chk(cmdKinds.length >= 8 && cmdKinds.slice(0, 8).every((k) => k === '命令'),
    '空查询先列出内置命令', '前 8 项=' + JSON.stringify(cmdKinds.slice(0, 8)));
  chk(titles(w).indexOf('打开设置') >= 0 && titles(w).indexOf('全库搜索') >= 0, '内置命令含「打开设置 / 全库搜索」');
  chk(input.getAttribute('aria-activedescendant') === 'palette-opt-' + selIdx(w),
    'aria-activedescendant 指向当前选中项');
  chk(doc.getElementById('palette-opt-' + selIdx(w)) !== null, '选中项 id 真实存在');

  /* ================= 2. 模糊匹配：中文 / 英文 / 拼音 ================= */
  console.log('\n=== 2. 中文 / 英文 / 拼音模糊匹配 ===');
  type(w, '记忆');
  await sleep(30);
  chk(titles(w)[0] === '记忆库', '中文「记忆」首项=记忆库', '实际=' + JSON.stringify(titles(w).slice(0, 3)));
  chk(kinds(w)[0] === '文件', '文件结果 kind=文件');

  type(w, 'jicuo');  // 「技术踩坑」拼音前缀
  await sleep(30);
  console.log('  KNOWN  拼音「jicuo」不参与匹配（PAL-02 已知限制，不引拼音库），实际=' +
    JSON.stringify(titles(w).slice(0, 5)));

  type(w, 'settings');
  await sleep(30);
  chk(titles(w)[0] === '打开设置', '英文「settings」命中 打开设置', '实际=' + JSON.stringify(titles(w).slice(0, 3)));

  type(w, '设置');
  await sleep(30);
  chk(titles(w)[0] === '打开设置', '中文「设置」命中 打开设置', '实际=' + JSON.stringify(titles(w).slice(0, 3)));

  type(w, 'shezhi'); // 「设置」拼音
  await sleep(30);
  console.log('  KNOWN  拼音「shezhi」不参与匹配（PAL-02 已知限制），实际=' +
    JSON.stringify(titles(w).slice(0, 3)));

  /* ================= 3. 无结果空态 ================= */
  console.log('\n=== 3. 无结果空态 ===');
  type(w, 'ᚠᛇzzz不存在');
  await sleep(30);
  const empty = doc.querySelector('#palette-list .palette-empty');
  chk(rows(w).length === 0, '无匹配时列表为空');
  chk(!!empty, '出现空态节点');
  chk(empty && /没有匹配项|正在索引/.test(empty.textContent), '空态文案可读', empty ? JSON.stringify(empty.textContent) : '');
  chk(input.hasAttribute('aria-activedescendant') === false, '空态移除 aria-activedescendant');

  /* ================= 4. ↑↓ 环绕 + Home/End ================= */
  console.log('\n=== 4. ↑↓ 环绕 ===');
  type(w, '');
  await sleep(30);
  const n = rows(w).length;
  chk(n > 2, '重新列出 ' + n + ' 项用于环绕测试');
  chk(selIdx(w) === 0, '初始选中第 0 项');
  key(w, input, 'ArrowUp');
  chk(selIdx(w) === n - 1, '第 0 项按 ↑ 环绕到末项', 'sel=' + selIdx(w) + '/' + (n - 1));
  key(w, input, 'ArrowDown');
  chk(selIdx(w) === 0, '末项按 ↓ 环绕回第 0 项', 'sel=' + selIdx(w));
  key(w, input, 'End');
  chk(selIdx(w) === n - 1, 'End 跳到末项');
  key(w, input, 'Home');
  chk(selIdx(w) === 0, 'Home 回到首项');

  /* ================= 5. Enter 打开文件 ================= */
  console.log('\n=== 5. Enter 打开选中文件 ===');
  type(w, '会议');
  await sleep(30);
  chk(titles(w)[0] === '会议记录', '过滤到唯一文件');
  const readBefore = env.host.stats.readCalls.length;
  key(w, input, 'Enter');
  await sleep(120);
  chk(layer.hidden === true, 'Enter 后面板关闭');
  chk(env.host.stats.readCalls.length === readBefore + 1, 'harness 收到 1 次 file.read');
  chk(env.host.stats.readCalls[env.host.stats.readCalls.length - 1] === '会议记录.md', 'file.read 路径正确');
  chk(w.mdreaderShell.state.tabs.length === 1, '打开 1 个标签');

  /* ================= 6. Esc 关闭 + 焦点归还 ================= */
  console.log('\n=== 6. Esc 关闭 / 焦点归还 ===');
  const opener = doc.getElementById('btn-more');
  opener.focus();
  chk(doc.activeElement === opener, '前置条件：焦点在 #btn-more');
  ctrlP(w);
  await sleep(80);
  chk(layer.hidden === false && doc.activeElement === input, '再次打开、焦点进面板');
  key(w, input, 'Escape');
  chk(layer.hidden === true, 'Esc 关闭面板');
  chk(doc.activeElement === opener, '焦点回到打开前元素 #btn-more', '实际=' + (doc.activeElement && (doc.activeElement.id || doc.activeElement.tagName)));

  /* ================= 7. IME 组合期不误触发 ================= */
  console.log('\n=== 7. IME 组合期不误触发 ===');
  /* 7a：组合中按 Enter（选词确认）不得执行选中项 */
  opener.focus();
  ctrlP(w);
  await sleep(80);
  type(w, '技术');            // 只命中尚未打开过的「技术踩坑」
  await sleep(30);
  chk(titles(w)[0] === '技术踩坑', '7a 前置：过滤到未打开的文件', JSON.stringify(titles(w).slice(0, 2)));
  const tabsBeforeIme = w.mdreaderShell.state.tabs.length;
  const readsBeforeIme = env.host.stats.readCalls.length;
  input.dispatchEvent(new w.CompositionEvent('compositionstart', { bubbles: true, data: '' }));
  const enterIme = key(w, input, 'Enter', { isComposing: true });
  await sleep(100);
  chk(layer.hidden === false, 'IME 组合中按 Enter（isComposing）不关闭面板',
    '默认被 preventDefault=' + enterIme.defaultPrevented);
  chk(env.host.stats.readCalls.length === readsBeforeIme, 'IME 组合中按 Enter 未发起 file.read',
    'read 增量=' + (env.host.stats.readCalls.length - readsBeforeIme));
  chk(w.mdreaderShell.state.tabs.length === tabsBeforeIme, 'IME 组合中按 Enter 未新建标签');

  /* 7b：组合中按 Esc（取消输入）不得关闭面板 */
  input.dispatchEvent(new w.CompositionEvent('compositionstart', { bubbles: true, data: '' }));
  const escIme = key(w, input, 'Escape', { isComposing: true });
  await sleep(30);
  chk(layer.hidden === false, 'IME 组合中按 Esc 不关闭面板', '默认被 preventDefault=' + escIme.defaultPrevented);
  input.dispatchEvent(new w.CompositionEvent('compositionend', { bubbles: true, data: '技术' }));

  /* 组合结束后同一按键必须恢复正常 */
  key(w, input, 'Escape');
  chk(layer.hidden === true, '组合结束后 Esc 正常关闭面板');

  /* ================= 8. 1000 文件过滤耗时 ================= */
  console.log('\n=== 8. 1000 文件过滤耗时 ===');
  const big = [];
  for (let i = 0; i < 1000; i++) big.push('笔记/项目' + i + '-方案说明.md');
  const env2 = await boot({ files: big, bootWait: 700 });
  const w2 = env2.w;
  ctrlP(w2);
  await sleep(300);   // 等 ensureFileIndex 把 1000 条灌进 fileIndex
  const pin2 = w2.document.getElementById('palette-input');
  chk(w2.mdreaderShell && w2.document.getElementById('palette-layer').hidden === false, '1000 文件下命令面板已开');
  const t0 = w2.performance.now();
  pin2.value = '项目99';
  pin2.dispatchEvent(new w2.Event('input', { bubbles: true }));
  const ms = w2.performance.now() - t0;
  const n2 = rows(w2).length;
  console.log('  过滤「项目99」耗时 ' + ms.toFixed(1) + 'ms，命中 ' + n2 + ' 行');
  chk(ms < 100, `1000 文件过滤 ${ms.toFixed(1)}ms < 100ms`);
  chk(n2 > 0 && w2.document.querySelector('#palette-list .palette-title').textContent.indexOf('项目99') >= 0,
    '结果首项包含查询串');

  /* ================= 9. 文件名注入不得执行 ================= */
  console.log('\n=== 9. 文件名里的 <img onerror> 不执行 ===');
  const env3 = await boot({
    files: ['恶意/<img src=x onerror="window.__paletteXss=1">.md', '正常笔记.md'],
  });
  const w3 = env3.w;
  w3.__paletteXss = undefined;
  ctrlP(w3);
  await sleep(150);
  type(w3, '恶意');
  await sleep(120);
  const list3 = w3.document.getElementById('palette-list');
  chk(list3.querySelector('img') === null, '面板里没有注入的 <img>');
  chk(list3.innerHTML.indexOf('<img') < 0, 'innerHTML 里没有真实 <img> 标签', JSON.stringify(list3.innerHTML.slice(0, 90)));
  chk(list3.innerHTML.indexOf('&lt;img') >= 0, '文件名里的尖括号被转义成实体');
  chk(w3.__paletteXss === undefined, '<img onerror> 未执行');
  const t3 = (list3.querySelector('.palette-title') || {}).textContent || '';
  chk(t3.indexOf('<img') === 0, '文件名按纯文本显示', JSON.stringify(t3));

  /* ================= 10. 打开不存在的文件 ================= */
  console.log('\n=== 10. 打开不存在文件 → 友好错误 ===');
  const env4 = await boot({ files: ['幽灵.md', '实体.md'], missing: { '幽灵.md': 'notfound' } });
  const w4 = env4.w;
  ctrlP(w4);
  await sleep(120);
  type(w4, '幽灵');
  await sleep(30);
  key(w4, w4.document.getElementById('palette-input'), 'Enter');
  await sleep(150);
  const statusEl = w4.document.getElementById('status');
  chk(w4.document.getElementById('palette-layer').hidden === true, '错误后命令面板已关闭');
  chk(w4.mdreaderShell.state.tabs.length === 0, '失败文件未建标签');
  chk(/打开失败/.test(statusEl.textContent), '状态栏提示「打开失败」', JSON.stringify(statusEl.textContent));
  chk(/notfound/.test(statusEl.textContent), '错误码透出 notfound');
  chk(statusEl.className.indexOf('is-err') >= 0, '状态栏用错误样式');
  ctrlP(w4);
  await sleep(80);
  chk(w4.document.getElementById('palette-layer').hidden === false, '错误后应用未崩，面板可再次打开');

  /* ================= 11. 只在只读态出现「开启编辑」 ================= */
  console.log('\n=== 11. 可写态不应再列「开启编辑」 ===');
  const envW = await boot({ files: ['a.md'], writable: true });
  const wW = envW.w;
  chk(wW.mdreaderShell.state.writable === true, '前置：宿主返回 writable=true');
  ctrlP(wW);
  await sleep(100);
  type(wW, '');
  await sleep(30);
  chk(titles(wW).indexOf('开启编辑') < 0, '可写态命令面板不列「开启编辑」',
    JSON.stringify(titles(wW).filter((t) => /编辑/.test(t))));
  chk(titles(wW).indexOf('打开设置') >= 0, '可写态其它命令仍在');

  /* ================= 12. 异常汇总 ================= */
  console.log('\n=== 12. 汇总 ===');
  chk(env.errors.length === 0, '空/常规 vault：无未捕获异常', env.errors.slice(0, 2).join(' | '));
  chk(w2 && env2.errors.length === 0, '1000 文件：无未捕获异常', env2.errors.slice(0, 2).join(' | '));
  chk(env3.errors.length === 0, '注入文件名：无未捕获异常', env3.errors.slice(0, 2).join(' | '));
  chk(env4.errors.length === 0, '错误路径：无未捕获异常', env4.errors.slice(0, 2).join(' | '));
  chk(envW.errors.length === 0, '可写态：无未捕获异常', envW.errors.slice(0, 2).join(' | '));

  console.log('');
  console.log(fail === 0 ? 'PALETTE ALL PASS' : fail + ' FAILED');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(2); });
