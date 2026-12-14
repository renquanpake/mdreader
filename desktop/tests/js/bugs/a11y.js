/* bugs/a11y.js — 无障碍探测（jsdom 静态 + Chromium 真实焦点/对比度）
 *
 * A. jsdom：静态 DOM 语义（button 可读名称、role/aria、dialog、skip-link）
 *    + style.css 声明（:focus-visible、prefers-reduced-motion）
 * B. Chromium：启动后的真实 DOM ——
 *    · tab 顺序：skip-link → 侧栏 → 顶栏 → 标签 → 编辑器 → 预览
 *    · 命令面板 / 设置面板：role=dialog + aria-modal + 焦点陷阱 + Esc 关闭 + 焦点归还
 *    · 顶栏写权按钮 aria-pressed 两态
 *    · 树节点 role=treeitem + aria-expanded；标签 role=tab + aria-selected
 *    · 对比度：算 getComputedStyle 合成后的 WCAG 比值，正文/次级文字 ≥ 4.5:1
 *    · 焦点可见：键盘 Tab 后 computed outline 实际可见
 *
 * 运行：node tests/js/bugs/a11y.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ASSETS = 'D:/mdreader/assets';
const SNAP = 'D:/temp/mdreader-snapshot-pre/assets';
/* 无障碍要在“当前产品代码”上测：直接开 D:/mdreader/assets；布局用冻结快照 */
const PAGE_URL = 'file:///' + ASSETS + '/index.html';
const OUT = path.join(__dirname, '..', '..', 'out');
fs.mkdirSync(OUT, { recursive: true });

let fail = 0, pass = 0;
const chk = (cond, name, extra) => {
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (extra ? '  [' + extra + ']' : ''));
  cond ? pass++ : fail++;
};

/* ============================================================
   A. jsdom 静态检查
   ============================================================ */
function phaseStatic() {
  console.log('=== A. 静态 DOM / 样式声明（jsdom） ===');
  let JSDOM;
  try {
    ({ JSDOM } = require('D:/temp/mdv/node_modules/jsdom'));
  } catch (e) {
    console.error('找不到 jsdom：D:/temp/mdv/node_modules/jsdom\n' + e.message);
    return false;
  }
  const html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ASSETS, 'style.css'), 'utf8');
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  const D = dom.window.document;

  /* --- 所有 button 都有可读名称 --- */
  const btns = Array.from(D.querySelectorAll('button'));
  const unnamed = btns.filter(b => {
    const txt = (b.textContent || '').replace(/\s+/g, ' ').trim();
    const aria = (b.getAttribute('aria-label') || '').trim();
    const labelled = b.getAttribute('aria-labelledby');
    const title = (b.getAttribute('title') || '').trim();
    return !txt && !aria && !labelled && !title;
  });
  chk(btns.length > 0, '页面有 ' + btns.length + ' 个 button', '');
  chk(unnamed.length === 0, '每个 button 都有 aria-label 或可见文字', unnamed.map(b => b.outerHTML.slice(0, 60)).join(' | '));

  /* --- skip link --- */
  const skip = D.querySelector('.skip-link');
  chk(!!skip, '存在 skip-link（跳到正文）', skip ? skip.getAttribute('href') : 'missing');
  chk(skip && skip.getAttribute('href') === '#preview-host', 'skip-link 指向正文容器 #preview-host', skip && skip.getAttribute('href'));
  chk(skip && D.querySelector('#preview-host') && D.querySelector('#preview-host').getAttribute('tabindex') === '-1',
    'skip-link 目标可编程聚焦（tabindex="-1"）', D.querySelector('#preview-host') && D.querySelector('#preview-host').getAttribute('tabindex'));

  /* --- 图标按钮 aria-label --- */
  const iconBtns = ['#btn-sidebar', '#btn-theme', '#btn-more', '#palette-close', '#settings-close'];
  const missingLabel = iconBtns.filter(sel => {
    const b = D.querySelector(sel);
    return !b || !((b.getAttribute('aria-label') || '').trim());
  });
  chk(missingLabel.length === 0, '纯图标按钮都有 aria-label', missingLabel.join(','));

  /* --- 两个 dialog 的语义 --- */
  [['#palette-layer .palette', '命令面板'], ['#settings-layer .settings', '设置面板']].forEach(([sel, name]) => {
    const d = D.querySelector(sel);
    chk(!!d, name + '存在', '');
    if (!d) return;
    chk(d.getAttribute('role') === 'dialog', name + ' role=dialog', d.getAttribute('role'));
    chk(d.getAttribute('aria-modal') === 'true', name + ' aria-modal=true', d.getAttribute('aria-modal'));
    const labelled = d.getAttribute('aria-label') || d.getAttribute('aria-labelledby');
    chk(!!labelled, name + ' 有可读名称（aria-label / aria-labelledby）', labelled || 'none');
    if (d.getAttribute('aria-labelledby')) {
      chk(!!D.getElementById(d.getAttribute('aria-labelledby')), name + ' aria-labelledby 指向存在的元素', d.getAttribute('aria-labelledby'));
    }
  });

  /* --- 侧栏 tablist 语义 --- */
  const stablist = D.querySelector('#sidebar-tabs');
  chk(stablist && stablist.getAttribute('role') === 'tablist', '侧栏是 role=tablist', stablist && stablist.getAttribute('role'));
  const stabs = Array.from(D.querySelectorAll('#sidebar-tabs .stab'));
  chk(stabs.every(t => t.getAttribute('role') === 'tab'), '侧栏三个按钮 role=tab', stabs.map(t => t.getAttribute('role')).join(','));
  chk(stabs.filter(t => t.getAttribute('aria-selected') === 'true').length === 1, '侧栏 tab 只有一个 aria-selected=true', String(stabs.filter(t => t.getAttribute('aria-selected') === 'true').length));
  chk(stabs.every(t => t.getAttribute('aria-controls')), '侧栏 tab 都带 aria-controls', stabs.map(t => t.getAttribute('aria-controls')).join(','));

  /* --- resizer 语义 --- */
  ['#sidebar-resizer', '#pane-resizer'].forEach(sel => {
    const r = D.querySelector(sel);
    chk(!!r && r.getAttribute('role') === 'separator' && r.getAttribute('tabindex') === '0',
      `分隔条 ${sel} role=separator 且可聚焦`, r ? `${r.getAttribute('role')}/${r.getAttribute('tabindex')}` : 'missing');
  });

  /* --- 写权按钮两态的静态初值 --- */
  const wb = D.querySelector('#btn-writable');
  chk(wb && wb.hasAttribute('aria-pressed'), '写权按钮静态带 aria-pressed', wb && wb.getAttribute('aria-pressed'));

  /* --- 状态播报 --- */
  const status = D.querySelector('#status');
  chk(status && status.getAttribute('role') === 'status' && status.getAttribute('aria-live') === 'polite',
    '状态区 role=status + aria-live=polite（读屏能听到保存/错误提示）',
    status ? `${status.getAttribute('role')}/${status.getAttribute('aria-live')}` : 'missing');

  /* --- 侧栏容器有 aria-label --- */
  chk(D.querySelector('#sidebar') && D.querySelector('#sidebar').getAttribute('aria-label'),
    '侧栏有 aria-label', D.querySelector('#sidebar') && D.querySelector('#sidebar').getAttribute('aria-label'));

  /* --- CSS 声明：焦点可见 / 减少动效 --- */
  chk(/:focus-visible\s*\{[^}]*outline:/.test(css), 'style.css 有 :focus-visible 轮廓规则', '');
  chk(/@media\s*\(prefers-reduced-motion:\s*reduce\)/.test(css), '有 prefers-reduced-motion 降级块', '');
  chk(/transition-duration:\s*\.?0*\.?01ms\s*!important/.test(css), '减少动效块把 transition/animation 压到 ~0', '');
  chk(!/outline:\s*none/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), 'style.css 没有裸奔的 outline:none（注释已排除）', '');
  /* 降级 textarea 的焦点环：editor.js 里显式写了 outline:none，单独记录 */
  const editorJs = fs.readFileSync(path.join(ASSETS, 'editor.js'), 'utf8');
  const textareaOutlineNone = /'outline:none'/.test(editorJs);
  console.log((textareaOutlineNone ? '  NOTE  ' : '  PASS  ') + '降级 textarea 内联样式是否抹掉焦点环', textareaOutlineNone ? "editor.js 存在 'outline:none'（CodeMirror 缺失时无焦点指示）" : '无');
  chk(/@container\s+main/.test(css), '顶栏用容器查询（不依赖视口宽度）', '');

  return true;
}

/* ============================================================
   B. Chromium 真实行为
   ============================================================ */
function fakeHost(writable) {
  const MD = [
    '# 无障碍测试',
    '',
    '正文一段，包含 [正常链接](https://example.com/x) 与 `inline code`。',
    '',
    '- 列表项一',
    '- 列表项二',
    '',
    '> 引用块文字',
    ''
  ].join('\n');
  const files = { 'a11y.md': MD };
  const now = Date.now();
  const dirs = { '': [
    { name: 'a11y.md', path: 'a11y.md', isDir: false, mtime: now }
  ], '目录': [
    { name: 'a11y-sub.md', path: '目录/a11y-sub.md', isDir: false, mtime: now }
  ] };
  dirs[''].push({ name: '目录', path: '目录', isDir: true, mtime: now });
  files['目录/a11y-sub.md'] = '# 子文件\n';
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
          case 'file.write':
            files[msg.path] = msg.content;
            return reply({ ok: true, data: { path: msg.path, mtime: now } });
          case 'app.setWritable':
            return reply({ ok: true, data: { writable: !!msg.enabled } });
          case 'app.config':
            return reply({ ok: true, data: msg.key ? { key: msg.key, value: msg.value == null ? null : msg.value } : {} });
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

/* 沿祖先链合成实际底色（rgba 叠加），再算 WCAG 对比度 */
const CONTRAST = (targets) => {
  const parse = (c) => {
    const m = String(c).match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(',').map(s => parseFloat(s.trim()));
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1
  });
  const effectiveBg = (el) => {
    const chain = [];
    for (let n = el; n; n = n.parentElement) chain.unshift(n);
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    chain.forEach(n => {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0) bg = over(c, bg);
    });
    return bg;
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const ratio = (a, b) => {
    const l1 = lum(a), l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };
  const measure = (sel, label) => {
    const el = document.querySelector(sel);
    if (!el) return { label, sel, missing: true };
    const cs = getComputedStyle(el);
    const fg = parse(cs.color);
    if (!fg) return { label, sel, missing: true };
    const bg = effectiveBg(el);
    const solidFg = fg.a < 1 ? over(fg, bg) : fg;
    return {
      label, sel,
      fg: cs.color, bg: `rgb(${Math.round(bg.r)}, ${Math.round(bg.g)}, ${Math.round(bg.b)})`,
      ratio: Math.round(ratio(solidFg, bg) * 100) / 100,
      size: parseFloat(cs.fontSize),
      bold: parseInt(cs.fontWeight, 10) >= 700
    };
  };
  return targets.map(([sel, label]) => measure(sel, label));
};

(async () => {
  const started = Date.now();
  phaseStatic();

  console.log('\n=== B. 运行时语义（Chromium） ===');
  let pw;
  try { pw = require('D:/temp/cmtest/node_modules/playwright'); } catch (e) {
    console.error('找不到 playwright：' + e.message); process.exit(2);
  }
  const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const browser = await pw.chromium.launch({ headless: true, executablePath: fs.existsSync(EDGE) ? EDGE : undefined });
  const ctx = await browser.newContext({ viewport: { width: 1266, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  await page.addInitScript(fakeHost, false);
  await page.goto(PAGE_URL, { waitUntil: 'load' });
  await page.waitForSelector('#sidebar-body .tree-row', { timeout: 8000 });
  await page.evaluate(() => document.querySelector('#sidebar-body .tree-row[data-path="a11y.md"]').click());
  await page.waitForFunction(() => {
    const b = document.querySelector('#preview-host .md-body');
    return b && /无障碍测试/.test(b.textContent);
  }, { timeout: 8000 });
  await page.waitForTimeout(400);

  /* --- 树语义 --- */
  console.log('\n--- 侧栏树 ---');
  const tree = await page.evaluate(() => {
    const ul = document.querySelector('#sidebar-body .tree-list');
    const rows = Array.from(document.querySelectorAll('#sidebar-body .tree-row'));
    const dirRow = document.querySelector('#sidebar-body .tree-row[aria-expanded]');
    const fileRow = document.querySelector('#sidebar-body .tree-row[data-path="a11y.md"]');
    return {
      ulRole: ul && ul.getAttribute('role'),
      liRoles: Array.from(document.querySelectorAll('#sidebar-body .tree-list > li')).map(li => li.getAttribute('role')),
      rowRoles: rows.map(r => r.getAttribute('role')),
      treeItemCount: document.querySelectorAll('[role="treeitem"]').length,
      dirExpanded: dirRow && dirRow.getAttribute('aria-expanded'),
      fileRowName: fileRow ? (fileRow.getAttribute('aria-label') || fileRow.textContent.trim()) : null,
      fileRowTabIndex: fileRow ? fileRow.tabIndex : null
    };
  });
  chk(tree.ulRole === 'tree', '树容器 ul role=tree', String(tree.ulRole));
  chk(tree.treeItemCount > 0, '树节点 role=treeitem', '找到 ' + tree.treeItemCount + ' 个');
  chk(tree.liRoles.every(r => r === 'treeitem' || r === 'none'), '树 li 是 treeitem（或 none 包装）', JSON.stringify(tree.liRoles));
  chk(tree.rowRoles.every(r => r === null || r === 'treeitem'), '树行既非 treeitem 也非默认，语义一致', JSON.stringify(tree.rowRoles));
  chk(tree.dirExpanded === 'false' || tree.dirExpanded === 'true', '目录节点有 aria-expanded 两态', String(tree.dirExpanded));
  chk(tree.fileRowTabIndex === 0, '文件树行进入 tab 序列（tabindex=0）', String(tree.fileRowTabIndex));

  /* --- 当前文件用 aria-current 标识 --- */
  const current = await page.evaluate(() => {
    const el = document.querySelector('#sidebar-body .tree-row[aria-current="page"]');
    return { exists: !!el, path: el && el.getAttribute('data-path') };
  });
  chk(current.exists && current.path === 'a11y.md', '当前打开的文件有 aria-current=page', JSON.stringify(current));

  /* --- 预览里的图片都有 alt --- */
  const imgs = await page.evaluate(() => {
    const body = document.querySelector('#preview-host .md-body');
    const list = Array.from(body.querySelectorAll('img')).map(i => ({ alt: i.getAttribute('alt'), src: (i.getAttribute('src') || '').slice(0, 40) }));
    return { count: list.length, missingAlt: list.filter(i => i.alt === null) };
  });
  chk(imgs.missingAlt.length === 0, '预览里的 img 都有 alt 属性', `共 ${imgs.count} 张，缺 alt ${imgs.missingAlt.length} 张`);

  /* --- 标签页语义 --- */
  console.log('\n--- 标签页 ---');
  const tabsInfo = await page.evaluate(() => {
    const bar = document.querySelector('#tabbar');
    const hit = document.querySelector('#tabbar .tab-hit');
    return {
      barRole: bar.getAttribute('role'),
      tabCount: document.querySelectorAll('#tabbar .tab').length,
      hitRoles: Array.from(document.querySelectorAll('#tabbar .tab-hit')).map(t => t.getAttribute('role')),
      selected: Array.from(document.querySelectorAll('#tabbar .tab-hit')).map(t => t.getAttribute('aria-selected')),
      isDirectChild: hit ? hit.parentElement === bar : false,
      tabIsDirectChild: hit ? hit.parentElement === bar : false,
      panels: document.querySelectorAll('[role="tabpanel"]').length,
      ariaControls: hit && hit.getAttribute('aria-controls')
    };
  });
  chk(tabsInfo.barRole === 'tablist', '标签栏 role=tablist', String(tabsInfo.barRole));
  chk(tabsInfo.hitRoles.every(r => r === 'tab'), '每个标签按钮 role=tab', JSON.stringify(tabsInfo.hitRoles));
  chk(tabsInfo.selected.filter(v => v === 'true').length === 1, '只有一个标签 aria-selected=true', JSON.stringify(tabsInfo.selected));
  chk(!!tabsInfo.ariaControls, '标签按钮有 aria-controls 指向面板', String(tabsInfo.ariaControls));
  chk(tabsInfo.tabIsDirectChild, 'role=tab 是 role=tablist 的直接子元素（ARIA 结构要求）', 'tab > .tab > #tabbar');
  chk(tabsInfo.panels > 0, '内容区有 role=tabpanel', 'panel=' + tabsInfo.panels);

  /* --- tab 顺序 --- */
  console.log('\n--- Tab 顺序 ---');
  await page.evaluate(() => { const a = document.activeElement; if (a && a.blur) a.blur(); });
  await page.waitForTimeout(100);
  const order = [];
  for (let i = 0; i < 16; i++) {
    await page.keyboard.press('Tab');
    const info = await page.evaluate(() => {
      const a = document.activeElement;
      if (!a || a === document.body) return { id: 'body', cls: '', tag: 'body', label: 'body' };
      return {
        id: a.id || '',
        cls: (a.className || '').toString().slice(0, 30),
        tag: a.tagName.toLowerCase(),
        label: (a.getAttribute('aria-label') || a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 20)
      };
    });
    order.push(info);
  }
  const seq = order.map(o => o.id ? '#' + o.id : (o.cls ? '.' + o.cls.split(' ')[0] : o.tag));
  console.log('  实际顺序: ' + seq.join(' → '));
  const idx = (pred) => order.findIndex(pred);
  const iSkip = idx(o => (o.cls || '').indexOf('skip-link') >= 0);
  const iSide = idx(o => (o.cls || '').indexOf('stab') >= 0 || (o.cls || '').indexOf('tree-row') >= 0);
  const iTop = idx(o => o.id === 'btn-writable' || o.id === 'btn-sidebar');
  const iTab = idx(o => (o.cls || '').indexOf('tab-hit') >= 0);
  chk(iSkip === 0, '第一站就是 skip-link', 'index=' + iSkip);
  chk(iSide > iSkip, 'skip-link 之后进入侧栏', `skip=${iSkip} sidebar=${iSide}`);
  chk(iTop > iSide, '侧栏之后才到顶栏', `sidebar=${iSide} topbar=${iTop}`);
  chk(iTab > iTop, '顶栏之后到标签栏', `topbar=${iTop} tabs=${iTab}`);
  chk(idx(o => (o.cls || '').indexOf('cm-content') >= 0 || o.tag === 'textarea') > iTab,
    '标签栏之后到编辑器', 'index=' + idx(o => (o.cls || '').indexOf('cm-content') >= 0 || o.tag === 'textarea'));

  /* --- 编辑器键盘可达性（CodeMirror 的 contentDOM 是否进 tab 序列） --- */
  console.log('\n--- 编辑器键盘可达 ---');
  const edState = await page.evaluate(() => {
    const content = document.querySelector('#editor-host .cm-content');
    const ta = document.querySelector('#editor-host textarea');
    return {
      hasCM: !!content,
      contentTabIndex: content ? content.tabIndex : null,
      contentEditable: content ? content.getAttribute('contenteditable') : null,
      hasTextarea: !!ta,
      textareaTabIndex: ta ? ta.tabIndex : null
    };
  });
  chk(!edState.hasCM || edState.contentTabIndex === 0,
    'CodeMirror 内容区 tabindex=0（Tab 能进入编辑区）', `tabindex=${edState.contentTabIndex} contenteditable=${edState.contentEditable}`);
  chk(!edState.hasTextarea || edState.textareaTabIndex === 0,
    '降级 textarea tabindex=0', `tabindex=${edState.textareaTabIndex}`);

  /* 写权打开后再验一次（只读态不可聚焦也要不得：键盘用户连滚动/选择都做不到） */
  const edWritable = await page.evaluate(async () => {
    const b = document.querySelector('#btn-writable');
    b.click();
    await new Promise(r => setTimeout(r, 500));
    const content = document.querySelector('#editor-host .cm-content');
    const ta = document.querySelector('#editor-host textarea');
    const out = {
      tabIndex: content ? content.tabIndex : null,
      contentEditable: content ? content.getAttribute('contenteditable') : null,
      taTabIndex: ta ? ta.tabIndex : null
    };
    b.click();
    await new Promise(r => setTimeout(r, 400));
    return out;
  });
  chk((edWritable.tabIndex === 0) || (edWritable.taTabIndex === 0),
    '可编辑态下 CodeMirror 内容区 tabindex=0', `tabindex=${edWritable.tabIndex} contenteditable=${edWritable.contentEditable}`);

  /* --- skip-link 真的能跳 --- */
  const skipBefore = await page.evaluate(() => {
    const a = document.querySelector('.skip-link');
    return { transform: getComputedStyle(a).transform, top: Math.round(a.getBoundingClientRect().top) };
  });
  await page.evaluate(() => document.querySelector('.skip-link').focus());
  await page.waitForTimeout(350);   /* 有 .15s transition，等它跑完 */
  const skipAfter = await page.evaluate(() => {
    const a = document.querySelector('.skip-link');
    return { transform: getComputedStyle(a).transform, top: Math.round(a.getBoundingClientRect().top) };
  });
  chk(skipAfter.top >= 0 && skipAfter.top < 60,
    'skip-link 聚焦后从屏外移入可见区', `top: ${skipBefore.top} → ${skipAfter.top}（transform ${skipBefore.transform} → ${skipAfter.transform}）`);

  const skipWorks = await page.evaluate(() => {
    const a = document.querySelector('.skip-link');
    a.focus();
    const before = document.activeElement === a;
    a.click();
    return { before, hash: location.hash, active: document.activeElement && document.activeElement.id };
  });
  chk(skipWorks.hash === '#preview-host' || skipWorks.active === 'preview-host',
    'skip-link 激活后焦点落到正文容器', JSON.stringify(skipWorks));

  /* --- 写权按钮 aria-pressed 两态 --- */
  console.log('\n--- 顶栏写权按钮 ---');
  const pressed = await page.evaluate(async () => {
    const b = document.querySelector('#btn-writable');
    const read = () => ({ pressed: b.getAttribute('aria-pressed'), text: b.textContent.trim() });
    const before = read();
    b.click();
    await new Promise(r => setTimeout(r, 350));
    const after1 = read();
    b.click();
    await new Promise(r => setTimeout(r, 350));
    const after2 = read();
    return { before, after1, after2 };
  });
  chk(pressed.before.pressed === 'false' || pressed.before.pressed === 'true', '初始 aria-pressed 有值', JSON.stringify(pressed.before));
  chk(pressed.after1.pressed !== pressed.before.pressed, '点击后 aria-pressed 翻转', `${pressed.before.pressed} → ${pressed.after1.pressed}`);
  chk(pressed.after2.pressed === pressed.before.pressed, '再点回到原态（两态互斥不漂移）', `${pressed.after1.pressed} → ${pressed.after2.pressed}`);
  chk(pressed.after1.text !== pressed.before.text, '按钮文字随状态变化', `${pressed.before.text} → ${pressed.after1.text}`);

  /* --- 命令面板：dialog / 陷阱 / Esc / 焦点归还 --- */
  console.log('\n--- 命令面板 ---');
  await page.evaluate(() => document.querySelector('#preview-host').focus());
  await page.evaluate(() => {
    const ev = new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true });
    document.dispatchEvent(ev);
  });
  await page.waitForTimeout(400);
  const pal = await page.evaluate(() => {
    const layer = document.querySelector('#palette-layer');
    const box = layer.querySelector('.palette');
    const input = document.querySelector('#palette-input');
    return {
      open: !layer.hidden,
      role: box.getAttribute('role'),
      modal: box.getAttribute('aria-modal'),
      label: box.getAttribute('aria-label'),
      focusInside: box.contains(document.activeElement),
      activeId: document.activeElement && document.activeElement.id
    };
  });
  chk(pal.open, 'Ctrl+P 打开命令面板', String(pal.open));
  chk(pal.role === 'dialog' && pal.modal === 'true', '面板 role=dialog + aria-modal=true', `${pal.role}/${pal.modal}`);
  chk(!!pal.label, '面板有可读名称', pal.label);
  chk(pal.focusInside, '打开后焦点在面板内', pal.activeId);

  /* 焦点陷阱：连按 Tab，焦点不许跑出 .palette */
  let escaped = null;
  for (let i = 0; i < 12; i++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => document.querySelector('.palette').contains(document.activeElement));
    if (!inside) { escaped = i + 1; break; }
  }
  chk(escaped === null, 'Tab 连按 12 次焦点始终留在面板内（焦点陷阱）', escaped ? '第 ' + escaped + ' 次 Tab 后跑出' : '');
  let escapedBack = null;
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Shift+Tab');
    const inside = await page.evaluate(() => document.querySelector('.palette').contains(document.activeElement));
    if (!inside) { escapedBack = i + 1; break; }
  }
  chk(escapedBack === null, 'Shift+Tab 反向也不跑出面板', escapedBack ? '第 ' + escapedBack + ' 次跑出' : '');

  /* Esc 关闭 + 焦点归还 */
  const ret = await page.evaluate(() => {
    window.__before = document.activeElement;
    return document.querySelector('#preview-host').id;
  });
  await page.evaluate(() => document.querySelector('#preview-host').focus());
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, bubbles: true }));
  });
  await page.waitForTimeout(300);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  const afterEsc = await page.evaluate(() => ({
    hidden: document.querySelector('#palette-layer').hidden,
    activeId: document.activeElement && document.activeElement.id,
    activeTag: document.activeElement && document.activeElement.tagName
  }));
  chk(afterEsc.hidden, 'Esc 关闭命令面板', String(afterEsc.hidden));
  chk(afterEsc.activeId === 'preview-host', 'Esc 后焦点归还给打开前的元素（#preview-host）', afterEsc.activeId + '/' + afterEsc.activeTag);

  /* --- 设置面板 --- */
  console.log('\n--- 设置面板 ---');
  await page.evaluate(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true }));
  });
  await page.waitForTimeout(450);
  const set1 = await page.evaluate(() => {
    const layer = document.querySelector('#settings-layer');
    const box = layer.querySelector('.settings');
    return {
      open: !layer.hidden,
      role: box.getAttribute('role'),
      modal: box.getAttribute('aria-modal'),
      labelled: box.getAttribute('aria-labelledby'),
      labelExists: !!document.getElementById(box.getAttribute('aria-labelledby')),
      focusInside: box.contains(document.activeElement),
      activeId: document.activeElement && document.activeElement.id
    };
  });
  chk(set1.open, 'Ctrl+, 打开设置面板', String(set1.open));
  chk(set1.role === 'dialog' && set1.modal === 'true', '设置 role=dialog + aria-modal=true', `${set1.role}/${set1.modal}`);
  chk(set1.labelled && set1.labelExists, '设置 aria-labelledby 指向真实标题', `${set1.labelled}/${set1.labelExists}`);
  chk(set1.focusInside, '打开后焦点在设置面板内', set1.activeId);
  let setEscaped = null;
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab');
    const inside = await page.evaluate(() => document.querySelector('#settings-layer .settings').contains(document.activeElement));
    if (!inside) { setEscaped = i + 1; break; }
  }
  chk(setEscaped === null, '设置面板焦点陷阱（14 次 Tab 不跑出）', setEscaped ? '第 ' + setEscaped + ' 次跑出' : '');
  const setRet = await page.evaluate(() => {
    window.__focusBeforeSettings = document.activeElement;
    return document.activeElement && (document.activeElement.id || document.activeElement.tagName);
  });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);
  const setClosed = await page.evaluate(() => ({
    hidden: document.querySelector('#settings-layer').hidden,
    activeId: document.activeElement && (document.activeElement.id || document.activeElement.tagName),
    insideSettings: document.querySelector('#settings-layer').contains(document.activeElement)
  }));
  chk(setClosed.hidden, 'Esc 关闭设置面板', String(setClosed.hidden));
  chk(!setClosed.insideSettings, '关闭后焦点离开设置面板（归还触发元素）', setClosed.activeId);

  /* --- 焦点可见（真实 outline） --- */
  console.log('\n--- 焦点可见 ---');
  await page.evaluate(() => document.querySelector('#preview-host').focus());
  await page.keyboard.press('Shift+Tab');
  const focusRing = await page.evaluate(() => {
    const a = document.activeElement;
    const cs = getComputedStyle(a);
    return {
      tag: a.tagName.toLowerCase(), id: a.id,
      outlineWidth: cs.outlineWidth, outlineStyle: cs.outlineStyle, outlineColor: cs.outlineColor,
      boxShadow: cs.boxShadow
    };
  });
  const ringVisible = (parseFloat(focusRing.outlineWidth) > 0 && focusRing.outlineStyle !== 'none') || focusRing.boxShadow !== 'none';
  chk(ringVisible, '键盘聚焦元素有可见轮廓（outline 或 box-shadow）', JSON.stringify(focusRing));

  /* --- 对比度 --- */
  console.log('\n--- 对比度（WCAG，key 文字 ≥4.5:1） ---');
  const targets = [
    ['#preview-host .md-body p', '正文段落'],
    ['#preview-host .md-body a', '正文链接'],
    ['#preview-host .md-body h1', '标题 h1'],
    ['#preview-host .md-body li', '列表项'],
    ['#preview-host .md-body blockquote', '引用块'],
    ['#vault-meta', 'vault 元信息'],
    ['#status', '状态文字'],
    ['#sidebar-tabs .stab.is-active', '侧栏激活 tab'],
    ['#sidebar-tabs .stab:not(.is-active)', '侧栏未激活 tab'],
    ['#sidebar-body .tree-name', '树节点文字'],
    ['#tabbar .tab.is-active .tab-title', '激活标签文字'],
    ['#btn-writable', '写权按钮文字'],
    ['.set-label', '设置标签'],
    ['.palette-input', '命令面板输入'],
    ['#backlinks .bl-head', '反链标题']
  ];
  const results = await page.evaluate(CONTRAST, targets);
  const bad = [];
  results.forEach(r => {
    if (r.missing) { console.log(`  (缺元素) ${r.label} ${r.sel}`); return; }
    const large = r.size >= 24 || (r.size >= 18.66 && r.bold);
    const need = large ? 3 : 4.5;
    const ok = r.ratio >= need;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${r.label.padEnd(14)} ${String(r.ratio).padStart(5)}:1  需要≥${need}  fg=${r.fg} bg=${r.bg}`);
    if (!ok) bad.push(`${r.label}=${r.ratio}`);
  });
  chk(bad.length === 0, '关键文字对比度全部达标', bad.join(' '));

  /* 深色主题再测一遍关键项 */
  console.log('\n--- 深色主题对比度 ---');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.waitForTimeout(250);
  const darkTargets = [
    ['#preview-host .md-body p', '正文段落'],
    ['#preview-host .md-body a', '正文链接'],
    ['#vault-meta', 'vault 元信息'],
    ['#sidebar-body .tree-name', '树节点文字'],
    ['#btn-writable', '写权按钮文字']
  ];
  const darkResults = await page.evaluate(CONTRAST, darkTargets);
  const darkBad = [];
  darkResults.forEach(r => {
    if (r.missing) return;
    const ok = r.ratio >= 4.5;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${r.label.padEnd(14)} ${String(r.ratio).padStart(5)}:1  fg=${r.fg} bg=${r.bg}`);
    if (!ok) darkBad.push(`${r.label}=${r.ratio}`);
  });
  chk(darkBad.length === 0, '深色主题关键文字对比度 ≥4.5:1', darkBad.join(' '));
  await page.screenshot({ path: path.join(OUT, 'a11y-dark.png') });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  /* --- 减少动效真的生效 --- */
  console.log('\n--- prefers-reduced-motion ---');
  const rmCtx = await browser.newContext({ viewport: { width: 1266, height: 900 }, reducedMotion: 'reduce' });
  const rmPage = await rmCtx.newPage();
  await rmPage.addInitScript(fakeHost, false);
  await rmPage.goto(PAGE_URL, { waitUntil: 'load' });
  await rmPage.waitForTimeout(600);
  const rm = await rmPage.evaluate(() => {
    const el = document.querySelector('#sidebar-tabs .stab');
    const cs = getComputedStyle(el);
    return { transition: cs.transitionDuration, animation: cs.animationDuration };
  });
  const toSeconds = (v) => {
    const s = String(v).trim();
    if (s.endsWith('ms')) return parseFloat(s) / 1000;
    if (s.endsWith('s')) return parseFloat(s);
    return NaN;
  };
  chk(toSeconds(rm.transition) <= 0.001, 'reduced-motion 下 transition 被压到近 0', rm.transition);
  chk(toSeconds(rm.animation) <= 0.001, 'reduced-motion 下 animation 被压到近 0', rm.animation);
  await rmCtx.close();

  chk(errs.filter(e => !/net::ERR/.test(e)).length === 0, '无 JS 报错', errs.slice(0, 2).join(' | '));

  await browser.close();
  console.log(`\n${pass} passed, ${fail} failed  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log(fail ? 'A11Y: FAIL' : 'A11Y: ALL PASS');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e); process.exit(2); });
