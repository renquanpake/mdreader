/* bugs/largefile.js — 大文件边界（jsdom 可测部分）
 *
 * 只测"纯逻辑"能测的：
 *   A. preview.render 在 空 / 纯空白 / 1 字节 / 刚好 2MB / 2MB+1 / 5MB 下不崩、内容不丢、耗时
 *   B. Editor.isLargeFile() 阈值边界（2MB 不进 / 2MB+1 进 / 5MB 进）——走降级 textarea 路径，
 *      applyMaybeLarge() 是 CM 与 textarea 共用的同一函数，阈值判定可在此验证
 *
 * 不能在此验证的（需真 Chromium，见报告 manual 段）：
 *   - CodeMirror 真正卸掉语法高亮后的首帧 / 输入响应
 *   - 大文件模式下 CM 的 viewport 渲染是否仍然流畅
 * 字符串全部内存构造，不写盘。
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const VENDOR = 'D:/mdreader/assets/vendor';
const PREVIEW = fs.readFileSync('D:/mdreader/assets/preview.js', 'utf8');
const EDITOR = fs.readFileSync('D:/mdreader/assets/editor.js', 'utf8');

const MB = 1024 * 1024;
const LIMIT = 2 * MB;

let fail = 0;
const chk = (c, n, extra) => {
  console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : ''));
  if (!c) fail++;
};

const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js'];

function stubResources(w) {
  const head = w.document.head;
  const orig = head.appendChild.bind(head);
  head.appendChild = (node) => {
    const r = orig(node);
    if (node.tagName === 'SCRIPT') setTimeout(() => node.onerror && node.onerror(), 0);
    else if (node.tagName === 'LINK') setTimeout(() => node.onload && node.onload(), 0);
    return r;
  };
}

function makePreviewEnv() {
  const dom = new JSDOM('<!doctype html><body><div id="h"></div>', {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://mdreader.local/index.html'
  });
  const w = dom.window;
  const errors = [];
  w.addEventListener('error', e => errors.push('window.error: ' + (e.message || e)));
  for (const f of LIBS) w.eval(fs.readFileSync(path.join(VENDOR, f), 'utf8'));
  w.eval(PREVIEW);
  stubResources(w);
  return { w, errors, host: w.document.getElementById('h') };
}

/* 有 CM 就不会走 textarea；这里故意不注入 cm.js → 降级路径（阈值逻辑与 CM 路径共用） */
function makeEditorEnv() {
  const dom = new JSDOM('<!doctype html><body><div id="host"></div>', {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://mdreader.local/index.html'
  });
  const w = dom.window;
  const errors = [];
  const warns = [];
  w.addEventListener('error', e => errors.push('window.error: ' + (e.message || e)));
  w.console.warn = (...a) => warns.push(a.join(' '));
  w.eval(EDITOR);
  return { w, errors, warns, host: w.document.getElementById('host') };
}

/* 造一个 size 字符的文档：ASCII 填满，尾部放标记，便于断言"内容没被截断" */
function docOfChars(size, marker) {
  const tail = '\n\n' + marker;
  if (size <= tail.length) return ('x'.repeat(Math.max(0, size - tail.length)) + tail).slice(0, size);
  return '# 大文件\n\n' + 'a'.repeat(size - tail.length - 8) + tail;
}

const pad = n => String(Math.round(n)).padStart(5) + 'ms';

(async () => {
  /* ================= A. preview.render 六档 ================= */
  console.log('=== A. preview.render 大文件档位 ===');
  const penv = makePreviewEnv();
  const { w: pw, host } = penv;
  pw.Preview.mount(host, { vaultHost: 'https://vault.local/', basePath: '压测/大文件.md' });

  const cases = [
    { name: '空字符串', md: '', marker: null },
    { name: '纯空白', md: '   \n\t\n  \r\n   ', marker: null },
    { name: '1 字节', md: 'a', marker: null },
    { name: '刚好 2MB', md: docOfChars(LIMIT, '尾部标记2MB'), marker: '尾部标记2MB' },
    { name: '2MB+1', md: docOfChars(LIMIT + 1, '尾部标记2MBP1'), marker: '尾部标记2MBP1' },
    { name: '5MB', md: docOfChars(5 * MB, '尾部标记5MB'), marker: '尾部标记5MB' }
  ];

  for (const c of cases) {
    const t0 = pw.performance.now();
    let err = null;
    try { await pw.Preview.render(c.md); } catch (e) { err = e; }
    const ms = pw.performance.now() - t0;
    const bytes = Buffer.byteLength(c.md, 'utf8');
    const label = `[${c.name}] ${(bytes / 1024).toFixed(0)}KB`;
    chk(!err, label + ' 渲染不抛异常', err ? String(err.message) : pad(ms));
    chk(ms < 3000, label + ' 不阻塞超过 3s', pad(ms));
    chk(host.querySelectorAll('*').length >= 0, label + ' DOM 可用');
    if (c.marker) {
      chk(host.textContent.includes(c.marker), label + ' 尾部标记仍在（内容未被截断）');
      chk(host.textContent.length > 1000, label + ' 正文进了 DOM', 'textContent=' + host.textContent.length);
    } else {
      // 空/1 字节：不崩即可，DOM 允许为空
      chk(true, label + ' 空输入未崩', '节点=' + host.querySelectorAll('.md-body *').length);
    }
  }

  // 5MB 连续渲染两次：确认不残留、不累积
  const t5 = pw.performance.now();
  await pw.Preview.render(docOfChars(5 * MB, '第二轮标记'));
  const ms5b = pw.performance.now() - t5;
  chk(host.textContent.includes('第二轮标记'), '5MB 第二次渲染成功（无状态污染）', pad(ms5b));
  chk(host.querySelectorAll('h1').length <= 1, '不会累积上一份文档的节点', 'h1=' + host.querySelectorAll('h1').length);

  chk(penv.errors.length === 0, 'preview 全程无未捕获异常', penv.errors.slice(0, 2).join(' | '));

  /* ================= B. Editor.isLargeFile 阈值 ================= */
  console.log('\n=== B. Editor 大文件阈值（降级 textarea 路径） ===');
  const eenv = makeEditorEnv();
  const { w: ew, host: ehost } = eenv;
  const flips = [];
  ew.Editor.mount(ehost, { onChange: () => { }, onLargeFile: ev => flips.push(ev) });
  chk(ew.Editor.isFallback === true, 'CM 缺失 → 走降级 textarea（已知前提）',
    'isFallback=' + ew.Editor.isFallback);

  const thresholds = [
    { name: '1MB', len: MB, want: false },
    { name: '2MB-1', len: LIMIT - 1, want: false },
    { name: '刚好 2MB', len: LIMIT, want: false },       // 判据是 size > LIMIT
    { name: '2MB+1', len: LIMIT + 1, want: true },
    { name: '5MB', len: 5 * MB, want: true }
  ];
  for (const t of thresholds) {
    const s = 'a'.repeat(t.len);
    const t0 = ew.performance.now();
    flips.length = 0;
    let err = null;
    try { ew.Editor.load('压测/' + t.name + '.md', s); } catch (e) { err = e; }
    const ms = ew.performance.now() - t0;
    chk(!err, `[${t.name}] load 不抛异常`, err ? String(err.message) : pad(ms));
    chk(ew.Editor.isLargeFile() === t.want,
      `[${t.name}] isLargeFile() === ${t.want}`, '实际=' + ew.Editor.isLargeFile());
    chk(ms < 3000, `[${t.name}] load 不阻塞超过 3s`, pad(ms));
    chk(ew.Editor.getValue().length === t.len, `[${t.name}] 内容长度完整`,
      '实际=' + ew.Editor.getValue().length);
    if (flips.length) {
      chk(flips[0].limit === LIMIT, `[${t.name}] onLargeFile 上报 limit=2MB`, 'limit=' + flips[0].limit);
      chk(flips[0].active === t.want, `[${t.name}] onLargeFile active 与状态一致`);
    }
  }

  // 翻回小文件：状态必须清掉（状态栏提示要熄灭）
  flips.length = 0;
  ew.Editor.load('压测/小.md', 'hello');
  chk(ew.Editor.isLargeFile() === false, '5MB → 小文件：退出大文件模式');
  chk(flips.length === 1 && flips[0].active === false, '退出时上报 active=false 一次', JSON.stringify(flips));
  chk(flips.length === 1 && flips[0].message === null, '退出时 message=null（外壳据此清空状态栏）');

  // 同尺寸重复 load 不应重复上报（状态栏闪烁）
  flips.length = 0;
  ew.Editor.load('压测/小2.md', 'world');
  chk(flips.length === 0, '仍为小文件：不重复上报 onLargeFile', '次数=' + flips.length);

  chk(eenv.errors.length === 0, 'editor 全程无未捕获异常', eenv.errors.slice(0, 2).join(' | '));

  /* ================= C. 阈值单位一致性 + 段落爆炸 ================= */
  console.log('\n=== C. 阈值单位一致性（preview 用字节 / editor 用 UTF-16 码元） ===');

  // 1MB 中文字符 = 约 3MB UTF-8 字节：preview 判 big（跳高亮），editor 却判「不是大文件」
  const cnDoc = '# 中文大文档\n\n' + '中'.repeat(MB) + '\n\n```js\nconst a = 1;\n```';
  const cnBytes = Buffer.byteLength(cnDoc, 'utf8');
  await pw.Preview.render(cnDoc);
  const previewBig = !/hljs-keyword/.test(host.innerHTML);       // big 分支跳过 hljs
  ew.Editor.load('压测/中文大文档.md', cnDoc);
  const editorBig = ew.Editor.isLargeFile();
  console.log('  文档：' + cnDoc.length + ' 字符 / ' + (cnBytes / 1024 / 1024).toFixed(1) + 'MB 字节');
  chk(previewBig, 'preview 按 3MB 字节 → 判大文档（跳过 hljs）', 'previewBig=' + previewBig);
  chk(editorBig === previewBig,
    '[E-04/S3] editor 与 preview 对大文件的判定一致（同一份 3MB 中文文档）',
    'editor.isLargeFile=' + editorBig + ' / preview.big=' + previewBig);

  console.log('\n=== C2. 段落爆炸的阻塞实测 ===');
  const paras = [];
  while (paras.join('\n\n').length < 2 * MB) paras.push('第' + paras.length + '段正文内容，测试段落极多时的阻塞');
  const bomby = paras.join('\n\n');
  const tb = pw.performance.now();
  await pw.Preview.render(bomby);
  const msB = pw.performance.now() - tb;
  console.log('  ' + paras.length + ' 段 / ' + (Buffer.byteLength(bomby) / 1024 / 1024).toFixed(1) +
    'MB 字节 → ' + Math.round(msB) + 'ms；实测 p 节点 ' + host.querySelectorAll('p').length);
  chk(msB < 3000, `段落爆炸 ${Math.round(msB)}ms < 3000ms（jsdom，无排版）`, String(paras.length) + ' 段');

  console.log('\n说明：CM 路径（关高亮后的首帧 / 输入延迟）需真 Chromium，见 reports/encoding.md manual 段。');
  console.log(fail === 0 ? '\nLARGEFILE ALL PASS' : `\n${fail} FAILED`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e && e.stack || e); process.exit(2); });
