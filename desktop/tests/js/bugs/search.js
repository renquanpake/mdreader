/* bugs/search.js — 全库搜索（Ctrl+Shift+F）行为测试，jsdom，真跑 assets/app.js
 *
 * 探测点（对应 tests/BUGS.md「搜索」行）：
 *   正则特殊字符按字面量 / "精确短语" / tag:xxx / 大小写 / 空查询 / limit /
 *   高亮片段转义（<script>） / 无结果文案与清空恢复 / 5000 字符超长查询
 *
 * 假宿主按 Vault/Search.cs 的语义实现：子串（大小写不敏感）+ 标题加权 + tag: + "短语"。
 *
 * 需要 jsdom：
 *   $env:NODE_PATH="D:\temp\mdv\node_modules"; node tests\js\bugs\search.js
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

/* ---------- 与 Vault/Search.cs 等价的查询解析 ---------- */
function parseQuery(query) {
  const terms = [];
  const phrases = [];
  const tags = [];
  const s = String(query || '');
  let i = 0;
  while (i < s.length) {
    if (/\s/.test(s[i])) { i++; continue; }
    if (s[i] === '"') {
      let end = s.indexOf('"', i + 1);
      if (end < 0) end = s.length;
      const tok = s.slice(i + 1, end).trim().toLowerCase();
      if (tok) phrases.push(tok);
      i = Math.min(end + 1, s.length);
      continue;
    }
    let j = i;
    while (j < s.length && !/\s/.test(s[j])) j++;
    const tok = s.slice(i, j);
    i = j;
    if (/^tag:/i.test(tok)) {
      const tag = tok.slice(4).trim().replace(/^#/, '').toLowerCase();
      if (tag && tags.indexOf(tag) < 0) tags.push(tag);
      continue;
    }
    if (tok && terms.indexOf(tok.toLowerCase()) < 0) terms.push(tok.toLowerCase());
  }
  return { terms, phrases, tags };
}

function runHostSearch(docs, query, limit) {
  if (!limit || limit <= 0) limit = 50;
  const { terms, phrases, tags } = parseQuery(query);
  if (!terms.length && !phrases.length && !tags.length) return [];
  const out = [];
  docs.forEach((d) => {
    const tagsL = (d.tags || []).map((t) => String(t).toLowerCase());
    if (tags.length && !tags.every((t) => tagsL.indexOf(t) >= 0)) return;
    const body = String(d.content || '').toLowerCase();
    const titleL = String(d.title || '').toLowerCase();
    const hasText = terms.length > 0 || phrases.length > 0;
    if (hasText) {
      if (!terms.every((t) => body.indexOf(t) >= 0 || titleL.indexOf(t) >= 0)) return;
      if (!phrases.every((p) => body.indexOf(p) >= 0)) return;
    }
    let score = hasText ? 1 : 0;
    if (hasText && terms.concat(phrases).some((t) => titleL.indexOf(t) >= 0)) score += 20;
    const matches = [];
    const needles = terms.concat(phrases);
    String(d.content || '').split('\n').forEach((line, idx) => {
      if (!line) return;
      const low = line.toLowerCase();
      const hit = needles.length ? needles.some((n) => low.indexOf(n) >= 0)
        : tags.some((t) => low.indexOf('#' + t) >= 0 || low.indexOf(t) >= 0);
      if (!hit) return;
      if (matches.length < 12) { matches.push({ line: idx + 1, text: line.slice(0, 400) }); score += 2; }
      else score += 1;
    });
    if (!matches.length && tags.length && !hasText) matches.push({ line: 1, text: 'tags: ' + tags.join(', ') });
    out.push({ path: d.path, title: d.title, matches, score: score || 1 });
  });
  out.sort((a, b) => b.score - a.score || String(a.path).localeCompare(String(b.path)));
  return out.slice(0, limit).map(({ path: p, title, matches }) => ({ path: p, title, matches }));
}

/* ---------- 假宿主 ---------- */
function makeHost(w, cfg) {
  cfg = cfg || {};
  const listeners = [];
  const docs = cfg.docs || [];
  const stats = { searchCalls: [], posts: [] };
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
          reply({ data: { root: 'C:/vault', name: 'vault', fileCount: docs.length, writable: false } });
          return;
        case 'vault.tree':
          reply({ data: docs.filter((d) => d.path.indexOf('/') < 0).map((d) => ({ name: d.path, path: d.path, isDir: false, mtime: 1 })) });
          return;
        case 'app.config': reply({ data: {} }); return;
        case 'index.stats': reply({ data: { files: docs.length, links: 0, broken: [] } }); return;
        case 'index.tags': reply({ data: [] }); return;
        case 'index.backlinks': reply({ data: [] }); return;
        case 'search': {
          const q = msg.query;
          const limit = msg.limit;
          stats.searchCalls.push({ query: q, limit });
          reply({ data: runHostSearch(docs, q, limit) });
          return;
        }
        case 'file.read': reply({ data: { path: msg.path, content: '# x\n', mtime: 1, size: 4 } }); return;
        default: reply({ data: {} });
      }
    },
  };
  w.chrome = { webview: host };
  return { stats };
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
  await sleep(250);
  return { w, dom, host, errors };
}

function openSearch(w) {
  const tab = w.document.querySelector('#sidebar-tabs .stab[data-tab="search"]');
  tab.click();
  return w.document.getElementById('search-input');
}

async function search(w, q, wait) {
  const inp = w.document.getElementById('search-input');
  inp.value = q;
  inp.dispatchEvent(new w.Event('input', { bubbles: true }));
  await sleep(wait == null ? 400 : wait);
  return w.document.querySelector('.search-meta');
}
function groups(w) {
  return Array.from(w.document.querySelectorAll('#sidebar-body .sr-file'));
}

(async function main() {
  const docs = [
    { path: '特殊字符.md', title: '特殊字符', tags: ['demo'], content: '# 特殊字符\n\na.b*c(d)[e]\\f^g$h 一行里塞满正则元字符\n' },
    { path: '短语.md', title: '短语', tags: [], content: '# 短语\n\n这里有精确短语连在一起，还有分离的精确 短语。\n' },
    { path: '大小写.md', title: '大小写', tags: [], content: '# Alpha\n\nalpha 小写 与 ALPHA 大写混排。\n' },
    { path: '注入.md', title: '注入', tags: [], content: '# 注入\n\n<script>window.__searchXss=1</script>\n<img src=x onerror="window.__searchImg=1">\n' },
  ];

  const env = await boot({ docs });
  const w = env.w;
  const doc = w.document;
  w.__searchXss = undefined;
  w.__searchImg = undefined;

  /* ================= 1. 打开搜索面板 ================= */
  console.log('=== 1. Ctrl+Shift+F / 搜索面板 ===');
  doc.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'f', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  await sleep(100);
  const input = doc.getElementById('search-input');
  chk(!!input, 'Ctrl+Shift+F 后搜索输入框存在');
  chk(doc.activeElement === input, '搜索框获得焦点',
    '实际=' + (doc.activeElement && (doc.activeElement.id || doc.activeElement.tagName)));
  chk(input.placeholder.indexOf('tag:') >= 0, 'placeholder 提示 tag: 语法', JSON.stringify(input.placeholder));

  /* ================= 2. 正则元字符按字面量 ================= */
  console.log('\n=== 2. . * ( [ \\ ^ $ 不得当正则 ===');
  const meta = doc.querySelector('.search-meta');
  const META = { '.': 'a.b', '*': 'b*c', '(': 'c(d', '[': '(d)[e]', '\\': '[e]\\f', '^': '^g', '$': 'g$h' };
  for (const ch of ['.', '*', '(', '[', '\\', '^', '$']) {
    const callBefore = env.host.stats.searchCalls.length;
    await search(w, META[ch]);
    const call = env.host.stats.searchCalls[env.host.stats.searchCalls.length - 1];
    chk(env.host.stats.searchCalls.length === callBefore + 1, `「${ch}」发出 1 次 search`);
    chk(call && call.query === META[ch], `「${ch}」查询原样透传（未被改写/转义）`, call ? JSON.stringify(call.query) : '');
    chk(groups(w).length === 1 && /特殊字符/.test(groups(w)[0].textContent),
      `「${ch}」按字面量命中 特殊字符.md`, '命中组=' + groups(w).length);
  }
  /* 单个元字符（真实用户会这么敲）也不崩 */
  for (const ch of ['.', '*', '(', '[', '\\', '^', '$']) {
    await search(w, ch, 380);
    chk(env.errors.length === 0, `单独输入「${ch}」不抛异常，界面存活`, env.errors.slice(-1).join(''));
  }

  /* ================= 3. "精确短语" ================= */
  console.log('\n=== 3. "精确短语" ===');
  await search(w, '"精确短语"');
  const phraseCall = env.host.stats.searchCalls[env.host.stats.searchCalls.length - 1];
  chk(phraseCall && phraseCall.query === '"精确短语"', '带引号的查询原样透传', JSON.stringify(phraseCall && phraseCall.query));
  chk(groups(w).length === 1, '精确短语命中 1 个文件', '命中=' + groups(w).length);
  await search(w, '"短语连在一起"');
  chk(groups(w).length === 0 || groups(w).every((g) => /短语/.test(g.textContent)), '不存在的短语不会误命中（或命中即含短语）', '命中=' + groups(w).length);

  /* ================= 4. tag:xxx ================= */
  console.log('\n=== 4. tag:xxx ===');
  await search(w, 'tag:demo');
  const tagCall = env.host.stats.searchCalls[env.host.stats.searchCalls.length - 1];
  chk(tagCall && tagCall.query === 'tag:demo', 'tag:demo 原样透传');
  chk(groups(w).length === 1 && /特殊字符/.test(groups(w)[0].textContent), 'tag:demo 命中 1 个带标签文件');
  await search(w, 'tag:DEMO');
  chk(groups(w).length === 1, 'tag 大小写不敏感', '命中=' + groups(w).length);
  await search(w, 'tag:不存在');
  chk(groups(w).length === 0, '不存在的 tag 无结果');
  chk(/没有匹配结果/.test(doc.querySelector('.search-meta').textContent), '无结果时 meta 文案正确');

  /* ================= 5. 大小写 ================= */
  console.log('\n=== 5. 大小写不敏感 ===');
  await search(w, 'alpha');
  chk(groups(w).length === 1, '小写 alpha 命中', '命中=' + groups(w).length);
  await search(w, 'ALPHA');
  chk(groups(w).length === 1, '大写 ALPHA 命中', '命中=' + groups(w).length);
  await search(w, 'aLPha');
  chk(groups(w).length === 1, '混写 aLPha 命中', '命中=' + groups(w).length);

  /* ================= 6. 空查询 ================= */
  console.log('\n=== 6. 空查询 / 清空恢复 ===');
  await search(w, 'alpha');
  const beforeEmpty = env.host.stats.searchCalls.length;
  await search(w, '');
  chk(env.host.stats.searchCalls.length === beforeEmpty, '清空查询不再发 search');
  chk(groups(w).length === 0, '清空后结果清空');
  chk(doc.querySelector('.search-meta').textContent === '', '清空后 meta 为空',
    JSON.stringify(doc.querySelector('.search-meta').textContent));

  /* ================= 7. limit 生效 ================= */
  console.log('\n=== 7. 结果 limit ===');
  const many = [];
  for (let i = 0; i < 260; i++) many.push({ path: '批量/笔记' + i + '.md', title: '笔记' + i, tags: [], content: 'note 内容 ' + i + '\nnote 第二行' });
  const envLimit = await boot({ docs: many });
  const wl = envLimit.w;
  openSearch(wl);
  await sleep(60);
  await search(wl, 'note');
  const limCall = envLimit.host.stats.searchCalls[envLimit.host.stats.searchCalls.length - 1];
  chk(limCall && limCall.limit === 200, 'search 请求携带 limit=200', JSON.stringify(limCall && limCall.limit));
  const gCount = wl.document.querySelectorAll('#sidebar-body .sr-file').length;
  chk(gCount === 200, '宿主 limit 后 UI 渲染 200 个文件组', '实际=' + gCount);
  chk(/200 个文件/.test(wl.document.querySelector('.search-meta').textContent), 'meta 报 200 个文件',
    JSON.stringify(wl.document.querySelector('.search-meta').textContent));

  /* ================= 8. 高亮片段转义 ================= */
  console.log('\n=== 8. 命中片段里的 <script> 被转义 ===');
  await search(w, 'script');
  const injList = doc.getElementById('sidebar-body');
  chk(groups(w).length >= 1, '注入文档出现在结果里', '命中=' + groups(w).length);
  chk(injList.querySelectorAll('script').length === 0, '结果区没有真实 <script> 节点');
  chk(injList.querySelectorAll('img').length === 0, '结果区没有真实 <img> 节点');
  chk(injList.innerHTML.indexOf('&lt;script&gt;') >= 0, '片段里的 <script> 已转义为实体');
  chk(injList.textContent.indexOf('<script>window.__searchXss=1</script>') >= 0, '片段按纯文本完整显示');
  await search(w, 'img');
  chk(injList.innerHTML.indexOf('<img') < 0, '行内 <img onerror> 未落成标签');
  chk(w.__searchXss === undefined && w.__searchImg === undefined, '注入的脚本/事件都没有执行');
  chk(env.errors.length === 0, '注入片段未引发未捕获异常', env.errors.slice(0, 2).join(' | '));

  /* ================= 9. 无结果文案 + 清空恢复 ================= */
  console.log('\n=== 9. 无结果文案 ===');
  await search(w, 'qwerty不存在zzz');
  const emptyBox = doc.querySelector('#sidebar-body .search-empty');
  chk(!!emptyBox, '出现空态节点');
  chk(/没有匹配结果/.test(doc.querySelector('.search-meta').textContent), 'meta = 没有匹配结果',
    JSON.stringify(doc.querySelector('.search-meta').textContent));
  chk(emptyBox && /换个词试试/.test(emptyBox.textContent), '空态给出下一步建议', emptyBox ? JSON.stringify(emptyBox.textContent) : '');
  await search(w, 'alpha');
  chk(groups(w).length === 1, '从无结果回到有结果：列表恢复', '命中=' + groups(w).length);
  chk(!doc.querySelector('#sidebar-body .search-empty'), '恢复后空态节点被移除');

  /* ================= 10. 5000 字符超长查询 ================= */
  console.log('\n=== 10. 5000 字符超长查询 ===');
  const longQ = '字'.repeat(5000);
  const inp = doc.getElementById('search-input');
  doc.querySelector('.search-meta').textContent = '';   // 清掉上一次的 meta，避免误判为已完成
  const t0 = w.performance.now();
  inp.value = longQ;
  inp.dispatchEvent(new w.Event('input', { bubbles: true }));
  let settled = 0;
  for (let i = 0; i < 150; i++) {
    await sleep(10);
    const last = env.host.stats.searchCalls[env.host.stats.searchCalls.length - 1];
    const txt = doc.querySelector('.search-meta').textContent;
    if (last && last.query === longQ && txt && !/搜索中/.test(txt)) { settled = w.performance.now() - t0; break; }
  }
  console.log('  5000 字符查询从输入到结果渲染 ' + settled.toFixed(0) + 'ms');
  chk(settled > 0, '超长查询有最终结果（不卡在「搜索中…」）', 'meta=' + JSON.stringify(doc.querySelector('.search-meta').textContent));
  chk(/没有匹配结果/.test(doc.querySelector('.search-meta').textContent), '5000 字乱码串无结果，文案正常',
    JSON.stringify(doc.querySelector('.search-meta').textContent));
  chk(settled < 1000, `5000 字符查询 ${settled.toFixed(0)}ms < 1000ms`);
  chk(env.errors.length === 0, '超长查询无未捕获异常', env.errors.slice(0, 2).join(' | '));
  chk(inp.value.length === 5000, '输入框内容未被截断/清空', 'len=' + inp.value.length);
  await search(w, 'alpha');
  chk(groups(w).length === 1, '超长查询后界面仍可正常搜索');

  /* ================= 11. 汇总 ================= */
  console.log('\n=== 11. 汇总 ===');
  chk(env.host.stats.searchCalls.every((c) => c.query === String(c.query)), '查询始终以字符串送出');
  chk(envLimit.errors.length === 0, '260 文档实例无未捕获异常', envLimit.errors.slice(0, 2).join(' | '));

  console.log('');
  console.log(fail === 0 ? 'SEARCH ALL PASS' : fail + ' FAILED');
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e && e.stack || e); process.exit(2); });
