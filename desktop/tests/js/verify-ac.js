/* 验收 A：降级矩阵 + 验收 C：公式判定正反例（jsdom，真跑 preview.js）
 * 每个场景都真的把对应 vendor 文件"抽掉"，并让 <script src> 立刻 onerror，
 * 模拟"库文件缺失"而不是假设。 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

const VENDOR = 'D:/mdreader/assets/vendor';
const PREVIEW = fs.readFileSync('D:/mdreader/assets/preview.js', 'utf8');

let fail = 0;
const chk = (c, n, extra) => {
  console.log((c ? '  PASS  ' : '  FAIL  ') + n + (extra ? '  ' + extra : ''));
  if (!c) fail++;
};

const LIBS = ['markdown-it.min.js', 'markdown-it-task-lists.min.js', 'markdown-it-anchor.umd.js',
  'highlight.min.js', 'katex.min.js'];

/* 建一个 jsdom 环境；exclude 里的文件名不注入（= 文件缺失） */
function makeEnv(exclude = []) {
  const dom = new JSDOM('<!doctype html><body><div id="h"></div>', {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://mdreader.local/index.html'
  });
  const w = dom.window;
  const errors = [];
  w.addEventListener('error', e => errors.push('window.error: ' + (e.message || e)));
  w.onerror = (m) => { errors.push('onerror: ' + m); };

  for (const f of LIBS) {
    if (exclude.includes(f)) continue;
    w.eval(fs.readFileSync(path.join(VENDOR, f), 'utf8'));
  }
  w.eval(PREVIEW);

  // 关键：jsdom 不加载外部资源。任何动态 <script src> 立刻 onerror，<link> 立刻 onload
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

const SAMPLE = [
  '# 标题',
  '',
  '正文 $E=mc^2$ 与 [[记忆库]]。',
  '',
  '```js',
  'const a = 1;',
  '```',
  '',
  '```mermaid',
  'graph TD;A-->B;',
  '```'
].join('\n');

(async () => {
  /* ---------------- A. 降级矩阵 ---------------- */
  console.log('=== A. 降级矩阵（真抽掉库文件） ===');

  const cases = [
    {
      name: '全齐（基线）', exclude: [],
      want: h => /hljs-keyword/.test(h.innerHTML) && /class="katex"/.test(h.innerHTML)
    },
    {
      name: '缺 markdown-it', exclude: ['markdown-it.min.js'],
      // 期望：看不到 markdown 解析结果，但原文一字不少地显示在 <pre> 里
      want: h => h.querySelector('pre') && /# 标题/.test(h.textContent) && /const a = 1;/.test(h.textContent)
    },
    {
      name: '缺 highlight.js', exclude: ['highlight.min.js'],
      want: h => /const a = 1;/.test(h.textContent) && !/hljs-keyword/.test(h.innerHTML)
    },
    {
      name: '缺 KaTeX', exclude: ['katex.min.js'],
      // 公式位置保留 TeX 原文，不空白
      want: h => /E=mc\^2/.test(h.textContent)
    },
    {
      name: '缺全部', exclude: LIBS,
      want: h => h.querySelector('pre') && /# 标题/.test(h.textContent)
    }
  ];

  for (const c of cases) {
    const env = makeEnv(c.exclude);
    let threw = null, resolved = false;
    try {
      env.w.Preview.mount(env.host, { vaultRoot: 'C:\\V' });
      await env.w.Preview.render(SAMPLE);
      resolved = true;
    } catch (e) { threw = e; }
    const body = env.host.querySelector('.md-body') || env.host;
    chk(resolved && !threw, `${c.name}：render 正常 resolve`, threw ? 'throw: ' + threw.message : '');
    chk(c.want(env.host), `${c.name}：内容可见/样式符合预期`);
    chk(env.errors.length === 0, `${c.name}：无未捕获异常`, env.errors.slice(0, 2).join(' | '));
  }

  /* ---------------- C. 公式正则正反例 ---------------- */
  console.log('\n=== C. 公式判定（$...$ 规则） ===');
  const env = makeEnv();
  env.w.Preview.mount(env.host, {});
  const casesC = [
    ['$E=mc^2$', 1, '标准行内公式'],
    ['价格是 $5 到 $10', 0, '美元区间（片段 "5 到 " 尾随空格）'],
    ['单价 $5', 0, '单个数额，无闭合 $'],
    ['成本 $1,200 元', 0, '千分位金额'],
    ['$100 和 $200', 0, '两个金额（片段 "100 和 " 有空格）'],
    ['$\\alpha + \\beta$', 1, 'LaTeX 命令'],
    ['$a_1^2$', 1, '下标+上标'],
    ['$5到$10', 0, '中文夹数字无空格（CJK 守卫）'],
    ['$ x$', 0, '开头空格'],
    ['$x $', 0, '结尾空格'],
    ['\\$5 和 \\$6', 0, '转义 \$ 不参与'],
    ['$$\\int_0^1 x dx$$', 1, '单行块级 \$...\$'],
    ['$', 0, '孤零零一个 \$']
  ];
  for (const [src, expect, desc] of casesC) {
    await env.w.Preview.render(src);
    const n = env.host.querySelectorAll('.math-inline,.math-block').length;
    chk(n === expect, `${desc}: "${src}" → ${n} 个公式（期望 ${expect}）`);
  }

  // 块级多行
  await env.w.Preview.render('$$\na^2+b^2=c^2\n$$');
  chk(env.host.querySelectorAll('.math-block').length === 1, '多行块级公式被识别');

  console.log(fail === 0 ? '\nA+C ALL PASS' : `\n${fail} FAILED`);
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('未捕获:', e); process.exit(2); });
