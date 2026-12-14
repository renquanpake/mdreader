/* bugs/encoding.js — 编码边界测试（真跑 assets/preview.js，jsdom）
 *
 * 探测点（对应 tests/BUGS.md「编码」行）：
 *   UTF-8 BOM / CRLF / LF / 孤立 CR / 混合换行 / NUL / 控制字符 / U+FFFD /
 *   4 字节 emoji / 组合字符 / RTL 阿拉伯文 / 1MB 单行 / 全角标点与全角空格 /
 *   200 个链接 / 1000 个列表项 / frontmatter + BOM
 *
 * 断言原则：内容不丢、不抛异常、BOM 不影响首行、单次渲染 < 2000ms（超过记 S2）。
 * 只读产品代码，不改 assets/**。
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const VENDOR = 'D:/mdreader/assets/vendor';
const PREVIEW_PATH = 'D:/mdreader/assets/preview.js';
const PREVIEW = fs.readFileSync(PREVIEW_PATH, 'utf8');

let fail = 0;
let s2 = 0;
const chk = (c, n, extra) => {
  console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : ''));
  if (!c) fail++;
};

const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js'];

function makeEnv() {
  const dom = new JSDOM('<!doctype html><body><div id="h"></div>', {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://mdreader.local/index.html'
  });
  const w = dom.window;
  const errors = [];
  w.addEventListener('error', e => errors.push('window.error: ' + (e.message || e)));
  for (const f of LIBS) w.eval(fs.readFileSync(path.join(VENDOR, f), 'utf8'));
  w.eval(PREVIEW);
  // jsdom 不加载外部资源：动态 <script src> 立刻 onerror，<link> 立刻 onload
  const head = w.document.head;
  const orig = head.appendChild.bind(head);
  head.appendChild = (node) => {
    const r = orig(node);
    if (node.tagName === 'SCRIPT') setTimeout(() => node.onerror && node.onerror(), 0);
    else if (node.tagName === 'LINK') setTimeout(() => node.onload && node.onload(), 0);
    return r;
  };
  return { w, errors, host: w.document.getElementById('h') };
}

const TIMES = [];
let env, host;
const text = () => host.textContent;

/* 渲染一次并计时；返回耗时 ms */
async function render(md, label) {
  const t0 = env.w.performance.now();
  await env.w.Preview.render(md);
  const ms = env.w.performance.now() - t0;
  TIMES.push({ label, ms, bytes: Buffer.byteLength(String(md), 'utf8') });
  return ms;
}

(async () => {
  env = makeEnv();
  host = env.host;
  const w = env.w;
  w.Preview.mount(host, { vaultHost: 'https://vault.local/', basePath: '编码/测试.md' });

  /* ---------- 1. UTF-8 BOM + 标题 + 围栏代码块（回归 B-001） ---------- */
  console.log('=== 1. BOM + # 标题 + 围栏代码块 ===');
  const mdBom = '\uFEFF# 标题\n\n正文第一段。\n\n```js\nconst a = 1;\nconst b = 2;\n```\n';
  await render(mdBom, 'BOM+标题+围栏');
  const h1 = host.querySelector('h1');
  chk(!!h1, 'BOM 不影响首行：仍识别为 <h1>', h1 ? JSON.stringify(h1.textContent) : '无 h1');
  chk(h1 && h1.textContent.trim() === '标题', 'h1 文本 = 标题（不含 BOM 残渣）');
  chk(!/\uFEFF/.test(text()), 'BOM 没有留在正文里');
  const codeEl = host.querySelector('.code-block code');
  chk(!!codeEl, '围栏代码块存在');
  const codeTxt = codeEl ? codeEl.textContent : '';
  chk(codeTxt === 'const a = 1;\nconst b = 2;\n', '代码块内容纯代码（首行不是 ```）', JSON.stringify(codeTxt));
  chk(!/^[\s`~]*(`{3,}|~{3,})/.test(codeTxt.split('\n')[0]), '代码块首行不是围栏标记');
  chk(/正文第一段/.test(text()), '正文段落存在');

  // 连续多个 BOM 也不该失效
  await render('\uFEFF\uFEFF# 双 BOM 标题\n\n正文。', '双 BOM');
  chk(/双 BOM 标题/.test((host.querySelector('h1') || {}).textContent || ''), '连续两个 BOM 仍能识别标题');

  /* ---------- 2. CRLF / LF / 孤立 CR / 混合换行 ---------- */
  console.log('\n=== 2. 换行风格 ===');
  const NL = [
    { name: 'LF', s: '# 标题A\n\n行一\n行二\n\n- 项1\n- 项2' },
    { name: 'CRLF', s: '# 标题A\r\n\r\n行一\r\n行二\r\n\r\n- 项1\r\n- 项2' },
    { name: '孤立 CR', s: '# 标题A\r\r行一\r行二\r\r- 项1\r- 项2' },
    { name: '混合', s: '# 标题A\r\n\n行一\r行二\n\r\n- 项1\n- 项2\r\n' }
  ];
  for (const c of NL) {
    await render(c.s, '换行:' + c.name);
    chk(/标题A/.test(text()), `[${c.name}] 标题文本保留`);
    chk(host.querySelectorAll('li').length === 2, `[${c.name}] 两个列表项`, '实际=' + host.querySelectorAll('li').length);
    chk(/行一/.test(text()) && /行二/.test(text()), `[${c.name}] 两行正文都在`);
    chk(!/[\r\u000B\u000C]/.test(text()), `[${c.name}] 正文里不留裸 CR / VT / FF`);
  }

  /* ---------- 3. NUL / 控制字符 / U+FFFD ---------- */
  console.log('\n=== 3. NUL · 控制字符 · U+FFFD ===');
  let threw = null;
  try {
    await render('# 控制字符\n\nA\u0000B 中间NUL\n\nC\u0001\u0007\u001b[31mD 控制序列\n\n替换符 E\uFFFD F', 'NUL+控制字符');
  } catch (e) { threw = e; }
  chk(!threw, '含 NUL/控制字符不抛异常', threw ? String(threw.message) : '');
  chk(/A/.test(text()) && /B/.test(text()), 'NUL 两侧的字符都没丢');
  chk(/C/.test(text()) && /D/.test(text()), '控制序列两侧的字符都没丢');
  chk(/E\uFFFDF/.test(text()) || (/E/.test(text()) && /F/.test(text())), 'U+FFFD 保留或上下文完整');
  chk(!!host.querySelector('h1'), '文档结构没被控制字符破坏');

  /* ---------- 4. 4 字节 emoji / 组合字符 / RTL ---------- */
  console.log('\n=== 4. emoji · 组合字符 · RTL ===');
  const emoji = '😀🎉👍🏽👨‍👩‍👧‍👦';
  const comb = 'e\u0301a\u0300o\u0308';
  const rtl = 'مرحبا بالعالم — العربية';
  await render(`# Emoji ${emoji}\n\n组合 ${comb}\n\nRTL: ${rtl}`, 'emoji+组合+RTL');
  chk(text().includes(emoji), '4 字节 emoji 原样保留（含 ZWJ 序列）');
  chk(text().includes(comb), '组合字符码点未归一化丢失');
  chk(text().includes(rtl), 'RTL 阿拉伯文原样保留');
  const html = host.innerHTML;
  chk(!/&#127\d{3};/.test(html) || text().includes('😀'), 'emoji 未变成乱码实体');
  chk(!/\uFFFD/.test(host.querySelector('h1').textContent), '标题里没有替换符');

  /* ---------- 5. 超长单行（1MB 无换行） ---------- */
  console.log('\n=== 5. 超长单行 1MB ===');
  const longLine = '# 超长行\n\n' + '长'.repeat(1024 * 1024 / 3 + 1) + '\n\n尾部标记A';
  const msLong = await render(longLine, '1MB 单行');
  chk(host.querySelectorAll('p').length >= 1, '仍有段落节点');
  chk(/尾部标记A/.test(text()), '1MB 单行之后的尾部内容没丢');
  chk(text().length > 300000, '1MB 单行正文进入 DOM', 'textContent 长度=' + text().length);
  chk(msLong < 2000, `1MB 单行渲染 ${Math.round(msLong)}ms < 2000ms`);
  if (msLong >= 2000) { console.log('  [S2] 超长单行渲染 ' + Math.round(msLong) + 'ms，超过 2s 阈值'); s2++; }

  /* ---------- 6. 全角标点 / 全角空格 ---------- */
  console.log('\n=== 6. 全角标点 · 全角空格 ===');
  const fw = '全角标点：，。；：！？（）【】「」《》——……\u3000全角空格后面';
  await render('# 全角\n\n' + fw, '全角标点');
  chk(text().includes('，。；：！？'), '全角中文标点保留');
  chk(text().includes('\u3000'), '全角空格 U+3000 保留（不被折成普通空格）');
  chk(text().includes('【】「」《》'), '全角括号/书名号保留');
  chk(text().includes('……——') || (text().includes('……') && text().includes('——')), '省略号/破折号保留');

  /* ---------- 7. 同一文档 200 链接 / 1000 列表项 ---------- */
  console.log('\n=== 7. 200 链接 · 1000 列表项 ===');
  const links = Array.from({ length: 200 }, (_, i) => `第${i}个 [[链接${i}|别名${i}]]`).join('\n\n');
  const msLinks = await render('# 链接压测\n\n' + links, '200 链接');
  const as = host.querySelectorAll('a[data-wikilink]');
  chk(as.length === 200, '200 个 wikilink 全部落成 <a data-wikilink>', '实际=' + as.length);
  chk(text().includes('第199个'), '最后一个链接所在文本存在');
  chk(msLinks < 2000, `200 链接渲染 ${Math.round(msLinks)}ms`);

  const items = Array.from({ length: 1000 }, (_, i) => `- 列表项 ${i} 内容`).join('\n');
  const msItems = await render('# 列表压测\n\n' + items, '1000 列表项');
  chk(host.querySelectorAll('li').length === 1000, '1000 个 <li>', '实际=' + host.querySelectorAll('li').length);
  chk(/列表项 999/.test(text()), '最后一项内容存在');
  chk(msItems < 2000, `1000 列表项渲染 ${Math.round(msItems)}ms`);

  /* ---------- 8. frontmatter + BOM ---------- */
  console.log('\n=== 8. frontmatter + BOM ===');
  const fmBom = '\uFEFF---\ncreated: 2026-12-14\ntype: 测试\ntags: [编码, BOM]\n---\n\n# BOM 之后的标题\n\n正文。';
  await render(fmBom, 'frontmatter+BOM');
  const det = host.querySelector('details.frontmatter');
  chk(!!det, 'BOM 开头仍能识别 frontmatter → 属性面板');
  chk(!!host.querySelector('h1') && /BOM 之后的标题/.test(host.querySelector('h1').textContent), 'BOM 后正文标题正常');
  chk(!/\uFEFF/.test(text()), 'BOM 未残留正文');
  chk(!/created:\s*2026/.test(text().replace(det ? det.textContent : '', '')), 'frontmatter 没被当正文渲染');

  /* ---------- 9. 已知缺陷回归（当前应为 FAIL，修好后自动转 PASS） ---------- */
  console.log('\n=== 9. 已知缺陷回归（FAIL = 缺陷仍在） ===');

  // E-01：markdown-it 已把 src 百分号编码，resolveAsset 又 encodeURI 一次 → %25E5...
  await render('![x](图片/截图.png)', 'E-01 非 ASCII 图片');
  let img = host.querySelector('img');
  let src = img ? img.getAttribute('src') : '';
  chk(!/%25/.test(src), '[E-01/S2] 中文图片名不被双重编码',
    'src=' + src);
  chk(/%E5%9B%BE/.test(src) && !/%25/.test(src), '[E-01/S2] src 只编码一次（%E5%9B%BE…）', 'src=' + src);
  await render('![x](a%20b.png)', 'E-01b 已转义文件名');
  img = host.querySelector('img');
  src = img ? img.getAttribute('src') : '';
  chk(!/%2520/.test(src), '[E-01/S2] 含 %20 的文件名不被再编码成 %2520', 'src=' + src);

  // E-02：BOM 只在文档绝对开头被剥；frontmatter 之后的 BOM 让标题失效
  await render('---\na: 1\n---\n\uFEFF# BOM 在 frontmatter 之后', 'E-02 中途 BOM');
  chk(/BOM 在 frontmatter 之后/.test((host.querySelector('h1') || {}).textContent || ''),
    '[E-02/S4] frontmatter 之后的 BOM 不影响标题识别',
    'h1=' + JSON.stringify((host.querySelector('h1') || {}).textContent));
  chk(!/\uFEFF/.test(text()), '[E-02/S4] 中途 BOM 不进正文', JSON.stringify(text().slice(0, 40)));

  // E-03：孤立 CR 的 frontmatter 认不出（splitFrontmatter 只接受 \r?\n）
  await render('---\rcreated: 2026-01-01\rtype: 测试\r---\r\r# 标题\r', 'E-03 孤立 CR frontmatter');
  chk(!!host.querySelector('details.frontmatter'), '[E-03/S4] 孤立 CR 的 frontmatter 仍识别为属性面板',
    'md-frontmatter=' + !!host.querySelector('.md-frontmatter'));

  /* ---------- 10. 异常收集 / 耗时汇总 ---------- */
  console.log('\n=== 10. 汇总 ===');
  chk(env.errors.length === 0, '全程无 window 级未捕获异常', env.errors.slice(0, 3).join(' | '));
  chk(host.querySelectorAll('*').length > 0, 'DOM 非空（最后一份文档已渲染）');

  console.log('\n渲染耗时（performance.now，jsdom，单次 render 到 promise 完成）：');
  for (const t of TIMES) {
    const flag = t.ms > 2000 ? '  <-- S2 超过 2s' : '';
    console.log('  ' + String(Math.round(t.ms)).padStart(5) + 'ms  ' +
      String(Math.round(t.bytes / 1024)).padStart(6) + 'KB  ' + t.label + flag);
  }
  const worst = TIMES.reduce((a, b) => (b.ms > a.ms ? b : a), TIMES[0]);
  console.log('  最慢：' + worst.label + ' ' + Math.round(worst.ms) + 'ms');
  if (worst.ms > 2000) { s2++; chk(false, `[S2] 最慢用例 ${worst.label} ${Math.round(worst.ms)}ms > 2000ms`); }

  console.log(fail === 0 ? '\nENCODING ALL PASS' : `\n${fail} FAILED` + (s2 ? `（其中 S2 = ${s2}）` : ''));
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('异常:', e && e.stack || e); process.exit(2); });
