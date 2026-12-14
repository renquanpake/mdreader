/* 顶栏写权按钮互斥性 headless 验证（jsdom，不需要 Chrome）
 *
 * 断言：
 *   1. writable=false / true 两种状态下，顶栏可见按钮里的「只读模式 / 编辑中」永远只有一个
 *   2. 全文档不出现旧按钮文案「开启编辑」
 *   3. 切换过程中按钮 disabled（防连点），切换完成后恢复
 *   4. 空状态（没有打开任何文件）时按钮可见 —— 新建/重命名都需要先开写权，藏起来就没入口
 *
 * 需要 jsdom：
 *   $env:NODE_PATH="D:\temp\mdv\node_modules"; node tests\js\topbar.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const ROOT = 'D:/mdreader';
const html = fs.readFileSync(path.join(ROOT, 'assets/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'assets/app.js'), 'utf8');

let fail = 0;
const chk = (cond, name, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (extra ? '   ' + extra : ''));
  if (!cond) fail++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- 假宿主：把 app.js 的 postMessage 当 IPC，按 cmd 直接回包 ---------- */
function makeHost(w, state) {
  const listeners = [];
  const host = {
    addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
    removeEventListener(type, fn) {
      if (type !== 'message') return;
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    postMessage(msg) {
      const reply = (data) => {
        const ev = { data: Object.assign({ id: msg.id, ok: true }, data) };
        listeners.slice().forEach((fn) => fn(ev));
      };
      const cmd = msg.cmd;
      if (cmd === 'app.setWritable') {
        const enabled = msg.enabled === true;
        // 故意延迟：验证切换期间按钮 disabled
        setTimeout(() => { state.writable = enabled; reply({ data: { writable: enabled } }); }, 60);
        return;
      }
      if (cmd === 'vault.info') {
        reply({ data: { root: 'C:/vault', name: 'vault', fileCount: 2, writable: state.writable } });
        return;
      }
      if (cmd === 'vault.tree') { reply({ data: [] }); return; }
      if (cmd === 'app.config') { reply({ data: {} }); return; }
      if (cmd === 'index.stats') { reply({ data: { files: 0, links: 0, broken: [] } }); return; }
      if (cmd === 'index.tags') { reply({ data: [] }); return; }
      if (cmd === 'index.backlinks') { reply({ data: [] }); return; }
      if (cmd === 'file.read') {
        reply({ data: { path: msg.path, content: '# hi\n', mtime: 0, size: 4 } });
        return;
      }
      reply({ data: {} });
    },
  };
  w.chrome = { webview: host };
}

/* ---------- 顶栏里真正看得见的按钮文案 ---------- */
function visibleTopbarButtons(w) {
  const top = w.document.getElementById('topbar');
  if (!top) return [];
  return Array.from(top.querySelectorAll('button'))
    .filter((b) => !b.hidden && w.getComputedStyle(b).display !== 'none')
    .map((b) => (b.textContent || '').trim());
}

/* 图标按钮的 textContent 是单个符号，顺带把 id 打出来好认 */
function visibleTopbarIds(w) {
  const top = w.document.getElementById('topbar');
  if (!top) return [];
  return Array.from(top.querySelectorAll('button'))
    .filter((b) => !b.hidden && w.getComputedStyle(b).display !== 'none')
    .map((b) => '#' + (b.id || '<no-id>'));
}

(async function main() {
  const state = { writable: false };
  const dom = new JSDOM(html, {
    url: 'https://mdreader.local/index.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const w = dom.window;
  makeHost(w, state);

  w.eval(appJs);
  await sleep(150);            // 等 boot 里的 api 链跑完

  const shell = w.mdreaderShell;
  chk(!!shell, 'app.js 启动，window.mdreaderShell 存在');

  const doc = w.document;
  const btn = doc.getElementById('btn-writable');
  chk(!!btn, '#btn-writable 存在');

  /* --- 状态一：只读 --- */
  const ro = visibleTopbarButtons(w);
  console.log('  writable=false -> ' + JSON.stringify(ro) + '  ' + JSON.stringify(visibleTopbarIds(w)));
  chk(ro.filter((t) => t === '只读模式').length === 1, '只读态只有一个「只读模式」');
  chk(ro.filter((t) => t === '编辑中').length === 0, '只读态不出现「编辑中」');
  chk(ro.filter((t) => t === '开启编辑').length === 0, '只读态不出现旧文案「开启编辑」');
  chk(!btn.hidden, '空状态也显示写权按钮（新建/重命名需要它）');
  chk(btn.getAttribute('aria-pressed') === 'false', 'aria-pressed=false');

  /* --- 切换中：disabled --- */
  btn.click();
  await sleep(10);
  chk(btn.disabled === true, '切换请求未返回时按钮 disabled');
  await sleep(200);

  /* --- 状态二：可写 --- */
  const rw = visibleTopbarButtons(w);
  console.log('  writable=true  -> ' + JSON.stringify(rw) + '  ' + JSON.stringify(visibleTopbarIds(w)));
  chk(rw.filter((t) => t === '编辑中').length === 1, '可写态只有一个「编辑中」');
  chk(rw.filter((t) => t === '只读模式').length === 0, '可写态不出现「只读模式」');
  chk(btn.disabled === false, '切换完成后按钮恢复可点');
  chk(btn.getAttribute('aria-pressed') === 'true', 'aria-pressed=true');
  chk(state.writable === true, '宿主收到 app.setWritable(true)');

  /* --- 切回去 --- */
  btn.click();
  await sleep(200);
  const back = visibleTopbarButtons(w);
  chk(back.filter((t) => t === '只读模式').length === 1 && back.filter((t) => t === '编辑中').length === 0,
    '切回只读：只剩「只读模式」');

  /* --- 全文档搜旧文案 --- */
  chk(doc.body.textContent.indexOf('开启编辑') < 0, '全文档无「开启编辑」残留');

  /* --- 互斥的硬约束：两个状态词永不同时出现 --- */
  chk(!(ro.includes('只读模式') && ro.includes('编辑中')) &&
      !(rw.includes('只读模式') && rw.includes('编辑中')), '两种状态词从不并存');

  console.log('');
  console.log(fail === 0 ? 'TOPBAR ALL PASS' : fail + ' FAILED');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
