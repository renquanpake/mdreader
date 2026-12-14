/* 单文件模式（库外打开）：壳层行为回归
 * 运行：$env:NODE_PATH='D:\temp\mdv\node_modules'; node tests\js\bugs\singlefile.js
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const ROOT = (process.env.MDREADER_ROOT || 'D:/mdreader').replace(/\\/g, '/');
const html = fs.readFileSync(path.join(ROOT, 'assets/index.html'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'assets/app.js'), 'utf8');

let fail = 0;
const chk = (c, n, extra) => { console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '   ' + extra : '')); if (!c) fail++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeHost(w) {
  const listeners = [];
  const host = {
    addEventListener(t, fn) { if (t === 'message') listeners.push(fn); },
    removeEventListener(t, fn) { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
    postMessage(msg) {
      const reply = (data) => setTimeout(() => listeners.slice().forEach((fn) => fn({ data: Object.assign({ id: msg.id, ok: true }, data) })), 0);
      switch (msg.cmd) {
        case 'vault.info': return reply({ data: { root: 'C:/vault', name: 'vault', fileCount: 2, writable: false, singleFile: false } });
        case 'vault.tree': return reply({ data: [] });
        case 'app.config': return reply({ data: {} });
        case 'index.stats': return reply({ data: { files: 0, links: 0, broken: [] } });
        case 'index.tags': return reply({ data: [] });
        case 'index.backlinks': return reply({ data: [] });
        case 'file.read': return reply({ data: { path: msg.path, content: '# hi\n', mtime: 0, size: 4 } });
        default: return reply({ data: {} });
      }
    },
  };
  w.chrome = { webview: host };
}

(async function main() {
  const dom = new JSDOM(html, { url: 'https://mdreader.local/index.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  makeHost(w);
  w.eval(appJs);
  await sleep(200);
  const shell = w.mdreaderShell;
  const doc = w.document;
  chk(!!shell, 'app.js 启动');
  const stab = (t) => doc.querySelector('.stab[data-tab="' + t + '"]');
  chk(stab('search').disabled === false, '正常库：搜索可用');

  shell.simulateHostEvent({ event: 'root.changed', data: { root: 'D:/loose', name: 'loose', fileCount: 3, singleFile: true, writable: false } });
  await sleep(150);
  chk(shell.state.singleFile === true, 'root.changed 后 singleFile=true');
  chk(stab('search').disabled === true && stab('tags').disabled === true, '单文件：搜索/标签禁用');
  chk(/单文件/.test(doc.getElementById('vault-meta').textContent), '顶栏显示「单文件 · N 篇」', doc.getElementById('vault-meta').textContent);
  const bl = doc.querySelector('#backlinks .bl-empty');
  chk(!!bl && /单文件模式/.test(bl.textContent), '反链区提示单文件模式', bl && bl.textContent);

  stab('search').click();
  await sleep(50);
  chk(shell.state.sidebarTab === 'tree', '单文件：点搜索仍停在文件树');

  shell.simulateHostEvent({ event: 'root.changed', data: { root: 'C:/vault', name: 'vault', fileCount: 2, singleFile: false, writable: false } });
  await sleep(150);
  chk(shell.state.singleFile === false && stab('search').disabled === false, '切回正常库：搜索恢复');

  console.log('');
  console.log(fail === 0 ? 'SINGLEFILE ALL PASS' : fail + ' FAILED');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
