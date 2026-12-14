/* bugs/settings.js — 设置面板（Ctrl+,）行为测试，jsdom，真跑 assets/app.js
 *
 * 探测点（对应 tests/BUGS.md「设置」行 + CONTRACT 配置键）：
 *   字号 14/20 边界、越界 30 宿主 clamped 后 UI 回滚、行宽 600/1000/越界、
 *   主题三态 + localStorage + 重载保持、恢复默认、侧栏开关与布局、三种关闭方式、
 *   快速拖动滑杆的 IPC 次数
 *
 * 需要 jsdom：
 *   $env:NODE_PATH="D:\temp\mdv\node_modules"; node tests\js\bugs\settings.js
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

/* ---------- 假宿主：app.config 带范围夹紧，和 demoApi 的 ui.* 语义一致 ---------- */
function makeHost(w, cfg) {
  cfg = cfg || {};
  const listeners = [];
  const store = cfg.store || Object.assign({}, cfg.config || {});
  const stats = { posts: [], configWrites: [] };
  const RANGES = { 'ui.fontSize': [14, 20], 'ui.lineWidth': [600, 1000], 'ui.sidebarW': [180, 480], 'ui.split': [0.2, 0.8] };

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
          reply({ data: { root: 'C:/vault', name: 'vault', fileCount: 3, writable: false } });
          return;
        case 'vault.tree':
          reply({ data: [
            { name: '记忆库.md', path: '记忆库.md', isDir: false, mtime: 1 },
            { name: '工作日志', path: '工作日志', isDir: true, mtime: 1 },
          ] });
          return;
        case 'app.config': {
          if (msg.key == null) { reply({ data: store }); return; }
          if (msg.value === undefined) { reply({ data: store[msg.key] }); return; }
          const k = String(msg.key);
          if (RANGES[k]) {
            const r = RANGES[k];
            const v = Number(msg.value);
            if (!isFinite(v)) { reply({ ok: false, error: 'invalid' }); return; }
            const clamped = v < r[0] ? r[0] : (v > r[1] ? r[1] : v);
            store[k] = clamped;
            stats.configWrites.push({ key: k, sent: v, stored: clamped });
            const out = { key: k, value: clamped };
            if (clamped !== v) out.clamped = true;
            reply({ data: out });
            return;
          }
          store[k] = msg.value;
          stats.configWrites.push({ key: k, sent: msg.value, stored: msg.value });
          reply({ data: { key: k, value: msg.value } });
          return;
        }
        case 'index.stats': reply({ data: { files: 3, links: 0, broken: [] } }); return;
        case 'index.tags': reply({ data: [] }); return;
        case 'index.backlinks': reply({ data: [] }); return;
        case 'file.read': reply({ data: { path: msg.path, content: '# x\n', mtime: 1, size: 4 } }); return;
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
  await sleep((cfg && cfg.bootWait) || 250);
  return { w, dom, host, errors };
}

function ctrlComma(w) {
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true, cancelable: true }));
}
function fire(w, node, type) {
  node.dispatchEvent(new w.Event(type, { bubbles: true }));
}
function cssVar(w, name) {
  return w.document.getElementById('app').style.getPropertyValue(name);
}

(async function main() {
  /* ================= 1. Ctrl+, 打开 + 初始同步 ================= */
  console.log('=== 1. Ctrl+, 打开设置 ===');
  let env = await boot();
  let w = env.w;
  let doc = w.document;
  const layer = doc.getElementById('settings-layer');
  const app = doc.getElementById('app');
  const f = doc.getElementById('set-font');
  const m = doc.getElementById('set-measure');
  const fo = doc.getElementById('set-font-out');
  const mo = doc.getElementById('set-measure-out');

  chk(layer.hidden === true, '初始设置面板隐藏');
  ctrlComma(w);
  await sleep(80);
  chk(layer.hidden === false, 'Ctrl+, 后面板可见');
  chk(doc.activeElement === doc.getElementById('settings-close'), '焦点落在关闭按钮',
    '实际=' + (doc.activeElement && (doc.activeElement.id || doc.activeElement.tagName)));
  chk(f.value === '16' && fo.textContent === '16', '字号控件初值 16');
  chk(m.value === '720' && mo.textContent === '720', '行宽控件初值 720');
  chk(cssVar(w, '--doc-size') === '16px', 'CSS --doc-size = 16px', cssVar(w, '--doc-size'));
  chk(cssVar(w, '--measure') === '720px', 'CSS --measure = 720px', cssVar(w, '--measure'));

  /* ================= 2. 字号边界 14 / 20 ================= */
  console.log('\n=== 2. 字号 14 / 20 边界 ===');
  f.value = '14';
  fire(w, f, 'input');
  await sleep(20);
  chk(w.mdreaderShell.state.fontSize === 14, '字号 14：state=14');
  chk(fo.textContent === '14', '字号 14：output=14');
  chk(cssVar(w, '--doc-size') === '14px', '字号 14：CSS 变量同步', cssVar(w, '--doc-size'));

  f.value = '20';
  fire(w, f, 'input');
  await sleep(20);
  chk(w.mdreaderShell.state.fontSize === 20, '字号 20：state=20');
  chk(fo.textContent === '20', '字号 20：output=20');
  chk(cssVar(w, '--doc-size') === '20px', '字号 20：CSS 变量同步', cssVar(w, '--doc-size'));

  f.value = '30';   // 浏览器/jsdom 会把 range 值夹到 max
  chk(f.value === '20', 'range 输入框自身把 30 夹到 20', 'value=' + JSON.stringify(f.value));
  fire(w, f, 'input');
  await sleep(20);
  chk(w.mdreaderShell.state.fontSize === 20, '滑杆不可能送出 30：state 仍 20');
  chk(env.host.stats.configWrites.every((x) => x.key !== 'ui.fontSize' || x.sent <= 20),
    '发往宿主的 ui.fontSize 从未越界', JSON.stringify(env.host.stats.configWrites.slice(-2)));

  /* ================= 3. 越界 30 → 宿主 clamped → UI 回滚 ================= */
  console.log('\n=== 3. 越界 30：宿主 clamped → UI 回滚到 20 ===');
  w.mdreaderShell.prefs.apply('fontSize', 20);   // 起点 20
  await sleep(20);
  const writesBefore = env.host.stats.configWrites.length;
  await w.mdreaderShell.prefs.set('fontSize', 30);
  await sleep(30);
  const clampWrite = env.host.stats.configWrites.slice(writesBefore).find((x) => x.key === 'ui.fontSize' && x.sent === 30);
  chk(!!clampWrite, '越界值 30 真的发到了宿主');
  chk(clampWrite && clampWrite.stored === 20, '假宿主按契约夹到 20');
  chk(w.mdreaderShell.state.fontSize === 20, 'clamped 后 state 回滚到 20', 'state=' + w.mdreaderShell.state.fontSize);
  chk(f.value === '20', 'clamped 后滑杆回滚到 20', 'slider=' + f.value);
  chk(fo.textContent === '20', 'clamped 后 output 回滚到 20', 'output=' + fo.textContent);
  chk(cssVar(w, '--doc-size') === '20px', 'clamped 后 CSS 回滚到 20px', cssVar(w, '--doc-size'));
  chk(/超出范围/.test(doc.getElementById('status').textContent),
    '状态栏提示「设置超出范围」', JSON.stringify(doc.getElementById('status').textContent));

  /* ================= 4. 行宽 600 / 1000 / 越界 ================= */
  console.log('\n=== 4. 行宽 600 / 1000 / 越界 ===');
  m.value = '600';
  fire(w, m, 'input');
  await sleep(20);
  chk(w.mdreaderShell.state.measure === 600 && mo.textContent === '600', '行宽 600：state/output 同步');
  chk(cssVar(w, '--measure') === '600px', '行宽 600：CSS 同步', cssVar(w, '--measure'));

  m.value = '1000';
  fire(w, m, 'input');
  await sleep(20);
  chk(w.mdreaderShell.state.measure === 1000 && mo.textContent === '1000', '行宽 1000：state/output 同步');
  chk(cssVar(w, '--measure') === '1000px', '行宽 1000：CSS 同步', cssVar(w, '--measure'));

  await w.mdreaderShell.prefs.set('lineWidth', 1200);
  await sleep(30);
  chk(w.mdreaderShell.state.measure === 1000, '行宽越界 1200 → 回滚 1000', 'state=' + w.mdreaderShell.state.measure);
  chk(m.value === '1000' && mo.textContent === '1000', '行宽越界后控件回滚 1000', 'slider=' + m.value);
  chk(cssVar(w, '--measure') === '1000px', '行宽越界后 CSS 回滚 1000px', cssVar(w, '--measure'));

  /* ================= 5. 主题三态 + localStorage + 配置落盘 ================= */
  console.log('\n=== 5. 主题三态 / localStorage / 持久化 ===');
  function pickTheme(v) {
    const r = doc.querySelector('input[name="set-theme"][value="' + v + '"]');
    r.checked = true;
    fire(w, r, 'change');
    return r;
  }
  const rDark = pickTheme('dark');
  await sleep(40);
  chk(w.mdreaderShell.state.theme === 'dark', '选「深色」：state.theme=dark');
  chk(doc.documentElement.dataset.theme === 'dark', '选「深色」：html data-theme=dark');
  chk(w.localStorage.getItem('mdreader.theme') === 'dark', '选「深色」：localStorage 记录 dark',
    JSON.stringify(w.localStorage.getItem('mdreader.theme')));
  chk(env.host.store['ui.theme'] === 'dark', '选「深色」：ui.theme 已写入宿主');
  chk(rDark.checked, '「深色」单选保持选中');

  pickTheme('light');
  await sleep(40);
  chk(w.mdreaderShell.state.theme === 'light' && doc.documentElement.dataset.theme === 'light', '切「浅色」生效');
  chk(w.localStorage.getItem('mdreader.theme') === 'light' && env.host.store['ui.theme'] === 'light', '浅色已持久化');

  pickTheme('auto');
  await sleep(40);
  chk(w.mdreaderShell.state.theme === 'auto', '切「跟随系统」：state=auto');
  chk(doc.documentElement.dataset.theme === 'light', '跟随系统在 jsdom（prefers-dark=false）解析为 light');
  chk(doc.querySelector('input[name="set-theme"][value="auto"]').checked, '跟随系统单选选中');
  chk(env.host.store['ui.theme'] === 'auto', 'auto 已写入宿主');

  /* ================= 6. 重载后保持 ================= */
  console.log('\n=== 6. 重载后保持（同配置重开） ===');
  pickTheme('dark');
  await sleep(40);
  f.value = '18';
  fire(w, f, 'input');
  m.value = '900';
  fire(w, m, 'input');
  await sleep(60);
  const store = env.host.store;
  chk(store['ui.theme'] === 'dark' && store['ui.fontSize'] === 18 && store['ui.lineWidth'] === 900,
    '重载前配置已落盘', JSON.stringify({ theme: store['ui.theme'], font: store['ui.fontSize'], width: store['ui.lineWidth'] }));

  const env2 = await boot({ store: store });
  const w2 = env2.w;
  const doc2 = w2.document;
  chk(w2.mdreaderShell.state.theme === 'dark', '重载后 state.theme=dark');
  chk(doc2.documentElement.dataset.theme === 'dark', '重载后首屏 data-theme=dark');
  chk(w2.mdreaderShell.state.fontSize === 18, '重载后字号 18', 'state=' + w2.mdreaderShell.state.fontSize);
  chk(w2.mdreaderShell.state.measure === 900, '重载后行宽 900', 'state=' + w2.mdreaderShell.state.measure);
  chk(doc2.getElementById('set-font').value === '18' && doc2.getElementById('set-font-out').textContent === '18',
    '重载后设置面板控件显示 18');
  chk(doc2.getElementById('set-measure').value === '900', '重载后设置面板控件显示 900');
  chk(doc2.querySelector('input[name="set-theme"][value="dark"]').checked, '重载后「深色」单选选中');
  chk(doc2.getElementById('app').style.getPropertyValue('--doc-size') === '18px', '重载后 CSS 字号 18px');
  chk(w2.localStorage.getItem('mdreader.theme') === 'dark', '重载后 localStorage 仍 dark');

  /* 首帧脚本：localStorage 优先，避免闪白 */
  const headScript = (HTML.match(/<script>([\s\S]*?)<\/script>/) || [])[1] || '';
  const d3 = new JSDOM('<!doctype html><html data-theme="light"><head></head><body></body></html>', { url: 'https://mdreader.local/', runScripts: 'outside-only' });
  d3.window.localStorage.setItem('mdreader.theme', 'dark');
  d3.window.eval(headScript);
  chk(d3.window.document.documentElement.dataset.theme === 'dark',
    'index.html 首帧脚本按 localStorage 定 dark（防闪白）', d3.window.document.documentElement.dataset.theme);

  /* ================= 7. 恢复默认 ================= */
  console.log('\n=== 7. 恢复默认 ===');
  ctrlComma(w);
  await sleep(60);
  const sidebarBox = doc.getElementById('set-sidebar');
  chk(sidebarBox.checked === true, '恢复默认前：侧栏勾选');
  sidebarBox.checked = false;
  fire(w, sidebarBox, 'change');
  await sleep(40);
  chk(app.classList.contains('is-sidebar-collapsed'), '取消勾选后侧栏收起');
  sidebarBox.checked = false;            // syncSettingsUI 会重设，这里先不管
  doc.getElementById('settings-reset').click();
  await sleep(80);
  chk(w.mdreaderShell.state.theme === 'auto', '恢复默认：theme=auto');
  chk(w.mdreaderShell.state.fontSize === 16, '恢复默认：fontSize=16');
  chk(w.mdreaderShell.state.measure === 720, '恢复默认：measure=720');
  chk(f.value === '16' && fo.textContent === '16', '恢复默认：字号控件 16');
  chk(m.value === '720' && mo.textContent === '720', '恢复默认：行宽控件 720');
  chk(!app.classList.contains('is-sidebar-collapsed'), '恢复默认：侧栏重新展开');
  chk(sidebarBox.checked === true, '恢复默认：侧栏勾选恢复');
  chk(doc.querySelector('input[name="set-theme"][value="auto"]').checked, '恢复默认：主题单选回 auto');
  chk(env.host.store['ui.fontSize'] === 16 && env.host.store['ui.lineWidth'] === 720 && env.host.store['ui.theme'] === 'auto',
    '恢复默认：三项都写回宿主', JSON.stringify(env.host.store));
  chk(/恢复默认/.test(doc.getElementById('status').textContent), '状态栏提示「设置已恢复默认」');

  /* ================= 8. 侧栏开关往返 ================= */
  console.log('\n=== 8. 侧栏开 → 关 → 再开 ===');
  sidebarBox.checked = true;
  fire(w, sidebarBox, 'change');
  await sleep(120);
  chk(!app.classList.contains('is-sidebar-collapsed'), '勾选：侧栏展开');
  chk(doc.getElementById('btn-sidebar').getAttribute('aria-expanded') === 'true', '勾选：aria-expanded=true');
  chk(doc.querySelectorAll('#sidebar-body .tree-item, #sidebar-body .tree-list').length > 0, '侧栏内容已重建');

  sidebarBox.checked = false;
  fire(w, sidebarBox, 'change');
  await sleep(60);
  chk(app.classList.contains('is-sidebar-collapsed'), '取消：侧栏收起');
  chk(doc.getElementById('btn-sidebar').getAttribute('aria-expanded') === 'false', '取消：aria-expanded=false');
  chk(env.host.store.sidebarVisible === false, '取消：sidebarVisible=false 落盘');

  sidebarBox.checked = true;
  fire(w, sidebarBox, 'change');
  await sleep(120);
  chk(!app.classList.contains('is-sidebar-collapsed'), '再勾选：侧栏恢复');
  chk(env.host.store.sidebarVisible === true, '再勾选：sidebarVisible=true 落盘');

  /* ================= 9. 三种关闭 + 焦点归还 ================= */
  console.log('\n=== 9. Esc / 遮罩 / 关闭按钮 / 完成 ===');
  if (layer.hidden === false) { doc.getElementById('settings-done').click(); await sleep(40); }
  const opener = doc.getElementById('btn-more');
  function openAgain() {
    opener.focus();
    ctrlComma(w);
  }
  openAgain();
  await sleep(80);
  chk(layer.hidden === false && doc.activeElement === doc.getElementById('settings-close'), '重新打开：面板可见、焦点在关闭按钮');
  w.document.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  chk(layer.hidden === true, 'Esc 关闭设置');
  chk(doc.activeElement === opener, 'Esc 后焦点回到打开前元素', '实际=' + (doc.activeElement && doc.activeElement.id));

  openAgain();
  await sleep(80);
  layer.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true }));
  chk(layer.hidden === true, '点遮罩（target=layer）关闭设置');
  chk(doc.activeElement === opener, '遮罩关闭后焦点归还');

  openAgain();
  await sleep(80);
  doc.getElementById('settings-close').click();
  chk(layer.hidden === true, '× 按钮关闭设置');
  chk(doc.activeElement === opener, '× 关闭后焦点归还');

  openAgain();
  await sleep(80);
  doc.getElementById('settings-done').click();
  chk(layer.hidden === true, '「完成」按钮关闭设置');
  chk(doc.activeElement === opener, '完成后焦点归还');

  /* ================= 10. 拖滑杆的 IPC 次数 ================= */
  console.log('\n=== 10. 快速拖动滑杆：IPC 次数 ===');
  openAgain();
  await sleep(80);
  const before = env.host.stats.posts.filter((p) => p.cmd === 'app.config').length;
  const t0 = w.performance.now();
  for (let i = 0; i < 200; i++) {
    f.value = String(14 + (i % 7));
    fire(w, f, 'input');
  }
  const ms = w.performance.now() - t0;
  await sleep(120);
  const after = env.host.stats.posts.filter((p) => p.cmd === 'app.config').length;
  const ipc = after - before;
  console.log('  200 次 input 事件 → ' + ipc + ' 次 app.config postMessage，同步耗时 ' + ms.toFixed(1) + 'ms');
  chk(ipc <= 20, '拖动 200 次 IPC ≤ 20（有合并/节流）', '实际=' + ipc);
  chk(w.mdreaderShell.state.fontSize >= 14 && w.mdreaderShell.state.fontSize <= 20, '拖动后字号仍在合法区间',
    'state=' + w.mdreaderShell.state.fontSize);

  /* ================= 11. 异常汇总 ================= */
  console.log('\n=== 11. 汇总 ===');
  chk(env.errors.length === 0, '设置面板全程无未捕获异常', env.errors.slice(0, 2).join(' | '));
  chk(env2.errors.length === 0, '重载实例无未捕获异常', env2.errors.slice(0, 2).join(' | '));

  console.log('');
  console.log(fail === 0 ? 'SETTINGS ALL PASS' : fail + ' FAILED');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(2); });
