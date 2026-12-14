/* bugs/layout.js — 真实排版探测（Playwright + Chromium）
 *
 * 打开 D:\temp\mdreader-snapshot-pre\assets\index.html，注入假宿主（window.chrome.webview），
 * 用一份压力文档（长 URL / 超长英文词 / 12 列宽表 / 大图 / 超长代码行 / 长中文段）在
 * 320 / 390 / 768 / 900 / 1024 / 1266 / 1920 七档视口下测真实 layout。
 *
 * 断言：零横向溢出（documentElement.scrollWidth === clientWidth 且无元素越界）、
 *       三栏宽度合计 ≤ 视口、长内容不撑破、字号 20px + 行宽 1000 不溢出、窄屏顶栏收纳不塌。
 *
 * 运行：node tests/js/bugs/layout.js
 * 依赖：D:\temp\cmtest\node_modules\playwright（含 chromium-1228）
 */
'use strict';

const fs = require('fs');
const path = require('path');

const PW_PATH = 'D:/temp/cmtest/node_modules/playwright';
const ROOT = (process.env.MDREADER_ROOT || 'D:/mdreader').replace(/\\/g, '/');
const PAGE_URL = 'file:///' + ROOT + '/assets/index.html';
const OUT = path.join(__dirname, '..', '..', 'out');
fs.mkdirSync(OUT, { recursive: true });

let pw;
try { pw = require(PW_PATH); } catch (e) {
  console.error('找不到 playwright：' + PW_PATH + '\n' + e.message);
  process.exit(2);
}

let fail = 0, pass = 0;
const chk = (cond, name, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (extra ? '  [' + extra + ']' : ''));
  cond ? pass++ : fail++;
};

/* ---------------- 假宿主（整块会被序列化进页面，函数内不许引用外部符号） ---------------- */
function fakeHost(writable) {
  const LONG_URL = 'https://example.com/' + Array.from({ length: 24 }, (_, i) => 'segment-' + i + '-abcdefghij').join('/') + '?q=' + 'x'.repeat(120);
  const LONG_WORD = 'Pneumonoultramicroscopicsilicovolcanoconiosis' + 'A'.repeat(150);
  const LONG_CODE = 'const payload = "' + 'B'.repeat(260) + '";';
  const wideHdr = '| ' + Array.from({ length: 12 }, (_, i) => '列标题' + (i + 1)).join(' | ') + ' |';
  const wideSep = '|' + Array.from({ length: 12 }, () => '---').join('|') + '|';
  const wideRow = '| ' + Array.from({ length: 12 }, () => '一段相当长的单元格内容用来把表格撑宽').join(' | ') + ' |';
  const MD = [
    '# 布局压力测试',
    '',
    '## 长 URL',
    '',
    LONG_URL,
    '',
    '## 超长英文单词',
    '',
    LONG_WORD,
    '',
    '## 宽表格',
    '',
    wideHdr, wideSep, wideRow, wideRow, wideRow,
    '',
    '## 大图（不存在 → 占位）',
    '',
    '![不存在的大图](huge-missing.png)',
    '',
    '## 超长代码行',
    '',
    '```js', LONG_CODE, '```',
    '',
    '## 长中文段落',
    '',
    ('这是一段用来验证行宽与换行的中文正文，' + '内容反复出现以便撑满整行。').repeat(18),
    ''
  ].join('\n');
  const files = { '压力测试.md': MD, '记忆库.md': '# 记忆库\n\n[[压力测试]]\n' };
  const now = Date.now();
  const notes = [];
  for (let i = 1; i <= 20; i++) {
    const p = 'note-' + String(i).padStart(2, '0') + '.md';
    files[p] = '# 笔记 ' + i + '\n\n用于标签栏宽度压力测试的一段正文。\n';
    notes.push({ name: p, path: p, isDir: false, mtime: now });
  }
  const dirs = { '': [
    { name: '记忆库.md', path: '记忆库.md', isDir: false, mtime: now },
    { name: '压力测试.md', path: '压力测试.md', isDir: false, mtime: now }
  ].concat(notes) };
  window.chrome = {
    webview: {
      _ls: [],
      addEventListener(t, cb) { if (t === 'message') this._ls.push(cb); },
      removeEventListener() { },
      postMessage(msg) {
        const reply = (body) => setTimeout(() => {
          this._ls.forEach(cb => cb({ data: Object.assign({ id: msg.id }, body) }));
        }, 0);
        switch (msg.cmd) {
          case 'vault.info':
            return reply({ ok: true, data: { root: 'C:\\fake\\vault', name: 'fake vault', fileCount: 2, writable: writable } });
          case 'vault.tree':
            return reply({ ok: true, data: dirs[msg.dir || ''] || [] });
          case 'file.read':
            return files[msg.path] == null
              ? reply({ ok: false, error: 'not-found' })
              : reply({ ok: true, data: { path: msg.path, content: files[msg.path], mtime: now, size: files[msg.path].length } });
          case 'file.write': {
            files[msg.path] = msg.content;
            return reply({ ok: true, data: { path: msg.path, mtime: now } });
          }
          case 'app.config':
            return reply({ ok: true, data: msg.key ? { key: msg.key, value: msg.value == null ? null : msg.value } : {} });
          case 'app.setWritable':
            return reply({ ok: true, data: { writable: !!msg.enabled } });
          case 'search':
            return reply({ ok: true, data: [] });
          case 'index.tags':
            return reply({ ok: true, data: [] });
          case 'index.stats':
            return reply({ ok: true, data: { files: 2, links: 1, broken: [] } });
          case 'index.backlinks':
            return reply({ ok: true, data: [] });
          default:
            return reply({ ok: true, data: {} });
        }
      }
    }
  };
}

/* 收集越界元素（排除本身可滚动的容器内部） */
const MEASURE = () => {
  const vw = document.documentElement.clientWidth;
  const bad = [];
  const scrollableAncestor = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (/(auto|scroll)/.test(s.overflowX) && p.scrollWidth > p.clientWidth) return true;
    }
    return false;
  };
  document.querySelectorAll('#app *').forEach(el => {
    if (el.closest('#palette-layer,#settings-layer,#modal-layer')) return;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden') return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return;
    if (r.right > vw + 1 || r.left < -1) {
      if (scrollableAncestor(el)) return;
      bad.push({
        tag: el.tagName.toLowerCase(),
        cls: (el.className || '').toString().slice(0, 40),
        left: Math.round(r.left), right: Math.round(r.right), w: Math.round(r.width)
      });
    }
  });
  const oob = bad.slice(0, 8);
  const de = document.documentElement;
  const rect = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top) };
  };
  const body = document.querySelector('#preview-host .md-body');
  const wrap = document.querySelector('#preview-host .table-wrap');
  const link = document.querySelector('#preview-host .md-body a[href^="http"]');
  const pLink = link && link.closest('p');
  const code = document.querySelector('#preview-host pre');
  const topbar = document.querySelector('#topbar');
  const topBtns = Array.from(document.querySelectorAll('#topbar .topbar-actions > button, #topbar .topbar-actions > .badge:not([hidden])'));
  return {
    vw: de.clientWidth, vh: de.clientHeight,
    docScroll: de.scrollWidth, docClient: de.clientWidth,
    bodyScroll: document.body.scrollWidth,
    app: rect('#app'), sidebar: rect('#sidebar'), panes: rect('#panes'),
    editor: rect('#editor-host'), preview: rect('#preview-host'),
    body: rect('#preview-host .md-body'),
    mdBodyScrollW: body ? body.scrollWidth : -1,
    mdBodyClientW: body ? body.clientWidth : -1,
    measure: body ? { applied: getComputedStyle(body).maxWidth } : null,
    linkW: link ? Math.round(link.getBoundingClientRect().width) : -1,
    linkScrollW: pLink ? pLink.scrollWidth : -1,
    linkClientW: pLink ? pLink.clientWidth : -1,
    tableWrapScroll: wrap ? wrap.scrollWidth : -1,
    tableWrapClient: wrap ? wrap.clientWidth : -1,
    codeScroll: code ? code.scrollWidth : -1,
    codeClient: code ? code.clientWidth : -1,
    topbarScroll: topbar ? topbar.scrollWidth : -1,
    topbarClient: topbar ? topbar.clientWidth : -1,
    topbarH: topbar ? Math.round(topbar.getBoundingClientRect().height) : -1,
    topBtns: topBtns.map(b => {
      const bb = b.getBoundingClientRect();
      return {
        id: b.id,
        w: Math.round(bb.width),
        right: Math.round(bb.right),
        displayed: getComputedStyle(b).display !== 'none' && bb.width > 0
      };
    }),
    sidebarVisible: (() => {
      const s = document.querySelector('#sidebar');
      if (!s) return false;
      const bb = s.getBoundingClientRect();
      return !document.querySelector('#app').classList.contains('is-sidebar-collapsed') && bb.width > 0 && getComputedStyle(s).display !== 'none';
    })(),
    overflowX: document.body.scrollWidth > de.clientWidth,
    oob: oob
  };
};

const VIEWPORTS = [320, 390, 768, 900, 1024, 1266, 1920];

(async () => {
  const started = Date.now();
  const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const browser = await pw.chromium.launch({
    headless: true,
    executablePath: fs.existsSync(EDGE) ? EDGE : undefined
  });
  const errsAll = [];

  /* 每个视口开一张全新页面（复现“以这个窗口尺寸启动”的真实路径，避免 resize 残留状态） */
  async function openAt(w, h) {
    const ctx = await browser.newContext({ deviceScaleFactor: 1, viewport: { width: w, height: h } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
    await page.addInitScript(fakeHost, false);
    await page.goto(PAGE_URL, { waitUntil: 'load' });
    await page.waitForSelector('#sidebar-body .tree-row[data-path="压力测试.md"]', { state: 'attached', timeout: 8000 });
    /* 窄屏初始侧栏是收起的（正确行为）：先展开再点树 */
    await page.evaluate(() => {
      const sb = document.getElementById('sidebar');
      if (!sb) return;
      const r = sb.getBoundingClientRect();
      const cs = getComputedStyle(sb);
      if (cs.display === 'none' || cs.visibility === 'hidden' || r.width === 0 || r.right <= 0) {
        const btn = document.getElementById('btn-sidebar');
        if (btn) btn.click();
      }
    });
    await page.waitForSelector('#sidebar-body .tree-row[data-path="压力测试.md"]', { state: 'visible', timeout: 8000 });
    await page.evaluate(() => document.querySelector('#sidebar-body .tree-row[data-path="压力测试.md"]').click());
    await page.waitForFunction(() => {
      const b = document.querySelector('#preview-host .md-body');
      return b && /布局压力测试/.test(b.textContent);
    }, { timeout: 8000 });
    await page.waitForTimeout(450);
    return { page, ctx, errs };
  }

  console.log('=== 视口矩阵（真实 Chromium 排版，每档独立启动） ===');
  let page = null;
  for (const w of VIEWPORTS) {
    const h = w <= 390 ? 780 : 900;
    const opened = await openAt(w, h);
    page = opened.page;
    errsAll.push(...opened.errs);
    const r = await page.evaluate(MEASURE);
    console.log('\n--- ' + w + 'px ---');
    chk(r.docScroll === r.docClient, 'documentElement 零横向溢出', `scrollWidth=${r.docScroll} clientWidth=${r.docClient}`);
    chk(r.oob.length === 0, '无元素越出视口左右边界', r.oob.length ? JSON.stringify(r.oob) : '');
    chk(r.editor && r.editor.w > 0 && r.preview && r.preview.w > 0, '编辑器/预览都有非零宽度', `${r.editor && r.editor.w} / ${r.preview && r.preview.w}`);

    if (w > 900) {
      const sum = (r.sidebarVisible ? r.sidebar.w : 0) + Math.round(r.panes.w);
      chk(r.sidebarVisible, '宽屏侧栏默认展开', r.sidebarVisible ? '' : 'sidebar hidden');
      chk(sum <= w, '侧栏 + 主区宽度合计 ≤ 视口', `${r.sidebarVisible ? r.sidebar.w : 0} + ${Math.round(r.panes.w)} = ${sum} ≤ ${w}`);
      chk(r.editor.left < r.preview.left, '宽屏左右分栏', `editor.left=${r.editor.left} preview.left=${r.preview.left}`);
      chk(r.editor.left >= (r.sidebarVisible ? r.sidebar.w : 0), '编辑器不被侧栏压住', `editor.left=${r.editor.left} ≥ sidebar.w=${r.sidebarVisible ? r.sidebar.w : 0}`);
    } else {
      chk(!r.sidebarVisible, '窄屏侧栏默认自动收起', String(r.sidebarVisible));
      chk(r.panes.w <= w && r.panes.h > 0, '窄屏主区宽度 ≤ 视口且未塌成零高', `${Math.round(r.panes.w)}×${Math.round(r.panes.h)} ≤ ${w}`);
      chk(r.editor.w > 0 && r.preview.w > 0 && Math.abs(r.editor.w - r.panes.w) <= 1, '窄屏编辑器占满宽度', `${r.editor.w} / ${Math.round(r.panes.w)}`);
      chk(r.editor.top < r.preview.top, '窄屏上下堆叠（编辑器在上）', `editor.top=${r.editor.top} preview.top=${r.preview.top}`);
      chk(r.editor.h + r.preview.h <= r.panes.h + 6, '窄屏上下两块高度合计不超出主区', `${r.editor.h}+${r.preview.h}=${r.editor.h + r.preview.h} vs ${Math.round(r.panes.h)}`);
      chk(r.editor.left >= r.sidebar.w - 1, '侧栏收起时编辑器不被覆盖', `editor.left=${r.editor.left} sidebar.w=${r.sidebar.w}`);

      /* 手动展开浮层侧栏 */
      await page.click('#btn-sidebar');
      await page.waitForTimeout(300);
      const s = await page.evaluate(MEASURE);
      chk(s.sidebarVisible && s.sidebar.w > 0, '点 ☰ 后浮层侧栏出现', `${s.sidebar && s.sidebar.w}px`);
      chk(s.sidebar.w <= w, '浮层侧栏宽度 ≤ 视口', `${s.sidebar && s.sidebar.w} ≤ ${w}`);
      chk(s.docScroll === s.docClient && s.oob.length === 0, '浮层侧栏展开后仍零横向溢出', `${s.docScroll}/${s.docClient} oob=${s.oob.length}`);
      chk(s.sidebar.right <= w + 1, '浮层侧栏右边界不越界', `${s.sidebar.right} ≤ ${w}`);
      const scrim = await page.evaluate(() => {
        const sc = document.querySelector('#sidebar-scrim');
        if (!sc || !sc.classList.contains('is-on')) return false;
        const rr = sc.getBoundingClientRect();
        return rr.width > 0 && rr.height > 0;
      });
      chk(scrim, '浮层侧栏配套遮罩可见（点外面能关）', String(scrim));
      await page.screenshot({ path: path.join(OUT, `layout-${w}-sidebar.png`) });
      await page.mouse.click(w - 8, Math.round(h / 2));   /* 点遮罩（侧栏右侧空白处）收起 */
      await page.waitForTimeout(250);
      const back = await page.evaluate(MEASURE);
      chk(!back.sidebarVisible, '点遮罩可收起侧栏', String(back.sidebarVisible));
      await page.screenshot({ path: path.join(OUT, `layout-${w}.png`) });
      checkContent(r, w);
      continue;
    }
    checkContent(r, w);
    await page.screenshot({ path: path.join(OUT, `layout-${w}.png`) });
  }

  /* 每档都要过的内容级检查：长内容不撑破、顶栏不溢出、按钮不裁切 */
  function checkContent(r, w) {
    chk(r.mdBodyScrollW <= r.mdBodyClientW + 1, '正文块自身不横向溢出（长 URL/长英文词）', `scrollW=${r.mdBodyScrollW} clientW=${r.mdBodyClientW}`);
    chk(r.linkScrollW <= r.linkClientW + 1, '长 URL 所在段落可换行不溢出', `p.scrollW=${r.linkScrollW} p.clientW=${r.linkClientW}`);
    chk(r.tableWrapScroll > r.tableWrapClient, '宽表格在自身容器内滚动（不撑破页面）', `scrollW=${r.tableWrapScroll} clientW=${r.tableWrapClient}`);
    chk(r.codeScroll >= r.codeClient, '超长代码行在 pre 内滚动', `pre.scrollW=${r.codeScroll} clientW=${r.codeClient}`);
    chk(r.topbarScroll <= r.topbarClient + 1, '顶栏无横向溢出', `scrollW=${r.topbarScroll} clientW=${r.topbarClient}`);
    chk(r.topbarH > 0 && r.topbarH <= 56, '顶栏高度未被挤爆', r.topbarH + 'px');
    const shown = r.topBtns.filter(b => b.displayed);
    const clipped = r.topBtns.filter(b => b.displayed && (b.right > r.vw + 1 || b.w === 0));
    chk(clipped.length === 0, '可见的顶栏按钮都完整显示、未收成 0 宽', clipped.length ? JSON.stringify(clipped) : shown.map(b => b.id + '=' + b.w).join(' '));
    chk(r.topBtns.some(b => b.id === 'btn-more' && b.displayed), '「更多」按钮始终可用（收纳出口）', JSON.stringify(r.topBtns.filter(b => b.id === 'btn-more')));
    chk(r.body && r.body.w <= w, '版心宽度 ≤ 视口', r.body ? r.body.w + ' ≤ ' + w : 'no body');
  }

  /* 断点边界：CSS `max-width:900px` 与 JS `innerWidth < 900` 必须同一边界 */
  console.log('\n=== 900px 断点一致性（CSS 浮层 vs JS 判定） ===');
  for (const w of [899, 900, 901]) {
    const opened = await openAt(w, 800);
    errsAll.push(...opened.errs);
    const r = await opened.page.evaluate(() => {
      const sb = document.querySelector('#sidebar');
      const sc = document.querySelector('#sidebar-scrim');
      const cs = getComputedStyle(sb);
      const b = sb.getBoundingClientRect();
      const panes = document.querySelector('#panes').getBoundingClientRect();
      return {
        visible: b.width > 0 && cs.display !== 'none',
        fixed: cs.position === 'fixed',
        sbW: Math.round(b.width),
        scrim: !!sc && sc.classList.contains('is-on'),
        ariaExpanded: document.querySelector('#btn-sidebar').getAttribute('aria-expanded'),
        editorLeft: Math.round(document.querySelector('#editor-host').getBoundingClientRect().left),
        panesLeft: Math.round(panes.left)
      };
    });
    console.log(`  ${w}px: visible=${r.visible} fixed=${r.fixed} w=${r.sbW} scrim=${r.scrim} aria-expanded=${r.ariaExpanded}`);
    chk(!(r.visible && r.fixed && !r.scrim), `${w}px：浮层侧栏必须配遮罩（否则无法点击外部关闭）`, `fixed=${r.fixed} visible=${r.visible} scrim=${r.scrim}`);
    chk(!(r.visible && !r.fixed && r.editorLeft < r.sbW - 1), `${w}px：内联侧栏不覆盖编辑器`, `editor.left=${r.editorLeft} sidebar.w=${r.sbW}`);
    chk(r.ariaExpanded === String(r.visible), `${w}px：☰ 的 aria-expanded 与实际可见性一致`, `aria-expanded=${r.ariaExpanded} visible=${r.visible}`);
    if (w === 900) await opened.page.screenshot({ path: path.join(OUT, 'layout-900-initial-overlay.png') });
    await opened.ctx.close();
  }

  /* DPI 150%（物理 1.5x）：CSS 像素不应变，验证不因缩放溢出 */
  console.log('\n=== DPI 150%（deviceScaleFactor=1.5, 窗口 1266 CSS 宽） ===');
  {
    const dctx = await browser.newContext({ viewport: { width: 1266, height: 900 }, deviceScaleFactor: 1.5 });
    const dpage = await dctx.newPage();
    await dpage.addInitScript(fakeHost, false);
    await dpage.goto(PAGE_URL, { waitUntil: 'load' });
    await dpage.waitForSelector('#sidebar-body .tree-row[data-path="压力测试.md"]', { timeout: 8000 });
    await dpage.evaluate(() => document.querySelector('#sidebar-body .tree-row[data-path="压力测试.md"]').click());
    await dpage.waitForTimeout(600);
    const r = await dpage.evaluate(MEASURE);
    console.log(`  dpr=${await dpage.evaluate(() => window.devicePixelRatio)} vw=${r.vw} scroll=${r.docScroll}/${r.docClient}`);
    chk(r.docScroll === r.docClient, 'DPI150% 零横向溢出', `${r.docScroll}/${r.docClient}`);
    chk(r.oob.length === 0, 'DPI150% 无越界元素', JSON.stringify(r.oob));
    chk(r.sidebarVisible && r.sidebar.w === 248, 'DPI150% 侧栏宽度不变（248 CSS px）', `${r.sidebar && r.sidebar.w}`);
    chk(Math.abs(r.editor.w - r.preview.w) <= 1, 'DPI150% 分栏仍等宽', `${r.editor.w}/${r.preview.w}`);
    await dpage.screenshot({ path: path.join(OUT, 'layout-dpi150.png') });
    await dctx.close();
  }

  /* 收纳后的功能可达性：窄屏 btn-theme 被 CSS 隐藏，⋯ 菜单里必须还有「切换主题」 */
  console.log('\n=== 窄屏顶栏收纳 · 功能可达性 ===');
  for (const w of [390, 900]) {
    const opened = await openAt(w, 800);
    errsAll.push(...opened.errs);
    await opened.page.click('#btn-more');
    await opened.page.waitForTimeout(250);
    const menu = await opened.page.evaluate(() => {
      const box = document.querySelector('#floating-menu');
      return {
        text: (box ? box.textContent : '').replace(/\s+/g, ' ').trim(),
        found: !!box,
        role: box ? box.getAttribute('role') : null,
        docOverflow: document.documentElement.scrollWidth !== document.documentElement.clientWidth
      };
    });
    chk(menu.found && menu.role === 'menu', `${w}px：⋯ 菜单打开且 role=menu`, String(menu.role));
    chk(/切换主题/.test(menu.text), `${w}px：⋯ 菜单里有「切换主题」（顶栏图标被收纳后功能不丢）`, JSON.stringify(menu.text.slice(0, 80)));
    chk(!menu.docOverflow, `${w}px：菜单展开时无横向溢出`, '');
    await opened.page.screenshot({ path: path.join(OUT, `layout-${w}-menu.png`) });
    await opened.page.keyboard.press('Escape');
    await opened.page.waitForTimeout(200);
    await opened.ctx.close();
  }

  /* 字体/行宽在独立页面里测（避免标签栏、大图改动污染） */
  console.log('\n=== 字号 20px + 行宽 1000px ===');
  for (const w of [390, 900, 1266, 1920]) {
    const opened = await openAt(w, 900);
    errsAll.push(...opened.errs);
    await opened.page.evaluate(() => {
      const app = document.querySelector('#app');
      app.style.setProperty('--doc-size', '20px');
      app.style.setProperty('--measure', '1000px');
    });
    await opened.page.waitForTimeout(300);
    const r = await opened.page.evaluate(MEASURE);
    console.log('--- ' + w + 'px @20/1000 ---');
    chk(r.docScroll === r.docClient, `字号20+行宽1000 零横向溢出（${w}）`, `scrollW=${r.docScroll} clientW=${r.docClient}`);
    chk(r.oob.length === 0, `字号20+行宽1000 无越界元素（${w}）`, r.oob.length ? JSON.stringify(r.oob) : '');
    chk(r.mdBodyScrollW <= r.mdBodyClientW + 1, `字号20+行宽1000 正文不溢出（${w}）`, `${r.mdBodyScrollW} ≤ ${r.mdBodyClientW}`);
    chk(r.measure && r.measure.applied === '1000px', `字号20+行宽1000 生效（${w}）`, r.measure ? JSON.stringify(r.measure) : '');
    if (w === 390) await opened.page.screenshot({ path: path.join(OUT, 'layout-390-font20.png') });
    await opened.ctx.close();
  }

  /* 3000px 宽图不撑破 */
  console.log('\n=== 大图 ===');
  const big = await openAt(390, 800);
  errsAll.push(...big.errs);
  page = big.page;
  await page.waitForTimeout(200);
  const img = await page.evaluate(async () => {
    const body = document.querySelector('#preview-host .md-body');
    const cv = document.createElement('canvas');
    cv.width = 3000; cv.height = 60;
    const g = cv.getContext('2d');
    g.fillStyle = '#1c5f8d'; g.fillRect(0, 0, 3000, 60);
    const el = document.createElement('img');
    el.alt = '三千像素宽测试图';
    el.src = cv.toDataURL('image/png');
    body.appendChild(el);
    await new Promise(r => { el.onload = r; el.onerror = r; setTimeout(r, 800); });
    const b = body.getBoundingClientRect();
    const i = el.getBoundingClientRect();
    const de = document.documentElement;
    return {
      naturalW: el.naturalWidth, imgW: Math.round(i.width), bodyW: Math.round(b.width),
      scrollW: de.scrollWidth, clientW: de.clientWidth, maxW: getComputedStyle(el).maxWidth
    };
  });
  chk(img.naturalW === 3000, '测试图原图 3000px 宽', String(img.naturalW));
  chk(img.imgW <= img.bodyW + 1, '3000px 宽的图被压到版心内', `${img.imgW} ≤ ${img.bodyW}（max-width:${img.maxW}）`);
  chk(img.scrollW === img.clientW, '大图不撑破页面', `${img.scrollW} / ${img.clientW}`);
  await page.screenshot({ path: path.join(OUT, 'layout-390-bigimg.png') });

  /* 多标签：20 个标签把标签栏撑满后不越出视口 */
  console.log('\n=== 标签栏（20 个文件） ===');
  const many = await openAt(390, 800);
  errsAll.push(...many.errs);
  const tabs = await many.page.evaluate(async () => {
    const shell = window.mdreaderShell;
    for (let i = 1; i <= 20; i++) {
      await shell.openFile('note-' + String(i).padStart(2, '0') + '.md');
    }
    await new Promise(r => setTimeout(r, 500));
    const tb = document.querySelector('#tabbar');
    const de = document.documentElement;
    const list = Array.from(document.querySelectorAll('#tabbar .tab')).map(t => t.getBoundingClientRect());
    return {
      count: list.length,
      scrollW: tb.scrollWidth, clientW: tb.clientWidth,
      overflowRight: Math.round(Math.max(0, ...list.map(r => r.right))),
      docScroll: de.scrollWidth, docClient: de.clientWidth,
      vw: de.clientWidth
    };
  });
  chk(tabs.count >= 2 && tabs.count <= 20, '标签数受 20 上限约束', 'tabs=' + tabs.count);
  chk(tabs.docScroll === tabs.docClient, '20 标签后页面仍零横向溢出', `${tabs.docScroll} / ${tabs.docClient}`);
  chk(tabs.scrollW >= tabs.clientW, '标签栏内容超出时可横向滚动（未把页面撑宽）', `scrollW=${tabs.scrollW} clientW=${tabs.clientW}`);
  chk(tabs.overflowRight <= tabs.vw + 1, '标签右边界不出视口', `${tabs.overflowRight} ≤ ${tabs.vw}`);

  const errsReal = errsAll.filter(e => !/ERR_NAME_NOT_RESOLVED|ERR_FILE_NOT_FOUND|net::ERR/.test(e));
  chk(errsReal.length === 0, '全程无 JS 报错（忽略 fixture 缺图导致的网络错误）', errsReal.slice(0, 3).join(' | ') || '仅缺图网络错误 ' + (errsAll.length - errsReal.length) + ' 条');

  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log(fail ? 'LAYOUT: FAIL' : 'LAYOUT: ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e); process.exit(2); });
